import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  PartnerProvisioningService,
  ProvisioningConn,
  ProvisioningDb,
  REQUIRED_PARTNER_MIGRATIONS,
  validateProvisioningEnv,
} from './partner-provisioning.service';
import { hashPasswordWithPepper, verifyPasswordWithPepper } from '../../common/util/password';
import { PartnerOnboardingAuthService } from '../../common/auth/partner-onboarding-auth.service';
import { DatabaseService } from '../../common/database/database.service';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { assertSafeSeedEnvironment } = require('../../../../../database/seed/seed-guard.js');

describe('Phase 8E / 8F.1B — Partner Provisioning, Bootstrap, CLI Auth, Session Version & Seed Guard', () => {
  let db: jest.Mocked<ProvisioningDb>;
  let conn: jest.Mocked<ProvisioningConn>;
  let service: PartnerProvisioningService;
  let adminPasswordHash: string;

  const ADMIN_EMAIL = 'admin@odibrick.internal';
  const ADMIN_PASS = 'AdminTestPass#8F1B!';

  const testEnv = {
    dbHost: '127.0.0.1',
    dbName: 'odibrick_disposable_test',
    dbUser: 'odibrick_test',
    nodeEnv: 'test',
    accessMode: 'PARTNER_ONBOARDING' as const,
    passwordPepper: 'test-pepper-8e',
    isTestFixture: true,
  };

  beforeAll(async () => {
    adminPasswordHash = await hashPasswordWithPepper(ADMIN_PASS, testEnv.passwordPepper);
  });

  const mockMigrationsPresent = () => {
    db.query.mockResolvedValueOnce(
      REQUIRED_PARTNER_MIGRATIONS.map((filename) => ({ filename })),
    );
  };

  const mockAdminActor = () => {
    db.one.mockResolvedValueOnce({
      id: 1,
      email: ADMIN_EMAIL,
      password_hash: adminPasswordHash,
      role_code: 'SUPER_ADMIN',
    });
  };

  beforeEach(() => {
    conn = {
      execute: jest.fn().mockResolvedValue([{ affectedRows: 1, insertId: 501 }, []]),
      query: jest.fn().mockResolvedValue([[{ id: 1 }], []]),
    };
    db = {
      query: jest.fn().mockResolvedValue([]),
      one: jest.fn().mockResolvedValue(null),
      execute: jest.fn().mockResolvedValue({ affectedRows: 1 }),
      transaction: jest.fn(async <T>(fn: (c: ProvisioningConn) => Promise<T>): Promise<T> => fn(conn)) as unknown as jest.Mocked<ProvisioningDb>['transaction'],
    };
    service = new PartnerProvisioningService(db, testEnv);
  });

  it('bootstraps initial SUPER_ADMIN atomically when authorized and refuses unauthorized, duplicate, or missing-role attempts', async () => {
    // 1. Fails closed when bootstrapAuthorized is false
    await expect(
      service.bootstrapSuperAdmin({
        fullName: 'Initial Admin',
        email: 'init.admin@odibrick.internal',
        bootstrapAuthorized: false,
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);

    // 2. Succeeds atomically on empty DB with canonical roles present
    mockMigrationsPresent();
    conn.query
      .mockResolvedValueOnce([
        [
          { id: 1, code: 'SUPER_ADMIN' },
          { id: 2, code: 'ADMIN' },
          { id: 11, code: 'AGENT' },
          { id: 12, code: 'BUILDER' },
        ],
        [],
      ])
      .mockResolvedValueOnce([[{ cnt: 0 }], []]) // no existing SUPER_ADMIN
      .mockResolvedValueOnce([[], []]); // no duplicate email

    const boot = await service.bootstrapSuperAdmin({
      fullName: 'Initial Admin',
      email: 'Init.Admin@Odibrick.Internal',
      bootstrapAuthorized: true,
    });
    expect(boot).toMatchObject({
      userId: 501,
      email: 'init.admin@odibrick.internal',
      role: 'SUPER_ADMIN',
      status: 'ACTIVE',
    });
    expect(boot.generatedPassword.length).toBeGreaterThanOrEqual(18);
    const storedHash = (conn.execute.mock.calls[0][1] as any[])[3] as string;
    await expect(
      verifyPasswordWithPepper(storedHash, boot.generatedPassword, testEnv.passwordPepper),
    ).resolves.toBe(true);
    expect(JSON.stringify(conn.execute.mock.calls.map((c) => c[1]))).not.toContain(boot.generatedPassword);

    // 3. Refuses if ANY SUPER_ADMIN assignment already exists (including suspended/disabled)
    mockMigrationsPresent();
    conn.query
      .mockResolvedValueOnce([
        [
          { id: 1, code: 'SUPER_ADMIN' },
          { id: 2, code: 'ADMIN' },
          { id: 11, code: 'AGENT' },
          { id: 12, code: 'BUILDER' },
        ],
        [],
      ])
      .mockResolvedValueOnce([[{ cnt: 1 }], []]);

    await expect(
      service.bootstrapSuperAdmin({
        fullName: 'Second Admin',
        email: 'second@odibrick.internal',
        bootstrapAuthorized: true,
      }),
    ).rejects.toBeInstanceOf(ConflictException);

    // 4. Fails closed if mandatory role reference data is missing
    mockMigrationsPresent();
    conn.query.mockResolvedValueOnce([[{ id: 1, code: 'SUPER_ADMIN' }], []]);
    await expect(
      service.bootstrapSuperAdmin({
        fullName: 'Missing Roles Admin',
        email: 'missing@odibrick.internal',
        bootstrapAuthorized: true,
      }),
    ).rejects.toThrow(/Mandatory role reference data missing/i);
  });

  it('rejects unauthenticated or wrong-password CLI operators across create, list, inspect, and manage', async () => {
    // Wrong password on createPartner
    mockMigrationsPresent();
    mockAdminActor();
    await expect(
      service.createPartner({
        role: 'AGENT',
        fullName: 'Unauth Test',
        email: 'unauth@partner.test',
        actorEmail: ADMIN_EMAIL,
        actorPassword: 'WrongPassword!1',
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);

    // Missing password on listPartners
    mockMigrationsPresent();
    await expect(service.listPartners(ADMIN_EMAIL, '')).rejects.toBeInstanceOf(ForbiddenException);

    // Wrong password on inspectPartner
    mockMigrationsPresent();
    mockAdminActor();
    await expect(
      service.inspectPartner('ravi@primerealty.test', ADMIN_EMAIL, 'WrongPassword!2'),
    ).rejects.toBeInstanceOf(ForbiddenException);

    // Valid password on listPartners succeeds
    mockMigrationsPresent();
    mockAdminActor();
    db.query.mockResolvedValueOnce([]);
    await expect(service.listPartners(ADMIN_EMAIL, ADMIN_PASS)).resolves.toEqual([]);
  });

  it('provisions an AGENT atomically with agents profile, ACTIVE grant, compatible Argon2id hash, no fake KYC/OTP, and no plaintext password in audit logs', async () => {
    mockMigrationsPresent();
    mockAdminActor();
    db.one.mockResolvedValueOnce(null); // no duplicate

    const res = await service.createPartner({
      role: 'AGENT',
      fullName: 'Ravi Kumar',
      organisationName: 'Bengaluru Prime Realty',
      email: 'Ravi@PrimeRealty.test',
      phone: '9876543210',
      actorEmail: ADMIN_EMAIL,
      actorPassword: ADMIN_PASS,
    });

    expect(res).toMatchObject({
      userId: 501,
      email: 'ravi@primerealty.test',
      phone: '9876543210',
      role: 'AGENT',
      organisationName: 'Bengaluru Prime Realty',
      status: 'ACTIVE',
      grantStatus: 'ACTIVE',
    });
    expect(res.generatedPassword.length).toBeGreaterThanOrEqual(18);

    // Verify password hash stored in users matches AuthService Argon2id + pepper
    const userInsert = conn.execute.mock.calls[0];
    expect(userInsert[0]).toContain("VALUES (?, ?, ?, ?, NOW(), 1, ?, 'ACTIVE', NULL, NULL, 0)");
    const storedHash = (userInsert[1] as any[])[3] as string;
    await expect(
      verifyPasswordWithPepper(storedHash, res.generatedPassword, testEnv.passwordPepper),
    ).resolves.toBe(true);

    // Verify agents profile created UNVERIFIED, no kyc_records touched, grant created ACTIVE
    const allSql = conn.execute.mock.calls.map((c) => c[0]).join('\n');
    expect(allSql).toContain('INSERT INTO agents (user_id, agency_name, verification_status)');
    expect(allSql).toContain('INSERT INTO partner_onboarding_grants');
    expect(allSql).not.toContain('kyc_records');

    // Plaintext password MUST NEVER appear in any SQL or audit log metadata
    const allParamsSerialized = JSON.stringify(conn.execute.mock.calls.map((c) => c[1]));
    expect(allParamsSerialized).not.toContain(res.generatedPassword);
  });

  it('provisions a BUILDER atomically with builders profile and ACTIVE grant', async () => {
    mockMigrationsPresent();
    mockAdminActor();
    db.one.mockResolvedValueOnce(null);

    const res = await service.createPartner({
      role: 'BUILDER',
      fullName: 'Suresh Patnaik',
      organisationName: 'Kalinga Developers',
      email: 'suresh@kalinga.test',
      actorEmail: ADMIN_EMAIL,
      actorPassword: ADMIN_PASS,
    });

    expect(res.role).toBe('BUILDER');
    expect(res.phone).toBeNull();
    const allSql = conn.execute.mock.calls.map((c) => c[0]).join('\n');
    expect(allSql).toContain('INSERT INTO builders (user_id, company_name, verification_status)');
    expect(allSql).not.toContain('kyc_records');
  });

  it('rolls back atomically when a mid-transaction insert fails', async () => {
    mockMigrationsPresent();
    mockAdminActor();
    db.one.mockResolvedValueOnce(null);

    let rolledBack = false;
    db.transaction.mockImplementationOnce(async (fn) => {
      try {
        return await fn(conn);
      } catch (err) {
        rolledBack = true;
        throw err;
      }
    });
    conn.execute
      .mockResolvedValueOnce([{ insertId: 502 }, []]) // users
      .mockRejectedValueOnce(new Error('DB constraint failure')); // user_roles fails

    await expect(
      service.createPartner({
        role: 'AGENT',
        fullName: 'Fail Case',
        email: 'fail@partner.test',
        actorEmail: ADMIN_EMAIL,
        actorPassword: ADMIN_PASS,
      }),
    ).rejects.toThrow('DB constraint failure');
    expect(rolledBack).toBe(true);
  });

  it('rejects duplicate accounts, invalid roles, missing migrations, and invalid environments', async () => {
    // Duplicate email/phone
    mockMigrationsPresent();
    mockAdminActor();
    db.one.mockResolvedValueOnce({ id: 99 });
    await expect(
      service.createPartner({
        role: 'AGENT',
        fullName: 'Dup Agent',
        email: 'dup@partner.test',
        actorEmail: ADMIN_EMAIL,
        actorPassword: ADMIN_PASS,
      }),
    ).rejects.toBeInstanceOf(ConflictException);

    // Invalid roles (OWNER, TENANT, ADMIN, SUPER_ADMIN)
    for (const badRole of ['OWNER', 'TENANT', 'ADMIN', 'SUPER_ADMIN']) {
      mockMigrationsPresent();
      mockAdminActor();
      await expect(
        service.createPartner({
          role: badRole,
          fullName: 'Bad Role',
          email: 'bad@partner.test',
          actorEmail: ADMIN_EMAIL,
          actorPassword: ADMIN_PASS,
        }),
      ).rejects.toBeInstanceOf(BadRequestException);
    }

    // Missing migration 028/029
    db.query.mockResolvedValueOnce([{ filename: '027_partner_onboarding_and_private_listing.sql' }]);
    await expect(service.verifyRequiredMigrations()).rejects.toThrow(/029_partner_session_version\.sql/);

    // Invalid env configs (missing DB vars, invalid mode, missing prod pepper)
    expect(() => validateProvisioningEnv({ DB_HOST: '', DB_NAME: '', DB_USER: '' })).toThrow(
      /Explicit DB_HOST, DB_NAME, and DB_USER/i,
    );
    expect(() =>
      validateProvisioningEnv({
        DB_HOST: 'localhost',
        DB_NAME: 'testdb',
        DB_USER: 'u',
        APP_ACCESS_MODE: 'INVALID',
      }),
    ).toThrow(/Invalid APP_ACCESS_MODE/i);
    expect(() =>
      validateProvisioningEnv({
        DB_HOST: 'prod.aivencloud.com',
        DB_NAME: 'odibrick_prod',
        DB_USER: 'u',
        NODE_ENV: 'production',
        APP_ACCESS_MODE: 'PARTNER_ONBOARDING',
        PASSWORD_PEPPER: '',
      }),
    ).toThrow(/PASSWORD_PEPPER must be configured in production/i);
  });

  it('resets partner password with monotonic session_version increment, revokes refresh tokens, and invalidates same-second or missing-version tokens immediately', async () => {
    mockMigrationsPresent();
    mockAdminActor();
    db.one.mockResolvedValueOnce({
      id: 501,
      email: 'ravi@primerealty.test',
      status: 'ACTIVE',
      grant_status: 'ACTIVE',
      grant_role: 'AGENT',
    });
    db.query.mockResolvedValueOnce([{ code: 'AGENT' }]);

    const res = await service.resetPartnerPassword(
      'ravi@primerealty.test',
      'Partner forgot credentials',
      ADMIN_EMAIL,
      ADMIN_PASS,
    );

    const allSql = conn.execute.mock.calls.map((c) => c[0]).join('\n');
    expect(allSql).toContain('session_version = session_version + 1');
    expect(allSql).toContain('UPDATE refresh_tokens SET revoked_at = NOW() WHERE user_id = ?');
    expect(JSON.stringify(conn.execute.mock.calls.map((c) => c[1]))).not.toContain(res.generatedPassword);

    // Verify monotonic session_version invalidates same-second tokens AND fails closed when sv is missing
    const sameSec = Math.floor(new Date('2026-12-01T12:00:00Z').getTime() / 1000);
    const mockApiDb = {
      one: jest.fn().mockResolvedValue({
        user_status: 'ACTIVE',
        password_changed_at: new Date('2026-12-01T12:00:00Z'),
        session_version: 2,
        grant_status: 'ACTIVE',
        grant_role_code: 'AGENT',
      }),
      query: jest.fn().mockResolvedValue([{ code: 'AGENT' }]),
    } as unknown as DatabaseService;

    const partnerAuth = new PartnerOnboardingAuthService(
      mockApiDb,
      { get: () => 'PARTNER_ONBOARDING' } as unknown as ConfigService,
    );

    // Old token (sv=1) issued in the EXACT SAME SECOND is rejected
    const sameSecOld = await partnerAuth.evaluatePortalEligibility(501, {
      sessionVersion: 1,
      requireSessionVersion: true,
      tokenIssuedAtSec: sameSec,
    });
    expect(sameSecOld.allowed).toBe(false);

    // Missing sessionVersion fails closed in partner mode
    const missingSv = await partnerAuth.evaluatePortalEligibility(501, {
      requireSessionVersion: true,
      tokenIssuedAtSec: sameSec + 10,
    });
    expect(missingSv.allowed).toBe(false);

    // Current sessionVersion (sv=2) succeeds
    const validSv = await partnerAuth.evaluatePortalEligibility(501, {
      sessionVersion: 2,
      requireSessionVersion: true,
      tokenIssuedAtSec: sameSec,
    });
    expect(validSv.allowed).toBe(true);
  });

  it('suspends, revokes grant (incrementing session_version), and reactivates without resetting session_version while preserving properties and refusing staff accounts', async () => {
    // Suspend
    mockMigrationsPresent();
    mockAdminActor();
    db.one.mockResolvedValueOnce({
      id: 501,
      email: 'ravi@primerealty.test',
      status: 'ACTIVE',
      grant_status: 'ACTIVE',
      grant_role: 'AGENT',
    });
    db.query.mockResolvedValueOnce([{ code: 'AGENT' }]);
    const susp = await service.suspendOrDisablePartner(
      'ravi@primerealty.test',
      'SUSPENDED',
      'Compliance review',
      ADMIN_EMAIL,
      ADMIN_PASS,
    );
    expect(susp.status).toBe('SUSPENDED');
    const suspSql = conn.execute.mock.calls.map((c) => c[0]).join('\n');
    expect(suspSql).toContain('session_version = session_version + 1');
    expect(suspSql).toContain('UPDATE refresh_tokens SET revoked_at = NOW()');
    expect(suspSql).not.toContain('DELETE FROM properties');
    expect(suspSql).not.toContain('DELETE FROM property_images');

    // Revoke grant
    conn.execute.mockClear();
    mockMigrationsPresent();
    mockAdminActor();
    db.one.mockResolvedValueOnce({
      id: 501,
      email: 'ravi@primerealty.test',
      status: 'ACTIVE',
      grant_status: 'ACTIVE',
      grant_role: 'AGENT',
    });
    db.query.mockResolvedValueOnce([{ code: 'AGENT' }]);
    const rev = await service.revokePartnerGrant(
      'ravi@primerealty.test',
      'Offboarded',
      ADMIN_EMAIL,
      ADMIN_PASS,
    );
    expect(rev.grantStatus).toBe('REVOKED');
    expect(conn.execute.mock.calls.map((c) => c[0]).join('\n')).toContain('session_version = session_version + 1');

    // Reactivate (never alters roles, KYC, or resets session_version)
    conn.execute.mockClear();
    mockMigrationsPresent();
    mockAdminActor();
    db.one.mockResolvedValueOnce({
      id: 501,
      email: 'ravi@primerealty.test',
      status: 'SUSPENDED',
      grant_status: 'REVOKED',
      grant_role: 'AGENT',
    });
    db.query.mockResolvedValueOnce([{ code: 'AGENT' }]);
    const react = await service.reactivatePartner(
      'ravi@primerealty.test',
      'Re-approved',
      ADMIN_EMAIL,
      ADMIN_PASS,
    );
    expect(react).toMatchObject({ status: 'ACTIVE', grantStatus: 'ACTIVE' });
    const reactSql = conn.execute.mock.calls.map((c) => c[0]).join('\n');
    expect(reactSql).not.toContain('session_version');
    expect(reactSql).not.toContain('kyc_records');
    expect(reactSql).not.toContain('user_roles');
    expect(reactSql).not.toContain('email_verified_at');

    // Refuse modifying staff/multi-role account
    mockMigrationsPresent();
    mockAdminActor();
    db.one.mockResolvedValueOnce({
      id: 1,
      email: ADMIN_EMAIL,
      status: 'ACTIVE',
      grant_status: 'ACTIVE',
      grant_role: 'AGENT',
    });
    db.query.mockResolvedValueOnce([{ code: 'AGENT' }, { code: 'SUPER_ADMIN' }]);
    await expect(
      service.suspendOrDisablePartner(ADMIN_EMAIL, 'SUSPENDED', 'test', ADMIN_EMAIL, ADMIN_PASS),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('blocks demo seeding in production or PARTNER_ONBOARDING while preserving FULL dev seeding', () => {
    expect(() => assertSafeSeedEnvironment({ NODE_ENV: 'production', DB_NAME: 'odibrick' })).toThrow(
      /NODE_ENV=production/i,
    );
    expect(() =>
      assertSafeSeedEnvironment({ NODE_ENV: 'development', APP_ACCESS_MODE: 'PARTNER_ONBOARDING', DB_NAME: 'odibrick' }),
    ).toThrow(/PARTNER_ONBOARDING/i);
    expect(() =>
      assertSafeSeedEnvironment({ NODE_ENV: 'development', APP_ACCESS_MODE: 'FULL', DB_NAME: 'odibrick_prod' }),
    ).toThrow(/production-named database/i);
    expect(() =>
      assertSafeSeedEnvironment({
        NODE_ENV: 'development',
        APP_ACCESS_MODE: 'FULL',
        DB_NAME: 'odibrick_dev',
        PUBLIC_WEB_URL: 'https://odibrick.com',
      }),
    ).toThrow(/odibrick\.com/i);

    // Legitimate FULL development seeding succeeds
    expect(() =>
      assertSafeSeedEnvironment({
        NODE_ENV: 'development',
        APP_ACCESS_MODE: 'FULL',
        DB_NAME: 'odibrick_staging',
        PUBLIC_WEB_URL: 'http://localhost:3000',
      }),
    ).not.toThrow();
  });
});
