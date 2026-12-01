'use strict';
// Camera intercom ("Bicara ke laptop") — WebSocket endpoint /ws/camera-talk.
//
// A browser (any device) streams its microphone as 16 kHz mono s16le; the laptop plays it through its default
// speakers via ffplay (tools/ffmpeg/ffplay.exe, started only while somebody talks, fed raw PCM on stdin).
// server.js has already checked Host, Origin (CSRF) and a valid MFA session; we additionally require role admin,
// the 'talk' setting, a single talker at a time, and enforce size/bitrate/length caps (camera-talk-core.js).
// Audio is never stored or logged; the audit trail records start/stop with the duration only.
//
// Protocol: see camera-talk-core.js. Close codes: 4003 not allowed, 4009 busy, 4010 ended by a cap (reason text),
// 4011 player (ffplay) problem.

const { WebSocketServer } = require('ws');
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const common = require('./common');
const core = require('./camera-talk-core');

const FFPLAY = path.join(__dirname, '..', 'tools', 'ffmpeg', 'ffplay.exe');
const SESSION_CHECK_MS = 30_000;
const PUMP_MS = 10;

const wss = new WebSocketServer({ noServer: true, maxPayload: core.MAX_MSG_BYTES, perMessageDeflate: false });
let current = null; // the single active session
let reserved = false;

const installed = () => { try { return fs.existsSync(FFPLAY); } catch (_) { return false; } };
const settings = () => {
  const cam = globalThis.__camera;
  const s = cam && cam.getSettings ? cam.getSettings() : {};
  return { talk: s.talk === true, chime: s.talkChime !== false, volume: Number.isFinite(s.talkVolume) ? s.talkVolume : 60 };
};

/** For the camera status API: who talks right now (id/name/since only). */
function status() {
  const s = settings();
  return { enabled: s.talk, available: installed(), active: !!current, by: current ? current.username : null, talking: current ? current.talking : false, since: current ? current.startedAt : 0 };
}

const pushState = () => { try { const c = globalThis.__camera; if (c && c.notifyNow) c.notifyNow(); } catch (_) { /* ignore */ } };
const sendJson = (ws, o) => { try { if (ws.readyState === 1) ws.send(JSON.stringify(o)); } catch (_) { /* gone */ } };

function handleUpgrade(req, socket, head, ctx) {
  const user = ctx && ctx.user;
  const who = { userId: user && user.id, username: user && user.username, ip: ctx && ctx.ip, userAgent: ctx && ctx.userAgent, category: 'system' };
  const deny = (code, text, reason) => wss.handleUpgrade(req, socket, head, (ws) => { sendJson(ws, { t: 'error', code: reason, message: text }); ws.close(code, reason); });
  if (!user || user.role !== 'admin' || Number(user.mfa_enabled) !== 1) {
    common.audit({ ...who, action: 'camera.talk.denied', detail: `role=${user && user.role}`, severity: 'warning' });
    return common.rejectUpgrade(socket, 403, 'Forbidden');
  }
  const cfg = settings();
  if (!cfg.talk) return deny(4003, 'Bicara ke laptop belum diaktifkan di pengaturan Kamera.', 'disabled');
  if (!installed()) return deny(4011, 'ffplay belum terpasang di laptop server. Jalankan: node scripts/install-ffmpeg.js', 'noplayer');
  if (current || reserved) return deny(4009, 'Ada sesi bicara lain yang sedang berjalan. Hanya satu pembicara sekaligus.', 'busy');
  reserved = true;
  let released = false;
  const release = () => { if (!released) { released = true; reserved = false; } };
  socket.once('close', release);
  try {
    wss.handleUpgrade(req, socket, head, (ws) => { release(); onConnection(ws, req, ctx, who, cfg); });
  } catch (e) {
    release();
    throw e;
  }
}

function onConnection(ws, req, ctx, who, cfg) {
  const now = Date.now();
  const s = {
    username: who.username,
    ip: who.ip,
    startedAt: now,
    clock: new core.SessionClock(now),
    jb: new core.JitterBuffer(),
    cap: new core.RateCap(),
    lastAudio: 0,
    openedAt: now,
    talking: false,
    chime: core.makeChime(),
    warned: false,
    frames: 0,
    ended: false,
    player: null,
    timers: [],
  };
  current = s;
  pushState();

  const stderrTail = { v: '' };
  let player;
  try {
    player = spawn(FFPLAY, core.buildPlayArgs({ volume: cfg.volume }), { windowsHide: true, stdio: ['pipe', 'ignore', 'pipe'] });
  } catch (_) {
    current = null;
    sendJson(ws, { t: 'error', code: 'noplayer', message: 'ffplay tidak bisa dijalankan.' });
    ws.close(4011, 'noplayer');
    return;
  }
  s.player = player;
  s.end = (reason, code, msg) => end(reason, code, msg);
  player.stdin.on('error', () => { /* player gone; exit handler ends the session */ });
  player.stderr.on('data', (c) => { stderrTail.v = (stderrTail.v + c.toString('utf8')).slice(-400); });
  player.on('error', () => end('player', 4011, 'Pemutar suara di laptop tidak bisa dijalankan.'));
  player.on('exit', () => { if (!s.ended) end('player', 4011, 'Pemutar suara di laptop berhenti (tidak ada perangkat keluaran suara?).'); });

  const write = (buf) => {
    const w = player.stdin;
    if (!w || w.destroyed || !w.writable) return;
    if (w.writableLength > 96 * 1024) return; // the player stalled: drop rather than grow memory
    try { w.write(buf); } catch (_) { /* ignore */ }
  };

  common.audit({ ...who, action: 'camera.talk.start', detail: `Bicara ke laptop dimulai${cfg.chime ? '' : ' (tanpa bunyi tanda)'}`, severity: 'warning' });
  sendJson(ws, { t: 'ready', sessionSec: core.SESSION_MS / 1000, rate: core.RATE });

  function end(reason, code = 1000, message = '') {
    if (s.ended) return;
    s.ended = true;
    for (const t of s.timers) clearInterval(t);
    if (current === s) current = null;
    pushState();
    const secs = Math.round((Date.now() - s.startedAt) / 1000);
    common.audit({ ...who, action: 'camera.talk.stop', detail: `Bicara ke laptop selesai (${secs} dtk, ${reason})`, severity: 'info' });
    sendJson(ws, { t: 'ended', reason, message });
    try { ws.close(code, String(reason).slice(0, 100)); } catch (_) { /* ignore */ }
    try { player.stdin.end(); } catch (_) { /* ignore */ }
    const k = setTimeout(() => { try { player.kill(); } catch (_) { /* ignore */ } }, 1500);
    k.unref();
    player.once('exit', () => clearTimeout(k));
  }

  ws.on('message', (data, isBinary) => {
    if (s.ended) return;
    if (!isBinary) {
      let m = null;
      try { m = JSON.parse(String(data).slice(0, 400)); } catch (_) { return; }
      if (!m || typeof m !== 'object') return;
      if (m.t === 'stop') end('stop');
      else if (m.t === 'ping') sendJson(ws, { t: 'pong' });
      else if (m.t === 'renew') {
        if (s.clock.renew(Date.now())) { s.warned = false; sendJson(ws, { t: 'renewed', sessionSec: core.SESSION_MS / 1000 }); }
        else sendJson(ws, { t: 'error', code: 'hardcap', message: 'Batas total satu jam tercapai; mulai sesi baru nanti.' });
      }
      return;
    }
    const buf = Buffer.isBuffer(data) ? data : Buffer.concat(Array.isArray(data) ? data : [Buffer.from(data)]);
    const f = core.decodeFrame(buf);
    if (!f) return end('badframe', 4010, 'Format audio tidak valid.');
    const t = Date.now();
    if (!s.cap.allow(buf.length, t)) return end('toofast', 4010, 'Audio terkirim terlalu cepat.');
    if (settings().chime && (!s.lastAudio || t - s.lastAudio > core.CHIME_GAP_MS)) write(s.chime); // 'somebody started talking' cue for people at home
    s.lastAudio = t;
    s.frames++;
    s.jb.push(f.seq, Buffer.from(f.pcm)); // copy: the ws buffer may be reused
  });
  ws.on('close', () => end('closed'));
  ws.on('error', () => end('error'));

  s.timers.push(setInterval(() => {
    const out = s.jb.drain(Date.now());
    if (out && out.length) write(out);
  }, PUMP_MS));
  s.timers.push(setInterval(() => {
    const t = Date.now();
    const st = s.clock.state(t);
    if (st === 'expired') return end('expired', 4010, 'Sesi bicara habis (10 menit). Mulai lagi bila perlu.');
    if (st === 'warn' && !s.warned) { s.warned = true; sendJson(ws, { t: 'expiring', sec: Math.max(1, Math.round((s.clock.deadline - t) / 1000)) }); }
    const talking = !!s.lastAudio && t - s.lastAudio < core.TALKING_MS;
    if (talking !== s.talking) { s.talking = talking; pushState(); }
    if (t - (s.lastAudio || s.openedAt) > core.IDLE_MS) end('idle', 4010, 'Tidak ada suara masuk selama 2 menit, sesi dihentikan.');
  }, 1000));
  s.timers.push(setInterval(() => {
    // the session may have been logged out / disabled / lost MFA since the upgrade
    try {
      const r = common.resolveSessionUser(req);
      if (!r.user || r.user.role !== 'admin' || Number(r.user.mfa_enabled) !== 1) end('session', 4003, 'Sesi login berakhir.');
      else if (!settings().talk) end('disabled', 4003, 'Bicara ke laptop dimatikan di pengaturan.');
    } catch (_) { /* transient db error: keep going */ }
  }, SESSION_CHECK_MS));
  for (const t of s.timers) t.unref();
}

/** Ends the live session gracefully (the setting was turned off). */
function stopAll() {
  if (current && current.end) current.end('disabled', 4003, 'Bicara ke laptop dimatikan di pengaturan.');
}
globalThis.__cameraTalk = { status, stopAll };
process.once('exit', () => { if (current && current.player) { try { current.player.kill(); } catch (_) { /* ignore */ } } });

module.exports = { handleUpgrade, status, stopAll, FFPLAY };
