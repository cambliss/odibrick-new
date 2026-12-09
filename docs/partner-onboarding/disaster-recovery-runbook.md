# Odibrick — Disaster Recovery Runbook (Phase 9D.5)

> [!CAUTION]
> **NEVER restore directly into a live production or staging database without formal incident authorization.** `tools/backup/restore-dr.mjs` defaults strictly to disposable recovery targets and refuses protected targets unless `--allow-protected-target` and `--confirm-destructive=<db_name>` are explicitly supplied.

---

## 1. Incident Response & Recovery Sequence

1. **Contain & Freeze**: Keep `PARTNER_PUBLIC_ONBOARDING_ENABLED=false`, `PARTNER_OPS_STAFF_SURFACE_ENABLED=false`, and `PARTNER_SCAN_WORKER_ENABLED=false` on the recovery target until acceptance checks pass.
2. **Retrieve Offline Keys**: Load `BACKUP_MASTER_KEY` and required data-recovery keys (`KYC_ENCRYPTION_KEY`, `KYC_HMAC_KEY`, `FIELD_ENCRYPTION_KEY`, `STAFF_MFA_ENCRYPTION_KEY`, `PASSWORD_PEPPER`) from the offline encrypted vault.
3. **Select Latest Verified `COMPLETE` Backup Set**: Confirm `manifest.json` shows `"completenessStatus": "COMPLETE"` and passes `verifyManifest()`.
4. **Execute Guarded Restore (`tools/backup/restore-dr.mjs`)**:
   - Streams decrypted SQL directly into target MySQL 8.4 (zero plaintext SQL written to disk).
   - Decrypts and verifies every object's SHA-256 checksum into target R2 / object storage.
   - Automatically runs **Post-Restore Security Reconciliation**:
     - Increments `users.session_version` and revokes all `refresh_tokens`.
     - Revokes all open `staff_mfa_challenges`, unused `partner_activation_tokens`, and unused `partner_correction_tokens`.
     - Revokes all `partner_scan_workers` (`status='REVOKED'`) — operators must provision fresh worker keys before resuming scanning.
     - Marks `PENDING` / `RETRY_SCHEDULED` `partner_notification_deliveries` as `SUPERSEDED` so zero historical emails/SMS/invites fire automatically.
     - Resets `CLAIMED` `partner_document_scan_jobs` to `PENDING`.
5. **Re-apply Privacy Deletions**: Apply any recorded post-backup applicant deletion/erasure requests before re-enabling access.
6. **Rotate Ephemeral & External Credentials**: Rotate `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`, `OTP_HMAC_KEY`, `BREVO_API_KEY`, and reissue `partner_scan_workers` credentials.
7. **Run Recovery Acceptance Checklist** before re-enabling public or staff traffic.

---

## 2. Recovery Acceptance Checklist

- [ ] `schema_migrations` matches manifest `schemaVersion` and checksums.
- [ ] Row counts verified for `users`, `partner_applications`, `partner_application_revisions`, `partner_onboarding_grants`, `staff_mfa_credentials`, and `audit_logs`.
- [ ] Sample `CLEAN` document & property photo SHA-256 checksums match restored storage.
- [ ] `SUSPENDED` users remain `SUSPENDED`; `QUARANTINED` documents remain blocked.
- [ ] Zero unrevoked historical `refresh_tokens`, `partner_activation_tokens`, or `partner_scan_workers`.
- [ ] Zero `PENDING` or `RETRY_SCHEDULED` historical `partner_notification_deliveries`.
- [ ] Staff MFA login verified on `ops.odibrick.com` (`PARTNER_OPS` mode) before reopening `odibrick.com`.

---

## 3. Compromise & Key-Rotation Procedure

If a backup storage medium or worker host is suspected compromised:
1. Immediately revoke compromised worker keys (`UPDATE partner_scan_workers SET status='REVOKED', revoked_at=NOW()`) and rotate `BREVO_API_KEY`, DB, and R2 credentials.
2. Generate a fresh 256-bit `BACKUP_MASTER_KEY` offline (`generateBackupMasterKeyFile`) and execute a fresh `COMPLETE` backup set.
3. Escalate to the Security Lead / Cambliss management if encrypted KYC data exposure is suspected, following statutory breach-notification timelines.
