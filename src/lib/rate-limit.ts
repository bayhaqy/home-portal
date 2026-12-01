import { getDb } from './db';

/**
 * Sliding-window failure counter with escalating lock, persisted in SQLite
 * (survives restarts). N failures within WINDOW lock the key for
 * BASE_LOCK * 2^(level-1) (capped at 24h). The level decays after 24h of quiet.
 */
const WINDOW_MS = 15 * 60 * 1000;
const BASE_LOCK_MS = 15 * 60 * 1000;
const MAX_LOCK_MS = 24 * 3600 * 1000;
const LEVEL_DECAY_MS = 24 * 3600 * 1000;

export interface LockState {
  locked: boolean;
  retryAfterSeconds: number;
}

export function normKey(kind: string, value: string): string {
  return `${kind}:${value.trim().toLowerCase().slice(0, 64)}`;
}

export function checkLock(key: string): LockState {
  try {
    const row = getDb().prepare('SELECT until_ms FROM login_locks WHERE key = ?').get(key) as
      | { until_ms: number }
      | undefined;
    const now = Date.now();
    if (row && row.until_ms > now) {
      return { locked: true, retryAfterSeconds: Math.max(1, Math.ceil((row.until_ms - now) / 1000)) };
    }
  } catch {
    /* fail open on DB trouble: never lock everyone out because of a bug */
  }
  return { locked: false, retryAfterSeconds: 0 };
}

/** Record a failure. Returns the lock state AFTER this failure (locked:true if it just tripped). */
export function recordFailure(key: string, limit: number): LockState & { justLocked: boolean } {
  try {
    const db = getDb();
    const now = Date.now();
    db.prepare('INSERT INTO login_failures (key, at_ms) VALUES (?, ?)').run(key, now);
    const c = db
      .prepare('SELECT COUNT(*) AS n FROM login_failures WHERE key = ? AND at_ms > ?')
      .get(key, now - WINDOW_MS) as { n: number };
    if (c.n >= limit) {
      const prev = db.prepare('SELECT level, updated_ms FROM login_locks WHERE key = ?').get(key) as
        | { level: number; updated_ms: number }
        | undefined;
      const level = prev && now - prev.updated_ms < LEVEL_DECAY_MS ? prev.level + 1 : 1;
      const dur = Math.min(MAX_LOCK_MS, BASE_LOCK_MS * 2 ** (level - 1));
      db.prepare(
        `INSERT INTO login_locks (key, until_ms, level, updated_ms) VALUES (?, ?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET until_ms = excluded.until_ms, level = excluded.level, updated_ms = excluded.updated_ms`,
      ).run(key, now + dur, level, now);
      db.prepare('DELETE FROM login_failures WHERE key = ?').run(key);
      return { locked: true, retryAfterSeconds: Math.ceil(dur / 1000), justLocked: true };
    }
  } catch {
    /* ignore */
  }
  return { locked: false, retryAfterSeconds: 0, justLocked: false };
}

export function clearFailures(key: string): void {
  try {
    getDb().prepare('DELETE FROM login_failures WHERE key = ?').run(key);
  } catch {
    /* ignore */
  }
}

/** Housekeeping: drop stale failure rows / expired locks. Cheap; call occasionally. */
export function pruneRateLimits(): void {
  try {
    const db = getDb();
    const now = Date.now();
    db.prepare('DELETE FROM login_failures WHERE at_ms < ?').run(now - WINDOW_MS);
    db.prepare('DELETE FROM login_locks WHERE until_ms < ? AND updated_ms < ?').run(now, now - LEVEL_DECAY_MS);
  } catch {
    /* ignore */
  }
}
