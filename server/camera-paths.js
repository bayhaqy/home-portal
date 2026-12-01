'use strict';
// Path safety, media sniffing and retention planning for the camera library. Pure helpers so they
// can be unit-tested without ffmpeg or a webcam.
const path = require('path');

/**
 * Join a RELATIVE library path onto base, refusing anything that could escape it (absolute paths,
 * drive letters, "..", backslashes, NUL, UNC). Returns the absolute path or null.
 */
function safeJoin(base, rel) {
  if (typeof rel !== 'string' || !rel || rel.length > 300) return null;
  if (/[\0\\:]/.test(rel) || rel.startsWith('/') || rel.split('/').some((p) => p === '..' || p === '')) return null;
  const root = path.resolve(base);
  const abs = path.resolve(root, rel);
  const sep = root.endsWith(path.sep) ? root : root + path.sep;
  const norm = (p) => (process.platform === 'win32' ? p.toLowerCase() : p);
  if (!norm(abs).startsWith(norm(sep))) return null;
  return abs;
}

/** Local calendar day, YYYY-MM-DD. */
function dayKey(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const SID_RE = /^[a-f0-9]{16,32}$/;

/** Detect an uploadable container from its first bytes: 'webm' | 'mp4' | null. */
function sniffMedia(buf) {
  if (!buf || buf.length < 12) return null;
  if (buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3) return 'webm';
  if (buf.toString('latin1', 4, 8) === 'ftyp') return 'mp4';
  return null;
}

/**
 * Retention plan. events: [{id, ts(ms), bytes}]. Returns ids to delete: everything older than
 * retentionDays, then the oldest remaining until the total fits maxBytes. `protect` ids are kept.
 */
function planPurge(events, { now = Date.now(), retentionDays = 14, maxBytes = 0, protect = [] } = {}) {
  const keep = new Set(protect);
  const del = [];
  const cutoff = now - retentionDays * 86400000;
  const rest = [];
  for (const e of events) {
    if (!keep.has(e.id) && e.ts < cutoff) del.push(e.id);
    else rest.push(e);
  }
  if (maxBytes > 0) {
    rest.sort((a, b) => a.ts - b.ts);
    let total = rest.reduce((s, e) => s + (e.bytes || 0), 0);
    for (const e of rest) {
      if (total <= maxBytes) break;
      if (keep.has(e.id)) continue;
      del.push(e.id);
      total -= e.bytes || 0;
    }
  }
  return del;
}

/**
 * Rolling-buffer prune. nums: segment numbers on disk. Keep the newest `keep` and anything >=
 * protectFrom (segments a running recording still needs). Returns numbers to delete.
 */
function planBufferPrune(nums, keep, protectFrom = Infinity) {
  const sorted = [...nums].sort((a, b) => a - b);
  const cut = Math.max(0, sorted.length - keep);
  return sorted.slice(0, cut).filter((n) => n < protectFrom);
}

module.exports = { safeJoin, dayKey, sniffMedia, planPurge, planBufferPrune, DAY_RE, SID_RE };
