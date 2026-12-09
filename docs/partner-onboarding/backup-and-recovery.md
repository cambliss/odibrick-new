# Odibrick — Encrypted Backup & Data Integrity Architecture (Phase 9D.5)

> [!IMPORTANT]
> **Retention Notice:** The `BACKUP_RETENTION_DAYS=30` default in `tools/backup/.env.example` is a **PROVISIONAL synthetic test setting only**, not an approved legal or privacy retention duration. Final retention schedules require business and legal sign-off before production activation.

---

## 1. Architecture Overview (`tools/backup/`)

Odibrick executes a **single coordinated daily backup job** (never uncoordinated separate DB and R2 jobs) scheduled at **02:00 AM Asia/Kolkata**:

1. **Single-Instance Lock & Disk Check**: Acquires `.backup.lock` (`O_EXCL`) and verifies ≥`BACKUP_MIN_FREE_MB` free space before starting.
2. **Consistent MySQL 8.4 Snapshot**: Streams `mysqldump --single-transaction --quick --no-tablespaces --set-gtid-purged=OFF --routines --triggers --events` (with `--ssl-mode=VERIFY_IDENTITY` for remote Enzonic MySQL and `MYSQL_PWD` passed via environment only) directly into an authenticated **AES-256-GCM** stream (`ODBK-AES-256-GCM-V1`). **Zero plaintext SQL is ever written to persistent storage.**
3. **Coordinated Object Storage Snapshot (Cloudflare R2)**:
   - Queries the database for active referenced objects (`property_images`, `partner_application_documents` where `application_id IS NOT NULL`, `status <> 'DELETED'`, and `malware_scan_status <> 'INFECTED'`).
   - Excludes orphaned, expired, deleted, and `INFECTED` objects from routine recovery sets.
   - Explicitly flags `QUARANTINED` documents in the manifest (`quarantined: true`) so they are **never** restored as accessible `CLEAN` documents.
   - Streams each object through AES-256-GCM with a unique 96-bit CSPRNG IV and verifies SHA-256 against the database record. Any missing or checksum-mismatched object marks the backup **`INCOMPLETE`** and fails closed.
4. **Authenticated Manifest (`manifest.json`)**: Signs all backup metadata (`backupSetId`, `environment`, `startedAt`, `completedAt`, `schemaVersion`, `migrationChecksums`, `dbDump`, `objects[]`, `completenessStatus`) with HMAC-SHA256 using a derived subkey (`deriveSubkey(masterKey, 'manifest-hmac-sha256')`).
5. **Immediate Verification**: Decrypts and verifies the DB SHA-256 and manifest HMAC before reporting `COMPLETE`.

---

## 2. Key Management & Separation Matrix

| Key / Secret | Required to Recover Historical Data? | Action After Disaster / Compromise |
| :--- | :---: | :--- |
| `BACKUP_MASTER_KEY` (256-bit hex, stored offline outside Git & separate from backups) | **YES** (decrypts backups & verifies manifests) | Recover from offline vault; rotate to new key for subsequent backups |
| `KYC_ENCRYPTION_KEY` & `KYC_HMAC_KEY` | **YES** (decrypts KYC PII & preserves duplicate hashes) | Recover from offline vault; never regenerate blindly |
| `FIELD_ENCRYPTION_KEY` | **YES** (decrypts encrypted DB fields) | Recover from offline vault |
| `STAFF_MFA_ENCRYPTION_KEY` | **YES** (decrypts enrolled staff TOTP secrets) | Recover from offline vault; or reset staff MFA via break-glass |
| `PASSWORD_PEPPER` | **YES** (required for Argon2id password verification) | Recover from offline vault |
| `JWT_ACCESS_SECRET` / `JWT_REFRESH_SECRET` | **NO** (ephemeral sessions) | **Rotate immediately** after any DR or compromise |
| `OTP_HMAC_KEY` | **NO** (5-minute challenges) | **Rotate immediately** after DR |
| `BREVO_API_KEY`, `ODIBRICK_WORKER_KEY`, DB/R2 credentials | **NO** (external/worker auth) | **Revoke and reissue** after DR |

---

## 3. Scheduling & Safe Pruning

- **Windows 11**: `tools/backup/register-backup-tasks.ps1` (do NOT activate until production credentials & retention policy are approved).
- **Linux (`systemd`)**: `tools/backup/odibrick-backup.service` + `tools/backup/odibrick-backup.timer` (`OnCalendar=*-*-* 02:00:00 Asia/Kolkata`).
- **Safe Pruning (`tools/backup/prune-backups.mjs`)**:
  - Refuses to prune **any** valid backup if the latest backup attempt failed or is `INCOMPLETE`.
  - Always preserves at least the last known valid `COMPLETE` backup set + configurable weekly recovery points.
  - Records historical deletion/privacy obligations: if an applicant exercises a legally approved deletion request, document the tombstone ID so any future DR restore re-applies the deletion before reopening public traffic.

---

## 4. Storage, Bandwidth & Cloudflare R2 Projections

Assumptions per active partner: 4 KYC documents (~1.5 MiB avg = 6 MiB) + 8 properties × 6 photos (~0.8 MiB avg = 38.4 MiB) ≈ **44.4 MiB/partner** object storage; DB logical dump ~0.5 MiB/partner + ~0.3 MiB base schema.

| Scale | Active Objects (Est.) | Encrypted DB Dump | Full Backup Set Size | 30-Day Local Disk (Daily DB + Incremental R2) | Cloudflare R2 Free Tier Fit (10 GB Storage / 10M Class B Reads) |
| :--- | :---: | :---: | :---: | :---: | :--- |
| **100 partners** | ~4.4 GiB | ~50 MiB | ~4.5 GiB | ~6–8 GiB | **Fits within R2 Free Tier** (10 GB) |
| **500 partners** | ~22.2 GiB | ~250 MiB | ~22.5 GiB | ~30–35 GiB | **Exceeds 10 GB R2 Free Tier** (~$0.015/GB-mo paid R2 storage required) |
| **1,000 partners** | ~44.4 GiB | ~500 MiB | ~45 GiB | ~60–70 GiB | **Exceeds 10 GB R2 Free Tier** (~$0.55–$0.70/mo R2 storage + local SSD capacity) |

---

## 5. RPO / RTO Feasibility & Zero-Subscription Notes

- **Target RPO (24 hours):** Achievable with daily `02:00 AM Asia/Kolkata` coordinated backups.
- **Target RTO (4 hours):** Achievable up to ~500 partners on a 100 Mbps+ office connection (local synthetic restore verified in **7.3 seconds**; 22 GiB R2 upload over 100 Mbps ≈ 30–40 min + DB restore + verification checklist ≈ 1.5–2 hours).
- **Important Free-Tier Hosting Note (Scan Worker Polling):** On Render Free Web Services (which spin down after 15 minutes of inactivity), continuous background polling from `tools/kyc-scan-worker/worker.mjs` at 5-minute intervals could keep the API awake and consume monthly free-tier instance hours. For Render Free deployments, run the worker on an explicit operator schedule (e.g., hourly business-hours batch or manual Ops-triggered run) rather than a 24/7 tight loop.
