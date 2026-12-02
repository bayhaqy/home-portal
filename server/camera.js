'use strict';
// Camera manager (CommonJS, started by server.js, singleton on globalThis.__camera).
//
// ONE ffmpeg process opens the laptop webcam (DirectShow) and writes
//   1. a small MJPEG stream on stdout   -> live view + motion analysis (sharp, 160x90 grey)
//   2. a rolling buffer of 2 s MPEG-TS segments in data/camera/buffer -> pre-roll for recordings
// The process only exists while somebody watches, the camera is Armed, or a recording is being
// finalised. Idle = no process = camera LED off. Recordings are cut from the buffer with
// `-c copy` (no re-encode) into data/camera/rec/<day>/*.mp4 + a jpg thumbnail.
// Frames never leave this process except through the authenticated routes (src/app/api/camera).
// See docs/id/GUIDE.id.md (Kamera) and SECURITY.md.

const fs = require('fs');
const path = require('path');
const { spawn, execFile } = require('child_process');
const dgram = require('dgram');
const audioLib = require('./camera-audio');
const talkCore = require('./camera-talk-core');
const { MotionDetector, MotionGate, GRID_W, GRID_H } = require('./camera-motion');
const { createFaces, cleanName } = require('./camera-faces');
const { FaceTracker, motionPayload } = require('./camera-face-math');
const { safeJoin, dayKey, sniffMedia, planPurge, planBufferPrune, DAY_RE, SID_RE } = require('./camera-paths');

const SEG_SEC = 2;
const GB = 1024 * 1024 * 1024;
const MIN_FREE_BYTES = 600 * 1024 * 1024; // refuse to record below this much free disk
const IDLE_STOP_MS = 5000;
const FACE_MIN_GAP_MS = 650; // <= ~1.5 recognitions per second
const FRAME_STALL_MS = 10000;
const BACKOFF_MS = [1000, 2000, 5000, 10000, 30000];
const UPLOAD_CHUNK_MAX = 1536 * 1024; // portal body cap is 2 MB
const UPLOAD_MAX_BYTES = 200 * 1024 * 1024;
const UPLOAD_TTL_MS = 60 * 60 * 1000;

const DEFAULTS = {
  sensitivity: 60, // 1..100
  minArea: 0.8, // % of the watched area that must change
  preRollSec: 4,
  postRollSec: 6,
  liveFps: 8,
  liveWidth: 640,
  retentionDays: 14,
  maxDiskGb: 2,
  maxClipSec: 180,
  armOnBoot: false,
  armed: false,
  zones: [], // [{x,y,w,h,mode:'include'|'exclude'}] normalised
  device: '', // DirectShow device name; '' = auto-detect the built-in webcam
  faces: false, // face recognition against the whitelist (off until the owner enables it)
  faceThreshold: 0.45, // cosine similarity needed to accept a name (0.30-0.70; higher = stricter)
  faceAlertUnknown: true, // armed + unknown person -> flagged event + signal
  audio: false, // 'Rekam suara': open the server microphone and put AAC audio in clips (off until the owner enables it)
  audioDevice: '', // DirectShow audio device name; '' = auto-detect the built-in microphone
  soundTrigger: false, // armed mode also starts a recording on a loud sound (needs audio)
  soundThresholdDb: -30, // dBFS, -70..-10 (higher = only louder sounds)
  soundCooldownSec: 30, // pause after a sound-started clip before sound may start another
  audioFilter: 'off', // server-mic denoise in the single ffmpeg process: 'off' | 'light' (highpass+afftdn) | 'strong' (+RNN model, gate); applies to clips, level, trigger and live listen
  talk: false, // intercom 'Bicara ke laptop': browsers may send their microphone to this laptop's speakers (off until the owner enables it)
  talkChime: true, // short chime on the laptop when somebody starts talking (privacy courtesy for people at home)
  talkVolume: 60, // laptop playback volume for the intercom, 0..100 (never above 100 %)
};

const num = (v, lo, hi, d) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d;
};

/** Validate/clamp a settings patch. Unknown keys are dropped. Pure. */
function cleanSettings(patch, base = DEFAULTS) {
  const p = patch && typeof patch === 'object' ? patch : {};
  const out = { ...base };
  if ('sensitivity' in p) out.sensitivity = Math.round(num(p.sensitivity, 1, 100, base.sensitivity));
  if ('minArea' in p) out.minArea = Math.round(num(p.minArea, 0.1, 30, base.minArea) * 10) / 10;
  if ('preRollSec' in p) out.preRollSec = Math.round(num(p.preRollSec, 0, 16, base.preRollSec));
  if ('postRollSec' in p) out.postRollSec = Math.round(num(p.postRollSec, 2, 60, base.postRollSec));
  if ('liveFps' in p) out.liveFps = Math.round(num(p.liveFps, 4, 15, base.liveFps));
  if ('liveWidth' in p) out.liveWidth = [480, 640, 800, 960].includes(Number(p.liveWidth)) ? Number(p.liveWidth) : base.liveWidth;
  if ('retentionDays' in p) out.retentionDays = Math.round(num(p.retentionDays, 1, 365, base.retentionDays));
  if ('maxDiskGb' in p) out.maxDiskGb = Math.round(num(p.maxDiskGb, 0.2, 200, base.maxDiskGb) * 10) / 10;
  if ('maxClipSec' in p) out.maxClipSec = Math.round(num(p.maxClipSec, 10, 600, base.maxClipSec));
  if ('armOnBoot' in p) out.armOnBoot = p.armOnBoot === true;
  if ('armed' in p) out.armed = p.armed === true;
  if ('faces' in p) out.faces = p.faces === true;
  if ('faceThreshold' in p) out.faceThreshold = Math.round(num(p.faceThreshold, 0.3, 0.7, base.faceThreshold) * 100) / 100;
  if ('faceAlertUnknown' in p) out.faceAlertUnknown = p.faceAlertUnknown === true;
  if ('audio' in p) out.audio = p.audio === true;
  if ('soundTrigger' in p) out.soundTrigger = p.soundTrigger === true;
  if ('soundThresholdDb' in p) out.soundThresholdDb = Math.round(num(p.soundThresholdDb, -70, -10, base.soundThresholdDb));
  if ('soundCooldownSec' in p) out.soundCooldownSec = Math.round(num(p.soundCooldownSec, 5, 600, base.soundCooldownSec));
  if ('audioFilter' in p) out.audioFilter = audioLib.AUDIO_FILTERS.includes(p.audioFilter) ? p.audioFilter : base.audioFilter;
  Object.assign(out, talkCore.cleanTalk(p, base));
  if ('audioDevice' in p) {
    const d = typeof p.audioDevice === 'string' ? p.audioDevice.trim() : '';
    out.audioDevice = d === '' || audioLib.validDeviceName(d) ? d : base.audioDevice;
  }
  if ('device' in p) {
    const d = typeof p.device === 'string' ? p.device.trim() : '';
    out.device = d.length <= 120 && !/["\0\r\n]/.test(d) ? d : base.device;
  }
  if ('zones' in p) {
    const list = Array.isArray(p.zones) ? p.zones.slice(0, 12) : [];
    out.zones = list
      .map((z) => (z && typeof z === 'object' ? { x: num(z.x, 0, 1, 0), y: num(z.y, 0, 1, 0), w: num(z.w, 0, 1, 0), h: num(z.h, 0, 1, 0), mode: z.mode === 'exclude' ? 'exclude' : 'include' } : null))
      .filter((z) => z && z.w >= 0.02 && z.h >= 0.02)
      .map((z) => ({ ...z, w: Math.min(z.w, 1 - z.x), h: Math.min(z.h, 1 - z.y) }));
  }
  return out;
}

const SOI = Buffer.from([0xff, 0xd8]);
const EOI = Buffer.from([0xff, 0xd9]);

/** Splits ffmpeg's concatenated JPEG output (image2pipe) into single frames. */
class JpegSplitter {
  constructor(onFrame) {
    this.acc = Buffer.alloc(0);
    this.onFrame = onFrame;
  }

  push(chunk) {
    this.acc = this.acc.length ? Buffer.concat([this.acc, chunk]) : chunk;
    for (;;) {
      const s = this.acc.indexOf(SOI);
      if (s < 0) { this.acc = Buffer.alloc(0); return; }
      const e = this.acc.indexOf(EOI, s + 2);
      if (e < 0) {
        this.acc = s > 0 ? this.acc.subarray(s) : this.acc;
        if (this.acc.length > 4 * 1024 * 1024) this.acc = Buffer.alloc(0); // corrupt stream guard
        return;
      }
      const frame = Buffer.from(this.acc.subarray(s, e + 2));
      this.acc = this.acc.subarray(e + 2);
      this.onFrame(frame);
    }
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * deps: { db, root, ffmpegPath?, audit?, emitSignal?, sharp?, log? }.
 * `root` is the project root; library lives in <root>/data/camera.
 */
function createCamera(deps) {
  const { db } = deps;
  const root = deps.root;
  const log = deps.log || (() => {});
  const audit = deps.audit || (() => {});
  const emitSignal = deps.emitSignal || (() => {});
  const FFMPEG = deps.ffmpegPath || path.join(root, 'tools', 'ffmpeg', 'ffmpeg.exe');
  const RNN_MODEL = deps.rnnModel || path.join(root, 'tools', 'models', 'rnnoise-sh.rnnn'); // optional arnndn model (scripts/install-ffmpeg.js)
  const BASE = path.join(root, 'data', 'camera');
  const BUF = path.join(BASE, 'buffer');
  const REC = path.join(BASE, 'rec');
  const TMP = path.join(BASE, 'tmp');
  for (const d of [BUF, REC, TMP]) fs.mkdirSync(d, { recursive: true });

  let sharpMod = deps.sharp || null;
  const getSharp = () => {
    if (sharpMod) return sharpMod;
    try { sharpMod = require('sharp'); } catch (e) { log('sharp unavailable:', e && e.message); sharpMod = false; }
    return sharpMod;
  };

  db.exec(`
    CREATE TABLE IF NOT EXISTS camera_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ts INTEGER NOT NULL,
      type TEXT NOT NULL CHECK(type IN ('motion','manual','snapshot','upload')),
      source TEXT NOT NULL DEFAULT 'server' CHECK(source IN ('server','browser')),
      duration REAL,
      file TEXT,
      thumb TEXT,
      motion_score REAL,
      meta TEXT,
      bytes INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS idx_camera_events_ts ON camera_events(ts);
    CREATE TABLE IF NOT EXISTS camera_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  `);

  // ------------------------------------------------------------------ settings
  let settings = { ...DEFAULTS };
  try {
    const row = db.prepare("SELECT value FROM camera_settings WHERE key = 'main'").get();
    if (row) settings = cleanSettings(JSON.parse(row.value));
  } catch (_) { /* defaults */ }
  const saveSettings = () => {
    try {
      db.prepare("INSERT INTO camera_settings (key, value) VALUES ('main', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(JSON.stringify(settings));
    } catch (_) { /* best-effort */ }
  };

  // ------------------------------------------------------------------ state
  const st = {
    proc: null,
    wantProfile: 0,
    gotFrame: false,
    spawnedAt: 0,
    viewers: new Map(), // id -> frame callback
    viewerSeq: 0,
    stopTimer: null,
    restartTimer: null,
    backoffIdx: 0,
    error: null,
    device: null,
    deviceCache: null,
    lastFrame: null,
    lastFrameAt: 0,
    segCounter: 0,
    rec: null,
    finalizing: 0,
    protect: new Set(), // start segments of recordings still being cut
    motion: { score: 0, active: false, box: null, at: 0, lighting: false },
    analyzeBusy: false,
    frameN: 0,
    stateSubs: new Set(),
    notifyAt: 0,
    storageCache: null,
    stderrTail: '',
    watchdog: null,
    bufferTimer: null,
    shuttingDown: false,
    holds: 0,
    chain: Promise.resolve(),
    tracker: new FaceTracker(),
    faceItems: [],
    faceAt: 0,
    faceDims: null,
    faceBusy: false,
    faceWatch: new Map(), // viewer sid -> expiry (overlay on)
    devTrackers: new Map(), // browser-source sid -> {tracker, at, userId, alertAt}
    unknownAlertAt: 0,
    peopleN: null,
    // microphone (server source). Audio only exists while the single ffmpeg process was started with it.
    audioDevice: null, // device the running process opened (null = no audio in this run)
    audioSock: null, // loopback UDP socket receiving 16 kHz mono PCM from ffmpeg
    audioOff: false, // the mic could not be opened: run video-only until settings change
    audioError: null,
    audioSeenAt: 0,
    listeners: new Map(), // id -> {cb, end}
    listenerSeq: 0,
    soundUsed: false,
  };
  const meter = new audioLib.LevelMeter();
  const trigger = new audioLib.SoundTrigger({ thresholdDb: settings.soundThresholdDb, cooldownMs: settings.soundCooldownSec * 1000 });
  const detector = new MotionDetector({ width: 160, height: 90, sensitivity: settings.sensitivity, minArea: settings.minArea, zones: settings.zones });
  const gate = new MotionGate({ hitsToStart: 2, postRollMs: settings.postRollSec * 1000 });
  const uploads = new Map(); // sid -> {userId, next, bytes, started, file}

  const faces = deps.faces || createFaces({ db, root, getSharp, log });
  const installed = () => fs.existsSync(FFMPEG);
  const peopleN = () => { if (st.peopleN === null) { try { st.peopleN = faces.peopleCount(); } catch (_) { st.peopleN = 0; } } return st.peopleN; };

  // ------------------------------------------------------------------ status / notify
  function storage(force) {
    const now = Date.now();
    if (!force && st.storageCache && now - st.storageCache.at < 10000) return st.storageCache.v;
    let count = 0, bytes = 0;
    try {
      const r = db.prepare('SELECT COUNT(*) AS n, COALESCE(SUM(bytes),0) AS b FROM camera_events').get();
      count = Number(r.n); bytes = Number(r.b);
    } catch (_) { /* ignore */ }
    let freeBytes = null;
    try {
      const s = fs.statfsSync(BASE);
      freeBytes = Number(s.bavail) * Number(s.bsize);
    } catch (_) { /* statfs unsupported */ }
    const v = { count, bytes, freeBytes, maxBytes: Math.round(settings.maxDiskGb * GB), lowDisk: freeBytes !== null && freeBytes < MIN_FREE_BYTES };
    st.storageCache = { at: now, v };
    return v;
  }

  function status() {
    return {
      installed: installed(),
      running: !!st.proc && st.gotFrame,
      starting: !!st.proc && !st.gotFrame,
      viewers: st.viewers.size,
      armed: settings.armed,
      recording: st.rec ? { id: st.rec.id, kind: st.rec.kind, since: st.rec.startedAt, peak: st.rec.peak } : null,
      motion: st.motion,
      device: st.device,
      error: st.error,
      storage: storage(false),
      settings,
      faces: { enabled: settings.faces, available: faces.installed(), people: peopleN(), active: faceWanted(), items: st.faceItems, at: st.faceAt },
      audio: audioStatus(),
      talk: talkStatus(),
    };
  }

  /** Intercom state for the UI (server/camera-talk.js keeps the live session; this only reads it). */
  function talkStatus() {
    const t = globalThis.__cameraTalk;
    const x = t && t.status ? t.status() : null;
    return { enabled: settings.talk, available: x ? x.available : false, active: x ? x.active : false, by: x ? x.by : null, talking: x ? x.talking : false, since: x ? x.since : 0 };
  }

  /** Mic state for the UI. `live` = the microphone is open right now (ffmpeg runs with audio). */
  function audioStatus() {
    const live = !!st.audioDevice && !!st.proc && st.proc !== 'pending' && st.gotFrame;
    return {
      enabled: settings.audio,
      live,
      device: st.audioDevice,
      level: live ? Math.round(meter.db) : -90,
      listeners: st.listeners.size,
      error: settings.audio ? st.audioError : null,
      trigger: settings.audio && settings.soundTrigger,
      recordsAudio: live,
    };
  }

  function notify(force) {
    if (!st.stateSubs.size) return;
    const now = Date.now();
    if (!force && now - st.notifyAt < 200) return;
    st.notifyAt = now;
    const s = status();
    for (const cb of st.stateSubs) { try { cb(s); } catch (_) { /* subscriber gone */ } }
  }

  function subscribeState(cb) {
    st.stateSubs.add(cb);
    try { cb(status()); } catch (_) { /* ignore */ }
    return () => st.stateSubs.delete(cb);
  }

  // ------------------------------------------------------------------ device + ffmpeg process
  function listDevices() {
    return probeDevices().then((d) => d.video);
  }

  /** Enumerates DirectShow video + audio devices once a minute (a name list only; no device is opened). */
  function probeDevices() {
    const now = Date.now();
    if (st.deviceCache && now - st.deviceCache.at < 60000) return Promise.resolve(st.deviceCache.v);
    return new Promise((resolve) => {
      if (!installed()) return resolve({ video: [], audio: [] });
      execFile(FFMPEG, ['-hide_banner', '-list_devices', 'true', '-f', 'dshow', '-i', 'dummy'], { timeout: 8000, windowsHide: true }, (_e, _o, stderr) => {
        const v = audioLib.parseDshowDevices(stderr);
        st.deviceCache = { at: Date.now(), v };
        resolve(v);
      });
    });
  }
  const listAudioDevices = () => probeDevices().then((d) => d.audio);

  async function resolveDevice() {
    if (settings.device) return settings.device;
    const list = await listDevices();
    if (!list.length) return null;
    return list.find((n) => !/virtual|obs|manycam|droidcam/i.test(n) && /facetime|integrated|built|webcam|camera/i.test(n))
      || list.find((n) => !/virtual/i.test(n)) || list[0];
  }

  function segNums() {
    try {
      return fs.readdirSync(BUF).map((f) => /^seg_(\d{6})\.ts$/.exec(f)).filter(Boolean).map((m) => Number(m[1]));
    } catch (_) { return []; }
  }
  const segPath = (n) => path.join(BUF, `seg_${String(n).padStart(6, '0')}.ts`);

  function pruneBuffer() {
    const keep = Math.ceil(settings.preRollSec / SEG_SEC) + 3;
    const protectFrom = st.protect.size ? Math.min(...st.protect) : Infinity;
    for (const n of planBufferPrune(segNums(), keep, protectFrom)) { try { fs.unlinkSync(segPath(n)); } catch (_) { /* ignore */ } }
  }

  function clearBuffer() {
    const protectFrom = st.protect.size ? Math.min(...st.protect) : Infinity;
    for (const n of segNums()) if (n < protectFrom) { try { fs.unlinkSync(segPath(n)); } catch (_) { /* ignore */ } }
  }

  function ffArgs(device, profile, audioDevice, udpPort) {
    const start = Math.max(0, ...segNums()) + 1;
    return audioLib.buildFfmpegArgs({
      device, audioDevice, udpPort, profile, audioFilter: audioLib.buildAudioFilter(settings.audioFilter, { model: fs.existsSync(RNN_MODEL) ? RNN_MODEL : null }), fps: settings.liveFps, liveWidth: settings.liveWidth, segSec: SEG_SEC,
      segStart: Math.max(start, st.segCounter), segPattern: path.join(BUF, 'seg_%06d.ts').replace(/\\/g, '/'),
    });
  }

  // ---- microphone plumbing (loopback UDP PCM from the same ffmpeg process) ----
  function openAudioSocket() {
    return new Promise((resolve) => {
      let sock;
      try { sock = dgram.createSocket('udp4'); } catch (_) { return resolve(null); }
      sock.on('error', () => { try { sock.close(); } catch (_) { /* ignore */ } resolve(null); });
      sock.on('message', onPcm);
      sock.bind(0, '127.0.0.1', () => resolve(sock));
    });
  }

  function closeAudioSocket() {
    const s = st.audioSock;
    st.audioSock = null;
    if (s) { try { s.close(); } catch (_) { /* ignore */ } }
    st.audioDevice = null;
    meter.reset();
    trigger.reset();
  }

  function onPcm(buf) {
    const now = Date.now();
    st.audioSeenAt = now;
    const db = audioLib.rmsDb(buf);
    meter.push(db, now);
    if (settings.soundTrigger) trigger.feed(db, now);
    for (const l of st.listeners.values()) { try { l.cb(buf); } catch (_) { /* listener gone */ } }
    notify(false);
  }

  /** Live listen: raw PCM chunks (s16le, 16 kHz, mono). Only while the mic is enabled; keeps the camera process alive. */
  function attachListener(cb, end) {
    if (!settings.audio) return null;
    if (st.listeners.size >= 3) return null;
    const id = ++st.listenerSeq;
    st.listeners.set(id, { cb, end: end || (() => {}) });
    reconcile();
    return { id, detach() { if (st.listeners.delete(id)) reconcile(); } };
  }

  function dropListeners() {
    const all = [...st.listeners.values()];
    st.listeners.clear();
    for (const l of all) { try { l.end(); } catch (_) { /* ignore */ } }
  }

  function classifyError(tail) {
    const t = String(tail || '');
    if (/could not run graph|i\/o error|already in use|busy|could not set video options|cannot open video device/i.test(t)) {
      return 'Kamera sedang dipakai aplikasi lain atau tidak bisa dibuka. Tutup aplikasi yang memakainya, lalu coba lagi.';
    }
    if (/permission|access is denied|privacy/i.test(t)) return 'Windows menolak akses kamera. Aktifkan "Izinkan aplikasi desktop mengakses kamera" di Pengaturan > Privasi > Kamera.';
    return 'Kamera server tidak bisa dimulai.';
  }

  async function startProc() {
    if (st.proc || st.shuttingDown) return;
    if (!installed()) { st.error = 'ffmpeg belum terpasang. Jalankan: node scripts/install-ffmpeg.js'; notify(true); return; }
    if (st.restartTimer) { clearTimeout(st.restartTimer); st.restartTimer = null; }
    st.proc = 'pending'; // reserve the slot while the device list resolves
    const device = await resolveDevice();
    if (!shouldRun()) { st.proc = null; return; }
    if (!device) { st.proc = null; st.error = 'Kamera tidak ditemukan di laptop server.'; notify(true); return; }
    st.device = device;
    // Microphone: only opened when the owner enabled 'Rekam suara'; never otherwise.
    let audioDev = null;
    let sock = null;
    if (settings.audio && !st.audioOff) {
      audioDev = audioLib.pickAudioDevice(await listAudioDevices(), settings.audioDevice);
      if (!audioDev) st.audioError = 'Mikrofon tidak ditemukan di laptop server.';
      else {
        sock = await openAudioSocket();
        if (!sock) { audioDev = null; st.audioError = 'Saluran audio internal tidak bisa dibuka.'; }
        else st.audioError = null;
      }
      if (!shouldRun() || !settings.audio) { if (sock) { try { sock.close(); } catch (_) { /* ignore */ } } st.proc = null; return; }
    } else if (!settings.audio) st.audioError = null;
    clearBuffer();
    let child;
    try {
      st.audioSock = sock;
      child = spawn(FFMPEG, ffArgs(device, st.wantProfile, audioDev, sock ? sock.address().port : 0), { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (e) {
      closeAudioSocket();
      st.proc = null; st.error = 'ffmpeg tidak bisa dijalankan.'; notify(true); return;
    }
    st.audioDevice = audioDev;
    st.proc = child;
    st.gotFrame = false;
    st.spawnedAt = Date.now();
    st.stderrTail = '';
    st.frameN = 0;
    const splitter = new JpegSplitter(onFrame);
    child.stdout.on('data', (c) => splitter.push(c));
    child.stderr.on('data', (c) => { st.stderrTail = (st.stderrTail + c.toString('utf8')).slice(-2000); });
    child.on('error', () => { /* handled by exit */ });
    child.on('exit', () => onExit(child));
    if (st.watchdog) clearInterval(st.watchdog);
    st.watchdog = setInterval(() => {
      if (!st.proc || st.proc === 'pending') return;
      const ref = st.gotFrame ? st.lastFrameAt : st.spawnedAt;
      if (Date.now() - ref > FRAME_STALL_MS) { st.stderrTail += ' stalled'; killProc(); }
    }, 2500);
    st.watchdog.unref();
    if (!st.bufferTimer) { st.bufferTimer = setInterval(() => { pruneBuffer(); recTick(); }, 2000); st.bufferTimer.unref(); }
    notify(true);
  }

  function killProc() {
    const p = st.proc;
    if (!p || p === 'pending') { st.proc = null; return; }
    try { p.kill(); } catch (_) { /* already gone */ }
    // 'exit' resets state
  }

  function onExit(child) {
    if (st.proc !== child) return;
    st.proc = null;
    if (st.watchdog) { clearInterval(st.watchdog); st.watchdog = null; }
    const hadFrames = st.gotFrame;
    const hadAudio = !!st.audioDevice;
    closeAudioSocket();
    st.gotFrame = false;
    st.lastFrame = null;
    if (!shouldRun()) { stopTimers(); notify(true); return; }
    if (!hadFrames && hadAudio && !st.audioOff) {
      // The microphone (not the camera) may be the problem: retry once video-only and say so.
      st.audioOff = true;
      st.audioError = 'Mikrofon server tidak bisa dibuka atau sedang dipakai; kamera berjalan tanpa suara.';
      st.restartTimer = setTimeout(() => { st.restartTimer = null; reconcile(); }, 500);
      st.restartTimer.unref();
      notify(true);
      return;
    }
    if (!hadFrames && st.wantProfile === 0 && st.backoffIdx === 0) {
      st.wantProfile = 1; // some cameras reject 1280x720@30: retry once with driver defaults
    }
    if (!hadFrames) st.error = classifyError(st.stderrTail);
    const delay = BACKOFF_MS[Math.min(st.backoffIdx, BACKOFF_MS.length - 1)];
    st.backoffIdx++;
    if (st.backoffIdx > 6 && !hadFrames) { notify(true); return; } // stop hammering a camera that never opens
    st.restartTimer = setTimeout(() => { st.restartTimer = null; reconcile(); }, delay);
    st.restartTimer.unref();
    notify(true);
  }

  function stopTimers() {
    if (st.bufferTimer) { clearInterval(st.bufferTimer); st.bufferTimer = null; }
    if (st.restartTimer) { clearTimeout(st.restartTimer); st.restartTimer = null; }
  }

  const shouldRun = () => st.viewers.size > 0 || st.listeners.size > 0 || settings.armed || !!st.rec || st.finalizing > 0 || st.holds > 0;

  /** Start/stop the ffmpeg process so it runs only while needed. */
  function reconcile() {
    if (st.shuttingDown) return;
    if (shouldRun()) {
      if (st.stopTimer) { clearTimeout(st.stopTimer); st.stopTimer = null; }
      if (!st.proc && !st.restartTimer) startProc().catch(() => { st.proc = null; });
    } else if (st.proc && !st.stopTimer) {
      st.stopTimer = setTimeout(() => {
        st.stopTimer = null;
        if (!shouldRun()) { killProc(); stopTimers(); st.backoffIdx = 0; st.error = null; st.audioOff = false; dropListeners(); detector.reset(); gate.reset(); st.motion = { score: 0, active: false, box: null, at: 0, lighting: false }; st.faceItems = []; st.tracker.reset(); st.faceWatch.clear(); clearBuffer(); }
      }, IDLE_STOP_MS);
      st.stopTimer.unref();
    } else if (!st.proc) {
      st.error = null; st.backoffIdx = 0;
    }
    notify(true);
  }

  // ------------------------------------------------------------------ frames + motion
  function onFrame(buf) {
    st.lastFrame = buf;
    st.lastFrameAt = Date.now();
    if (!st.gotFrame) { st.gotFrame = true; st.error = null; st.backoffIdx = 0; notify(true); }
    for (const cb of st.viewers.values()) { try { cb(buf); } catch (_) { /* viewer gone */ } }
    st.frameN++;
    if ((settings.armed || st.viewers.size > 0) && st.frameN % 2 === 0 && !st.analyzeBusy) analyze(buf);
    if (faceWanted()) {
      if (!st.faceBusy && st.lastFrameAt - st.faceAt >= FACE_MIN_GAP_MS) runFaces(buf);
    } else if (st.faceItems.length && st.lastFrameAt - st.faceAt > 2500) {
      st.faceItems = [];
      st.tracker.reset();
      notify(true);
    }
  }

  // ------------------------------------------------------------------ faces (only while needed)
  /** Recognition runs only while the overlay is watched, or Siaga is armed AND there is motion/recording. */
  function faceWanted() {
    if (!settings.faces || !st.proc || st.proc === 'pending' || !st.gotFrame) return false;
    const now = Date.now();
    for (const [k, until] of st.faceWatch) if (until < now) st.faceWatch.delete(k);
    if (st.viewers.size > 0 && st.faceWatch.size > 0) return true;
    return settings.armed && (gate.active || !!st.rec);
  }

  const faceItems = (tracks) => tracks.map((t) => ({
    id: t.id, x: round4(t.box[0]), y: round4(t.box[1]), w: round4(t.box[2]), h: round4(t.box[3]),
    name: t.name, known: t.known, unknown: t.unknown, pending: t.pending,
  }));
  const round4 = (v) => Math.round(v * 10000) / 10000;

  async function runFaces(buf) {
    st.faceBusy = true;
    st.faceAt = Date.now();
    try {
      const r = await faces.recognize(buf, { threshold: settings.faceThreshold, maxSide: 640 });
      const out = st.tracker.update(r.dets, Date.now());
      st.faceItems = faceItems(out.tracks);
      st.faceDims = { w: r.w, h: r.h };
      const rec = st.rec;
      for (const k of out.newKnown) {
        if (rec && k.name) { const e = rec.people.get(k.name); rec.people.set(k.name, { n: (e ? e.n : 0) + 1 }); }
      }
      if (out.newUnknown.length && settings.armed) onUnknownPeople(out.newUnknown.length, r.whitelist, 'server', rec, out.newUnknown.map((u) => u.id));
      notify(false);
    } catch (e) {
      log('faces failed:', e && e.message);
      st.faceAt = Date.now() + 5000; // back off a little after an error
    } finally { st.faceBusy = false; }
  }

  /** Armed + unknown face: count it in the event, audit it and wake the agent (ids/counts only). */
  function onUnknownPeople(n, whitelistSize, source, rec, trackIds) {
    if (rec) for (const id of trackIds || []) rec.unknownIds.add(id);
    if (!settings.faceAlertUnknown || !whitelistSize) return;
    const now = Date.now();
    if (now - st.unknownAlertAt < 60000) return;
    st.unknownAlertAt = now;
    const unknown = rec ? rec.unknownIds.size : n;
    audit({ action: 'camera.face.unknown', detail: `event=${rec ? rec.id : '-'} source=${source} unknown=${unknown}`, category: 'system', severity: 'warning' });
    emitSignal('camera.motion', motionPayload({ phase: 'unknown', id: rec ? rec.id : null, source, ts: now }, rec ? [...rec.people.keys()] : [], unknown));
  }

  async function analyze(buf) {
    const sharp = getSharp();
    if (!sharp) return;
    st.analyzeBusy = true;
    try {
      const raw = await sharp(buf, { sequentialRead: true }).resize(160, 90, { fit: 'fill' }).greyscale().raw().toBuffer();
      const r = detector.process(raw);
      const now = Date.now();
      st.motion = { score: r.score, active: gate.active, box: r.box, at: now, lighting: r.lighting };
      if (settings.armed || st.rec) {
        if (st.rec) {
          st.rec.peak = Math.max(st.rec.peak, r.score);
          if (r.hit) {
            for (let i = 0; i < r.cells.length; i++) if (r.cells[i] > 3 && st.rec.heat[i] < 65535) st.rec.heat[i]++;
            st.rec.box = r.box;
            if (!st.rec.best || r.score > st.rec.best.score) st.rec.best = { score: r.score, buf };
          }
        }
        if (settings.armed) {
          const sound = settings.audio && settings.soundTrigger && !!st.audioDevice && trigger.hit(now, gate.active);
          const ev = gate.update(r.hit || sound, now);
          if (ev === 'start') { st.soundUsed = sound && !r.hit; onMotionStart(r, buf, st.soundUsed); }
          else if (ev === 'end') { if (st.soundUsed) trigger.ended(now); st.soundUsed = false; onMotionEnd(); }
          st.motion.active = gate.active;
        }
      }
      notify(false);
    } catch (_) { /* a bad frame must not stop the pipeline */ } finally { st.analyzeBusy = false; }
  }

  // ------------------------------------------------------------------ recording
  function freeOk() {
    const s = storage(false);
    return !s.lowDisk;
  }

  function insertEvent(e) {
    const r = db.prepare('INSERT INTO camera_events (ts, type, source, duration, file, thumb, motion_score, meta, bytes) VALUES (?,?,?,?,?,?,?,?,?)')
      .run(e.ts, e.type, e.source || 'server', e.duration ?? null, e.file ?? null, e.thumb ?? null, e.score ?? null, e.meta ? JSON.stringify(e.meta) : null, e.bytes || 0);
    st.storageCache = null;
    return Number(r.lastInsertRowid);
  }

  function beginRec(kind, score, buf, forceStart) {
    if (st.rec) return st.rec;
    if (!freeOk()) { st.error = 'Ruang disk hampir habis, perekaman dihentikan.'; notify(true); return null; }
    const segs = segNums().sort((a, b) => a - b);
    const cur = segs.length ? segs[segs.length - 1] : st.segCounter;
    const completed = segs.filter((n) => n < cur);
    const back = kind === 'motion' ? Math.ceil(settings.preRollSec / SEG_SEC) : 0;
    const startSeg = forceStart !== undefined ? forceStart : back > 0 && completed.length ? completed[Math.max(0, completed.length - back)] : cur;
    const ts = Date.now() - Math.max(0, cur - startSeg) * SEG_SEC * 1000;
    const id = insertEvent({ ts, type: kind, source: 'server', score });
    st.rec = { id, kind, startedAt: Date.now(), ts, startSeg, audio: !!st.audioDevice, trigger: null, peak: score || 0, heat: new Uint16Array(GRID_W * GRID_H), people: new Map(), unknownIds: new Set(), box: null, best: buf ? { score: score || 0, buf } : null };
    st.protect.add(startSeg);
    reconcile();
    notify(true);
    return st.rec;
  }

  function onMotionStart(r, buf, bySound) {
    if (st.rec) { st.rec.peak = Math.max(st.rec.peak, r.score); return; }
    const rec = beginRec('motion', r.score, buf);
    if (!rec) return;
    if (bySound) rec.trigger = 'sound';
    audit({ action: 'camera.motion.start', detail: `event=${rec.id} score=${r.score}${bySound ? ' trigger=sound' : ''}`, category: 'system' });
    emitSignal('camera.motion', motionPayload({ phase: 'start', id: rec.id, score: r.score, source: 'server', ts: Date.now() }, [], 0));
  }

  function onMotionEnd() {
    if (st.rec && st.rec.kind === 'motion') endRec();
  }

  /** Called every 2 s: rotate over-long clips. */
  function recTick() {
    if (!st.rec) return;
    if (Date.now() - st.rec.startedAt > settings.maxClipSec * 1000) {
      const old = st.rec;
      const cur = Math.max(-1, ...segNums());
      // Seamless rotation: the old clip ends at `cur`, the next one starts right after it.
      st.rec = null;
      queueFinalize(old, cur);
      beginRec(old.kind, old.peak, null, cur + 1);
    }
  }

  function endRec() {
    const rec = st.rec;
    if (!rec) return;
    st.rec = null;
    gate.reset();
    queueFinalize(rec, null);
    notify(true);
  }

  function queueFinalize(rec, endSeg) {
    st.finalizing++;
    st.chain = st.chain.then(() => finalizeRec(rec, endSeg)).catch((e) => log('finalize failed:', e && e.message)).finally(() => {
      st.finalizing--;
      st.protect.delete(rec.startSeg);
      st.storageCache = null;
      reconcile();
    });
  }

  function runFfmpeg(args, cwd) {
    return new Promise((resolve) => {
      execFile(FFMPEG, args, { cwd, timeout: 120000, windowsHide: true, maxBuffer: 4 * 1024 * 1024 }, (err, _o, stderr) => resolve({ ok: !err, stderr: String(stderr || '') }));
    });
  }

  async function finalizeRec(rec, endSeg) {
    // Let the segment being written complete so the clip includes the post-roll.
    {
      const target = endSeg !== null ? endSeg : Math.max(-1, ...segNums());
      const t0 = Date.now();
      while (st.proc && st.proc !== 'pending' && Math.max(-1, ...segNums()) <= target && Date.now() - t0 < 3500) await sleep(150);
    }
    const nums = segNums().filter((n) => n >= rec.startSeg && (endSeg === null || n <= endSeg)).sort((a, b) => a - b)
      .filter((n) => { try { return fs.statSync(segPath(n)).size > 0; } catch (_) { return false; } });
    if (!nums.length) { try { db.prepare('DELETE FROM camera_events WHERE id = ?').run(rec.id); } catch (_) { /* ignore */ } return; }
    const day = dayKey(new Date(rec.ts));
    const dir = path.join(REC, day);
    fs.mkdirSync(dir, { recursive: true });
    const stamp = new Date(rec.ts).toTimeString().slice(0, 8).replace(/:/g, '');
    const base = `${stamp}-${rec.kind}-${rec.id}`;
    const listName = `list_${rec.id}.txt`;
    fs.writeFileSync(path.join(BUF, listName), nums.map((n) => `file 'seg_${String(n).padStart(6, '0')}.ts'`).join('\n') + '\n');
    const outAbs = path.join(dir, `${base}.mp4`);
    const r = await runFfmpeg(['-hide_banner', '-loglevel', 'error', '-stats', '-y', '-f', 'concat', '-safe', '0', '-i', listName, '-c', 'copy', '-movflags', '+faststart', outAbs], BUF);
    try { fs.unlinkSync(path.join(BUF, listName)); } catch (_) { /* ignore */ }
    let size = 0;
    try { size = fs.statSync(outAbs).size; } catch (_) { /* missing */ }
    if (!r.ok || size < 1024) {
      try { fs.unlinkSync(outAbs); } catch (_) { /* ignore */ }
      db.prepare('DELETE FROM camera_events WHERE id = ?').run(rec.id);
      return;
    }
    let dur = nums.length * SEG_SEC;
    const tm = [...r.stderr.matchAll(/time=(\d+):(\d+):(\d+(?:\.\d+)?)/g)].pop();
    if (tm) dur = Number(tm[1]) * 3600 + Number(tm[2]) * 60 + Number(tm[3]);
    let thumbRel = null;
    let thumbSize = 0;
    const sharp = getSharp();
    if (sharp && rec.best) {
      try {
        const tAbs = path.join(dir, `${base}.jpg`);
        await sharp(rec.best.buf).resize({ width: 480 }).jpeg({ quality: 72 }).toFile(tAbs);
        thumbRel = `rec/${day}/${base}.jpg`;
        thumbSize = fs.statSync(tAbs).size;
      } catch (_) { thumbRel = null; }
    }
    const meta = { heat: Array.from(rec.heat, (v) => Math.min(255, v)), box: rec.box ? rec.box.map((v) => Math.round(v * 1000) / 1000) : null, segs: nums.length };
    if (rec.audio) meta.audio = true;
    if (rec.trigger) meta.trigger = rec.trigger;
    if (rec.people.size) meta.people = [...rec.people.keys()].slice(0, 12);
    if (rec.unknownIds.size) meta.unknown = Math.min(20, rec.unknownIds.size);
    db.prepare('UPDATE camera_events SET duration = ?, file = ?, thumb = ?, motion_score = ?, meta = ?, bytes = ? WHERE id = ?')
      .run(Math.round(dur * 10) / 10, `rec/${day}/${base}.mp4`, thumbRel, rec.peak, JSON.stringify(meta), size + thumbSize, rec.id);
    st.storageCache = null;
    audit({ action: rec.kind === 'motion' ? 'camera.motion.end' : 'camera.record.end', detail: `event=${rec.id} dur=${Math.round(dur)}s size=${size}`, category: 'system' });
    if (rec.kind === 'motion') emitSignal('camera.motion', motionPayload({ phase: 'end', id: rec.id, duration: Math.round(dur), score: rec.peak, source: 'server', ts: Date.now() }, meta.people, meta.unknown));
    if (storage(true).bytes > settings.maxDiskGb * GB) purge();
  }

  // ------------------------------------------------------------------ public actions
  function attachViewer(cb) {
    const id = ++st.viewerSeq;
    st.viewers.set(id, cb);
    reconcile();
    if (st.lastFrame) { try { cb(st.lastFrame); } catch (_) { /* ignore */ } }
    return { id, detach() { if (st.viewers.delete(id)) reconcile(); } };
  }

  function setArmed(on) {
    settings = { ...settings, armed: !!on };
    saveSettings();
    if (!on) { gate.reset(); if (st.rec && st.rec.kind === 'motion') endRec(); }
    else detector.reset();
    reconcile();
    return status();
  }

  function startManual() {
    if (st.rec) return { ok: false, error: 'Perekaman sedang berjalan.' };
    if (!freeOk()) return { ok: false, error: 'Ruang disk hampir habis.' };
    const rec = beginRec('manual', 0, st.lastFrame);
    return rec ? { ok: true, id: rec.id } : { ok: false, error: 'Tidak bisa memulai perekaman.' };
  }

  function stopManual() {
    if (!st.rec || st.rec.kind !== 'manual') return { ok: false, error: 'Tidak ada perekaman manual.' };
    const id = st.rec.id;
    endRec();
    return { ok: true, id };
  }

  /** Grab one frame (starts the camera briefly if nobody watches) and save it to the library. */
  async function snapshot() {
    st.holds++;
    reconcile();
    try {
      const t0 = Date.now();
      while (Date.now() - t0 < 9000 && !st.lastFrame) await sleep(120);
      // wait for a fresh frame so the shutter is "now", not a cached one
      const t1 = Date.now();
      const mark = st.lastFrameAt;
      while (Date.now() - t1 < 1500 && st.lastFrameAt === mark) await sleep(60);
      const buf = st.lastFrame;
      if (!buf) return { ok: false, error: st.error || 'Belum ada gambar dari kamera.' };
      if (!freeOk()) return { ok: false, error: 'Ruang disk hampir habis.' };
      const ts = Date.now();
      const day = dayKey(new Date(ts));
      const dir = path.join(REC, day);
      fs.mkdirSync(dir, { recursive: true });
      const id = insertEvent({ ts, type: 'snapshot', source: 'server' });
      const base = `${new Date(ts).toTimeString().slice(0, 8).replace(/:/g, '')}-snapshot-${id}`;
      fs.writeFileSync(path.join(dir, `${base}.jpg`), buf);
      let thumb = null;
      let tsz = 0;
      const sharp = getSharp();
      if (sharp) {
        try { await sharp(buf).resize({ width: 320 }).jpeg({ quality: 70 }).toFile(path.join(dir, `${base}-t.jpg`)); thumb = `rec/${day}/${base}-t.jpg`; tsz = fs.statSync(path.join(dir, `${base}-t.jpg`)).size; } catch (_) { /* no thumb */ }
      }
      db.prepare('UPDATE camera_events SET file = ?, thumb = ?, bytes = ? WHERE id = ?').run(`rec/${day}/${base}.jpg`, thumb, buf.length + tsz, id);
      st.storageCache = null;
      return { ok: true, event: getEvent(id) };
    } finally {
      st.holds--;
      reconcile();
    }
  }

  function updateSettings(patch) {
    const next = cleanSettings(patch, settings);
    const restart = next.liveFps !== settings.liveFps || next.liveWidth !== settings.liveWidth || next.device !== settings.device
      || next.audio !== settings.audio || (next.audio && (next.audioDevice !== settings.audioDevice || next.audioFilter !== settings.audioFilter));
    if (next.audio !== settings.audio || next.audioDevice !== settings.audioDevice) { st.audioOff = false; st.audioError = null; }
    const wasArmed = settings.armed;
    settings = next;
    saveSettings();
    detector.configure({ sensitivity: settings.sensitivity, minArea: settings.minArea, zones: settings.zones });
    gate.postRollMs = settings.postRollSec * 1000;
    trigger.configure({ thresholdDb: settings.soundThresholdDb, cooldownMs: settings.soundCooldownSec * 1000 });
    if (!settings.audio) dropListeners();
    if (!settings.talk && globalThis.__cameraTalk && globalThis.__cameraTalk.stopAll) globalThis.__cameraTalk.stopAll();
    if (wasArmed !== settings.armed) return setArmed(settings.armed);
    if (restart && st.proc && st.proc !== 'pending') killProc(); // onExit restarts it with the new profile
    st.storageCache = null;
    reconcile();
    return status();
  }

  // ------------------------------------------------------------------ library
  const rowToEvent = (r) => {
    let meta = null;
    try { meta = r.meta ? JSON.parse(r.meta) : null; } catch (_) { meta = null; }
    return {
      id: Number(r.id), ts: Number(r.ts), type: r.type, source: r.source, duration: r.duration === null ? null : Number(r.duration),
      hasFile: !!r.file, hasThumb: !!r.thumb, score: r.motion_score === null ? null : Number(r.motion_score),
      bytes: Number(r.bytes || 0), mediaType: r.file ? path.extname(r.file).slice(1) : null,
      live: !!(st.rec && st.rec.id === Number(r.id)),
      kind: meta && meta.kind ? meta.kind : undefined,
      audio: meta && meta.audio ? true : undefined,
      trigger: meta && meta.trigger === 'sound' ? 'sound' : undefined,
      box: meta && meta.box ? meta.box : undefined,
      people: meta && Array.isArray(meta.people) && meta.people.length ? meta.people : undefined,
      unknown: meta && meta.unknown ? Number(meta.unknown) : undefined,
    };
  };

  function getEvent(id) {
    const r = db.prepare('SELECT * FROM camera_events WHERE id = ?').get(Number(id));
    return r ? rowToEvent(r) : null;
  }

  /** filters: {day:'YYYY-MM-DD', type, source, before(id), limit} -> {events, days} newest first. */
  function listEvents(f = {}) {
    const where = [];
    const args = [];
    where.push('(file IS NOT NULL OR id = ?)');
    args.push(st.rec ? st.rec.id : -1);
    if (f.day && DAY_RE.test(f.day)) {
      const [y, m, d] = f.day.split('-').map(Number);
      where.push('ts >= ? AND ts < ?');
      args.push(new Date(y, m - 1, d).getTime(), new Date(y, m - 1, d + 1).getTime());
    }
    if (['motion', 'manual', 'snapshot', 'upload'].includes(f.type)) { where.push('type = ?'); args.push(f.type); }
    if (['server', 'browser'].includes(f.source)) { where.push('source = ?'); args.push(f.source); }
    if (typeof f.person === 'string' && f.person.length && f.person.length <= 40) { where.push("EXISTS (SELECT 1 FROM json_each(camera_events.meta, '$.people') WHERE value = ?)"); args.push(f.person); }
    if (f.unknown === true) where.push("COALESCE(json_extract(camera_events.meta, '$.unknown'), 0) > 0");
    if (Number.isInteger(f.before) && f.before > 0) { where.push('id < ?'); args.push(f.before); }
    const limit = Math.min(100, Math.max(1, Number(f.limit) || 40));
    const rows = db.prepare(`SELECT * FROM camera_events WHERE ${where.join(' AND ')} ORDER BY id DESC LIMIT ?`).all(...args, limit);
    return { events: rows.map(rowToEvent), hasMore: rows.length === limit };
  }

  /** Days (local) that have events, with counts, newest first (for the day filter). */
  function listDays(limit = 30) {
    const rows = db.prepare("SELECT strftime('%Y-%m-%d', ts/1000, 'unixepoch', 'localtime') AS d, COUNT(*) AS n FROM camera_events WHERE file IS NOT NULL GROUP BY d ORDER BY d DESC LIMIT ?").all(limit);
    return rows.map((r) => ({ day: r.d, count: Number(r.n) }));
  }

  /** {abs, type, size, name} for a media file of an event, or null. Only ids from the client, never paths. */
  function mediaFor(id, kind) {
    const r = db.prepare('SELECT * FROM camera_events WHERE id = ?').get(Number(id));
    if (!r) return null;
    const rel = kind === 'thumb' ? r.thumb : r.file;
    if (!rel) return null;
    const abs = safeJoin(BASE, rel);
    if (!abs) return null;
    let size;
    try { const s = fs.statSync(abs); if (!s.isFile()) return null; size = s.size; } catch (_) { return null; }
    const ext = path.extname(abs).toLowerCase();
    const type = { '.mp4': 'video/mp4', '.webm': 'video/webm', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png' }[ext];
    if (!type) return null;
    return { abs, type, size, name: path.basename(abs), event: rowToEvent(r) };
  }

  function removeFiles(r) {
    for (const rel of [r.file, r.thumb]) {
      if (!rel) continue;
      const abs = safeJoin(BASE, rel);
      if (abs) { try { fs.unlinkSync(abs); } catch (_) { /* already gone */ } }
    }
  }

  function deleteEvent(id) {
    const r = db.prepare('SELECT * FROM camera_events WHERE id = ?').get(Number(id));
    if (!r) return false;
    if (st.rec && st.rec.id === Number(id)) return false; // still recording
    removeFiles(r);
    db.prepare('DELETE FROM camera_events WHERE id = ?').run(Number(id));
    st.storageCache = null;
    return true;
  }

  function heatmap(days) {
    const since = Date.now() - Math.min(90, Math.max(1, Number(days) || 7)) * 86400000;
    const rows = db.prepare("SELECT meta FROM camera_events WHERE ts >= ? AND type = 'motion' AND meta IS NOT NULL").all(since);
    const grid = new Array(GRID_W * GRID_H).fill(0);
    let n = 0;
    for (const r of rows) {
      try {
        const m = JSON.parse(r.meta);
        if (Array.isArray(m.heat) && m.heat.length === grid.length) { n++; for (let i = 0; i < grid.length; i++) grid[i] += Number(m.heat[i]) || 0; }
      } catch (_) { /* skip */ }
    }
    return { w: GRID_W, h: GRID_H, grid, events: n, days: Math.round((Date.now() - since) / 86400000) };
  }

  // ------------------------------------------------------------------ retention
  function purge() {
    try {
      const events = db.prepare('SELECT id, ts, bytes FROM camera_events WHERE file IS NOT NULL').all().map((r) => ({ id: Number(r.id), ts: Number(r.ts), bytes: Number(r.bytes || 0) }));
      const ids = planPurge(events, { retentionDays: settings.retentionDays, maxBytes: Math.round(settings.maxDiskGb * GB), protect: st.rec ? [st.rec.id] : [] });
      let freed = 0;
      for (const id of ids) {
        const r = db.prepare('SELECT * FROM camera_events WHERE id = ?').get(id);
        if (!r) continue;
        removeFiles(r);
        freed += Number(r.bytes || 0);
        db.prepare('DELETE FROM camera_events WHERE id = ?').run(id);
      }
      // stale upload parts, empty day folders, files that no row owns any more (older than a day)
      const now = Date.now();
      for (const [sid, u] of uploads) if (now - u.started > UPLOAD_TTL_MS) dropUpload(sid);
      for (const f of safeReaddir(TMP)) { try { const p = path.join(TMP, f); if (now - fs.statSync(p).mtimeMs > UPLOAD_TTL_MS) fs.unlinkSync(p); } catch (_) { /* ignore */ } }
      const known = new Set();
      for (const r of db.prepare('SELECT file, thumb FROM camera_events').all()) { if (r.file) known.add(r.file); if (r.thumb) known.add(r.thumb); }
      for (const day of safeReaddir(REC)) {
        if (!DAY_RE.test(day)) continue;
        const dir = path.join(REC, day);
        for (const f of safeReaddir(dir)) {
          const rel = `rec/${day}/${f}`;
          try { if (!known.has(rel) && now - fs.statSync(path.join(dir, f)).mtimeMs > 86400000) fs.unlinkSync(path.join(dir, f)); } catch (_) { /* ignore */ }
        }
        if (!safeReaddir(dir).length) { try { fs.rmdirSync(dir); } catch (_) { /* ignore */ } }
      }
      st.storageCache = null;
      if (ids.length) audit({ action: 'camera.purge', detail: `${ids.length} rekaman dihapus (${Math.round(freed / 1048576)} MB)`, category: 'system' });
      return { deleted: ids.length, freed };
    } catch (e) {
      log('purge failed:', e && e.message);
      return { deleted: 0, freed: 0 };
    }
  }
  const safeReaddir = (d) => { try { return fs.readdirSync(d); } catch (_) { return []; } };

  // ------------------------------------------------------------------ browser uploads (chunked)
  function dropUpload(sid) {
    const u = uploads.get(sid);
    uploads.delete(sid);
    if (u) { try { fs.unlinkSync(u.file); } catch (_) { /* ignore */ } }
  }

  /**
   * One chunk of a browser-recorded clip (webm/mp4) or a snapshot (jpeg/png, single chunk).
   * q: {userId, sid, n, last, buf, kind:'clip'|'snapshot', durationSec, score, meta}
   * -> {ok, event?, error?, status?}
   */
  async function uploadChunk(q) {
    if (!SID_RE.test(String(q.sid || ''))) return { ok: false, status: 400, error: 'sid tidak valid' };
    if (!Buffer.isBuffer(q.buf) || q.buf.length === 0 || q.buf.length > UPLOAD_CHUNK_MAX) return { ok: false, status: 413, error: 'Ukuran potongan tidak valid.' };
    let u = uploads.get(q.sid);
    if (q.n === 0) {
      if (u) return { ok: false, status: 409, error: 'Sesi unggah sudah ada.' };
      if (uploads.size >= 4) return { ok: false, status: 429, error: 'Terlalu banyak unggahan berjalan.' };
      if (!freeOk()) return { ok: false, status: 507, error: 'Ruang disk hampir habis.' };
      const kind = q.kind === 'snapshot' ? 'snapshot' : 'clip';
      const sniff = kind === 'snapshot'
        ? (q.buf[0] === 0xff && q.buf[1] === 0xd8 && q.buf[2] === 0xff ? 'jpg' : q.buf.toString('latin1', 1, 4) === 'PNG' ? 'png' : null)
        : sniffMedia(q.buf);
      if (!sniff) return { ok: false, status: 415, error: 'Format berkas tidak didukung.' };
      u = { userId: q.userId, next: 0, bytes: 0, started: Date.now(), file: path.join(TMP, `${q.sid}.part`), kind, ext: sniff };
      uploads.set(q.sid, u);
    }
    if (!u || u.userId !== q.userId) return { ok: false, status: 404, error: 'Sesi unggah tidak ditemukan.' };
    if (q.n !== u.next) { dropUpload(q.sid); return { ok: false, status: 409, error: 'Urutan potongan salah.' }; }
    if (u.bytes + q.buf.length > UPLOAD_MAX_BYTES || (u.kind === 'snapshot' && !q.last)) { dropUpload(q.sid); return { ok: false, status: 413, error: 'Berkas terlalu besar.' }; }
    try { fs.appendFileSync(u.file, q.buf); } catch (_) { dropUpload(q.sid); return { ok: false, status: 500, error: 'Gagal menulis berkas.' }; }
    u.bytes += q.buf.length;
    u.next++;
    if (!q.last) return { ok: true };

    uploads.delete(q.sid);
    const ts = Date.now();
    const day = dayKey(new Date(ts));
    const dir = path.join(REC, day);
    fs.mkdirSync(dir, { recursive: true });
    const type = u.kind === 'snapshot' ? 'snapshot' : 'upload';
    const dur = u.kind === 'clip' ? num(q.durationSec, 0, 3600, 0) : null;
    const meta = { kind: q.meta && ['motion', 'manual'].includes(q.meta.kind) ? q.meta.kind : 'manual' };
    if (q.meta && Array.isArray(q.meta.box) && q.meta.box.length === 4) meta.box = q.meta.box.map((v) => num(v, 0, 1, 0));
    if (q.meta && Array.isArray(q.meta.people)) {
      const known = new Set(faces.names()); // only names that really are on the whitelist
      const ppl = [...new Set(q.meta.people.filter((n) => typeof n === 'string' && known.has(n)))].slice(0, 12);
      if (ppl.length) meta.people = ppl;
    }
    if (q.meta && q.meta.audio === true) meta.audio = true;
    if (q.meta && Number(q.meta.unknown) > 0) meta.unknown = Math.min(20, Math.round(Number(q.meta.unknown)));
    const origin = q.source === 'server' ? 'server' : 'browser';
    const id = insertEvent({ ts, type, source: origin, duration: dur, score: q.score === undefined ? null : num(q.score, 0, 100, 0), meta });
    const base = `${new Date(ts).toTimeString().slice(0, 8).replace(/:/g, '')}-${type}-b${id}`;
    const outAbs = path.join(dir, `${base}.${u.ext}`);
    try { fs.renameSync(u.file, outAbs); } catch (_) {
      try { fs.copyFileSync(u.file, outAbs); fs.unlinkSync(u.file); } catch (e2) { db.prepare('DELETE FROM camera_events WHERE id = ?').run(id); return { ok: false, status: 500, error: 'Gagal menyimpan berkas.' }; }
    }
    // Thumbnail: still images via sharp, clips via a one-shot ffmpeg frame grab.
    let thumb = null;
    let tsz = 0;
    const tAbs = path.join(dir, `${base}-t.jpg`);
    try {
      if (u.kind === 'snapshot') {
        const sharp = getSharp();
        if (sharp) await sharp(outAbs).resize({ width: 320 }).jpeg({ quality: 70 }).toFile(tAbs);
      } else if (installed()) {
        await runFfmpeg(['-hide_banner', '-loglevel', 'error', '-y', '-i', outAbs, '-ss', '0.4', '-frames:v', '1', '-vf', 'scale=480:-2', tAbs], dir);
      }
      if (fs.existsSync(tAbs)) { thumb = `rec/${day}/${base}-t.jpg`; tsz = fs.statSync(tAbs).size; }
    } catch (_) { thumb = null; }
    db.prepare('UPDATE camera_events SET file = ?, thumb = ?, bytes = ? WHERE id = ?').run(`rec/${day}/${base}.${u.ext}`, thumb, u.bytes + tsz, id);
    st.storageCache = null;
    return { ok: true, event: getEvent(id) };
  }

  // ------------------------------------------------------------------ faces: whitelist + browser frames
  /** Past events keep the name that was on the list at that time: follow renames, drop deleted people. */
  function editNamesInEvents(oldName, newName) {
    try {
      const rows = db.prepare("SELECT id, meta FROM camera_events WHERE EXISTS (SELECT 1 FROM json_each(camera_events.meta, '$.people') WHERE value = ?)").all(oldName);
      for (const r of rows) {
        const m = JSON.parse(r.meta);
        m.people = [...new Set(m.people.map((n) => (n === oldName ? newName : n)).filter(Boolean))];
        if (!m.people.length) delete m.people;
        db.prepare('UPDATE camera_events SET meta = ? WHERE id = ?').run(JSON.stringify(m), r.id);
      }
    } catch (e) { log('rename in events failed:', e && e.message); }
  }

  const facesApi = {
    status: () => ({ installed: faces.installed(), people: faces.listPeople(), limits: faces.limits }),
    thumb: (id) => faces.personThumb(id),
    create(name, note) { const r = faces.createPerson(name, note); st.peopleN = null; return r; },
    update(id, patch) { return faces.updatePerson(id, patch, (a, b) => editNamesInEvents(a, b)); },
    remove(id) { const r = faces.deletePerson(id, (name) => editNamesInEvents(name, null)); st.peopleN = null; st.tracker.reset(); st.faceItems = []; return r; },
    /** One enrollment sample from the live server frame (from:'server') or from uploaded image bytes. */
    async addSample(id, o) {
      let jpeg = o && o.jpeg;
      if (o && o.from === 'server') {
        if (!st.lastFrame || Date.now() - st.lastFrameAt > 3000) return { ok: false, status: 409, error: 'Nyalakan kamera server dulu, lalu coba lagi.', reasons: [], messages: [] };
        jpeg = st.lastFrame;
      }
      if (!Buffer.isBuffer(jpeg) || jpeg.length < 1000 || jpeg.length > 6 * 1024 * 1024 || !(jpeg[0] === 0xff && jpeg[1] === 0xd8) && jpeg.toString('latin1', 1, 4) !== 'PNG') {
        return { ok: false, status: 415, error: 'Gambar tidak valid (JPEG/PNG).', reasons: [], messages: [] };
      }
      const r = await faces.addSample(id, jpeg);
      if (r.ok) { st.tracker.reset(); st.faceItems = []; }
      return r;
    },
    /** Overlay heartbeat from a viewer: recognition runs while at least one viewer asked for it. */
    watch(sid, on) {
      if (!SID_RE.test(String(sid || ''))) return false;
      if (on) { if (st.faceWatch.size < 8 || st.faceWatch.has(sid)) st.faceWatch.set(sid, Date.now() + 20000); } else st.faceWatch.delete(sid);
      return true;
    },
    /** Browser source: one small JPEG in, boxes + names out. The frame is never stored or logged. */
    async recognizeDevice({ userId, sid, jpeg, armed }) {
      if (!settings.faces) return { ok: false, status: 409, error: 'Pengenalan wajah dimatikan di pengaturan.' };
      if (!faces.installed()) return { ok: false, status: 503, error: 'Model wajah belum terpasang di server.' };
      if (!SID_RE.test(String(sid || ''))) return { ok: false, status: 400, error: 'sid tidak valid' };
      if (!Buffer.isBuffer(jpeg) || jpeg.length < 500 || jpeg.length > 600 * 1024 || !(jpeg[0] === 0xff && jpeg[1] === 0xd8)) return { ok: false, status: 415, error: 'Gambar tidak valid.' };
      const now = Date.now();
      for (const [k, v] of st.devTrackers) if (now - v.at > 30000) st.devTrackers.delete(k);
      let d = st.devTrackers.get(sid);
      if (!d) {
        if (st.devTrackers.size >= 4) return { ok: false, status: 429, error: 'Terlalu banyak sesi pengenalan.' };
        d = { tracker: new FaceTracker(), at: 0, userId, busy: false };
        st.devTrackers.set(sid, d);
      }
      if (d.userId !== userId) return { ok: false, status: 404, error: 'Sesi tidak ditemukan.' };
      if (d.busy || faces.isBusy() || now - d.at < 450) return { ok: true, busy: true, faces: [] };
      d.busy = true;
      d.at = now;
      try {
        const r = await faces.recognize(jpeg, { threshold: settings.faceThreshold, maxSide: 640 });
        const out = d.tracker.update(r.dets, Date.now());
        if (out.newUnknown.length && armed) onUnknownPeople(out.newUnknown.length, r.whitelist, 'browser', null, null);
        d.at = Date.now();
        return { ok: true, w: r.w, h: r.h, faces: faceItems(out.tracks), newUnknown: armed ? out.newUnknown.length : 0, people: out.newKnown.map((k) => k.name) };
      } catch (e) {
        log('device faces failed:', e && e.message);
        return { ok: false, status: 503, error: 'Pengenal wajah gagal dijalankan.' };
      } finally { d.busy = false; }
    },
  };

  // ------------------------------------------------------------------ lifecycle
  function boot() {
    try { db.prepare("DELETE FROM camera_events WHERE file IS NULL AND type IN ('motion','manual','snapshot','upload')").run(); } catch (_) { /* ignore */ }
    for (const f of safeReaddir(BUF)) { try { fs.unlinkSync(path.join(BUF, f)); } catch (_) { /* ignore */ } }
    if (settings.armed && !settings.armOnBoot) { settings = { ...settings, armed: false }; saveSettings(); }
    const t = setTimeout(purge, 30000);
    t.unref();
    const iv = setInterval(purge, 60 * 60 * 1000);
    iv.unref();
    st.purgeInterval = iv;
    if (settings.armed) reconcile();
  }

  function shutdown() {
    st.shuttingDown = true;
    if (st.stopTimer) clearTimeout(st.stopTimer);
    stopTimers();
    if (st.watchdog) clearInterval(st.watchdog);
    if (st.purgeInterval) clearInterval(st.purgeInterval);
    try { faces.shutdown(); } catch (_) { /* ignore */ }
    dropListeners();
    closeAudioSocket();
    const p = st.proc;
    st.proc = null;
    if (p && p !== 'pending') { try { p.kill(); } catch (_) { /* ignore */ } }
  }

  return {
    boot, shutdown, status, subscribeState, attachViewer, setArmed, startManual, stopManual, snapshot,
    updateSettings, getSettings: () => settings, listEvents, listDays, getEvent, mediaFor, deleteEvent, heatmap,
    purge, uploadChunk, notifyNow: () => notify(true), listDevices, listAudioDevices, attachListener, installed, faces: facesApi, cleanName, paths: { BASE, REC, TMP, BUF },
  };
}

/** Production wiring: shared home.db, installed on globalThis. */
function boot() {
  if (globalThis.__camera) return globalThis.__camera;
  const common = require('./common');
  const { emitSignal } = require('./signals');
  const cam = createCamera({
    db: common.openDb(),
    root: common.ROOT,
    audit: common.audit,
    emitSignal,
    log: (...a) => console.error('[camera]', ...a),
  });
  cam.boot();
  globalThis.__camera = cam;
  const stop = () => { try { cam.shutdown(); } catch (_) { /* ignore */ } };
  process.once('exit', stop);
  return cam;
}

module.exports = { createCamera, boot, cleanSettings, JpegSplitter, DEFAULTS };
