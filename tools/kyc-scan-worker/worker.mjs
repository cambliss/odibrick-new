#!/usr/bin/env node
/**
  * Odibrick Private Outbound-Only KYC Antivirus Scanning Worker
  *
  * Runs on an isolated company Windows 11 workstation or Linux server alongside a
  * private localhost-only ClamAV daemon (`127.0.0.1:3310`). Zero inbound ports required.
  *
  * Environment variables (store securely outside Git):
  * ODIBRICK_API_BASE_URL e.g. https://api.odibrick.com/api
  * ODIBRICK_WORKER_ID Unique worker identifier (registered in partner_scan_workers)
  * ODIBRICK_WORKER_KEY Revocable secret key (>=24 chars)
  * CLAMAV_HOST Default: 127.0.0.1
  * CLAMAV_PORT Default: 3310
  * POLL_INTERVAL_MS Default: 10000
  *
  * Usage:
  * node tools/kyc-scan-worker/worker.mjs # continuous polling loop
  * node tools/kyc-scan-worker/worker.mjs --once # process one job and exit
  */
import net from 'node:net';
import crypto from 'node:crypto';

const API_BASE = (process.env.ODIBRICK_API_BASE_URL || '').trim().replace(/\/+$/, '');
const WORKER_ID = (process.env.ODIBRICK_WORKER_ID || '').trim();
const WORKER_KEY = (process.env.ODIBRICK_WORKER_KEY || '').trim();
const CLAMAV_HOST = (process.env.CLAMAV_HOST || '127.0.0.1').trim();
const CLAMAV_PORT = Number(process.env.CLAMAV_PORT || 3310);
const POLL_INTERVAL_MS = Math.max(10_000, Number(process.env.POLL_INTERVAL_MS || 30_000));
const MAX_IDLE_POLL_MS = Math.max(POLL_INTERVAL_MS, Number(process.env.MAX_IDLE_POLL_MS || 300_000));
const MAX_SIG_AGE_HOURS = 72;
const RELOAD_COOLDOWN_MS = 10 * 60_000; // Prevent hammering clamd with zRELOAD during FreshClam warmup
const ONCE = process.argv.includes('--once');
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

let lastReloadAtMs = 0;

if (!API_BASE || !WORKER_ID || WORKER_KEY.length < 24) {
  console.error('FATAL: ODIBRICK_API_BASE_URL, ODIBRICK_WORKER_ID, and ODIBRICK_WORKER_KEY (>=24 chars) are required.');
  process.exit(1);
}

try {
  const parsedUrl = new URL(API_BASE);
  const isLoopbackApi = LOOPBACK_HOSTS.has(parsedUrl.hostname.toLowerCase());
  if (parsedUrl.protocol !== 'https:' && !isLoopbackApi) {
    console.error('FATAL: ODIBRICK_API_BASE_URL must use HTTPS for non-loopback hosts.');
    process.exit(1);
  }
} catch {
  console.error('FATAL: ODIBRICK_API_BASE_URL is not a valid URL.');
  process.exit(1);
}

if (!LOOPBACK_HOSTS.has(CLAMAV_HOST.toLowerCase())) {
  console.error('FATAL: CLAMAV_HOST must be loopback (127.0.0.1 / localhost). Never expose ClamAV publicly.');
  process.exit(1);
}

export function parseClamVersion(raw, maxAgeHours = MAX_SIG_AGE_HOURS, nowMs = Date.now()) {
  const clean = String(raw ?? '').trim();
  const parts = clean.split('/');
  if (parts.length < 3 || !parts[0].toLowerCase().startsWith('clamav')) return null;
  const sigVer = Number(parts[1]);
  if (!Number.isFinite(sigVer) || sigVer <= 0) return null;
  const parsedDate = new Date(parts.slice(2).join('/').trim());
  if (Number.isNaN(parsedDate.getTime())) return null;
  const ageHours = (nowMs - parsedDate.getTime()) / 3_600_000;
  return {
    raw: clean.slice(0, 120),
    engineVersion: parts[0].trim(),
    signatureVersion: String(sigVer),
    ageHours,
    isFresh: ageHours >= -2 && ageHours <= maxAgeHours,
  };
}

function clamCommand(cmd, timeoutMs = 4000) {
  return new Promise((resolve, reject) => {
    const sock = net.createConnection({ host: CLAMAV_HOST, port: CLAMAV_PORT });
    sock.setTimeout(timeoutMs);
    const chunks = [];
    sock.on('connect', () => sock.write(Buffer.from(cmd, 'ascii')));
    sock.on('data', (d) => chunks.push(Buffer.from(d)));
    sock.on('end', () => {
      sock.destroy();
      resolve(Buffer.concat(chunks).toString('utf8').replace(/\0+$/, '').trim());
    });
    sock.on('timeout', () => { sock.destroy(); reject(new Error('ClamAV command timeout')); });
    sock.on('error', (err) => { sock.destroy(); reject(err); });
  });
}

function clamInstreamScan(buf, timeoutMs = 15_000) {
  return new Promise((resolve) => {
    let settled = false;
    const done = (out) => {
      if (!settled) {
        settled = true;
        sock.destroy();
        resolve(out);
      }
    };
    const sock = net.createConnection({ host: CLAMAV_HOST, port: CLAMAV_PORT });
    sock.setTimeout(timeoutMs);
    const chunks = [];
    sock.on('connect', () => {
      sock.write(Buffer.from('zINSTREAM\0', 'ascii'));
      const chunkSize = 32 * 1024;
      for (let off = 0; off < buf.length; off += chunkSize) {
        const slice = buf.subarray(off, Math.min(off + chunkSize, buf.length));
        const len = Buffer.alloc(4);
        len.writeUInt32BE(slice.length, 0);
        sock.write(len);
        sock.write(slice);
      }
      sock.write(Buffer.alloc(4, 0));
    });
    sock.on('data', (d) => chunks.push(Buffer.from(d)));
    sock.on('end', () => {
      const reply = Buffer.concat(chunks).toString('utf8').replace(/\0+$/, '').trim();
      if (/^stream:\s*OK$/i.test(reply)) {
        done({ status: 'CLEAN', detail: 'Verified CLEAN by private ClamAV worker.' });
      } else if (/FOUND$/i.test(reply)) {
        const m = reply.match(/^stream:\s*(.+?)\s+FOUND$/i);
        done({ status: 'INFECTED', detail: `Antivirus detected threat: ${m ? m[1].slice(0, 80) : 'Malware'}` });
      } else {
        done({ status: 'QUARANTINED', detail: 'Inconclusive ClamAV reply — fail-closed quarantine.' });
      }
    });
    sock.on('timeout', () => done({ status: 'QUARANTINED', detail: 'ClamAV scan timeout.' }));
    sock.on('error', () => done({ status: 'QUARANTINED', detail: 'ClamAV unavailable.' }));
  });
}

function workerHeaders(extra = {}) {
  return {
    'x-odibrick-worker-id': WORKER_ID,
    'x-odibrick-worker-key': WORKER_KEY,
    ...extra,
  };
}

async function sendHeartbeat(payload) {
  const hbRes = await fetch(`${API_BASE}/ops/scan-worker/heartbeat`, {
    method: 'POST',
    headers: workerHeaders({ 'content-type': 'application/json' }),
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(10_000),
  });
  if (!hbRes.ok) throw new Error(`Heartbeat failed: HTTP ${hbRes.status}`);
}

async function processOnce() {
  // 1. Verify local private ClamAV readiness & signature freshness BEFORE claiming any jobs
  let engineVersion = '';
  let parsedSig = null;
  let clamReachable = false;

  try {
    const pong = await clamCommand('zPING\0');
    if (pong === 'PONG') {
      clamReachable = true;
      engineVersion = await clamCommand('zVERSION\0');
      parsedSig = parseClamVersion(engineVersion, MAX_SIG_AGE_HOURS);

      // Rate-limited reload when signatures are stale (>48h) or unreadable (e.g. after weekend downtime)
      if (!parsedSig || parsedSig.ageHours > 48) {
        if (Date.now() - lastReloadAtMs >= RELOAD_COOLDOWN_MS) {
          lastReloadAtMs = Date.now();
          await clamCommand('zRELOAD\0').catch(() => {});
          await new Promise((r) => setTimeout(r, 2000));
          engineVersion = await clamCommand('zVERSION\0').catch(() => engineVersion);
          parsedSig = parseClamVersion(engineVersion, MAX_SIG_AGE_HOURS);
        }
      }
    }
  } catch {
    clamReachable = false;
  }

  const scannerReady = Boolean(clamReachable && parsedSig && parsedSig.isFresh);

  // 2. Always report accurate worker + scanner readiness telemetry to API
  await sendHeartbeat({
    scannerReady,
    engineVersion: clamReachable ? engineVersion : 'CLAMAV_UNAVAILABLE',
    signatureVersion: parsedSig ? parsedSig.signatureVersion : '',
  });

  // Never claim jobs while ClamAV is unavailable or signatures are stale/unknown (prevents burning retries)
  if (!scannerReady) {
    console.warn(
      `[worker:${WORKER_ID}] Scanner not ready (reachable=${clamReachable}, fresh=${Boolean(parsedSig?.isFresh)}); skipping job claim until FreshClam updates.`,
    );
    return false;
  }

  // 3. Claim 1 eligible job
  const claimRes = await fetch(`${API_BASE}/ops/scan-worker/jobs/claim`, {
    method: 'POST',
    headers: workerHeaders({ 'content-type': 'application/json' }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!claimRes.ok) throw new Error(`Job claim failed: HTTP ${claimRes.status}`);
  const { job } = await claimRes.json();
  if (!job) {
    console.log(`[worker:${WORKER_ID}] No pending scan jobs.`);
    return false;
  }

  // 4. Retrieve ONLY the exact document authorized for this lease
  const docRes = await fetch(`${API_BASE}/ops/scan-worker/jobs/${job.jobId}/document`, {
    method: 'GET',
    headers: workerHeaders({ 'x-odibrick-lease-token': job.leaseToken }),
    signal: AbortSignal.timeout(20_000),
  });
  if (!docRes.ok) throw new Error(`Document fetch failed for job #${job.jobId}: HTTP ${docRes.status}`);

  const buf = Buffer.from(await docRes.arrayBuffer());
  try {
    // 5. Verify expected SHA-256 checksum locally before scanning
    const actualSha = crypto.createHash('sha256').update(buf).digest('hex');
    if (actualSha !== job.expectedSha256) {
      throw new Error(`SHA-256 mismatch for job #${job.jobId}`);
    }

    // 6. Scan exact bytes against local private ClamAV daemon
    const scan = await clamInstreamScan(buf);

    // 7. Submit authenticated result bound to job, lease, and checksum
    const subRes = await fetch(`${API_BASE}/ops/scan-worker/jobs/${job.jobId}/result`, {
      method: 'POST',
      headers: workerHeaders({
        'content-type': 'application/json',
        'x-odibrick-lease-token': job.leaseToken,
      }),
      body: JSON.stringify({
        status: scan.status,
        sha256: actualSha,
        engineVersion,
        detail: scan.detail,
      }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!subRes.ok) throw new Error(`Result submission failed for job #${job.jobId}: HTTP ${subRes.status}`);
    console.log(`[worker:${WORKER_ID}] Completed job #${job.jobId} -> ${scan.status} (${engineVersion})`);
    return true;
  } finally {
    // 8. Wipe in-memory document bytes immediately (never persisted to disk)
    buf.fill(0);
  }
}

async function main() {
  if (ONCE) {
    await processOnce();
    return;
  }
  console.log(`[worker:${WORKER_ID}] Starting outbound-only KYC scan loop against ${API_BASE}`);
  let idleDelay = POLL_INTERVAL_MS;
  while (true) {
    try {
      const processed = await processOnce();
      if (processed) {
        idleDelay = POLL_INTERVAL_MS;
      } else {
        await new Promise((r) => setTimeout(r, idleDelay));
        idleDelay = Math.min(MAX_IDLE_POLL_MS, Math.round(idleDelay * 1.5));
      }
    } catch (err) {
      console.error(`[worker:${WORKER_ID}] Cycle error:`, err?.message || err);
      await new Promise((r) => setTimeout(r, idleDelay));
      idleDelay = Math.min(MAX_IDLE_POLL_MS, Math.round(idleDelay * 1.5));
    }
  }
}

main().catch((err) => {
  console.error('WORKER_FATAL:', err?.message || err);
  process.exit(1);
});
