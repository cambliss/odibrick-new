import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DatabaseService } from '../../common/database/database.service';
import { AuthUser, RoleCode } from '../../common/auth/auth.types';

export const OPS_MFA_REQUIRED_ROLES: readonly RoleCode[] = [
  'KYC_TEAM',
  'ADMIN',
  'SUPER_ADMIN',
] as const;

export const OPS_CSRF_HEADER = 'x-odibrick-ops-csrf';
const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/**
 * Validates same-origin CSRF protection for mutating requests on `/api/ops/*`.
 * Rejects any cross-origin Origin/Referer header that is not explicitly allowlisted
 * in CORS_ORIGINS / PUBLIC_WEB_URL, and requires either a matching allowlisted Origin
 * or the non-simple custom header `X-Odibrick-Ops-Csrf: 1` (blocked cross-origin by CORS preflight).
 */
export function assertOpsCsrfProtection(
  req: { method?: string; headers?: Record<string, string | string[] | undefined> },
  config: ConfigService,
): void {
  const method = String(req.method ?? 'GET').toUpperCase();
  if (!MUTATING_METHODS.has(method)) return;

  const headers = req.headers ?? {};
  const rawOrigin = Array.isArray(headers.origin) ? headers.origin[0] : headers.origin;
  const rawReferer = Array.isArray(headers.referer) ? headers.referer[0] : headers.referer;
  const rawCsrf = Array.isArray(headers[OPS_CSRF_HEADER])
    ? headers[OPS_CSRF_HEADER][0]
    : headers[OPS_CSRF_HEADER];

  const allowedOrigins = new Set<string>(
    [
      ...(config.get<string[]>('app.corsOrigins') ?? []),
      config.get<string>('app.webUrl') ?? '',
    ]
      .map((o) => String(o ?? '').trim().replace(/\/+$/, '').toLowerCase())
      .filter(Boolean),
  );

  const normalizeOrigin = (val: string): string | null => {
    try {
      const u = new URL(val);
      return `${u.protocol}//${u.host}`.toLowerCase();
    } catch {
      return null;
    }
  };

  if (rawOrigin) {
    const parsed = normalizeOrigin(rawOrigin);
    if (!parsed || (allowedOrigins.size > 0 && !allowedOrigins.has(parsed))) {
      throw new ForbiddenException('Cross-origin request blocked by Ops CSRF protection.');
    }
  } else if (rawReferer) {
    const parsed = normalizeOrigin(rawReferer);
    if (!parsed || (allowedOrigins.size > 0 && !allowedOrigins.has(parsed))) {
      throw new ForbiddenException('Cross-origin referer blocked by Ops CSRF protection.');
    }
  }

  // Require either a validated allowlisted Origin OR explicit non-simple CSRF header
  if (!rawOrigin && String(rawCsrf ?? '').trim() !== '1') {
    throw new ForbiddenException('Missing Ops CSRF header (X-Odibrick-Ops-Csrf: 1).');
  }
}

/**
 * Mandatory server-side authorization boundary for the internal Partner Operations surface.
 * Enforces:
 *  1. PARTNER_OPS_STAFF_SURFACE_ENABLED=true (fail-closed 404 otherwise)
 *  2. Same-origin / custom-header CSRF protection on mutating requests
 *  3. Authenticated active staff user with JWT `mfa === true` assurance claim
 *  4. Live DB recheck: users.status='ACTIVE', monotonic session_version match,
 *     staff_mfa_credentials.status='ACTIVE', AND live DB roles & permissions
 *     (never trusting stale JWT roles if a staff role was revoked in DB)
 */
@Injectable()
export class StaffMfaGuard implements CanActivate {
  constructor(
    private readonly config: ConfigService,
    private readonly db: DatabaseService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const rawFlag = (this.config.get<string>('partnerOnboarding.opsStaffSurfaceEnabled') ?? '')
      .trim()
      .toLowerCase();
    if (rawFlag !== 'true' && rawFlag !== '1') {
      throw new NotFoundException('Partner Operations staff surface is not enabled on this host.');
    }

    const req = context.switchToHttp().getRequest();
    assertOpsCsrfProtection(req, this.config);

    const user: AuthUser | undefined = req.user;
    if (!user || !user.id) {
      throw new UnauthorizedException('Staff authentication is required.');
    }

    const hasJwtOpsRole = (user.roles ?? []).some((r) => OPS_MFA_REQUIRED_ROLES.includes(r));
    if (!hasJwtOpsRole) {
      throw new ForbiddenException('Insufficient privileges for Partner Operations.');
    }

    if (user.mfaVerified !== true) {
      throw new ForbiddenException(
        'Multi-factor authentication (TOTP) is required to access Partner Operations.',
      );
    }

    const live = await this.db.one<{
      status: string;
      session_version: number;
      mfa_status: string | null;
    }>(
      `SELECT u.status, u.session_version, m.status AS mfa_status
         FROM users u
         LEFT JOIN staff_mfa_credentials m ON m.user_id = u.id
        WHERE u.id = ? AND u.deleted_at IS NULL
        LIMIT 1`,
      [user.id],
    );

    if (!live || live.status !== 'ACTIVE') {
      throw new UnauthorizedException('Staff account is no longer active.');
    }
    if (user.sessionVersion !== undefined && Number(live.session_version) !== Number(user.sessionVersion)) {
      throw new UnauthorizedException('Staff session has been revoked. Please sign in again.');
    }
    if (live.mfa_status !== 'ACTIVE') {
      throw new ForbiddenException(
        'Staff MFA enrollment is inactive or reset. Please re-enroll via /ops/login.',
      );
    }

    // Live DB role & permission refresh so revoked staff roles take effect immediately
    const liveRoleRows = await this.db.query<{ code: RoleCode }>(
      `SELECT DISTINCT r.code
         FROM user_roles ur
         JOIN roles r ON r.id = ur.role_id
        WHERE ur.user_id = ?`,
      [user.id],
    );
    const liveRoles = (liveRoleRows ?? []).map((r) => r.code);
    if (!liveRoles.some((r) => OPS_MFA_REQUIRED_ROLES.includes(r))) {
      throw new ForbiddenException('Staff role has been revoked in database.');
    }
    const livePermRows = await this.db.query<{ code: string }>(
      `SELECT DISTINCT p.code
         FROM user_roles ur
         JOIN role_permissions rp ON rp.role_id = ur.role_id
         JOIN permissions p ON p.id = rp.permission_id
        WHERE ur.user_id = ?`,
      [user.id],
    );
    user.roles = liveRoles;
    user.permissions = (livePermRows ?? []).map((p) => p.code);

    return true;
  }
}
