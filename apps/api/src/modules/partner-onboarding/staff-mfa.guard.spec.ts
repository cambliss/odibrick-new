import {
  ExecutionContext,
  ForbiddenException,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { assertOpsCsrfProtection, StaffMfaGuard } from './staff-mfa.guard';

function makeConfig(overrides: Record<string, any> = {}): ConfigService {
  const values: Record<string, any> = {
    'partnerOnboarding.opsStaffSurfaceEnabled': 'true',
    'app.corsOrigins': ['https://odibrick.com', 'https://ops.odibrick.com'],
    'app.webUrl': 'https://odibrick.com',
    ...overrides,
  };
  return { get: jest.fn((k: string) => values[k]) } as unknown as ConfigService;
}

function makeContext(req: any): ExecutionContext {
  return {
    switchToHttp: () => ({ getRequest: () => req }),
  } as unknown as ExecutionContext;
}

describe('Staff Ops CSRF & StaffMfaGuard (Phase 9E.9C)', () => {
  describe('assertOpsCsrfProtection', () => {
    it('allows GET requests without CSRF header or Origin', () => {
      expect(() => assertOpsCsrfProtection({ method: 'GET', headers: {} }, makeConfig())).not.toThrow();
    });

    it('rejects mutating requests missing both Origin and x-odibrick-ops-csrf: 1', () => {
      expect(() => assertOpsCsrfProtection({ method: 'POST', headers: {} }, makeConfig())).toThrow(
        ForbiddenException,
      );
      expect(() =>
        assertOpsCsrfProtection({ method: 'POST', headers: { 'x-odibrick-ops-csrf': '0' } }, makeConfig()),
      ).toThrow(ForbiddenException);
    });

    it('rejects cross-origin Origin even when x-odibrick-ops-csrf: 1 is present', () => {
      expect(() =>
        assertOpsCsrfProtection(
          {
            method: 'POST',
            headers: { origin: 'https://evil.example', 'x-odibrick-ops-csrf': '1' },
          },
          makeConfig(),
        ),
      ).toThrow(ForbiddenException);
    });

    it('accepts allowlisted Origin + x-odibrick-ops-csrf: 1 and same-origin x-odibrick-ops-csrf: 1', () => {
      expect(() =>
        assertOpsCsrfProtection(
          {
            method: 'POST',
            headers: { origin: 'https://ops.odibrick.com', 'x-odibrick-ops-csrf': '1' },
          },
          makeConfig(),
        ),
      ).not.toThrow();

      expect(() =>
        assertOpsCsrfProtection(
          {
            method: 'PATCH',
            headers: { 'x-odibrick-ops-csrf': '1' },
          },
          makeConfig(),
        ),
      ).not.toThrow();
    });
  });

  describe('StaffMfaGuard', () => {
    it('fails closed 404 when PARTNER_OPS_STAFF_SURFACE_ENABLED=false', async () => {
      const guard = new StaffMfaGuard(
        makeConfig({ 'partnerOnboarding.opsStaffSurfaceEnabled': 'false' }),
        {} as any,
      );
      await expect(guard.canActivate(makeContext({ method: 'GET', headers: {} }))).rejects.toThrow(
        NotFoundException,
      );
    });

    it('rejects unauthenticated requests with 401', async () => {
      const guard = new StaffMfaGuard(makeConfig(), {} as any);
      await expect(guard.canActivate(makeContext({ method: 'GET', headers: {} }))).rejects.toThrow(
        UnauthorizedException,
      );
    });

    it('rejects authenticated staff missing mfa=true claim with 403', async () => {
      const guard = new StaffMfaGuard(makeConfig(), {} as any);
      await expect(
        guard.canActivate(
          makeContext({
            method: 'GET',
            headers: {},
            user: { id: 29, email: 'admin@odibrick.com', roles: ['SUPER_ADMIN'], mfa: false },
          }),
        ),
      ).rejects.toThrow(ForbiddenException);
    });

    it('rejects staff when live DB MFA status is not ACTIVE', async () => {
      const db = {
        one: jest
          .fn()
          .mockResolvedValueOnce({ id: 29, status: 'ACTIVE', session_version: 1 })
          .mockResolvedValueOnce({ status: 'PENDING_ENROLLMENT' }),
      } as any;
      const guard = new StaffMfaGuard(makeConfig(), db);
      await expect(
        guard.canActivate(
          makeContext({
            method: 'GET',
            headers: {},
            user: {
              id: 29,
              email: 'admin@odibrick.com',
              roles: ['SUPER_ADMIN'],
              mfa: true,
              sessionVersion: 1,
            },
          }),
        ),
      ).rejects.toThrow(ForbiddenException);
    });
  });
});
