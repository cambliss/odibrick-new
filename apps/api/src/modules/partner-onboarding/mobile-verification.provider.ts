import { ForbiddenException, UnauthorizedException } from '@nestjs/common';

export interface VerifiedMobileIdentity {
  uid: string;
  phoneNumber: string; // normalized E.164 (+91XXXXXXXXXX)
  authTimeSec: number;
  projectId: string;
  signInProvider: string;
  isEmulatorToken: boolean;
}

export interface MobileVerificationProvider {
  readonly name: string;
  verifyIdToken(idToken: string): Promise<VerifiedMobileIdentity>;
}

const INDIAN_E164_RE = /^\+91[6-9]\d{9}$/;

export function normalizeIndianMobileToE164(raw: string): string | null {
  const cleaned = String(raw ?? '').replace(/[\s\-()]/g, '').trim();
  if (/^[6-9]\d{9}$/.test(cleaned)) return `+91${cleaned}`;
  if (/^91[6-9]\d{9}$/.test(cleaned)) return `+${cleaned}`;
  if (INDIAN_E164_RE.test(cleaned)) return cleaned;
  return null;
}

function decodeJwtHeaderUnsafe(token: string): { alg?: string } | null {
  try {
    const parts = token.split('.');
    if (parts.length !== 3) return null;
    const json = Buffer.from(parts[0], 'base64url').toString('utf8');
    return JSON.parse(json);
  } catch {
    return null;
  }
}

export interface FirebaseProviderConfig {
  projectId: string;
  clientEmail?: string;
  privateKey?: string;
  maxAuthAgeSeconds?: number;
  nodeEnv: string;
  emulatorHost?: string;
}

/**
 * Production Firebase Admin SDK phone-verification provider.
 * Strictly validates projectId, issuer, audience, signature, sign_in_provider === 'phone',
 * Indian E.164 phone number, and fresh auth_time (never treats a refreshed token as a new verification).
 * Refuses emulator/unsigned tokens in production.
 */
export class FirebaseMobileVerificationProvider implements MobileVerificationProvider {
  readonly name = 'firebase';
  private readonly maxAuthAgeSeconds: number;
  private app: any = null;

  constructor(private readonly cfg: FirebaseProviderConfig) {
    this.maxAuthAgeSeconds = cfg.maxAuthAgeSeconds ?? 300;
    if (cfg.nodeEnv === 'production' && cfg.emulatorHost) {
      throw new Error(
        'FATAL: FIREBASE_AUTH_EMULATOR_HOST cannot be set when NODE_ENV=production.',
      );
    }
  }

  private getFirebaseAuth() {
    if (this.cfg.emulatorHost && this.cfg.nodeEnv !== 'production') {
      // Must be set BEFORE initializing firebase-admin/auth so emulator token verification is enabled
      process.env.FIREBASE_AUTH_EMULATOR_HOST = this.cfg.emulatorHost;
    }
    // Modular firebase-admin v13 imports
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { getApps, initializeApp, cert } = require('firebase-admin/app');
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { getAuth } = require('firebase-admin/auth');

    if (!this.app) {
      const appName = `odibrick-partner-phone-${this.cfg.projectId}`;
      const existing = getApps().find((a: any) => a?.name === appName);
      if (existing) {
        this.app = existing;
      } else if (this.cfg.emulatorHost) {
        this.app = initializeApp({ projectId: this.cfg.projectId }, appName);
      } else if (this.cfg.clientEmail && this.cfg.privateKey) {
        this.app = initializeApp(
          {
            projectId: this.cfg.projectId,
            credential: cert({
              projectId: this.cfg.projectId,
              clientEmail: this.cfg.clientEmail,
              privateKey: this.cfg.privateKey.replace(/\\n/g, '\n'),
            }),
          },
          appName,
        );
      } else {
        this.app = initializeApp({ projectId: this.cfg.projectId }, appName);
      }
    }
    return getAuth(this.app);
  }

  async verifyIdToken(idToken: string): Promise<VerifiedMobileIdentity> {
    if (!idToken || typeof idToken !== 'string' || idToken.length > 8192) {
      throw new UnauthorizedException('A valid mobile verification token is required.');
    }

    const header = decodeJwtHeaderUnsafe(idToken);
    const isUnsignedEmulatorToken = !header?.alg || header.alg.toLowerCase() === 'none';
    if (this.cfg.nodeEnv === 'production' && isUnsignedEmulatorToken) {
      throw new ForbiddenException('Unsigned or emulator tokens are rejected in production.');
    }

    let decoded: any;
    try {
      const auth = this.getFirebaseAuth();
      decoded = await auth.verifyIdToken(idToken, !this.cfg.emulatorHost);
    } catch {
      throw new UnauthorizedException('Mobile verification token is invalid or expired.');
    }

    return validateDecodedFirebasePhoneClaims(decoded, {
      expectedProjectId: this.cfg.projectId,
      maxAuthAgeSeconds: this.maxAuthAgeSeconds,
      isEmulatorToken: isUnsignedEmulatorToken || Boolean(this.cfg.emulatorHost),
      nodeEnv: this.cfg.nodeEnv,
    });
  }
}

export function validateDecodedFirebasePhoneClaims(
  decoded: any,
  opts: {
    expectedProjectId: string;
    maxAuthAgeSeconds: number;
    isEmulatorToken: boolean;
    nodeEnv: string;
    nowSec?: number;
  },
): VerifiedMobileIdentity {
  if (opts.nodeEnv === 'production' && opts.isEmulatorToken) {
    throw new ForbiddenException('Emulator mobile verification tokens are prohibited in production.');
  }
  const expectedIss = `https://securetoken.google.com/${opts.expectedProjectId}`;
  if (!decoded || decoded.aud !== opts.expectedProjectId || decoded.iss !== expectedIss) {
    throw new UnauthorizedException('Mobile verification token project or issuer mismatch.');
  }
  const signInProvider = decoded?.firebase?.sign_in_provider;
  if (signInProvider !== 'phone') {
    throw new UnauthorizedException('Token must originate from Firebase phone authentication.');
  }
  const phoneNumber = normalizeIndianMobileToE164(decoded.phone_number);
  if (!phoneNumber) {
    throw new UnauthorizedException('Only verified Indian (+91) mobile numbers are permitted.');
  }
  const uid = typeof decoded.uid === 'string' && decoded.uid ? decoded.uid : decoded.sub;
  if (!uid || typeof uid !== 'string') {
    throw new UnauthorizedException('Missing verified phone identity subject.');
  }
  const authTimeSec = Number(decoded.auth_time);
  const nowSec = opts.nowSec ?? Math.floor(Date.now() / 1000);
  if (!Number.isFinite(authTimeSec) || authTimeSec <= 0) {
    throw new UnauthorizedException('Missing authentication timestamp on verification token.');
  }
  if (nowSec - authTimeSec > opts.maxAuthAgeSeconds || authTimeSec > nowSec + 60) {
    throw new UnauthorizedException(
      'Mobile verification is stale. Please request a fresh OTP to verify your mobile number.',
    );
  }

  return {
    uid,
    phoneNumber,
    authTimeSec,
    projectId: opts.expectedProjectId,
    signInProvider,
    isEmulatorToken: opts.isEmulatorToken,
  };
}

/**
 * Disabled fail-closed provider when MOBILE_VERIFICATION_PROVIDER is unset/disabled.
 */
export class DisabledMobileVerificationProvider implements MobileVerificationProvider {
  readonly name = 'disabled';

  async verifyIdToken(_idToken: string): Promise<VerifiedMobileIdentity> {
    throw new ForbiddenException(
      'Mobile OTP verification provider is not configured on this server.',
    );
  }
}
