# Odibrick Partner Onboarding - ClamAV Antivirus Integration & Zero-Subscription Production Assessment

> [!IMPORTANT]
> **Security Policy:** Every KYC document uploaded by prospective Agents and Builders MUST pass a confirmed positive antivirus scan (`CLEAN`) bound to its immutable SHA-256 content hash before KYC reviewers may download or approve it. Any scanner outage, timeout, or inconclusive response **fails closed to `QUARANTINED`**.

---

## 1. Local Docker Verification Setup

```bash
docker run -d --rm \
  --name odibrick-clamav \
  --memory=2g --cpus=1.5 \
  -p 127.0.0.1:3310:3310 \
  clamav/clamav:stable
```

- **Verified Image:** `clamav/clamav:stable` (`sha256:cc5dfc094ba3afcec914ce00a860e9263d24ac6625131fc69c943cdd2bae5f56`)
- **Verified Engine / Signature DB:** `ClamAV 1.5.5` (`daily.cld` 82.3 MB + `main.cvd` 84.9 MB + `bytecode.cvd` 275 KB = **168 MB** on disk, initialized & refreshed via `freshclam`).
- **Network Isolation:** Bind strictly to `127.0.0.1:3310` or a private Docker internal network. **NEVER expose TCP port 3310 to the public internet.**
- **Health Check:** `zPING\0` -> `PONG`, `zVERSION\0` -> `ClamAV 1.5.5/...`.

---

## 2. Measured Resource Utilization (Actual Local Measurements)

| Metric | Measured Value (`clamav/clamav:stable`) |
| :--- | :--- |
| Idle RAM Footprint | **1.016 GiB** (`~1,040 MiB` with `main.cvd` + `daily.cld` loaded) |
| Idle CPU Usage | **0.01%** |
| Signature DB Disk Size | **168 MB** |
| Cold Startup + `freshclam` Init | ~15-25 seconds |
| Clean PDF Scan Latency | **9-13 ms** |
| Clean JPEG / PNG Scan Latency | **4-8 ms** |
| EICAR Detection Latency | **6-10 ms** (`Eicar-Test-Signature FOUND`) |

---

## 3. Zero-Subscription Production Architecture Assessment

| Option | Feasibility at \$0/month | Security & Operational Verdict |
| :--- | :--- | :--- |
| **A. ClamAV alongside existing Render API** | **INFEASIBLE (OOM)** | Render Free Web Service provides **512 MiB RAM**. ClamAV alone requires **≥1.02 GiB RAM** at idle - running side-by-side causes immediate OOM kills. |
| **B. Separate private cloud scanning service** | **INFEASIBLE at \$0/month** | Requires ≥2 GiB RAM private container (typically \$15-\$25/month on Render/Fly/AWS). Free-tier cloud containers lack ≥1.5 GiB RAM and private networking. |
| **C. Outbound-only isolated scanning worker on existing office workstation/server** | **FEASIBLE at \$0/month** *(with strict hardening)* | Runs `clamav/clamav:stable` + a least-privilege outbound-only worker on an existing company Linux/Windows Docker host (≥4 GiB RAM). **Zero inbound ports exposed**, outbound HTTPS-only polling of `partner_document_scan_jobs`, strong per-worker bearer/HMAC auth, short-lived signed download of pending objects, immediate temp-file wipe, and server-side SHA-256 + audit verification. |

### Production Launch Decision
- If an isolated company-controlled office/server host with ≥4 GiB RAM, full-disk encryption, UPS/uptime monitoring, and outbound-only worker credentials is available: **Option C** is the only viable zero-subscription architecture.
- If 24/7 cloud-managed availability is required without managing an office workstation: a **paid private 2 GiB scanning service (Option B)** is required - **do NOT weaken fail-closed quarantine** or expose ClamAV TCP 3310 publicly.

---

## 4. Required Backend Environment Variables

| Variable | Recommended Value | Purpose |
| :--- | :--- | :--- |
| `CLAMAV_HOST` | `127.0.0.1` *(or private internal host)* | Leave empty to fail closed (`FailClosedQuarantineScanner`) |
| `CLAMAV_PORT` | `3310` | Private `clamd` TCP port |
| `CLAMAV_TIMEOUT_MS` | `10000` | Scan timeout (ms); timeouts fail closed to `QUARANTINED` |

---

## 5. Quarantine Recovery & Operational Maintenance

1. **Quarantine Recovery**: When `clamd` is temporarily unavailable, uploads remain safely `QUARANTINED` (never marked `CLEAN` and never downloadable). Once `clamd` passes `zPING\0 -> PONG`, authorized MFA-verified staff trigger `POST /api/ops/partner-applications/:id/documents/:docPublicId/rescan` from the Ops application detail UI (or run the durable `partner_document_scan_jobs` worker).
2. **Signature Freshness**: Ensure `freshclam` updates run at least every 4 hours and monitor `zVERSION\0` age.
3. **Retention (Provisional)**: Orphan unattached uploads expire automatically (`cleanupExpiredOrphanDocuments`), never deleting attached active application documents. Final retention durations for approved/rejected KYC dossiers remain **provisional** pending formal privacy & legal retention sign-off.

---

## 6. Production Launch Checklist

- [ ] ClamAV daemon running in private network / localhost only (port 3310 unreachable from public internet).
- [ ] `freshclam` automatic signature updates verified active (`daily.cld` < 24h old).
- [ ] Container memory limit set to ≥2 GiB.
- [ ] `zPING\0` health check and `EICAR` negative test verified on target scanning host.
- [ ] Authorized Ops rescan and sandboxed `attachment` download verified with MFA-authenticated staff account.
