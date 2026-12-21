/* API allowlist and path canonicalization for the PARTNER_ONBOARDING web proxy. */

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

  // Narrowly scoped public partner-onboarding endpoints (ONLY when explicitly enabled)
  if (publicOnboardingEnabled && parts[0] === 'partner-onboarding') {
    if (m === 'GET' && clean === 'partner-onboarding/internal-access/status') return true;
    if (m === 'POST' && clean === 'partner-onboarding/internal-access/unlock') return true;
    if (m === 'POST' && clean === 'partner-onboarding/internal-access/logout') return true;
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

  // Auth (login, refresh, logout, me only - no register, google OAuth, OTP, password change)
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

  // Partner property lifecycle endpoints (matching PartnerPortalGuard allowlist)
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

export const PARTNER_OPS_FORWARDED_REQ_HEADERS = [
  'accept',
  'accept-language',
  'authorization',
  'content-type',
  'cookie',
  'if-none-match',
  'origin',
  'referer',
  'sec-fetch-site',
  'user-agent',
  'x-odibrick-ops-csrf',
] as const;

const PARTNER_OPS_FORWARDED_REQ_HEADER_SET = new Set<string>(PARTNER_OPS_FORWARDED_REQ_HEADERS);

/**
  * Merges an upstream `Vary` header with additional required tokens (case-insensitive,
  * de-duplicated, order-preserving) so upstream cache keys such as `Origin` are never dropped.
  * A wildcard `Vary: *` from upstream is preserved as-is.
  */
export function mergeVaryHeader(upstreamVary: string | null | undefined, required: string[]): string {
  const upstreamTokens = String(upstreamVary ?? '')
    .split(',')
    .map((t) => t.trim())
    .filter(Boolean);
  if (upstreamTokens.includes('*')) return '*';
  const seen = new Set<string>();
  const out: string[] = [];
  for (const token of [...upstreamTokens, ...required]) {
    const key = token.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(token);
  }
  return out.join(', ');
}

/**
  * Strict request-header allowlist for PARTNER_OPS mode (`ops.odibrick.com`).
  * Forwards `x-odibrick-ops-csrf` alongside Origin/Referer/Cookie while stripping
  * hop-by-hop, host/forwarding, webhook, and all other internal `x-odibrick-*` headers.
  */
export function shouldForwardPartnerOpsRequestHeader(headerName: string): boolean {
  const lower = (headerName || '').trim().toLowerCase();
  if (!lower) return false;
  return PARTNER_OPS_FORWARDED_REQ_HEADER_SET.has(lower);
}

/**
  * In FULL mode, preserves webhook signature headers (e.g. `x-razorpay-signature`,
  * `x-provider-signature`, custom provider headers) while stripping hop-by-hop, untrusted
  * forwarding/host, and internal `x-odibrick-*` control headers.
  */
export function shouldForwardFullModeRequestHeader(headerName: string): boolean {
  const lower = (headerName || '').trim().toLowerCase();
  if (!lower) return false;
  if (lower.startsWith('x-odibrick-')) return false;
  return !FULL_MODE_STRIPPED_REQ_HEADERS.has(lower);
}
