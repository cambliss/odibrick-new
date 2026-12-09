#!/usr/bin/env node
/**
 * Odibrick Backup Retention & Audited Pruning Utility (Phase 9D.5)
 *
 * - Default 30-day retention is a PROVISIONAL synthetic test setting (not an approved legal policy).
 * - NEVER prunes valid backups if the latest backup attempt failed or is INCOMPLETE.
 * - ALWAYS preserves at least the last known valid COMPLETE backup set.
 * - Tracks incomplete backup sets separately.
 */
import fs from 'node:fs';
import path from 'node:path';

export function pruneBackups(backupRoot, { retainDays = 30, retainWeekly = 4, nowMs = Date.now() } = {}) {
  if (!fs.existsSync(backupRoot)) {
    return { skippedReason: null, preservedComplete: 0, pruned: [], incompleteSets: [] };
  }

  const dirs = fs
    .readdirSync(backupRoot, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => {
      const full = path.join(backupRoot, d.name);
      const manifestPath = path.join(full, 'manifest.json');
      let manifest = null;
      if (fs.existsSync(manifestPath)) {
        try { manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')); } catch {}
      }
      const mtimeMs = manifest?.completedAt ? new Date(manifest.completedAt).getTime() : fs.statSync(full).mtimeMs;
      return {
        name: d.name,
        full,
        complete: manifest?.completenessStatus === 'COMPLETE',
        mtimeMs,
      };
    })
    .sort((a, b) => b.mtimeMs - a.mtimeMs); // newest first

  const incompleteSets = dirs.filter((d) => !d.complete).map((d) => d.name);
  const completeSets = dirs.filter((d) => d.complete);

  // Guardrail 1: Never prune valid backups if the most recent backup attempt failed / is INCOMPLETE
  if (dirs.length > 0 && !dirs[0].complete) {
    return {
      skippedReason: `Latest backup set "${dirs[0].name}" is INCOMPLETE; refusing to prune valid historical backups.`,
      preservedComplete: completeSets.length,
      pruned: [],
      incompleteSets,
    };
  }

  const cutoffMs = nowMs - retainDays * 86_400_000;
  const keptWeeklyKeys = new Set();
  const pruned = [];

  for (let i = 0; i < completeSets.length; i++) {
    const item = completeSets[i];
    // Guardrail 2: Always preserve the newest valid COMPLETE backup
    if (i === 0) continue;
    if (item.mtimeMs >= cutoffMs) continue;

    // Preserve up to `retainWeekly` Sunday/weekly recovery points
    const dt = new Date(item.mtimeMs);
    const weekKey = `${dt.getUTCFullYear()}-W${Math.floor(dt.getUTCDate() / 7)}-${dt.getUTCMonth()}`;
    if (keptWeeklyKeys.size < retainWeekly && !keptWeeklyKeys.has(weekKey)) {
      keptWeeklyKeys.add(weekKey);
      continue;
    }

    fs.rmSync(item.full, { recursive: true, force: true });
    pruned.push(item.name);
  }

  return {
    skippedReason: null,
    preservedComplete: completeSets.length - pruned.length,
    pruned,
    incompleteSets,
  };
}
