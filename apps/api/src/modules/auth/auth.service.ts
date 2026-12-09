import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { createHash, randomInt, randomUUID } from 'crypto';
import { Request } from 'express';
import { DatabaseService } from '../../common/database/database.service';
import { AuditService } from '../../common/audit/audit.service';
import { createHmac } from 'crypto';
import { AccessTokenPayload, AuthUser, OtpChannel, RoleCode, STAFF_ROLES } from '../../common/auth/auth.types';
import { PartnerOnboardingAuthService } from '../../common/auth/partner-onboarding-auth.service';
import { newPublicId } from '../../common/util/ids';
import { decryptField, encryptField, randomToken, safeEqual, sha256 } from '../../common/util/crypto';
import { hashPasswordWithPepper, verifyPasswordWithPepper } from '../../common/util/password';
import { GoogleAuthDto, LoginDto, RegisterDto, SendOtpDto, VerifyOtpDto } from './auth.dto';

const SELF_SERVICE_ROLES: RoleCode[] = ['TENANT', 'OWNER', 'AGENT', 'BUILDER'];
const MAX_FAILED_ATTEMPTS = 8;
const LOCK_MINUTES = 15;
const ALLOWED_SANDBOX_DATABASES = new Set(['odibrick_staging', 'odibrick_test']);
const PRODUCTION_DOMAIN_PATTERN = /(?:^|https?:\/\/)(?:www\.)?odibrick\.com(?:\/|$)/i;

export const OTP_EXPIRY_MINUTES = 10;
export const OTP_MAX_ATTEMPTS = 5;
export const OTP_RESEND_COOLDOWN_SECONDS = 60;
export const OTP_RATE_LIMIT_WINDOW_MINUTES = 15;
export const OTP_RATE_LIMIT_MAX_SENDS = 5;
export const DEFAULT_TERMS_VERSION = 'v1.0';

export interface TokenPair {
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
}

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  constructor(
    private readonly db: DatabaseService,
    private readonly jwt: JwtService,
    private readonly config: ConfigService,
    private readonly audit: AuditService,
    @Optional() private readonly partnerAuth?: PartnerOnboardingAuthService,
  ) {}

  // ------------------------------------------------------------------ register
  async register(
    dto: RegisterDto,
    req?: Request,
  ): Promise<{ user: AuthUser; verificationRequired: boolean } & TokenPair> {
    if (this.partnerAuth?.isPartnerOnboardingMode()) {
      // Defence in depth: the portal guard already blocks this route.
      throw new ForbiddenException('Registration is not available.');
    }
    if (!SELF_SERVICE_ROLES.includes(dto.role)) {
      throw new ForbiddenException('Staff accounts are created by an administrator.');
    }

    const phone = dto.phone?.trim() ?? '';
    if (!/^[0-9]{10}$|^\+[0-9]{11,14}$/.test(phone)) {
      throw new BadRequestException('Enter a 10-digit mobile number.');
    }
    if (dto.termsAccepted !== true) {
      throw new BadRequestException('Please accept the terms of use and privacy policy.');
    }

    const email = dto.email.trim().toLowerCase();
    const existing = await this.db.one<{ id: number }>(
      'SELECT id FROM users WHERE email = ? OR phone = ? LIMIT 1',
      [email, phone],
    );
    if (existing) throw new ConflictException('An account already exists with this email or phone.');

    const passwordHash = await this.hashPassword(dto.password);
    const publicId = newPublicId();
    const termsVersion = dto.termsVersion?.trim() || DEFAULT_TERMS_VERSION;
    const ip = this.ipOf(req);

    const userId = await this.db.transaction(async (conn) => {
      const [res]: any = await conn.execute(
        `INSERT INTO users (
           public_id, email, phone, password_hash, full_name, status,
           email_verified_at, phone_verified_at, terms_accepted_at, terms_version, terms_accepted_ip
         )
         VALUES (?, ?, ?, ?, ?, 'PENDING', NULL, NULL, NOW(), ?, ?)`,
        [publicId, email, phone, passwordHash, dto.fullName.trim(), termsVersion, ip],
      );
      const id = res.insertId as number;

      await conn.execute(
        'INSERT INTO user_roles (user_id, role_id) SELECT ?, id FROM roles WHERE code = ?',
        [id, dto.role],
      );
      await conn.execute('INSERT INTO user_profiles (user_id, city) VALUES (?, ?)', [id, dto.city ?? null]);

      switch (dto.role) {
        case 'OWNER':
          await conn.execute('INSERT INTO owners (user_id) VALUES (?)', [id]);
          break;
        case 'TENANT':
          await conn.execute('INSERT INTO tenants (user_id) VALUES (?)', [id]);
          break;
        case 'AGENT':
          await conn.execute('INSERT INTO agents (user_id, agency_name) VALUES (?, ?)', [
            id,
            dto.organisationName ?? dto.fullName.trim(),
          ]);
          break;
        case 'BUILDER':
          await conn.execute('INSERT INTO builders (user_id, company_name) VALUES (?, ?)', [
            id,
            dto.organisationName ?? dto.fullName.trim(),
          ]);
          break;
      }
      return id;
    });

    await this.createOtpChallengeInternal(userId, 'EMAIL', email, 'REGISTRATION', req);
    await this.createOtpChallengeInternal(userId, 'SMS', phone, 'REGISTRATION', req);

    const user = await this.loadAuthUser(userId);
    await this.audit.record({
      actor: user,
      action: 'auth.registered',
      objectType: 'user',
      objectId: userId,
      metadata: { role: dto.role, termsAccepted: true, termsVersion },
      req,
    });
    const tokens = await this.issueTokens(user, req);
    return { user, verificationRequired: !user.contactVerified, ...tokens };
  }

  // --------------------------------------------------------------------- login
  async login(dto: LoginDto, req?: Request): Promise<{ user: AuthUser; verificationRequired: boolean } & TokenPair> {
    const row = await this.db.one<any>(
      `SELECT id, password_hash, status, failed_attempts, locked_until
         FROM users WHERE email = ? AND deleted_at IS NULL LIMIT 1`,
      [dto.email.toLowerCase()],
    );

    // Same message for unknown email and wrong password: no account enumeration.
    const genericFailure = new UnauthorizedException('Email or password is incorrect.');
    // Restricted partner portal (Phase 8C): every refusal is the same generic failure so
    // account existence, status, lockout and role information are never revealed.
    const partnerPortal = this.partnerAuth?.isPartnerOnboardingMode() === true;
    if (!row) throw genericFailure;

    if (row.locked_until && new Date(row.locked_until) > new Date()) {
      if (partnerPortal) throw genericFailure;
      throw new UnauthorizedException(
        `Too many attempts. Try again after ${new Date(row.locked_until).toLocaleTimeString('en-IN')}.`,
      );
    }
    if (row.status === 'SUSPENDED' || row.status === 'DISABLED') {
      if (partnerPortal) throw genericFailure;
      throw new ForbiddenException('This account is not active. Contact Odibrick support.');
    }

    const valid = await this.verifyPassword(row.password_hash, dto.password);
    if (!valid) {
      const attempts = row.failed_attempts + 1;
      await this.db.execute(
        `UPDATE users SET failed_attempts = ?, locked_until = ? WHERE id = ?`,
        [
          attempts,
          attempts >= MAX_FAILED_ATTEMPTS ? new Date(Date.now() + LOCK_MINUTES * 60_000) : null,
          row.id,
        ],
      );
      await this.audit.record({
        action: 'auth.login_failed', objectType: 'user', objectId: row.id, result: 'FAILURE', req,
      });
      throw genericFailure;
    }

    // Acquire row lock on `users` inside a transaction AFTER Argon2id verification so
    // concurrent password resets, suspensions, or grant revocations cannot race with login.
    const { user, tokens } = await this.db.transaction(async (conn) => {
      const [lockedRows] = await conn.query<any[]>(
        `SELECT id, status, password_hash, session_version
           FROM users
          WHERE id = ? AND deleted_at IS NULL
          FOR UPDATE`,
        [row.id],
      );
      const locked = lockedRows?.[0];
      if (!locked || locked.status !== 'ACTIVE' || locked.password_hash !== row.password_hash) {
        throw genericFailure;
      }

      if (partnerPortal) {
        const eligible = await this.isPartnerEligibleOnConn(conn, row.id);
        if (!eligible) {
          await this.audit.record({
            action: 'auth.partner_portal_denied', objectType: 'user', objectId: row.id, result: 'DENIED', req,
          });
          throw genericFailure;
        }
      }

      await conn.execute(
        `UPDATE users SET failed_attempts = 0, locked_until = NULL, last_login_at = NOW(), last_login_ip = ?
           WHERE id = ?`,
        [this.ipOf(req), row.id],
      );

      const loadedUser = await this.loadAuthUser(row.id, conn);
      loadedUser.sessionVersion = Number(locked.session_version ?? 1);
      const issued = await this.issueTokens(loadedUser, req, undefined, conn);
      return { user: loadedUser, tokens: issued };
    });

    await this.audit.record({ actor: user, action: 'auth.login', objectType: 'user', objectId: row.id, req });
    const bypassContactRedirect = user.partnerOnboarding?.canBypassContactOtpForListing === true;
    return { user, verificationRequired: !user.contactVerified && !bypassContactRedirect, ...tokens };
  }

  // ------------------------------------------------------------------- refresh
  async refresh(refreshToken: string, req?: Request): Promise<{ user: AuthUser } & TokenPair> {
    if (!refreshToken) throw new UnauthorizedException('Session expired. Sign in again.');
    const hash = sha256(refreshToken);

    const stored = await this.db.one<any>(
      `SELECT id, user_id, family_id, expires_at, revoked_at FROM refresh_tokens WHERE token_hash = ? LIMIT 1`,
      [hash],
    );
    if (!stored) throw new UnauthorizedException('Session expired. Sign in again.');

    // Reuse of a rotated token means the family is compromised: revoke all of it.
    if (stored.revoked_at) {
      await this.db.execute(
        `UPDATE refresh_tokens SET revoked_at = NOW() WHERE family_id = ? AND revoked_at IS NULL`,
        [stored.family_id],
      );
      await this.audit.record({
        action: 'auth.refresh_reuse_detected', objectType: 'user', objectId: stored.user_id,
        result: 'DENIED', req,
      });
      throw new UnauthorizedException('Session ended for security reasons. Sign in again.');
    }
    if (new Date(stored.expires_at) < new Date()) {
      throw new UnauthorizedException('Session expired. Sign in again.');
    }

    const partnerPortal = this.partnerAuth?.isPartnerOnboardingMode() === true;

    // Transaction-safe refresh rotation with consistent lock ordering:
    // lock `users` FIRST, then `refresh_tokens`, matching password-reset/suspend/revoke.
    return this.db.transaction(async (conn) => {
      const [userRows] = await conn.query<any[]>(
        `SELECT id, status, session_version
           FROM users
          WHERE id = ? AND deleted_at IS NULL
          FOR UPDATE`,
        [stored.user_id],
      );
      const lockedUser = userRows?.[0];
      if (!lockedUser || lockedUser.status !== 'ACTIVE') {
        await conn.execute(
          `UPDATE refresh_tokens SET revoked_at = NOW() WHERE family_id = ? AND revoked_at IS NULL`,
          [stored.family_id],
        );
        throw new UnauthorizedException('Session expired. Sign in again.');
      }

      const [tokenRows] = await conn.query<any[]>(
        `SELECT id, user_id, family_id, expires_at, revoked_at, mfa_verified, mfa_verified_at
           FROM refresh_tokens
          WHERE id = ?
          FOR UPDATE`,
        [stored.id],
      );
      const lockedToken = tokenRows?.[0];
      if (!lockedToken || lockedToken.revoked_at || new Date(lockedToken.expires_at) < new Date()) {
        if (lockedToken?.revoked_at) {
          await conn.execute(
            `UPDATE refresh_tokens SET revoked_at = NOW() WHERE family_id = ? AND revoked_at IS NULL`,
            [stored.family_id],
          );
        }
        throw new UnauthorizedException('Session expired. Sign in again.');
      }

      // Phase 9D.1: Refresh token rotation NEVER upgrades a non-MFA session to MFA-verified.
      // If the refresh token was MFA-verified, re-verify that the staff user's MFA credential
      // is still ACTIVE before preserving MFA assurance across rotation.
      let mfaAssurance: { mfaVerified: true; mfaVerifiedAt: Date } | undefined;
      if (Boolean(lockedToken.mfa_verified)) {
        const [mfaRows] = await conn.query<any[]>(
          `SELECT status FROM staff_mfa_credentials WHERE user_id = ? LIMIT 1`,
          [stored.user_id],
        );
        const mfaCred = mfaRows?.[0];
        if (!mfaCred || mfaCred.status !== 'ACTIVE') {
          await conn.execute(
            `UPDATE refresh_tokens SET revoked_at = NOW() WHERE family_id = ? AND revoked_at IS NULL`,
            [stored.family_id],
          );
          await this.audit.record({
            action: 'staff_mfa.refresh_denied_inactive',
            objectType: 'user',
            objectId: stored.user_id,
            result: 'DENIED',
            req,
          });
          throw new UnauthorizedException('Multi-factor authentication verification required. Sign in again.');
        }
        mfaAssurance = {
          mfaVerified: true,
          mfaVerifiedAt: lockedToken.mfa_verified_at ? new Date(lockedToken.mfa_verified_at) : new Date(),
        };
      }

      // Restricted partner portal: a refresh token never outlives the administrator grant.
      if (partnerPortal) {
        const eligible = await this.isPartnerEligibleOnConn(conn, stored.user_id);
        if (!eligible) {
          await conn.execute(
            `UPDATE refresh_tokens SET revoked_at = NOW() WHERE family_id = ? AND revoked_at IS NULL`,
            [stored.family_id],
          );
          await this.audit.record({
            action: 'auth.partner_portal_denied', objectType: 'user', objectId: stored.user_id,
            result: 'DENIED', metadata: { stage: 'refresh' }, req,
          });
          throw new UnauthorizedException('Session expired. Sign in again.');
        }
      }

      const user = await this.loadAuthUser(stored.user_id, conn);
      user.sessionVersion = Number(lockedUser.session_version ?? 1);
      if (mfaAssurance) {
        user.mfaVerified = true;
        user.mfaVerifiedAt = Math.floor(mfaAssurance.mfaVerifiedAt.getTime() / 1000);
      }
      const tokens = await this.issueTokens(user, req, stored.family_id, conn, mfaAssurance);
      await conn.execute(
        `UPDATE refresh_tokens SET revoked_at = NOW(), replaced_by =
           (SELECT id FROM (SELECT id FROM refresh_tokens WHERE token_hash = ?) t)
         WHERE id = ?`,
        [sha256(tokens.refreshToken), stored.id],
      );
      return { user, ...tokens };
    });
  }

  // -------------------------------------------------------------------- logout
  async logout(refreshToken: string | undefined, user?: AuthUser, req?: Request): Promise<void> {
    const partnerPortal = this.partnerAuth?.isPartnerOnboardingMode() === true;

    if (partnerPortal) {
      // SEC-8F2-04: Account-wide partner logout using monotonic users.session_version.
      // Never trusts client-supplied user IDs and never allows a stale, expired, or
      // already-revoked token to invalidate a newer valid session.
      const rtHash = refreshToken ? sha256(refreshToken) : null;
      let candidateUserId: number | null = user?.id ?? null;

      if (!candidateUserId && rtHash) {
        const storedRt = await this.db.one<{ user_id: number; revoked_at: Date | null; expires_at: Date }>(
          'SELECT user_id, revoked_at, expires_at FROM refresh_tokens WHERE token_hash = ? LIMIT 1',
          [rtHash],
        );
        if (storedRt && !storedRt.revoked_at && new Date(storedRt.expires_at) >= new Date()) {
          candidateUserId = Number(storedRt.user_id);
        }
      }

      if (!candidateUserId) {
        return; // Idempotent logout for already logged-out or stale callers.
      }

      const invalidated = await this.db.transaction(async (conn) => {
        // Consistent lock ordering: lock `users` FIRST, then `refresh_tokens`.
        const [userRows] = await conn.query<any[]>(
          'SELECT id, status, session_version FROM users WHERE id = ? AND deleted_at IS NULL FOR UPDATE',
          [candidateUserId],
        );
        const lockedUser = userRows?.[0];
        if (!lockedUser) return false;

        let authenticatedCurrentSession =
          user?.id === Number(lockedUser.id) &&
          Number.isInteger(user.sessionVersion) &&
          user.sessionVersion === Number(lockedUser.session_version ?? 1);

        if (!authenticatedCurrentSession && rtHash) {
          const [rtRows] = await conn.query<any[]>(
            'SELECT id, user_id, revoked_at, expires_at FROM refresh_tokens WHERE token_hash = ? FOR UPDATE',
            [rtHash],
          );
          const lockedRt = rtRows?.[0];
          if (
            lockedRt &&
            Number(lockedRt.user_id) === Number(lockedUser.id) &&
            !lockedRt.revoked_at &&
            new Date(lockedRt.expires_at) >= new Date()
          ) {
            authenticatedCurrentSession = true;
          }
        }

        if (!authenticatedCurrentSession) {
          // Stale/revoked token must NEVER invalidate a newer valid session.
          return false;
        }

        await conn.execute(
          'UPDATE users SET session_version = session_version + 1 WHERE id = ?',
          [lockedUser.id],
        );
        await conn.execute(
          'UPDATE refresh_tokens SET revoked_at = NOW() WHERE user_id = ? AND revoked_at IS NULL',
          [lockedUser.id],
        );
        return true;
      });

      if (invalidated) {
        await this.audit.record({
          actor: user,
          action: 'auth.logout',
          objectType: 'user',
          objectId: candidateUserId,
          metadata: { partnerPortalAccountWideLogout: true },
          req,
        });
      }
      return;
    }

    if (refreshToken) {
      await this.db.execute(
        'UPDATE refresh_tokens SET revoked_at = NOW() WHERE token_hash = ? AND revoked_at IS NULL',
        [sha256(refreshToken)],
      );
    }
    if (user) {
      await this.audit.record({ actor: user, action: 'auth.logout', objectType: 'user', objectId: user.id, req });
    }
  }

  async changePassword(user: AuthUser, currentPassword: string, newPassword: string, req?: Request): Promise<void> {
    const row = await this.db.one<any>('SELECT password_hash FROM users WHERE id = ?', [user.id]);
    if (!row || !(await this.verifyPassword(row.password_hash, currentPassword))) {
      throw new BadRequestException('Current password is incorrect.');
    }
    const newHash = await this.hashPassword(newPassword);
    await this.db.transaction(async (conn) => {
      await conn.query(`SELECT id FROM users WHERE id = ? AND deleted_at IS NULL FOR UPDATE`, [user.id]);
      await conn.execute(
        `UPDATE users
            SET password_hash = ?,
                password_changed_at = NOW(),
                session_version = session_version + 1
          WHERE id = ?`,
        [newHash, user.id],
      );
      await conn.execute(
        'UPDATE refresh_tokens SET revoked_at = NOW() WHERE user_id = ? AND revoked_at IS NULL',
        [user.id],
      );
    });
    await this.audit.record({ actor: user, action: 'auth.password_changed', objectType: 'user', objectId: user.id, req });
  }

  // ------------------------------------------------------------- google oauth
  private isGoogleConfigured(): boolean {
    const clientId = (this.config.get<string>('auth.googleClientId') ?? '').trim();
    const clientSecret = (this.config.get<string>('auth.googleClientSecret') ?? '').trim();
    return Boolean(clientId && clientSecret);
  }

  private getOAuthStateSecret(): string {
    const secret =
      (this.config.get<string>('auth.accessSecret') ?? '').trim() ||
      (this.config.get<string>('auth.refreshSecret') ?? '').trim();
    if (!secret) {
      throw new BadRequestException('OAuth state signing secret is not configured.');
    }
    return secret;
  }

  sanitizeNextUrl(next?: string): string {
    if (!next || typeof next !== 'string') return '/dashboard';
    const trimmed = next.trim();
    if (
      !trimmed.startsWith('/') ||
      trimmed.startsWith('//') ||
      trimmed.includes('\\') ||
      trimmed.includes('://') ||
      /[\r\n\0]/.test(trimmed)
    ) {
      return '/dashboard';
    }
    return trimmed;
  }

  getGoogleConfig(): { enabled: boolean; clientId?: string } {
    if (this.partnerAuth?.isPartnerOnboardingMode()) {
      return { enabled: false };
    }
    const enabled = this.isGoogleConfigured();
    const clientId = (this.config.get<string>('auth.googleClientId') ?? '').trim();
    return {
      enabled,
      clientId: enabled ? clientId : undefined,
    };
  }

  createGoogleAuthRequest(role?: string, next?: string): { url: string; nonce: string } {
    if (this.partnerAuth?.isPartnerOnboardingMode()) {
      throw new ForbiddenException('Google sign-in is not available in the partner portal.');
    }
    if (!this.isGoogleConfigured()) {
      throw new BadRequestException(
        'Google OAuth is not configured. Please set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET.',
      );
    }
    const clientId = (this.config.get<string>('auth.googleClientId') ?? '').trim();
    const webUrl = this.config.get<string>('app.webUrl') ?? 'http://localhost:3000';
    const callbackUrl =
      (this.config.get<string>('auth.googleCallbackUrl') ?? '').trim() ||
      `${webUrl}/api/auth/google/callback`;

    const nonce = randomToken(32);
    const statePayload = JSON.stringify({
      nonce,
      role: role && SELF_SERVICE_ROLES.includes(role as RoleCode) ? role : 'TENANT',
      next: this.sanitizeNextUrl(next),
      iat: Date.now(),
    });
    const payloadB64 = Buffer.from(statePayload).toString('base64url');
    const sig = createHmac('sha256', this.getOAuthStateSecret()).update(payloadB64).digest('hex');
    const state = `${payloadB64}.${sig}`;

    const params = new URLSearchParams({
      client_id: clientId,
      redirect_uri: callbackUrl,
      response_type: 'code',
      scope: 'openid email profile',
      access_type: 'offline',
      prompt: 'select_account',
      state,
    });

    return {
      url: `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`,
      nonce,
    };
  }

  getGoogleAuthUrl(role?: string, next?: string): string {
    return this.createGoogleAuthRequest(role, next).url;
  }

  private verifyGoogleOAuthState(
    stateStr: string | undefined,
    cookieNonce: string | undefined,
  ): { role: RoleCode; nextUrl: string } {
    if (!stateStr || !cookieNonce) {
      throw new UnauthorizedException('Invalid or missing OAuth state. Please try signing in again.');
    }
    const parts = stateStr.split('.');
    if (parts.length !== 2) {
      throw new UnauthorizedException('Malformed OAuth state parameter.');
    }
    const [payloadB64, providedSig] = parts;
    const expectedSig = createHmac('sha256', this.getOAuthStateSecret())
      .update(payloadB64)
      .digest('hex');
    if (!safeEqual(providedSig, expectedSig)) {
      throw new UnauthorizedException('Invalid OAuth state signature.');
    }

    let decoded: { nonce?: string; role?: string; next?: string; iat?: number };
    try {
      decoded = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
    } catch {
      throw new UnauthorizedException('Could not parse OAuth state.');
    }

    if (!decoded.nonce || !safeEqual(decoded.nonce, cookieNonce)) {
      throw new UnauthorizedException('OAuth CSRF nonce mismatch.');
    }
    const maxAgeMs = 10 * 60 * 1000;
    if (!decoded.iat || Date.now() - decoded.iat > maxAgeMs || decoded.iat > Date.now() + 60_000) {
      throw new UnauthorizedException('OAuth state has expired. Please try signing in again.');
    }

    const role: RoleCode =
      decoded.role && SELF_SERVICE_ROLES.includes(decoded.role as RoleCode)
        ? (decoded.role as RoleCode)
        : 'TENANT';
    const nextUrl = this.sanitizeNextUrl(decoded.next);
    return { role, nextUrl };
  }

  async handleGoogleCallback(
    code: string,
    stateStr?: string,
    cookieNonce?: string,
    req?: Request,
  ): Promise<{ user: AuthUser; verificationRequired: boolean; nextUrl: string } & TokenPair> {
    if (this.partnerAuth?.isPartnerOnboardingMode()) {
      throw new ForbiddenException('Google sign-in is not available in the partner portal.');
    }
    if (!this.isGoogleConfigured()) {
      throw new BadRequestException('Google authentication credentials are not configured on the server.');
    }
    const clientId = (this.config.get<string>('auth.googleClientId') ?? '').trim();
    const clientSecret = (this.config.get<string>('auth.googleClientSecret') ?? '').trim();
    const webUrl = this.config.get<string>('app.webUrl') ?? 'http://localhost:3000';
    const callbackUrl =
      (this.config.get<string>('auth.googleCallbackUrl') ?? '').trim() ||
      `${webUrl}/api/auth/google/callback`;

    const { role, nextUrl } = this.verifyGoogleOAuthState(stateStr, cookieNonce);

    const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code,
        client_id: clientId,
        client_secret: clientSecret,
        redirect_uri: callbackUrl,
        grant_type: 'authorization_code',
      }),
    });

    if (!tokenRes.ok) {
      const errText = await tokenRes.text();
      this.logger.error(`Google token exchange failed: ${tokenRes.status} ${errText}`);
      throw new UnauthorizedException('Failed to exchange authorization code with Google.');
    }

    const tokenData = (await tokenRes.json()) as { access_token?: string; id_token?: string };
    if (!tokenData.access_token) {
      throw new UnauthorizedException('No access token returned by Google.');
    }

    const userinfoRes = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
      headers: { Authorization: `Bearer ${tokenData.access_token}` },
    });

    if (!userinfoRes.ok) {
      throw new UnauthorizedException('Failed to retrieve user profile from Google.');
    }

    const profile = (await userinfoRes.json()) as {
      email?: string;
      email_verified?: boolean | string;
      name?: string;
      picture?: string;
    };

    if (!profile.email) {
      throw new BadRequestException('Google account does not have an associated email address.');
    }
    if (profile.email_verified !== true && profile.email_verified !== 'true') {
      throw new UnauthorizedException('Google account email is not verified.');
    }

    const authResult = await this.authenticateGoogleUser(
      {
        email: profile.email,
        name: profile.name,
        picture: profile.picture,
      },
      role,
      req,
    );

    return { ...authResult, nextUrl };
  }

  async loginWithGoogle(
    dto: GoogleAuthDto,
    req?: Request,
  ): Promise<{ user: AuthUser; verificationRequired: boolean } & TokenPair> {
    if (this.partnerAuth?.isPartnerOnboardingMode()) {
      throw new ForbiddenException('Google sign-in is not available in the partner portal.');
    }
    if (!this.isGoogleConfigured()) {
      throw new BadRequestException('Google OAuth is not configured on the server.');
    }
    if (!dto.idToken) {
      throw new BadRequestException('A valid Google ID token is required.');
    }

    const expectedClientId = (this.config.get<string>('auth.googleClientId') ?? '').trim();
    const verifyRes = await fetch(
      `https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(dto.idToken)}`,
    );
    if (!verifyRes.ok) {
      throw new UnauthorizedException('Invalid Google ID token.');
    }

    const tokenInfo = (await verifyRes.json()) as {
      email?: string;
      email_verified?: string | boolean;
      name?: string;
      picture?: string;
      aud?: string;
      iss?: string;
      exp?: string | number;
    };

    if (!tokenInfo.aud || !safeEqual(tokenInfo.aud, expectedClientId)) {
      throw new UnauthorizedException('Google ID token audience does not match this application.');
    }

    const validIssuers = new Set(['https://accounts.google.com', 'accounts.google.com']);
    if (!tokenInfo.iss || !validIssuers.has(tokenInfo.iss)) {
      throw new UnauthorizedException('Invalid Google ID token issuer.');
    }

    const expSec = Number(tokenInfo.exp);
    if (!Number.isFinite(expSec) || expSec * 1000 <= Date.now()) {
      throw new UnauthorizedException('Google ID token has expired.');
    }

    if (tokenInfo.email_verified !== true && tokenInfo.email_verified !== 'true') {
      throw new UnauthorizedException('Google account email is not verified.');
    }

    if (!tokenInfo.email) {
      throw new BadRequestException('Google token does not contain an email address.');
    }

    return this.authenticateGoogleUser(
      {
        email: tokenInfo.email,
        name: tokenInfo.name,
        picture: tokenInfo.picture,
      },
      dto.role ?? 'TENANT',
      req,
    );
  }

  private async authenticateGoogleUser(
    profile: { email: string; name?: string; picture?: string },
    requestedRole: RoleCode = 'TENANT',
    req?: Request,
  ): Promise<{ user: AuthUser; verificationRequired: boolean } & TokenPair> {
    const email = profile.email.trim().toLowerCase();
    const existing = await this.db.one<any>(
      `SELECT id, status, email_verified_at, phone_verified_at, locked_until
         FROM users
        WHERE email = ? AND deleted_at IS NULL
        LIMIT 1`,
      [email],
    );

    let userId: number;

    if (existing) {
      if (existing.status === 'SUSPENDED' || existing.status === 'DISABLED') {
        throw new ForbiddenException('This account is not active. Contact Odibrick support.');
      }
      if (existing.locked_until && new Date(existing.locked_until).getTime() > Date.now()) {
        throw new ForbiddenException('This account is temporarily locked. Try again later.');
      }

      const roleRows = await this.db.query<{ code: RoleCode }>(
        `SELECT r.code
           FROM user_roles ur
           JOIN roles r ON r.id = ur.role_id
          WHERE ur.user_id = ?`,
        [existing.id],
      );
      if (roleRows.some((r) => STAFF_ROLES.includes(r.code))) {
        throw new ForbiddenException(
          'Staff and administrator accounts must sign in with email and password.',
        );
      }

      if (!existing.email_verified_at) {
        throw new ForbiddenException(
          'Existing account email is not verified. Sign in with your password and verify your email first.',
        );
      }

      userId = existing.id;
      await this.db.execute(
        `UPDATE users
            SET last_login_at = NOW(),
                last_login_ip = ?
          WHERE id = ?`,
        [this.ipOf(req), userId],
      );
    } else {
      const role = SELF_SERVICE_ROLES.includes(requestedRole) ? requestedRole : 'TENANT';
      const fullName = profile.name?.trim() || email.split('@')[0];
      const publicId = newPublicId();
      const ip = this.ipOf(req);
      const randomPassword = randomToken(32);
      const passwordHash = await this.hashPassword(randomPassword);

      userId = await this.db.transaction(async (conn) => {
        const [res]: any = await conn.execute(
          `INSERT INTO users (
             public_id, email, phone, password_hash, full_name, status,
             email_verified_at, phone_verified_at, terms_accepted_at, terms_version, terms_accepted_ip
           )
           VALUES (?, ?, NULL, ?, ?, 'ACTIVE', NOW(), NULL, NOW(), 'v1.0', ?)`,
          [publicId, email, passwordHash, fullName, ip],
        );
        const newId = res.insertId as number;

        await conn.execute(
          'INSERT INTO user_roles (user_id, role_id) SELECT ?, id FROM roles WHERE code = ?',
          [newId, role],
        );

        await conn.execute(
          'INSERT INTO user_profiles (user_id, avatar_path) VALUES (?, ?)',
          [newId, profile.picture ?? null],
        );

        switch (role) {
          case 'OWNER':
            await conn.execute('INSERT INTO owners (user_id) VALUES (?)', [newId]);
            break;
          case 'TENANT':
            await conn.execute('INSERT INTO tenants (user_id) VALUES (?)', [newId]);
            break;
          case 'AGENT':
            await conn.execute('INSERT INTO agents (user_id, agency_name) VALUES (?, ?)', [newId, fullName]);
            break;
          case 'BUILDER':
            await conn.execute('INSERT INTO builders (user_id, company_name) VALUES (?, ?)', [newId, fullName]);
            break;
        }

        return newId;
      });

      await this.audit.record({
        action: 'auth.google_registered',
        objectType: 'user',
        objectId: userId,
        metadata: { email, role, provider: 'google' },
        req,
      });
    }

    const user = await this.loadAuthUser(userId);
    await this.audit.record({
      actor: user,
      action: 'auth.google_login',
      objectType: 'user',
      objectId: userId,
      metadata: { email, provider: 'google' },
      req,
    });

    const tokens = await this.issueTokens(user, req);
    return { user, verificationRequired: !user.contactVerified, ...tokens };
  }

  // -------------------------------------------------------- contact OTP engine
  async sendOtp(user: AuthUser, dto: SendOtpDto, req?: Request) {
    const account = await this.db.one<any>(
      `SELECT id, email, phone, status, email_verified_at, phone_verified_at
         FROM users WHERE id = ? AND deleted_at IS NULL LIMIT 1`,
      [user.id],
    );
    if (!account) throw new UnauthorizedException('Account not found.');

    let destination: string;
    if (dto.channel === 'EMAIL') {
      if (account.email_verified_at) {
        throw new BadRequestException('Email address is already verified.');
      }
      destination = account.email;
    } else if (dto.channel === 'SMS') {
      if (!account.phone) {
        throw new BadRequestException('No mobile number is registered on this account.');
      }
      if (account.phone_verified_at) {
        throw new BadRequestException('Mobile number is already verified.');
      }
      destination = account.phone;
    } else {
      throw new BadRequestException('Choose EMAIL or SMS verification.');
    }

    const lastOtp = await this.db.one<any>(
      `SELECT id, created_at FROM otp_verifications
        WHERE user_id = ? AND channel = ? ORDER BY id DESC LIMIT 1`,
      [user.id, dto.channel],
    );
    if (lastOtp?.created_at) {
      const elapsedMs = Date.now() - new Date(lastOtp.created_at).getTime();
      const cooldownMs = OTP_RESEND_COOLDOWN_SECONDS * 1000;
      if (elapsedMs < cooldownMs) {
        const remainingSeconds = Math.max(1, Math.ceil((cooldownMs - elapsedMs) / 1000));
        throw new BadRequestException(
          `Please wait ${remainingSeconds}s before requesting another verification code.`,
        );
      }
    }

    const windowStart = new Date(Date.now() - OTP_RATE_LIMIT_WINDOW_MINUTES * 60_000);
    const windowCount = await this.db.one<{ c: number }>(
      `SELECT COUNT(*) AS c FROM otp_verifications
        WHERE user_id = ? AND channel = ? AND created_at > ?`,
      [user.id, dto.channel, windowStart],
    );
    if ((windowCount?.c ?? 0) >= OTP_RATE_LIMIT_MAX_SENDS) {
      throw new BadRequestException(
        'Too many verification codes requested. Please wait 15 minutes before trying again.',
      );
    }

    const challenge = await this.createOtpChallengeInternal(
      user.id,
      dto.channel,
      destination,
      'CONTACT_VERIFICATION',
      req,
    );

    await this.audit.record({
      actor: user,
      action: 'auth.otp_sent',
      objectType: 'user',
      objectId: user.id,
      metadata: {
        channel: dto.channel,
        maskedDestination: this.maskDestination(dto.channel, destination),
      },
      req,
    });

    return {
      channel: dto.channel,
      maskedDestination: this.maskDestination(dto.channel, destination),
      expiresAt: challenge.expiresAt.toISOString(),
      resendCooldownSeconds: OTP_RESEND_COOLDOWN_SECONDS,
    };
  }

  async verifyOtp(
    user: AuthUser,
    dto: VerifyOtpDto,
    req?: Request,
  ): Promise<{ verified: boolean; channel: OtpChannel; user: AuthUser } & TokenPair> {
    if (dto.channel !== 'EMAIL' && dto.channel !== 'SMS') {
      throw new BadRequestException('Choose EMAIL or SMS verification.');
    }
    if (!dto.code || !/^[0-9]{6}$/.test(dto.code.trim())) {
      throw new BadRequestException('Enter the 6-digit verification code.');
    }

    const otp = await this.db.one<any>(
      `SELECT id, user_id, channel, destination, code_hash, attempts, max_attempts,
              expires_at, consumed_at, invalidated_at
         FROM otp_verifications
        WHERE user_id = ? AND channel = ?
        ORDER BY id DESC LIMIT 1`,
      [user.id, dto.channel],
    );

    if (!otp) {
      throw new BadRequestException('No verification code found. Please request a new code.');
    }

    if (otp.consumed_at) {
      await this.audit.record({
        actor: user,
        action: 'auth.otp_verify_failed',
        objectType: 'user',
        objectId: user.id,
        result: 'DENIED',
        metadata: { channel: dto.channel, reason: 'REPLAYED' },
        req,
      });
      throw new BadRequestException('This verification code has already been used.');
    }

    if (otp.invalidated_at) {
      throw new BadRequestException('This verification code is no longer valid. Please use the latest code.');
    }

    if (new Date(otp.expires_at).getTime() <= Date.now()) {
      await this.audit.record({
        actor: user,
        action: 'auth.otp_verify_failed',
        objectType: 'user',
        objectId: user.id,
        result: 'FAILURE',
        metadata: { channel: dto.channel, reason: 'EXPIRED' },
        req,
      });
      throw new BadRequestException('This verification code has expired. Please request a new code.');
    }

    const maxAttempts = Number(otp.max_attempts ?? OTP_MAX_ATTEMPTS);
    const currentAttempts = Number(otp.attempts ?? 0);
    if (currentAttempts >= maxAttempts) {
      throw new BadRequestException('Maximum verification attempts exceeded. Please request a new code.');
    }

    const expectedHash = this.hashOtpCode(user.id, dto.channel, dto.code.trim());
    const isValid = safeEqual(expectedHash, String(otp.code_hash));

    if (!isValid) {
      const nextAttempts = currentAttempts + 1;
      const exhausted = nextAttempts >= maxAttempts;
      await this.db.execute(
        'UPDATE otp_verifications SET attempts = ?, invalidated_at = ? WHERE id = ?',
        [nextAttempts, exhausted ? new Date() : null, otp.id],
      );
      await this.audit.record({
        actor: user,
        action: 'auth.otp_verify_failed',
        objectType: 'user',
        objectId: user.id,
        result: 'FAILURE',
        metadata: { channel: dto.channel, attempts: nextAttempts },
        req,
      });
      if (exhausted) {
        throw new BadRequestException('Maximum verification attempts exceeded. Please request a new code.');
      }
      throw new BadRequestException(
        `Invalid verification code. ${maxAttempts - nextAttempts} attempt(s) remaining.`,
      );
    }

    const consumeRes: any = await this.db.execute(
      `UPDATE otp_verifications
          SET consumed_at = NOW(), verified_ip = ?
        WHERE id = ?
          AND consumed_at IS NULL
          AND invalidated_at IS NULL
          AND attempts < max_attempts
          AND expires_at > NOW()`,
      [this.ipOf(req), otp.id],
    );
    if (consumeRes && consumeRes.affectedRows === 0) {
      throw new BadRequestException('This verification code has already been used or is no longer valid.');
    }

    // Explicitly verify only the specific channel; EMAIL never substitutes for SMS and vice versa.
    if (dto.channel === 'EMAIL') {
      await this.db.execute(
        'UPDATE users SET email_verified_at = COALESCE(email_verified_at, NOW()) WHERE id = ?',
        [user.id],
      );
    } else {
      await this.db.execute(
        'UPDATE users SET phone_verified_at = COALESCE(phone_verified_at, NOW()) WHERE id = ?',
        [user.id],
      );
    }

    const verifyRow = await this.db.one<any>(
      'SELECT status, email_verified_at, phone_verified_at FROM users WHERE id = ?',
      [user.id],
    );
    if (verifyRow?.email_verified_at && verifyRow?.phone_verified_at && verifyRow?.status === 'PENDING') {
      await this.db.execute("UPDATE users SET status = 'ACTIVE' WHERE id = ? AND status = 'PENDING'", [user.id]);
    }

    const updatedUser = await this.loadAuthUser(user.id);
    await this.audit.record({
      actor: updatedUser,
      action: 'auth.otp_verified',
      objectType: 'user',
      objectId: user.id,
      metadata: {
        channel: dto.channel,
        emailVerified: updatedUser.emailVerified,
        phoneVerified: updatedUser.phoneVerified,
        contactVerified: updatedUser.contactVerified,
      },
      req,
    });

    const tokens = await this.issueTokens(updatedUser, req);
    return {
      verified: true,
      channel: dto.channel,
      user: updatedUser,
      ...tokens,
    };
  }

  async otpStatus(user: AuthUser) {
    const account = await this.db.one<any>(
      `SELECT id, email, phone, status, email_verified_at, phone_verified_at, terms_accepted_at, terms_version
         FROM users WHERE id = ? AND deleted_at IS NULL LIMIT 1`,
      [user.id],
    );
    if (!account) throw new UnauthorizedException('Account not found.');

    const [emailOtp, smsOtp] = await Promise.all([
      this.db.one<any>(
        `SELECT expires_at, created_at, attempts, max_attempts, consumed_at, invalidated_at
           FROM otp_verifications WHERE user_id = ? AND channel = 'EMAIL' ORDER BY id DESC LIMIT 1`,
        [user.id],
      ),
      this.db.one<any>(
        `SELECT expires_at, created_at, attempts, max_attempts, consumed_at, invalidated_at
           FROM otp_verifications WHERE user_id = ? AND channel = 'SMS' ORDER BY id DESC LIMIT 1`,
        [user.id],
      ),
    ]);

    const formatChannelState = (verifiedAt: any, otpRow: any) => {
      const verified = Boolean(verifiedAt);
      if (verified || !otpRow) {
        return {
          verified,
          verifiedAt: verifiedAt ?? null,
          expiresAt: null,
          resendAvailableInSeconds: 0,
          attemptsRemaining: OTP_MAX_ATTEMPTS,
        };
      }
      const elapsedMs = otpRow.created_at ? Date.now() - new Date(otpRow.created_at).getTime() : Infinity;
      const cooldownMs = OTP_RESEND_COOLDOWN_SECONDS * 1000;
      const resendAvailableInSeconds =
        elapsedMs < cooldownMs ? Math.max(0, Math.ceil((cooldownMs - elapsedMs) / 1000)) : 0;
      const maxAttempts = Number(otpRow.max_attempts ?? OTP_MAX_ATTEMPTS);
      const attempts = Number(otpRow.attempts ?? 0);
      return {
        verified: false,
        verifiedAt: null,
        expiresAt: otpRow.expires_at ?? null,
        resendAvailableInSeconds,
        attemptsRemaining: Math.max(0, maxAttempts - attempts),
      };
    };

    const emailVerified = Boolean(account.email_verified_at);
    const phoneVerified = Boolean(account.phone_verified_at);

    return {
      status: account.status,
      email: this.maskDestination('EMAIL', account.email),
      phone: account.phone ? this.maskDestination('SMS', account.phone) : null,
      emailVerified,
      phoneVerified,
      contactVerified: emailVerified && phoneVerified,
      termsAccepted: Boolean(account.terms_accepted_at),
      termsVersion: account.terms_version ?? null,
      sandboxAvailable: this.isOtpSandboxEnabled(),
      channels: {
        EMAIL: formatChannelState(account.email_verified_at, emailOtp),
        SMS: formatChannelState(account.phone_verified_at, smsOtp),
      },
    };
  }

  /**
   * Controlled staging-only mechanism allowing a signed-in tester to retrieve
   * their own active OTP verification codes without sending external SMS/email
   * or printing secrets in server logs. Disabled in production (odibrick_v2).
   */
  async getSandboxOtpCodes(user: AuthUser, req?: Request) {
    if (!this.isOtpSandboxEnabled()) {
      throw new NotFoundException('OTP sandbox is disabled in this environment.');
    }

    const rows = await this.db.query<any>(
      `SELECT channel, destination, encrypted_test_code, expires_at
         FROM otp_verifications
        WHERE user_id = ?
          AND consumed_at IS NULL
          AND invalidated_at IS NULL
          AND expires_at > NOW()
        ORDER BY id DESC`,
      [user.id],
    );

    const codes: Record<string, { maskedDestination: string; code: string; expiresAt: string }> = {};
    for (const row of rows) {
      if (codes[row.channel] || !row.encrypted_test_code) continue;
      try {
        const keyHex = this.getSandboxKeyHex(user.id, row.channel as OtpChannel);
        const plainCode = decryptField(Buffer.from(row.encrypted_test_code), keyHex);
        codes[row.channel] = {
          maskedDestination: this.maskDestination(row.channel, row.destination),
          code: plainCode,
          expiresAt: new Date(row.expires_at).toISOString(),
        };
      } catch {
        // Ignore corrupted or undecryptable test payloads
      }
    }

    await this.audit.record({
      actor: user,
      action: 'auth.otp_sandbox_read',
      objectType: 'user',
      objectId: user.id,
      metadata: { channels: Object.keys(codes) },
      req,
    });

    return {
      environment: 'staging-sandbox',
      codes,
    };
  }

  async assertContactVerified(userId: number): Promise<void> {
    const row = await this.db.one<any>(
      'SELECT status, email_verified_at, phone_verified_at FROM users WHERE id = ? AND deleted_at IS NULL LIMIT 1',
      [userId],
    );
    if (!row || row.status === 'SUSPENDED' || row.status === 'DISABLED') {
      throw new ForbiddenException('This account is not active. Contact Odibrick support.');
    }
    const emailVerified = Boolean(row.email_verified_at);
    const phoneVerified = Boolean(row.phone_verified_at);
    if (!emailVerified && !phoneVerified) {
      throw new ForbiddenException(
        'Verify both your email address and mobile number via OTP before performing this action.',
      );
    }
    if (!emailVerified) {
      throw new ForbiddenException('Verify your email address via OTP before performing this action.');
    }
    if (!phoneVerified) {
      throw new ForbiddenException('Verify your mobile number via OTP before performing this action.');
    }
  }

  isOtpSandboxEnabled(): boolean {
    const explicit = process.env.OTP_SANDBOX_ENABLED?.trim().toLowerCase();
    if (explicit === 'false' || explicit === '0') return false;

    // Fail-closed database allowlist: if db.database is missing, empty, default ('odibrick'),
    // production ('odibrick_v2'), or misspelled, the sandbox is unconditionally disabled.
    const rawDbName = this.config.get<string>('db.database');
    const dbName = typeof rawDbName === 'string' ? rawDbName.trim().toLowerCase() : '';
    if (!dbName || !ALLOWED_SANDBOX_DATABASES.has(dbName)) {
      return false;
    }

    // Fail-closed production domain check: never enable sandbox if PUBLIC_WEB_URL or CORS_ORIGINS
    // references the production domain (odibrick.com / www.odibrick.com).
    const webUrl = (this.config.get<string>('app.webUrl') ?? '').trim();
    const corsOrigins = this.config.get<string[]>('app.corsOrigins') ?? [];
    if (
      PRODUCTION_DOMAIN_PATTERN.test(webUrl) ||
      corsOrigins.some((origin) => PRODUCTION_DOMAIN_PATTERN.test(origin))
    ) {
      return false;
    }

    if (explicit === 'true' || explicit === '1') return true;

    const appEnv = (this.config.get<string>('app.env') ?? 'production').trim().toLowerCase();
    return (
      dbName === 'odibrick_staging' ||
      appEnv === 'staging' ||
      appEnv === 'development' ||
      appEnv === 'test'
    );
  }

  /**
   * Authoritative partner eligibility check executed inside an active DB transaction
   * (on the same connection holding `FOR UPDATE` on `users`), preventing races between
   * concurrent login/refresh and administrative suspend/revoke/reset operations.
   */
  private async isPartnerEligibleOnConn(conn: any, userId: number): Promise<boolean> {
    const [grantRows] = await conn.query(
      `SELECT pog.role_code
         FROM users u
         JOIN partner_onboarding_grants pog ON pog.user_id = u.id
         JOIN user_roles ur ON ur.user_id = u.id
         JOIN roles r ON r.id = ur.role_id AND r.code = pog.role_code
        WHERE u.id = ?
          AND u.deleted_at IS NULL
          AND u.status = 'ACTIVE'
          AND pog.status = 'ACTIVE'
          AND pog.role_code IN ('AGENT', 'BUILDER')
        LIMIT 1`,
      [userId],
    );
    if (!grantRows || grantRows.length === 0) return false;

    const [roleRows] = await conn.query(
      `SELECT r.code FROM user_roles ur JOIN roles r ON r.id = ur.role_id WHERE ur.user_id = ?`,
      [userId],
    );
    const codes: string[] = (roleRows ?? []).map((r: any) => r.code);
    return codes.length > 0 && codes.every((c) => c === 'AGENT' || c === 'BUILDER');
  }

  // ------------------------------------------------------------------ internals
  async loadAuthUser(userId: number, conn?: any): Promise<AuthUser> {
    const user = conn
      ? ((await conn.query(
          `SELECT id, public_id, email, phone, full_name, status, session_version,
                  email_verified_at, phone_verified_at, terms_accepted_at
             FROM users WHERE id = ? AND deleted_at IS NULL`,
          [userId],
        ))[0]?.[0] ?? null)
      : await this.db.one<any>(
          `SELECT id, public_id, email, phone, full_name, status, session_version,
                  email_verified_at, phone_verified_at, terms_accepted_at
             FROM users WHERE id = ? AND deleted_at IS NULL`,
          [userId],
        );
    if (!user) throw new UnauthorizedException('Account not found.');

    const roles: { code: RoleCode }[] = conn
      ? ((await conn.query(
          'SELECT r.code FROM user_roles ur JOIN roles r ON r.id = ur.role_id WHERE ur.user_id = ?',
          [userId],
        ))[0] ?? [])
      : await this.db.query<{ code: RoleCode }>(
          'SELECT r.code FROM user_roles ur JOIN roles r ON r.id = ur.role_id WHERE ur.user_id = ?',
          [userId],
        );
    const perms: { code: string }[] = conn
      ? ((await conn.query(
          `SELECT DISTINCT p.code
             FROM user_roles ur
             JOIN role_permissions rp ON rp.role_id = ur.role_id
             JOIN permissions p ON p.id = rp.permission_id
            WHERE ur.user_id = ?`,
          [userId],
        ))[0] ?? [])
      : await this.db.query<{ code: string }>(
          `SELECT DISTINCT p.code
             FROM user_roles ur
             JOIN role_permissions rp ON rp.role_id = ur.role_id
             JOIN permissions p ON p.id = rp.permission_id
            WHERE ur.user_id = ?`,
          [userId],
        );

    const emailVerified = Boolean(user.email_verified_at);
    const phoneVerified = Boolean(user.phone_verified_at);
    const partnerOnboarding = this.partnerAuth
      ? await this.partnerAuth.evaluateUser(userId)
      : undefined;

    return {
      id: user.id,
      publicId: user.public_id,
      email: user.email,
      phone: user.phone ?? null,
      fullName: user.full_name,
      status: user.status,
      sessionVersion: Number(user.session_version ?? 1),
      emailVerified,
      phoneVerified,
      contactVerified: emailVerified && phoneVerified,
      termsAccepted: Boolean(user.terms_accepted_at),
      roles: roles.map((r) => r.code),
      permissions: perms.map((p) => p.code),
      ...(partnerOnboarding ? { partnerOnboarding } : {}),
    };
  }

  private async createOtpChallengeInternal(
    userId: number,
    channel: OtpChannel,
    destination: string,
    purpose: 'REGISTRATION' | 'CONTACT_VERIFICATION',
    req?: Request,
  ): Promise<{ code: string; expiresAt: Date }> {
    await this.db.execute(
      `UPDATE otp_verifications
          SET invalidated_at = NOW()
        WHERE user_id = ? AND channel = ? AND consumed_at IS NULL AND invalidated_at IS NULL`,
      [userId, channel],
    );

    const code = String(randomInt(100000, 1000000));
    const codeHash = this.hashOtpCode(userId, channel, code);
    const expiresAt = new Date(Date.now() + OTP_EXPIRY_MINUTES * 60_000);
    const encryptedTestCode = this.isOtpSandboxEnabled()
      ? encryptField(code, this.getSandboxKeyHex(userId, channel))
      : null;

    await this.db.insert('otp_verifications', {
      user_id: userId,
      channel,
      purpose,
      destination,
      code_hash: codeHash,
      encrypted_test_code: encryptedTestCode,
      attempts: 0,
      max_attempts: OTP_MAX_ATTEMPTS,
      expires_at: expiresAt,
      requested_ip: this.ipOf(req),
    });

    // Deliberately never log the OTP code itself in any environment.
    this.logger.log(
      `[OTP] issued channel=${channel} purpose=${purpose} user=${userId} expiresAt=${expiresAt.toISOString()}`,
    );

    return { code, expiresAt };
  }

  hashOtpCode(userId: number, channel: OtpChannel, code: string): string {
    const pepper = this.config.get<string>('auth.pepper') ?? '';
    return sha256(`otp:v1:${userId}:${channel}:${code.trim()}:${pepper}`);
  }

  private getSandboxKeyHex(userId: number, channel: OtpChannel): string {
    const seed =
      (this.config.get<string>('auth.fieldKey') || '') +
      ':' +
      (this.config.get<string>('auth.accessSecret') || 'odibrick-staging-sandbox') +
      ':' +
      (this.config.get<string>('auth.pepper') || '') +
      `:user:${userId}:channel:${channel}`;
    return createHash('sha256').update(seed).digest('hex');
  }

  private maskDestination(channel: OtpChannel, destination: string): string {
    if (!destination) return '';
    if (channel === 'EMAIL') {
      const [local, domain] = destination.split('@');
      if (!domain) return '***';
      const prefix = local.slice(0, Math.min(2, local.length));
      return `${prefix}***@${domain}`;
    }
    const clean = destination.replace(/\s+/g, '');
    if (clean.length <= 4) return '****';
    return `${'*'.repeat(Math.max(4, clean.length - 4))}${clean.slice(-4)}`;
  }

  private async issueTokens(
    user: AuthUser,
    req?: Request,
    familyId?: string,
    conn?: any,
    mfaAssurance?: { mfaVerified: true; mfaVerifiedAt: Date },
  ): Promise<TokenPair> {
    const ttl = this.config.get<number>('auth.accessTtl')!;
    const payload: AccessTokenPayload = {
      sub: user.id,
      pid: user.publicId,
      email: user.email,
      name: user.fullName,
      roles: user.roles,
      perms: user.permissions,
      ev: Boolean(user.emailVerified),
      pv: Boolean(user.phoneVerified),
      sv: user.sessionVersion ?? 1,
      ...(mfaAssurance?.mfaVerified
        ? { mfa: true, mfaAt: Math.floor(mfaAssurance.mfaVerifiedAt.getTime() / 1000) }
        : {}),
    };
    const accessToken = await this.jwt.signAsync(payload, {
      secret: this.config.get('auth.accessSecret'),
      expiresIn: ttl,
    });

    const refreshToken = randomToken(48);
    const days = this.config.get<number>('auth.refreshTtlDays')!;
    const tokenHash = sha256(refreshToken);
    const resolvedFamilyId = familyId ?? randomUUID();
    const userAgent = req?.headers['user-agent']?.slice(0, 250) ?? null;
    const ip = this.ipOf(req);
    const expiresAt = new Date(Date.now() + days * 86_400_000);

    if (conn) {
      if (mfaAssurance?.mfaVerified) {
        await conn.execute(
          `INSERT INTO refresh_tokens (user_id, token_hash, family_id, user_agent, ip, expires_at, mfa_verified, mfa_verified_at)
           VALUES (?, ?, ?, ?, ?, ?, 1, ?)`,
          [user.id, tokenHash, resolvedFamilyId, userAgent, ip, expiresAt, mfaAssurance.mfaVerifiedAt],
        );
      } else {
        await conn.execute(
          `INSERT INTO refresh_tokens (user_id, token_hash, family_id, user_agent, ip, expires_at)
           VALUES (?, ?, ?, ?, ?, ?)`,
          [user.id, tokenHash, resolvedFamilyId, userAgent, ip, expiresAt],
        );
      }
    } else {
      await this.db.insert('refresh_tokens', {
        user_id: user.id,
        token_hash: tokenHash,
        family_id: resolvedFamilyId,
        user_agent: userAgent,
        ip,
        expires_at: expiresAt,
        ...(mfaAssurance?.mfaVerified
          ? { mfa_verified: 1, mfa_verified_at: mfaAssurance.mfaVerifiedAt }
          : {}),
      });
    }

    return { accessToken, refreshToken, expiresIn: ttl };
  }

  private async hashPassword(password: string): Promise<string> {
    return hashPasswordWithPepper(password, this.config.get<string>('auth.pepper') ?? '');
  }

  private async verifyPassword(hash: string, password: string): Promise<boolean> {
    return verifyPasswordWithPepper(hash, password, this.config.get<string>('auth.pepper') ?? '');
  }

  private ipOf(req?: Request): string | null {
    if (!req) return null;
    const fwd = (req.headers?.['x-forwarded-for'] as string) ?? '';
    return (fwd.split(',')[0] || req.socket?.remoteAddress || '').slice(0, 45) || null;
  }
}
