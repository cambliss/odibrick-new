import { ConfigService } from '@nestjs/config';
import { ExecutionContext, ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { resolveAppAccessMode } from '../../config/access-mode';
import { PartnerOnboardingAuthService } from './partner-onboarding-auth.service';
import { ContactVerifiedGuard } from './contact-verified.guard';
import { DatabaseService } from '../database/database.service';
import { AuthUser } from './auth.types';

describe('Phase 8B — Application Access Mode Configuration', () => {
  it('defaults to FULL when APP_ACCESS_MODE is unset and not required', () => {
    expect(resolveAppAccessMode({ rawMode: '', requireExplicitMode: false })).toBe('FULL');
    expect(resolveAppAccessMode({ rawMode: undefined, requireExplicitMode: false })).toBe('FULL');
  });

  it('accepts FULL and PARTNER_ONBOARDING (case-insensitive with whitespace trim)', () => {
    expect(resolveAppAccessMode({ rawMode: 'FULL' })).toBe('FULL');
    expect(resolveAppAccessMode({ rawMode: ' partner_onboarding ' })).toBe('PARTNER_ONBOARDING');
  });

  it('fails closed on invalid access mode values', () => {
    expect(() => resolveAppAccessMode({ rawMode: 'PARTNER' })).toThrow(/Invalid APP_ACCESS_MODE/i);
    expect(() => resolveAppAccessMode({ rawMode: 'ADMIN_ONLY' })).toThrow(/Invalid APP_ACCESS_MODE/i);
  });

  it('fails closed when APP_ACCESS_MODE_REQUIRED=true and APP_ACCESS_MODE is unset', () => {
    expect(() =>
      resolveAppAccessMode({ rawMode: '', requireExplicitMode: true }),
    ).toThrow(/APP_ACCESS_MODE must be explicitly configured/i);
  });

  it('fails closed on conflicting OTP_SANDBOX_ENABLED=true in PARTNER_ONBOARDING mode', () => {
    expect(() =>
      resolveAppAccessMode({
        rawMode: 'PARTNER_ONBOARDING',
        otpSandboxEnabled: 'true',
      }),
    ).toThrow(/Conflicting configuration/i);
  });
});

describe('Phase 8B — PartnerOnboardingAuthService', () => {
  let db: jest.Mocked<Partial<DatabaseService>>;

  const makeService = (mode: 'FULL' | 'PARTNER_ONBOARDING') => {
    const config = {
      get: jest.fn((key: string) => (key === 'app.accessMode' ? mode : undefined)),
    } as unknown as ConfigService;
    return new PartnerOnboardingAuthService(db as DatabaseService, config);
  };

  beforeEach(() => {
    db = {
      one: jest.fn(),
      execute: jest.fn(),
      update: jest.fn(),
      insert: jest.fn(),
    };
  });

  it('authorizes an active AGENT with an active grant in PARTNER_ONBOARDING mode', async () => {
    (db.one as jest.Mock).mockResolvedValueOnce({
      user_status: 'ACTIVE',
      grant_status: 'ACTIVE',
      grant_role_code: 'AGENT',
    });

    const svc = makeService('PARTNER_ONBOARDING');
    const cap = await svc.evaluateUser(101);
    expect(cap).toEqual({
      accessMode: 'PARTNER_ONBOARDING',
      authorized: true,
      role: 'AGENT',
      canBypassKycForListing: true,
      canBypassContactOtpForListing: true,
      directPrivateListing: true,
    });
  });

  it('authorizes an active BUILDER with an active grant in PARTNER_ONBOARDING mode', async () => {
    (db.one as jest.Mock).mockResolvedValueOnce({
      user_status: 'ACTIVE',
      grant_status: 'ACTIVE',
      grant_role_code: 'BUILDER',
    });

    const svc = makeService('PARTNER_ONBOARDING');
    const cap = await svc.evaluateUser(102);
    expect(cap.authorized).toBe(true);
    expect(cap.role).toBe('BUILDER');
    expect(cap.canBypassKycForListing).toBe(true);
    expect(cap.canBypassContactOtpForListing).toBe(true);
    expect(cap.directPrivateListing).toBe(true);
  });

  it('does NOT activate verification exceptions in FULL mode even for an authorized partner', async () => {
    (db.one as jest.Mock).mockResolvedValueOnce({
      user_status: 'ACTIVE',
      grant_status: 'ACTIVE',
      grant_role_code: 'BUILDER',
    });

    const svc = makeService('FULL');
    const cap = await svc.evaluateUser(102);
    expect(cap.authorized).toBe(true);
    expect(cap.canBypassKycForListing).toBe(false);
    expect(cap.canBypassContactOtpForListing).toBe(false);
    expect(cap.directPrivateListing).toBe(false);
  });

  it('denies unauthorized agent or builder (no active grant row)', async () => {
    (db.one as jest.Mock).mockResolvedValueOnce(null);
    const svc = makeService('PARTNER_ONBOARDING');
    const cap = await svc.evaluateUser(201);
    expect(cap.authorized).toBe(false);
    expect(cap.canBypassKycForListing).toBe(false);
    expect(cap.canBypassContactOtpForListing).toBe(false);
  });

  it('denies revoked authorization immediately', async () => {
    (db.one as jest.Mock).mockResolvedValueOnce({
      user_status: 'ACTIVE',
      grant_status: 'REVOKED',
      grant_role_code: 'AGENT',
    });
    const svc = makeService('PARTNER_ONBOARDING');
    const cap = await svc.evaluateUser(202);
    expect(cap.authorized).toBe(false);
    expect(cap.canBypassContactOtpForListing).toBe(false);
  });

  it('denies suspended or disabled accounts immediately', async () => {
    const svc = makeService('PARTNER_ONBOARDING');

    (db.one as jest.Mock).mockResolvedValueOnce({
      user_status: 'SUSPENDED',
      grant_status: 'ACTIVE',
      grant_role_code: 'BUILDER',
    });
    expect((await svc.evaluateUser(203)).authorized).toBe(false);

    (db.one as jest.Mock).mockResolvedValueOnce({
      user_status: 'DISABLED',
      grant_status: 'ACTIVE',
      grant_role_code: 'AGENT',
    });
    expect((await svc.evaluateUser(204)).authorized).toBe(false);
  });

  it('denies OWNER, TENANT, or removed eligible role', async () => {
    const svc = makeService('PARTNER_ONBOARDING');

    // Removed eligible role -> JOIN roles r ON r.code = pog.role_code returns null
    (db.one as jest.Mock).mockResolvedValueOnce(null);
    expect((await svc.evaluateUser(205)).authorized).toBe(false);

    // Non-eligible role code returned defensively
    (db.one as jest.Mock).mockResolvedValueOnce({
      user_status: 'ACTIVE',
      grant_status: 'ACTIVE',
      grant_role_code: 'OWNER',
    });
    expect((await svc.evaluateUser(206)).authorized).toBe(false);

    (db.one as jest.Mock).mockResolvedValueOnce({
      user_status: 'ACTIVE',
      grant_status: 'ACTIVE',
      grant_role_code: 'TENANT',
    });
    expect((await svc.evaluateUser(207)).authorized).toBe(false);
  });

  it('never writes to kyc_records or users contact verification timestamps', async () => {
    (db.one as jest.Mock).mockResolvedValueOnce({
      user_status: 'ACTIVE',
      grant_status: 'ACTIVE',
      grant_role_code: 'BUILDER',
    });
    const svc = makeService('PARTNER_ONBOARDING');
    await svc.evaluateUser(102);
    expect(db.execute).not.toHaveBeenCalled();
    expect(db.update).not.toHaveBeenCalled();
    expect(db.insert).not.toHaveBeenCalled();
  });
});

describe('Phase 8B — Scoped ContactVerifiedGuard Exception', () => {
  let reflector: jest.Mocked<Partial<Reflector>>;
  let db: jest.Mocked<Partial<DatabaseService>>;

  const makeCtx = (opts: {
    user: AuthUser;
    method?: string;
    path?: string;
    partnerExempt?: boolean;
  }): ExecutionContext => {
    (reflector.getAllAndOverride as jest.Mock)
      .mockReturnValueOnce(false) // IS_PUBLIC_KEY
      .mockReturnValueOnce(false) // ALLOW_UNVERIFIED_CONTACT_KEY
      .mockReturnValueOnce(Boolean(opts.partnerExempt)); // PARTNER_ONBOARDING_CONTACT_EXEMPT_KEY

    return {
      getHandler: () => ({}),
      getClass: () => ({}),
      switchToHttp: () => ({
        getRequest: () => ({
          method: opts.method ?? 'POST',
          path: opts.path ?? '/api/properties',
          originalUrl: opts.path ?? '/api/properties',
          user: opts.user,
        }),
      }),
    } as unknown as ExecutionContext;
  };

  beforeEach(() => {
    reflector = { getAllAndOverride: jest.fn() };
    db = { one: jest.fn(), execute: jest.fn(), update: jest.fn() };
  });

  it('permits an authorized contact-unverified BUILDER on a scoped property endpoint in PARTNER_ONBOARDING mode without fabricating timestamps', async () => {
    const partnerAuth = new PartnerOnboardingAuthService(
      db as DatabaseService,
      { get: () => 'PARTNER_ONBOARDING' } as unknown as ConfigService,
    );
    const guard = new ContactVerifiedGuard(reflector as Reflector, db as DatabaseService, partnerAuth);

    const builder: AuthUser = {
      id: 301,
      publicId: '01JBUILDER0000000000000301',
      email: 'builder@partner.test',
      fullName: 'Partner Builder',
      roles: ['BUILDER'],
      permissions: ['property.create', 'property.update.own'],
    };

    (db.one as jest.Mock)
      .mockResolvedValueOnce({ status: 'ACTIVE', email_verified_at: null, phone_verified_at: null })
      .mockResolvedValueOnce({ user_status: 'ACTIVE', grant_status: 'ACTIVE', grant_role_code: 'BUILDER' });

    const ctx = makeCtx({ user: builder, path: '/api/properties', partnerExempt: true });
    await expect(guard.canActivate(ctx)).resolves.toBe(true);
    // Contact verification timestamps remain accurately false; no DB mutation
    expect(builder.emailVerified).toBe(false);
    expect(builder.phoneVerified).toBe(false);
    expect(builder.contactVerified).toBe(false);
    expect(db.execute).not.toHaveBeenCalled();
    expect(db.update).not.toHaveBeenCalled();
  });

  it('rejects unrelated endpoints (without operation decorator) even for an authorized partner in PARTNER_ONBOARDING mode', async () => {
    const partnerAuth = new PartnerOnboardingAuthService(
      db as DatabaseService,
      { get: () => 'PARTNER_ONBOARDING' } as unknown as ConfigService,
    );
    const guard = new ContactVerifiedGuard(reflector as Reflector, db as DatabaseService, partnerAuth);

    const builder: AuthUser = {
      id: 301,
      publicId: '01JBUILDER0000000000000301',
      email: 'builder@partner.test',
      fullName: 'Partner Builder',
      roles: ['BUILDER'],
      permissions: ['property.create'],
    };

    (db.one as jest.Mock).mockResolvedValueOnce({
      status: 'ACTIVE',
      email_verified_at: null,
      phone_verified_at: null,
    });

    const ctx = makeCtx({ user: builder, path: '/api/applications', partnerExempt: false });
    await expect(guard.canActivate(ctx)).rejects.toThrow(ForbiddenException);
  });

  it('rejects spoofed client/user partnerOnboarding claims when DB grant is absent', async () => {
    const partnerAuth = new PartnerOnboardingAuthService(
      db as DatabaseService,
      { get: () => 'PARTNER_ONBOARDING' } as unknown as ConfigService,
    );
    const guard = new ContactVerifiedGuard(reflector as Reflector, db as DatabaseService, partnerAuth);

    const spoofedUser: AuthUser = {
      id: 302,
      publicId: '01JSPOOF000000000000000302',
      email: 'spoof@example.com',
      fullName: 'Spoofed Agent',
      roles: ['AGENT'],
      permissions: ['property.create'],
      partnerOnboarding: {
        accessMode: 'PARTNER_ONBOARDING',
        authorized: true,
        role: 'AGENT',
        canBypassKycForListing: true,
        canBypassContactOtpForListing: true,
        directPrivateListing: true,
      },
    };

    (db.one as jest.Mock)
      .mockResolvedValueOnce({ status: 'ACTIVE', email_verified_at: null, phone_verified_at: null })
      .mockResolvedValueOnce(null); // No authoritative DB grant

    const ctx = makeCtx({ user: spoofedUser, path: '/api/properties', partnerExempt: true });
    await expect(guard.canActivate(ctx)).rejects.toThrow(ForbiddenException);
    expect(spoofedUser.partnerOnboarding?.authorized).toBe(false);
  });

  it('retains strict contact OTP requirement in FULL mode even on decorated property endpoints', async () => {
    const partnerAuth = new PartnerOnboardingAuthService(
      db as DatabaseService,
      { get: () => 'FULL' } as unknown as ConfigService,
    );
    const guard = new ContactVerifiedGuard(reflector as Reflector, db as DatabaseService, partnerAuth);

    const builder: AuthUser = {
      id: 301,
      publicId: '01JBUILDER0000000000000301',
      email: 'builder@partner.test',
      fullName: 'Partner Builder',
      roles: ['BUILDER'],
      permissions: ['property.create'],
    };

    (db.one as jest.Mock).mockResolvedValueOnce({
      status: 'ACTIVE',
      email_verified_at: null,
      phone_verified_at: null,
    });

    const ctx = makeCtx({ user: builder, path: '/api/properties', partnerExempt: true });
    await expect(guard.canActivate(ctx)).rejects.toThrow(ForbiddenException);
  });
});
