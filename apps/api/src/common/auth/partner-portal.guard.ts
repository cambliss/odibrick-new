import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  Optional,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Reflector } from '@nestjs/core';
import { Request } from 'express';
import {
  PARTNER_OPS_SURFACE_KEY,
  PARTNER_PORTAL_KEY,
  PARTNER_WORKER_SURFACE_KEY,
  PartnerPortalAccessKind,
} from './decorators';
import { AuthUser, RoleCode } from './auth.types';
import {
  PARTNER_PORTAL_PERMISSIONS,
  PartnerOnboardingAuthService,
} from './partner-onboarding-auth.service';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * Centralized, deny-by-default access policy for APP_ACCESS_MODE=PARTNER_ONBOARDING.
 *
 * Runs immediately after JwtAuthGuard (so a verified token has populated req.user) and before
 * RolesGuard / ContactVerifiedGuard. In FULL mode it is a no-op.
 *
 * In partner mode:
 *  1. Handlers without an explicit PartnerPortal marker are rejected — including @Public() ones,
 *     unknown routes and any endpoint added in the future.
 *  2. Mutating requests must be same-origin (Origin must match a configured web origin; a
 *     browser-declared cross-site fetch is rejected) — CSRF defence-in-depth on top of SameSite=Lax.
 *  3. SESSION handlers re-validate the account against live DB state on EVERY request, so
 *     suspension, role removal or grant revocation takes effect immediately for existing tokens.
 *  4. req.user.roles / permissions are replaced with the live roles and a minimal partner
 *     permission set; JWT-embedded roles/permissions are never trusted for elevated access.
 */
@Injectable()
export class PartnerPortalGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    @Optional() private readonly partnerAuth?: PartnerOnboardingAuthService,
    @Optional() private readonly config?: ConfigService,
  ) {}

  private isFlagTrue(configKey: string): boolean {
    const raw = (this.config?.get<string>(configKey) ?? '').trim().toLowerCase();
    return raw === 'true' || raw === '1';
  }

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const mode = (this.config?.get<string>('app.accessMode') ?? '').trim().toUpperCase();
    const isPartnerOnboarding = Boolean(this.partnerAuth && this.partnerAuth.isPartnerOnboardingMode());
    const isPartnerOps = mode === 'PARTNER_OPS';

    if (!isPartnerOnboarding && !isPartnerOps) return true;

    const isOpsSurface = Boolean(
      this.reflector.getAllAndOverride<boolean>(PARTNER_OPS_SURFACE_KEY, [
        context.getHandler(),
        context.getClass(),
      ]),
    );
    const isWorkerSurface = Boolean(
      this.reflector.getAllAndOverride<boolean>(PARTNER_WORKER_SURFACE_KEY, [
        context.getHandler(),
        context.getClass(),
      ]),
    );

    if (isOpsSurface) {
      if (!this.isFlagTrue('partnerOnboarding.opsStaffSurfaceEnabled')) {
        throw new ForbiddenException('Partner Operations staff surface is not enabled.');
      }
      return true; // Independently enforced by StaffMfaGuard / StaffMfaController (MFA, CSRF, odb_ops_at)
    }

    if (isWorkerSurface) {
      if (!this.isFlagTrue('partnerOnboarding.scanWorkerEnabled')) {
        throw new ForbiddenException('KYC scanning worker surface is not enabled.');
      }
      return true; // Independently authenticated by ScanWorkerService (dedicated worker credentials + lease)
    }

    if (isPartnerOps) {
      // Dedicated PARTNER_OPS mode: deny ALL non-ops routes except /api/health
      const req = context.switchToHttp().getRequest<Request>();
      const reqPath = String((req as any).path ?? (req as any).originalUrl ?? '').toLowerCase();
      if (reqPath === '/api/health' || reqPath === '/health') {
        return true;
      }
      throw new ForbiddenException('This endpoint is not available in PARTNER_OPS mode.');
    }

    // Handler-level metadata only: never inherit access from the controller class.
    const kind = this.reflector.get<PartnerPortalAccessKind | undefined>(
      PARTNER_PORTAL_KEY,
      context.getHandler(),
    );
    if (kind !== 'PUBLIC' && kind !== 'SESSION') {
      throw new ForbiddenException('This feature is not available in the partner portal.');
    }

    const req = context.switchToHttp().getRequest<Request>();
    this.assertSameOriginMutation(req);

    if (kind === 'PUBLIC') return true;

    const user = (req as any).user as AuthUser | undefined;
    if (!user || !this.partnerAuth) throw new UnauthorizedException('Sign in to continue.');

    const eligibility = await this.partnerAuth.evaluatePortalEligibility(user.id, {
      sessionVersion: user.sessionVersion,
      requireSessionVersion: true,
      tokenIssuedAtSec: user.tokenIssuedAt,
    });
    if (!eligibility.allowed) {
      throw new UnauthorizedException('Your session is no longer authorized for this portal. Sign in again.');
    }

    user.roles = eligibility.roles as RoleCode[];
    user.permissions = (user.permissions ?? []).filter((p) =>
      (PARTNER_PORTAL_PERMISSIONS as readonly string[]).includes(p),
    );
    user.partnerOnboarding = eligibility.capability;
    return true;
  }

  private allowedOrigins(): Set<string> {
    const origins = new Set<string>();
    const add = (value?: string) => {
      if (!value) return;
      try {
        origins.add(new URL(value).origin);
      } catch {
        /* ignore malformed config entries */
      }
    };
    const list = this.config?.get<string[]>('app.corsOrigins') ?? [];
    list.forEach(add);
    add(this.config?.get<string>('app.webUrl'));
    return origins;
  }

  /**
   * SEC-8F2-05: Fail-closed same-origin CSRF protection for all non-safe partner portal mutations
   * (including login, refresh, logout, uploads, and property edits).
   *
   * - Never trusts client-supplied Host / X-Forwarded-Host headers.
   * - Rejects untrusted Origin, Origin: null, Sec-Fetch-Site: cross-site, and Sec-Fetch-Site: same-site.
   * - Rejects cookie-authenticated and browser-auth mutations lacking trustworthy origin evidence.
   * - Pure non-browser Bearer-token requests (no auth cookies and not an auth cookie endpoint)
   *   remain permitted only when Sec-Fetch-Site is absent or same-origin.
   */
  private assertSameOriginMutation(req: Request): void {
    const method = (req.method ?? 'GET').toUpperCase();
    if (SAFE_METHODS.has(method)) return;

    const headers = req.headers ?? {};
    const secFetchSite = typeof headers['sec-fetch-site'] === 'string'
      ? headers['sec-fetch-site'].trim().toLowerCase()
      : '';

    // Never treat same-site as same-origin; reject cross-site, same-site, or unknown values.
    if (secFetchSite && secFetchSite !== 'same-origin') {
      throw new ForbiddenException('Cross-origin request rejected.');
    }

    const allowed = this.allowedOrigins();
    const rawOrigin = typeof headers.origin === 'string' ? headers.origin.trim() : '';

    if (rawOrigin) {
      if (rawOrigin.toLowerCase() === 'null') {
        throw new ForbiddenException('Cross-origin request rejected.');
      }
      let normalized = '';
      try {
        normalized = new URL(rawOrigin).origin;
      } catch {
        normalized = '';
      }
      if (!normalized || !allowed.has(normalized)) {
        throw new ForbiddenException('Cross-origin request rejected.');
      }
      return;
    }

    // Origin header absent: distinguish pure Bearer-token non-browser calls from cookie/auth mutations.
    const cookies = (req as any).cookies ?? {};
    const rawCookieHeader = typeof headers.cookie === 'string' ? headers.cookie : '';
    const hasAuthCookie = Boolean(
      cookies.odb_at || cookies.odb_rt || /\b(?:odb_at|odb_rt)=/.test(rawCookieHeader),
    );
    const authHeader = typeof headers.authorization === 'string' ? headers.authorization : '';
    const hasBearerToken = authHeader.startsWith('Bearer ') && authHeader.length > 7;
    const reqPath = String((req as any).path ?? (req as any).originalUrl ?? '').toLowerCase();
    const isCookieAuthEndpoint =
      reqPath.includes('/auth/login') ||
      reqPath.includes('/auth/refresh') ||
      reqPath.includes('/auth/logout');

    if (hasBearerToken && !hasAuthCookie && !isCookieAuthEndpoint) {
      return;
    }

    // Fallback check on Referer when Origin is absent (e.g. stripped by intermediary).
    const rawReferer = typeof headers.referer === 'string' ? headers.referer.trim() : '';
    if (rawReferer) {
      let refOrigin = '';
      try {
        refOrigin = new URL(rawReferer).origin;
      } catch {
        refOrigin = '';
      }
      if (refOrigin && allowed.has(refOrigin)) {
        return;
      }
      throw new ForbiddenException('Cross-origin request rejected.');
    }

    // Fail closed: no Origin and no valid Referer on cookie-authenticated or auth mutation.
    throw new ForbiddenException('Cross-origin request rejected.');
  }
}
