#!/usr/bin/env node
/**
 * Reproducible local Phase 8F.3B security hardening integration test suite.
 *
 * Requires an isolated disposable MySQL environment and synthetic accounts.
 * Never hardcodes credentials, tokens, or secrets; reads paths from env:
 *   PHASE8_ENV_FILE   (default: .env.phase8-test.local)
 *   PHASE8_CREDS_FILE (path to local synthetic JSON credentials outside Git)
 */
import fs from 'fs';
import path from 'path';
import { spawn } from 'child_process';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');

function loadEnvFile(p) {
  const env = {};
  for (const line of fs.readFileSync(p, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m) env[m[1]] = m[2];
  }
  return env;
}

function getSetCookies(res) {
  return typeof res.headers.getSetCookie === 'function'
    ? res.headers.getSetCookie()
    : (res.headers.get('set-cookie') ? [res.headers.get('set-cookie')] : []);
}

function parseJar(res) {
  const jar = {};
  for (const item of getSetCookies(res)) {
    const first = item.split(';')[0];
    const eq = first.indexOf('=');
    if (eq > 0) jar[first.slice(0, eq).trim()] = first.slice(eq + 1).trim();
  }
  return jar;
}

function cookieHeader(jar) {
  return Object.entries(jar).filter(([, v]) => v).map(([k, v]) => `${k}=${v}`).join('; ');
}

function assert(cond, msg) {
  if (!cond) throw new Error(`ASSERTION FAILED: ${msg}`);
}

async function waitHealth(base) {
  for (let i = 0; i < 40; i++) {
    try {
      const r = await fetch(`${base}/health`);
      if (r.status === 200) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 400));
  }
  throw new Error(`API at ${base} did not become healthy`);
}

async function apiReq(base, route, { method = 'GET', body, headers = {}, jar = null } = {}) {
  const h = {
    ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
    ...(jar ? { cookie: cookieHeader(jar) } : {}),
    ...headers,
  };
  const res = await fetch(`${base}${route}`, {
    method,
    headers: h,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch {}
  return { status: res.status, json, headers: res.headers, setCookies: getSetCookies(res), cookies: parseJar(res) };
}

async function main() {
  const envFile = process.env.PHASE8_ENV_FILE || path.join(repoRoot, '.env.phase8-test.local');
  const credsFile = process.env.PHASE8_CREDS_FILE;
  if (!credsFile || !fs.existsSync(credsFile)) {
    throw new Error('Set PHASE8_CREDS_FILE to a local synthetic credentials JSON file outside Git.');
  }

  const testEnv = loadEnvFile(envFile);
  const creds = JSON.parse(fs.readFileSync(credsFile, 'utf8'));
  const ORIGIN = 'http://localhost:3101';
  const mainBase = 'http://127.0.0.1:4101/api';
  const throttleBase = 'http://127.0.0.1:4103/api';

  // Start primary test API (high login throttle so functional tests don't self-throttle)
  const mainProc = spawn(process.execPath, ['apps/api/dist/main.js'], {
    cwd: repoRoot,
    env: {
      ...process.env,
      ...testEnv,
      API_HOST: '127.0.0.1',
      API_PORT: '4101',
      TRUST_PROXY: '0',
      AUTH_THROTTLE_LIMIT: '60',
      APP_ACCESS_MODE: 'PARTNER_ONBOARDING',
      APP_ACCESS_MODE_REQUIRED: 'true',
    },
    stdio: 'ignore',
  });

  // Start dedicated throttle-verification API (strict login limit = 5/min, TRUST_PROXY=0)
  const throttleProc = spawn(process.execPath, ['apps/api/dist/main.js'], {
    cwd: repoRoot,
    env: {
      ...process.env,
      ...testEnv,
      API_HOST: '127.0.0.1',
      API_PORT: '4103',
      TRUST_PROXY: '0',
      AUTH_THROTTLE_LIMIT: '5',
      APP_ACCESS_MODE: 'PARTNER_ONBOARDING',
      APP_ACCESS_MODE_REQUIRED: 'true',
    },
    stdio: 'ignore',
  });

  try {
    await Promise.all([waitHealth(mainBase), waitHealth(throttleBase)]);

    // ================= 1. SEC-8F2-04: LOGOUT & COOKIE CLEARING =================
    const login1 = await apiReq(mainBase, '/auth/login', {
      method: 'POST',
      headers: { origin: ORIGIN, 'sec-fetch-site': 'same-origin' },
      body: { email: creds.agent.email, password: creds.agent.password },
    });
    assert(login1.status === 200, `Login 1 failed: ${login1.status}`);
    const jar1 = login1.cookies;
    assert((await apiReq(mainBase, '/auth/me', { jar: jar1 })).status === 200, 'Session 1 /me should be 200');

    const logout1 = await apiReq(mainBase, '/auth/logout', {
      method: 'POST',
      headers: { origin: ORIGIN, 'sec-fetch-site': 'same-origin' },
      jar: jar1,
    });
    assert(logout1.status === 204, `Logout 1 should be 204, got ${logout1.status}`);
    const joinedSetCookies = logout1.setCookies.join('\n');
    assert(
      /odb_at=;.*Path=\/.*HttpOnly.*SameSite=Lax/i.test(joinedSetCookies) &&
      /odb_rt=;.*Path=\/.*HttpOnly.*SameSite=Lax/i.test(joinedSetCookies),
      `Logout cookie clearing flags missing/mismatched: ${joinedSetCookies}`,
    );

    // Previous access token AND refresh token MUST both be rejected immediately
    assert((await apiReq(mainBase, '/auth/me', { jar: jar1 })).status === 401, 'Old access token survived logout!');
    assert(
      (await apiReq(mainBase, '/auth/refresh', { method: 'POST', headers: { origin: ORIGIN }, jar: jar1 })).status === 401,
      'Old refresh token survived logout!',
    );

    // Repeated logout is idempotent (204)
    assert(
      (await apiReq(mainBase, '/auth/logout', { method: 'POST', headers: { origin: ORIGIN }, jar: jar1 })).status === 204,
      'Repeated logout should be 204',
    );

    // Fresh login succeeds AND stale jar1 logout MUST NOT invalidate fresh session jar2
    const login2 = await apiReq(mainBase, '/auth/login', {
      method: 'POST',
      headers: { origin: ORIGIN, 'sec-fetch-site': 'same-origin' },
      body: { email: creds.agent.email, password: creds.agent.password },
    });
    assert(login2.status === 200, `Fresh login after logout failed: ${login2.status}`);
    const jar2 = login2.cookies;

    await apiReq(mainBase, '/auth/logout', { method: 'POST', headers: { origin: ORIGIN }, jar: jar1 });
    assert((await apiReq(mainBase, '/auth/me', { jar: jar2 })).status === 200, 'Stale token logout invalidated newer valid session!');

    // Concurrent logout + refresh: neither original nor rotated token may remain valid
    const [raceLogout, raceRefresh] = await Promise.all([
      apiReq(mainBase, '/auth/logout', { method: 'POST', headers: { origin: ORIGIN }, jar: jar2 }),
      apiReq(mainBase, '/auth/refresh', { method: 'POST', headers: { origin: ORIGIN }, jar: jar2 }),
    ]);
    assert(raceLogout.status === 204, `Concurrent logout failed: ${raceLogout.status}`);
    assert((await apiReq(mainBase, '/auth/me', { jar: jar2 })).status === 401, 'Original session survived concurrent logout+refresh!');
    if (raceRefresh.status === 200) {
      assert(
        (await apiReq(mainBase, '/auth/me', { jar: raceRefresh.cookies })).status === 401,
        'Concurrently rotated token survived logout!',
      );
    }
    console.log('1. SEC-8F2-04 (logout invalidates access+refresh, cookie flags, idempotent, stale-safe, concurrent logout+refresh): PASS');

    // ================= 2. SEC-8F2-05: FAIL-CLOSED CSRF =================
    const login3 = await apiReq(mainBase, '/auth/login', {
      method: 'POST',
      headers: { origin: ORIGIN, 'sec-fetch-site': 'same-origin' },
      body: { email: creds.agent.email, password: creds.agent.password },
    });
    assert(login3.status === 200, 'Login 3 failed');
    let jar3 = login3.cookies;

    // Valid same-origin refresh succeeds
    const refOk = await apiReq(mainBase, '/auth/refresh', {
      method: 'POST',
      headers: { origin: ORIGIN, 'sec-fetch-site': 'same-origin' },
      jar: jar3,
    });
    assert(refOk.status === 200, `Same-origin refresh failed: ${refOk.status}`);
    jar3 = { ...jar3, ...refOk.cookies };

    // Negative CSRF cases (all MUST return 403)
    const csrfCases = [
      ['Cross-origin login', '/auth/login', { origin: 'https://evil.example' }, { email: creds.agent.email, password: creds.agent.password }, null],
      ['Origin: null login', '/auth/login', { origin: 'null' }, { email: creds.agent.email, password: creds.agent.password }, null],
      ['Sec-Fetch-Site: cross-site login', '/auth/login', { origin: ORIGIN, 'sec-fetch-site': 'cross-site' }, { email: creds.agent.email, password: creds.agent.password }, null],
      ['Sec-Fetch-Site: same-site login', '/auth/login', { origin: ORIGIN, 'sec-fetch-site': 'same-site' }, { email: creds.agent.email, password: creds.agent.password }, null],
      ['Cross-site logout', '/auth/logout', { origin: 'https://evil.example' }, undefined, jar3],
      ['Cookie mutation missing Origin/Referer + spoofed X-Forwarded-Host', '/properties', { 'x-forwarded-host': 'localhost:3101' }, { title: 'CSRF Test', listingType: 'RENT', propertyType: 'APARTMENT' }, jar3],
      ['Cookie mutation untrusted Referer', '/properties', { referer: 'https://evil.example/form' }, { title: 'CSRF Test', listingType: 'RENT', propertyType: 'APARTMENT' }, jar3],
      ['Cookie mutation Origin: null', '/properties', { origin: 'null' }, { title: 'CSRF Test', listingType: 'RENT', propertyType: 'APARTMENT' }, jar3],
    ];
    for (const [label, route, headers, body, jar] of csrfCases) {
      const r = await apiReq(mainBase, route, { method: 'POST', headers, body, jar });
      assert(r.status === 403, `CSRF case "${label}" expected 403, got ${r.status}`);
    }
    console.log('2. SEC-8F2-05 (8/8 CSRF attack vectors blocked 403; same-origin login/refresh pass): PASS');

    // ================= 3. SEC-8F2-07: RATE LIMITING & XFF SPOOFING =================
    const statuses = [];
    for (let i = 1; i <= 7; i++) {
      const r = await apiReq(throttleBase, '/auth/login', {
        method: 'POST',
        headers: {
          origin: ORIGIN,
          'sec-fetch-site': 'same-origin',
          'x-forwarded-for': `203.0.113.${i}`, // spoofed IP per request
        },
        body: { email: 'nonexistent@phase8.test', password: 'WrongPassword!1' },
      });
      statuses.push(r.status);
    }
    assert(statuses.slice(0, 5).every((s) => s === 401), `First 5 attempts should be 401, got ${statuses}`);
    assert(statuses[5] === 429 && statuses[6] === 429, `6th & 7th attempts MUST be 429 despite spoofed XFF, got ${statuses}`);
    console.log('3. SEC-8F2-07 (ThrottlerGuard first, 429 after limit=5 despite spoofed X-Forwarded-For): PASS');

    // ================= 4. PHASE 8F.3A PRESERVATION SPOT CHECK =================
    const projBlocked = await apiReq(mainBase, '/properties', {
      method: 'POST',
      headers: { origin: ORIGIN, 'sec-fetch-site': 'same-origin' },
      body: { title: 'Proj Blocked Check', listingType: 'RENT', propertyType: 'APARTMENT', city: 'Bengaluru', state: 'Karnataka', projectId: 1 },
      jar: jar3,
    });
    assert(projBlocked.status === 400, `SEC-8F2-02 regression: expected 400, got ${projBlocked.status}`);
    console.log('4. Phase 8F.3A preservation check (projectId=400): PASS');

    console.log('\nALL LIVE PHASE 8F.3B SECURITY HARDENING TESTS PASSED!');
  } finally {
    mainProc.kill('SIGTERM');
    throttleProc.kill('SIGTERM');
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
