import * as crypto from 'crypto';
import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

const KEY_VERSION = 1;

/**
  * Dedicated encryption & keyed-hashing helper for Staff TOTP secrets and recovery codes.
  * Enforces key separation from JWT secrets, PASSWORD_PEPPER, FIELD_ENCRYPTION_KEY,
  * KYC_ENCRYPTION_KEY, and OTP_HMAC_KEY.
  */
@Injectable()
export class StaffMfaCryptoService {
  constructor(private readonly config: ConfigService) {}

  private resolveMasterKey(): Buffer {
    const raw = (this.config.get<string>('partnerOnboarding.staffMfaEncryptionKey') ?? '').trim();
    const nodeEnv = this.config.get<string>('app.env') ?? 'development';

    if (!raw || raw.length < 32) {
      if (nodeEnv === 'production') {
        throw new ServiceUnavailableException(
          'FATAL: STAFF_MFA_ENCRYPTION_KEY (>=32 chars) must be configured in production.',
        );
      }
      return crypto
        .createHash('sha256')
        .update('dev-only-staff-mfa-encryption-key-do-not-use-in-prod')
        .digest();
    }

    // Refuse key reuse with other critical platform secrets
    const otherSecrets = [
      this.config.get<string>('auth.accessSecret'),
      this.config.get<string>('auth.refreshSecret'),
      this.config.get<string>('auth.pepper'),
      this.config.get<string>('auth.fieldKey'),
      this.config.get<string>('kyc.encryptionKey'),
      this.config.get<string>('kyc.hmacKey'),
      this.config.get<string>('partnerOnboarding.otpHmacKey'),
    ].filter((s): s is string => Boolean(s && s.trim()));

    if (otherSecrets.includes(raw)) {
      throw new ServiceUnavailableException(
        'FATAL: STAFF_MFA_ENCRYPTION_KEY must be cryptographically independent of other secrets.',
      );
    }

    return crypto.createHash('sha256').update(raw, 'utf8').digest();
  }

  /** Encrypts plaintext TOTP secret using AES-256-GCM: [1B version][12B IV][16B AuthTag][Ciphertext] */
  encryptSecret(plaintext: string): { ciphertext: Buffer; keyVersion: number } {
    const key = this.resolveMasterKey();
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    const enc = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return {
      ciphertext: Buffer.concat([Buffer.from([KEY_VERSION]), iv, tag, enc]),
      keyVersion: KEY_VERSION,
    };
  }

  decryptSecret(blob: Buffer): string {
    if (!Buffer.isBuffer(blob) || blob.length < 30) {
      throw new ServiceUnavailableException('Stored staff MFA secret is corrupted.');
    }
    const key = this.resolveMasterKey();
    const iv = blob.subarray(1, 13);
    const tag = blob.subarray(13, 29);
    const data = blob.subarray(29);
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
  }

  hmac(scope: string, value: string): string {
    const key = this.resolveMasterKey();
    return crypto.createHmac('sha256', key).update(`${scope}:${value}`).digest('hex');
  }
}
