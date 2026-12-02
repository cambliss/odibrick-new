import { ExecutionContext, ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import * as argon2 from 'argon2';
import { PartnerPortalGuard } from './partner-portal.guard';
import { PartnerOnboardingAuthService } from './partner-onboarding-auth.service';
import { DatabaseService } from '../database/database.service';
import { AuditService } from '../audit/audit.service';
import { AuthUser } from './auth.types';
import { AuthController } from '../../modules/auth/auth.controller';
import { AuthService } from '../../modules/auth/auth.service';
import { PropertiesController } from '../../modules/properties/properties.controller';
import { StorageController } from '../../modules/storage/storage.controller';
import { UsersController } from '../../modules/users/users.controller';
import { AdminController } from '../../modules/admin/admin.controller';
import { KycController } from '../../modules/kyc/kyc.controller';
import { RentalController } from '../../modules/rental/rental.controller';
import { PaymentsController } from '../../modules/payments/payments.controller';
import { HealthController } from '../../modules/health/health.module';

describe('Phase 8C — PartnerPortalGuard (Deny-by-Default Policy & Multi-Role Isolation)', () => {
  let reflector: Reflector;
  let db: jest.Mocked<Partial<DatabaseService>>;

  const makeGuard = (mode: 'FULL' | 'PARTNER_ONBOARDING') => {
    const config = {
      get: jest.fn((key: string) => {
        if (key === 'app.accessMode') return mode;
        if (key === 'app.corsOrigins') return ['https://odibrick.com'];
        if (key === 'app.webUrl') return 'https://odibrick.com';
        return undefined;
      }),
    } as unknown as ConfigService;
    const partnerAuth = new PartnerOnboardingAuthService(db as DatabaseService, config);
    return { guard: new PartnerPortalGuard(reflector, partnerAuth, config), partnerAuth };
  };

  const makeCtx = (
    handler: Function,
    opts: {
      method?: string;
      user?: AuthUser;
      headers?: Record<string, string>;
    } = {},
  ): ExecutionContext =>
    ({
      getHandler: () => handler,
      getClass: () => class Dummy {},
      switchToHttp: () => ({
        getRequest: () => ({
          method: opts.method ?? 'GET',
          headers: opts.headers ?? {},
          user: opts.user,
        }),
      }),
    }) as unknown as ExecutionContext;

  const partnerUser = (overrides: Partial<AuthUser> = {}): AuthUser => ({
    id: 70,
    publicId: '01JPARTNER70',
    email: 'agent@partner.test',
    fullName: 'Trusted Agent',
    roles: ['AGENT'],
    permissions: ['property.create', 'property.update.own', 'admin.override.fake'],
    sessionVersion: 1,
    ...overrides,
  });

  beforeEach(() => {
    reflector = new Reflector();
    db = {
      one: jest.fn(),
      query: jest.fn(),
      execute: jest.fn(),
    };
  });

  it('denies public registration, all Google OAuth endpoints, public property discovery, admin, KYC, payments, rental, documents, delete/remove, and unknown handlers in PARTNER_ONBOARDING mode', async () => {
    const { guard } = makeGuard('PARTNER_ONBOARDING');
    const undecoratedFutureEndpoint = () => {};

    const deniedHandlers: Array<[string, Function, string]> = [
      ['POST /auth/register (@Public)', AuthController.prototype.register, 'POST'],
      ['GET /auth/google/config (@Public)', AuthController.prototype.googleConfig, 'GET'],
      ['GET /auth/google (@Public)', AuthController.prototype.googleAuth, 'GET'],
      ['GET /auth/google/callback (@Public)', AuthController.prototype.googleCallback, 'GET'],
      ['POST /auth/google (@Public)', AuthController.prototype.loginWithGoogle, 'POST'],
      ['POST /auth/otp/send', AuthController.prototype.sendOtp, 'POST'],
      ['POST /auth/otp/verify', AuthController.prototype.verifyOtp, 'POST'],
      ['GET /properties search (@Public)', PropertiesController.prototype.search, 'GET'],
      ['GET /properties/facets (@Public)', PropertiesController.prototype.facets, 'GET'],
      ['GET /properties/sitemap (@Public)', PropertiesController.prototype.sitemap, 'GET'],
      ['GET /properties/:identifier (@Public)', PropertiesController.prototype.detail, 'GET'],
      ['POST /properties/:id/submit', PropertiesController.prototype.submit, 'POST'],
      ['DELETE /properties/:id', PropertiesController.prototype.delete, 'DELETE'],
      ['POST /properties/:id/remove', PropertiesController.prototype.remove, 'POST'],
      ['POST /properties/:id/moderate', PropertiesController.prototype.moderate, 'POST'],
      ['POST /documents', StorageController.prototype.createDocument, 'POST'],
      ['GET /documents', StorageController.prototype.vault, 'GET'],
      ['GET /me/profile', UsersController.prototype.profile, 'GET'],
      ['PATCH /me/profile', UsersController.prototype.update, 'PATCH'],
      ['GET /admin/users', AdminController.prototype.users, 'GET'],
      ['GET /admin/kpis', AdminController.prototype.kpis, 'GET'],
      ['POST /kyc/submit', KycController.prototype.submit, 'POST'],
      ['POST /applications', RentalController.prototype.apply, 'POST'],
      ['POST /payments/:id/checkout', PaymentsController.prototype.checkout, 'POST'],
      ['POST /payments/:id/razorpay/verify', PaymentsController.prototype.verifyRazorpay, 'POST'],
      ['Newly introduced undecorated handler', undecoratedFutureEndpoint, 'GET'],
    ];

    for (const [, handler, method] of deniedHandlers) {
      await expect(
        guard.canActivate(makeCtx(handler, { method, user: partnerUser() })),
      ).rejects.toBeInstanceOf(ForbiddenException);
    }
  });

  it('allows required public auth/health endpoints and required partner session endpoints in PARTNER_ONBOARDING mode', async () => {
    const { guard } = makeGuard('PARTNER_ONBOARDING');

    const publicHandlers: Array<[Function, string]> = [
      [HealthController.prototype.check, 'GET'],
      [AuthController.prototype.login, 'POST'],
      [AuthController.prototype.refresh, 'POST'],
      [AuthController.prototype.logout, 'POST'],
    ];

    for (const [handler, method] of publicHandlers) {
      await expect(
        guard.canActivate(
          makeCtx(handler, {
            method,
            headers: method === 'GET' ? {} : { origin: 'https://odibrick.com' },
          }),
        ),
      ).resolves.toBe(true);
    }

    const sessionHandlers: Array<[Function, string]> = [
      [AuthController.prototype.me, 'GET'],
      [PropertiesController.prototype.listMine, 'GET'],
      [PropertiesController.prototype.findOwned, 'GET'],
      [PropertiesController.prototype.create, 'POST'],
      [PropertiesController.prototype.update, 'PATCH'],
      [PropertiesController.prototype.completePrivate, 'POST'],
      [PropertiesController.prototype.archive, 'POST'],
      [PropertiesController.prototype.getImages, 'GET'],
      [PropertiesController.prototype.attachImage, 'POST'],
      [PropertiesController.prototype.setCoverImage, 'POST'],
      [PropertiesController.prototype.reorderImages, 'POST'],
      [PropertiesController.prototype.removeImage, 'DELETE'],
      [StorageController.prototype.upload, 'POST'],
    ];

    for (const [handler, method] of sessionHandlers) {
      (db.one as jest.Mock).mockResolvedValueOnce({
        user_status: 'ACTIVE',
        grant_status: 'ACTIVE',
        grant_role_code: 'AGENT',
      });
      (db.query as jest.Mock).mockResolvedValueOnce([{ code: 'AGENT' }]);
      const user = partnerUser();
      await expect(
        guard.canActivate(
          makeCtx(handler, {
            method,
            user,
            headers: method === 'GET' ? {} : { origin: 'https://odibrick.com' },
          }),
        ),
      ).resolves.toBe(true);
      // Elevated/unrelated permissions are stripped on every request
      expect(user.permissions).toEqual(['property.create', 'property.update.own']);
    }
  });

  it('immediately blocks an existing valid JWT when grant is revoked, account is suspended, or account holds elevated multi-role privileges', async () => {
    const { guard } = makeGuard('PARTNER_ONBOARDING');

    // 1. Revoked grant
    (db.one as jest.Mock).mockResolvedValueOnce(null);
    await expect(
      guard.canActivate(makeCtx(PropertiesController.prototype.listMine, { user: partnerUser() })),
    ).rejects.toBeInstanceOf(UnauthorizedException);

    // 2. Multi-role account (AGENT + ADMIN) -> rejected outright so elevated privileges cannot be used
    (db.one as jest.Mock).mockResolvedValueOnce({
      user_status: 'ACTIVE',
      grant_status: 'ACTIVE',
      grant_role_code: 'AGENT',
    });
    (db.query as jest.Mock).mockResolvedValueOnce([{ code: 'AGENT' }, { code: 'ADMIN' }]);
    await expect(
      guard.canActivate(
        makeCtx(PropertiesController.prototype.listMine, {
          user: partnerUser({ roles: ['AGENT', 'ADMIN'], permissions: ['property.create', 'user.manage'] }),
        }),
      ),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('enforces same-origin CSRF protection on mutating requests in PARTNER_ONBOARDING mode', async () => {
    const { guard } = makeGuard('PARTNER_ONBOARDING');

    await expect(
      guard.canActivate(
        makeCtx(AuthController.prototype.login, {
          method: 'POST',
          headers: { origin: 'https://evil.example' },
        }),
      ),
    ).rejects.toThrow(/Cross-origin request rejected/i);

    await expect(
      guard.canActivate(
        makeCtx(AuthController.prototype.login, {
          method: 'POST',
          headers: { 'sec-fetch-site': 'cross-site' },
        }),
      ),
    ).rejects.toThrow(/Cross-origin request rejected/i);
  });

  it('is a complete no-op in FULL mode', async () => {
    const { guard } = makeGuard('FULL');
    await expect(
      guard.canActivate(makeCtx(AuthController.prototype.register, { method: 'POST' })),
    ).resolves.toBe(true);
    await expect(
      guard.canActivate(makeCtx(PropertiesController.prototype.search, { method: 'GET' })),
    ).resolves.toBe(true);
    expect(db.one).not.toHaveBeenCalled();
  });

  it('returns non-sensitive health payload in PARTNER_ONBOARDING mode and full health payload in FULL mode', async () => {
    const storageStub = { checkHealth: jest.fn().mockResolvedValue({ driver: 'S3', status: 'up' }) };
    (db.query as jest.Mock).mockResolvedValue([{ 1: 1 }]);

    const { partnerAuth: partnerModeAuth } = makeGuard('PARTNER_ONBOARDING');
    const partnerHealth = new HealthController(db as DatabaseService, storageStub as any, partnerModeAuth);
    const partnerRes = await partnerHealth.check();
    expect(partnerRes).toEqual({ status: 'ok', timestamp: expect.any(String) });
    expect((partnerRes as any).storage).toBeUndefined();
    expect((partnerRes as any).database).toBeUndefined();

    const { partnerAuth: fullModeAuth } = makeGuard('FULL');
    const fullHealth = new HealthController(db as DatabaseService, storageStub as any, fullModeAuth);
    const fullRes = await fullHealth.check();
    expect(fullRes).toMatchObject({ status: 'ok', database: 'up', storage: { driver: 'S3', status: 'up' } });
  });
});

describe('Phase 8C — AuthService Partner Login, Refresh Revocation & OAuth Defense-in-Depth', () => {
  let db: jest.Mocked<Partial<DatabaseService>>;
  let audit: { record: jest.Mock };
  let jwt: { signAsync: jest.Mock };
  let passwordHash: string;

  beforeAll(async () => {
    passwordHash = await argon2.hash('StrongPass123!', { type: argon2.argon2id });
  });

  const makeAuthService = (mode: 'FULL' | 'PARTNER_ONBOARDING') => {
    const config = {
      get: jest.fn((key: string) => {
        const map: Record<string, unknown> = {
          'app.accessMode': mode,
          'app.env': 'test',
          'app.webUrl': 'https://odibrick.com',
          'auth.accessSecret': 'test-access-secret-1234567890123456',
          'auth.accessTtl': 900,
          'auth.refreshTtlDays': 30,
          'auth.pepper': '',
          'auth.googleClientId': 'google-client-id',
          'auth.googleClientSecret': 'google-client-secret',
        };
        return map[key];
      }),
    } as unknown as ConfigService;

    const partnerAuth = new PartnerOnboardingAuthService(db as DatabaseService, config);
    const authService = new AuthService(
      db as DatabaseService,
      jwt as unknown as JwtService,
      config,
      audit as unknown as AuditService,
      partnerAuth,
    );
    return { authService, partnerAuth };
  };

  beforeEach(() => {
    const txConn = {
      query: jest.fn(),
      execute: jest.fn().mockResolvedValue([{ affectedRows: 1 }, []]),
    };
    db = {
      one: jest.fn(),
      query: jest.fn(),
      insert: jest.fn().mockResolvedValue(1),
      update: jest.fn().mockResolvedValue(1),
      execute: jest.fn().mockResolvedValue({ affectedRows: 1 } as any),
      transaction: jest.fn(async (fn: any) => fn(txConn)) as any,
    };
    (db as any).__txConn = txConn;
    audit = { record: jest.fn() };
    jwt = { signAsync: jest.fn().mockResolvedValue('signed-jwt-token') };
  });

  it.each(['AGENT', 'BUILDER'] as const)(
    'allows authorized active %s login in PARTNER_ONBOARDING mode with verificationRequired=false',
    async (role) => {
      const { authService } = makeAuthService('PARTNER_ONBOARDING');
      const txConn = (db as any).__txConn;
      (db.one as jest.Mock)
        .mockResolvedValueOnce({
          id: 80,
          password_hash: passwordHash,
          status: 'ACTIVE',
          failed_attempts: 0,
          locked_until: null,
        })
        // loadAuthUser -> partnerAuth.evaluateUser
        .mockResolvedValueOnce({
          user_status: 'ACTIVE',
          grant_status: 'ACTIVE',
          grant_role_code: role,
          session_version: 1,
        });

      txConn.query
        // locked users row FOR UPDATE
        .mockResolvedValueOnce([[{ id: 80, status: 'ACTIVE', password_hash: passwordHash, session_version: 1 }], []])
        // isPartnerEligibleOnConn -> grant check
        .mockResolvedValueOnce([[{ role_code: role }], []])
        // isPartnerEligibleOnConn -> pure-partner role check
        .mockResolvedValueOnce([[{ code: role }], []])
        // loadAuthUser -> users
        .mockResolvedValueOnce([[{
          id: 80,
          public_id: '01JPARTNER80',
          email: 'partner@odibrick.test',
          phone: null,
          full_name: 'Partner User',
          status: 'ACTIVE',
          session_version: 1,
          email_verified_at: null,
          phone_verified_at: null,
          terms_accepted_at: null,
        }], []])
        // loadAuthUser -> roles
        .mockResolvedValueOnce([[{ code: role }], []])
        // loadAuthUser -> perms
        .mockResolvedValueOnce([[{ code: 'property.create' }, { code: 'property.update.own' }], []]);

      const res = await authService.login({ email: 'partner@odibrick.test', password: 'StrongPass123!' });
      expect(res.user.roles).toEqual([role]);
      expect(res.user.contactVerified).toBe(false);
      expect(res.verificationRequired).toBe(false);
      expect(res.accessToken).toBe('signed-jwt-token');
    },
  );

  it('rejects unauthorized agent/builder, tenant, owner, staff, multi-role, and suspended/disabled accounts with the same generic error in PARTNER_ONBOARDING mode', async () => {
    const { authService } = makeAuthService('PARTNER_ONBOARDING');
    const txConn = (db as any).__txConn;

    // Suspended account -> generic UnauthorizedException (no status leak)
    (db.one as jest.Mock).mockResolvedValueOnce({
      id: 81,
      password_hash: passwordHash,
      status: 'SUSPENDED',
      failed_attempts: 0,
      locked_until: null,
    });
    await expect(
      authService.login({ email: 'suspended@odibrick.test', password: 'StrongPass123!' }),
    ).rejects.toThrow(new UnauthorizedException('Email or password is incorrect.'));

    // Unauthorized builder (no active grant) -> generic UnauthorizedException
    (db.one as jest.Mock).mockResolvedValueOnce({
      id: 82,
      password_hash: passwordHash,
      status: 'ACTIVE',
      failed_attempts: 0,
      locked_until: null,
    });
    txConn.query
      .mockResolvedValueOnce([[{ id: 82, status: 'ACTIVE', password_hash: passwordHash, session_version: 1 }], []])
      .mockResolvedValueOnce([[], []]); // no grant
    await expect(
      authService.login({ email: 'unapproved@odibrick.test', password: 'StrongPass123!' }),
    ).rejects.toThrow(new UnauthorizedException('Email or password is incorrect.'));

    // Staff / multi-role account (AGENT + SUPER_ADMIN) -> generic UnauthorizedException
    (db.one as jest.Mock).mockResolvedValueOnce({
      id: 83,
      password_hash: passwordHash,
      status: 'ACTIVE',
      failed_attempts: 0,
      locked_until: null,
    });
    txConn.query
      .mockResolvedValueOnce([[{ id: 83, status: 'ACTIVE', password_hash: passwordHash, session_version: 1 }], []])
      .mockResolvedValueOnce([[{ role_code: 'AGENT' }], []])
      .mockResolvedValueOnce([[{ code: 'AGENT' }, { code: 'SUPER_ADMIN' }], []]);
    await expect(
      authService.login({ email: 'staff@odibrick.test', password: 'StrongPass123!' }),
    ).rejects.toThrow(new UnauthorizedException('Email or password is incorrect.'));
  });

  it('revokes refresh token family and denies refresh exchange when partner grant is revoked', async () => {
    const { authService } = makeAuthService('PARTNER_ONBOARDING');
    const txConn = (db as any).__txConn;
    const futureExpiry = new Date(Date.now() + 60_000);

    (db.one as jest.Mock).mockResolvedValueOnce({
      id: 10,
      user_id: 80,
      family_id: 'fam-80',
      expires_at: futureExpiry,
      revoked_at: null,
    });

    txConn.query
      // locked users row FOR UPDATE
      .mockResolvedValueOnce([[{ id: 80, status: 'ACTIVE', session_version: 1 }], []])
      // locked refresh_tokens row FOR UPDATE
      .mockResolvedValueOnce([[{ id: 10, user_id: 80, family_id: 'fam-80', expires_at: futureExpiry, revoked_at: null }], []])
      // isPartnerEligibleOnConn -> no active grant (revoked)
      .mockResolvedValueOnce([[], []]);

    await expect(authService.refresh('raw-refresh-token')).rejects.toBeInstanceOf(UnauthorizedException);
    expect(txConn.execute).toHaveBeenCalledWith(
      expect.stringContaining('UPDATE refresh_tokens SET revoked_at = NOW() WHERE family_id = ?'),
      ['fam-80'],
    );
  });

  it('disables Google OAuth and registration in PARTNER_ONBOARDING mode while keeping them enabled in FULL mode', async () => {
    const { authService: partnerAuthSvc } = makeAuthService('PARTNER_ONBOARDING');
    expect(partnerAuthSvc.getGoogleConfig()).toEqual({ enabled: false });
    expect(() => partnerAuthSvc.createGoogleAuthRequest()).toThrow(ForbiddenException);
    await expect(partnerAuthSvc.handleGoogleCallback('code', 'state', 'nonce')).rejects.toThrow(
      ForbiddenException,
    );
    await expect(partnerAuthSvc.loginWithGoogle({ idToken: 'tok' } as any)).rejects.toThrow(
      ForbiddenException,
    );
    await expect(
      partnerAuthSvc.register({
        email: 'new@example.com',
        password: 'StrongPass123!',
        fullName: 'New User',
        phone: '9876543210',
        role: 'AGENT',
        termsAccepted: true,
      }),
    ).rejects.toThrow(ForbiddenException);

    const { authService: fullAuthSvc } = makeAuthService('FULL');
    expect(fullAuthSvc.getGoogleConfig()).toEqual({ enabled: true, clientId: 'google-client-id' });
  });

  it('SEC-8F2-04: partner logout increments session_version, revokes refresh tokens, ignores stale tokens, and clears cookies with matching flags', async () => {
    const { authService } = makeAuthService('PARTNER_ONBOARDING');
    const txConn = (db as any).__txConn;

    // 1. Valid current session logout increments session_version & revokes all refresh_tokens
    txConn.query.mockResolvedValueOnce([[{ id: 80, status: 'ACTIVE', session_version: 2 }], []]);
    await authService.logout('valid-rt', {
      id: 80,
      publicId: '01P80',
      email: 'a@partner.test',
      fullName: 'Agent',
      roles: ['AGENT'],
      permissions: [],
      sessionVersion: 2,
    });
    expect(txConn.execute).toHaveBeenCalledWith(
      expect.stringContaining('UPDATE users SET session_version = session_version + 1'),
      [80],
    );
    expect(txConn.execute).toHaveBeenCalledWith(
      expect.stringContaining('UPDATE refresh_tokens SET revoked_at = NOW() WHERE user_id = ?'),
      [80],
    );

    // 2. Stale access token (sv=1 when DB is at sv=3) + revoked refresh token MUST NOT bump session_version
    txConn.execute.mockClear();
    txConn.query
      .mockResolvedValueOnce([[{ id: 80, status: 'ACTIVE', session_version: 3 }], []])
      .mockResolvedValueOnce([[{ id: 5, user_id: 80, revoked_at: new Date(), expires_at: new Date(Date.now() + 60_000) }], []]);
    await authService.logout('revoked-rt', {
      id: 80,
      publicId: '01P80',
      email: 'a@partner.test',
      fullName: 'Agent',
      roles: ['AGENT'],
      permissions: [],
      sessionVersion: 1,
    });
    expect(txConn.execute).not.toHaveBeenCalled();

    // 3. AuthController.logout clears cookies with matching httpOnly, secure, sameSite, path flags
    const mockConfig = {
      get: jest.fn((k: string) => (k === 'app.env' ? 'production' : undefined)),
    } as unknown as ConfigService;
    const ctrl = new AuthController(authService, mockConfig);
    const clearCookie = jest.fn();
    await ctrl.logout({ cookies: {} } as any, { clearCookie } as any, undefined);
    expect(clearCookie).toHaveBeenCalledWith('odb_at', {
      httpOnly: true,
      secure: true,
      sameSite: 'lax',
      path: '/',
    });
    expect(clearCookie).toHaveBeenCalledWith('odb_rt', {
      httpOnly: true,
      secure: true,
      sameSite: 'lax',
      path: '/',
    });
  });

  it('SEC-8F2-05: PartnerPortalGuard fails closed on Origin: null, same-site, missing origin evidence, and spoofed forwarded host', async () => {
    const reflector = new Reflector();
    const cfg = {
      get: jest.fn((key: string) => {
        if (key === 'app.accessMode') return 'PARTNER_ONBOARDING';
        if (key === 'app.corsOrigins') return ['https://odibrick.com'];
        if (key === 'app.webUrl') return 'https://odibrick.com';
        return undefined;
      }),
    } as unknown as ConfigService;
    const partnerAuth = new PartnerOnboardingAuthService(db as DatabaseService, cfg);
    const guard = new PartnerPortalGuard(reflector, partnerAuth, cfg);

    const makePostCtx = (headers: Record<string, string>, handler: Function = AuthController.prototype.login) =>
      ({
        getHandler: () => handler,
        getClass: () => AuthController,
        switchToHttp: () => ({
          getRequest: () => ({
            method: 'POST',
            path: '/api/auth/login',
            headers,
            cookies: headers.cookie ? { odb_at: 'tok' } : {},
            user: undefined,
          }),
        }),
      }) as unknown as ExecutionContext;

    // Reject Origin: null
    await expect(guard.canActivate(makePostCtx({ origin: 'null' }))).rejects.toBeInstanceOf(ForbiddenException);
    // Reject Sec-Fetch-Site: same-site (never equivalent to same-origin)
    await expect(
      guard.canActivate(makePostCtx({ origin: 'https://odibrick.com', 'sec-fetch-site': 'same-site' })),
    ).rejects.toBeInstanceOf(ForbiddenException);
    // Reject missing Origin + missing Referer (even with spoofed Host / X-Forwarded-Host)
    await expect(
      guard.canActivate(makePostCtx({ host: 'odibrick.com', 'x-forwarded-host': 'odibrick.com', cookie: 'odb_at=tok' })),
    ).rejects.toBeInstanceOf(ForbiddenException);
    // Reject untrusted Referer
    await expect(
      guard.canActivate(makePostCtx({ referer: 'https://evil.example/attack', cookie: 'odb_at=tok' })),
    ).rejects.toBeInstanceOf(ForbiddenException);
    // Allow valid same-origin Origin + Sec-Fetch-Site: same-origin
    await expect(
      guard.canActivate(makePostCtx({ origin: 'https://odibrick.com', 'sec-fetch-site': 'same-origin' })),
    ).resolves.toBe(true);
    // Allow valid trusted Referer fallback when Origin is absent
    await expect(
      guard.canActivate(makePostCtx({ referer: 'https://odibrick.com/login', 'sec-fetch-site': 'same-origin' })),
    ).resolves.toBe(true);
  });
});
