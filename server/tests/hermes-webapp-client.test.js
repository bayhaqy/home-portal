'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createClient, matchRoute, normalizePath, cleanQuery, scrub, LIMITS } = require('../hermes-webapp-client');

const KEY = 'gateway-key-gateway-key-123456';
const DASH_TOKEN = 'D'.repeat(43);
const FILE_TOKEN = 'F'.repeat(43);

function listen(handler) {
  return new Promise((resolve) => {
    const seen = [];
    const srv = http.createServer((req, res) => {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        const body = Buffer.concat(chunks).toString('utf8');
        seen.push({ method: req.method, url: req.url, headers: req.headers, body });
        handler(req, res, body, seen);
      });
    });
    srv.listen(0, '127.0.0.1', () => resolve({ srv, seen, base: `http://127.0.0.1:${srv.address().port}` }));
  });
}
const json = (res, status, obj) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(obj)); };

async function setup({ gw, dash, web, tokenFile } = {}) {
  const g = await listen(gw || ((q, r) => json(r, 200, { jobs: [] })));
  const d = await listen(dash || ((q, r) => json(r, 200, {})));
  const w = await listen(web || ((q, r) => json(r, 404, {})));
  const tf = tokenFile || path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'wac-')), 'session-token');
  const client = createClient({
    tokenFile: () => tf,
    targets: () => ({ gateway: { base: g.base, key: KEY }, webapp: { base: w.base }, dashboard: { base: d.base } }),
  });
  const close = () => { g.srv.close(); d.srv.close(); w.srv.close(); };
  return { client, g, d, w, tf, close };
}
const dashHandler = (extra) => (req, res, body, seen) => {
  if (req.url === '/') { res.writeHead(200, { 'content-type': 'text/html' }); return res.end(`<script>window.__HERMES_SESSION_TOKEN__="${DASH_TOKEN}";</script>`); }
  if (req.headers['x-hermes-session-token'] !== DASH_TOKEN) return json(res, 401, { detail: 'Unauthorized' });
  return extra ? extra(req, res, body, seen) : json(res, 200, []);
};

test('allowlist: unknown paths 404, wrong method 405, hostile paths rejected before any socket', async () => {
  for (const p of ['/api/config/raw', '/api/jobs/../config', '/api/jobs/%2e%2e/x', '/api//jobs', '/v1/runs', 'http://evil/api/jobs', '/api/jobs?x=1', '/api/jobs\\x', '/api/jobs/ZZ', '/api/files']) {
    const m = matchRoute('GET', p);
    assert.ok(m.err && m.err.status === 404, p);
  }
  assert.equal(matchRoute('DELETE', '/api/jobs').err.status, 405);
  assert.equal(matchRoute('PUT', '/api/memory').err.status, 405);
  assert.equal(matchRoute('POST', '/api/skills').route.internal, true, 'creating skills is internal-only');
  assert.equal(matchRoute('DELETE', '/api/skills').err.status, 405);
  assert.equal(normalizePath('/api/jobs/abc123def456'), '/api/jobs/abc123def456');
  assert.equal(normalizePath('/x'), null);
  assert.ok(matchRoute('GET', '/api/jobs/8004ab719da4').route);
});

test('query allowlist and values', () => {
  const r = matchRoute('GET', '/api/jobs').route;
  assert.equal(cleanQuery(r, { include_disabled: 'true' }), '?include_disabled=true');
  assert.throws(() => cleanQuery(r, { include_disabled: 'yes' }), /tidak valid/);
  assert.throws(() => cleanQuery(r, { profile: 'x' }), /tidak diizinkan/);
});

test('gateway lane: bearer key attached server-side, body forced to deliver=local, audit has lengths only', async () => {
  const s = await setup({ gw: (q, r, b) => json(r, 200, { job: { id: 'aaaaaaaa1111', name: 'x', origin: { chat_id: 'secret-chat' }, latest_execution: { status: 'ok', pid: 1 } } }) });
  try {
    const r = await s.client.call({ method: 'POST', path: '/api/jobs', body: { name: 'Rekap harian', schedule: 'every 1h', prompt: 'Rahasia isi perintah', deliver: 'telegram', evil: 1 } });
    assert.equal(r.status, 200);
    assert.equal(r.lane, 'gateway');
    const seen = s.g.seen[0];
    assert.equal(seen.headers.authorization, `Bearer ${KEY}`);
    assert.equal(seen.headers.cookie, undefined);
    assert.deepEqual(JSON.parse(seen.body), { name: 'Rekap harian', schedule: 'every 1h', prompt: 'Rahasia isi perintah', deliver: 'local' });
    assert.ok(!JSON.stringify(r.body).includes('secret-chat'), 'origin stripped');
    assert.equal(r.body.job.latest_execution.pid, undefined);
    assert.ok(r.audit.action === 'hermes.webapp.jobs.create');
    assert.ok(!r.audit.detail.includes('Rahasia') && !r.audit.detail.includes('Rekap'));
    assert.match(r.audit.detail, /name_len=12 prompt_len=20/);
  } finally { s.close(); }
});

test('body validation: lengths, types, repeat bounds', async () => {
  const s = await setup();
  try {
    await assert.rejects(s.client.call({ method: 'POST', path: '/api/jobs', body: { name: '', schedule: 'x', prompt: 'p' } }), /wajib/);
    await assert.rejects(s.client.call({ method: 'POST', path: '/api/jobs', body: { name: 'a', schedule: 'x', prompt: 'p'.repeat(LIMITS.maxPrompt + 1) } }), /terlalu panjang/);
    await assert.rejects(s.client.call({ method: 'POST', path: '/api/jobs', body: { name: 'a', schedule: 'x', prompt: 'p', repeat: 0 } }), /Pengulangan/);
    await assert.rejects(s.client.call({ method: 'PATCH', path: '/api/jobs/aaaaaaaa1111', body: {} }), /Tidak ada perubahan/);
    await assert.rejects(s.client.call({ method: 'POST', path: '/api/audio/transcribe', body: { data_url: 'data:text/html;base64,AAAA' } }), /Audio tidak valid/);
    await assert.rejects(s.client.call({ method: 'POST', path: '/api/audio/speak', body: { text: 'x'.repeat(LIMITS.maxSpeakChars + 1) } }), /terlalu panjang/);
    assert.equal(s.g.seen.length + s.d.seen.length, 0, 'nothing reached upstream');
  } finally { s.close(); }
});

test('web routes: dashboard token scraped from loopback page, cached, refreshed after 401', async () => {
  let rotate = false;
  const s = await setup({ dash: dashHandler((req, res) => json(res, 200, [{ name: 'a', enabled: true, api_key: 'LEAK' }])) });
  try {
    const r1 = await s.client.call({ method: 'GET', path: '/api/skills' });
    assert.equal(r1.lane, 'dashboard');
    assert.equal(r1.body[0].api_key, undefined);
    assert.ok(!JSON.stringify(r1.body).includes('LEAK'));
    await s.client.call({ method: 'GET', path: '/api/skills' });
    assert.equal(s.d.seen.filter((x) => x.url === '/').length, 1, 'token cached');
    // simulate a restarted dashboard that issues a new token
    void rotate;
  } finally { s.close(); }
});

test('web routes: dashboard down -> 503 with Indonesian message, no secret in message', async () => {
  const s = await setup({ dash: (q, r) => { r.writeHead(500); r.end('boom'); } });
  try {
    await assert.rejects(s.client.call({ method: 'GET', path: '/api/memory' }), (e) => e.status === 503 && /Dasbor Hermes/.test(e.message) && !e.message.includes(DASH_TOKEN));
  } finally { s.close(); }
});

test('web routes prefer the Webapp listener when it is not gated; token file change is picked up', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wac-'));
  const tf = path.join(dir, 'session-token');
  fs.writeFileSync(tf, FILE_TOKEN + '\n');
  let current = FILE_TOKEN;
  const web = (req, res) => {
    if (req.url === '/api/status') return json(res, 200, { auth_required: false, version: '1' });
    if (req.headers['x-hermes-session-token'] !== current) return json(res, 401, { detail: 'Unauthorized' });
    return json(res, 200, req.url === '/api/skills' ? [] : { daily: [] });
  };
  const s = await setup({ web, tokenFile: tf, dash: dashHandler() });
  try {
    const r = await s.client.call({ method: 'GET', path: '/api/analytics/usage' });
    assert.equal(r.lane, 'webapp');
    assert.equal(s.d.seen.length, 0, 'dashboard untouched');
    // rotate: write a different token (size same, mtime changes)
    current = 'R'.repeat(43);
    await new Promise((r2) => setTimeout(r2, 20));
    fs.writeFileSync(tf, current + '\n');
    fs.utimesSync(tf, new Date(), new Date(Date.now() + 5000));
    assert.equal(s.client._test.readFileToken(), current);
  } finally { s.close(); }
});

test('web routes fall back to the dashboard while the Webapp is behind the sign-in gate', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wac-'));
  const tf = path.join(dir, 'session-token');
  fs.writeFileSync(tf, FILE_TOKEN);
  const web = (req, res) => json(res, req.url === '/api/status' ? 200 : 401, { auth_required: true, detail: 'x' });
  const s = await setup({ web, tokenFile: tf, dash: dashHandler() });
  try {
    const r = await s.client.call({ method: 'GET', path: '/api/analytics/usage' });
    assert.equal(r.lane, 'dashboard');
  } finally { s.close(); }
});

test('redirects are refused and oversized responses are cut off', async () => {
  const s = await setup({ gw: (q, r) => { if (q.url.startsWith('/api/jobs/aaaaaaaa1111')) { r.writeHead(302, { location: 'http://evil.example/' }); return r.end(); } r.writeHead(200, { 'content-type': 'application/json' }); r.end('{"jobs":[],"pad":"' + 'x'.repeat(LIMITS.maxResponse + 10) + '"}'); } });
  try {
    await assert.rejects(s.client.call({ method: 'GET', path: '/api/jobs/aaaaaaaa1111' }), /Pengalihan/);
    await assert.rejects(s.client.call({ method: 'GET', path: '/api/jobs' }), /terlalu besar/);
  } finally { s.close(); }
});

test('upstream errors are mapped and never expose the key; 401 becomes 502', async () => {
  const s = await setup({ gw: (q, r) => json(r, 401, { error: { message: `Invalid gateway key ${KEY}` } }) });
  try {
    const r = await s.client.call({ method: 'GET', path: '/api/jobs' });
    assert.equal(r.status, 502);
    assert.ok(!JSON.stringify(r.body).includes(KEY));
  } finally { s.close(); }
});

test('scrub strips secret-looking keys and literal secrets', () => {
  const out = scrub({ a: 1, api_key: 'k', nested: [{ token: 't', ok: 'has SECRETVALUE12345 inside' }], password_hash: 'x' }, ['SECRETVALUE12345']);
  assert.deepEqual(out, { a: 1, nested: [{ ok: 'has •••••••• inside' }] });
});

test('toggle skill validates names and audits without more than the name', async () => {
  const s = await setup({ dash: dashHandler((req, res) => json(res, 200, { ok: true })) });
  try {
    await assert.rejects(s.client.call({ method: 'PUT', path: '/api/skills/toggle', body: { name: '../x', enabled: true } }), /tidak valid/);
    const r = await s.client.call({ method: 'PUT', path: '/api/skills/toggle', body: { name: 'web-search', enabled: false } });
    assert.equal(r.audit.detail, 'skill=web-search enabled=false');
  } finally { s.close(); }
});

test('dashboard token rotation (dashboard restarted) is recovered with one refresh after a 401', async () => {
  let tok = 'A'.repeat(43);
  const dash = (req, res) => {
    if (req.url === '/') { res.writeHead(200, { 'content-type': 'text/html' }); return res.end(`window.__HERMES_SESSION_TOKEN__="${tok}";`); }
    if (req.headers['x-hermes-session-token'] !== tok) return json(res, 401, { detail: 'Unauthorized' });
    return json(res, 200, { active: '', providers: [], builtin_files: {} });
  };
  const s = await setup({ dash });
  try {
    assert.equal((await s.client.call({ method: 'GET', path: '/api/memory' })).status, 200);
    tok = 'B'.repeat(43);
    assert.equal((await s.client.call({ method: 'GET', path: '/api/memory' })).status, 200);
    assert.equal(s.d.seen.filter((x) => x.url === '/').length, 2);
  } finally { s.close(); }
});

test('internal routes are refused for the browser-facing call and work with {internal:true}', async () => {
  await assert.rejects(createClient({ targets: () => ({ gateway: { base: 'http://127.0.0.1:1', key: KEY }, webapp: { base: 'http://127.0.0.1:1' }, dashboard: { base: 'http://127.0.0.1:1' } }) }).call({ method: 'POST', path: '/api/skills', body: { name: 'portal-workspace', content: 'x' } }), (e) => e.status === 404);
  const s = await setup({ gw: (q, r) => json(r, 200, { data: [] }) });
  try {
    await assert.rejects(s.client.call({ method: 'GET', path: '/api/sessions' }), (e) => e.status === 404);
    assert.equal((await s.client.call({ method: 'GET', path: '/api/sessions', query: { limit: '5' } }, { internal: true })).status, 200);
  } finally { s.close(); }
});

test('media index: refs only under the Hermes home, deduplicated, bad ids skipped', async () => {
  const { refsInText, mediaIndex, kindOf } = require('../hermes-webapp-media');
  const home = 'C:\\Data\\x\\hermes';
  const a = 'C:\\Data\\x\\hermes\\image_cache\\a.png';
  const t = `ok ${a} and C:/Data/x/hermes/cache/audio/b.mp3, C:\\Windows\\evil.png C:\\Data\\x\\hermes\\..\\z.png dup ${a}`;
  assert.deepEqual(refsInText(t, home), [a, 'C:/Data/x/hermes/cache/audio/b.mp3']);
  assert.equal(kindOf('x.MP4'), 'video');
  const calls = [];
  const fake = {
    async call(i) {
      calls.push(i.path);
      if (i.path === '/api/sessions') return { status: 200, body: { data: [{ id: 'good-1', title: 'T' }, { id: '../bad' }, { id: 'hid', hidden: true }] } };
      return { status: 200, body: { data: [{ role: 'tool', content: 'saved C:\\Data\\x\\hermes\\images\\p.png', timestamp: 5 }, { role: 'user', content: 'C:\\Data\\x\\hermes\\images\\u.png' }] } };
    },
  };
  const r = await mediaIndex(fake, { home });
  assert.equal(r.items.length, 1);
  assert.equal(r.items[0].kind, 'image');
  assert.deepEqual(calls, ['/api/sessions', '/api/sessions/good-1/messages']);
});
