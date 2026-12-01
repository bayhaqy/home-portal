import { getDb } from './db';

export type AuditCategory = 'auth' | 'user' | 'app' | 'terminal' | 'desktop' | 'security' | 'system' | 'hermes' | 'web' | 'vault';
export type AuditSeverity = 'info' | 'warning' | 'critical';

export const AUDIT_CATEGORIES: AuditCategory[] = [
  'auth', 'user', 'app', 'terminal', 'desktop', 'security', 'system', 'hermes', 'web', 'vault',
];
export const AUDIT_SEVERITIES: AuditSeverity[] = ['info', 'warning', 'critical'];

export interface AuditEntry {
  id: number;
  created_at: string;
  user_id: number | null;
  username: string | null;
  action: string;
  detail: string | null;
  ip: string | null;
  category: AuditCategory;
  severity: AuditSeverity;
  user_agent: string | null;
  session_ref: string | null;
}

// Owner's policy: every log row is kept 7 days, then deleted automatically
// (server/common.js pruneOld() runs hourly; this is a fallback).
export const RETENTION_DAYS = 7;

/**
 * Client IP behind Cloudflare Tunnel. server.js strips these proxy headers
 * unless the TCP peer is loopback (cloudflared), so they are trustworthy here.
 * CF-Connecting-IP is set by the Cloudflare edge; the LEFT entries of
 * X-Forwarded-For are visitor-controlled, so its right-most entry is used.
 */
export function clientIp(headers: { get(name: string): string | null }): string | null {
  const cf = headers.get('cf-connecting-ip');
  if (cf) return cf.trim().slice(0, 64);
  const fwd = headers.get('x-forwarded-for');
  if (fwd) {
    const parts = fwd.split(',').map((s) => s.trim()).filter(Boolean);
    return parts.length ? (parts[parts.length - 1] ?? '').slice(0, 64) : null;
  }
  return null;
}

/** ip + user agent of a request, ready to spread into logAudit({...}). */
export function auditCtx(req: { headers: { get(name: string): string | null } }): {
  ip: string | null;
  userAgent: string | null;
} {
  return { ip: clientIp(req.headers), userAgent: req.headers.get('user-agent') };
}

export function inferCategory(action: string): AuditCategory {
  const p = action.split('.')[0];
  switch (p) {
    case 'auth': return 'auth';
    case 'users': case 'user': return 'user';
    case 'apps': case 'applications': case 'app': return 'app';
    case 'terminal': return 'terminal';
    case 'desktop': return 'desktop';
    case 'hermes': return 'hermes';
    case 'web': return 'web';
    case 'vault': return 'vault';
    case 'security': return 'security';
    default: return 'system';
  }
}

export function inferSeverity(action: string): AuditSeverity {
  if (/(failed|denied|locked|blocked|forbidden|bad_origin|unauthenticated|disabled)/.test(action)) {
    return 'warning';
  }
  return 'info';
}

/**
 * Append an audit event. Never throws — auditing must never break the
 * request it records.
 */
export function logAudit(e: {
  userId?: number | null;
  username?: string | null;
  action: string;
  detail?: string;
  ip?: string | null;
  category?: AuditCategory;
  severity?: AuditSeverity;
  userAgent?: string | null;
  sessionRef?: string | null;
}): void {
  try {
    getDb()
      .prepare(
        `INSERT INTO audit_log (created_at, user_id, username, action, detail, ip, category, severity, user_agent, session_ref)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        new Date().toISOString(),
        e.userId ?? null,
        e.username ?? null,
        e.action,
        e.detail ? e.detail.slice(0, 2000) : null,
        e.ip ?? null,
        e.category ?? inferCategory(e.action),
        e.severity ?? inferSeverity(e.action),
        e.userAgent ? e.userAgent.slice(0, 400) : null,
        e.sessionRef ?? null,
      );
  } catch {
    // Audit is best-effort.
  }
}

export function listAudit(limit = 200): AuditEntry[] {
  try {
    return getDb()
      .prepare('SELECT * FROM audit_log ORDER BY id DESC LIMIT ?')
      .all(limit) as unknown as AuditEntry[];
  } catch {
    return [];
  }
}

// ---------------------------------------------------------------- queries

export interface AuditFilter {
  category?: string;
  severity?: string;
  user?: string;
  /** YYYY-MM-DD, interpreted in WIB (UTC+7) */
  from?: string;
  to?: string;
  q?: string;
  /** Tab "Keamanan": security category OR warning/critical severity. */
  securityOnly?: boolean;
}

export function filterFromParams(sp: URLSearchParams): AuditFilter {
  const get = (k: string) => sp.get(k) ?? undefined;
  return {
    category: get('category'),
    severity: get('severity'),
    user: get('user'),
    from: get('from'),
    to: get('to'),
    q: get('q'),
    securityOnly: sp.get('tab') === 'security',
  };
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function likeEscape(s: string): string {
  return s.replace(/[\\%_]/g, (m) => `\\${m}`);
}

function wibToIso(date: string, endOfDay: boolean): string | null {
  if (!DATE_RE.test(date)) return null;
  const d = new Date(`${date}T${endOfDay ? '23:59:59.999' : '00:00:00.000'}+07:00`);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

function buildWhere(f: AuditFilter): { sql: string; params: (string | number)[] } {
  const where: string[] = [];
  const params: (string | number)[] = [];
  if (f.category && (AUDIT_CATEGORIES as string[]).includes(f.category)) {
    where.push('category = ?');
    params.push(f.category);
  }
  if (f.severity && (AUDIT_SEVERITIES as string[]).includes(f.severity)) {
    where.push('severity = ?');
    params.push(f.severity);
  }
  if (f.securityOnly) where.push("(category = 'security' OR severity IN ('warning','critical'))");
  if (f.user?.trim()) {
    where.push("username LIKE ? ESCAPE '\\'");
    params.push(`%${likeEscape(f.user.trim().slice(0, 64))}%`);
  }
  const from = f.from ? wibToIso(f.from, false) : null;
  const to = f.to ? wibToIso(f.to, true) : null;
  if (from) { where.push('created_at >= ?'); params.push(from); }
  if (to) { where.push('created_at <= ?'); params.push(to); }
  if (f.q?.trim()) {
    const like = `%${likeEscape(f.q.trim().slice(0, 100))}%`;
    where.push("(action LIKE ? ESCAPE '\\' OR detail LIKE ? ESCAPE '\\' OR ip LIKE ? ESCAPE '\\')");
    params.push(like, like, like);
  }
  return { sql: where.length ? `WHERE ${where.join(' AND ')}` : '', params };
}

export function queryAudit(
  f: AuditFilter,
  limit: number,
  offset: number,
): { rows: AuditEntry[]; total: number } {
  try {
    const db = getDb();
    const w = buildWhere(f);
    const total = (db.prepare(`SELECT COUNT(*) AS n FROM audit_log ${w.sql}`).get(...w.params) as { n: number }).n;
    const rows = db
      .prepare(`SELECT * FROM audit_log ${w.sql} ORDER BY id DESC LIMIT ? OFFSET ?`)
      .all(...w.params, limit, offset) as unknown as AuditEntry[];
    return { rows, total };
  } catch {
    return { rows: [], total: 0 };
  }
}

export interface AuditSummary {
  failedLogins24h: number;
  lockouts24h: number;
  activeRemote: number;
  elevated7d: number;
  warnings7d: number;
}

export function auditSummary(): AuditSummary {
  const out: AuditSummary = { failedLogins24h: 0, lockouts24h: 0, activeRemote: 0, elevated7d: 0, warnings7d: 0 };
  try {
    const db = getDb();
    const now = Date.now();
    const d1 = new Date(now - 24 * 3600 * 1000).toISOString();
    const d7 = new Date(now - 7 * 24 * 3600 * 1000).toISOString();
    const n = (sql: string, ...p: string[]) => (db.prepare(sql).get(...p) as { n: number }).n;
    out.failedLogins24h = n("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'auth.login.failed' AND created_at >= ?", d1);
    out.lockouts24h = n("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'auth.login.locked' AND created_at >= ?", d1);
    out.activeRemote = n('SELECT COUNT(*) AS n FROM remote_sessions WHERE ended_at IS NULL');
    out.elevated7d = n("SELECT COUNT(*) AS n FROM remote_sessions WHERE kind = 'terminal' AND elevated = 1 AND started_at >= ?", d7);
    out.warnings7d = n("SELECT COUNT(*) AS n FROM audit_log WHERE severity IN ('warning','critical') AND created_at >= ?", d7);
  } catch {
    /* tables may not exist yet */
  }
  return out;
}

export interface RemoteSessionRow {
  id: string;
  kind: 'terminal' | 'desktop';
  user_id: number | null;
  username: string | null;
  ip: string | null;
  user_agent: string | null;
  shell: string | null;
  elevated: number;
  started_at: string;
  ended_at: string | null;
  end_reason: string | null;
  bytes_in: number;
  bytes_out: number;
}

export function listRemoteSessions(limit: number, offset: number): { rows: RemoteSessionRow[]; total: number } {
  try {
    const db = getDb();
    const total = (db.prepare('SELECT COUNT(*) AS n FROM remote_sessions').get() as { n: number }).n;
    const rows = db
      .prepare('SELECT * FROM remote_sessions ORDER BY started_at DESC LIMIT ? OFFSET ?')
      .all(limit, offset) as unknown as RemoteSessionRow[];
    return { rows, total };
  } catch {
    return { rows: [], total: 0 };
  }
}

export function getRemoteSession(id: string): RemoteSessionRow | null {
  try {
    return (getDb().prepare('SELECT * FROM remote_sessions WHERE id = ?').get(id) as unknown as RemoteSessionRow) ?? null;
  } catch {
    return null;
  }
}

export function sessionCommands(sessionRef: string, limit = 500): AuditEntry[] {
  try {
    return getDb()
      .prepare(
        "SELECT * FROM audit_log WHERE session_ref = ? AND action = 'terminal.command' ORDER BY id ASC LIMIT ?",
      )
      .all(sessionRef, limit) as unknown as AuditEntry[];
  } catch {
    return [];
  }
}

// -------------------------------------------------------------- retention

let lastPruneCheck = 0;

/** Prune audit_log + remote_sessions older than RETENTION_DAYS; at most once a day. */
export function maybePruneAudit(): void {
  const now = Date.now();
  if (now - lastPruneCheck < 3600_000) return;
  lastPruneCheck = now;
  try {
    const db = getDb();
    const row = db.prepare("SELECT value FROM app_meta WHERE key = 'audit_pruned_at'").get() as
      | { value: string }
      | undefined;
    if (row && now - Number(row.value) < 3600_000) return;
    const cutoff = new Date(now - RETENTION_DAYS * 24 * 3600_000).toISOString();
    const a = db.prepare('DELETE FROM audit_log WHERE created_at < ?').run(cutoff);
    const r = db
      .prepare('DELETE FROM remote_sessions WHERE started_at < ? AND ended_at IS NOT NULL')
      .run(cutoff);
    db.prepare(
      "INSERT INTO app_meta (key, value) VALUES ('audit_pruned_at', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    ).run(String(now));
    if (Number(a.changes) + Number(r.changes) > 0) {
      logAudit({
        action: 'system.audit.pruned',
        detail: `Retention ${RETENTION_DAYS} days: ${a.changes} logs, ${r.changes} remote sessions deleted`,
      });
    }
  } catch {
    /* best-effort */
  }
}
