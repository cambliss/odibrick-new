/**
 * SEC-8F3D-04 / SEC-8F3F-01: Independent frontend-tier API allowlist and strict
 * path canonicalization for APP_ACCESS_MODE=PARTNER_ONBOARDING.
 *
 * Enforced by the Next.js `/api/[...path]` proxy route handler BEFORE forwarding to
 * `API_INTERNAL_URL`, ensuring that:
 *  - Encoded traversal (`..%2F`, `%2e%2e`, `%252e`, `\`, null bytes) cannot bypass
 *    route restrictions or normalize to an unauthorized upstream path.
 *  - Only the exact 18 partner portal endpoints can be forwarded in partner mode.
 */

const INT = /^\d+$/;
const PUBLIC_ID = /^[A-Za-z0-9]{20,32}$/;
const AMBIGUOUS_ENCODING_RE = /%2e|%2f|%5c|%00|%252e|%252f|%255c/i;

/**
 * Validates raw incoming URL path and decoded Next.js catch-all segments before
 * constructing an upstream URL. Returns the canonical relative subpath (without
 * leading/trailing slashes) or `null` if the path contains traversal, encoded
 * separators, malformed encoding, or normalization drift.
 */
export function validateAndNormalizeProxySubpath(rawUrlOrPathname: string, segments: string[]): string | null {
  if (!Array.isArray(segments) || segments.length === 0) return null;

  let rawPath = rawUrlOrPathname || '';
  try {
    if (/^https?:\/\//i.test(rawPath)) {
      rawPath = new URL(rawPath).pathname;
    } else {
      rawPath = rawPath.split('?')[0].split('#')[0];
    }
  } catch {
    return null;
  }

  // Reject encoded slashes, encoded backslashes, encoded dots, double-encoding, backslashes, or null bytes in raw path.
  if (AMBIGUOUS_ENCODING_RE.test(rawPath) || rawPath.includes('\\') || rawPath.includes('\0')) {
    return null;
  }

  // Reject malformed percent-encoding anywhere in raw path.
  try {
    decodeURIComponent(rawPath);
  } catch {
    return null;
  }

  for (const seg of segments) {
    if (
      typeof seg !== 'string' ||
      !seg ||
      seg === '.' ||
      seg === '..' ||
      seg.includes('/') ||
      seg.includes('\\') ||
      seg.includes('\0') ||
      AMBIGUOUS_ENCODING_RE.test(seg)
    ) {
      return null;
    }
  }

  const subpath = segments.join('/');
  // Ensure URL normalization cannot change the path (e.g. via dot segments).
  const normalized = new URL(`/api/${subpath}`, 'http://internal.local').pathname;
  if (normalized !== `/api/${subpath}`) {
    return null;
  }

  return subpath;
}

export function isAllowedPartnerOpsApiRequest(method: string, rawSubpath: string): boolean {
  const m = (method || '').toUpperCase();
  if (!rawSubpath || AMBIGUOUS_ENCODING_RE.test(rawSubpath) || rawSubpath.includes('\\') || rawSubpath.includes('\0')) {
    return false;
  }
  const clean = rawSubpath.replace(/^\/+|\/+$/g, '');
  // Never allow browser proxy access to private scan-worker endpoints
  if (clean === 'ops/scan-worker' || clean.startsWith('ops/scan-worker/')) {
    return false;
  }
  if (clean === 'health' && m === 'GET') return true;
  if (clean.startsWith('ops/auth/')) {
    return ['GET', 'POST'].includes(m);
  }
  if (clean === 'ops/partner-applications' || clean.startsWith('ops/partner-applications/')) {
    return ['GET', 'POST', 'PATCH'].includes(m);
  }
  return false;
}

export function isAllowedPartnerApiRequest(
  method: string,
  rawSubpath: string,
  publicOnboardingEnabled = false,
): boolean {
  const m = (method || '').toUpperCase();
  if (!rawSubpath || AMBIGUOUS_ENCODING_RE.test(rawSubpath) || rawSubpath.includes('\\') || rawSubpath.includes('\0')) {
    return false;
  }
  const clean = rawSubpath.replace(/^\/+/, '').replace(/\/+$/, '');
  if (!clean) return false;
  const parts = clean.split('/');
  if (parts.some((p) => !p || p === '.' || p === '..')) return false;

  if (m === 'GET' && clean === 'health') return true;

  // Phase 9B: Narrowly scoped public partner-onboarding endpoints (ONLY when explicitly enabled)
  if (publicOnboardingEnabled && parts[0] === 'partner-onboarding') {
    if (m === 'POST' && clean === 'partner-onboarding/sessions') return true;
    if (m === 'GET' && clean === 'partner-onboarding/sessions/current') return true;
    if (m === 'POST' && clean === 'partner-onboarding/sessions/verify-mobile') return true;
    if (m === 'POST' && clean === 'partner-onboarding/sessions/email-otp/send') return true;
    if (m === 'POST' && clean === 'partner-onboarding/sessions/email-otp/verify') return true;
    if (m === 'POST' && clean === 'partner-onboarding/documents') return true;
    if (m === 'DELETE' && parts.length === 3 && parts[1] === 'documents' && PUBLIC_ID.test(parts[2])) {
      return true;
    }
    if (m === 'POST' && clean === 'partner-onboarding/applications/submit') return true;
    if (m === 'POST' && clean === 'partner-onboarding/corrections/submit') return true;
    if (m === 'POST' && clean === 'partner-onboarding/activate/inspect') return true;
    if (m === 'POST' && clean === 'partner-onboarding/activate/complete') return true;
    return false;
  }

  // Auth (login, refresh, logout, me only — no register, google OAuth, OTP, password change)
  if (m === 'POST' && (clean === 'auth/login' || clean === 'auth/refresh' || clean === 'auth/logout')) {
    return true;
  }
  if (m === 'GET' && clean === 'auth/me') return true;

  // Uploads (property photos only; backend further restricts folder=properties)
  if (m === 'POST' && clean === 'uploads') return true;

  // Private/partner property photograph streaming
  if (m === 'GET' && parts[0] === 'storage' && (parts[1] === 'private-properties' || parts[1] === 'properties')) {
    return parts.length >= 4;
  }

  // Partner property lifecycle endpoints (strictly matching PartnerPortalGuard allowlist)
  if (parts[0] === 'properties') {
    if (m === 'GET' && parts.length === 2 && parts[1] === 'mine') return true;
    if (m === 'GET' && parts.length === 3 && parts[1] === 'mine' && INT.test(parts[2])) return true;
    if (m === 'POST' && parts.length === 1) return true;
    if (m === 'PATCH' && parts.length === 2 && INT.test(parts[1])) return true;
    if (
      m === 'POST' &&
      parts.length === 3 &&
      INT.test(parts[1]) &&
      (parts[2] === 'complete-private' || parts[2] === 'archive')
    ) {
      return true;
    }
    if ((m === 'GET' || m === 'POST') && parts.length === 3 && INT.test(parts[1]) && parts[2] === 'images') {
      return true;
    }
    if (
      m === 'POST' &&
      parts.length === 4 &&
      INT.test(parts[1]) &&
      parts[2] === 'images' &&
      parts[3] === 'reorder'
    ) {
      return true;
    }
    if (
      m === 'POST' &&
      parts.length === 5 &&
      INT.test(parts[1]) &&
      parts[2] === 'images' &&
      INT.test(parts[3]) &&
      parts[4] === 'cover'
    ) {
      return true;
    }
    if (m === 'DELETE' && parts.length === 4 && INT.test(parts[1]) && parts[2] === 'images' && INT.test(parts[3])) {
      return true;
    }
  }

  return false;
}

export function isUpstreamPartnerModeVerified(upstreamHeaderValue: string | null | undefined): boolean {
  return (upstreamHeaderValue ?? '').trim().toUpperCase() === 'PARTNER_ONBOARDING';
}

const FULL_MODE_STRIPPED_REQ_HEADERS = new Set([
  'connection',
  'content-length',
  'forwarded',
  'host',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailers',
  'transfer-encoding',
  'upgrade',
  'x-forwarded-for',
  'x-forwarded-host',
  'x-forwarded-proto',
]);

/**
 * SEC-8F3F-02: In FULL mode, preserves webhook signature headers (e.g. `x-razorpay-signature`,
 * `x-provider-signature`, custom provider headers) while stripping hop-by-hop, untrusted
 * forwarding/host, and internal `x-odibrick-*` control headers.
 */
export function shouldForwardFullModeRequestHeader(headerName: string): boolean {
  const lower = (headerName || '').trim().toLowerCase();
  if (!lower) return false;
  if (lower.startsWith('x-odibrick-')) return false;
  return !FULL_MODE_STRIPPED_REQ_HEADERS.has(lower);
}
