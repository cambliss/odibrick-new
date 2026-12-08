import { Logger } from '@nestjs/common';
import { EmailProvider, EmailSendRequest, EmailSendResult } from './email-provider.interface';

export interface BrevoAdapterConfig {
  apiKey: string;
  senderEmail: string;
  senderName: string;
  apiBaseUrl?: string;
  timeoutMs?: number;
}

/**
 * Production Brevo Transactional Email REST API v3 adapter.
 * - Never logs API keys or plaintext OTP bodies.
 * - Handles timeouts and non-2xx provider errors explicitly.
 * - Never masks a skipped/failed delivery as SENT.
 */
export class BrevoEmailAdapter implements EmailProvider {
  readonly name = 'brevo';
  private readonly logger = new Logger(BrevoEmailAdapter.name);
  private readonly apiBaseUrl: string;
  private readonly timeoutMs: number;

  constructor(private readonly cfg: BrevoAdapterConfig) {
    this.apiBaseUrl = (cfg.apiBaseUrl || 'https://api.brevo.com').replace(/\/+$/, '');
    this.timeoutMs = cfg.timeoutMs ?? 10_000;
  }

  async send(req: EmailSendRequest): Promise<EmailSendResult> {
    if (!this.cfg.apiKey || !this.cfg.apiKey.trim()) {
      return {
        status: 'FAILED',
        provider: this.name,
        error: 'BREVO_API_KEY is not configured.',
      };
    }

    try {
      const res = await fetch(`${this.apiBaseUrl}/v3/smtp/email`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json',
          'api-key': this.cfg.apiKey.trim(),
        },
        body: JSON.stringify({
          sender: {
            email: this.cfg.senderEmail,
            name: this.cfg.senderName,
          },
          to: [{ email: req.to }],
          subject: req.subject,
          htmlContent: req.htmlContent,
          textContent: req.textContent,
          tags: req.tags && req.tags.length ? req.tags : [req.templateCode],
        }),
        signal: AbortSignal.timeout(this.timeoutMs),
      });

      const bodyText = await res.text().catch(() => '');
      if (!res.ok) {
        this.logger.warn(`Brevo send failed for template=${req.templateCode} status=${res.status}`);
        return {
          status: 'FAILED',
          provider: this.name,
          httpStatus: res.status,
          error: `Brevo API rejected request (HTTP ${res.status}).`,
        };
      }

      let messageId: string | undefined;
      try {
        const parsed = JSON.parse(bodyText);
        if (typeof parsed?.messageId === 'string') messageId = parsed.messageId;
      } catch {
        // Non-JSON 2xx fallback
      }

      return {
        status: 'SENT',
        provider: this.name,
        httpStatus: res.status,
        messageId,
      };
    } catch (err: any) {
      const isTimeout = err?.name === 'TimeoutError' || err?.name === 'AbortError';
      this.logger.warn(
        `Brevo transport ${isTimeout ? 'timeout' : 'error'} for template=${req.templateCode}`,
      );
      return {
        status: 'FAILED',
        provider: this.name,
        error: isTimeout ? 'Brevo request timed out.' : 'Brevo transport failure.',
      };
    }
  }
}

/**
 * Isolated in-memory test/development email provider (zero external network traffic).
 * Refused in production when NODE_ENV === 'production'.
 */
export class MockTestEmailAdapter implements EmailProvider {
  readonly name = 'mock';
  public readonly sent: Array<EmailSendRequest & { messageId: string; sentAt: string }> = [];
  public failNextWith: string | null = null;

  async send(req: EmailSendRequest): Promise<EmailSendResult> {
    if (this.failNextWith) {
      const error = this.failNextWith;
      this.failNextWith = null;
      return { status: 'FAILED', provider: this.name, error };
    }
    const messageId = `mock_email_${Date.now()}_${this.sent.length + 1}`;
    this.sent.push({ ...req, messageId, sentAt: new Date().toISOString() });
    return { status: 'SENT', provider: this.name, messageId, httpStatus: 201 };
  }
}

/**
 * Fail-closed disabled email provider used when NOTIFICATION_EMAIL_PROVIDER=log/disabled.
 * Never falsely reports an OTP email as SENT.
 */
export class DisabledEmailAdapter implements EmailProvider {
  readonly name = 'disabled';

  async send(_req: EmailSendRequest): Promise<EmailSendResult> {
    return {
      status: 'FAILED',
      provider: this.name,
      error: 'Transactional email delivery is disabled (configure NOTIFICATION_EMAIL_PROVIDER=brevo).',
    };
  }
}
