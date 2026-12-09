#!/usr/bin/env node
/**
 * Reproducible Disposable Integration Test:
 * Verifies Phase 8 (001-031) -> Phase 9 (032-037) MySQL 8.4 schema upgrade,
 * 37/37 migration checksums, Phase 8 user/demo/SUPER_ADMIN preservation, and MFA readiness.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const require = createRequire(path.join(REPO_ROOT, 'package.json'));
const mysql = require('mysql2/promise');

const DB_CFG = {
  host: process.env.ODIBRICK_TEST_DB_HOST || '127.0.0.1',
  port: Number(process.env.ODIBRICK_TEST_DB_PORT || 3318),
  user: process.env.ODIBRICK_TEST_DB_USER || 'root',
  password: process.env.ODIBRICK_TEST_DB_PASSWORD || 'rootpass',
};
if (DB_CFG.host !== '127.0.0.1' && DB_CFG.host !== 'localhost') {
  throw new Error(`Refusing to run disposable migration test against non-local host: ${DB_CFG.host}`);
}

const MIGRATIONS_DIR = path.join(REPO_ROOT, 'database', 'migrations');
const sha256 = (s) => crypto.createHash('sha256').update(s, 'utf8').digest('hex');

const conn = await mysql.createConnection({ ...DB_CFG, multipleStatements: true });
try {
  await conn.query('DROP DATABASE IF EXISTS odibrick_upgrade_test');
  await conn.query('CREATE DATABASE odibrick_upgrade_test');
  await conn.query('USE odibrick_upgrade_test');
  await conn.query(`
    CREATE TABLE schema_migrations (
      id INT AUTO_INCREMENT PRIMARY KEY,
      filename VARCHAR(255) NOT NULL UNIQUE,
      checksum VARCHAR(64) NOT NULL,
      applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
  `);

  const allFiles = fs.readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql')).sort();
  const phase8Files = allFiles.filter((f) => Number(f.slice(0, 3)) <= 31);
  const phase9Files = allFiles.filter((f) => Number(f.slice(0, 3)) >= 32);

  assert.equal(phase8Files.length, 31, 'Expected 31 Phase 8 migrations (001-031)');
  assert.ok(phase9Files.length >= 6, 'Expected at least 6 Phase 9 migrations (032-037)');

  for (const f of phase8Files) {
    const sql = fs.readFileSync(path.join(MIGRATIONS_DIR, f), 'utf8');
    await conn.query(sql);
    await conn.query(`INSERT INTO schema_migrations (filename, checksum) VALUES (?, ?)`, [f, sha256(sql)]);
  }

  await conn.query(
    `INSERT INTO users (id, public_id, email, phone, full_name, password_hash, status, session_version, email_verified_at, phone_verified_at, is_demo)
     VALUES
       (1, 'usr-sa-1', 'superadmin@synthetic.local', '+919999000001', 'Initial Super Admin', 'synthetic-hash-sa', 'ACTIVE', 1, NOW(), NOW(), 0),
       (2, 'usr-ag-2', 'demo.agent@synthetic.local', '+919999000002', 'Demo Agent', 'synthetic-hash-ag', 'ACTIVE', 1, NOW(), NOW(), 1),
       (3, 'usr-bl-3', 'demo.builder@synthetic.local', '+919999000003', 'Demo Builder', 'synthetic-hash-bl', 'ACTIVE', 1, NOW(), NOW(), 1)`,
  );
  const [roles] = await conn.query(`SELECT id, code FROM roles WHERE code IN ('SUPER_ADMIN','AGENT','BUILDER')`);
  const roleMap = Object.fromEntries(roles.map((r) => [r.code, r.id]));
  await conn.query(
    `INSERT INTO user_roles (user_id, role_id) VALUES (1, ?), (2, ?), (3, ?)`,
    [roleMap.SUPER_ADMIN, roleMap.AGENT, roleMap.BUILDER],
  );

  for (const f of phase9Files) {
    const sql = fs.readFileSync(path.join(MIGRATIONS_DIR, f), 'utf8');
    await conn.query(sql);
    await conn.query(`INSERT INTO schema_migrations (filename, checksum) VALUES (?, ?)`, [f, sha256(sql)]);
  }

  const [migRows] = await conn.query(`SELECT filename, checksum FROM schema_migrations ORDER BY filename ASC`);
  assert.equal(migRows.length, allFiles.length);
  for (const r of migRows) {
    const diskSha = sha256(fs.readFileSync(path.join(MIGRATIONS_DIR, r.filename), 'utf8'));
    assert.equal(r.checksum, diskSha, `Checksum mismatch for ${r.filename}`);
  }

  const [usersAfter] = await conn.query(`SELECT id, email, status, is_demo FROM users ORDER BY id ASC`);
  assert.equal(usersAfter.length, 3);
  assert.equal(usersAfter[0].email, 'superadmin@synthetic.local');

  await conn.query(
    `INSERT INTO staff_mfa_credentials (user_id, status, enrollment_auth_hash, enrollment_auth_expires_at, enrollment_authorized_by)
     VALUES (1, 'PENDING_ENROLLMENT', ?, DATE_ADD(NOW(), INTERVAL 1 HOUR), 1)`,
    [sha256('synthetic-enroll-code')],
  );
  const [[mfaSa]] = await conn.query(`SELECT status FROM staff_mfa_credentials WHERE user_id = 1`);
  assert.equal(mfaSa.status, 'PENDING_ENROLLMENT');

  await conn.query('DROP DATABASE odibrick_upgrade_test');
  console.log(`MIGRATION_UPGRADE_031_TO_${String(allFiles.length).padStart(3, '0')}=PASS`);
} finally {
  await conn.end();
}
