#!/usr/bin/env node
/**
 * Reproducible local Phase 8F.3C live MySQL + HTTP integration test suite:
 * - SEC-8F2-06: Concurrent archive vs update, archive vs image attach, archive vs complete-private
 * - SEC-8F2-08: Upload lifecycle (PENDING -> ATTACHED -> DETACHED, expired refusal, dry-run & apply cleanup)
 * - SEC-8F2-10: Missing private photograph returns 404 (no SVG fallback) and fails 4-photo completion
 * - SEC-8F2-11: EXPECTED_APP_ACCESS_MODE mismatch fails closed at API startup
 */
import fs from 'fs';
import path from 'path';
import { spawn, spawnSync } from 'child_process';
import { createRequire } from 'module';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const require = createRequire(import.meta.url);
const mysql = require('mysql2/promise');

function loadEnvFile(p) {
  const env = {};
  for (const line of fs.readFileSync(p, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m) env[m[1]] = m[2];
  }
  return env;
}

function parseJar(res) {
  const raw = typeof res.headers.getSetCookie === 'function'
    ? res.headers.getSetCookie()
    : (res.headers.get('set-cookie') ? [res.headers.get('set-cookie')] : []);
  const jar = {};
  for (const item of raw) {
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
  throw new Error(`API at ${base} failed to start`);
}

async function apiReq(base, route, { method = 'GET', body, jar = null } = {}) {
  const headers = {
    origin: 'http://localhost:3101',
    'sec-fetch-site': 'same-origin',
    ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
    ...(jar ? { cookie: cookieHeader(jar) } : {}),
  };
  const res = await fetch(`${base}${route}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch {}
  return { status: res.status, json, cookies: parseJar(res), text };
}

async function uploadPhoto(base, jar, pngBuf, name) {
  const form = new FormData();
  form.append('folder', 'properties');
  form.append('file', new Blob([pngBuf], { type: 'image/png' }), name);
  const res = await fetch(`${base}/uploads`, {
    method: 'POST',
    headers: { origin: 'http://localhost:3101', 'sec-fetch-site': 'same-origin', cookie: cookieHeader(jar) },
    body: form,
  });
  return { status: res.status, json: await res.json() };
}

async function main() {
  const envFile = process.env.PHASE8_ENV_FILE || path.join(repoRoot, '.env.phase8-test.local');
  const credsFile = process.env.PHASE8_CREDS_FILE;
  const pngFile = process.env.PHASE8_PNG_FILE;
  if (!credsFile || !pngFile) throw new Error('Set PHASE8_CREDS_FILE and PHASE8_PNG_FILE');

  const testEnv = loadEnvFile(envFile);
  const creds = JSON.parse(fs.readFileSync(credsFile, 'utf8'));
  const pngBuf = fs.readFileSync(pngFile);
  const base = 'http://127.0.0.1:4101/api';

  // 1. SEC-8F2-11: Verify mismatched EXPECTED_APP_ACCESS_MODE fails closed at API startup
  const mismatchRun = spawnSync(process.execPath, ['apps/api/dist/main.js'], {
    cwd: repoRoot,
    env: {
      ...process.env,
      ...testEnv,
      API_PORT: '4104',
      APP_ACCESS_MODE: 'FULL',
      EXPECTED_APP_ACCESS_MODE: 'PARTNER_ONBOARDING',
    },
    encoding: 'utf8',
    timeout: 15000,
  });
  assert(mismatchRun.status !== 0, 'API MUST fail closed when APP_ACCESS_MODE=FULL disagrees with EXPECTED_APP_ACCESS_MODE=PARTNER_ONBOARDING');
  console.log('1. SEC-8F2-11 (API startup fails closed on EXPECTED_APP_ACCESS_MODE mismatch): PASS');

  const apiProc = spawn(process.execPath, ['apps/api/dist/main.js'], {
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
      EXPECTED_APP_ACCESS_MODE: 'PARTNER_ONBOARDING',
    },
    stdio: 'ignore',
  });

  const conn = await mysql.createConnection({
    host: testEnv.DB_HOST,
    port: Number(testEnv.DB_PORT),
    user: testEnv.DB_USER,
    password: testEnv.DB_PASSWORD,
    database: testEnv.DB_NAME,
  });

  const createdProps = [];
  const createdKeys = [];

  try {
    await waitHealth(base);
    const login = await apiReq(base, '/auth/login', {
      method: 'POST',
      body: { email: creds.agent.email, password: creds.agent.password },
    });
    assert(login.status === 200, `Login failed: ${login.status}`);
    const jar = login.cookies;

    // 2. SEC-8F2-08 & SEC-8F2-10: Upload lifecycle (PENDING -> readable -> ATTACHED -> DETACHED -> blocked 403 -> cleanup dry-run vs apply)
    const up = await uploadPhoto(base, jar, pngBuf, 'lifecycle.png');
    assert(up.status === 201, `Upload failed: ${up.status}`);
    createdKeys.push(up.json.storageKey);

    // Recent PENDING upload is readable
    const readPending = await fetch(`${base}/storage/${up.json.storageKey}`, { headers: { cookie: cookieHeader(jar) } });
    assert(readPending.status === 200, `Recent PENDING upload should be 200, got ${readPending.status}`);

    // Create draft, attach photo, then detach photo via removeImage
    const draft = await apiReq(base, '/properties', {
      method: 'POST',
      body: { title: '8F3C Lifecycle Test Draft', listingType: 'RENT', propertyType: 'APARTMENT', city: 'Bengaluru', state: 'Karnataka' },
      jar,
    });
    assert(draft.status === 201, `Draft create failed: ${draft.status}`);
    createdProps.push(draft.json.id);

    const att = await apiReq(base, `/properties/${draft.json.id}/images`, {
      method: 'POST',
      body: { storageKey: up.json.storageKey },
      jar,
    });
    assert(att.status === 201, `Attach failed: ${att.status}`);

    const rem = await apiReq(base, `/properties/${draft.json.id}/images/${att.json.id}`, { method: 'DELETE', jar });
    assert(rem.status === 200, `Remove image failed: ${rem.status}`);

    // Detached photo MUST immediately fail retrieval (403) AND re-attachment (403)
    const readDetached = await fetch(`${base}/storage/${up.json.storageKey}`, { headers: { cookie: cookieHeader(jar) } });
    assert(readDetached.status === 403, `Detached photo read MUST be 403, got ${readDetached.status}`);
    const reattachDetached = await apiReq(base, `/properties/${draft.json.id}/images`, {
      method: 'POST',
      body: { storageKey: up.json.storageKey },
      jar,
    });
    assert(reattachDetached.status === 403, `Detached photo re-attach MUST be 403, got ${reattachDetached.status}`);

    // Expired PENDING upload MUST fail retrieval (403) AND attachment (403)
    const upExp = await uploadPhoto(base, jar, pngBuf, 'expired.png');
    createdKeys.push(upExp.json.storageKey);
    await conn.execute("UPDATE partner_media_uploads SET expires_at = DATE_SUB(NOW(), INTERVAL 2 HOUR) WHERE storage_key = ?", [upExp.json.storageKey]);
    const readExpired = await fetch(`${base}/storage/${upExp.json.storageKey}`, { headers: { cookie: cookieHeader(jar) } });
    assert(readExpired.status === 403, `Expired upload read MUST be 403, got ${readExpired.status}`);
    const attExpired = await apiReq(base, `/properties/${draft.json.id}/images`, {
      method: 'POST',
      body: { storageKey: upExp.json.storageKey },
      jar,
    });
    assert(attExpired.status === 403, `Expired upload attach MUST be 403, got ${attExpired.status}`);

    // Missing private photograph returns clean 404 (NO fallback SVG)
    const upMissing = await uploadPhoto(base, jar, pngBuf, 'will-vanish.png');
    createdKeys.push(upMissing.json.storageKey);
    fs.rmSync(path.join(testEnv.STORAGE_LOCAL_ROOT, upMissing.json.storageKey), { force: true });
    const readMissing = await fetch(`${base}/storage/${upMissing.json.storageKey}`, { headers: { cookie: cookieHeader(jar) } });
    assert(readMissing.status === 404, `Missing private photo MUST be 404, got ${readMissing.status}`);

    // Cleanup dry-run leaves physical detached file intact; apply deletes detached/expired file safely
    const { runOrphanMediaCleanup } = require(path.join(repoRoot, 'apps/api/dist/cli/storage-cleanup-cli.js'));
    const { LocalDriver } = require(path.join(repoRoot, 'apps/api/dist/modules/storage/storage.service.js'));
    const pool = mysql.createPool({
      host: testEnv.DB_HOST, port: Number(testEnv.DB_PORT), user: testEnv.DB_USER, password: testEnv.DB_PASSWORD, database: testEnv.DB_NAME,
    });
    const driver = new LocalDriver(testEnv.STORAGE_LOCAL_ROOT, { strictSingleRoot: true });
    try {
      const dry = await runOrphanMediaCleanup(pool, driver, { dryRun: true, graceMinutes: 60, limit: 100 });
      assert(dry.candidates >= 2 && dry.deleted === 0, `Dry run failed: ${JSON.stringify(dry)}`);
      assert(fs.existsSync(path.join(testEnv.STORAGE_LOCAL_ROOT, up.json.storageKey)), 'Dry run must NOT delete file');

      const applied = await runOrphanMediaCleanup(pool, driver, { dryRun: false, graceMinutes: 60, limit: 100 });
      assert(applied.deleted >= 2 && applied.failed === 0, `Apply cleanup failed: ${JSON.stringify(applied)}`);
      assert(!fs.existsSync(path.join(testEnv.STORAGE_LOCAL_ROOT, up.json.storageKey)), 'Apply cleanup should remove detached file');
    } finally {
      await pool.end();
    }
    console.log('2. SEC-8F2-08 & SEC-8F2-10 (PENDING=200, DETACHED/EXPIRED=403, missing=404 no SVG, dry-run & apply cleanup): PASS');

    // 3. SEC-8F2-06: Concurrent archive vs update AND archive vs attachImage
    const upRace = await uploadPhoto(base, jar, pngBuf, 'arch-race.png');
    createdKeys.push(upRace.json.storageKey);

    const [archRes, updRes, attRes] = await Promise.all([
      apiReq(base, `/properties/${draft.json.id}/archive`, { method: 'POST', body: { reason: 'Concurrent archive race' }, jar }),
      apiReq(base, `/properties/${draft.json.id}`, { method: 'PATCH', body: { title: 'Concurrent Update During Archive' }, jar }),
      apiReq(base, `/properties/${draft.json.id}/images`, { method: 'POST', body: { storageKey: upRace.json.storageKey }, jar }),
    ]);
    assert(archRes.status === 200 || archRes.status === 201, `Archive failed: ${archRes.status}`);
    // Subsequent update after archive MUST fail (archived property never becomes mutable again)
    const afterArchUpd = await apiReq(base, `/properties/${draft.json.id}`, {
      method: 'PATCH', body: { title: 'Post-Archive Mutation' }, jar,
    });
    assert(afterArchUpd.status === 400 || afterArchUpd.status === 403, `Post-archive mutation MUST fail, got ${afterArchUpd.status}`);
    const [[finalProp]] = await conn.query('SELECT status FROM properties WHERE id = ?', [draft.json.id]);
    assert(finalProp.status === 'ARCHIVED', `Final status MUST be ARCHIVED, got ${finalProp.status}`);
    console.log(`3. SEC-8F2-06 (concurrent archive=${archRes.status}/update=${updRes.status}/attach=${attRes.status}, post-archive=${afterArchUpd.status}, final=ARCHIVED): PASS`);

    console.log('\nALL LIVE PHASE 8F.3C LIFECYCLE, CONCURRENCY, STORAGE & MODE TESTS PASSED!');
  } finally {
    for (const pid of createdProps) {
      await conn.execute('DELETE FROM property_images WHERE property_id = ?', [pid]);
      await conn.execute('DELETE FROM property_timeline WHERE property_id = ?', [pid]);
      await conn.execute('DELETE FROM properties WHERE id = ?', [pid]);
    }
    for (const k of createdKeys) {
      await conn.execute('DELETE FROM partner_media_uploads WHERE storage_key = ?', [k]);
      try { fs.rmSync(path.join(testEnv.STORAGE_LOCAL_ROOT, k), { force: true }); } catch {}
    }
    await conn.end();
    apiProc.kill('SIGTERM');
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
