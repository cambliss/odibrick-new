/**
 * PARTNER_ONBOARDING (restricted private partner portal) — pure routing and UI policy helpers.
 *
 * This module has NO imports on purpose: it is used by the Next.js middleware (edge runtime),
 * by server layouts/pages, by client components, and is executed directly by node:test.
 *
 * Nothing here is an authorization decision. The API (PartnerPortalGuard) is authoritative; these
 * helpers only decide where an already-identified browser should be sent and what the UI shows.
 */

export const PARTNER_HOME = '/dashboard/properties';
export const PARTNER_LOGIN = '/login';
/** Request header set by middleware so server layouts can re-check the requested path. */
export const PARTNER_PATH_HEADER = 'x-odb-pathname';

/**
 * Phase 9A public partner onboarding routes. Accessible in `PARTNER_ONBOARDING` mode
 * ONLY when `PARTNER_PUBLIC_ONBOARDING_ENABLED=true` (fail-closed default: `false`).
 */
export const PARTNER_PUBLIC_ONBOARDING_PATHS: ReadonlySet<string> = new Set([
  '/',
  '/agent',
  '/builder',
  '/agent/apply',
  '/builder/apply',
  '/activate',
]);

export function isPartnerPublicOnboardingPath(pathname: string): boolean {
  return PARTNER_PUBLIC_ONBOARDING_PATHS.has(normalizePath(pathname));
}

/**
 * Phase 8G.3A.1 (FINDING-3): Identifies image-optimization / CDN rewrite paths
 * (`/_next/image`, `/.netlify/images`, `/_ipx`) that MUST be rejected in
 * `PARTNER_ONBOARDING` mode so private property photographs can never be fetched
 * or cached through Next.js or Netlify image optimization layers.
 */
export function isBlockedPartnerImageOptimizerPath(pathname: string): boolean {
  const raw = (pathname || '').trim();
  if (!raw) return false;
  let decoded = raw;
  try {
    decoded = decodeURIComponent(decoded);
    decoded = decodeURIComponent(decoded);
  } catch {
    // Malformed encoding on optimizer-like paths fails closed below.
  }
  const lower = decoded.replace(/\\/g, '/').toLowerCase();
  return (
    lower === '/_next/image' ||
    lower.startsWith('/_next/image/') ||
    lower === '/.netlify/images' ||
    lower.startsWith('/.netlify/images/') ||
    lower === '/_ipx' ||
    lower.startsWith('/_ipx/')
  );
}

export const PARTNER_NAV_ITEMS: ReadonlyArray<{ href: string; label: string }> = [
  { href: PARTNER_HOME, label: 'My Properties' },
  { href: `${PARTNER_HOME}/new`, label: 'Add a property' },
];

/** The only authenticated pages a partner may open. Everything else is denied. */
const PARTNER_ALLOWED_PATTERNS: readonly RegExp[] = [
  /^\/dashboard\/properties$/,
  /^\/dashboard\/properties\/new$/,
  /^\/dashboard\/properties\/\d+$/,
  /^\/dashboard\/properties\/\d+\/edit$/,
];

export function normalizePath(pathname: string): string {
  if (!pathname) return '/';
  const trimmed = pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname;
  return trimmed || '/';
}

export function isPartnerAllowedPath(pathname: string): boolean {
  const p = normalizePath(pathname);
  return PARTNER_ALLOWED_PATTERNS.some((re) => re.test(p));
}

/**
 * Validates a post-login `next` target. Only same-origin partner property pages are accepted;
 * anything else (absolute URLs, protocol-relative, backslashes, control characters, marketplace
 * pages, admin pages, encoded tricks) collapses to My Properties. Query strings are dropped.
 */
export function sanitizePartnerNext(next?: string | null): string {
  if (typeof next !== 'string' || !next) return PARTNER_HOME;
  if (next.length > 200) return PARTNER_HOME;
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f\\]/.test(next)) return PARTNER_HOME;
  if (!next.startsWith('/') || next.startsWith('//')) return PARTNER_HOME;
  try {
    const base = 'http://partner-portal.invalid';
    const url = new URL(next, base);
    if (url.origin !== base) return PARTNER_HOME;
    const decoded = decodeURIComponent(url.pathname);
    if (decoded.includes('\\') || decoded.includes('//') || decoded.includes('..')) return PARTNER_HOME;
    return isPartnerAllowedPath(url.pathname) ? normalizePath(url.pathname) : PARTNER_HOME;
  } catch {
    return PARTNER_HOME;
  }
}

export type PartnerSessionState = 'none' | 'invalid' | 'valid';
export type PartnerRouteDecision = { action: 'next' } | { action: 'redirect'; to: string };

/** Only these paths need a (backend-verified) session lookup in middleware. */
export function needsSessionCheck(pathname: string, publicOnboardingEnabled = false): boolean {
  const p = normalizePath(pathname);
  if (p === PARTNER_LOGIN) return true;
  if (p === '/') return !publicOnboardingEnabled;
  return false;
}

export function decidePartnerRoute(input: {
  pathname: string;
  hasSessionCookie: boolean;
  /** Result of a backend /auth/me check; only meaningful when needsSessionCheck() is true. */
  session: PartnerSessionState;
  /** Phase 9A fail-closed gate: defaults to false (invitation-only portal). */
  publicOnboardingEnabled?: boolean;
}): PartnerRouteDecision {
  const p = normalizePath(input.pathname);
  const publicEnabled = input.publicOnboardingEnabled === true;

  if (p === '/api' || p.startsWith('/api/')) return { action: 'next' };

  if (p === PARTNER_LOGIN) {
    return input.session === 'valid' ? { action: 'redirect', to: PARTNER_HOME } : { action: 'next' };
  }
  if (publicEnabled && isPartnerPublicOnboardingPath(p)) {
    return { action: 'next' };
  }
  if (p === '/') {
    return { action: 'redirect', to: input.session === 'valid' ? PARTNER_HOME : PARTNER_LOGIN };
  }
  if (p === '/dashboard') {
    return { action: 'redirect', to: PARTNER_HOME };
  }
  if (isPartnerAllowedPath(p)) {
    if (!input.hasSessionCookie) {
      return { action: 'redirect', to: `${PARTNER_LOGIN}?next=${encodeURIComponent(p)}` };
    }
    // The cookie is NOT proof of a valid session: the server layout verifies with the API.
    return { action: 'next' };
  }
  // Marketplace, registration, OTP, KYC, admin, unrelated dashboard pages, unknown routes.
  return { action: 'redirect', to: input.hasSessionCookie ? PARTNER_HOME : PARTNER_LOGIN };
}

/** Trusted-backend capability check used by layouts/pages (never by client-supplied data). */
export function isPartnerSessionAuthorized(
  me:
    | {
        partnerOnboarding?: {
          accessMode?: string;
          authorized?: boolean;
          directPrivateListing?: boolean;
        };
      }
    | null
    | undefined,
): boolean {
  const cap = me?.partnerOnboarding;
  return (
    cap?.accessMode === 'PARTNER_ONBOARDING' &&
    cap.authorized === true &&
    cap.directPrivateListing === true
  );
}

/* ----------------------------------------------------------------- UI policy */

const FULL_STATUS_LABELS: Record<string, string> = {};
const PARTNER_STATUS_LABELS: Record<string, string> = {
  DRAFT: 'Draft',
  LISTED_PRIVATELY: 'Listed',
  ARCHIVED: 'Archived',
};

/** Human label for a property status. FULL mode keeps the existing "ACTIVE" / "PENDING VERIFICATION" style. */
export function propertyStatusLabel(status: string, partnerMode: boolean): string {
  if (partnerMode) return PARTNER_STATUS_LABELS[status] ?? status.replace(/_/g, ' ').toLowerCase().replace(/^\w/, (c) => c.toUpperCase());
  return FULL_STATUS_LABELS[status] ?? (status === 'LISTED_PRIVATELY' ? 'Listed' : status.replace(/_/g, ' '));
}

export const PARTNER_STATUS_TABS: ReadonlyArray<readonly [string, string]> = [
  ['', 'All'],
  ['LISTED_PRIVATELY', 'Listed'],
  ['DRAFT', 'Drafts'],
  ['ARCHIVED', 'Archived'],
];

export const FULL_STATUS_TABS: ReadonlyArray<readonly [string, string]> = [
  ['', 'All'],
  ['ACTIVE', 'Live'],
  ['PENDING_VERIFICATION', 'In review'],
  ['DRAFT', 'Drafts'],
  ['RENTED', 'Rented'],
  ['ARCHIVED', 'Archived'],
];

export const PARTNER_LISTED_NOTICE = 'Your property has been added to Odibrick.';
export const PARTNER_LISTED_NOTICE_DETAIL =
  'It is saved privately during the pre-launch phase and is not visible to the public.';

/** The final wizard / manage-page action: direct private listing for partners, verification otherwise. */
export function finalListingAction(directPrivateListing: boolean, propertyId: number) {
  if (directPrivateListing) {
    return {
      endpoint: `/properties/${propertyId}/complete-private`,
      label: 'List Property',
      busyLabel: 'Listing…',
      errorFallback: 'Could not list this property.',
      redirectTo: `${PARTNER_HOME}?notice=listed`,
    } as const;
  }
  return {
    endpoint: `/properties/${propertyId}/submit`,
    label: 'Submit for verification',
    busyLabel: 'Submitting…',
    errorFallback: 'Could not submit for verification.',
    redirectTo: '/dashboard/properties?status=PENDING_VERIFICATION',
  } as const;
}

/** Archive-only controls: there is no permanent-delete path for partners. */
export function removalControls(partnerMode: boolean) {
  return partnerMode
    ? ({ mode: 'ARCHIVE_ONLY', buttonLabel: 'Archive', endpoint: (id: number) => `/properties/${id}/archive`, showEligibilityCheck: false } as const)
    : ({ mode: 'UNIFIED_REMOVE', buttonLabel: 'Remove', endpoint: (id: number) => `/properties/${id}/remove`, showEligibilityCheck: true } as const);
}
