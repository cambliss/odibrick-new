# Odibrick Phase 9 — Production Deployment & Rollback Runbook

**Status:** Pre-deployment operational runbook. **Do NOT execute until Phase 9E joint Firebase integration, legal sign-off, and hosting tier approval are complete.**

---

## 1. Approved Future Rollout Sequence

1. **Joint Code Integration (Phase 9E):** Merge reviewed PRs from `feat/phase9-firebase-otp` and `feat/phase9-platform-hardening` into `feat/phase9-partner-kyc-onboarding`.
2. **Joint Integration Regression:** Run full backend Jest, frontend unit suite, real MySQL 8.4 + real Firebase + real ClamAV + S3 acceptance tests.
3. **Isolated Synthetic Cloud Acceptance:** Validate full Agent & Builder flows on isolated staging/pre-prod cloud services with synthetic data only.
4. **Provider & Legal Sign-Off:** Obtain management approval for Render Starter / managed MySQL upgrade (or documented pilot waiver), R2 billing alerts, and finalized Privacy Notice / Consent version.
5. **Production Key Preparation & Offline Escrow:** Generate independent production keys (`JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`, `PASSWORD_PEPPER`, `FIELD_ENCRYPTION_KEY`, `KYC_ENCRYPTION_KEY`, `KYC_HMAC_KEY`, `STAFF_MFA_ENCRYPTION_KEY`, `OTP_HMAC_KEY`, and 256-bit `ODIBRICK_BACKUP_KEY_FILE`); store offline escrow copy of all data-encryption keys + pepper + backup master key in dual-custody vault.
6. **Verified Pre-Migration Backup:** Run `tools/backup/backup-coordinated.mjs` against the Phase 8 (031) production database and verify `COMPLETE` + HMAC + AES-GCM integrity before touching schema.
7. **Production Schema Upgrade (`031` → `037`):** With `AUTO_RUN_MIGRATIONS=false`, execute migrations `032`–`037` manually via approved change ticket; verify 37/37 `schema_migrations` checksums and confirm existing `SUPER_ADMIN` and demo records are intact.
8. **Shared Backend Deployment:** Deploy updated NestJS API to Render with `APP_ACCESS_MODE=PARTNER_ONBOARDING`, `PARTNER_PUBLIC_ONBOARDING_ENABLED=false`, `PARTNER_OPS_STAFF_SURFACE_ENABLED=true`, `PARTNER_SCAN_WORKER_ENABLED=true`, `PARTNER_KYC_ENFORCEMENT_MODE=ENFORCED`.
9. **Internal Ops Frontend Deployment:** Deploy `ops.odibrick.com` (`APP_ACCESS_MODE=PARTNER_OPS`, optionally behind Cloudflare Access).
10. **Initial `SUPER_ADMIN` MFA Enrollment:** Run `staff-mfa-break-glass` `authorize-enrollment` for initial `SUPER_ADMIN`, complete TOTP enrollment on `ops.odibrick.com/ops/login`, store recovery codes offline, and verify password-only access is blocked.
11. **Scanner Worker Provisioning:** Provision revocable worker credentials on the company-controlled ClamAV host; verify `clamdscan --version` fresh signatures and Ops scanner health dashboard `available=true`.
12. **Brevo & Firebase Live Provider Acceptance:** Execute one controlled real email OTP + one real SMS OTP test using synthetic internal contacts.
13. **Backup & DR Verification:** Run first post-upgrade coordinated encrypted backup (`037`), verify `COMPLETE`, and register daily 02:00 AM IST schedule.
14. **Public Frontend Deployment (Registration Disabled):** Deploy `odibrick.com` (`APP_ACCESS_MODE=PARTNER_ONBOARDING`, `PARTNER_PUBLIC_ONBOARDING_ENABLED=false`); verify existing partner login & My Properties work unchanged.
15. **Final Production Smoke Tests:** Verify health endpoints, `403` on marketplace routes, `401` on Ops without MFA, and clean error logs.
16. **Explicit Go-Live Authorization:** Only after written approval, flip `PARTNER_PUBLIC_ONBOARDING_ENABLED=true` on backend + public frontend.

---

## 2. Rollback Triggers & Recovery Procedures

> **Critical:** Reverting a Git commit alone **cannot** reverse additive database migrations (`032`–`037`) or revoke already-issued tokens.

| Trigger | Immediate Action | Data / Key Recovery |
|---|---|---|
| Public onboarding abuse / OTP spike | Set `PARTNER_PUBLIC_ONBOARDING_ENABLED=false` on backend & `odibrick.com` (immediate fail-closed kill switch) | Existing partners & Ops staff continue unaffected |
| Staff Ops / MFA defect | Set `PARTNER_OPS_STAFF_SURFACE_ENABLED=false` on backend; rotate `JWT_ACCESS_SECRET` + `JWT_REFRESH_SECRET` | Revokes all active staff sessions immediately |
| Scanner outage / stale signatures | Keep `PARTNER_SCAN_WORKER_ENABLED=true` (system fails closed — documents remain `QUARANTINED`, never promoted to `CLEAN`) | Resume scanning after ClamAV signature reload |
| Migration `032`–`037` failure | **Do NOT run ad-hoc `DROP TABLE` on live DB.** Halt deployment and restore verified pre-migration (031) backup using `tools/backup/restore-dr.mjs` | Verify `_dr_restore_sentinel = RECONCILED_COMPLETE` and rotate JWT secrets |
| Credential / key compromise | Rotate compromised JWT/API/worker/Brevo keys immediately; run post-restore security reconciliation | **Never** discard `KYC_ENCRYPTION_KEY`, `STAFF_MFA_ENCRYPTION_KEY`, `FIELD_ENCRYPTION_KEY`, or `PASSWORD_PEPPER` without re-encryption |
| Private R2 / bucket incident | Revoke compromised R2 token immediately; issue fresh least-privilege R2 token; verify object SHA-256 against latest signed manifest | Restore verified `CLEAN`/`QUARANTINED` objects from encrypted archive if mutated |
