'use strict';
// Hermes Workspace (CommonJS, booted from server.js, singleton on globalThis.__hermesWorkspace).
// Proactive agent for the pinned "Main" session + marker protocol + auto-categorisation.
//
//  - A single 60 s tick (unref'd; a couple of tiny SQL queries) drives: interval wakes, goal-due
//    detection, retry of pending categorisation, pruning. No tick work when proactive is off.
//  - Signals from server/signals.js (camera.*, goal.*) are debounced/merged into ONE wake.
//  - Wakes respect quiet hours, a daily cap, a camera gap, and never start while Main has an active run.
//  - Each wake = a normal run through the run manager. The digest rides in the ephemeral
//    `instructions` (not stored in the transcript); the stored user text is a fixed tag line the UI hides
//    together with a "[[NOTHING]]" answer.
//  - Markers ([[GOAL_ADD …]] etc.) are parsed from the final text of EVERY completed run, validated,
//    applied once per run (ledger table) and audited. Never logs message content.
const core = require('./hermes-workspace-core');
const { createStore, ApiError } = require('./hermes-workspace-store');
const { createSharer, SNAPSHOT_FILE } = require('./hermes-workspace-share');

const MIN = 60 * 1000;
const WAKE_TITLE = '⏰ Workspace';

function defaultHermes(getConf) {
  async function call(method, path, body, timeoutMs = 10000) {
    const { baseUrl, key } = getConf();
    const res = await fetch(baseUrl + path, {
      method,
      headers: Object.assign({ authorization: `Bearer ${key}` }, body !== undefined ? { 'content-type': 'application/json' } : {}),
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(timeoutMs),
      cache: 'no-store',
    });
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch (_) { data = null; }
    return { status: res.status, ok: res.ok, data };
  }
  return {
    async createSession(title) {
      const r = await call('POST', '/api/sessions', { source: 'api_server', title });
      const id = r.ok && r.data && r.data.session && r.data.session.id;
      if (typeof id !== 'string') throw new Error('Gagal membuat sesi Hermes');
      return id;
    },
    async sessionExists(id) {
      const r = await call('GET', `/api/sessions/${encodeURIComponent(id)}`, undefined, 8000);
      if (r.status === 404) return false;
      if (!r.ok) throw new Error(`Hermes HTTP ${r.status}`);
      return true;
    },
    async deleteSession(id) { await call('DELETE', `/api/sessions/${encodeURIComponent(id)}`, undefined, 15000); },
    async pinSession(id) { await call('PATCH', `/api/sessions/${encodeURIComponent(id)}`, { pinned: true }, 8000); },
  };
}

const previewOf = (text) => String(text || '')
  .replace(/\[\[[^\]]*\]\]/g, ' ').replace(/```[\s\S]*?```/g, ' ').replace(/[*_`#>~|]/g, '').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
  .replace(/\s+/g, ' ').trim().slice(0, 140);

function createWorkspace(opts) {
  const db = opts.db;
  const runs = opts.runs; // run manager (start/listRuns/subscribe/subscribeFeed)
  const now = opts.now || (() => Date.now());
  const auditFn = opts.audit || (() => {});
  const log = opts.log || ((m) => console.log(`[hermes-workspace] ${m}`));
  const hermes = opts.hermes || defaultHermes(opts.getConf);
  const T = Object.assign({ tickMs: MIN, debounceMs: 30_000, catBackoffMs: 5 * MIN, catTimeoutMs: 60_000, utilRotateAfter: 30 }, opts.timing || {});
  const store = createStore(db);
  // Read-only markdown snapshot of goals/ideas for Hermes itself (only when a file path is given: production boot).
  const share = opts.snapshotFile ? createSharer({ store, file: opts.snapshotFile }) : null;
  // Media cleanup only runs when a Hermes home is passed (production boot) so tests never touch real files.
  const mediaHome = opts.mediaHome || null;
  const getCamera = opts.getCamera || (() => globalThis.__homeCamera || globalThis.__camera || null);

  let pending = []; // [{reason, at}]
  let debounceTimer = null;
  let tickTimer = null;
  let offSignal = null;
  let offFeed = null;
  let closed = false;
  let catBlockedUntil = 0;
  let catBusy = false;
  let mainCreating = null;
  const bootAt = now();
  const wakeRuns = new Set();
  // Messenger-style delivery: Web Push (optional) + a queue of "things that happened" the agent should tell about.
  const push = opts.push || null;
  const notes = []; // [{text, at}] consumed by the next wake
  const noteSeen = new Map(); // key -> at (dedupe)
  const NOTE_TTL = 24 * 3600 * 1000;
  let lastHealthAt = 0;
  let gwDown = 0;
  let gwWasDown = false;
  let jobSeen = null; // jobId -> finished_at (seeded on first poll so old runs are not announced)

  const audit = (action, detail) => { try { auditFn({ username: 'workspace', action, detail, category: 'hermes', severity: 'info' }); } catch (_) { /* best effort */ } };

  // ------------------------------------------------------------------ sessions
  async function ensureSession(kind) {
    const key = kind === 'main' ? 'mainSessionId' : 'utilSessionId';
    const st = store.getState();
    if (st[key]) {
      try { if (await hermes.sessionExists(st[key])) return st[key]; } catch (_) { return st[key]; /* gateway hiccup: keep id */ }
    }
    const id = await hermes.createSession(kind === 'main' ? 'Main' : 'Workspace · kategori');
    store.patchState({ [key]: id, ...(kind === 'util' ? { utilUses: 0 } : {}) });
    if (kind === 'main') { try { await hermes.pinSession(id); } catch (_) { /* cosmetic */ } audit('hermes.workspace.main.create', `session=${id}`); }
    return id;
  }
  function ensureMain() {
    if (!mainCreating) mainCreating = ensureSession('main').finally(() => { mainCreating = null; });
    return mainCreating;
  }
  const isMain = (id) => !!id && (id === store.getState().mainSessionId);
  const isHidden = (id) => !!id && (id === store.getState().utilSessionId);

  function activeIn(sessionId) {
    if (!sessionId) return null;
    try { return runs.listRuns({ activeOnly: true, sessionId })[0] || null; } catch (_) { return null; }
  }

  // ------------------------------------------------------------------ markers
  function applyOps(ops, runId) {
    const done = { goals: 0, tasks: 0, ideas: 0, updates: 0, failed: 0 };
    let lastGoal = null;
    for (const op of ops) {
      try {
        if (op.kind === 'GOAL_ADD') {
          const g = store.addGoal(op, { source: 'hermes', now: now() });
          lastGoal = g.id; done.goals++;
          audit('hermes.workspace.goal.add', `goal=${g.id} via=marker run=${runId} len=${op.title.length}`);
        } else if (op.kind === 'GOAL_UPDATE') {
          store.updateGoal(op.id, op.patch, now()); done.updates++;
          audit('hermes.workspace.goal.update', `goal=${op.id} fields=${Object.keys(op.patch).join(',')} via=marker run=${runId}`);
        } else if (op.kind === 'TASK_ADD') {
          const gid = op.goal === 'last' ? lastGoal : op.goal;
          if (!gid) throw new ApiError(400, 'goal tidak diketahui');
          const t = store.addTask(gid, op.title, now()); done.tasks++;
          audit('hermes.workspace.task.add', `task=${t.id} goal=${gid} via=marker run=${runId}`);
        } else if (op.kind === 'TASK_DONE') {
          store.updateTask(op.id, { done: true }, now()); done.updates++;
          audit('hermes.workspace.task.done', `task=${op.id} via=marker run=${runId}`);
        } else if (op.kind === 'IDEA_ADD') {
          const i = store.addIdea({ text: op.text }, { source: 'hermes', now: now() }); done.ideas++;
          audit('hermes.workspace.idea.add', `idea=${i.id} via=marker run=${runId} len=${op.text.length}`);
        }
      } catch (e) {
        done.failed++;
        audit('hermes.workspace.marker.rejected', `kind=${op.kind} run=${runId} reason=${String(e && e.message).slice(0, 80)}`);
      }
    }
    if (done.goals || done.ideas) scheduleCategorise();
    return done;
  }

  function finalOutput(runId) {
    let out = null;
    let failed = false;
    try {
      const sub = runs.subscribe(runId, 0, (ev) => {
        if (ev.type === 'run.completed') out = typeof ev.output === 'string' ? ev.output : '';
        else if (ev.type === 'run.failed' || ev.type === 'run.cancelled' || ev.type === 'run.interrupted') failed = true;
      });
      if (sub) sub.unsubscribe();
    } catch (_) { /* ignore */ }
    return failed ? null : out;
  }

  function addNote(key, text, { dedupeMs = 6 * 3600 * 1000 } = {}) {
    const t = now();
    const last = noteSeen.get(key);
    if (last && t - last < dedupeMs) return false;
    noteSeen.set(key, t);
    if (noteSeen.size > 200) for (const [k, at] of noteSeen) { if (t - at > 24 * 3600 * 1000) noteSeen.delete(k); }
    notes.push({ text: core.cleanText(text, 200), at: t });
    while (notes.length > 20) notes.shift();
    if (store.getSettings().eventAlerts) pushPending('event');
    return true;
  }

  function notifyPush(text, o = {}) {
    if (!push) return;
    try {
      const s = store.getSettings();
      if (!s.pushEnabled) return;
      const sid = o.sessionId || store.getState().mainSessionId;
      const generic = o.generic || 'Pesan baru dari Hermes';
      const body = s.pushPreview ? previewOf(text) || generic : generic;
      push.notify({ title: core.cleanText(o.title || 'Hermes', 60), body, url: sid ? `/hermes?session=${encodeURIComponent(sid)}` : '/hermes', tag: o.tag || 'hermes-main' })
        .then((r) => { if (r && (r.sent || r.removed)) audit('hermes.workspace.push', `sent=${r.sent} removed=${r.removed}`); })
        .catch(() => {});
    } catch (_) { /* best effort */ }
  }

  /** Called once for each finished run (feed run.done). Idempotent per run. */
  function onRunDone(run) {
    if (!run || !run.runId || store.isApplied(run.runId)) return;
    const isWake = wakeRuns.has(run.runId) || (run.title || '').startsWith(WAKE_TITLE);
    if (!isWake && !isMain(run.sessionId) && !isHidden(run.sessionId) && run.status !== 'cancelled') {
      // a long or failed task in another chat: Main tells the owner about it
      const dur = (run.lastEventAt || 0) - (run.startedAt || 0);
      const failed = run.status === 'failed';
      if (failed || dur >= 90_000) {
        const title = core.cleanText(run.title || 'tanpa judul', 60);
        addNote(`run:${run.runId}`, `Tugas di chat "${title}" ${failed ? 'GAGAL' : 'selesai'} (${Math.max(1, Math.round(dur / 60000))} mnt)`, { dedupeMs: NOTE_TTL });
      }
    }
    const output = finalOutput(run.runId);
    store.markApplied(run.runId, now());
    wakeRuns.delete(run.runId);
    const owned = !isWake && !isHidden(run.sessionId) && (run.title || '') !== `${WAKE_TITLE} · kategori` && run.status !== 'cancelled' && run.status !== 'interrupted';
    if (owned) {
      // the owner asked for this work: tell them when it is done/failed even if the portal is closed
      const label = core.cleanText(run.title || (isMain(run.sessionId) ? 'Main' : 'Chat Hermes'), 50);
      const vis = output == null ? '' : core.parseMarkers(output).visible;
      if (run.status === 'failed' || output == null) notifyPush('', { title: label, sessionId: run.sessionId, tag: `run-${run.sessionId}`, generic: 'Tugas gagal atau terhenti — buka untuk melihat' });
      else if (vis && !core.isNothing(output)) notifyPush(vis, { title: label, sessionId: run.sessionId, tag: `run-${run.sessionId}`, generic: 'Hermes selesai mengerjakan tugasmu' });
    }
    if (output == null) return;
    const parsed = core.parseMarkers(output);
    if (parsed.ops.length || parsed.rejected.length) {
      const d = applyOps(parsed.ops, run.runId);
      if (parsed.rejected.length) audit('hermes.workspace.marker.rejected', `run=${run.runId} count=${parsed.rejected.length}`);
      log(`markers applied run=${run.runId} ${JSON.stringify(d)}`);
      if (share) share.touch();
    }
    if (isWake && (run.title || '') !== `${WAKE_TITLE} · kategori` && !core.isNothing(output) && parsed.visible) {
      const st = store.getState();
      store.patchState({ unread: Math.min(99, st.unread + 1) });
      notifyPush(parsed.visible);
    }
  }

  // ------------------------------------------------------------------ wake
  function countToday(st) { return st.dayKey === core.wib(now()).day ? st.dayCount : 0; }

  function digestFor(reasons) {
    const st = store.getState();
    const since = st.lastWakeAt || 0;
    return core.buildDigest({
      now: now(),
      goals: store.listGoals({ includeClosed: false }),
      ideas: store.listIdeas().slice(0, 20),
      camera: store.cameraSince(Math.max(since, st.lastCameraSeen || 0, now() - 24 * 3600 * 1000)),
      sinceMs: since,
      signals: reasons,
      notes: notes.filter((n) => now() - n.at < NOTE_TTL).map((n) => n.text),
    });
  }

  /**
   * Try to wake the agent. reason: interval|camera|goal|manual. -> {started:boolean, why?:string, runId?}
   */
  async function wake(reason, { reasons, briefing } = {}) {
    if (closed) return { started: false, why: 'closed' };
    const s = store.getSettings();
    const st = store.getState();
    const main = st.mainSessionId;
    const busy = !!activeIn(main);
    const dec = core.wakeDecision(s, st, { now: now(), reason, mainBusy: busy });
    if (!dec.ok) return { started: false, why: dec.why };
    const dg = digestFor(reasons || [reason]);
    if (!dg.hasContent && reason !== 'manual' && reason !== 'briefing') {
      store.patchState({ lastCheckAt: now() });
      return { started: false, why: 'empty' };
    }
    let sid;
    try { sid = await ensureMain(); } catch (e) { return { started: false, why: 'gateway' }; }
    try {
      const out = await runs.start({
        sessionId: sid,
        message: briefing ? `${core.WAKE_PREFIX} Ringkasan ${briefing}` : `${core.WAKE_PREFIX} Pemicu: ${(reasons || [reason]).join(', ')}`,
        mode: 'auto',
        effort: 'low',
        title: WAKE_TITLE,
        instructions: `${briefing ? core.BRIEFING_RULES(briefing) : core.WORKSPACE_RULES}\n\nRingkasan data:\n${dg.text}`,
        userId: null,
        username: 'workspace',
      });
      wakeRuns.add(out.runId);
      notes.length = 0; // delivered to the agent in this wake
      const today = core.wib(now()).day;
      if (briefing) store.patchState({ briefDone: Object.assign({}, st.briefDone || {}, { [briefing]: today }) });
      store.patchState({
        dayKey: today, dayCount: countToday(st) + (briefing ? 0 : 1), lastWakeAt: now(), lastCheckAt: now(),
        lastCameraSeen: now(), lastWakeRunId: out.runId,
        ...(reason === 'camera' ? { lastCameraWakeAt: now() } : {}),
      });
      audit('hermes.workspace.wake', `reason=${(reasons || [reason]).join('+')} run=${out.runId} n=${countToday(store.getState())}`);
      return { started: true, runId: out.runId };
    } catch (e) {
      log(`wake failed: ${e && e.message}`);
      return { started: false, why: 'error' };
    }
  }

  function pushPending(reason) {
    pending.push({ reason, at: now() });
    if (pending.length > 50) pending = pending.slice(-50);
    armDebounce();
  }
  function armDebounce(ms = T.debounceMs) {
    if (closed) return;
    if (debounceTimer) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => { debounceTimer = null; void flushPending(); }, ms + 50);
    debounceTimer.unref?.();
  }
  async function flushPending() {
    const m = core.mergePending(pending, now(), T.debounceMs);
    pending = m.live;
    if (!m.fire) { if (pending.length) armDebounce(T.debounceMs); return; }
    const primary = m.reasons.includes('camera') ? 'camera' : m.reasons.includes('goal') ? 'goal' : m.reasons.includes('event') ? 'event' : m.reasons[0];
    const r = await wake(primary, { reasons: m.reasons });
    if (r.started || r.why !== 'busy') pending = [];
    else armDebounce(30_000); // Main busy: retry shortly, keep the merged reasons
  }

  function onSignalIn(sig) {
    if (closed || !sig || typeof sig.kind !== 'string') return;
    if (sig.kind.startsWith('camera.')) {
      const p = sig.payload || {};
      if (p.phase === 'end' || p.phase === 'stop' || p.type === 'end') return; // only the start of motion matters
      if (!store.getSettings().cameraAlerts) return;
      pushPending('camera');
    } else if (sig.kind.startsWith('goal.')) {
      pushPending('goal');
    }
  }

  // ------------------------------------------------------------------ categorisation
  function scheduleCategorise() {
    if (closed) return;
    const t = setTimeout(() => { void categorisePending(); }, 200);
    t.unref?.();
  }

  async function classify(text, categories) {
    let sid;
    const st = store.getState();
    if (st.utilSessionId && st.utilUses >= T.utilRotateAfter) {
      const old = st.utilSessionId;
      store.patchState({ utilSessionId: null, utilUses: 0 });
      hermes.deleteSession(old).catch(() => {});
    }
    sid = await ensureSession('util');
    store.patchState({ utilUses: store.getState().utilUses + 1 });
    const cats = categories.join(', ');
    const out = await runs.start({
      sessionId: sid,
      message: `Kategori yang tersedia: ${cats}.\nTeks: """${text.slice(0, 400)}"""\nBalas HANYA dengan satu nama kategori dari daftar.`,
      mode: 'auto',
      effort: 'minimal',
      title: `${WAKE_TITLE} · kategori`,
      instructions: 'Kamu pengklasifikasi singkat untuk portal. Jangan memakai tool apa pun. Balas hanya satu nama kategori persis seperti di daftar, tanpa teks lain.',
      userId: null,
      username: 'workspace',
    });
    const answer = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => { try { sub && sub.unsubscribe(); } catch (_) { /* ignore */ } reject(new Error('timeout')); }, T.catTimeoutMs);
      timer.unref?.();
      let sub = null;
      const finish = (v, err) => { clearTimeout(timer); try { sub && sub.unsubscribe(); } catch (_) { /* ignore */ } err ? reject(err) : resolve(v); };
      sub = runs.subscribe(out.runId, 0, (ev) => {
        if (ev.type === 'run.completed') finish(String(ev.output || ''));
        else if (ev.type === 'run.failed' || ev.type === 'run.cancelled' || ev.type === 'run.interrupted') finish('', new Error('run gagal'));
      });
      if (!sub) finish('', new Error('run hilang'));
      else if (sub.terminal) { /* terminal replayed synchronously above */ }
    });
    store.markApplied(out.runId, now());
    const norm = (x) => x.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
    const a = norm(answer);
    return categories.find((c) => norm(c) === a) || categories.find((c) => a && a.includes(norm(c)) && norm(c) !== 'lainnya') || null;
  }

  async function categorisePending() {
    if (closed || catBusy || now() < catBlockedUntil) return;
    const todo = store.pendingCategory(3);
    if (!todo.length) return;
    catBusy = true;
    try {
      const cats = store.getSettings().categories;
      for (const it of todo) {
        try {
          const c = await classify(it.text, cats);
          if (c) store.setCategory(it.kind, it.id, c, true);
          else store.setCategory(it.kind, it.id, 'Lainnya', false);
        } catch (e) {
          store.setCategory(it.kind, it.id, 'Lainnya', false);
          catBlockedUntil = now() + T.catBackoffMs;
          log(`categorise failed (${String(e && e.message).slice(0, 60)}); retry later`);
          break;
        }
      }
    } finally { catBusy = false; }
  }

  // ------------------------------------------------------------------ media cleanup
  const MEDIA_EVERY = 6 * 3600 * 1000;
  /** Delete (or with dryRun count) old Hermes media per settings. -> {deleted, freedMb, count, mb, ...}; never throws. */
  function cleanupMedia({ dryRun = false, auto = false } = {}) {
    if (!mediaHome) return { deleted: 0, freedMb: 0, count: 0, mb: 0, totalCount: 0, totalMb: 0, disabled: true };
    const s = store.getSettings();
    const r = require('./hermes-media-cleanup').run(mediaHome, { retentionDays: s.mediaRetentionDays, maxMb: s.mediaMaxMb, dryRun });
    if (!dryRun) {
      store.patchState({ lastMediaCleanupAt: now(), lastMediaCleanupFreed: r.freedMb });
      if (r.deleted) audit('hermes.media.cleanup', `${auto ? 'auto' : 'manual'} count=${r.deleted} mb=${r.freedMb}`);
    }
    return r;
  }

  // ------------------------------------------------------------------ health / cron watch
  async function defaultJobs() {
    const { client } = require('./hermes-webapp-client');
    const r = await client().call({ method: 'GET', path: '/api/jobs' });
    return r.status === 200 && r.body && Array.isArray(r.body.jobs) ? r.body.jobs : null;
  }
  async function gatewayOk() {
    if (opts.gatewayOk) return opts.gatewayOk();
    if (!opts.getConf) return true;
    try {
      const { baseUrl, key } = opts.getConf();
      const r = await fetch(`${baseUrl}/api/sessions?limit=1`, { headers: { authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(6000), cache: 'no-store' });
      return r.ok;
    } catch (_) { return false; }
  }
  async function healthCheck() {
    if (!store.getSettings().eventAlerts) return;
    try {
      const free = opts.freeGb ? opts.freeGb() : (() => { const sf = require('fs').statfsSync(process.platform === 'win32' ? `${process.env.SystemDrive || 'C:'}\\` : '/'); return (sf.bavail * sf.bsize) / 2 ** 30; })();
      if (free < 5) addNote('disk', `Ruang disk laptop server tinggal ${free.toFixed(1)} GB`, { dedupeMs: 12 * 3600 * 1000 });
    } catch (_) { /* optional */ }
    const up = await gatewayOk();
    if (!up) { if (++gwDown === 2) { gwWasDown = true; } } else {
      if (gwWasDown) addNote('gw-up', 'Hermes sempat tidak bisa dihubungi, sekarang sudah normal lagi', { dedupeMs: 3600 * 1000 });
      gwDown = 0; gwWasDown = false;
    }
    if (!up) return;
    try {
      const jobs = opts.listJobs ? await opts.listJobs() : opts.getConf ? await defaultJobs() : null;
      if (!jobs) return;
      const first = jobSeen === null;
      if (first) jobSeen = new Map();
      for (const j of jobs) {
        const ex = j && j.latest_execution;
        const fin = ex && (ex.finished_at || ex.started_at);
        if (!j || !j.id || !fin) continue;
        const prev = jobSeen.get(j.id);
        jobSeen.set(j.id, fin);
        if (first || prev === fin) continue;
        const bad = ex.status && !/^(ok|success|succeeded|completed|done)$/i.test(String(ex.status));
        addNote(`job:${j.id}:${fin}`, `Tugas terjadwal "${core.cleanText(j.name || j.id, 60)}" ${bad ? `gagal (${core.cleanText(ex.status, 20)})` : 'baru saja berjalan'}`, { dedupeMs: NOTE_TTL });
      }
    } catch (_) { /* cron optional */ }
  }

  // ------------------------------------------------------------------ tick
  async function tick() {
    if (closed) return;
    try {
      const s = store.getSettings();
      const st = store.getState();
      const t = now();
      if (store.pendingCategory(1).length) void categorisePending();
      if (t - lastHealthAt >= 5 * MIN) { lastHealthAt = t; void healthCheck(); }
      const bk = core.briefingDue(s, st, t);
      if (bk) await wake('briefing', { reasons: ['briefing'], briefing: bk });
      if (mediaHome && s.mediaCleanupEnabled && t - (st.lastMediaCleanupAt || 0) >= MEDIA_EVERY) cleanupMedia({ auto: true });
      // goal due -> signal once per goal per day (outside quiet hours only, so it is retried after)
      if (s.proactiveEnabled && !core.inQuietHours(t, s)) {
        const due = store.dueGoalsToNotify(t);
        if (due.length) { store.markDueNotified(due.map((g) => g.id), core.wib(t).day); pushPending('goal'); }
      }
      if (s.proactiveEnabled && !pending.length) {
        const at = core.nextWakeAt(s, { bootAt, ...st }, t);
        if (at != null && at <= t) await wake('interval');
      }
      if (t - bootAt > 0 && Math.random() < 0.02) store.pruneApplied(t - 30 * 24 * 3600 * 1000);
    } catch (e) { log(`tick failed: ${e && e.message}`); }
  }

  // ------------------------------------------------------------------ status for the UI
  function status() {
    const s = store.getSettings();
    const st = store.getState();
    const t = now();
    const w = core.wib(t);
    const run = activeIn(st.mainSessionId);
    let overdue = 0;
    let dueToday = 0;
    for (const g of store.listGoals({ includeClosed: false })) {
      const d = core.goalDueState(g, w);
      if (d === 'overdue') overdue++; else if (d === 'today') dueToday++;
    }
    let cam = { available: store.cameraAvailable(), armed: null };
    try {
      const c = getCamera();
      if (c && typeof c.status === 'function') { const x = c.status(); cam.armed = x && typeof x.armed === 'boolean' ? x.armed : null; }
    } catch (_) { /* optional */ }
    const next = s.proactiveEnabled ? core.nextWakeAt(s, { bootAt, ...st }, t) : null;
    return {
      mainSessionId: st.mainSessionId,
      hiddenSessionIds: [st.utilSessionId].filter(Boolean),
      unread: st.unread,
      running: !!run,
      runningStatus: run ? run.status : null,
      runningTitle: run ? run.title || null : null,
      proactiveEnabled: s.proactiveEnabled,
      nextWakeAt: next,
      lastWakeAt: st.lastWakeAt || null,
      dayCount: countToday(st),
      dailyCap: s.dailyCap,
      quietNow: core.inQuietHours(t, s),
      goalsOverdue: overdue,
      goalsDueToday: dueToday,
      camera: cam,
      now: t,
    };
  }

  function boot() {
    if (tickTimer) return;
    store.patchState({}); // materialise defaults
    if (!store.getState().settingsV2) { // one-time: the old 60 min / 6 per day defaults were too quiet for a chat-like agent
      const cur = store.getSettings();
      const patch = {};
      if (cur.intervalMin === 60) patch.intervalMin = 30;
      if (cur.dailyCap === 6) patch.dailyCap = 12;
      if (Object.keys(patch).length) { try { store.putSettings(patch); } catch (_) { /* ignore */ } }
      store.patchState({ settingsV2: true });
    }
    offSignal = require('./signals').onSignal(onSignalIn);
    try {
      const sub = runs.subscribeFeed((m) => {
        if (m && m.type === 'approval.pending' && m.run && !isHidden(m.run.sessionId)) {
          const k = `appr:${m.run.runId}`;
          if (!noteSeen.has(k)) { noteSeen.set(k, now()); notifyPush('', { title: core.cleanText(m.run.title || 'Hermes', 50), sessionId: m.run.sessionId, tag: `appr-${m.run.sessionId}`, generic: 'Hermes menunggu persetujuanmu untuk melanjutkan' }); }
        }
        if (m && m.type === 'run.done') { try { onRunDone(m.run); } catch (e) { log(`onRunDone failed: ${e && e.message}`); } }
      });
      offFeed = sub.unsubscribe;
    } catch (e) { log(`feed subscribe failed: ${e && e.message}`); }
    tickTimer = setInterval(() => { void tick(); }, T.tickMs);
    tickTimer.unref?.();
  }

  function shutdown() {
    closed = true;
    if (tickTimer) clearInterval(tickTimer);
    if (debounceTimer) clearTimeout(debounceTimer);
    if (share) share.close();
    if (offSignal) offSignal();
    if (offFeed) offFeed();
    tickTimer = debounceTimer = null;
  }

  return {
    store, share, push, addNote, healthCheck, notifyPush, boot, shutdown, status, wake, tick, ensureMain, isMain, isHidden, onRunDone, onSignalIn, applyOps,
    categorisePending, scheduleCategorise, flushPending, ApiError, cleanupMedia, mediaHome, getCamera,
    _pending: () => pending,
  };
}

/** Production wiring. A failure here must never take the portal down (server.js wraps in try/catch). */
function boot() {
  if (globalThis.__hermesWorkspace) return globalThis.__hermesWorkspace;
  const common = require('./common');
  const { readConf } = require('./hermes-conf');
  const runs = require('./hermes-runs').boot();
  const db = common.openDb();
  let push = null;
  try { push = require('./hermes-push').createPush({ db, dataDir: require('path').join(process.cwd(), 'data'), log: (m) => console.log(`[hermes-push] ${m}`) }); } catch (e) { console.log(`[hermes-workspace] push disabled: ${e && e.message}`); }
  const ws = createWorkspace({ db, push, runs, getConf: readConf, audit: (e) => common.audit(e), snapshotFile: require('path').join(process.cwd(), 'data', SNAPSHOT_FILE), mediaHome: require('./hermes-conf').hermesHome() });
  globalThis.__hermesWorkspace = ws;
  ws.boot();
  if (ws.share) ws.share.touch();
  return ws;
}

module.exports = { createWorkspace, boot, WAKE_TITLE };
