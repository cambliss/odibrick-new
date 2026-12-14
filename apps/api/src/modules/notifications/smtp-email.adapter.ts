import { Logger } from '@nestjs/common';
import * as crypto from 'crypto';
import * as net from 'net';
import * as tls from 'tls';
import { EmailProvider, EmailSendRequest, EmailSendResult } from './email-provider.interface';

export interface SmtpAdapterConfig {
  host: string;
  port: number;
  secure?: boolean;
  user: string;
  pass: string;
  senderEmail?: string;
  senderName?: string;
  timeoutMs?: number;
  rejectUnauthorized?: boolean;
  requireTls?: boolean;
}

const SIMPLE_EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function isLoopbackHost(host: string): boolean {
  const normalized = String(host ?? '').trim().toLowerCase().replace(/^\[|\]$/g, '');
  return normalized === '127.0.0.1' || normalized === 'localhost' || normalized === '::1';
}

function sanitizeSmtpError(raw: string): string {
  return String(raw ?? '')
    .replace(/\b\d{6}\b/g, '[REDACTED_CODE]')
    .slice(0, 220);
}

function encodeHeaderWord(value: string): string {
  const clean = String(value ?? '').replace(/[\r\n]+/g, ' ').trim();
  if (/^[\x20-\x7e]*$/.test(clean)) return clean;
  return `=?UTF-8?B?${Buffer.from(clean, 'utf8').toString('base64')}?=`;
}

function formatAddress(email: string, name?: string): string {
  const cleanEmail = email.replace(/[\r\n<>]+/g, '').trim();
  const cleanName = (name ?? '').replace(/[\r\n"]+/g, ' ').trim();
  return cleanName ? `"${encodeHeaderWord(cleanName)}" <${cleanEmail}>` : `<${cleanEmail}>`;
}

function dotStuff(body: string): string {
  return body
    .replace(/\r?\n/g, '\r\n')
    .split('\r\n')
    .map((line) => (line.startsWith('.') ? `.${line}` : line))
    .join('\r\n');
}

export function buildMimeEmail(params: {
  fromEmail: string;
  fromName: string;
  toEmail: string;
  subject: string;
  textContent: string;
  htmlContent: string;
}): string {
  const boundary = `odb_${crypto.randomBytes(12).toString('hex')}`;
  const headers = [
    `From: ${formatAddress(params.fromEmail, params.fromName)}`,
    `To: ${formatAddress(params.toEmail)}`,
    `Subject: ${encodeHeaderWord(params.subject)}`,
    `Date: ${new Date().toUTCString()}`,
    `Message-ID: <${crypto.randomUUID()}@${params.fromEmail.split('@')[1] || 'odibrick.local'}>`,
    'MIME-Version: 1.0',
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
  ];

  const parts = [
    `--${boundary}`,
    'Content-Type: text/plain; charset="utf-8"',
    'Content-Transfer-Encoding: base64',
    '',
    Buffer.from(params.textContent ?? '', 'utf8').toString('base64').replace(/(.{76})/g, '$1\r\n'),
    `--${boundary}`,
    'Content-Type: text/html; charset="utf-8"',
    'Content-Transfer-Encoding: base64',
    '',
    Buffer.from(params.htmlContent ?? '', 'utf8').toString('base64').replace(/(.{76})/g, '$1\r\n'),
    `--${boundary}--`,
  ];

  return `${headers.join('\r\n')}\r\n\r\n${parts.join('\r\n')}`;
}

class SmtpLineReader {
  private buffer = '';
  private queue: Array<{ code: number; text: string }> = [];
  private waiter: ((res: { code: number; text: string }) => void) | null = null;
  private failWaiter: ((err: Error) => void) | null = null;
  private lines: string[] = [];
  private currentSocket: net.Socket | tls.TLSSocket | null = null;
  private readonly onData = (chunk: Buffer) => {
    this.buffer += chunk.toString('utf8');
    while (true) {
      const idx = this.buffer.indexOf('\n');
      if (idx === -1) break;
      const line = this.buffer.slice(0, idx).replace(/\r$/, '');
      this.buffer = this.buffer.slice(idx + 1);
      if (!line) continue;
      this.lines.push(line);
      const m = line.match(/^(\d{3})([ -])(.*)$/);
      if (m && m[2] === ' ') {
        const reply = { code: Number(m[1]), text: this.lines.join('\n') };
        this.lines = [];
        if (this.waiter) {
          const w = this.waiter;
          this.waiter = null;
          this.failWaiter = null;
          w(reply);
        } else {
          this.queue.push(reply);
        }
      }
    }
  };

  attach(socket: net.Socket | tls.TLSSocket) {
    this.detach();
    this.currentSocket = socket;
    socket.on('data', this.onData);
  }

  detach() {
    if (this.currentSocket) {
      this.currentSocket.off('data', this.onData);
      this.currentSocket = null;
    }
    this.buffer = '';
    this.lines = [];
  }

  rejectAll(err: Error) {
    if (this.failWaiter) {
      const f = this.failWaiter;
      this.waiter = null;
      this.failWaiter = null;
      f(err);
    }
  }

  next(): Promise<{ code: number; text: string }> {
    if (this.queue.length > 0) {
      return Promise.resolve(this.queue.shift()!);
    }
    return new Promise((resolve, reject) => {
      this.waiter = resolve;
      this.failWaiter = reject;
    });
  }
}

/**
 * Zero-dependency SMTP adapter (supports Gmail App Passwords, Brevo SMTP, or any standard SMTP server).
 */
export class SmtpEmailAdapter implements EmailProvider {
  readonly name = 'smtp';
  private readonly logger = new Logger(SmtpEmailAdapter.name);
  private readonly host: string;
  private readonly port: number;
  private readonly secure: boolean;
  private readonly user: string;
  private readonly pass: string;
  private readonly senderEmail: string;
  private readonly senderName: string;
  private readonly timeoutMs: number;
  private readonly rejectUnauthorized: boolean;
  private readonly requireTls: boolean;

  constructor(cfg: SmtpAdapterConfig) {
    this.host = (cfg.host || '').trim();
    this.port = Number(cfg.port || 465);
    this.secure = cfg.secure !== undefined ? cfg.secure : this.port === 465;
    this.user = (cfg.user || '').trim();
    this.pass = cfg.pass || '';
    this.senderEmail = (cfg.senderEmail || this.user || '').trim();
    this.senderName = (cfg.senderName || 'Odibrick Partner Onboarding').trim();
    this.timeoutMs = Math.max(1_000, Math.min(30_000, cfg.timeoutMs ?? 10_000));
    this.rejectUnauthorized = cfg.rejectUnauthorized !== false;
    this.requireTls = cfg.requireTls !== undefined ? cfg.requireTls : !isLoopbackHost(this.host);
  }

  validateConfiguration(): string | null {
    if (!this.host) return 'SMTP_HOST is missing.';
    if (!Number.isInteger(this.port) || this.port < 1 || this.port > 65535) {
      return 'SMTP_PORT is invalid.';
    }
    if (!this.user) return 'SMTP_USER is missing.';
    if (!this.pass) return 'SMTP_PASS is missing.';
    if (!this.senderEmail || !SIMPLE_EMAIL_RE.test(this.senderEmail)) {
      return 'SMTP_SENDER_EMAIL (or SMTP_USER) must be a valid email address.';
    }
    return null;
  }

  async send(req: EmailSendRequest): Promise<EmailSendResult> {
    const configError = this.validateConfiguration();
    if (configError) {
      this.logger.warn(`SMTP misconfiguration for template=${req.templateCode}: ${configError}`);
      return {
        status: 'FAILED',
        providerStatus: 'FAILED',
        provider: this.name,
        retryable: false,
        attempts: 0,
        error: configError,
      };
    }

    if (!req.to || !SIMPLE_EMAIL_RE.test(req.to.trim())) {
      return {
        status: 'FAILED',
        providerStatus: 'FAILED',
        provider: this.name,
        retryable: false,
        attempts: 0,
        error: 'Invalid recipient email address.',
      };
    }

    let dataSent = false;
    const sockets: Array<net.Socket | tls.TLSSocket> = [];
    try {
      const result = await new Promise<{ messageId?: string }>((resolve, reject) => {
        const reader = new SmtpLineReader();
        let activeSocket: net.Socket | tls.TLSSocket;

        const fail = (err: Error) => {
          reader.rejectAll(err);
          reject(err);
        };

        const bindSocket = (sock: net.Socket | tls.TLSSocket) => {
          activeSocket = sock;
          sockets.push(sock);
          sock.setTimeout(this.timeoutMs);
          reader.attach(sock);
          sock.once('timeout', () => fail(new Error('SMTP connection timed out.')));
          sock.once('error', (err) => fail(err));
        };

        const command = async (line: string, expectedCodes: number[]): Promise<{ code: number; text: string }> => {
          activeSocket.write(`${line}\r\n`);
          const reply = await reader.next();
          if (!expectedCodes.includes(reply.code)) {
            throw new Error(`SMTP ${reply.code}: ${reply.text}`);
          }
          return reply;
        };

        const runSession = async () => {
          const greeting = await reader.next();
          if (greeting.code !== 220) {
            throw new Error(`SMTP greeting failed (${greeting.code}): ${greeting.text}`);
          }

          let ehlo = await command('EHLO odibrick.local', [250]);
          let tlsActive = this.secure;

          if (!this.secure && /\bSTARTTLS\b/i.test(ehlo.text)) {
            await command('STARTTLS', [220]);
            reader.detach();
            const upgraded = tls.connect({
              socket: activeSocket as net.Socket,
              servername: this.host,
              minVersion: 'TLSv1.2',
              rejectUnauthorized: this.rejectUnauthorized,
            });
            await new Promise<void>((resTls, rejTls) => {
              upgraded.once('secureConnect', () => resTls());
              upgraded.once('error', (err) => rejTls(err));
            });
            bindSocket(upgraded);
            tlsActive = true;
            ehlo = await command('EHLO odibrick.local', [250]);
          }

          if (!tlsActive && this.requireTls) {
            throw new Error(
              'SMTP server does not support STARTTLS; refusing to transmit credentials over an unencrypted connection.',
            );
          }

          const plainToken = Buffer.from(`\0${this.user}\0${this.pass}`, 'utf8').toString('base64');
          if (/\bPLAIN\b/i.test(ehlo.text)) {
            await command(`AUTH PLAIN ${plainToken}`, [235]);
          } else {
            await command('AUTH LOGIN', [334]);
            await command(Buffer.from(this.user, 'utf8').toString('base64'), [334]);
            await command(Buffer.from(this.pass, 'utf8').toString('base64'), [235]);
          }

          await command(`MAIL FROM:<${this.senderEmail}>`, [250]);
          await command(`RCPT TO:<${req.to.trim()}>`, [250, 251]);
          await command('DATA', [354]);

          const mime = buildMimeEmail({
            fromEmail: this.senderEmail,
            fromName: this.senderName,
            toEmail: req.to.trim(),
            subject: req.subject,
            textContent: req.textContent,
            htmlContent: req.htmlContent,
          });

          dataSent = true;
          activeSocket.write(`${dotStuff(mime)}\r\n.\r\n`);
          const dataReply = await reader.next();
          if (dataReply.code !== 250) {
            throw new Error(`SMTP DATA rejected (${dataReply.code}): ${dataReply.text}`);
          }

          const idMatch = dataReply.text.match(/250\s+\S+\s+(?:OK|Queued(?:\s+as)?)\s+([A-Za-z0-9._-]+)/i);
          await command('QUIT', [221]).catch(() => undefined);
          activeSocket.end();
          resolve({ messageId: idMatch?.[1] });
        };

        const initial = this.secure
          ? tls.connect({
              host: this.host,
              port: this.port,
              servername: this.host,
              minVersion: 'TLSv1.2',
              rejectUnauthorized: this.rejectUnauthorized,
            })
          : net.connect({ host: this.host, port: this.port });

        bindSocket(initial);
        runSession().catch(fail);
      });

      return {
        status: 'SENT',
        providerStatus: 'ACCEPTED',
        provider: this.name,
        messageId: result.messageId,
        retryable: false,
        attempts: 1,
      };
    } catch (err: any) {
      const msg = sanitizeSmtpError(err?.message || 'SMTP send failed.');
      const timedOutAfterData = dataSent && /timed out/i.test(msg);
      this.logger.warn(`SMTP send failed for template=${req.templateCode}: ${msg}`);
      return {
        status: 'FAILED',
        providerStatus: timedOutAfterData ? 'TIMED_OUT_UNCERTAIN' : 'FAILED',
        provider: this.name,
        retryable: !timedOutAfterData,
        attempts: 1,
        error: msg,
      };
    } finally {
      for (const s of sockets) {
        s.destroy();
      }
    }
  }
}
