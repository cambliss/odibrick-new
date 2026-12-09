import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseIntPipe,
  Post,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { ConfigService } from '@nestjs/config';
import { Request, Response } from 'express';
import { CurrentUser, PartnerOpsSurface, Public, Roles } from '../../common/auth/decorators';
import { AuthUser } from '../../common/auth/auth.types';
import { OPS_MFA_CHALLENGE_COOKIE, StaffMfaService } from './staff-mfa.service';
import { assertOpsCsrfProtection, StaffMfaGuard } from './staff-mfa.guard';

/**
 * Dedicated internal Partner Operations staff authentication & MFA controller (`/api/ops/auth/*`).
 * Deliberately NOT decorated with @PartnerPortalPublic() or @PartnerPortalSession(), so
 * PartnerPortalGuard blocks all access on the public partner portal.
 */
@Controller('ops/auth')
@PartnerOpsSurface()
export class StaffMfaController {
  constructor(
    private readonly mfa: StaffMfaService,
    private readonly config: ConfigService,
  ) {}

  private isProd(): boolean {
    return (this.config.get<string>('app.env') ?? 'development') === 'production';
  }

  private setStaffSessionCookies(res: Response, accessToken: string, refreshToken: string) {
    const secure = this.isProd();
    const accessTtlMs = Number(this.config.get<number>('auth.accessTtl') ?? 900) * 1000;
    const refreshTtlMs = Number(this.config.get<number>('auth.refreshTtlDays') ?? 30) * 86400 * 1000;
    // Phase 9D.4: Isolated host-only staff cookies (separate from partner odb_at / odb_rt)
    res.cookie('odb_ops_at', accessToken, {
      httpOnly: true,
      sameSite: 'strict',
      secure,
      path: '/api/ops',
      maxAge: accessTtlMs,
    });
    res.cookie('odb_ops_rt', refreshToken, {
      httpOnly: true,
      sameSite: 'strict',
      secure,
      path: '/api/ops/auth',
      maxAge: refreshTtlMs,
    });
  }

  @Public()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('login')
  @HttpCode(200)
  async login(
    @Body() body: { email: string; password: string },
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    assertOpsCsrfProtection(req, this.config);
    const result = await this.mfa.loginWithPassword(body.email, body.password, { ip: req.ip });
    res.cookie(OPS_MFA_CHALLENGE_COOKIE, result.rawChallengeToken, {
      httpOnly: true,
      sameSite: 'strict',
      secure: this.isProd(),
      path: '/api/ops/auth',
      maxAge: Number(this.config.get<number>('partnerOnboarding.staffMfaChallengeTtlSeconds') ?? 300) * 1000,
    });
    return {
      mfaRequired: result.mfaRequired,
      enrollmentRequired: result.enrollmentRequired,
      expiresAt: result.expiresAt,
    };
  }

  @Public()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('mfa/enroll/begin')
  @HttpCode(200)
  async beginEnrollment(
    @Body() body: { enrollmentAuthorizationCode?: string },
    @Req() req: Request,
  ) {
    assertOpsCsrfProtection(req, this.config);
    return this.mfa.beginEnrollment(
      req.cookies?.[OPS_MFA_CHALLENGE_COOKIE],
      body?.enrollmentAuthorizationCode,
    );
  }

  @Public()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('mfa/enroll/confirm')
  @HttpCode(200)
  async confirmEnrollment(
    @Body() body: { code: string },
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    assertOpsCsrfProtection(req, this.config);
    const result = await this.mfa.confirmEnrollment(
      req.cookies?.[OPS_MFA_CHALLENGE_COOKIE],
      body.code,
      { ip: req.ip, userAgent: req.headers['user-agent'] },
    );
    res.clearCookie(OPS_MFA_CHALLENGE_COOKIE, { path: '/api/ops/auth' });
    this.setStaffSessionCookies(res, result.accessToken, result.refreshToken);
    return {
      enrolled: true,
      recoveryCodes: result.recoveryCodes,
      user: result.user,
    };
  }

  @Public()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('mfa/verify-totp')
  @HttpCode(200)
  async verifyTotp(
    @Body() body: { code: string },
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    assertOpsCsrfProtection(req, this.config);
    const result = await this.mfa.verifyTotpLogin(
      req.cookies?.[OPS_MFA_CHALLENGE_COOKIE],
      body.code,
      { ip: req.ip, userAgent: req.headers['user-agent'] },
    );
    res.clearCookie(OPS_MFA_CHALLENGE_COOKIE, { path: '/api/ops/auth' });
    this.setStaffSessionCookies(res, result.accessToken, result.refreshToken);
    return { verified: true, user: result.user };
  }

  @Public()
  @Throttle({ default: { limit: 6, ttl: 60_000 } })
  @Post('mfa/verify-recovery')
  @HttpCode(200)
  async verifyRecovery(
    @Body() body: { recoveryCode: string },
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    assertOpsCsrfProtection(req, this.config);
    const result = await this.mfa.verifyRecoveryCodeLogin(
      req.cookies?.[OPS_MFA_CHALLENGE_COOKIE],
      body.recoveryCode,
      { ip: req.ip, userAgent: req.headers['user-agent'] },
    );
    res.clearCookie(OPS_MFA_CHALLENGE_COOKIE, { path: '/api/ops/auth' });
    this.setStaffSessionCookies(res, result.accessToken, result.refreshToken);
    return {
      verified: true,
      remainingRecoveryCodes: result.remainingRecoveryCodes,
      user: result.user,
    };
  }

  @UseGuards(StaffMfaGuard)
  @Get('mfa/status')
  async status(@CurrentUser() actor: AuthUser) {
    return this.mfa.getMfaStatus(actor);
  }

  @UseGuards(StaffMfaGuard)
  @Post('mfa/recovery-codes/regenerate')
  @HttpCode(200)
  async regenerateRecoveryCodes(
    @CurrentUser() actor: AuthUser,
    @Body() body: { currentTotpCode: string },
  ) {
    return this.mfa.regenerateRecoveryCodes(actor, body.currentTotpCode);
  }

  @UseGuards(StaffMfaGuard)
  @Post('sessions/revoke-all')
  @HttpCode(200)
  async revokeAll(@CurrentUser() actor: AuthUser, @Res({ passthrough: true }) res: Response) {
    const result = await this.mfa.revokeAllOwnSessions(actor);
    res.clearCookie('odb_ops_at', { path: '/api/ops' });
    res.clearCookie('odb_ops_rt', { path: '/api/ops/auth' });
    return result;
  }

  @UseGuards(StaffMfaGuard)
  @Roles('ADMIN', 'SUPER_ADMIN')
  @Post('mfa/enroll-authorization/:userId')
  @HttpCode(200)
  async authorizeEnrollment(
    @Param('userId', ParseIntPipe) targetUserId: number,
    @Body() body: { currentTotpCode: string; reason: string },
    @CurrentUser() actor: AuthUser,
  ) {
    return this.mfa.authorizeStaffEnrollment(targetUserId, body, actor);
  }

  @UseGuards(StaffMfaGuard)
  @Roles('ADMIN', 'SUPER_ADMIN')
  @Post('mfa/reset/:userId')
  @HttpCode(200)
  async resetStaffMfa(
    @Param('userId', ParseIntPipe) targetUserId: number,
    @Body() body: { currentTotpCode: string; reason: string },
    @CurrentUser() actor: AuthUser,
  ) {
    return this.mfa.resetStaffMfa(targetUserId, body, actor);
  }

  @UseGuards(StaffMfaGuard)
  @Post('logout')
  @HttpCode(204)
  async logout(@Res({ passthrough: true }) res: Response) {
    res.clearCookie('odb_ops_at', { path: '/api/ops' });
    res.clearCookie('odb_ops_rt', { path: '/api/ops/auth' });
    res.clearCookie(OPS_MFA_CHALLENGE_COOKIE, { path: '/api/ops/auth' });
  }
}
