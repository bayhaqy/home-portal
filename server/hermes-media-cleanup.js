'use strict';
// Automatic cleanup of Hermes-generated media so it does not pile up on the laptop server.
// Pure core (plan) + thin fs wrapper (scan/run). Only ever touches files INSIDE the allowlisted Hermes
// cache roots (hermes-media-roots.js, realpath-checked, symlinks never followed), with an allowed
// media extension, and never anything modified within the last 10 minutes.
const fs = require('fs');
const path = require('path');
const { TYPES: ALL_TYPES, DOWNLOAD_ONLY, allowedRoots } = require('./hermes-media-roots');
// Auto-cleanup only ever touches real media. Documents (docx/xlsx/zip/json ...) are served for download but never auto-deleted.
const TYPES = Object.fromEntries(Object.entries(ALL_TYPES).filter(([ext]) => !DOWNLOAD_ONLY.has(ext)));

const MB = 1024 * 1024;
const DAY = 86400_000;
const MIN_AGE_MS = 10 * 60 * 1000;

/**
 * Pure: which of `files` ({file,size,mtimeMs}) to delete. Order: older than retention first, then
 * (when maxMb > 0) oldest-first until the remaining total fits maxMb. Files younger than minAgeMs
 * are never selected (they still count towards the total).
 */
function planCleanup(files, { now, retentionDays, maxMb = 0, minAgeMs = MIN_AGE_MS }) {
  const eligible = files.filter((f) => now - f.mtimeMs >= minAgeMs).sort((a, b) => a.mtimeMs - b.mtimeMs);
  const cutoff = now - Math.max(0, retentionDays) * DAY;
  const picked = new Set();
  let total = files.reduce((s, f) => s + f.size, 0);
  for (const f of eligible) {
    if (f.mtimeMs < cutoff) { picked.add(f); total -= f.size; }
  }
  if (maxMb > 0) {
    const cap = maxMb * MB;
    for (const f of eligible) {
      if (total <= cap) break;
      if (!picked.has(f)) { picked.add(f); total -= f.size; }
    }
  }
  const del = eligible.filter((f) => picked.has(f));
  return { delete: del, bytes: del.reduce((s, f) => s + f.size, 0), remaining: total };
}

const inside = (real, roots) => {
  const n = (p) => (process.platform === 'win32' ? p.toLowerCase() : p);
  const r = n(real);
  return roots.some((root) => r.startsWith(n(root.endsWith(path.sep) ? root : root + path.sep)));
};

/** All media files under the allowlisted roots (symlinks/junctions skipped; paths re-verified). */
function scan(home, { maxFiles = 100000, browserHarness = true } = {}) {
  const roots = allowedRoots(home, { browserHarness });
  const out = [];
  const seenDirs = new Set();
  const walk = (dir) => {
    if (out.length >= maxFiles) return;
    let real;
    try { real = fs.realpathSync.native(dir); } catch (_) { return; }
    if (seenDirs.has(real) || (!roots.includes(real) && !inside(real + path.sep, roots))) return;
    seenDirs.add(real);
    let ents;
    try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return; }
    for (const e of ents) {
      const p = path.join(dir, e.name);
      if (e.isSymbolicLink()) continue;
      if (e.isDirectory()) { walk(p); continue; }
      if (!e.isFile() || !TYPES[path.extname(e.name).toLowerCase()]) continue;
      try {
        const st = fs.lstatSync(p);
        if (!st.isFile()) continue;
        out.push({ file: p, size: st.size, mtimeMs: st.mtimeMs });
      } catch (_) { /* vanished */ }
    }
  };
  for (const r of roots) walk(r);
  return { files: out, roots };
}

/**
 * Scan + plan (+ delete unless dryRun). -> {count, bytes, mb, deleted, freedMb, totalCount, totalMb}.
 * Never throws; each delete re-checks realpath containment and that the file is still old.
 */
function run(home, opts = {}) {
  const now = opts.now || Date.now();
  const retentionDays = Number.isFinite(opts.retentionDays) ? opts.retentionDays : 30;
  const maxMb = Number.isFinite(opts.maxMb) ? opts.maxMb : 0;
  let sc;
  try { sc = scan(home, { browserHarness: opts.browserHarness !== false }); } catch (_) { sc = { files: [], roots: [] }; }
  const totalBytes = sc.files.reduce((s, f) => s + f.size, 0);
  const plan = planCleanup(sc.files, { now, retentionDays, maxMb });
  const res = { totalCount: sc.files.length, totalMb: Math.round((totalBytes / MB) * 10) / 10, count: plan.delete.length, bytes: plan.bytes, mb: Math.round((plan.bytes / MB) * 10) / 10, deleted: 0, freedMb: 0 };
  if (opts.dryRun) return res;
  let freed = 0;
  for (const f of plan.delete) {
    try {
      const real = fs.realpathSync.native(f.file);
      if (!inside(real, sc.roots) || !TYPES[path.extname(real).toLowerCase()]) continue;
      const st = fs.lstatSync(real);
      if (!st.isFile() || now - st.mtimeMs < MIN_AGE_MS) continue;
      fs.unlinkSync(real);
      res.deleted++;
      freed += st.size;
    } catch (_) { /* gone or locked: skip */ }
  }
  res.freedMb = Math.round((freed / MB) * 10) / 10;
  return res;
}

/** Usage only (for the storage endpoint). */
function usage(home, opts = {}) {
  try {
    const { files } = scan(home, { browserHarness: opts.browserHarness !== false });
    return { count: files.length, mb: Math.round((files.reduce((s, f) => s + f.size, 0) / MB) * 10) / 10 };
  } catch (_) { return { count: 0, mb: 0 }; }
}

module.exports = { planCleanup, scan, run, usage, MIN_AGE_MS };
