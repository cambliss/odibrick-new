/**
 * Production seed protection guard (Phase 8E).
 * Prevents demo accounts or sample properties from ever being seeded into
 * production or PARTNER_ONBOARDING databases, while preserving FULL dev seeding.
 */
const PROD_DB_PATTERN = /(?:^|[_-])(prod|production)(?:$|[_-])/i;
const PROD_DOMAIN_PATTERN = /(?:^|https?:\/\/)(?:www\.)?odibrick\.com(?:\/|$)/i;

function assertSafeSeedEnvironment(env = process.env) {
  const nodeEnv = String(env.NODE_ENV || '').trim().toLowerCase();
  const accessMode = String(env.APP_ACCESS_MODE || 'FULL').trim().toUpperCase();
  const dbName = String(env.DB_NAME || '').trim();
  const publicWebUrl = String(env.PUBLIC_WEB_URL || '').trim();
  const corsOrigins = String(env.CORS_ORIGINS || '').trim();

  if (nodeEnv === 'production') {
    throw new Error('Refusing to run demo seed when NODE_ENV=production.');
  }
  if (accessMode === 'PARTNER_ONBOARDING') {
    throw new Error('Refusing to run demo seed when APP_ACCESS_MODE=PARTNER_ONBOARDING.');
  }
  if (dbName && PROD_DB_PATTERN.test(dbName)) {
    throw new Error(`Refusing to run demo seed against production-named database "${dbName}".`);
  }
  if (PROD_DOMAIN_PATTERN.test(publicWebUrl) || PROD_DOMAIN_PATTERN.test(corsOrigins)) {
    throw new Error('Refusing to run demo seed when PUBLIC_WEB_URL or CORS_ORIGINS references odibrick.com.');
  }
}

module.exports = { assertSafeSeedEnvironment };
