'use strict';
// Browser Remote Desktop — WebSocket endpoint /ws/desktop.
//
// server.js has already checked Origin + session cookie before calling
// handleUpgrade(req, socket, head, ctx). We check the role ('rdp' permission:
// admin/operator), cap concurrent viewers, and run one DesktopHelper.exe per
// viewer (screen capture + input injection, see desktop-helper/DesktopHelper.cs).
//
// Browser <-> server protocol
//   server -> browser, binary: [u8 2][u32 seq][u16 count][u16 curX][u16 curY][u8 flags]
//                              then count x {u16 x,y,w,h; u32 len; JPEG}
//   server -> browser, text JSON: hello | info | status | clip | pong | notice | error
//   browser -> server, text JSON: {t:'mm'|'md'|'mu'|'wh'|'kd'|'ku'|'combo'|'text'|'releaseall'|
//                                     'clipget'|'clipset'|'ack'|'ping'|'quality'|'viewonly'|
//                                     'monitor'|'refresh'|'lock', ...}
//
// Mode admin: when the elevated broker (server/elevated-broker.js, 127.0.0.1:3102)
// is healthy, elevated, and the viewer has role admin, the helper is started
// by the broker (WS /desktop) so input also reaches elevated windows (no UIPI
// block). The broker relays the helper's stdout/stdin unchanged, so the
// browser protocol is identical; `info.elevated` tells the viewer which mode
// is active. Otherwise the helper is spawned locally (non-elevated) as before.

const { WebSocketServer, WebSocket } = require('ws');
const { spawn, execFile } = require('child_process');
const { EventEmitter } = require('events');
const http = require('http');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const common = require('./common');
const broker = require('./elevated-broker');

const ALLOW_UNELEVATED_BROKER = process.env.TERMINAL_BROKER_ALLOW_UNELEVATED === '1'; // test harness only

const HELPER_DIR = path.join(__dirname, 'desktop-helper');
const SRC = path.join(HELPER_DIR, 'DesktopHelper.cs');
const BIN = path.join(HELPER_DIR, 'bin');
const EXE = path.join(BIN, 'DesktopHelper.exe');
const WINDIR = process.env.WINDIR || process.env.SystemRoot || 'C:\\Windows';
const CSC_CANDIDATES = [
  path.join(WINDIR, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe'),
  path.join(WINDIR, 'Microsoft.NET', 'Framework', 'v4.0.30319', 'csc.exe'),
];

const MAX_VIEWERS = 2;
const MAX_CLIP = 1_000_000;
const SESSION_CHECK_MS = 60_000;
const KEEPALIVE_MS = 25_000;

// q = JPEG quality, fps cap, scale = % of physical resolution.
const PRESETS = {
  auto: { q: 60, fps: 15, scale: 75 },
  hemat: { q: 40, fps: 10, scale: 50 },
  seimbang: { q: 60, fps: 15, scale: 75 },
  tajam: { q: 80, fps: 20, scale: 100 },
};
const AUTO_SCALES = [50, 75, 100];
/** Starting scale for "auto" from the viewer's longest screen side in device px. */
const autoScale = (px) => (px >= 2400 ? 100 : px > 0 && px < 1000 ? 50 : 75);

const wss = new WebSocketServer({ noServer: true, maxPayload: 4 * 1024 * 1024, perMessageDeflate: false });
const active = new Map(); // id -> session
let reserved = 0;

// ---------------------------------------------------------------- helper build
let buildPromise = null;

function mtime(p) {
  try { return fs.statSync(p).mtimeMs; } catch (_) { return 0; }
}

function ensureHelper() {
  if (buildPromise) return buildPromise;
  buildPromise = new Promise((resolve, reject) => {
    const exeTime = mtime(EXE);
    if (exeTime && exeTime >= mtime(SRC)) return resolve(EXE);
    const csc = CSC_CANDIDATES.find((p) => fs.existsSync(p));
    if (!csc) return reject(new Error('csc.exe (.NET Framework 4) tidak ditemukan'));
    try { fs.mkdirSync(BIN, { recursive: true }); } catch (_) { /* ignore */ }
    const tmp = path.join(BIN, `DesktopHelper.${process.pid}.tmp.exe`);
    execFile(
      csc,
      ['/nologo', '/optimize+', '/unsafe', '/target:winexe', '/platform:anycpu', `/out:${tmp}`,
        '/r:System.Drawing.dll', '/r:System.Windows.Forms.dll', SRC],
      { windowsHide: true, timeout: 180_000 },
      (err, stdout, stderr) => {
        if (err) {
          try { fs.unlinkSync(tmp); } catch (_) { /* ignore */ }
          return reject(new Error(`Kompilasi helper gagal: ${String(stdout || stderr || err.message).slice(0, 800)}`));
        }
        try {
          fs.renameSync(tmp, EXE);
        } catch (e) {
          // Old exe in use by a running session: keep using it if present.
          try { fs.unlinkSync(tmp); } catch (_) { /* ignore */ }
          if (!exeTime) return reject(e);
        }
        resolve(EXE);
      },
    );
  }).catch((e) => {
    buildPromise = null;
    throw e;
  });
  return buildPromise;
}

// Warm up in the background so the first viewer doesn't wait for csc.
setImmediate(() => { ensureHelper().catch((e) => console.error('[desktop]', e.message)); });

// ---------------------------------------------------------------- broker (Mode admin)
let brokerHealthCache = { at: 0, value: null };

/** -> {available:boolean, reason:string|null}; cached 5 s. */
function desktopBrokerHealth() {
  const c = brokerHealthCache;
  if (c.value && Date.now() - c.at < 5000) return Promise.resolve(c.value);
  return new Promise((resolve) => {
    const done = (value) => { brokerHealthCache = { at: Date.now(), value }; resolve(value); };
    const secret = broker.readSecret();
    if (!secret) return done({ available: false, reason: 'no_secret' });
    const req = http.get({
      host: broker.BROKER_HOST, port: broker.BROKER_PORT, path: '/health', timeout: 1500,
      headers: { Authorization: `Bearer ${secret}` },
    }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (d) => { if (body.length < 8192) body += d; });
      res.on('end', () => {
        if (res.statusCode !== 200) return done({ available: false, reason: `http_${res.statusCode}` });
        try {
          const j = JSON.parse(body);
          if (!j.ok) return done({ available: false, reason: 'not_ok' });
          if (!j.elevated && !ALLOW_UNELEVATED_BROKER) return done({ available: false, reason: 'not_elevated' });
          if (!j.desktop) return done({ available: false, reason: 'broker_outdated' });
          if (!j.desktop.available) return done({ available: false, reason: String(j.desktop.reason || 'unavailable').slice(0, 40) });
          return done({ available: true, reason: null });
        } catch (_) { return done({ available: false, reason: 'bad_health' }); }
      });
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', () => done({ available: false, reason: 'unreachable' }));
  });
}

/**
 * Start the helper inside the broker. Resolves a ChildProcess-like object
 * ({stdin.write/end, stdout/stderr 'data', 'exit'/'error', kill}) so the
 * session code is the same for both modes.
 */
function spawnViaBroker({ user, slot, viewOnly, cfg }) {
  return new Promise((resolve, reject) => {
    const secret = broker.readSecret();
    if (!secret) return reject(new Error('no_secret'));
    const bws = new WebSocket(`ws://${broker.BROKER_HOST}:${broker.BROKER_PORT}/desktop`, {
      headers: { Authorization: `Bearer ${secret}` },
      handshakeTimeout: 3000,
      perMessageDeflate: false,
      maxPayload: 64 * 1024 * 1024,
    });
    const h = new EventEmitter();
    h.stdout = new EventEmitter();
    h.stderr = new EventEmitter();
    let spawned = false;
    let exited = false;
    h.stdin = {
      destroyed: false,
      on() { return this; },
      write(line) {
        if (!this.destroyed && bws.readyState === WebSocket.OPEN) bws.send(String(line).replace(/\n$/, ''));
        return true;
      },
      end() { this.destroyed = true; try { bws.close(1000, 'end'); } catch (_) { /* ignore */ } },
    };
    h.kill = () => { h.stdin.destroyed = true; try { bws.terminate(); } catch (_) { /* ignore */ } };
    const fireExit = (code) => {
      if (exited) return;
      exited = true;
      h.stdin.destroyed = true;
      h.emit('exit', code);
    };
    bws.on('open', () => {
      bws.send(JSON.stringify({ t: 'spawn', user, slot, viewonly: viewOnly, cfg: { q: cfg.q, fps: cfg.fps, scale: cfg.scale } }));
    });
    bws.on('message', (raw, isBinary) => {
      if (isBinary) { if (spawned) h.stdout.emit('data', raw); return; }
      let m;
      try { m = JSON.parse(raw.toString('utf8')); } catch (_) { return; }
      if (!m || typeof m !== 'object') return;
      if (m.t === 'spawned') {
        if (!m.elevated && !ALLOW_UNELEVATED_BROKER) {
          try { bws.close(); } catch (_) { /* ignore */ }
          return reject(new Error('not_elevated'));
        }
        spawned = true;
        h.pid = m.pid;
        resolve(h);
      } else if (m.t === 'err' && typeof m.d === 'string') h.stderr.emit('data', m.d);
      else if (m.t === 'exit') fireExit(typeof m.code === 'number' ? m.code : null);
      else if (m.t === 'error' && !spawned) reject(new Error(String(m.code || 'broker_error').slice(0, 40)));
    });
    bws.on('error', (err) => { if (!spawned) reject(err); else h.emit('error', err); });
    bws.on('close', () => {
      if (!spawned) reject(new Error('broker_closed'));
      else fireExit(null);
    });
  });
}

/** UIPI notice text, depending on why the helper is not elevated. */
function uipiMessage(s) {
  if (s.elevated) return 'Input ditolak Windows — layar UAC atau layar kunci (desktop aman) tidak bisa dikendalikan dari jarak jauh.';
  const base = 'Input ditolak Windows — jendela aktif berjalan sebagai Administrator (atau layar UAC).';
  const r = s.brokerReason || '';
  if (r === 'role') return `${base} Mode admin hanya untuk peran admin.`;
  if (r === 'helper_changed' || r === 'helper_tampered' || r === 'broker_outdated') {
    return `${base} Restart broker administrator (task HomePortal-ElevatedBroker) untuk mengaktifkan Mode admin.`;
  }
  return `${base} Aktifkan broker administrator (scripts\\register-elevated-broker.ps1) agar jendela admin bisa dikendalikan.`;
}

// ---------------------------------------------------------------- utils
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const toInt = (v, lo, hi) => (isNum(v) ? clamp(Math.round(v), lo, hi) : null);

function fmtDuration(ms) {
  const s = Math.round(ms / 1000);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return h ? `${h}j${m}m${s % 60}d` : m ? `${m}m${s % 60}d` : `${s}d`;
}

function fmtBytes(n) {
  if (n >= 1e9) return `${(n / 1e9).toFixed(2)} GB`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)} MB`;
  return `${Math.round(n / 1e3)} KB`;
}

function sendJson(ws, obj) {
  if (ws.readyState !== WebSocket.OPEN) return 0;
  const s = JSON.stringify(obj);
  ws.send(s);
  return Buffer.byteLength(s);
}

// ---------------------------------------------------------------- upgrade
/** ctx: { user, ip, userAgent, url } — origin + auth already checked by server.js */
function handleUpgrade(req, socket, head, ctx) {
  const role = ctx && ctx.user && ctx.user.role;
  // Defence in depth: server.js already enforces session + MFA.
  if ((role !== 'admin' && role !== 'operator') || Number(ctx.user.mfa_enabled) !== 1) {
    common.audit({ userId: ctx.user && ctx.user.id, username: ctx.user && ctx.user.username, action: 'desktop.denied',
      detail: `role=${role}`, ip: ctx.ip, category: 'desktop', severity: 'warning', userAgent: ctx.userAgent });
    return common.rejectUpgrade(socket, 403, 'Forbidden');
  }
  if (active.size + reserved >= MAX_VIEWERS) {
    common.audit({ userId: ctx.user.id, username: ctx.user.username, action: 'desktop.busy',
      detail: `max ${MAX_VIEWERS} viewer`, ip: ctx.ip, category: 'desktop', severity: 'warning', userAgent: ctx.userAgent });
    // Complete the upgrade so the browser gets a meaningful close code.
    wss.handleUpgrade(req, socket, head, (ws) => {
      sendJson(ws, { t: 'error', code: 'busy', message: `Maksimal ${MAX_VIEWERS} penonton sekaligus. Tutup sesi lain dulu.` });
      ws.close(4009, 'busy');
    });
    return;
  }
  // The ws callback never fires when a handshake is aborted (bad key, socket
  // gone), so the reservation is also released when the socket closes —
  // otherwise two aborted handshakes would block Remote Desktop until restart.
  reserved++;
  let released = false;
  const release = () => { if (!released) { released = true; reserved--; } };
  socket.once('close', release);
  try {
    wss.handleUpgrade(req, socket, head, (ws) => {
      release();
      onConnection(ws, ctx);
    });
  } catch (e) {
    release();
    throw e;
  }
}

function freeSlot() {
  const used = new Set([...active.values()].map((s) => s.slot));
  for (let i = 0; i < MAX_VIEWERS; i++) if (!used.has(i)) return i;
  return 0;
}

// ---------------------------------------------------------------- session
function onConnection(ws, ctx) {
  const id = crypto.randomUUID();
  const url = ctx.url instanceof URL ? ctx.url : new URL('http://localhost/');
  const qp = url.searchParams.get('q');
  const s = {
    id,
    slot: freeSlot(),
    startedAt: Date.now(),
    bytesIn: 0,
    bytesOut: 0,
    viewOnly: url.searchParams.get('vo') === '1',
    preset: Object.prototype.hasOwnProperty.call(PRESETS, qp) ? qp : 'auto',
    cfg: null,
    helper: null,
    ended: false,
    sentAt: new Map(),
    rtts: [],
    lastScaleChange: 0,
    alive: true,
    timers: [],
    clipGetPending: 0,
    elevated: false, // helper runs via the elevated broker (Mode admin)
    brokerReason: null, // why not, for the UIPI notice
  };
  active.set(id, s);
  const who = { userId: ctx.user.id, username: ctx.user.username, ip: ctx.ip, userAgent: ctx.userAgent, sessionRef: id, category: 'desktop' };

  // Initial config. Auto: pick scale from the viewer's screen size hint.
  const clientPx = Number(url.searchParams.get('px')) || 0;
  s.cfg = { ...PRESETS[s.preset] };
  if (s.preset === 'auto') s.cfg.scale = autoScale(clientPx);

  common.remoteSessionStart({ id, kind: 'desktop', userId: ctx.user.id, username: ctx.user.username, ip: ctx.ip, userAgent: ctx.userAgent, shell: 'screen', elevated: false });
  common.audit({ ...who, action: 'desktop.open', detail: `kualitas=${s.preset}${s.viewOnly ? ', lihat saja' : ''}` });

  s.bytesOut += sendJson(ws, { t: 'hello', id, viewOnly: s.viewOnly, preset: s.preset, maxViewers: MAX_VIEWERS, viewers: active.size });

  const toHelper = (line) => {
    const h = s.helper;
    if (!h || !h.stdin || h.stdin.destroyed) return;
    try { h.stdin.write(line + '\n'); } catch (_) { /* ignore */ }
  };
  const applyCfg = () => toHelper(`cfg ${s.cfg.q} ${s.cfg.fps} ${s.cfg.scale}`);

  const end = (reason) => {
    if (s.ended) return;
    s.ended = true;
    active.delete(id);
    for (const t of s.timers) clearInterval(t);
    const h = s.helper;
    s.helper = null;
    if (h) {
      try { h.stdin.end(); } catch (_) { /* ignore */ }
      setTimeout(() => { try { h.kill(); } catch (_) { /* ignore */ } }, 1500).unref();
    }
    common.remoteSessionEnd(id, { reason, bytesIn: s.bytesIn, bytesOut: s.bytesOut });
    common.audit({ ...who, action: 'desktop.close',
      detail: `${reason}; durasi ${fmtDuration(Date.now() - s.startedAt)}; masuk ${fmtBytes(s.bytesIn)}, keluar ${fmtBytes(s.bytesOut)}` });
    if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
      try { ws.close(1000, 'closed'); } catch (_) { /* ignore */ }
    }
  };

  // ---- helper process
  const startHelper = async (exe) => {
    if (s.ended) return;
    const safeUser = String(ctx.user.username || 'remote').replace(/[^\w.@ -]/g, '').slice(0, 40) || 'remote';
    let h = null;
    // Mode admin via the elevated broker: admin role only (operators would
    // otherwise gain control of elevated windows), fall back to local spawn.
    if (ctx.user.role === 'admin') {
      const bh = await desktopBrokerHealth();
      if (s.ended) return;
      if (bh.available) {
        try {
          h = await spawnViaBroker({ user: safeUser, slot: s.slot, viewOnly: s.viewOnly, cfg: s.cfg });
        } catch (e) {
          brokerHealthCache = { at: 0, value: null };
          s.brokerReason = String((e && e.message) || 'broker_error').slice(0, 40);
        }
        if (h && s.ended) { h.kill(); return; }
        if (s.ended) return;
      } else s.brokerReason = bh.reason;
    } else s.brokerReason = 'role';
    s.elevated = !!h;
    if (!h) {
      try {
        h = spawn(exe, ['--user', safeUser, '--slot', String(s.slot), '--viewonly', s.viewOnly ? '1' : '0',
          '--cfg', `${s.cfg.q},${s.cfg.fps},${s.cfg.scale}`], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
      } catch (e) {
        common.audit({ ...who, action: 'desktop.error', detail: `spawn: ${e.message}`, severity: 'warning' });
        sendJson(ws, { t: 'error', code: 'helper', message: 'Helper desktop gagal dijalankan.' });
        return end('helper gagal');
      }
    }
    common.audit({ ...who, action: 'desktop.mode',
      detail: s.elevated ? 'Mode admin (helper elevated lewat broker)' : `Mode standar${s.brokerReason ? ` (${s.brokerReason})` : ''}`,
      severity: s.elevated ? 'warning' : 'info' });
    s.helper = h;
    h.stdin.on('error', () => { /* EPIPE on exit */ });
    h.stderr.on('data', (d) => console.error('[desktop helper]', String(d).slice(0, 500)));
    h.on('error', (e) => {
      common.audit({ ...who, action: 'desktop.error', detail: `helper: ${e.message}`, severity: 'warning' });
    });
    h.on('exit', (code) => {
      if (s.helper !== h || s.ended) return;
      common.audit({ ...who, action: 'desktop.error', detail: `helper keluar (kode ${code})`, severity: 'warning' });
      sendJson(ws, { t: 'error', code: 'helper', message: 'Helper desktop berhenti. Menyambung ulang…' });
      try { ws.close(4011, 'helper exited'); } catch (_) { /* ignore */ }
      end('helper berhenti');
    });

    let buf = Buffer.alloc(0);
    h.stdout.on('data', (chunk) => {
      buf = buf.length ? Buffer.concat([buf, chunk]) : chunk;
      while (buf.length >= 5) {
        const type = buf[0];
        const len = buf.readUInt32LE(1);
        if (buf.length < 5 + len) break;
        const payload = buf.subarray(5, 5 + len);
        buf = buf.subarray(5 + len);
        onHelperMessage(type, payload);
      }
      if (buf.length === 0) buf = Buffer.alloc(0);
      else buf = Buffer.from(buf); // detach from big chunk
    });
  };

  const onHelperMessage = (type, payload) => {
    if (ws.readyState !== WebSocket.OPEN) return;
    switch (type) {
      case 1: { // INFO
        let info;
        try { info = JSON.parse(payload.toString('utf8')); } catch (_) { return; }
        s.bytesOut += sendJson(ws, { t: 'info', ...info, preset: s.preset, viewOnly: s.viewOnly, q: s.cfg.q, elevated: s.elevated });
        return;
      }
      case 2: { // FRAME
        const out = Buffer.allocUnsafe(1 + payload.length);
        out[0] = 2;
        payload.copy(out, 1);
        const seq = payload.readUInt32LE(0);
        s.sentAt.set(seq, Date.now());
        if (s.sentAt.size > 32) s.sentAt.delete(s.sentAt.keys().next().value);
        s.bytesOut += out.length;
        ws.send(out);
        return;
      }
      case 3: // STATUS
        s.bytesOut += sendJson(ws, { t: 'status', state: payload.toString('utf8') });
        return;
      case 4: { // LOG
        const msg = payload.toString('utf8');
        if (/SendInput blocked/.test(msg)) {
          const now = Date.now();
          if (!s.lastBlockedNotice || now - s.lastBlockedNotice > 10_000) {
            s.lastBlockedNotice = now;
            s.bytesOut += sendJson(ws, { t: 'notice', code: 'uipi', message: uipiMessage(s) });
          }
        } else {
          console.error('[desktop helper]', msg.slice(0, 300));
        }
        return;
      }
      case 5: { // CLIPBOARD
        const text = payload.toString('utf8');
        if (s.clipGetPending > 0) s.clipGetPending--;
        common.audit({ ...who, action: 'desktop.clipboard', detail: `PC → perangkat, ${text.length} karakter` });
        s.bytesOut += sendJson(ws, { t: 'clip', text });
        return;
      }
      default:
    }
  };

  // ---- adaptive quality (preset "auto")
  const adapt = () => {
    if (s.preset !== 'auto' || ws.readyState !== WebSocket.OPEN) return;
    const r = s.rtts.splice(0);
    const backlog = ws.bufferedAmount;
    if (r.length === 0 && backlog < 256 * 1024) return;
    r.sort((a, b) => a - b);
    const med = r.length ? r[Math.floor(r.length / 2)] : 0;
    const now = Date.now();
    const next = { ...s.cfg };
    if (med > 700 || backlog > 1024 * 1024) {
      if (next.q > 35) next.q = Math.max(35, next.q - 10);
      else if (now - s.lastScaleChange > 10_000) {
        const i = AUTO_SCALES.indexOf(next.scale);
        if (i > 0) { next.scale = AUTO_SCALES[i - 1]; s.lastScaleChange = now; }
      }
      next.fps = Math.max(8, next.fps - 2);
    } else if (med > 0 && med < 250 && backlog < 128 * 1024) {
      if (next.q < 70) next.q = Math.min(70, next.q + 5);
      next.fps = Math.min(15, next.fps + 1);
    }
    if (next.q !== s.cfg.q || next.fps !== s.cfg.fps || next.scale !== s.cfg.scale) {
      s.cfg = next;
      applyCfg();
    }
  };

  // ---- browser messages
  ws.on('message', (raw, isBinary) => {
    s.bytesIn += raw.length || 0;
    if (isBinary) return;
    let m;
    try { m = JSON.parse(raw.toString()); } catch (_) { return; }
    if (!m || typeof m !== 'object' || typeof m.t !== 'string') return;
    const input = !s.viewOnly;
    switch (m.t) {
      case 'ack': {
        const t0 = s.sentAt.get(m.seq);
        if (t0) { s.rtts.push(Date.now() - t0); s.sentAt.delete(m.seq); }
        // Backpressure: hold the credit while the socket is still draining.
        const giveCredit = () => {
          if (s.ended) return;
          if (ws.bufferedAmount > 2 * 1024 * 1024) { setTimeout(giveCredit, 50); return; }
          toHelper('ack');
        };
        giveCredit();
        return;
      }
      case 'ping':
        s.bytesOut += sendJson(ws, { t: 'pong', ts: isNum(m.ts) ? m.ts : 0 });
        return;
      case 'refresh': toHelper('refresh'); return;
      case 'mm':
        if (input && isNum(m.x) && isNum(m.y)) toHelper(`mm ${clamp(m.x, 0, 1).toFixed(5)} ${clamp(m.y, 0, 1).toFixed(5)}`);
        return;
      case 'md':
      case 'mu': {
        const b = toInt(m.b, 0, 4);
        if (input && b !== null) toHelper(`${m.t} ${b}`);
        return;
      }
      case 'wh': {
        const dy = toInt(m.dy ?? 0, -2400, 2400);
        const dx = toInt(m.dx ?? 0, -2400, 2400);
        if (input && dy !== null && dx !== null && (dy || dx)) toHelper(`wh ${dy} ${dx}`);
        return;
      }
      case 'kd':
      case 'ku': {
        const vk = toInt(m.vk, 1, 254);
        if (input && vk !== null) toHelper(`${m.t} ${vk}`);
        return;
      }
      case 'combo': {
        if (!input || !Array.isArray(m.keys)) return;
        const vks = m.keys.slice(0, 6).map((k) => toInt(k, 1, 254)).filter((k) => k !== null);
        if (vks.length) toHelper(`combo ${vks.join(',')}`);
        return;
      }
      case 'text':
        if (input && typeof m.s === 'string' && m.s.length > 0 && m.s.length <= 4000) {
          toHelper(`text ${Buffer.from(m.s, 'utf8').toString('base64')}`);
        }
        return;
      case 'releaseall': toHelper('releaseall'); return;
      case 'clipget':
        if (s.clipGetPending < 3) { s.clipGetPending++; toHelper('clipget'); }
        return;
      case 'clipset':
        if (!input) {
          s.bytesOut += sendJson(ws, { t: 'notice', code: 'viewonly', message: 'Mode lihat saja: clipboard ke PC dinonaktifkan.' });
          return;
        }
        if (typeof m.text === 'string' && m.text.length <= MAX_CLIP) {
          toHelper(`clipset ${Buffer.from(m.text, 'utf8').toString('base64')}`);
          common.audit({ ...who, action: 'desktop.clipboard', detail: `perangkat → PC, ${m.text.length} karakter` });
        }
        return;
      case 'quality':
        if (Object.prototype.hasOwnProperty.call(PRESETS, m.preset) && m.preset !== s.preset) {
          s.preset = m.preset;
          s.cfg = { ...PRESETS[m.preset] };
          if (m.preset === 'auto') s.cfg.scale = autoScale(isNum(m.px) ? m.px : 0);
          applyCfg();
          toHelper('refresh');
          common.audit({ ...who, action: 'desktop.quality', detail: m.preset });
          s.bytesOut += sendJson(ws, { t: 'preset', preset: s.preset });
        }
        return;
      case 'viewonly': {
        const on = m.on === true;
        if (on === s.viewOnly) return;
        s.viewOnly = on;
        if (on) toHelper('releaseall');
        toHelper(`indicator ${on ? 1 : 0}`);
        common.audit({ ...who, action: 'desktop.viewonly', detail: on ? 'aktif (lihat saja)' : 'nonaktif (kontrol penuh)' });
        s.bytesOut += sendJson(ws, { t: 'viewonly', on });
        return;
      }
      case 'monitor': {
        const i = toInt(m.i, 0, 15);
        if (i !== null) toHelper(`monitor ${i}`);
        return;
      }
      case 'lock':
        if (!input) return;
        common.audit({ ...who, action: 'desktop.lock', detail: 'Kunci PC (LockWorkStation)', severity: 'warning' });
        toHelper('lock');
        return;
      default:
    }
  });

  ws.on('pong', () => { s.alive = true; });
  ws.on('close', (code) => end(code === 1000 || code === 1001 ? 'ditutup' : `ditutup (${code})`));
  ws.on('error', () => end('error'));

  s.timers.push(setInterval(() => {
    // Session + disabled + MFA + role ('rdp' = admin/operator), re-read from
    // the DB so a revoke/demotion/MFA reset also ends an open viewer.
    let u;
    try { u = common.sessionUser(ctx.user.sessionToken); } catch (_) { return; /* transient DB trouble */ }
    if (!u || u.id !== ctx.user.id || (u.role !== 'admin' && u.role !== 'operator')) {
      sendJson(ws, { t: 'error', code: 'session', message: 'Sesi login berakhir. Silakan login lagi.' });
      try { ws.close(4001, 'session expired'); } catch (_) { /* ignore */ }
      end('sesi login berakhir');
    }
  }, SESSION_CHECK_MS));
  s.timers.push(setInterval(() => {
    if (!s.alive) { try { ws.terminate(); } catch (_) { /* ignore */ } end('timeout'); return; }
    s.alive = false;
    try { ws.ping(); } catch (_) { /* ignore */ }
  }, KEEPALIVE_MS));
  s.timers.push(setInterval(adapt, 2000));

  ensureHelper().then(startHelper).catch((e) => {
    common.audit({ ...who, action: 'desktop.error', detail: String(e.message).slice(0, 300), severity: 'warning' });
    sendJson(ws, { t: 'error', code: 'helper', message: 'Helper desktop belum siap (gagal dikompilasi).' });
    try { ws.close(4010, 'helper unavailable'); } catch (_) { /* ignore */ }
    end('helper gagal');
  });
}

// Never leave helpers (and their on-screen indicator) behind.
process.on('exit', () => {
  for (const s of active.values()) {
    try { if (s.helper) s.helper.kill(); } catch (_) { /* ignore */ }
  }
});

module.exports = { handleUpgrade, ensureHelper, MAX_VIEWERS };
