import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Post,
  Req,
  Res,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { Throttle } from '@nestjs/throttler';
import { ConfigService } from '@nestjs/config';
import { Request, Response } from 'express';
import { PartnerPortalPublic, Public } from '../../common/auth/decorators';
import { KYC_MAX_DOC_BYTES } from './partner-document-scanner';
import {
  PARTNER_TESTER_SESSION_COOKIE,
  PartnerInternalTesterGuard,
  PartnerInternalTesterService,
  PartnerOnboardingSubmissionGuard,
} from './partner-internal-tester.service';
import {
  APP_SESSION_COOKIE,
  PartnerOnboardingService,
} from './partner-onboarding.service';
import { PartnerOpsReviewService } from './partner-ops-review.service';
import {
  CreateApplicationSessionDto,
  SendEmailOtpDto,
  SubmitPartnerApplicationDto,
  UnlockInternalTesterDto,
  VerifyEmailOtpDto,
  VerifyMobileOtpDto,
} from './partner-onboarding.dto';

@Controller('partner-onboarding')
export class PartnerOnboardingController {
  constructor(
    private readonly onboarding: PartnerOnboardingService,
    private readonly opsReview: PartnerOpsReviewService,
    private readonly config: ConfigService,
    private readonly internalTester: PartnerInternalTesterService,
  ) {}

  private testerCookieOpts(ttlSeconds: number) {
    const isProd = (this.config.get<string>('app.env') ?? 'development') === 'production';
    return {
      httpOnly: true,
      sameSite: 'lax' as const,
      secure: isProd,
      path: '/',
      maxAge: ttlSeconds * 1000,
    };
  }

  /** Read-only internal testing gate status (never exposes access codes or secrets). */
  @Public()
  @PartnerPortalPublic()
  @Get('internal-access/status')
  getInternalAccessStatus(@Req() req: Request) {
    this.onboarding.assertFeatureEnabled();
    return this.internalTester.getAccessStatus(req.cookies?.[PARTNER_TESTER_SESSION_COOKIE]);
  }

  /** Validates server-side internal tester access code and issues short-lived HttpOnly cookie. */
  @Public()
  @PartnerPortalPublic()
  @Throttle({ default: { limit: 6, ttl: 60_000 } })
  @Post('internal-access/unlock')
  unlockInternalAccess(
    @Body() body: UnlockInternalTesterDto,
    @Res({ passthrough: true }) res: Response,
  ) {
    this.onboarding.assertFeatureEnabled();
    const issued = this.internalTester.unlockWithAccessCode(body?.accessCode);
    res.cookie(
      PARTNER_TESTER_SESSION_COOKIE,
      issued.token,
      this.testerCookieOpts(issued.ttlSeconds),
    );
    return {
      authorized: true,
      submissionEnabled: this.internalTester.isSubmissionEnabled(),
      expiresAt: issued.expiresAt,
    };
  }

  @Public()
  @PartnerPortalPublic()
  @Post('internal-access/logout')
  logoutInternalAccess(@Res({ passthrough: true }) res: Response) {
    this.onboarding.assertFeatureEnabled();
    res.clearCookie(PARTNER_TESTER_SESSION_COOKIE, { path: '/' });
    return { authorized: false };
  }

  private cookieOpts() {
    const isProd = (this.config.get<string>('app.env') ?? 'development') === 'production';
    return {
      httpOnly: true,
      sameSite: 'lax' as const,
      secure: isProd,
      path: '/api/partner-onboarding',
      maxAge: 2 * 60 * 60 * 1000, // 2 hours
    };
  }

  @Public()
  @PartnerPortalPublic()
  @UseGuards(PartnerInternalTesterGuard)
  @Throttle({ default: { limit: 15, ttl: 60_000 } })
  @Post('sessions')
  async createSession(
    @Body() dto: CreateApplicationSessionDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const result = await this.onboarding.createSession(dto, {
      ip: req.ip,
      userAgent: req.headers['user-agent'],
    });
    res.cookie(APP_SESSION_COOKIE, result.rawToken, this.cookieOpts());
    return result.session;
  }

  @Public()
  @PartnerPortalPublic()
  @UseGuards(PartnerInternalTesterGuard)
  @Get('sessions/current')
  async getCurrentSession(@Req() req: Request) {
    return this.onboarding.getSessionState(req.cookies?.[APP_SESSION_COOKIE]);
  }

  @Public()
  @PartnerPortalPublic()
  @UseGuards(PartnerInternalTesterGuard)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('sessions/verify-mobile')
  async verifyMobile(@Req() req: Request, @Body() dto: VerifyMobileOtpDto) {
    return this.onboarding.verifyMobile(req.cookies?.[APP_SESSION_COOKIE], dto);
  }

  @Public()
  @PartnerPortalPublic()
  @UseGuards(PartnerInternalTesterGuard)
  @Throttle({ default: { limit: 6, ttl: 60_000 } })
  @Post('sessions/email-otp/send')
  async sendEmailOtp(@Req() req: Request, @Body() dto: SendEmailOtpDto) {
    return this.onboarding.sendEmailOtp(req.cookies?.[APP_SESSION_COOKIE], dto, { ip: req.ip });
  }

  @Public()
  @PartnerPortalPublic()
  @UseGuards(PartnerInternalTesterGuard)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('sessions/email-otp/verify')
  async verifyEmailOtp(@Req() req: Request, @Body() dto: VerifyEmailOtpDto) {
    return this.onboarding.verifyEmailOtp(req.cookies?.[APP_SESSION_COOKIE], dto);
  }

  @Public()
  @PartnerPortalPublic()
  @UseGuards(PartnerInternalTesterGuard, PartnerOnboardingSubmissionGuard)
  @Throttle({ default: { limit: 15, ttl: 60_000 } })
  @Post('documents')
  @UseInterceptors(
    FileInterceptor('file', { limits: { fileSize: KYC_MAX_DOC_BYTES + 64 * 1024 } }),
  )
  async uploadDocument(
    @Req() req: Request,
    @Body('docSlot') docSlot: string,
    @UploadedFile() file: Express.Multer.File,
  ) {
    return this.onboarding.uploadDocument(req.cookies?.[APP_SESSION_COOKIE], docSlot, file);
  }

  @Public()
  @PartnerPortalPublic()
  @UseGuards(PartnerInternalTesterGuard, PartnerOnboardingSubmissionGuard)
  @Delete('documents/:publicId')
  async deleteDocument(@Req() req: Request, @Param('publicId') publicId: string) {
    return this.onboarding.deleteDocument(req.cookies?.[APP_SESSION_COOKIE], publicId);
  }

  @Public()
  @PartnerPortalPublic()
  @UseGuards(PartnerInternalTesterGuard, PartnerOnboardingSubmissionGuard)
  @Throttle({ default: { limit: 6, ttl: 60_000 } })
  @Post('applications/submit')
  async submitApplication(
    @Req() req: Request,
    @Body() dto: SubmitPartnerApplicationDto,
    @Res({ passthrough: true }) res: Response,
  ) {
    const result = await this.onboarding.submitApplication(
      req.cookies?.[APP_SESSION_COOKIE],
      dto,
    );
    res.clearCookie(APP_SESSION_COOKIE, { path: '/api/partner-onboarding' });
    return result;
  }

  /** Applicant correction resubmission scoped by 256-bit correction token */
  @Public()
  @PartnerPortalPublic()
  @UseGuards(PartnerInternalTesterGuard, PartnerOnboardingSubmissionGuard)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('corrections/submit')
  async submitCorrection(
    @Body()
    body: {
      token: string;
      businessName?: string;
      reraExplanation?: string;
      notes?: string;
    },
  ) {
    this.onboarding.assertFeatureEnabled();
    return this.opsReview.submitApplicantCorrection(body.token, body);
  }

  /** POST-only activation token inspection (GET never consumes or leaks token) */
  @Public()
  @PartnerPortalPublic()
  @UseGuards(PartnerInternalTesterGuard)
  @Throttle({ default: { limit: 15, ttl: 60_000 } })
  @Post('activate/inspect')
  async inspectActivation(@Body() body: { token: string }) {
    this.onboarding.assertFeatureEnabled();
    return this.opsReview.inspectActivationToken(body.token);
  }

  /** Complete partner activation (sets Argon2id password, activates user & grant) */
  @Public()
  @PartnerPortalPublic()
  @UseGuards(PartnerInternalTesterGuard)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('activate/complete')
  async completeActivation(@Body() body: { token: string; password: string }) {
    this.onboarding.assertFeatureEnabled();
    return this.opsReview.completeActivation(body.token, body.password);
  }
}
