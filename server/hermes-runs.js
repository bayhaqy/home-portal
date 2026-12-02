'use strict';
// Hermes Run Manager (CommonJS, started by server.js, singleton on globalThis.__hermesRuns).
// Contract: docs/en/HERMES-RUNS.md. One TAILER per active run reads Hermes' GET /v1/runs/{id}/events
// for as long as the run lives (independent of any browser), normalizes events, persists them in
// SQLite and fans them out to browser SSE subscribers (replay from DB by `after=seq`).
//
// Why a module in server.js and not inside the Next route handlers: route code is request-scoped
// and may be re-bundled; the tailer must outlive requests and be restartable at boot for runs left
// unfinished by a portal restart. Route handlers reach it through src/lib/hermes-runs.ts.
//
// Never logs message content, the Hermes key, or tool previews.

const crypto = require('crypto');

const TERMINAL = new Set(['completed', 'failed', 'cancelled', 'interrupted']);
const EFFORTS = new Set(['none', 'minimal', 'low', 'medium', 'high', 'xhigh']);
const DAY = 24 * 3600 * 1000;

class HttpError extends Error {
  constructor(status, message, extra) {
    super(message);
    this.status = status;
    if (extra) Object.assign(this, extra);
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function createManager(opts) {
  const db = opts.db;
  const getConf = opts.getConf; // () => {baseUrl, key}
  const auditFn = opts.audit || (() => {});
  const T = Object.assign(
    {
      deltaFlushMs: 60,
      deltaFlushBytes: 2048,
      pollMs: 30000,
      pollQueuedMs: 3000,
      idleAbortMs: 90000,
      idleCheckMs: 15000,
      backoffMs: [300, 1000, 2000, 5000, 10000],
      retentionMs: 7 * DAY,
      maxEventsPerRun: 5000,
      maxActivePerUser: 10,
      maxActiveGlobal: 4, // outbound runs to Hermes across all users (protects the 8 GB host)
      pollTerminalGraceMs: 1500,
      approvalSettleFallbackMs: 4000,
      requestTimeoutMs: 15000,
      writeBatchMs: 40,
    },
    opts.timing || {},
  );
  const log = opts.log || ((m) => console.log(`[hermes-runs] ${m}`));

  // ------------------------------------------------------------------ schema
  db.exec(`
    CREATE TABLE IF NOT EXISTS hermes_runs (
      run_id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL,
      user_id INTEGER,
      username TEXT,
      status TEXT NOT NULL,
      title TEXT,
      model TEXT,
      mode TEXT,
      user_text TEXT,
      started_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      last_event_at INTEGER NOT NULL,
      last_seq INTEGER NOT NULL DEFAULT 0,
      hermes_seq INTEGER NOT NULL DEFAULT -1,
      ended_at INTEGER,
      pending_approval TEXT,
      pending_clarify TEXT,
      error TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_hermes_runs_status ON hermes_runs(status);
    CREATE INDEX IF NOT EXISTS idx_hermes_runs_session ON hermes_runs(session_id, started_at);
    CREATE INDEX IF NOT EXISTS idx_hermes_runs_started ON hermes_runs(started_at);
    CREATE TABLE IF NOT EXISTS hermes_run_events (
      run_id TEXT NOT NULL,
      seq INTEGER NOT NULL,
      ts INTEGER NOT NULL,
      type TEXT NOT NULL,
      payload TEXT NOT NULL,
      PRIMARY KEY (run_id, seq)
    );
    CREATE INDEX IF NOT EXISTS idx_hermes_run_events_ts ON hermes_run_events(ts);
  `);

  try { db.exec('PRAGMA busy_timeout=5000;'); } catch (_) { /* ignore */ }

  // Write-behind: events arrive in bursts and every autocommit statement on a WAL database costs an fsync
  // (~5-10 ms on Windows) which would stall the shared event loop. Queue writes, commit them in ONE
  // transaction every few ms; readers call flushWrites() first, terminal states flush immediately.
  let wq = [];
  let wtimer = null;
  function flushWrites() {
    if (wtimer) { clearTimeout(wtimer); wtimer = null; }
    if (!wq.length) return;
    const batch = wq;
    wq = [];
    try {
      db.exec('BEGIN');
      for (const fn of batch) {
        try { fn(); } catch (e) { log(`db write failed: ${e && e.message}`); }
      }
      db.exec('COMMIT');
    } catch (e) {
      try { db.exec('ROLLBACK'); } catch (_) { /* ignore */ }
      log(`db batch failed: ${e && e.message}`);
    }
  }
  function dbw(fn) {
    wq.push(fn);
    if (!wtimer) {
      wtimer = setTimeout(flushWrites, T.writeBatchMs);
      wtimer.unref?.();
    }
  }

  const q = {
    insRun: db.prepare(
      `INSERT INTO hermes_runs (run_id, session_id, user_id, username, status, title, model, mode, user_text, started_at, updated_at, last_event_at, last_seq, hermes_seq)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, -1)`,
    ),
    insEv: db.prepare('INSERT OR REPLACE INTO hermes_run_events (run_id, seq, ts, type, payload) VALUES (?, ?, ?, ?, ?)'),
    updProgress: db.prepare('UPDATE hermes_runs SET last_seq = ?, last_event_at = ?, updated_at = ?, hermes_seq = ? WHERE run_id = ?'),
    updStatus: db.prepare(
      'UPDATE hermes_runs SET status = ?, updated_at = ?, pending_approval = ?, pending_clarify = ?, ended_at = ?, error = ? WHERE run_id = ?',
    ),
    getRun: db.prepare('SELECT * FROM hermes_runs WHERE run_id = ?'),
    evAfter: db.prepare('SELECT seq, ts, type, payload FROM hermes_run_events WHERE run_id = ? AND seq > ? ORDER BY seq'),
    evCount: db.prepare('SELECT COUNT(*) AS n FROM hermes_run_events WHERE run_id = ?'),
    trim: db.prepare(
      `DELETE FROM hermes_run_events WHERE run_id = ? AND seq IN (
         SELECT seq FROM hermes_run_events WHERE run_id = ? AND type IN ('message.delta','reasoning','message.interim') ORDER BY seq LIMIT ?)`,
    ),
    nonTerminal: db.prepare(
      "SELECT * FROM hermes_runs WHERE status NOT IN ('completed','failed','cancelled','interrupted') ORDER BY started_at DESC",
    ),
    recent: db.prepare('SELECT * FROM hermes_runs ORDER BY started_at DESC LIMIT ?'),
    recentBySession: db.prepare('SELECT * FROM hermes_runs WHERE session_id = ? ORDER BY started_at DESC LIMIT ?'),
    pruneEv: db.prepare(
      `DELETE FROM hermes_run_events WHERE run_id IN (
         SELECT run_id FROM hermes_runs WHERE status IN ('completed','failed','cancelled','interrupted') AND COALESCE(ended_at, updated_at) < ?)`,
    ),
    pruneRuns: db.prepare(
      "DELETE FROM hermes_runs WHERE status IN ('completed','failed','cancelled','interrupted') AND COALESCE(ended_at, updated_at) < ?",
    ),
  };

  // ------------------------------------------------------------------ state
  /** runId -> live run (non-terminal only). */
  const active = new Map();
  const feedSubs = new Set();
  let closed = false;
  let pruneTimer = null;

  // ------------------------------------------------------------------ Hermes HTTP
  function authHeaders(extra) {
    const { key } = getConf();
    return Object.assign({ authorization: `Bearer ${key}` }, extra || {});
  }

  function redact(text) {
    const { key } = getConf();
    const s = String(text == null ? '' : text);
    return key && key.length >= 8 && s.includes(key) ? s.split(key).join('********') : s;
  }

  /** JSON request to Hermes. Throws HttpError for non-2xx (status mapped), plain Error on network failure. */
  async function hjson(method, path, body, extraHeaders, timeoutMs) {
    const { baseUrl } = getConf();
    const res = await fetch(baseUrl + path, {
      method,
      headers: authHeaders(Object.assign(body !== undefined ? { 'content-type': 'application/json' } : {}, extraHeaders)),
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(timeoutMs || T.requestTimeoutMs),
      cache: 'no-store',
    });
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch (_) { data = null; }
    if (!res.ok) {
      const e = data && data.error;
      let msg = `Hermes HTTP ${res.status}`;
      let code;
      if (typeof e === 'string') msg = e;
      else if (e && typeof e === 'object') {
        if (typeof e.message === 'string') msg = e.message;
        if (typeof e.code === 'string') code = e.code;
      }
      const status = res.status === 401 ? 502 : res.status;
      const ra = Number(res.headers.get('retry-after'));
      throw new HttpError(status, redact(msg).slice(0, 500), { code, retryAfter: Number.isFinite(ra) && ra > 0 ? ra : undefined, hermes: true });
    }
    return data;
  }

  const isNetErr = (e) => !(e instanceof HttpError);
  const gatewayDown = () => new HttpError(502, 'Gateway Hermes tidak dapat dihubungi.', { code: 'gateway_down' });

  // ------------------------------------------------------------------ helpers
  function parseJson(s) {
    if (!s) return null;
    try { return JSON.parse(s); } catch (_) { return null; }
  }

  function feedRun(r) {
    return {
      runId: r.runId,
      sessionId: r.sessionId,
      status: r.status,
      title: r.title || undefined,
      startedAt: r.startedAt,
      lastEventAt: r.lastEventAt,
      lastSeq: r.lastSeq,
      model: r.model || undefined,
      pendingApproval: r.pendingApproval ? true : undefined,
      pendingClarify: r.pendingClarify ? true : undefined,
    };
  }

  function rowToFeedRun(row) {
    const live = active.get(row.run_id);
    if (live) return feedRun(live);
    return {
      runId: row.run_id,
      sessionId: row.session_id,
      status: row.status,
      title: row.title || undefined,
      startedAt: Number(row.started_at),
      lastEventAt: Number(row.last_event_at),
      lastSeq: Number(row.last_seq),
      model: row.model || undefined,
      pendingApproval: row.pending_approval ? true : undefined,
      pendingClarify: row.pending_clarify ? true : undefined,
    };
  }

  function feedEmit(msg) {
    for (const cb of [...feedSubs]) {
      try { cb(msg); } catch (_) { /* subscriber failed; its route cleans up */ }
    }
  }

  function effectiveStatus(r, hermesStatus) {
    if (TERMINAL.has(r.status)) return r.status;
    const hs = hermesStatus || r.hermesStatus || 'running';
    if (hs === 'stopping' || r.stopping) return 'stopping';
    if (r.pendingApproval || hs === 'waiting_for_approval' || hs === 'waiting_approval') return 'waiting_approval';
    if (r.pendingClarify) return 'waiting_input';
    if (hs === 'queued') return 'queued';
    if (hs === 'unknown') return 'unknown';
    return 'running';
  }

  /** Recompute status; persist + feed when something visible changed. */
  function refreshStatus(r, hermesStatus) {
    if (r.terminal) return;
    if (hermesStatus) r.hermesStatus = hermesStatus;
    const st = effectiveStatus(r);
    const sig = `${st}|${r.pendingApproval ? 1 : 0}|${r.pendingClarify ? 1 : 0}`;
    if (sig === r.statusSig) return;
    r.statusSig = sig;
    r.status = st;
    persistStatus(r);
    feedEmit({ type: 'run.status', run: feedRun(r) });
  }

  function persistStatus(r) {
    const args = [
      r.status,
      Date.now(),
      r.pendingApproval ? JSON.stringify(r.pendingApproval) : null,
      r.pendingClarify ? JSON.stringify(r.pendingClarify) : null,
      r.endedAt || null,
      r.error || null,
      r.runId,
    ];
    dbw(() => q.updStatus.run(...args));
  }

  // ------------------------------------------------------------------ emit / persist / fan-out
  function persistEvent(r, ev, hseq) {
    const { seq, ts, type, runId, sessionId, ...payload } = ev;
    const json = JSON.stringify(payload);
    const hs = hseq == null ? r.persistedHermesSeq : hseq;
    if (hseq != null) r.persistedHermesSeq = hseq;
    dbw(() => {
      q.insEv.run(runId, seq, ts, type, json);
      q.updProgress.run(seq, ts, ts, hs, runId);
    });
    r.evCount++;
    if (r.evCount > T.maxEventsPerRun + 250) trimRun(r);
  }

  /** Per-run cap: drop the oldest bulk events (deltas/reasoning/interim); tool/approval/terminal events stay. */
  function trimRun(r) {
    const over = r.evCount - T.maxEventsPerRun;
    if (over > 0) dbw(() => q.trim.run(r.runId, r.runId, over));
    // Assume success; structural-only leftovers are tolerated until it grows another 250.
    r.evCount = T.maxEventsPerRun;
  }

  function dispatch(r, ev) {
    for (const sub of [...r.subs]) {
      try { sub(ev); } catch (_) { r.subs.delete(sub); }
    }
  }

  function emit(r, partial, hseq) {
    if (partial.type !== 'message.delta') flushDeltas(r);
    r.lastSeq += 1;
    const ev = Object.assign({ seq: r.lastSeq, ts: Date.now(), runId: r.runId, sessionId: r.sessionId }, partial);
    r.lastEventAt = ev.ts;
    persistEvent(r, ev, hseq);
    dispatch(r, ev);
    return ev;
  }

  function pushDelta(r, text, hseq) {
    if (!text) return;
    r.deltaBuf += text;
    r.deltaHSeq = hseq;
    if (r.deltaBuf.length >= T.deltaFlushBytes) return flushDeltas(r);
    if (!r.deltaTimer) {
      r.deltaTimer = setTimeout(() => {
        r.deltaTimer = null;
        flushDeltas(r);
      }, T.deltaFlushMs);
    }
  }

  function flushDeltas(r) {
    if (r.deltaTimer) { clearTimeout(r.deltaTimer); r.deltaTimer = null; }
    if (!r.deltaBuf) return;
    const text = r.deltaBuf;
    r.deltaBuf = '';
    r.lastSeq += 1;
    const ev = { seq: r.lastSeq, ts: Date.now(), runId: r.runId, sessionId: r.sessionId, type: 'message.delta', text };
    r.lastEventAt = ev.ts;
    persistEvent(r, ev, r.deltaHSeq);
    dispatch(r, ev);
  }

  // ------------------------------------------------------------------ normalization
  function mapUsage(u) {
    if (!u || typeof u !== 'object') return undefined;
    const out = {};
    const n = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
    if (n(u.input_tokens) !== undefined) out.inputTokens = u.input_tokens;
    if (n(u.output_tokens) !== undefined) out.outputTokens = u.output_tokens;
    if (n(u.reasoning_tokens) !== undefined) out.reasoningTokens = u.reasoning_tokens;
    const cache = (n(u.cache_read_tokens) || 0) + (n(u.cache_write_tokens) || 0);
    if (n(u.cache_read_tokens) !== undefined || n(u.cache_write_tokens) !== undefined) out.cacheTokens = cache;
    if (n(u.cost_usd) !== undefined) out.costUsd = u.cost_usd;
    return Object.keys(out).length ? out : undefined;
  }

  const TODO_TOOLS = /^todo(_list|_write|s)?$/;
  const TODO_STATUS = new Set(['pending', 'in_progress', 'completed', 'cancelled']);

  /** Todo items out of a `todo_list` tool result preview (JSON, possibly cut at 500 chars). */
  function parseTodos(preview) {
    if (typeof preview !== 'string' || !preview) return null;
    let items = null;
    try {
      const j = JSON.parse(preview);
      if (j && Array.isArray(j.todos)) items = j.todos;
    } catch (_) {
      // truncated: salvage complete flat objects from the todos array
      const start = preview.indexOf('"todos"');
      if (start === -1) return null;
      const found = [];
      const re = /\{[^{}]*\}/g;
      re.lastIndex = start;
      let m;
      while ((m = re.exec(preview))) {
        try {
          const o = JSON.parse(m[0]);
          if (o && typeof o === 'object' && 'id' in o && 'status' in o) found.push(o);
        } catch (_e) { /* partial object */ }
      }
      if (found.length) items = found;
    }
    if (!items) return null;
    const out = [];
    for (const it of items) {
      if (!it || typeof it !== 'object') continue;
      const status = TODO_STATUS.has(it.status) ? it.status : 'pending';
      out.push({ id: String(it.id == null ? out.length + 1 : it.id), text: String(it.content ?? it.text ?? '').slice(0, 500), status });
    }
    return out;
  }

  /** Hermes /v1/runs frame -> list of portal events (without base fields). Mutates r's tool/pending bookkeeping. */
  function normalize(r, name, d, hseq) {
    const out = [];
    switch (name) {
      case 'message.delta':
        if (typeof d.delta === 'string') pushDelta(r, d.delta, hseq);
        break;
      case 'message.interim':
        if (typeof d.text === 'string' && d.text.trim()) out.push({ type: 'message.interim', text: d.text });
        break;
      case 'reasoning.available':
        if (typeof d.text === 'string' && d.text) out.push({ type: 'reasoning', text: d.text });
        break;
      case 'tool.started': {
        const tool = String(d.tool || 'tool');
        const toolCallId = d.tool_call_id ? String(d.tool_call_id) : `t${hseq}`;
        r.openTools.set(toolCallId, tool);
        out.push({ type: 'tool.started', toolCallId, tool, args: d.args, preview: typeof d.preview === 'string' ? d.preview : undefined });
        break;
      }
      case 'tool.completed': {
        const tool = String(d.tool || 'tool');
        let toolCallId = d.tool_call_id ? String(d.tool_call_id) : '';
        if (!toolCallId) {
          for (const [id, t] of r.openTools) if (t === tool) { toolCallId = id; break; }
          if (!toolCallId) toolCallId = `t${hseq}`;
        }
        r.openTools.delete(toolCallId);
        const failed = d.error === true || (typeof d.error === 'string' && d.error.length > 0);
        const preview = typeof d.preview === 'string' ? d.preview : undefined;
        const ev = { type: 'tool.completed', toolCallId, tool, ok: !failed, preview };
        if (typeof d.duration === 'number') ev.durationMs = Math.round(d.duration * 1000);
        if (failed) ev.error = typeof d.error === 'string' ? d.error : (preview || 'error').slice(0, 300);
        out.push(ev);
        if (!failed && TODO_TOOLS.test(tool)) {
          const items = parseTodos(preview);
          if (items && items.length) out.push({ type: 'todo.update', items });
        }
        break;
      }
      case 'approval.request': {
        const requestId = String(d.request_id || d.prompt_id || `apr_${hseq}`);
        const choices = Array.isArray(d.choices) && d.choices.length ? d.choices.map(String) : ['once', 'session', 'always', 'deny'];
        r.pendingApproval = { requestId, command: d.command, description: d.description, choices, generation: d.execution_generation };
        out.push({ type: 'approval.request', requestId, command: d.command, description: d.description, choices });
        break;
      }
      case 'approval.responded':
      case 'approval.settled': {
        const requestId = String(d.request_id || d.prompt_id || (r.pendingApproval && r.pendingApproval.requestId) || '');
        if (!r.pendingApproval || (requestId && r.pendingApproval.requestId !== requestId)) break; // already settled
        const choice = typeof d.choice === 'string' ? d.choice : r.choices.get(requestId);
        r.pendingApproval = null;
        out.push({ type: 'approval.settled', requestId, choice });
        break;
      }
      case 'clarify.request': {
        const requestId = String(d.request_id || d.prompt_id || `clr_${hseq}`);
        const choices = Array.isArray(d.choices) && d.choices.length ? d.choices.map(String) : undefined;
        r.pendingClarify = { requestId, question: String(d.question || ''), choices, generation: d.execution_generation };
        out.push({ type: 'clarify.request', requestId, question: String(d.question || ''), choices });
        break;
      }
      case 'clarify.settled': {
        const requestId = String(d.request_id || d.prompt_id || (r.pendingClarify && r.pendingClarify.requestId) || '');
        if (!r.pendingClarify || (requestId && r.pendingClarify.requestId !== requestId)) break;
        r.pendingClarify = null;
        out.push({ type: 'clarify.settled', requestId, answer: r.answers.get(requestId) });
        break;
      }
      case 'run.steered': {
        const text = r.steerTexts.shift() || '';
        out.push({ type: 'run.steered', accepted: d.accepted !== false, text });
        break;
      }
      case 'run.stopping':
        r.stopping = true;
        if (!r.stoppingEmitted) { r.stoppingEmitted = true; out.push({ type: 'run.stopping' }); }
        break;
      case 'run.queued':
        out.push({ type: 'run.queued' });
        r.hermesStatus = 'queued';
        break;
      case 'subagent.start': {
        const id = String(d.subagent_id || `sa_${hseq}`);
        out.push({ type: 'subagent.start', subagentId: id, parentId: d.parent_id ? String(d.parent_id) : undefined, goal: typeof (d.goal || d.preview) === 'string' ? d.goal || d.preview : undefined });
        break;
      }
      case 'subagent.complete': {
        const ev = { type: 'subagent.complete', subagentId: String(d.subagent_id || `sa_${hseq}`), status: d.status, summary: d.summary };
        if (typeof d.duration_seconds === 'number') ev.durationMs = Math.round(d.duration_seconds * 1000);
        out.push(ev);
        break;
      }
      case 'run.completed':
        out.push({ type: 'run.completed', output: typeof d.output === 'string' ? d.output : '', usage: mapUsage(d.usage), model: d.model || r.model || undefined, pendingSteer: typeof d.pending_steer === 'string' ? d.pending_steer : undefined });
        break;
      case 'run.failed':
        out.push({ type: 'run.failed', error: String(d.error || d.turn_exit_reason || 'Run gagal') });
        break;
      case 'run.cancelled':
        out.push({ type: 'run.cancelled', partial: d.partial ? true : undefined });
        break;
      case 'run.interrupted':
        out.push({ type: 'run.interrupted', partial: d.partial ? true : undefined });
        break;
      default:
        break; // unknown / replay.truncated handled by caller
    }
    return out;
  }

  function handleFrame(r, d, hseq) {
    const name = d && d.event;
    if (!name) return;
    if (name === 'replay.truncated') {
      r.gaps += 1;
      log(`run ${r.runId}: replay truncated (oldest=${d.oldest_retained_seq})`);
      return;
    }
    const list = normalize(r, name, d, hseq);
    for (const partial of list) {
      if (TERMINAL.has(partial.type.slice(4)) && partial.type.startsWith('run.')) {
        finalize(r, partial, hseq);
        return;
      }
      emit(r, partial, hseq);
    }
    if (name !== 'run.queued' && r.hermesStatus === 'queued') r.hermesStatus = 'running';
    refreshStatus(r);
    if (name === 'approval.request' || name === 'clarify.request') feedEmit({ type: 'approval.pending', run: feedRun(r) });
  }

  // ------------------------------------------------------------------ finalize
  function finalize(r, partial, hseq) {
    if (r.terminal) return;
    const status = partial.type.slice(4); // completed|failed|cancelled|interrupted
    const ev = emit(r, partial, hseq == null ? r.hermesSeq : hseq);
    r.terminal = true;
    r.status = status;
    r.statusSig = status;
    r.pendingApproval = null;
    r.pendingClarify = null;
    r.endedAt = ev.ts;
    if (status === 'failed') r.error = String(partial.error || '').slice(0, 1000);
    persistStatus(r);
    flushWrites();
    stopTimers(r);
    try { r.tailAbort && r.tailAbort.abort(); } catch (_) { /* ignore */ }
    active.delete(r.runId);
    r.subs.clear();
    const fr = feedRun(r);
    feedEmit({ type: 'run.done', run: fr, ok: status === 'completed' });
    try {
      auditFn({
        userId: r.userId,
        username: r.username,
        action: 'hermes.run.done',
        detail: `run=${r.runId} session=${r.sessionId} status=${status} duration_s=${Math.round((ev.ts - r.startedAt) / 1000)}`,
        category: 'hermes',
        severity: status === 'failed' ? 'warning' : 'info',
      });
    } catch (_) { /* best-effort */ }
  }

  function stopTimers(r) {
    if (r.deltaTimer) { clearTimeout(r.deltaTimer); r.deltaTimer = null; }
    if (r.pollTimer) { clearTimeout(r.pollTimer); r.pollTimer = null; }
    if (r.graceTimer) { clearTimeout(r.graceTimer); r.graceTimer = null; }
  }

  // ------------------------------------------------------------------ fallbacks (status poll / messages)
  async function lastAssistantText(sessionId) {
    try {
      const d = await hjson('GET', `/api/sessions/${encodeURIComponent(sessionId)}/messages?limit=30&order=latest`);
      const rows = Array.isArray(d) ? d : Array.isArray(d && d.data) ? d.data : Array.isArray(d && d.messages) ? d.messages : [];
      for (let i = rows.length - 1; i >= 0; i--) {
        const m = rows[i];
        if (!m || m.role !== 'assistant') continue;
        let c = m.content;
        if (Array.isArray(c)) c = c.map((p) => (p && typeof p.text === 'string' ? p.text : '')).join('');
        if (typeof c === 'string' && c.trim()) return c;
      }
    } catch (_) { /* best-effort */ }
    return '';
  }

  /** Build a terminal event from a GET /v1/runs/{id} payload (events lost or stream gone). */
  async function terminalFromStatus(r, j) {
    const st = j.status;
    if (st === 'completed') {
      let output = typeof j.output === 'string' ? j.output : '';
      if (!output.trim()) output = await lastAssistantText(r.sessionId);
      return { type: 'run.completed', output, usage: mapUsage(j.usage), model: r.model || undefined, pendingSteer: typeof j.pending_steer === 'string' ? j.pending_steer : undefined };
    }
    if (st === 'failed') return { type: 'run.failed', error: String(j.error || 'Run gagal') };
    if (st === 'cancelled') return { type: 'run.cancelled', partial: true };
    return { type: 'run.interrupted', partial: true };
  }

  /**
   * Ask Hermes where the run stands. Returns 'terminal' (finalized unless a final backlog drain is
   * still wanted), 'live', 'gone' (404 twice), or 'down'.
   */
  async function reconcile(r, { allowFinalize = true } = {}) {
    let j;
    try {
      j = await hjson('GET', `/v1/runs/${encodeURIComponent(r.runId)}`, undefined, undefined, 8000);
    } catch (e) {
      if (e instanceof HttpError && e.status === 404) {
        r.miss404 += 1;
        if (r.miss404 >= 2) {
          // Portal restarted past Hermes' retention, or Hermes restarted: nothing more can be learned.
          finalize(r, { type: 'run.interrupted', partial: true }, r.hermesSeq);
          return 'gone';
        }
        return 'live';
      }
      return 'down';
    }
    r.miss404 = 0;
    if (!j || typeof j.status !== 'string') return 'live';
    if (TERMINAL.has(j.status)) {
      if (!allowFinalize) return 'terminal';
      finalize(r, await terminalFromStatus(r, j), r.hermesSeq);
      return 'terminal';
    }
    refreshStatus(r, j.status);
    return 'live';
  }

  function schedulePoll(r) {
    if (r.terminal || closed) return;
    const delay = r.status === 'queued' ? T.pollQueuedMs : T.pollMs;
    r.pollTimer = setTimeout(async () => {
      r.pollTimer = null;
      if (r.terminal) return;
      try {
        const j = await hjson('GET', `/v1/runs/${encodeURIComponent(r.runId)}`, undefined, undefined, 8000);
        if (r.terminal || !j) return;
        r.miss404 = 0;
        if (TERMINAL.has(j.status)) {
          // Let the live stream deliver its own terminal event first; then force a drain+finalize.
          if (!r.graceTimer) {
            r.graceTimer = setTimeout(() => {
              r.graceTimer = null;
              if (!r.terminal) { try { r.tailAbort && r.tailAbort.abort(); } catch (_) { /* ignore */ } }
            }, T.pollTerminalGraceMs);
          }
        } else {
          refreshStatus(r, j.status);
        }
      } catch (_) { /* tailer loop handles outages */ }
      schedulePoll(r);
    }, delay);
  }

  // ------------------------------------------------------------------ tailer
  async function readSse(res, r, ac) {
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = '';
    let lastByte = Date.now();
    const idle = setInterval(() => {
      if (Date.now() - lastByte > T.idleAbortMs) { try { ac.abort(); } catch (_) { /* ignore */ } }
    }, T.idleCheckMs);
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        lastByte = Date.now();
        buf += dec.decode(value, { stream: true });
        let cut;
        while ((cut = buf.indexOf('\n\n')) !== -1) {
          const frame = buf.slice(0, cut);
          buf = buf.slice(cut + 2);
          processFrame(r, frame);
          if (r.terminal) return;
        }
        if (buf.length > 8 * 1024 * 1024) buf = ''; // pathological frame; resync via reconnect
      }
    } finally {
      clearInterval(idle);
      try { reader.releaseLock(); } catch (_) { /* ignore */ }
    }
  }

  function processFrame(r, frame) {
    let id = null;
    const data = [];
    for (const line of frame.split('\n')) {
      if (!line || line.charCodeAt(0) === 58 /* ':' comment/keepalive */) continue;
      const i = line.indexOf(':');
      const field = i === -1 ? line : line.slice(0, i);
      let val = i === -1 ? '' : line.slice(i + 1);
      if (val.startsWith(' ')) val = val.slice(1);
      if (field === 'id') id = Number(val);
      else if (field === 'data') data.push(val);
    }
    if (!data.length) return;
    let d;
    try { d = JSON.parse(data.join('\n')); } catch (_) { return; }
    if (!d || typeof d !== 'object') return;
    const hseq = Number.isFinite(id) ? id : Number.isFinite(d.seq) ? d.seq : r.hermesSeq + 1;
    if (d.event !== 'replay.truncated' && hseq <= r.hermesSeq && hseq >= 0 && r.hermesSeq >= 0) return; // duplicate after reconnect
    handleFrame(r, d, hseq);
    if (!r.terminal && hseq > r.hermesSeq) r.hermesSeq = hseq;
  }

  async function tailLoop(r) {
    if (r.tailing) return;
    r.tailing = true;
    let fails = 0;
    schedulePoll(r);
    try {
      while (!r.terminal && !closed) {
        const ac = new AbortController();
        r.tailAbort = ac;
        let got404 = false;
        let connected = false;
        try {
          const { baseUrl } = getConf();
          const headers = authHeaders({ accept: 'text/event-stream' });
          if (r.hermesSeq >= 0) headers['last-event-id'] = String(r.hermesSeq);
          const res = await fetch(`${baseUrl}/v1/runs/${encodeURIComponent(r.runId)}/events?last_seq=${r.hermesSeq}`, {
            headers,
            signal: ac.signal,
            cache: 'no-store',
          });
          if (res.status === 404) {
            got404 = true;
            try { await res.body?.cancel(); } catch (_) { /* ignore */ }
          } else if (!res.ok || !res.body) {
            try { await res.body?.cancel(); } catch (_) { /* ignore */ }
            throw new Error(`events http ${res.status}`);
          } else {
            connected = true;
            await readSse(res, r, ac);
          }
        } catch (_) {
          /* network drop / abort: reconcile below */
        }
        if (r.terminal || closed) break;
        if (connected) fails = 0;

        // Stream ended without a terminal event: where does Hermes say the run is?
        const verdict = await reconcile(r, { allowFinalize: false });
        if (r.terminal || verdict === 'gone') break;
        if (verdict === 'terminal') {
          // Terminal on Hermes' side: one more pass over the backlog to pick up trailing events and the
          // terminal frame itself; if that still yields none, synthesize the terminal from the status.
          if (!r.drained) { r.drained = true; continue; }
          await reconcile(r, { allowFinalize: true });
          break;
        }
        await sleep(T.backoffMs[Math.min(fails, T.backoffMs.length - 1)]);
        fails += 1;
      }
    } finally {
      r.tailing = false;
    }
  }

  // ------------------------------------------------------------------ run objects
  function newRunObj(row) {
    return {
      runId: row.run_id,
      sessionId: row.session_id,
      userId: row.user_id == null ? null : Number(row.user_id),
      username: row.username || null,
      status: row.status,
      statusSig: '',
      hermesStatus: null,
      title: row.title || '',
      model: row.model || '',
      startedAt: Number(row.started_at),
      lastEventAt: Number(row.last_event_at),
      lastSeq: Number(row.last_seq) || 0,
      hermesSeq: Number(row.hermes_seq),
      persistedHermesSeq: Number(row.hermes_seq),
      endedAt: null,
      error: null,
      pendingApproval: parseJson(row.pending_approval),
      pendingClarify: parseJson(row.pending_clarify),
      subs: new Set(),
      deltaBuf: '',
      deltaHSeq: -1,
      deltaTimer: null,
      pollTimer: null,
      graceTimer: null,
      openTools: new Map(),
      steerTexts: [],
      choices: new Map(),
      answers: new Map(),
      evCount: 0,
      terminal: false,
      tailing: false,
      tailAbort: null,
      stopping: false,
      stoppingEmitted: false,
      drained: false,
      miss404: 0,
      gaps: 0,
    };
  }

  function adopt(row) {
    const r = newRunObj(row);
    try { r.evCount = Number(q.evCount.get(r.runId).n) || 0; } catch (_) { /* ignore */ }
    r.hermesStatus = row.status === 'queued' ? 'queued' : 'running';
    r.statusSig = `${r.status}|${r.pendingApproval ? 1 : 0}|${r.pendingClarify ? 1 : 0}`;
    active.set(r.runId, r);
    return r;
  }

  // ------------------------------------------------------------------ public API
  function validateStart(input) {
    const sid = input && input.sessionId;
    if (typeof sid !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,255}$/.test(sid) || sid.includes('..')) {
      throw new HttpError(400, 'ID sesi tidak valid');
    }
    const message = typeof input.message === 'string' ? input.message : '';
    const images = Array.isArray(input.images) ? input.images : [];
    if (!message.trim() && images.length === 0) throw new HttpError(400, 'Pesan kosong');
    if (message.length > 100000) throw new HttpError(400, 'Pesan terlalu panjang (maks. 100000 karakter)');
    if (images.length > 4) throw new HttpError(400, 'Maksimal 4 gambar per pesan');
    let totalImg = 0;
    for (const im of images) {
      const url = im && im.dataUrl;
      if (typeof url === 'string') totalImg += url.length;
      if (typeof url !== 'string' || !/^data:image\/(png|jpeg|webp|gif);base64,[A-Za-z0-9+/=]+$/.test(url)) {
        throw new HttpError(400, 'Format gambar tidak didukung (PNG/JPEG/WebP/GIF)');
      }
      if (url.length > 6 * 1024 * 1024 * 1.4) throw new HttpError(400, 'Gambar terlalu besar (maks. 6 MB)');
    }
    if (totalImg > 9.5 * 1024 * 1024) throw new HttpError(400, 'Total ukuran gambar terlalu besar (maks. ±7 MB)');
    if (input.effort !== undefined && input.effort !== null && input.effort !== '' && !EFFORTS.has(input.effort)) {
      throw new HttpError(400, 'Nilai effort tidak valid');
    }
    return { sid, message, images };
  }

  function activeForSession(sessionId) {
    return [...active.values()].filter((r) => r.sessionId === sessionId && !r.terminal);
  }

  async function postSteer(r, text) {
    r.steerTexts.push(text);
    try {
      await hjson('POST', `/v1/runs/${encodeURIComponent(r.runId)}/steer`, { text }, undefined, 10000);
    } catch (e) {
      r.steerTexts.pop();
      throw e;
    }
  }

  /**
   * Start / queue / steer / interrupt per contract.
   * input: {sessionId,message,mode?,model?,provider?,effort?,images?,title?,instructions?, userId, username}
   * -> {runId, sessionId, status, mode}
   */
  async function start(input) {
    const { sid, message, images } = validateStart(input);
    let mode = ['auto', 'queue', 'steer', 'interrupt'].includes(input.mode) ? input.mode : 'auto';
    const userId = input.userId == null ? null : Number(input.userId);
    const busy = activeForSession(sid);

    if (mode === 'steer') {
      const target = busy.find((r) => r.status === 'running');
      const text = message.trim().slice(0, 8000);
      if (target && text) {
        try {
          await postSteer(target, text);
          return { runId: target.runId, sessionId: sid, status: target.status, mode: 'steer' };
        } catch (e) {
          if (!(e instanceof HttpError) || (e.status !== 409 && e.status !== 404)) {
            if (isNetErr(e)) throw gatewayDown();
            throw e;
          }
          // 409 run_not_accepting_steer -> queue
        }
      }
      mode = 'queue';
    }

    if (mode === 'interrupt') {
      for (const r of busy) {
        try { await stop(r.runId, { silent: true }); } catch (_) { /* already finishing */ }
      }
    }

    // Per-user cap (Hermes itself caps at 10 -> 429).
    if (userId != null && [...active.values()].filter((r) => r.userId === userId).length >= T.maxActivePerUser) {
      throw new HttpError(429, 'Terlalu banyak tugas berjalan (maks. 10). Tunggu sebagian selesai.', { retryAfter: 10 });
    }

    // Global cap on concurrent outbound runs: 429 + Retry-After (client retries).
    if (active.size >= T.maxActiveGlobal) {
      throw new HttpError(429, `Hermes sibuk (maks. ${T.maxActiveGlobal} tugas bersamaan). Coba lagi sebentar.`, { retryAfter: 10 });
    }

    // Unknown session -> 400 (client creates sessions via /api/hermes/sessions).
    try {
      await hjson('GET', `/api/sessions/${encodeURIComponent(sid)}`, undefined, undefined, 8000);
    } catch (e) {
      if (e instanceof HttpError && e.status === 404) throw new HttpError(400, 'Sesi tidak ditemukan');
      if (isNetErr(e)) throw gatewayDown();
      throw e;
    }

    const body = {
      input: images.length
        ? [
            {
              role: 'user',
              content: [
                ...(message.trim() ? [{ type: 'text', text: message }] : []),
                ...images.map((im) => ({ type: 'image_url', image_url: { url: im.dataUrl } })),
              ],
            },
          ]
        : message,
      session_id: sid,
    };
    if (typeof input.instructions === 'string' && input.instructions) body.instructions = input.instructions;
    if (busy.length > 0) {
      // Sent while an earlier message in this session was still being worked on: answer once, never repeat.
      const note = 'The owner sent this message while you were still busy with their previous message(s) in this session. Treat the whole session as one conversation: do not repeat anything you already answered, cover only what is new or still unanswered, and answer once, briefly. If it only repeats or rephrases an earlier question that you already answered, say so in one short sentence and point to the earlier answer instead of answering again.';
      body.instructions = body.instructions ? `${body.instructions}\n${note}` : note;
    }
    if (typeof input.model === 'string' && /^[A-Za-z0-9._:/@+-]{1,200}$/.test(input.model)) {
      body.model = input.model;
      if (typeof input.provider === 'string' && /^[A-Za-z0-9_.-]{2,80}$/.test(input.provider)) body.provider = input.provider;
    }
    if (input.effort) body.model_options = { reasoning_effort: input.effort };

    const idem = `portal-${crypto.randomUUID()}`;
    let resp = null;
    for (let attempt = 0; attempt < 2 && !resp; attempt++) {
      try {
        resp = await hjson('POST', '/v1/runs', body, { 'Idempotency-Key': idem }, 30000);
      } catch (e) {
        if (e instanceof HttpError) {
          if (e.status === 429) throw new HttpError(429, e.message || 'Hermes sibuk (batas run bersamaan).', { retryAfter: e.retryAfter || 5 });
          throw e;
        }
        if (attempt === 1) throw gatewayDown(); // network error twice; the idempotency key made the retry safe
        await sleep(400);
      }
    }
    const runId = resp && typeof resp.run_id === 'string' ? resp.run_id : '';
    if (!runId) throw new HttpError(502, 'Respons Hermes tidak valid');

    const now = Date.now();
    const queued = busy.length > 0;
    const title = (typeof input.title === 'string' && input.title.trim() ? input.title.trim() : message.trim()).replace(/\s+/g, ' ').slice(0, 80);
    const model = typeof input.model === 'string' ? input.model : '';
    const initialStatus = queued ? 'queued' : 'running';
    flushWrites();
    q.insRun.run(runId, sid, userId, input.username || null, initialStatus, title, model, mode === 'auto' ? (queued ? 'queue' : 'start') : mode, message.slice(0, 4000), now, now, now);
    const r = adopt({
      run_id: runId, session_id: sid, user_id: userId, username: input.username || null, status: initialStatus,
      title, model, started_at: now, last_event_at: now, last_seq: 0, hermes_seq: -1,
    });
    r.hermesStatus = queued ? 'queued' : 'running';
    r.statusSig = `${initialStatus}|0|0`;
    emit(r, { type: 'run.started', model: model || undefined, userText: message }, -1);
    if (queued) emit(r, { type: 'run.queued' }, -1);
    feedEmit({ type: 'run.status', run: feedRun(r) });
    tailLoop(r).catch((e) => log(`tailer crashed run=${runId}: ${e && e.message}`));
    return { runId, sessionId: sid, status: r.status, mode: mode === 'interrupt' ? 'interrupt' : queued ? 'queue' : 'start' };
  }

  async function stop(runId, { silent } = {}) {
    const r = active.get(runId);
    if (!r) {
      flushWrites();
      const row = q.getRun.get(runId);
      if (!row) throw new HttpError(404, 'Run tidak ditemukan');
      return { runId, status: row.status };
    }
    try {
      if (r.status === 'unknown') {
        // Lost owner epoch: acknowledge so the session unblocks.
        let body = {};
        try {
          const j = await hjson('GET', `/v1/runs/${encodeURIComponent(runId)}`);
          const ad = j && (j.admission_id || (j.admission && j.admission.admission_id));
          const gen = j && (j.execution_generation ?? (j.admission && j.admission.execution_generation));
          if (ad !== undefined && gen !== undefined) body = { admission_id: ad, execution_generation: gen };
        } catch (_) { /* fall through */ }
        await hjson('POST', `/v1/runs/${encodeURIComponent(runId)}/resolve-unknown`, body, undefined, 10000);
      } else {
        await hjson('POST', `/v1/runs/${encodeURIComponent(runId)}/stop`, {}, undefined, 10000);
      }
    } catch (e) {
      if (e instanceof HttpError && e.status === 409) {
        // not active in gateway: let the reconciler settle it
        reconcile(r).catch(() => {});
        if (silent) return { runId, status: r.status };
      }
      if (isNetErr(e)) throw gatewayDown();
      throw e;
    }
    r.stopping = true;
    if (!r.stoppingEmitted) {
      r.stoppingEmitted = true;
      emit(r, { type: 'run.stopping' }, r.persistedHermesSeq);
    }
    refreshStatus(r);
    // Stop of a still-queued run: Hermes may never emit a terminal frame; reconcile soon.
    setTimeout(() => { if (!r.terminal) reconcile(r).catch(() => {}); }, 2500).unref?.();
    return { runId, status: r.status };
  }

  async function steer(runId, text) {
    const r = active.get(runId);
    if (!r) throw new HttpError(409, 'Run sudah selesai', { code: 'run_not_accepting_steer' });
    const t = String(text || '').trim().slice(0, 8000);
    if (!t) throw new HttpError(400, 'Teks kosong');
    if (r.status !== 'running') throw new HttpError(409, 'Run tidak menerima steer saat ini', { code: 'run_not_accepting_steer' });
    try {
      await postSteer(r, t);
    } catch (e) {
      if (isNetErr(e)) throw gatewayDown();
      throw e;
    }
    return { runId, accepted: true };
  }

  function armSettleFallback(r, kind, requestId) {
    const t = setTimeout(() => {
      if (r.terminal) return;
      const key = kind === 'approval' ? 'pendingApproval' : 'pendingClarify';
      if (r[key] && r[key].requestId === requestId) {
        r[key] = null;
        if (kind === 'approval') emit(r, { type: 'approval.settled', requestId, choice: r.choices.get(requestId) }, r.persistedHermesSeq);
        else emit(r, { type: 'clarify.settled', requestId, answer: r.answers.get(requestId) }, r.persistedHermesSeq);
        refreshStatus(r);
      }
    }, T.approvalSettleFallbackMs);
    t.unref?.();
  }

  async function approval(runId, { choice, requestId }) {
    if (!['once', 'session', 'always', 'deny'].includes(choice)) throw new HttpError(400, 'Pilihan tidak valid');
    const r = active.get(runId);
    if (!r) throw new HttpError(409, 'Run sudah selesai', { code: 'approval_not_pending' });
    const pend = r.pendingApproval;
    const rid = requestId || (pend && pend.requestId) || undefined;
    const body = { choice };
    if (rid) body.request_id = rid;
    if (pend && pend.generation !== undefined) body.execution_generation = pend.generation;
    try {
      await hjson('POST', `/v1/runs/${encodeURIComponent(runId)}/approval`, body, undefined, 10000);
    } catch (e) {
      if (isNetErr(e)) throw gatewayDown();
      throw e;
    }
    if (rid) { r.choices.set(rid, choice); armSettleFallback(r, 'approval', rid); }
    return { runId, choice, requestId: rid };
  }

  async function clarify(runId, { answer, requestId }) {
    if (typeof answer !== 'string' || !answer.trim() || answer.length > 16000) throw new HttpError(400, 'Jawaban tidak valid');
    const r = active.get(runId);
    if (!r) throw new HttpError(409, 'Run sudah selesai', { code: 'clarify_not_pending' });
    const pend = r.pendingClarify;
    const rid = requestId || (pend && pend.requestId) || undefined;
    const body = { answer };
    if (rid) body.request_id = rid;
    if (pend && pend.generation !== undefined) body.execution_generation = pend.generation;
    try {
      await hjson('POST', `/v1/runs/${encodeURIComponent(runId)}/clarify`, body, undefined, 10000);
    } catch (e) {
      if (isNetErr(e)) throw gatewayDown();
      throw e;
    }
    if (rid) { r.answers.set(rid, answer); armSettleFallback(r, 'clarify', rid); }
    return { runId, requestId: rid };
  }

  // ---- reading
  function getRun(runId) {
    flushWrites();
    const row = q.getRun.get(runId);
    if (!row) return null;
    const live = active.get(runId);
    const base = rowToFeedRun(row);
    const pa = live ? live.pendingApproval : parseJson(row.pending_approval);
    const pc = live ? live.pendingClarify : parseJson(row.pending_clarify);
    const strip = (o) => (o ? Object.fromEntries(Object.entries(o).filter(([k]) => k !== 'generation')) : undefined);
    return Object.assign(base, {
      mode: row.mode || undefined,
      endedAt: row.ended_at == null ? undefined : Number(row.ended_at),
      error: row.error || undefined,
      approval: strip(pa),
      clarify: strip(pc),
    });
  }

  function listRuns({ activeOnly, sessionId, limit } = {}) {
    flushWrites();
    const lim = Math.max(1, Math.min(200, Number(limit) || 50));
    let rows;
    if (activeOnly) rows = q.nonTerminal.all();
    else if (sessionId) rows = q.recentBySession.all(sessionId, lim);
    else rows = q.recent.all(lim);
    if (activeOnly && sessionId) rows = rows.filter((x) => x.session_id === sessionId);
    return rows.slice(0, lim).map(rowToFeedRun);
  }

  /**
   * Replay stored events with seq > after, then attach to live. Synchronous end to end, so no live event
   * can slip between replay and attach. -> {unsubscribe, terminal:boolean}; `terminal` true when the run is
   * already finished (the replay then contains the terminal event; caller closes after writing it).
   */
  function subscribe(runId, after, cb) {
    flushWrites();
    const row = q.getRun.get(runId);
    if (!row) return null;
    const rows = q.evAfter.all(runId, Number.isFinite(after) ? after : 0);
    for (const e of rows) {
      const p = parseJson(e.payload) || {};
      cb(Object.assign({ seq: Number(e.seq), ts: Number(e.ts), runId, sessionId: row.session_id, type: e.type }, p));
    }
    const r = active.get(runId);
    if (!r || r.terminal) return { unsubscribe() {}, terminal: true };
    // flush buffered deltas so a fresh viewer sees them in order before going live
    flushDeltas(r);
    // the flush may have produced an event after our DB read
    const lastSent = rows.length ? Number(rows[rows.length - 1].seq) : Number.isFinite(after) ? after : 0;
    flushWrites();
    if (r.lastSeq > lastSent) {
      for (const e of q.evAfter.all(runId, lastSent)) {
        const p = parseJson(e.payload) || {};
        cb(Object.assign({ seq: Number(e.seq), ts: Number(e.ts), runId, sessionId: row.session_id, type: e.type }, p));
      }
    }
    r.subs.add(cb);
    return { unsubscribe() { r.subs.delete(cb); }, terminal: false };
  }

  function subscribeFeed(cb) {
    feedSubs.add(cb);
    const snapshot = { type: 'snapshot', runs: [...active.values()].filter((r) => !r.terminal).map(feedRun) };
    return { snapshot, unsubscribe() { feedSubs.delete(cb); } };
  }

  // ---- lifecycle
  function prune() {
    try {
      flushWrites();
      const cutoff = Date.now() - T.retentionMs;
      const e = q.pruneEv.run(cutoff);
      const r = q.pruneRuns.run(cutoff);
      if (Number(e.changes) + Number(r.changes) > 0) log(`pruned ${r.changes} runs / ${e.changes} events (>7d)`);
    } catch (e) {
      log(`prune failed: ${e && e.message}`);
    }
  }

  /** Resume every run left non-terminal by a previous process. */
  function resume() {
    flushWrites();
    let n = 0;
    for (const row of q.nonTerminal.all()) {
      if (active.has(row.run_id)) continue;
      const r = adopt(row);
      tailLoop(r).catch((e) => log(`tailer crashed run=${r.runId}: ${e && e.message}`));
      n++;
    }
    if (n) log(`resumed ${n} unfinished run(s)`);
    return n;
  }

  function boot() {
    prune();
    pruneTimer = setInterval(prune, 3600 * 1000);
    pruneTimer.unref?.();
    return resume();
  }

  function shutdown() {
    closed = true;
    for (const r of active.values()) { try { flushDeltas(r); } catch (_) { /* ignore */ } }
    flushWrites();
    if (pruneTimer) clearInterval(pruneTimer);
    for (const r of active.values()) {
      stopTimers(r);
      try { r.tailAbort && r.tailAbort.abort(); } catch (_) { /* ignore */ }
    }
    active.clear();
  }

  return {
    start, stop, steer, approval, clarify, getRun, listRuns, subscribe, subscribeFeed,
    boot, resume, prune, shutdown, HttpError,
    _active: active, // tests
  };
}

/** Production wiring: shared home.db + live gateway config; installed on globalThis. */
function boot() {
  if (globalThis.__hermesRuns) return globalThis.__hermesRuns;
  const common = require('./common');
  const { readConf } = require('./hermes-conf');
  const mgr = createManager({
    db: common.openDb(),
    getConf: readConf,
    audit: (e) => common.audit(e),
  });
  globalThis.__hermesRuns = mgr;
  mgr.boot();
  return mgr;
}

module.exports = { createManager, boot, HttpError };
