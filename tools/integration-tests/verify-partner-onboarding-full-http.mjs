#!/usr/bin/env node
/**
  * Reproducible Disposable Integration Test:
  * Full Agent & Builder HTTP acceptance against disposable MySQL 8.4, S3-compatible storage,
  * ClamAV daemon, Firebase Auth Emulator, shared NestJS API (PARTNER_KYC_ENFORCEMENT_MODE=ENFORCED),
  * outbound-only scan worker, Staff TOTP MFA, and coordinated encrypted S3 + DB backup/DR restore.
  */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { spawn, execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { generateBackupMasterKeyFile } from '../backup/backup-crypto.mjs';
import { runCoordinatedBackup } from '../backup/backup-coordinated.mjs';
import { assertRestoreSentinelComplete, runGuardedRestore } from '../backup/restore-dr.mjs';
import { createS3ObjectStore } from '../backup/s3-object-store.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const require = createRequire(path.join(REPO_ROOT, 'package.json'));
const mysql = require('mysql2/promise');
const argon2 = require('argon2');
const OTPAuth = require('otpauth');

const DB_CFG = {
  host: process.env.ODIBRICK_TEST_DB_HOST || '127.0.0.1',
  port: Number(process.env.ODIBRICK_TEST_DB_PORT || 3318),
  user: process.env.ODIBRICK_TEST_DB_USER || 'root',
  password: process.env.ODIBRICK_TEST_DB_PASSWORD || 'rootpass',
};
if (DB_CFG.host !== '127.0.0.1' && DB_CFG.host !== 'localhost') {
  throw new Error(`Refusing to run disposable E2E test against non-local host: ${DB_CFG.host}`);
}

const DB_NAME = 'odibrick_disposable_http_e2e';
const API_PORT = Number(process.env.ODIBRICK_TEST_API_PORT || 4198);
const BASE_URL = `http://127.0.0.1:${API_PORT}/api`;
const FB_HOST = process.env.FIREBASE_AUTH_EMULATOR_HOST || '127.0.0.1:9099';
const FB_PROJECT = process.env.FIREBASE_PROJECT_ID || 'odibrick-e2e-local';
const S3_ENDPOINT = process.env.ODIBRICK_TEST_S3_ENDPOINT || 'http://127.0.0.1:19000';
const WORKER_ID = 'disposable-worker-01';
const WORKER_KEY = crypto.randomBytes(24).toString('hex');
const OTP_HMAC_KEY = crypto.randomBytes(32).toString('hex');
const PASSWORD_PEPPER = crypto.randomBytes(24).toString('hex');

const ENV = {
  NODE_ENV: 'test',
  PORT: String(API_PORT),
  API_HOST: '127.0.0.1',
  API_PREFIX: 'api',
  DB_HOST: DB_CFG.host,
  DB_PORT: String(DB_CFG.port),
  DB_USER: DB_CFG.user,
  DB_PASSWORD: DB_CFG.password,
  DB_NAME,
  AUTO_RUN_MIGRATIONS: 'false',
  APP_ACCESS_MODE: 'PARTNER_ONBOARDING',
  PARTNER_PUBLIC_ONBOARDING_ENABLED: 'true',
  PARTNER_OPS_STAFF_SURFACE_ENABLED: 'true',
  PARTNER_SCAN_WORKER_ENABLED: 'true',
  PARTNER_KYC_ENFORCEMENT_MODE: 'ENFORCED',
  NOTIFICATION_EMAIL_PROVIDER: 'mock',
  MOBILE_VERIFICATION_PROVIDER: 'firebase',
  FIREBASE_PROJECT_ID: FB_PROJECT,
  FIREBASE_AUTH_EMULATOR_HOST: FB_HOST,
  STORAGE_DRIVER: 's3',
  S3_ENDPOINT,
  S3_REGION: 'us-east-1',
  S3_BUCKET: 'odibrick-src-bucket',
  S3_ACCESS_KEY: process.env.ODIBRICK_TEST_S3_ACCESS_KEY || 'minioadmin',
  S3_SECRET_KEY: process.env.ODIBRICK_TEST_S3_SECRET_KEY || 'minioadminpass',
  S3_FORCE_PATH_STYLE: 'true',
  CORS_ORIGINS: 'https://ops.odibrick.com,https://odibrick.com',
  PUBLIC_WEB_URL: 'https://odibrick.com',
  PARTNER_CANONICAL_WEB_URL: 'https://odibrick.com',
  JWT_ACCESS_SECRET: crypto.randomBytes(32).toString('hex'),
  JWT_REFRESH_SECRET: crypto.randomBytes(32).toString('hex'),
  PASSWORD_PEPPER,
  FIELD_ENCRYPTION_KEY: crypto.randomBytes(32).toString('hex'),
  KYC_ENCRYPTION_KEY: crypto.randomBytes(32).toString('hex'),
  KYC_HMAC_KEY: crypto.randomBytes(32).toString('hex'),
  OTP_HMAC_KEY,
  STAFF_MFA_ENCRYPTION_KEY: crypto.randomBytes(32).toString('hex'),
  CLAMAV_HOST: '127.0.0.1',
  CLAMAV_PORT: '3310',
};

const parseSetCookies = (res) => {
  const jar = {};
  for (const line of res.headers.getSetCookie ? res.headers.getSetCookie() : []) {
    const first = line.split(';')[0];
    const eq = first.indexOf('=');
    if (eq > 0) jar[first.slice(0, eq).trim()] = first.slice(eq + 1).trim();
  }
  return jar;
};
const cookieHeader = (jar) => Object.entries(jar).filter(([, v]) => Boolean(v)).map(([k, v]) => `${k}=${v}`).join('; ');

async function getEmulatorPhoneToken(phoneNumber) {
  const sendRes = await fetch(`http://${FB_HOST}/identitytoolkit.googleapis.com/v1/accounts:sendVerificationCode?key=fake-api-key`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ phoneNumber, recaptchaToken: 'fake-recaptcha-token' }),
  });
  const sendJson = await sendRes.json();
  const codesJson = await (await fetch(`http://${FB_HOST}/emulator/v1/projects/${FB_PROJECT}/verificationCodes`)).json();
  const match = (codesJson.verificationCodes || []).reverse().find((c) => c.sessionInfo === sendJson.sessionInfo);
  const signInJson = await (await fetch(`http://${FB_HOST}/identitytoolkit.googleapis.com/v1/accounts:signInWithPhoneNumber?key=fake-api-key`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ sessionInfo: sendJson.sessionInfo, code: match.code }),
  })).json();
  return signInJson.idToken;
}

const VALID_PDF = Buffer.from('%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\n%%EOF\n', 'latin1');

async function uploadDoc(sessJar, docSlot, filename) {
  const fd = new FormData();
  fd.append('docSlot', docSlot);
  fd.append('file', new Blob([VALID_PDF], { type: 'application/pdf' }), filename);
  const res = await fetch(`${BASE_URL}/partner-onboarding/documents`, {
    method: 'POST',
    headers: { Cookie: cookieHeader(sessJar), Origin: 'https://odibrick.com' },
    body: fd,
  });
  assert.equal(res.status, 201);
  return res.json();
}

const conn = await mysql.createConnection({ ...DB_CFG, multipleStatements: true });
await conn.query(`DROP DATABASE IF EXISTS \`${DB_NAME}\`; CREATE DATABASE \`${DB_NAME}\`; USE \`${DB_NAME}\`;`);
await conn.query(`CREATE TABLE schema_migrations (filename VARCHAR(255) PRIMARY KEY, checksum VARCHAR(64) NOT NULL, applied_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP)`);
const migDir = path.join(REPO_ROOT, 'database', 'migrations');
for (const f of fs.readdirSync(migDir).filter((x) => /^\d+_.*\.sql$/.test(x)).sort()) {
  const sql = fs.readFileSync(path.join(migDir, f), 'utf8');
  await conn.query(sql);
  await conn.query('INSERT INTO schema_migrations (filename, checksum) VALUES (?, ?)', [f, crypto.createHash('sha256').update(sql.replace(/\r\n/g, '\n')).digest('hex')]);
}

const supPw = 'SyntheticSuper!2026#1';
const demoPw = 'SyntheticDemo!2026#1';
await conn.query(
  `INSERT INTO users (public_id, email, phone, full_name, password_hash, status, email_verified_at, phone_verified_at, is_demo)
   VALUES ('sup-1', 'super@synthetic.local', '+919900000001', 'Super Admin', ?, 'ACTIVE', NOW(), NOW(), 0),
          ('demo-1', 'demo@synthetic.local', '+919900000002', 'Demo Agent', ?, 'ACTIVE', NOW(), NOW(), 1)`,
  [await argon2.hash(`${supPw}${PASSWORD_PEPPER}`, { type: argon2.argon2id }), await argon2.hash(`${demoPw}${PASSWORD_PEPPER}`, { type: argon2.argon2id })],
);
const [[sup]] = await conn.query(`SELECT id FROM users WHERE email = 'super@synthetic.local'`);
const [[demo]] = await conn.query(`SELECT id FROM users WHERE email = 'demo@synthetic.local'`);
const [roles] = await conn.query(`SELECT id, code FROM roles WHERE code IN ('SUPER_ADMIN','KYC_TEAM','AGENT')`);
const rMap = Object.fromEntries(roles.map((r) => [r.code, r.id]));
await conn.query(`INSERT INTO user_roles (user_id, role_id) VALUES (?, ?), (?, ?), (?, ?)`, [sup.id, rMap.SUPER_ADMIN, sup.id, rMap.KYC_TEAM, demo.id, rMap.AGENT]);
await conn.query(`INSERT INTO partner_scan_workers (worker_id, display_name, secret_hash, status) VALUES (?, 'Disposable Worker', ?, 'ACTIVE')`, [WORKER_ID, crypto.createHash('sha256').update(WORKER_KEY).digest('hex')]);

const { runBreakGlassOperation } = require(path.join(REPO_ROOT, 'apps/api/dist/scripts/staff-mfa-break-glass.js'));
const bg = await runBreakGlassOperation({ conn, staffMfaEncryptionKey: ENV.STAFF_MFA_ENCRYPTION_KEY, action: 'authorize-enrollment', email: 'super@synthetic.local', reason: 'Disposable HTTP E2E' });

const apiProc = spawn(process.execPath, [path.join(REPO_ROOT, 'apps/api/dist/main.js')], { cwd: path.join(REPO_ROOT, 'apps/api'), env: { ...process.env, ...ENV }, stdio: 'ignore' });
try {
  for (let i = 0; i < 40; i++) {
    try { const r = await fetch(`${BASE_URL}/ops/auth/mfa/status`); if (r.status === 401 || r.status === 403) break; } catch {}
    await new Promise((r) => setTimeout(r, 500));
  }
  assert.equal((await fetch(`${BASE_URL}/properties`, { headers: { 'X-Odibrick-Access-Mode': 'FULL' } })).status, 403);

  const l1 = await fetch(`${BASE_URL}/ops/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Odibrick-Ops-Csrf': '1' }, body: JSON.stringify({ email: 'super@synthetic.local', password: supPw }) });
  const chJar = parseSetCookies(l1);
  const { manualSecret } = await (await fetch(`${BASE_URL}/ops/auth/mfa/enroll/begin`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Odibrick-Ops-Csrf': '1', Cookie: cookieHeader(chJar) }, body: JSON.stringify({ enrollmentAuthorizationCode: bg.enrollmentAuthorizationCode }) })).json();
  const totp = new OTPAuth.TOTP({ issuer: 'Odibrick Ops', label: 'super@synthetic.local', algorithm: 'SHA1', digits: 6, period: 30, secret: OTPAuth.Secret.fromBase32(manualSecret) });
  const staffJar = parseSetCookies(await fetch(`${BASE_URL}/ops/auth/mfa/enroll/confirm`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Odibrick-Ops-Csrf': '1', Cookie: cookieHeader(chJar) }, body: JSON.stringify({ code: totp.generate() }) }));
  assert.ok(staffJar.odb_ops_at && !staffJar.odb_at);

  for (const [idx, roleTrack] of [[1, 'AGENT'], [2, 'BUILDER']]) {
    const phone = `+91987650010${idx}`;
    const email = `partner.${roleTrack.toLowerCase()}.${idx}@odibrick.invalid`;
    const sessJar = parseSetCookies(await fetch(`${BASE_URL}/partner-onboarding/sessions`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'https://odibrick.com' }, body: JSON.stringify({ roleTrack }) }));
    assert.ok((await fetch(`${BASE_URL}/partner-onboarding/sessions/verify-mobile`, { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookieHeader(sessJar), Origin: 'https://odibrick.com' }, body: JSON.stringify({ mobile: phone, firebaseIdToken: await getEmulatorPhoneToken(phone), firebaseConsentAccepted: true }) })).ok);
    assert.ok((await fetch(`${BASE_URL}/partner-onboarding/sessions/email-otp/send`, { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookieHeader(sessJar), Origin: 'https://odibrick.com' }, body: JSON.stringify({ email }) })).ok);
    const [[otpRow]] = await conn.query(`SELECT id, challenge_id, session_id, email FROM partner_application_email_otps ORDER BY id DESC LIMIT 1`);
    await conn.query(`UPDATE partner_application_email_otps SET code_hash = ? WHERE id = ?`, [crypto.createHmac('sha256', OTP_HMAC_KEY).update(`email-otp-v1:${otpRow.challenge_id}:${otpRow.session_id}:${otpRow.email}:482916`).digest('hex'), otpRow.id]);
    assert.ok((await fetch(`${BASE_URL}/partner-onboarding/sessions/email-otp/verify`, { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookieHeader(sessJar), Origin: 'https://odibrick.com' }, body: JSON.stringify({ email, code: '482916' }) })).ok);

    const docs = [await uploadDoc(sessJar, 'identityFile', 'id.pdf'), await uploadDoc(sessJar, 'addressFile', 'addr.pdf'), await uploadDoc(sessJar, 'panFile', 'pan.pdf'), await uploadDoc(sessJar, 'reraFile', 'rera.pdf')];
    if (roleTrack === 'BUILDER') docs.push(await uploadDoc(sessJar, 'companyFile', 'company.pdf'));

    const sub = await (await fetch(`${BASE_URL}/partner-onboarding/applications/submit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookieHeader(sessJar), Origin: 'https://odibrick.com' },
      body: JSON.stringify({
        fullName: `Synthetic ${roleTrack}`, mobile: phone, email, contactAddress: '100 MG Road, Bengaluru',
        businessName: `Synthetic ${roleTrack} Org`, entity: roleTrack === 'AGENT' ? 'Sole proprietorship' : 'Private limited company',
        pan: roleTrack === 'AGENT' ? 'ABCDE1234F' : 'FGHIJ5678K', office: '100 MG Road, Bengaluru', cities: ['Bengaluru'],
        categories: ['Sale'], reraStatus: 'Registered', reraNo: `PRM/KA/RERA/2026/00${idx}`, reraState: 'Karnataka',
        ...(roleTrack === 'BUILDER' ? { project: 'Synthetic Heights', authority: 'BBMP' } : {}),
        idType: 'Passport', consentVersion: 'synthetic-dev-v1', declare: true, consent: true, signName: `Synthetic ${roleTrack}`, signDate: '2026-12-09',
      }),
    })).json();
    const listJson = await (await fetch(`${BASE_URL}/ops/partner-applications?search=${encodeURIComponent(sub.referenceCode)}`, { headers: { Cookie: cookieHeader(staffJar) } })).json();
    const appId = listJson.data.find((a) => a.referenceCode === sub.referenceCode).id;

    for (let k = 0; k < docs.length; k++) {
      execFileSync(process.execPath, [path.join(REPO_ROOT, 'tools/kyc-scan-worker/worker.mjs'), '--once'], { env: { ...process.env, ODIBRICK_API_BASE_URL: BASE_URL, ODIBRICK_WORKER_ID: WORKER_ID, ODIBRICK_WORKER_KEY: WORKER_KEY, CLAMAV_HOST: '127.0.0.1', CLAMAV_PORT: '3310' } });
    }
    assert.ok((await fetch(`${BASE_URL}/ops/partner-applications/${appId}/start-review`, { method: 'POST', headers: { 'X-Odibrick-Ops-Csrf': '1', Cookie: cookieHeader(staffJar) } })).ok);
    for (const d of docs) {
      assert.equal((await fetch(`${BASE_URL}/ops/partner-applications/${appId}/documents/${d.publicId || d.document?.publicId}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json', 'X-Odibrick-Ops-Csrf': '1', Cookie: cookieHeader(staffJar) }, body: JSON.stringify({ reviewStatus: 'APPROVED', comment: 'Verified' }) })).status, 200);
    }
    assert.equal((await fetch(`${BASE_URL}/ops/partner-applications/${appId}/verification-checks`, { method: 'PATCH', headers: { 'Content-Type': 'application/json', 'X-Odibrick-Ops-Csrf': '1', Cookie: cookieHeader(staffJar) }, body: JSON.stringify({ identityVerified: true, regulatoryVerified: true, businessVerified: true, complianceResolved: true }) })).status, 200);
    const det = await (await fetch(`${BASE_URL}/ops/partner-applications/${appId}`, { headers: { Cookie: cookieHeader(staffJar) } })).json();
    assert.ok((await fetch(`${BASE_URL}/ops/partner-applications/${appId}/approve`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Odibrick-Ops-Csrf': '1', Cookie: cookieHeader(staffJar) }, body: JSON.stringify({ expectedRevisionNo: det.currentRevisionNo, notes: 'Approved' }) })).ok);
    assert.ok((await fetch(`${BASE_URL}/ops/partner-applications/${appId}/provision`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Odibrick-Ops-Csrf': '1', Cookie: cookieHeader(staffJar) }, body: JSON.stringify({ authorizeInvitationEmail: true }) })).ok);

    const rawTok = crypto.randomBytes(32).toString('hex');
    await conn.query(`UPDATE partner_activation_tokens SET token_hash = ? WHERE application_id = ? ORDER BY id DESC LIMIT 1`, [crypto.createHash('sha256').update(rawTok).digest('hex'), appId]);
    const partnerPw = `PartnerPass!2026#${idx}`;
    assert.ok((await fetch(`${BASE_URL}/partner-onboarding/activate/complete`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'https://odibrick.com' }, body: JSON.stringify({ token: rawTok, password: partnerPw }) })).ok);

    const pJar = parseSetCookies(await fetch(`${BASE_URL}/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'https://odibrick.com' }, body: JSON.stringify({ email, password: partnerPw }) }));
    assert.equal((await fetch(`${BASE_URL}/ops/partner-applications`, { headers: { Cookie: cookieHeader(pJar), Authorization: `Bearer ${pJar.odb_at}` } })).status, 403);
    assert.equal((await fetch(`${BASE_URL}/properties/mine`, { headers: { Cookie: cookieHeader(pJar) } })).status, 200);
  }

  // ENFORCED mode blocks unapproved demo account
  assert.equal((await fetch(`${BASE_URL}/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'https://odibrick.com' }, body: JSON.stringify({ email: 'demo@synthetic.local', password: demoPw }) })).status, 401);

  // Coordinated encrypted backup & guarded DR restore of live E2E state
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'odibrick-e2e-dr-'));
  const s3Src = createS3ObjectStore({ endpoint: S3_ENDPOINT, bucket: 'odibrick-src-bucket', accessKeyId: ENV.S3_ACCESS_KEY, secretAccessKey: ENV.S3_SECRET_KEY, region: 'us-east-1' });
  const s3Dr = createS3ObjectStore({ endpoint: S3_ENDPOINT, bucket: 'odibrick-dr-bucket', accessKeyId: ENV.S3_ACCESS_KEY, secretAccessKey: ENV.S3_SECRET_KEY, region: 'us-east-1' });
  try {
    const mKey = generateBackupMasterKeyFile(path.join(tmp, 'e2e.key'));
    const bk = await runCoordinatedBackup({ environment: 'e2e', backupRoot: path.join(tmp, 'bk'), masterKeyBuf: mKey, dbConfig: { ...DB_CFG, database: DB_NAME }, objectReader: (k) => s3Src.readObjectStream(k) });
    await conn.query('DROP DATABASE IF EXISTS odibrick_e2e_dr_restored; CREATE DATABASE odibrick_e2e_dr_restored;');
    await runGuardedRestore({ backupSetDir: bk.setDir, masterKeyBuf: mKey, targetClassification: 'DISPOSABLE', disposableTargetMarker: 'DISPOSABLE:odibrick_e2e_dr_restored', targetDbConfig: { ...DB_CFG, database: 'odibrick_e2e_dr_restored' }, mysqlConn: conn, objectWriter: (k, buf) => s3Dr.writeObjectBuffer(k, buf) });
    await assertRestoreSentinelComplete(conn, 'odibrick_e2e_dr_restored');
    await conn.query(`DROP DATABASE IF EXISTS \`${DB_NAME}\`; DROP DATABASE IF EXISTS odibrick_e2e_dr_restored;`);
  } finally {
    s3Src.destroy(); s3Dr.destroy(); fs.rmSync(tmp, { recursive: true, force: true });
  }
  console.log('FULL_PARTNER_ONBOARDING_HTTP_ACCEPTANCE=PASS');
} finally {
  apiProc.kill('SIGTERM');
  await conn.end();
}
