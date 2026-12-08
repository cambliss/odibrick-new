import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DatabaseService } from '../../common/database/database.service';
import { EmailProvider } from '../notifications/email-provider.interface';
import {
  RenderedEmailTemplate,
  renderPartnerApplicationSubmittedTemplate,
  renderPartnerKycDecisionTemplate,
} from '../notifications/partner-email-templates';
import { PARTNER_EMAIL_PROVIDER_TOKEN } from './partner-onboarding.service';

export type PartnerEmailPriority = 'ESSENTIAL' | 'STANDARD';

export interface DispatchTrackedEmailInput {
  applicationId?: number | null;
  sessionId?: number | null;
  idempotencyKey: string;
  priority: PartnerEmailPriority;
  recipientEmail: string;
  recipientHmac: string;
  rendered: RenderedEmailTemplate;
  tags?: string[];
  /**
   * True ONLY for non-token, non-OTP status notifications (APP_SUBMITTED, KYC_APPROVED, KYC_REJECTED).
   * MUST be false for PARTNER_EMAIL_OTP, PARTNER_ACTIVATION_INVITE, PARTNER_ACTIVATION_EXPIRED_RESEND,
   * and PARTNER_MORE_INFO_REQUIRED (token-bearing emails require controlled token regeneration).
   */
  allowScheduledRetry: boolean;
  /** Non-sensitive template metadata for bounded retries ONLY (NEVER contains OTPs or raw tokens). */
  safeRetrySummary?: Record<string, string | number | boolean | null>;
}

export interface DispatchTrackedEmailOutcome {
  deliveryId: number | null;
  duplicate: boolean;
  accepted: boolean;
  providerStatus:
    | 'ACCEPTED'
    | 'FAILED'
    | 'TIMED_OUT_UNCERTAIN'
    | 'SKIPPED_DISABLED'
    | 'BUDGET_EXCEEDED';
  provider: string;
  messageId?: string;
  httpStatus?: number;
  error?: string;
}

const NON_RETRYABLE_TEMPLATES = new Set<string>([
  'PARTNER_EMAIL_OTP',
  'PARTNER_ACTIVATION_INVITE',
  'PARTNER_ACTIVATION_EXPIRED_RESEND',
  'PARTNER_MORE_INFO_REQUIRED',
]);

/**
 * Governed transactional email orchestrator for all Partner Onboarding & KYC notifications.
 *
 * Enforces:
 *  - Account-wide rolling 24h daily sending budget (default 250, safely below Brevo Free's 300/day).
 *  - Reserved essential capacity (default 60) for activation & KYC decision emails.
 *  - Idempotency via UNIQUE partner_notification_deliveries.idempotency_key (prevents duplicate sends).
 *  - Explicit distinction between provider ACCEPTED vs FAILED / TIMED_OUT_UNCERTAIN / SKIPPED_DISABLED / BUDGET_EXCEEDED.
 *  - Zero plaintext OTPs or activation/correction tokens persisted in notification records.
 *  - Never throws out of committed KYC decisions; records sanitized errors for Ops visibility.
 */
@Injectable()
export class PartnerTransactionalEmailService {
  private readonly logger = new Logger(PartnerTransactionalEmailService.name);

  constructor(
    private readonly db: DatabaseService,
    private readonly config: ConfigService,
    @Inject(PARTNER_EMAIL_PROVIDER_TOKEN)
    private readonly emailProvider: EmailProvider,
  ) {}

  getDailyBudgetConfig() {
    const dailyBudget = Number(
      this.config.get<number>('partnerOnboarding.transactionalEmailDailyBudget') ?? 250,
    );
    const essentialReserve = Math.min(
      dailyBudget,
      Number(this.config.get<number>('partnerOnboarding.transactionalEmailEssentialReserve') ?? 60),
    );
    const standardCap = Math.max(0, dailyBudget - essentialReserve);
    return { dailyBudget, essentialReserve, standardCap };
  }

  getBrandOptions() {
    return {
      canonicalWebUrl:
        this.config.get<string>('partnerOnboarding.canonicalWebUrl') || 'https://odibrick.com',
      supportEmail:
        this.config.get<string>('partnerOnboarding.partnerSupportEmail') || 'partners@odibrick.com',
    };
  }

  async checkDailyBudget(priority: PartnerEmailPriority): Promise<{
    allowed: boolean;
    usedLast24h: number;
    limitForPriority: number;
    dailyBudget: number;
    essentialReserve: number;
  }> {
    const { dailyBudget, essentialReserve, standardCap } = this.getDailyBudgetConfig();
    const row = await this.db.one<{ cnt: number }>(
      `SELECT COALESCE(SUM(CASE WHEN attempts > 0 THEN attempts ELSE 1 END), 0) AS cnt
         FROM partner_notification_deliveries
        WHERE channel = 'EMAIL'
          AND (
            provider_status IN ('PENDING', 'ACCEPTED', 'TIMED_OUT_UNCERTAIN')
            OR (provider_status = 'FAILED' AND attempts > 0)
          )
          AND created_at >= DATE_SUB(NOW(), INTERVAL 24 HOUR)`,
    );
    const usedLast24h = Number(row?.cnt ?? 0);
    const limitForPriority = priority === 'ESSENTIAL' ? dailyBudget : standardCap;
    return {
      allowed: usedLast24h < limitForPriority,
      usedLast24h,
      limitForPriority,
      dailyBudget,
      essentialReserve,
    };
  }

  async markSupersededActivationDeliveries(applicationId: number): Promise<void> {
    await this.db.execute(
      `UPDATE partner_notification_deliveries
          SET provider_status = 'SUPERSEDED',
              status = 'FAILED',
              retryable = 0,
              next_retry_at = NULL
        WHERE application_id = ?
          AND template_code IN ('PARTNER_ACTIVATION_INVITE', 'PARTNER_ACTIVATION_EXPIRED_RESEND')
          AND provider_status IN ('PENDING', 'FAILED', 'TIMED_OUT_UNCERTAIN', 'BUDGET_EXCEEDED')`,
      [applicationId],
    );
  }

  async reconcileStalePendingDeliveries(staleMinutes = 10): Promise<number> {
    const res: any = await this.db.execute(
      `UPDATE partner_notification_deliveries
          SET status = 'FAILED',
              provider_status = 'TIMED_OUT_UNCERTAIN',
              retryable = 0,
              next_retry_at = NULL,
              claimed_by = NULL,
              claimed_at = NULL,
              last_error = COALESCE(last_error, 'Delivery remained pending past timeout; outcome uncertain.')
        WHERE provider_status = 'PENDING'
          AND created_at < DATE_SUB(NOW(), INTERVAL ? MINUTE)`,
      [staleMinutes],
    );
    return Number(res?.affectedRows ?? 0);
  }

  async dispatchTrackedEmail(input: DispatchTrackedEmailInput): Promise<DispatchTrackedEmailOutcome> {
    const canRetryTemplate =
      input.allowScheduledRetry && !NON_RETRYABLE_TEMPLATES.has(input.rendered.templateCode);
    const safeSummary = canRetryTemplate && input.safeRetrySummary ? JSON.stringify(input.safeRetrySummary) : null;

    // 1 & 2. Concurrency-safe global daily budget check + PENDING reservation under advisory lock
    const reserveSlot = async (): Promise<
      | { kind: 'RESERVED'; deliveryId: number | null }
      | { kind: 'BUDGET_EXCEEDED'; usedLast24h: number; limitForPriority: number }
      | { kind: 'DUPLICATE'; outcome: DispatchTrackedEmailOutcome }
    > => {
      const budget = await this.checkDailyBudget(input.priority);
      if (!budget.allowed) {
        this.logger.warn(
          `Daily transactional email budget exhausted for priority=${input.priority} template=${input.rendered.templateCode} (${budget.usedLast24h}/${budget.limitForPriority})`,
        );
        await this.db.execute(
          `INSERT IGNORE INTO partner_notification_deliveries
             (application_id, session_id, idempotency_key, template_code, channel, priority, recipient_hmac, status, provider_status, provider, attempts, retryable, max_attempts, last_error, payload_summary_json)
           VALUES (?, ?, ?, ?, 'EMAIL', ?, ?, 'FAILED', 'BUDGET_EXCEEDED', ?, 0, 0, 1, ?, ?)`,
          [
            input.applicationId ?? null,
            input.sessionId ?? null,
            input.idempotencyKey,
            input.rendered.templateCode,
            input.priority,
            input.recipientHmac,
            this.emailProvider.name,
            `Daily transactional email budget reached (${budget.usedLast24h}/${budget.limitForPriority} for ${input.priority}).`,
            safeSummary,
          ],
        );
        return { kind: 'BUDGET_EXCEEDED', usedLast24h: budget.usedLast24h, limitForPriority: budget.limitForPriority };
      }

      try {
        const res: any = await this.db.execute(
          `INSERT INTO partner_notification_deliveries
             (application_id, session_id, idempotency_key, template_code, channel, priority, recipient_hmac, status, provider_status, provider, attempts, retryable, max_attempts, payload_summary_json)
           VALUES (?, ?, ?, ?, 'EMAIL', ?, ?, 'PENDING', 'PENDING', ?, 1, ?, ?, ?)`,
          [
            input.applicationId ?? null,
            input.sessionId ?? null,
            input.idempotencyKey,
            input.rendered.templateCode,
            input.priority,
            input.recipientHmac,
            this.emailProvider.name,
            canRetryTemplate ? 1 : 0,
            canRetryTemplate ? 3 : 1,
            safeSummary,
          ],
        );
        return { kind: 'RESERVED', deliveryId: Number(res?.insertId ?? 0) || null };
      } catch (err: any) {
        if (err?.code === 'ER_DUP_ENTRY' || err?.errno === 1062) {
          const existing = await this.db.one<any>(
            `SELECT id, provider_status, provider, provider_message_id, http_status, last_error
               FROM partner_notification_deliveries
              WHERE idempotency_key = ?
              LIMIT 1`,
            [input.idempotencyKey],
          );
          return {
            kind: 'DUPLICATE',
            outcome: {
              deliveryId: existing ? Number(existing.id) : null,
              duplicate: true,
              accepted: existing?.provider_status === 'ACCEPTED',
              providerStatus: (existing?.provider_status as any) || 'FAILED',
              provider: existing?.provider || this.emailProvider.name,
              messageId: existing?.provider_message_id || undefined,
              httpStatus: existing?.http_status ? Number(existing.http_status) : undefined,
              error: existing?.last_error || undefined,
            },
          };
        }
        throw err;
      }
    };

    const reservation =
      typeof (this.db as any).transaction === 'function'
        ? await this.db.transaction(async (conn) => {
            await conn.query("SELECT GET_LOCK('odibrick_tx_email_budget', 5)");
            try {
              return await reserveSlot();
            } finally {
              await conn.query("SELECT RELEASE_LOCK('odibrick_tx_email_budget')").catch(() => {});
            }
          })
        : await reserveSlot();

    if (reservation.kind === 'BUDGET_EXCEEDED') {
      return {
        deliveryId: null,
        duplicate: false,
        accepted: false,
        providerStatus: 'BUDGET_EXCEEDED',
        provider: this.emailProvider.name,
        error: 'Daily transactional email sending budget has been reached.',
      };
    }
    if (reservation.kind === 'DUPLICATE') {
      return reservation.outcome;
    }
    const deliveryId = reservation.deliveryId;

    // 3. Dispatch via configured EmailProvider (never throws out of committed KYC flows;
    //    allowRetries=false for OTP & token-bearing emails prevents adapter-level retry bypass)
    let result;
    try {
      result = await this.emailProvider.send({
        to: input.recipientEmail,
        subject: input.rendered.subject,
        htmlContent: input.rendered.htmlContent,
        textContent: input.rendered.textContent,
        templateCode: input.rendered.templateCode,
        tags: input.tags,
        idempotencyKey: input.idempotencyKey,
        allowRetries: canRetryTemplate,
      });
    } catch {
      result = {
        status: 'FAILED' as const,
        providerStatus: 'FAILED' as const,
        provider: this.emailProvider.name,
        retryable: true,
        attempts: 1,
        error: 'Unexpected transactional email dispatch error.',
      };
    }

    const providerStatus =
      result.providerStatus ?? (result.status === 'SENT' ? 'ACCEPTED' : 'FAILED');
    const accepted = result.status === 'SENT' && providerStatus === 'ACCEPTED';
    const shouldScheduleRetry =
      !accepted &&
      canRetryTemplate &&
      result.retryable === true &&
      providerStatus === 'FAILED';

    const dbStatus = accepted
      ? 'SENT'
      : shouldScheduleRetry
        ? 'RETRY_SCHEDULED'
        : 'FAILED';

    if (deliveryId) {
      await this.db.execute(
        `UPDATE partner_notification_deliveries
            SET status = ?,
                provider_status = ?,
                provider = ?,
                provider_message_id = ?,
                http_status = ?,
                attempts = ?,
                retryable = ?,
                last_error = ?,
                next_retry_at = ?,
                sent_at = ?
          WHERE id = ?`,
        [
          dbStatus,
          providerStatus,
          result.provider,
          result.messageId ?? null,
          result.httpStatus ?? null,
          Math.max(1, Number(result.attempts ?? 1)),
          shouldScheduleRetry ? 1 : 0,
          accepted ? null : (result.error ?? 'Provider rejected transactional email.').slice(0, 480),
          shouldScheduleRetry ? new Date(Date.now() + 15 * 60_000) : null,
          accepted ? new Date() : null,
          deliveryId,
        ],
      );
    }

    return {
      deliveryId,
      duplicate: false,
      accepted,
      providerStatus: providerStatus as any,
      provider: result.provider,
      messageId: result.messageId,
      httpStatus: result.httpStatus,
      error: result.error,
    };
  }

  /**
   * Concurrency-safe bounded retry processor for non-token, non-OTP status notifications.
   * Uses an atomic UPDATE claim so concurrent workers cannot claim the same delivery row.
   */
  async claimAndProcessDueRetries(workerId: string, batchSize = 5): Promise<{ claimed: number; accepted: number; failed: number }> {
    const cleanWorker = workerId.slice(0, 60);
    await this.db.execute(
      `UPDATE partner_notification_deliveries
          SET claimed_by = ?,
              claimed_at = NOW()
        WHERE status = 'RETRY_SCHEDULED'
          AND retryable = 1
          AND provider_status = 'FAILED'
          AND attempts < max_attempts
          AND next_retry_at <= NOW()
          AND (claimed_at IS NULL OR claimed_at < DATE_SUB(NOW(), INTERVAL 5 MINUTE))
        ORDER BY next_retry_at ASC
        LIMIT ?`,
      [cleanWorker, batchSize],
    );

    const rows = await this.db.query<any>(
      `SELECT d.id, d.application_id, d.template_code, d.priority, d.attempts, d.max_attempts, d.payload_summary_json,
              a.email AS app_email
         FROM partner_notification_deliveries d
         LEFT JOIN partner_applications a ON a.id = d.application_id
        WHERE d.claimed_by = ?
          AND d.status = 'RETRY_SCHEDULED'`,
      [cleanWorker],
    );

    let accepted = 0;
    let failed = 0;
    const brand = this.getBrandOptions();

    for (const row of rows ?? []) {
      // Double-guard: never retry OTPs or token-bearing templates
      if (NON_RETRYABLE_TEMPLATES.has(row.template_code) || !row.app_email) {
        await this.db.execute(
          `UPDATE partner_notification_deliveries
              SET status = 'FAILED', retryable = 0, claimed_by = NULL, claimed_at = NULL, next_retry_at = NULL
            WHERE id = ?`,
          [row.id],
        );
        failed++;
        continue;
      }

      const budget = await this.checkDailyBudget((row.priority as PartnerEmailPriority) || 'STANDARD');
      if (!budget.allowed) {
        await this.db.execute(
          `UPDATE partner_notification_deliveries
              SET next_retry_at = DATE_ADD(NOW(), INTERVAL 60 MINUTE),
                  claimed_by = NULL,
                  claimed_at = NULL,
                  last_error = 'Deferred retry: daily transactional email budget reached.'
            WHERE id = ?`,
          [row.id],
        );
        continue;
      }

      let meta: Record<string, any> = {};
      try {
        meta =
          typeof row.payload_summary_json === 'string'
            ? JSON.parse(row.payload_summary_json)
            : row.payload_summary_json || {};
      } catch {
        meta = {};
      }

      let rendered: RenderedEmailTemplate | null = null;
      if (row.template_code === 'PARTNER_APP_SUBMITTED') {
        rendered = renderPartnerApplicationSubmittedTemplate({
          applicantName: String(meta.applicantName || 'Partner Applicant'),
          referenceCode: String(meta.referenceCode || ''),
          roleTrack: meta.roleTrack === 'BUILDER' ? 'BUILDER' : 'AGENT',
          ...brand,
        });
      } else if (row.template_code === 'PARTNER_KYC_APPROVED' || row.template_code === 'PARTNER_KYC_REJECTED') {
        rendered = renderPartnerKycDecisionTemplate({
          applicantName: String(meta.applicantName || 'Partner Applicant'),
          referenceCode: String(meta.referenceCode || ''),
          decision: row.template_code === 'PARTNER_KYC_APPROVED' ? 'APPROVED' : 'REJECTED',
          reason: meta.reason ? String(meta.reason) : undefined,
          ...brand,
        });
      }

      if (!rendered) {
        await this.db.execute(
          `UPDATE partner_notification_deliveries
              SET status = 'FAILED', retryable = 0, claimed_by = NULL, claimed_at = NULL, next_retry_at = NULL
            WHERE id = ?`,
          [row.id],
        );
        failed++;
        continue;
      }

      const res = await this.emailProvider.send({
        to: row.app_email,
        subject: rendered.subject,
        htmlContent: rendered.htmlContent,
        textContent: rendered.textContent,
        templateCode: rendered.templateCode,
      });

      const nextAttempts = Number(row.attempts) + 1;
      const providerStatus = res.providerStatus ?? (res.status === 'SENT' ? 'ACCEPTED' : 'FAILED');
      const ok = res.status === 'SENT' && providerStatus === 'ACCEPTED';
      const retryAgain = !ok && res.retryable === true && providerStatus === 'FAILED' && nextAttempts < Number(row.max_attempts);

      await this.db.execute(
        `UPDATE partner_notification_deliveries
            SET status = ?,
                provider_status = ?,
                provider_message_id = COALESCE(?, provider_message_id),
                http_status = ?,
                attempts = ?,
                retryable = ?,
                last_error = ?,
                next_retry_at = ?,
                sent_at = ?,
                claimed_by = NULL,
                claimed_at = NULL
          WHERE id = ?`,
        [
          ok ? 'SENT' : retryAgain ? 'RETRY_SCHEDULED' : 'FAILED',
          providerStatus,
          res.messageId ?? null,
          res.httpStatus ?? null,
          nextAttempts,
          retryAgain ? 1 : 0,
          ok ? null : (res.error ?? 'Retry failed.').slice(0, 480),
          retryAgain ? new Date(Date.now() + 30 * 60_000) : null,
          ok ? new Date() : null,
          row.id,
        ],
      );

      if (ok) accepted++;
      else failed++;
    }

    return { claimed: (rows ?? []).length, accepted, failed };
  }
}
