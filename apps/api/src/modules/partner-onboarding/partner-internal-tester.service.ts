import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as crypto from 'crypto';
import { Request } from 'express';

export const PARTNER_TESTER_SESSION_COOKIE = 'odb_partner_tester';
const MIN_ACCESS_CODE_LENGTH = 12;
const TOKEN_VERSION = 'v1';

@Injectable()
export class PartnerInternalTesterService {
  constructor(private readonly config: ConfigService) {}

  isInternalTestingMode(): boolean {
    const raw = (this.config.get<string>('partnerOnboarding.internalTestingMode') ?? 'false')
      .trim()
      .toLowerCase();
    return raw === 'true' || raw === '1';
  }

  /**
   * Controls KYC document uploads and final application submission independently of OTP testing.
   * Explicit 'false'/'0' always disables submission.
   * In internal testing mode, defaults to fail-closed (false) unless explicitly set to 'true'/'1'.
   */
  isSubmissionEnabled(): boolean {
    const raw = (this.config.get<string>('partnerOnboarding.submissionEnabled') ?? '')
      .trim()
      .toLowerCase();
    if (raw === 'false' || raw === '0') return false;
    if (raw === 'true' || raw === '1') return true;
    return !this.isInternalTestingMode();
  }

  assertSubmissionEnabled(): void {
    if (!this.isSubmissionEnabled()) {
      throw new ForbiddenException({
        code: 'PARTNER_SUBMISSION_DISABLED',
        message:
          'KYC document uploads and final application submission are disabled in this environment.',
      });
    }
  }

  getSessionTtlSeconds(): number {
    const ttl = Number(
      this.config.get<number>('partnerOnboarding.internalTesterSessionTtlSeconds') ?? 7200,
    );
    if (!Number.isFinite(ttl) || ttl < 300 || ttl > 28_800) return 7200;
    return Math.floor(ttl);
  }

  /**
   * Uses OTP_HMAC_KEY (>= 32 chars) with an explicit domain separator so tester session
   * signatures are strictly separated from JWT_ACCESS_SECRET / JWT_REFRESH_SECRET.
   * Fails closed if OTP_HMAC_KEY is missing or weak.
   */
  private getSigningKey(): string | null {
    const otpKey = (this.config.get<string>('partnerOnboarding.otpHmacKey') ?? '').trim();
    if (otpKey.length >= 32) return otpKey;
    return null;
  }

  private getConfiguredAccessCode(): string | null {
    const code = (
      this.config.get<string>('partnerOnboarding.internalTesterAccessCode') ?? ''
    ).trim();
    if (code.length < MIN_ACCESS_CODE_LENGTH) return null;
    return code;
  }

  private signPayload(payload: string, signingKey: string): string {
    return crypto
      .createHmac('sha256', signingKey)
      .update(`partner-internal-tester-v1:${payload}`)
      .digest('hex');
  }

  verifyAccessCode(providedCode: string | undefined): boolean {
    const expected = this.getConfiguredAccessCode();
    const signingKey = this.getSigningKey();
    if (!expected || !signingKey) return false;
    const raw = typeof providedCode === 'string' ? providedCode.trim() : '';
    if (!raw) return false;
    const expectedDigest = crypto.createHash('sha256').update(expected, 'utf8').digest();
    const providedDigest = crypto.createHash('sha256').update(raw, 'utf8').digest();
    return crypto.timingSafeEqual(expectedDigest, providedDigest);
  }

  unlockWithAccessCode(
    providedCode: string | undefined,
    nowSec = Math.floor(Date.now() / 1000),
  ): { token: string; expiresAt: string; ttlSeconds: number } {
    if (!this.isInternalTestingMode()) {
      throw new ForbiddenException('Internal testing mode is not enabled.');
    }
    const signingKey = this.getSigningKey();
    if (!this.getConfiguredAccessCode() || !signingKey) {
      throw new ForbiddenException(
        'Internal tester access is not configured in this environment.',
      );
    }
    if (!this.verifyAccessCode(providedCode)) {
      throw new UnauthorizedException('Invalid internal tester access code.');
    }
    const ttlSeconds = this.getSessionTtlSeconds();
    const expSec = nowSec + ttlSeconds;
    const nonce = crypto.randomBytes(16).toString('hex');
    const payload = `${TOKEN_VERSION}.${expSec}.${nonce}`;
    const sig = this.signPayload(payload, signingKey);
    return {
      token: `${payload}.${sig}`,
      expiresAt: new Date(expSec * 1000).toISOString(),
      ttlSeconds,
    };
  }

  verifySessionToken(
    rawToken: string | undefined,
    nowSec = Math.floor(Date.now() / 1000),
  ): { valid: boolean; expiresAt?: string } {
    if (!rawToken || typeof rawToken !== 'string') return { valid: false };
    const signingKey = this.getSigningKey();
    if (!signingKey || !this.getConfiguredAccessCode()) return { valid: false };

    const parts = rawToken.trim().split('.');
    if (parts.length !== 4) return { valid: false };
    const [ver, expStr, nonce, sig] = parts;
    if (ver !== TOKEN_VERSION || !/^\d+$/.test(expStr) || !/^[a-f0-9]{32}$/i.test(nonce) || !/^[a-f0-9]{64}$/i.test(sig)) {
      return { valid: false };
    }

    const expSec = Number(expStr);
    if (!Number.isSafeInteger(expSec) || expSec <= nowSec) {
      return { valid: false };
    }

    const payload = `${ver}.${expStr}.${nonce}`;
    const expectedSig = this.signPayload(payload, signingKey);
    const a = Buffer.from(sig, 'hex');
    const b = Buffer.from(expectedSig, 'hex');
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      return { valid: false };
    }
    return { valid: true, expiresAt: new Date(expSec * 1000).toISOString() };
  }

  getAccessStatus(rawToken: string | undefined): {
    internalTestingMode: boolean;
    authorized: boolean;
    submissionEnabled: boolean;
    expiresAt: string | null;
  } {
    const internalTestingMode = this.isInternalTestingMode();
    const submissionEnabled = this.isSubmissionEnabled();
    if (!internalTestingMode) {
      return {
        internalTestingMode: false,
        authorized: true,
        submissionEnabled,
        expiresAt: null,
      };
    }
    const verified = this.verifySessionToken(rawToken);
    return {
      internalTestingMode: true,
      authorized: verified.valid,
      submissionEnabled,
      expiresAt: verified.valid ? (verified.expiresAt ?? null) : null,
    };
  }

  /**
   * Validates email OTP destinations against PARTNER_INTERNAL_TESTER_EMAIL_ALLOWLIST.
   * Supports comma-separated exact emails (e.g. "qa@odibrick.com") and domain entries ("@odibrick.com").
   * Fails closed when PARTNER_INTERNAL_TESTING_MODE=true and allowlist is empty.
   */
  isEmailDestinationAllowed(email: string): boolean {
    const normalized = String(email ?? '').trim().toLowerCase();
    if (!normalized || !normalized.includes('@')) return false;

    const rawList = (
      this.config.get<string>('partnerOnboarding.internalTesterEmailAllowlist') ?? ''
    ).trim();
    const entries = rawList
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);

    if (entries.length === 0) {
      return !this.isInternalTestingMode();
    }

    const domain = normalized.slice(normalized.lastIndexOf('@'));
    return entries.some((entry) => {
      if (entry.startsWith('@')) {
        return domain === entry;
      }
      return normalized === entry;
    });
  }

  assertEmailDestinationAllowed(email: string): void {
    if (!this.isEmailDestinationAllowed(email)) {
      throw new ForbiddenException({
        code: 'PARTNER_EMAIL_NOT_ALLOWLISTED',
        message: 'Email OTP destination is not authorized for internal testing.',
      });
    }
  }
}

@Injectable()
export class PartnerInternalTesterGuard implements CanActivate {
  constructor(private readonly tester: PartnerInternalTesterService) {}

  canActivate(context: ExecutionContext): boolean {
    if (!this.tester.isInternalTestingMode()) return true;
    const req = context.switchToHttp().getRequest<Request>();
    const rawToken = req.cookies?.[PARTNER_TESTER_SESSION_COOKIE];
    const verified = this.tester.verifySessionToken(rawToken);
    if (!verified.valid) {
      throw new ForbiddenException({
        code: 'INTERNAL_TESTER_AUTH_REQUIRED',
        message: 'Internal tester authorization is required to access partner onboarding.',
      });
    }
    return true;
  }
}

@Injectable()
export class PartnerOnboardingSubmissionGuard implements CanActivate {
  constructor(private readonly tester: PartnerInternalTesterService) {}

  canActivate(): boolean {
    this.tester.assertSubmissionEnabled();
    return true;
  }
}
