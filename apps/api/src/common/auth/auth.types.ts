import type { AppAccessMode } from '../../config/access-mode';

export type RoleCode =
  | 'SUPER_ADMIN' | 'ADMIN' | 'LEGAL_TEAM' | 'KYC_TEAM' | 'MARKETING_TEAM'
  | 'PROPERTY_MANAGER' | 'SUPPORT_TEAM' | 'INSURANCE_PARTNER'
  | 'OWNER' | 'TENANT' | 'AGENT' | 'BUILDER';

export type PartnerOnboardingRole = 'AGENT' | 'BUILDER';

export const ELIGIBLE_PARTNER_ONBOARDING_ROLES: readonly PartnerOnboardingRole[] = [
  'AGENT',
  'BUILDER',
] as const;

export interface PartnerOnboardingCapability {
  accessMode: AppAccessMode;
  authorized: boolean;
  role: PartnerOnboardingRole | null;
  canBypassKycForListing: boolean;
  canBypassContactOtpForListing: boolean;
  directPrivateListing: boolean;
}

export type OtpChannel = 'EMAIL' | 'SMS';

export interface AuthUser {
  id: number;
  publicId: string;
  email: string;
  phone?: string | null;
  fullName: string;
  status?: 'PENDING' | 'ACTIVE' | 'SUSPENDED' | 'DISABLED';
  emailVerified?: boolean;
  phoneVerified?: boolean;
  contactVerified?: boolean;
  termsAccepted?: boolean;
  roles: RoleCode[];
  permissions: string[];
  /** Standard JWT `iat` (epoch seconds) when authenticated via access token. */
  tokenIssuedAt?: number;
  /** Monotonic database-backed session version carried in the access token (`sv`). */
  sessionVersion?: number;
  /** Phase 9D.1: Staff MFA assurance claim verified via TOTP or recovery code. */
  mfaVerified?: boolean;
  /** Epoch seconds when staff MFA was verified for this session. */
  mfaVerifiedAt?: number;
  /** Computed server-side from authoritative DB state; never read from JWT or client input. */
  partnerOnboarding?: PartnerOnboardingCapability;
}

export interface AccessTokenPayload {
  sub: number;
  pid: string;
  email: string;
  name: string;
  roles: RoleCode[];
  perms: string[];
  ev?: boolean;
  pv?: boolean;
  sv?: number;
  mfa?: boolean;
  mfaAt?: number;
  iat?: number;
}

export const STAFF_ROLES: RoleCode[] = [
  'SUPER_ADMIN', 'ADMIN', 'LEGAL_TEAM', 'KYC_TEAM',
  'MARKETING_TEAM', 'PROPERTY_MANAGER', 'SUPPORT_TEAM', 'INSURANCE_PARTNER',
];
