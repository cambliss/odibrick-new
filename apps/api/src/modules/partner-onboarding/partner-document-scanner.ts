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
  engineVersion?: string;
  durationMs?: number;
  retryable?: boolean;
}

export interface ClamAvVersionInfo {
  raw: string;
  engineVersion: string;
  signatureVersion: number;
  signatureDate: Date | null;
  isFresh: boolean;
}

export function parseClamAvVersionInfo(raw: string, maxAgeHours = 72, nowMs = Date.now()): ClamAvVersionInfo | null {
  const clean = String(raw ?? '').trim();
  // Typical format: "ClamAV 1.5.5/28205/Tue Dec  8 06:27:31 2026"
  const parts = clean.split('/');
  if (parts.length < 3 || !parts[0].toLowerCase().startsWith('clamav')) return null;
  const sigVer = Number(parts[1]);
  if (!Number.isFinite(sigVer) || sigVer <= 0) return null;
  const parsedDate = new Date(parts.slice(2).join('/').trim());
  const validDate = !Number.isNaN(parsedDate.getTime()) ? parsedDate : null;
  const ageHours = validDate ? (nowMs - validDate.getTime()) / 3_600_000 : Number.POSITIVE_INFINITY;
  return {
    raw: clean.slice(0, 120),
    engineVersion: parts[0].trim(),
    signatureVersion: sigVer,
    signatureDate: validDate,
    isFresh: Boolean(validDate && ageHours <= maxAgeHours),
  };
}

export interface MalwareScanner {
  scan(buf: Buffer, mime: string): Promise<MalwareScanOutcome>;
  ping?(): Promise<boolean>;
  getVersion?(): Promise<string | null>;
  reloadDatabase?(): Promise<boolean>;
}

/**
 * Fail-closed quarantine scanner used when no live AV daemon (e.g. ClamAV) is configured.
 * Never marks unscanned files as CLEAN or VALIDATED.
 */
export class FailClosedQuarantineScanner implements MalwareScanner {
  async scan(buf: Buffer, _mime: string): Promise<MalwareScanOutcome> {
    if (buf.includes('X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*')) {
      return {
        status: 'INFECTED',
        detail: 'EICAR test malware signature detected.',
        retryable: false,
      };
    }
    return {
      status: 'QUARANTINED',
      detail: 'Fail-closed quarantine: external antivirus scanner not configured in this environment.',
      retryable: true,
    };
  }

  async ping(): Promise<boolean> {
    return false;
  }

  async getVersion(): Promise<string | null> {
    return null;
  }
}

/**
 * Real ClamAV daemon TCP INSTREAM protocol scanner (`zINSTREAM\0`).
 * - Enforces separate connect timeout, scan timeout, and max stream size.
 * - Supports `zPING\0` health checks and `zVERSION\0` engine/signature-DB verification.
 * - Positively scanned clean files (`stream: OK`) return `CLEAN`.
 * - Detected malware (`FOUND`) returns `INFECTED`.
 * - Any connection error, timeout, size-limit error, or inconclusive response FAILS CLOSED to `QUARANTINED`.
 * - Sanitizes all returned details (never exposes internal host/port).
 */
export class ClamAvMalwareScanner implements MalwareScanner {
  private readonly connectTimeoutMs: number;
  private readonly maxStreamBytes: number;

  constructor(
    private readonly host: string,
    private readonly port = 3310,
    private readonly scanTimeoutMs = 10_000,
    opts?: { connectTimeoutMs?: number; maxStreamBytes?: number },
  ) {
    this.connectTimeoutMs = Math.max(500, Math.min(scanTimeoutMs, opts?.connectTimeoutMs ?? 3_000));
    this.maxStreamBytes = opts?.maxStreamBytes ?? KYC_MAX_DOC_BYTES + 1024;
  }

  private sendSimpleCommand(cmd: string): Promise<string | null> {
    return new Promise((resolve) => {
      let settled = false;
      const done = (val: string | null) => {
        if (!settled) {
          settled = true;
          socket.destroy();
          resolve(val);
        }
      };
      const socket = net.createConnection({ host: this.host, port: this.port });
      socket.setTimeout(this.connectTimeoutMs);
      const chunks: Buffer[] = [];
      socket.on('connect', () => socket.write(Buffer.from(cmd, 'ascii')));
      socket.on('data', (d) => chunks.push(Buffer.from(d)));
      socket.on('end', () => {
        const reply = Buffer.concat(chunks).toString('utf8').replace(/\0+$/, '').trim();
        done(reply || null);
      });
      socket.on('timeout', () => done(null));
      socket.on('error', () => done(null));
    });
  }

  async ping(): Promise<boolean> {
    const reply = await this.sendSimpleCommand('zPING\0');
    return reply === 'PONG';
  }

  async getVersion(): Promise<string | null> {
    const reply = await this.sendSimpleCommand('zVERSION\0');
    return reply ? reply.slice(0, 120) : null;
  }

  async reloadDatabase(): Promise<boolean> {
    const reply = await this.sendSimpleCommand('zRELOAD\0');
    return Boolean(reply && /RELOADING/i.test(reply));
  }

  async scan(buf: Buffer, _mime: string): Promise<MalwareScanOutcome> {
    const started = Date.now();
    if (!Buffer.isBuffer(buf) || buf.length === 0) {
      return {
        status: 'QUARANTINED',
        detail: 'Empty buffer cannot be verified CLEAN.',
        durationMs: 0,
        retryable: false,
      };
    }
    if (buf.length > this.maxStreamBytes) {
      return {
        status: 'QUARANTINED',
        detail: 'Document exceeds antivirus maximum stream size limit.',
        durationMs: 0,
        retryable: false,
      };
    }

    return new Promise<MalwareScanOutcome>((resolve) => {
      let settled = false;
      let connected = false;
      const done = (outcome: MalwareScanOutcome) => {
        if (!settled) {
          settled = true;
          clearTimeout(connectTimer);
          socket.destroy();
          resolve({ ...outcome, durationMs: Date.now() - started });
        }
      };

      const socket = net.createConnection({ host: this.host, port: this.port });
      socket.setTimeout(this.scanTimeoutMs);

      const connectTimer = setTimeout(() => {
        if (!connected) {
          done({
            status: 'QUARANTINED',
            detail: 'Antivirus scanner connection timed out — fail-closed quarantine.',
            retryable: true,
          });
        }
      }, this.connectTimeoutMs);

      const chunks: Buffer[] = [];
      socket.on('connect', () => {
        connected = true;
        clearTimeout(connectTimer);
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
          done({
            status: 'CLEAN',
            detail: 'Verified CLEAN by ClamAV INSTREAM scan.',
            retryable: false,
          });
        } else if (/FOUND$/i.test(reply)) {
          // Sanitize signature name only (strip any path/host noise)
          const sigMatch = reply.match(/^stream:\s*(.+?)\s+FOUND$/i);
          const sigName = sigMatch ? sigMatch[1].slice(0, 80) : 'Malware';
          done({
            status: 'INFECTED',
            detail: `Antivirus detected threat signature: ${sigName}`,
            retryable: false,
          });
        } else if (/ERROR$/i.test(reply)) {
          done({
            status: 'QUARANTINED',
            detail: 'Antivirus daemon reported a scan error — fail-closed quarantine.',
            retryable: true,
          });
        } else {
          done({
            status: 'QUARANTINED',
            detail: 'Antivirus returned an inconclusive response — fail-closed quarantine.',
            retryable: true,
          });
        }
      });
      socket.on('timeout', () => {
        done({
          status: 'QUARANTINED',
          detail: 'Antivirus scan timed out — fail-closed quarantine.',
          retryable: true,
        });
      });
      socket.on('error', () => {
        done({
          status: 'QUARANTINED',
          detail: 'Antivirus scanner unavailable — fail-closed quarantine.',
          retryable: true,
        });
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
