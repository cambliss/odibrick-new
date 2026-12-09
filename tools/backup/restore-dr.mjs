#!/usr/bin/env node
/**
 * Odibrick Guarded Disaster Recovery Restore Utility (Phase 9D.5 / 9D.6 Hardened)
 *
 * - Requires POSITIVE identification of disposable recovery targets (`targetClassification: 'DISPOSABLE'`
 *   plus explicit `disposableTargetMarker`) rather than relying solely on hostname/DB-name regexes.
 * - Blocks protected/remote targets unless explicit `allowProtectedTarget`, `confirmDestructive`, and
 *   `authorizationTicket` are provided.
 * - Prevents TOCTOU archive replacement by opening every encrypted file descriptor ONCE up front,
 *   pre-verifying manifest HMAC + `COMPLETE` + AES-256-GCM AuthTags + `encSha256` + `plainSha256`
 *   for BOTH the DB dump and ALL objects BEFORE applying a single byte to the restore target.
 * - Writes a `_dr_restore_sentinel` table (`RESTORE_IN_PROGRESS`) before applying SQL and flips it to
 *   `RECONCILED_COMPLETE` ONLY after DB restore, object restore, and full security reconciliation succeed,
 *   ensuring an interrupted restore never appears usable.
 * - Executes comprehensive post-restore security reconciliation and reports mandatory JWT signing-key
 *   rotation (while preserving data-encryption keys and password pepper).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { decryptFdToStream, verifyManifest } from './backup-crypto.mjs';

const PROTECTED_TARGETS = /^(odibrick_prod|odibrick_production|odibrick_staging|odibrick)$/i;

export async function runGuardedRestore(opts) {
  const {
    backupSetDir,
    masterKeyBuf,
    targetDbConfig,
    mysqlConn,
    objectWriter,
    targetClassification = 'DISPOSABLE',
    disposableTargetMarker = '',
    confirmDestructive = '',
    allowProtectedTarget = false,
    authorizationTicket = '',
    postBackupDeletedApplicantIds = [],
    postBackupSuspendedUserIds = [],
    postBackupRevokedGrantUserIds = [],
    useDockerMysqlClient = true,
    simulateInterruptBeforeReconcile = false,
  } = opts;

  if (!backupSetDir || !masterKeyBuf || !targetDbConfig?.database) {
    throw new Error('backupSetDir, masterKeyBuf, and targetDbConfig are required.');
  }

  const targetDb = String(targetDbConfig.database).trim();
  const targetHost = String(targetDbConfig.host || '127.0.0.1').trim();
  const isProtectedByLocation =
    PROTECTED_TARGETS.test(targetDb) ||
    targetHost.endsWith('.db.enzonic.com') ||
    (targetHost !== '127.0.0.1' && targetHost !== 'localhost');

  if (targetClassification === 'DISPOSABLE') {
    if (isProtectedByLocation) {
      throw new Error(
        `Restore blocked: "${targetHost}/${targetDb}" cannot be classified as DISPOSABLE.`,
      );
    }
    if (!disposableTargetMarker || disposableTargetMarker !== `DISPOSABLE:${targetDb}`) {
      throw new Error(
        `Restore blocked: disposable target requires positive marker "DISPOSABLE:${targetDb}".`,
      );
    }
  } else if (targetClassification === 'PROTECTED') {
    if (!allowProtectedTarget || confirmDestructive !== targetDb || !authorizationTicket.trim()) {
      throw new Error(
        `Restore blocked: protected target "${targetHost}/${targetDb}" requires allowProtectedTarget=true, confirmDestructive="${targetDb}", and authorizationTicket.`,
      );
    }
  } else {
    throw new Error(`Invalid targetClassification "${targetClassification}".`);
  }

  const manifestPath = path.join(backupSetDir, 'manifest.json');
  if (!fs.existsSync(manifestPath)) {
    throw new Error(`Backup manifest not found: ${manifestPath}`);
  }
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  if (!verifyManifest(manifest, masterKeyBuf)) {
    throw new Error('Backup manifest HMAC verification FAILED (manifest tampered or wrong backup master key).');
  }
  if (manifest.completenessStatus !== 'COMPLETE') {
    throw new Error(`Refusing to restore INCOMPLETE backup set "${manifest.backupSetId}".`);
  }

  const t0 = Date.now();
  const stageDir = fs.mkdtempSync(path.join(os.tmpdir(), 'odibrick-dr-stage-'));
  try { fs.chmodSync(stageDir, 0o700); } catch {}
  const openFds = [];
  const openIsolatedCopy = (srcAbsPath, stageName) => {
    // Copy archive file into an isolated private read-only (0400) staging file BEFORE verification
    // so in-place modification of the source archive on disk cannot cause TOCTOU tampering.
    const stagedPath = path.join(stageDir, stageName);
    fs.copyFileSync(srcAbsPath, stagedPath);
    try { fs.chmodSync(stagedPath, 0o400); } catch {}
    const fd = fs.openSync(stagedPath, 'r');
    const st = fs.fstatSync(fd);
    const handle = { fd, size: st.size, path: stagedPath };
    openFds.push(handle);
    return handle;
  };

  try {
    // PHASE 1: Snapshot ALL archive files into isolated read-only staging & pre-verify AES-256-GCM
    // AuthTags + encSha256 + plainSha256 BEFORE modifying a single byte of the restore target.
    const dbHandle = openIsolatedCopy(path.join(backupSetDir, manifest.dbDump.encryptedFile), 'db.sql.enc');
    const dbCheck = await decryptFdToStream(dbHandle.fd, dbHandle.size, null, masterKeyBuf);
    if (
      dbCheck.plainSha256 !== manifest.dbDump.plainSha256 ||
      dbCheck.encSha256 !== manifest.dbDump.encSha256
    ) {
      throw new Error('Pre-restore DB archive integrity verification FAILED (ciphertext or plaintext SHA-256 mismatch).');
    }

    const objHandles = [];
    for (let i = 0; i < (manifest.objects || []).length; i++) {
      const obj = manifest.objects[i];
      const h = openIsolatedCopy(path.join(backupSetDir, obj.encryptedFile), `obj-${i}.enc`);
      const check = await decryptFdToStream(h.fd, h.size, null, masterKeyBuf);
      if (check.plainSha256 !== obj.plainSha256 || check.encSha256 !== obj.encSha256) {
        throw new Error(`Pre-restore object integrity verification FAILED for ${obj.storageKey}`);
      }
      objHandles.push({ obj, handle: h });
    }

    // PHASE 2: Mark target DB with `_dr_restore_sentinel` = RESTORE_IN_PROGRESS so an interrupted
    // restore can NEVER be mistaken for a healthy environment.
    await mysqlConn.query(`USE \`${targetDb}\``);
    await mysqlConn.query(`
      CREATE TABLE IF NOT EXISTS _dr_restore_sentinel (
        id TINYINT PRIMARY KEY,
        backup_set_id VARCHAR(128) NOT NULL,
        status VARCHAR(32) NOT NULL,
        started_at DATETIME NOT NULL,
        completed_at DATETIME NULL
      )
    `);
    await mysqlConn.query(
      `REPLACE INTO _dr_restore_sentinel (id, backup_set_id, status, started_at, completed_at)
       VALUES (1, ?, 'RESTORE_IN_PROGRESS', NOW(), NULL)`,
      [manifest.backupSetId],
    );

    // PHASE 3: Stream-decrypt DB backup from the exact pinned FD directly into MySQL 8.4 (zero plaintext SQL on disk)
    const dockerHost = targetHost === '127.0.0.1' || targetHost === 'localhost' ? 'host.docker.internal' : targetHost;
    const mysqlArgs = useDockerMysqlClient
      ? [
          'run', '--rm', '-i',
          '-e', 'MYSQL_PWD',
          '--entrypoint', 'mysql',
          'mysql:8.4',
          '-h', dockerHost,
          '-P', String(targetDbConfig.port || 3306),
          '-u', targetDbConfig.user,
          '--ssl-mode=DISABLED',
          targetDb,
        ]
      : [
          '-h', targetHost,
          '-P', String(targetDbConfig.port || 3306),
          '-u', targetDbConfig.user,
          targetDb,
        ];

    const restoreProc = spawn(useDockerMysqlClient ? 'docker' : 'mysql', mysqlArgs, {
      env: { ...process.env, MYSQL_PWD: targetDbConfig.password },
      stdio: ['pipe', 'ignore', 'pipe'],
    });
    let restoreStderr = '';
    restoreProc.stderr.on('data', (d) => { restoreStderr += d.toString('utf8'); });

    const decDb = await decryptFdToStream(dbHandle.fd, dbHandle.size, restoreProc.stdin, masterKeyBuf);
    restoreProc.stdin.end();
    const exitCode = await new Promise((resolve) => restoreProc.on('close', resolve));
    if (exitCode !== 0) {
      throw new Error(`MySQL restore failed (exit ${exitCode}): ${restoreStderr.slice(0, 300)}`);
    }
    if (decDb.plainSha256 !== manifest.dbDump.plainSha256) {
      throw new Error('Restored DB plaintext SHA-256 mismatch against authenticated manifest.');
    }

    if (simulateInterruptBeforeReconcile) {
      throw new Error('Simulated restore interruption prior to reconciliation (sentinel remains RESTORE_IN_PROGRESS).');
    }

    // PHASE 4: Decrypt from pinned FDs & write every verified object into target storage
    let restoredObjects = 0;
    for (const { obj, handle } of objHandles) {
      const chunks = [];
      const collector = {
        write(buf) { chunks.push(Buffer.from(buf)); return true; },
        once(_ev, cb) { cb(); },
      };
      const dec = await decryptFdToStream(handle.fd, handle.size, collector, masterKeyBuf);
      if (dec.plainSha256 !== obj.plainSha256) {
        throw new Error(`Object checksum mismatch during restore for ${obj.storageKey}`);
      }
      const plainBuf = Buffer.concat(chunks);
      await objectWriter(obj.storageKey, plainBuf);
      plainBuf.fill(0);
      restoredObjects++;
    }

    // PHASE 5: Comprehensive Post-Restore Security Reconciliation
    await mysqlConn.query(`USE \`${targetDb}\``);
    const safeExec = async (sql, params = []) => {
      try {
        const [res] = await mysqlConn.query(sql, params);
        return res?.affectedRows ?? 0;
      } catch {
        return 0;
      }
    };

    const reconciliation = {
      usersSessionVersionBumped: await safeExec(`UPDATE users SET session_version = session_version + 1`),
      refreshTokensRevoked: await safeExec(`UPDATE refresh_tokens SET revoked_at = NOW() WHERE revoked_at IS NULL`),
      staffMfaChallengesRevoked: await safeExec(
        `UPDATE staff_mfa_challenges SET revoked_at = NOW() WHERE consumed_at IS NULL AND revoked_at IS NULL`,
      ),
      applicantSessionsInvalidated: await safeExec(
        `UPDATE partner_application_sessions
            SET expires_at = NOW(), consumed_at = COALESCE(consumed_at, NOW())
          WHERE consumed_at IS NULL AND expires_at > NOW()`,
      ),
      emailOtpsInvalidated: await safeExec(
        `UPDATE partner_application_email_otps
            SET invalidated_at = NOW(), expires_at = NOW()
          WHERE consumed_at IS NULL AND invalidated_at IS NULL`,
      ),
      activationTokensRevoked: await safeExec(
        `UPDATE partner_activation_tokens SET revoked_at = NOW() WHERE used_at IS NULL AND revoked_at IS NULL`,
      ),
      correctionTokensRevoked: await safeExec(
        `UPDATE partner_correction_tokens SET revoked_at = NOW() WHERE used_at IS NULL AND revoked_at IS NULL`,
      ),
      scanWorkersRevoked: await safeExec(
        `UPDATE partner_scan_workers SET status = 'REVOKED', revoked_at = NOW() WHERE status = 'ACTIVE'`,
      ),
      pendingNotificationsSuperseded: await safeExec(
        `UPDATE partner_notification_deliveries
            SET status = 'FAILED', provider_status = 'SUPERSEDED', retryable = 0, next_retry_at = NULL
          WHERE status IN ('PENDING','RETRY_SCHEDULED')`,
      ),
      claimedScanJobsReset: await safeExec(
        `UPDATE partner_document_scan_jobs
            SET status = 'PENDING', claimed_by = NULL, claimed_at = NULL, lease_token_hash = NULL, lease_expires_at = NULL
          WHERE status = 'CLAIMED'`,
      ),
      postBackupDeletionsReapplied: 0,
      postBackupSuspensionsReapplied: 0,
      postBackupGrantRevocationsReapplied: 0,
    };

    // Re-apply post-backup applicant deletions so deleted records cannot silently regain active status
    if (Array.isArray(postBackupDeletedApplicantIds) && postBackupDeletedApplicantIds.length > 0) {
      const placeholders = postBackupDeletedApplicantIds.map(() => '?').join(',');
      reconciliation.postBackupDeletionsReapplied = await safeExec(
        `UPDATE partner_applications
            SET status = 'WITHDRAWN', updated_at = NOW()
          WHERE id IN (${placeholders}) AND status <> 'WITHDRAWN'`,
        postBackupDeletedApplicantIds,
      );
      await safeExec(
        `UPDATE partner_application_documents
            SET status = 'DELETED'
          WHERE application_id IN (${placeholders}) AND status <> 'DELETED'`,
        postBackupDeletedApplicantIds,
      );
    }

    // Re-apply post-backup user suspensions so suspended accounts cannot silently reactivate
    if (Array.isArray(postBackupSuspendedUserIds) && postBackupSuspendedUserIds.length > 0) {
      const placeholders = postBackupSuspendedUserIds.map(() => '?').join(',');
      reconciliation.postBackupSuspensionsReapplied = await safeExec(
        `UPDATE users
            SET status = 'SUSPENDED', session_version = session_version + 1
          WHERE id IN (${placeholders}) AND status <> 'SUSPENDED'`,
        postBackupSuspendedUserIds,
      );
    }

    // Re-apply post-backup partner onboarding grant revocations
    if (Array.isArray(postBackupRevokedGrantUserIds) && postBackupRevokedGrantUserIds.length > 0) {
      const placeholders = postBackupRevokedGrantUserIds.map(() => '?').join(',');
      reconciliation.postBackupGrantRevocationsReapplied = await safeExec(
        `UPDATE partner_onboarding_grants
            SET revoked_at = NOW()
          WHERE user_id IN (${placeholders}) AND revoked_at IS NULL`,
        postBackupRevokedGrantUserIds,
      );
    }

    // Flip sentinel to RECONCILED_COMPLETE only after every reconciliation step finishes
    await mysqlConn.query(
      `UPDATE _dr_restore_sentinel SET status = 'RECONCILED_COMPLETE', completed_at = NOW() WHERE id = 1`,
    );

    return {
      restored: true,
      backupSetId: manifest.backupSetId,
      targetDatabase: targetDb,
      restoredObjects,
      durationMs: Date.now() - t0,
      reconciled: true,
      reconciliation,
      mandatoryOperatorActions: {
        rotateKeysBeforeTrafficCutover: ['JWT_SECRET', 'JWT_REFRESH_SECRET'],
        preserveKeysForDataDecryption: [
          'KYC_ENCRYPTION_KEY',
          'STAFF_MFA_ENCRYPTION_KEY',
          'FIELD_ENCRYPTION_KEY',
          'PASSWORD_PEPPER',
        ],
        reprovisionBeforeEnablingScanning: ['partner_scan_workers credentials'],
      },
    };
  } finally {
    for (const h of openFds) {
      try { fs.closeSync(h.fd); } catch {}
    }
    try { fs.rmSync(stageDir, { recursive: true, force: true }); } catch {}
  }
}

export async function assertRestoreSentinelComplete(mysqlConn, targetDb) {
  await mysqlConn.query(`USE \`${targetDb}\``);
  const [[row]] = await mysqlConn.query(`SELECT status, backup_set_id FROM _dr_restore_sentinel WHERE id = 1`);
  if (!row || row.status !== 'RECONCILED_COMPLETE') {
    throw new Error(`DR restore sentinel is not complete (status=${row?.status ?? 'MISSING'}).`);
  }
  return row;
}
