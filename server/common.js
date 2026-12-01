'use strict';
// Shared helpers for the custom WebSocket servers (terminal, desktop).
// CommonJS: loaded by server.js, NOT by Next.js. The Next.js side has its own
// TS equivalents in src/lib (db.ts, auth.ts, audit.ts) over the same SQLite file.

const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { DatabaseSync } = require('node:sqlite');

const ROOT = path.join(__dirname, '..');
const SESSION_COOKIE = 'home_session';

// Hosts allowed in the Origin header of WebSocket upgrades (blocks
// cross-site WebSocket hijacking with a victim's cookie).
/** Public origins from HOME_PUBLIC_ORIGIN (comma-separated, http/https only). Loopback is always allowed. */
function publicOrigins() {
  return String(process.env.HOME_PUBLIC_ORIGIN || '')
    .split(',')
    .map((s) => s.trim().replace(/\/+$/, '').toLowerCase())
    .filter((s) => /^https?:\/\/[a-z0-9.-]+(:\d+)?$/.test(s));
}
const LOCAL_PORT = Number(process.env.HOME_PORT) || 3101;
const ALLOWED_ORIGINS = new Set([...publicOrigins(), `http://127.0.0.1:${LOCAL_PORT}`, `http://localhost:${LOCAL_PORT}`]);

let db = null;

function hasColumn(d, table, col) {
  return d.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === col);
}

function addColumn(d, table, col, ddl) {
  if (!hasColumn(d, table, col)) d.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${ddl}`);
}

/** Open the shared DB and run idempotent migrations. Called once at boot. */
function openDb() {
  if (db) return db;
  const dataDir = path.join(ROOT, 'data');
  if (!fs.existsSync(dataDir)) fs.mkdirSync(dataDir, { recursive: true });
  db = new DatabaseSync(path.join(dataDir, 'home.db'));
  try { db.exec('PRAGMA journal_mode=WAL;'); } catch (_) { /* already set */ }
  db.exec('PRAGMA busy_timeout=5000;');
  db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT UNIQUE NOT NULL,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL CHECK(role IN ('admin','operator','viewer')),
    mfa_secret TEXT,
    mfa_enabled INTEGER NOT NULL DEFAULT 0,
    disabled INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS sessions (
    token TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL,
    expires_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS audit_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    created_at TEXT NOT NULL,
    user_id INTEGER,
    username TEXT,
    action TEXT NOT NULL,
    detail TEXT,
    ip TEXT
  );
  CREATE TABLE IF NOT EXISTS remote_sessions (
    id TEXT PRIMARY KEY,
    kind TEXT NOT NULL CHECK(kind IN ('terminal','desktop')),
    user_id INTEGER,
    username TEXT,
    ip TEXT,
    user_agent TEXT,
    shell TEXT,
    elevated INTEGER NOT NULL DEFAULT 0,
    started_at TEXT NOT NULL,
    ended_at TEXT,
    end_reason TEXT,
    bytes_in INTEGER NOT NULL DEFAULT 0,
    bytes_out INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX IF NOT EXISTS idx_remote_sessions_started ON remote_sessions(started_at);
  `);
  addColumn(db, 'users', 'email', 'TEXT');
  // audit_log v2
  addColumn(db, 'audit_log', 'category', "TEXT NOT NULL DEFAULT 'system'");
  addColumn(db, 'audit_log', 'severity', "TEXT NOT NULL DEFAULT 'info'");
  addColumn(db, 'audit_log', 'user_agent', 'TEXT');
  addColumn(db, 'audit_log', 'session_ref', 'TEXT');
  db.exec('CREATE INDEX IF NOT EXISTS idx_audit_created ON audit_log(created_at)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_audit_category ON audit_log(category)');
  // sessions v2 (device list, idle timeout)
  addColumn(db, 'sessions', 'created_at', 'TEXT');
  addColumn(db, 'sessions', 'last_seen', 'TEXT');
  addColumn(db, 'sessions', 'ip', 'TEXT');
  addColumn(db, 'sessions', 'user_agent', 'TEXT');
  // Backfill category for rows written before v2.
  db.exec(`UPDATE audit_log SET category = CASE
      WHEN action LIKE 'auth.%' THEN 'auth'
      WHEN action LIKE 'users.%' THEN 'user'
      WHEN action LIKE 'applications.%' OR action LIKE 'app.%' THEN 'app'
      ELSE category END
    WHERE category = 'system'`);
  return db;
}

function parseCookies(header) {
  const out = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    try {
      out[part.slice(0, idx).trim()] = decodeURIComponent(part.slice(idx + 1).trim());
    } catch (_) { /* malformed cookie */ }
  }
  return out;
}

// Must match src/lib/auth.ts (2h idle timeout, last_seen throttled to 1/min).
const IDLE_TIMEOUT_MS = 2 * 3600 * 1000;
const TRUST_MS = 90 * 24 * 3600 * 1000; // trusted device (see SESSION_TRUST_MS in src/lib/db.ts)
const TOUCH_INTERVAL_MS = 60 * 1000;

/**
 * Session tokens are stored hashed: DB key = 'h:' + sha256hex(cookie).
 * Must match sessionKey() in src/lib/db.ts. The bulk migration of legacy
 * plaintext rows runs on the Next side (src/lib/db.ts); this module only
 * falls back to a plaintext lookup so it keeps working with an older Next
 * build during a deploy. The fallback is restricted to 64-hex cookies, so a
 * stored 'h:...' value can never be replayed as a cookie.
 */
function sessionKey(raw) {
  return 'h:' + crypto.createHash('sha256').update(String(raw), 'utf8').digest('hex');
}
const RAW_TOKEN_RE = /^[0-9a-f]{64}$/;

/** Map a cookie value to the DB key of an existing session row, or null. */
function keyForCookie(raw) {
  if (typeof raw !== 'string' || !RAW_TOKEN_RE.test(raw)) return null;
  const d = openDb();
  const k = sessionKey(raw);
  if (d.prepare('SELECT 1 FROM sessions WHERE token = ?').get(k)) return k;
  if (d.prepare('SELECT 1 FROM sessions WHERE token = ?').get(raw)) return raw; // legacy row (old build)
  return null;
}

/**
 * Check a session row by DB key: expired / idle -> delete + null. Otherwise
 * refresh last_seen (throttled) so an active terminal/desktop WebSocket keeps
 * the web session alive just like page requests do.
 */
function checkAndTouch(key) {
  if (!key) return null;
  const d = openDb();
  const row = d.prepare('SELECT token, user_id, expires_at, last_seen, trusted FROM sessions WHERE token = ?').get(key);
  if (!row) return null;
  const now = Date.now();
  // No last_seen = dormant pre-v2 row: idle-expired (matches src/lib/auth.ts).
  const lastSeen = row.last_seen ? new Date(row.last_seen).getTime() : 0;
  const trusted = Number(row.trusted) === 1;
  if (!(new Date(row.expires_at).getTime() >= now) || !(now - lastSeen <= (trusted ? TRUST_MS : IDLE_TIMEOUT_MS))) {
    try { d.prepare('DELETE FROM sessions WHERE token = ?').run(key); } catch (_) { /* ignore */ }
    return null;
  }
  if (now - lastSeen > TOUCH_INTERVAL_MS) {
    try { d.prepare('UPDATE sessions SET last_seen = ?, expires_at = CASE WHEN trusted = 1 THEN ? ELSE expires_at END WHERE token = ?').run(new Date(now).toISOString(), new Date(now + TRUST_MS).toISOString(), key); } catch (_) { /* ignore */ }
  }
  return row;
}

function loadUser(id) {
  return openDb().prepare('SELECT id, username, role, mfa_enabled, disabled FROM users WHERE id = ?').get(id);
}

/**
 * Validate the session cookie on an HTTP upgrade request.
 * -> { user, reason }; user = {id, username, role, mfa_enabled, disabled, sessionToken}
 *    reason: null | 'no_session' | 'disabled' | 'mfa_required'
 * MFA is mandatory: an account without MFA never gets a WebSocket.
 * user.sessionToken is the DB key (hashed), never the cookie value.
 */
function resolveSessionUser(req) {
  const key = keyForCookie(parseCookies(req.headers.cookie)[SESSION_COOKIE]);
  const row = checkAndTouch(key);
  if (!row) return { user: null, reason: 'no_session' };
  const user = loadUser(row.user_id);
  if (!user || user.disabled) return { user: null, reason: 'disabled' };
  if (Number(user.mfa_enabled) !== 1) return { user: null, reason: 'mfa_required' };
  return { user: { ...user, sessionToken: key }, reason: null };
}

/** Back-compat wrapper: user or null. */
function getSessionUser(req) {
  return resolveSessionUser(req).user;
}

/**
 * Periodic re-check from WS modules (~60s). Also counts as activity.
 * Returns the CURRENT user row ({id, username, role, mfa_enabled, disabled})
 * or null if the session was revoked, expired, idled out, the user disabled
 * or MFA is no longer enabled. Callers re-check the role they require, so a
 * demotion takes effect on already-open sockets too.
 */
function sessionUser(key) {
  const row = checkAndTouch(key);
  if (!row) return null;
  const user = loadUser(row.user_id);
  if (!user || user.disabled || Number(user.mfa_enabled) !== 1) return null;
  return user;
}

/** Boolean form of sessionUser() (no role check). */
function sessionStillValid(key) {
  return !!sessionUser(key);
}

function isLoopback(addr) {
  return addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1';
}

/**
 * Client IP. Proxy headers are trusted only when the TCP peer is loopback
 * (cloudflared on this machine). CF-Connecting-IP is set by the Cloudflare
 * edge and cannot be forged by the visitor; the LEFT entries of
 * X-Forwarded-For can, so the right-most entry is the fallback.
 */
function clientIp(req) {
  const peer = req.socket && req.socket.remoteAddress ? req.socket.remoteAddress : null;
  if (!isLoopback(peer)) return peer;
  const cf = req.headers['cf-connecting-ip'];
  if (cf) return String(cf).trim().slice(0, 64);
  const fwd = req.headers['x-forwarded-for'];
  if (fwd) {
    const parts = String(fwd).split(',').map((s) => s.trim()).filter(Boolean);
    if (parts.length) return parts[parts.length - 1].slice(0, 64);
  }
  return peer;
}

// Per-user WebSocket upgrade rate limit (spawn storms / resource exhaustion).
const UPGRADE_WINDOW_MS = 60 * 1000;
const UPGRADE_MAX_PER_WINDOW = 60;
const upgradeHits = new Map(); // userId -> number[] (timestamps)

/** True if this user may open another WebSocket now (records the attempt). */
function upgradeAllowed(userId) {
  const now = Date.now();
  const arr = (upgradeHits.get(userId) || []).filter((t) => now - t < UPGRADE_WINDOW_MS);
  const ok = arr.length < UPGRADE_MAX_PER_WINDOW;
  if (ok) arr.push(now);
  upgradeHits.set(userId, arr);
  return ok;
}

function originAllowed(req) {
  const origin = req.headers.origin;
  if (!origin) return false;
  return ALLOWED_ORIGINS.has(String(origin).toLowerCase());
}

function rejectUpgrade(socket, code, text) {
  try {
    socket.write(`HTTP/1.1 ${code} ${text}\r\nConnection: close\r\n\r\n`);
  } catch (_) { /* ignore */ }
  socket.destroy();
}

/**
 * Append an audit event. Never throws.
 * category: auth | user | app | terminal | desktop | security | system
 * severity: info | warning | critical
 */
function audit(e) {
  try {
    openDb()
      .prepare(
        `INSERT INTO audit_log (created_at, user_id, username, action, detail, ip, category, severity, user_agent, session_ref)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        new Date().toISOString(),
        e.userId ?? null,
        e.username ?? null,
        e.action,
        e.detail ?? null,
        e.ip ?? null,
        e.category ?? 'system',
        e.severity ?? 'info',
        e.userAgent ?? null,
        e.sessionRef ?? null,
      );
  } catch (_) { /* best-effort */ }
}

/** Record the start of a terminal/desktop session. Returns nothing; id is caller-generated. */
function remoteSessionStart(s) {
  try {
    openDb()
      .prepare(
        `INSERT INTO remote_sessions (id, kind, user_id, username, ip, user_agent, shell, elevated, started_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(s.id, s.kind, s.userId ?? null, s.username ?? null, s.ip ?? null, s.userAgent ?? null,
        s.shell ?? null, s.elevated ? 1 : 0, new Date().toISOString());
  } catch (_) { /* best-effort */ }
}

function remoteSessionEnd(id, { reason, bytesIn, bytesOut } = {}) {
  try {
    openDb()
      .prepare(
        `UPDATE remote_sessions SET ended_at = ?, end_reason = ?, bytes_in = ?, bytes_out = ?
         WHERE id = ? AND ended_at IS NULL`,
      )
      .run(new Date().toISOString(), reason ?? null, bytesIn ?? 0, bytesOut ?? 0, id);
  } catch (_) { /* best-effort */ }
}

// Owner's policy: all logs are kept 7 days, then deleted automatically.
const RETENTION_DAYS = 7;

/** Delete log rows older than RETENTION_DAYS. Runs at boot and hourly (server.js). */
function pruneOld() {
  try {
    const d = openDb();
    const cutoff = new Date(Date.now() - RETENTION_DAYS * 24 * 3600 * 1000).toISOString();
    const a = d.prepare('DELETE FROM audit_log WHERE created_at < ?').run(cutoff);
    const r = d.prepare('DELETE FROM remote_sessions WHERE started_at < ? AND ended_at IS NOT NULL').run(cutoff);
    let f = { changes: 0 };
    try {
      // brute-force tracking tables (src/lib/rate-limit.ts), if present
      f = d.prepare('DELETE FROM login_failures WHERE at_ms < ?').run(Date.now() - RETENTION_DAYS * 24 * 3600 * 1000);
    } catch (_) { /* table not created yet */ }
    const total = Number(a.changes) + Number(r.changes) + Number(f.changes);
    if (total > 0) {
      audit({ action: 'system.audit.pruned', category: 'system',
        detail: `Retensi ${RETENTION_DAYS} hari: ${a.changes} log, ${r.changes} sesi remote, ${f.changes} catatan gagal-login dihapus` });
    }
    // Reclaim space occasionally without blocking (WAL checkpoint).
    try { d.exec('PRAGMA wal_checkpoint(PASSIVE);'); } catch (_) { /* ignore */ }
  } catch (_) { /* best-effort */ }
}

// --------------------------------------------------------- web access log
// Every page view / API call is recorded (category 'web') so the owner has a
// complete activity trail. Static assets, Next prefetches and health polls
// are skipped to keep the log readable.
const SKIP_PREFIXES = ['/_next/', '/favicon', '/icon', '/apple-icon', '/manifest', '/robots.txt'];
const SENSITIVE_QS = /^(token|code|secret|password|pass|key|otp|totp|jwt|auth|signature|sig)$/i;

function cleanPath(rawUrl) {
  try {
    const u = new URL(rawUrl || '/', 'http://localhost');
    const qs = [];
    for (const [k, v] of u.searchParams) {
      if (k === '_rsc') continue; // Next.js internal cache-buster
      qs.push(`${k}=${SENSITIVE_QS.test(k) ? '***' : v.slice(0, 80)}`);
    }
    const q = qs.length ? `?${qs.join('&')}` : '';
    return (u.pathname + q).slice(0, 300);
  } catch (_) {
    return String(rawUrl || '').slice(0, 300);
  }
}

/** Lightweight user lookup for logging only (no touch, no deletes). */
function peekUser(req) {
  try {
    const key = keyForCookie(parseCookies(req.headers.cookie)[SESSION_COOKIE]);
    if (!key) return null;
    const row = openDb().prepare(
      'SELECT u.id, u.username FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token = ?',
    ).get(key);
    return row ? { id: row.id, username: row.username } : null;
  } catch (_) { return null; }
}

/** Wrap a request/response pair; writes one audit row when the response finishes. */
function logWebRequest(req, res) {
  const rawPath = req.url || '/';
  if (SKIP_PREFIXES.some((p) => rawPath.startsWith(p))) return;
  if (req.headers['next-router-prefetch'] || req.headers['purpose'] === 'prefetch') return;
  if (req.method === 'HEAD' || req.method === 'OPTIONS') return;
  const started = Date.now();
  const user = peekUser(req); // before the handler (logout deletes the session)
  res.once('finish', () => {
    const status = res.statusCode;
    const ms = Date.now() - started;
    const path = cleanPath(rawPath);
    const isApi = path.startsWith('/api/');
    const isRsc = !!req.headers['rsc'];
    const kind = isApi ? 'api' : isRsc ? 'nav' : 'page';
    audit({
      userId: user ? user.id : null,
      username: user ? user.username : null,
      action: `web.${kind}`,
      detail: `${req.method} ${path} → ${status} (${ms} ms)`,
      ip: clientIp(req),
      category: 'web',
      severity: status >= 500 ? 'critical' : status === 401 || status === 403 || status === 429 ? 'warning' : 'info',
      userAgent: req.headers['user-agent'] || null,
    });
  });
}

/** Mark sessions left open by a crash/restart as ended. Called at boot. */
function closeOrphanSessions() {
  try {
    openDb()
      .prepare("UPDATE remote_sessions SET ended_at = ?, end_reason = 'server restart' WHERE ended_at IS NULL")
      .run(new Date().toISOString());
  } catch (_) { /* best-effort */ }
}

module.exports = {
  publicOrigins,
  ROOT,
  SESSION_COOKIE,
  openDb,
  parseCookies,
  getSessionUser,
  resolveSessionUser,
  sessionUser,
  sessionStillValid,
  sessionKey,
  clientIp,
  isLoopback,
  upgradeAllowed,
  originAllowed,
  rejectUpgrade,
  audit,
  remoteSessionStart,
  remoteSessionEnd,
  closeOrphanSessions,
  pruneOld,
  logWebRequest,
  RETENTION_DAYS,
};
