import * as crypto from 'crypto';
import {
  ForbiddenException,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import * as OTPAuth from 'otpauth';
import { hashPasswordWithPepper } from '../../common/util/password';
import { AuthUser, RoleCode } from '../../common/auth/auth.types';
import { StaffMfaCryptoService } from './staff-mfa-crypto.service';
import { assertOpsCsrfProtection, StaffMfaGuard } from './staff-mfa.guard';
import { StaffMfaService } from './staff-mfa.service';

const TEST_KEYS = {
  staffMfaKey: crypto.randomBytes(32).toString('hex'),
  accessSecret: 'test-jwt-access-secret-value-for-9d1-unit-tests',
  pepper: 'test-auth-pepper-value-for-9d1-unit-tests',
  fieldKey: crypto.randomBytes(32).toString('hex'),
  kycKey: crypto.randomBytes(32).toString('hex'),
  otpHmacKey: 'test-otp-hmac-key-value-for-9d1-unit-tests',
};

function makeConfig(overrides: Record<string, any> = {}): ConfigService {
  const store: Record<string, any> = {
    'partnerOnboarding.opsStaffSurfaceEnabled': 'true',
    'partnerOnboarding.staffMfaEncryptionKey': TEST_KEYS.staffMfaKey,
    'partnerOnboarding.staffMfaChallengeTtlSeconds': 300,
    'partnerOnboarding.otpHmacKey': TEST_KEYS.otpHmacKey,
    'kyc.encryptionKey': TEST_KEYS.kycKey,
    'auth.accessSecret': TEST_KEYS.accessSecret,
    'auth.accessTtl': 900,
    'auth.refreshTtlDays': 30,
    'auth.pepper': TEST_KEYS.pepper,
    'auth.fieldKey': TEST_KEYS.fieldKey,
    'app.corsOrigins': ['https://ops.odibrick.com'],
    'app.webUrl': 'https://ops.odibrick.com',
    ...overrides,
  };
  return {
    get: jest.fn((key: string) => store[key]),
  } as unknown as ConfigService;
}

function makeInMemoryDb() {
  const users: any[] = [];
  const userRoles: { user_id: number; role_code: RoleCode }[] = [];
  const credentials: any[] = [];
  const challenges: any[] = [];
  const recoveryCodes: any[] = [];
  const refreshTokens: any[] = [];
  const auditLogs: any[] = [];
  let nextChallengeId = 1;
  let nextRecoveryId = 1;

  const rolesCsvFor = (uid: number) =>
    userRoles.filter((ur) => ur.user_id === uid).map((ur) => ur.role_code).join(',');

  const execSql = async (sql: string, params: any[] = []): Promise<any[]> => {
    const norm = sql.replace(/\s+/g, ' ').trim();

    if (norm.startsWith('SELECT u.status, u.session_version, m.status AS mfa_status FROM users u')) {
      const u = users.find((x) => x.id === Number(params[0]) && !x.deleted_at);
      if (!u) return [];
      const m = credentials.find((c) => c.user_id === u.id);
      return [{ status: u.status, session_version: u.session_version, mfa_status: m?.status ?? null }];
    }
    if (norm.startsWith('SELECT u.id, u.email, u.password_hash, u.status, GROUP_CONCAT')) {
      const email = String(params[0]).toLowerCase();
      const u = users.find((x) => x.email.toLowerCase() === email && !x.deleted_at);
      if (!u) return [];
      return [{ ...u, roles_csv: rolesCsvFor(u.id) }];
    }
    if (norm.startsWith('SELECT u.id, GROUP_CONCAT(DISTINCT r.code) AS roles_csv FROM users u')) {
      const u = users.find((x) => x.id === Number(params[0]) && !x.deleted_at);
      if (!u) return [];
      return [{ id: u.id, roles_csv: rolesCsvFor(u.id) }];
    }
    if (norm.startsWith('SELECT id, public_id, email, full_name, status, session_version')) {
      return users.filter((u) => u.id === Number(params[0]));
    }
    if (norm.startsWith('SELECT id FROM users WHERE id = ?')) {
      return users.filter((u) => u.id === Number(params[0]));
    }
    if (norm.startsWith('SELECT DISTINCT r.code FROM user_roles') || norm.startsWith('SELECT r.code FROM user_roles')) {
      return userRoles.filter((ur) => ur.user_id === Number(params[0])).map((ur) => ({ code: ur.role_code }));
    }
    if (norm.startsWith('SELECT DISTINCT p.code FROM user_roles')) {
      return [];
    }
    if (norm.startsWith('SELECT enrollment_auth_hash, enrollment_auth_expires_at, status FROM staff_mfa_credentials')) {
      return credentials.filter((c) => c.user_id === Number(params[0]));
    }
    if (norm.startsWith('SELECT status FROM staff_mfa_credentials WHERE user_id = ?')) {
      return credentials.filter((c) => c.user_id === Number(params[0])).map((c) => ({ status: c.status }));
    }
    if (norm.startsWith('SELECT totp_secret_enc, status FROM staff_mfa_credentials')) {
      return credentials.filter((c) => c.user_id === Number(params[0]));
    }
    if (norm.startsWith('SELECT totp_secret_enc, status, last_verified_step FROM staff_mfa_credentials')) {
      return credentials.filter((c) => c.user_id === Number(params[0]));
    }
    if (norm.startsWith('SELECT status, enrolled_at, last_verified_at FROM staff_mfa_credentials')) {
      return credentials.filter((c) => c.user_id === Number(params[0]));
    }
    if (norm.includes('FROM staff_mfa_challenges c JOIN users u')) {
      const ch = challenges.find((x) => x.challenge_token_hash === params[0]);
      if (!ch) return [];
      const u = users.find((x) => x.id === ch.user_id);
      return [{ ...ch, email: u?.email ?? '' }];
    }
    if (norm.includes('FROM staff_mfa_challenges WHERE challenge_token_hash = ?')) {
      return challenges.filter((x) => x.challenge_token_hash === params[0]);
    }
    if (norm.startsWith('SELECT id FROM staff_mfa_recovery_codes WHERE user_id = ? AND code_hash = ?')) {
      return recoveryCodes.filter(
        (rc) => rc.user_id === Number(params[0]) && rc.code_hash === params[1] && !rc.used_at && !rc.revoked_at,
      );
    }
    if (norm.startsWith('SELECT COUNT(*) AS cnt FROM staff_mfa_recovery_codes')) {
      const cnt = recoveryCodes.filter(
        (rc) => rc.user_id === Number(params[0]) && !rc.used_at && !rc.revoked_at,
      ).length;
      return [{ cnt }];
    }
    if (norm.startsWith('UPDATE staff_mfa_challenges SET revoked_at = NOW() WHERE user_id = ?')) {
      challenges.forEach((ch) => {
        if (ch.user_id === Number(params[0]) && !ch.consumed_at && !ch.revoked_at) ch.revoked_at = new Date();
      });
      return [];
    }
    if (norm.startsWith('UPDATE staff_mfa_challenges SET revoked_at = NOW() WHERE id = ?')) {
      const ch = challenges.find((x) => x.id === Number(params[0]));
      if (ch) ch.revoked_at = new Date();
      return [];
    }
    if (norm.startsWith('UPDATE staff_mfa_challenges SET consumed_at = NOW() WHERE id = ?')) {
      const ch = challenges.find((x) => x.id === Number(params[0]));
      if (ch) ch.consumed_at = new Date();
      return [];
    }
    if (norm.startsWith('UPDATE staff_mfa_challenges SET attempts = attempts + 1 WHERE id = ?')) {
      const ch = challenges.find((x) => x.id === Number(params[0]));
      if (ch) ch.attempts += 1;
      return [];
    }
    if (norm.startsWith('INSERT INTO staff_mfa_challenges')) {
      challenges.push({
        id: nextChallengeId++,
        challenge_token_hash: params[0],
        user_id: Number(params[1]),
        purpose: params[2],
        attempts: 0,
        max_attempts: Number(params[3]),
        ip_hash: params[4],
        expires_at: params[5],
        consumed_at: null,
        revoked_at: null,
      });
      return [];
    }
    if (norm.startsWith('UPDATE staff_mfa_credentials SET totp_secret_enc = ?')) {
      const c = credentials.find((x) => x.user_id === Number(params[2]));
      if (c) {
        c.totp_secret_enc = params[0];
        c.key_version = params[1];
        c.status = 'PENDING_ENROLLMENT';
        c.last_verified_step = null;
      }
      return [];
    }
    if (norm.startsWith('INSERT INTO staff_mfa_credentials')) {
      const existing = credentials.find((c) => c.user_id === Number(params[0]));
      if (existing) {
        existing.enrollment_auth_hash = params[1];
        existing.enrollment_auth_expires_at = params[2];
        existing.enrollment_authorized_by = params[3] ?? null;
      } else {
        credentials.push({
          user_id: Number(params[0]),
          totp_secret_enc: null,
          key_version: 1,
          status: 'PENDING_ENROLLMENT',
          enrollment_auth_hash: params[1],
          enrollment_auth_expires_at: params[2],
          enrollment_authorized_by: params[3] ?? null,
          enrolled_at: null,
          last_verified_at: null,
          last_verified_step: null,
          reset_by: null,
          reset_at: null,
          reset_reason: null,
        });
      }
      return [];
    }
    if (norm.startsWith("UPDATE staff_mfa_credentials SET status = 'ACTIVE'")) {
      const c = credentials.find((x) => x.user_id === Number(params[1]));
      if (c) {
        c.status = 'ACTIVE';
        c.enrolled_at = new Date();
        c.last_verified_step = Number(params[0]);
        c.last_verified_at = new Date();
        c.enrollment_auth_hash = null;
        c.enrollment_auth_expires_at = null;
      }
      return [];
    }
    if (norm.startsWith('UPDATE staff_mfa_credentials SET last_verified_step = ?, last_verified_at = NOW()')) {
      const c = credentials.find((x) => x.user_id === Number(params[1]));
      if (c) {
        c.last_verified_step = Number(params[0]);
        c.last_verified_at = new Date();
      }
      return [];
    }
    if (norm.startsWith("UPDATE staff_mfa_credentials SET status = 'RESET_REQUIRED'")) {
      const c = credentials.find((x) => x.user_id === Number(params[5]));
      if (c) {
        c.status = 'RESET_REQUIRED';
        c.reset_by = Number(params[0]);
        c.reset_at = new Date();
        c.reset_reason = params[1];
        c.last_verified_step = null;
        c.enrollment_auth_hash = params[2];
        c.enrollment_auth_expires_at = params[3];
        c.enrollment_authorized_by = Number(params[4]);
      }
      return [];
    }
    if (norm.startsWith('UPDATE staff_mfa_recovery_codes SET revoked_at = NOW() WHERE user_id = ?')) {
      recoveryCodes.forEach((rc) => {
        if (rc.user_id === Number(params[0]) && !rc.used_at && !rc.revoked_at) rc.revoked_at = new Date();
      });
      return [];
    }
    if (norm.startsWith('INSERT INTO staff_mfa_recovery_codes')) {
      recoveryCodes.push({
        id: nextRecoveryId++,
        user_id: Number(params[0]),
        code_hash: params[1],
        used_at: null,
        revoked_at: null,
      });
      return [];
    }
    if (norm.startsWith('UPDATE staff_mfa_recovery_codes SET used_at = NOW() WHERE id = ?')) {
      const rc = recoveryCodes.find((x) => x.id === Number(params[0]));
      if (rc) rc.used_at = new Date();
      return [];
    }
    if (norm.startsWith('UPDATE users SET session_version = session_version + 1')) {
      const u = users.find((x) => x.id === Number(params[0]));
      if (u) u.session_version = Number(u.session_version ?? 1) + 1;
      return [];
    }
    if (norm.startsWith('UPDATE refresh_tokens SET revoked_at = NOW() WHERE user_id = ?')) {
      refreshTokens.forEach((rt) => {
        if (rt.user_id === Number(params[0]) && !rt.revoked_at) rt.revoked_at = new Date();
      });
      return [];
    }
    if (norm.startsWith('INSERT INTO refresh_tokens')) {
      refreshTokens.push({
        user_id: Number(params[0]),
        token_hash: params[1],
        family_id: params[2],
        user_agent: params[3],
        ip: params[4],
        expires_at: params[5],
        mfa_verified: 1,
        revoked_at: null,
      });
      return [];
    }
    if (norm.startsWith('INSERT INTO audit_logs')) {
      auditLogs.push({
        actor_id: params[0],
        actor_role: params[1],
        object_id: params[2],
        metadata: params[3],
      });
      return [];
    }
    return [];
  };

  const conn = {
    query: async (sql: string, params?: any[]) => [await execSql(sql, params)],
    execute: async (sql: string, params?: any[]) => [await execSql(sql, params)],
  };

  return {
    users,
    userRoles,
    credentials,
    challenges,
    recoveryCodes,
    refreshTokens,
    auditLogs,
    one: async (sql: string, params?: any[]) => {
      const rows = await execSql(sql, params);
      return rows[0] ?? null;
    },
    query: async (sql: string, params?: any[]) => execSql(sql, params),
    execute: async (sql: string, params?: any[]) => execSql(sql, params),
    transaction: async <T>(fn: (c: any) => Promise<T>): Promise<T> => fn(conn),
  };
}

describe('Phase 9D.1 — Staff MFA Crypto, Guard & Service', () => {
  it('StaffMfaCryptoService encrypts/decrypts TOTP secrets with unique IVs and enforces key separation', () => {
    const svc = new StaffMfaCryptoService(makeConfig());
    const secret = 'JBSWY3DPEHPK3PXP';
    const enc1 = svc.encryptSecret(secret);
    const enc2 = svc.encryptSecret(secret);
    expect(enc1.ciphertext.equals(enc2.ciphertext)).toBe(false);
    expect(svc.decryptSecret(enc1.ciphertext)).toBe(secret);
    expect(svc.decryptSecret(enc2.ciphertext)).toBe(secret);

    const badReuse = new StaffMfaCryptoService(
      makeConfig({ 'partnerOnboarding.staffMfaEncryptionKey': TEST_KEYS.kycKey }),
    );
    expect(() => badReuse.encryptSecret(secret)).toThrow(/cryptographically independent/i);
  });

  it('StaffMfaGuard enforces CSRF, live DB roles, fail-closed surface, MFA claim, session_version, and MFA status', async () => {
    const db = makeInMemoryDb();
    db.users.push({ id: 10, status: 'ACTIVE', session_version: 2, deleted_at: null });
    db.userRoles.push({ user_id: 10, role_code: 'KYC_TEAM' });
    db.credentials.push({ user_id: 10, status: 'ACTIVE' });

    const makeCtx = (user: Partial<AuthUser>, method = 'GET', headers: Record<string, string> = {}) =>
      ({
        switchToHttp: () => ({ getRequest: () => ({ user, method, headers }) }),
      }) as any;

    // CSRF checks on mutating requests
    expect(() =>
      assertOpsCsrfProtection({ method: 'POST', headers: { origin: 'https://evil.example' } }, makeConfig()),
    ).toThrow(ForbiddenException);
    expect(() =>
      assertOpsCsrfProtection({ method: 'POST', headers: {} }, makeConfig()),
    ).toThrow(ForbiddenException);
    expect(() =>
      assertOpsCsrfProtection(
        { method: 'POST', headers: { origin: 'https://ops.odibrick.com', 'x-odibrick-ops-csrf': '1' } },
        makeConfig(),
      ),
    ).not.toThrow();

    const disabledGuard = new StaffMfaGuard(
      makeConfig({ 'partnerOnboarding.opsStaffSurfaceEnabled': 'false' }),
      db as any,
    );
    await expect(
      disabledGuard.canActivate(makeCtx({ id: 10, roles: ['ADMIN'], mfaVerified: true, sessionVersion: 2 })),
    ).rejects.toThrow(NotFoundException);

    const guard = new StaffMfaGuard(makeConfig(), db as any);

    await expect(
      guard.canActivate(makeCtx({ id: 10, roles: ['AGENT'], mfaVerified: true, sessionVersion: 2 })),
    ).rejects.toThrow(ForbiddenException);

    await expect(
      guard.canActivate(makeCtx({ id: 10, roles: ['KYC_TEAM'], mfaVerified: false, sessionVersion: 2 })),
    ).rejects.toThrow(ForbiddenException);

    await expect(
      guard.canActivate(makeCtx({ id: 10, roles: ['KYC_TEAM'], mfaVerified: true, sessionVersion: 1 })),
    ).rejects.toThrow(UnauthorizedException);

    await expect(
      guard.canActivate(makeCtx({ id: 10, roles: ['KYC_TEAM'], mfaVerified: true, sessionVersion: 2 })),
    ).resolves.toBe(true);

    // Revoking DB staff role immediately blocks existing MFA JWT
    db.userRoles.splice(0, db.userRoles.length);
    await expect(
      guard.canActivate(makeCtx({ id: 10, roles: ['KYC_TEAM'], mfaVerified: true, sessionVersion: 2 })),
    ).rejects.toThrow(ForbiddenException);
    db.userRoles.push({ user_id: 10, role_code: 'KYC_TEAM' });

    db.credentials[0].status = 'RESET_REQUIRED';
    await expect(
      guard.canActivate(makeCtx({ id: 10, roles: ['KYC_TEAM'], mfaVerified: true, sessionVersion: 2 })),
    ).rejects.toThrow(ForbiddenException);
  });

  it('Full Staff MFA lifecycle: enroll, TOTP replay rejection, single-use recovery code, and role-hierarchical reset', async () => {
    const db = makeInMemoryDb();
    const config = makeConfig();
    const jwt = new JwtService({});
    const cryptoSvc = new StaffMfaCryptoService(config);
    const service = new StaffMfaService(db as any, config, jwt, cryptoSvc);

    const pwHash = await hashPasswordWithPepper('StaffPass!2026#9d1', TEST_KEYS.pepper);

    db.users.push(
      { id: 1, public_id: 'kyc-1', email: 'kyc@odibrick.com', full_name: 'KYC Reviewer', password_hash: pwHash, status: 'ACTIVE', session_version: 1, deleted_at: null },
      { id: 2, public_id: 'adm-2', email: 'admin@odibrick.com', full_name: 'Ops Admin', password_hash: pwHash, status: 'ACTIVE', session_version: 1, deleted_at: null },
      { id: 3, public_id: 'sup-3', email: 'super@odibrick.com', full_name: 'Super Admin', password_hash: pwHash, status: 'ACTIVE', session_version: 1, deleted_at: null },
      { id: 4, public_id: 'agt-4', email: 'agent@odibrick.com', full_name: 'Partner Agent', password_hash: pwHash, status: 'ACTIVE', session_version: 1, deleted_at: null },
    );
    db.userRoles.push(
      { user_id: 1, role_code: 'KYC_TEAM' },
      { user_id: 2, role_code: 'ADMIN' },
      { user_id: 3, role_code: 'SUPER_ADMIN' },
      { user_id: 4, role_code: 'AGENT' },
    );

    // Non-staff AGENT cannot log in on staff surface
    await expect(service.loginWithPassword('agent@odibrick.com', 'StaffPass!2026#9d1', {})).rejects.toThrow(
      UnauthorizedException,
    );

    // 1. KYC_TEAM login -> ENROLLMENT challenge
    const login1 = await service.loginWithPassword('kyc@odibrick.com', 'StaffPass!2026#9d1', { ip: '127.0.0.1' });
    expect(login1.mfaRequired).toBe(true);
    expect(login1.enrollmentRequired).toBe(true);

    // 1b. Compromised password alone CANNOT begin enrollment without controlled authorization code
    await expect(service.beginEnrollment(login1.rawChallengeToken, undefined)).rejects.toThrow(ForbiddenException);
    await expect(service.beginEnrollment(login1.rawChallengeToken, 'WRONG-CODE-1234-5678')).rejects.toThrow(
      ForbiddenException,
    );

    // Seed controlled enrollment authorization (as issued by Admin / Break-Glass CLI) for KYC_TEAM (1) & ADMIN (2)
    const kycAuthCode = 'KYCA-2345-6789-BCDE';
    db.credentials.push({
      user_id: 1,
      totp_secret_enc: null,
      key_version: 1,
      status: 'PENDING_ENROLLMENT',
      enrollment_auth_hash: cryptoSvc.hmac('enroll-auth', `1:${kycAuthCode.replace(/[^A-Z0-9]/g, '')}`),
      enrollment_auth_expires_at: new Date(Date.now() + 30 * 60_000),
      enrollment_authorized_by: 2,
      enrolled_at: null,
      last_verified_at: null,
      last_verified_step: null,
    });
    const admAuthCode = 'ADMA-2345-6789-FGHI';
    db.credentials.push({
      user_id: 2,
      totp_secret_enc: null,
      key_version: 1,
      status: 'PENDING_ENROLLMENT',
      enrollment_auth_hash: cryptoSvc.hmac('enroll-auth', `2:${admAuthCode.replace(/[^A-Z0-9]/g, '')}`),
      enrollment_auth_expires_at: new Date(Date.now() + 30 * 60_000),
      enrollment_authorized_by: 3,
      enrolled_at: null,
      last_verified_at: null,
      last_verified_step: null,
    });

    // 2. Begin enrollment WITH valid authorization code -> local QR data URL + Base32 secret
    const enroll = await service.beginEnrollment(login1.rawChallengeToken, kycAuthCode);
    expect(enroll.qrDataUrl.startsWith('data:image/png;base64,')).toBe(true);
    expect(enroll.manualSecret.length).toBeGreaterThanOrEqual(16);

    // 3. Confirm enrollment with real RFC 6238 TOTP
    const kycTotp = new OTPAuth.TOTP({
      issuer: 'Odibrick Ops',
      label: 'kyc@odibrick.com',
      algorithm: 'SHA1',
      digits: 6,
      period: 30,
      secret: OTPAuth.Secret.fromBase32(enroll.manualSecret),
    });
    const enrollCode = kycTotp.generate();
    const confirmed = await service.confirmEnrollment(login1.rawChallengeToken, enrollCode, { ip: '127.0.0.1' });
    expect(confirmed.recoveryCodes).toHaveLength(10);
    const decoded: any = jwt.verify(confirmed.accessToken, { secret: TEST_KEYS.accessSecret });
    expect(decoded.mfa).toBe(true);
    expect(db.refreshTokens[0].mfa_verified).toBe(1);

    // 4. Subsequent login -> LOGIN_VERIFY challenge, and replaying same 30s TOTP code is REJECTED
    const login2 = await service.loginWithPassword('kyc@odibrick.com', 'StaffPass!2026#9d1', { ip: '127.0.0.1' });
    expect(login2.enrollmentRequired).toBe(false);
    await expect(service.verifyTotpLogin(login2.rawChallengeToken, enrollCode, {})).rejects.toThrow(/already used/i);

    // 5. Recovery code login succeeds once and rejects replay
    const firstRecovery = confirmed.recoveryCodes[0];
    const login3 = await service.loginWithPassword('kyc@odibrick.com', 'StaffPass!2026#9d1', {});
    const recRes = await service.verifyRecoveryCodeLogin(login3.rawChallengeToken, firstRecovery, {});
    expect(recRes.remainingRecoveryCodes).toBe(9);

    const login4 = await service.loginWithPassword('kyc@odibrick.com', 'StaffPass!2026#9d1', {});
    await expect(service.verifyRecoveryCodeLogin(login4.rawChallengeToken, firstRecovery, {})).rejects.toThrow(
      UnauthorizedException,
    );

    // 6. Enroll ADMIN (user 2) and test controlled reset hierarchy
    const admLogin = await service.loginWithPassword('admin@odibrick.com', 'StaffPass!2026#9d1', {});
    const admEnroll = await service.beginEnrollment(admLogin.rawChallengeToken, admAuthCode);
    const admTotp = new OTPAuth.TOTP({
      issuer: 'Odibrick Ops',
      label: 'admin@odibrick.com',
      algorithm: 'SHA1',
      digits: 6,
      period: 30,
      secret: OTPAuth.Secret.fromBase32(admEnroll.manualSecret),
    });
    await service.confirmEnrollment(admLogin.rawChallengeToken, admTotp.generate(), {});
    db.credentials.find((c) => c.user_id === 2)!.last_verified_step -= 1;

    const kycActor = { id: 1, roles: ['KYC_TEAM'], email: 'kyc@odibrick.com' } as AuthUser;
    const admActor = { id: 2, roles: ['ADMIN'], email: 'admin@odibrick.com' } as AuthUser;

    // KYC_TEAM cannot reset anyone
    await expect(
      service.resetStaffMfa(2, { currentTotpCode: kycTotp.generate(), reason: 'Unauthorized attempt test' }, kycActor),
    ).rejects.toThrow(ForbiddenException);

    // ADMIN cannot reset SUPER_ADMIN
    await expect(
      service.resetStaffMfa(3, { currentTotpCode: admTotp.generate(), reason: 'Admin trying to reset super admin' }, admActor),
    ).rejects.toThrow(ForbiddenException);

    // ADMIN CAN reset KYC_TEAM -> revokes KYC_TEAM sessions + sets RESET_REQUIRED
    db.credentials.find((c) => c.user_id === 2)!.last_verified_step -= 1;
    const prevKycSv = db.users.find((u) => u.id === 1)!.session_version;
    const resetRes = await service.resetStaffMfa(
      1,
      { currentTotpCode: admTotp.generate(), reason: 'Verified lost phone via HR ticket #1042' },
      admActor,
    );
    expect(resetRes.reset).toBe(true);
    expect(resetRes.enrollmentAuthorizationCode).toBeDefined();
    expect(db.users.find((u) => u.id === 1)!.session_version).toBe(prevKycSv + 1);
    expect(db.credentials.find((c) => c.user_id === 1)!.status).toBe('RESET_REQUIRED');
  });
});
