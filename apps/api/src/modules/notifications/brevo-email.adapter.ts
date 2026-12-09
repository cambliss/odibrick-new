import { Logger } from '@nestjs/common';
import { EmailProvider, EmailSendRequest, EmailSendResult } from './email-provider.interface';

export interface BrevoAdapterConfig {
  apiKey: string;
  senderEmail: string;
  senderName: string;
  apiBaseUrl?: string;
  timeoutMs?: number;
  maxRetries?: number;
  retryBaseDelayMs?: number;
}

const SIMPLE_EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function isAllowedBrevoBaseUrl(urlStr: string): boolean {
  try {
    const u = new URL(urlStr);
    if (u.protocol === 'https:') return true;
    // Allow plain HTTP strictly for local loopback HTTP provider stubs in tests
    if (u.protocol === 'http:' && (u.hostname === '127.0.0.1' || u.hostname === 'localhost')) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

function sanitizeProviderError(raw: string): string {
  // Never leak API keys, bearer tokens, 6-digit OTPs, or URL query/fragment tokens
  return String(raw ?? '')
    .replace(/xkeysib-[A-Za-z0-9_-]+/gi, '[REDACTED_KEY]')
    .replace(/#token=[A-Za-z0-9_-]+/gi, '#token=[REDACTED]')
    .replace(/\b\d{6}\b/g, '[REDACTED_CODE]')
    .slice(0, 220);
}

/**
 * Production Brevo Transactional Email REST API v3 adapter.
 * - Strict configuration validation (API key, verified sender email, sender name, HTTPS URL).
 * - Bounded retry policy ONLY for transient 429/5xx/connection errors (never retries 4xx client errors
 *   or ambiguous request timeouts where provider acceptance is uncertain).
 * - Distinguishes provider acceptance (ACCEPTED) from actual mailbox delivery.
 * - Never logs API keys, OTPs, activation links, or sensitive payloads.
 * - Never masks SKIPPED, FAILED, or TIMED_OUT_UNCERTAIN as confirmed delivery.
 */
export class BrevoEmailAdapter implements EmailProvider {
  readonly name = 'brevo';
  private readonly logger = new Logger(BrevoEmailAdapter.name);
  private readonly apiBaseUrl: string;
  private readonly timeoutMs: number;
  private readonly maxRetries: number;
  private readonly retryBaseDelayMs: number;

  constructor(private readonly cfg: BrevoAdapterConfig) {
    this.apiBaseUrl = (cfg.apiBaseUrl || 'https://api.brevo.com').trim().replace(/\/+$/, '');
    this.timeoutMs = Math.max(1_000, Math.min(30_000, cfg.timeoutMs ?? 10_000));
    this.maxRetries = Math.max(0, Math.min(3, cfg.maxRetries ?? 2));
    this.retryBaseDelayMs = Math.max(50, Math.min(5_000, cfg.retryBaseDelayMs ?? 300));
  }

  validateConfiguration(): string | null {
    if (!this.cfg.apiKey || this.cfg.apiKey.trim().length < 16) {
      return 'BREVO_API_KEY is missing or invalid.';
    }
    if (!this.cfg.senderEmail || !SIMPLE_EMAIL_RE.test(this.cfg.senderEmail.trim())) {
      return 'BREVO_SENDER_EMAIL is missing or invalid.';
    }
    if (!this.cfg.senderName || this.cfg.senderName.trim().length < 2) {
      return 'BREVO_SENDER_NAME is missing or invalid.';
    }
    if (!isAllowedBrevoBaseUrl(this.apiBaseUrl)) {
      return 'BREVO_API_BASE_URL must be an HTTPS URL (or localhost loopback for tests).';
    }
    return null;
  }

  async send(req: EmailSendRequest): Promise<EmailSendResult> {
    const configError = this.validateConfiguration();
    if (configError) {
      this.logger.warn(`Brevo misconfiguration for template=${req.templateCode}: ${configError}`);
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

    const effectiveRetries = req.allowRetries === false ? 0 : this.maxRetries;
    const totalAttempts = 1 + effectiveRetries;
    let lastResult: EmailSendResult = {
      status: 'FAILED',
      providerStatus: 'FAILED',
      provider: this.name,
      retryable: true,
      attempts: 0,
      error: 'Brevo delivery failed.',
    };

    for (let attempt = 1; attempt <= totalAttempts; attempt++) {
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
              email: this.cfg.senderEmail.trim(),
              name: this.cfg.senderName.trim(),
            },
            to: [{ email: req.to.trim() }],
            subject: req.subject,
            htmlContent: req.htmlContent,
            textContent: req.textContent,
            tags: req.tags && req.tags.length ? req.tags : [req.templateCode],
          }),
          signal: AbortSignal.timeout(this.timeoutMs),
        });

        const bodyText = await res.text().catch(() => '');
        if (res.ok) {
          let messageId: string | undefined;
          try {
            const parsed = JSON.parse(bodyText);
            if (typeof parsed?.messageId === 'string' && parsed.messageId.trim()) {
              messageId = parsed.messageId.trim();
            }
          } catch {
            // Non-JSON 2xx fallback
          }

          return {
            status: 'SENT',
            providerStatus: 'ACCEPTED',
            provider: this.name,
            httpStatus: res.status,
            messageId,
            retryable: false,
            attempts: attempt,
          };
        }

        const isRateLimit = res.status === 429;
        const isTransientServer = res.status >= 500 && res.status <= 599;
        const retryable = isRateLimit || isTransientServer;

        this.logger.warn(
          `Brevo rejected template=${req.templateCode} httpStatus=${res.status} attempt=${attempt}/${totalAttempts} retryable=${retryable}`,
        );

        lastResult = {
          status: 'FAILED',
          providerStatus: 'FAILED',
          provider: this.name,
          httpStatus: res.status,
          retryable,
          attempts: attempt,
          error: sanitizeProviderError(
            isRateLimit
              ? 'Brevo rate limit reached (HTTP 429).'
              : `Brevo API rejected request (HTTP ${res.status}).`,
          ),
        };

        if (!retryable || attempt >= totalAttempts) {
          return lastResult;
        }

        const retryAfterHeader = res.headers?.get?.('retry-after');
        const retryAfterSec = retryAfterHeader ? Number(retryAfterHeader) : NaN;
        const delayMs =
          Number.isFinite(retryAfterSec) && retryAfterSec > 0
            ? Math.min(5_000, retryAfterSec * 1000)
            : Math.min(5_000, this.retryBaseDelayMs * Math.pow(2, attempt - 1));
        await new Promise((r) => setTimeout(r, delayMs));
      } catch (err: any) {
        const isTimeout = err?.name === 'TimeoutError' || err?.name === 'AbortError';
        this.logger.warn(
          `Brevo ${isTimeout ? 'timeout (delivery uncertain)' : 'transport error'} template=${req.templateCode} attempt=${attempt}/${totalAttempts}`,
        );

        if (isTimeout) {
          // NEVER blindly retry a timed-out HTTP send: Brevo may have already accepted the email.
          return {
            status: 'FAILED',
            providerStatus: 'TIMED_OUT_UNCERTAIN',
            provider: this.name,
            retryable: false,
            attempts: attempt,
            error: 'Brevo request timed out; provider acceptance is uncertain.',
          };
        }

        lastResult = {
          status: 'FAILED',
          providerStatus: 'FAILED',
          provider: this.name,
          retryable: true,
          attempts: attempt,
          error: 'Brevo network transport failure.',
        };

        if (attempt >= totalAttempts) {
          return lastResult;
        }
        const delayMs = Math.min(5_000, this.retryBaseDelayMs * Math.pow(2, attempt - 1));
        await new Promise((r) => setTimeout(r, delayMs));
      }
    }

    return lastResult;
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
  public failNextStatus: 'FAILED' | 'TIMED_OUT_UNCERTAIN' = 'FAILED';

  async send(req: EmailSendRequest): Promise<EmailSendResult> {
    if ((process.env.NODE_ENV ?? '').toLowerCase() === 'production') {
      throw new Error('FATAL: MockTestEmailAdapter cannot operate in production.');
    }
    if (this.failNextWith) {
      const error = this.failNextWith;
      const providerStatus = this.failNextStatus;
      this.failNextWith = null;
      this.failNextStatus = 'FAILED';
      return {
        status: 'FAILED',
        providerStatus,
        provider: this.name,
        retryable: providerStatus === 'FAILED',
        attempts: 1,
        error,
      };
    }
    const messageId = `mock_email_${Date.now()}_${this.sent.length + 1}`;
    this.sent.push({ ...req, messageId, sentAt: new Date().toISOString() });
    return {
      status: 'SENT',
      providerStatus: 'ACCEPTED',
      provider: this.name,
      messageId,
      httpStatus: 201,
      retryable: false,
      attempts: 1,
    };
  }
}

/**
 * Fail-closed disabled email provider used when NOTIFICATION_EMAIL_PROVIDER=log/disabled.
 * Never falsely reports an email as ACCEPTED or SENT.
 */
export class DisabledEmailAdapter implements EmailProvider {
  readonly name = 'disabled';

  async send(_req: EmailSendRequest): Promise<EmailSendResult> {
    return {
      status: 'FAILED',
      providerStatus: 'SKIPPED_DISABLED',
      provider: this.name,
      retryable: false,
      attempts: 0,
      error: 'Transactional email delivery is disabled (configure NOTIFICATION_EMAIL_PROVIDER=brevo).',
    };
  }
}
