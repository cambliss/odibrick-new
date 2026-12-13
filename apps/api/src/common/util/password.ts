import * as argon2 from 'argon2';
import { randomInt } from 'crypto';

/**
  * Canonical Odibrick Argon2id password hashing parameters.
  * Shared between AuthService and administrative partner provisioning/reset CLI
  * so hashes are 100% compatible with zero algorithm duplication.
  */
export const ODIBRICK_ARGON2_OPTIONS = {
  type: argon2.argon2id,
  memoryCost: 19456,
  timeCost: 2,
  parallelism: 1,
} as const;

export async function hashPasswordWithPepper(password: string, pepper = ''): Promise<string> {
  return argon2.hash(password + (pepper ?? ''), ODIBRICK_ARGON2_OPTIONS);
}

export async function verifyPasswordWithPepper(
  hash: string,
  password: string,
  pepper = '',
): Promise<boolean> {
  try {
    return await argon2.verify(hash, password + (pepper ?? ''));
  } catch {
    return false;
  }
}

const UPPER = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
const LOWER = 'abcdefghijkmnopqrstuvwxyz';
const DIGITS = '23456789';
const SYMBOLS = '!@#$%^&*-_=+';
const ALL_CHARS = UPPER + LOWER + DIGITS + SYMBOLS;

/**
  * Generates a cryptographically secure partner password (default 18 chars)
  * guaranteed to include uppercase, lowercase, digits and symbols, with no
  * ambiguous lookalike characters (0/O, 1/l/I).
  */
export function generateSecurePartnerPassword(length = 18): string {
  if (length < 14) {
    throw new Error('Generated partner password length must be at least 14 characters.');
  }
  const chars: string[] = [
    UPPER[randomInt(UPPER.length)],
    UPPER[randomInt(UPPER.length)],
    LOWER[randomInt(LOWER.length)],
    LOWER[randomInt(LOWER.length)],
    DIGITS[randomInt(DIGITS.length)],
    DIGITS[randomInt(DIGITS.length)],
    SYMBOLS[randomInt(SYMBOLS.length)],
    SYMBOLS[randomInt(SYMBOLS.length)],
  ];
  while (chars.length < length) {
    chars.push(ALL_CHARS[randomInt(ALL_CHARS.length)]);
  }
  // Fisher-Yates shuffle using crypto.randomInt
  for (let i = chars.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    const tmp = chars[i];
    chars[i] = chars[j];
    chars[j] = tmp;
  }
  return chars.join('');
}
