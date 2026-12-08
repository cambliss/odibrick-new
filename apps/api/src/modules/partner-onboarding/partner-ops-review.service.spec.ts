import * as net from 'net';
import { ConfigService } from '@nestjs/config';
import { ForbiddenException, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { ClamAvMalwareScanner } from './partner-document-scanner';
import { PartnerOpsReviewService } from './partner-ops-review.service';
import { MockTestEmailAdapter } from '../notifications/brevo-email.adapter';
import { PartnerProvisioningService } from '../auth/partner-provisioning.service';

function startMockClamd(reply: string): Promise<{ server: net.Server; port: number }> {
  return new Promise((resolve) => {
    const server = net.createServer((socket) => {
      const chunks: Buffer[] = [];
      socket.on('data', (d) => {
        chunks.push(d);
        const all = Buffer.concat(chunks);
        // Detect 4-byte zero terminator at end of zINSTREAM
        if (all.length >= 14 && all.subarray(all.length - 4).equals(Buffer.alloc(4, 0))) {
          socket.end(`${reply}\0`);
        }
      });
    });
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address() as net.AddressInfo;
      resolve({ server, port: addr.port });
    });
  });
}

describe('Phase 9C — ClamAV Scanner, Ops Staff Surface & CLI KYC Enforcement', () => {
  it('ClamAvMalwareScanner handles CLEAN, INFECTED, and unreachable fail-closed QUARANTINED', async () => {
    const cleanSrv = await startMockClamd('stream: OK');
    try {
      const scanner = new ClamAvMalwareScanner('127.0.0.1', cleanSrv.port, 3000);
      const res = await scanner.scan(Buffer.from('%PDF-1.4\n%%EOF'), 'application/pdf');
      expect(res.status).toBe('CLEAN');
    } finally {
      cleanSrv.server.close();
    }

    const infSrv = await startMockClamd('stream: Eicar-Signature FOUND');
    try {
      const scanner = new ClamAvMalwareScanner('127.0.0.1', infSrv.port, 3000);
      const res = await scanner.scan(Buffer.from('eicar-payload'), 'application/pdf');
      expect(res.status).toBe('INFECTED');
    } finally {
      infSrv.server.close();
    }

    // Unreachable port fails closed to QUARANTINED (never CLEAN!)
    const closedScanner = new ClamAvMalwareScanner('127.0.0.1', 1, 1000);
    const closedRes = await closedScanner.scan(Buffer.from('%PDF-1.4\n%%EOF'), 'application/pdf');
    expect(closedRes.status).toBe('QUARANTINED');
  });

  it('PartnerOpsReviewService fails closed when PARTNER_OPS_STAFF_SURFACE_ENABLED=false and blocks quarantined doc streaming', async () => {
    const disabledCfg = {
      get: (k: string) => (k === 'partnerOnboarding.opsStaffSurfaceEnabled' ? 'false' : ''),
    } as unknown as ConfigService;
    const disabledSvc = new PartnerOpsReviewService(
      {} as any,
      disabledCfg,
      {} as any,
      new MockTestEmailAdapter(),
    );
    await expect(disabledSvc.getDashboardSummaryAndList({})).rejects.toThrow(NotFoundException);

    // Enabled ops surface still blocks QUARANTINED document download and audits the attempt
    const auditInserts: any[] = [];
    const mockDb = {
      one: jest.fn(async () => ({
        id: 10,
        application_id: 1,
        storage_key: 'private-kyc-applications/s1/identityFile/a.pdf',
        original_filename: 'id.pdf',
        detected_mime: 'application/pdf',
        sha256: 'abc',
        scanned_sha256: null,
        malware_scan_status: 'QUARANTINED',
        status: 'QUARANTINED',
      })),
      execute: jest.fn(async (sql: string, params: any[]) => {
        auditInserts.push({ sql, params });
        return { affectedRows: 1 };
      }),
    };
    const enabledCfg = {
      get: (k: string) => (k === 'partnerOnboarding.opsStaffSurfaceEnabled' ? 'true' : ''),
    } as unknown as ConfigService;
    const enabledSvc = new PartnerOpsReviewService(
      mockDb as any,
      enabledCfg,
      {} as any,
      new MockTestEmailAdapter(),
    );
    await expect(
      enabledSvc.streamDocumentForReviewer(
        1,
        '01DOCPUBLICID0000000000001',
        { id: 99, roles: ['KYC_TEAM'] } as any,
        '127.0.0.1',
      ),
    ).rejects.toThrow(ForbiddenException);
    expect(auditInserts.some((i) => i.params.includes('BLOCKED_QUARANTINED'))).toBe(true);

    // Invalid activation token rejected
    await expect(enabledSvc.inspectActivationToken('short')).rejects.toThrow(UnauthorizedException);
  });

  it('PartnerProvisioningService blocks CLI provisioning without approved KYC when PARTNER_KYC_ENFORCEMENT_MODE=ENFORCED', async () => {
    const mockDb = {
      query: jest.fn(async () => [
        { filename: '027_partner_onboarding_and_private_listing.sql' },
        { filename: '028_partner_session_invalidation.sql' },
        { filename: '029_partner_session_version.sql' },
      ]),
      one: jest.fn(async () => null),
      execute: jest.fn(async () => ({})),
      transaction: jest.fn(async (fn: any) => fn({ query: jest.fn(), execute: jest.fn() })),
    };

    const svc = new PartnerProvisioningService(mockDb as any, {
      dbHost: '127.0.0.1',
      dbName: 'main',
      dbUser: 'odibrick',
      nodeEnv: 'production',
      accessMode: 'PARTNER_ONBOARDING',
      passwordPepper: 'test-pepper-0123456789abcdef',
      kycEnforcementMode: 'ENFORCED',
    });

    // Stub admin auth so we test specifically the KYC approval gate
    jest.spyOn(svc, 'authenticateAdminActor').mockResolvedValue({
      id: 1,
      email: 'admin@odibrick.com',
      role: 'SUPER_ADMIN',
    });

    await expect(
      svc.createPartner({
        actorEmail: 'admin@odibrick.com',
        actorPassword: 'SecretPassword123!',
        role: 'AGENT',
        fullName: 'Unapproved Agent',
        email: 'unapproved@odibrick.invalid',
      }),
    ).rejects.toThrow(/KYC enforcement is ACTIVE/i);
  });
});
