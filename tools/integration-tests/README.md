# Odibrick Phase 9 — Reproducible Disposable Integration Tests

These integration scripts validate real MySQL 8.4 schema upgrades (`031 -> 037`), S3-compatible coordinated encrypted backups & guarded DR restore, and full Agent + Builder HTTP onboarding journeys against **disposable local containers only**.

> **Safety Guardrail:** Every script defaults strictly to `127.0.0.1`, refuses non-disposable restore targets, uses synthetic fixtures only, and never accesses staging/production databases, Cloudflare R2, Brevo, or live Firebase projects.

---

## 1. Prerequisites (Disposable Local Containers)

```bash
# 1. Disposable MySQL 8.4 (port 3318)
docker run -d --name odibrick-test-mysql84 -p 127.0.0.1:3318:3306 \
  -e MYSQL_ROOT_PASSWORD=rootpass -e MYSQL_DATABASE=odibrick_src mysql:8.4

# 2. Disposable S3-compatible server (port 19000)
docker run -d --name odibrick-test-s3 -p 127.0.0.1:19000:9090 \
  -e initialBuckets=odibrick-src-bucket,odibrick-dr-bucket adobe/s3mock:latest

# 3. Disposable ClamAV daemon (port 3310)
docker run -d --name odibrick-test-clamav -p 127.0.0.1:3310:3310 clamav/clamav:stable
# Wait ~45s for freshclam, then verify loaded signatures:
docker exec odibrick-test-clamav clamdscan --reload
docker exec odibrick-test-clamav clamdscan --version

# 4. Disposable Firebase Auth Emulator (port 9099)
# Create a temporary firebase.json with {"emulators":{"auth":{"host":"0.0.0.0","port":9099}}}
docker run -d --name odibrick-test-fb-emu -p 127.0.0.1:9099:9099 \
  -v "$(pwd)/tmp-fb-emu:/app" -w /app node:20-slim \
  npx --yes firebase-tools@13.31.2 emulators:start --only auth --project odibrick-e2e-local
```

---

## 2. Running the Suites

```bash
# Build API dist first
npm run build --workspace=@odibrick/api

# A. Phase 8 (031) -> Phase 9 (037) MySQL 8.4 migration upgrade & data preservation
node tools/integration-tests/verify-migration-upgrade-031-to-037.mjs

# B. S3-compatible coordinated encrypted backup, tampered-object, sentinel, & guarded DR restore
node tools/integration-tests/verify-s3-coordinated-backup-dr.mjs

# C. Full Agent & Builder HTTP acceptance (MySQL 8.4 + S3 + ClamAV + Firebase Emulator + Worker + DR)
node tools/integration-tests/verify-partner-onboarding-full-http.mjs
```

---

## 3. Cleanup

```bash
docker rm -f odibrick-test-mysql84 odibrick-test-s3 odibrick-test-clamav odibrick-test-fb-emu
```
