export type AppAccessMode = 'FULL' | 'PARTNER_ONBOARDING' | 'PARTNER_OPS';

const VALID_MODES: readonly AppAccessMode[] = ['FULL', 'PARTNER_ONBOARDING', 'PARTNER_OPS'] as const;

/**
 * Resolves the web application access mode from environment configuration.
 * Fails closed on invalid values. When APP_ACCESS_MODE_REQUIRED=true,
 * refuses to fall back to FULL if APP_ACCESS_MODE is missing.
 */
export function resolveWebAccessMode(
  rawMode?: string,
  requireExplicit?: boolean,
  expectedMode?: string,
): AppAccessMode {
  const value =
    rawMode !== undefined
      ? rawMode
      : (process.env.APP_ACCESS_MODE ?? process.env.NEXT_PUBLIC_APP_ACCESS_MODE ?? '');
  const mustSpecify =
    requireExplicit !== undefined
      ? requireExplicit
      : process.env.APP_ACCESS_MODE_REQUIRED === 'true' ||
        process.env.APP_ACCESS_MODE_REQUIRED === '1';
  const expectedRaw =
    expectedMode !== undefined ? expectedMode : (process.env.EXPECTED_APP_ACCESS_MODE ?? '');

  const trimmed = value.trim();
  const expectedTrimmed = expectedRaw.trim();
  let normalizedExpected: AppAccessMode | null = null;
  if (expectedTrimmed) {
    const up = expectedTrimmed.toUpperCase();
    if (!(VALID_MODES as readonly string[]).includes(up)) {
      throw new Error(
        `Invalid EXPECTED_APP_ACCESS_MODE "${expectedRaw}". Allowed values: ${VALID_MODES.join(', ')}.`,
      );
    }
    normalizedExpected = up as AppAccessMode;
  }

  if (!trimmed) {
    if (mustSpecify || normalizedExpected) {
      throw new Error(
        `Invalid configuration: APP_ACCESS_MODE must be explicitly set (${VALID_MODES.join(' | ')}).`,
      );
    }
    return 'FULL';
  }

  const normalized = trimmed.toUpperCase();
  if (!(VALID_MODES as readonly string[]).includes(normalized)) {
    throw new Error(
      `Invalid APP_ACCESS_MODE "${value}". Allowed values: ${VALID_MODES.join(', ')}.`,
    );
  }

  if (normalizedExpected && normalized !== normalizedExpected) {
    throw new Error(
      `Deployment mode mismatch: APP_ACCESS_MODE="${normalized}" does not match EXPECTED_APP_ACCESS_MODE="${normalizedExpected}".`,
    );
  }

  return normalized as AppAccessMode;
}

/**
 * Phase 9A fail-closed feature gate for public partner landing pages and KYC application routes
 * (`/`, `/agent`, `/builder`, `/agent/apply`, `/builder/apply`).
 *
 * Defaults strictly to `false` so the currently deployed invitation-only partner portal remains
 * completely unchanged unless explicitly enabled (`PARTNER_PUBLIC_ONBOARDING_ENABLED=true`).
 */
export function isPartnerPublicOnboardingEnabled(rawFlag?: string): boolean {
  const value =
    rawFlag !== undefined
      ? rawFlag
      : (process.env.PARTNER_PUBLIC_ONBOARDING_ENABLED ??
          process.env.NEXT_PUBLIC_PARTNER_PUBLIC_ONBOARDING_ENABLED ??
          '');
  const normalized = value.trim().toLowerCase();
  return normalized === 'true' || normalized === '1';
}

/**
 * Phase 9C fail-closed gate for the separate internal Partner Operations staff surface
 * (`/ops/partner-applications/*`, proposed hostname `ops.odibrick.com`).
 * Always `false` on the public partner portal.
 */
export function isPartnerOpsStaffSurfaceEnabled(rawFlag?: string): boolean {
  const value =
    rawFlag !== undefined
      ? rawFlag
      : (process.env.PARTNER_OPS_STAFF_SURFACE_ENABLED ??
          process.env.NEXT_PUBLIC_PARTNER_OPS_STAFF_SURFACE_ENABLED ??
          '');
  const normalized = value.trim().toLowerCase();
  return normalized === 'true' || normalized === '1';
}
