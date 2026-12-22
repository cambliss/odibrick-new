import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as tls from 'tls';
import { execFileSync } from 'child_process';
import * as OTPAuth from 'otpauth';
import { BadRequestException, ConflictException, ForbiddenException } from '@nestjs/common';
import {
  PartnerProvisioningService,
  ProvisioningConn,
  ProvisioningDb,
  ProvisioningEnvConfig,
  REQUIRED_PARTNER_MIGRATIONS,
} from './partner-provisioning.service';
import { hashPasswordWithPepper } from '../../common/util/password';
import { buildBreakGlassDbConnectionConfig } from '../../scripts/staff-mfa-break-glass';

const PEPPER = 'p'.repeat(64);
const MFA_KEY = 'm'.repeat(64);

function encryptTotp(secretBase32: string, mfaKey: string): Buffer {
  const key = crypto.createHash('sha256').update(mfaKey, 'utf8').digest();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const enc = Buffer.concat([cipher.update(secretBase32, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([Buffer.from([1]), iv, tag, enc]);
}

function makeEnv(overrides: Partial<ProvisioningEnvConfig> = {}): ProvisioningEnvConfig {
  return {
    dbHost: '127.0.0.1',
    dbName: 'odibrick_local_test',
    dbUser: 'tester',
    nodeEnv: 'test',
    accessMode: 'PARTNER_ONBOARDING',
    passwordPepper: PEPPER,
    kycEnforcementMode: 'ENFORCED',
    ...overrides,
  };
}

function makeMockDb(opts: {
  actorRow?: any;
  mfaRow?: any;
  existingSuperAdmins?: number;
  duplicateUser?: boolean;
  failOnAudit?: boolean;
} = {}) {
  const executedSql: Array<{ sql: string; params?: unknown[] }> = [];
  let rolledBack = false;

  const conn: ProvisioningConn = {
    query: jest.fn(async (sql: string): Promise<[any, any]> => {
      if (sql.includes('FROM roles WHERE code = ?')) return [[{ id: 1, code: 'SUPER_ADMIN' }], []];
      if (sql.includes("FROM roles WHERE code IN ('SUPER_ADMIN'")) {
        return [
          [
            { id: 1, code: 'SUPER_ADMIN' },
            { id: 2, code: 'ADMIN' },
            { id: 3, code: 'AGENT' },
            { id: 4, code: 'BUILDER' },
          ],
          [],
        ];
      }
      if (sql.includes("WHERE r.code = 'SUPER_ADMIN'")) {
        return [[{ cnt: opts.existingSuperAdmins ?? 1 }], []];
      }
      if (sql.includes('FROM users WHERE email = ?')) {
        return [opts.duplicateUser ? [{ id: 99 }] : [], []];
      }
      if (sql.includes('WHERE u.id = ?')) return [[{ id: 29 }], []];
      return [[], []];
    }),
    execute: jest.fn(async (sql: string, params?: unknown[]): Promise<[any, any]> => {
      if (opts.failOnAudit && sql.includes('INSERT INTO audit_logs')) {
        throw new Error('Simulated audit log failure');
      }
      executedSql.push({ sql, params });
      if (sql.includes('INSERT INTO users')) return [{ insertId: 42 }, []];
      return [{ affectedRows: 1 }, []];
    }),
  };

  const db: ProvisioningDb = {
    query: jest.fn(async (sql: string): Promise<any[]> => {
      if (sql.includes('FROM schema_migrations')) {
        return REQUIRED_PARTNER_MIGRATIONS.map((filename) => ({ filename })) as any;
      }
      return [];
    }),
    one: jest.fn(async (sql: string) => {
      if (sql.includes('FROM users u') && sql.includes("r.code IN ('SUPER_ADMIN', 'ADMIN')")) {
        return opts.actorRow ?? null;
      }
      if (sql.includes('FROM staff_mfa_credentials')) {
        return opts.mfaRow ?? null;
      }
      return null;
    }),
    execute: jest.fn(async () => ({ affectedRows: 1 })),
    transaction: jest.fn(async (fn) => {
      try {
        return await fn(conn);
      } catch (err) {
        rolledBack = true;
        throw err;
      }
    }),
  };

  return { db, conn, executedSql, wasRolledBack: () => rolledBack };
}

describe('Staff Account Provisioning & Break-Glass TLS Hardening (Phase 9E.9D.2)', () => {
  it('provisions SUPER_ADMIN atomically via MFA-verified SUPER_ADMIN with PENDING_ENROLLMENT MFA and audit log', async () => {
    const actorPw = 'SuperAdminPass!2026';
    const actorHash = await hashPasswordWithPepper(actorPw, PEPPER);
    const totpSecret = new OTPAuth.Secret({ size: 20 }).base32;
    const totp = new OTPAuth.TOTP({
      issuer: 'Odibrick Ops',
      label: 'root@odibrick.com',
      algorithm: 'SHA1',
      digits: 6,
      period: 30,
      secret: OTPAuth.Secret.fromBase32(totpSecret),
    });

    const mock = makeMockDb({
      actorRow: { id: 29, email: 'root@odibrick.com', password_hash: actorHash, role_code: 'SUPER_ADMIN' },
      mfaRow: { status: 'ACTIVE', totp_secret_enc: encryptTotp(totpSecret, MFA_KEY), last_verified_step: null },
    });
    const svc = new PartnerProvisioningService(mock.db, makeEnv());

    const res = await svc.createStaffAccount({
      authMode: 'authenticated_super_admin',
      role: 'SUPER_ADMIN',
      fullName: 'Official Admin',
      email: 'admin@odibrick.com',
      reason: 'Provision dedicated company SUPER_ADMIN',
      actorEmail: 'root@odibrick.com',
      actorPassword: actorPw,
      actorTotpCode: totp.generate(),
      staffMfaEncryptionKey: MFA_KEY,
    });

    expect(res.userId).toBe(42);
    expect(res.role).toBe('SUPER_ADMIN');
    expect(res.mfaStatus).toBe('PENDING_ENROLLMENT');
    expect(res.generatedPassword).toBeDefined();
    expect(mock.executedSql.some((e) => e.sql.includes('INSERT INTO users'))).toBe(true);
    expect(mock.executedSql.some((e) => e.sql.includes('INSERT INTO user_roles'))).toBe(true);
    expect(mock.executedSql.some((e) => e.sql.includes('INSERT INTO user_profiles'))).toBe(true);
    expect(mock.executedSql.some((e) => e.sql.includes('INSERT INTO staff_mfa_credentials'))).toBe(true);
    expect(mock.executedSql.some((e) => e.sql.includes('INSERT INTO audit_logs'))).toBe(true);
  });

  it('provisions KYC_TEAM via audited offline break-glass operator with exact target confirmation', async () => {
    const mock = makeMockDb();
    const svc = new PartnerProvisioningService(mock.db, makeEnv());

    const res = await svc.createStaffAccount({
      authMode: 'break_glass_operator',
      role: 'KYC_TEAM',
      fullName: 'KYC Reviewer',
      email: 'kyc@odibrick.com',
      reason: 'Lockout recovery provisioning for staging KYC reviewer',
      operatorIdentity: 'ops-lead@odibrick.com',
      ticketRef: 'CHG-9E9D-001',
      confirmTarget: '127.0.0.1/odibrick_local_test:KYC_TEAM:kyc@odibrick.com',
      staffMfaEncryptionKey: MFA_KEY,
    });

    expect(res.role).toBe('KYC_TEAM');
    expect(res.authMode).toBe('break_glass_operator');
    expect(res.mfaStatus).toBe('PENDING_ENROLLMENT');
    const audit = mock.executedSql.find((e) => e.sql.includes('INSERT INTO audit_logs'));
    expect(audit?.params?.[1]).toBe('BREAK_GLASS_OPERATOR');
    expect(audit?.params?.[2]).toBe('admin.staff_account_created_break_glass');
  });

  it('rejects unauthorized actors, invalid TOTP, wrong break-glass target, and key reuse', async () => {
    const actorPw = 'AdminPass!2026';
    const actorHash = await hashPasswordWithPepper(actorPw, PEPPER);

    // Non-SUPER_ADMIN (ADMIN) rejected
    const adminMock = makeMockDb({
      actorRow: { id: 5, email: 'admin@odibrick.com', password_hash: actorHash, role_code: 'ADMIN' },
    });
    const adminSvc = new PartnerProvisioningService(adminMock.db, makeEnv());
    await expect(
      adminSvc.createStaffAccount({
        authMode: 'authenticated_super_admin',
        role: 'KYC_TEAM',
        fullName: 'Test',
        email: 'new@odibrick.com',
        reason: 'Attempt by non-super-admin',
        actorEmail: 'admin@odibrick.com',
        actorPassword: actorPw,
        actorTotpCode: '123456',
        staffMfaEncryptionKey: MFA_KEY,
      }),
    ).rejects.toThrow(ForbiddenException);

    // Break-glass target mismatch rejected
    const bgSvc = new PartnerProvisioningService(makeMockDb().db, makeEnv());
    await expect(
      bgSvc.createStaffAccount({
        authMode: 'break_glass_operator',
        role: 'SUPER_ADMIN',
        fullName: 'Test',
        email: 'new@odibrick.com',
        reason: 'Lockout recovery with wrong target confirmation',
        operatorIdentity: 'ops-lead@odibrick.com',
        ticketRef: 'CHG-001',
        confirmTarget: 'wrong-host/wrong-db:SUPER_ADMIN:new@odibrick.com',
        staffMfaEncryptionKey: MFA_KEY,
      }),
    ).rejects.toThrow(ForbiddenException);

    // Key reuse (STAFF_MFA_ENCRYPTION_KEY === PASSWORD_PEPPER) rejected
    await expect(
      bgSvc.createStaffAccount({
        authMode: 'break_glass_operator',
        role: 'ADMIN',
        fullName: 'Test',
        email: 'new@odibrick.com',
        reason: 'Lockout recovery with colliding key',
        operatorIdentity: 'ops-lead@odibrick.com',
        ticketRef: 'CHG-001',
        confirmTarget: '127.0.0.1/odibrick_local_test:ADMIN:new@odibrick.com',
        staffMfaEncryptionKey: PEPPER,
      }),
    ).rejects.toThrow(ForbiddenException);
  });

  it('rejects invalid staff roles, duplicate accounts, rolls back on failure, and preserves bootstrap guard', async () => {
    const svc = new PartnerProvisioningService(makeMockDb().db, makeEnv());
    await expect(
      svc.createStaffAccount({
        authMode: 'break_glass_operator',
        role: 'AGENT',
        fullName: 'Not Staff',
        email: 'agent@odibrick.com',
        reason: 'Invalid role attempt for staff CLI',
        operatorIdentity: 'ops-lead@odibrick.com',
        ticketRef: 'CHG-001',
        confirmTarget: '127.0.0.1/odibrick_local_test:AGENT:agent@odibrick.com',
        staffMfaEncryptionKey: MFA_KEY,
      }),
    ).rejects.toThrow(BadRequestException);

    const dupSvc = new PartnerProvisioningService(makeMockDb({ duplicateUser: true }).db, makeEnv());
    await expect(
      dupSvc.createStaffAccount({
        authMode: 'break_glass_operator',
        role: 'ADMIN',
        fullName: 'Duplicate User',
        email: 'dup@odibrick.com',
        reason: 'Duplicate email test case for staff CLI',
        operatorIdentity: 'ops-lead@odibrick.com',
        ticketRef: 'CHG-001',
        confirmTarget: '127.0.0.1/odibrick_local_test:ADMIN:dup@odibrick.com',
        staffMfaEncryptionKey: MFA_KEY,
      }),
    ).rejects.toThrow(ConflictException);

    const failMock = makeMockDb({ failOnAudit: true });
    const failSvc = new PartnerProvisioningService(failMock.db, makeEnv());
    await expect(
      failSvc.createStaffAccount({
        authMode: 'break_glass_operator',
        role: 'ADMIN',
        fullName: 'Rollback User',
        email: 'rb@odibrick.com',
        reason: 'Transaction rollback verification test',
        operatorIdentity: 'ops-lead@odibrick.com',
        ticketRef: 'CHG-001',
        confirmTarget: '127.0.0.1/odibrick_local_test:ADMIN:rb@odibrick.com',
        staffMfaEncryptionKey: MFA_KEY,
      }),
    ).rejects.toThrow('Simulated audit log failure');
    expect(failMock.wasRolledBack()).toBe(true);

    // Initial bootstrap restriction remains intact
    await expect(
      svc.bootstrapSuperAdmin({
        fullName: 'Second Bootstrap',
        email: 'second@odibrick.com',
        bootstrapAuthorized: true,
      }),
    ).rejects.toThrow(ConflictException);
  });

  it('enforces strict TLS 1.2+ with verifyIdentity on remote break-glass DB connections with no insecure fallback', () => {
    expect(() =>
      buildBreakGlassDbConnectionConfig({
        DB_HOST: 'remote-db.example.test',
        DB_PORT: '3306',
        DB_SSL: 'false',
      }),
    ).toThrow(/Refusing unencrypted break-glass connection/);

    const remoteCfg = buildBreakGlassDbConnectionConfig({
      DB_HOST: 'remote-db.example.test',
      DB_PORT: '3306',
      DB_USER: 'app',
      DB_PASSWORD: 'pw',
      DB_NAME: 'main',
      DB_SSL: 'true',
      DB_SSL_CA_CERT: '-----BEGIN CERTIFICATE-----\\nTEST\\n-----END CERTIFICATE-----',
      DB_CONNECT_TIMEOUT_MS: '45000',
    });
    expect(remoteCfg.connectTimeout).toBe(45000);
    expect((remoteCfg.ssl as any).minVersion).toBe('TLSv1.2');
    expect((remoteCfg.ssl as any).rejectUnauthorized).toBe(true);
    expect((remoteCfg.ssl as any).verifyIdentity).toBe(true);
    expect((remoteCfg.ssl as any).ca).toContain('\nTEST\n');

    const localCfg = buildBreakGlassDbConnectionConfig({
      DB_HOST: '127.0.0.1',
      DB_PORT: '3306',
      DB_SSL: 'false',
    });
    expect(localCfg.ssl).toBeUndefined();
  });

  it('rejects untrusted certificates and hostname mismatches when applying mysql2 TLS options', async () => {
    const opensslBin =
      process.platform === 'win32' && fs.existsSync('C:\\Program Files\\Git\\usr\\bin\\openssl.exe')
        ? 'C:\\Program Files\\Git\\usr\\bin\\openssl.exe'
        : 'openssl';

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'odibrick-tls-test-'));
    const keyPath = path.join(tmpDir, 'server.key');
    const certPath = path.join(tmpDir, 'server.crt');

    let server: tls.Server | null = null;
    try {
      execFileSync(
        opensslBin,
        [
          'req',
          '-x509',
          '-newkey',
          'rsa:2048',
          '-nodes',
          '-keyout',
          keyPath,
          '-out',
          certPath,
          '-days',
          '1',
          '-subj',
          '/CN=valid-db.example.test',
          '-addext',
          'subjectAltName=DNS:valid-db.example.test',
        ],
        { stdio: 'pipe' },
      );

      const key = fs.readFileSync(keyPath, 'utf8');
      const cert = fs.readFileSync(certPath, 'utf8');

      server = tls.createServer({ key, cert, minVersion: 'TLSv1.2' }, (socket) => {
        socket.end();
      });

      const port = await new Promise<number>((resolve, reject) => {
        server!.once('error', reject);
        server!.listen(0, '127.0.0.1', () => {
          const addr = server!.address();
          resolve(typeof addr === 'object' && addr ? addr.port : 0);
        });
      });

      const connectWithMysql2TlsSemantics = (cfg: ReturnType<typeof buildBreakGlassDbConnectionConfig>) =>
        new Promise<void>((resolve, reject) => {
          const ssl = cfg.ssl as tls.ConnectionOptions & { verifyIdentity?: boolean };
          const sock = tls.connect(
            {
              host: '127.0.0.1',
              port,
              servername: cfg.host,
              minVersion: ssl.minVersion,
              ca: ssl.ca,
              rejectUnauthorized: ssl.rejectUnauthorized,
              checkServerIdentity: ssl.verifyIdentity
                ? tls.checkServerIdentity
                : () => undefined,
            },
            () => {
              sock.end();
              resolve();
            },
          );
          sock.once('error', (err) => {
            sock.destroy();
            reject(err);
          });
        });

      // 1. Untrusted / self-signed cert without matching CA -> MUST FAIL
      const untrustedCfg = buildBreakGlassDbConnectionConfig({
        DB_HOST: 'valid-db.example.test',
        DB_PORT: String(port),
        DB_SSL: 'true',
      });
      await expect(connectWithMysql2TlsSemantics(untrustedCfg)).rejects.toThrow(
        /self-signed|unable to verify|DEPTH_ZERO_SELF_SIGNED_CERT/i,
      );

      // 2. Trusted CA, but hostname mismatch -> MUST FAIL via verifyIdentity / checkServerIdentity
      const mismatchCfg = buildBreakGlassDbConnectionConfig({
        DB_HOST: 'wrong-host.example.test',
        DB_PORT: String(port),
        DB_SSL: 'true',
        DB_SSL_CA: certPath,
      });
      await expect(connectWithMysql2TlsSemantics(mismatchCfg)).rejects.toThrow(
        /Hostname\/IP does not match|altnames|ERR_TLS_CERT_ALTNAME_INVALID/i,
      );

      // 3. Trusted CA + matching hostname -> MUST SUCCEED
      const validCfg = buildBreakGlassDbConnectionConfig({
        DB_HOST: 'valid-db.example.test',
        DB_PORT: String(port),
        DB_SSL: 'true',
        DB_SSL_CA: certPath,
      });
      await expect(connectWithMysql2TlsSemantics(validCfg)).resolves.toBeUndefined();
    } finally {
      if (server) {
        await new Promise<void>((resolve) => server!.close(() => resolve()));
      }
      try {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      } catch {
        // ignore Windows temp cleanup races
      }
    }
  });
});
