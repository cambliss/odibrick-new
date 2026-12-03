import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import partnerLoginRateLimit, { config } from '../netlify/edge-functions/partner-login-rate-limit.ts';
import { isAllowedPartnerApiRequest, validateAndNormalizeProxySubpath } from './partner-api-proxy.ts';

test('Netlify edge rate-limit rule targets only /api/auth/login and trailing/subpaths with exact Free-plan config', () => {
  assert.deepEqual(config.path, ['/api/auth/login', '/api/auth/login/*']);
  assert.equal(config.rateLimit.windowLimit, 15);
  assert.equal(config.rateLimit.windowSize, 60);
  assert.deepEqual(config.rateLimit.aggregateBy, ['ip', 'domain']);
  assert.equal(config.rateLimit.action, 'rate_limit');

  // Verify unrelated partner routes are NOT matched by the login rate-limit path list
  for (const excluded of ['/api/uploads', '/api/properties', '/api/storage/private-properties/1/a.png', '/api/auth/refresh', '/api/auth/me', '/api/auth/logout']) {
    assert.equal(config.path.includes(excluded), false, `Unexpected match for ${excluded}`);
  }
});

test('partnerLoginRateLimit passes through without consuming body and preserves cookies, 429, Retry-After, and private headers', async () => {
  let nextCalled = 0;
  const upstreamRes = new Response(JSON.stringify({ statusCode: 429, message: 'Too Many Requests' }), {
    status: 429,
    headers: {
      'Content-Type': 'application/json',
      'Retry-After': '60',
      'Cache-Control': 'private, no-store',
      'Set-Cookie': 'odb_at=test; Path=/; HttpOnly; Secure; SameSite=Lax',
    },
  });

  const req = new Request('https://odibrick-partner-staging.netlify.app/api/auth/login', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Origin: 'https://odibrick-partner-staging.netlify.app',
      'X-Forwarded-For': '198.51.100.99',
    },
    body: JSON.stringify({ email: 'partner@odibrick.invalid', password: 'Password123!' }),
  });

  const res = await partnerLoginRateLimit(req, {
    next: async () => {
      nextCalled += 1;
      return upstreamRes;
    },
  });

  assert.equal(nextCalled, 1);
  assert.equal(req.bodyUsed, false, 'Edge function must never consume login POST body');
  assert.equal(res.status, 429);
  assert.equal(res.headers.get('Retry-After'), '60');
  assert.equal(res.headers.get('Cache-Control'), 'private, no-store');
  assert.match(res.headers.get('Set-Cookie') ?? '', /HttpOnly; Secure; SameSite=Lax/);
});

test('Encoded/alternative login paths cannot bypass partner proxy or edge rule, and netlify.toml wires edge_functions cleanly', () => {
  // Encoded traversal / separator variants rejected by proxy canonicalization
  assert.equal(validateAndNormalizeProxySubpath('/api/auth%2flogin', ['auth%2flogin']), null);
  assert.equal(validateAndNormalizeProxySubpath('/api/auth/%2e/login', ['auth', '%2e', 'login']), null);
  assert.equal(validateAndNormalizeProxySubpath('/api/auth/..%2fauth/login', ['auth', '..%2fauth', 'login']), null);

  // Alternative auth routes blocked in PARTNER_ONBOARDING mode
  assert.equal(isAllowedPartnerApiRequest('POST', 'auth/login'), true);
  assert.equal(isAllowedPartnerApiRequest('POST', 'auth/register'), false);
  assert.equal(isAllowedPartnerApiRequest('POST', 'auth/google'), false);
  assert.equal(isAllowedPartnerApiRequest('POST', 'auth/send-otp'), false);

  // Edge function directory contains ONLY executable edge function(s), no test specs
  const efFiles = fs.readdirSync('apps/web/netlify/edge-functions');
  assert.deepEqual(efFiles, ['partner-login-rate-limit.ts']);

  // Edge function source never reads untrusted client IP headers or logs secrets
  const efSrc = fs.readFileSync('apps/web/netlify/edge-functions/partner-login-rate-limit.ts', 'utf8');
  assert.doesNotMatch(efSrc, /x-forwarded-for|x-real-ip|cf-connecting-ip|console\.log/i);

  // Root netlify.toml points strictly to apps/web/netlify/edge-functions without overriding dashboard build settings
  const toml = fs.readFileSync('netlify.toml', 'utf8');
  assert.match(toml, /edge_functions\s*=\s*"apps\/web\/netlify\/edge-functions"/);
  assert.doesNotMatch(toml, /^\s*(command|publish|base)\s*=/m);
});
