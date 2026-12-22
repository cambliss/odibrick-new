import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Param,
  ParseIntPipe,
  Post,
  Res,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { Response } from 'express';
import { PartnerWorkerSurface, Public } from '../../common/auth/decorators';
import { ScanWorkerService } from './scan-worker.service';

/**
  * Private Outbound-Only KYC Scan Worker API (`/api/ops/scan-worker/*`).
  * Completely separate from applicant, partner, and staff JWT authentication.
  * Authenticated via revocable worker credentials (`X-Odibrick-Worker-Id` + `X-Odibrick-Worker-Key`)
  * and short-lived per-job lease tokens (`X-Odibrick-Lease-Token`).
  * Blocked by PartnerPortalGuard unless PARTNER_SCAN_WORKER_ENABLED=true, and blocked from browser proxy.
  */
@Controller('ops/scan-worker')
@PartnerWorkerSurface()
@Public()
export class ScanWorkerController {
  constructor(private readonly workerSvc: ScanWorkerService) {}

  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  @Post('heartbeat')
  @HttpCode(200)
  async heartbeat(
    @Headers('x-odibrick-worker-id') workerId: string,
    @Headers('x-odibrick-worker-key') workerKey: string,
    @Body() body: { engineVersion?: string; signatureVersion?: string; scannerReady?: boolean },
  ) {
    const worker = await this.workerSvc.authenticateWorker(workerId, workerKey);
    return this.workerSvc.recordHeartbeat(worker, body ?? {});
  }

  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  @Post('jobs/claim')
  @HttpCode(200)
  async claim(
    @Headers('x-odibrick-worker-id') workerId: string,
    @Headers('x-odibrick-worker-key') workerKey: string,
  ) {
    const worker = await this.workerSvc.authenticateWorker(workerId, workerKey);
    return this.workerSvc.claimNextJob(worker);
  }

  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  @Get('jobs/:jobId/document')
  async downloadDocument(
    @Param('jobId', ParseIntPipe) jobId: number,
    @Headers('x-odibrick-worker-id') workerId: string,
    @Headers('x-odibrick-worker-key') workerKey: string,
    @Headers('x-odibrick-lease-token') leaseToken: string,
    @Res() res: Response,
  ) {
    const worker = await this.workerSvc.authenticateWorker(workerId, workerKey);
    const { buffer, mime, expectedSha256 } = await this.workerSvc.fetchJobDocument(
      worker,
      jobId,
      leaseToken,
    );
    res.setHeader('Content-Type', mime);
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Odibrick-Expected-Sha256', expectedSha256);
    res.send(buffer);
  }

  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  @Post('jobs/:jobId/result')
  @HttpCode(200)
  async submitResult(
    @Param('jobId', ParseIntPipe) jobId: number,
    @Headers('x-odibrick-worker-id') workerId: string,
    @Headers('x-odibrick-worker-key') workerKey: string,
    @Headers('x-odibrick-lease-token') leaseToken: string,
    @Body()
    body: {
      status: 'CLEAN' | 'INFECTED' | 'QUARANTINED';
      sha256: string;
      engineVersion: string;
      detail?: string;
    },
  ) {
    const worker = await this.workerSvc.authenticateWorker(workerId, workerKey);
    return this.workerSvc.submitJobResult(worker, jobId, leaseToken, body);
  }
}
