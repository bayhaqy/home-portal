import { DatabaseSync } from 'node:sqlite';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export type UserRole = 'admin' | 'operator' | 'viewer';

export interface UserRow {
  id: number;
  username: string;
  password_hash: string;
  role: UserRole;
  email: string | null;
  mfa_secret: string | null;
  mfa_enabled: number;
  disabled: number;
  created_at: string;
}

export interface PublicUserRow {
  id: number;
  username: string;
  role: UserRole;
  email: string | null;
  mfa_secret: string | null;
  mfa_enabled: number;
  disabled: number;
  created_at: string;
}

export interface SessionRow {
  /** DB key of the session: 'h:' + sha256(cookie token). Never the cookie value itself. */
  token: string;
  user_id: number;
  expires_at: string;
  created_at: string | null;
  last_seen: string | null;
  ip: string | null;
  user_agent: string | null;
  /** 1 = trusted device (no idle/12 h logout, 90 days sliding) */
  trusted: number | null;
}

/**
 * Session tokens are stored HASHED: the DB key is 'h:' + sha256hex(cookie).
 * A copy of home.db therefore never yields a usable session cookie. The 'h:'
 * prefix makes the migration idempotent and lets server/common.js (which
 * must stay compatible with an older build during a deploy) tell the two
 * formats apart. Keep in sync with sessionKey() in server/common.js.
 */
export function sessionKey(rawToken: string): string {
  return 'h:' + crypto.createHash('sha256').update(rawToken, 'utf8').digest('hex');
}

/** Cookie tokens are 32 random bytes as hex (generateSessionToken). */
export function isValidRawToken(raw: string): boolean {
  return /^[0-9a-f]{64}$/.test(raw);
}

/**
 * One-time (idempotent) migration: hash legacy plaintext tokens in place so
 * current logins keep working, and drop dormant pre-v2 rows that were never
 * seen since last_seen existed (they would otherwise bypass the idle timeout).
 */
function migrateSessionTokens(db: DatabaseSync): void {
  db.exec('DELETE FROM sessions WHERE last_seen IS NULL');
  const rows = db.prepare("SELECT token FROM sessions WHERE token NOT LIKE 'h:%'").all() as {
    token: string;
  }[];
  if (rows.length === 0) return;
  db.exec('BEGIN IMMEDIATE');
  try {
    const upd = db.prepare('UPDATE sessions SET token = ? WHERE token = ?');
    const del = db.prepare('DELETE FROM sessions WHERE token = ?');
    for (const r of rows) {
      if (isValidRawToken(r.token)) upd.run(sessionKey(r.token), r.token);
      else del.run(r.token); // malformed: cannot be a real login
    }
    db.exec('COMMIT');
  } catch (e) {
    try {
      db.exec('ROLLBACK');
    } catch {
      /* ignore */
    }
    throw e;
  }
}

/** Idle timeout: a session unused for this long is deleted. */
export const SESSION_IDLE_TIMEOUT_MS = 2 * 3600 * 1000;
/** A trusted device stays signed in until it has been unused this long (sliding), instead of 2 h idle / 12 h absolute. */
export const SESSION_TRUST_MS = 90 * 24 * 3600 * 1000;
export const MAX_TRUSTED_DEVICES = 5;

// Lazy singleton: the database is opened (and the tables created) only on
// first use, never at module import time. This matters because `next build`
// evaluates every route module in parallel workers during "Collecting page
// data" — opening the same SQLite file and running CREATE TABLE from several
// workers at once fails with "database is locked" (SQLite error 5).
let dbInstance: DatabaseSync | null = null;

function hasColumn(db: DatabaseSync, table: string, col: string): boolean {
  return (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).some(
    (c) => c.name === col,
  );
}

// Idempotent; tolerates the race where server.js adds the same column at boot.
function addColumn(db: DatabaseSync, table: string, col: string, ddl: string): void {
  if (hasColumn(db, table, col)) return;
  try {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${ddl}`);
  } catch {
    if (!hasColumn(db, table, col)) throw new Error(`migration failed: ${table}.${col}`);
  }
}

function getDb(): DatabaseSync {
  if (dbInstance) return dbInstance;
  const dataDir = path.join(process.cwd(), 'data');
  if (!fs.existsSync(dataDir)) fs.mkdirSync(dataDir, { recursive: true });
  const db = new DatabaseSync(path.join(dataDir, 'home.db'));
  // WAL mode lets the Next.js app and the custom server (server.js) read and
  // write the same file concurrently at runtime without locking each other out.
  db.exec('PRAGMA journal_mode=WAL;');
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
  CREATE TABLE IF NOT EXISTS applications (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    url TEXT NOT NULL,
    description TEXT,
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  );
`);
  // Idempotent migration: email on users (for Cloudflare Access mapping).
  const cols = db.prepare('PRAGMA table_info(users)').all() as { name: string }[];
  if (!cols.some((c) => c.name === 'email')) {
    db.exec('ALTER TABLE users ADD COLUMN email TEXT');
  }
  // Mirror of server/common.js migrations (kept idempotent so the Next side
  // never depends on boot order).
  db.exec(`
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
  addColumn(db, 'audit_log', 'category', "TEXT NOT NULL DEFAULT 'system'");
  addColumn(db, 'audit_log', 'severity', "TEXT NOT NULL DEFAULT 'info'");
  addColumn(db, 'audit_log', 'user_agent', 'TEXT');
  addColumn(db, 'audit_log', 'session_ref', 'TEXT');
  addColumn(db, 'sessions', 'created_at', 'TEXT');
  addColumn(db, 'sessions', 'last_seen', 'TEXT');
  addColumn(db, 'sessions', 'trusted', 'INTEGER NOT NULL DEFAULT 0');
  addColumn(db, 'sessions', 'ip', 'TEXT');
  addColumn(db, 'sessions', 'user_agent', 'TEXT');
  db.exec(`
  CREATE INDEX IF NOT EXISTS idx_audit_created ON audit_log(created_at);
  CREATE INDEX IF NOT EXISTS idx_audit_category ON audit_log(category);
  CREATE INDEX IF NOT EXISTS idx_audit_severity ON audit_log(severity, created_at);
  CREATE INDEX IF NOT EXISTS idx_audit_action ON audit_log(action, created_at);
  CREATE INDEX IF NOT EXISTS idx_audit_session_ref ON audit_log(session_ref);
  CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
  -- Brute-force protection (sliding window + escalating lock), survives restarts.
  CREATE TABLE IF NOT EXISTS login_failures (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    key TEXT NOT NULL,
    at_ms INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_login_failures_key ON login_failures(key, at_ms);
  CREATE TABLE IF NOT EXISTS login_locks (
    key TEXT PRIMARY KEY,
    until_ms INTEGER NOT NULL,
    level INTEGER NOT NULL DEFAULT 1,
    updated_ms INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS app_meta (
    key TEXT PRIMARY KEY,
    value TEXT
  );
  `);
  db.exec(`UPDATE audit_log SET category = CASE
      WHEN action LIKE 'auth.%' THEN 'auth'
      WHEN action LIKE 'users.%' THEN 'user'
      WHEN action LIKE 'applications.%' OR action LIKE 'app.%' OR action LIKE 'apps.%' THEN 'app'
      ELSE category END
    WHERE category = 'system'`);
  migrateSessionTokens(db);
  dbInstance = db;
  return db;
}

export { getDb };

export function getUserByUsername(username: string): UserRow | undefined {
  return getDb().prepare('SELECT * FROM users WHERE username = ?').get(username) as
    | UserRow
    | undefined;
}

export function getUserById(id: number): UserRow | undefined {
  return getDb().prepare('SELECT * FROM users WHERE id = ?').get(id) as UserRow | undefined;
}

export function createUser(username: string, passwordHash: string, role: UserRole): UserRow {
  const now = new Date().toISOString();
  const result = getDb()
    .prepare('INSERT INTO users (username, password_hash, role, created_at) VALUES (?, ?, ?, ?)')
    .run(username, passwordHash, role, now);
  return getUserById(Number(result.lastInsertRowid)) as UserRow;
}

export function getUserByEmail(email: string): UserRow | undefined {
  return getDb()
    .prepare('SELECT * FROM users WHERE lower(email) = lower(?)')
    .get(email) as UserRow | undefined;
}

export function setUserEmail(id: number, email: string | null): void {
  getDb().prepare('UPDATE users SET email = ? WHERE id = ?').run(email, id);
}

export function listUsers(): PublicUserRow[] {
  return getDb()
    .prepare(
      'SELECT id, username, role, email, mfa_secret, mfa_enabled, disabled, created_at FROM users ORDER BY id ASC',
    )
    .all() as unknown as PublicUserRow[];
}

export function updateUserRole(id: number, role: UserRole): void {
  getDb().prepare('UPDATE users SET role = ? WHERE id = ?').run(role, id);
}

export function setUserDisabled(id: number, disabled: boolean): void {
  getDb().prepare('UPDATE users SET disabled = ? WHERE id = ?').run(disabled ? 1 : 0, id);
}

export function setUserPassword(id: number, hash: string): void {
  getDb().prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hash, id);
}

export function setUserMfa(id: number, secret: string | null, enabled: boolean): void {
  getDb()
    .prepare('UPDATE users SET mfa_secret = ?, mfa_enabled = ? WHERE id = ?')
    .run(secret, enabled ? 1 : 0, id);
}

export function deleteUser(id: number): void {
  getDb().prepare('DELETE FROM sessions WHERE user_id = ?').run(id);
  getDb().prepare('DELETE FROM users WHERE id = ?').run(id);
}

/** Store a new session. `token` is the RAW cookie value; only its hash is stored. */
export function createSession(
  userId: number,
  token: string,
  expiresAt: string,
  meta: { ip?: string | null; userAgent?: string | null } = {},
): void {
  const now = new Date().toISOString();
  getDb()
    .prepare(
      'INSERT INTO sessions (token, user_id, expires_at, created_at, last_seen, ip, user_agent) VALUES (?, ?, ?, ?, ?, ?, ?)',
    )
    .run(
      sessionKey(token),
      userId,
      expiresAt,
      now,
      now,
      meta.ip ?? null,
      meta.userAgent ? meta.userAgent.slice(0, 400) : null,
    );
}

/** Look a session up by the RAW cookie token. The returned row.token is the DB key. */
export function getSession(rawToken: string): SessionRow | undefined {
  if (!isValidRawToken(rawToken)) return undefined;
  return getDb().prepare('SELECT * FROM sessions WHERE token = ?').get(sessionKey(rawToken)) as
    | SessionRow
    | undefined;
}

/** `token` = DB key (SessionRow.token / UserRow.sessionToken), not the cookie. */
export function touchSession(token: string, nowIso: string): void {
  // trusted sessions slide their expiry forward with use; normal ones keep the absolute 12 h limit
  const slide = new Date(new Date(nowIso).getTime() + SESSION_TRUST_MS).toISOString();
  getDb()
    .prepare('UPDATE sessions SET last_seen = ?, expires_at = CASE WHEN trusted = 1 THEN ? ELSE expires_at END WHERE token = ?')
    .run(nowIso, slide, token);
}

/** Mark/unmark a device as trusted (DB key). Trusting extends expiry; un-trusting returns to the normal 12 h window. */
export function setSessionTrusted(token: string, trusted: boolean): void {
  const now = Date.now();
  const exp = new Date(now + (trusted ? SESSION_TRUST_MS : 12 * 3600 * 1000)).toISOString();
  getDb().prepare('UPDATE sessions SET trusted = ?, expires_at = ?, last_seen = ? WHERE token = ?').run(trusted ? 1 : 0, exp, new Date(now).toISOString(), token);
}

export function countTrustedSessions(userId: number): number {
  const r = getDb().prepare('SELECT COUNT(*) AS n FROM sessions WHERE user_id = ? AND trusted = 1').get(userId) as { n: number } | undefined;
  return Number(r?.n ?? 0);
}

export function listSessionsForUser(userId: number): SessionRow[] {
  return getDb()
    .prepare('SELECT * FROM sessions WHERE user_id = ? ORDER BY COALESCE(last_seen, created_at) DESC')
    .all(userId) as unknown as SessionRow[];
}

/** Delete all sessions of a user, optionally keeping one (DB key). Returns number removed. */
export function deleteSessionsForUser(userId: number, exceptToken?: string): number {
  const r = exceptToken
    ? getDb().prepare('DELETE FROM sessions WHERE user_id = ? AND token != ?').run(userId, exceptToken)
    : getDb().prepare('DELETE FROM sessions WHERE user_id = ?').run(userId);
  return Number(r.changes);
}

/** `token` = DB key (SessionRow.token / UserRow.sessionToken), not the cookie. */
export function deleteSession(token: string): void {
  getDb().prepare('DELETE FROM sessions WHERE token = ?').run(token);
}

/** Remove absolutely-expired and idle-timed-out sessions. */
export function deleteExpiredSessions(): void {
  const now = Date.now();
  getDb()
    .prepare(
      'DELETE FROM sessions WHERE expires_at < ? OR last_seen IS NULL OR (trusted = 0 AND last_seen < ?) OR (trusted = 1 AND last_seen < ?)',
    )
    .run(new Date(now).toISOString(), new Date(now - SESSION_IDLE_TIMEOUT_MS).toISOString(), new Date(now - SESSION_TRUST_MS).toISOString());
}
