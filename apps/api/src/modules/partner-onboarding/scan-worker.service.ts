import * as crypto from 'crypto';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DatabaseService } from '../../common/database/database.service';
import { StorageService } from '../storage/storage.service';
import { parseClamAvVersionInfo } from './partner-document-scanner';

export interface AuthenticatedScanWorker {
  id: number;
  workerId: string;
  displayName: string;
}

/**
  * Private Outbound-Only KYC Scan Worker Service .
  *
  * Trust boundary:
  * Worker authentication is completely separate from applicant, partner, and staff auth.
  * Each worker has a unique revocable credential (`partner_scan_workers.secret_hash`).
  * Each claimed job receives a short-lived cryptographic `leaseToken` stored hash-only;
  * the worker can ONLY download the exact document assigned to its active lease and can
  * ONLY commit a scan result matching the lease, worker ID, and immutable SHA-256 checksum.
  * Database transactions are NEVER held open during network transfers or antivirus scanning.
  * Note: Worker authentication verifies an authorized scanning host, NOT cryptographic proof
  * of antivirus execution - compromising a worker host invalidates its scan assurance, so
  * workers must be revoked immediately if compromised.
  */
@Injectable()
export class ScanWorkerService {
  constructor(
    private readonly db: DatabaseService,
    private readonly config: ConfigService,
    private readonly storage: StorageService,
  ) {}

  isWorkerEnabled(): boolean {
    const raw = (this.config.get<string>('partnerOnboarding.scanWorkerEnabled') ?? '')
      .trim()
      .toLowerCase();
    return raw === 'true' || raw === '1';
  }

  assertWorkerEnabled(): void {
    if (!this.isWorkerEnabled()) {
      throw new NotFoundException('KYC scan worker surface is not enabled.');
    }
  }

  private sha256(val: string): string {
    return crypto.createHash('sha256').update(val).digest('hex');
  }

  private constantTimeEqualHex(aHex: string, bHex: string): boolean {
    if (!aHex || !bHex || aHex.length !== bHex.length) return false;
    return crypto.timingSafeEqual(Buffer.from(aHex, 'utf8'), Buffer.from(bHex, 'utf8'));
  }

  async authenticateWorker(
    workerIdRaw: string | undefined,
    workerKeyRaw: string | undefined,
  ): Promise<AuthenticatedScanWorker> {
    this.assertWorkerEnabled();
    const workerId = String(workerIdRaw ?? '').trim();
    const workerKey = String(workerKeyRaw ?? '').trim();
    if (!workerId || workerKey.length < 24) {
      throw new UnauthorizedException('Invalid scan worker credentials.');
    }

    const row = await this.db.one<any>(
      `SELECT id, worker_id, display_name, secret_hash, status
         FROM partner_scan_workers
        WHERE worker_id = ?
        LIMIT 1`,
      [workerId],
    );
    if (!row || row.status !== 'ACTIVE') {
      throw new UnauthorizedException('Invalid or revoked scan worker credentials.');
    }

    const suppliedHash = this.sha256(workerKey);
    if (!this.constantTimeEqualHex(row.secret_hash, suppliedHash)) {
      throw new UnauthorizedException('Invalid scan worker credentials.');
    }

    return {
      id: Number(row.id),
      workerId: row.worker_id,
      displayName: row.display_name,
    };
  }

  async recordHeartbeat(
    worker: AuthenticatedScanWorker,
    input: { engineVersion?: string; signatureVersion?: string; scannerReady?: boolean },
  ) {
    this.assertWorkerEnabled();
    const rawEngine = (input.engineVersion ?? '').trim().slice(0, 120);
    const parsed = parseClamAvVersionInfo(rawEngine, 72);
    const scannerReady =
      input.scannerReady === false ? false : Boolean(parsed && parsed.isFresh);
    const storedEngine =
      input.scannerReady === false && !rawEngine ? 'CLAMAV_UNAVAILABLE' : rawEngine || null;
    const storedSig = input.signatureVersion?.trim().slice(0, 80) || (parsed ? String(parsed.signatureVersion) : null);

    await this.db.execute(
      `UPDATE partner_scan_workers
          SET last_heartbeat_at = NOW(),
              last_engine_version = ?,
              last_signature_version = ?
        WHERE id = ?`,
      [storedEngine, storedSig, worker.id],
    );
    return {
      ok: true,
      workerId: worker.workerId,
      scannerReady,
      signatureFresh: Boolean(parsed?.isFresh),
      recordedAt: new Date().toISOString(),
    };
  }

  /**
    * Transaction-safe durable scan job enqueueing.
    * Must be called inside the caller's DB transaction so document metadata and scan job
    * persistence succeed or roll back atomically.
    * Idempotent: if an active PENDING/CLAIMED job already exists for the exact (documentId, expectedSha256),
    * backfills applicationId if needed and returns the existing jobId without creating duplicates.
    */
  async enqueueDocumentScanJobInTx(
    conn: any,
    documentId: number,
    applicationId: number | null,
    expectedSha256: string,
  ): Promise<{ jobId: number; alreadyQueued: boolean }> {
    const [existingRows]: any = await conn.query(
      `SELECT id, application_id, expected_sha256, status
         FROM partner_document_scan_jobs
        WHERE document_id = ? AND status IN ('PENDING','CLAIMED')
        FOR UPDATE`,
      [documentId],
    );

    const matchingActive = (existingRows ?? []).find(
      (r: any) => String(r.expected_sha256).toLowerCase() === String(expectedSha256).toLowerCase(),
    );
    if (matchingActive) {
      if (applicationId !== null && matchingActive.application_id === null) {
        await conn.execute(
          `UPDATE partner_document_scan_jobs SET application_id = ? WHERE id = ?`,
          [applicationId, matchingActive.id],
        );
      }
      return { jobId: Number(matchingActive.id), alreadyQueued: true };
    }

    // Serialize queue capacity enforcement across concurrent transactions using InnoDB locking read
    const maxPending = Number(this.config.get<number>('partnerOnboarding.scanMaxPendingJobs') ?? 200);
    const [pendingRows]: any = await conn.query(
      `SELECT COUNT(*) AS cnt FROM partner_document_scan_jobs WHERE status IN ('PENDING','CLAIMED') FOR UPDATE`,
    );
    if (Number(pendingRows?.[0]?.cnt ?? 0) >= maxPending) {
      throw new ConflictException('Scan queue capacity reached. Please retry shortly.');
    }

    if (existingRows?.length) {
      await conn.execute(
        `UPDATE partner_document_scan_jobs
            SET status = 'SUPERSEDED', lease_token_hash = NULL
          WHERE document_id = ? AND status IN ('PENDING','CLAIMED')`,
        [documentId],
      );
    }

    const [res]: any = await conn.execute(
      `INSERT INTO partner_document_scan_jobs (document_id, application_id, expected_sha256, status, attempts, max_attempts)
       VALUES (?, ?, ?, 'PENDING', 0, 3)`,
      [documentId, applicationId, expectedSha256],
    );
    return { jobId: Number(res.insertId), alreadyQueued: false };
  }

  async supersedeJobsForDocumentsInTx(conn: any, documentIds: number[]): Promise<void> {
    if (!documentIds.length) return;
    const placeholders = documentIds.map(() => '?').join(',');
    await conn.execute(
      `UPDATE partner_document_scan_jobs
          SET status = 'SUPERSEDED', lease_token_hash = NULL, lease_expires_at = NULL
        WHERE document_id IN (${placeholders}) AND status IN ('PENDING','CLAIMED')`,
      documentIds,
    );
  }

  async attachApplicationToDocumentJobsInTx(
    conn: any,
    documentIds: number[],
    applicationId: number,
  ): Promise<void> {
    if (!documentIds.length) return;
    const placeholders = documentIds.map(() => '?').join(',');
    await conn.execute(
      `UPDATE partner_document_scan_jobs
          SET application_id = ?
        WHERE document_id IN (${placeholders}) AND application_id IS NULL`,
      [applicationId, ...documentIds],
    );
  }

  async enqueueDocumentScanJob(
    documentId: number,
    applicationId: number | null,
    expectedSha256: string,
  ): Promise<{ jobId: number; alreadyQueued: boolean }> {
    return this.db.transaction((conn) =>
      this.enqueueDocumentScanJobInTx(conn, documentId, applicationId, expectedSha256),
    );
  }

  async claimNextJob(worker: AuthenticatedScanWorker) {
    this.assertWorkerEnabled();
    const leaseSec = Number(this.config.get<number>('partnerOnboarding.scanWorkerLeaseSeconds') ?? 120);
    const rawLeaseToken = crypto.randomBytes(32).toString('base64url');
    const leaseHash = this.sha256(rawLeaseToken);
    const leaseExpiresAt = new Date(Date.now() + leaseSec * 1000);

    return this.db.transaction(async (conn) => {
      // 1. Recover expired leases safely
      await conn.execute(
        `UPDATE partner_document_scan_jobs
            SET status = CASE WHEN attempts < max_attempts THEN 'PENDING' ELSE 'FAILED' END,
                claimed_by = NULL,
                claimed_at = NULL,
                lease_token_hash = NULL,
                lease_expires_at = NULL,
                next_retry_at = CASE WHEN attempts < max_attempts THEN DATE_ADD(NOW(), INTERVAL 30 SECOND) ELSE NULL END,
                last_error = 'Previous worker lease expired before scan completion.'
          WHERE status = 'CLAIMED' AND lease_expires_at <= NOW()`,
      );

      // 2. Cancel jobs whose underlying document was replaced or deleted
      await conn.execute(
        `UPDATE partner_document_scan_jobs j
           JOIN partner_application_documents d ON d.id = j.document_id
            SET j.status = 'SUPERSEDED', j.lease_token_hash = NULL
          WHERE j.status = 'PENDING'
            AND (d.status IN ('REPLACED','DELETED') OR d.sha256 <> j.expected_sha256)`,
      );

      // 3. Claim 1 eligible job atomically (SKIP LOCKED prevents duplicate claims across concurrent workers)
      const [rows]: any = await conn.query(
        `SELECT j.id, j.document_id, j.application_id, j.expected_sha256, j.attempts, j.max_attempts,
                d.detected_mime, d.size_bytes
           FROM partner_document_scan_jobs j
           JOIN partner_application_documents d ON d.id = j.document_id
          WHERE j.status = 'PENDING'
            AND j.attempts < j.max_attempts
            AND (j.next_retry_at IS NULL OR j.next_retry_at <= NOW())
            AND d.status NOT IN ('REPLACED','DELETED')
            AND d.sha256 = j.expected_sha256
          ORDER BY j.id ASC
          LIMIT 1
          FOR UPDATE SKIP LOCKED`,
      );

      if (!rows?.length) {
        return { job: null };
      }
      const job = rows[0];

      await conn.execute(
        `UPDATE partner_document_scan_jobs
            SET status = 'CLAIMED',
                attempts = attempts + 1,
                claimed_by = ?,
                claimed_at = NOW(),
                lease_token_hash = ?,
                lease_expires_at = ?
          WHERE id = ?`,
        [worker.workerId, leaseHash, leaseExpiresAt, job.id],
      );
      await conn.execute(
        `UPDATE partner_application_documents
            SET malware_scan_status = 'SCANNING'
          WHERE id = ? AND sha256 = ?`,
        [job.document_id, job.expected_sha256],
      );
      await conn.execute(
        `UPDATE partner_scan_workers SET last_heartbeat_at = NOW() WHERE id = ?`,
        [worker.id],
      );

      return {
        job: {
          jobId: Number(job.id),
          documentId: Number(job.document_id),
          expectedSha256: job.expected_sha256,
          mime: job.detected_mime,
          sizeBytes: Number(job.size_bytes),
          leaseToken: rawLeaseToken,
          leaseExpiresAt: leaseExpiresAt.toISOString(),
        },
      };
    });
  }

  async fetchJobDocument(
    worker: AuthenticatedScanWorker,
    jobId: number,
    rawLeaseToken: string | undefined,
  ): Promise<{ buffer: Buffer; mime: string; expectedSha256: string }> {
    this.assertWorkerEnabled();
    if (!rawLeaseToken || rawLeaseToken.length < 24) {
      throw new ForbiddenException('Valid job lease token is required.');
    }
    const row = await this.db.one<any>(
      `SELECT j.id, j.document_id, j.expected_sha256, j.status, j.claimed_by, j.lease_token_hash, j.lease_expires_at,
              d.storage_key, d.detected_mime, d.sha256 AS doc_sha256, d.status AS doc_status
         FROM partner_document_scan_jobs j
         JOIN partner_application_documents d ON d.id = j.document_id
        WHERE j.id = ?
        LIMIT 1`,
      [jobId],
    );
    if (
      !row ||
      row.status !== 'CLAIMED' ||
      row.claimed_by !== worker.workerId ||
      !row.lease_token_hash ||
      !row.lease_expires_at ||
      new Date(row.lease_expires_at).getTime() <= Date.now() ||
      !this.constantTimeEqualHex(row.lease_token_hash, this.sha256(rawLeaseToken))
    ) {
      throw new ForbiddenException('Worker is not authorized for this scan job or lease has expired.');
    }
    if (row.doc_status === 'REPLACED' || row.doc_status === 'DELETED' || row.doc_sha256 !== row.expected_sha256) {
      throw new ConflictException('Document was replaced or modified; scan job superseded.');
    }

    const buffer = await this.storage.readRaw(row.storage_key);
    const actualSha = crypto.createHash('sha256').update(buffer).digest('hex');
    if (actualSha !== row.expected_sha256) {
      throw new ConflictException('Stored object checksum mismatch.');
    }

    return { buffer, mime: row.detected_mime, expectedSha256: row.expected_sha256 };
  }

  async submitJobResult(
    worker: AuthenticatedScanWorker,
    jobId: number,
    rawLeaseToken: string | undefined,
    input: {
      status: 'CLEAN' | 'INFECTED' | 'QUARANTINED';
      sha256: string;
      engineVersion: string;
      detail?: string;
    },
  ) {
    this.assertWorkerEnabled();
    if (!rawLeaseToken || rawLeaseToken.length < 24) {
      throw new ForbiddenException('Valid job lease token is required.');
    }
    if (!['CLEAN', 'INFECTED', 'QUARANTINED'].includes(input.status)) {
      throw new BadRequestException('Invalid scan status.');
    }

    // Fail-closed signature freshness check for CLEAN results
    let effectiveStatus: 'CLEAN' | 'INFECTED' | 'QUARANTINED' = input.status;
    let effectiveDetail = (input.detail || '').trim().slice(0, 240);
    const parsedVersion = parseClamAvVersionInfo(input.engineVersion || '', 72);
    if (effectiveStatus === 'CLEAN' && (!parsedVersion || !parsedVersion.isFresh)) {
      effectiveStatus = 'QUARANTINED';
      effectiveDetail = 'Rejected CLEAN result: antivirus signature database is stale or unverified.';
    }

    const leaseHash = this.sha256(rawLeaseToken);

    return this.db.transaction(async (conn) => {
      const [jobRows]: any = await conn.query(
        `SELECT * FROM partner_document_scan_jobs WHERE id = ? FOR UPDATE`,
        [jobId],
      );
      if (!jobRows?.length) throw new NotFoundException('Scan job not found.');
      const job = jobRows[0];

      if (
        job.status !== 'CLAIMED' ||
        job.claimed_by !== worker.workerId ||
        !job.lease_token_hash ||
        !job.lease_expires_at ||
        new Date(job.lease_expires_at).getTime() <= Date.now() ||
        !this.constantTimeEqualHex(job.lease_token_hash, leaseHash)
      ) {
        throw new ForbiddenException('Stale, expired, or unauthorized scan lease rejected.');
      }

      if (String(input.sha256 ?? '').toLowerCase() !== String(job.expected_sha256).toLowerCase()) {
        throw new ConflictException('Submitted checksum does not match scan job expected SHA-256.');
      }

      const [docRows]: any = await conn.query(
        `SELECT id, application_id, sha256, status FROM partner_application_documents WHERE id = ? FOR UPDATE`,
        [job.document_id],
      );
      const doc = docRows?.[0];
      if (!doc || doc.status === 'REPLACED' || doc.status === 'DELETED' || doc.sha256 !== job.expected_sha256) {
        await conn.execute(
          `UPDATE partner_document_scan_jobs SET status = 'SUPERSEDED', lease_token_hash = NULL WHERE id = ?`,
          [job.id],
        );
        throw new ConflictException('Document was replaced or modified during scanning; result discarded.');
      }

      const isTerminal = effectiveStatus === 'CLEAN' || effectiveStatus === 'INFECTED';
      const canRetry = !isTerminal && Number(job.attempts) < Number(job.max_attempts);
      const backoffSec = Math.min(900, 60 * Math.pow(2, Number(job.attempts) - 1));

      const nextDocStatus =
        effectiveStatus === 'CLEAN'
          ? doc.application_id
            ? 'ATTACHED'
            : 'VALIDATED'
          : 'QUARANTINED';

      await conn.execute(
        `UPDATE partner_application_documents
            SET status = ?,
                malware_scan_status = ?,
                malware_scan_detail = ?,
                scanned_sha256 = ?,
                scanned_at = NOW(),
                scan_engine_version = ?,
                scan_attempts = scan_attempts + 1,
                last_scan_error = ?
          WHERE id = ?`,
        [
          nextDocStatus,
          effectiveStatus,
          effectiveDetail || `Worker scan result: ${effectiveStatus}`,
          effectiveStatus === 'CLEAN' ? job.expected_sha256 : null,
          (input.engineVersion || '').slice(0, 120) || null,
          effectiveStatus === 'CLEAN' ? null : (effectiveDetail || 'Quarantined by worker'),
          doc.id,
        ],
      );

      await conn.execute(
        `UPDATE partner_document_scan_jobs
            SET status = ?,
                claimed_by = NULL,
                claimed_at = NULL,
                lease_token_hash = NULL,
                lease_expires_at = NULL,
                next_retry_at = ?,
                last_error = ?
          WHERE id = ?`,
        [
          isTerminal ? 'COMPLETED' : canRetry ? 'PENDING' : 'FAILED',
          canRetry ? new Date(Date.now() + backoffSec * 1000) : null,
          effectiveStatus === 'CLEAN' ? null : (effectiveDetail || effectiveStatus),
          job.id,
        ],
      );

      await conn.execute(
        `UPDATE partner_scan_workers
            SET last_heartbeat_at = NOW(),
                last_scan_at = NOW(),
                last_engine_version = COALESCE(?, last_engine_version),
                last_signature_version = COALESCE(?, last_signature_version)
          WHERE id = ?`,
        [
          parsedVersion?.engineVersion || (input.engineVersion || '').slice(0, 120) || null,
          parsedVersion ? String(parsedVersion.signatureVersion) : null,
          worker.id,
        ],
      );

      await conn.execute(
        `INSERT INTO audit_logs (actor_id, actor_role, action, object_type, object_id, result, metadata)
         VALUES (NULL, 'SCAN_WORKER', 'partner_document.worker_scan_completed', 'partner_application_document', ?, 'SUCCESS', ?)`,
        [
          doc.id,
          JSON.stringify({
            jobId: job.id,
            workerId: worker.workerId,
            scanStatus: effectiveStatus,
            engineVersion: parsedVersion?.raw ?? input.engineVersion ?? null,
          }),
        ],
      );

      return {
        accepted: true,
        jobId: Number(job.id),
        documentId: Number(doc.id),
        scanStatus: effectiveStatus,
      };
    });
  }

  /** Operational scanner summary for internal Ops dashboard (zero secrets or internal URLs). */
  async getScannerOperationsSummary() {
    const countRow = await this.db.one<any>(
      `SELECT COUNT(*) AS active_workers
         FROM partner_scan_workers
        WHERE status = 'ACTIVE'`,
    );
    const latestWorker = await this.db.one<any>(
      `SELECT last_heartbeat_at, last_scan_at, last_engine_version, last_signature_version
         FROM partner_scan_workers
        WHERE status = 'ACTIVE'
        ORDER BY last_heartbeat_at DESC, id DESC
        LIMIT 1`,
    );
    const workerRow = {
      active_workers: countRow?.active_workers ?? latestWorker?.active_workers ?? 0,
      last_heartbeat_at: latestWorker?.last_heartbeat_at ?? countRow?.last_heartbeat_at ?? null,
      last_scan_at: latestWorker?.last_scan_at ?? countRow?.last_scan_at ?? null,
      last_engine_version: latestWorker?.last_engine_version ?? countRow?.last_engine_version ?? null,
      last_signature_version: latestWorker?.last_signature_version ?? countRow?.last_signature_version ?? null,
    };
    const jobRow = await this.db.one<any>(
      `SELECT
         SUM(CASE WHEN status IN ('PENDING','CLAIMED') THEN 1 ELSE 0 END) AS pending_jobs,
         SUM(CASE WHEN status = 'FAILED' THEN 1 ELSE 0 END) AS failed_jobs
       FROM partner_document_scan_jobs`,
    );
    const docRow = await this.db.one<any>(
      `SELECT COUNT(*) AS quarantined_docs
         FROM partner_application_documents
        WHERE status NOT IN ('REPLACED','DELETED')
          AND malware_scan_status IN ('PENDING','QUARANTINED','SCAN_FAILED')`,
    );

    const lastHb = workerRow?.last_heartbeat_at ? new Date(workerRow.last_heartbeat_at) : null;
    const workerConnected = Boolean(lastHb && Date.now() - lastHb.getTime() <= 5 * 60_000);
    const parsedEngine = parseClamAvVersionInfo(workerRow?.last_engine_version ?? '', 72);
    const scannerReady = Boolean(workerConnected && parsedEngine?.isFresh);
    const available = scannerReady;

    return {
      workerSurfaceEnabled: this.isWorkerEnabled(),
      available,
      workerConnected,
      scannerReady,
      signatureFresh: Boolean(parsedEngine?.isFresh),
      activeWorkers: Number(workerRow?.active_workers ?? 0),
      lastHeartbeatAt: lastHb ? lastHb.toISOString() : null,
      lastSuccessfulScanAt: workerRow?.last_scan_at ? new Date(workerRow.last_scan_at).toISOString() : null,
      loadedEngineVersion: workerRow?.last_engine_version ?? null,
      loadedSignatureVersion: workerRow?.last_signature_version ?? null,
      pendingJobs: Number(jobRow?.pending_jobs ?? 0),
      failedJobs: Number(jobRow?.failed_jobs ?? 0),
      quarantinedDocuments: Number(docRow?.quarantined_docs ?? 0),
    };
  }
}
