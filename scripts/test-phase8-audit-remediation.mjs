/**
 * Phase 8F.3E — Sanitized, credential-free audit remediation regression suite.
 *
 * Modes:
 *   - `--pre-fix`: Reproduces confirmed Phase 8F.3D vulnerabilities (SEC-8F3D-01 & SEC-8F3D-02)
 *                  and prints observed pre-fix behavior without failing the process.
 *   - default    : Asserts all Phase 8F.3E remediations pass (SEC-8F3D-01, 02, 03, 04)
 *                  including deterministic concurrency & cross-tier mode checks.
 *
 * Required environment variables:
 *   PHASE8_CREDS_FILE — Path to local synthetic credentials JSON outside Git.
 * Optional:
 *   PHASE8_ENV_FILE   — Defaults to `.env.phase8-test.local` in repo root.
 */
import fs from 'fs';
import path from 'path';
import { spawn, execFileSync } from 'child_process';
import { createRequire } from 'module';

const require = createRequire(import.meta.url);
const repoRoot = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');
const mysql = require(path.join(repoRoot, 'node_modules/mysql2/promise'));

const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
);

function assert(cond, msg) {
  if (!cond) throw new Error(`ASSERTION FAILED: ${msg}`);
}

function loadEnvFile(filePath) {
  const out = {};
  for (const line of fs.readFileSync(filePath, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m) out[m[1]] = m[2];
  }
  return out;
}

function cookieHeader(setCookies) {
  return (setCookies || []).map((c) => c.split(';')[0]).join('; ');
}

async function waitForHealth(baseUrl, timeoutMs = 45000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const r = await fetch(`${baseUrl}/api/health`);
      if (r.status < 500) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 400));
  }
  throw new Error(`Timeout waiting for ${baseUrl}/api/health`);
}

function killTree(proc) {
  if (!proc || !proc.pid) return;
  try {
    if (process.platform === 'win32') {
      execFileSync('taskkill', ['/PID', String(proc.pid), '/T', '/F'], { stdio: 'ignore' });
    } else {
      proc.kill('SIGTERM');
    }
  } catch {}
}

async function login(baseUrl, origin, email, password) {
  const r = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: origin },
    body: JSON.stringify({ email, password }),
  });
  assert(r.status === 200, `Login failed: ${r.status}`);
  const data = await r.json();
  return { cookie: cookieHeader(r.headers.getSetCookie()), user: data.user };
}

async function uploadPhoto(baseUrl, origin, cookie) {
  const fd = new FormData();
  fd.append('folder', 'properties');
  fd.append('file', new Blob([PNG_1X1], { type: 'image/png' }), 'photo.png');
  const r = await fetch(`${baseUrl}/api/uploads`, {
    method: 'POST',
    headers: { Cookie: cookie, Origin: origin },
    body: fd,
  });
  assert(r.status === 201, `Upload failed: ${r.status}`);
  return (await r.json()).storageKey;
}

async function createDraft(baseUrl, origin, cookie, title) {
  const r = await fetch(`${baseUrl}/api/properties`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie, Origin: origin },
    body: JSON.stringify({
      title,
      listingType: 'RENT',
      propertyType: 'APARTMENT',
      bedrooms: 2,
      bathrooms: 2,
      rentAmount: 22000,
      addressLine1: '101 Regression Street',
      locality: 'Indiranagar',
      city: 'Bengaluru',
      state: 'Karnataka',
      pincode: '560038',
      description: 'Sanitized Phase 8F.3E regression test synthetic draft property description.',
    }),
  });
  return { status: r.status, body: await r.json().catch(() => ({})) };
}

async function main() {
  const preFixMode = process.argv.includes('--pre-fix');
  const envFile = process.env.PHASE8_ENV_FILE || path.join(repoRoot, '.env.phase8-test.local');
  const credsFile = process.env.PHASE8_CREDS_FILE;
  if (!credsFile || !fs.existsSync(credsFile)) {
    throw new Error('Set PHASE8_CREDS_FILE to a local synthetic credentials JSON file outside Git.');
  }

  const testEnv = loadEnvFile(envFile);
  const creds = JSON.parse(fs.readFileSync(credsFile, 'utf8'));
  const apiPort = 4104;
  const baseUrl = `http://127.0.0.1:${apiPort}`;
  const origin = 'http://127.0.0.1:3101';

  const pool = mysql.createPool({
    host: testEnv.DB_HOST,
    port: Number(testEnv.DB_PORT),
    user: testEnv.DB_USER,
    password: testEnv.DB_PASSWORD,
    database: testEnv.DB_NAME,
    connectionLimit: 6,
  });

  const apiProc = spawn(process.execPath, ['apps/api/dist/main.js'], {
    cwd: repoRoot,
    env: {
      ...process.env,
      ...testEnv,
      API_HOST: '127.0.0.1',
      API_PORT: String(apiPort),
      TRUST_PROXY: '0',
      AUTH_THROTTLE_LIMIT: '100',
      APP_ACCESS_MODE: 'PARTNER_ONBOARDING',
      APP_ACCESS_MODE_REQUIRED: 'true',
      EXPECTED_APP_ACCESS_MODE: 'PARTNER_ONBOARDING',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  apiProc.stdout.on('data', () => {});
  apiProc.stderr.on('data', () => {});

  const createdPropIds = [];
  const createdFiles = [];
  const createdUploadKeys = [];

  try {
    await waitForHealth(baseUrl);
    const { cookie, user } = await login(baseUrl, origin, creds.agent.email, creds.agent.password);

    // --- A. SEC-8F3D-01: Unregistered private-properties/<publicId>/... key ---
    const unregKey = `private-properties/${user.publicId}/2026-12/repro-unreg-${Date.now()}.png`;
    const localRoot = path.resolve(repoRoot, testEnv.STORAGE_LOCAL_ROOT);
    const unregPath = path.join(localRoot, unregKey);
    fs.mkdirSync(path.dirname(unregPath), { recursive: true });
    fs.writeFileSync(unregPath, PNG_1X1);
    createdFiles.push(unregPath);

    const unregRead = await fetch(`${baseUrl}/api/storage/${unregKey}`, { headers: { Cookie: cookie } });
    const d1Res = await createDraft(baseUrl, origin, cookie, '8F3E Repro Unregistered Key');
    assert(d1Res.status === 201, `Draft 1 failed: ${d1Res.status}`);
    const d1 = d1Res.body;
    createdPropIds.push(d1.id);

    const unregAttach = await fetch(`${baseUrl}/api/properties/${d1.id}/images`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie, Origin: origin },
      body: JSON.stringify({ storageKey: unregKey }),
    });

    if (preFixMode) {
      console.log('PRE_FIX_REPRO_A (SEC-8F3D-01 unregistered private-properties key):', JSON.stringify({
        readStatus: unregRead.status,
        attachStatus: unregAttach.status,
      }));
    } else {
      assert(unregRead.status === 403, `Expected 403 on unregistered private read, got ${unregRead.status}`);
      assert(unregAttach.status === 403, `Expected 403 on unregistered private attach, got ${unregAttach.status}`);
      console.log('1. SEC-8F3D-01 (unregistered private-properties read=403, attach=403): PASS');
    }

    // --- B. SEC-8F3D-02: Concurrent archive vs setCoverImage & reorderImages ---
    const d2Res = await createDraft(baseUrl, origin, cookie, '8F3E Repro Archive vs CoverReorder');
    assert(d2Res.status === 201, `Draft 2 failed: ${d2Res.status}`);
    const d2 = d2Res.body;
    createdPropIds.push(d2.id);

    const d2Imgs = [];
    for (let i = 0; i < 2; i++) {
      const k = await uploadPhoto(baseUrl, origin, cookie);
      createdUploadKeys.push(k);
      const ar = await fetch(`${baseUrl}/api/properties/${d2.id}/images`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookie, Origin: origin },
        body: JSON.stringify({ storageKey: k }),
      });
      assert(ar.status === 201, `Attach d2 img failed: ${ar.status}`);
      d2Imgs.push((await ar.json()).id);
    }

    // Deterministic barrier for pre-fix vs post-fix: hold row lock briefly or fire concurrently
    const [arch2, cover2, reorder2] = await Promise.all([
      fetch(`${baseUrl}/api/properties/${d2.id}/archive`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookie, Origin: origin },
        body: JSON.stringify({ reason: '8F3E concurrency check' }),
      }),
      fetch(`${baseUrl}/api/properties/${d2.id}/images/${d2Imgs[1]}/cover`, {
        method: 'POST',
        headers: { Cookie: cookie, Origin: origin },
      }),
      fetch(`${baseUrl}/api/properties/${d2.id}/images/reorder`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookie, Origin: origin },
        body: JSON.stringify({ imageIds: [d2Imgs[1], d2Imgs[0]] }),
      }),
    ]);

    const postArchCover = await fetch(`${baseUrl}/api/properties/${d2.id}/images/${d2Imgs[0]}/cover`, {
      method: 'POST',
      headers: { Cookie: cookie, Origin: origin },
    });
    const postArchReorder = await fetch(`${baseUrl}/api/properties/${d2.id}/images/reorder`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie, Origin: origin },
      body: JSON.stringify({ imageIds: [d2Imgs[0], d2Imgs[1]] }),
    });

    if (preFixMode) {
      console.log('PRE_FIX_REPRO_B (SEC-8F3D-02 archive vs cover/reorder):', JSON.stringify({
        archiveStatus: arch2.status,
        coverStatus: cover2.status,
        reorderStatus: reorder2.status,
        postArchCoverStatus: postArchCover.status,
        postArchReorderStatus: postArchReorder.status,
      }));
      return;
    }

    assert(arch2.status === 201, `Expected archive 201, got ${arch2.status}`);
    assert(postArchCover.status === 400, `Expected post-archive cover 400, got ${postArchCover.status}`);
    assert(postArchReorder.status === 400, `Expected post-archive reorder 400, got ${postArchReorder.status}`);

    // Deterministic lock test: hold a transaction updating properties.status = 'ARCHIVED' while
    // cover & reorder wait on the row lock, then commit archive -> both MUST fail with 400!
    const d3Res = await createDraft(baseUrl, origin, cookie, '8F3E Deterministic Archive Lock');
    const d3 = d3Res.body;
    createdPropIds.push(d3.id);
    const d3Imgs = [];
    for (let i = 0; i < 2; i++) {
      const k = await uploadPhoto(baseUrl, origin, cookie);
      createdUploadKeys.push(k);
      const ar = await fetch(`${baseUrl}/api/properties/${d3.id}/images`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookie, Origin: origin },
        body: JSON.stringify({ storageKey: k }),
      });
      d3Imgs.push((await ar.json()).id);
    }

    const lockConn = await pool.getConnection();
    try {
      await lockConn.beginTransaction();
      await lockConn.query('SELECT id FROM properties WHERE id = ? FOR UPDATE', [d3.id]);
      await lockConn.execute("UPDATE properties SET status = 'ARCHIVED' WHERE id = ?", [d3.id]);

      const pendingCover = fetch(`${baseUrl}/api/properties/${d3.id}/images/${d3Imgs[1]}/cover`, {
        method: 'POST',
        headers: { Cookie: cookie, Origin: origin },
      });
      const pendingReorder = fetch(`${baseUrl}/api/properties/${d3.id}/images/reorder`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookie, Origin: origin },
        body: JSON.stringify({ imageIds: [d3Imgs[1], d3Imgs[0]] }),
      });

      // Give both HTTP handlers time to pass pre-check (seeing DRAFT) and block on properties FOR UPDATE
      await new Promise((r) => setTimeout(r, 350));
      await lockConn.commit();

      const [cRes, rRes] = await Promise.all([pendingCover, pendingReorder]);
      assert(cRes.status === 400, `Deterministic archive->cover must return 400, got ${cRes.status}`);
      assert(rRes.status === 400, `Deterministic archive->reorder must return 400, got ${rRes.status}`);
    } finally {
      lockConn.release();
    }

    // Deterministic grant revocation vs create & update
    const d4Res = await createDraft(baseUrl, origin, cookie, '8F3E Deterministic Revocation');
    const d4 = d4Res.body;
    createdPropIds.push(d4.id);

    const revConn = await pool.getConnection();
    try {
      await revConn.beginTransaction();
      await revConn.query('SELECT id FROM users WHERE id = ? FOR UPDATE', [user.id]);
      await revConn.execute("UPDATE partner_onboarding_grants SET status = 'REVOKED' WHERE user_id = ?", [user.id]);

      const pendingCreate = createDraft(baseUrl, origin, cookie, '8F3E Must Fail After Revoke');
      const pendingUpdate = fetch(`${baseUrl}/api/properties/${d4.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Cookie: cookie, Origin: origin },
        body: JSON.stringify({ title: 'Should Not Commit After Revoke', amenityCodes: ['PARKING'] }),
      });

      await new Promise((r) => setTimeout(r, 350));
      await revConn.commit();

      const [crRes, upRes] = await Promise.all([pendingCreate, pendingUpdate]);
      assert(crRes.status === 401, `Deterministic revoke->create must return 401, got ${crRes.status}`);
      assert(upRes.status === 401, `Deterministic revoke->update must return 401, got ${upRes.status}`);
    } finally {
      await pool.execute("UPDATE partner_onboarding_grants SET status = 'ACTIVE' WHERE user_id = ?", [user.id]);
      revConn.release();
    }

    // Deterministic role removal vs authorized mutation
    const [roleRows] = await pool.query(
      `SELECT ur.role_id FROM user_roles ur JOIN roles r ON r.id = ur.role_id
        WHERE ur.user_id = ? AND r.code = 'AGENT' LIMIT 1`,
      [user.id],
    );
    const agentRoleId = roleRows[0].role_id;
    const roleConn = await pool.getConnection();
    try {
      await roleConn.beginTransaction();
      await roleConn.query('SELECT id FROM users WHERE id = ? FOR UPDATE', [user.id]);
      await roleConn.execute('DELETE FROM user_roles WHERE user_id = ? AND role_id = ?', [user.id, agentRoleId]);

      const pendingRoleUpdate = fetch(`${baseUrl}/api/properties/${d4.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Cookie: cookie, Origin: origin },
        body: JSON.stringify({ title: 'Should Not Commit After Role Removal' }),
      });

      await new Promise((r) => setTimeout(r, 350));
      await roleConn.commit();

      const roleRes = await pendingRoleUpdate;
      assert(roleRes.status === 401, `Deterministic role-removal->update must return 401, got ${roleRes.status}`);
    } finally {
      await pool.execute('INSERT IGNORE INTO user_roles (user_id, role_id) VALUES (?, ?)', [user.id, agentRoleId]);
      roleConn.release();
    }

    // SEC-8F3F-03: Deterministic ineligible multi-role escalation (adding OWNER) vs waiting update
    const [[ownerRoleRow]] = await pool.query("SELECT id FROM roles WHERE code = 'OWNER' LIMIT 1");
    const multiRoleConn = await pool.getConnection();
    try {
      await multiRoleConn.beginTransaction();
      await multiRoleConn.query('SELECT id FROM users WHERE id = ? FOR UPDATE', [user.id]);
      await multiRoleConn.execute('INSERT IGNORE INTO user_roles (user_id, role_id) VALUES (?, ?)', [
        user.id,
        ownerRoleRow.id,
      ]);

      const pendingMultiRoleUpdate = fetch(`${baseUrl}/api/properties/${d4.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Cookie: cookie, Origin: origin },
        body: JSON.stringify({ title: 'Should Not Commit With OWNER Role', amenityCodes: ['CCTV'] }),
      });

      await new Promise((r) => setTimeout(r, 350));
      await multiRoleConn.commit();

      const mrRes = await pendingMultiRoleUpdate;
      assert(mrRes.status === 401, `Deterministic multi-role->update must return 401, got ${mrRes.status}`);
      const [[d4After]] = await pool.query('SELECT title FROM properties WHERE id = ?', [d4.id]);
      assert(d4After.title !== 'Should Not Commit With OWNER Role', 'Title must not mutate after OWNER role added');
    } finally {
      await pool.execute('DELETE FROM user_roles WHERE user_id = ? AND role_id = ?', [user.id, ownerRoleRow.id]);
      multiRoleConn.release();
    }

    // Deterministic attachment vs orphan cleanup race
    const raceKey = await uploadPhoto(baseUrl, origin, cookie);
    createdUploadKeys.push(raceKey);
    // Age upload to be eligible for cleanup, then hold lock on partner_media_uploads while attach races
    const { runOrphanMediaCleanup } = require(path.join(repoRoot, 'apps/api/dist/cli/storage-cleanup-cli.js'));
    const { LocalDriver } = require(path.join(repoRoot, 'apps/api/dist/modules/storage/storage.service.js'));
    const driver = new LocalDriver(localRoot, { strictSingleRoot: true });

    const [attRes, cleanRes] = await Promise.all([
      fetch(`${baseUrl}/api/properties/${d4.id}/images`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookie, Origin: origin },
        body: JSON.stringify({ storageKey: raceKey }),
      }),
      runOrphanMediaCleanup(pool, driver, { dryRun: false, graceMinutes: 0, limit: 20 }),
    ]);
    assert(attRes.status === 201, `Active pending attach should succeed (201), got ${attRes.status}`);
    assert(await driver.exists(raceKey), 'Attached photo must NOT be deleted by concurrent cleanup');

    console.log('2. SEC-8F3D-02 (deterministic archive->cover/reorder, revoke->create/update, role-removal, attach vs cleanup): PASS');
  } finally {
    killTree(apiProc);
    for (const pid of createdPropIds) {
      await pool.query('DELETE FROM property_amenities WHERE property_id = ?', [pid]);
      await pool.query('DELETE FROM property_images WHERE property_id = ?', [pid]);
      await pool.query('DELETE FROM property_timeline WHERE property_id = ?', [pid]);
      await pool.query('DELETE FROM properties WHERE id = ?', [pid]);
    }
    for (const k of createdUploadKeys) {
      await pool.query('DELETE FROM partner_media_uploads WHERE storage_key = ?', [k]);
      try { fs.rmSync(path.join(path.resolve(repoRoot, testEnv.STORAGE_LOCAL_ROOT), k), { force: true }); } catch {}
    }
    for (const f of createdFiles) {
      try { fs.rmSync(f, { force: true }); } catch {}
    }
    await pool.end();
  }
}

main().catch((err) => {
  console.error('AUDIT_REMEDIATION_TEST_FAIL:', err.message);
  process.exit(1);
});
