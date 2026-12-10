'use strict';
/*
 * Terminal WebSocket module: multi-tab, resumable, optional elevated tabs.
 *
 * server.js has ALREADY validated Origin + session cookie before calling
 * handleUpgrade(req, socket, head, ctx). One WebSocket = one tab.
 *
 * URL: /ws/terminal?shell=<powershell|cmd|pwsh>&elevated=<0|1>&resume=<id>&cols=&rows=
 *      /ws/terminal?probe=1   -> replies {t:'caps'} then closes
 *      /ws/terminal?close=1&resume=<id> -> kills that detached tab, then closes
 *
 * Client -> server (JSON text frames, max 64 KB):
 *   {t:'i', d:string}            keyboard / paste input
 *   {t:'r', c:int, r:int}        resize
 *   {t:'close'}                  explicit close: kill the shell now
 *   {t:'ping'}                   keepalive -> {t:'pong'}
 * Server -> client:
 *   {t:'caps', shells:[{id,label}], elevated:{allowed,available,reason}, maxTabs}
 *   {t:'ready', id, shell, elevated, resumed, expired}
 *   {t:'replay', d}              scrollback replay after a resume (client resets first)
 *   {t:'o', d}                   output
 *   {t:'exit', code}             shell exited (session is gone)
 *   {t:'error', code, message}   fatal for this socket; codes: bad_request, bad_shell,
 *                                elevated_denied, elevated_unavailable, limit,
 *                                spawn_failed, session_expired, taken_over
 *   {t:'pong'}
 *
 * A pty survives a dropped socket for RESUME_MS (5 min) with a ~200 KB
 * scrollback ring that is replayed on reattach. Only the same user can resume.
 * Elevated tabs are relayed to server/elevated-broker.js (127.0.0.1:3102).
 */

const http = require('http');
const crypto = require('crypto');
const { WebSocketServer, WebSocket } = require('ws');
const common = require('./common');
const broker = require('./elevated-broker');

// A tab whose web page is gone (closed, offline) is killed after this grace; the grace only exists so a
// page reload or short network blip can resume the same shell. Env override is for the test harness.
const RESUME_MS = Number(process.env.TERMINAL_RESUME_MS) || 30 * 1000;
const RING_MAX = 200 * 1024;
const MAX_PER_USER = 0; // 0 = no tab limit (reported to the client as maxTabs: 0)
const HARD_CAP_PER_USER = 200; // silent runaway guard, not a product limit
const MAX_MSG = 64 * 1024;
const RECHECK_MS = Number(process.env.TERMINAL_RECHECK_MS) || 60 * 1000; // env: test harness only
const CMD_RATE_MAX = 30; // terminal.command audits per minute per session
const CMD_MAX_LEN = 300;
const LINEBUF_MAX = 4096;
const WS_BACKLOG_MAX = 8 * 1024 * 1024;
const ALLOW_UNELEVATED_BROKER = process.env.TERMINAL_BROKER_ALLOW_UNELEVATED === '1'; // test harness only
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_MSG, perMessageDeflate: false });
/** @type {Map<string, Session>} */
const sessions = new Map();

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
function send(ws, obj) {
  if (ws && ws.readyState === WebSocket.OPEN) {
    try { ws.send(JSON.stringify(obj)); } catch (_) { /* ignore */ }
  }
}

function fail(ws, code, message, closeCode = 4000) {
  send(ws, { t: 'error', code, message });
  try { ws.close(closeCode, code); } catch (_) { /* ignore */ }
}

function canElevate(user) {
  return !!user && user.role === 'admin' && Number(user.mfa_enabled) === 1;
}

function intParam(v, def, min, max) {
  const n = Number(v);
  if (!Number.isFinite(n)) return def;
  return Math.min(max, Math.max(min, Math.floor(n)));
}

/** Strip ANSI/OSC escapes and control chars from text destined for the audit log. */
function stripEscapes(s) {
  return s
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)?/g, '')
    .replace(/\x1b\[[0-9;?<>=!]*[ -/]*[@-~]/g, '')
    .replace(/\x1b[@-Z\\-_]/g, '')
    .replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '');
}

const SECRET_WORDS = 'password|passwd|pwd|pass(?!thru)|token|secret|api[_-]?key|apikey|access[_-]?key|client[_-]?secret|auth';
const REDACTIONS = [
  // Authorization: Bearer x  (first, so the generic rule below can't eat "Bearer" and leave the token)
  [/(Bearer\s+)\S+/gi, '$1***'],
  // -Password x / -Token "x" / -ApiKey 'x'
  [new RegExp(`(-(?:${SECRET_WORDS}|credential|key)[a-z]*[:\\s]+)("[^"]*"|'[^']*'|\\S+)`, 'gi'), '$1***'],
  // password=x, token: x, $env:API_KEY='x'
  [new RegExp(`((?:${SECRET_WORDS})[a-z_]*['"]?\\s*[=:]\\s*)("[^"]*"|'[^']*'|\\S+)`, 'gi'), '$1***'],
  // ConvertTo-SecureString anything
  [/(ConvertTo-SecureString)\b.*/gi, '$1 ***'],
  // net user name password
  [/(\bnet(?:\.exe)?\s+user\s+\S+\s+)(?!\/)\S+/gi, '$1***'],
  // scheme://user:pass@host
  [/(\b[a-z][a-z0-9+.-]*:\/\/[^\s:/@]+:)[^\s@/]+@/gi, '$1***@'],
];

function sanitizeCommand(line) {
  let s = stripEscapes(line).trim();
  for (const [re, rep] of REDACTIONS) s = s.replace(re, rep);
  if (s.length > CMD_MAX_LEN) s = s.slice(0, CMD_MAX_LEN) + '…';
  return s;
}

// ---------------------------------------------------------------------------
// Broker client
// ---------------------------------------------------------------------------
let healthCache = { at: 0, value: null };

/** -> {available:boolean, reason:string|null} ; cached 5 s */
function brokerHealth() {
  if (healthCache.value && Date.now() - healthCache.at < 5000) return Promise.resolve(healthCache.value);
  return new Promise((resolve) => {
    const done = (value) => { healthCache = { at: Date.now(), value }; resolve(value); };
    const secret = broker.readSecret();
    if (!secret) return done({ available: false, reason: 'no_secret' });
    const req = http.get({
      host: broker.BROKER_HOST, port: broker.BROKER_PORT, path: '/health', timeout: 1500,
      headers: { Authorization: `Bearer ${secret}` },
    }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { if (body.length < 8192) body += c; });
      res.on('end', () => {
        if (res.statusCode !== 200) return done({ available: false, reason: `http_${res.statusCode}` });
        try {
          const j = JSON.parse(body);
          if (!j.ok) return done({ available: false, reason: 'not_ok' });
          if (!j.elevated && !ALLOW_UNELEVATED_BROKER) return done({ available: false, reason: 'not_elevated' });
          return done({ available: true, reason: null });
        } catch (_) { return done({ available: false, reason: 'bad_health' }); }
      });
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', () => done({ available: false, reason: 'unreachable' }));
  });
}

/** Spawn a shell in the broker. Resolves a backend {write,resize,kill,onData,onExit}. */
function spawnViaBroker(shell, cols, rows, username) {
  return new Promise((resolve, reject) => {
    const secret = broker.readSecret();
    if (!secret) return reject(new Error('no_secret'));
    const bws = new WebSocket(`ws://${broker.BROKER_HOST}:${broker.BROKER_PORT}/pty`, {
      headers: { Authorization: `Bearer ${secret}` },
      handshakeTimeout: 3000,
      perMessageDeflate: false,
      maxPayload: 16 * 1024 * 1024,
    });
    let spawned = false;
    let killed = false;
    let onData = () => {};
    let onExit = () => {};
    let exited = false;
    const fireExit = (code) => { if (!exited) { exited = true; onExit(code); } };
    const out = (obj) => { if (bws.readyState === WebSocket.OPEN) bws.send(JSON.stringify(obj)); };
    const backend = {
      write: (d) => out({ t: 'i', d }),
      resize: (c, r) => out({ t: 'r', c, r }),
      kill: () => { killed = true; out({ t: 'kill' }); setTimeout(() => { try { bws.terminate(); } catch (_) { /* ignore */ } }, 1000).unref(); },
      onData: (fn) => { onData = fn; },
      onExit: (fn) => { onExit = fn; },
    };
    bws.on('open', () => out({ t: 'spawn', shell, cols, rows, user: username }));
    bws.on('message', (raw) => {
      let msg;
      try { msg = JSON.parse(raw.toString('utf8')); } catch (_) { return; }
      if (!msg || typeof msg !== 'object') return;
      if (msg.t === 'o' && typeof msg.d === 'string') onData(msg.d);
      else if (msg.t === 'spawned') {
        if (!msg.elevated && !ALLOW_UNELEVATED_BROKER) {
          killed = true; out({ t: 'kill' }); bws.close();
          return reject(new Error('not_elevated'));
        }
        spawned = true; resolve(backend);
      } else if (msg.t === 'exit') fireExit(typeof msg.code === 'number' ? msg.code : null);
      else if (msg.t === 'error' && !spawned) reject(new Error(String(msg.code || 'broker_error')));
    });
    bws.on('error', (err) => { if (!spawned) reject(err); });
    bws.on('close', () => {
      if (!spawned) reject(new Error('broker_closed'));
      else if (!killed) fireExit(null);
    });
  });
}

function spawnLocal(shell, cols, rows) {
  const p = broker.spawnShellPty(shell, cols, rows);
  let onExit = () => {};
  p.onExit(({ exitCode }) => onExit(exitCode));
  return {
    pid: p.pid,
    write: (d) => { try { p.write(d); } catch (_) { /* ignore */ } },
    resize: (c, r) => { try { p.resize(c, r); } catch (_) { /* ignore */ } },
    kill: () => { try { p.kill(); } catch (_) { /* ignore */ } },
    onData: (fn) => { p.onData(fn); },
    onExit: (fn) => { onExit = fn; },
  };
}

// ---------------------------------------------------------------------------
// Session
// ---------------------------------------------------------------------------
class Session {
  constructor({ id, ctx, shell, elevated, backend }) {
    this.id = id;
    this.userId = ctx.user.id;
    this.username = ctx.user.username;
    this.sessionToken = ctx.user.sessionToken;
    this.ip = ctx.ip;
    this.userAgent = ctx.userAgent;
    this.shell = shell;
    this.elevated = elevated;
    this.backend = backend;
    this.startedAt = Date.now();
    this.ws = null;
    this.detachTimer = null;
    this.ended = false;
    this.ring = [];
    this.ringLen = 0;
    this.bytesIn = 0;
    this.bytesOut = 0;
    this.lineBuf = '';
    this.escState = 0; // 0 normal, 1 after ESC, 2 CSI, 3 OSC, 4 SS3
    this.cmdTimes = [];
    this.cmdCount = 0;
    this.cmdSuppressed = 0;

    backend.onData((d) => this.output(d));
    backend.onExit((code) => {
      send(this.ws, { t: 'exit', code });
      this.end(`exited (${code === null ? '?' : code})`, 1000);
    });
  }

  auditBase() {
    return { userId: this.userId, username: this.username, ip: this.ip, userAgent: this.userAgent, category: 'terminal', sessionRef: this.id };
  }

  output(d) {
    this.bytesOut += Buffer.byteLength(d, 'utf8');
    this.ring.push(d);
    this.ringLen += d.length;
    while (this.ringLen > RING_MAX && this.ring.length > 1) this.ringLen -= this.ring.shift().length;
    if (this.ringLen > RING_MAX) { this.ring[0] = this.ring[0].slice(-RING_MAX); this.ringLen = this.ring[0].length; }
    const ws = this.ws;
    if (ws && ws.readyState === WebSocket.OPEN) {
      if (ws.bufferedAmount > WS_BACKLOG_MAX) {
        // Client can't keep up: drop the socket; it will resume and get the ring replay.
        try { ws.terminate(); } catch (_) { /* ignore */ }
        return;
      }
      send(ws, { t: 'o', d });
    }
  }

  input(d) {
    this.bytesIn += Buffer.byteLength(d, 'utf8');
    this.backend.write(d);
    this.trackCommand(d);
  }

  /** Approximate line editor for command auditing (not a security boundary). */
  trackCommand(d) {
    for (const ch of d) {
      const c = ch.codePointAt(0);
      if (this.escState === 1) {
        this.escState = ch === '[' ? 2 : ch === ']' ? 3 : ch === 'O' ? 4 : 0;
        continue;
      }
      if (this.escState === 2) { if (c >= 0x40 && c <= 0x7e) this.escState = 0; continue; }
      if (this.escState === 3) { if (c === 0x07) this.escState = 0; else if (c === 0x1b) this.escState = 1; continue; }
      if (this.escState === 4) { this.escState = 0; continue; }
      if (c === 0x1b) { this.escState = 1; continue; }
      if (c === 0x0d || c === 0x0a) { this.flushLine(); continue; }
      if (c === 0x7f || c === 0x08) { this.lineBuf = this.lineBuf.slice(0, -1); continue; }
      if (c === 0x03 || c === 0x15) { this.lineBuf = ''; continue; } // Ctrl+C / Ctrl+U
      if (c < 0x20) continue;
      if (this.lineBuf.length < LINEBUF_MAX) this.lineBuf += ch;
    }
  }

  flushLine() {
    const raw = this.lineBuf;
    this.lineBuf = '';
    const line = sanitizeCommand(raw);
    if (!line) return;
    const now = Date.now();
    while (this.cmdTimes.length && now - this.cmdTimes[0] > 60_000) this.cmdTimes.shift();
    if (this.cmdTimes.length >= CMD_RATE_MAX) { this.cmdSuppressed += 1; return; }
    this.cmdTimes.push(now);
    this.cmdCount += 1;
    common.audit({ ...this.auditBase(), action: 'terminal.command', detail: `${this.elevated ? '[admin] ' : ''}${this.shell}> ${line}` });
  }

  attach(ws, ctx, { resumed, expired }) {
    if (this.ws && this.ws !== ws) {
      fail(this.ws, 'taken_over', 'Tab dibuka di tempat lain', 4002);
    }
    if (this.detachTimer) { clearTimeout(this.detachTimer); this.detachTimer = null; }
    this.ws = ws;
    this.ip = ctx.ip;
    this.userAgent = ctx.userAgent;
    this.sessionToken = ctx.user.sessionToken;
    send(ws, { t: 'ready', id: this.id, shell: this.shell, elevated: this.elevated, resumed, expired });
    if (resumed && this.ringLen) send(ws, { t: 'replay', d: this.ring.join('') });

    ws.on('message', (raw, isBinary) => this.onMessage(ws, raw, isBinary));
    ws.on('close', () => this.detach(ws));
    ws.on('error', () => this.detach(ws));
  }

  onMessage(ws, raw, isBinary) {
    if (this.ended || this.ws !== ws) return;
    if (isBinary || raw.length > MAX_MSG) return fail(ws, 'bad_request', 'Pesan tidak valid', 1009);
    let msg;
    try { msg = JSON.parse(raw.toString('utf8')); } catch (_) { return; }
    if (!msg || typeof msg !== 'object' || typeof msg.t !== 'string') return;
    switch (msg.t) {
      case 'i':
        if (typeof msg.d === 'string' && msg.d.length > 0 && msg.d.length <= MAX_MSG) this.input(msg.d);
        return;
      case 'r':
        if (Number.isInteger(msg.c) && Number.isInteger(msg.r)) {
          this.backend.resize(intParam(msg.c, 120, 2, 500), intParam(msg.r, 30, 2, 300));
        }
        return;
      case 'close':
        this.end('closed by user', 1000);
        return;
      case 'ping':
        send(ws, { t: 'pong' });
        return;
      default:
        return;
    }
  }

  detach(ws) {
    if (this.ws !== ws) return;
    this.ws = null;
    if (this.ended) return;
    if (this.detachTimer) clearTimeout(this.detachTimer);
    this.detachTimer = setTimeout(() => this.end('detached timeout'), RESUME_MS);
    this.detachTimer.unref();
  }

  end(reason, closeCode = 1000) {
    if (this.ended) return;
    this.ended = true;
    if (this.detachTimer) { clearTimeout(this.detachTimer); this.detachTimer = null; }
    try { this.backend.kill(); } catch (_) { /* ignore */ }
    sessions.delete(this.id);
    common.remoteSessionEnd(this.id, { reason, bytesIn: this.bytesIn, bytesOut: this.bytesOut });
    const secs = Math.round((Date.now() - this.startedAt) / 1000);
    common.audit({
      ...this.auditBase(),
      action: 'terminal.close',
      detail: `shell=${this.shell} elevated=${this.elevated ? 1 : 0} duration=${secs}s in=${this.bytesIn}B out=${this.bytesOut}B commands=${this.cmdCount}${this.cmdSuppressed ? ` suppressed=${this.cmdSuppressed}` : ''} reason=${reason}`,
    });
    if (this.ws) {
      const ws = this.ws;
      this.ws = null;
      try { ws.close(closeCode, reason.slice(0, 100)); } catch (_) { /* ignore */ }
    }
  }
}

// ---------------------------------------------------------------------------
// Periodic session re-validation (revoked / expired login -> kill that user's ptys)
// ---------------------------------------------------------------------------
// Also re-checks role + MFA (+ elevation rights for elevated tabs), so a
// demotion, MFA reset or disable kills already-open shells within RECHECK_MS.
function canUseTerminal(u) {
  return !!u && (u.role === 'admin' || u.role === 'operator');
}

setInterval(() => {
  const verdict = new Map();
  for (const s of sessions.values()) {
    if (s.ended) continue;
    let u = verdict.get(s.sessionToken);
    if (u === undefined) {
      // Transient DB trouble: keep the shell alive until the next check.
      u = (() => { try { return common.sessionUser(s.sessionToken); } catch (_) { return 'db_error'; } })();
      verdict.set(s.sessionToken, u);
    }
    const ok = u === 'db_error'
      || (!!u && u.id === s.userId && canUseTerminal(u) && (!s.elevated || canElevate(u)));
    if (!ok) {
      send(s.ws, { t: 'error', code: 'session_expired', message: 'Sesi login berakhir' });
      s.end(u ? 'permission lost (role/MFA)' : 'login session revoked/expired', 4001);
    }
  }
}, RECHECK_MS).unref();

// ---------------------------------------------------------------------------
// Upgrade / connection
// ---------------------------------------------------------------------------
/** ctx: { user, ip, userAgent, url } — auth + origin already checked by server.js */
function handleUpgrade(req, socket, head, ctx) {
  // Defence in depth: server.js already enforces session + MFA.
  if (!ctx || !canUseTerminal(ctx.user) || Number(ctx.user.mfa_enabled) !== 1) {
    common.audit({ userId: ctx && ctx.user ? ctx.user.id : null, username: ctx && ctx.user ? ctx.user.username : null,
      action: 'security.forbidden', detail: `/ws/terminal (role ${ctx && ctx.user ? ctx.user.role : '-'})`,
      ip: ctx ? ctx.ip : null, category: 'security', severity: 'warning', userAgent: ctx ? ctx.userAgent : null });
    return common.rejectUpgrade(socket, 403, 'Forbidden');
  }
  wss.handleUpgrade(req, socket, head, (ws) => {
    onConnection(ws, ctx).catch((err) => {
      console.error('[terminal] connection error:', err && err.message);
      fail(ws, 'spawn_failed', 'Gagal membuka terminal', 1011);
    });
  });
}

async function onConnection(ws, ctx) {
  const q = ctx.url ? ctx.url.searchParams : new URLSearchParams();
  const user = ctx.user;
  const base = { userId: user.id, username: user.username, ip: ctx.ip, userAgent: ctx.userAgent, category: 'terminal' };

  if (q.get('probe') === '1') {
    const allowed = canElevate(user);
    const h = allowed ? await brokerHealth() : { available: false, reason: 'denied' };
    send(ws, { t: 'caps', shells: broker.listShells(), elevated: { allowed, available: h.available, reason: h.reason }, maxTabs: MAX_PER_USER });
    try { ws.close(1000, 'probe'); } catch (_) { /* ignore */ }
    return;
  }

  // Early-arriving messages before 'ready' are dropped by design.
  const resume = q.get('resume');

  if (q.get('close') === '1') {
    // Kill a detached tab without attaching to it (tab closed while offline).
    const s = resume !== null && UUID_RE.test(resume) ? sessions.get(resume) : undefined;
    if (s && !s.ended && s.userId === user.id) s.end('closed by user');
    try { ws.close(1000, 'closed'); } catch (_) { /* ignore */ }
    return;
  }
  if (resume !== null && UUID_RE.test(resume)) {
    const s = sessions.get(resume);
    if (s && !s.ended && s.userId === user.id) {
      if (s.elevated && !canElevate(user)) {
        common.audit({ ...base, action: 'terminal.elevated.denied', detail: `resume ${s.shell}`, severity: 'warning', sessionRef: s.id });
        s.end('elevated permission lost', 4003);
        return fail(ws, 'elevated_denied', 'Butuh peran admin dengan MFA aktif', 4003);
      }
      common.audit({ ...base, action: 'terminal.resume', detail: `shell=${s.shell} elevated=${s.elevated ? 1 : 0}`, severity: s.elevated ? 'warning' : 'info', sessionRef: s.id });
      s.attach(ws, ctx, { resumed: true, expired: false });
      return;
    }
  }
  const expired = resume !== null;

  let shell = q.get('shell') || 'powershell';
  if (process.platform !== 'win32' && !broker.resolveShell(shell) && ['powershell', 'cmd', 'pwsh'].includes(shell)) {
    const first = broker.listShells()[0]; // POSIX host: fall back to the first available shell
    if (first) shell = first.id;
  }
  if (!broker.resolveShell(shell)) return fail(ws, 'bad_shell', 'Shell tidak tersedia', 4004);
  const elevated = q.get('elevated') === '1';
  const cols = intParam(q.get('cols'), 120, 2, 500);
  const rows = intParam(q.get('rows'), 30, 2, 300);

  let live = pendingSpawns.get(user.id) || 0; // spawns still awaiting the broker count too
  for (const s of sessions.values()) if (s.userId === user.id && !s.ended) live += 1;
  const cap = MAX_PER_USER > 0 ? MAX_PER_USER : HARD_CAP_PER_USER;
  if (live >= cap) {
    return fail(ws, 'limit', `Maksimal ${cap} tab terminal aktif`, 4005);
  }

  pendingSpawns.set(user.id, (pendingSpawns.get(user.id) || 0) + 1);
  try {
    await spawnAndAttach(ws, ctx, { user, base, shell, elevated, cols, rows, expired });
  } finally {
    const n = (pendingSpawns.get(user.id) || 1) - 1;
    if (n > 0) pendingSpawns.set(user.id, n); else pendingSpawns.delete(user.id);
  }
}

/** Per-user count of shells being spawned (closes the cap race across the broker await). */
const pendingSpawns = new Map();

async function spawnAndAttach(ws, ctx, { user, base, shell, elevated, cols, rows, expired }) {
  let backend;
  if (elevated) {
    if (!canElevate(user)) {
      common.audit({ ...base, action: 'terminal.elevated.denied', detail: `shell=${shell} role=${user.role} mfa=${Number(user.mfa_enabled) === 1 ? 1 : 0}`, severity: 'warning' });
      return fail(ws, 'elevated_denied', 'Butuh peran admin dengan MFA aktif', 4003);
    }
    const h = await brokerHealth();
    if (!h.available) {
      common.audit({ ...base, action: 'terminal.elevated.unavailable', detail: `shell=${shell} reason=${h.reason}`, severity: 'warning' });
      return fail(ws, 'elevated_unavailable', 'Mode administrator belum aktif — jalankan scripts/register-elevated-broker.ps1 sebagai administrator', 4006);
    }
    try {
      backend = await spawnViaBroker(shell, cols, rows, user.username);
    } catch (err) {
      healthCache = { at: 0, value: null };
      common.audit({ ...base, action: 'terminal.elevated.unavailable', detail: `shell=${shell} reason=${String(err && err.message).slice(0, 100)}`, severity: 'warning' });
      return fail(ws, 'elevated_unavailable', 'Mode administrator belum aktif — jalankan scripts/register-elevated-broker.ps1 sebagai administrator', 4006);
    }
  } else {
    try {
      backend = spawnLocal(shell, cols, rows);
    } catch (err) {
      return fail(ws, 'spawn_failed', 'Gagal menjalankan shell', 4007);
    }
  }

  const id = crypto.randomUUID();
  const s = new Session({ id, ctx, shell, elevated, backend });
  sessions.set(id, s);
  common.remoteSessionStart({ id, kind: 'terminal', userId: user.id, username: user.username, ip: ctx.ip, userAgent: ctx.userAgent, shell, elevated });
  common.audit({ ...base, action: 'terminal.open', detail: `shell=${shell} elevated=${elevated ? 1 : 0}`, severity: elevated ? 'warning' : 'info', sessionRef: id });

  // The client may have gone away while we were spawning (broker round-trip);
  // it never learned the id, so it cannot resume -> end now.
  if (ws.readyState !== WebSocket.OPEN) {
    s.end('client left before ready');
    return;
  }
  s.attach(ws, ctx, { resumed: false, expired });
}

module.exports = { handleUpgrade, _test: { sanitizeCommand, stripEscapes, sessions } };
