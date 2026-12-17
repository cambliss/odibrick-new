import { ExecutionContext, ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  PARTNER_TESTER_SESSION_COOKIE,
  PartnerInternalTesterGuard,
  PartnerInternalTesterService,
  PartnerOnboardingSubmissionGuard,
} from './partner-internal-tester.service';
import { PartnerOnboardingService } from './partner-onboarding.service';

function makeConfig(overrides: Record<string, any> = {}): ConfigService {
  const values: Record<string, any> = {
    'partnerOnboarding.publicEnabled': 'true',
    'partnerOnboarding.internalTestingMode': 'true',
    'partnerOnboarding.internalTesterAccessCode': 'internal-qa-secret-code-2026',
    'partnerOnboarding.internalTesterSessionTtlSeconds': 3600,
    'partnerOnboarding.internalTesterEmailAllowlist': 'dev@odibrick.com,@cambliss.com',
    'partnerOnboarding.submissionEnabled': 'false',
    'partnerOnboarding.otpHmacKey': 'a'.repeat(64),
    'auth.accessSecret': 'b'.repeat(64),
    ...overrides,
  };
  return {
    get: jest.fn((key: string) => values[key]),
  } as unknown as ConfigService;
}

function makeHttpContext(cookies: Record<string, string> = {}): ExecutionContext {
  return {
    switchToHttp: () => ({
      getRequest: () => ({ cookies }),
    }),
  } as unknown as ExecutionContext;
}

describe('PartnerInternalTesterService & Guards (Phase 9E.8)', () => {
  it('fails closed when internal testing mode is enabled without a valid access code', () => {
    const svc = new PartnerInternalTesterService(
      makeConfig({ 'partnerOnboarding.internalTesterAccessCode': 'short' }),
    );
    expect(() => svc.unlockWithAccessCode('short')).toThrow(ForbiddenException);
    const guard = new PartnerInternalTesterGuard(svc);
    expect(() => guard.canActivate(makeHttpContext({}))).toThrow(ForbiddenException);
  });

  it('rejects wrong access code and issues a valid short-lived signed session for the right code', () => {
    const svc = new PartnerInternalTesterService(makeConfig());
    expect(() => svc.unlockWithAccessCode('wrong-code-123456')).toThrow(UnauthorizedException);

    const now = 1_800_000_000;
    const issued = svc.unlockWithAccessCode('internal-qa-secret-code-2026', now);
    expect(issued.ttlSeconds).toBe(3600);
    expect(svc.verifySessionToken(issued.token, now + 10).valid).toBe(true);

    // Tampered token rejected
    const tampered = issued.token.slice(0, -2) + (issued.token.endsWith('ff') ? '00' : 'ff');
    expect(svc.verifySessionToken(tampered, now + 10).valid).toBe(false);

    // Expired token rejected
    expect(svc.verifySessionToken(issued.token, now + 3601).valid).toBe(false);
  });

  it('guard blocks missing/invalid/expired tester cookies and permits valid tester sessions', () => {
    const svc = new PartnerInternalTesterService(makeConfig());
    const guard = new PartnerInternalTesterGuard(svc);

    expect(() => guard.canActivate(makeHttpContext({}))).toThrow(ForbiddenException);
    expect(() =>
      guard.canActivate(makeHttpContext({ [PARTNER_TESTER_SESSION_COOKIE]: 'v1.9999999999.bad.sig' })),
    ).toThrow(ForbiddenException);

    const issued = svc.unlockWithAccessCode('internal-qa-secret-code-2026');
    expect(
      guard.canActivate(makeHttpContext({ [PARTNER_TESTER_SESSION_COOKIE]: issued.token })),
    ).toBe(true);
  });

  it('bypasses tester gate when PARTNER_INTERNAL_TESTING_MODE=false (preserves normal mode)', () => {
    const svc = new PartnerInternalTesterService(
      makeConfig({ 'partnerOnboarding.internalTestingMode': 'false' }),
    );
    const guard = new PartnerInternalTesterGuard(svc);
    expect(guard.canActivate(makeHttpContext({}))).toBe(true);
  });

  it('blocks document upload and application submission when PARTNER_ONBOARDING_SUBMISSION_ENABLED=false with zero DB/storage writes', async () => {
    const config = makeConfig({ 'partnerOnboarding.submissionEnabled': 'false' });
    const tester = new PartnerInternalTesterService(config);
    const subGuard = new PartnerOnboardingSubmissionGuard(tester);
    expect(() => subGuard.canActivate()).toThrow(ForbiddenException);

    const db = { one: jest.fn(), query: jest.fn(), execute: jest.fn(), transaction: jest.fn() } as any;
    const storage = { put: jest.fn(), delete: jest.fn() } as any;
    const emailProvider = { name: 'brevo', send: jest.fn() } as any;
    const mobileProvider = { name: 'firebase', verifyIdToken: jest.fn() } as any;
    const scanner = { scan: jest.fn() } as any;

    const onboarding = new PartnerOnboardingService(
      db,
      config,
      storage,
      emailProvider,
      mobileProvider,
      scanner,
      undefined,
      undefined,
      tester,
    );

    await expect(
      onboarding.uploadDocument('raw-token', 'identityFile', {
        originalname: 'id.pdf',
        mimetype: 'application/pdf',
        buffer: Buffer.from('%PDF-1.4'),
        size: 8,
      } as any),
    ).rejects.toThrow(ForbiddenException);

    await expect(onboarding.submitApplication('raw-token', {} as any)).rejects.toThrow(
      ForbiddenException,
    );

    expect(storage.put).not.toHaveBeenCalled();
    expect(db.one).not.toHaveBeenCalled();
    expect(db.execute).not.toHaveBeenCalled();
    expect(db.transaction).not.toHaveBeenCalled();
  });

  it('enforces email OTP destination allowlist before any DB or email provider call and fails closed when empty in internal mode', async () => {
    const config = makeConfig({
      'partnerOnboarding.internalTesterEmailAllowlist': 'dev@odibrick.com, @cambliss.com',
    });
    const tester = new PartnerInternalTesterService(config);
    expect(tester.isEmailDestinationAllowed('dev@odibrick.com')).toBe(true);
    expect(tester.isEmailDestinationAllowed('qa@cambliss.com')).toBe(true);
    expect(tester.isEmailDestinationAllowed('stranger@example.com')).toBe(false);

    const db = { one: jest.fn(), query: jest.fn(), execute: jest.fn(), transaction: jest.fn() } as any;
    const storage = {} as any;
    const emailProvider = { name: 'brevo', send: jest.fn() } as any;
    const mobileProvider = { name: 'firebase', verifyIdToken: jest.fn() } as any;
    const scanner = {} as any;

    const onboarding = new PartnerOnboardingService(
      db,
      config,
      storage,
      emailProvider,
      mobileProvider,
      scanner,
      undefined,
      undefined,
      tester,
    );

    await expect(
      onboarding.sendEmailOtp('raw-token', { email: 'stranger@example.com' } as any, { ip: '127.0.0.1' }),
    ).rejects.toThrow(ForbiddenException);
    expect(db.one).not.toHaveBeenCalled();
    expect(emailProvider.send).not.toHaveBeenCalled();

    // Empty allowlist in internal testing mode fails closed
    const emptyTester = new PartnerInternalTesterService(
      makeConfig({ 'partnerOnboarding.internalTesterEmailAllowlist': '' }),
    );
    expect(emptyTester.isEmailDestinationAllowed('dev@odibrick.com')).toBe(false);
  });
});
