import * as crypto from 'crypto';
import { ConflictException, ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { ScanWorkerService } from './scan-worker.service';

function makeConfig(overrides: Record<string, any> = {}): any {
  const map: Record<string, any> = {
    'partnerOnboarding.scanWorkerEnabled': 'true',
    'partnerOnboarding.scanWorkerLeaseSeconds': 120,
    'partnerOnboarding.scanMaxPendingJobs': 200,
    ...overrides,
  };
  return { get: (k: string) => map[k] };
}

describe('ScanWorkerService (Phase 9E.10B Async Queue & Hardening)', () => {
  const workerKey = 'w'.repeat(36);
  const workerKeyHash = crypto.createHash('sha256').update(workerKey).digest('hex');
  const freshBanner = `ClamAV 1.5.5/28205/${new Date(Date.now() - 3_600_000).toUTCString()}`;
  const staleBanner = 'ClamAV 1.5.5/27000/Mon Jan  1 00:00:00 2024';

  it('rejects unauthenticated, invalid-key, and revoked workers', async () => {
    const db: any = {
      one: jest.fn(async () => ({
        id: 1,
        worker_id: 'office-win11-01',
        display_name: 'Office PC',
        secret_hash: workerKeyHash,
        status: 'REVOKED',
      })),
    };
    const svc = new ScanWorkerService(db, makeConfig(), {} as any);

    await expect(svc.authenticateWorker('', workerKey)).rejects.toThrow(UnauthorizedException);
    await expect(svc.authenticateWorker('office-win11-01', 'short')).rejects.toThrow(
      UnauthorizedException,
    );
    await expect(svc.authenticateWorker('office-win11-01', workerKey)).rejects.toThrow(
      UnauthorizedException,
    );
  });

  it('distinguishes workerConnected from scannerReady based on signature freshness', async () => {
    const recentHb = new Date(Date.now() - 30_000);
    const db: any = {
      execute: jest.fn(async () => ({ affectedRows: 1 })),
      one: jest.fn(async (sql: string) => {
        if (sql.includes('FROM partner_scan_workers')) {
          return {
            active_workers: 1,
            last_heartbeat_at: recentHb,
            last_scan_at: null,
            last_engine_version: staleBanner,
            last_signature_version: '27000',
          };
        }
        if (sql.includes('FROM partner_document_scan_jobs')) {
          return { pending_jobs: 2, failed_jobs: 0 };
        }
        return { quarantined_docs: 2 };
      }),
    };
    const svc = new ScanWorkerService(db, makeConfig(), {} as any);

    const hbUnhealthy = await svc.recordHeartbeat(
      { id: 1, workerId: 'office-win11-01', displayName: 'Office PC' },
      { scannerReady: false, engineVersion: staleBanner, signatureVersion: '27000' },
    );
    expect(hbUnhealthy.scannerReady).toBe(false);
    expect(hbUnhealthy.signatureFresh).toBe(false);

    const summary = await svc.getScannerOperationsSummary();
    expect(summary.workerConnected).toBe(true);
    expect(summary.scannerReady).toBe(false);
    expect(summary.available).toBe(false);
    expect(summary.pendingJobs).toBe(2);
  });

  it('enqueueDocumentScanJobInTx is idempotent for matching active job and enforces queue capacity', async () => {
    const sha = 'a'.repeat(64);
    const executed: string[] = [];

    // 1. Existing active job with same sha256 -> returns alreadyQueued=true & backfills application_id
    const connExisting: any = {
      query: jest.fn(async () => [[{ id: 77, application_id: null, expected_sha256: sha, status: 'PENDING' }], []]),
      execute: jest.fn(async (sql: string) => {
        executed.push(sql);
        return [{ affectedRows: 1 }, []];
      }),
    };
    const svc = new ScanWorkerService({} as any, makeConfig({ 'partnerOnboarding.scanMaxPendingJobs': 1 }), {} as any);
    const res1 = await svc.enqueueDocumentScanJobInTx(connExisting, 10, 501, sha);
    expect(res1).toEqual({ jobId: 77, alreadyQueued: true });
    expect(executed.some((s) => s.includes('SET application_id = ?'))).toBe(true);

    // 2. Queue full -> throws ConflictException (caller rolls back transaction)
    const connFull: any = {
      query: jest.fn(async (sql: string) => {
        if (sql.includes('COUNT(*)')) return [[{ cnt: 1 }], []];
        return [[], []];
      }),
      execute: jest.fn(),
    };
    await expect(svc.enqueueDocumentScanJobInTx(connFull, 11, 501, sha)).rejects.toThrow(
      ConflictException,
    );
  });

  it('promotes document status to ATTACHED on valid CLEAN worker result and rejects stale/forged leases', async () => {
    const sha = 'b'.repeat(64);
    const leaseToken = 'L'.repeat(32);
    const leaseHash = crypto.createHash('sha256').update(leaseToken).digest('hex');
    const executedSql: Array<{ sql: string; params: any[] }> = [];

    const conn: any = {
      query: jest.fn(async (sql: string) => {
        if (sql.includes('FROM partner_document_scan_jobs')) {
          return [[{
            id: 9,
            document_id: 44,
            expected_sha256: sha,
            status: 'CLAIMED',
            claimed_by: 'office-win11-01',
            lease_token_hash: leaseHash,
            lease_expires_at: new Date(Date.now() + 60_000),
            attempts: 1,
            max_attempts: 3,
          }], []];
        }
        return [[{ id: 44, application_id: 101, sha256: sha, status: 'QUARANTINED' }], []];
      }),
      execute: jest.fn(async (sql: string, params: any[]) => {
        executedSql.push({ sql, params });
        return [{ affectedRows: 1 }, []];
      }),
    };
    const db: any = { transaction: jest.fn(async (fn: any) => fn(conn)) };
    const svc = new ScanWorkerService(db, makeConfig(), {} as any);
    const worker = { id: 1, workerId: 'office-win11-01', displayName: 'Office PC' };

    // Forged lease token rejected
    await expect(
      svc.submitJobResult(worker, 9, 'X'.repeat(32), {
        status: 'CLEAN',
        sha256: sha,
        engineVersion: freshBanner,
      }),
    ).rejects.toThrow(ForbiddenException);

    // SHA-256 mismatch rejected
    await expect(
      svc.submitJobResult(worker, 9, leaseToken, {
        status: 'CLEAN',
        sha256: 'c'.repeat(64),
        engineVersion: freshBanner,
      }),
    ).rejects.toThrow(ConflictException);

    // Valid CLEAN result promotes status to ATTACHED
    const ok = await svc.submitJobResult(worker, 9, leaseToken, {
      status: 'CLEAN',
      sha256: sha,
      engineVersion: freshBanner,
    });
    expect(ok.scanStatus).toBe('CLEAN');
    const docUpdate = executedSql.find((e) => e.sql.includes('UPDATE partner_application_documents'));
    expect(docUpdate?.params[0]).toBe('ATTACHED');
    expect(docUpdate?.params[1]).toBe('CLEAN');
    expect(docUpdate?.params[3]).toBe(sha);
  });
});
