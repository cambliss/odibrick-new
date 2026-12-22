import * as crypto from 'crypto';
import * as fs from 'fs';
import * as mysql from 'mysql2/promise';
import { resolveDbConnectTimeoutMs } from '../config/configuration';

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

/**
  * Builds a strict TLS 1.2+ MySQL connection configuration for break-glass operations.
  * Refuses unencrypted connections to non-loopback (remote) hosts with no insecure fallback.
  */
export function buildBreakGlassDbConnectionConfig(
  env: Record<string, string | undefined>,
): mysql.ConnectionOptions {
  const host = (env.DB_HOST ?? '127.0.0.1').trim() || '127.0.0.1';
  const port = Number(env.DB_PORT || 3306);
  const isRemote = !LOOPBACK_HOSTS.has(host.toLowerCase());
  const sslRequested = env.DB_SSL === 'true' || env.DB_SSL === '1';

  if (isRemote && !sslRequested) {
    throw new Error(
      `FATAL: Refusing unencrypted break-glass connection to remote database host "${host}". Set DB_SSL=true.`,
    );
  }

  let ssl: (mysql.SslOptions & { verifyIdentity?: boolean }) | undefined;
  if (sslRequested) {
    const caFromEnv = (env.DB_SSL_CA_CERT ?? '').trim();
    const caPath = (env.DB_SSL_CA ?? '').trim();
    const ca = caFromEnv
      ? caFromEnv.replace(/\\n/g, '\n')
      : caPath
        ? (() => {
            if (!fs.existsSync(caPath)) {
              throw new Error(`FATAL: DB_SSL_CA file not found: ${caPath}`);
            }
            return fs.readFileSync(caPath, 'utf8');
          })()
        : undefined;

    ssl = {
      minVersion: 'TLSv1.2',
      rejectUnauthorized: true,
      verifyIdentity: true,
      ...(ca ? { ca } : {}),
    };
  }

  return {
    host,
    port,
    user: env.DB_USER || 'root',
    password: env.DB_PASSWORD || '',
    database: env.DB_NAME || 'odibrick',
    connectTimeout: resolveDbConnectTimeoutMs(env.DB_CONNECT_TIMEOUT_MS),
    ...(ssl ? { ssl } : {}),
  };
}

/**
  * Audited Break-Glass CLI for SUPER_ADMIN (and bootstrap staff) MFA enrollment authorization & reset.
  *
  * Usage (operator terminal only; never expose output in logs/tickets):
  * npx ts-node apps/api/src/scripts/staff-mfa-break-glass.ts \
  * action=authorize-enrollment|reset \
  * email=superadmin@odibrick.com \
  * reason="Incident ticket #INC-1234 verified out-of-band"
  *
  * Required env: DB_HOST, DB_PORT, DB_USER, DB_PASSWORD, DB_NAME, STAFF_MFA_ENCRYPTION_KEY
  */
function parseArgs(argv: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const arg of argv) {
    if (arg.startsWith('--')) {
      const idx = arg.indexOf('=');
      if (idx > 2) out[arg.slice(2, idx)] = arg.slice(idx + 1);
    }
  }
  return out;
}

function generateAuthCode(): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = crypto.randomBytes(16);
  let raw = '';
  for (let i = 0; i < 16; i++) raw += alphabet[bytes[i] % alphabet.length];
  return `${raw.slice(0, 4)}-${raw.slice(4, 8)}-${raw.slice(8, 12)}-${raw.slice(12, 16)}`;
}

export async function runBreakGlassOperation(opts: {
  conn: mysql.Connection;
  staffMfaEncryptionKey: string;
  action: 'authorize-enrollment' | 'reset';
  email: string;
  reason: string;
  ttlMinutes?: number;
}) {
  if (!opts.staffMfaEncryptionKey || opts.staffMfaEncryptionKey.trim().length < 32) {
    throw new Error('STAFF_MFA_ENCRYPTION_KEY (>=32 chars) is required.');
  }
  const cleanEmail = opts.email.trim().toLowerCase();
  const cleanReason = opts.reason.trim();
  if (cleanReason.length < 10) {
    throw new Error('A detailed audit reason (>=10 chars) is required.');
  }

  const key = crypto.createHash('sha256').update(opts.staffMfaEncryptionKey.trim(), 'utf8').digest();
  const rawCode = generateAuthCode();
  const normCode = rawCode.replace(/[^A-Z0-9]/g, '');
  const expiresAt = new Date(Date.now() + (opts.ttlMinutes ?? 30) * 60_000);

  await opts.conn.beginTransaction();
  try {
    const [uRows]: any = await opts.conn.query(
      `SELECT u.id, u.email, u.status, GROUP_CONCAT(DISTINCT r.code) AS roles_csv
         FROM users u
         LEFT JOIN user_roles ur ON ur.user_id = u.id
         LEFT JOIN roles r ON r.id = ur.role_id
        WHERE u.email = ? AND u.deleted_at IS NULL
        GROUP BY u.id
        FOR UPDATE`,
      [cleanEmail],
    );
    if (!uRows?.length) throw new Error(`Active staff user not found for email: ${cleanEmail}`);
    const user = uRows[0];
    const roles = String(user.roles_csv ?? '').split(',').filter(Boolean);
    if (!roles.some((r) => ['SUPER_ADMIN', 'ADMIN', 'KYC_TEAM'].includes(r))) {
      throw new Error(`Account ${cleanEmail} does not hold an internal staff role.`);
    }

    const authHash = crypto
      .createHmac('sha256', key)
      .update(`enroll-auth:${user.id}:${normCode}`)
      .digest('hex');

    if (opts.action === 'reset') {
      await opts.conn.execute(
        `INSERT INTO staff_mfa_credentials (user_id, totp_secret_enc, key_version, status, enrollment_auth_hash, enrollment_auth_expires_at, reset_at, reset_reason)
         VALUES (?, NULL, 1, 'RESET_REQUIRED', ?, ?, NOW(), ?)
         ON DUPLICATE KEY UPDATE
           status = 'RESET_REQUIRED',
           last_verified_step = NULL,
           enrollment_auth_hash = VALUES(enrollment_auth_hash),
           enrollment_auth_expires_at = VALUES(enrollment_auth_expires_at),
           reset_at = NOW(),
           reset_reason = VALUES(reset_reason)`,
        [user.id, authHash, expiresAt, cleanReason],
      );
      await opts.conn.execute(
        'UPDATE staff_mfa_recovery_codes SET revoked_at = NOW() WHERE user_id = ? AND used_at IS NULL AND revoked_at IS NULL',
        [user.id],
      );
      await opts.conn.execute(
        'UPDATE staff_mfa_challenges SET revoked_at = NOW() WHERE user_id = ? AND consumed_at IS NULL AND revoked_at IS NULL',
        [user.id],
      );
      await opts.conn.execute('UPDATE users SET session_version = session_version + 1 WHERE id = ?', [user.id]);
      await opts.conn.execute(
        'UPDATE refresh_tokens SET revoked_at = NOW() WHERE user_id = ? AND revoked_at IS NULL',
        [user.id],
      );
    } else {
      await opts.conn.execute(
        `INSERT INTO staff_mfa_credentials (user_id, totp_secret_enc, key_version, status, enrollment_auth_hash, enrollment_auth_expires_at)
         VALUES (?, NULL, 1, 'PENDING_ENROLLMENT', ?, ?)
         ON DUPLICATE KEY UPDATE
           enrollment_auth_hash = VALUES(enrollment_auth_hash),
           enrollment_auth_expires_at = VALUES(enrollment_auth_expires_at)`,
        [user.id, authHash, expiresAt],
      );
    }

    const auditAction =
      opts.action === 'reset'
        ? 'staff_mfa.break_glass_reset'
        : 'staff_mfa.break_glass_enrollment_authorized';
    await opts.conn.execute(
      `INSERT INTO audit_logs (actor_id, actor_role, action, object_type, object_id, result, metadata)
       VALUES (NULL, 'BREAK_GLASS_OPERATOR', ?, 'user', ?, 'SUCCESS', ?)`,
      [auditAction, user.id, JSON.stringify({ email: cleanEmail, roles, reason: cleanReason, expiresAt: expiresAt.toISOString() })],
    );

    await opts.conn.commit();
    return { userId: Number(user.id), email: cleanEmail, roles, enrollmentAuthorizationCode: rawCode, expiresAt: expiresAt.toISOString() };
  } catch (err) {
    await opts.conn.rollback();
    throw err;
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const action = args.action as 'authorize-enrollment' | 'reset';
  if (action !== 'authorize-enrollment' && action !== 'reset') {
    throw new Error('Specify --action=authorize-enrollment or --action=reset');
  }
  const connConfig = buildBreakGlassDbConnectionConfig(process.env);
  const conn = await mysql.createConnection(connConfig);
  try {
    const res = await runBreakGlassOperation({
      conn,
      staffMfaEncryptionKey: process.env.STAFF_MFA_ENCRYPTION_KEY || '',
      action,
      email: args.email || '',
      reason: args.reason || '',
    });
    console.log('=== BREAK-GLASS OPERATION COMPLETED ===');
    console.log(`Target User ID: ${res.userId} (${res.email})`);
    console.log(`One-Time Enrollment Authorization Code: ${res.enrollmentAuthorizationCode}`);
    console.log(`Expires At: ${res.expiresAt}`);
    console.log('Deliver this code out-of-band. Do NOT paste into tickets or chat logs.');
  } finally {
    await conn.end();
  }
}

if (require.main === module) {
  main().catch((err) => {
    console.error('BREAK_GLASS_FAILED:', err.message);
    process.exit(1);
  });
}
