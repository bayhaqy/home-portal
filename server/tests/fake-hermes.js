'use strict';
// Fake Hermes gateway for run-manager tests (no tokens spent). Emulates the parts of
// gateway/platforms/api_server_runs.py the manager relies on:
//   POST /v1/runs (202, Idempotency-Key, 429, same-session FIFO -> status queued)
//   GET  /v1/runs/{id}/events  (SSE, id: <seq>, Last-Event-ID / ?last_seq, replay.truncated, 404, ": open")
//   GET  /v1/runs/{id}, POST steer (409 unless running) / stop / approval / clarify
//   GET  /api/sessions/{id} (404 for ids starting with "missing"), /api/sessions/{id}/messages
// Tests drive runs by hand: fake.emit(runId, 'message.delta', {delta}), fake.finish(runId, 'completed', {...}).
const http = require('http');

function createFake(opts = {}) {
  const KEY = opts.key || 'test-key-test-key-test';
  const runs = new Map();
  const state = {
    posts: [], // {body, idem}
    stops: [],
    steers: [],
    approvals: [],
    clarifies: [],
    reject429: false,
    steerReject: false,
    eventsConnects: [], // {runId, lastSeq, header}
    sessionMessages: {}, // sessionId -> rows
    backlogLimit: 1000,
  };
  let n = 0;

  const frame = (seq, payload) => `id: ${seq}\ndata: ${JSON.stringify(Object.assign({}, payload, { seq }))}\n\n`;

  function mkEvent(run, name, fields) {
    return Object.assign({ event: name, run_id: run.id, timestamp: Date.now() / 1000 }, fields || {});
  }

  function emit(runId, name, fields) {
    const run = runs.get(runId);
    if (!run || run.terminal) return;
    const ev = mkEvent(run, name, fields);
    const seq = run.next++;
    run.backlog.push([seq, ev]);
    while (run.backlog.length > state.backlogLimit) run.backlog.shift();
    for (const sub of [...run.subs]) {
      try { sub.res.write(frame(seq, ev)); } catch (_) { run.subs.delete(sub); }
      sub.sent++;
      if (sub.dropAfter && sub.sent >= sub.dropAfter) {
        run.subs.delete(sub);
        sub.res.socket && sub.res.socket.destroy(); // abrupt drop, no terminal frame
      }
    }
  }

  function startNext(sessionId) {
    for (const r of runs.values()) {
      if (r.sessionId === sessionId && r.status === 'queued') { r.status = 'running'; return; }
    }
  }

  function finish(runId, status, fields) {
    const run = runs.get(runId);
    if (!run || run.terminal) return;
    run.output = (fields && fields.output) || '';
    run.usage = (fields && fields.usage) || {};
    run.status = status;
    emit(runId, `run.${status}`, Object.assign({ completed: status === 'completed', partial: false, interrupted: status === 'cancelled' }, fields));
    run.terminal = true;
    for (const sub of [...run.subs]) { try { sub.res.write(': stream closed\n\n'); sub.res.end(); } catch (_) { /* gone */ } }
    run.subs.clear();
    startNext(run.sessionId);
  }

  function json(res, code, obj, headers) {
    res.writeHead(code, Object.assign({ 'content-type': 'application/json' }, headers || {}));
    res.end(JSON.stringify(obj));
  }
  const err = (res, code, message, errCode) => json(res, code, { error: { message, code: errCode } });

  function readBody(req) {
    return new Promise((resolve) => {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); } catch (_) { resolve({}); }
      });
    });
  }

  const server = http.createServer(async (req, res) => {
    if (req.headers.authorization !== `Bearer ${KEY}`) return json(res, 401, { error: 'unauthorized' });
    const u = new URL(req.url, 'http://x');
    const p = u.pathname;
    let m;
    if (req.method === 'GET' && (m = /^\/api\/sessions\/([^/]+)$/.exec(p))) {
      if (m[1].startsWith('missing')) return err(res, 404, 'Session not found', 'session_not_found');
      return json(res, 200, { id: m[1] });
    }
    if (req.method === 'GET' && (m = /^\/api\/sessions\/([^/]+)\/messages$/.exec(p))) {
      return json(res, 200, { object: 'list', data: state.sessionMessages[m[1]] || [] });
    }
    if (req.method === 'POST' && p === '/v1/runs') {
      const body = await readBody(req);
      state.posts.push({ body, idem: req.headers['idempotency-key'] });
      if (state.reject429) return json(res, 429, { error: { message: 'too many runs', code: 'rate_limited' } }, { 'retry-after': '7' });
      const sessionId = body.session_id;
      const busy = [...runs.values()].some((r) => r.sessionId === sessionId && !r.terminal);
      const id = `run_${(++n).toString(16).padStart(8, '0')}`;
      const run = { id, sessionId, status: busy ? 'queued' : 'running', backlog: [], next: 0, subs: new Set(), terminal: false, output: '', usage: {} };
      runs.set(id, run);
      return json(res, 202, { run_id: id, status: 'started' });
    }
    if ((m = /^\/v1\/runs\/([^/]+)\/events$/.exec(p)) && req.method === 'GET') {
      const run = runs.get(m[1]);
      if (!run || run.hide404) return err(res, 404, 'Run not found', 'run_not_found');
      const hdr = req.headers['last-event-id'];
      const raw = hdr || u.searchParams.get('last_seq');
      const last = raw !== null && raw !== undefined && raw !== '' ? Math.max(-1, Number(raw)) : -1;
      state.eventsConnects.push({ runId: run.id, lastSeq: last, header: hdr !== undefined });
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
      res.write(': open\n\n');
      const replay = run.backlog.filter(([s]) => s > last);
      if (replay.length && replay[0][0] > last + 1) {
        res.write(`data: ${JSON.stringify(mkEvent(run, 'replay.truncated', { oldest_retained_seq: replay[0][0], requested_seq: last }))}\n\n`);
      }
      const sub = { res, sent: 0, dropAfter: run.dropNext || 0 };
      run.dropNext = 0;
      for (const [s, ev] of replay) { res.write(frame(s, ev)); sub.sent++; }
      if (run.terminal) { res.write(': stream closed\n\n'); return res.end(); }
      run.subs.add(sub);
      req.on('close', () => run.subs.delete(sub));
      if (sub.dropAfter && sub.sent >= sub.dropAfter) { run.subs.delete(sub); res.socket.destroy(); }
      return undefined;
    }
    if ((m = /^\/v1\/runs\/([^/]+)$/.exec(p)) && req.method === 'GET') {
      const run = runs.get(m[1]);
      if (!run || run.gone) return err(res, 404, 'Run not found', 'run_not_found');
      return json(res, 200, { object: 'hermes.run', run_id: run.id, status: run.status, output: run.terminal ? run.output : undefined, usage: run.usage });
    }
    if ((m = /^\/v1\/runs\/([^/]+)\/(steer|stop|approval|clarify)$/.exec(p)) && req.method === 'POST') {
      const run = runs.get(m[1]);
      const body = await readBody(req);
      if (!run) return err(res, 404, 'Run not found', 'run_not_found');
      if (m[2] === 'steer') {
        if (state.steerReject || run.status !== 'running') return err(res, 409, 'Run is not currently accepting steer input', 'run_not_accepting_steer');
        state.steers.push({ runId: run.id, body });
        emit(run.id, 'run.steered', { accepted: true });
        return json(res, 200, { object: 'hermes.run.steer', run_id: run.id, accepted: true });
      }
      if (m[2] === 'stop') {
        state.stops.push({ runId: run.id });
        if (run.terminal) return json(res, 200, { status: run.status });
        run.status = 'stopping';
        setTimeout(() => finish(run.id, 'cancelled', {}), opts.stopDelayMs || 30);
        return json(res, 200, { run_id: run.id, status: 'stopping' });
      }
      if (m[2] === 'approval') {
        state.approvals.push({ runId: run.id, body });
        emit(run.id, 'approval.responded', { choice: body.choice, request_id: body.request_id, resolved: 1 });
        return json(res, 200, { object: 'hermes.run.approval_response', run_id: run.id, choice: body.choice, resolved: 1 });
      }
      state.clarifies.push({ runId: run.id, body });
      emit(run.id, 'clarify.settled', { prompt_id: body.request_id });
      return json(res, 200, { run_id: run.id, status: 'resolved' });
    }
    return err(res, 404, 'not found');
  });

  return {
    runs, state, emit, finish, KEY,
    listen: () => new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${server.address().port}`))),
    close: () => new Promise((resolve) => { server.closeAllConnections?.(); server.close(() => resolve()); }),
  };
}

module.exports = { createFake };
