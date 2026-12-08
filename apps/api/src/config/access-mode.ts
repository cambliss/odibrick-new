export type AppAccessMode = 'FULL' | 'PARTNER_ONBOARDING' | 'PARTNER_OPS';

export const VALID_APP_ACCESS_MODES: readonly AppAccessMode[] = [
  'FULL',
  'PARTNER_ONBOARDING',
  'PARTNER_OPS',
] as const;

export interface ResolveAccessModeOptions {
  rawMode?: string;
  requireExplicitMode?: boolean;
  expectedMode?: string;
  otpSandboxEnabled?: string;
}

/**
 * Resolves and validates the centralized application access mode.
 *
 * Backward compatibility:
 * - When APP_ACCESS_MODE is unset and APP_ACCESS_MODE_REQUIRED is not 'true',
 *   defaults to 'FULL' so existing deployments continue working unchanged.
 *
 * Fail-closed guarantees:
 * - Any non-empty unrecognized value throws immediately.
 * - When APP_ACCESS_MODE_REQUIRED is 'true' (recommended for partner production
 *   deployments), an unset/blank APP_ACCESS_MODE throws instead of falling back
 *   to FULL.
 * - Conflicting settings (e.g. OTP_SANDBOX_ENABLED=true in PARTNER_ONBOARDING)
 *   throw immediately.
 */
export function resolveAppAccessMode(options: ResolveAccessModeOptions = {}): AppAccessMode {
  const rawMode =
    options.rawMode !== undefined ? options.rawMode : process.env.APP_ACCESS_MODE;
  const requireExplicit =
    options.requireExplicitMode !== undefined
      ? options.requireExplicitMode
      : process.env.APP_ACCESS_MODE_REQUIRED === 'true' ||
        process.env.APP_ACCESS_MODE_REQUIRED === '1';
  const otpSandbox =
    options.otpSandboxEnabled !== undefined
      ? options.otpSandboxEnabled
      : process.env.OTP_SANDBOX_ENABLED;

  const trimmed = (rawMode ?? '').trim();
  let mode: AppAccessMode;

  if (!trimmed) {
    if (requireExplicit) {
      throw new Error(
        'FATAL: APP_ACCESS_MODE must be explicitly configured when APP_ACCESS_MODE_REQUIRED=true. ' +
          `Allowed values: ${VALID_APP_ACCESS_MODES.join(', ')}.`,
      );
    }
    mode = 'FULL';
  } else {
    const normalized = trimmed.toUpperCase();
    if (!(VALID_APP_ACCESS_MODES as readonly string[]).includes(normalized)) {
      throw new Error(
        `FATAL: Invalid APP_ACCESS_MODE "${rawMode}". Allowed values: ${VALID_APP_ACCESS_MODES.join(', ')}.`,
      );
    }
    mode = normalized as AppAccessMode;
  }

  const expectedRaw =
    options.expectedMode !== undefined ? options.expectedMode : process.env.EXPECTED_APP_ACCESS_MODE;
  const expectedTrimmed = (expectedRaw ?? '').trim();
  if (expectedTrimmed) {
    const normalizedExpected = expectedTrimmed.toUpperCase();
    if (!(VALID_APP_ACCESS_MODES as readonly string[]).includes(normalizedExpected)) {
      throw new Error(
        `FATAL: Invalid EXPECTED_APP_ACCESS_MODE "${expectedRaw}". Allowed values: ${VALID_APP_ACCESS_MODES.join(', ')}.`,
      );
    }
    if (!trimmed) {
      throw new Error(
        `FATAL: APP_ACCESS_MODE must be explicitly set to "${normalizedExpected}" to match EXPECTED_APP_ACCESS_MODE.`,
      );
    }
    if (mode !== normalizedExpected) {
      throw new Error(
        `FATAL: Deployment mode mismatch — APP_ACCESS_MODE="${mode}" does not match EXPECTED_APP_ACCESS_MODE="${normalizedExpected}".`,
      );
    }
  }

  if ((mode === 'PARTNER_ONBOARDING' || mode === 'PARTNER_OPS') && (otpSandbox === 'true' || otpSandbox === '1')) {
    throw new Error(
      `FATAL: Conflicting configuration — OTP_SANDBOX_ENABLED cannot be enabled when APP_ACCESS_MODE=${mode}.`,
    );
  }

  return mode;
}
