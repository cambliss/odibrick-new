import { NextRequest, NextResponse } from 'next/server';
import { isPartnerPublicOnboardingEnabled, resolveWebAccessMode } from '@/lib/access-mode';
import {
  PARTNER_OPS_FORWARDED_REQ_HEADERS,
  isAllowedPartnerApiRequest,
  isAllowedPartnerOpsApiRequest,
  isUpstreamPartnerModeVerified,
  mergeVaryHeader,
  shouldForwardFullModeRequestHeader,
  shouldForwardPartnerOpsRequestHeader,
  validateAndNormalizeProxySubpath,
} from '@/lib/partner-api-proxy';
import { PARTNER_MAX_PHOTO_BYTES } from '@/lib/partner-photo-upload';

// Allow up to 256 KiB of multipart/form-data framing overhead above the 4 MiB photo ceiling.
const PARTNER_MAX_UPLOAD_REQUEST_BYTES = PARTNER_MAX_PHOTO_BYTES + 256 * 1024;

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const PARTNER_FORWARDED_REQ_HEADERS = [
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
];

const STRIPPED_RES_HEADERS = new Set([
  'connection',
  'content-encoding',
  'content-length',
  'keep-alive',
  'transfer-encoding',
  'x-odibrick-access-mode',
  'x-odibrick-expected-mode',
]);

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

// Short-TTL pre-flight attestation cache per upstream base URL so mutations are never
// forwarded to an outdated or FULL-mode backend that lacks X-Odibrick-Expected-Mode enforcement.
const BACKEND_ATTESTATION_TTL_MS = 15_000;
const backendAttestationCache = new Map<string, number>();

async function ensureUpstreamPartnerCompatible(base: string): Promise<boolean> {
  const now = Date.now();
  const cachedUntil = backendAttestationCache.get(base);
  if (cachedUntil && cachedUntil > now) {
    return true;
  }
  try {
    const probe = await fetch(`${base}/api/health`, {
      method: 'GET',
      headers: {
        accept: 'application/json',
        'x-odibrick-expected-mode': 'PARTNER_ONBOARDING',
      },
      redirect: 'manual',
      cache: 'no-store',
      signal: AbortSignal.timeout(3000),
    });
    if (probe.ok && isUpstreamPartnerModeVerified(probe.headers.get('x-odibrick-access-mode'))) {
      backendAttestationCache.set(base, now + BACKEND_ATTESTATION_TTL_MS);
      return true;
    }
    backendAttestationCache.delete(base);
    return false;
  } catch {
    backendAttestationCache.delete(base);
    return false;
  }
}

async function handleProxy(
  req: NextRequest,
  context: { params: Promise<{ path: string[] }> },
): Promise<NextResponse> {
  let mode: ReturnType<typeof resolveWebAccessMode>;
  try {
    mode = resolveWebAccessMode();
  } catch {
    return NextResponse.json(
      { statusCode: 503, message: 'Service unavailable.' },
      { status: 503, headers: { 'Cache-Control': 'private, no-store' } },
    );
  }

  const { path: segments = [] } = await context.params;
  const partnerMode = mode === 'PARTNER_ONBOARDING';
  const partnerOpsMode = mode === 'PARTNER_OPS';

  // Strict path canonicalization - reject traversal, encoded slashes/dots,
  // backslashes, or malformed encoding BEFORE allowlist check or URL construction.
  const subpath = validateAndNormalizeProxySubpath(req.url, segments);
  if (!subpath) {
    return NextResponse.json(
      { statusCode: 403, message: 'Invalid request path.' },
      {
        status: 403,
        headers: {
          'Cache-Control': 'private, no-store',
          'X-Robots-Tag': 'noindex, nofollow',
        },
      },
    );
  }

  const publicOnboardingEnabled = isPartnerPublicOnboardingEnabled();
  if (partnerOpsMode && !isAllowedPartnerOpsApiRequest(req.method, subpath)) {
    return NextResponse.json(
      { statusCode: 403, message: 'This endpoint is not available in Partner Operations mode.' },
      {
        status: 403,
        headers: {
          'Cache-Control': 'private, no-store',
          'X-Robots-Tag': 'noindex, nofollow',
        },
      },
    );
  }
  if (partnerMode && !isAllowedPartnerApiRequest(req.method, subpath, publicOnboardingEnabled)) {
    return NextResponse.json(
      { statusCode: 403, message: 'This feature is not available in the partner portal.' },
      {
        status: 403,
        headers: {
          'Cache-Control': 'private, no-store',
          'X-Robots-Tag': 'noindex, nofollow',
        },
      },
    );
  }

  const rawBase = (process.env.API_INTERNAL_URL ?? 'http://127.0.0.1:4000').trim();
  const base = rawBase.replace(/\/+$/, '').replace(/\/api$/, '');

  // Verify upstream partner compatibility BEFORE forwarding any mutation
  // (protects even against outdated backends that do not implement X-Odibrick-Expected-Mode).
  const methodUpper = req.method.toUpperCase();
  if (partnerMode && !SAFE_METHODS.has(methodUpper)) {
    const compatible = await ensureUpstreamPartnerCompatible(base);
    if (!compatible) {
      return NextResponse.json(
        { statusCode: 503, message: 'Service temporarily unavailable.' },
        {
          status: 503,
          headers: {
            'Cache-Control': 'private, no-store',
            'X-Robots-Tag': 'noindex, nofollow',
          },
        },
      );
    }
  }

  const targetUrl = `${base}/api/${subpath}${req.nextUrl.search}`;

  const outHeaders = new Headers();
  if (partnerMode) {
    for (const name of PARTNER_FORWARDED_REQ_HEADERS) {
      const val = req.headers.get(name);
      if (val !== null) outHeaders.set(name, val);
    }
    // Always set server-controlled expected-mode header (overwrites/strips any client-supplied value).
    outHeaders.set('x-odibrick-expected-mode', 'PARTNER_ONBOARDING');
  } else if (partnerOpsMode) {
    // PARTNER_OPS mode forwards strictly allowlisted staff headers including x-odibrick-ops-csrf
    // while stripping x-odibrick-expected-mode, x-odibrick-access-mode, hop-by-hop, and unrelated headers.
    for (const name of PARTNER_OPS_FORWARDED_REQ_HEADERS) {
      if (!shouldForwardPartnerOpsRequestHeader(name)) continue;
      const val = req.headers.get(name);
      if (val !== null) outHeaders.set(name, val);
    }
  } else {
    // FULL mode preserves webhook signature headers & raw body while stripping
    // hop-by-hop, untrusted Host/Forwarded, and internal x-odibrick-* headers.
    req.headers.forEach((value, key) => {
      if (shouldForwardFullModeRequestHeader(key)) {
        outHeaders.set(key, value);
      }
    });
  }

  const hasBody = !['GET', 'HEAD'].includes(methodUpper);

  // Enforce partner-mode 4 MiB upload ceiling in the API proxy
  // before buffering/forwarding to Render (keeps FULL-mode 10 MB uploads untouched).
  if (
    partnerMode &&
    methodUpper === 'POST' &&
    (subpath === 'uploads' || subpath === 'partner-onboarding/documents')
  ) {
    const declaredLen = Number(req.headers.get('content-length') ?? '0');
    if (Number.isFinite(declaredLen) && declaredLen > PARTNER_MAX_UPLOAD_REQUEST_BYTES) {
      return NextResponse.json(
        { statusCode: 413, message: 'Photograph exceeds the 4 MB maximum upload size.' },
        {
          status: 413,
          headers: {
            'Cache-Control': 'private, no-store',
            'X-Robots-Tag': 'noindex, nofollow',
          },
        },
      );
    }
  }

  const body = hasBody ? await req.arrayBuffer() : undefined;

  if (partnerMode && methodUpper === 'POST' && subpath === 'uploads' && body && body.byteLength > PARTNER_MAX_UPLOAD_REQUEST_BYTES) {
    return NextResponse.json(
      { statusCode: 413, message: 'Photograph exceeds the 4 MB maximum upload size.' },
      {
        status: 413,
        headers: {
          'Cache-Control': 'private, no-store',
          'X-Robots-Tag': 'noindex, nofollow',
        },
      },
    );
  }

  let upstream: Response;
  try {
    upstream = await fetch(targetUrl, {
      method: req.method,
      headers: outHeaders,
      body: body && body.byteLength > 0 ? body : undefined,
      redirect: 'manual',
      cache: 'no-store',
    });
  } catch {
    backendAttestationCache.delete(base);
    return NextResponse.json(
      { statusCode: 503, message: 'Backend service temporarily unavailable.' },
      { status: 503, headers: { 'Cache-Control': 'private, no-store' } },
    );
  }

  // verify upstream response attestation on every partner-mode request.
  if (partnerMode && !isUpstreamPartnerModeVerified(upstream.headers.get('x-odibrick-access-mode'))) {
    backendAttestationCache.delete(base);
    return NextResponse.json(
      { statusCode: 503, message: 'Service temporarily unavailable.' },
      {
        status: 503,
        headers: {
          'Cache-Control': 'private, no-store',
          'X-Robots-Tag': 'noindex, nofollow',
        },
      },
    );
  }

  // Prevent unsafe upstream 3xx Location headers from redirecting authenticated
  // partner requests to external/unintended destinations.
  if ((partnerMode || partnerOpsMode) && upstream.status >= 300 && upstream.status < 400) {
    return NextResponse.json(
      { statusCode: 502, message: 'Unexpected upstream redirect rejected.' },
      {
        status: 502,
        headers: {
          'Cache-Control': 'private, no-store',
          'X-Robots-Tag': 'noindex, nofollow',
        },
      },
    );
  }

  const resHeaders = new Headers();
  upstream.headers.forEach((value, key) => {
    const lower = key.toLowerCase();
    if (lower === 'set-cookie' || STRIPPED_RES_HEADERS.has(lower)) return;
    resHeaders.set(key, value);
  });

  const setCookies = typeof upstream.headers.getSetCookie === 'function' ? upstream.headers.getSetCookie() : [];
  for (const sc of setCookies) {
    resHeaders.append('set-cookie', sc);
  }

  if (partnerMode || partnerOpsMode) {
    resHeaders.set('Cache-Control', 'private, no-store');
    resHeaders.set('Pragma', 'no-cache');
    resHeaders.set('CDN-Cache-Control', 'no-store');
    resHeaders.set('Netlify-CDN-Cache-Control', 'no-store');
    resHeaders.set('Vary', mergeVaryHeader(upstream.headers.get('vary'), ['Cookie']));
    resHeaders.set('X-Robots-Tag', 'noindex, nofollow');
  }

  if (upstream.status === 204 || upstream.status === 304) {
    return new NextResponse(null, { status: upstream.status, headers: resHeaders });
  }

  const resBody = await upstream.arrayBuffer();
  return new NextResponse(resBody, { status: upstream.status, headers: resHeaders });
}

export const GET = handleProxy;
export const POST = handleProxy;
export const PATCH = handleProxy;
export const PUT = handleProxy;
export const DELETE = handleProxy;
export const HEAD = handleProxy;
