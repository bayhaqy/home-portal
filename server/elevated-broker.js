'use strict';
/*
 * Elevated terminal broker for home.example.com.
 *
 * WHY: the portal (server.js) runs as the logged-in user WITHOUT elevation, and
 * a non-elevated process cannot start an elevated console without a UAC prompt.
 * This small process is meant to be started ELEVATED (by the scheduled task
 * that scripts/register-elevated-broker.ps1 registers, which the owner runs
 * manually). It spawns "Run as administrator" shells on behalf of the portal.
 *
 * SECURITY MODEL
 *  - Listens on 127.0.0.1 only (default port 3102). Never exposed by the tunnel.
 *  - Every request must carry `Authorization: Bearer <secret>` where the secret
 *    lives in data/broker.secret (generated here if missing; ACL tightened with
 *    icacls to the current user, SYSTEM and Administrators). Compared in
 *    constant time.
 *  - Any request carrying an Origin header is rejected (browsers always send
 *    Origin on WebSocket handshakes -> blocks drive-by / DNS-rebinding pages),
 *    and the Host header must be 127.0.0.1:<port> or localhost:<port>.
 *  - Only shells from a fixed allowlist (absolute paths, fixed args) are
 *    spawned; nothing the client sends is ever put on a command line.
 *  - Messages are JSON, size-capped (64 KB) and type-checked.
 *  - One pty per WebSocket; the pty is killed when the socket closes. The
 *    portal (server/terminal.js) holds the socket open during its own
 *    resume window, so no elevated process outlives its portal session.
 *  - The user identity is enforced by the portal (role admin + MFA); the broker
 *    only records the username it is given, for its own log.
 *
 * DESKTOP HELPER (WS /desktop) — browser Remote Desktop in "Mode admin"
 *  - Same Bearer + no-Origin + Host + loopback checks as /pty.
 *  - Spawns ONLY server/desktop-helper/bin/DesktopHelper.exe (resolved from the
 *    broker's own app root), with args built from validated values (user
 *    sanitized, slot int, viewonly 0|1, cfg ints). Max 2 helpers at once.
 *  - Integrity: at broker start the exe is read once, its SHA-256 is pinned and
 *    the exact bytes are written to a copy under %ProgramFiles%\HomePortal
 *    (not writable without elevation); the helper is always started from that
 *    copy, so a later swap of the user-writable original cannot be raced in.
 *    Every spawn re-hashes the original and the copy and refuses if either
 *    differs from the pin (re-pin = restart the broker). If the exe is missing
 *    at start, desktop mode stays unavailable until the broker restarts.
 *  - Protocol: client sends one JSON {t:'spawn', user, slot, viewonly, cfg:{q,fps,scale}};
 *    broker answers {t:'spawned', pid, elevated, sha} or {t:'error', code}.
 *    Then: helper stdout -> binary frames (raw bytes, the helper's own
 *    length-prefixed protocol); each client text frame = one stdin line whose
 *    command word must be on the helper's command list; helper stderr ->
 *    {t:'err', d}; helper exit -> {t:'exit', code} + close. Closing the WS
 *    ends stdin and kills the helper 1.5 s later.
 *
 * When required as a module (by server/terminal.js) it only exports the shared
 * shell allowlist / helpers and does NOT start a server.
 *
 * Env (tests only): BROKER_PORT, BROKER_SECRET_FILE, BROKER_LOG_FILE.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const HOME_DIR = require('os').homedir();
const BROKER_HOST = '127.0.0.1';
const BROKER_PORT = Number(process.env.BROKER_PORT) || 3102;
const SECRET_FILE = process.env.BROKER_SECRET_FILE || path.join(ROOT, 'data', 'broker.secret');
const MAX_MSG_BYTES = 64 * 1024;
const MAX_PTYS = 16;
const LOG_FILE = process.env.BROKER_LOG_FILE || path.join(ROOT, 'data', 'elevated-broker.log');
const DESKTOP_EXE = path.join(ROOT, 'server', 'desktop-helper', 'bin', 'DesktopHelper.exe');
const MAX_DESKTOP = 2;
const MAX_DESKTOP_MSG = 6 * 1024 * 1024; // clipset of 1M chars -> <= 4 MB base64
const DESKTOP_CMDS = new Set(['ack', 'refresh', 'cfg', 'monitor', 'indicator', 'clipget', 'clipset', 'lock',
  'mm', 'md', 'mu', 'wh', 'kd', 'ku', 'combo', 'text', 'releaseall']);

// ---------------------------------------------------------------------------
// Shared shell allowlist (used by both the broker and server/terminal.js)
// ---------------------------------------------------------------------------
const SYS32 = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32');

const SHELL_DEFS = {
  powershell: {
    label: 'PowerShell',
    candidates: [path.join(SYS32, 'WindowsPowerShell', 'v1.0', 'powershell.exe')],
    args: ['-NoLogo'],
  },
  cmd: {
    label: 'Command Prompt',
    candidates: [path.join(SYS32, 'cmd.exe')],
    args: [],
  },
  bash: {
    label: 'Bash',
    candidates: ['/bin/bash', '/usr/bin/bash', '/usr/local/bin/bash'],
    args: ['-l'],
  },
  sh: {
    label: 'sh',
    candidates: ['/bin/sh', '/usr/bin/sh'],
    args: [],
  },
  pwsh: {
    label: 'PowerShell 7',
    candidates: [
      'C:\\Program Files\\PowerShell\\7\\pwsh.exe',
      'C:\\Program Files\\PowerShell\\7-preview\\pwsh.exe',
    ],
    args: ['-NoLogo'],
  },
};

const resolvedCache = new Map();
/** Absolute exe path for an allowlisted shell id, or null if unknown/missing. */
function resolveShell(id) {
  if (typeof id !== 'string' || !Object.prototype.hasOwnProperty.call(SHELL_DEFS, id)) return null;
  const hit = resolvedCache.get(id);
  if (hit && Date.now() - hit.at < 60_000) return hit.exe;
  const exe = SHELL_DEFS[id].candidates.find((p) => {
    try { return fs.statSync(p).isFile(); } catch (_) { return false; }
  }) || null;
  resolvedCache.set(id, { exe, at: Date.now() });
  return exe;
}

/** [{id,label}] of shells present on this machine. */
function listShells() {
  return Object.keys(SHELL_DEFS)
    .filter((id) => resolveShell(id))
    .map((id) => ({ id, label: SHELL_DEFS[id].label }));
}

function clampDim(v, def, max) {
  const n = Number(v);
  if (!Number.isFinite(n)) return def;
  return Math.min(max, Math.max(2, Math.floor(n)));
}

/** Spawn an allowlisted shell in a pty. Throws if the shell is not allowed. */
function spawnShellPty(shellId, cols, rows) {
  const exe = resolveShell(shellId);
  if (!exe) throw new Error('shell not allowed');
  const pty = require('node-pty');
  const env = { ...process.env };
  for (const k of Object.keys(env)) {
    if (/^BROKER_|^TERMINAL_BROKER_/i.test(k)) delete env[k];
  }
  env.TERM = 'xterm-256color';
  env.COLORTERM = 'truecolor';
  return pty.spawn(exe, SHELL_DEFS[shellId].args.slice(), {
    name: 'xterm-256color',
    cols: clampDim(cols, 120, 500),
    rows: clampDim(rows, 30, 300),
    cwd: HOME_DIR,
    env,
  });
}

/** True if this process runs with a High (elevated) or System integrity level. */
function isProcessElevated() {
  try {
    const out = execFileSync(path.join(SYS32, 'whoami.exe'), ['/groups'], { encoding: 'utf8', windowsHide: true, timeout: 5000 });
    return /S-1-16-12288|S-1-16-16384/.test(out);
  } catch (_) {
    return false;
  }
}

/** Read the shared secret, or null if missing/unreadable. */
function readSecret() {
  try {
    const s = fs.readFileSync(SECRET_FILE, 'utf8').trim();
    return /^[0-9a-f]{64}$/.test(s) ? s : null;
  } catch (_) {
    return null;
  }
}

function safeEqual(a, b) {
  const ba = Buffer.from(String(a));
  const bb = Buffer.from(String(b));
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

// ---------------------------------------------------------------------------
// Broker server (only when run directly: `node server/elevated-broker.js`)
// ---------------------------------------------------------------------------
function log(...args) {
  const line = `[${new Date().toISOString()}] ${args.join(' ')}\n`;
  try { process.stdout.write(line); } catch (_) { /* hidden */ }
  try {
    try {
      if (fs.statSync(LOG_FILE).size > 1024 * 1024) fs.renameSync(LOG_FILE, LOG_FILE + '.1');
    } catch (_) { /* no file yet */ }
    fs.appendFileSync(LOG_FILE, line);
  } catch (_) { /* best-effort */ }
}

function currentUserSid() {
  const out = execFileSync(path.join(SYS32, 'whoami.exe'), ['/user', '/fo', 'csv', '/nh'], { encoding: 'utf8', windowsHide: true, timeout: 5000 });
  const m = out.match(/"(S-1-[0-9-]+)"/);
  if (!m) throw new Error('cannot determine user SID');
  return m[1];
}

function ensureSecret() {
  let secret = readSecret();
  if (!secret) {
    fs.mkdirSync(path.dirname(SECRET_FILE), { recursive: true });
    secret = crypto.randomBytes(32).toString('hex');
    fs.writeFileSync(SECRET_FILE, secret + '\n', { encoding: 'utf8', mode: 0o600 });
    log('generated new secret at', SECRET_FILE);
  }
  // Tighten the ACL every start: current user, SYSTEM, Administrators only.
  try {
    const sid = currentUserSid();
    execFileSync(path.join(SYS32, 'icacls.exe'), [
      SECRET_FILE, '/inheritance:r',
      '/grant:r', `*${sid}:F`, '*S-1-5-18:F', '*S-1-5-32-544:F',
    ], { windowsHide: true, timeout: 10000, stdio: 'ignore' });
  } catch (err) {
    log('WARNING: icacls failed on secret file:', err && err.message);
  }
  return secret;
}

// ---------------------------------------------------------------------------
// Desktop helper pinning (broker process only)
// ---------------------------------------------------------------------------
const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

/**
 * Pin DesktopHelper.exe at broker start -> {ok:true, sha, exe} | {ok:false, reason}.
 * When elevated, the pinned bytes are written to
 * %ProgramFiles%\HomePortal\DesktopHelper-<sha16>.exe and that copy is what
 * gets spawned (a non-elevated process cannot modify it).
 */
function pinDesktopHelper(elevated) {
  let bytes;
  try { bytes = fs.readFileSync(DESKTOP_EXE); } catch (_) { return { ok: false, reason: 'helper_missing' }; }
  const sha = sha256(bytes);
  if (!elevated) return { ok: true, sha, exe: DESKTOP_EXE }; // test mode: nothing to protect with
  const dir = path.join(process.env.ProgramFiles || 'C:\\Program Files', 'HomePortal');
  const exe = path.join(dir, `DesktopHelper-${sha.slice(0, 16)}.exe`);
  // Files created by an elevated process can still be owned by / grant
  // CREATOR OWNER full control to the user SID, which the NON-elevated token
  // shares. So force owner = Administrators and a fixed DACL (SYSTEM +
  // Administrators full, Users read/execute) on the folder and its files.
  const lock = () => {
    const icacls = path.join(SYS32, 'icacls.exe');
    const o = { windowsHide: true, timeout: 15000, stdio: 'ignore' };
    execFileSync(icacls, [dir, '/setowner', '*S-1-5-32-544', '/T', '/C', '/Q'], o);
    execFileSync(icacls, [dir, '/inheritance:r', '/grant:r', '*S-1-5-18:(OI)(CI)F', '*S-1-5-32-544:(OI)(CI)F',
      '*S-1-5-32-545:(OI)(CI)RX', '/C', '/Q'], o);
    if (fs.readdirSync(dir).length) execFileSync(icacls, [path.join(dir, '*'), '/reset', '/T', '/C', '/Q'], o); // files: inherit only
  };
  try {
    fs.mkdirSync(dir, { recursive: true });
    lock();
    let have = null;
    try { have = sha256(fs.readFileSync(exe)); } catch (_) { /* not there yet */ }
    if (have !== sha) { fs.writeFileSync(exe, bytes); lock(); }
    if (sha256(fs.readFileSync(exe)) !== sha) throw new Error('protected copy does not match');
    for (const f of fs.readdirSync(dir)) {
      if (/^DesktopHelper-[0-9a-f]{16}\.exe$/.test(f) && path.join(dir, f) !== exe) {
        try { fs.unlinkSync(path.join(dir, f)); } catch (_) { /* in use: next start */ }
      }
    }
  } catch (err) {
    log('WARNING: cannot write protected helper copy:', err && err.message);
    return { ok: false, reason: 'copy_failed' };
  }
  return { ok: true, sha, exe };
}

/** Re-check the pin right before a spawn. -> null (ok) or a reason code. */
function verifyDesktopPin(pin) {
  if (!pin.ok) return pin.reason;
  try { if (sha256(fs.readFileSync(DESKTOP_EXE)) !== pin.sha) return 'helper_changed'; } catch (_) { return 'helper_changed'; }
  if (pin.exe !== DESKTOP_EXE) {
    try { if (sha256(fs.readFileSync(pin.exe)) !== pin.sha) return 'helper_tampered'; } catch (_) { return 'helper_tampered'; }
  }
  return null;
}

function main() {
  const http = require('http');
  const { WebSocketServer } = require('ws');

  const secret = ensureSecret();
  const elevated = isProcessElevated();
  const allowedHosts = new Set([`127.0.0.1:${BROKER_PORT}`, `localhost:${BROKER_PORT}`]);
  let livePtys = 0;
  const desktopPin = pinDesktopHelper(elevated);
  const liveHelpers = new Set();
  if (desktopPin.ok) log('desktop helper pinned sha256', desktopPin.sha, 'exe', desktopPin.exe);
  else log('desktop helper unavailable:', desktopPin.reason);

  function authorized(req) {
    if (req.headers.origin !== undefined) return 'origin';
    if (!allowedHosts.has(String(req.headers.host || '').toLowerCase())) return 'host';
    const ra = req.socket.remoteAddress || '';
    if (ra !== '127.0.0.1' && ra !== '::1' && ra !== '::ffff:127.0.0.1') return 'remote';
    const auth = String(req.headers.authorization || '');
    const m = auth.match(/^Bearer ([0-9a-f]{64})$/);
    if (!m || !safeEqual(m[1], secret)) return 'auth';
    return null;
  }

  const server = http.createServer((req, res) => {
    const bad = authorized(req);
    if (bad) {
      log('rejected http', req.method, req.url, bad, req.socket.remoteAddress);
      res.writeHead(403, { 'content-type': 'text/plain' }).end('Forbidden');
      return;
    }
    if (req.method === 'GET' && req.url === '/health') {
      res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      const dreason = verifyDesktopPin(desktopPin);
      res.end(JSON.stringify({
        ok: true, elevated, pid: process.pid, live: livePtys, shells: listShells(),
        desktop: { available: !dreason, reason: dreason, live: liveHelpers.size, max: MAX_DESKTOP, sha: desktopPin.ok ? desktopPin.sha.slice(0, 16) : null },
      }));
      return;
    }
    res.writeHead(404).end();
  });

  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_MSG_BYTES });
  const dwss = new WebSocketServer({ noServer: true, maxPayload: MAX_DESKTOP_MSG, perMessageDeflate: false });

  server.on('upgrade', (req, socket, head) => {
    const bad = authorized(req);
    if (bad || (req.url !== '/pty' && req.url !== '/desktop')) {
      log('rejected upgrade', req.url, bad || 'path', req.socket.remoteAddress);
      try { socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n'); } catch (_) { /* ignore */ }
      socket.destroy();
      return;
    }
    if (req.url === '/desktop') dwss.handleUpgrade(req, socket, head, (ws) => onDesktopConnection(ws));
    else wss.handleUpgrade(req, socket, head, (ws) => onConnection(ws));
  });

  function onDesktopConnection(ws) {
    let proc = null;
    let done = false;
    const send = (obj) => { if (ws.readyState === 1) ws.send(JSON.stringify(obj)); };
    const finish = () => {
      if (done) return;
      done = true;
      if (!proc) return;
      const p = proc;
      try { p.stdin.end(); } catch (_) { /* ignore */ }
      setTimeout(() => { try { p.kill(); } catch (_) { /* ignore */ } }, 1500).unref();
    };
    const spawnTimer = setTimeout(() => { if (!proc) ws.close(4008, 'timeout'); }, 10_000);

    ws.on('message', (raw, isBinary) => {
      if (isBinary) return ws.close(4009, 'bad message');
      if (proc) {
        // One stdin line per frame; only the helper's own command words.
        if (done) return;
        const line = raw.toString('utf8');
        if (/[\r\n\0]/.test(line) || !DESKTOP_CMDS.has(line.split(' ', 1)[0])) return;
        if (proc.stdin && !proc.stdin.destroyed) { try { proc.stdin.write(line + '\n'); } catch (_) { /* ignore */ } }
        return;
      }
      if (done || raw.length > MAX_MSG_BYTES) return ws.close(4009, 'bad message');
      let msg;
      try { msg = JSON.parse(raw.toString('utf8')); } catch (_) { return ws.close(4009, 'bad json'); }
      if (!msg || typeof msg !== 'object' || msg.t !== 'spawn') return ws.close(4009, 'bad message');
      const fail = (code) => { send({ t: 'error', code }); ws.close(4011, code); };
      const reason = verifyDesktopPin(desktopPin);
      if (reason) { log('desktop refused:', reason); return fail(reason); }
      if (liveHelpers.size >= MAX_DESKTOP) return fail('limit');
      const int = (v, lo, hi) => (Number.isInteger(v) && v >= lo && v <= hi ? v : null);
      const user = (typeof msg.user === 'string' ? msg.user : '').replace(/[^\w.@ -]/g, '').slice(0, 40) || 'remote';
      const slot = int(msg.slot, 0, MAX_DESKTOP - 1);
      const cfg = msg.cfg && typeof msg.cfg === 'object' ? msg.cfg : {};
      const q = int(cfg.q, 10, 95);
      const fps = int(cfg.fps, 1, 30);
      const scale = int(cfg.scale, 10, 100);
      if (slot === null || typeof msg.viewonly !== 'boolean' || q === null || fps === null || scale === null) return fail('bad_args');
      const env = { ...process.env };
      for (const k of Object.keys(env)) { if (/^BROKER_|^TERMINAL_BROKER_/i.test(k)) delete env[k]; }
      try {
        proc = require('child_process').spawn(desktopPin.exe,
          ['--user', user, '--slot', String(slot), '--viewonly', msg.viewonly ? '1' : '0', '--cfg', `${q},${fps},${scale}`],
          { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], cwd: path.dirname(desktopPin.exe), env });
      } catch (err) {
        log('desktop spawn failed:', err && err.message);
        return fail('spawn_failed');
      }
      clearTimeout(spawnTimer);
      const p = proc;
      liveHelpers.add(p);
      log('desktop helper pid', p.pid, 'for', user, 'slot', slot, 'viewonly', msg.viewonly, 'elevated', elevated);
      p.stdin.on('error', () => { /* EPIPE on exit */ });
      p.stdout.on('data', (chunk) => { if (ws.readyState === 1) ws.send(chunk, { binary: true }); });
      p.stderr.on('data', (d) => send({ t: 'err', d: String(d).slice(0, 500) }));
      p.on('error', (err) => { liveHelpers.delete(p); log('desktop helper error:', err && err.message); });
      p.on('exit', (code) => {
        liveHelpers.delete(p);
        log('desktop helper exited pid', p.pid, 'code', code);
        send({ t: 'exit', code });
        try { ws.close(1000, 'exit'); } catch (_) { /* ignore */ }
      });
      send({ t: 'spawned', pid: p.pid, elevated, sha: desktopPin.sha.slice(0, 16) });
    });
    ws.on('close', () => { clearTimeout(spawnTimer); finish(); });
    ws.on('error', () => { clearTimeout(spawnTimer); finish(); });
  }

  // Never leave an elevated helper (and its on-screen indicator) behind.
  process.on('exit', () => { for (const p of liveHelpers) { try { p.kill(); } catch (_) { /* ignore */ } } });
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGBREAK']) process.on(sig, () => process.exit(0));

  function onConnection(ws) {
    let proc = null;
    let killed = false;
    const send = (obj) => { if (ws.readyState === 1) ws.send(JSON.stringify(obj)); };
    const kill = () => {
      if (proc && !killed) {
        killed = true;
        livePtys = Math.max(0, livePtys - 1);
        try { proc.kill(); } catch (_) { /* ignore */ }
      }
    };
    // Must spawn within 10 s of connecting.
    const spawnTimer = setTimeout(() => { if (!proc) ws.close(4008, 'timeout'); }, 10_000);

    ws.on('message', (raw, isBinary) => {
      if (isBinary || raw.length > MAX_MSG_BYTES) return ws.close(4009, 'bad message');
      let msg;
      try { msg = JSON.parse(raw.toString('utf8')); } catch (_) { return ws.close(4009, 'bad json'); }
      if (!msg || typeof msg !== 'object' || typeof msg.t !== 'string') return ws.close(4009, 'bad message');

      if (msg.t === 'spawn') {
        if (proc) return;
        if (livePtys >= MAX_PTYS) { send({ t: 'error', code: 'limit', message: 'too many elevated shells' }); return ws.close(4010, 'limit'); }
        const user = typeof msg.user === 'string' ? msg.user.slice(0, 64).replace(/[^\w.@-]/g, '_') : '?';
        try {
          proc = spawnShellPty(msg.shell, msg.cols, msg.rows);
        } catch (err) {
          send({ t: 'error', code: 'spawn_failed', message: String(err && err.message).slice(0, 200) });
          return ws.close(4011, 'spawn failed');
        }
        clearTimeout(spawnTimer);
        livePtys += 1;
        log('spawned', msg.shell, 'pid', proc.pid, 'for', user, 'elevated', elevated);
        proc.onData((d) => send({ t: 'o', d }));
        proc.onExit(({ exitCode }) => {
          if (!killed) { killed = true; livePtys = Math.max(0, livePtys - 1); }
          log('exited pid', proc.pid, 'code', exitCode);
          send({ t: 'exit', code: exitCode });
          try { ws.close(1000, 'exit'); } catch (_) { /* ignore */ }
        });
        send({ t: 'spawned', pid: proc.pid, elevated });
        return;
      }
      if (!proc || killed) return;
      if (msg.t === 'i' && typeof msg.d === 'string') {
        try { proc.write(msg.d); } catch (_) { /* ignore */ }
      } else if (msg.t === 'r') {
        try { proc.resize(clampDim(msg.c, 120, 500), clampDim(msg.r, 30, 300)); } catch (_) { /* ignore */ }
      } else if (msg.t === 'kill') {
        kill();
        try { ws.close(1000, 'killed'); } catch (_) { /* ignore */ }
      }
    });
    ws.on('close', () => { clearTimeout(spawnTimer); kill(); });
    ws.on('error', () => { clearTimeout(spawnTimer); kill(); });
  }

  server.on('error', (err) => {
    log('server error:', err && err.message);
    process.exit(1); // scheduled task restarts us
  });
  server.listen(BROKER_PORT, BROKER_HOST, () => {
    log(`elevated broker listening on ${BROKER_HOST}:${BROKER_PORT} (elevated=${elevated}, pid=${process.pid})`);
    if (!elevated) log('WARNING: broker is NOT elevated; the portal will refuse to use it.');
  });
}

module.exports = {
  BROKER_HOST,
  BROKER_PORT,
  SECRET_FILE,
  MAX_MSG_BYTES,
  SHELL_DEFS,
  resolveShell,
  listShells,
  spawnShellPty,
  readSecret,
  isProcessElevated,
};

if (require.main === module) main();
