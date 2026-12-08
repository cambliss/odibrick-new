import {
  Body,
  Controller,
  Get,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Query,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { Request, Response } from 'express';
import { CurrentUser, PartnerOpsSurface, RequirePermissions, Roles } from '../../common/auth/decorators';
import { AuthUser } from '../../common/auth/auth.types';
import { PartnerOpsReviewService } from './partner-ops-review.service';
import { ScanWorkerService } from './scan-worker.service';
import { StaffMfaGuard } from './staff-mfa.guard';

/**
 * Separate internal Partner Operations staff API surface (`/api/ops/partner-applications/*`).
 * - Deliberately NOT decorated with @PartnerPortalSession() or @PartnerPortalPublic(), so
 *   PartnerPortalGuard blocks ALL access on the public partner portal!
 * - Enabled ONLY when PARTNER_OPS_STAFF_SURFACE_ENABLED=true on a dedicated internal staff host.
 */
@Controller('ops/partner-applications')
@PartnerOpsSurface()
@UseGuards(StaffMfaGuard)
export class PartnerOpsController {
  constructor(
    private readonly ops: PartnerOpsReviewService,
    private readonly scanWorker: ScanWorkerService,
  ) {}

  @Get('scanner/status')
  @Roles('KYC_TEAM', 'ADMIN', 'SUPER_ADMIN')
  @RequirePermissions('kyc.read')
  scannerStatus() {
    return this.scanWorker.getScannerOperationsSummary();
  }

  @Get()
  @Roles('KYC_TEAM', 'ADMIN', 'SUPER_ADMIN')
  @RequirePermissions('kyc.read')
  list(
    @Query('search') search?: string,
    @Query('roleTrack') roleTrack?: string,
    @Query('city') city?: string,
    @Query('status') status?: string,
    @Query('dateFrom') dateFrom?: string,
    @Query('dateTo') dateTo?: string,
    @Query('assignedReviewerId') assignedReviewerId?: string,
    @Query('page') page?: string,
    @Query('perPage') perPage?: string,
  ) {
    return this.ops.getDashboardSummaryAndList({
      search,
      roleTrack,
      city,
      status,
      dateFrom,
      dateTo,
      assignedReviewerId: assignedReviewerId ? Number(assignedReviewerId) : undefined,
      page: page ? Number(page) : 1,
      perPage: perPage ? Number(perPage) : 20,
    });
  }

  @Get(':id')
  @Roles('KYC_TEAM', 'ADMIN', 'SUPER_ADMIN')
  @RequirePermissions('kyc.read')
  detail(@Param('id', ParseIntPipe) id: number) {
    return this.ops.getApplicationDetail(id);
  }

  @Get(':id/documents/:docPublicId/stream')
  @Roles('KYC_TEAM', 'ADMIN', 'SUPER_ADMIN')
  @RequirePermissions('document.read.kyc')
  async streamDocument(
    @Param('id', ParseIntPipe) id: number,
    @Param('docPublicId') docPublicId: string,
    @CurrentUser() actor: AuthUser,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const { buffer, mime, filename } = await this.ops.streamDocumentForReviewer(
      id,
      docPublicId,
      actor,
      req.ip,
    );
    res.setHeader('Content-Type', mime);
    // Safe download + sandbox CSP: never render untrusted active PDFs inline inside privileged staff origin
    res.setHeader('Content-Disposition', `attachment; filename="${filename.replace(/["\r\n]/g, '')}"`);
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', 'sandbox');
    res.send(buffer);
  }

  @Post(':id/documents/:docPublicId/rescan')
  @Roles('KYC_TEAM', 'ADMIN', 'SUPER_ADMIN')
  @RequirePermissions('document.verify')
  rescanDocument(
    @Param('id', ParseIntPipe) id: number,
    @Param('docPublicId') docPublicId: string,
    @CurrentUser() actor: AuthUser,
    @Req() req: Request,
  ) {
    return this.ops.rescanDocument(id, docPublicId, actor, req.ip);
  }

  @Post(':id/start-review')
  @Roles('KYC_TEAM', 'ADMIN', 'SUPER_ADMIN')
  @RequirePermissions('kyc.manage')
  startReview(@Param('id', ParseIntPipe) id: number, @CurrentUser() actor: AuthUser) {
    return this.ops.startReview(id, actor);
  }

  @Patch(':id/documents/:docPublicId')
  @Roles('KYC_TEAM', 'ADMIN', 'SUPER_ADMIN')
  @RequirePermissions('document.verify')
  reviewDocument(
    @Param('id', ParseIntPipe) id: number,
    @Param('docPublicId') docPublicId: string,
    @Body() body: { reviewStatus: 'APPROVED' | 'REJECTED' | 'NEEDS_REPLACEMENT'; comment?: string },
    @CurrentUser() actor: AuthUser,
  ) {
    return this.ops.reviewDocument(id, docPublicId, body, actor);
  }

  @Patch(':id/verification-checks')
  @Roles('KYC_TEAM', 'ADMIN', 'SUPER_ADMIN')
  @RequirePermissions('kyc.manage')
  updateChecks(
    @Param('id', ParseIntPipe) id: number,
    @Body()
    body: {
      identityVerified?: boolean;
      regulatoryVerified?: boolean;
      businessVerified?: boolean;
      complianceResolved?: boolean;
      internalNotes?: string;
    },
    @CurrentUser() actor: AuthUser,
  ) {
    return this.ops.updateVerificationChecks(id, body, actor);
  }

  @Post(':id/request-more-info')
  @Roles('KYC_TEAM', 'ADMIN', 'SUPER_ADMIN')
  @RequirePermissions('kyc.manage')
  requestMoreInfo(
    @Param('id', ParseIntPipe) id: number,
    @Body() body: { reason: string; requestedFields?: string[] },
    @CurrentUser() actor: AuthUser,
  ) {
    return this.ops.requestMoreInfo(id, body, actor);
  }

  @Post(':id/approve')
  @Roles('KYC_TEAM', 'ADMIN', 'SUPER_ADMIN')
  @RequirePermissions('kyc.verify')
  approve(
    @Param('id', ParseIntPipe) id: number,
    @Body() body: { expectedRevisionNo: number; notes?: string },
    @CurrentUser() actor: AuthUser,
  ) {
    return this.ops.approveKyc(id, body, actor);
  }

  @Post(':id/reject')
  @Roles('KYC_TEAM', 'ADMIN', 'SUPER_ADMIN')
  @RequirePermissions('kyc.verify')
  reject(
    @Param('id', ParseIntPipe) id: number,
    @Body() body: { reason: string },
    @CurrentUser() actor: AuthUser,
  ) {
    return this.ops.rejectKyc(id, body, actor);
  }

  /** Strictly ADMIN / SUPER_ADMIN ONLY — KYC_TEAM lacks `user.manage` and is denied 403! */
  @Post(':id/provision')
  @Roles('ADMIN', 'SUPER_ADMIN')
  @RequirePermissions('user.manage')
  provision(
    @Param('id', ParseIntPipe) id: number,
    @Body() body: { authorizeInvitationEmail: boolean },
    @CurrentUser() actor: AuthUser,
  ) {
    return this.ops.provisionApprovedApplication(id, body, actor);
  }

  @Post(':id/resend-invite')
  @Roles('ADMIN', 'SUPER_ADMIN')
  @RequirePermissions('user.manage')
  resendInvite(@Param('id', ParseIntPipe) id: number, @CurrentUser() actor: AuthUser) {
    return this.ops.resendActivationInvite(id, actor);
  }
}
