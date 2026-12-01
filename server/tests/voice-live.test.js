'use strict';
// Run: node --test server/tests/voice-live.test.js
// Pure logic of Mode Live (GPT-Live): src/app/hermes/voice/live-protocol.ts + the allowlisted client routes.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { pathToFileURL } = require('url');

const load = () => import(pathToFileURL(path.join(__dirname, '..', '..', 'src', 'app', 'hermes', 'voice', 'live-protocol.ts')).href);

test('mapLiveEvent: maps the documented events and ignores the rest', async () => {
  const { mapLiveEvent } = await load();
  assert.deepEqual(mapLiveEvent('{"type":"session.started","session":{"id":"sess_1"}}'), { kind: 'started', sessionId: 'sess_1' });
  assert.deepEqual(mapLiveEvent({ type: 'session.input_transcript.delta', delta: 'halo', start_ms: 0, end_ms: 10 }), { kind: 'inputDelta', text: 'halo' });
  assert.deepEqual(mapLiveEvent({ type: 'session.output_transcript.delta', delta: 'hai' }), { kind: 'outputDelta', text: 'hai' });
  assert.deepEqual(mapLiveEvent({ type: 'session.delegation.created', offset_ms: 1000, delegation: { id: 'item_9', target: 'client' } }), { kind: 'delegation', id: 'item_9' });
  assert.deepEqual(mapLiveEvent({ type: 'session.delegation.created', delegation: { id: 'x', target: 'responses' } }), { kind: 'ignore' });
  assert.deepEqual(mapLiveEvent({ type: 'session.usage.updated', usage: { seconds: 12.5 } }), { kind: 'usage', seconds: 12.5 });
  assert.deepEqual(mapLiveEvent({ type: 'session.closed', usage: { seconds: 61 }, reason: 'client' }), { kind: 'closed', seconds: 61, reason: 'client' });
  assert.deepEqual(mapLiveEvent({ type: 'error', error: { type: 'x', code: 'moderation', message: 'blocked' } }), { kind: 'error', code: 'moderation', message: 'blocked' });
  for (const junk of ['not json', '[]', 'null', 42, { type: 7 }, { type: 'session.commentary.appended' }, { type: 'session.input_transcript.delta' }, undefined]) {
    assert.deepEqual(mapLiveEvent(junk), { kind: 'ignore' });
  }
});

test('outgoing frames: commentary / thinking / close', async () => {
  const { commentaryEvent, thinkingEvent, closeEvent } = await load();
  assert.deepEqual(JSON.parse(commentaryEvent('item_1', 'Sudah selesai.', 'e1')), { type: 'session.commentary.append', event_id: 'e1', delegation_id: 'item_1', content: 'Sudah selesai.' });
  assert.equal(JSON.parse(thinkingEvent('item_1', '', 'e2')).type, 'session.thinking.append');
  assert.deepEqual(JSON.parse(closeEvent()), { type: 'session.close' });
});

test('splitCommentary: sentences kept whole, each part under the limit', async () => {
  const { splitCommentary } = await load();
  assert.deepEqual(splitCommentary('  '), []);
  assert.deepEqual(splitCommentary('Satu. Dua! Tiga?', 100), ['Satu. Dua! Tiga?']);
  const parts = splitCommentary('Kalimat pertama yang agak panjang. Kalimat kedua juga panjang. Ketiga.', 40);
  assert.ok(parts.length >= 2 && parts.every((p) => p.length <= 40), JSON.stringify(parts));
  const long = Array.from({ length: 200 }, (_, i) => `kata${i}`).join(' ');
  const chunks = splitCommentary(long, 100);
  assert.ok(chunks.every((p) => p.length <= 100));
  assert.equal(chunks.join(' '), long);
});

test('LiveTranscript: delegation request = what was heard since the last one', async () => {
  const { LiveTranscript } = await load();
  const t = new LiveTranscript();
  t.pushInput('tolong ');
  t.pushInput('cek  jadwal');
  t.pushOutput('Sebentar ya');
  assert.equal(t.takeRequest(), 'tolong cek jadwal'); // delegation arriving after the spoken acknowledgement began
  assert.equal(t.takeRequest(), '');
  t.pushOutput(' saya cek.');
  t.pushInput('terima kasih');
  assert.equal(t.takeRequest(), 'terima kasih');
  const ctx = t.context();
  assert.match(ctx, /Pemilik: tolong cek jadwal/);
  assert.match(ctx, /Hermes: Sebentar ya saya cek\./);
  assert.ok(ctx.indexOf('tolong') < ctx.indexOf('terima'));
});

test('LiveTranscript: unconsumed small talk does not leak into the next request', async () => {
  const { LiveTranscript } = await load();
  const t = new LiveTranscript();
  t.pushInput('halo apa kabar');
  t.pushOutput('Baik, terima kasih.');
  t.pushInput('buka kalender');
  assert.equal(t.takeRequest(), 'buka kalender');
});

test('cost / clock / limits', async () => {
  const { liveCostUsd, formatClock, formatUsd, limitVerdict, LIVE_MAX_MS, LIVE_IDLE_MS, LIVE_WARN_BEFORE_MS, LIVE_IDLE_WARN_MS } = await load();
  assert.equal(liveCostUsd(60), 0.05);
  assert.equal(liveCostUsd(900), 0.75);
  assert.equal(liveCostUsd(-5), 0);
  assert.equal(formatClock(65_000), '01:05');
  assert.equal(formatUsd(0.75), '$0,75');
  const cap = LIVE_MAX_MS;
  assert.equal(limitVerdict({ elapsedMs: 1000, idleMs: 0, capMs: cap }), 'ok');
  assert.equal(limitVerdict({ elapsedMs: cap - LIVE_WARN_BEFORE_MS, idleMs: 0, capMs: cap }), 'confirm');
  assert.equal(limitVerdict({ elapsedMs: cap, idleMs: 0, capMs: cap }), 'stopMax');
  assert.equal(limitVerdict({ elapsedMs: 1000, idleMs: LIVE_IDLE_MS - LIVE_IDLE_WARN_MS, capMs: cap }), 'idleWarn');
  assert.equal(limitVerdict({ elapsedMs: 1000, idleMs: LIVE_IDLE_MS, capMs: cap }), 'stopIdle');
  // confirmed once -> the cap moves by another LIVE_MAX_MS
  assert.equal(limitVerdict({ elapsedMs: cap + 1000, idleMs: 0, capMs: cap * 2 }), 'ok');
});

test('liveErrorMessage: clear Indonesian messages', async () => {
  const { liveErrorMessage } = await load();
  assert.match(liveErrorMessage(503, 'x'), /kunci OpenAI belum diatur/);
  assert.match(liveErrorMessage(429), /Terlalu sering/);
  assert.match(liveErrorMessage(502), /tidak dapat dihubungi/);
  assert.match(liveErrorMessage(401), /login/);
});

const T = { gateway: { base: 'http://127.0.0.1:1', key: '' }, webapp: { base: 'http://127.0.0.1:2' }, dashboard: { base: 'http://127.0.0.1:3' } };

test('client allowlist: status is read-only, session is internal and the SDP is validated byte-exact', async () => {
  const { matchRoute, createClient } = require('../hermes-webapp-client.js');
  assert.equal(matchRoute('GET', '/api/audio/voice-live/status').route.id, 'voice.live.status');
  const se = matchRoute('POST', '/api/audio/voice-live/session');
  assert.equal(se.route.id, 'voice.live.session');
  assert.equal(se.route.internal, true);
  assert.equal(matchRoute('GET', '/api/audio/voice-live/session').err.status, 405);
  const sdp = 'v=0\r\no=- 1 2 IN IP4 127.0.0.1\r\n';
  assert.deepEqual(se.route.body({ sdp }), { sdp }); // not trimmed
  assert.throws(() => se.route.body({ sdp: 'hello' }));
  assert.throws(() => se.route.body({ sdp: 'v=0\r\n' + 'a'.repeat(70 * 1024) }));
  assert.throws(() => se.route.body({}));
  // never reachable through the browser-facing relay (no internal flag) and no socket is opened
  const c = createClient({
    fetch: async () => {
      throw new Error('no socket expected');
    },
    targets: () => T,
  });
  await assert.rejects(() => c.call({ method: 'POST', path: '/api/audio/voice-live/session', body: { sdp } }), (e) => e.status === 404);
});

test('client shapes: status/session responses are reduced to non-secret fields', async () => {
  const { createClient } = require('../hermes-webapp-client.js');
  const answer = 'v=0\r\no=- 9 9 IN IP4 1.2.3.4\r\n';
  const json = (o) => new Response(JSON.stringify(o), { status: 200, headers: { 'content-type': 'application/json' } });
  const fetchImpl = async (url) => {
    const u = String(url);
    if (u === 'http://127.0.0.1:3/') return new Response('<html>window.__HERMES_SESSION_TOKEN__="abcdefghijklmnopqrstuvwxyz012345"</html>', { status: 200 });
    if (u.endsWith('/api/status')) return json({ auth_required: true });
    if (u.endsWith('voice-live/status')) return json({ ok: true, mode: 'chained', available: true, reason: null, model: 'gpt-live-1', voice: 'marin', api_key: 'sk-should-not-leak' });
    if (u.endsWith('voice-live/session')) return json({ ok: true, session: { id: 'sess_1', extra: 'x' }, transport: { type: 'webrtc', sdp: answer }, client_secret: 'zzz' });
    return new Response('{}', { status: 404 });
  };
  const c = createClient({ fetch: fetchImpl, targets: () => T, tokenFile: () => path.join(__dirname, 'nonexistent-token') });
  const s = await c.call({ method: 'GET', path: '/api/audio/voice-live/status' });
  assert.deepEqual(s.body, { available: true, mode: 'chained', reason: null, model: 'gpt-live-1', voice: 'marin' });
  const r = await c.call({ method: 'POST', path: '/api/audio/voice-live/session', body: { sdp: 'v=0\r\n' } }, { internal: true });
  assert.deepEqual(r.body, { session: { id: 'sess_1' }, transport: { sdp: answer } });
  assert.equal(r.audit, undefined);
});
