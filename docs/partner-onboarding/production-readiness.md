# Odibrick Phase 9 — Production Readiness, Provider Eligibility & Compliance Checklist

**Verification Date:** 2026-12-09
**Scope:** Independent platform hardening readiness prior to Phase 9E (Joint Firebase & Platform Integration).

---

## 1. Final Production Architecture

| Surface / Component | Host / Service | Mode / Role | Isolation Boundary |
|---|---|---|---|
| Public Partner Portal | `odibrick.com` (Netlify Site 1) | `APP_ACCESS_MODE=PARTNER_ONBOARDING` | Partner cookies (`odb_at`/`odb_rt`); Ops routes disabled |
| Internal Partner Ops | `ops.odibrick.com` (Netlify Site 2) | `APP_ACCESS_MODE=PARTNER_OPS` | Isolated staff cookies (`odb_ops_at`/`odb_ops_rt`), mandatory TOTP MFA, optional Cloudflare Access |
| Shared Partner API | Existing Partner Render service | `APP_ACCESS_MODE=PARTNER_ONBOARDING` + Ops & Worker flags | Server-enforced `PartnerPortalGuard` + `StaffMfaGuard` + `ScanWorkerGuard`; FULL marketplace routes return `403` |
| Production Database | Dedicated MySQL 8.4 (migrations `001`–`037`) | Authoritative relational store | TLS required; `AUTO_RUN_MIGRATIONS=false` |
| Private Object Storage | Dedicated Cloudflare R2 bucket | KYC docs & property media | Private bucket, zero public URLs, audited backend streaming |
| Transactional Email | Brevo v3 REST API | `partners@odibrick.com` | Conservative 250/day cap + 60 essential reserve (190 OTP/standard) |
| Mobile OTP | Firebase Phone Auth (Phase 9E) | Owned by senior developer | `MobileVerificationProvider` contract preserved |
| Antivirus Scanner | Company-controlled host (`tools/kyc-scan-worker/`) | Outbound-only HTTPS + local ClamAV | Zero inbound ports; scheduled batch / on-demand on Render Free |
| Encrypted Backups | Company-controlled host (`tools/backup/`) | Daily 02:00 AM IST AES-256-GCM | Single-snapshot stream-derived inventory + HMAC manifests |

*Existing FULL marketplace deployment, `api.odibrick.com`, and `admin.odibrick.com` DNS records remain completely untouched.*

---

## 2. Verified Provider Eligibility & Cost Assessment (Verified 2026-12-09)

> **Important:** Free allowances are **NOT guaranteed hard spending caps** on metered services (such as Cloudflare R2). Distinguish recurring subscription costs from metered overages.

| Provider | Commercial Use | Free Allowance / Limits | Behavior at Limit | Production Verdict |
|---|---|---|---|---|
| **Netlify Free** (`netlify.com/pricing`, docs.netlify.com) | **Permitted** for commercial sites (no managed-hosting resale) | **300 credits/month account-wide** (20 credits/GB bandwidth, 15/prod deploy, 2/10k requests, 10/GB-hr compute) | **Hard pause** of ALL sites on the account until next cycle or upgrade ($9–$20/mo) | **CONDITIONAL GO** for low-volume initial pilot (both `odibrick.com` & `ops.odibrick.com` share 300 credits; monitor 50%/75% alerts and upgrade before traffic growth) |
| **Render Free** (`render.com/docs/free`) | Personal/MVP/testing; Render explicitly states **Free instances are not meant for production workloads** | 750 hrs/mo, 512 MB RAM, 0.1 CPU, ephemeral disk, **15-min inactivity spin-down (~60s cold start)** | Suspended for remainder of month at 750 hrs; cold starts break live OTP/KYC UX | **NO-GO for high-availability commercial KYC production** (upgrade API to Render Starter **$7/mo** before public launch; Free acceptable only for non-SLA staging/pilot) |
| **Enzonic Free MySQL** (`enzonic.com/terms`) | Commercial/reseller permitted on paid plans; free containers hibernate/lack enterprise SLA | Free slots limited; Enzonic advises manual off-server `mysqldump` backups; US-governed LLC | Hibernation / no enterprise PITR SLA | **NO-GO for scaled sensitive KYC production without confirmed SLA/DPA** (acceptable only for transitional staging/pilot backed by daily `tools/backup/` encrypted off-host dumps; migrate to managed MySQL with SLA/PITR before scale) |
| **Cloudflare R2** (`developers.cloudflare.com/r2/pricing`) | **Permitted** | 10 GB-mo storage, 1M Class A, 10M Class B, $0 egress | **Metered pay-as-you-go** ($0.015/GB-mo, adjusting to $0.0185/GB-mo in 2027) — NOT a hard cap | **GO** (100 partners ≈ 4.5 GiB fits Free Tier; 500+ partners incur modest metered overage ~$0.19–$0.53/mo) |
| **Brevo Free** (`brevo.com/pricing`) | **Permitted** | **300 emails/day** hard cap, $0/mo, includes "Sent with Brevo" footer | Rejects sends past 300/day until daily reset | **GO** for initial launch with Odibrick 250/day cap + 60 essential reserve (190 OTP/standard) |
| **Cloudflare Zero Trust Access Free** (`cloudflare.com/plans/zero-trust-services`) | **Permitted** for commercial production | **Up to 50 users free forever**, unlimited devices, 24h log retention | Hard block at user 51 (no surprise billing) | **GO (Recommended)** optional zero-cost extra perimeter in front of `ops.odibrick.com` |

*Scanner Worker Cadence on Render Free:* Do **NOT** run a continuous 5-minute polling loop (prevents 15-minute spin-down and violates inactivity intent). Run `worker.mjs --once` via scheduled batch (e.g., every 60 minutes during business hours) or on-demand trigger until Render is upgraded to a paid instance.

---

## 3. Brevo Operator Readiness Checklist (No Live Changes Made Yet)

1. Confirm `partners@odibrick.com` exists as a monitored mailbox in Zoho Mail.
2. Create/reuse official Brevo account; authenticate `odibrick.com` via Brevo DKIM/DMARC wizard.
3. **Preserve existing Zoho MX, SPF, and DMARC records** — do NOT create duplicate SPF records or weaken DMARC.
4. Verify `partners@odibrick.com` as an authorized sender.
5. Generate scoped transactional API key; store only in Render encrypted env (`BREVO_API_KEY`).
6. Keep `TRANSACTIONAL_EMAIL_DAILY_BUDGET=250`, `TRANSACTIONAL_EMAIL_ESSENTIAL_RESERVE=60`, `EMAIL_OTP_DAILY_BUDGET=190`.
7. Execute one controlled test send (OTP + activation invite) to a synthetic internal mailbox before enabling public registration.

---

## 4. Office Scanner & Backup Host Readiness Checklist (Windows 11 / Linux)

- **Minimum Hardware:** 4-core CPU, 8 GB RAM (ClamAV daemon consumes ~1.2–1.6 GB RAM), 100 GB SSD.
- **Host Security:** BitLocker (Windows 11) or LUKS (Linux) full-disk encryption; automatic OS security updates; dedicated non-admin service account; zero inbound firewall ports.
- **Shared-Host Assessment:** The ClamAV scan worker and encrypted backup toolkit **MAY share one dedicated company-controlled host** only if: (a) they run under separate least-privilege OS accounts/directories, (b) backup master key (`0600`/owner ACL) is unreadable by the scan-worker account, (c) temporary scan buffers remain in-memory only, and (d) disk-space monitoring and offline encrypted backup replication (e.g., encrypted external drive / secondary offline vault) are active.
- **Availability Caveat:** Do NOT assume an employee's personal workstation is continuously available; missed backup/scan windows must trigger operator alerts and recover cleanly on restart (`--once` + stale-lock recovery).

---

## 5. Privacy, Legal & Consent Readiness Checklist (DRAFT — PENDING LEGAL & MANAGEMENT APPROVAL)

> **DISCLAIMER:** Legal compliance has **NOT** been established. All policy text and retention defaults (`30` days backup, `90` days KYC docs) are provisional placeholders pending formal Indian legal counsel and management approval. Production **MUST** reject synthetic development consent versions (e.g., `synthetic-dev-v1`).

- [ ] **Applicant Privacy Notice** approved for Indian DPDP Act 2023 compliance (clear purpose limitation, lawful basis, data principal rights).
- [ ] **Field Necessity Audit** signed off for every KYC field; confirm **no unnecessary Aadhaar collection** or unrestricted ID collection.
- [ ] **Explicit Consent Text & Version Hash** finalized for mobile OTP (Firebase), email OTP (Brevo), and KYC verification; register production `consentVersion`.
- [ ] **Third-Party Sub-Processor Disclosures** covering Cloudflare R2, Brevo, Firebase Authentication, Netlify, Render, and MySQL host (including cross-border data transfer disclosures).
- [ ] **Data Retention & Deletion Policy** approved for active KYC docs, rejected/withdrawn applications, and encrypted historical backups (including `postBackupDeletedApplicantIds` re-application on DR restore).
- [ ] **Grievance Officer & Incident Response** contact details published and staffed.
- [ ] **RERA / Real-Estate Verification Scope** confirmed for Bengaluru (Karnataka RERA) and Bhubaneswar (Odisha RERA).
