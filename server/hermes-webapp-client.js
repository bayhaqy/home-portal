'use strict';
// Server-side client for the Hermes "webapp" REST surface (the same python routers the browser Desktop at
// webapp.example.com uses). CommonJS so server.js-side modules and Next route handlers can share it.
//
// Security model (see SECURITY.md):
//   * Fixed loopback targets only (127.0.0.1 / ::1 / localhost, port from Hermes' own config or env); no
//     caller-supplied host, scheme, port, redirect (redirect:'manual').
//   * STRICT allowlist of (method, path pattern); path params, query keys/values and request bodies are
//     validated per route. Anything else -> 404/405 before a socket is opened.
//   * Credentials are read server-side only and never returned, logged or forwarded:
//       gateway   -> Bearer API key (config.yaml / .env, same as src/lib/hermes.ts), process of the Webapp
//       webapp    -> %HERMES_HOME%/webapp/session-token (X-Hermes-Session-Token). Only usable while the
//                    Webapp listener is NOT behind the sign-in gate (/api/status auth_required === false);
//                    re-read whenever the file changes.
//       dashboard -> loopback `hermes dashboard` (default 127.0.0.1:9119): its per-process session token is
//                    served inside its own loopback index.html; fetched server-side, cached, refreshed on 401.
//   * Browser cookies/headers are never forwarded (the caller passes only method/path/query/body).
//   * Response size capped, secrets (api keys, tokens, passwords, chat/user ids of cron origins) stripped.
//   * Mutations return an `audit` descriptor with ids/lengths only.
const fs = require('fs');
const path = require('path');
const { readConf, hermesHome } = require('./hermes-conf');

const SKILL_NAME = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,100}$/;
const SAFE_SEG = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;
const TOKEN_RE = /^[A-Za-z0-9_-]{20,128}$/;
const TOKEN_IN_HTML = /__HERMES_SESSION_TOKEN__\s*=\s*"([A-Za-z0-9_-]{20,128})"/;

const LIMITS = {
  timeoutMs: 15_000,
  heavyTimeoutMs: 90_000, // transcribe / speak round trip to a provider
  maxResponse: 2 * 1024 * 1024,
  maxAudioResponse: 16 * 1024 * 1024,
  maxAudioUpload: 12 * 1024 * 1024, // data URL chars (~9 MB of audio); Hermes' own cap is 25 MB
  maxSpeakChars: 1500,
  maxPrompt: 8000,
  maxSdp: 64 * 1024, // a WebRTC offer is ~2-8 KB
  maxName: 120,
  maxSchedule: 120,
};

class WebappError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
const bad = (m) => new WebappError(400, m);

const obj = (b) => (b && typeof b === 'object' && !Array.isArray(b) ? b : null);
function str(v, max, label, { required = true } = {}) {
  if (v == null || v === '') {
    if (required) throw bad(`${label} wajib diisi`);
    return undefined;
  }
  if (typeof v !== 'string') throw bad(`${label} tidak valid`);
  const s = v.trim();
  if (!s && required) throw bad(`${label} wajib diisi`);
  if (s.length > max) throw bad(`${label} terlalu panjang (maks. ${max} karakter)`);
  return s;
}

// ------------------------------------------------------------------------------------------ allowlist
// lane 'gateway' = the gateway process on :8642 (API key). lane 'web' = routers that only exist on the
// Webapp/dashboard surface (resolved to the Webapp listener if usable, else the loopback dashboard).
const ROUTES = [
  // ---- Cron ("Tugas terjadwal"): the gateway's own /api/jobs = the same jobs store the Webapp shows.
  { id: 'jobs.list', lane: 'gateway', method: 'GET', re: /^\/api\/jobs$/, query: { include_disabled: /^(true|false)$/ }, shape: 'jobs' },
  {
    id: 'jobs.create', lane: 'gateway', method: 'POST', re: /^\/api\/jobs$/, mutate: true, shape: 'job',
    body(b) {
      const o = obj(b);
      if (!o) throw bad('Isi permintaan tidak valid');
      const out = {
        name: str(o.name, LIMITS.maxName, 'Nama'),
        schedule: str(o.schedule, LIMITS.maxSchedule, 'Jadwal'),
        prompt: str(o.prompt, LIMITS.maxPrompt, 'Perintah'),
        deliver: 'local', // never let the browser choose a delivery channel (no outbound messages)
      };
      if (o.repeat != null) {
        if (!Number.isInteger(o.repeat) || o.repeat < 1 || o.repeat > 1000) throw bad('Pengulangan tidak valid');
        out.repeat = o.repeat;
      }
      return out;
    },
    audit: (p, b) => `job=new name_len=${b.name.length} prompt_len=${b.prompt.length}`,
  },
  { id: 'jobs.get', lane: 'gateway', method: 'GET', re: /^\/api\/jobs\/([a-f0-9]{8,32})$/, shape: 'job' },
  {
    id: 'jobs.patch', lane: 'gateway', method: 'PATCH', re: /^\/api\/jobs\/([a-f0-9]{8,32})$/, mutate: true, shape: 'job',
    body(b) {
      const o = obj(b);
      if (!o) throw bad('Isi permintaan tidak valid');
      const out = {};
      if (o.name !== undefined) out.name = str(o.name, LIMITS.maxName, 'Nama');
      if (o.schedule !== undefined) out.schedule = str(o.schedule, LIMITS.maxSchedule, 'Jadwal');
      if (o.prompt !== undefined) out.prompt = str(o.prompt, LIMITS.maxPrompt, 'Perintah');
      if (!Object.keys(out).length) throw bad('Tidak ada perubahan');
      return out;
    },
    audit: (p, b) => `job=${p[0]} fields=${Object.keys(b).join(',')}`,
  },
  { id: 'jobs.delete', lane: 'gateway', method: 'DELETE', re: /^\/api\/jobs\/([a-f0-9]{8,32})$/, mutate: true, audit: (p) => `job=${p[0]}` },
  { id: 'jobs.pause', lane: 'gateway', method: 'POST', re: /^\/api\/jobs\/([a-f0-9]{8,32})\/pause$/, mutate: true, noBody: true, shape: 'job', audit: (p) => `job=${p[0]}` },
  { id: 'jobs.resume', lane: 'gateway', method: 'POST', re: /^\/api\/jobs\/([a-f0-9]{8,32})\/resume$/, mutate: true, noBody: true, shape: 'job', audit: (p) => `job=${p[0]}` },
  { id: 'jobs.run', lane: 'gateway', method: 'POST', re: /^\/api\/jobs\/([a-f0-9]{8,32})\/run$/, mutate: true, noBody: true, shape: 'job', audit: (p) => `job=${p[0]}` },
  { id: 'jobs.runs', lane: 'web', method: 'GET', re: /^\/api\/cron\/jobs\/([a-f0-9]{8,32})\/runs$/, query: { limit: /^\d{1,2}$/ } },

  // ---- Internal read-only routes (only callable from server code via call(input, {internal:true}); never exposed
  // through the browser-facing /api/hermes/webapp route).
  { id: 'sessions.list', lane: 'gateway', internal: true, method: 'GET', re: /^\/api\/sessions$/, query: { limit: /^\d{1,3}$/ } },
  { id: 'sessions.messages', lane: 'gateway', internal: true, method: 'GET', re: /^\/api\/sessions\/([A-Za-z0-9][A-Za-z0-9_.:-]{0,127})\/messages$/, query: { limit: /^\d{1,3}$/, order: /^(latest|oldest)$/ }, maxBytes: 8 * 1024 * 1024 },

  {
    id: 'skills.create', lane: 'web', internal: true, method: 'POST', re: /^\/api\/skills$/, mutate: true,
    body(b) {
      const o = obj(b);
      if (!o || o.name !== 'portal-workspace') throw bad('Skill tidak diizinkan');
      return { name: o.name, content: str(o.content, 6000, 'Isi skill'), category: 'portal' };
    },
    audit: (p, b) => `skill=${b.name} len=${b.content.length}`,
  },

  // ---- Skills / memory / analytics (read-mostly; Webapp-only routers)
  { id: 'skills.list', lane: 'web', method: 'GET', re: /^\/api\/skills$/, shape: 'skills' },
  {
    id: 'skills.toggle', lane: 'web', method: 'PUT', re: /^\/api\/skills\/toggle$/, mutate: true,
    body(b) {
      const o = obj(b);
      if (!o || typeof o.enabled !== 'boolean') throw bad('Isi permintaan tidak valid');
      const name = str(o.name, 100, 'Nama skill');
      if (!SKILL_NAME.test(name)) throw bad('Nama skill tidak valid');
      return { name, enabled: o.enabled };
    },
    audit: (p, b) => `skill=${b.name} enabled=${b.enabled}`,
  },
  { id: 'memory.status', lane: 'web', method: 'GET', re: /^\/api\/memory$/, shape: 'memory' },
  { id: 'analytics.usage', lane: 'web', method: 'GET', re: /^\/api\/analytics\/usage$/, query: { days: /^\d{1,3}$/ } },
  { id: 'analytics.models', lane: 'web', method: 'GET', re: /^\/api\/analytics\/models$/, query: { days: /^\d{1,3}$/ } },
  { id: 'status', lane: 'web', method: 'GET', re: /^\/api\/status$/, shape: 'status' },

  // ---- Audio relay (no files kept by the portal; Hermes deletes its temp files)
  {
    id: 'audio.transcribe', lane: 'web', method: 'POST', re: /^\/api\/audio\/transcribe$/, mutate: true, heavy: true, audit: (p, b) => `audio_len=${b.data_url.length}`,
    body(b) {
      const o = obj(b);
      if (!o) throw bad('Isi permintaan tidak valid');
      const data = typeof o.data_url === 'string' ? o.data_url : '';
      const comma = data.indexOf(',');
      if (comma < 0 || comma > 200 || !/^data:(audio\/[a-z0-9.+-]+|video\/webm)(;[^,;]*)*;base64$/i.test(data.slice(0, comma)) || !/^[A-Za-z0-9+/=]+$/.test(data.slice(comma + 1))) {
        throw bad('Audio tidak valid');
      }
      if (data.length > LIMITS.maxAudioUpload) throw new WebappError(413, 'Rekaman terlalu besar');
      return { data_url: data };
    },
  },
  {
    id: 'audio.speak', lane: 'web', method: 'POST', re: /^\/api\/audio\/speak$/, mutate: true, heavy: true, bigResponse: true, audit: (p, b) => `text_len=${b.text.length}`,
    body(b) {
      const o = obj(b);
      if (!o) throw bad('Isi permintaan tidak valid');
      return { text: str(o.text, LIMITS.maxSpeakChars, 'Teks') };
    },
  },
  // ---- GPT-Live (full-duplex voice). status = non-secret readiness; session = exchange of the browser's SDP
  // offer for an answer using Hermes' OpenAI key (server-side only; internal: reachable solely from the portal's
  // guarded /api/hermes/voice/live/session route, never through the generic webapp relay).
  { id: 'voice.live.status', lane: 'web', method: 'GET', re: /^\/api\/audio\/voice-live\/status$/, shape: 'liveStatus' },
  {
    id: 'voice.live.session', lane: 'web', internal: true, method: 'POST', re: /^\/api\/audio\/voice-live\/session$/, mutate: true, heavy: true, shape: 'liveSession',
    body(b) {
      const o = obj(b);
      const sdp = o && o.sdp;
      // byte-exact on purpose (the vendor parser needs the trailing CRLF): validate, never trim.
      if (typeof sdp !== 'string' || !sdp.startsWith('v=0') || sdp.length > LIMITS.maxSdp || sdp.includes(String.fromCharCode(0))) throw bad('Penawaran WebRTC tidak valid');
      return { sdp };
    },
  },
];

// Keys whose values must never leave the server.
const SECRET_KEY = /(^|[_-])(api[_-]?key|apikey|token|secret|password|passwd|authorization|credential|cookie)([_-]|$)/i;
const DROP_JOB_KEYS = new Set(['origin', 'fire_claim', 'live_execution', 'last_dispatch', 'base_url', 'script', 'monitor_script', 'monitor_url', 'monitor_state', 'workdir']);

function scrub(value, secrets, depth = 0) {
  if (depth > 12) return null;
  if (typeof value === 'string') {
    let s = value;
    for (const sec of secrets) if (sec && sec.length >= 8 && s.includes(sec)) s = s.split(sec).join('••••••••');
    return s;
  }
  if (Array.isArray(value)) return value.map((v) => scrub(v, secrets, depth + 1));
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (SECRET_KEY.test(k)) continue;
      out[k] = scrub(v, secrets, depth + 1);
    }
    return out;
  }
  return value;
}

function pickJob(j) {
  if (!j || typeof j !== 'object') return j;
  const o = {};
  for (const [k, v] of Object.entries(j)) if (!DROP_JOB_KEYS.has(k)) o[k] = v;
  if (o.latest_execution && typeof o.latest_execution === 'object') {
    const e = o.latest_execution;
    o.latest_execution = { status: e.status, started_at: e.started_at, finished_at: e.finished_at, error: e.error, delivery_outcome: e.delivery_outcome };
  }
  return o;
}

const SHAPES = {
  jobs: (b) => ({ jobs: Array.isArray(b && b.jobs) ? b.jobs.map(pickJob) : [] }),
  job: (b) => (b && b.job ? { job: pickJob(b.job) } : b),
  skills: (b) => (Array.isArray(b) ? b.map((s) => ({ name: s.name, description: s.description, category: s.category, enabled: s.enabled !== false, locked: !!s.locked, usage: s.usage, provenance: s.provenance })) : b),
  memory: (b) => ({
    active: (b && b.active) || '',
    providers: Array.isArray(b && b.providers) ? b.providers.map((p) => ({ name: p.name, description: p.description, available: !!p.available, configured: !!p.configured, status: p.status })) : [],
    builtin_files: (b && b.builtin_files) || {},
  }),
  liveStatus: (b) => ({
    available: !!(b && b.available),
    mode: b && typeof b.mode === 'string' ? b.mode : 'chained',
    reason: b && typeof b.reason === 'string' ? b.reason.slice(0, 200) : null,
    model: b && typeof b.model === 'string' ? b.model.slice(0, 60) : null,
    voice: b && typeof b.voice === 'string' ? b.voice.slice(0, 60) : null,
  }),
  // only the session id + the SDP answer ever leave the server
  liveSession: (b) => ({
    session: { id: b && b.session && typeof b.session.id === 'string' ? b.session.id.slice(0, 128) : '' },
    transport: { sdp: b && b.transport && typeof b.transport.sdp === 'string' ? b.transport.sdp : '' },
  }),
  status: (b) => ({ version: b && b.version, gateway_running: !!(b && b.gateway_running), gateway_state: b && b.gateway_state, auth_required: b && b.auth_required }),
};

// ------------------------------------------------------------------------------------------ path safety
/** Returns a normalised upstream path or null when it is not even shaped like a safe /api/ path. */
function normalizePath(p) {
  if (typeof p !== 'string' || p.length > 200 || !p.startsWith('/api/')) return null;
  if (/[?#\\%\s\0]/.test(p) || p.includes('//') || p.includes('..')) return null;
  const segs = p.split('/').slice(1);
  if (segs.some((s) => !SAFE_SEG.test(s))) return null;
  return p;
}

function matchRoute(method, p) {
  const np = normalizePath(p);
  if (!np) return { err: new WebappError(404, 'Tidak ditemukan') };
  let pathMatched = false;
  for (const r of ROUTES) {
    const m = r.re.exec(np);
    if (!m) continue;
    pathMatched = true;
    if (r.method === String(method).toUpperCase()) return { route: r, params: m.slice(1), path: np };
  }
  return { err: pathMatched ? new WebappError(405, 'Metode tidak diizinkan') : new WebappError(404, 'Tidak ditemukan') };
}

function cleanQuery(route, query) {
  const out = [];
  for (const [k, v] of Object.entries(query || {})) {
    const rule = route.query && route.query[k];
    if (!rule) throw bad(`Parameter tidak diizinkan: ${String(k).slice(0, 30)}`);
    if (typeof v !== 'string' || !rule.test(v)) throw bad(`Parameter tidak valid: ${k}`);
    out.push(`${encodeURIComponent(k)}=${encodeURIComponent(v)}`);
  }
  return out.length ? `?${out.join('&')}` : '';
}

// ------------------------------------------------------------------------------------------ targets
function loopbackUrl(raw, fallbackPort) {
  // env overrides (tests) must still be loopback http URLs
  try {
    const u = new URL(raw);
    if (u.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname) || u.username || u.password) return null;
    return `http://${u.hostname}:${u.port || fallbackPort}`;
  } catch (_) {
    return null;
  }
}
function portFrom(v, d) {
  const n = Number(v);
  return Number.isInteger(n) && n >= 1024 && n <= 65535 ? n : d;
}

function webappPortFromConfig() {
  try {
    const t = fs.readFileSync(path.join(hermesHome(), 'config.yaml'), 'utf8');
    const m = /^webapp:\s*\r?\n((?:[ \t]+.*\r?\n?)+)/m.exec(t);
    const p = m && /^\s+port:\s*(\d+)/m.exec(m[1]);
    return portFrom(p && p[1], 9120);
  } catch (_) {
    return 9120;
  }
}

function targets() {
  const gw = readConf();
  return {
    gateway: { base: gw.baseUrl, key: gw.key },
    webapp: { base: loopbackUrl(process.env.HERMES_WEBAPP_URL || '', 9120) || `http://127.0.0.1:${webappPortFromConfig()}` },
    dashboard: { base: loopbackUrl(process.env.HERMES_DASHBOARD_URL || '', 9119) || `http://127.0.0.1:${portFrom(process.env.HERMES_DASHBOARD_PORT, 9119)}` },
  };
}

// ------------------------------------------------------------------------------------------ client
function createClient(opts = {}) {
  const fetchImpl = opts.fetch || fetch;
  const now = opts.now || (() => Date.now());
  const getTargets = opts.targets || targets;
  const tokenFile = opts.tokenFile || (() => path.join(hermesHome(), 'webapp', 'session-token'));

  // ---- credential caches (never exported)
  let fileTok = { mtime: -1, size: -1, token: '' };
  let dashTok = { token: '', at: 0, failAt: 0 };
  let webappProbe = { at: 0, usable: false, sig: '' };

  function readFileToken() {
    try {
      const f = tokenFile();
      const st = fs.statSync(f);
      if (st.mtimeMs === fileTok.mtime && st.size === fileTok.size) return fileTok.token;
      const t = fs.readFileSync(f, 'utf8').replace(/^﻿/, '').trim();
      fileTok = { mtime: st.mtimeMs, size: st.size, token: TOKEN_RE.test(t) ? t : '' };
      return fileTok.token;
    } catch (_) {
      fileTok = { mtime: -1, size: -1, token: '' };
      return '';
    }
  }

  async function rawFetch(url, init, { timeoutMs, maxBytes }) {
    const res = await fetchImpl(url, { ...init, redirect: 'manual', cache: 'no-store', signal: AbortSignal.timeout(timeoutMs) });
    if (res.status >= 300 && res.status < 400) throw new WebappError(502, 'Pengalihan dari Hermes ditolak');
    const reader = res.body && res.body.getReader ? res.body.getReader() : null;
    let text = '';
    if (reader) {
      const chunks = [];
      let n = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        n += value.byteLength;
        if (n > maxBytes) {
          try { await reader.cancel(); } catch (_) { /* ignore */ }
          throw new WebappError(502, 'Respons Hermes terlalu besar');
        }
        chunks.push(Buffer.from(value));
      }
      text = Buffer.concat(chunks).toString('utf8');
    } else {
      text = await res.text();
      if (text.length > maxBytes) throw new WebappError(502, 'Respons Hermes terlalu besar');
    }
    return { status: res.status, ct: res.headers.get('content-type') || '', text };
  }

  async function dashboardToken(force) {
    const t = now();
    if (!force && dashTok.token && t - dashTok.at < 10 * 60_000) return dashTok.token;
    if (!force && !dashTok.token && t - dashTok.failAt < 15_000) return '';
    try {
      const r = await rawFetch(`${getTargets().dashboard.base}/`, { method: 'GET', headers: { accept: 'text/html' } }, { timeoutMs: 4000, maxBytes: 256 * 1024 });
      const m = r.status === 200 ? TOKEN_IN_HTML.exec(r.text) : null;
      if (m) {
        dashTok = { token: m[1], at: t, failAt: 0 };
        return m[1];
      }
    } catch (_) { /* dashboard not running */ }
    dashTok = { token: '', at: 0, failAt: t };
    return '';
  }

  /** Is the Webapp listener reachable with the browser credential file (i.e. not behind the sign-in gate)? */
  async function webappUsable() {
    const t = now();
    const tok = readFileToken();
    if (t - webappProbe.at < 60_000 && webappProbe.sig === tok) return webappProbe.usable;
    let usable = false;
    if (tok) {
      try {
        const base = getTargets().webapp.base;
        const s = await rawFetch(`${base}/api/status`, { method: 'GET' }, { timeoutMs: 3000, maxBytes: 64 * 1024 });
        const j = s.status === 200 ? JSON.parse(s.text) : null;
        if (j && j.auth_required === false) {
          const c = await rawFetch(`${base}/api/skills`, { method: 'GET', headers: { 'X-Hermes-Session-Token': tok } }, { timeoutMs: 6000, maxBytes: 4 * 1024 * 1024 });
          usable = c.status === 200;
        }
      } catch (_) { /* unreachable */ }
    }
    webappProbe = { at: t, usable, sig: tok };
    return usable;
  }

  async function resolveLane(route) {
    if (route.lane === 'gateway') return { name: 'gateway' };
    if (await webappUsable()) return { name: 'webapp' };
    return { name: 'dashboard' };
  }

  async function headersFor(lane, force) {
    const h = { accept: 'application/json' };
    if (lane === 'gateway') {
      const { key } = getTargets().gateway;
      if (!key || key.length < 16) throw new WebappError(502, 'Kunci API Hermes tidak ditemukan');
      h.authorization = `Bearer ${key}`;
    } else if (lane === 'webapp') {
      const t = readFileToken();
      if (!t) throw new WebappError(502, 'Kredensial webapp Hermes tidak ditemukan');
      h['x-hermes-session-token'] = t;
    } else {
      const t = await dashboardToken(force);
      if (!t) throw new WebappError(503, 'Dasbor Hermes (127.0.0.1:9119) tidak berjalan atau tidak dapat dibaca');
      h['x-hermes-session-token'] = t;
    }
    return h;
  }

  function secretsNow() {
    return [getTargets().gateway.key, fileTok.token, dashTok.token];
  }

  /**
   * call({method, path, query?, body?}) -> {status, body, lane, audit?}. Never throws for upstream HTTP
   * errors (returns their status with a sanitised message); throws WebappError for local validation.
   */
  async function call({ method, path: p, query, body }, { internal = false } = {}) {
    const m = matchRoute(method, p);
    if (m.err) throw m.err;
    const { route, params } = m;
    if (route.internal && !internal) throw new WebappError(404, 'Tidak ditemukan');
    const qs = cleanQuery(route, query);
    let payload;
    if (route.body) payload = route.body(body);
    const lane = await resolveLane(route);
    const url = (base) => `${base}${m.path}${qs}`;
    const timeoutMs = route.heavy ? LIMITS.heavyTimeoutMs : LIMITS.timeoutMs;
    const maxBytes = route.maxBytes || (route.bigResponse ? LIMITS.maxAudioResponse : LIMITS.maxResponse);

    let r;
    for (let attempt = 0; attempt < 2; attempt++) {
      const headers = await headersFor(lane.name, attempt === 1);
      const base = getTargets()[lane.name].base;
      const init = { method: route.method, headers };
      if (payload !== undefined) {
        init.body = JSON.stringify(payload);
        headers['content-type'] = 'application/json';
      }
      try {
        r = await rawFetch(url(base), init, { timeoutMs, maxBytes });
      } catch (e) {
        if (e instanceof WebappError) throw e;
        throw new WebappError(502, lane.name === 'gateway' ? 'Gateway Hermes tidak dapat dihubungi' : 'Dasbor Hermes tidak dapat dihubungi');
      }
      if (r.status === 401 && lane.name === 'dashboard' && attempt === 0) continue; // token rotated -> refresh once
      if (r.status === 401 && lane.name === 'webapp') webappProbe = { at: 0, usable: false, sig: '' };
      break;
    }

    let parsed = null;
    if (r.text) {
      try { parsed = JSON.parse(r.text); } catch (_) { parsed = null; }
    }
    if (r.status >= 400) {
      const detail = parsed && (parsed.detail || parsed.error);
      let msg = typeof detail === 'string' ? detail : detail && typeof detail.message === 'string' ? detail.message : `Hermes HTTP ${r.status}`;
      msg = String(scrub(msg, secretsNow())).slice(0, 300);
      return { status: r.status === 401 || r.status === 403 ? 502 : r.status, body: { error: msg }, lane: lane.name };
    }
    let out = parsed === null ? { ok: true } : scrub(parsed, secretsNow());
    if (route.shape) out = SHAPES[route.shape](out);
    const res = { status: 200, body: out, lane: lane.name };
    if (route.mutate && route.audit) res.audit = { action: `hermes.webapp.${route.id}`, detail: route.audit(params, payload || {}) };
    return res;
  }

  /** Cheap availability summary for the UI (no secrets). */
  async function availability() {
    const out = { gateway: false, web: { available: false, lane: null } };
    try {
      const r = await call({ method: 'GET', path: '/api/jobs' });
      out.gateway = r.status === 200;
    } catch (_) { /* down */ }
    try {
      const r = await call({ method: 'GET', path: '/api/status' });
      out.web = { available: r.status === 200, lane: r.status === 200 ? r.lane : null };
    } catch (_) { /* down */ }
    return out;
  }

  return { call, availability, _test: { readFileToken, webappUsable, dashboardToken } };
}

let shared = null;
function client() {
  if (!shared) shared = createClient();
  return shared;
}

module.exports = { createClient, client, matchRoute, normalizePath, cleanQuery, scrub, pickJob, ROUTES, LIMITS, WebappError };
