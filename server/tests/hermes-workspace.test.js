'use strict';
// Run: node --test server/tests/hermes-workspace.test.js
// Pure logic (markers, digest, quiet hours, cap, debounce) + store/scheduler against a THROWAWAY sqlite
// file and a fake run manager. Never touches data/home.db or the real Hermes gateway.
const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('os');
const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');
const core = require('../hermes-workspace-core');
const { createWorkspace } = require('../hermes-workspace');
const api = require('../hermes-workspace-api');

// 2026-11-29 12:00 WIB = 05:00 UTC
const NOON = Date.UTC(2026, 10, 29, 5, 0);
const at = (h, m = 0) => NOON + ((h - 12) * 60 + m) * 60 * 1000;

test('markers: parse, strip, validate', () => {
  const r = core.parseMarkers('Siap.\n[[GOAL_ADD title=Beli susu bayi category=Rumah due=2026-12-01]]\n[[TASK_ADD goal=last title="cek harga"]]\nSelesai.');
  assert.equal(r.ops.length, 2);
  assert.deepEqual(r.ops[0], { kind: 'GOAL_ADD', title: 'Beli susu bayi', category: 'Rumah', due: '2026-12-01', notes: '', priority: 2 });
  assert.deepEqual(r.ops[1], { kind: 'TASK_ADD', goal: 'last', title: 'cek harga' });
  assert.equal(r.visible, 'Siap.\n\nSelesai.');
  assert.ok(!r.visible.includes('[['));
});

test('markers: invalid input rejected, code blocks ignored, cap enforced', () => {
  assert.equal(core.parseMarkers('[[GOAL_ADD title=x due=2026-02-31]]').ops.length, 0);
  assert.equal(core.parseMarkers('[[GOAL_UPDATE id=abc status=done]]').rejected.length, 1);
  assert.equal(core.parseMarkers('[[GOAL_UPDATE id=3 status=bogus]]').rejected.length, 1);
  assert.equal(core.parseMarkers('[[GOAL_UPDATE id=3]]').rejected.length, 1);
  assert.equal(core.parseMarkers('[[IDEA_ADD text=]]').rejected.length, 1);
  const fenced = core.parseMarkers('contoh:\n```\n[[GOAL_ADD title=jangan]]\n```\n`[[IDEA_ADD text=x]]`');
  assert.equal(fenced.ops.length, 0);
  const many = core.parseMarkers(Array.from({ length: 14 }, (_, i) => `[[IDEA_ADD text=ide ${i}]]`).join('\n'));
  assert.equal(many.ops.length, 10);
  assert.equal(many.rejected.length, 4);
  const long = core.parseMarkers(`[[GOAL_ADD title=${'a'.repeat(400)}]]`);
  assert.equal(long.ops[0].title.length, 120);
  const upd = core.parseMarkers('[[GOAL_UPDATE id=7 status=done]]');
  assert.deepEqual(upd.ops[0], { kind: 'GOAL_UPDATE', id: 7, patch: { status: 'done' } });
});

test('[[NOTHING]] suppression', () => {
  assert.equal(core.isNothing('[[NOTHING]]'), true);
  assert.equal(core.isNothing('  [[NOTHING]]\n'), true);
  assert.equal(core.isNothing('[[NOTHING]] [[IDEA_ADD text=a]]'), true);
  assert.equal(core.isNothing('Ada tenggat besok. [[NOTHING]]'), false);
  assert.equal(core.isNothing('Halo'), false);
});

test('quiet hours incl. wrap past midnight and disabled', () => {
  const s = core.DEFAULT_SETTINGS; // 22:00-06:00
  assert.equal(core.inQuietHours(at(23), s), true);
  assert.equal(core.inQuietHours(at(5, 59), s), true);
  assert.equal(core.inQuietHours(at(6), s), false);
  assert.equal(core.inQuietHours(at(12), s), false);
  assert.equal(core.inQuietHours(at(22), s), true);
  assert.equal(core.inQuietHours(at(23), { ...s, quietEnabled: false }), false);
  assert.equal(core.inQuietHours(at(13), { ...s, quietStart: '12:00', quietEnd: '14:00' }), true);
});

test('wake decision: busy, off, quiet, camera exception, daily cap, camera gap', () => {
  const s = core.DEFAULT_SETTINGS;
  const st = { dayKey: '', dayCount: 0, lastCameraWakeAt: 0 };
  assert.deepEqual(core.wakeDecision(s, st, { now: at(12), reason: 'interval', mainBusy: true }), { ok: false, why: 'busy' });
  assert.equal(core.wakeDecision({ ...s, proactiveEnabled: false }, st, { now: at(12), reason: 'interval' }).why, 'off');
  assert.equal(core.wakeDecision(s, st, { now: at(23), reason: 'interval' }).why, 'quiet');
  assert.equal(core.wakeDecision(s, st, { now: at(23), reason: 'camera' }).why, 'quiet');
  assert.equal(core.wakeDecision({ ...s, cameraAlertsInQuiet: true }, st, { now: at(23), reason: 'camera' }).ok, true);
  assert.equal(core.wakeDecision({ ...s, cameraAlerts: false }, st, { now: at(12), reason: 'camera' }).why, 'camera_off');
  const full = { dayKey: '2026-11-29', dayCount: s.dailyCap, lastCameraWakeAt: 0 };
  assert.equal(core.wakeDecision(s, full, { now: at(12), reason: 'goal' }).why, 'cap');
  assert.equal(core.wakeDecision(s, { ...full, dayKey: '2026-11-28' }, { now: at(12), reason: 'goal' }).ok, true); // new day resets
  assert.equal(core.wakeDecision(s, { ...st, lastCameraWakeAt: at(11, 55) }, { now: at(12), reason: 'camera' }).why, 'camera_gap');
  assert.equal(core.wakeDecision(s, full, { now: at(12), reason: 'manual' }).ok, true);
});

test('debounce merges bursts into one wake', () => {
  const t0 = NOON;
  const p = [{ reason: 'camera', at: t0 }, { reason: 'camera', at: t0 + 5000 }, { reason: 'goal', at: t0 + 8000 }];
  assert.equal(core.mergePending(p, t0 + 20_000, 30_000).fire, false); // newest still inside the window
  const m = core.mergePending(p, t0 + 40_000, 30_000);
  assert.equal(m.fire, true);
  assert.deepEqual(m.reasons.sort(), ['camera', 'goal']);
  assert.equal(core.mergePending(p, t0 + 31 * 60_000, 30_000).fire, false); // stale entries dropped
  assert.equal(core.mergePending([], t0, 30_000).fire, false);
});

test('next interval wake skips quiet hours', () => {
  const s = core.DEFAULT_SETTINGS;
  assert.equal(core.nextWakeAt({ ...s, proactiveEnabled: false }, {}, NOON), null);
  assert.equal(core.nextWakeAt(s, { lastWakeAt: NOON }, NOON), NOON + s.intervalMin * 60 * 1000);
  const t = core.nextWakeAt(s, { lastWakeAt: at(21, 30) }, at(21, 30));
  assert.equal(core.inQuietHours(t, s), false);
  assert.ok(t >= at(6));
});

test('settings validation', () => {
  const s = core.normalizeSettings({ intervalMin: 5, dailyCap: 999, categories: ['Kerja', 'kerja', ' <b>x</b> '], quietStart: '21:30' });
  assert.equal(s.intervalMin, 15);
  assert.equal(s.dailyCap, 50);
  assert.equal(s.quietStart, '21:30');
  assert.ok(s.categories.includes('Lainnya'));
  assert.equal(s.categories.filter((c) => c.toLowerCase() === 'kerja').length, 1);
  assert.throws(() => core.normalizeSettings({ quietEnd: '25:00' }), /HH:MM/);
});

test('digest content and emptiness', () => {
  const goals = [
    { id: 1, title: 'Bayar listrik', category: 'Rumah', status: 'todo', due: '2026-11-28', done: 0, total: 0 },
    { id: 2, title: 'Laporan', category: 'Kerja', status: 'doing', due: '2026-11-29', done: 1, total: 3 },
    { id: 3, title: 'Lama', category: '', status: 'done', due: '2026-11-01', done: 0, total: 0 },
    { id: 4, title: 'Nanti', category: '', status: 'todo', due: '2026-12-25', done: 0, total: 0 },
  ];
  const d = core.buildDigest({ now: NOON, goals, ideas: [{ id: 9, text: 'Ide baru', category: 'Pribadi', created_at: NOON - 1000 }, { id: 8, text: 'Lawas', created_at: 1 }], camera: { count: 3, lastAt: NOON - 600000, lastType: 'motion' }, sinceMs: NOON - 3600000, signals: ['camera'] });
  assert.equal(d.hasContent, true);
  assert.match(d.text, /LEWAT tenggat \(1\)/);
  assert.match(d.text, /#1 Bayar listrik/);
  assert.match(d.text, /hari ini \(1\)[\s\S]*#2 Laporan[^\n]*1\/3 langkah/);
  assert.match(d.text, /Ide baru \(1\)[\s\S]*Ide baru/);
  assert.doesNotMatch(d.text, /Lawas|Lama|Nanti/);
  assert.match(d.text, /Kamera rumah: 3 kejadian/);
  assert.match(d.text, /Minggu, 2026-11-29 12:00 WIB/);
  const e = core.buildDigest({ now: NOON, goals: [goals[2], goals[3]], ideas: [], camera: null });
  assert.equal(e.hasContent, false);
});

// ------------------------------------------------------------------ scheduler against fakes
function setup(extra = {}) {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'hws-')), 'ws.db');
  const db = new DatabaseSync(file);
  let t = extra.now || NOON;
  const started = [];
  const audits = [];
  let activeInMain = false;
  const outputs = new Map();
  const runs = {
    listRuns: ({ sessionId }) => (activeInMain && sessionId === 'main-1' ? [{ runId: 'x', status: 'running' }] : []),
    start: async (i) => { const runId = `run_${started.length + 1}`; started.push({ ...i, runId }); return { runId, sessionId: i.sessionId, status: 'running', mode: 'start' }; },
    subscribe: (runId, _a, cb) => { const o = outputs.get(runId); if (o != null) cb({ type: 'run.completed', output: o }); return { unsubscribe() {}, terminal: true }; },
    subscribeFeed: () => ({ unsubscribe() {} }),
  };
  const hermes = { createSession: async (title) => (title === 'Main' ? 'main-1' : 'util-1'), sessionExists: async () => true, deleteSession: async () => {}, pinSession: async () => {} };
  const ws = createWorkspace({ db, runs, hermes, audit: (e) => audits.push(e), now: () => t, log: () => {}, getCamera: () => null, push: extra.push, timing: { debounceMs: 50, catTimeoutMs: 300 } });
  return { ws, db, started, audits, outputs, setBusy: (v) => { activeInMain = v; }, advance: (ms) => { t += ms; }, setNow: (v) => { t = v; } };
}

test('store + api: goals/ideas CRUD, validation, progress, promote', async () => {
  const { ws } = setup();
  const call = (method, segments, body, query = {}) => api.handle(ws, { method, segments, query, body });
  let r = await call('POST', ['goals'], { title: 'Olahraga rutin', category: 'Kesehatan', due: '2026-12-05' });
  assert.equal(r.status, 200);
  const gid = r.body.goal.id;
  assert.equal(r.body.goal.cat_state, 'manual');
  assert.equal((await call('POST', ['goals'], { title: '' })).status, 400);
  assert.equal((await call('POST', ['goals'], { title: 'x', due: 'besok' })).status, 400);
  await call('POST', ['goals', gid, 'tasks'], { title: 'Beli sepatu' });
  r = await call('POST', ['goals', gid, 'tasks'], { title: 'Daftar gym' });
  const t1 = r.body.goal.tasks[0].id;
  r = await call('PATCH', ['tasks', t1], { done: true });
  assert.equal(r.body.goal.progress, 50);
  r = await call('PATCH', ['goals', gid], { status: 'doing' });
  assert.equal(r.body.goal.status, 'doing');
  assert.equal((await call('PATCH', ['goals', gid], { status: 'weird' })).status, 400);
  assert.equal((await call('PATCH', ['goals', 99999], { status: 'done' })).status, 404);
  r = await call('POST', ['ideas'], { text: 'Bikin aplikasi catatan suara' });
  assert.equal(r.body.idea.cat_state, 'pending');
  const iid = r.body.idea.id;
  r = await call('POST', ['ideas', iid, 'promote']);
  assert.equal(r.body.goal.title, 'Bikin aplikasi catatan suara');
  r = await call('POST', ['ideas', iid, 'promote']);
  assert.equal((await call('GET', ['ideas'], undefined, { q: 'catatan' })).body.ideas.length, 1);
  assert.equal((await call('GET', ['ideas'], undefined, { q: '%' })).body.ideas.length, 0);
  assert.equal((await call('PUT', ['settings'], { dailyCap: 'abc' })).status, 200);
  assert.equal((await call('PUT', ['settings'], { quietStart: 'x' })).status, 400);
  assert.equal((await call('GET', ['nope'])).status, 404);
  assert.equal((await call('DELETE', ['goals', gid])).status, 200);
  assert.equal((await call('GET', ['gallery'])).body.available, false); // camera table absent -> tolerated
});

test('markers from a finished run are applied once and audited', () => {
  const { ws, outputs, audits } = setup();
  outputs.set('run_a', 'Oke!\n[[GOAL_ADD title=Servis motor category=Rumah]]\n[[TASK_ADD goal=last title=Telepon bengkel]]\n[[IDEA_ADD text=Kebun vertikal]]');
  ws.onRunDone({ runId: 'run_a', sessionId: 's', title: 'chat' });
  ws.onRunDone({ runId: 'run_a', sessionId: 's', title: 'chat' }); // duplicate feed message
  const goals = ws.store.listGoals();
  assert.equal(goals.length, 1);
  assert.equal(goals[0].tasks.length, 1);
  assert.equal(goals[0].source, 'hermes');
  assert.equal(ws.store.listIdeas().length, 1);
  assert.ok(audits.some((a) => a.action === 'hermes.workspace.goal.add'));
  assert.ok(!audits.some((a) => /Servis|Kebun/.test(a.detail || '')), 'no content in audit');
  assert.equal(ws.store.getState().unread, 0); // normal chat run is not "proactive"
});

test('wake: digest goes to instructions, NOTHING suppressed, text raises unread', async () => {
  const { ws, started, outputs } = setup();
  ws.store.addGoal({ title: 'Bayar pajak', due: '2026-11-28', category: 'Keuangan' });
  const r = await ws.wake('interval');
  assert.equal(r.started, true);
  assert.equal(started.length, 1);
  assert.equal(started[0].sessionId, 'main-1');
  assert.match(started[0].message, /^⏰ \[Workspace\]/);
  assert.match(started[0].instructions, /LEWAT tenggat/);
  assert.match(started[0].instructions, /\[\[NOTHING\]\]/);
  assert.equal(started[0].title, '⏰ Workspace');
  outputs.set(r.runId, '[[NOTHING]]');
  ws.onRunDone({ runId: r.runId, sessionId: 'main-1', title: '⏰ Workspace' });
  assert.equal(ws.store.getState().unread, 0);
  const r2 = await ws.wake('interval');
  outputs.set(r2.runId, 'Pajak sudah lewat tenggat, mau dijadwalkan ulang?');
  ws.onRunDone({ runId: r2.runId, sessionId: 'main-1', title: '⏰ Workspace' });
  assert.equal(ws.store.getState().unread, 1);
  assert.equal(ws.status().dayCount, 2);
});

test('wake: empty digest skipped, quiet hours, daily cap, busy Main', async () => {
  const { ws, started, setBusy, setNow } = setup();
  assert.equal((await ws.wake('interval')).why, 'empty');
  ws.store.addGoal({ title: 'Mendesak', due: '2026-11-29' });
  setBusy(true);
  await ws.ensureMain();
  assert.equal((await ws.wake('interval')).why, 'busy');
  setBusy(false);
  setNow(at(23));
  assert.equal((await ws.wake('interval')).why, 'quiet');
  setNow(at(13));
  ws.store.putSettings({ dailyCap: 2 });
  assert.equal((await ws.wake('interval')).started, true);
  assert.equal((await ws.wake('goal')).started, true);
  assert.equal((await ws.wake('interval')).why, 'cap');
  assert.equal(started.length, 2);
});

test('signals are debounced into a single camera wake and respect settings', async () => {
  const { ws, started, advance } = setup();
  await ws.ensureMain();
  ws.store.addGoal({ title: 'Ada', due: '2026-11-29' });
  ws.onSignalIn({ kind: 'camera.motion', payload: {} });
  ws.onSignalIn({ kind: 'camera.motion', payload: {} });
  ws.onSignalIn({ kind: 'camera.motion', payload: { phase: 'end' } }); // ignored
  ws.onSignalIn({ kind: 'other.thing', payload: {} }); // ignored
  assert.equal(ws._pending().length, 2);
  advance(60_000); // fake clock: let the debounce window elapse
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(started.length, 1);
  assert.match(started[0].message, /camera/);
  ws.store.putSettings({ cameraAlerts: false });
  ws.onSignalIn({ kind: 'camera.motion', payload: {} });
  assert.equal(ws._pending().length, 0);
  ws.shutdown();
});

test('categorisation picks a listed category and falls back safely', async () => {
  const { ws, started, outputs } = setup();
  const i = ws.store.addIdea({ text: 'Beli kopi arabika' });
  const j = ws.store.addIdea({ text: 'Apa saja' });
  const origStart = null;
  void origStart;
  // answer by run order: first idea -> "Rumah", second -> garbage
  const answers = ['Rumah', 'zzz tidak jelas'];
  const orig = ws;
  const p = orig.categorisePending();
  // the fake subscribe reads outputs when called; prefill both anticipated run ids
  outputs.set('run_1', answers[0]);
  outputs.set('run_2', answers[1]);
  await p;
  assert.equal(started.length, 2);
  assert.equal(started[0].effort, 'minimal');
  assert.equal(ws.store.getIdea(i.id).category, 'Rumah');
  assert.equal(ws.store.getIdea(i.id).cat_state, 'ai');
  assert.equal(ws.store.getIdea(j.id).category, 'Lainnya');
  assert.equal(ws.store.getIdea(j.id).cat_tries, 1); // retried later
});

test('briefing: due once per day inside the window, sent even with an empty digest, not counted in the cap', async () => {
  const { ws, started, setNow } = setup();
  const s = core.DEFAULT_SETTINGS;
  assert.equal(core.briefingDue(s, {}, at(7, 5)), 'pagi');
  assert.equal(core.briefingDue(s, {}, at(11)), null); // window (3 h) passed
  assert.equal(core.briefingDue(s, {}, at(20, 31)), 'malam');
  assert.equal(core.briefingDue({ ...s, briefingEnabled: false }, {}, at(7, 5)), null);
  setNow(at(7, 5));
  const r = await ws.wake('briefing', { reasons: ['briefing'], briefing: 'pagi' });
  assert.equal(r.started, true);
  assert.match(started[0].instructions, /ringkasan pagi/);
  assert.doesNotMatch(started[0].instructions, /balas PERSIS/);
  assert.equal(ws.status().dayCount, 0);
  assert.equal(core.briefingDue(s, ws.store.getState(), at(7, 6)), null); // done today
  assert.equal(core.briefingDue(s, ws.store.getState(), at(20, 31)), 'malam');
});

test('events: notes reach the next wake once, dedupe, long/failed runs elsewhere become notes', async () => {
  const { ws, started, setNow } = setup();
  await ws.ensureMain();
  assert.equal(ws.addNote('disk', 'Ruang disk tinggal 3.1 GB'), true);
  assert.equal(ws.addNote('disk', 'Ruang disk tinggal 3.0 GB'), false);
  ws.onRunDone({ runId: 'r_long', sessionId: 'other', title: 'Riset harga', status: 'completed', startedAt: 0, lastEventAt: 5 * 60_000 });
  ws.onRunDone({ runId: 'r_short', sessionId: 'other', title: 'Halo', status: 'completed', startedAt: 0, lastEventAt: 4000 });
  ws.onRunDone({ runId: 'r_bad', sessionId: 'other', title: 'Backup', status: 'failed', startedAt: 0, lastEventAt: 3000 });
  setNow(at(13));
  const r = await ws.wake('event', { reasons: ['event'] });
  assert.equal(r.started, true);
  const ins = started[started.length - 1].instructions;
  assert.match(ins, /Kejadian terbaru/);
  assert.match(ins, /3\.1 GB/);
  assert.match(ins, /Riset harga" selesai/);
  assert.match(ins, /Backup" GAGAL/);
  assert.doesNotMatch(ins, /"Halo"/);
  ws.store.putSettings({ eventAlerts: false });
  assert.equal((await ws.wake('event', { reasons: ['event'] })).why, 'event_off');
});

test('push: a visible proactive answer notifies subscribers (preview optional); NOTHING and off do not', async () => {
  const sent = [];
  const push = { notify: async (p) => { sent.push(p); return { sent: 1, removed: 0 }; } };
  const { ws, outputs, setNow } = setup({ push });
  setNow(at(13));
  ws.store.addGoal({ title: 'Mendesak', due: '2026-11-29' });
  let r = await ws.wake('interval');
  outputs.set(r.runId, '**Pajak** sudah lewat tenggat.' + String.fromCharCode(10) + '[[GOAL_UPDATE id=1 status=doing]]');
  ws.onRunDone({ runId: r.runId, sessionId: 'main-1', title: '⏰ Workspace' });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].body, 'Pajak sudah lewat tenggat.');
  assert.match(sent[0].url, /^\/hermes\?session=main-1$/);
  r = await ws.wake('interval');
  outputs.set(r.runId, '[[NOTHING]]');
  ws.onRunDone({ runId: r.runId, sessionId: 'main-1', title: '⏰ Workspace' });
  assert.equal(sent.length, 1);
  ws.store.putSettings({ pushPreview: false });
  r = await ws.wake('interval');
  outputs.set(r.runId, 'Rahasia isi pesan');
  ws.onRunDone({ runId: r.runId, sessionId: 'main-1', title: '⏰ Workspace' });
  assert.equal(sent.length, 2);
  assert.doesNotMatch(sent[1].body, /Rahasia/);
  ws.store.putSettings({ pushEnabled: false });
  r = await ws.wake('interval');
  outputs.set(r.runId, 'Lagi');
  ws.onRunDone({ runId: r.runId, sessionId: 'main-1', title: '⏰ Workspace' });
  assert.equal(sent.length, 2);
});

test('push subscriptions: endpoint validation and storage (no network)', async () => {
  const { createPush } = require('../hermes-push');
  const db = new DatabaseSync(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'hpush-')), 'p.db'));
  const calls = [];
  const fake = { generateVAPIDKeys: () => ({ publicKey: 'PUB', privateKey: 'PRIV' }), sendNotification: async (sub, body) => { calls.push({ sub, body }); if (sub.endpoint.includes('dead')) { const e = new Error('gone'); e.statusCode = 410; throw e; } } };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hpushk-'));
  const p = createPush({ db, dataDir: dir, webpush: fake });
  const keys = { p256dh: 'A'.repeat(40), auth: 'B'.repeat(20) };
  assert.throws(() => p.subscribe({ endpoint: 'http://fcm.googleapis.com/x', keys }), /tidak valid/);
  assert.throws(() => p.subscribe({ endpoint: 'https://evil.example.com/x', keys }), /tidak valid/);
  assert.throws(() => p.subscribe({ endpoint: 'https://127.0.0.1/x', keys }), /tidak valid/);
  assert.throws(() => p.subscribe({ endpoint: 'https://fcm.googleapis.com/x', keys: { p256dh: 'bad', auth: 'bad' } }), /tidak valid/);
  p.subscribe({ endpoint: 'https://fcm.googleapis.com/fcm/send/ok', keys }, 'UA');
  p.subscribe({ endpoint: 'https://fcm.googleapis.com/fcm/send/dead', keys });
  assert.equal(p.count(), 2);
  assert.equal(p.publicKey(), 'PUB');
  assert.ok(fs.existsSync(path.join(dir, 'push-vapid.json')));
  const r = await p.notify({ title: 'T', body: 'x'.repeat(500), url: 'https://evil.example/' });
  assert.deepEqual(r, { sent: 1, removed: 1 });
  assert.equal(p.count(), 1);
  const body = JSON.parse(calls[0].body);
  assert.equal(body.url, '/hermes'); // absolute URLs are refused
  assert.ok(body.body.length <= 220);
});
