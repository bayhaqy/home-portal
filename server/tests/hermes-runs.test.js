'use strict';
// Run: node --test server/tests/hermes-runs.test.js
// Manager logic against a fake gateway and a THROWAWAY sqlite file (never data/home.db). No Hermes tokens.
const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('os');
const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');
const { createManager } = require('../hermes-runs');
const { createFake } = require('./fake-hermes');

const FAST = {
  maxActiveGlobal: 1000,
  deltaFlushMs: 10, pollMs: 150, pollQueuedMs: 80, idleCheckMs: 50, idleAbortMs: 5000,
  backoffMs: [20, 40], pollTerminalGraceMs: 120, approvalSettleFallbackMs: 300,
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 4000, what = 'condition') {
  const t0 = Date.now();
  for (;;) {
    const v = fn();
    if (v) return v;
    if (Date.now() - t0 > ms) throw new Error(`timeout waiting for ${what}`);
    await sleep(15);
  }
}

async function setup(name, { dbFile, timing } = {}) {
  const fake = createFake();
  const baseUrl = await fake.listen();
  const file = dbFile || path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'hruns-')), `${name}.db`);
  const audits = [];
  const mk = () => {
    const db = new DatabaseSync(file);
    db.exec('PRAGMA journal_mode=WAL;');
    return createManager({ db, getConf: () => ({ baseUrl, key: fake.KEY }), audit: (e) => audits.push(e), timing: Object.assign({}, FAST, timing || {}), log: () => {} });
  };
  const mgr = mk();
  return { fake, mgr, mk, audits, file, async done() { mgr.shutdown(); await fake.close(); } };
}

const collect = (mgr, runId, after = 0) => {
  const evs = [];
  const sub = mgr.subscribe(runId, after, (e) => evs.push(e));
  return { evs, sub };
};
const types = (evs) => evs.map((e) => e.type);

test('start -> deltas/tools -> complete, normalized + persisted', async () => {
  const t = await setup('basic');
  try {
    const feed = [];
    t.mgr.subscribeFeed((m) => feed.push(m));
    const r = await t.mgr.start({ sessionId: 's1', message: 'halo', userId: 1, username: 'admin', instructions: 'POLICY', model: 'm/x', effort: 'low' });
    assert.equal(r.mode, 'start');
    assert.equal(r.status, 'running');
    const post = t.fake.state.posts[0];
    assert.equal(post.body.input, 'halo');
    assert.equal(post.body.instructions, 'POLICY');
    assert.deepEqual(post.body.model_options, { reasoning_effort: 'low' });
    assert.match(post.idem, /^portal-/);
    const { evs } = collect(t.mgr, r.runId);
    await until(() => t.fake.runs.get(r.runId).subs.size === 1, 2000, 'tailer attached');
    t.fake.emit(r.runId, 'tool.started', { tool: 'browser_exec', preview: 'open x', tool_call_id: 'c1' });
    t.fake.emit(r.runId, 'tool.completed', { tool: 'browser_exec', duration: 1.25, error: false, preview: 'ok', tool_call_id: 'c1' });
    t.fake.emit(r.runId, 'reasoning.available', { text: 'hmm' });
    t.fake.emit(r.runId, 'message.delta', { delta: 'He' });
    t.fake.emit(r.runId, 'message.delta', { delta: 'llo' });
    t.fake.emit(r.runId, 'message.interim', { text: 'mid', already_streamed: false });
    t.fake.finish(r.runId, 'completed', { output: 'Hello', usage: { input_tokens: 10, output_tokens: 2, cache_read_tokens: 3 } });
    await until(() => t.mgr.getRun(r.runId).status === 'completed', 3000, 'completed');
    assert.deepEqual(types(evs), ['run.started', 'tool.started', 'tool.completed', 'reasoning', 'message.delta', 'message.interim', 'run.completed']);
    assert.equal(evs[4].text, 'Hello', 'deltas coalesced');
    assert.equal(evs[1].toolCallId, 'c1');
    assert.equal(evs[2].ok, true);
    assert.equal(evs[2].durationMs, 1250);
    const done = evs[evs.length - 1];
    assert.equal(done.output, 'Hello');
    assert.deepEqual(done.usage, { inputTokens: 10, outputTokens: 2, cacheTokens: 3 });
    assert.deepEqual(evs.map((e) => e.seq), [1, 2, 3, 4, 5, 6, 7]);
    assert.ok(feed.some((m) => m.type === 'run.done' && m.ok));
    assert.ok(t.audits.some((a) => a.action === 'hermes.run.done' && /status=completed/.test(a.detail) && a.category === 'hermes'));
    assert.ok(!t.audits.some((a) => /halo/.test(a.detail)), 'content never audited');
    assert.equal(t.mgr._active.size, 0);
  } finally { await t.done(); }
});

test('browser disconnect does not stop the tailer; replay after=seq', async () => {
  const t = await setup('replay');
  try {
    const r = await t.mgr.start({ sessionId: 's1', message: 'x' });
    const first = collect(t.mgr, r.runId);
    await until(() => t.fake.runs.get(r.runId).subs.size === 1);
    t.fake.emit(r.runId, 'tool.started', { tool: 'a', tool_call_id: 'c1' });
    await until(() => first.evs.length >= 2);
    first.sub.unsubscribe(); // "tab closed"
    assert.equal(t.fake.runs.get(r.runId).subs.size, 1, 'hermes subscriber still attached');
    t.fake.emit(r.runId, 'tool.completed', { tool: 'a', duration: 0.1, error: false, preview: '', tool_call_id: 'c1' });
    t.fake.emit(r.runId, 'message.delta', { delta: 'late' });
    t.fake.finish(r.runId, 'completed', { output: 'late' });
    await until(() => t.mgr.getRun(r.runId).status === 'completed');
    const lastSeen = first.evs[first.evs.length - 1].seq;
    const second = collect(t.mgr, r.runId, lastSeen);
    assert.deepEqual(types(second.evs), ['tool.completed', 'message.delta', 'run.completed']);
    assert.equal(second.sub.terminal, true);
    const none = collect(t.mgr, r.runId, 999);
    assert.equal(none.evs.length, 0);
    assert.equal(t.fake.state.stops.length, 0);
  } finally { await t.done(); }
});

test('queue behind a busy session, steer, steer 409 falls back to queue', async () => {
  const t = await setup('queue');
  try {
    const a = await t.mgr.start({ sessionId: 's1', message: 'A' });
    const b = await t.mgr.start({ sessionId: 's1', message: 'B' }); // auto, busy -> queued
    assert.equal(b.mode, 'queue');
    assert.equal(b.status, 'queued');
    assert.equal(t.fake.runs.get(b.runId).status, 'queued');
    const s = await t.mgr.start({ sessionId: 's1', message: 'ubah arah', mode: 'steer' });
    assert.equal(s.mode, 'steer');
    assert.equal(s.runId, a.runId);
    assert.equal(t.fake.state.steers[0].body.text, 'ubah arah');
    const sub = collect(t.mgr, a.runId);
    await until(() => sub.evs.some((e) => e.type === 'run.steered'));
    assert.equal(sub.evs.find((e) => e.type === 'run.steered').text, 'ubah arah');
    t.fake.state.steerReject = true; // Hermes says 409
    const c = await t.mgr.start({ sessionId: 's1', message: 'C', mode: 'steer' });
    assert.equal(c.mode, 'queue');
    assert.notEqual(c.runId, a.runId);
    t.fake.state.steerReject = false;
    // finishing A promotes B (Hermes FIFO); the status poll flips queued -> running
    t.fake.finish(a.runId, 'completed', { output: 'A' });
    await until(() => t.mgr.getRun(b.runId).status === 'running', 3000, 'B running');
    // steering a run that is not running -> 409 error
    await assert.rejects(() => t.mgr.steer(c.runId, 'x'), (e) => e.status === 409);
    assert.ok(t.mgr.listRuns({ activeOnly: true }).length >= 2);
  } finally { await t.done(); }
});

test('interrupt: stops the active run then starts a new one', async () => {
  const t = await setup('interrupt');
  try {
    const a = await t.mgr.start({ sessionId: 's1', message: 'A' });
    const evsA = collect(t.mgr, a.runId);
    const b = await t.mgr.start({ sessionId: 's1', message: 'B', mode: 'interrupt' });
    assert.equal(b.mode, 'interrupt');
    assert.equal(t.fake.state.stops.length, 1);
    await until(() => t.mgr.getRun(a.runId).status === 'cancelled', 3000, 'A cancelled');
    assert.ok(types(evsA.evs).includes('run.stopping'));
    await until(() => t.mgr.getRun(b.runId).status === 'running', 3000, 'B running');
    t.fake.finish(b.runId, 'completed', { output: 'ok' });
    await until(() => t.mgr.getRun(b.runId).status === 'completed');
  } finally { await t.done(); }
});

test('approval flow: waiting_approval -> answer -> settled', async () => {
  const t = await setup('approval');
  try {
    const feed = [];
    t.mgr.subscribeFeed((m) => feed.push(m));
    const r = await t.mgr.start({ sessionId: 's1', message: 'rm' });
    const { evs } = collect(t.mgr, r.runId);
    await until(() => t.fake.runs.get(r.runId).subs.size === 1);
    t.fake.emit(r.runId, 'approval.request', { request_id: 'req1', command: 'rm -rf x', description: 'dangerous', choices: ['once', 'deny'], execution_generation: 3 });
    await until(() => t.mgr.getRun(r.runId).status === 'waiting_approval', 2000, 'waiting_approval');
    const meta = t.mgr.getRun(r.runId);
    assert.equal(meta.pendingApproval, true);
    assert.equal(meta.approval.requestId, 'req1');
    assert.equal(meta.approval.generation, undefined, 'internal field not exposed');
    assert.ok(feed.some((m) => m.type === 'approval.pending' && m.run.runId === r.runId));
    await assert.rejects(() => t.mgr.approval(r.runId, { choice: 'bogus' }), (e) => e.status === 400);
    await t.mgr.approval(r.runId, { choice: 'once' });
    const body = t.fake.state.approvals[0].body;
    assert.equal(body.choice, 'once');
    assert.equal(body.request_id, 'req1');
    assert.equal(body.execution_generation, 3);
    await until(() => t.mgr.getRun(r.runId).status === 'running', 2000, 'running again');
    const settled = evs.filter((e) => e.type === 'approval.settled');
    assert.equal(settled.length, 1);
    assert.equal(settled[0].choice, 'once');
    // clarify
    t.fake.emit(r.runId, 'clarify.request', { prompt_id: 'q1', question: 'Which?', choices: ['a', 'b'] });
    await until(() => t.mgr.getRun(r.runId).status === 'waiting_input');
    await t.mgr.clarify(r.runId, { answer: 'a' });
    assert.equal(t.fake.state.clarifies[0].body.request_id, 'q1');
    await until(() => t.mgr.getRun(r.runId).status === 'running');
    assert.deepEqual(types(evs).filter((x) => x.startsWith('clarify')), ['clarify.request', 'clarify.settled']);
    t.fake.finish(r.runId, 'completed', { output: '' });
  } finally { await t.done(); }
});

test('tailer reconnects with Last-Event-ID after the stream drops (no duplicates)', async () => {
  const t = await setup('reconnect');
  try {
    const r = await t.mgr.start({ sessionId: 's1', message: 'x' });
    const { evs } = collect(t.mgr, r.runId);
    await until(() => t.fake.runs.get(r.runId).subs.size === 1);
    const run = t.fake.runs.get(r.runId);
    t.fake.emit(r.runId, 'tool.started', { tool: 'a', tool_call_id: 'c1' }); // seq0
    t.fake.emit(r.runId, 'tool.completed', { tool: 'a', duration: 0, error: false, preview: '', tool_call_id: 'c1' }); // seq1
    await until(() => evs.length >= 3);
    run.dropNext = 1; // next connection: drop after 1 frame (the replayed one)
    for (const s of [...run.subs]) { s.res.socket.destroy(); run.subs.delete(s); } // drop now
    t.fake.emit(r.runId, 'message.interim', { text: 'during outage' }); // seq2, missed live
    t.fake.emit(r.runId, 'tool.started', { tool: 'b', tool_call_id: 'c2' }); // seq3
    await until(() => t.fake.state.eventsConnects.length >= 3, 4000, 'second drop + third connect');
    t.fake.finish(r.runId, 'completed', { output: 'done' });
    await until(() => t.mgr.getRun(r.runId).status === 'completed');
    const conns = t.fake.state.eventsConnects;
    assert.equal(conns[1].header, true, 'reconnect used Last-Event-ID');
    assert.equal(conns[1].lastSeq, 1);
    assert.deepEqual(types(evs), ['run.started', 'tool.started', 'tool.completed', 'message.interim', 'tool.started', 'run.completed']);
  } finally { await t.done(); }
});

test('replay.truncated is tolerated; completion still delivered', async () => {
  const t = await setup('trunc');
  try {
    t.fake.state.backlogLimit = 2;
    const r = await t.mgr.start({ sessionId: 's1', message: 'x' });
    const run = t.fake.runs.get(r.runId);
    await until(() => run.subs.size === 1);
    for (let i = 0; i < 3; i++) t.fake.emit(r.runId, 'message.interim', { text: `m${i}` });
    await until(() => t.mgr.getRun(r.runId).lastSeq >= 4);
    for (const s of [...run.subs]) { s.res.socket.destroy(); run.subs.delete(s); }
    for (let i = 3; i < 8; i++) t.fake.emit(r.runId, 'message.interim', { text: `m${i}` }); // only last 2 retained -> gap
    t.fake.finish(r.runId, 'completed', { output: 'full output' });
    await until(() => t.mgr.getRun(r.runId).status === 'completed', 4000, 'completed');
    const evs = collect(t.mgr, r.runId).evs;
    assert.equal(evs[evs.length - 1].output, 'full output');
    assert.ok(evs.filter((e) => e.type === 'message.interim').length < 8, 'gap really happened');
  } finally { await t.done(); }
});

test('events 404 + GET /v1/runs terminal -> terminal synthesized from status', async () => {
  const t = await setup('fallback');
  try {
    const r = await t.mgr.start({ sessionId: 's1', message: 'x' });
    const run = t.fake.runs.get(r.runId);
    run.hide404 = true; // transport swept
    for (const s of [...run.subs]) { s.res.socket.destroy(); run.subs.delete(s); }
    run.status = 'completed'; run.terminal = true; run.output = 'answer from poll';
    await until(() => t.mgr.getRun(r.runId).status === 'completed', 4000, 'synth completed');
    const evs = collect(t.mgr, r.runId).evs;
    assert.equal(evs[evs.length - 1].type, 'run.completed');
    assert.equal(evs[evs.length - 1].output, 'answer from poll');
  } finally { await t.done(); }
});

test('run vanished from gateway (404 everywhere) -> interrupted', async () => {
  const t = await setup('gone');
  try {
    const r = await t.mgr.start({ sessionId: 's1', message: 'x' });
    const run = t.fake.runs.get(r.runId);
    run.hide404 = true; run.gone = true;
    for (const s of [...run.subs]) { s.res.socket.destroy(); run.subs.delete(s); }
    await until(() => t.mgr.getRun(r.runId).status === 'interrupted', 4000, 'interrupted');
  } finally { await t.done(); }
});

test('boot resume: unfinished run continues from last_seq after a "restart"', async () => {
  const t = await setup('resume');
  try {
    const r = await t.mgr.start({ sessionId: 's1', message: 'x' });
    const run = t.fake.runs.get(r.runId);
    await until(() => run.subs.size === 1);
    t.fake.emit(r.runId, 'tool.started', { tool: 'a', tool_call_id: 'c1' });
    await until(() => t.mgr.getRun(r.runId).lastSeq >= 2);
    t.mgr.shutdown(); // portal process dies
    await until(() => run.subs.size === 0, 2000, 'tailer detached');
    t.fake.emit(r.runId, 'tool.completed', { tool: 'a', duration: 0.5, error: false, preview: 'r', tool_call_id: 'c1' });
    t.fake.emit(r.runId, 'message.interim', { text: 'while down' });
    t.fake.finish(r.runId, 'completed', { output: 'finished while portal was down' });
    const mgr2 = t.mk();
    assert.equal(mgr2.resume(), 1);
    await until(() => mgr2.getRun(r.runId).status === 'completed', 4000, 'resumed to completion');
    const evs = [];
    mgr2.subscribe(r.runId, 0, (e) => evs.push(e));
    assert.deepEqual(types(evs), ['run.started', 'tool.started', 'tool.completed', 'message.interim', 'run.completed']);
    assert.equal(evs[4].output, 'finished while portal was down');
    assert.equal(t.fake.state.eventsConnects[1].lastSeq, 0, 'resumed after hermes seq 0');
    mgr2.shutdown();
  } finally { await t.done(); }
});

test('todo.update extracted from the todo_list tool result (also when truncated)', async () => {
  const t = await setup('todo');
  try {
    const r = await t.mgr.start({ sessionId: 's1', message: 'x' });
    const { evs } = collect(t.mgr, r.runId);
    await until(() => t.fake.runs.get(r.runId).subs.size === 1);
    const full = JSON.stringify({ todos: [{ id: '1', content: 'Cari', status: 'completed' }, { id: '2', content: 'Tulis', status: 'in_progress' }], summary: { total: 2 } });
    t.fake.emit(r.runId, 'tool.started', { tool: 'todo_list', preview: 'planning 2 tasks', tool_call_id: 't1' });
    t.fake.emit(r.runId, 'tool.completed', { tool: 'todo_list', duration: 0, error: false, preview: full, tool_call_id: 't1' });
    const cut = full.slice(0, full.indexOf('"Tulis"') - 5) + '...';
    t.fake.emit(r.runId, 'tool.completed', { tool: 'todo_list', duration: 0, error: false, preview: cut, tool_call_id: 't2' });
    await until(() => evs.filter((e) => e.type === 'todo.update').length === 2);
    const todos = evs.filter((e) => e.type === 'todo.update');
    assert.deepEqual(todos[0].items, [{ id: '1', text: 'Cari', status: 'completed' }, { id: '2', text: 'Tulis', status: 'in_progress' }]);
    assert.deepEqual(todos[1].items, [{ id: '1', text: 'Cari', status: 'completed' }]);
    t.fake.finish(r.runId, 'completed', { output: '' });
  } finally { await t.done(); }
});

test('validation, unknown session, 429 passthrough, per-run event cap', async () => {
  const t = await setup('misc');
  try {
    const bad = async (input, status) => assert.rejects(() => t.mgr.start(input), (e) => e.status === status, JSON.stringify(input).slice(0, 80));
    await bad({ sessionId: '../x', message: 'a' }, 400);
    await bad({ sessionId: 's1', message: '' }, 400);
    await bad({ sessionId: 's1', message: 'a'.repeat(100001) }, 400);
    await bad({ sessionId: 's1', message: 'a', effort: 'ultra' }, 400);
    await bad({ sessionId: 's1', message: 'a', images: Array(5).fill({ dataUrl: 'data:image/png;base64,AAAA' }) }, 400);
    await bad({ sessionId: 's1', message: 'a', images: [{ dataUrl: 'data:image/svg+xml;base64,AAAA' }] }, 400);
    await bad({ sessionId: 'missing-1', message: 'a' }, 400);
    assert.equal(t.fake.state.posts.length, 0, 'invalid input never reaches Hermes');
    t.fake.state.reject429 = true;
    await assert.rejects(() => t.mgr.start({ sessionId: 's1', message: 'a' }), (e) => e.status === 429 && e.retryAfter === 7);
    t.fake.state.reject429 = false;
    const img = await t.mgr.start({ sessionId: 's2', message: 'lihat', images: [{ dataUrl: 'data:image/png;base64,AAAA' }] });
    const input = t.fake.state.posts[1].body.input;
    assert.equal(input[0].content[1].type, 'image_url');
    assert.equal(input[0].content[0].text, 'lihat');
    t.fake.finish(img.runId, 'completed', { output: '' });
  } finally { await t.done(); }
});

test('per-user active cap (10)', async () => {
  const t = await setup('cap');
  try {
    for (let i = 0; i < 10; i++) await t.mgr.start({ sessionId: `s${i}`, message: 'x', userId: 7 });
    await assert.rejects(() => t.mgr.start({ sessionId: 's11', message: 'x', userId: 7 }), (e) => e.status === 429);
    await t.mgr.start({ sessionId: 's12', message: 'x', userId: 8 }); // other user unaffected
  } finally { await t.done(); }
});

test('retention prune + per-run cap trims bulk events only', async () => {
  const t = await setup('prune');
  try {
    const r = await t.mgr.start({ sessionId: 's1', message: 'x' });
    t.fake.finish(r.runId, 'completed', { output: 'o' });
    await until(() => t.mgr.getRun(r.runId).status === 'completed');
    const db = new DatabaseSync(t.file);
    db.prepare('UPDATE hermes_runs SET ended_at = ?, started_at = ?').run(Date.now() - 8 * 86400000, Date.now() - 8 * 86400000);
    db.close();
    t.mgr.prune();
    assert.equal(t.mgr.getRun(r.runId), null);
  } finally { await t.done(); }
});

test('per-run event cap drops old bulk events, keeps structural ones', async () => {
  const t = await setup('cap2', { timing: { maxEventsPerRun: 20 } });
  try {
    const r = await t.mgr.start({ sessionId: 's1', message: 'x' });
    await until(() => t.fake.runs.get(r.runId).subs.size === 1);
    t.fake.emit(r.runId, 'tool.started', { tool: 'a', tool_call_id: 'c1' });
    t.fake.emit(r.runId, 'tool.completed', { tool: 'a', duration: 0, error: false, preview: '', tool_call_id: 'c1' });
    for (let i = 0; i < 400; i++) t.fake.emit(r.runId, 'message.interim', { text: `m${i}` });
    t.fake.finish(r.runId, 'completed', { output: 'end' });
    await until(() => t.mgr.getRun(r.runId).status === 'completed', 6000);
    const evs = collect(t.mgr, r.runId).evs;
    assert.ok(evs.length < 300, `trimmed (got ${evs.length})`);
    for (const ty of ['run.started', 'tool.started', 'tool.completed', 'run.completed']) assert.ok(types(evs).includes(ty), ty);
  } finally { await t.done(); }
});

test('global active cap (429 + retryAfter)', async () => {
  const t = await setup('gcap', { timing: { maxActiveGlobal: 2 } });
  try {
    await t.mgr.start({ sessionId: 'g1', message: 'x', userId: 1 });
    await t.mgr.start({ sessionId: 'g2', message: 'x', userId: 2 });
    await assert.rejects(() => t.mgr.start({ sessionId: 'g3', message: 'x', userId: 3 }), (e) => e.status === 429 && e.retryAfter > 0);
  } finally { await t.done(); }
});
