import * as net from 'net';
import * as crypto from 'crypto';
import {
  ClamAvMalwareScanner,
  FailClosedQuarantineScanner,
  parseClamAvVersionInfo,
  validateAndScanKycDocument,
} from './partner-document-scanner';

describe('Phase 9D.3 — KYC Document Scanner & Quarantine Hardening', () => {
  it('parseClamAvVersionInfo parses engine, signature version, and enforces freshness threshold', () => {
    const freshDate = new Date(Date.now() - 2 * 3_600_000).toUTCString();
    const fresh = parseClamAvVersionInfo(`ClamAV 1.5.5/28205/${freshDate}`, 72);
    expect(fresh).not.toBeNull();
    expect(fresh!.engineVersion).toBe('ClamAV 1.5.5');
    expect(fresh!.signatureVersion).toBe(28205);
    expect(fresh!.isFresh).toBe(true);

    const stale = parseClamAvVersionInfo('ClamAV 1.5.5/27000/Mon Jan  1 00:00:00 2024', 72);
    expect(stale).not.toBeNull();
    expect(stale!.isFresh).toBe(false);

    expect(parseClamAvVersionInfo('InvalidBanner')).toBeNull();
  });

  it('ClamAvMalwareScanner handles OK, FOUND, ERROR, inconclusive, oversized, and unreachable fail-closed', async () => {
    let replyText = 'stream: OK\0';
    const srv = net.createServer((sock) => {
      const buf: Buffer[] = [];
      sock.on('data', (d) => {
        buf.push(d);
        const all = Buffer.concat(buf);
        if (all.includes(Buffer.from('zPING\0')) || all.includes(Buffer.from('zVERSION\0')) || all.includes(Buffer.from('zRELOAD\0'))) {
          sock.end(replyText);
        } else if (all.length >= 14 && all.subarray(all.length - 4).equals(Buffer.alloc(4, 0))) {
          sock.end(replyText);
        }
      });
    });
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()));
    const port = (srv.address() as net.AddressInfo).port;

    try {
      const scanner = new ClamAvMalwareScanner('127.0.0.1', port, 3_000, { maxStreamBytes: 1024 });

      replyText = 'PONG\0';
      expect(await scanner.ping()).toBe(true);

      replyText = 'RELOADING\0';
      expect(await scanner.reloadDatabase()).toBe(true);

      replyText = 'stream: OK\0';
      const ok = await scanner.scan(Buffer.from('%PDF-1.4\n%%EOF'), 'application/pdf');
      expect(ok.status).toBe('CLEAN');

      replyText = 'stream: Eicar-Test-Signature FOUND\0';
      const inf = await scanner.scan(Buffer.from('eicar-bytes'), 'application/pdf');
      expect(inf.status).toBe('INFECTED');
      expect(inf.detail).toContain('Eicar-Test-Signature');

      replyText = 'stream: INSTREAM size limit exceeded. ERROR\0';
      const err = await scanner.scan(Buffer.from('abc'), 'application/pdf');
      expect(err.status).toBe('QUARANTINED');

      replyText = 'WEIRD_REPLY\0';
      const inc = await scanner.scan(Buffer.from('abc'), 'application/pdf');
      expect(inc.status).toBe('QUARANTINED');

      // Oversized buffer rejected before streaming
      const over = await scanner.scan(Buffer.alloc(2048, 0x41), 'application/pdf');
      expect(over.status).toBe('QUARANTINED');
      expect(over.detail).toMatch(/stream size limit/i);

      // Unreachable port fails closed to QUARANTINED
      const down = new ClamAvMalwareScanner('127.0.0.1', 1, 500, { connectTimeoutMs: 300 });
      const downRes = await down.scan(Buffer.from('abc'), 'application/pdf');
      expect(downRes.status).toBe('QUARANTINED');
    } finally {
      await new Promise<void>((r) => srv.close(() => r()));
    }
  });

  it('FailClosedQuarantineScanner and validateAndScanKycDocument enforce strict format & integrity checks', async () => {
    const fc = new FailClosedQuarantineScanner();
    expect(await fc.ping()).toBe(false);
    expect(await fc.getVersion()).toBeNull();

    const cleanPdf = Buffer.from('%PDF-1.4\n1 0 obj << >> endobj\n%%EOF\n', 'latin1');
    const validated = await validateAndScanKycDocument({ originalname: 'id.pdf', buffer: cleanPdf }, fc);
    expect(validated.scan.status).toBe('QUARANTINED');
    expect(validated.sha256).toBe(crypto.createHash('sha256').update(cleanPdf).digest('hex'));

    // Truncated PDF rejected
    await expect(
      validateAndScanKycDocument({ originalname: 'bad.pdf', buffer: Buffer.from('%PDF-1.4\ntruncated') }, fc),
    ).rejects.toThrow(/truncated/i);

    // Script polyglot rejected
    await expect(
      validateAndScanKycDocument(
        { originalname: 'xss.pdf', buffer: Buffer.from('%PDF-1.4\n<script>alert(1)</script>\n%%EOF') },
        fc,
      ),
    ).rejects.toThrow(/active script/i);
  });
});
