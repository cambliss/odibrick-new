import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isAllowedPartnerApiRequest,
  isAllowedPartnerOpsApiRequest,
  isUpstreamPartnerModeVerified,
  mergeVaryHeader,
  shouldForwardFullModeRequestHeader,
  shouldForwardPartnerOpsRequestHeader,
  validateAndNormalizeProxySubpath,
} from './partner-api-proxy.ts';

test('isAllowedPartnerApiRequest allows strictly the partner portal API surface', () => {
  const allowed = [
    ['GET', 'health'],
    ['POST', 'auth/login'],
    ['POST', 'auth/refresh'],
    ['POST', 'auth/logout'],
    ['GET', 'auth/me'],
    ['POST', 'uploads'],
    ['GET', 'storage/private-properties/usr_1/2026-12/a.png'],
    ['GET', 'storage/properties/usr_1/2026-12/a.png'],
    ['GET', 'properties/mine'],
    ['GET', 'properties/mine/42'],
    ['POST', 'properties'],
    ['PATCH', 'properties/42'],
    ['POST', 'properties/42/complete-private'],
    ['POST', 'properties/42/archive'],
    ['GET', 'properties/42/images'],
    ['POST', 'properties/42/images'],
    ['POST', 'properties/42/images/7/cover'],
    ['POST', 'properties/42/images/reorder'],
    ['DELETE', 'properties/42/images/7'],
  ];
  for (const [m, p] of allowed) {
    assert.equal(isAllowedPartnerApiRequest(m, p), true, `Expected ${m} /api/${p} to be allowed`);
  }
});

test('isAllowedPartnerApiRequest rejects FULL-mode marketplace, registration, admin, KYC and document routes', () => {
  const blocked = [
    ['GET', 'properties'],
    ['GET', 'properties/facets'],
    ['GET', 'properties/sitemap'],
    ['GET', 'properties/some-slug'],
    ['POST', 'properties/42/submit'],
    ['POST', 'properties/42/duplicate'],
    ['DELETE', 'properties/42'],
    ['POST', 'auth/register'],
    ['GET', 'auth/google'],
    ['POST', 'auth/otp/send'],
    ['POST', 'auth/password'],
    ['GET', 'admin/users'],
    ['GET', 'documents'],
    ['POST', 'documents'],
    ['GET', 'kyc/status'],
    ['GET', 'storage/vault/usr_1/doc.pdf'],
    ['GET', 'storage/profiles/usr_1/avatar.jpg'],
  ];
  for (const [m, p] of blocked) {
    assert.equal(isAllowedPartnerApiRequest(m, p), false, `Expected ${m} /api/${p} to be blocked`);
  }
});

test('isUpstreamPartnerModeVerified requires explicit PARTNER_ONBOARDING attestation', () => {
  assert.equal(isUpstreamPartnerModeVerified('PARTNER_ONBOARDING'), true);
  assert.equal(isUpstreamPartnerModeVerified('partner_onboarding'), true);
  assert.equal(isUpstreamPartnerModeVerified('FULL'), false);
  assert.equal(isUpstreamPartnerModeVerified(''), false);
  assert.equal(isUpstreamPartnerModeVerified(null), false);
  assert.equal(isUpstreamPartnerModeVerified(undefined), false);
});

test('validateAndNormalizeProxySubpath rejects encoded traversal, decoded slashes, and dot segments', () => {
  assert.equal(
    validateAndNormalizeProxySubpath(
      'http://localhost:3101/api/storage/private-properties/usr_1/2026-12/a.png',
      ['storage', 'private-properties', 'usr_1', '2026-12', 'a.png'],
    ),
    'storage/private-properties/usr_1/2026-12/a.png',
  );
  // Encoded slash traversal (..%2F)
  assert.equal(
    validateAndNormalizeProxySubpath(
      'http://localhost:3101/api/storage/private-properties/x/..%2F..%2F..%2Fadmin%2Fusers',
      ['storage', 'private-properties', 'x', '../../../admin/users'],
    ),
    null,
  );
  // Double-encoded traversal (%252e%252e)
  assert.equal(
    validateAndNormalizeProxySubpath(
      'http://localhost:3101/api/storage/properties/a/b/%252e%252e/admin/users',
      ['storage', 'properties', 'a', 'b', '%2e%2e', 'admin', 'users'],
    ),
    null,
  );
  // Dot segments and backslash
  assert.equal(
    validateAndNormalizeProxySubpath('http://localhost:3101/api/properties/..', ['properties', '..']),
    null,
  );
  assert.equal(
    validateAndNormalizeProxySubpath('http://localhost:3101/api/properties/mine', ['properties', 'a\\b']),
    null,
  );
});

test('shouldForwardFullModeRequestHeader preserves webhook signatures while stripping hop-by-hop and internal headers', () => {
  assert.equal(shouldForwardFullModeRequestHeader('x-razorpay-signature'), true);
  assert.equal(shouldForwardFullModeRequestHeader('x-provider-signature'), true);
  assert.equal(shouldForwardFullModeRequestHeader('x-custom-webhook-token'), true);
  assert.equal(shouldForwardFullModeRequestHeader('content-type'), true);
  assert.equal(shouldForwardFullModeRequestHeader('cookie'), true);

  assert.equal(shouldForwardFullModeRequestHeader('host'), false);
  assert.equal(shouldForwardFullModeRequestHeader('x-forwarded-for'), false);
  assert.equal(shouldForwardFullModeRequestHeader('x-forwarded-host'), false);
  assert.equal(shouldForwardFullModeRequestHeader('x-odibrick-expected-mode'), false);
  assert.equal(shouldForwardFullModeRequestHeader('x-odibrick-access-mode'), false);
  assert.equal(shouldForwardFullModeRequestHeader('connection'), false);
  assert.equal(shouldForwardFullModeRequestHeader('content-length'), false);
});

test('partner-onboarding API endpoints are blocked by default and narrowly allowed only when publicOnboardingEnabled=true', () => {
  const onboardingEndpoints = [
    ['GET', 'partner-onboarding/internal-access/status'],
    ['POST', 'partner-onboarding/internal-access/unlock'],
    ['POST', 'partner-onboarding/internal-access/logout'],
    ['POST', 'partner-onboarding/sessions'],
    ['GET', 'partner-onboarding/sessions/current'],
    ['POST', 'partner-onboarding/sessions/verify-mobile'],
    ['POST', 'partner-onboarding/sessions/email-otp/send'],
    ['POST', 'partner-onboarding/sessions/email-otp/verify'],
    ['POST', 'partner-onboarding/documents'],
    ['DELETE', 'partner-onboarding/documents/01M8Y0TXMZETE44JBE0AQ1AS40'],
    ['POST', 'partner-onboarding/applications/submit'],
  ];
  for (const [m, p] of onboardingEndpoints) {
    assert.equal(isAllowedPartnerApiRequest(m, p, false), false, `Expected ${m} ${p} blocked when flag=false`);
    assert.equal(isAllowedPartnerApiRequest(m, p, true), true, `Expected ${m} ${p} allowed when flag=true`);
  }
  // Wildcard / admin / generic signup / arbitrary paths MUST remain blocked even when enabled
  assert.equal(isAllowedPartnerApiRequest('GET', 'partner-onboarding/applications', true), false);
  assert.equal(isAllowedPartnerApiRequest('POST', 'auth/register', true), false);
  assert.equal(isAllowedPartnerApiRequest('GET', 'admin/users', true), false);
  assert.equal(isAllowedPartnerApiRequest('GET', 'storage/private-kyc-applications/a/b/c.pdf', true), false);
});

test('mergeVaryHeader preserves upstream Vary tokens, de-duplicates case-insensitively, and keeps wildcard', () => {
  assert.equal(mergeVaryHeader(null, ['Cookie']), 'Cookie');
  assert.equal(mergeVaryHeader('Origin', ['Cookie']), 'Origin, Cookie');
  assert.equal(mergeVaryHeader('origin, cookie', ['Cookie']), 'origin, cookie');
  assert.equal(mergeVaryHeader('Accept-Encoding, Origin', ['Cookie']), 'Accept-Encoding, Origin, Cookie');
  assert.equal(mergeVaryHeader('*', ['Cookie']), '*');
});

test('PARTNER_OPS proxy allowlists x-odibrick-ops-csrf while stripping internal/unrelated headers and isolating routes', () => {
  // Header allowlist
  assert.equal(shouldForwardPartnerOpsRequestHeader('x-odibrick-ops-csrf'), true);
  assert.equal(shouldForwardPartnerOpsRequestHeader('X-Odibrick-Ops-Csrf'), true);
  assert.equal(shouldForwardPartnerOpsRequestHeader('origin'), true);
  assert.equal(shouldForwardPartnerOpsRequestHeader('referer'), true);
  assert.equal(shouldForwardPartnerOpsRequestHeader('cookie'), true);
  assert.equal(shouldForwardPartnerOpsRequestHeader('content-type'), true);

  // Must strip internal control, hop-by-hop, forwarding, and webhook/unrelated headers
  assert.equal(shouldForwardPartnerOpsRequestHeader('x-odibrick-expected-mode'), false);
  assert.equal(shouldForwardPartnerOpsRequestHeader('x-odibrick-access-mode'), false);
  assert.equal(shouldForwardPartnerOpsRequestHeader('x-forwarded-for'), false);
  assert.equal(shouldForwardPartnerOpsRequestHeader('host'), false);
  assert.equal(shouldForwardPartnerOpsRequestHeader('x-razorpay-signature'), false);
  assert.equal(shouldForwardPartnerOpsRequestHeader('x-custom-untrusted'), false);

  // Route isolation
  assert.equal(isAllowedPartnerOpsApiRequest('GET', 'health'), true);
  assert.equal(isAllowedPartnerOpsApiRequest('POST', 'ops/auth/login'), true);
  assert.equal(isAllowedPartnerOpsApiRequest('GET', 'ops/partner-applications'), true);
  assert.equal(isAllowedPartnerOpsApiRequest('PATCH', 'ops/partner-applications/42/verification-checks'), true);
  assert.equal(isAllowedPartnerOpsApiRequest('POST', 'ops/scan-worker/jobs/claim'), false);
  assert.equal(isAllowedPartnerOpsApiRequest('POST', 'auth/login'), false);
  assert.equal(isAllowedPartnerOpsApiRequest('GET', 'properties/mine'), false);
  assert.equal(isAllowedPartnerOpsApiRequest('POST', 'partner-onboarding/sessions'), false);
  assert.equal(isAllowedPartnerOpsApiRequest('GET', 'admin/users'), false);
});
