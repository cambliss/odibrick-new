import * as crypto from 'crypto';
import {
  BadRequestException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import * as OTPAuth from 'otpauth';
import * as QRCode from 'qrcode';
import { DatabaseService } from '../../common/database/database.service';
import { AccessTokenPayload, AuthUser, RoleCode } from '../../common/auth/auth.types';
import { verifyPasswordWithPepper } from '../../common/util/password';
import { StaffMfaCryptoService } from './staff-mfa-crypto.service';
import { OPS_MFA_REQUIRED_ROLES } from './staff-mfa.guard';

export const OPS_MFA_CHALLENGE_COOKIE = 'odb_ops_mfa';
const TOTP_PERIOD_SEC = 30;
const TOTP_DIGITS = 6;
const TOTP_WINDOW = 1; // ±1 step (±30s) clock-skew tolerance
const CHALLENGE_MAX_ATTEMPTS = 5;
const RECOVERY_CODE_COUNT = 10;
const ENROLLMENT_AUTH_TTL_MINUTES = 30;

@Injectable()
export class StaffMfaService {
  constructor(
    private readonly db: DatabaseService,
    private readonly config: ConfigService,
    private readonly jwt: JwtService,
    private readonly cryptoSvc: StaffMfaCryptoService,
  ) {}

  isOpsSurfaceEnabled(): boolean {
    const raw = (this.config.get<string>('partnerOnboarding.opsStaffSurfaceEnabled') ?? '')
      .trim()
      .toLowerCase();
    return raw === 'true' || raw === '1';
  }

  assertOpsSurfaceEnabled(): void {
    if (!this.isOpsSurfaceEnabled()) {
      throw new NotFoundException('Partner Operations staff surface is not enabled on this host.');
    }
  }

  private getChallengeTtlSec(): number {
    return Number(this.config.get<number>('partnerOnboarding.staffMfaChallengeTtlSeconds') ?? 300);
  }

  private sha256(val: string): string {
    return crypto.createHash('sha256').update(val).digest('hex');
  }

  private normalizeRecoveryCode(raw: string): string {
    return String(raw ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  }

  private generateRecoveryCodes(count = RECOVERY_CODE_COUNT): string[] {
    const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    const codes: string[] = [];
    for (let i = 0; i < count; i++) {
      const bytes = crypto.randomBytes(12);
      let raw = '';
      for (let j = 0; j < 12; j++) {
        raw += alphabet[bytes[j] % alphabet.length];
      }
      codes.push(`${raw.slice(0, 4)}-${raw.slice(4, 8)}-${raw.slice(8, 12)}`);
    }
    return codes;
  }

  private buildTotp(label: string, base32Secret: string): OTPAuth.TOTP {
    return new OTPAuth.TOTP({
      issuer: 'Odibrick Ops',
      label,
      algorithm: 'SHA1',
      digits: TOTP_DIGITS,
      period: TOTP_PERIOD_SEC,
      secret: OTPAuth.Secret.fromBase32(base32Secret),
    });
  }

  private validateTotpCodeWithStep(
    label: string,
    base32Secret: string,
    code: string,
    lastVerifiedStep: number | null,
    nowMs = Date.now(),
  ): number {
    const clean = String(code ?? '').trim();
    if (!/^\d{6}$/.test(clean)) {
      throw new BadRequestException('Enter a valid 6-digit authenticator code.');
    }
    const totp = this.buildTotp(label, base32Secret);
    const delta = totp.validate({ token: clean, window: TOTP_WINDOW, timestamp: nowMs });
    if (delta === null) {
      throw new UnauthorizedException('Invalid or expired authenticator code.');
    }
    const currentStep = Math.floor(nowMs / 1000 / TOTP_PERIOD_SEC);
    const matchedStep = currentStep + delta;
    if (lastVerifiedStep !== null && matchedStep <= Number(lastVerifiedStep)) {
      throw new UnauthorizedException(
        'This authenticator code was already used. Wait for the next 30-second code.',
      );
    }
    return matchedStep;
  }

  private async issueMfaVerifiedStaffSession(
    conn: any,
    userId: number,
    meta: { ip?: string; userAgent?: string },
  ): Promise<{ accessToken: string; refreshToken: string; user: { id: number; email: string; fullName: string; roles: RoleCode[] } }> {
    const [uRows]: any = await conn.query(
      'SELECT id, public_id, email, full_name, status, session_version, email_verified_at, phone_verified_at FROM users WHERE id = ? LIMIT 1',
      [userId],
    );
    if (!uRows?.length || uRows[0].status !== 'ACTIVE') {
      throw new UnauthorizedException('Staff account is not active.');
    }
    const u = uRows[0];

    const [roleRows]: any = await conn.query(
      `SELECT DISTINCT r.code
         FROM user_roles ur
         JOIN roles r ON r.id = ur.role_id
        WHERE ur.user_id = ?`,
      [userId],
    );
    const roles: RoleCode[] = (roleRows ?? []).map((r: any) => r.code as RoleCode);
    if (!roles.some((r) => OPS_MFA_REQUIRED_ROLES.includes(r))) {
      throw new ForbiddenException('Account does not hold Partner Operations staff privileges.');
    }

    const [permRows]: any = await conn.query(
      `SELECT DISTINCT p.code
         FROM user_roles ur
         JOIN role_permissions rp ON rp.role_id = ur.role_id
         JOIN permissions p ON p.id = rp.permission_id
        WHERE ur.user_id = ?`,
      [userId],
    );
    const perms: string[] = (permRows ?? []).map((p: any) => p.code);

    const nowSec = Math.floor(Date.now() / 1000);
    const payload: AccessTokenPayload = {
      sub: Number(u.id),
      pid: u.public_id,
      email: u.email,
      name: u.full_name,
      roles,
      perms,
      sv: Number(u.session_version ?? 1),
      ev: Boolean(u.email_verified_at),
      pv: Boolean(u.phone_verified_at),
      mfa: true,
      mfaAt: nowSec,
    };

    const accessTtl = Number(this.config.get<number>('auth.accessTtl') ?? 900);
    const accessToken = await this.jwt.signAsync(payload, {
      secret: this.config.get<string>('auth.accessSecret'),
      expiresIn: accessTtl,
      issuer: 'odibrick',
      audience: 'odibrick-web',
    });

    const refreshToken = crypto.randomBytes(48).toString('base64url');
    const refreshHash = this.sha256(refreshToken);
    const familyId = crypto.randomUUID();
    const refreshTtlDays = Number(this.config.get<number>('auth.refreshTtlDays') ?? 30);

    await conn.execute(
      `INSERT INTO refresh_tokens (user_id, token_hash, family_id, user_agent, ip, expires_at, mfa_verified, mfa_verified_at)
       VALUES (?, ?, ?, ?, ?, DATE_ADD(NOW(), INTERVAL ? DAY), 1, NOW())`,
      [
        userId,
        refreshHash,
        familyId,
        (meta.userAgent || '').slice(0, 250) || null,
        (meta.ip || '').slice(0, 45) || null,
        refreshTtlDays,
      ],
    );

    return {
      accessToken,
      refreshToken,
      user: {
        id: Number(u.id),
        email: u.email,
        fullName: u.full_name,
        roles,
      },
    };
  }

  /**
   * Step 1 of staff sign-in: verifies email + Argon2id password + staff role.
   * NEVER issues privileged access/refresh tokens! Issues a short-lived single-use MFA challenge.
   */
  async loginWithPassword(
    emailRaw: string,
    password: string,
    meta: { ip?: string },
  ): Promise<{
    rawChallengeToken: string;
    mfaRequired: true;
    enrollmentRequired: boolean;
    expiresAt: string;
  }> {
    this.assertOpsSurfaceEnabled();
    const email = String(emailRaw ?? '').trim().toLowerCase();
    const genericError = 'Invalid staff credentials.';

    if (!email || !password) {
      throw new UnauthorizedException(genericError);
    }

    const user = await this.db.one<{
      id: number;
      email: string;
      password_hash: string;
      status: string;
      roles_csv: string | null;
    }>(
      `SELECT u.id, u.email, u.password_hash, u.status,
              GROUP_CONCAT(DISTINCT r.code) AS roles_csv
         FROM users u
         LEFT JOIN user_roles ur ON ur.user_id = u.id
         LEFT JOIN roles r ON r.id = ur.role_id
        WHERE u.email = ? AND u.deleted_at IS NULL
        GROUP BY u.id
        LIMIT 1`,
      [email],
    );

    if (!user || user.status !== 'ACTIVE' || !user.password_hash) {
      throw new UnauthorizedException(genericError);
    }

    const roles = (user.roles_csv ?? '').split(',').filter(Boolean) as RoleCode[];
    if (!roles.some((r) => OPS_MFA_REQUIRED_ROLES.includes(r))) {
      throw new UnauthorizedException(genericError);
    }

    const pepper = this.config.get<string>('auth.pepper') ?? '';
    const ok = await verifyPasswordWithPepper(user.password_hash, password, pepper);
    if (!ok) {
      throw new UnauthorizedException(genericError);
    }

    const mfaRow = await this.db.one<{ status: string }>(
      'SELECT status FROM staff_mfa_credentials WHERE user_id = ? LIMIT 1',
      [user.id],
    );
    const enrollmentRequired = !mfaRow || mfaRow.status !== 'ACTIVE';
    const purpose = enrollmentRequired ? 'ENROLLMENT' : 'LOGIN_VERIFY';

    const rawChallengeToken = crypto.randomBytes(32).toString('base64url');
    const tokenHash = this.sha256(rawChallengeToken);
    const ttlSec = this.getChallengeTtlSec();
    const expiresAt = new Date(Date.now() + ttlSec * 1000);
    const ipHash = meta.ip ? this.cryptoSvc.hmac('ip', meta.ip) : null;

    await this.db.transaction(async (conn) => {
      // Revoke any prior open challenges for this user
      await conn.execute(
        'UPDATE staff_mfa_challenges SET revoked_at = NOW() WHERE user_id = ? AND consumed_at IS NULL AND revoked_at IS NULL',
        [user.id],
      );
      await conn.execute(
        `INSERT INTO staff_mfa_challenges (challenge_token_hash, user_id, purpose, attempts, max_attempts, ip_hash, expires_at)
         VALUES (?, ?, ?, 0, ?, ?, ?)`,
        [tokenHash, user.id, purpose, CHALLENGE_MAX_ATTEMPTS, ipHash, expiresAt],
      );
      await conn.execute(
        `INSERT INTO audit_logs (actor_id, actor_role, action, object_type, object_id, result, metadata)
         VALUES (?, ?, 'staff_mfa.challenge_issued', 'user', ?, 'SUCCESS', ?)`,
        [user.id, roles[0], user.id, JSON.stringify({ purpose })],
      );
    });

    return {
      rawChallengeToken,
      mfaRequired: true,
      enrollmentRequired,
      expiresAt: expiresAt.toISOString(),
    };
  }

  private generateEnrollmentAuthCode(): string {
    const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    const bytes = crypto.randomBytes(16);
    let raw = '';
    for (let i = 0; i < 16; i++) {
      raw += alphabet[bytes[i] % alphabet.length];
    }
    return `${raw.slice(0, 4)}-${raw.slice(4, 8)}-${raw.slice(8, 12)}-${raw.slice(12, 16)}`;
  }

  private normalizeEnrollmentAuthCode(raw: string): string {
    return String(raw ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  }

  /**
   * Generates encrypted TOTP secret + local offline QR data URL + manual setup key.
   * Requires BOTH a valid ENROLLMENT challenge AND a valid, unexpired out-of-band
   * enrollment authorization code (preventing unauthorized enrollment via a compromised password alone).
   */
  async beginEnrollment(rawChallengeToken: string | undefined, enrollmentAuthCode: string | undefined) {
    this.assertOpsSurfaceEnabled();
    if (!rawChallengeToken || rawChallengeToken.length < 32) {
      throw new UnauthorizedException('A valid MFA enrollment challenge is required.');
    }
    const normAuth = this.normalizeEnrollmentAuthCode(enrollmentAuthCode ?? '');
    if (normAuth.length < 12) {
      throw new ForbiddenException(
        'A valid administrator-issued MFA enrollment authorization code is required.',
      );
    }
    const tokenHash = this.sha256(rawChallengeToken);

    const ch = await this.db.one<{
      id: number;
      user_id: number;
      purpose: string;
      expires_at: Date | string;
      consumed_at: Date | string | null;
      revoked_at: Date | string | null;
      email: string;
    }>(
      `SELECT c.id, c.user_id, c.purpose, c.expires_at, c.consumed_at, c.revoked_at, u.email
         FROM staff_mfa_challenges c
         JOIN users u ON u.id = c.user_id
        WHERE c.challenge_token_hash = ?
        LIMIT 1`,
      [tokenHash],
    );

    if (
      !ch ||
      ch.purpose !== 'ENROLLMENT' ||
      ch.consumed_at ||
      ch.revoked_at ||
      new Date(ch.expires_at).getTime() <= Date.now()
    ) {
      throw new UnauthorizedException('MFA enrollment session is invalid or expired.');
    }

    // Verify controlled enrollment authorization code (constant-time hash comparison)
    const authRow = await this.db.one<{
      enrollment_auth_hash: string | null;
      enrollment_auth_expires_at: Date | string | null;
      status: string;
    }>(
      `SELECT enrollment_auth_hash, enrollment_auth_expires_at, status
         FROM staff_mfa_credentials
        WHERE user_id = ?
        LIMIT 1`,
      [ch.user_id],
    );
    if (
      !authRow ||
      !authRow.enrollment_auth_hash ||
      !authRow.enrollment_auth_expires_at ||
      new Date(authRow.enrollment_auth_expires_at).getTime() <= Date.now()
    ) {
      throw new ForbiddenException(
        'No active MFA enrollment authorization exists for this account. Contact your administrator.',
      );
    }
    const expectedHash = this.cryptoSvc.hmac('enroll-auth', `${ch.user_id}:${normAuth}`);
    const a = Buffer.from(authRow.enrollment_auth_hash, 'utf8');
    const b = Buffer.from(expectedHash, 'utf8');
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      throw new ForbiddenException('Invalid MFA enrollment authorization code.');
    }

    const secret = new OTPAuth.Secret({ size: 20 }); // 160-bit CSPRNG secret
    const base32 = secret.base32;
    const totp = this.buildTotp(ch.email, base32);
    const otpauthUri = totp.toString();
    const { ciphertext, keyVersion } = this.cryptoSvc.encryptSecret(base32);

    await this.db.execute(
      `UPDATE staff_mfa_credentials
          SET totp_secret_enc = ?,
              key_version = ?,
              status = 'PENDING_ENROLLMENT',
              last_verified_step = NULL
        WHERE user_id = ?`,
      [ciphertext, keyVersion, ch.user_id],
    );

    // Local offline QR code generation (zero third-party QR transmission)
    const qrDataUrl = await QRCode.toDataURL(otpauthUri, {
      errorCorrectionLevel: 'M',
      margin: 2,
      width: 220,
    });

    return {
      issuer: 'Odibrick Ops',
      accountLabel: ch.email,
      manualSecret: base32,
      qrDataUrl,
      digits: TOTP_DIGITS,
      periodSeconds: TOTP_PERIOD_SEC,
    };
  }

  /** Confirms initial TOTP code, activates MFA, generates 10 hash-only recovery codes (returned ONCE), and issues MFA session */
  async confirmEnrollment(
    rawChallengeToken: string | undefined,
    code: string,
    meta: { ip?: string; userAgent?: string },
  ) {
    this.assertOpsSurfaceEnabled();
    if (!rawChallengeToken || rawChallengeToken.length < 32) {
      throw new UnauthorizedException('A valid MFA enrollment challenge is required.');
    }
    const tokenHash = this.sha256(rawChallengeToken);
    const recoveryCodes = this.generateRecoveryCodes();

    return this.db.transaction(async (conn) => {
      const [chRows]: any = await conn.query(
        `SELECT c.id, c.user_id, c.purpose, c.attempts, c.max_attempts, c.expires_at, c.consumed_at, c.revoked_at, u.email
           FROM staff_mfa_challenges c
           JOIN users u ON u.id = c.user_id
          WHERE c.challenge_token_hash = ?
          FOR UPDATE`,
        [tokenHash],
      );
      if (!chRows?.length) throw new UnauthorizedException('MFA enrollment challenge not found.');
      const ch = chRows[0];
      if (
        ch.purpose !== 'ENROLLMENT' ||
        ch.consumed_at ||
        ch.revoked_at ||
        new Date(ch.expires_at).getTime() <= Date.now()
      ) {
        throw new UnauthorizedException('MFA enrollment challenge is invalid or expired.');
      }
      if (Number(ch.attempts) >= Number(ch.max_attempts)) {
        await conn.execute('UPDATE staff_mfa_challenges SET revoked_at = NOW() WHERE id = ?', [ch.id]);
        throw new HttpException('Too many failed MFA attempts. Sign in again.', HttpStatus.TOO_MANY_REQUESTS);
      }

      await conn.execute('UPDATE staff_mfa_challenges SET attempts = attempts + 1 WHERE id = ?', [ch.id]);

      const [mfaRows]: any = await conn.query(
        'SELECT totp_secret_enc, status FROM staff_mfa_credentials WHERE user_id = ? FOR UPDATE',
        [ch.user_id],
      );
      if (!mfaRows?.length || mfaRows[0].status !== 'PENDING_ENROLLMENT') {
        throw new BadRequestException('Start MFA enrollment first before confirming.');
      }
      const base32 = this.cryptoSvc.decryptSecret(Buffer.from(mfaRows[0].totp_secret_enc));
      const matchedStep = this.validateTotpCodeWithStep(ch.email, base32, code, null);

      await conn.execute(
        `UPDATE staff_mfa_credentials
            SET status = 'ACTIVE',
                enrolled_at = NOW(),
                last_verified_step = ?,
                last_verified_at = NOW(),
                enrollment_auth_hash = NULL,
                enrollment_auth_expires_at = NULL
          WHERE user_id = ?`,
        [matchedStep, ch.user_id],
      );

      // Revoke any old recovery codes and store hash-only fresh codes
      await conn.execute(
        'UPDATE staff_mfa_recovery_codes SET revoked_at = NOW() WHERE user_id = ? AND used_at IS NULL AND revoked_at IS NULL',
        [ch.user_id],
      );
      for (const rc of recoveryCodes) {
        const hash = this.cryptoSvc.hmac('recovery', `${ch.user_id}:${this.normalizeRecoveryCode(rc)}`);
        await conn.execute(
          'INSERT INTO staff_mfa_recovery_codes (user_id, code_hash) VALUES (?, ?)',
          [ch.user_id, hash],
        );
      }

      await conn.execute('UPDATE staff_mfa_challenges SET consumed_at = NOW() WHERE id = ?', [ch.id]);
      const session = await this.issueMfaVerifiedStaffSession(conn, ch.user_id, meta);

      await conn.execute(
        `INSERT INTO audit_logs (actor_id, actor_role, action, object_type, object_id, result, metadata)
         VALUES (?, ?, 'staff_mfa.enrolled', 'user', ?, 'SUCCESS', ?)`,
        [ch.user_id, session.user.roles[0], ch.user_id, JSON.stringify({ recoveryCodesIssued: recoveryCodes.length })],
      );

      return {
        enrolled: true,
        recoveryCodes, // Returned plaintext ONCE
        ...session,
      };
    });
  }

  /** Step 2 of staff sign-in: verifies TOTP against active LOGIN_VERIFY challenge with replay protection */
  async verifyTotpLogin(
    rawChallengeToken: string | undefined,
    code: string,
    meta: { ip?: string; userAgent?: string },
  ) {
    this.assertOpsSurfaceEnabled();
    if (!rawChallengeToken || rawChallengeToken.length < 32) {
      throw new UnauthorizedException('A valid MFA login challenge is required.');
    }
    const tokenHash = this.sha256(rawChallengeToken);

    return this.db.transaction(async (conn) => {
      const [chRows]: any = await conn.query(
        `SELECT c.id, c.user_id, c.purpose, c.attempts, c.max_attempts, c.expires_at, c.consumed_at, c.revoked_at, u.email
           FROM staff_mfa_challenges c
           JOIN users u ON u.id = c.user_id
          WHERE c.challenge_token_hash = ?
          FOR UPDATE`,
        [tokenHash],
      );
      if (!chRows?.length) throw new UnauthorizedException('MFA challenge not found.');
      const ch = chRows[0];
      if (
        ch.purpose !== 'LOGIN_VERIFY' ||
        ch.consumed_at ||
        ch.revoked_at ||
        new Date(ch.expires_at).getTime() <= Date.now()
      ) {
        throw new UnauthorizedException('MFA challenge is invalid, expired, or already used.');
      }
      if (Number(ch.attempts) >= Number(ch.max_attempts)) {
        await conn.execute('UPDATE staff_mfa_challenges SET revoked_at = NOW() WHERE id = ?', [ch.id]);
        throw new HttpException('Maximum MFA attempts exceeded. Sign in again.', HttpStatus.TOO_MANY_REQUESTS);
      }

      await conn.execute('UPDATE staff_mfa_challenges SET attempts = attempts + 1 WHERE id = ?', [ch.id]);

      const [mfaRows]: any = await conn.query(
        'SELECT totp_secret_enc, status, last_verified_step FROM staff_mfa_credentials WHERE user_id = ? FOR UPDATE',
        [ch.user_id],
      );
      if (!mfaRows?.length || mfaRows[0].status !== 'ACTIVE') {
        throw new ForbiddenException('Staff MFA is not active. Re-enrollment required.');
      }

      const base32 = this.cryptoSvc.decryptSecret(Buffer.from(mfaRows[0].totp_secret_enc));
      const matchedStep = this.validateTotpCodeWithStep(
        ch.email,
        base32,
        code,
        mfaRows[0].last_verified_step !== null ? Number(mfaRows[0].last_verified_step) : null,
      );

      await conn.execute(
        'UPDATE staff_mfa_credentials SET last_verified_step = ?, last_verified_at = NOW() WHERE user_id = ?',
        [matchedStep, ch.user_id],
      );
      await conn.execute('UPDATE staff_mfa_challenges SET consumed_at = NOW() WHERE id = ?', [ch.id]);

      const session = await this.issueMfaVerifiedStaffSession(conn, ch.user_id, meta);
      await conn.execute(
        `INSERT INTO audit_logs (actor_id, actor_role, action, object_type, object_id, result, metadata)
         VALUES (?, ?, 'staff_mfa.totp_verified', 'user', ?, 'SUCCESS', ?)`,
        [ch.user_id, session.user.roles[0], ch.user_id, JSON.stringify({ method: 'TOTP' })],
      );

      return { verified: true, ...session };
    });
  }

  /** Alternative Step 2: consumes a single-use recovery code transactionally */
  async verifyRecoveryCodeLogin(
    rawChallengeToken: string | undefined,
    recoveryCode: string,
    meta: { ip?: string; userAgent?: string },
  ) {
    this.assertOpsSurfaceEnabled();
    if (!rawChallengeToken || rawChallengeToken.length < 32) {
      throw new UnauthorizedException('A valid MFA login challenge is required.');
    }
    const normalized = this.normalizeRecoveryCode(recoveryCode);
    if (normalized.length < 10) {
      throw new BadRequestException('Enter a valid recovery code.');
    }
    const tokenHash = this.sha256(rawChallengeToken);

    return this.db.transaction(async (conn) => {
      const [chRows]: any = await conn.query(
        `SELECT id, user_id, purpose, attempts, max_attempts, expires_at, consumed_at, revoked_at
           FROM staff_mfa_challenges
          WHERE challenge_token_hash = ?
          FOR UPDATE`,
        [tokenHash],
      );
      if (!chRows?.length) throw new UnauthorizedException('MFA challenge not found.');
      const ch = chRows[0];
      if (
        ch.purpose !== 'LOGIN_VERIFY' ||
        ch.consumed_at ||
        ch.revoked_at ||
        new Date(ch.expires_at).getTime() <= Date.now()
      ) {
        throw new UnauthorizedException('MFA challenge is invalid, expired, or already used.');
      }
      if (Number(ch.attempts) >= Number(ch.max_attempts)) {
        await conn.execute('UPDATE staff_mfa_challenges SET revoked_at = NOW() WHERE id = ?', [ch.id]);
        throw new HttpException('Maximum MFA attempts exceeded. Sign in again.', HttpStatus.TOO_MANY_REQUESTS);
      }

      await conn.execute('UPDATE staff_mfa_challenges SET attempts = attempts + 1 WHERE id = ?', [ch.id]);

      const codeHash = this.cryptoSvc.hmac('recovery', `${ch.user_id}:${normalized}`);
      const [rcRows]: any = await conn.query(
        `SELECT id FROM staff_mfa_recovery_codes
          WHERE user_id = ? AND code_hash = ? AND used_at IS NULL AND revoked_at IS NULL
          LIMIT 1
          FOR UPDATE`,
        [ch.user_id, codeHash],
      );
      if (!rcRows?.length) {
        throw new UnauthorizedException('Invalid or already used recovery code.');
      }

      await conn.execute('UPDATE staff_mfa_recovery_codes SET used_at = NOW() WHERE id = ?', [rcRows[0].id]);
      await conn.execute('UPDATE staff_mfa_challenges SET consumed_at = NOW() WHERE id = ?', [ch.id]);

      const [remRows]: any = await conn.query(
        'SELECT COUNT(*) AS cnt FROM staff_mfa_recovery_codes WHERE user_id = ? AND used_at IS NULL AND revoked_at IS NULL',
        [ch.user_id],
      );
      const remainingRecoveryCodes = Number(remRows?.[0]?.cnt ?? 0);

      const session = await this.issueMfaVerifiedStaffSession(conn, ch.user_id, meta);
      await conn.execute(
        `INSERT INTO audit_logs (actor_id, actor_role, action, object_type, object_id, result, metadata)
         VALUES (?, ?, 'staff_mfa.recovery_code_used', 'user', ?, 'SUCCESS', ?)`,
        [ch.user_id, session.user.roles[0], ch.user_id, JSON.stringify({ remainingRecoveryCodes })],
      );

      return { verified: true, remainingRecoveryCodes, ...session };
    });
  }

  async getMfaStatus(actor: AuthUser) {
    this.assertOpsSurfaceEnabled();
    const row = await this.db.one<any>(
      `SELECT status, enrolled_at, last_verified_at
         FROM staff_mfa_credentials
        WHERE user_id = ? LIMIT 1`,
      [actor.id],
    );
    const rem = await this.db.one<{ cnt: number }>(
      'SELECT COUNT(*) AS cnt FROM staff_mfa_recovery_codes WHERE user_id = ? AND used_at IS NULL AND revoked_at IS NULL',
      [actor.id],
    );
    return {
      userId: actor.id,
      email: actor.email,
      roles: actor.roles,
      mfaStatus: row?.status ?? 'NOT_ENROLLED',
      enrolledAt: row?.enrolled_at ?? null,
      lastVerifiedAt: row?.last_verified_at ?? null,
      remainingRecoveryCodes: Number(rem?.cnt ?? 0),
    };
  }

  async regenerateRecoveryCodes(actor: AuthUser, currentTotpCode: string) {
    this.assertOpsSurfaceEnabled();
    const freshCodes = this.generateRecoveryCodes();

    await this.db.transaction(async (conn) => {
      const [mfaRows]: any = await conn.query(
        'SELECT totp_secret_enc, status, last_verified_step FROM staff_mfa_credentials WHERE user_id = ? FOR UPDATE',
        [actor.id],
      );
      if (!mfaRows?.length || mfaRows[0].status !== 'ACTIVE') {
        throw new ForbiddenException('MFA must be active to regenerate recovery codes.');
      }
      const base32 = this.cryptoSvc.decryptSecret(Buffer.from(mfaRows[0].totp_secret_enc));
      const matchedStep = this.validateTotpCodeWithStep(
        actor.email,
        base32,
        currentTotpCode,
        mfaRows[0].last_verified_step !== null ? Number(mfaRows[0].last_verified_step) : null,
      );
      await conn.execute(
        'UPDATE staff_mfa_credentials SET last_verified_step = ?, last_verified_at = NOW() WHERE user_id = ?',
        [matchedStep, actor.id],
      );
      await conn.execute(
        'UPDATE staff_mfa_recovery_codes SET revoked_at = NOW() WHERE user_id = ? AND used_at IS NULL AND revoked_at IS NULL',
        [actor.id],
      );
      for (const rc of freshCodes) {
        const hash = this.cryptoSvc.hmac('recovery', `${actor.id}:${this.normalizeRecoveryCode(rc)}`);
        await conn.execute(
          'INSERT INTO staff_mfa_recovery_codes (user_id, code_hash) VALUES (?, ?)',
          [actor.id, hash],
        );
      }
      await conn.execute(
        `INSERT INTO audit_logs (actor_id, actor_role, action, object_type, object_id, result, metadata)
         VALUES (?, ?, 'staff_mfa.recovery_codes_regenerated', 'user', ?, 'SUCCESS', ?)`,
        [actor.id, actor.roles[0], actor.id, JSON.stringify({ count: freshCodes.length })],
      );
    });

    return { recoveryCodes: freshCodes };
  }

  async revokeAllOwnSessions(actor: AuthUser) {
    this.assertOpsSurfaceEnabled();
    await this.db.transaction(async (conn) => {
      await conn.query('SELECT id FROM users WHERE id = ? FOR UPDATE', [actor.id]);
      await conn.execute('UPDATE users SET session_version = session_version + 1 WHERE id = ?', [actor.id]);
      await conn.execute('UPDATE refresh_tokens SET revoked_at = NOW() WHERE user_id = ? AND revoked_at IS NULL', [actor.id]);
      await conn.execute(
        `INSERT INTO audit_logs (actor_id, actor_role, action, object_type, object_id, result, metadata)
         VALUES (?, ?, 'staff_mfa.sessions_revoked', 'user', ?, 'SUCCESS', ?)`,
        [actor.id, actor.roles[0], actor.id, JSON.stringify({ scope: 'ALL_OWN_SESSIONS' })],
      );
    });
    return { revoked: true };
  }

  /**
   * Authorizes controlled initial/reset MFA enrollment for a subordinate staff account.
   * Returns a one-time 30-minute enrollment authorization code stored hash-only.
   */
  async authorizeStaffEnrollment(
    targetUserId: number,
    input: { currentTotpCode: string; reason: string },
    actor: AuthUser,
  ) {
    this.assertOpsSurfaceEnabled();
    const reason = (input.reason ?? '').trim();
    if (reason.length < 5) {
      throw new BadRequestException('A clear audit reason is required to authorize staff MFA enrollment.');
    }
    const isSuperAdmin = actor.roles.includes('SUPER_ADMIN');
    const isAdmin = actor.roles.includes('ADMIN');
    if (!isSuperAdmin && !isAdmin) {
      throw new ForbiddenException('Insufficient privileges to authorize staff MFA enrollment.');
    }
    if (Number(targetUserId) === Number(actor.id)) {
      throw new ForbiddenException('Self-authorization is not permitted via this endpoint.');
    }

    const rawAuthCode = this.generateEnrollmentAuthCode();
    const authHash = this.cryptoSvc.hmac('enroll-auth', `${targetUserId}:${this.normalizeEnrollmentAuthCode(rawAuthCode)}`);
    const expiresAt = new Date(Date.now() + ENROLLMENT_AUTH_TTL_MINUTES * 60_000);

    await this.db.transaction(async (conn) => {
      const [actorMfa]: any = await conn.query(
        'SELECT totp_secret_enc, status, last_verified_step FROM staff_mfa_credentials WHERE user_id = ? FOR UPDATE',
        [actor.id],
      );
      if (!actorMfa?.length || actorMfa[0].status !== 'ACTIVE') {
        throw new ForbiddenException('Actor MFA must be active to authorize enrollment.');
      }
      const actorBase32 = this.cryptoSvc.decryptSecret(Buffer.from(actorMfa[0].totp_secret_enc));
      const matchedStep = this.validateTotpCodeWithStep(
        actor.email,
        actorBase32,
        input.currentTotpCode,
        actorMfa[0].last_verified_step !== null ? Number(actorMfa[0].last_verified_step) : null,
      );
      await conn.execute(
        'UPDATE staff_mfa_credentials SET last_verified_step = ?, last_verified_at = NOW() WHERE user_id = ?',
        [matchedStep, actor.id],
      );

      const [targetRows]: any = await conn.query(
        `SELECT u.id, GROUP_CONCAT(DISTINCT r.code) AS roles_csv
           FROM users u
           LEFT JOIN user_roles ur ON ur.user_id = u.id
           LEFT JOIN roles r ON r.id = ur.role_id
          WHERE u.id = ? AND u.deleted_at IS NULL
          GROUP BY u.id
          FOR UPDATE`,
        [targetUserId],
      );
      if (!targetRows?.length) throw new NotFoundException('Target staff account not found.');
      const targetRoles = (targetRows[0].roles_csv ?? '').split(',').filter(Boolean);
      if (targetRoles.includes('SUPER_ADMIN')) {
        throw new ForbiddenException('SUPER_ADMIN enrollment authorization requires the audited break-glass CLI.');
      }
      if (!isSuperAdmin && targetRoles.includes('ADMIN')) {
        throw new ForbiddenException('Only SUPER_ADMIN may authorize enrollment for an ADMIN account.');
      }

      await conn.execute(
        `INSERT INTO staff_mfa_credentials (user_id, totp_secret_enc, key_version, status, enrollment_auth_hash, enrollment_auth_expires_at, enrollment_authorized_by)
         VALUES (?, NULL, 1, 'PENDING_ENROLLMENT', ?, ?, ?)
         ON DUPLICATE KEY UPDATE
           enrollment_auth_hash = VALUES(enrollment_auth_hash),
           enrollment_auth_expires_at = VALUES(enrollment_auth_expires_at),
           enrollment_authorized_by = VALUES(enrollment_authorized_by)`,
        [targetUserId, authHash, expiresAt, actor.id],
      );
      await conn.execute(
        `INSERT INTO audit_logs (actor_id, actor_role, action, object_type, object_id, result, metadata)
         VALUES (?, ?, 'staff_mfa.enrollment_authorized', 'user', ?, 'SUCCESS', ?)`,
        [actor.id, actor.roles[0], targetUserId, JSON.stringify({ reason, expiresAt: expiresAt.toISOString() })],
      );
    });

    return {
      authorized: true,
      targetUserId,
      enrollmentAuthorizationCode: rawAuthCode,
      expiresAt: expiresAt.toISOString(),
    };
  }

  /**
   * Controlled Staff MFA Reset:
   * - KYC_TEAM: strictly forbidden from resetting any account.
   * - ADMIN: may reset KYC_TEAM only (cannot reset ADMIN or SUPER_ADMIN).
   * - SUPER_ADMIN: may reset ADMIN or KYC_TEAM.
   * - Requires actor's live TOTP confirmation + reason; revokes all target sessions & recovery codes,
   *   and issues a fresh 30-minute one-time enrollment authorization code for controlled re-enrollment.
   */
  async resetStaffMfa(
    targetUserId: number,
    input: { currentTotpCode: string; reason: string },
    actor: AuthUser,
  ) {
    this.assertOpsSurfaceEnabled();
    const reason = (input.reason ?? '').trim();
    if (reason.length < 5) {
      throw new BadRequestException('A clear audit reason is required to reset staff MFA.');
    }
    const isSuperAdmin = actor.roles.includes('SUPER_ADMIN');
    const isAdmin = actor.roles.includes('ADMIN');
    if (!isSuperAdmin && !isAdmin) {
      throw new ForbiddenException('Insufficient privileges to reset staff MFA.');
    }
    if (Number(targetUserId) === Number(actor.id)) {
      throw new ForbiddenException('Self-reset is not permitted via this endpoint.');
    }

    const rawAuthCode = this.generateEnrollmentAuthCode();
    const authHash = this.cryptoSvc.hmac('enroll-auth', `${targetUserId}:${this.normalizeEnrollmentAuthCode(rawAuthCode)}`);
    const authExpiresAt = new Date(Date.now() + ENROLLMENT_AUTH_TTL_MINUTES * 60_000);

    await this.db.transaction(async (conn) => {
      // 1. Verify actor's live TOTP code (with replay protection)
      const [actorMfa]: any = await conn.query(
        'SELECT totp_secret_enc, status, last_verified_step FROM staff_mfa_credentials WHERE user_id = ? FOR UPDATE',
        [actor.id],
      );
      if (!actorMfa?.length || actorMfa[0].status !== 'ACTIVE') {
        throw new ForbiddenException('Actor MFA must be active to authorize MFA reset.');
      }
      const actorBase32 = this.cryptoSvc.decryptSecret(Buffer.from(actorMfa[0].totp_secret_enc));
      const matchedStep = this.validateTotpCodeWithStep(
        actor.email,
        actorBase32,
        input.currentTotpCode,
        actorMfa[0].last_verified_step !== null ? Number(actorMfa[0].last_verified_step) : null,
      );
      await conn.execute(
        'UPDATE staff_mfa_credentials SET last_verified_step = ?, last_verified_at = NOW() WHERE user_id = ?',
        [matchedStep, actor.id],
      );

      // 2. Lock target user and inspect roles
      const [targetRows]: any = await conn.query(
        `SELECT u.id, GROUP_CONCAT(DISTINCT r.code) AS roles_csv
           FROM users u
           LEFT JOIN user_roles ur ON ur.user_id = u.id
           LEFT JOIN roles r ON r.id = ur.role_id
          WHERE u.id = ? AND u.deleted_at IS NULL
          GROUP BY u.id
          FOR UPDATE`,
        [targetUserId],
      );
      if (!targetRows?.length) throw new NotFoundException('Target staff account not found.');
      const targetRoles = (targetRows[0].roles_csv ?? '').split(',').filter(Boolean);

      if (targetRoles.includes('SUPER_ADMIN')) {
        throw new ForbiddenException(
          'SUPER_ADMIN MFA cannot be reset via API; use the audited break-glass recovery procedure.',
        );
      }
      if (!isSuperAdmin && targetRoles.includes('ADMIN')) {
        throw new ForbiddenException('Only SUPER_ADMIN may reset MFA for an ADMIN account.');
      }

      // 3. Reset target MFA credential, issue controlled re-enrollment auth hash, revoke recovery codes & ALL active sessions
      await conn.execute(
        `UPDATE staff_mfa_credentials
            SET status = 'RESET_REQUIRED',
                reset_by = ?,
                reset_at = NOW(),
                reset_reason = ?,
                last_verified_step = NULL,
                enrollment_auth_hash = ?,
                enrollment_auth_expires_at = ?,
                enrollment_authorized_by = ?
          WHERE user_id = ?`,
        [actor.id, reason, authHash, authExpiresAt, actor.id, targetUserId],
      );
      await conn.execute(
        'UPDATE staff_mfa_recovery_codes SET revoked_at = NOW() WHERE user_id = ? AND used_at IS NULL AND revoked_at IS NULL',
        [targetUserId],
      );
      await conn.execute(
        'UPDATE staff_mfa_challenges SET revoked_at = NOW() WHERE user_id = ? AND consumed_at IS NULL AND revoked_at IS NULL',
        [targetUserId],
      );
      await conn.execute('UPDATE users SET session_version = session_version + 1 WHERE id = ?', [targetUserId]);
      await conn.execute('UPDATE refresh_tokens SET revoked_at = NOW() WHERE user_id = ? AND revoked_at IS NULL', [targetUserId]);
      await conn.execute(
        `INSERT INTO audit_logs (actor_id, actor_role, action, object_type, object_id, result, metadata)
         VALUES (?, ?, 'staff_mfa.reset_by_admin', 'user', ?, 'SUCCESS', ?)`,
        [actor.id, actor.roles[0], targetUserId, JSON.stringify({ reason, targetRoles })],
      );
    });

    return {
      reset: true,
      targetUserId,
      sessionsRevoked: true,
      enrollmentAuthorizationCode: rawAuthCode,
      enrollmentAuthorizationExpiresAt: authExpiresAt.toISOString(),
    };
  }
}
