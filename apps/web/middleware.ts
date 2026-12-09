import { NextResponse, type NextRequest } from 'next/server';
import {
  isPartnerOpsStaffSurfaceEnabled,
  isPartnerPublicOnboardingEnabled,
  resolveWebAccessMode,
} from '@/lib/access-mode';
import {
  PARTNER_PATH_HEADER,
  decidePartnerRoute,
  isBlockedPartnerImageOptimizerPath,
  needsSessionCheck,
  type PartnerSessionState,
} from '@/lib/partner-routes';

/**
 * Restricted partner portal route gate (APP_ACCESS_MODE=PARTNER_ONBOARDING). No-op in FULL mode.
 *
 * This is UX-level routing only. The presence of a cookie is never treated as proof of a session:
 * `/` and `/login` ask the API (/auth/me) whether the session is a valid, authorized partner, and
 * every protected page re-verifies in its server layout. The API's PartnerPortalGuard is the
 * authoritative control.
 */
async function verifyPartnerSession(req: NextRequest): Promise<PartnerSessionState> {
  const cookie = req.headers.get('cookie');
  if (!cookie) return 'none';
  const raw = (process.env.API_INTERNAL_URL ?? 'http://127.0.0.1:4000').trim();
  const base = raw.replace(/\/+$/, '').replace(/\/api$/, '');
  try {
    const res = await fetch(`${base}/api/auth/me`, {
      headers: { cookie, accept: 'application/json' },
      cache: 'no-store',
      signal: AbortSignal.timeout(3000),
    });
    if (!res.ok) return 'invalid';
    const me = (await res.json()) as {
      partnerOnboarding?: { accessMode?: string; authorized?: boolean; directPrivateListing?: boolean };
    };
    const cap = me?.partnerOnboarding;
    return cap?.accessMode === 'PARTNER_ONBOARDING' && cap.authorized === true && cap.directPrivateListing === true
      ? 'valid'
      : 'invalid';
  } catch {
    return 'invalid';
  }
}

function withPrivacyHeaders(res: NextResponse): NextResponse {
  res.headers.set('Cache-Control', 'private, no-store');
  res.headers.set('X-Robots-Tag', 'noindex, nofollow');
  return res;
}

export async function middleware(req: NextRequest) {
  let mode: ReturnType<typeof resolveWebAccessMode>;
  try {
    mode = resolveWebAccessMode();
  } catch {
    // Invalid access-mode configuration fails closed.
    return new NextResponse('Service unavailable', { status: 503 });
  }
  if (mode === 'FULL') return NextResponse.next();

  const pathname = req.nextUrl.pathname;

  // Phase 8G.3A.1 / 9D.4: Explicitly block image optimization & Netlify Image CDN routes
  // in both PARTNER_ONBOARDING and PARTNER_OPS modes.
  if (isBlockedPartnerImageOptimizerPath(pathname)) {
    const res = new NextResponse('Forbidden', { status: 403 });
    res.headers.set('CDN-Cache-Control', 'no-store');
    res.headers.set('Netlify-CDN-Cache-Control', 'no-store');
    return withPrivacyHeaders(res);
  }

  // Phase 9D.4: Dedicated fail-closed PARTNER_OPS mode for ops.odibrick.com.
  // Allows ONLY /ops/login, /ops/security, /ops/partner-applications/* and redirects / -> /ops/login.
  // Blocks ALL marketplace, registration, partner property, and unrelated admin routes.
  if (mode === 'PARTNER_OPS') {
    if (pathname === '/') {
      return withPrivacyHeaders(NextResponse.redirect(new URL('/ops/login', req.url)));
    }
    const isOpsPage =
      pathname === '/ops/login' ||
      pathname === '/ops/security' ||
      pathname === '/ops/partner-applications' ||
      pathname.startsWith('/ops/partner-applications/');
    if (isOpsPage && isPartnerOpsStaffSurfaceEnabled()) {
      const headers = new Headers(req.headers);
      headers.set(PARTNER_PATH_HEADER, pathname);
      return withPrivacyHeaders(NextResponse.next({ request: { headers } }));
    }
    return withPrivacyHeaders(new NextResponse('Not Found', { status: 404 }));
  }

  // Phase 9C & 9D.1: Dedicated internal Partner Operations staff surface (`/ops/login`,
  // `/ops/security`, `/ops/partner-applications/*`) is allowed ONLY when
  // PARTNER_OPS_STAFF_SURFACE_ENABLED=true on the internal staff deployment.
  const isOpsStaffRoute =
    pathname === '/ops/login' ||
    pathname === '/ops/security' ||
    pathname === '/ops/partner-applications' ||
    pathname.startsWith('/ops/partner-applications/');
  if (isPartnerOpsStaffSurfaceEnabled() && isOpsStaffRoute) {
    const headers = new Headers(req.headers);
    headers.set(PARTNER_PATH_HEADER, pathname);
    return withPrivacyHeaders(NextResponse.next({ request: { headers } }));
  }

  const publicOnboardingEnabled = isPartnerPublicOnboardingEnabled();
  const hasSessionCookie = Boolean(req.cookies.get('odb_at')?.value || req.cookies.get('odb_rt')?.value);
  const session: PartnerSessionState = !hasSessionCookie
    ? 'none'
    : needsSessionCheck(pathname, publicOnboardingEnabled)
      ? await verifyPartnerSession(req)
      : 'invalid';

  const decision = decidePartnerRoute({
    pathname,
    hasSessionCookie,
    session,
    publicOnboardingEnabled,
  });
  if (decision.action === 'redirect') {
    // Redirect targets are fixed internal paths built from a validated allowlist (no open redirect).
    return withPrivacyHeaders(NextResponse.redirect(new URL(decision.to, req.url)));
  }

  const headers = new Headers(req.headers);
  headers.set(PARTNER_PATH_HEADER, pathname);
  return withPrivacyHeaders(NextResponse.next({ request: { headers } }));
}

export const config = {
  // Static assets, Next build chunks, the API proxy and files with extensions are not routed here.
  // Explicitly match `/_next/image` and `/.netlify/images` so PARTNER_ONBOARDING mode rejects them.
  matcher: [
    '/_next/image/:path*',
    '/.netlify/images/:path*',
    '/_ipx/:path*',
    '/((?!api/|_next/static|favicon.ico|.*\\.[a-zA-Z0-9]+$).*)',
  ],
};
