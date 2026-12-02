import * as fs from 'fs';
import * as path from 'path';
import * as readline from 'readline/promises';
import { stdin as input, stdout as output } from 'process';
import * as mysql from 'mysql2/promise';
import { LocalDriver, S3Driver, StorageDriver } from '../modules/storage/storage.service';
import {
  PartnerProvisioningService,
  ProvisioningConn,
  ProvisioningDb,
  validateProvisioningEnv,
} from '../modules/auth/partner-provisioning.service';
import { resolveDbConnectTimeoutMs } from '../config/configuration';

export interface CleanupActor {
  id: number;
  role: string;
}

export interface OrphanCleanupOptions {
  dryRun: boolean;
  graceMinutes: number;
  limit: number;
  actor?: CleanupActor;
}

export interface OrphanCleanupSummary {
  dryRun: boolean;
  candidates: number;
  deleted: number;
  skippedReferenced: number;
  failed: number;
  reconcilePending: number;
  keys: string[];
}

export interface CleanupTargetCheckInput {
  configuredDbHost: string;
  configuredDbPort: number;
  configuredDbName: string;
  liveDbName: string;
  liveDbHostname?: string;
  driverName: 'LOCAL' | 'S3';
  configuredStorageTarget: string;
  configuredS3Endpoint?: string;
  expectedDbHost?: string;
  expectedDbPort?: number | string;
  expectedDb?: string;
  expectedStorageDriver?: string;
  expectedStorage?: string;
  expectedS3Endpoint?: string;
}

function normalizeEndpoint(raw?: string): string {
  return (raw ?? '').trim().replace(/\/+$/, '').toLowerCase();
}

/**
 * SEC-8F3D-03 / SEC-8F3F-04: Positively verifies database server (host + port + DB name)
 * and storage target (driver + canonical LOCAL root or S3 bucket + endpoint) before any
 * destructive orphan-media cleanup. Refuses missing or mismatched identifiers.
 * Note: does not assume a managed MySQL host's internal `@@hostname` equals its public DNS.
 */
export function verifyCleanupTarget(target: CleanupTargetCheckInput): void {
  const expDbHost = (target.expectedDbHost ?? '').trim().toLowerCase();
  const expDbPortRaw = target.expectedDbPort !== undefined ? String(target.expectedDbPort).trim() : '';
  const expDbPort = Number(expDbPortRaw);
  const expDb = (target.expectedDb ?? '').trim();
  const expDriver = (target.expectedStorageDriver ?? '').trim().toUpperCase();
  const expStorage = (target.expectedStorage ?? '').trim();

  if (!expDbHost) {
    throw new Error('FATAL: --expected-db-host=<hostname> is required for --apply cleanup.');
  }
  if (!expDbPortRaw || !Number.isInteger(expDbPort) || expDbPort <= 0) {
    throw new Error('FATAL: --expected-db-port=<port> is required for --apply cleanup.');
  }
  if (!expDb) {
    throw new Error('FATAL: --expected-db=<dbName> is required for --apply cleanup.');
  }
  if (expDriver !== 'LOCAL' && expDriver !== 'S3') {
    throw new Error('FATAL: --expected-storage-driver=<LOCAL|S3> is required for --apply cleanup.');
  }
  if (!expStorage) {
    throw new Error(
      `FATAL: --expected-storage=<${target.driverName === 'S3' ? 'bucketName' : 'canonicalLocalRoot'}> is required for --apply cleanup.`,
    );
  }
  if (!target.configuredDbHost || !target.configuredDbName || !target.liveDbName) {
    throw new Error('FATAL: Unable to verify active database identity.');
  }
  if (target.configuredDbHost.trim().toLowerCase() !== expDbHost) {
    throw new Error(
      `FATAL: Database host mismatch — expected "${expDbHost}", configured "${target.configuredDbHost}".`,
    );
  }
  if (Number(target.configuredDbPort) !== expDbPort) {
    throw new Error(
      `FATAL: Database port mismatch — expected "${expDbPort}", configured "${target.configuredDbPort}".`,
    );
  }
  if (target.configuredDbName !== target.liveDbName || target.liveDbName !== expDb) {
    throw new Error(
      `FATAL: Database target mismatch — expected "${expDb}", configured "${target.configuredDbName}", live "${target.liveDbName}".`,
    );
  }
  if (target.driverName !== expDriver) {
    throw new Error(
      `FATAL: Storage driver mismatch — expected "${expDriver}", configured "${target.driverName}".`,
    );
  }

  if (target.driverName === 'S3') {
    if (!target.configuredStorageTarget || target.configuredStorageTarget !== expStorage) {
      throw new Error(
        `FATAL: S3 bucket mismatch — expected "${expStorage}", configured "${target.configuredStorageTarget || '(missing)'}".`,
      );
    }
    const expEndpoint = normalizeEndpoint(target.expectedS3Endpoint);
    const actualEndpoint = normalizeEndpoint(target.configuredS3Endpoint);
    if (!expEndpoint) {
      throw new Error('FATAL: --expected-s3-endpoint=<url> is required for S3 --apply cleanup.');
    }
    if (!actualEndpoint || actualEndpoint !== expEndpoint) {
      throw new Error(
        `FATAL: S3 endpoint mismatch — expected "${expEndpoint}", configured "${actualEndpoint || '(missing)'}".`,
      );
    }
  } else {
    const actualCanonical = path.resolve(target.configuredStorageTarget);
    const expectedCanonical = path.resolve(expStorage);
    const same =
      process.platform === 'win32'
        ? actualCanonical.toLowerCase() === expectedCanonical.toLowerCase()
        : actualCanonical === expectedCanonical;
    if (!same) {
      throw new Error(
        `FATAL: Local storage root mismatch — expected "${expectedCanonical}", configured "${actualCanonical}".`,
      );
    }
  }
}

async function recordFailureAudit(
  pool: mysql.Pool,
  actor: CleanupActor | undefined,
  uploadId: number,
  metadata: Record<string, unknown>,
): Promise<void> {
  try {
    await pool.execute(
      `INSERT INTO audit_logs (actor_id, actor_role, action, object_type, object_id, result, metadata)
       VALUES (?, ?, 'storage.orphan_media_delete_failed', 'partner_media_upload', ?, 'FAILURE', ?)`,
      [actor?.id ?? null, actor?.role ?? 'SYSTEM', uploadId, JSON.stringify(metadata)],
    );
  } catch {
    // Best-effort failure audit; never mask primary cleanup handling.
  }
}

/**
 * SEC-8F2-08 / SEC-8F3D-03: Safe, auditable orphan photograph cleanup for `partner_media_uploads`.
 *
 * - Dry-run by default (`dryRun: true`).
 * - Only targets rows that are DETACHED or (PENDING/EXPIRED past `expires_at + graceMinutes`)
 *   AND have zero active references in `property_images` (preserving archived property photos).
 * - Locks each `partner_media_uploads` row `FOR UPDATE` and re-verifies `property_images`
 *   before deleting the physical object, preventing races with concurrent `attachImage()`.
 * - Explicitly separates physical deletion failures from post-delete DB commit failures:
 *   a DB rollback CANNOT restore an already-deleted physical object; both failure classes
 *   are recorded in `audit_logs` and remain safely idempotent on retry.
 */
export async function runOrphanMediaCleanup(
  pool: mysql.Pool,
  driver: StorageDriver,
  options: OrphanCleanupOptions,
): Promise<OrphanCleanupSummary> {
  const summary: OrphanCleanupSummary = {
    dryRun: options.dryRun,
    candidates: 0,
    deleted: 0,
    skippedReferenced: 0,
    failed: 0,
    reconcilePending: 0,
    keys: [],
  };

  const [rows] = await pool.query<any[]>(
    `SELECT pmu.id, pmu.storage_key, pmu.status, pmu.expires_at
       FROM partner_media_uploads pmu
      WHERE (
              pmu.status = 'DETACHED'
              OR (pmu.status IN ('PENDING', 'EXPIRED') AND pmu.expires_at < DATE_SUB(NOW(), INTERVAL ? MINUTE))
            )
        AND NOT EXISTS (
              SELECT 1 FROM property_images pi WHERE pi.storage_key = pmu.storage_key
            )
      ORDER BY pmu.id ASC
      LIMIT ?`,
    [options.graceMinutes, options.limit],
  );

  summary.candidates = rows.length;
  summary.keys = rows.map((r) => r.storage_key);
  if (options.dryRun || rows.length === 0) {
    return summary;
  }

  for (const row of rows) {
    const conn = await pool.getConnection();
    let physicalDeleted = false;
    let lockedStorageKey = String(row.storage_key);
    let previousStatus = String(row.status);

    try {
      await conn.beginTransaction();
      const [lockedRows] = await conn.query<any[]>(
        `SELECT id, storage_key, status, expires_at
           FROM partner_media_uploads
          WHERE id = ?
          FOR UPDATE`,
        [row.id],
      );
      const locked = lockedRows?.[0];
      if (!locked || locked.status === 'ATTACHED' || locked.status === 'DELETED') {
        await conn.rollback();
        summary.skippedReferenced += 1;
        continue;
      }
      lockedStorageKey = String(locked.storage_key);
      previousStatus = String(locked.status);

      const [refRows] = await conn.query<any[]>(
        'SELECT id FROM property_images WHERE storage_key = ? LIMIT 1',
        [lockedStorageKey],
      );
      if (refRows.length > 0) {
        await conn.rollback();
        summary.skippedReferenced += 1;
        continue;
      }

      if (locked.status === 'PENDING') {
        await conn.execute("UPDATE partner_media_uploads SET status = 'EXPIRED' WHERE id = ?", [locked.id]);
      }

      // Physical deletion (idempotent for already-missing objects in LocalDriver & S3Driver).
      await driver.remove(lockedStorageKey);
      physicalDeleted = true;

      await conn.execute(
        "UPDATE partner_media_uploads SET status = 'DELETED', deleted_at = NOW() WHERE id = ?",
        [locked.id],
      );
      await conn.execute(
        `INSERT INTO audit_logs (actor_id, actor_role, action, object_type, object_id, result, metadata)
         VALUES (?, ?, 'storage.orphan_media_deleted', 'partner_media_upload', ?, 'SUCCESS', ?)`,
        [
          options.actor?.id ?? null,
          options.actor?.role ?? 'SYSTEM',
          locked.id,
          JSON.stringify({ storageKey: lockedStorageKey, previousStatus }),
        ],
      );
      await conn.commit();
      summary.deleted += 1;
    } catch (err: any) {
      await conn.rollback().catch(() => undefined);
      summary.failed += 1;
      if (physicalDeleted) {
        // Physical object was already removed before DB update/commit failed.
        // Re-running cleanup is safe and idempotent to finish marking DELETED.
        summary.reconcilePending += 1;
      }
      await recordFailureAudit(pool, options.actor, Number(row.id), {
        storageKey: lockedStorageKey,
        previousStatus,
        physicalDeletedBeforeDbFailure: physicalDeleted,
        errorCode: err?.code ?? err?.name ?? 'CLEANUP_ERROR',
      });
    } finally {
      conn.release();
    }
  }

  return summary;
}

function createMysqlAdapter(pool: mysql.Pool): ProvisioningDb {
  return {
    async query<T = any>(sql: string, params: unknown[] = []): Promise<T[]> {
      const [rows] = await pool.query(sql, params as any[]);
      return rows as T[];
    },
    async one<T = any>(sql: string, params: unknown[] = []): Promise<T | null> {
      const [rows] = await pool.query(sql, params as any[]);
      return (rows as T[])[0] ?? null;
    },
    async execute(sql: string, params: unknown[] = []): Promise<any> {
      const [res] = await pool.execute(sql, params as any[]);
      return res;
    },
    async transaction<T>(fn: (conn: ProvisioningConn) => Promise<T>): Promise<T> {
      const conn = await pool.getConnection();
      await conn.beginTransaction();
      try {
        const result = await fn(conn as unknown as ProvisioningConn);
        await conn.commit();
        return result;
      } catch (err) {
        await conn.rollback();
        throw err;
      } finally {
        conn.release();
      }
    },
  };
}

interface Prompter {
  question(promptText: string): Promise<string>;
  password(promptText: string): Promise<string>;
  close(): void;
}

function createPrompter(): Prompter {
  if (!input.isTTY) {
    const queue: string[] = [];
    const waiters: Array<(line: string) => void> = [];
    let closed = false;
    const rl = readline.createInterface({ input, crlfDelay: Infinity });
    rl.on('line', (line) => {
      if (waiters.length > 0) waiters.shift()!(line);
      else queue.push(line);
    });
    rl.on('close', () => {
      closed = true;
      while (waiters.length > 0) waiters.shift()!('');
    });
    const nextLine = (promptText: string): Promise<string> => {
      output.write(promptText);
      if (queue.length > 0) return Promise.resolve(queue.shift()!);
      if (closed) return Promise.resolve('');
      return new Promise<string>((resolve) => waiters.push(resolve));
    };
    return { question: nextLine, password: nextLine, close: () => rl.close() };
  }

  const rl = readline.createInterface({ input, output });
  return {
    question: (promptText: string) => rl.question(promptText),
    password: (promptText: string) => {
      if (typeof (input as any).setRawMode !== 'function') {
        return rl.question(promptText).then((v) => v.trim());
      }
      rl.pause();
      output.write(promptText);
      return new Promise<string>((resolve, reject) => {
        let value = '';
        const stdin = input as NodeJS.ReadStream;
        const prevRaw = stdin.isRaw;
        stdin.setRawMode(true);
        stdin.resume();
        const cleanup = () => {
          stdin.removeListener('data', onData);
          stdin.setRawMode(Boolean(prevRaw));
          rl.resume();
        };
        const onData = (chunk: Buffer) => {
          for (const ch of chunk.toString('utf8')) {
            if (ch === '\u0003') {
              cleanup();
              output.write('\n');
              reject(new Error('Aborted by operator.'));
              return;
            }
            if (ch === '\r' || ch === '\n') {
              cleanup();
              output.write('\n');
              resolve(value);
              return;
            }
            if (ch === '\u007f' || ch === '\b') {
              if (value.length > 0) {
                value = value.slice(0, -1);
                output.write('\b \b');
              }
            } else if (ch >= ' ') {
              value += ch;
              output.write('*');
            }
          }
        };
        stdin.on('data', onData);
      });
    },
    close: () => rl.close(),
  };
}

function getArgValue(prefix: string): string | undefined {
  const found = process.argv.find((a) => a.startsWith(prefix));
  return found ? found.slice(prefix.length) : undefined;
}

async function main() {
  if (process.argv.slice(2).some((arg) => /password|secret|pepper/i.test(arg))) {
    throw new Error('FATAL: Never pass passwords or secrets via command-line arguments.');
  }

  const apply = process.argv.includes('--apply');
  const graceRaw = getArgValue('--grace-minutes=');
  const graceMinutes = graceRaw !== undefined ? Math.max(0, parseInt(graceRaw, 10) || 60) : 60;
  const limitRaw = getArgValue('--limit=');
  const limit = limitRaw !== undefined ? Math.max(1, Math.min(500, parseInt(limitRaw, 10) || 100)) : 100;
  const expectedDbHost = getArgValue('--expected-db-host=');
  const expectedDbPort = getArgValue('--expected-db-port=');
  const expectedDb = getArgValue('--expected-db=');
  const expectedStorageDriver = getArgValue('--expected-storage-driver=');
  const expectedStorage = getArgValue('--expected-storage=');
  const expectedS3Endpoint = getArgValue('--expected-s3-endpoint=');

  const envConfig = validateProvisioningEnv(process.env);
  const configuredDbPort = Number(process.env.DB_PORT || 3306);
  const driverName = (process.env.STORAGE_DRIVER || 'LOCAL').toUpperCase() === 'S3' ? 'S3' : 'LOCAL';
  const configuredS3Endpoint = process.env.S3_ENDPOINT || '';
  const configuredStorageTarget =
    driverName === 'S3'
      ? process.env.S3_BUCKET || ''
      : path.resolve(process.env.STORAGE_LOCAL_ROOT || '/var/lib/odibrick/storage');
  const storageDisplay =
    driverName === 'S3'
      ? `S3 bucket "${configuredStorageTarget || '(missing)'}" (endpoint: ${configuredS3Endpoint || '(missing)'})`
      : `LOCAL root "${configuredStorageTarget}"`;

  console.log('\n=== ODIBRICK ORPHAN MEDIA CLEANUP ===');
  console.log(`Mode            : ${apply ? 'APPLY (DELETES ORPHAN OBJECTS)' : 'DRY-RUN (read-only)'}`);
  console.log(`Target Database : ${envConfig.dbName} (host: ${envConfig.dbHost}:${process.env.DB_PORT || 3306})`);
  console.log(`Storage Target  : ${storageDisplay}`);
  console.log(`Grace Period    : ${graceMinutes} minute(s) | Limit: ${limit}`);
  console.log('=====================================\n');

  const driver: StorageDriver =
    driverName === 'S3'
      ? new S3Driver({
          bucket: process.env.S3_BUCKET || '',
          region: process.env.S3_REGION || process.env.AWS_REGION || 'auto',
          accessKeyId: process.env.S3_ACCESS_KEY || process.env.AWS_ACCESS_KEY_ID || undefined,
          secretAccessKey: process.env.S3_SECRET_KEY || process.env.AWS_SECRET_ACCESS_KEY || undefined,
          endpoint: process.env.S3_ENDPOINT || undefined,
          forcePathStyle: process.env.S3_FORCE_PATH_STYLE === 'true' || process.env.S3_FORCE_PATH_STYLE === '1',
        })
      : new LocalDriver(configuredStorageTarget, {
          strictSingleRoot: true,
        });

  const ca =
    process.env.DB_SSL_CA_CERT ||
    (process.env.DB_SSL_CA && fs.existsSync(process.env.DB_SSL_CA)
      ? fs.readFileSync(process.env.DB_SSL_CA, 'utf8')
      : undefined);
  const ssl =
    process.env.DB_SSL === 'true' || process.env.DB_SSL === '1'
      ? { minVersion: 'TLSv1.2' as const, rejectUnauthorized: true, verifyIdentity: true, ...(ca ? { ca } : {}) }
      : undefined;

  const connectTimeout = resolveDbConnectTimeoutMs(process.env.DB_CONNECT_TIMEOUT_MS);
  const pool = mysql.createPool({
    host: envConfig.dbHost,
    port: Number(process.env.DB_PORT || 3306),
    user: envConfig.dbUser,
    password: process.env.DB_PASSWORD ?? '',
    database: envConfig.dbName,
    ssl,
    connectTimeout,
    connectionLimit: 4,
  });

  const rl = createPrompter();
  try {
    let actor: CleanupActor | undefined;

    if (apply) {
      // 1. Positive live DB server + database + storage target verification (cannot be bypassed by --yes).
      const [dbRows] = await pool.query<any[]>('SELECT DATABASE() AS db, @@hostname AS serverHost, @@port AS serverPort');
      const liveDbName = String(dbRows?.[0]?.db ?? '');
      const liveDbHostname = String(dbRows?.[0]?.serverHost ?? '');
      console.log(`Live DB Server  : ${liveDbHostname || '(unknown)'} (internal port: ${dbRows?.[0]?.serverPort ?? '?'})`);
      verifyCleanupTarget({
        configuredDbHost: envConfig.dbHost,
        configuredDbPort,
        configuredDbName: envConfig.dbName,
        liveDbName,
        liveDbHostname,
        driverName,
        configuredStorageTarget,
        configuredS3Endpoint,
        expectedDbHost,
        expectedDbPort,
        expectedDb,
        expectedStorageDriver,
        expectedStorage,
        expectedS3Endpoint,
      });

      // 2. Require active SUPER_ADMIN Argon2id authentication (cannot be bypassed by --yes).
      const adminEmail = await rl.question('Super Admin email: ');
      const adminPassword = await rl.password('Super Admin password: ');
      const provisioning = new PartnerProvisioningService(createMysqlAdapter(pool), envConfig);
      const admin = await provisioning.authenticateAdminActor(adminEmail, adminPassword);
      if (admin.role !== 'SUPER_ADMIN') {
        throw new Error('FATAL: Active SUPER_ADMIN authorization is required for destructive storage cleanup.');
      }
      actor = { id: admin.id, role: admin.role };

      // 3. Explicit interactive confirmation.
      const answer = (
        await rl.question(`Delete eligible orphaned media in ${storageDisplay} (DB "${liveDbName}")? (type YES to confirm): `)
      ).trim();
      if (answer !== 'YES') {
        console.log('Aborted.');
        return;
      }
    }

    const result = await runOrphanMediaCleanup(pool, driver, {
      dryRun: !apply,
      graceMinutes,
      limit,
      actor,
    });
    console.log('Cleanup result:', JSON.stringify(result, null, 2));
  } finally {
    rl.close();
    await pool.end();
  }
}

if (require.main === module) {
  main().catch((err) => {
    console.error(err?.message ?? err);
    process.exit(1);
  });
}
