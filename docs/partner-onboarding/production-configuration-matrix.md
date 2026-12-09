# Odibrick Phase 9 — Production Environment Configuration Matrix

**Status:** Sanitized reference template (zero live secrets). Every variable below has been verified directly against `apps/api/src/` and `apps/web/` source code. Production fails closed when required security variables are omitted.

---

## 1. Public Partner Frontend (`odibrick.com` — Netlify Site 1)

| Variable | Required | Visibility | Default | Scope / Notes |
|---|---|---|---|---|
| `NODE_ENV` | Yes | Server | `production` | Runtime environment |
| `APP_ACCESS_MODE` | Yes | Server | `FULL` | **Must be `PARTNER_ONBOARDING`** |
| `APP_ACCESS_MODE_REQUIRED` | Yes | Server | `false` | **Must be `true`** (fail closed on missing mode) |
| `EXPECTED_APP_ACCESS_MODE` | Yes | Server | — | **Must be `PARTNER_ONBOARDING`** |
| `NEXT_PUBLIC_APP_ACCESS_MODE` | Yes | Public | `FULL` | **Must be `PARTNER_ONBOARDING`** |
| `PARTNER_PUBLIC_ONBOARDING_ENABLED` | Yes | Server | `false` | Keep `false` until explicit go-live authorization |
| `NEXT_PUBLIC_PARTNER_PUBLIC_ONBOARDING_ENABLED` | Yes | Public | `false` | Must match `PARTNER_PUBLIC_ONBOARDING_ENABLED` |
| `PARTNER_OPS_STAFF_SURFACE_ENABLED` | Yes | Server | `false` | **Must remain `false`** on public frontend |
| `NEXT_PUBLIC_PARTNER_OPS_STAFF_SURFACE_ENABLED` | Yes | Public | `false` | **Must remain `false`** on public frontend |
| `API_INTERNAL_URL` | Yes | Server | — | Shared Render backend origin (e.g., `https://<partner-api>.onrender.com`) |
| `NEXT_PUBLIC_SITE_URL` | Yes | Public | — | `https://odibrick.com` |
| `NEXT_PUBLIC_FIREBASE_API_KEY` | Phase 9E | Public | — | Provided by senior developer (Firebase prod project) |
| `NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN` | Phase 9E | Public | — | Provided by senior developer |
| `NEXT_PUBLIC_FIREBASE_PROJECT_ID` | Phase 9E | Public | — | Provided by senior developer |
| `NEXT_PUBLIC_FIREBASE_APP_ID` | Phase 9E | Public | — | Provided by senior developer |
| `NEXT_PUBLIC_FIREBASE_AUTH_EMULATOR_HOST` | Local only | Public | — | **Must be UNSET in production** |

---

## 2. Internal Partner Operations Frontend (`ops.odibrick.com` — Netlify Site 2)

| Variable | Required | Visibility | Default | Scope / Notes |
|---|---|---|---|---|
| `NODE_ENV` | Yes | Server | `production` | Runtime environment |
| `APP_ACCESS_MODE` | Yes | Server | `FULL` | **Must be `PARTNER_OPS`** |
| `APP_ACCESS_MODE_REQUIRED` | Yes | Server | `false` | **Must be `true`** |
| `EXPECTED_APP_ACCESS_MODE` | Yes | Server | — | **Must be `PARTNER_OPS`** |
| `NEXT_PUBLIC_APP_ACCESS_MODE` | Yes | Public | `FULL` | **Must be `PARTNER_OPS`** |
| `PARTNER_OPS_STAFF_SURFACE_ENABLED` | Yes | Server | `false` | **Must be `true`** |
| `NEXT_PUBLIC_PARTNER_OPS_STAFF_SURFACE_ENABLED` | Yes | Public | `false` | **Must be `true`** |
| `PARTNER_PUBLIC_ONBOARDING_ENABLED` | Yes | Server | `false` | **Must remain `false`** on Ops frontend |
| `NEXT_PUBLIC_PARTNER_PUBLIC_ONBOARDING_ENABLED` | Yes | Public | `false` | **Must remain `false`** on Ops frontend |
| `API_INTERNAL_URL` | Yes | Server | — | Same shared Render backend origin |
| `NEXT_PUBLIC_SITE_URL` | Yes | Public | — | `https://ops.odibrick.com` |

---

## 3. Shared NestJS Backend (Render Partner API Service)

| Variable | Required | Visibility | Default | Scope / Notes |
|---|---|---|---|---|
| `NODE_ENV` | Yes | Secret/Server | `development` | `production` |
| `PORT` / `API_PORT` | Yes | Server | `4000` | Assigned by Render |
| `API_PREFIX` | Yes | Server | `api` | Route prefix `/api` |
| `TRUST_PROXY` | Yes | Server | `false` | `1` behind Render/Cloudflare proxy |
| `APP_ACCESS_MODE` | Yes | Server | `FULL` | **Must be `PARTNER_ONBOARDING`** |
| `APP_ACCESS_MODE_REQUIRED` | Yes | Server | `false` | **Must be `true`** |
| `EXPECTED_APP_ACCESS_MODE` | Yes | Server | — | **Must be `PARTNER_ONBOARDING`** |
| `PARTNER_PUBLIC_ONBOARDING_ENABLED` | Yes | Server | `false` | Keep `false` until explicit go-live authorization |
| `PARTNER_OPS_STAFF_SURFACE_ENABLED` | Yes | Server | `false` | `true` (enables `/api/ops/*` with mandatory staff MFA) |
| `PARTNER_SCAN_WORKER_ENABLED` | Yes | Server | `false` | `true` (enables `/api/ops/scan-worker/*` with worker auth) |
| `PARTNER_KYC_ENFORCEMENT_MODE` | Yes | Server | `ENFORCED` | **Must be `ENFORCED`** (`ENFORCED` vs `DEMO_ISOLATED`; fail closed) |
| `CORS_ORIGINS` | Yes | Server | — | `https://odibrick.com,https://ops.odibrick.com` |
| `PUBLIC_WEB_URL` | Yes | Server | — | `https://odibrick.com` |
| `PARTNER_CANONICAL_WEB_URL` | Yes | Server | — | `https://odibrick.com` (used in email links) |
| `PARTNER_SUPPORT_EMAIL` | Yes | Server | `partners@odibrick.com` | Official support address |
| `PARTNER_ALLOWED_CITIES` | Yes | Server | `Bengaluru,Bhubaneswar` | Allowed operating cities |
| `AUTO_RUN_MIGRATIONS` | Yes | Server | `false` | **Must remain `false`** in production |
| `DB_HOST`, `DB_PORT`, `DB_USER`, `DB_PASSWORD`, `DB_NAME` | Yes | Secret | — | Dedicated production MySQL 8.4 |
| `DB_SSL` | Yes | Server | `false` | **Must be `true`** |
| `DB_SSL_CA` / `DB_SSL_CA_CERT` | Yes | Secret | — | Verified CA bundle for TLS |
| `DB_CONNECTION_LIMIT` | Yes | Server | `10` | Tune to provider max connections (e.g. `5`–`10`) |
| `DB_CONNECT_TIMEOUT_MS` | Yes | Server | `10000` | Connection timeout |
| `STORAGE_DRIVER` | Yes | Server | `local` | **Must be `s3`** (Cloudflare R2) |
| `S3_ENDPOINT`, `S3_REGION`, `S3_BUCKET`, `S3_ACCESS_KEY`, `S3_SECRET_KEY` | Yes | Secret | — | Private production R2 bucket (`S3_REGION=auto`, `S3_FORCE_PATH_STYLE=true`) |
| `SIGNED_URL_TTL` | Yes | Server | `300` | Short-lived signed URL TTL (seconds) |
| `JWT_ACCESS_SECRET` | Yes | Secret | — | >= 32 random bytes (rotate after DR cutover) |
| `JWT_ACCESS_TTL` | Yes | Server | `15m` | Short access token lifetime |
| `JWT_REFRESH_SECRET` | Yes | Secret | — | Independent >= 32 random bytes (rotate after DR cutover) |
| `JWT_REFRESH_TTL_DAYS` | Yes | Server | `7` | Refresh session lifetime |
| `PASSWORD_PEPPER` | Yes | Secret | — | Independent secret (**PRESERVE** across DR) |
| `FIELD_ENCRYPTION_KEY` | Yes | Secret | — | 64-hex (32B) AES-256 key (**PRESERVE** across DR) |
| `KYC_ENCRYPTION_KEY` / `KYC_ENCRYPTION_KEY_VERSION` | Yes | Secret | `1` | 64-hex (32B) AES-256 key (**PRESERVE** across DR) |
| `KYC_HMAC_KEY` / `KYC_HMAC_KEY_VERSION` | Yes | Secret | `1` | 64-hex (32B) blind-index key (**PRESERVE** across DR) |
| `STAFF_MFA_ENCRYPTION_KEY` | Yes | Secret | — | 64-hex (32B) TOTP secret encryption key (**PRESERVE** across DR) |
| `STAFF_MFA_CHALLENGE_TTL_SECONDS` | Yes | Server | `300` | Restricted MFA challenge expiry |
| `OTP_HMAC_KEY` | Yes | Secret | — | Independent 64-hex (32B) key for Email OTP HMAC |
| `OTP_SANDBOX_ENABLED` | Yes | Server | `false` | **Must be `false`** in production |
| `NOTIFICATION_EMAIL_PROVIDER` | Yes | Server | `mock` | **Must be `brevo`** in production |
| `BREVO_API_KEY` | Yes | Secret | — | Brevo transactional API key |
| `BREVO_API_BASE_URL` | Yes | Server | `https://api.brevo.com/v3` | Official Brevo v3 endpoint |
| `BREVO_SENDER_EMAIL` | Yes | Server | `partners@odibrick.com` | Verified Brevo sender |
| `BREVO_SENDER_NAME` | Yes | Server | `Odibrick Partner Onboarding` | Display sender name |
| `BREVO_TIMEOUT_MS` / `BREVO_MAX_RETRIES` | Yes | Server | `8000` / `2` | Bounded request timeout & retry cap |
| `TRANSACTIONAL_EMAIL_DAILY_BUDGET` | Yes | Server | `250` | Conservative cap below Brevo Free 300/day |
| `TRANSACTIONAL_EMAIL_ESSENTIAL_RESERVE` | Yes | Server | `60` | Reserved for activations/corrections/decisions |
| `EMAIL_OTP_DAILY_BUDGET` | Yes | Server | `190` | Non-essential OTP/ack daily ceiling (`250 - 60`) |
| `MOBILE_VERIFICATION_PROVIDER` | Yes | Server | `firebase` | Owned by Phase 9E Firebase integration |
| `FIREBASE_PROJECT_ID`, `FIREBASE_CLIENT_EMAIL`, `FIREBASE_PRIVATE_KEY` | Phase 9E | Secret | — | Production Firebase Admin SDK credentials |
| `FIREBASE_AUTH_EMULATOR_HOST` | Local only | Server | — | **Must be UNSET in production** (rejected by prod guard) |
| `PARTNER_ACTIVATION_TOKEN_TTL_HOURS` | Yes | Server | `48` | Single-use activation invite expiry |
| `PARTNER_MAX_DAILY_APPLICATIONS` | Yes | Server | `200` | Global daily anti-abuse cap |
| `PARTNER_SCAN_MAX_PENDING_JOBS` | Yes | Server | `100` | Global pending scan queue cap |
| `PARTNER_SCAN_WORKER_LEASE_SECONDS` | Yes | Server | `120` | Scan job lease timeout |
| `KYC_DOCUMENT_RETENTION_DAYS` | Provisional | Server | `90` | Pending legal/management approval |
| `ALLOW_INITIAL_SUPER_ADMIN_BOOTSTRAP` | Yes | Server | `false` | **Must remain `false`** after initial bootstrap |

---

## 4. Private Outbound-Only Scan Worker (`tools/kyc-scan-worker/worker.mjs`)

| Variable | Required | Visibility | Default | Notes |
|---|---|---|---|---|
| `ODIBRICK_API_BASE_URL` | Yes | Server | — | `https://<partner-api>.onrender.com/api` |
| `ODIBRICK_WORKER_ID` | Yes | Server | — | Unique worker identifier registered in `partner_scan_workers` |
| `ODIBRICK_WORKER_KEY` | Yes | Secret | — | Revocable high-entropy worker secret (stored outside Git) |
| `CLAMAV_HOST` | Yes | Server | `127.0.0.1` | Loopback-only ClamAV daemon |
| `CLAMAV_PORT` | Yes | Server | `3310` | Never exposed to public network |
| `CLAMAV_TIMEOUT_MS` | Yes | Server | `30000` | Per-file scan timeout |

---

## 5. Encrypted Backup Toolkit (`tools/backup/.env.example`)

| Variable | Required | Visibility | Default | Notes |
|---|---|---|---|---|
| `ODIBRICK_BACKUP_ENV` | Yes | Server | — | `production` / `staging` |
| `ODIBRICK_BACKUP_ROOT` | Yes | Server | — | Encrypted backup destination directory |
| `ODIBRICK_BACKUP_KEY_FILE` | Yes | Secret | — | Path to 64-hex master key outside backup directory & Git (`chmod 0600` / owner ACL) |
| `DB_HOST`, `DB_PORT`, `DB_USER`, `DB_PASSWORD`, `DB_NAME` | Yes | Secret | — | Least-privilege read-only backup user |
| `S3_ENDPOINT`, `S3_REGION`, `S3_BUCKET`, `S3_ACCESS_KEY`, `S3_SECRET_KEY` | Yes | Secret | — | Read-only R2 backup credentials |
| `ODIBRICK_BACKUP_MIN_FREE_MB` | Yes | Server | `2048` | Pre-flight disk check |
| `ODIBRICK_BACKUP_RETAIN_DAYS` / `RETAIN_WEEKLY` | Provisional | Server | `30` / `4` | Pending legal retention approval |
