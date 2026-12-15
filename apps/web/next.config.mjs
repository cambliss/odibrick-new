/** @type {import('next').NextConfig} */
const API_INTERNAL_URL = process.env.API_INTERNAL_URL ?? 'http://127.0.0.1:4000';

// Validate APP_ACCESS_MODE / APP_ACCESS_MODE_REQUIRED / EXPECTED_APP_ACCESS_MODE
// using the exact same fail-closed contract as `apps/web/lib/access-mode.ts` so build-time
// and server-boot configuration cannot silently drift to FULL mode.
function resolveBuildAccessMode() {
  const VALID = ['FULL', 'PARTNER_ONBOARDING', 'PARTNER_OPS'];
  const raw = (process.env.APP_ACCESS_MODE ?? process.env.NEXT_PUBLIC_APP_ACCESS_MODE ?? '').trim();
  const mustSpecify =
    process.env.APP_ACCESS_MODE_REQUIRED === 'true' || process.env.APP_ACCESS_MODE_REQUIRED === '1';
  const expectedRaw = (process.env.EXPECTED_APP_ACCESS_MODE ?? '').trim();

  let expected = null;
  if (expectedRaw) {
    const up = expectedRaw.toUpperCase();
    if (!VALID.includes(up)) {
      throw new Error(`Invalid EXPECTED_APP_ACCESS_MODE "${expectedRaw}". Allowed values: ${VALID.join(', ')}.`);
    }
    expected = up;
  }

  if (!raw) {
    if (mustSpecify || expected) {
      throw new Error(`Invalid configuration: APP_ACCESS_MODE must be explicitly set (${VALID.join(' | ')}).`);
    }
    return 'FULL';
  }

  const normalized = raw.toUpperCase();
  if (!VALID.includes(normalized)) {
    throw new Error(`Invalid APP_ACCESS_MODE "${raw}". Allowed values: ${VALID.join(', ')}.`);
  }
  if (expected && normalized !== expected) {
    throw new Error(
      `Deployment mode mismatch: APP_ACCESS_MODE="${normalized}" does not match EXPECTED_APP_ACCESS_MODE="${expected}".`,
    );
  }
  return normalized;
}

const ACCESS_MODE = resolveBuildAccessMode();
const PARTNER_PORTAL = ACCESS_MODE === 'PARTNER_ONBOARDING' || ACCESS_MODE === 'PARTNER_OPS';

const nextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  compress: true,
  images: PARTNER_PORTAL
    ? {
        unoptimized: true,
        formats: ['image/avif', 'image/webp'],
        remotePatterns: [],
      }
    : {
        formats: ['image/avif', 'image/webp'],
        remotePatterns: [{ protocol: 'https', hostname: '**' }],
      },
  async rewrites() {
    // All /api/* traffic is handled by the runtime App Router proxy (`app/api/[...path]/route.ts`),
    // which reads runtime API_INTERNAL_URL, preserves FULL-mode webhook headers, and enforces
    // strict path canonicalization, allowlist, and pre-mutation mode checks in PARTNER_ONBOARDING mode.
    return [];
  },
  async headers() {
    const privacy = PARTNER_PORTAL
      ? [
          {
            // Everything except immutable build assets.
            source: '/((?!_next/static).*)',
            headers: [
              { key: 'Cache-Control', value: 'private, no-store' },
              { key: 'CDN-Cache-Control', value: 'no-store' },
              { key: 'Netlify-CDN-Cache-Control', value: 'no-store' },
              { key: 'X-Robots-Tag', value: 'noindex, nofollow' },
            ],
          },
        ]
      : [];
    const baseCsp =
      "default-src 'self'; script-src 'self' 'unsafe-inline' 'unsafe-eval'; frame-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com data:; img-src 'self' data: blob: https:; connect-src 'self' http://localhost:* ws://localhost:* https:; frame-ancestors 'none'; base-uri 'self'; form-action 'self';";
    const onboardingCsp =
      "default-src 'self'; script-src 'self' 'unsafe-inline' 'unsafe-eval' https://www.google.com/recaptcha/ https://www.gstatic.com/recaptcha/ https://apis.google.com; frame-src 'self' https://www.google.com/recaptcha/ https://recaptcha.google.com/recaptcha/ https://*.firebaseapp.com; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com data:; img-src 'self' data: blob: https:; connect-src 'self' http://localhost:* ws://localhost:* https:; frame-ancestors 'none'; base-uri 'self'; form-action 'self';";
    const onboardingCspRules =
      ACCESS_MODE === 'PARTNER_OPS'
        ? []
        : [
            {
              source: '/',
              headers: [{ key: 'Content-Security-Policy', value: onboardingCsp }],
            },
            {
              source: '/agent',
              headers: [{ key: 'Content-Security-Policy', value: onboardingCsp }],
            },
            {
              source: '/builder',
              headers: [{ key: 'Content-Security-Policy', value: onboardingCsp }],
            },
            {
              source: '/agent/apply',
              headers: [{ key: 'Content-Security-Policy', value: onboardingCsp }],
            },
            {
              source: '/builder/apply',
              headers: [{ key: 'Content-Security-Policy', value: onboardingCsp }],
            },
          ];
    return [
      ...privacy,
      {
        source: '/:path*',
        headers: [
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'X-Frame-Options', value: 'DENY' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
          { key: 'Permissions-Policy', value: 'camera=(self), microphone=(self), geolocation=(self)' },
          {
            key: 'Content-Security-Policy',
            value: baseCsp,
          },
        ],
      },
      ...onboardingCspRules,
    ];
  },
};

export default nextConfig;
