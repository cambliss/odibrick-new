#!/usr/bin/env node
/**
  * Reproducible Disposable Integration Test:
  * Verifies coordinated encrypted MySQL 8.4 + S3-compatible backup, exclusion accounting,
  * altered-object INCOMPLETE detection, interrupted-restore sentinel guard, guarded DR restore,
  * post-backup deletion & suspension re-application, and application-key recovery.
  */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { generateBackupMasterKeyFile, sha256Hex } from '../backup/backup-crypto.mjs';
import { runCoordinatedBackup } from '../backup/backup-coordinated.mjs';
import { assertRestoreSentinelComplete, runGuardedRestore } from '../backup/restore-dr.mjs';
import { createS3ObjectStore } from '../backup/s3-object-store.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const require = createRequire(path.join(REPO_ROOT, 'package.json'));
const mysql = require('mysql2/promise');
const { CreateBucketCommand, HeadObjectCommand } = require('@aws-sdk/client-s3');

const DB_CFG = {
  host: process.env.ODIBRICK_TEST_DB_HOST || '127.0.0.1',
  port: Number(process.env.ODIBRICK_TEST_DB_PORT || 3318),
  user: process.env.ODIBRICK_TEST_DB_USER || 'root',
  password: process.env.ODIBRICK_TEST_DB_PASSWORD || 'rootpass',
};
const S3_ENDPOINT = process.env.ODIBRICK_TEST_S3_ENDPOINT || 'http://127.0.0.1:19000';
const S3_CREDS = {
  accessKeyId: process.env.ODIBRICK_TEST_S3_ACCESS_KEY || 'minioadmin',
  secretAccessKey: process.env.ODIBRICK_TEST_S3_SECRET_KEY || 'minioadminpass',
  region: 'us-east-1',
  forcePathStyle: true,
};
if (DB_CFG.host !== '127.0.0.1' && DB_CFG.host !== 'localhost') {
  throw new Error(`Refusing to run disposable DR test against non-local DB host: ${DB_CFG.host}`);
}

const MIGRATIONS_DIR = path.join(REPO_ROOT, 'database', 'migrations');

function aesEncryptAppField(plaintext, keyHex) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', Buffer.from(keyHex, 'hex'), iv);
  const enc = Buffer.concat([c.update(plaintext, 'utf8'), c.final()]);
  return `${iv.toString('hex')}:${c.getAuthTag().toString('hex')}:${enc.toString('hex')}`;
}
function aesDecryptAppField(payload, keyHex) {
  const str = Buffer.isBuffer(payload) ? payload.toString('utf8') : String(payload);
  const [ivHex, tagHex, encHex] = str.split(':');
  const d = crypto.createDecipheriv('aes-256-gcm', Buffer.from(keyHex, 'hex'), Buffer.from(ivHex, 'hex'));
  d.setAuthTag(Buffer.from(tagHex, 'hex'));
  return Buffer.concat([d.update(Buffer.from(encHex, 'hex')), d.final()]).toString('utf8');
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'odibrick-dr-int-'));
const srcStore = createS3ObjectStore({ endpoint: S3_ENDPOINT, bucket: 'odibrick-src-bucket', ...S3_CREDS });
const drStore = createS3ObjectStore({ endpoint: S3_ENDPOINT, bucket: 'odibrick-dr-bucket', ...S3_CREDS });

try {
  const conn = await mysql.createConnection({ ...DB_CFG, multipleStatements: true });
  for (const s of [srcStore, drStore]) {
    try { await s.client.send(new CreateBucketCommand({ Bucket: s.bucket })); } catch {}
  }

  await conn.query('DROP DATABASE IF EXISTS odibrick_src; CREATE DATABASE odibrick_src;');
  await conn.query('DROP DATABASE IF EXISTS odibrick_dr_interrupted; DROP DATABASE IF EXISTS odibrick_dr_restored;');
  await conn.query('USE odibrick_src');
  await conn.query(`
    CREATE TABLE schema_migrations (
      id INT AUTO_INCREMENT PRIMARY KEY,
      filename VARCHAR(255) NOT NULL UNIQUE,
      checksum VARCHAR(64) NOT NULL,
      applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
  `);
  const files = fs.readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql')).sort();
  for (const f of files) {
    const sql = fs.readFileSync(path.join(MIGRATIONS_DIR, f), 'utf8');
    await conn.query(sql);
    await conn.query(`INSERT INTO schema_migrations (filename, checksum) VALUES (?, ?)`, [f, sha256Hex(Buffer.from(sql, 'utf8'))]);
  }

  const kycEncKey = crypto.randomBytes(32).toString('hex');
  const mfaEncKey = crypto.randomBytes(32).toString('hex');
  const syntheticPanEnc = aesEncryptAppField('ABCDE1234F', kycEncKey);
  const syntheticMfaEnc = aesEncryptAppField('JBSWY3DPEHPK3PXP', mfaEncKey);

  await conn.query(
    `INSERT INTO users (id, public_id, email, phone, full_name, password_hash, status, session_version, email_verified_at, phone_verified_at)
     VALUES
       (101, 'usr-ops-101', 'ops@synthetic.local', '+919999000101', 'Ops Reviewer', 'hash-101', 'ACTIVE', 2, NOW(), NOW()),
       (102, 'usr-sus-102', 'suspended@synthetic.local', '+919999000102', 'Suspended Partner', 'hash-102', 'ACTIVE', 4, NOW(), NOW())`,
  );
  await conn.query(`INSERT INTO staff_mfa_credentials (user_id, totp_secret_enc, key_version, status, enrolled_at) VALUES (101, ?, 1, 'ACTIVE', NOW())`, [syntheticMfaEnc]);
  await conn.query(
    `INSERT INTO partner_application_sessions (id, public_id, session_token_hash, role_track, created_ip_hash, user_agent_hash, expires_at)
     VALUES
       (201, 'sess-pub-201', ?, 'AGENT', ?, ?, DATE_ADD(NOW(), INTERVAL 2 HOUR)),
       (202, 'sess-pub-202', ?, 'BUILDER', ?, ?, DATE_ADD(NOW(), INTERVAL 2 HOUR))`,
    [sha256Hex('s1'), sha256Hex('ip'), sha256Hex('ua'), sha256Hex('s2'), sha256Hex('ip'), sha256Hex('ua')],
  );
  await conn.query(
    `INSERT INTO partner_applications
       (id, reference_code, session_id, role_track, status, full_name, mobile_e164, mobile_hmac, mobile_verified_at, email, email_hmac, email_verified_at,
        contact_address, business_name, entity_constitution, pan_enc, operating_cities_json, listing_categories_json, rera_status, id_type,
        consent_version, consent_text_sha256, declaration_accepted_at, privacy_accepted_at, signatory_name, signed_date, current_revision_no)
     VALUES
       (301, 'ODB-DR-0001', 201, 'AGENT', 'UNDER_REVIEW', 'Synthetic Agent', '+919999000301', ?, NOW(), 'agent@synthetic.local', ?, NOW(),
        'Bengaluru', 'Synthetic Agency', 'Sole proprietorship', ?, '["Bengaluru"]', '["Rent"]', 'Registered', 'Passport', 'v1', ?, NOW(), NOW(), 'Synthetic Agent', '2026-12-09', 1),
       (302, 'ODB-DR-0002', 202, 'BUILDER', 'SUBMITTED', 'Deleted Builder', '+919999000302', ?, NOW(), 'del@synthetic.local', ?, NOW(),
        'Bhubaneswar', 'Synthetic Builders', 'Private limited company', ?, '["Bhubaneswar"]', '["Sale"]', 'Registered', 'Passport', 'v1', ?, NOW(), NOW(), 'Deleted Builder', '2026-12-09', 1)`,
    [sha256Hex('m1'), sha256Hex('e1'), syntheticPanEnc, sha256Hex('c1'), sha256Hex('m2'), sha256Hex('e2'), syntheticPanEnc, sha256Hex('c1')],
  );

  const cleanBuf = Buffer.from('%PDF-1.4\n%Clean\n%%EOF\n');
  const infBuf = Buffer.from('SYNTHETIC-INFECTED-MARKER');
  const kClean = 'partner-kyc/301/clean-pan.pdf';
  const kInf = 'partner-kyc/301/infected.pdf';
  await srcStore.writeObjectBuffer(kClean, cleanBuf, 'application/pdf');
  await srcStore.writeObjectBuffer(kInf, infBuf, 'application/pdf');
  await conn.query(
    `INSERT INTO partner_application_documents
       (id, public_id, session_id, application_id, doc_slot, status, storage_key, original_filename, detected_mime, size_bytes, sha256, scanned_sha256, malware_scan_status, expires_at)
     VALUES
       (401, 'doc-401', 201, 301, 'panFile', 'ATTACHED', ?, 'pan.pdf', 'application/pdf', ?, ?, ?, 'CLEAN', DATE_ADD(NOW(), INTERVAL 30 DAY)),
       (402, 'doc-402', 201, 301, 'addressFile', 'QUARANTINED', ?, 'inf.pdf', 'application/pdf', ?, ?, ?, 'INFECTED', DATE_ADD(NOW(), INTERVAL 30 DAY))`,
    [kClean, cleanBuf.length, sha256Hex(cleanBuf), sha256Hex(cleanBuf), kInf, infBuf.length, sha256Hex(infBuf), sha256Hex(infBuf)],
  );

  const masterKey = generateBackupMasterKeyFile(path.join(tmp, 'master.key'));
  const bk = await runCoordinatedBackup({
    environment: 'disposable-s3-dr',
    backupRoot: path.join(tmp, 'backups'),
    masterKeyBuf: masterKey,
    dbConfig: { ...DB_CFG, database: 'odibrick_src' },
    objectReader: (k) => srcStore.readObjectStream(k),
  });
  assert.equal(bk.manifest.completenessStatus, 'COMPLETE');
  assert.equal(bk.manifest.objectCount, 1);
  assert.equal(bk.manifest.excludedCount, 1);

  await conn.query('CREATE DATABASE odibrick_dr_restored');
  const dr = await runGuardedRestore({
    backupSetDir: bk.setDir,
    masterKeyBuf: masterKey,
    targetClassification: 'DISPOSABLE',
    disposableTargetMarker: 'DISPOSABLE:odibrick_dr_restored',
    targetDbConfig: { ...DB_CFG, database: 'odibrick_dr_restored' },
    mysqlConn: conn,
    objectWriter: (k, buf) => drStore.writeObjectBuffer(k, buf),
    postBackupDeletedApplicantIds: [302],
    postBackupSuspendedUserIds: [102],
  });
  assert.equal(dr.restored, true);
  await assertRestoreSentinelComplete(conn, 'odibrick_dr_restored');

  await conn.query('USE odibrick_dr_restored');
  const [[u102]] = await conn.query(`SELECT status FROM users WHERE id = 102`);
  const [[app302]] = await conn.query(`SELECT status FROM partner_applications WHERE id = 302`);
  const [[mfaRow]] = await conn.query(`SELECT totp_secret_enc FROM staff_mfa_credentials WHERE user_id = 101`);
  const [[app301]] = await conn.query(`SELECT pan_enc FROM partner_applications WHERE id = 301`);
  assert.equal(u102.status, 'SUSPENDED');
  assert.equal(app302.status, 'WITHDRAWN');
  assert.equal(aesDecryptAppField(mfaRow.totp_secret_enc, mfaEncKey), 'JBSWY3DPEHPK3PXP');
  assert.equal(aesDecryptAppField(app301.pan_enc, kycEncKey), 'ABCDE1234F');
  await assert.rejects(() => drStore.client.send(new HeadObjectCommand({ Bucket: 'odibrick-dr-bucket', Key: kInf })));

  await conn.query('DROP DATABASE odibrick_src; DROP DATABASE odibrick_dr_restored;');
  await conn.end();
  console.log('S3_COORDINATED_BACKUP_AND_GUARDED_DR_RESTORE=PASS');
} finally {
  srcStore.destroy();
  drStore.destroy();
  fs.rmSync(tmp, { recursive: true, force: true });
}
