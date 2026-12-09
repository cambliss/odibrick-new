# Odibrick Private Outbound-Only KYC Scan Worker Setup Guide

> [!IMPORTANT]
> **Trust Boundary Notice:** The outbound-only scanning worker authenticates to Odibrick using a unique, revocable credential and receives short-lived per-job leases to download only its assigned KYC document. Authentication verifies an authorized scanning host, **not** cryptographic proof of antivirus execution — compromising the worker host invalidates its scan assurance. Treat the workstation/server as a sensitive KYC processing endpoint and revoke compromised worker credentials immediately.

---

## 1. Minimum Host & OS Security Requirements (Windows 11 or Linux Server)

Do **not** deploy on an unmanaged or shared personal computer. The scanning host must satisfy:
- **Hardware:** ≥4 GiB free RAM (ClamAV requires ~1.02–1.5 GiB idle; 2 GiB Docker limit recommended), ≥10 GiB free SSD, reliable power/UPS.
- **Disk Encryption:** BitLocker (Windows 11 Pro/Enterprise) or LUKS full-disk encryption (Linux) enabled.
- **OS Hardening:** Dedicated non-admin service account, automatic OS security patches enabled, host firewall blocking **all inbound ports**, zero public port forwarding, and locked physical access.
- **Network:** Outbound HTTPS (`443`) to Odibrick API + `database.clamav.net` for `freshclam` only. **Never expose ClamAV TCP port `3310` beyond `127.0.0.1`.**

---

## 2. Private ClamAV Docker Setup

```bash
docker run -d \
  --name odibrick-clamav \
  --restart unless-stopped \
  --memory=2g --cpus=1.5 \
  -p 127.0.0.1:3310:3310 \
  clamav/clamav:stable
```

Verify daemon readiness and loaded signature freshness:
```bash
docker exec odibrick-clamav clamd --version
docker inspect --format '{{.State.Health.Status}}' odibrick-clamav
```

---

## 3. Worker Credential Provisioning & Revocation

1. Generate a 48-byte CSPRNG worker key on an authorized operator terminal (never commit to Git):
   ```bash
   node -e "const c=require('crypto'); const k=c.randomBytes(36).toString('base64url'); console.log('KEY:', k); console.log('SHA256:', c.createHash('sha256').update(k).digest('hex'));"
   ```
2. Insert the **SHA-256 hash only** into `partner_scan_workers` (`status = 'ACTIVE'`, unique `worker_id` e.g. `office-win11-01`).
3. Store `ODIBRICK_WORKER_ID` and `ODIBRICK_WORKER_KEY` in a restricted local environment file (Windows ACL / Linux `chmod 600`) outside Git.
4. **Immediate Revocation:** `UPDATE partner_scan_workers SET status='REVOKED', revoked_at=NOW() WHERE worker_id='office-win11-01';` — takes effect on the very next API call.

---

## 4. Running & Auto-Starting the Worker

### Environment Variables
| Variable | Value |
| :--- | :--- |
| `ODIBRICK_API_BASE_URL` | `https://api.odibrick.com/api` *(outbound HTTPS only)* |
| `ODIBRICK_WORKER_ID` | `office-win11-01` |
| `ODIBRICK_WORKER_KEY` | *(secret stored outside Git)* |
| `CLAMAV_HOST` | `127.0.0.1` |
| `CLAMAV_PORT` | `3310` |
| `POLL_INTERVAL_MS` | `10000` |

### Manual / Smoke Run
```bash
node tools/kyc-scan-worker/worker.mjs --once
```

### Continuous Service
- **Linux (`systemd`)**: Run under a dedicated `odibrick-scanner` user with `EnvironmentFile=/etc/odibrick/scan-worker.env` (`chmod 600`), `Restart=always`, `RestartSec=10`.
- **Windows 11**: Register a Scheduled Task (or NSSM Windows Service) running at system startup under a dedicated standard account with environment secrets loaded from a restricted ACL file.

---

## 5. Quarantine Recovery & Production Acceptance Checklist

- If the worker or ClamAV goes offline, uploaded documents remain safely `QUARANTINED` and active leases expire automatically after `PARTNER_SCAN_WORKER_LEASE_SECONDS` (120s) for automatic recovery on restart.
- [ ] Full-disk encryption & host firewall (zero inbound ports) verified.
- [ ] `clamav/clamav:stable` running on `127.0.0.1:3310` with fresh signatures (< 24h old).
- [ ] Worker credential stored hash-only in `partner_scan_workers` and secret stored outside Git.
- [ ] `PARTNER_SCAN_WORKER_ENABLED=true` set on Render API.
- [ ] Ops dashboard (`/ops/partner-applications`) shows **Scanner: ONLINE** with fresh heartbeat and engine version.
