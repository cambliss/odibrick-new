import { Reflector } from '@nestjs/core';
import { ThrottlerException, ThrottlerStorageService } from '@nestjs/throttler';
import { AppThrottlerGuard, LOGIN_ACCOUNT_THROTTLE_KEY } from './app-throttler.guard';
import { resolvePositiveIntEnv, resolveTrustProxy } from '../../config/configuration';

function makeContext(req: Record<string, any>, resHeaders: Record<string, any>) {
  const res = {
    header: (k: string, v: any) => {
      resHeaders[k] = v;
    },
    setHeader: (k: string, v: any) => {
      resHeaders[k] = v;
    },
  };
  return {
    getType: () => 'http',
    getHandler: () => ({ name: 'login' }),
    getClass: () => ({ name: 'AuthController' }),
    switchToHttp: () => ({
      getRequest: () => req,
      getResponse: () => res,
    }),
  } as any;
}

describe('AppThrottlerGuard & Throttle/TRUST_PROXY Configuration (Phase 8G.3A.1)', () => {
  describe('resolveTrustProxy & resolvePositiveIntEnv', () => {
    it('rejects TRUST_PROXY=true in production and invalid hop counts', () => {
      expect(() => resolveTrustProxy('true', 'production')).toThrow(/unsafe in production/i);
      expect(() => resolveTrustProxy('-1', 'production')).toThrow(/Invalid TRUST_PROXY/i);
      expect(() => resolveTrustProxy('abc', 'production')).toThrow(/Invalid TRUST_PROXY/i);
      expect(() => resolveTrustProxy('11', 'production')).toThrow(/Hop count must be between 0 and 10/i);
      expect(resolveTrustProxy('2', 'production')).toBe(2);
      expect(resolveTrustProxy('false', 'production')).toBe(false);
      expect(resolveTrustProxy(undefined, 'production')).toBe(1);
      expect(resolveTrustProxy(undefined, 'development')).toBe(0);
    });

    it('validates AUTH_THROTTLE_LIMIT and rejects invalid values', () => {
      expect(resolvePositiveIntEnv('AUTH_THROTTLE_LIMIT', undefined, 15, 1, 1000)).toBe(15);
      expect(resolvePositiveIntEnv('AUTH_THROTTLE_LIMIT', '15', 15, 1, 1000)).toBe(15);
      expect(() => resolvePositiveIntEnv('AUTH_THROTTLE_LIMIT', '0', 15, 1, 1000)).toThrow(/Invalid AUTH_THROTTLE_LIMIT/i);
      expect(() => resolvePositiveIntEnv('AUTH_THROTTLE_LIMIT', '-5', 15, 1, 1000)).toThrow(/Invalid AUTH_THROTTLE_LIMIT/i);
      expect(() => resolvePositiveIntEnv('AUTH_THROTTLE_LIMIT', 'abc', 15, 1, 1000)).toThrow(/Invalid AUTH_THROTTLE_LIMIT/i);
    });
  });

  describe('Dual IP + Account-Identifier Login Throttling', () => {
    let storage: ThrottlerStorageService;
    let guard: AppThrottlerGuard;

    beforeEach(async () => {
      storage = new ThrottlerStorageService();
      const reflector = {
        getAllAndOverride: jest.fn((key: string) => {
          if (key === LOGIN_ACCOUNT_THROTTLE_KEY) return true;
          return undefined;
        }),
      } as unknown as Reflector;
      const config = {
        get: jest.fn((key: string) => {
          if (key === 'app.authThrottleLimit') return 15;
          if (key === 'app.authAccountThrottleLimit') return 15;
          return undefined;
        }),
      } as any;

      guard = new AppThrottlerGuard([{ name: 'default', ttl: 60_000, limit: 600 }], storage, reflector, config);
      await guard.onModuleInit();
    });

    afterEach(() => {
      storage.onApplicationShutdown();
    });

    it('throttles 17 concurrent login attempts from one IP at attempt #16 with Retry-After and ignores spoofed headers', async () => {
      const results = await Promise.all(
        Array.from({ length: 17 }, async (_, idx) => {
          const headers: Record<string, any> = {};
          const ctx = makeContext(
            {
              ip: '203.0.113.10',
              headers: {
                'x-forwarded-for': `198.51.100.${idx + 1}`,
                'cf-connecting-ip': `198.51.100.${idx + 100}`,
                'x-real-ip': `198.51.100.${idx + 200}`,
              },
              body: { email: `user${idx}@odibrick.invalid` },
            },
            headers,
          );
          try {
            await guard.canActivate(ctx);
            return { allowed: true, retryAfter: headers['Retry-After'] ?? null };
          } catch (err) {
            return {
              allowed: false,
              isThrottler: err instanceof ThrottlerException,
              retryAfter: headers['Retry-After'] ?? null,
            };
          }
        }),
      );

      const allowedCount = results.filter((r) => r.allowed).length;
      const blocked = results.filter((r) => !r.allowed);
      expect(allowedCount).toBe(15);
      expect(blocked.length).toBe(2);
      expect(blocked.every((b) => b.isThrottler && Number(b.retryAfter) > 0)).toBe(true);
    });

    it('throttles rotating-IP brute force against a single email at attempt #16 while preserving other users', async () => {
      for (let i = 1; i <= 15; i++) {
        const ctx = makeContext(
          { ip: `198.51.100.${i}`, headers: {}, body: { email: '  Target.Partner@Odibrick.Invalid ' } },
          {},
        );
        await expect(guard.canActivate(ctx)).resolves.toBe(true);
      }

      // 16th attempt from a brand-new rotating IP (e.g. Cloudflare/Netlify Lambda egress) MUST be blocked
      const blockedHeaders: Record<string, any> = {};
      const ctx16 = makeContext(
        { ip: '198.51.100.99', headers: {}, body: { email: 'target.partner@odibrick.invalid' } },
        blockedHeaders,
      );
      await expect(guard.canActivate(ctx16)).rejects.toThrow(ThrottlerException);
      expect(Number(blockedHeaders['Retry-After'])).toBeGreaterThan(0);

      // A different legitimate user from a fresh IP is unaffected
      const otherCtx = makeContext(
        { ip: '198.51.100.100', headers: {}, body: { email: 'other.partner@odibrick.invalid' } },
        {},
      );
      await expect(guard.canActivate(otherCtx)).resolves.toBe(true);
    });
  });
});
