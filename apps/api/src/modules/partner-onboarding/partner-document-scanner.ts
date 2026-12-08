import * as crypto from 'crypto';
import * as net from 'net';
import { BadRequestException, PayloadTooLargeException, UnprocessableEntityException } from '@nestjs/common';
import { detectFileSignature } from '../storage/storage.service';

export const KYC_MAX_DOC_BYTES = 4 * 1024 * 1024; // 4 MiB per document
export const KYC_MAX_DOCS_PER_SESSION = 10;
export const KYC_MAX_TOTAL_BYTES_PER_SESSION = 24 * 1024 * 1024; // 24 MiB cumulative

export const ALLOWED_KYC_DOC_SLOTS = [
  'identityFile',
  'addressFile',
  'panFile',
  'gstFile',
  'companyFile',
  'reraFile',
  'authFile',
] as const;

export type KycDocSlot = (typeof ALLOWED_KYC_DOC_SLOTS)[number];

const ALLOWED_KYC_MIMES = new Set(['application/pdf', 'image/jpeg', 'image/png']);
const ALLOWED_KYC_EXTS = new Set(['.pdf', '.jpg', '.jpeg', '.png']);
const SUSPICIOUS_SCRIPT_RE = /<script\b|<?php\b/i;

export interface MalwareScanOutcome {
  status: 'CLEAN' | 'QUARANTINED' | 'INFECTED';
  detail: string;
}

export interface MalwareScanner {
  scan(buf: Buffer, mime: string): Promise<MalwareScanOutcome>;
}

/**
 * Fail-closed quarantine scanner used when no live AV daemon (e.g. ClamAV) is configured.
 * Never marks unscanned files as CLEAN or VALIDATED.
 */
export class FailClosedQuarantineScanner implements MalwareScanner {
  async scan(buf: Buffer, _mime: string): Promise<MalwareScanOutcome> {
    // Standard EICAR test signature check for deterministic negative security testing
    if (buf.includes('X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*')) {
      return {
        status: 'INFECTED',
        detail: 'EICAR test malware signature detected.',
      };
    }
    return {
      status: 'QUARANTINED',
      detail: 'Fail-closed quarantine: external antivirus scanner not configured in this environment.',
    };
  }
}

/**
 * Real ClamAV daemon TCP INSTREAM protocol scanner (`zINSTREAM\0`).
 * - Positively scanned clean files return `CLEAN`.
 * - Detected malware returns `INFECTED`.
 * - Any connection error, timeout, or unexpected response FAILS CLOSED to `QUARANTINED`.
 */
export class ClamAvMalwareScanner implements MalwareScanner {
  constructor(
    private readonly host: string,
    private readonly port = 3310,
    private readonly timeoutMs = 10_000,
  ) {}

  async scan(buf: Buffer, _mime: string): Promise<MalwareScanOutcome> {
    return new Promise<MalwareScanOutcome>((resolve) => {
      let settled = false;
      const done = (outcome: MalwareScanOutcome) => {
        if (!settled) {
          settled = true;
          socket.destroy();
          resolve(outcome);
        }
      };

      const socket = net.createConnection({ host: this.host, port: this.port });
      socket.setTimeout(this.timeoutMs);

      const chunks: Buffer[] = [];
      socket.on('connect', () => {
        socket.write(Buffer.from('zINSTREAM\0', 'ascii'));
        const chunkSize = 32 * 1024;
        for (let offset = 0; offset < buf.length; offset += chunkSize) {
          const slice = buf.subarray(offset, Math.min(offset + chunkSize, buf.length));
          const len = Buffer.alloc(4);
          len.writeUInt32BE(slice.length, 0);
          socket.write(len);
          socket.write(slice);
        }
        socket.write(Buffer.alloc(4, 0)); // 0-length terminator
      });

      socket.on('data', (d) => chunks.push(Buffer.from(d)));
      socket.on('end', () => {
        const reply = Buffer.concat(chunks).toString('utf8').replace(/\0+$/, '').trim();
        if (/^stream:\s*OK$/i.test(reply)) {
          done({ status: 'CLEAN', detail: 'Verified CLEAN by ClamAV INSTREAM scan.' });
        } else if (/FOUND$/i.test(reply)) {
          done({ status: 'INFECTED', detail: `ClamAV detected malware: ${reply.slice(0, 140)}` });
        } else {
          done({
            status: 'QUARANTINED',
            detail: `ClamAV inconclusive reply — fail-closed quarantine (${reply.slice(0, 80)}).`,
          });
        }
      });
      socket.on('timeout', () => {
        done({ status: 'QUARANTINED', detail: 'ClamAV scan timed out — fail-closed quarantine.' });
      });
      socket.on('error', () => {
        done({ status: 'QUARANTINED', detail: 'ClamAV unreachable — fail-closed quarantine.' });
      });
    });
  }
}

export interface ValidatedKycDocument {
  detectedMime: string;
  extension: string;
  sizeBytes: number;
  sha256: string;
  scan: MalwareScanOutcome;
}

export async function validateAndScanKycDocument(
  file: { originalname?: string; buffer?: Buffer; size?: number },
  scanner: MalwareScanner,
): Promise<ValidatedKycDocument> {
  if (!file || !file.buffer || file.buffer.length === 0) {
    throw new BadRequestException('A non-empty supporting document file is required.');
  }
  const buf = file.buffer;
  if (buf.length > KYC_MAX_DOC_BYTES) {
    throw new PayloadTooLargeException('Document exceeds the 4 MiB maximum size limit.');
  }

  const orig = (file.originalname || '').trim();
  const dot = orig.lastIndexOf('.');
  const ext = dot >= 0 ? orig.slice(dot).toLowerCase() : '';
  if (!ALLOWED_KYC_EXTS.has(ext)) {
    throw new BadRequestException('Only PDF, JPG, JPEG, and PNG documents are accepted.');
  }

  const sig = detectFileSignature(buf);
  if (!sig || !ALLOWED_KYC_MIMES.has(sig.mime)) {
    throw new BadRequestException(
      'File signature does not match an allowed PDF, JPEG, or PNG document.',
    );
  }

  // Structural integrity checks
  if (sig.mime === 'application/pdf') {
    const tail = buf.subarray(Math.max(0, buf.length - 1024)).toString('latin1');
    if (!tail.includes('%%EOF')) {
      throw new BadRequestException('Uploaded PDF appears truncated or structurally invalid.');
    }
  } else if (sig.mime === 'image/jpeg') {
    if (buf.length < 4 || buf[buf.length - 2] !== 0xff || buf[buf.length - 1] !== 0xd9) {
      throw new BadRequestException('Uploaded JPEG appears truncated or structurally invalid.');
    }
  } else if (sig.mime === 'image/png') {
    if (!buf.includes(Buffer.from('IEND', 'ascii'))) {
      throw new BadRequestException('Uploaded PNG appears truncated or structurally invalid.');
    }
  }

  // Reject embedded script/PHP polyglot headers
  const headSample = buf.subarray(0, Math.min(buf.length, 4096)).toString('latin1');
  if (SUSPICIOUS_SCRIPT_RE.test(headSample)) {
    throw new UnprocessableEntityException('Document rejected due to active script content.');
  }

  const scan = await scanner.scan(buf, sig.mime);
  if (scan.status === 'INFECTED') {
    throw new UnprocessableEntityException('Document rejected by malware screening.');
  }

  const sha256 = crypto.createHash('sha256').update(buf).digest('hex');
  return {
    detectedMime: sig.mime,
    extension: sig.mime === 'application/pdf' ? '.pdf' : sig.mime === 'image/png' ? '.png' : '.jpg',
    sizeBytes: buf.length,
    sha256,
    scan,
  };
}
