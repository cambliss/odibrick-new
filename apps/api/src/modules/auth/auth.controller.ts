import { Body, Controller, Get, HttpCode, Post, Query, Req, Res, SetMetadata } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Request, Response } from 'express';
import { Throttle } from '@nestjs/throttler';
import { LOGIN_ACCOUNT_THROTTLE_KEY } from '../../common/auth/app-throttler.guard';
import { DEFAULT_AUTH_THROTTLE_LIMIT } from '../../config/configuration';
import { AuthService } from './auth.service';
import {
  ChangePasswordDto,
  GoogleAuthDto,
  LoginDto,
  RefreshDto,
  RegisterDto,
  SendOtpDto,
  VerifyOtpDto,
} from './auth.dto';
import {
  AllowUnverifiedContact,
  CurrentUser,
  PartnerPortalPublic,
  PartnerPortalSession,
  Public,
} from '../../common/auth/decorators';
import { AuthUser } from '../../common/auth/auth.types';

const REFRESH_COOKIE = 'odb_rt';
const ACCESS_COOKIE = 'odb_at';
const OAUTH_STATE_COOKIE = 'odb_oauth_state';

@Controller('auth')
export class AuthController {
  constructor(private readonly auth: AuthService, private readonly config: ConfigService) {}

  @Public()
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @Post('register')
  async register(@Body() dto: RegisterDto, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const result = await this.auth.register(dto, req);
    this.setCookies(res, result.accessToken, result.refreshToken);
    return {
      user: result.user,
      verificationRequired: result.verificationRequired,
      expiresIn: result.expiresIn,
    };
  }

  @Public()
  @PartnerPortalPublic()
  @SetMetadata(LOGIN_ACCOUNT_THROTTLE_KEY, true)
  @Throttle({ default: { limit: DEFAULT_AUTH_THROTTLE_LIMIT, ttl: 60_000 } })
  @HttpCode(200)
  @Post('login')
  async login(@Body() dto: LoginDto, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const result = await this.auth.login(dto, req);
    this.setCookies(res, result.accessToken, result.refreshToken);
    return {
      user: result.user,
      verificationRequired: result.verificationRequired,
      expiresIn: result.expiresIn,
    };
  }

  @Public()
  @Get('google/config')
  googleConfig() {
    return this.auth.getGoogleConfig();
  }

  @Public()
  @Get('google')
  googleAuth(
    @Query('role') role: string | undefined,
    @Query('next') next: string | undefined,
    @Res() res: Response,
  ) {
    try {
      const { url, nonce } = this.auth.createGoogleAuthRequest(role, next);
      const isProd = this.config.get('app.env') === 'production';
      res.cookie(OAUTH_STATE_COOKIE, nonce, {
        httpOnly: true,
        sameSite: 'lax',
        secure: isProd,
        path: '/',
        maxAge: 10 * 60 * 1000,
      });
      return res.redirect(url);
    } catch (err: any) {
      const safeNext = this.auth.sanitizeNextUrl(next);
      const target =
        safeNext !== '/dashboard'
          ? `/login?next=${encodeURIComponent(safeNext)}&error=${encodeURIComponent(err.message)}`
          : `/login?error=${encodeURIComponent(err.message)}`;
      return res.redirect(target);
    }
  }

  @Public()
  @Get('google/callback')
  async googleCallback(
    @Query('code') code: string | undefined,
    @Query('state') state: string | undefined,
    @Query('error') error: string | undefined,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const cookieNonce = (req as any).cookies?.[OAUTH_STATE_COOKIE] as string | undefined;
    res.clearCookie(OAUTH_STATE_COOKIE, { path: '/' });

    if (error || !code) {
      const msg = error
        ? `Google sign-in was cancelled or failed (${error}).`
        : 'Missing authorization code from Google.';
      return res.redirect(`/login?error=${encodeURIComponent(msg)}`);
    }
    try {
      const result = await this.auth.handleGoogleCallback(code, state, cookieNonce, req);
      this.setCookies(res, result.accessToken, result.refreshToken);
      return res.redirect(result.nextUrl || '/dashboard');
    } catch (err: any) {
      return res.redirect(
        `/login?error=${encodeURIComponent(err.message ?? 'Google authentication failed.')}`,
      );
    }
  }

  @Public()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @HttpCode(200)
  @Post('google')
  async loginWithGoogle(
    @Body() dto: GoogleAuthDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const result = await this.auth.loginWithGoogle(dto, req);
    this.setCookies(res, result.accessToken, result.refreshToken);
    return {
      user: result.user,
      verificationRequired: result.verificationRequired,
      expiresIn: result.expiresIn,
    };
  }

  @Public()
  @PartnerPortalPublic()
  @HttpCode(200)
  @Post('refresh')
  async refresh(@Body() dto: RefreshDto, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const token = dto.refreshToken ?? (req as any).cookies?.[REFRESH_COOKIE];
    const result = await this.auth.refresh(token, req);
    this.setCookies(res, result.accessToken, result.refreshToken);
    return { user: result.user, expiresIn: result.expiresIn };
  }

  @Public()
  @PartnerPortalPublic()
  @HttpCode(204)
  @Post('logout')
  async logout(@Req() req: Request, @Res({ passthrough: true }) res: Response, @CurrentUser() user?: AuthUser) {
    await this.auth.logout((req as any).cookies?.[REFRESH_COOKIE], user, req);
    const clearOpts = this.baseCookieOptions();
    res.clearCookie(ACCESS_COOKIE, clearOpts);
    res.clearCookie(REFRESH_COOKIE, clearOpts);
  }

  @AllowUnverifiedContact()
  @PartnerPortalSession()
  @Get('me')
  async me(@CurrentUser() user: AuthUser) {
    return this.auth.loadAuthUser(user.id);
  }

  @AllowUnverifiedContact()
  @HttpCode(204)
  @Post('password')
  async changePassword(@CurrentUser() user: AuthUser, @Body() dto: ChangePasswordDto, @Req() req: Request) {
    await this.auth.changePassword(user, dto.currentPassword, dto.newPassword, req);
  }

  @AllowUnverifiedContact()
  @Get('otp/status')
  async otpStatus(@CurrentUser() user: AuthUser) {
    return this.auth.otpStatus(user);
  }

  @AllowUnverifiedContact()
  @Throttle({ default: { limit: 6, ttl: 60_000 } })
  @HttpCode(200)
  @Post('otp/send')
  async sendOtp(@CurrentUser() user: AuthUser, @Body() dto: SendOtpDto, @Req() req: Request) {
    return this.auth.sendOtp(user, dto, req);
  }

  @AllowUnverifiedContact()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @HttpCode(200)
  @Post('otp/verify')
  async verifyOtp(
    @CurrentUser() user: AuthUser,
    @Body() dto: VerifyOtpDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const result = await this.auth.verifyOtp(user, dto, req);
    this.setCookies(res, result.accessToken, result.refreshToken);
    return {
      verified: result.verified,
      channel: result.channel,
      user: result.user,
      expiresIn: result.expiresIn,
    };
  }

  @AllowUnverifiedContact()
  @Throttle({ default: { limit: 15, ttl: 60_000 } })
  @Get('otp/sandbox-codes')
  async sandboxCodes(@CurrentUser() user: AuthUser, @Req() req: Request) {
    return this.auth.getSandboxOtpCodes(user, req);
  }

  private baseCookieOptions() {
    const secure = this.config.get('app.env') === 'production';
    return { httpOnly: true as const, secure, sameSite: 'lax' as const, path: '/' };
  }

  private setCookies(res: Response, accessToken: string, refreshToken: string) {
    const base = this.baseCookieOptions();
    res.cookie(ACCESS_COOKIE, accessToken, { ...base, maxAge: this.config.get<number>('auth.accessTtl')! * 1000 });
    res.cookie(REFRESH_COOKIE, refreshToken, {
      ...base,
      maxAge: this.config.get<number>('auth.refreshTtlDays')! * 86_400_000,
    });
  }
}
