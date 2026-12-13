import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { AppAccessMode, resolveAppAccessMode } from '../../config/access-mode';
import { newPublicId } from '../../common/util/ids';
import {
  generateSecurePartnerPassword,
  hashPasswordWithPepper,
  verifyPasswordWithPepper,
} from '../../common/util/password';

export type PartnerRole = 'AGENT' | 'BUILDER';
export const ALLOWED_PARTNER_ROLES: readonly PartnerRole[] = ['AGENT', 'BUILDER'] as const;

export const REQUIRED_PARTNER_MIGRATIONS = [
  '027_partner_onboarding_and_private_listing.sql',
  '028_partner_session_invalidation.sql',
  '029_partner_session_version.sql',
] as const;

export interface ProvisioningConn {
  execute(sql: string, params?: unknown[]): Promise<[any, any]>;
  query(sql: string, params?: unknown[]): Promise<[any, any]>;
}

export interface ProvisioningDb {
  query<T = any>(sql: string, params?: unknown[]): Promise<T[]>;
  one<T = any>(sql: string, params?: unknown[]): Promise<T | null>;
  execute(sql: string, params?: unknown[]): Promise<any>;
  transaction<T>(fn: (conn: ProvisioningConn) => Promise<T>): Promise<T>;
}

export interface ProvisioningEnvConfig {
  dbHost: string;
  dbName: string;
  dbUser: string;
  nodeEnv: string;
  accessMode: AppAccessMode;
  passwordPepper: string;
  isTestFixture?: boolean;
  /** Explicit KYC enforcement policy (NEVER derived from NODE_ENV alone): ENFORCED vs DEMO_ISOLATED */
  kycEnforcementMode?: 'ENFORCED' | 'DEMO_ISOLATED';
}

export interface CreatePartnerInput {
  role: string;
  fullName: string;
  organisationName?: string;
  email: string;
  phone?: string | null;
  notes?: string;
  actorEmail: string;
  actorPassword: string;
  approvedApplicationId?: number | null;
}

export interface BootstrapSuperAdminInput {
  fullName: string;
  email: string;
  phone?: string | null;
  bootstrapAuthorized: boolean;
}

export interface BootstrapSuperAdminResult {
  userId: number;
  publicId: string;
  email: string;
  phone: string | null;
  fullName: string;
  role: 'SUPER_ADMIN';
  status: 'ACTIVE';
  generatedPassword: string;
}

export interface CreatePartnerResult {
  userId: number;
  publicId: string;
  email: string;
  phone: string | null;
  fullName: string;
  role: PartnerRole;
  organisationName: string;
  status: 'ACTIVE';
  grantStatus: 'ACTIVE';
  generatedPassword: string;
}

export interface PartnerSummaryRow {
  id: number;
  public_id: string;
  email: string;
  phone: string | null;
  full_name: string;
  account_status: string;
  grant_status: string;
  role_code: PartnerRole;
  organisation_name: string | null;
  property_count: number;
  created_at: Date | string;
}

export interface AdminActor {
  id: number;
  email: string;
  role: 'SUPER_ADMIN' | 'ADMIN';
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const PHONE_RE = /^[0-9]{10}$|^\+[0-9]{11,14}$/;

/**
  * Validates environment configuration for administrative partner CLI commands.
  * Fails closed on missing DB config, invalid APP_ACCESS_MODE, or missing
  * PASSWORD_PEPPER in production. Never silently falls back to a default dev DB.
  */
export function validateProvisioningEnv(env: Record<string, string | undefined>): ProvisioningEnvConfig {
  const dbHost = (env.DB_HOST ?? '').trim();
  const dbName = (env.DB_NAME ?? '').trim();
  const dbUser = (env.DB_USER ?? '').trim();
  const nodeEnv = (env.NODE_ENV ?? '').trim() || 'development';
  const passwordPepper = env.PASSWORD_PEPPER ?? '';
  const isTestFixture = env.PARTNER_CLI_TEST_FIXTURE === 'true';

  if (!dbHost || !dbName || !dbUser) {
    throw new Error(
      'FATAL: Explicit DB_HOST, DB_NAME, and DB_USER environment variables are required. Refusing to fall back to default development database settings.',
    );
  }

  const accessMode = resolveAppAccessMode({
    rawMode: env.APP_ACCESS_MODE,
    requireExplicitMode: env.APP_ACCESS_MODE_REQUIRED === 'true' || nodeEnv === 'production',
    otpSandboxEnabled: env.OTP_SANDBOX_ENABLED,
  });

  if (nodeEnv === 'production' && !passwordPepper) {
    throw new Error('FATAL: PASSWORD_PEPPER must be configured in production before hashing partner passwords.');
  }

  const rawKycMode = (env.PARTNER_KYC_ENFORCEMENT_MODE ?? 'ENFORCED').trim().toUpperCase();
  const kycEnforcementMode: 'ENFORCED' | 'DEMO_ISOLATED' =
    rawKycMode === 'DEMO_ISOLATED' ? 'DEMO_ISOLATED' : 'ENFORCED';

  return {
    dbHost,
    dbName,
    dbUser,
    nodeEnv,
    accessMode,
    passwordPepper,
    isTestFixture,
    kycEnforcementMode,
  };
}

export function normalizeEmail(raw: string): string {
  const normalized = (raw ?? '').trim().toLowerCase();
  if (!EMAIL_RE.test(normalized) || normalized.length > 190) {
    throw new BadRequestException('Enter a valid email address.');
  }
  return normalized;
}

export function normalizeOptionalPhone(raw?: string | null): string | null {
  if (raw === undefined || raw === null) return null;
  const trimmed = raw.trim().replace(/[\s-]+/g, '');
  if (!trimmed) return null;
  if (!PHONE_RE.test(trimmed)) {
    throw new BadRequestException('Mobile number must be 10 digits or E.164 format (+91...).');
  }
  return trimmed;
}

export class PartnerProvisioningService {
  constructor(
    private readonly db: ProvisioningDb,
    private readonly env: ProvisioningEnvConfig,
  ) {}

  async verifyRequiredMigrations(): Promise<void> {
    const placeholders = REQUIRED_PARTNER_MIGRATIONS.map(() => '?').join(', ');
    const rows = await this.db.query<{ filename: string }>(
      `SELECT filename FROM schema_migrations WHERE filename IN (${placeholders})`,
      [...REQUIRED_PARTNER_MIGRATIONS],
    );
    const applied = new Set((rows ?? []).map((r) => r.filename));
    const missing = REQUIRED_PARTNER_MIGRATIONS.filter((f) => !applied.has(f));
    if (missing.length > 0) {
      throw new Error(
        `FATAL: Required database migration(s) not applied: ${missing.join(', ')}. Run migrations deliberately before administrative operations.`,
      );
    }
  }

  /**
    * Authenticates an active internal administrator (SUPER_ADMIN or ADMIN)
    * by verifying their current password against Argon2id + PASSWORD_PEPPER.
    * Entering an email alone is never sufficient.
    */
  async authenticateAdminActor(actorEmail: string, actorPassword: string): Promise<AdminActor> {
    const email = normalizeEmail(actorEmail);
    if (!actorPassword || typeof actorPassword !== 'string') {
      throw new ForbiddenException('Administrator password is required.');
    }
    const row = await this.db.one<{
      id: number;
      email: string;
      password_hash: string;
      role_code: 'SUPER_ADMIN' | 'ADMIN';
    }>(
      `SELECT u.id, u.email, u.password_hash, r.code AS role_code
         FROM users u
         JOIN user_roles ur ON ur.user_id = u.id
         JOIN roles r ON r.id = ur.role_id
        WHERE u.email = ?
          AND u.deleted_at IS NULL
          AND u.status = 'ACTIVE'
          AND r.code IN ('SUPER_ADMIN', 'ADMIN')
        ORDER BY FIELD(r.code, 'SUPER_ADMIN', 'ADMIN')
        LIMIT 1`,
      [email],
    );
    if (!row || !row.password_hash) {
      throw new ForbiddenException('Invalid administrator credentials or insufficient privileges.');
    }
    const valid = await verifyPasswordWithPepper(row.password_hash, actorPassword, this.env.passwordPepper);
    if (!valid) {
      throw new ForbiddenException('Invalid administrator credentials or insufficient privileges.');
    }
    return { id: row.id, email: row.email, role: row.role_code };
  }

  /**
    * Revalidates that an authenticated administrator is still ACTIVE and holds
    * SUPER_ADMIN/ADMIN inside the mutating transaction before committing changes.
    */
  private async revalidateAdminActorInTx(conn: ProvisioningConn, actorId: number): Promise<void> {
    const [rows]: any = await conn.query(
      `SELECT u.id
         FROM users u
         JOIN user_roles ur ON ur.user_id = u.id
         JOIN roles r ON r.id = ur.role_id
        WHERE u.id = ?
          AND u.deleted_at IS NULL
          AND u.status = 'ACTIVE'
          AND r.code IN ('SUPER_ADMIN', 'ADMIN')
        LIMIT 1`,
      [actorId],
    );
    if (!rows || rows.length === 0) {
      throw new ForbiddenException('Administrator authorization is no longer active.');
    }
  }

  /**
    * Guarded one-time initial SUPER_ADMIN bootstrap for a brand-new database.
    * Refuses if ALLOW_INITIAL_SUPER_ADMIN_BOOTSTRAP is not explicitly authorized
    * or if ANY SUPER_ADMIN assignment already exists (including suspended/disabled).
    * Serializes concurrent attempts by locking the SUPER_ADMIN role row FOR UPDATE.
    */
  async bootstrapSuperAdmin(input: BootstrapSuperAdminInput): Promise<BootstrapSuperAdminResult> {
    if (input.bootstrapAuthorized !== true) {
      throw new ForbiddenException(
        'FATAL: Initial Super Admin bootstrap is disabled. Set ALLOW_INITIAL_SUPER_ADMIN_BOOTSTRAP=true only for initial database setup, then unset it immediately.',
      );
    }
    await this.verifyRequiredMigrations();

    const fullName = (input.fullName ?? '').trim();
    if (fullName.length < 2 || fullName.length > 160) {
      throw new BadRequestException('Full name must be between 2 and 160 characters.');
    }
    const email = normalizeEmail(input.email);
    const phone = normalizeOptionalPhone(input.phone);

    const generatedPassword = generateSecurePartnerPassword(18);
    const passwordHash = await hashPasswordWithPepper(generatedPassword, this.env.passwordPepper);
    const publicId = newPublicId();

    const userId = await this.db.transaction(async (conn) => {
      // Lock canonical roles FOR UPDATE to serialize concurrent bootstrap attempts
      // and verify mandatory role reference data from 006_reference_data.sql exists.
      const [roleRows]: any = await conn.query(
        `SELECT id, code FROM roles WHERE code IN ('SUPER_ADMIN', 'ADMIN', 'AGENT', 'BUILDER') FOR UPDATE`,
      );
      const roleMap = new Map<string, number>((roleRows ?? []).map((r: any) => [r.code, Number(r.id)]));
      const missingRoles = ['SUPER_ADMIN', 'ADMIN', 'AGENT', 'BUILDER'].filter((c) => !roleMap.has(c));
      if (missingRoles.length > 0) {
        throw new Error(
          `FATAL: Mandatory role reference data missing (${missingRoles.join(', ')}). Ensure migration 006_reference_data.sql has been applied.`,
        );
      }

      // Refuse if ANY SUPER_ADMIN assignment already exists (active, suspended, or disabled).
      const [existingAdmins]: any = await conn.query(
        `SELECT COUNT(*) AS cnt
           FROM user_roles ur
           JOIN roles r ON r.id = ur.role_id
          WHERE r.code = 'SUPER_ADMIN'`,
      );
      if (Number(existingAdmins?.[0]?.cnt ?? 0) > 0) {
        throw new ConflictException(
          'Refusing bootstrap: a SUPER_ADMIN assignment already exists in this database.',
        );
      }

      // Reject duplicate email/phone
      const [dupRows]: any = phone
        ? await conn.query('SELECT id FROM users WHERE email = ? OR phone = ? LIMIT 1', [email, phone])
        : await conn.query('SELECT id FROM users WHERE email = ? LIMIT 1', [email]);
      if (dupRows && dupRows.length > 0) {
        throw new ConflictException('An account with this email or mobile number already exists.');
      }

      const [userRes]: any = await conn.execute(
        `INSERT INTO users (
           public_id, email, phone, password_hash, password_changed_at, session_version,
           full_name, status, email_verified_at, phone_verified_at, is_demo
         ) VALUES (?, ?, ?, ?, NOW(), 1, ?, 'ACTIVE', NULL, NULL, 0)`,
        [publicId, email, phone, passwordHash, fullName],
      );
      const id = Number(userRes.insertId);

      await conn.execute(
        `INSERT INTO user_roles (user_id, role_id, granted_by) VALUES (?, ?, ?)`,
        [id, roleMap.get('SUPER_ADMIN'), id],
      );
      await conn.execute('INSERT INTO user_profiles (user_id) VALUES (?)', [id]);

      // Never store plaintext passwords in audit_logs!
      await conn.execute(
        `INSERT INTO audit_logs (actor_id, actor_role, action, object_type, object_id, result, metadata)
         VALUES (?, 'SUPER_ADMIN', 'admin.super_admin_bootstrapped', 'user', ?, 'SUCCESS', ?)`,
        [
          id,
          id,
          JSON.stringify({
            email,
            accessMode: this.env.accessMode,
            dbName: this.env.dbName,
          }),
        ],
      );

      return id;
    });

    return {
      userId,
      publicId,
      email,
      phone,
      fullName,
      role: 'SUPER_ADMIN',
      status: 'ACTIVE',
      generatedPassword,
    };
  }

  async createPartner(input: CreatePartnerInput): Promise<CreatePartnerResult> {
    await this.verifyRequiredMigrations();
    const actor = await this.authenticateAdminActor(input.actorEmail, input.actorPassword);

    const roleUpper = (input.role ?? '').trim().toUpperCase();
    if (!(ALLOWED_PARTNER_ROLES as readonly string[]).includes(roleUpper)) {
      throw new BadRequestException('Partner role must be strictly AGENT or BUILDER.');
    }
    const role = roleUpper as PartnerRole;

    const fullName = (input.fullName ?? '').trim();
    if (fullName.length < 2 || fullName.length > 160) {
      throw new BadRequestException('Full name must be between 2 and 160 characters.');
    }
    const organisationName = (input.organisationName ?? '').trim() || fullName;
    if (organisationName.length > 190) {
      throw new BadRequestException('Company or agency name must be at most 190 characters.');
    }

    const email = normalizeEmail(input.email);
    const phone = normalizeOptionalPhone(input.phone);

    // When PARTNER_KYC_ENFORCEMENT_MODE=ENFORCED, prevent CLI/API provisioning without approved KYC!
    if (this.env.kycEnforcementMode === 'ENFORCED') {
      if (!input.approvedApplicationId) {
        throw new ForbiddenException(
          'KYC enforcement is ACTIVE: partner provisioning requires an approvedApplicationId in status KYC_APPROVED.',
        );
      }
      const approvedApp = await this.db.one<{
        id: number;
        status: string;
        email: string;
        role_track: string;
        current_revision_no: number;
        approved_revision_no: number | null;
        provisioned_user_id: number | null;
      }>(
        `SELECT id, status, email, role_track, current_revision_no, approved_revision_no, provisioned_user_id
           FROM partner_applications
          WHERE id = ?
          LIMIT 1`,
        [input.approvedApplicationId],
      );
      if (
        !approvedApp ||
        approvedApp.status !== 'KYC_APPROVED' ||
        approvedApp.provisioned_user_id !== null ||
        approvedApp.email.toLowerCase() !== email ||
        approvedApp.role_track !== role ||
        !approvedApp.approved_revision_no ||
        Number(approvedApp.approved_revision_no) !== Number(approvedApp.current_revision_no)
      ) {
        throw new ForbiddenException(
          'KYC enforcement rejected provisioning: referenced application is not KYC_APPROVED, matches another identity/role, or was modified after approval.',
        );
      }
    }

    const existing = phone
      ? await this.db.one<{ id: number }>(
          'SELECT id FROM users WHERE email = ? OR phone = ? LIMIT 1',
          [email, phone],
        )
      : await this.db.one<{ id: number }>(
          'SELECT id FROM users WHERE email = ? LIMIT 1',
          [email],
        );
    if (existing) {
      throw new ConflictException('An account with this email or mobile number already exists.');
    }

    const generatedPassword = generateSecurePartnerPassword(18);
    const passwordHash = await hashPasswordWithPepper(generatedPassword, this.env.passwordPepper);
    const publicId = newPublicId();

    const userId = await this.db.transaction(async (conn) => {
      await this.revalidateAdminActorInTx(conn, actor.id);

      // Accurate KYC & contact verification states: email_verified_at=NULL, phone_verified_at=NULL, no kyc_records!
      const [userRes]: any = await conn.execute(
        `INSERT INTO users (
           public_id, email, phone, password_hash, password_changed_at, session_version,
           full_name, status, email_verified_at, phone_verified_at, is_demo
         ) VALUES (?, ?, ?, ?, NOW(), 1, ?, 'ACTIVE', NULL, NULL, 0)`,
        [publicId, email, phone, passwordHash, fullName],
      );
      const id = Number(userRes.insertId);

      const [roleRes]: any = await conn.execute(
        `INSERT INTO user_roles (user_id, role_id, granted_by)
         SELECT ?, id, ? FROM roles WHERE code = ?`,
        [id, actor.id, role],
      );
      if (!roleRes?.affectedRows) {
        throw new Error(`Role "${role}" is missing from the roles table.`);
      }

      await conn.execute('INSERT INTO user_profiles (user_id) VALUES (?)', [id]);

      if (role === 'AGENT') {
        await conn.execute(
          `INSERT INTO agents (user_id, agency_name, verification_status) VALUES (?, ?, 'UNVERIFIED')`,
          [id, organisationName],
        );
      } else {
        await conn.execute(
          `INSERT INTO builders (user_id, company_name, verification_status) VALUES (?, ?, 'UNVERIFIED')`,
          [id, organisationName],
        );
      }

      await conn.execute(
        `INSERT INTO partner_onboarding_grants (user_id, role_code, status, granted_by, notes)
         VALUES (?, ?, 'ACTIVE', ?, ?)`,
        [id, role, actor.id, input.notes?.trim() || 'Provisioned via partner:create CLI'],
      );

      // Never store plaintext passwords in audit_logs!
      await conn.execute(
        `INSERT INTO audit_logs (actor_id, actor_role, action, object_type, object_id, result, metadata)
         VALUES (?, ?, 'partner.account_provisioned', 'user', ?, 'SUCCESS', ?)`,
        [
          actor.id,
          actor.role,
          id,
          JSON.stringify({
            role,
            email,
            organisationName,
            accessMode: this.env.accessMode,
            dbName: this.env.dbName,
          }),
        ],
      );

      return id;
    });

    return {
      userId,
      publicId,
      email,
      phone,
      fullName,
      role,
      organisationName,
      status: 'ACTIVE',
      grantStatus: 'ACTIVE',
      generatedPassword,
    };
  }

  async listPartners(actorEmail: string, actorPassword: string): Promise<PartnerSummaryRow[]> {
    await this.verifyRequiredMigrations();
    await this.authenticateAdminActor(actorEmail, actorPassword);
    return this.db.query<PartnerSummaryRow>(
      `SELECT u.id, u.public_id, u.email, u.phone, u.full_name,
              u.status AS account_status,
              pog.status AS grant_status,
              pog.role_code,
              COALESCE(ag.agency_name, b.company_name) AS organisation_name,
              (SELECT COUNT(*) FROM properties p WHERE p.listed_by_user_id = u.id AND p.deleted_at IS NULL) AS property_count,
              u.created_at
         FROM partner_onboarding_grants pog
         JOIN users u ON u.id = pog.user_id
         LEFT JOIN agents ag ON ag.user_id = u.id
         LEFT JOIN builders b ON b.user_id = u.id
        WHERE u.deleted_at IS NULL
        ORDER BY u.created_at DESC`,
    );
  }

  private async resolvePurePartnerTarget(emailRaw: string): Promise<{
    id: number;
    email: string;
    status: string;
    grantStatus: string;
    grantRole: PartnerRole;
    roles: string[];
  }> {
    const email = normalizeEmail(emailRaw);
    const target = await this.db.one<{
      id: number;
      email: string;
      status: string;
      grant_status: string;
      grant_role: PartnerRole;
    }>(
      `SELECT u.id, u.email, u.status, pog.status AS grant_status, pog.role_code AS grant_role
         FROM users u
         JOIN partner_onboarding_grants pog ON pog.user_id = u.id
        WHERE u.email = ? AND u.deleted_at IS NULL
        LIMIT 1`,
      [email],
    );
    if (!target) {
      throw new NotFoundException(`Partner account "${email}" was not found.`);
    }

    const roleRows = await this.db.query<{ code: string }>(
      `SELECT r.code FROM user_roles ur JOIN roles r ON r.id = ur.role_id WHERE ur.user_id = ?`,
      [target.id],
    );
    const roles = (roleRows ?? []).map((r) => r.code);
    const isPurePartner =
      roles.length > 0 && roles.every((code) => (ALLOWED_PARTNER_ROLES as readonly string[]).includes(code));
    if (!isPurePartner) {
      throw new ForbiddenException(
        `Refusing to modify "${email}": account holds non-partner or staff role(s) (${roles.join(', ')}).`,
      );
    }

    return {
      id: target.id,
      email: target.email,
      status: target.status,
      grantStatus: target.grant_status,
      grantRole: target.grant_role,
      roles,
    };
  }

  async inspectPartner(
    email: string,
    actorEmail: string,
    actorPassword: string,
  ): Promise<PartnerSummaryRow & { roles: string[] }> {
    await this.verifyRequiredMigrations();
    await this.authenticateAdminActor(actorEmail, actorPassword);
    const target = await this.resolvePurePartnerTarget(email);
    const row = await this.db.one<PartnerSummaryRow>(
      `SELECT u.id, u.public_id, u.email, u.phone, u.full_name,
              u.status AS account_status,
              pog.status AS grant_status,
              pog.role_code,
              COALESCE(ag.agency_name, b.company_name) AS organisation_name,
              (SELECT COUNT(*) FROM properties p WHERE p.listed_by_user_id = u.id AND p.deleted_at IS NULL) AS property_count,
              u.created_at
         FROM users u
         JOIN partner_onboarding_grants pog ON pog.user_id = u.id
         LEFT JOIN agents ag ON ag.user_id = u.id
         LEFT JOIN builders b ON b.user_id = u.id
        WHERE u.id = ? LIMIT 1`,
      [target.id],
    );
    if (!row) throw new NotFoundException(`Partner account "${email}" was not found.`);
    return { ...row, roles: target.roles };
  }

  async suspendOrDisablePartner(
    email: string,
    newStatus: 'SUSPENDED' | 'DISABLED',
    reason: string,
    actorEmail: string,
    actorPassword: string,
  ): Promise<{ userId: number; email: string; status: 'SUSPENDED' | 'DISABLED' }> {
    await this.verifyRequiredMigrations();
    const cleanReason = (reason ?? '').trim();
    if (!cleanReason) throw new BadRequestException('A reason is required.');
    const actor = await this.authenticateAdminActor(actorEmail, actorPassword);
    const target = await this.resolvePurePartnerTarget(email);

    await this.db.transaction(async (conn) => {
      await this.revalidateAdminActorInTx(conn, actor.id);
      // Consistent lock ordering: lock `users` FIRST, then `refresh_tokens`.
      await conn.query('SELECT id FROM users WHERE id = ? FOR UPDATE', [target.id]);
      await conn.execute(
        'UPDATE users SET status = ?, session_version = session_version + 1 WHERE id = ?',
        [newStatus, target.id],
      );
      await conn.execute(
        'UPDATE refresh_tokens SET revoked_at = NOW() WHERE user_id = ? AND revoked_at IS NULL',
        [target.id],
      );
      await conn.execute(
        `INSERT INTO audit_logs (actor_id, actor_role, action, object_type, object_id, result, metadata)
         VALUES (?, ?, ?, 'user', ?, 'SUCCESS', ?)`,
        [
          actor.id,
          actor.role,
          newStatus === 'SUSPENDED' ? 'partner.account_suspended' : 'partner.account_disabled',
          target.id,
          JSON.stringify({
            email: target.email,
            previousStatus: target.status,
            newStatus,
            reason: cleanReason,
            sessionVersionIncremented: true,
          }),
        ],
      );
    });

    return { userId: target.id, email: target.email, status: newStatus };
  }

  async revokePartnerGrant(
    email: string,
    reason: string,
    actorEmail: string,
    actorPassword: string,
  ): Promise<{ userId: number; email: string; grantStatus: 'REVOKED' }> {
    await this.verifyRequiredMigrations();
    const cleanReason = (reason ?? '').trim();
    if (!cleanReason) throw new BadRequestException('A reason is required.');
    const actor = await this.authenticateAdminActor(actorEmail, actorPassword);
    const target = await this.resolvePurePartnerTarget(email);

    await this.db.transaction(async (conn) => {
      await this.revalidateAdminActorInTx(conn, actor.id);
      // Consistent lock ordering: lock `users` FIRST, then update grant & revoke refresh_tokens.
      await conn.query('SELECT id FROM users WHERE id = ? FOR UPDATE', [target.id]);
      await conn.execute(
        'UPDATE users SET session_version = session_version + 1 WHERE id = ?',
        [target.id],
      );
      await conn.execute(
        `UPDATE partner_onboarding_grants
            SET status = 'REVOKED', revoked_by = ?, revoked_at = NOW(), notes = ?
          WHERE user_id = ?`,
        [actor.id, cleanReason.slice(0, 500), target.id],
      );
      await conn.execute(
        'UPDATE refresh_tokens SET revoked_at = NOW() WHERE user_id = ? AND revoked_at IS NULL',
        [target.id],
      );
      await conn.execute(
        `INSERT INTO audit_logs (actor_id, actor_role, action, object_type, object_id, result, metadata)
         VALUES (?, ?, 'partner.grant_revoked', 'user', ?, 'SUCCESS', ?)`,
        [
          actor.id,
          actor.role,
          target.id,
          JSON.stringify({ email: target.email, reason: cleanReason, sessionVersionIncremented: true }),
        ],
      );
    });

    return { userId: target.id, email: target.email, grantStatus: 'REVOKED' };
  }

  async reactivatePartner(
    email: string,
    reason: string,
    actorEmail: string,
    actorPassword: string,
  ): Promise<{ userId: number; email: string; status: 'ACTIVE'; grantStatus: 'ACTIVE' }> {
    await this.verifyRequiredMigrations();
    const cleanReason = (reason ?? '').trim();
    if (!cleanReason) throw new BadRequestException('A reason is required.');
    const actor = await this.authenticateAdminActor(actorEmail, actorPassword);
    const target = await this.resolvePurePartnerTarget(email);

    await this.db.transaction(async (conn) => {
      await this.revalidateAdminActorInTx(conn, actor.id);
      await conn.query('SELECT id FROM users WHERE id = ? FOR UPDATE', [target.id]);
      // Never alters roles, kyc_records, email_verified_at, phone_verified_at,
      // and NEVER decrements/resets session_version (old sessions stay dead forever).
      await conn.execute(
        `UPDATE users SET status = 'ACTIVE', failed_attempts = 0, locked_until = NULL WHERE id = ?`,
        [target.id],
      );
      await conn.execute(
        `UPDATE partner_onboarding_grants
            SET status = 'ACTIVE', granted_by = ?, granted_at = NOW(), revoked_by = NULL, revoked_at = NULL, notes = ?
          WHERE user_id = ?`,
        [actor.id, cleanReason.slice(0, 500), target.id],
      );
      await conn.execute(
        `INSERT INTO audit_logs (actor_id, actor_role, action, object_type, object_id, result, metadata)
         VALUES (?, ?, 'partner.account_reactivated', 'user', ?, 'SUCCESS', ?)`,
        [
          actor.id,
          actor.role,
          target.id,
          JSON.stringify({ email: target.email, previousStatus: target.status, reason: cleanReason }),
        ],
      );
    });

    return { userId: target.id, email: target.email, status: 'ACTIVE', grantStatus: 'ACTIVE' };
  }

  async resetPartnerPassword(
    email: string,
    reason: string,
    actorEmail: string,
    actorPassword: string,
  ): Promise<{ userId: number; email: string; generatedPassword: string }> {
    await this.verifyRequiredMigrations();
    const cleanReason = (reason ?? '').trim();
    if (!cleanReason) throw new BadRequestException('A reason is required.');
    const actor = await this.authenticateAdminActor(actorEmail, actorPassword);
    const target = await this.resolvePurePartnerTarget(email);

    const generatedPassword = generateSecurePartnerPassword(18);
    const passwordHash = await hashPasswordWithPepper(generatedPassword, this.env.passwordPepper);

    await this.db.transaction(async (conn) => {
      await this.revalidateAdminActorInTx(conn, actor.id);
      // Consistent lock ordering: lock `users` FIRST, increment session_version, then revoke refresh_tokens.
      await conn.query('SELECT id FROM users WHERE id = ? FOR UPDATE', [target.id]);
      await conn.execute(
        `UPDATE users
            SET password_hash = ?,
                password_changed_at = NOW(),
                session_version = session_version + 1,
                failed_attempts = 0,
                locked_until = NULL
          WHERE id = ?`,
        [passwordHash, target.id],
      );
      await conn.execute(
        'UPDATE refresh_tokens SET revoked_at = NOW() WHERE user_id = ? AND revoked_at IS NULL',
        [target.id],
      );
      // Never log plaintext password!
      await conn.execute(
        `INSERT INTO audit_logs (actor_id, actor_role, action, object_type, object_id, result, metadata)
         VALUES (?, ?, 'partner.password_reset', 'user', ?, 'SUCCESS', ?)`,
        [
          actor.id,
          actor.role,
          target.id,
          JSON.stringify({
            email: target.email,
            reason: cleanReason,
            sessionsRevoked: true,
            sessionVersionIncremented: true,
          }),
        ],
      );
    });

    return { userId: target.id, email: target.email, generatedPassword };
  }
}
