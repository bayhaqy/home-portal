'use strict';

require('./server/load-env');
const http = require('http');
const next = require('next');
const common = require('./server/common');
const path = require('path');
const { acquire } = require('./server/single-instance');

// Single-instance lock (data/home.pid): a second `node server.js` exits cleanly.
const lock = acquire(path.join(__dirname, 'data', 'home.pid'));
if (!lock.ok) {
  console.log(`[home] another instance is already running (pid ${lock.pid}); exiting.`);
  process.exit(0);
}
process.on('exit', () => lock.release());
for (const sig of ['SIGINT', 'SIGTERM', 'SIGBREAK']) {
  process.on(sig, () => { lock.release(); process.exit(0); });
}

const PORT = Number(process.env.HOME_PORT) || 3101;
// Loopback by default. Set HOME_HOST=0.0.0.0 only behind a reverse proxy / firewall you control.
const HOST = process.env.HOME_HOST || '127.0.0.1';

const app = next({ dev: false, hostname: HOST, port: PORT });
const handle = app.getRequestHandler();

// WebSocket routes. Each module exports handleUpgrade(req, socket, head, ctx).
// Modules are loaded lazily-but-safely so a broken optional module (e.g. the
// desktop helper failing to compile) never takes the whole portal down.
const WS_ROUTES = {
  '/ws/terminal': './server/terminal',
  '/ws/desktop': './server/desktop',
  '/ws/hermes-browser': './server/hermes-browser',
  '/ws/camera-talk': './server/camera-talk', // intercom: browser mic -> laptop speakers (admin + MFA, one talker)
};

function loadModule(p) {
  try {
    return require(p);
  } catch (err) {
    console.error(`[ws] failed to load ${p}:`, err && err.message);
    return null;
  }
}

// Host header allowlist (blocks DNS-rebinding against the loopback listener and
// requests for hostnames this app does not serve). cloudflared forwards the
// public hostname unchanged.
// HOME_PUBLIC_ORIGIN = comma-separated public origin(s), e.g. https://home.example.com (see .env.example).
const PUBLIC_HOSTS = common.publicOrigins().map((o) => new URL(o).host.toLowerCase());
const ALLOWED_HOSTS = new Set([...PUBLIC_HOSTS, `127.0.0.1:${PORT}`, `localhost:${PORT}`, `${HOST}:${PORT}`]);

function hostAllowed(req) {
  return ALLOWED_HOSTS.has(String(req.headers.host || '').toLowerCase());
}

// Request body caps (DoS: route handlers buffer whole JSON bodies in memory).
// Hermes chat carries up to ~7 MB of base64 images; everything else is small.
const BODY_MAX_DEFAULT = 2 * 1024 * 1024;
const BODY_MAX_HERMES_CHAT = 16 * 1024 * 1024;
const HERMES_CHAT_RE = /^\/api\/hermes\/(sessions\/[^/]+\/chat|runs)$/;

function bodyLimitFor(rawUrl) {
  let p = '/';
  try { p = new URL(rawUrl || '/', 'http://localhost').pathname; } catch (_) { /* default */ }
  return HERMES_CHAT_RE.test(p) ? BODY_MAX_HERMES_CHAT : BODY_MAX_DEFAULT;
}

const PROXY_HEADERS = ['cf-connecting-ip', 'x-forwarded-for', 'x-forwarded-proto', 'x-forwarded-host', 'x-real-ip', 'cf-visitor', 'cf-access-jwt-assertion'];

/** Proxy headers are only meaningful from cloudflared on loopback; drop them otherwise. */
function stripUntrustedProxyHeaders(req) {
  if (common.isLoopback(req.socket && req.socket.remoteAddress)) return;
  for (const h of PROXY_HEADERS) delete req.headers[h];
}

function plain(res, code, text) {
  try {
    res.writeHead(code, { 'content-type': 'text/plain; charset=utf-8', connection: 'close' });
    res.end(text);
  } catch (_) { /* ignore */ }
}

common.openDb();
common.closeOrphanSessions();
common.pruneOld();
setInterval(() => common.pruneOld(), 60 * 60 * 1000).unref();

const HERMES_ON = process.env.HERMES_ENABLED === '1';

// Hermes run manager: tailers keep agent runs alive independent of any browser tab and resume
// unfinished runs after a restart (docs/en/HERMES-RUNS.md). A failure here must not take the portal down.
if (HERMES_ON) try {
  require('./server/hermes-runs').boot();
} catch (err) {
  console.error('[hermes-runs] failed to start:', err && err.message);
}

// Hermes Workspace: proactive Main-chat agent, goals/ideas, marker protocol (server/hermes-workspace.js).
if (HERMES_ON) try {
  require('./server/hermes-workspace').boot();
} catch (err) {
  console.error('[hermes-workspace] failed to start:', err && err.message);
}

// Orphan Hermes-Chromium reaper: hourly, report-only unless HOME_REAPER_KILL=1.
try {
  require('./server/proc-reaper').createReaper({ audit: (e) => common.audit(e) }).start();
} catch (err) {
  console.error('[proc-reaper] failed to start:', err && err.message);
}

// Camera (server/camera.js): no process or webcam use until someone watches or Armed is on.
try {
  require('./server/camera').boot();
} catch (err) {
  console.error('[camera] failed to start:', err && err.message);
}

// Power sampler (server/power-monitor.js): electricity estimate/measurement of this PC, /power page.
try {
  require('./server/power-monitor').boot();
} catch (err) {
  console.error('[power] failed to start:', err && err.message);
}

app.prepare().then(() => {
  const server = http.createServer((req, res) => {
    stripUntrustedProxyHeaders(req);
    if (!hostAllowed(req)) return plain(res, 421, 'Misdirected Request');
    const len = Number(req.headers['content-length']);
    if (Number.isFinite(len) && len > bodyLimitFor(req.url)) {
      try { common.logWebRequest(req, res); } catch (_) { /* ignore */ }
      return plain(res, 413, 'Payload Too Large');
    }
    try { common.logWebRequest(req, res); } catch (_) { /* logging must never break a request */ }
    handle(req, res);
  });
  // Slow-loris / idle-socket limits (Node defaults are generous).
  server.headersTimeout = 30 * 1000;
  server.requestTimeout = 5 * 60 * 1000; // long enough for big uploads; SSE streams are responses, not requests
  server.maxHeadersCount = 200;

  const modules = {};
  for (const [route, modPath] of Object.entries(WS_ROUTES)) {
    modules[route] = loadModule(modPath);
  }

  server.on('upgrade', (req, socket, head) => {
    let pathname = '/';
    try {
      pathname = new URL(req.url || '/', 'http://localhost').pathname;
    } catch (_) {
      socket.destroy();
      return;
    }
    const mod = modules[pathname];
    if (!mod) {
      // Let Next.js handle its own upgrades (none in production) — otherwise drop.
      socket.destroy();
      return;
    }
    stripUntrustedProxyHeaders(req);
    if (!hostAllowed(req)) return common.rejectUpgrade(socket, 421, 'Misdirected Request');
    const ip = common.clientIp(req);
    const userAgent = req.headers['user-agent'] ? String(req.headers['user-agent']).slice(0, 400) : null;
    if (!common.originAllowed(req)) {
      common.audit({ action: 'security.ws.bad_origin', detail: `${pathname} origin=${String(req.headers.origin || '-').slice(0, 200)}`, ip, category: 'security', severity: 'warning', userAgent });
      return common.rejectUpgrade(socket, 403, 'Forbidden');
    }
    // Session + disabled + mandatory MFA. Each module then checks its role and
    // re-validates all of this periodically on the open socket.
    const { user, reason } = common.resolveSessionUser(req);
    if (!user) {
      if (reason === 'mfa_required') {
        common.audit({ action: 'security.ws.mfa_required', detail: pathname, ip, category: 'security', severity: 'warning', userAgent });
        return common.rejectUpgrade(socket, 403, 'Forbidden');
      }
      common.audit({ action: 'security.ws.unauthenticated', detail: pathname, ip, category: 'security', severity: 'warning', userAgent });
      return common.rejectUpgrade(socket, 401, 'Unauthorized');
    }
    if (!common.upgradeAllowed(user.id)) {
      common.audit({ userId: user.id, username: user.username, action: 'security.ws.rate_limited', detail: pathname, ip, category: 'security', severity: 'warning', userAgent });
      return common.rejectUpgrade(socket, 429, 'Too Many Requests');
    }
    try {
      mod.handleUpgrade(req, socket, head, { user, ip, userAgent, url: new URL(req.url, 'http://localhost') });
    } catch (err) {
      console.error(`[ws] ${pathname} handler error:`, err);
      socket.destroy();
    }
  });

  server.listen(PORT, HOST, () => {
    console.log(`Home Portal ready on http://${HOST}:${PORT}`);
  });
});
