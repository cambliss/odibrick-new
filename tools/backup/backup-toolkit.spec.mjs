import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { Readable } from 'node:stream';
import {
  decryptFileToStream,
  encryptStreamToFile,
  generateBackupMasterKeyFile,
  loadBackupMasterKey,
  signManifest,
  verifyManifest,
} from './backup-crypto.mjs';
import { pruneBackups } from './prune-backups.mjs';
import { runGuardedRestore } from './restore-dr.mjs';
import { acquireLock } from './backup-coordinated.mjs';

test('AES-256-GCM streaming encrypt/decrypt detects wrong key and tampered ciphertext', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'odibrick-bk-crypto-'));
  try {
    const keyFile = path.join(tmp, 'master.key');
    const key = generateBackupMasterKeyFile(keyFile);
    const loaded = loadBackupMasterKey(keyFile);
    assert.equal(Buffer.compare(key, loaded), 0);

    const encPath = path.join(tmp, 'sample.enc');
    const plain = Buffer.from('Odibrick synthetic backup payload 1234567890');
    const meta = await encryptStreamToFile(Readable.from([plain]), encPath, key);
    assert.equal(meta.plainBytes, plain.length);

    // Valid decryption succeeds
    const out = [];
    const dec = await decryptFileToStream(
      encPath,
      { write(b) { out.push(Buffer.from(b)); return true; }, once(_e, cb) { cb(); } },
      key,
    );
    assert.equal(dec.plainSha256, meta.plainSha256);
    assert.equal(Buffer.concat(out).toString('utf8'), plain.toString('utf8'));

    // Wrong key fails authentication
    const wrongKey = crypto.randomBytes(32);
    await assert.rejects(() => decryptFileToStream(encPath, null, wrongKey));

    // Tampered ciphertext fails GCM AuthTag verification
    const raw = fs.readFileSync(encPath);
    raw[20] ^= 0xff;
    fs.writeFileSync(encPath, raw);
    await assert.rejects(() => decryptFileToStream(encPath, null, key));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Authenticated manifest detects tampering and wrong key', () => {
  const key = crypto.randomBytes(32);
  const signed = signManifest({ backupSetId: 'test-1', completenessStatus: 'COMPLETE', objectCount: 2 }, key);
  assert.equal(verifyManifest(signed, key), true);
  assert.equal(verifyManifest({ ...signed, objectCount: 99 }, key), false);
  assert.equal(verifyManifest(signed, crypto.randomBytes(32)), false);
});

test('runGuardedRestore requires positive disposable marker, blocks protected targets, and rejects INCOMPLETE backups', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'odibrick-bk-guard-'));
  try {
    const key = crypto.randomBytes(32);
    // Protected DB cannot be classified as DISPOSABLE
    await assert.rejects(
      () =>
        runGuardedRestore({
          backupSetDir: tmp,
          masterKeyBuf: key,
          targetClassification: 'DISPOSABLE',
          disposableTargetMarker: 'DISPOSABLE:odibrick_prod',
          targetDbConfig: { host: '127.0.0.1', user: 'root', password: 'x', database: 'odibrick_prod' },
        }),
      /cannot be classified as DISPOSABLE/i,
    );

    // Disposable target without positive marker is rejected even on localhost
    await assert.rejects(
      () =>
        runGuardedRestore({
          backupSetDir: tmp,
          masterKeyBuf: key,
          targetClassification: 'DISPOSABLE',
          targetDbConfig: { host: '127.0.0.1', user: 'root', password: 'x', database: 'odibrick_dr_disposable' },
        }),
      /positive marker/i,
    );

    // Protected target requires explicit authorizationTicket
    await assert.rejects(
      () =>
        runGuardedRestore({
          backupSetDir: tmp,
          masterKeyBuf: key,
          targetClassification: 'PROTECTED',
          allowProtectedTarget: true,
          confirmDestructive: 'odibrick_prod',
          targetDbConfig: { host: '127.0.0.1', user: 'root', password: 'x', database: 'odibrick_prod' },
        }),
      /authorizationTicket/i,
    );

    // Incomplete backup blocked
    const incompleteManifest = signManifest({ backupSetId: 'inc-1', completenessStatus: 'INCOMPLETE' }, key);
    fs.writeFileSync(path.join(tmp, 'manifest.json'), JSON.stringify(incompleteManifest));
    await assert.rejects(
      () =>
        runGuardedRestore({
          backupSetDir: tmp,
          masterKeyBuf: key,
          targetClassification: 'DISPOSABLE',
          disposableTargetMarker: 'DISPOSABLE:odibrick_dr_disposable',
          targetDbConfig: { host: '127.0.0.1', user: 'root', password: 'x', database: 'odibrick_dr_disposable' },
        }),
      /INCOMPLETE/i,
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('acquireLock recovers stale dead-PID lockfile but blocks live concurrent PID', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'odibrick-bk-lock-'));
  try {
    const lockPath = path.join(tmp, '.backup.lock');
    // Dead PID lock is recovered automatically
    fs.writeFileSync(lockPath, JSON.stringify({ pid: 99999999, startedAt: '2020-01-01T00:00:00.000Z' }));
    const release = acquireLock(lockPath);
    assert.equal(fs.existsSync(lockPath), true);

    // Live PID (current process) blocks concurrent acquisition
    assert.throws(() => acquireLock(lockPath), /Concurrent backup already running/i);
    release();
    assert.equal(fs.existsSync(lockPath), false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('pruneBackups refuses to prune valid backups after a failed/incomplete backup and preserves last known valid', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'odibrick-bk-prune-'));
  try {
    const mkSet = (name, complete, daysAgo) => {
      const dir = path.join(tmp, name);
      fs.mkdirSync(dir, { recursive: true });
      const ts = new Date(Date.now() - daysAgo * 86_400_000).toISOString();
      fs.writeFileSync(
        path.join(dir, 'manifest.json'),
        JSON.stringify({ backupSetId: name, completenessStatus: complete ? 'COMPLETE' : 'INCOMPLETE', completedAt: ts }),
      );
    };

    mkSet('set-old-valid', true, 45);
    mkSet('set-recent-valid', true, 5);
    mkSet('set-latest-failed', false, 0);

    // Latest failed -> refuses to prune anything!
    const res1 = pruneBackups(tmp, { retainDays: 30, retainWeekly: 0 });
    assert.ok(res1.skippedReason);
    assert.equal(res1.pruned.length, 0);
    assert.equal(fs.existsSync(path.join(tmp, 'set-old-valid')), true);

    // Remove failed set -> prunes expired old valid set while preserving newest valid
    fs.rmSync(path.join(tmp, 'set-latest-failed'), { recursive: true, force: true });
    const res2 = pruneBackups(tmp, { retainDays: 30, retainWeekly: 0 });
    assert.equal(res2.skippedReason, null);
    assert.deepEqual(res2.pruned, ['set-old-valid']);
    assert.equal(fs.existsSync(path.join(tmp, 'set-recent-valid')), true);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
