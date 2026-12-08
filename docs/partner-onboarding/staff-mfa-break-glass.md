# Odibrick Partner Operations — Staff MFA Break-Glass & Deployment Architecture Notes

## 1. Controlled Initial MFA Enrollment Authorization

A compromised staff password alone **cannot** enroll an unauthorized authenticator device:
- Every initial or post-reset enrollment requires a **one-time 30-minute Enrollment Authorization Code** stored hash-only (`HMAC-SHA256` with `STAFF_MFA_ENCRYPTION_KEY`) in `staff_mfa_credentials.enrollment_auth_hash`.
- For `KYC_TEAM` accounts: an MFA-verified `ADMIN` or `SUPER_ADMIN` issues the code via `POST /api/ops/auth/mfa/enroll-authorization/:userId` (or `POST /api/ops/auth/mfa/reset/:userId`), providing their own live 6-digit TOTP code and audit reason.
- For `ADMIN` accounts: only an MFA-verified `SUPER_ADMIN` may issue the code.
- For `SUPER_ADMIN` accounts (initial bootstrap or total device + recovery-code lockout): only the audited **Break-Glass CLI** may authorize enrollment or reset MFA.

## 2. Audited `SUPER_ADMIN` Break-Glass Recovery Procedure

1. Verify the `SUPER_ADMIN`'s identity out-of-band (two-person approval recommended) and open an incident record.
2. From a secure operator terminal with database access and `STAFF_MFA_ENCRYPTION_KEY` loaded in the environment (never in shell history or Git):
   ```bash
   npx ts-node apps/api/src/scripts/staff-mfa-break-glass.ts \
     --action=reset \
     --email=superadmin@odibrick.com \
     --reason="INC-YYYY-NNNN verified out-of-band lockout recovery"
   ```
   *(For initial bootstrap of the first `SUPER_ADMIN`, use `--action=authorize-enrollment`.)*
3. The script transactionally:
   - Marks `staff_mfa_credentials.status = 'RESET_REQUIRED'` (or `'PENDING_ENROLLMENT'`) and clears `last_verified_step`.
   - Revokes all unused recovery codes and open MFA challenges.
   - Increments `users.session_version` and revokes all active `refresh_tokens`.
   - Stores a fresh 30-minute hash-only `enrollment_auth_hash`.
   - Writes an immutable `audit_logs` entry (`staff_mfa.break_glass_reset` or `staff_mfa.break_glass_enrollment_authorized`).
4. Deliver the one-time Enrollment Authorization Code out-of-band to the `SUPER_ADMIN`.
5. The `SUPER_ADMIN` signs in at `/ops/login`, supplies the authorization code, scans the locally generated QR code, confirms the 6-digit TOTP code, and stores the 10 fresh recovery codes offline.

## 3. Unresolved Deployment Architecture Concern — Dedicated Ops Frontend Host (`ops.odibrick.com`)

> [!WARNING]
> **Unresolved Deployment Architecture Concern:** Running a separate Netlify site for `ops.odibrick.com` with `APP_ACCESS_MODE=FULL` + `PARTNER_OPS_STAFF_SURFACE_ENABLED=true` is **NOT** sufficient on its own for strict production isolation, because `APP_ACCESS_MODE=FULL` allows public marketplace routes (`/`, `/properties`, `/register`, `/api/*`) on that hostname unless strict route and API allowlisting is enforced.
>
> **Required before deploying `ops.odibrick.com` to production:** Introduce a dedicated `APP_ACCESS_MODE=PARTNER_OPS` (or strict middleware + API proxy allowlist scoped exclusively to `/ops/*` and `/api/ops/*` plus `/api/auth/refresh`), paired with Cloudflare Access / IP allowlisting. Do **not** deploy `ops.odibrick.com` in `FULL` mode without this strict route and API isolation.
