import { createParamDecorator, ExecutionContext, SetMetadata } from '@nestjs/common';
import { AuthUser, RoleCode } from './auth.types';

export const IS_PUBLIC_KEY = 'isPublic';
export const ROLES_KEY = 'roles';
export const PERMISSIONS_KEY = 'permissions';
export const ALLOW_UNVERIFIED_CONTACT_KEY = 'allowUnverifiedContact';
export const PARTNER_ONBOARDING_CONTACT_EXEMPT_KEY = 'partnerOnboardingContactExempt';

/** Route is reachable without a session (search, property pages, auth endpoints). */
export const Public = () => SetMetadata(IS_PUBLIC_KEY, true);

/** Route is reachable by signed-in users whose email/mobile OTP verification is still pending. */
export const AllowUnverifiedContact = () => SetMetadata(ALLOW_UNVERIFIED_CONTACT_KEY, true);

/**
 * Narrowly scoped operation-level marker: permits an explicitly administrator-authorized
 * AGENT or BUILDER operating in PARTNER_ONBOARDING mode to invoke this specific private
 * property inventory operation without email/mobile OTP timestamps.
 * Has ZERO effect in FULL mode or for unauthorized accounts.
 */
export const AllowPartnerOnboardingWithoutContactOtp = () =>
  SetMetadata(PARTNER_ONBOARDING_CONTACT_EXEMPT_KEY, true);

/**
 * PARTNER_ONBOARDING portal policy (Phase 8C) — DENY BY DEFAULT.
 *
 * In PARTNER_ONBOARDING mode the PartnerPortalGuard rejects every handler that does not carry
 * one of these markers. Markers are read from the HANDLER only (never the controller class), so
 * allowing one method never opens its siblings, and @Public() alone never bypasses the policy.
 *  - PUBLIC:  reachable without a session (login, refresh, logout, minimal health).
 *  - SESSION: requires a session whose account is re-validated against live DB state
 *             (active, AGENT/BUILDER only, active onboarding grant) on every request.
 * In FULL mode these markers have no effect.
 */
export const PARTNER_PORTAL_KEY = 'partnerPortalAccess';
export type PartnerPortalAccessKind = 'PUBLIC' | 'SESSION';
export const PartnerPortalPublic = () => SetMetadata(PARTNER_PORTAL_KEY, 'PUBLIC' as PartnerPortalAccessKind);
export const PartnerPortalSession = () => SetMetadata(PARTNER_PORTAL_KEY, 'SESSION' as PartnerPortalAccessKind);

/**
 * Narrowly scoped marker for dedicated Partner Operations staff endpoints (`/api/ops/*`).
 * Permitted ONLY when PARTNER_OPS_STAFF_SURFACE_ENABLED=true and independently enforced by StaffMfaGuard.
 */
export const PARTNER_OPS_SURFACE_KEY = 'partnerOpsSurface';
export const PartnerOpsSurface = () => SetMetadata(PARTNER_OPS_SURFACE_KEY, true);

/**
 * Narrowly scoped marker for private outbound-only KYC scan worker endpoints (`/api/ops/scan-worker/*`).
 * Permitted ONLY when PARTNER_SCAN_WORKER_ENABLED=true and independently authenticated via worker credentials.
 */
export const PARTNER_WORKER_SURFACE_KEY = 'partnerWorkerSurface';
export const PartnerWorkerSurface = () => SetMetadata(PARTNER_WORKER_SURFACE_KEY, true);

export const Roles = (...roles: RoleCode[]) => SetMetadata(ROLES_KEY, roles);

export const RequirePermissions = (...permissions: string[]) =>
  SetMetadata(PERMISSIONS_KEY, permissions);

export const CurrentUser = createParamDecorator(
  (field: keyof AuthUser | undefined, ctx: ExecutionContext) => {
    const user = ctx.switchToHttp().getRequest().user as AuthUser | undefined;
    if (!user) return undefined;
    return field ? user[field] : user;
  },
);
