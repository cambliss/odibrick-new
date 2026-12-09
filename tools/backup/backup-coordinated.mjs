#!/usr/bin/env node
/**
 * Odibrick Coordinated Encrypted Database + Object Storage Backup (Phase 9D.5 / 9D.6 Hardened)
 *
 * - Single-instance lockfile with stale-PID lock recovery prevents concurrent backup races
 *   without permanently wedging after an abrupt host crash.
 * - Pre-flight disk-space check prevents partial fills.
 * - Streams a single MySQL 8.4 transactional snapshot (`--single-transaction --complete-insert
 *   --skip-extended-insert`) directly into AES-256-GCM (zero plaintext SQL on disk).
 * - Derives schema_migrations AND referenced/excluded object inventories directly from that
 *   EXACT same transactional SQL dump stream (zero two-connection snapshot skew!).
 * - Explicitly accounts for deliberately excluded INFECTED, DELETED, and ORPHANED objects
 *   inside the HMAC-SHA256 authenticated manifest.
 * - Uses MYSQL_PWD env (never exposes DB password in CLI args or logs).
 * - Enforces restricted file permissions (0600 / owner-only ACL) on archives and manifests.
 * - Marks backup INCOMPLETE and fails closed on any missing or SHA-256-mismatched object.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { PassThrough } from 'node:stream';
import { spawn } from 'node:child_process';
import {
  ENCRYPTION_FORMAT,
  decryptFileToStream,
  encryptStreamToFile,
  restrictFilePermissions,
  signManifest,
  verifyManifest,
} from './backup-crypto.mjs';

function isProcessAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === 'EPERM';
  }
}

export function acquireLock(lockPath, { staleLockMs = 6 * 3600 * 1000 } = {}) {
  fs.mkdirSync(path.dirname(lockPath), { recursive: true });
  const tryCreate = () => {
    const fd = fs.openSync(lockPath, 'wx', 0o600);
    fs.writeSync(fd, JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() }) + '\n');
    fs.closeSync(fd);
    restrictFilePermissions(lockPath);
  };

  try {
    tryCreate();
  } catch (err) {
    if (err?.code !== 'EEXIST') throw err;
    // Inspect existing lock for stale PID / expired lock recovery
    let staleRecovered = false;
    try {
      const raw = fs.readFileSync(lockPath, 'utf8');
      const parsed = JSON.parse(raw);
      const ageMs = parsed?.startedAt ? Date.now() - new Date(parsed.startedAt).getTime() : Infinity;
      const alive = isProcessAlive(Number(parsed?.pid));
      if (!alive || ageMs > staleLockMs) {
        fs.rmSync(lockPath, { force: true });
        tryCreate();
        staleRecovered = true;
      }
    } catch {
      // Unparseable or vanished lock; fail closed unless removed
    }
    if (!staleRecovered) {
      throw new Error(`Concurrent backup already running (lock exists: ${lockPath}).`);
    }
  }

  return () => {
    try { fs.rmSync(lockPath, { force: true }); } catch {}
  };
}

function assertMinimumDiskSpace(targetDir, minFreeMb) {
  fs.mkdirSync(targetDir, { recursive: true });
  if (typeof fs.statfsSync === 'function') {
    const st = fs.statfsSync(targetDir);
    const freeMb = Math.floor((Number(st.bavail) * Number(st.bsize)) / (1024 * 1024));
    if (freeMb < minFreeMb) {
      throw new Error(`Insufficient disk space: ${freeMb} MiB free < required ${minFreeMb} MiB.`);
    }
    return freeMb;
  }
  return null;
}

/**
 * Parses a single-row MySQL `VALUES (...)` tuple from `--complete-insert --skip-extended-insert`.
 */
function parseSqlValuesTuple(tupleStr) {
  const values = [];
  let i = 0;
  const n = tupleStr.length;
  while (i < n) {
    while (i < n && (tupleStr[i] === ' ' || tupleStr[i] === '\t')) i++;
    if (i >= n) break;
    if (tupleStr[i] === "'") {
      i++;
      let out = '';
      while (i < n) {
        const ch = tupleStr[i];
        if (ch === '\\' && i + 1 < n) {
          const next = tupleStr[i + 1];
          if (next === 'n') out += '\n';
          else if (next === 'r') out += '\r';
          else if (next === 't') out += '\t';
          else if (next === '0') out += '\0';
          else out += next;
          i += 2;
        } else if (ch === "'" && tupleStr[i + 1] === "'") {
          out += "'";
          i += 2;
        } else if (ch === "'") {
          i++;
          break;
        } else {
          out += ch;
          i++;
        }
      }
      values.push(out);
      while (i < n && tupleStr[i] !== ',') i++;
      if (tupleStr[i] === ',') i++;
    } else {
      let start = i;
      while (i < n && tupleStr[i] !== ',') i++;
      const token = tupleStr.slice(start, i).trim();
      if (token.toUpperCase() === 'NULL') values.push(null);
      else if (/^-?\d+(\.\d+)?$/.test(token)) values.push(Number(token));
      else values.push(token);
      if (tupleStr[i] === ',') i++;
    }
  }
  return values;
}

/**
 * Extracts rows for target tables directly from the streaming mysqldump output so the
 * object inventory and migration checksums come from the EXACT same transactional snapshot.
 */
function createDumpInventoryExtractor() {
  const TARGET_TABLES = new Set([
    'schema_migrations',
    'property_images',
    'partner_application_documents',
  ]);
  const rowsByTable = {
    schema_migrations: [],
    property_images: [],
    partner_application_documents: [],
  };
  let lineBuf = '';

  const processLine = (line) => {
    if (!line.startsWith('INSERT INTO `')) return;
    const match = /^INSERT INTO `([^`]+)` \(([^)]+)\) VALUES \((.*)\);$/.exec(line);
    if (!match) return;
    const table = match[1];
    if (!TARGET_TABLES.has(table)) return;
    const cols = match[2].split(',').map((c) => c.trim().replace(/^`|`$/g, ''));
    const vals = parseSqlValuesTuple(match[3]);
    const row = {};
    for (let i = 0; i < cols.length; i++) {
      row[cols[i]] = vals[i] ?? null;
    }
    rowsByTable[table].push(row);
  };

  return {
    onChunk(chunk) {
      lineBuf += chunk.toString('utf8');
      let nlIdx;
      while ((nlIdx = lineBuf.indexOf('\n')) !== -1) {
        const line = lineBuf.slice(0, nlIdx).replace(/\r$/, '');
        lineBuf = lineBuf.slice(nlIdx + 1);
        processLine(line);
      }
    },
    finish() {
      if (lineBuf.trim()) processLine(lineBuf.replace(/\r$/, ''));
      return rowsByTable;
    },
  };
}

/**
 * Runs a coordinated encrypted DB + object backup.
 */
export async function runCoordinatedBackup(opts) {
  const {
    environment,
    backupRoot,
    masterKeyBuf,
    dbConfig,
    objectReader,
    minFreeMb = 256,
    staleLockMs = 6 * 3600 * 1000,
    useDockerMysqldump = true,
  } = opts;

  if (!environment || !backupRoot || !masterKeyBuf || !dbConfig?.database || !objectReader) {
    throw new Error('environment, backupRoot, masterKeyBuf, dbConfig, and objectReader are required.');
  }

  const lockPath = path.join(backupRoot, '.backup.lock');
  const releaseLock = acquireLock(lockPath, { staleLockMs });

  const startedAt = new Date().toISOString();
  const t0 = Date.now();
  const backupSetId = `${environment}-${startedAt.replace(/[:.]/g, '-')}-${crypto.randomBytes(3).toString('hex')}`;
  const setDir = path.join(backupRoot, backupSetId);

  try {
    assertMinimumDiskSpace(backupRoot, minFreeMb);
    fs.mkdirSync(path.join(setDir, 'objects'), { recursive: true, mode: 0o700 });

    // 1. Stream MySQL 8.4 transactional snapshot directly into AES-256-GCM (zero plaintext SQL on disk!)
    //    Simultaneously extract schema_migrations and referenced/excluded object inventory from that EXACT dump stream.
    const dbEncPath = path.join(setDir, 'db.sql.enc');
    const host = dbConfig.host || '127.0.0.1';
    const isRemote = host !== '127.0.0.1' && host !== 'localhost';
    const dumpUser = host.endsWith('.db.enzonic.com') ? `${dbConfig.user}.${host.split('.')[0]}` : dbConfig.user;

    const dockerHost = host === '127.0.0.1' || host === 'localhost' ? 'host.docker.internal' : host;
    const dumpArgs = useDockerMysqldump
      ? [
          'run', '--rm',
          '-e', 'MYSQL_PWD',
          '--entrypoint', 'mysqldump',
          'mysql:8.4',
          '-h', dockerHost,
          '-P', String(dbConfig.port || 3306),
          '-u', dumpUser,
          ...(isRemote ? ['--ssl-mode=VERIFY_IDENTITY', '--ssl-ca=/etc/pki/tls/certs/ca-bundle.crt'] : ['--ssl-mode=DISABLED']),
          '--single-transaction',
          '--complete-insert',
          '--skip-extended-insert',
          '--quick',
          '--no-tablespaces',
          '--set-gtid-purged=OFF',
          '--routines',
          '--triggers',
          '--events',
          dbConfig.database,
        ]
      : [
          '-h', host,
          '-P', String(dbConfig.port || 3306),
          '-u', dumpUser,
          '--single-transaction',
          '--complete-insert',
          '--skip-extended-insert',
          '--quick',
          '--no-tablespaces',
          '--set-gtid-purged=OFF',
          '--routines',
          '--triggers',
          '--events',
          dbConfig.database,
        ];

    const dumpProc = spawn(useDockerMysqldump ? 'docker' : 'mysqldump', dumpArgs, {
      env: { ...process.env, MYSQL_PWD: dbConfig.password },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let dumpStderr = '';
    dumpProc.stderr.on('data', (d) => { dumpStderr += d.toString('utf8'); });

    const extractor = createDumpInventoryExtractor();
    const tee = new PassThrough();
    dumpProc.stdout.on('data', (chunk) => {
      extractor.onChunk(chunk);
      if (!tee.write(chunk)) {
        dumpProc.stdout.pause();
        tee.once('drain', () => dumpProc.stdout.resume());
      }
    });
    dumpProc.stdout.on('end', () => tee.end());
    dumpProc.stdout.on('error', (e) => tee.destroy(e));

    const [dbMeta, dumpExit] = await Promise.all([
      encryptStreamToFile(tee, dbEncPath, masterKeyBuf),
      new Promise((resolve) => dumpProc.on('close', resolve)),
    ]);

    if (dumpExit !== 0 || dbMeta.plainBytes === 0) {
      throw new Error(`mysqldump failed (exit ${dumpExit}): ${dumpStderr.slice(0, 300)}`);
    }
    restrictFilePermissions(dbEncPath);

    // 2. Build snapshot-consistent migrations, referenced object inventory, and explicitly accounted exclusions
    const extracted = extractor.finish();
    const migrations = extracted.schema_migrations
      .map((r) => ({ filename: r.filename, checksum: r.checksum }))
      .sort((a, b) => String(a.filename).localeCompare(String(b.filename)));
    const schemaVersion = migrations.length ? migrations[migrations.length - 1].filename : 'unknown';

    const inventory = [];
    const excludedObjects = [];

    for (const r of extracted.property_images) {
      if (!r.storage_key) continue;
      inventory.push({
        storageKey: r.storage_key,
        sourceTable: 'property_images',
        expectedSha256: null,
        scanStatus: 'N/A',
        quarantined: false,
      });
    }

    for (const r of extracted.partner_application_documents) {
      if (!r.storage_key) continue;
      if (r.malware_scan_status === 'INFECTED') {
        excludedObjects.push({
          storageKey: r.storage_key,
          sourceTable: 'partner_application_documents',
          reason: 'INFECTED',
        });
        continue;
      }
      if (r.status === 'DELETED') {
        excludedObjects.push({
          storageKey: r.storage_key,
          sourceTable: 'partner_application_documents',
          reason: 'DELETED',
        });
        continue;
      }
      if (r.application_id === null || r.application_id === undefined) {
        excludedObjects.push({
          storageKey: r.storage_key,
          sourceTable: 'partner_application_documents',
          reason: 'ORPHANED',
        });
        continue;
      }
      inventory.push({
        storageKey: r.storage_key,
        sourceTable: 'partner_application_documents',
        expectedSha256: r.sha256 || null,
        scannedSha256: r.scanned_sha256 || null,
        scanStatus: r.malware_scan_status,
        quarantined: r.malware_scan_status !== 'CLEAN',
        lifecycleStatus: r.status,
      });
    }

    // 3. Stream & encrypt every referenced object; missing or checksum-mismatched object marks backup INCOMPLETE!
    const backedObjects = [];
    const missingOrCorrupted = [];
    for (let i = 0; i < inventory.length; i++) {
      const item = inventory[i];
      try {
        const readable = await objectReader(item.storageKey);
        const relEncPath = `objects/${String(i + 1).padStart(5, '0')}-${crypto.createHash('sha256').update(item.storageKey).digest('hex').slice(0, 16)}.enc`;
        const absEncPath = path.join(setDir, relEncPath);
        const objMeta = await encryptStreamToFile(readable, absEncPath, masterKeyBuf);
        restrictFilePermissions(absEncPath);

        if (item.expectedSha256 && objMeta.plainSha256 !== item.expectedSha256) {
          missingOrCorrupted.push({ storageKey: item.storageKey, reason: 'SHA-256 mismatch during backup' });
          continue;
        }
        backedObjects.push({
          storageKey: item.storageKey,
          sourceTable: item.sourceTable,
          encryptedFile: relEncPath,
          plainSha256: objMeta.plainSha256,
          encSha256: objMeta.encSha256,
          plainBytes: objMeta.plainBytes,
          encBytes: objMeta.encBytes,
          scanStatus: item.scanStatus,
          scannedSha256: item.scannedSha256 ?? null,
          quarantined: Boolean(item.quarantined),
        });
      } catch (err) {
        missingOrCorrupted.push({ storageKey: item.storageKey, reason: err?.message || 'Object unreadable' });
      }
    }

    const completenessStatus = missingOrCorrupted.length === 0 ? 'COMPLETE' : 'INCOMPLETE';
    const rawManifest = {
      backupSetId,
      environment,
      startedAt,
      completedAt: new Date().toISOString(),
      durationMs: Date.now() - t0,
      snapshotConsistencyModel: 'SINGLE_TRANSACTION_STREAM_DERIVED_INVENTORY',
      encryptionFormat: ENCRYPTION_FORMAT,
      keyVersion: 1,
      schemaVersion,
      migrationChecksums: migrations,
      dbDump: {
        encryptedFile: 'db.sql.enc',
        ...dbMeta,
      },
      objectCount: backedObjects.length,
      objects: backedObjects,
      excludedCount: excludedObjects.length,
      excludedObjects,
      missingOrCorrupted,
      completenessStatus,
    };

    const signedManifest = signManifest(rawManifest, masterKeyBuf);
    const manifestPath = path.join(setDir, 'manifest.json');
    fs.writeFileSync(manifestPath, JSON.stringify(signedManifest, null, 2) + '\n', { mode: 0o600 });
    restrictFilePermissions(manifestPath);

    if (completenessStatus !== 'COMPLETE') {
      throw new Error(
        `Backup ${backupSetId} marked INCOMPLETE: ${missingOrCorrupted.length} required object(s) missing or corrupted.`,
      );
    }

    // 4. Immediate post-backup cryptographic integrity verification (decrypt DB & verify manifest HMAC)
    if (!verifyManifest(signedManifest, masterKeyBuf)) {
      throw new Error('Post-backup manifest HMAC verification failed.');
    }
    const verifyDb = await decryptFileToStream(dbEncPath, null, masterKeyBuf);
    if (verifyDb.plainSha256 !== dbMeta.plainSha256 || verifyDb.encSha256 !== dbMeta.encSha256) {
      throw new Error('Post-backup DB decryption SHA-256 verification failed.');
    }

    return { setDir, manifestPath, manifest: signedManifest };
  } finally {
    releaseLock();
  }
}
