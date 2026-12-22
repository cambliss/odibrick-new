import * as crypto from 'crypto';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  forwardRef,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DatabaseService } from '../../common/database/database.service';
import { StorageService } from '../storage/storage.service';
import { KycCryptoService } from '../kyc/kyc-crypto.service';
import { newPublicId } from '../../common/util/ids';
import { EmailProvider } from '../notifications/email-provider.interface';
import {
  renderPartnerApplicationSubmittedTemplate,
  renderPartnerEmailOtpTemplate,
} from '../notifications/partner-email-templates';
import {
  MobileVerificationProvider,
  normalizeIndianMobileToE164,
} from './mobile-verification.provider';
import {
  ALLOWED_KYC_DOC_SLOTS,
  KYC_MAX_DOCS_PER_SESSION,
  KYC_MAX_TOTAL_BYTES_PER_SESSION,
  KycDocSlot,
  MalwareScanner,
  validateAndScanKycDocument,
} from './partner-document-scanner';
import { PartnerTransactionalEmailService } from './partner-transactional-email.service';
import { PartnerInternalTesterService } from './partner-internal-tester.service';
import { ScanWorkerService } from './scan-worker.service';
import {
  CreateApplicationSessionDto,
  SendEmailOtpDto,
  SubmitPartnerApplicationDto,
  VerifyEmailOtpDto,
  VerifyMobileOtpDto,
} from './partner-onboarding.dto';

export const PARTNER_EMAIL_PROVIDER_TOKEN = 'PARTNER_ONBOARDING_EMAIL_PROVIDER';
export const PARTNER_MOBILE_PROVIDER_TOKEN = 'PARTNER_ONBOARDING_MOBILE_PROVIDER';
export const PARTNER_MALWARE_SCANNER_TOKEN = 'PARTNER_ONBOARDING_MALWARE_SCANNER';

export const APP_SESSION_COOKIE = 'odb_app_sid';
const SESSION_TTL_SECONDS = 2 * 60 * 60; // 2 hours
const EMAIL_OTP_TTL_SECONDS = 5 * 60; // 5 minutes
const EMAIL_OTP_RESEND_COOLDOWN_SECONDS = 60;
const EMAIL_OTP_MAX_ATTEMPTS = 5;
const EMAIL_OTP_PER_EMAIL_HOURLY_LIMIT = 5;
const EMAIL_OTP_PER_IP_HOURLY_LIMIT = 10;
const EMAIL_OTP_GLOBAL_HOURLY_LIMIT = 200;
const SESSION_PER_IP_HOURLY_LIMIT = 15;
const DOC_PENDING_TTL_HOURS = 4;

const PAN_RE = /^[A-Z]{5}[0-9]{4}[A-Z]$/;
const GST_RE = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][0-9A-Z]Z[0-9A-Z]$/;
const SYNTHETIC_CONSENT_VERSION = 'DEV-SYNTHETIC-CONSENT-v1';
const SYNTHETIC_CONSENT_TEXT =
  'Odibrick Partner Onboarding Declaration & Draft Privacy Notice (Synthetic Development Version).';

export interface ActiveSessionRow {
  id: number;
  public_id: string;
  role_track: 'AGENT' | 'BUILDER';
  mobile_e164: string | null;
  mobile_verified_at: Date | string | null;
  email: string | null;
  email_verified_at: Date | string | null;
  expires_at: Date | string;
  consumed_at: Date | string | null;
}

@Injectable()
export class PartnerOnboardingService {
  constructor(
    private readonly db: DatabaseService,
    private readonly config: ConfigService,
    private readonly storage: StorageService,
    @Inject(PARTNER_EMAIL_PROVIDER_TOKEN) private readonly emailProvider: EmailProvider,
    @Inject(PARTNER_MOBILE_PROVIDER_TOKEN) private readonly mobileProvider: MobileVerificationProvider,
    @Inject(PARTNER_MALWARE_SCANNER_TOKEN) private readonly malwareScanner: MalwareScanner,
    @Optional() private readonly kycCrypto?: KycCryptoService,
    @Optional()
    @Inject(forwardRef(() => PartnerTransactionalEmailService))
    private readonly transactionalEmail?: PartnerTransactionalEmailService,
    @Optional() private readonly internalTester?: PartnerInternalTesterService,
    @Optional() private readonly scanWorker?: ScanWorkerService,
  ) {}

  isPublicOnboardingEnabled(): boolean {
    const raw = (this.config.get<string>('partnerOnboarding.publicEnabled') ?? '').trim().toLowerCase();
    return raw === 'true' || raw === '1';
  }

  assertFeatureEnabled(): void {
    if (!this.isPublicOnboardingEnabled()) {
      throw new NotFoundException('Partner onboarding endpoint is not enabled.');
    }
  }

  private getOtpHmacKey(): string {
    const key = (this.config.get<string>('partnerOnboarding.otpHmacKey') ?? '').trim();
    const nodeEnv = this.config.get<string>('app.env') ?? 'development';
    if (!key || key.length < 32) {
      if (nodeEnv === 'production') {
        throw new ServiceUnavailableException(
          'FATAL: OTP_HMAC_KEY (>=32 chars) must be configured in production.',
        );
      }
      return 'dev-only-partner-onboarding-otp-hmac-key-32bytes';
    }
    return key;
  }

  private hmac(scope: string, value: string): string {
    return crypto
      .createHmac('sha256', this.getOtpHmacKey())
      .update(`${scope}:${value}`)
      .digest('hex');
  }

  private sha256(value: string): string {
    return crypto.createHash('sha256').update(value).digest('hex');
  }

  private normalizeEmail(raw: string): string {
    return String(raw ?? '').trim().toLowerCase();
  }

  private hashIp(ip?: string): string {
    return this.hmac('ip', (ip || 'unknown').trim());
  }

  private async loadActiveSession(rawToken: string | undefined): Promise<ActiveSessionRow> {
    if (!rawToken || typeof rawToken !== 'string' || rawToken.length < 32 || rawToken.length > 256) {
      throw new UnauthorizedException('A valid partner application session is required.');
    }
    const tokenHash = this.sha256(rawToken);
    const row = await this.db.one<ActiveSessionRow>(
      `SELECT id, public_id, role_track, mobile_e164, mobile_verified_at, email, email_verified_at, expires_at, consumed_at
         FROM partner_application_sessions
        WHERE session_token_hash = ?
        LIMIT 1`,
      [tokenHash],
    );
    if (!row) {
      throw new UnauthorizedException('Application session not found or expired.');
    }
    if (row.consumed_at) {
      throw new ConflictException('This application session has already been submitted.');
    }
    if (new Date(row.expires_at).getTime() <= Date.now()) {
      throw new UnauthorizedException('Application session has expired. Please start a new session.');
    }
    return row;
  }

  async createSession(
    dto: CreateApplicationSessionDto,
    meta: { ip?: string; userAgent?: string },
  ): Promise<{
    rawToken: string;
    session: {
      publicId: string;
      roleTrack: 'AGENT' | 'BUILDER';
      expiresAt: string;
      mobileVerified: boolean;
      emailVerified: boolean;
    };
  }> {
    this.assertFeatureEnabled();
    const ipHash = this.hashIp(meta.ip);
    const ipCountRow = await this.db.one<{ cnt: number }>(
      `SELECT COUNT(*) AS cnt
         FROM partner_application_sessions
        WHERE created_ip_hash = ?
          AND created_at >= DATE_SUB(NOW(), INTERVAL 1 HOUR)`,
      [ipHash],
    );
    if (Number(ipCountRow?.cnt ?? 0) >= SESSION_PER_IP_HOURLY_LIMIT) {
      throw new HttpException(
        'Too many application sessions started from this network. Please try again later.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    const rawToken = crypto.randomBytes(32).toString('base64url');
    const tokenHash = this.sha256(rawToken);
    const publicId = newPublicId();
    const uaHash = meta.userAgent ? this.sha256(meta.userAgent.slice(0, 300)) : null;
    const expiresAt = new Date(Date.now() + SESSION_TTL_SECONDS * 1000);

    await this.db.execute(
      `INSERT INTO partner_application_sessions
         (public_id, session_token_hash, role_track, created_ip_hash, user_agent_hash, expires_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [publicId, tokenHash, dto.roleTrack, ipHash, uaHash, expiresAt],
    );

    return {
      rawToken,
      session: {
        publicId,
        roleTrack: dto.roleTrack,
        expiresAt: expiresAt.toISOString(),
        mobileVerified: false,
        emailVerified: false,
      },
    };
  }

  async getSessionState(rawToken: string | undefined) {
    this.assertFeatureEnabled();
    const session = await this.loadActiveSession(rawToken);
    const docs = await this.db.query<{
      public_id: string;
      doc_slot: string;
      status: string;
      original_filename: string;
      size_bytes: number;
      malware_scan_status: string;
    }>(
      `SELECT public_id, doc_slot, status, original_filename, size_bytes, malware_scan_status
         FROM partner_application_documents
        WHERE session_id = ? AND status IN ('PENDING','QUARANTINED','VALIDATED')
        ORDER BY id ASC`,
      [session.id],
    );

    return {
      publicId: session.public_id,
      roleTrack: session.role_track,
      expiresAt: new Date(session.expires_at).toISOString(),
      mobileVerified: Boolean(session.mobile_verified_at && session.mobile_e164),
      verifiedMobile: session.mobile_verified_at ? session.mobile_e164 : null,
      emailVerified: Boolean(session.email_verified_at && session.email),
      verifiedEmail: session.email_verified_at ? session.email : null,
      documents: docs.map((d) => ({
        publicId: d.public_id,
        docSlot: d.doc_slot,
        status: d.status,
        filename: d.original_filename,
        sizeBytes: Number(d.size_bytes),
        scanStatus: d.malware_scan_status,
      })),
    };
  }

  async verifyMobile(rawToken: string | undefined, dto: VerifyMobileOtpDto) {
    this.assertFeatureEnabled();
    if (dto.firebaseConsentAccepted !== true) {
      throw new BadRequestException(
        'Consent is required before verifying your mobile number through Firebase.',
      );
    }
    const session = await this.loadActiveSession(rawToken);
    const normalizedMobile = normalizeIndianMobileToE164(dto.mobile);
    if (!normalizedMobile) {
      throw new BadRequestException('Enter a valid Indian (+91) 10-digit mobile number.');
    }

    // Independently verify Firebase ID token (project, issuer, audience, provider=phone, fresh auth_time)
    const verified = await this.mobileProvider.verifyIdToken(dto.firebaseIdToken);
    if (verified.phoneNumber !== normalizedMobile) {
      throw new BadRequestException(
        'Verified mobile number does not match the submitted application mobile number.',
      );
    }

    const phoneHmac = this.hmac('mobile', normalizedMobile);
    const uidHash = this.hmac('firebase-uid', verified.uid);
    const eventKeyHash = this.hmac(
      'fb-phone-v1',
      `${verified.projectId}:${verified.uid}:${verified.authTimeSec}:${verified.phoneNumber}`,
    );

    await this.db.transaction(async (conn) => {
      const [sessRows]: any = await conn.query(
        'SELECT id, consumed_at FROM partner_application_sessions WHERE id = ? FOR UPDATE',
        [session.id],
      );
      if (!sessRows?.length || sessRows[0].consumed_at) {
        throw new ConflictException('Application session is no longer active.');
      }

      // Durable replay protection across sessions and restarts
      try {
        await conn.execute(
          `INSERT INTO partner_mobile_verification_replays
             (event_key_hash, session_id, firebase_uid_hash, phone_hmac, auth_time_sec)
           VALUES (?, ?, ?, ?, ?)`,
          [eventKeyHash, session.id, uidHash, phoneHmac, verified.authTimeSec],
        );
      } catch (err: any) {
        if (err?.code === 'ER_DUP_ENTRY' || err?.errno === 1062) {
          throw new ConflictException(
            'This mobile verification token has already been used. Please request a fresh OTP.',
          );
        }
        throw err;
      }

      await conn.execute(
        `UPDATE partner_application_sessions
            SET mobile_e164 = ?,
                mobile_hmac = ?,
                mobile_verified_at = NOW(),
                firebase_uid_hash = ?,
                firebase_auth_time = FROM_UNIXTIME(?)
          WHERE id = ?`,
        [normalizedMobile, phoneHmac, uidHash, verified.authTimeSec, session.id],
      );
    });

    return {
      verified: true,
      mobileE164: normalizedMobile,
      provider: this.mobileProvider.name,
    };
  }

  async sendEmailOtp(
    rawToken: string | undefined,
    dto: SendEmailOtpDto,
    meta: { ip?: string },
  ) {
    this.assertFeatureEnabled();
    const email = this.normalizeEmail(dto.email);
    this.internalTester?.assertEmailDestinationAllowed(email);
    const session = await this.loadActiveSession(rawToken);
    const emailHmac = this.hmac('email', email);
    const ipHash = this.hashIp(meta.ip);

    // Perform concurrency-safe cooldown, per-email, per-IP, hourly, and conservative daily budget checks
    const otpBudgetCfg = Number(this.config.get<number>('partnerOnboarding.emailOtpDailyBudget') ?? 190);
    const totalDailyBudget = Number(
      this.config.get<number>('partnerOnboarding.transactionalEmailDailyBudget') ?? 250,
    );
    const essentialReserve = Number(
      this.config.get<number>('partnerOnboarding.transactionalEmailEssentialReserve') ?? 60,
    );
    const dailyBudget = Math.min(otpBudgetCfg, Math.max(1, totalDailyBudget - essentialReserve));

    if (this.transactionalEmail) {
      const globalBudget = await this.transactionalEmail.checkDailyBudget('STANDARD');
      if (!globalBudget.allowed) {
        throw new HttpException(
          'Daily email verification capacity reached. Please try again tomorrow.',
          HttpStatus.TOO_MANY_REQUESTS,
        );
      }
    }
    const challengeId = newPublicId();
    const otpCode = String(crypto.randomInt(100000, 1000000));
    const codeHash = this.hmac('email-otp-v1', `${challengeId}:${session.id}:${email}:${otpCode}`);
    const expiresAt = new Date(Date.now() + EMAIL_OTP_TTL_SECONDS * 1000);
    const resendAvailableAt = new Date(Date.now() + EMAIL_OTP_RESEND_COOLDOWN_SECONDS * 1000);

    await this.db.transaction(async (conn) => {
      // Serialize concurrent OTP sends on this session
      await conn.query('SELECT id FROM partner_application_sessions WHERE id = ? FOR UPDATE', [session.id]);

      const [latestRows]: any = await conn.query(
        `SELECT resend_available_at
           FROM partner_application_email_otps
          WHERE session_id = ?
            AND delivery_status IN ('PENDING','SENT')
          ORDER BY id DESC
          LIMIT 1`,
        [session.id],
      );
      const latestSessionOtp = latestRows?.[0];
      if (latestSessionOtp && new Date(latestSessionOtp.resend_available_at).getTime() > Date.now()) {
        const waitSec = Math.ceil(
          (new Date(latestSessionOtp.resend_available_at).getTime() - Date.now()) / 1000,
        );
        throw new HttpException(
          `Please wait ${waitSec} seconds before requesting another email verification code.`,
          HttpStatus.TOO_MANY_REQUESTS,
        );
      }

      const [countRows]: any = await conn.query(
        `SELECT
           SUM(CASE WHEN email_hmac = ? AND created_at >= DATE_SUB(NOW(), INTERVAL 1 HOUR) THEN 1 ELSE 0 END) AS email_cnt,
           SUM(CASE WHEN request_ip_hash = ? AND created_at >= DATE_SUB(NOW(), INTERVAL 1 HOUR) THEN 1 ELSE 0 END) AS ip_cnt,
           SUM(CASE WHEN created_at >= DATE_SUB(NOW(), INTERVAL 1 HOUR) THEN 1 ELSE 0 END) AS global_cnt,
           COUNT(*) AS daily_cnt
         FROM partner_application_email_otps
         WHERE created_at >= DATE_SUB(NOW(), INTERVAL 24 HOUR)
           AND delivery_status IN ('PENDING','SENT')`,
        [emailHmac, ipHash],
      );
      const counts = countRows?.[0];
      if (
        Number(counts?.email_cnt ?? 0) >= EMAIL_OTP_PER_EMAIL_HOURLY_LIMIT ||
        Number(counts?.ip_cnt ?? 0) >= EMAIL_OTP_PER_IP_HOURLY_LIMIT ||
        Number(counts?.global_cnt ?? 0) >= EMAIL_OTP_GLOBAL_HOURLY_LIMIT ||
        Number(counts?.daily_cnt ?? 0) >= dailyBudget
      ) {
        throw new HttpException(
          'Email verification code limit reached. Please try again later.',
          HttpStatus.TOO_MANY_REQUESTS,
        );
      }

      await conn.execute(
        `UPDATE partner_application_email_otps
            SET invalidated_at = NOW()
          WHERE session_id = ?
            AND consumed_at IS NULL
            AND invalidated_at IS NULL`,
        [session.id],
      );
      if (session.email && session.email !== email) {
        await conn.execute(
          `UPDATE partner_application_sessions
              SET email = ?, email_hmac = ?, email_verified_at = NULL
            WHERE id = ?`,
          [email, emailHmac, session.id],
        );
      }
      await conn.execute(
        `INSERT INTO partner_application_email_otps
           (challenge_id, session_id, email, email_hmac, code_hash, attempts, max_attempts, resend_available_at, expires_at, delivery_status, request_ip_hash)
         VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?, 'PENDING', ?)`,
        [
          challengeId,
          session.id,
          email,
          emailHmac,
          codeHash,
          EMAIL_OTP_MAX_ATTEMPTS,
          resendAvailableAt,
          expiresAt,
          ipHash,
        ],
      );
    });

    // Deliver via configured provider (Brevo in prod, Mock in isolated tests, Disabled fails closed)
    const rendered = renderPartnerEmailOtpTemplate({
      otpCode,
      expiresMinutes: 5,
      roleTrack: session.role_track,
      canonicalWebUrl:
        this.config.get<string>('partnerOnboarding.canonicalWebUrl') || 'https://odibrick.com',
      supportEmail:
        this.config.get<string>('partnerOnboarding.partnerSupportEmail') || 'partners@odibrick.com',
    });

    let accepted = false;
    let providerName = this.emailProvider.name;
    let providerMessageId: string | null = null;
    if (this.transactionalEmail) {
      const outcome = await this.transactionalEmail.dispatchTrackedEmail({
        sessionId: session.id,
        idempotencyKey: `email_otp:${challengeId}`,
        priority: 'STANDARD',
        recipientEmail: email,
        recipientHmac: emailHmac,
        rendered,
        tags: ['partner-onboarding', 'email-otp'],
        allowScheduledRetry: false,
      });
      accepted = outcome.accepted;
      providerName = outcome.provider;
      providerMessageId = outcome.messageId ?? null;
    } else {
      const delivery = await this.emailProvider.send({
        to: email,
        subject: rendered.subject,
        htmlContent: rendered.htmlContent,
        textContent: rendered.textContent,
        templateCode: rendered.templateCode,
        tags: ['partner-onboarding', 'email-otp'],
      });
      accepted = delivery.status === 'SENT';
      providerName = delivery.provider;
      providerMessageId = delivery.messageId ?? null;
    }

    if (!accepted) {
      await this.db.execute(
        `UPDATE partner_application_email_otps
            SET delivery_status = 'FAILED',
                delivery_provider = ?,
                invalidated_at = NOW()
          WHERE challenge_id = ?`,
        [providerName, challengeId],
      );
      throw new ServiceUnavailableException(
        'Unable to send verification email right now. Please try again shortly.',
      );
    }

    await this.db.execute(
      `UPDATE partner_application_email_otps
          SET delivery_status = 'SENT',
              delivery_provider = ?,
              provider_message_id = ?
        WHERE challenge_id = ?`,
      [providerName, providerMessageId, challengeId],
    );

    // Generic anti-enumeration response - never leaks OTP or existing account state
    return {
      sent: true,
      expiresInSeconds: EMAIL_OTP_TTL_SECONDS,
      resendCooldownSeconds: EMAIL_OTP_RESEND_COOLDOWN_SECONDS,
    };
  }

  async verifyEmailOtp(rawToken: string | undefined, dto: VerifyEmailOtpDto) {
    this.assertFeatureEnabled();
    const email = this.normalizeEmail(dto.email);
    this.internalTester?.assertEmailDestinationAllowed(email);
    const session = await this.loadActiveSession(rawToken);
    const emailHmac = this.hmac('email', email);

    await this.db.transaction(async (conn) => {
      const [rows]: any = await conn.query(
        `SELECT id, challenge_id, code_hash, attempts, max_attempts, expires_at, consumed_at, invalidated_at, delivery_status
           FROM partner_application_email_otps
          WHERE session_id = ?
            AND email_hmac = ?
            AND delivery_status = 'SENT'
            AND consumed_at IS NULL
            AND invalidated_at IS NULL
          ORDER BY id DESC
          LIMIT 1
          FOR UPDATE`,
        [session.id, emailHmac],
      );

      if (!rows?.length) {
        throw new BadRequestException('Verification code is invalid or expired.');
      }

      const challenge = rows[0];
      if (new Date(challenge.expires_at).getTime() <= Date.now()) {
        await conn.execute(
          'UPDATE partner_application_email_otps SET invalidated_at = NOW() WHERE id = ?',
          [challenge.id],
        );
        throw new BadRequestException('Verification code has expired. Request a new code.');
      }

      const currentAttempts = Number(challenge.attempts);
      const maxAttempts = Number(challenge.max_attempts);
      if (currentAttempts >= maxAttempts) {
        await conn.execute(
          'UPDATE partner_application_email_otps SET invalidated_at = NOW() WHERE id = ?',
          [challenge.id],
        );
        throw new HttpException(
          'Maximum verification attempts exceeded. Please request a new code.',
          HttpStatus.TOO_MANY_REQUESTS,
        );
      }

      // Increment attempt counter transactionally BEFORE checking hash
      const nextAttempts = currentAttempts + 1;
      await conn.execute(
        'UPDATE partner_application_email_otps SET attempts = ? WHERE id = ?',
        [nextAttempts, challenge.id],
      );

      const expectedHash = this.hmac(
        'email-otp-v1',
        `${challenge.challenge_id}:${session.id}:${email}:${dto.code}`,
      );
      const a = Buffer.from(String(challenge.code_hash), 'hex');
      const b = Buffer.from(expectedHash, 'hex');
      const match = a.length === b.length && crypto.timingSafeEqual(a, b);

      if (!match) {
        if (nextAttempts >= maxAttempts) {
          await conn.execute(
            'UPDATE partner_application_email_otps SET invalidated_at = NOW() WHERE id = ?',
            [challenge.id],
          );
        }
        throw new BadRequestException('Verification code is invalid or expired.');
      }

      await conn.execute(
        'UPDATE partner_application_email_otps SET consumed_at = NOW() WHERE id = ?',
        [challenge.id],
      );
      await conn.execute(
        `UPDATE partner_application_sessions
            SET email = ?, email_hmac = ?, email_verified_at = NOW()
          WHERE id = ?`,
        [email, emailHmac, session.id],
      );
    });

    return {
      verified: true,
      email,
    };
  }

  async uploadDocument(
    rawToken: string | undefined,
    docSlotRaw: string,
    file: Express.Multer.File,
  ) {
    this.assertFeatureEnabled();
    this.internalTester?.assertSubmissionEnabled();
    const session = await this.loadActiveSession(rawToken);
    if (!ALLOWED_KYC_DOC_SLOTS.includes(docSlotRaw as KycDocSlot)) {
      throw new BadRequestException('Invalid supporting document slot.');
    }
    const docSlot = docSlotRaw as KycDocSlot;

    const validated = await validateAndScanKycDocument(file, this.malwareScanner);

    // Enforce per-session document count & cumulative byte limits
    const usage = await this.db.one<{ cnt: number; total_bytes: number }>(
      `SELECT COUNT(*) AS cnt, COALESCE(SUM(size_bytes), 0) AS total_bytes
         FROM partner_application_documents
        WHERE session_id = ?
          AND status IN ('PENDING','QUARANTINED','VALIDATED')`,
      [session.id],
    );
    if (Number(usage?.cnt ?? 0) >= KYC_MAX_DOCS_PER_SESSION) {
      throw new BadRequestException(
        `Maximum of ${KYC_MAX_DOCS_PER_SESSION} supporting documents allowed per application.`,
      );
    }
    if (Number(usage?.total_bytes ?? 0) + validated.sizeBytes > KYC_MAX_TOTAL_BYTES_PER_SESSION) {
      throw new BadRequestException('Cumulative document upload size limit (24 MiB) exceeded.');
    }

    // Store under private KYC namespace (distinct from private-properties/)
    const prefix = `private-kyc-applications/${session.public_id}/${docSlot}`;
    const stored = await this.storage.store(file, prefix);
    const publicId = newPublicId();
    const expiresAt = new Date(Date.now() + DOC_PENDING_TTL_HOURS * 3600 * 1000);
    const asyncWorkerMode = Boolean(this.scanWorker?.isWorkerEnabled()) && validated.scan.status !== 'CLEAN';
    const docStatus = validated.scan.status === 'CLEAN' ? 'VALIDATED' : 'QUARANTINED';
    const initialScanStatus = asyncWorkerMode ? 'PENDING' : validated.scan.status;
    const initialScanDetail = asyncWorkerMode
      ? 'Queued for asynchronous antivirus scan by private worker.'
      : validated.scan.detail;
    const safeFilename = (file.originalname || `document${validated.extension}`).slice(0, 255);
    let scanJobId: number | null = null;

    try {
      await this.db.transaction(async (conn) => {
        const [priorDocs]: any = await conn.query(
          `SELECT id
             FROM partner_application_documents
            WHERE session_id = ?
              AND doc_slot = ?
              AND status IN ('PENDING','QUARANTINED','VALIDATED')
            FOR UPDATE`,
          [session.id, docSlot],
        );
        const priorIds = (priorDocs ?? []).map((r: any) => Number(r.id));

        // Mark any prior document in the same slot as REPLACED and supersede its pending scan jobs
        if (priorIds.length > 0) {
          await conn.execute(
            `UPDATE partner_application_documents
                SET status = 'REPLACED'
              WHERE session_id = ?
                AND doc_slot = ?
                AND status IN ('PENDING','QUARANTINED','VALIDATED')`,
            [session.id, docSlot],
          );
          if (this.scanWorker) {
            await this.scanWorker.supersedeJobsForDocumentsInTx(conn, priorIds);
          }
        }

        const [docRes]: any = await conn.execute(
          `INSERT INTO partner_application_documents
             (public_id, session_id, doc_slot, status, storage_key, original_filename, detected_mime, size_bytes, sha256, scanned_sha256, scanned_at, malware_scan_status, malware_scan_detail, expires_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            publicId,
            session.id,
            docSlot,
            docStatus,
            stored.storageKey,
            safeFilename,
            validated.detectedMime,
            validated.sizeBytes,
            validated.sha256,
            validated.scan.status === 'CLEAN' ? validated.sha256 : null,
            validated.scan.status === 'CLEAN' ? new Date() : null,
            initialScanStatus,
            initialScanDetail,
            expiresAt,
          ],
        );
        const docId = Number(docRes.insertId);

        if (asyncWorkerMode && this.scanWorker) {
          const queued = await this.scanWorker.enqueueDocumentScanJobInTx(
            conn,
            docId,
            null,
            validated.sha256,
          );
          scanJobId = queued.jobId;
        }
      });
    } catch (err) {
      // Prevent orphaned private R2 object if DB persistence or scan queue capacity check fails
      await this.storage.remove(stored.storageKey).catch(() => {
        // Storage cleanup failure is non-fatal to rollback; orphan sweep handles residual objects
      });
      throw err;
    }

    return {
      publicId,
      docSlot,
      status: docStatus,
      scanStatus: initialScanStatus,
      ...(scanJobId !== null ? { scanJobId } : {}),
      filename: safeFilename,
      sizeBytes: validated.sizeBytes,
      sha256: validated.sha256,
    };
  }

  async deleteDocument(rawToken: string | undefined, docPublicId: string) {
    this.assertFeatureEnabled();
    const session = await this.loadActiveSession(rawToken);
    const doc = await this.db.one<{ id: number; session_id: number; storage_key: string; status: string }>(
      `SELECT id, session_id, storage_key, status
         FROM partner_application_documents
        WHERE public_id = ?
        LIMIT 1`,
      [docPublicId],
    );
    if (!doc || Number(doc.session_id) !== Number(session.id)) {
      throw new NotFoundException('Supporting document not found.');
    }
    if (doc.status === 'ATTACHED') {
      throw new ConflictException('Attached documents cannot be removed after submission.');
    }
    await this.db.transaction(async (conn) => {
      await conn.execute(
        `UPDATE partner_application_documents
            SET status = 'DELETED', deleted_at = NOW()
          WHERE id = ?`,
        [doc.id],
      );
      if (this.scanWorker) {
        await this.scanWorker.supersedeJobsForDocumentsInTx(conn, [Number(doc.id)]);
      }
    });
    try {
      await this.storage.remove(doc.storage_key);
    } catch {
      // Logical deletion already recorded; orphan sweep retries physical removal
    }
    return { deleted: true, publicId: docPublicId };
  }

  async submitApplication(rawToken: string | undefined, dto: SubmitPartnerApplicationDto) {
    this.assertFeatureEnabled();
    this.internalTester?.assertSubmissionEnabled();
    const session = await this.loadActiveSession(rawToken);
    const maxDailyApps = Number(
      this.config.get<number>('partnerOnboarding.maxDailyApplications') ?? 100,
    );
    const dailyAppRow = await this.db.one<{ cnt: number }>(
      `SELECT COUNT(*) AS cnt FROM partner_applications WHERE submitted_at >= DATE_SUB(NOW(), INTERVAL 24 HOUR)`,
    );
    if (Number(dailyAppRow?.cnt ?? 0) >= maxDailyApps) {
      throw new HttpException(
        'Daily partner application submission capacity reached. Please try again tomorrow.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    const normalizedMobile = normalizeIndianMobileToE164(dto.mobile);
    if (!normalizedMobile) {
      throw new BadRequestException('Enter a valid Indian (+91) 10-digit mobile number.');
    }
    const email = this.normalizeEmail(dto.email);

    // Validate conditional business, regulatory & declaration rules
    const panClean = dto.pan?.trim().toUpperCase() || null;
    if (panClean && !PAN_RE.test(panClean)) {
      throw new BadRequestException('Enter a valid 10-character PAN.');
    }
    const gstClean = dto.gst?.trim().toUpperCase() || null;
    if (gstClean && !GST_RE.test(gstClean)) {
      throw new BadRequestException('Enter a valid 15-character GSTIN.');
    }
    if (dto.reraStatus === 'Registered') {
      if (!dto.reraNo?.trim()) throw new BadRequestException('RERA registration number is required.');
      if (!dto.reraState?.trim()) throw new BadRequestException('RERA issuing state is required.');
    } else if (!dto.reraExplanation?.trim()) {
      throw new BadRequestException('RERA explanation or application reference is required.');
    }
    if (session.role_track === 'BUILDER' && !dto.project?.trim()) {
      throw new BadRequestException('Project name(s) are required for Builder applications.');
    }
    if (dto.declare !== true || dto.consent !== true) {
      throw new BadRequestException('Applicant declaration and privacy consent are required.');
    }

    const nodeEnv = this.config.get<string>('app.env') ?? 'development';
    const consentVersion = (dto.consentVersion || SYNTHETIC_CONSENT_VERSION).trim();
    if (nodeEnv === 'production' && consentVersion.includes('SYNTHETIC')) {
      throw new ForbiddenException('Synthetic placeholder consent version is not permitted in production.');
    }
    const consentTextSha = this.sha256(`${consentVersion}:${SYNTHETIC_CONSENT_TEXT}`);

    const emailHmac = this.hmac('email', email);
    const mobileHmac = this.hmac('mobile', normalizedMobile);
    const panHmac = panClean ? this.hmac('pan', panClean) : null;
    const panLast4 = panClean ? panClean.slice(-4) : null;
    let panEnc: Buffer | null = null;
    let mobileEnc: Buffer | null = null;
    let emailEnc: Buffer | null = null;
    if (this.kycCrypto && this.kycCrypto.isConfigured()) {
      try {
        if (panClean) panEnc = this.kycCrypto.encryptNumber(panClean).value;
        mobileEnc = this.kycCrypto.encryptNumber(normalizedMobile).value;
        emailEnc = this.kycCrypto.encryptNumber(email).value;
      } catch {
        // Optional encryption keys may be absent in synthetic test environments
      }
    }

    const year = new Date().getFullYear();
    const referenceCode = `ODB-PART-${year}-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;

    let applicationId = 0;

    await this.db.transaction(async (conn) => {
      // 1. Lock session FOR UPDATE to prevent concurrent duplicate submissions
      const [sessRows]: any = await conn.query(
        `SELECT id, role_track, mobile_e164, mobile_verified_at, email, email_verified_at, expires_at, consumed_at
           FROM partner_application_sessions
          WHERE id = ?
          FOR UPDATE`,
        [session.id],
      );
      if (!sessRows?.length) {
        throw new UnauthorizedException('Application session not found.');
      }
      const locked = sessRows[0];
      if (locked.consumed_at) {
        throw new ConflictException('This application has already been submitted.');
      }
      if (new Date(locked.expires_at).getTime() <= Date.now()) {
        throw new UnauthorizedException('Application session has expired.');
      }

      // 2. Enforce BOTH contact verifications are present AND match exact submitted contacts
      if (!locked.mobile_verified_at || locked.mobile_e164 !== normalizedMobile) {
        throw new BadRequestException(
          'Mobile number must be verified via OTP before submitting your application.',
        );
      }
      if (!locked.email_verified_at || locked.email !== email) {
        throw new BadRequestException(
          'Business email must be verified via OTP before submitting your application.',
        );
      }

      // 3. Verify required documents exist on THIS session (never cross-session)
      const [docs]: any = await conn.query(
        `SELECT id, doc_slot, status, malware_scan_status, sha256
           FROM partner_application_documents
          WHERE session_id = ?
            AND status IN ('QUARANTINED','VALIDATED')
          FOR UPDATE`,
        [session.id],
      );
      const slotSet = new Set<string>((docs ?? []).map((d: any) => d.doc_slot));
      if (!slotSet.has('identityFile') || !slotSet.has('addressFile')) {
        throw new BadRequestException(
          'Identity proof and address proof documents must be uploaded before submission.',
        );
      }
      if (dto.reraStatus === 'Registered' && !slotSet.has('reraFile')) {
        throw new BadRequestException('RERA certificate must be uploaded when RERA status is Registered.');
      }
      if ((docs ?? []).some((d: any) => d.malware_scan_status === 'INFECTED')) {
        throw new BadRequestException('An uploaded document failed security screening.');
      }

      // 4. Silent duplicate detection (never leaks existing account status to applicant)
      const [dupRows]: any = await conn.query(
        `SELECT id FROM partner_applications
          WHERE (email_hmac = ? OR mobile_hmac = ? ${panHmac ? 'OR pan_hmac = ?' : ''})
            AND status NOT IN ('WITHDRAWN','KYC_REJECTED')
          LIMIT 1`,
        panHmac ? [emailHmac, mobileHmac, panHmac] : [emailHmac, mobileHmac],
      );
      const duplicateFlag = dupRows?.length > 0 ? 1 : 0;

      // 5. Insert partner_applications (NO users row, NO role assignment, NO partner grant!)
      const [appRes]: any = await conn.execute(
        `INSERT INTO partner_applications (
           reference_code, session_id, role_track, status,
           full_name, designation, mobile_e164, mobile_hmac, mobile_enc, mobile_verified_at,
           email, email_hmac, email_enc, email_verified_at, contact_address,
           business_name, entity_constitution, registration_no,
           pan_hmac, pan_enc, pan_last4, gstin, office_address, website,
           operating_cities_json, localities, listing_categories_json,
           experience_years, approx_listings, additional_notes,
           rera_status, rera_number, rera_state, rera_expiry, rera_extra, rera_explanation,
           project_names, authority_details, id_type,
           consent_version, consent_text_sha256, declaration_accepted_at, privacy_accepted_at,
           signatory_name, signed_date, duplicate_flag
         ) VALUES (
           ?, ?, ?, 'SUBMITTED',
           ?, ?, ?, ?, ?, ?,
           ?, ?, ?, ?, ?,
           ?, ?, ?,
           ?, ?, ?, ?, ?, ?,
           ?, ?, ?,
           ?, ?, ?,
           ?, ?, ?, ?, ?, ?,
           ?, ?, ?,
           ?, ?, NOW(), NOW(),
           ?, ?, ?
         )`,
        [
          referenceCode,
          session.id,
          locked.role_track,
          dto.fullName.trim(),
          dto.designation?.trim() || null,
          normalizedMobile,
          mobileHmac,
          mobileEnc,
          locked.mobile_verified_at,
          email,
          emailHmac,
          emailEnc,
          locked.email_verified_at,
          dto.contactAddress.trim(),
          dto.businessName?.trim() || null,
          dto.entity,
          dto.registration?.trim() || null,
          panHmac,
          panEnc,
          panLast4,
          gstClean,
          dto.office?.trim() || null,
          dto.website?.trim() || null,
          JSON.stringify(Array.from(new Set(dto.cities))),
          dto.localities?.trim() || null,
          JSON.stringify(Array.from(new Set(dto.categories))),
          dto.experience ?? null,
          dto.listings ?? null,
          dto.notes?.trim() || null,
          dto.reraStatus,
          dto.reraStatus === 'Registered' ? dto.reraNo?.trim() || null : null,
          dto.reraStatus === 'Registered' ? dto.reraState?.trim() || null : null,
          dto.reraStatus === 'Registered' && dto.reraExpiry ? dto.reraExpiry : null,
          dto.reraStatus === 'Registered' ? dto.extraRera?.trim() || null : null,
          dto.reraStatus !== 'Registered' ? dto.reraExplanation?.trim() || null : null,
          locked.role_track === 'BUILDER' ? dto.project?.trim() || null : null,
          dto.authority?.trim() || null,
          dto.idType,
          consentVersion,
          consentTextSha,
          dto.signName.trim(),
          dto.signDate,
          duplicateFlag,
        ],
      );
      applicationId = Number(appRes.insertId);

      // 6. Atomically link documents to application WITHOUT promoting QUARANTINED docs to ATTACHED/approved evidence
      await conn.execute(
        `UPDATE partner_application_documents
            SET application_id = ?,
                status = CASE WHEN malware_scan_status = 'CLEAN' THEN 'ATTACHED' ELSE 'QUARANTINED' END,
                attached_at = NOW(),
                retention_until = DATE_ADD(NOW(), INTERVAL 365 DAY)
          WHERE session_id = ?
            AND status IN ('QUARANTINED','VALIDATED')`,
        [applicationId, session.id],
      );

      // Associate queued scan jobs with the submitted application and ensure every eligible unscanned doc has a durable job
      if (this.scanWorker?.isWorkerEnabled() && (docs ?? []).length > 0) {
        const docIds = (docs ?? []).map((d: any) => Number(d.id));
        await this.scanWorker.attachApplicationToDocumentJobsInTx(conn, docIds, applicationId);
        for (const d of docs ?? []) {
          if (
            d.malware_scan_status !== 'CLEAN' &&
            d.malware_scan_status !== 'INFECTED' &&
            d.status !== 'REPLACED' &&
            d.status !== 'DELETED'
          ) {
            await this.scanWorker.enqueueDocumentScanJobInTx(
              conn,
              Number(d.id),
              applicationId,
              d.sha256,
            );
            if (d.malware_scan_status !== 'PENDING' && d.malware_scan_status !== 'SCANNING') {
              await conn.execute(
                `UPDATE partner_application_documents
                    SET malware_scan_status = 'PENDING',
                        malware_scan_detail = 'Queued for asynchronous antivirus scan by private worker.'
                  WHERE id = ?`,
                [d.id],
              );
            }
          }
        }
      }

      await conn.execute(
        `INSERT INTO partner_application_revisions
           (application_id, revision_no, actor_type, from_status, to_status, notes)
         VALUES (?, 1, 'APPLICANT', 'DRAFT', 'SUBMITTED', 'Initial partner KYC application submission')`,
        [applicationId],
      );

      await conn.execute(
        'UPDATE partner_application_sessions SET consumed_at = NOW() WHERE id = ?',
        [session.id],
      );

      await conn.execute(
        `INSERT INTO audit_logs (actor_id, actor_role, action, object_type, object_id, result, metadata)
         VALUES (NULL, 'APPLICANT', 'partner_application.submitted', 'partner_application', ?, 'SUCCESS', ?)`,
        [
          applicationId,
          JSON.stringify({
            referenceCode,
            roleTrack: locked.role_track,
            documentCount: (docs ?? []).length,
            duplicateFlag: Boolean(duplicateFlag),
          }),
        ],
      );
    });

    // 7. Dispatch acknowledgement email AFTER commit (failure never duplicates or rolls back application)
    const rendered = renderPartnerApplicationSubmittedTemplate({
      applicantName: dto.fullName.trim(),
      referenceCode,
      roleTrack: session.role_track,
      canonicalWebUrl:
        this.config.get<string>('partnerOnboarding.canonicalWebUrl') || 'https://odibrick.com',
      supportEmail:
        this.config.get<string>('partnerOnboarding.partnerSupportEmail') || 'partners@odibrick.com',
    });

    let acknowledgementSent = false;
    if (this.transactionalEmail) {
      const outcome = await this.transactionalEmail.dispatchTrackedEmail({
        applicationId,
        sessionId: session.id,
        idempotencyKey: `app_submitted:${applicationId}`,
        priority: 'STANDARD',
        recipientEmail: email,
        recipientHmac: emailHmac,
        rendered,
        tags: ['partner-onboarding', 'application-ack'],
        allowScheduledRetry: true,
        safeRetrySummary: {
          applicantName: dto.fullName.trim(),
          referenceCode,
          roleTrack: session.role_track,
        },
      });
      acknowledgementSent = outcome.accepted;
    } else {
      const ackDelivery = await this.emailProvider.send({
        to: email,
        subject: rendered.subject,
        htmlContent: rendered.htmlContent,
        textContent: rendered.textContent,
        templateCode: rendered.templateCode,
        tags: ['partner-onboarding', 'application-ack'],
      });
      acknowledgementSent = ackDelivery.status === 'SENT';

      await this.db.execute(
        `INSERT INTO partner_notification_deliveries
           (application_id, session_id, template_code, channel, recipient_hmac, status, provider, provider_message_id, attempts, last_error, next_retry_at, sent_at)
         VALUES (?, ?, ?, 'EMAIL', ?, ?, ?, ?, 1, ?, ?, ?)`,
        [
          applicationId,
          session.id,
          rendered.templateCode,
          emailHmac,
          acknowledgementSent ? 'SENT' : 'RETRY_SCHEDULED',
          ackDelivery.provider,
          ackDelivery.messageId ?? null,
          ackDelivery.error ?? null,
          acknowledgementSent ? null : new Date(Date.now() + 15 * 60 * 1000),
          acknowledgementSent ? new Date() : null,
        ],
      );
    }

    return {
      submitted: true,
      referenceCode,
      status: 'SUBMITTED',
      roleTrack: session.role_track,
      acknowledgementSent,
      message:
        'Application received for internal KYC review. Account activation follows KYC approval and administrator sign-off.',
    };
  }

  /** Cleanup helper for expired unattached KYC uploads (safe to invoke from scheduled maintenance) */
  async cleanupExpiredOrphanDocuments(limit = 50): Promise<{ cleaned: number }> {
    const expired = await this.db.query<{ id: number; storage_key: string }>(
      `SELECT id, storage_key
         FROM partner_application_documents
        WHERE application_id IS NULL
          AND status IN ('PENDING','QUARANTINED','VALIDATED','REPLACED')
          AND expires_at <= NOW()
        LIMIT ?`,
      [limit],
    );
    let cleaned = 0;
    for (const row of expired) {
      await this.db.execute(
        `UPDATE partner_application_documents SET status = 'DELETED', deleted_at = NOW() WHERE id = ?`,
        [row.id],
      );
      try {
        await this.storage.remove(row.storage_key);
      } catch {
        // Storage object may already be absent
      }
      cleaned += 1;
    }
    return { cleaned };
  }
}
