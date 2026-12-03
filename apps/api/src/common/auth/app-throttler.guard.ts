import { ExecutionContext, Injectable, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Reflector } from '@nestjs/core';
import { ThrottlerGuard, ThrottlerModuleOptions, ThrottlerRequest, ThrottlerStorage } from '@nestjs/throttler';
import { createHash } from 'crypto';
import {
  DEFAULT_AUTH_ACCOUNT_THROTTLE_LIMIT,
  DEFAULT_AUTH_THROTTLE_LIMIT,
} from '../../config/configuration';

export const LOGIN_ACCOUNT_THROTTLE_KEY = 'odibrick:login_account_throttle';

/**
 * Custom global ThrottlerGuard (Phase 8G.3A.1 — FINDING-1).
 *
 * 1. Uses strictly Express-resolved `req.ip` (governed by numeric `TRUST_PROXY` hop count)
 *    and NEVER trusts raw client-supplied `X-Forwarded-For`, `X-Real-IP`, or `CF-Connecting-IP`.
 * 2. For `POST /auth/login`, enforces BOTH:
 *    - IP-based limit (`AUTH_THROTTLE_LIMIT`, default 15 / 60s), AND
 *    - Bounded account-identifier limit (`AUTH_ACCOUNT_THROTTLE_LIMIT`, default 15 / 60s)
 *      keyed on `sha256(normalizedEmail)`, resisting rotating proxy/Lambda egress IPs
 *      without permanent lockouts or account enumeration.
 * 3. Executes FIRST in the global guard pipeline so throttled requests are rejected with
 *    HTTP 429 + `Retry-After` before Argon2id verification, DB lookups, or session creation.
 *
 * Operational note: Uses NestJS's in-memory ThrottlerStorage (zero-cost hosting).
 * Counters reset on process restart and are per-instance if horizontally scaled.
 */
@Injectable()
export class AppThrottlerGuard extends ThrottlerGuard {
  constructor(
    options: ThrottlerModuleOptions,
    storageService: ThrottlerStorage,
    reflector: Reflector,
    @Optional() private readonly config?: ConfigService,
  ) {
    super(options, storageService, reflector);
  }

  protected async getTracker(req: Record<string, any>): Promise<string> {
    // Strictly use Express-resolved `req.ip` (which applies the exact numeric `trust proxy`
    // hop count) and fall back to the direct socket remoteAddress. Never trust raw client headers.
    const ip = typeof req?.ip === 'string' && req.ip.trim() ? req.ip.trim() : req?.socket?.remoteAddress;
    return ip || 'unknown';
  }

  protected async handleRequest(requestProps: ThrottlerRequest): Promise<boolean> {
    const { context, throttler, getTracker, generateKey } = requestProps;
    const isLoginRoute = Boolean(
      this.reflector.getAllAndOverride<boolean>(LOGIN_ACCOUNT_THROTTLE_KEY, [
        context.getHandler(),
        context.getClass(),
      ]),
    );

    if (!isLoginRoute) {
      return super.handleRequest(requestProps);
    }

    const ipLimit =
      this.config?.get<number>('app.authThrottleLimit') ??
      (Number.isFinite(requestProps.limit) && requestProps.limit > 0
        ? requestProps.limit
        : DEFAULT_AUTH_THROTTLE_LIMIT);
    const accountLimit =
      this.config?.get<number>('app.authAccountThrottleLimit') ?? DEFAULT_AUTH_ACCOUNT_THROTTLE_LIMIT;
    const ttl = requestProps.ttl || 60_000;
    const blockDuration = requestProps.blockDuration || ttl;

    // 1. Enforce validated IP-based login limit first
    await super.handleRequest({
      ...requestProps,
      limit: ipLimit,
      ttl,
      blockDuration,
    });

    // 2. Enforce bounded account-identifier-based login limit (resists rotating proxy/Lambda IPs)
    const { req, res } = this.getRequestResponse(context);
    const rawEmail = typeof req?.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    if (rawEmail) {
      const emailHash = createHash('sha256').update(rawEmail).digest('hex').slice(0, 32);
      const accountKey = generateKey(context, `acct:${emailHash}`, `${throttler.name}:account`);
      const { totalHits, timeToExpire, isBlocked, timeToBlockExpire } =
        await this.storageService.increment(
          accountKey,
          ttl,
          accountLimit,
          blockDuration,
          `${throttler.name}:account`,
        );

      if (isBlocked) {
        if (typeof res?.header === 'function') {
          res.header('Retry-After', timeToBlockExpire);
        } else if (typeof res?.setHeader === 'function') {
          res.setHeader('Retry-After', String(timeToBlockExpire));
        }
        await this.throwThrottlingException(context, {
          limit: accountLimit,
          ttl,
          key: accountKey,
          tracker: `acct:${emailHash}`,
          totalHits,
          timeToExpire,
          isBlocked,
          timeToBlockExpire,
        });
      }
    }

    return true;
  }
}
