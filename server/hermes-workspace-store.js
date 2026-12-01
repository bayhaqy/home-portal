'use strict';
// SQLite layer of the Hermes Workspace: goals, goal_tasks, ideas, settings, applied-run ledger.
// Idempotent schema (CREATE TABLE IF NOT EXISTS) in data/home.db. Camera events are read through a
// feature-detected view of `camera_events` (owned by the camera package; may not exist yet).
const core = require('./hermes-workspace-core');

class ApiError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

function createStore(db) {
  db.exec(`
  CREATE TABLE IF NOT EXISTS hermes_workspace_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS goals (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    notes TEXT NOT NULL DEFAULT '',
    category TEXT NOT NULL DEFAULT 'Lainnya',
    status TEXT NOT NULL DEFAULT 'todo' CHECK(status IN ('todo','doing','done','dropped')),
    priority INTEGER NOT NULL DEFAULT 2,
    due TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    cat_state TEXT NOT NULL DEFAULT 'manual',
    cat_tries INTEGER NOT NULL DEFAULT 0,
    due_notified_on TEXT,
    source TEXT NOT NULL DEFAULT 'owner'
  );
  CREATE INDEX IF NOT EXISTS idx_goals_status ON goals(status, due);
  CREATE TABLE IF NOT EXISTS goal_tasks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    goal_id INTEGER NOT NULL,
    title TEXT NOT NULL,
    done INTEGER NOT NULL DEFAULT 0,
    position INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_goal_tasks_goal ON goal_tasks(goal_id);
  CREATE TABLE IF NOT EXISTS ideas (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    text TEXT NOT NULL,
    category TEXT NOT NULL DEFAULT 'Lainnya',
    tags TEXT NOT NULL DEFAULT '[]',
    created_at INTEGER NOT NULL,
    promoted_goal_id INTEGER,
    cat_state TEXT NOT NULL DEFAULT 'manual',
    cat_tries INTEGER NOT NULL DEFAULT 0,
    source TEXT NOT NULL DEFAULT 'owner'
  );
  CREATE INDEX IF NOT EXISTS idx_ideas_created ON ideas(created_at);
  CREATE TABLE IF NOT EXISTS hermes_workspace_applied (run_id TEXT PRIMARY KEY, at INTEGER NOT NULL);
  `);

  const q = {
    getSetting: db.prepare('SELECT value FROM hermes_workspace_settings WHERE key = ?'),
    putSetting: db.prepare('INSERT INTO hermes_workspace_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'),
    applied: db.prepare('SELECT 1 FROM hermes_workspace_applied WHERE run_id = ?'),
    markApplied: db.prepare('INSERT OR IGNORE INTO hermes_workspace_applied (run_id, at) VALUES (?, ?)'),
    pruneApplied: db.prepare('DELETE FROM hermes_workspace_applied WHERE at < ?'),
  };

  // ---- settings / state (JSON blobs)
  function readJson(key, fallback) {
    try { const r = q.getSetting.get(key); return r ? JSON.parse(r.value) : fallback; } catch (_) { return fallback; }
  }
  const writeJson = (key, v) => q.putSetting.run(key, JSON.stringify(v));
  const getSettings = () => Object.assign({}, core.DEFAULT_SETTINGS, readJson('settings', {}));
  function putSettings(patch) {
    let next;
    try { next = core.normalizeSettings(patch, getSettings()); } catch (e) { throw new ApiError(400, e.message); }
    writeJson('settings', next);
    return next;
  }
  const getState = () => Object.assign({ mainSessionId: null, utilSessionId: null, utilUses: 0, unread: 0, dayKey: '', dayCount: 0, lastWakeAt: 0, lastCheckAt: 0, lastCameraWakeAt: 0, lastCameraSeen: 0, lastWakeRunId: null, lastMediaCleanupAt: 0, lastMediaCleanupFreed: 0 }, readJson('state', {}));
  const patchState = (p) => { const s = Object.assign(getState(), p); writeJson('state', s); return s; };

  // ---- goals
  const goalSel = `SELECT g.*,
    (SELECT COUNT(*) FROM goal_tasks t WHERE t.goal_id = g.id) AS total,
    (SELECT COUNT(*) FROM goal_tasks t WHERE t.goal_id = g.id AND t.done = 1) AS done
    FROM goals g`;
  const withProgress = (g) => ({ ...g, progress: g.total ? Math.round((g.done / g.total) * 100) : g.status === 'done' ? 100 : 0 });

  function listGoals({ status, category, includeClosed = true } = {}) {
    const where = [];
    const args = [];
    if (status && core.GOAL_STATUS.includes(status)) { where.push('g.status = ?'); args.push(status); }
    else if (!includeClosed) where.push("g.status IN ('todo','doing')");
    if (category) { where.push('g.category = ?'); args.push(category); }
    const rows = db.prepare(`${goalSel} ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
      ORDER BY CASE g.status WHEN 'doing' THEN 0 WHEN 'todo' THEN 1 WHEN 'done' THEN 2 ELSE 3 END, (g.due IS NULL), g.due, g.priority DESC, g.id DESC LIMIT 500`).all(...args).map(withProgress);
    if (!rows.length) return rows;
    const ids = rows.map((r) => r.id);
    const tasks = db.prepare(`SELECT * FROM goal_tasks WHERE goal_id IN (${ids.map(() => '?').join(',')}) ORDER BY position, id`).all(...ids);
    const by = new Map();
    for (const t of tasks) { if (!by.has(t.goal_id)) by.set(t.goal_id, []); by.get(t.goal_id).push({ id: t.id, title: t.title, done: !!t.done }); }
    for (const r of rows) r.tasks = by.get(r.id) || [];
    return rows;
  }
  function getGoal(id) {
    const g = db.prepare(`${goalSel} WHERE g.id = ?`).get(id);
    if (!g) return null;
    const out = withProgress(g);
    out.tasks = db.prepare('SELECT id, title, done FROM goal_tasks WHERE goal_id = ? ORDER BY position, id').all(id).map((t) => ({ ...t, done: !!t.done }));
    return out;
  }

  function addGoal(o, { source = 'owner', now = Date.now() } = {}) {
    const title = core.cleanText(o.title, 120);
    if (!title) throw new ApiError(400, 'Judul goal wajib diisi');
    const due = o.due === undefined || o.due === null || o.due === '' ? null : core.validDue(o.due);
    if (due === undefined) throw new ApiError(400, 'Format tenggat tidak valid (YYYY-MM-DD)');
    const cat = core.normCategory(o.category);
    const pr = Number(o.priority);
    const r = db.prepare('INSERT INTO goals (title, notes, category, status, priority, due, created_at, updated_at, cat_state, source) VALUES (?,?,?,?,?,?,?,?,?,?)')
      .run(title, core.cleanText(o.notes, 600), cat || 'Lainnya', 'todo', pr >= 1 && pr <= 3 ? pr : 2, due, now, now, cat ? 'manual' : 'pending', source);
    return getGoal(Number(r.lastInsertRowid));
  }

  function updateGoal(id, p, now = Date.now()) {
    const g = db.prepare('SELECT * FROM goals WHERE id = ?').get(id);
    if (!g) throw new ApiError(404, 'Goal tidak ditemukan');
    const sets = [];
    const args = [];
    const set = (c, v) => { sets.push(`${c} = ?`); args.push(v); };
    if (p.title !== undefined) { const t = core.cleanText(p.title, 120); if (!t) throw new ApiError(400, 'Judul wajib diisi'); set('title', t); }
    if (p.notes !== undefined) set('notes', core.cleanText(p.notes, 600));
    if (p.status !== undefined) { if (!core.GOAL_STATUS.includes(p.status)) throw new ApiError(400, 'Status tidak valid'); set('status', p.status); }
    if (p.priority !== undefined) { const n = Number(p.priority); if (!(n >= 1 && n <= 3)) throw new ApiError(400, 'Prioritas tidak valid'); set('priority', Math.round(n)); }
    if (p.due !== undefined) {
      const due = p.due === null || p.due === '' ? null : core.validDue(p.due);
      if (due === undefined) throw new ApiError(400, 'Format tenggat tidak valid (YYYY-MM-DD)');
      set('due', due); set('due_notified_on', null);
    }
    if (p.category !== undefined) {
      const c = core.normCategory(p.category);
      if (c) { set('category', c); set('cat_state', 'manual'); }
      else { set('category', 'Lainnya'); set('cat_state', 'pending'); set('cat_tries', 0); }
    }
    if (!sets.length) return getGoal(id);
    set('updated_at', now);
    db.prepare(`UPDATE goals SET ${sets.join(', ')} WHERE id = ?`).run(...args, id);
    return getGoal(id);
  }
  function deleteGoal(id) {
    db.prepare('DELETE FROM goal_tasks WHERE goal_id = ?').run(id);
    db.prepare('UPDATE ideas SET promoted_goal_id = NULL WHERE promoted_goal_id = ?').run(id);
    return Number(db.prepare('DELETE FROM goals WHERE id = ?').run(id).changes) > 0;
  }

  function addTask(goalId, title, now = Date.now()) {
    if (!db.prepare('SELECT 1 FROM goals WHERE id = ?').get(goalId)) throw new ApiError(404, 'Goal tidak ditemukan');
    const t = core.cleanText(title, 160);
    if (!t) throw new ApiError(400, 'Judul langkah wajib diisi');
    const n = Number(db.prepare('SELECT COUNT(*) AS n FROM goal_tasks WHERE goal_id = ?').get(goalId).n);
    if (n >= 60) throw new ApiError(400, 'Terlalu banyak langkah (maks. 60)');
    const r = db.prepare('INSERT INTO goal_tasks (goal_id, title, done, position, created_at) VALUES (?,?,?,?,?)').run(goalId, t, 0, n, now);
    db.prepare('UPDATE goals SET updated_at = ? WHERE id = ?').run(now, goalId);
    return { id: Number(r.lastInsertRowid), goalId };
  }
  function updateTask(id, p, now = Date.now()) {
    const t = db.prepare('SELECT * FROM goal_tasks WHERE id = ?').get(id);
    if (!t) throw new ApiError(404, 'Langkah tidak ditemukan');
    if (p.title !== undefined) {
      const title = core.cleanText(p.title, 160);
      if (!title) throw new ApiError(400, 'Judul langkah wajib diisi');
      db.prepare('UPDATE goal_tasks SET title = ? WHERE id = ?').run(title, id);
    }
    if (p.done !== undefined) db.prepare('UPDATE goal_tasks SET done = ? WHERE id = ?').run(p.done ? 1 : 0, id);
    db.prepare('UPDATE goals SET updated_at = ? WHERE id = ?').run(now, t.goal_id);
    return getGoal(t.goal_id);
  }
  function deleteTask(id) {
    const t = db.prepare('SELECT goal_id FROM goal_tasks WHERE id = ?').get(id);
    if (!t) return null;
    db.prepare('DELETE FROM goal_tasks WHERE id = ?').run(id);
    return getGoal(t.goal_id);
  }

  // ---- ideas
  function addIdea(o, { source = 'owner', now = Date.now() } = {}) {
    const text = core.cleanText(o.text, 500);
    if (!text) throw new ApiError(400, 'Ide tidak boleh kosong');
    const cat = core.normCategory(o.category);
    const r = db.prepare('INSERT INTO ideas (text, category, tags, created_at, cat_state, source) VALUES (?,?,?,?,?,?)')
      .run(text, cat || 'Lainnya', '[]', now, cat ? 'manual' : 'pending', source);
    return getIdea(Number(r.lastInsertRowid));
  }
  const ideaOut = (r) => (r ? { ...r, tags: (() => { try { return JSON.parse(r.tags); } catch (_) { return []; } })() } : null);
  const getIdea = (id) => ideaOut(db.prepare('SELECT * FROM ideas WHERE id = ?').get(id));
  function listIdeas({ category, search } = {}) {
    const where = [];
    const args = [];
    if (category) { where.push('category = ?'); args.push(category); }
    if (search) { where.push("text LIKE ? ESCAPE '\\'"); args.push(`%${String(search).slice(0, 80).replace(/[\\%_]/g, (c) => '\\' + c)}%`); }
    return db.prepare(`SELECT * FROM ideas ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY created_at DESC, id DESC LIMIT 500`).all(...args).map(ideaOut);
  }
  function updateIdea(id, p) {
    if (!getIdea(id)) throw new ApiError(404, 'Ide tidak ditemukan');
    if (p.text !== undefined) {
      const t = core.cleanText(p.text, 500);
      if (!t) throw new ApiError(400, 'Ide tidak boleh kosong');
      db.prepare('UPDATE ideas SET text = ? WHERE id = ?').run(t, id);
    }
    if (p.category !== undefined) {
      const c = core.normCategory(p.category);
      if (c) db.prepare("UPDATE ideas SET category = ?, cat_state = 'manual' WHERE id = ?").run(c, id);
      else db.prepare("UPDATE ideas SET category = 'Lainnya', cat_state = 'pending', cat_tries = 0 WHERE id = ?").run(id);
    }
    if (Array.isArray(p.tags)) {
      const tags = p.tags.map((t) => core.cleanText(t, 24)).filter(Boolean).slice(0, 8);
      db.prepare('UPDATE ideas SET tags = ? WHERE id = ?').run(JSON.stringify(tags), id);
    }
    return getIdea(id);
  }
  const deleteIdea = (id) => Number(db.prepare('DELETE FROM ideas WHERE id = ?').run(id).changes) > 0;
  function promoteIdea(id, now = Date.now()) {
    const i = getIdea(id);
    if (!i) throw new ApiError(404, 'Ide tidak ditemukan');
    if (i.promoted_goal_id && getGoal(i.promoted_goal_id)) return { idea: i, goal: getGoal(i.promoted_goal_id) };
    const goal = addGoal({ title: i.text.length > 120 ? i.text.slice(0, 117) + '…' : i.text, notes: i.text.length > 120 ? i.text : '', category: i.cat_state === 'pending' ? '' : i.category }, { source: 'idea', now });
    db.prepare('UPDATE ideas SET promoted_goal_id = ? WHERE id = ?').run(goal.id, id);
    return { idea: getIdea(id), goal };
  }

  // ---- auto-categorisation queue
  function pendingCategory(limit = 3) {
    const ideas = db.prepare("SELECT id, text, 'idea' AS kind FROM ideas WHERE cat_state = 'pending' AND cat_tries < 3 ORDER BY id LIMIT ?").all(limit);
    const goals = db.prepare("SELECT id, title AS text, 'goal' AS kind FROM goals WHERE cat_state = 'pending' AND cat_tries < 3 ORDER BY id LIMIT ?").all(limit);
    return [...ideas, ...goals].slice(0, limit);
  }
  function setCategory(kind, id, category, ok) {
    const t = kind === 'idea' ? 'ideas' : 'goals';
    if (ok) db.prepare(`UPDATE ${t} SET category = ?, cat_state = 'ai' WHERE id = ? AND cat_state = 'pending'`).run(category, id);
    else db.prepare(`UPDATE ${t} SET cat_tries = cat_tries + 1, cat_state = CASE WHEN cat_tries + 1 >= 3 THEN 'failed' ELSE cat_state END WHERE id = ? AND cat_state = 'pending'`).run(id);
  }

  // ---- goal-due signals (once per goal per WIB day)
  function dueGoalsToNotify(nowMs) {
    const w = core.wib(nowMs);
    const rows = db.prepare("SELECT id, title, due FROM goals WHERE status IN ('todo','doing') AND due IS NOT NULL AND (due_notified_on IS NULL OR due_notified_on <> ?)").all(w.day);
    return rows.filter((g) => !!core.goalDueState({ ...g, status: 'todo' }, w));
  }
  const markDueNotified = (ids, day) => { for (const id of ids) db.prepare('UPDATE goals SET due_notified_on = ? WHERE id = ?').run(day, id); };

  // ---- camera (feature-detected)
  function cameraAvailable() {
    try {
      return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='camera_events'").get();
    } catch (_) { return false; }
  }
  function cameraSince(sinceMs) {
    if (!cameraAvailable()) return null;
    try {
      const r = db.prepare('SELECT COUNT(*) AS n, MAX(ts) AS last FROM camera_events WHERE ts > ?').get(sinceMs);
      const last = r && r.last ? db.prepare('SELECT type FROM camera_events WHERE ts = ? ORDER BY id DESC LIMIT 1').get(r.last) : null;
      return { count: Number(r.n) || 0, lastAt: r.last ? Number(r.last) : 0, lastType: last ? String(last.type) : '' };
    } catch (_) { return null; }
  }
  function cameraList({ limit = 60, before, type } = {}) {
    if (!cameraAvailable()) return { available: false, items: [] };
    try {
      const where = [];
      const args = [];
      if (before) { where.push('ts < ?'); args.push(Number(before)); }
      if (type && /^[a-z]{3,10}$/.test(type)) { where.push('type = ?'); args.push(type); }
      const rows = db.prepare(`SELECT id, ts, type, source, duration, file, thumb, motion_score FROM camera_events ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY ts DESC LIMIT ?`)
        .all(...args, Math.min(200, Math.max(1, Number(limit) || 60)));
      return { available: true, items: rows.map((r) => ({ id: Number(r.id), ts: Number(r.ts), type: String(r.type), source: String(r.source || 'server'), duration: r.duration == null ? null : Number(r.duration), hasFile: !!r.file, hasThumb: !!r.thumb })) };
    } catch (_) { return { available: false, items: [] }; }
  }

  return {
    ApiError, getSettings, putSettings, getState, patchState,
    listGoals, getGoal, addGoal, updateGoal, deleteGoal, addTask, updateTask, deleteTask,
    addIdea, getIdea, listIdeas, updateIdea, deleteIdea, promoteIdea,
    pendingCategory, setCategory, dueGoalsToNotify, markDueNotified,
    cameraAvailable, cameraSince, cameraList,
    isApplied: (runId) => !!q.applied.get(runId),
    markApplied: (runId, now = Date.now()) => q.markApplied.run(runId, now),
    pruneApplied: (cutoff) => q.pruneApplied.run(cutoff),
  };
}

module.exports = { createStore, ApiError };
