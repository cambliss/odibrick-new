import { AppAccessMode, resolveAppAccessMode } from './access-mode';
import { resolvePartnerAllowedCities } from './partner-cities';

export const DEFAULT_DB_CONNECT_TIMEOUT_MS = 10_000;
export const MIN_DB_CONNECT_TIMEOUT_MS = 1_000;
export const MAX_DB_CONNECT_TIMEOUT_MS = 120_000;

export const DEFAULT_THROTTLE_LIMIT = 600;
export const DEFAULT_AUTH_THROTTLE_LIMIT = 15;
export const DEFAULT_AUTH_ACCOUNT_THROTTLE_LIMIT = 15;
export const PARTNER_MAX_PHOTO_BYTES = 4 * 1024 * 1024; // 4 MiB (Netlify-compatible)

export function resolvePositiveIntEnv(
  name: string,
  raw: string | undefined,
  defaultValue: number,
  min: number,
  max: number,
): number {
  const trimmed = (raw ?? '').trim();
  if (!trimmed) return defaultValue;
  if (!/^\d+$/.test(trimmed)) {
    throw new Error(`FATAL: Invalid ${name} "${raw}". Must be an integer between ${min} and ${max}.`);
  }
  const value = Number(trimmed);
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new Error(`FATAL: Invalid ${name} "${raw}". Must be between ${min} and ${max}.`);
  }
  return value;
}

export function resolveTrustProxy(raw: string | undefined, nodeEnv: string): number | false {
  const trimmed = (raw ?? '').trim().toLowerCase();
  if (!trimmed) {
    return nodeEnv === 'production' ? 1 : 0;
  }
  if (trimmed === 'false') return false;
  if (trimmed === 'true') {
    if (nodeEnv === 'production') {
      throw new Error(
        'FATAL: TRUST_PROXY="true" is unsafe in production because it trusts all client-supplied forwarding headers. ' +
          'Set TRUST_PROXY to the exact integer proxy hop count (e.g. 2 on Render behind Cloudflare).',
      );
    }
    return 1;
  }
  if (!/^\d+$/.test(trimmed)) {
    throw new Error(
      `FATAL: Invalid TRUST_PROXY "${raw}". Must be "false" or an integer hop count between 0 and 10.`,
    );
  }
  const hops = Number(trimmed);
  if (!Number.isSafeInteger(hops) || hops < 0 || hops > 10) {
    throw new Error(`FATAL: Invalid TRUST_PROXY "${raw}". Hop count must be between 0 and 10.`);
  }
  return hops;
}

export function resolveDbConnectTimeoutMs(raw?: string): number {
  const trimmed = (raw ?? '').trim();
  if (!trimmed) return DEFAULT_DB_CONNECT_TIMEOUT_MS;
  if (!/^\d+$/.test(trimmed)) {
    throw new Error(
      `FATAL: Invalid DB_CONNECT_TIMEOUT_MS "${raw}". Must be an integer between ${MIN_DB_CONNECT_TIMEOUT_MS} and ${MAX_DB_CONNECT_TIMEOUT_MS}.`,
    );
  }
  const value = Number(trimmed);
  if (!Number.isSafeInteger(value) || value < MIN_DB_CONNECT_TIMEOUT_MS || value > MAX_DB_CONNECT_TIMEOUT_MS) {
    throw new Error(
      `FATAL: Invalid DB_CONNECT_TIMEOUT_MS "${raw}". Must be between ${MIN_DB_CONNECT_TIMEOUT_MS} and ${MAX_DB_CONNECT_TIMEOUT_MS} ms.`,
    );
  }
  return value;
}

export function resolveDbConnectionLimit(raw?: string): number {
  const trimmed = (raw ?? '').trim();
  if (!trimmed) return 15;
  if (!/^\d+$/.test(trimmed)) {
    throw new Error(`FATAL: Invalid DB_CONNECTION_LIMIT "${raw}". Must be an integer between 1 and 100.`);
  }
  const value = Number(trimmed);
  if (!Number.isSafeInteger(value) || value < 1 || value > 100) {
    throw new Error(`FATAL: Invalid DB_CONNECTION_LIMIT "${raw}". Must be between 1 and 100.`);
  }
  return value;
}

export interface AppConfig {
  env: string;
  host: string;
  port: number;
  prefix: string;
  webUrl: string;
  corsOrigins: string[];
  accessMode: AppAccessMode;
  partnerAllowedCities: string[];
}

export default () => ({
  app: {
    env: process.env.NODE_ENV ?? 'development',
    host: process.env.API_HOST ?? '0.0.0.0',
    port: parseInt(process.env.PORT ?? process.env.API_PORT ?? '4000', 10),
    prefix: process.env.API_PREFIX ?? 'api',
    webUrl: process.env.PUBLIC_WEB_URL ?? 'http://localhost:3000',
    corsOrigins: (process.env.CORS_ORIGINS ?? 'http://localhost:3000')
      .split(',')
      .map((o) => o.trim())
      .filter(Boolean),
    trustProxy: resolveTrustProxy(process.env.TRUST_PROXY, process.env.NODE_ENV ?? 'development'),
    throttleLimit: resolvePositiveIntEnv('THROTTLE_LIMIT', process.env.THROTTLE_LIMIT, DEFAULT_THROTTLE_LIMIT, 10, 10_000),
    authThrottleLimit: resolvePositiveIntEnv('AUTH_THROTTLE_LIMIT', process.env.AUTH_THROTTLE_LIMIT, DEFAULT_AUTH_THROTTLE_LIMIT, 1, 1_000),
    authAccountThrottleLimit: resolvePositiveIntEnv(
      'AUTH_ACCOUNT_THROTTLE_LIMIT',
      process.env.AUTH_ACCOUNT_THROTTLE_LIMIT,
      DEFAULT_AUTH_ACCOUNT_THROTTLE_LIMIT,
      1,
      1_000,
    ),
    accessMode: resolveAppAccessMode(),
    partnerAllowedCities: resolvePartnerAllowedCities(),
  },
  db: {
    host: process.env.DB_HOST ?? '127.0.0.1',
    port: parseInt(process.env.DB_PORT ?? '3306', 10),
    user: process.env.DB_USER ?? 'odibrick',
    password: process.env.DB_PASSWORD ?? '',
    database: process.env.DB_NAME ?? 'odibrick',
    ssl: process.env.DB_SSL === 'true' || process.env.DB_SSL === '1',
    sslCa: process.env.DB_SSL_CA ?? '',
    sslCaCert: process.env.DB_SSL_CA_CERT ?? '',
    connectionLimit: resolveDbConnectionLimit(process.env.DB_CONNECTION_LIMIT),
    connectTimeoutMs: resolveDbConnectTimeoutMs(process.env.DB_CONNECT_TIMEOUT_MS),
    autoRunMigrations: process.env.AUTO_RUN_MIGRATIONS ?? 'false',
  },
  auth: {
    accessSecret: process.env.JWT_ACCESS_SECRET ?? 'dev-access-secret',
    accessTtl: parseInt(process.env.JWT_ACCESS_TTL ?? '900', 10),
    refreshSecret: process.env.JWT_REFRESH_SECRET ?? 'dev-refresh-secret',
    refreshTtlDays: parseInt(process.env.JWT_REFRESH_TTL_DAYS ?? '30', 10),
    pepper: process.env.PASSWORD_PEPPER ?? '',
    fieldKey: process.env.FIELD_ENCRYPTION_KEY ?? '',
    googleClientId: process.env.GOOGLE_CLIENT_ID ?? '',
    googleClientSecret: process.env.GOOGLE_CLIENT_SECRET ?? '',
    googleCallbackUrl: process.env.GOOGLE_CALLBACK_URL ?? '',
  },
  storage: {
    driver: ((process.env.STORAGE_DRIVER ?? 'LOCAL').toUpperCase()) as 'LOCAL' | 'S3',
    localRoot: process.env.STORAGE_LOCAL_ROOT ?? '/var/lib/odibrick/storage',
    signedUrlTtl: parseInt(process.env.SIGNED_URL_TTL ?? '300', 10),
    s3Bucket: process.env.S3_BUCKET ?? '',
    awsRegion: process.env.S3_REGION ?? process.env.AWS_REGION ?? 'auto',
    awsAccessKeyId: process.env.S3_ACCESS_KEY ?? process.env.AWS_ACCESS_KEY_ID ?? '',
    awsSecretAccessKey: process.env.S3_SECRET_KEY ?? process.env.AWS_SECRET_ACCESS_KEY ?? '',
    s3Endpoint: process.env.S3_ENDPOINT ?? '',
    s3ForcePathStyle: process.env.S3_FORCE_PATH_STYLE === 'true' || process.env.S3_FORCE_PATH_STYLE === '1',
  },
  providers: {
    payment: process.env.PAYMENT_PROVIDER ?? 'manual',
    paymentWebhookSecret: process.env.PAYMENT_WEBHOOK_SECRET ?? '',
    video: process.env.VIDEO_PROVIDER ?? 'pending',
    kyc: process.env.KYC_PROVIDER ?? 'manual',
    insurance: process.env.INSURANCE_PROVIDER ?? 'manual',
    email: process.env.NOTIFICATION_EMAIL_PROVIDER ?? 'log',
    sms: process.env.NOTIFICATION_SMS_PROVIDER ?? 'log',
  },
  /**
    * Passport-first KYC . These keys are independent of
    * FIELD_ENCRYPTION_KEY and every auth/OTP secret. No defaults: when a key is
    * missing, KYC submission fails closed (see KycCryptoService).
    * Rotation: set the new key + bumped *_VERSION, move the old key/version into
    * *_PREVIOUS / *_PREVIOUS_VERSION until existing rows are re-keyed.
    */
  kyc: {
    submissionEnabled:
      process.env.KYC_SUBMISSION_ENABLED === 'true' || process.env.KYC_SUBMISSION_ENABLED === '1',
    hmacKey: process.env.KYC_HMAC_KEY ?? '',
    hmacKeyVersion: parseInt(process.env.KYC_HMAC_KEY_VERSION ?? '1', 10),
    hmacKeyPrevious: process.env.KYC_HMAC_KEY_PREVIOUS ?? '',
    hmacKeyPreviousVersion: parseInt(process.env.KYC_HMAC_KEY_PREVIOUS_VERSION ?? '0', 10),
    encryptionKey: process.env.KYC_ENCRYPTION_KEY ?? '',
    encryptionKeyVersion: parseInt(process.env.KYC_ENCRYPTION_KEY_VERSION ?? '1', 10),
    encryptionKeyPrevious: process.env.KYC_ENCRYPTION_KEY_PREVIOUS ?? '',
    encryptionKeyPreviousVersion: parseInt(process.env.KYC_ENCRYPTION_KEY_PREVIOUS_VERSION ?? '0', 10),
    /** IP / user-agent on consent rows: off until the privacy policy approves it. */
    captureConsentMetadata: process.env.KYC_CONSENT_CAPTURE_METADATA === 'true',
    /**
      * Retention is configuration only in no purge job exists and no
      * duration is assumed. Unset (null) means "no automated deletion".
      */
    retention: {
      documentDays: process.env.KYC_DOCUMENT_RETENTION_DAYS
        ? parseInt(process.env.KYC_DOCUMENT_RETENTION_DAYS, 10)
        : null,
      numberDataDays: process.env.KYC_NUMBER_RETENTION_DAYS
        ? parseInt(process.env.KYC_NUMBER_RETENTION_DAYS, 10)
        : null,
    },
  },
  partnerOnboarding: {
    publicEnabled: process.env.PARTNER_PUBLIC_ONBOARDING_ENABLED ?? 'false',
    internalTestingMode: process.env.PARTNER_INTERNAL_TESTING_MODE ?? 'false',
    internalTesterAccessCode: (process.env.PARTNER_INTERNAL_TESTER_ACCESS_CODE ?? '').trim(),
    internalTesterSessionTtlSeconds: resolvePositiveIntEnv(
      'PARTNER_INTERNAL_TESTER_SESSION_TTL_SECONDS',
      process.env.PARTNER_INTERNAL_TESTER_SESSION_TTL_SECONDS,
      7200,
      300,
      28_800,
    ),
    internalTesterEmailAllowlist: (process.env.PARTNER_INTERNAL_TESTER_EMAIL_ALLOWLIST ?? '').trim(),
    submissionEnabled: process.env.PARTNER_ONBOARDING_SUBMISSION_ENABLED,
    otpHmacKey: process.env.OTP_HMAC_KEY ?? '',
    mobileProvider: process.env.MOBILE_VERIFICATION_PROVIDER ?? 'disabled',
    firebaseProjectId: process.env.FIREBASE_PROJECT_ID ?? '',
    firebaseClientEmail: process.env.FIREBASE_CLIENT_EMAIL ?? '',
    firebasePrivateKey: process.env.FIREBASE_PRIVATE_KEY ?? '',
    firebaseAuthEmulatorHost: process.env.FIREBASE_AUTH_EMULATOR_HOST ?? '',
    brevoApiKey: process.env.BREVO_API_KEY ?? '',
    brevoSenderEmail: process.env.BREVO_SENDER_EMAIL ?? 'partners@odibrick.com',
    brevoSenderName: process.env.BREVO_SENDER_NAME ?? 'Odibrick Partner Onboarding',
    brevoApiBaseUrl: (process.env.BREVO_API_BASE_URL ?? 'https://api.brevo.com').trim(),
    brevoTimeoutMs: resolvePositiveIntEnv(
      'BREVO_TIMEOUT_MS',
      process.env.BREVO_TIMEOUT_MS,
      10_000,
      1_000,
      30_000,
    ),
    brevoMaxRetries: resolvePositiveIntEnv(
      'BREVO_MAX_RETRIES',
      process.env.BREVO_MAX_RETRIES,
      2,
      0,
      3,
    ),
    smtpHost: (process.env.SMTP_HOST ?? '').trim(),
    smtpPort: resolvePositiveIntEnv('SMTP_PORT', process.env.SMTP_PORT, 465, 1, 65535),
    smtpSecure: process.env.SMTP_SECURE,
    smtpUser: (process.env.SMTP_USER ?? '').trim(),
    smtpPass: process.env.SMTP_PASS ?? '',
    smtpSenderEmail: (
      process.env.SMTP_SENDER_EMAIL ??
      process.env.SMTP_USER ??
      'partners@odibrick.com'
    ).trim(),
    smtpSenderName: (process.env.SMTP_SENDER_NAME ?? 'Odibrick Partner Onboarding').trim(),
    smtpRejectUnauthorized: process.env.SMTP_TLS_REJECT_UNAUTHORIZED,
    smtpTimeoutMs: resolvePositiveIntEnv(
      'SMTP_TIMEOUT_MS',
      process.env.SMTP_TIMEOUT_MS,
      10_000,
      1_000,
      30_000,
    ),
    partnerSupportEmail: (process.env.PARTNER_SUPPORT_EMAIL ?? 'partners@odibrick.com').trim(),
    // Conservative free-tier safe defaults (Brevo Free Plan = 300/day):
    // 250 account-wide daily budget with 60 reserved for essential KYC/activation emails (190 non-essential OTP/ack).
    transactionalEmailDailyBudget: resolvePositiveIntEnv(
      'TRANSACTIONAL_EMAIL_DAILY_BUDGET',
      process.env.TRANSACTIONAL_EMAIL_DAILY_BUDGET,
      250,
      1,
      100_000,
    ),
    transactionalEmailEssentialReserve: resolvePositiveIntEnv(
      'TRANSACTIONAL_EMAIL_ESSENTIAL_RESERVE',
      process.env.TRANSACTIONAL_EMAIL_ESSENTIAL_RESERVE,
      60,
      0,
      50_000,
    ),
    emailOtpDailyBudget: resolvePositiveIntEnv(
      'EMAIL_OTP_DAILY_BUDGET',
      process.env.EMAIL_OTP_DAILY_BUDGET,
      190,
      1,
      100_000,
    ),
    opsStaffSurfaceEnabled: process.env.PARTNER_OPS_STAFF_SURFACE_ENABLED ?? 'false',
    canonicalWebUrl: (
      process.env.PARTNER_CANONICAL_WEB_URL ??
      process.env.PUBLIC_WEB_URL ??
      'https://odibrick.com'
    ).replace(/\/+$/, ''),
    activationTokenTtlHours: resolvePositiveIntEnv(
      'PARTNER_ACTIVATION_TOKEN_TTL_HOURS',
      process.env.PARTNER_ACTIVATION_TOKEN_TTL_HOURS,
      48,
      1,
      168,
    ),
    kycEnforcementMode: (process.env.PARTNER_KYC_ENFORCEMENT_MODE ?? 'ENFORCED').trim().toUpperCase(),
    clamavHost: (process.env.CLAMAV_HOST ?? '').trim(),
    clamavPort: resolvePositiveIntEnv('CLAMAV_PORT', process.env.CLAMAV_PORT, 3310, 1, 65535),
    clamavTimeoutMs: resolvePositiveIntEnv(
      'CLAMAV_TIMEOUT_MS',
      process.env.CLAMAV_TIMEOUT_MS,
      10_000,
      1000,
      60_000,
    ),
    staffMfaEncryptionKey: (process.env.STAFF_MFA_ENCRYPTION_KEY ?? '').trim(),
    staffMfaChallengeTtlSeconds: resolvePositiveIntEnv(
      'STAFF_MFA_CHALLENGE_TTL_SECONDS',
      process.env.STAFF_MFA_CHALLENGE_TTL_SECONDS,
      300,
      60,
      900,
    ),
    scanWorkerEnabled: process.env.PARTNER_SCAN_WORKER_ENABLED ?? 'false',
    scanWorkerLeaseSeconds: resolvePositiveIntEnv(
      'PARTNER_SCAN_WORKER_LEASE_SECONDS',
      process.env.PARTNER_SCAN_WORKER_LEASE_SECONDS,
      120,
      30,
      600,
    ),
    scanMaxPendingJobs: resolvePositiveIntEnv(
      'PARTNER_SCAN_MAX_PENDING_JOBS',
      process.env.PARTNER_SCAN_MAX_PENDING_JOBS,
      200,
      10,
      10_000,
    ),
    maxDailyApplications: resolvePositiveIntEnv(
      'PARTNER_MAX_DAILY_APPLICATIONS',
      process.env.PARTNER_MAX_DAILY_APPLICATIONS,
      100,
      1,
      10_000,
    ),
  },
});
