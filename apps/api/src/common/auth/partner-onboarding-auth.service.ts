import { Injectable, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DatabaseService } from '../database/database.service';
import { AppAccessMode, resolveAppAccessMode } from '../../config/access-mode';
import { resolvePartnerAllowedCities } from '../../config/partner-cities';
import {
  ELIGIBLE_PARTNER_ONBOARDING_ROLES,
  PartnerOnboardingCapability,
  PartnerOnboardingRole,
} from './auth.types';

/** The only roles an account may hold to use the restricted partner portal. */
export const PARTNER_PORTAL_ROLES = ['AGENT', 'BUILDER'] as const;
/** The only permissions exercisable through the restricted partner portal. */
export const PARTNER_PORTAL_PERMISSIONS = ['property.create', 'property.update.own'] as const;

export interface PortalEligibility {
  allowed: boolean;
  /** Live roles from the database (never from the JWT); empty when not allowed. */
  roles: string[];
  capability: PartnerOnboardingCapability;
}

interface AuthoritativePartnerRow {
  user_status: string;
  grant_status: string;
  grant_role_code: string;
  password_changed_at?: Date | string | null;
  session_version?: number | string | null;
}

export interface PartnerSessionCheckOptions {
  /** session version extracted from the verified access token (`sv`). */
  sessionVersion?: number;
  /**
    * When true (every authenticated partner HTTP request), a missing, non-integer,
    * or mismatched `sessionVersion` fails closed immediately.
    */
  requireSessionVersion?: boolean;
  /** Legacy JWT `iat` (epoch seconds) kept as extra check alongside sessionVersion. */
  tokenIssuedAtSec?: number;
}

/* Evaluates partner portal access from live DB grants and session_version. */
@Injectable()
export class PartnerOnboardingAuthService {
  constructor(
    private readonly db: DatabaseService,
    @Optional() private readonly config?: ConfigService,
  ) {}

  getAccessMode(): AppAccessMode {
    const configured = this.config?.get<AppAccessMode>('app.accessMode');
    if (configured) {
      return resolveAppAccessMode({ rawMode: configured, requireExplicitMode: false });
    }
    return resolveAppAccessMode();
  }

  isPartnerOnboardingMode(): boolean {
    return this.getAccessMode() === 'PARTNER_ONBOARDING';
  }

  getPartnerAllowedCities(): string[] {
    const configured = this.config?.get<string[]>('app.partnerAllowedCities');
    if (Array.isArray(configured) && configured.length > 0) {
      return configured;
    }
    return resolvePartnerAllowedCities();
  }

  deniedCapability(accessMode: AppAccessMode = this.getAccessMode()): PartnerOnboardingCapability {
    return {
      accessMode,
      authorized: false,
      role: null,
      canBypassKycForListing: false,
      canBypassContactOtpForListing: false,
      directPrivateListing: false,
    };
  }

  /**
    * eligibility for the restricted partner portal .
    * Requires: PARTNER_ONBOARDING mode, active account, active matching grant, AND every role
    * currently held by the account to be AGENT or BUILDER. An account that also holds any other
    * role (OWNER, TENANT or any staff/admin role) is rejected outright, so elevated privileges
    * can never be exercised through the restricted portal.
    */
  async evaluatePortalEligibility(
    userId: number,
    sessionCheck?: PartnerSessionCheckOptions | number,
  ): Promise<PortalEligibility> {
    const capability = await this.evaluateUser(userId, sessionCheck);
    if (this.getAccessMode() !== 'PARTNER_ONBOARDING' || !capability.authorized || !capability.directPrivateListing) {
      return { allowed: false, roles: [], capability };
    }
    const rows = await this.db.query<{ code: string }>(
      `SELECT r.code FROM user_roles ur JOIN roles r ON r.id = ur.role_id WHERE ur.user_id = ?`,
      [userId],
    );
    const roles = (rows ?? []).map((r) => r.code);
    const onlyPartnerRoles =
      roles.length > 0 && roles.every((code) => (PARTNER_PORTAL_ROLES as readonly string[]).includes(code));
    return { allowed: onlyPartnerRoles, roles: onlyPartnerRoles ? roles : [], capability };
  }

  async evaluateUser(
    userId: number,
    sessionCheck?: PartnerSessionCheckOptions | number,
  ): Promise<PartnerOnboardingCapability> {
    const accessMode = this.getAccessMode();
    if (!Number.isInteger(userId) || userId <= 0) {
      return this.deniedCapability(accessMode);
    }

    const opts: PartnerSessionCheckOptions =
      typeof sessionCheck === 'number'
        ? { tokenIssuedAtSec: sessionCheck }
        : (sessionCheck ?? {});

    const row = await this.db.one<AuthoritativePartnerRow>(
      `SELECT u.status AS user_status,
              u.password_changed_at AS password_changed_at,
              u.session_version AS session_version,
              pog.status AS grant_status,
              pog.role_code AS grant_role_code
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

    if (!row) {
      return this.deniedCapability(accessMode);
    }

    // session_version check :
    // Eliminates JWT `iat` 1-second precision races, same-second password resets,
    // and pre-suspension tokens becoming valid again after reactivation.
    const dbSessionVersion =
      row.session_version !== undefined && row.session_version !== null
        ? Number(row.session_version)
        : 1;
    if (opts.requireSessionVersion || opts.sessionVersion !== undefined) {
      const tokenSv = opts.sessionVersion;
      if (
        tokenSv === undefined ||
        !Number.isInteger(tokenSv) ||
        tokenSv <= 0 ||
        !Number.isInteger(dbSessionVersion) ||
        dbSessionVersion <= 0 ||
        tokenSv !== dbSessionVersion
      ) {
        return this.deniedCapability(accessMode);
      }
    }

    // Defense-in-depth timestamp check alongside session_version.
    if (opts.tokenIssuedAtSec !== undefined && row.password_changed_at) {
      const changedMs = new Date(row.password_changed_at).getTime();
      if (Number.isFinite(changedMs) && opts.tokenIssuedAtSec * 1000 < changedMs) {
        return this.deniedCapability(accessMode);
      }
    }

    if (
      row.user_status !== 'ACTIVE' ||
      row.grant_status !== 'ACTIVE' ||
      !(ELIGIBLE_PARTNER_ONBOARDING_ROLES as readonly string[]).includes(row.grant_role_code)
    ) {
      return this.deniedCapability(accessMode);
    }

    const role = row.grant_role_code as PartnerOnboardingRole;
    const exceptionsActive = accessMode === 'PARTNER_ONBOARDING';

    return {
      accessMode,
      authorized: true,
      role,
      canBypassKycForListing: exceptionsActive,
      canBypassContactOtpForListing: exceptionsActive,
      directPrivateListing: exceptionsActive,
    };
  }
}
