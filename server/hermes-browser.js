'use strict';
/*
 * Hermes live-browser WebSocket module (/ws/hermes-browser).
 *
 * server.js has ALREADY validated Origin + session cookie before calling
 * handleUpgrade(req, socket, head, ctx). This module additionally requires
 * role 'admin'.
 *
 * What it does: finds the Chromium that Hermes Agent drives (Hermes launches it
 * with --remote-debugging-port=0 and Chromium writes the chosen port to
 * <user-data-dir>/DevToolsActivePort), connects to it SERVER-SIDE over
 * 127.0.0.1 only, streams the selected tab with CDP Page.startScreencast and,
 * while this viewer holds the control lease, forwards mouse/keyboard input
 * with Input.dispatch*. The CDP port is never exposed to the browser.
 *
 * Where Hermes keeps its browser (read-only discovery, nothing is written):
 *   %LOCALAPPDATA%\hermes\browser-profile\<browser>\DevToolsActivePort   (real-profile mode)
 *   %LOCALAPPDATA%\hermes\cache\browser\chromium-records\*.json -> user_data_dir (throwaway mode)
 * HERMES_HOME overrides the hermes root; HERMES_BROWSER_CDP_DIRS (';'-separated
 * user-data dirs) is a test-harness override.
 * Fallback: loopback ports 9222/9223/9229 (/json/version must report a
 * Chromium /devtools/browser/ endpoint on that same port), overridable with
 * HERMES_BROWSER_CDP_PORTS.
 *
 * Client -> server (JSON text, max 64 KB):
 *   {t:'watch', on:bool, w:int, h:int, vp?:{w,h,mobile,dsf?}|null}
 *                                            start/stop the screencast (w/h = max frame size, <=2560);
 *                                            vp = emulated viewport (Emulation.setDeviceMetricsOverride),
 *                                            applied only while watching and cleared when it stops;
 *                                            one viewer at a time may emulate a tab (others stay native)
 *   {t:'tab', id:string|null}                pin a tab (null = follow the most recent tab)
 *   {t:'take'} / {t:'release'}               acquire / hand back the control lease
 *   {t:'mouse', e:'down'|'up'|'move', x, y, b:'left'|'right'|'middle'|'none', c:int, m:int}
 *   {t:'wheel', x, y, dx, dy, m:int}
 *   {t:'key', e:'down'|'up', key, code, text?, kc:int, m:int}
 *   {t:'text', s:string}                     insert text (mobile keyboard / paste)
 *   {t:'nav', a:'back'|'forward'|'reload'|'goto', url?}
 *   {t:'newtab'}                             open a blank tab (lease holder only; navigate it afterwards via nav)
 *   {t:'closetab', id}                       close a listed tab, never the last one (lease holder only)
 *   {t:'ping'}
 * Server -> client:
 *   {t:'hello', username}
 *   {t:'status', available:bool, reason?, source?:'profile'|'port:<n>', product?}
 *   {t:'tabs', tabs:[{id,title,url}], active:id|null, follow:bool}
 *   {t:'page', url, title}
 *   {t:'view', emulated:bool, busy:bool, win:null|{w,h,dpr,sw,sh}}
 *                                            what the screencast really shows: busy = another viewer already
 *                                            emulates this tab (we stay native); win = the real laptop window
 *                                            viewport (css px), device pixel ratio and screen size
 *   {t:'newtab', id}                        the tab this viewer just opened (now pinned)
 *   {t:'control', holder:null|{username, you:bool, since}}
 *   {t:'error', message}
 *   {t:'pong'}
 *   binary frame: [0x01][uint16 BE metaLen][meta JSON utf8][JPEG bytes]
 *     meta = {w:deviceWidth, h:deviceHeight, top:offsetTop, s:pageScaleFactor}
 *     (verified live: deviceWidth/Height = visual-viewport css px = the Input.dispatchMouseEvent coordinate
 *      space, native or emulated, fractional allowed; the JPEG is scaled to fit maxWidth x maxHeight)
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const { WebSocketServer, WebSocket } = require('ws');
const common = require('./common');
const { validTargetId, parseViewport, parseFrameCap, parseHttpUrl, auditHost } = require('./hermes-browser-util');

const MAX_MSG = 64 * 1024;
const POLL_MS = 1500;
const POLL_MAX_MS = 30 * 1000;

/** Poll delay: POLL_MS while a browser is found; doubles per consecutive miss up to POLL_MAX_MS. */
function pollDelay(misses) {
  const n = Math.max(0, Math.min(Number(misses) || 0, 10));
  return Math.min(POLL_MAX_MS, POLL_MS * 2 ** n);
}
const RECHECK_MS = 60 * 1000;
const LEASE_IDLE_MS = 10 * 60 * 1000;
const MAX_PER_USER = 4;
const WS_BACKLOG_MAX = 1536 * 1024;
const INPUT_RATE_MAX = 240; // input messages per second per client
const CDP_TIMEOUT_MS = 8000;

const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_MSG, perMessageDeflate: false });

/** @type {Map<string, Client>} */
const clients = new Map();
/** userId -> WebSocket handshakes in progress (per-user cap). */
const pendingUpgrades = new Map();
/** Emulation is page-wide (last override wins), so only one viewer may emulate a tab at a time. targetId -> clientId. */
const emuOwner = new Map();
/** Control lease: exactly one viewer may drive the browser. */
let lease = null; // { clientId, userId, username, since, lastInput }

// ---------------------------------------------------------------------------
// Discovery
// ---------------------------------------------------------------------------
function hermesHome() {
  if (process.env.HERMES_HOME) return process.env.HERMES_HOME;
  const local = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  return path.join(local, 'hermes');
}

function candidateDirs() {
  if (process.env.HERMES_BROWSER_CDP_DIRS) {
    return process.env.HERMES_BROWSER_CDP_DIRS.split(';').map((s) => s.trim()).filter(Boolean);
  }
  const home = hermesHome();
  const dirs = [];
  const profRoot = path.join(home, 'browser-profile');
  try {
    for (const ent of fs.readdirSync(profRoot, { withFileTypes: true })) {
      if (ent.isDirectory()) dirs.push(path.join(profRoot, ent.name));
    }
  } catch (_) { /* none */ }
  const recDir = path.join(home, 'cache', 'browser', 'chromium-records');
  try {
    for (const f of fs.readdirSync(recDir)) {
      if (!f.endsWith('.json')) continue;
      try {
        const rec = JSON.parse(fs.readFileSync(path.join(recDir, f), 'utf8'));
        if (rec && typeof rec.user_data_dir === 'string') dirs.push(rec.user_data_dir);
      } catch (_) { /* skip */ }
    }
  } catch (_) { /* none */ }
  return dirs;
}

/** Well-known CDP ports probed when no DevToolsActivePort file is live.
 *  HERMES_BROWSER_CDP_PORTS (comma/semicolon-separated) overrides. Loopback only. */
function probePorts() {
  const raw = process.env.HERMES_BROWSER_CDP_PORTS;
  const list = raw ? raw.split(/[;,\s]+/) : ['9222', '9223', '9229'];
  const out = [];
  for (const s of list) {
    const n = Number(s);
    if (Number.isInteger(n) && n > 0 && n < 65536 && !out.includes(n)) out.push(n);
    if (out.length >= 8) break;
  }
  return out;
}

function httpJson(port, pth, timeoutMs = 1500) {
  return new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port, path: pth, timeout: timeoutMs }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { body += c; if (body.length > 2 * 1024 * 1024) req.destroy(); });
      res.on('end', () => {
        try { resolve(JSON.parse(body)); } catch (_) { resolve(null); }
      });
    });
    req.on('timeout', () => req.destroy());
    req.on('error', () => resolve(null));
  });
}

let discoveryCache = { at: 0, value: null };
let discoveryInflight = null;

/** Returns {port, browserPath, dir} of a live Hermes Chromium, or null. Cached ~1s. */
async function discover() {
  if (Date.now() - discoveryCache.at < 1000) return discoveryCache.value;
  if (discoveryInflight) return discoveryInflight;
  discoveryInflight = (async () => {
    const found = [];
    for (const dir of candidateDirs()) {
      const file = path.join(dir, 'DevToolsActivePort');
      let st;
      let lines;
      try {
        st = fs.statSync(file);
        lines = fs.readFileSync(file, 'utf8').split(/\r?\n/);
      } catch (_) { continue; }
      const port = Number((lines[0] || '').trim());
      const browserPath = (lines[1] || '').trim();
      if (!Number.isInteger(port) || port < 1 || port > 65535) continue;
      if (!browserPath.startsWith('/devtools/browser/')) continue;
      found.push({ port, browserPath, dir, mtime: st.mtimeMs });
    }
    found.sort((a, b) => b.mtime - a.mtime);
    for (const f of found) {
      // The file outlives a crashed Chromium and the port may be recycled:
      // the live browser must report the same browser id.
      const ver = await httpJson(f.port, '/json/version', 1200);
      const wsUrl = ver && typeof ver.webSocketDebuggerUrl === 'string' ? ver.webSocketDebuggerUrl : '';
      if (wsUrl.endsWith(f.browserPath)) {
        return { port: f.port, browserPath: f.browserPath, dir: f.dir, product: String(ver.Browser || ''), via: 'profile' };
      }
    }
    // Fallback: a Chromium started with a fixed --remote-debugging-port (e.g.
    // Hermes' "connect to existing Chrome" mode or a manual debug launch).
    for (const port of probePorts()) {
      if (found.some((f) => f.port === port)) continue;
      const ver = await httpJson(port, '/json/version', 800);
      const wsUrl = ver && typeof ver.webSocketDebuggerUrl === 'string' ? ver.webSocketDebuggerUrl : '';
      // Must be a real browser endpoint on loopback (excludes the Node.js
      // inspector, which also answers /json/version on 9229).
      const m = /^ws:\/\/(?:127\.0\.0\.1|localhost|\[::1\]):(\d+)(\/devtools\/browser\/[A-Za-z0-9-]{8,80})$/.exec(wsUrl);
      if (!m || Number(m[1]) !== port) continue;
      const product = String((ver && ver.Browser) || '');
      if (!/chrom|edg|brave|opera|vivaldi|headless/i.test(product)) continue;
      return { port, browserPath: m[2], dir: null, product, via: `port:${port}` };
    }
    return null;
  })();
  try {
    const v = await discoveryInflight;
    discoveryCache = { at: Date.now(), value: v };
    return v;
  } finally {
    discoveryInflight = null;
  }
}

/** Loopback-only request with a method (Chromium needs PUT for /json/new). Resolves {status, body} or null. */
function httpRequest(port, pth, method, timeoutMs = 3000) {
  return new Promise((resolve) => {
    const req = http.request({ host: '127.0.0.1', port, path: pth, method, timeout: timeoutMs }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { if (body.length < 64 * 1024) body += c; });
      res.on('end', () => resolve({ status: res.statusCode || 0, body }));
    });
    req.on('timeout', () => req.destroy());
    req.on('error', () => resolve(null));
    req.end();
  });
}

async function listTabs(port) {
  const list = await httpJson(port, '/json/list', 1500);
  if (!Array.isArray(list)) return null;
  return list
    .filter((t) => t && t.type === 'page' && validTargetId(t.id))
    .filter((t) => !String(t.url || '').startsWith('devtools://'))
    // Browser UI surfaces (omnibox popup etc.) are page targets but not tabs.
    .filter((t) => !String(t.url || '').startsWith('chrome://') || !/\.top-chrome\//.test(String(t.url)))
    .map((t) => ({ id: t.id, title: String(t.title || '').slice(0, 300), url: String(t.url || '').slice(0, 2000) }));
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
function send(ws, obj) {
  if (ws && ws.readyState === WebSocket.OPEN) {
    try { ws.send(JSON.stringify(obj)); } catch (_) { /* ignore */ }
  }
}

function num(v, min, max, def = 0) {
  const n = Number(v);
  if (!Number.isFinite(n)) return def;
  return Math.min(max, Math.max(min, n));
}

function int(v, min, max, def = 0) {
  return Math.round(num(v, min, max, def));
}

function str(v, max) {
  return typeof v === 'string' ? v.slice(0, max) : '';
}

function controlPayload(client) {
  if (!lease) return { t: 'control', holder: null };
  return {
    t: 'control',
    holder: { username: lease.username, you: lease.clientId === client.id, since: new Date(lease.since).toISOString() },
  };
}

function broadcastControl() {
  for (const c of clients.values()) send(c.ws, controlPayload(c));
}

function auditFor(client, action, detail, severity = 'info') {
  common.audit({
    userId: client.user.id,
    username: client.user.username,
    action,
    detail,
    ip: client.ip,
    category: 'hermes',
    severity,
    userAgent: client.userAgent,
    sessionRef: client.id,
  });
}

function releaseLease(reason) {
  if (!lease) return;
  const holder = clients.get(lease.clientId);
  const secs = Math.round((Date.now() - lease.since) / 1000);
  if (holder) {
    auditFor(holder, 'hermes.browser.release', `reason=${reason} duration=${secs}s`);
  } else {
    common.audit({
      userId: lease.userId, username: lease.username, action: 'hermes.browser.release',
      detail: `reason=${reason} duration=${secs}s`, category: 'hermes', sessionRef: lease.clientId,
    });
  }
  lease = null;
  broadcastControl();
}

setInterval(() => {
  if (lease && Date.now() - lease.lastInput > LEASE_IDLE_MS) releaseLease('idle');
}, 30 * 1000).unref();

// ---------------------------------------------------------------------------
// Blank-tab sweeper: agents and "connect to Chrome" sessions leave empty New Tab pages behind. Every 2 minutes
// close blank tabs that have stayed blank for 2+ sweeps (so a tab an agent just opened and is about to navigate
// is never touched), but never while a person holds the control lease and never the last remaining tab.
// ---------------------------------------------------------------------------
const BLANK_URL = /^(?:chrome:\/\/newtab\/?|chrome:\/\/new-tab-page\/?|edge:\/\/newtab\/?|about:blank)$/i;
const blankSeen = new Map(); // tab id -> consecutive sweeps seen blank

/** Pure: which tab ids to close given the current tab list and the previous blankSeen counters (mutates seen). */
function pickBlankTabsToClose(tabs, seen, minSweeps = 2) {
  const blanks = tabs.filter((t) => BLANK_URL.test(t.url));
  const alive = new Set(blanks.map((t) => t.id));
  for (const id of [...seen.keys()]) if (!alive.has(id)) seen.delete(id);
  for (const t of blanks) seen.set(t.id, (seen.get(t.id) || 0) + 1);
  const stale = blanks.filter((t) => (seen.get(t.id) || 0) >= minSweeps);
  const keepOne = blanks.length === tabs.length; // only blank tabs left: keep one so the window stays open
  const victims = keepOne ? stale.slice(0, Math.max(0, tabs.length - 1)) : stale;
  return victims.map((t) => t.id);
}

async function sweepBlankTabs() {
  if (lease) return;
  const d = await discover();
  if (!d) return;
  const tabs = await listTabs(d.port);
  if (!tabs) return;
  for (const id of pickBlankTabsToClose(tabs, blankSeen)) {
    if (lease) return;
    await httpRequest(d.port, `/json/close/${id}`, 'GET', 2000);
    blankSeen.delete(id);
  }
}
setInterval(() => { sweepBlankTabs().catch(() => {}); }, 2 * 60 * 1000).unref();

// ---------------------------------------------------------------------------
// Client
// ---------------------------------------------------------------------------
class Client {
  constructor(ws, ctx) {
    this.id = crypto.randomUUID();
    this.ws = ws;
    this.user = ctx.user;
    this.ip = ctx.ip;
    this.userAgent = ctx.userAgent;
    this.watching = false;
    this.maxW = 1280;
    this.maxH = 800;
    this.follow = true;
    this.pinned = null;
    this.viewport = null; // emulated viewport requested by this viewer (null = native)
    this.emulating = false; // true while THIS client's override is active on the page
    this.available = null;
    this.port = 0;
    this.tabsSig = '';
    this.pageSig = '';
    this.cdp = null;
    this.cdpTarget = null;
    this.cdpSeq = 0;
    this.pending = new Map();
    this.screencasting = false;
    this.closed = false;
    this.inputWindow = { at: 0, n: 0 };
    this.broughtToFront = false;
    this.pollTimer = null;
    this.recheckTimer = null;
    this.polling = false;
  }

  start() {
    send(this.ws, { t: 'hello', username: this.user.username });
    send(this.ws, controlPayload(this));
    this.poll();
    this.misses = 0;
    const loop = async () => {
      await this.poll();
      if (this.closed) return;
      this.pollTimer = setTimeout(loop, pollDelay(this.misses));
    };
    this.pollTimer = setTimeout(loop, pollDelay(0));
    this.recheckTimer = setInterval(() => {
      // Session + disabled + MFA + role admin, re-read from the DB.
      let u;
      try { u = common.sessionUser(this.user.sessionToken); } catch (_) { return; /* transient DB trouble */ }
      if (!u || u.id !== this.user.id || u.role !== 'admin') {
        send(this.ws, { t: 'error', message: 'Sesi login berakhir.' });
        this.close('session_expired'); // drop the control lease right away
        try { this.ws.close(4001, 'session_expired'); } catch (_) { /* ignore */ }
      }
    }, RECHECK_MS);
  }

  async poll() {
    if (this.closed || this.polling) return;
    this.polling = true;
    try {
      const d = await discover();
      if (this.closed) return;
      this.misses = d ? 0 : (this.misses || 0) + 1;
      if (!d) {
        if (this.available !== false) {
          this.available = false;
          send(this.ws, { t: 'status', available: false, reason: 'Browser Hermes belum berjalan.' });
          send(this.ws, { t: 'tabs', tabs: [], active: null, follow: this.follow });
          this.tabsSig = '';
          this.pageSig = '';
        }
        this.closeCdp();
        if (lease && lease.clientId === this.id) releaseLease('browser_gone');
        return;
      }
      if (this.port && this.port !== d.port) {
        this.closeCdp();
        this.available = null; // re-announce with the new source
      }
      this.port = d.port;
      if (this.available !== true) {
        this.available = true;
        send(this.ws, { t: 'status', available: true, source: d.via || 'profile', product: String(d.product || '').slice(0, 80) });
      }
      const tabs = await listTabs(d.port);
      if (this.closed || !tabs) return;
      let target = null;
      if (!this.follow && this.pinned) target = tabs.find((t) => t.id === this.pinned) || null;
      if (!target) {
        this.follow = true;
        this.pinned = null;
        // /json/list is ordered most-recently-activated first.
        target = tabs[0] || null;
      }
      const sig = JSON.stringify([tabs, target && target.id, this.follow]);
      if (sig !== this.tabsSig) {
        this.tabsSig = sig;
        send(this.ws, { t: 'tabs', tabs, active: target ? target.id : null, follow: this.follow });
      }
      if (target) {
        const pageSig = `${target.url}\n${target.title}`;
        if (pageSig !== this.pageSig) {
          this.pageSig = pageSig;
          send(this.ws, { t: 'page', url: target.url, title: target.title });
        }
      }
      if (this.watching && target && this.cdpTarget !== target.id) {
        this.openCdp(d.port, target.id);
      } else if (!target) {
        this.closeCdp();
      }
    } catch (_) {
      /* transient */
    } finally {
      this.polling = false;
    }
  }

  // ---- CDP ----------------------------------------------------------------
  openCdp(port, targetId) {
    this.closeCdp();
    this.cdpTarget = targetId;
    this.broughtToFront = false;
    // Built from the discovered port: always 127.0.0.1, never a URL from the page list.
    const url = `ws://127.0.0.1:${port}/devtools/page/${encodeURIComponent(targetId)}`;
    let cdp;
    try {
      cdp = new WebSocket(url, { perMessageDeflate: false, maxPayload: 64 * 1024 * 1024, handshakeTimeout: 4000 });
    } catch (_) {
      this.cdpTarget = null;
      return;
    }
    this.cdp = cdp;
    cdp.on('open', async () => {
      if (this.cdp !== cdp) return;
      try {
        await this.call('Page.enable');
        if (this.watching) await this.startScreencast();
        if (lease && lease.clientId === this.id) await this.bringToFront();
      } catch (_) { /* ignore */ }
    });
    cdp.on('message', (data) => this.onCdpMessage(cdp, data));
    const onGone = () => {
      if (this.cdp !== cdp) return;
      this.cdp = null;
      this.cdpTarget = null;
      this.screencasting = false;
      for (const p of this.pending.values()) p.reject(new Error('closed'));
      this.pending.clear();
    };
    cdp.on('close', onGone);
    cdp.on('error', onGone);
  }

  closeCdp() {
    const cdp = this.cdp;
    const tid = this.cdpTarget;
    const wasEmulating = this.emulating;
    this.cdp = null;
    this.cdpTarget = null;
    this.screencasting = false;
    this.emulating = false;
    for (const p of this.pending.values()) p.reject(new Error('closed'));
    this.pending.clear();
    if (cdp) {
      try {
        if (cdp.readyState === WebSocket.OPEN) {
          cdp.send(JSON.stringify({ id: ++this.cdpSeq, method: 'Page.stopScreencast' }));
          // Restore the page's real viewport for Hermes, only if this viewer set an override.
          if (wasEmulating) cdp.send(JSON.stringify({ id: ++this.cdpSeq, method: 'Emulation.clearDeviceMetricsOverride' }));
        }
        cdp.close();
      } catch (_) { /* ignore */ }
    }
    this.dropEmulation(tid);
  }

  /** Give up emulation ownership of a tab and let a waiting viewer take it over. */
  dropEmulation(tid) {
    if (!tid || emuOwner.get(tid) !== this.id) return;
    emuOwner.delete(tid);
    for (const c of clients.values()) {
      if (c !== this && c.watching && c.viewport && !c.emulating && c.screencasting && c.cdpTarget === tid) {
        c.startScreencast().catch(() => {});
        break;
      }
    }
  }

  call(method, params) {
    const cdp = this.cdp;
    if (!cdp || cdp.readyState !== WebSocket.OPEN) return Promise.reject(new Error('cdp not open'));
    const id = ++this.cdpSeq;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error('timeout'));
      }, CDP_TIMEOUT_MS);
      this.pending.set(id, {
        resolve: (v) => { clearTimeout(timer); resolve(v); },
        reject: (e) => { clearTimeout(timer); reject(e); },
      });
      try {
        cdp.send(JSON.stringify({ id, method, params: params || {} }));
      } catch (e) {
        this.pending.delete(id);
        clearTimeout(timer);
        reject(e);
      }
    });
  }

  onCdpMessage(cdp, data) {
    if (this.cdp !== cdp) return;
    let msg;
    try { msg = JSON.parse(data.toString()); } catch (_) { return; }
    if (typeof msg.id === 'number') {
      const p = this.pending.get(msg.id);
      if (p) {
        this.pending.delete(msg.id);
        if (msg.error) p.reject(new Error(String(msg.error.message || 'cdp error')));
        else p.resolve(msg.result || {});
      }
      return;
    }
    if (msg.method === 'Page.screencastFrame' && msg.params) {
      const { data: b64, metadata, sessionId } = msg.params;
      try {
        cdp.send(JSON.stringify({ id: ++this.cdpSeq, method: 'Page.screencastFrameAck', params: { sessionId } }));
      } catch (_) { /* ignore */ }
      if (typeof b64 === 'string') this.sendFrame(b64, metadata || {});
    } else if (msg.method === 'Page.frameNavigated' && msg.params && msg.params.frame && !msg.params.frame.parentId) {
      const url = String(msg.params.frame.url || '').slice(0, 2000);
      send(this.ws, { t: 'page', url, title: '' });
      setTimeout(() => this.poll(), 400);
    }
  }

  sendFrame(b64, metadata) {
    const ws = this.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    if (ws.bufferedAmount > WS_BACKLOG_MAX) return; // slow link: drop this frame
    const meta = Buffer.from(JSON.stringify({
      w: num(metadata.deviceWidth, 0, 100000),
      h: num(metadata.deviceHeight, 0, 100000),
      top: num(metadata.offsetTop, 0, 100000),
      s: num(metadata.pageScaleFactor, 0, 100, 1),
    }), 'utf8');
    const jpeg = Buffer.from(b64, 'base64');
    const head = Buffer.alloc(3);
    head[0] = 1;
    head.writeUInt16BE(meta.length, 1);
    try { ws.send(Buffer.concat([head, meta, jpeg]), { binary: true }); } catch (_) { /* ignore */ }
  }

  async startScreencast() {
    if (!this.cdp || this.cdp.readyState !== WebSocket.OPEN) return;
    if (this.screencasting) {
      try { await this.call('Page.stopScreencast'); } catch (_) { /* ignore */ }
    }
    this.screencasting = true;
    await this.applyViewport();
    // Tell the viewer what is really on screen (real window size, DPR, emulated or not) before frames arrive.
    const win = await this.readWindow();
    send(this.ws, { t: 'view', emulated: this.emulating, busy: !!this.viewport && !this.emulating, win });
    await this.call('Page.startScreencast', {
      format: 'jpeg', quality: 60, maxWidth: this.maxW, maxHeight: this.maxH, everyNthFrame: 1,
    });
    // Headless Chromium only emits screencast frames on change: send one now.
    try {
      let clip;
      let dw;
      let dh;
      if (this.emulating) {
        // Mobile emulation: the layout viewport differs from the visual one, but input and the
        // screencast metadata use the emulated device px (verified), so report those.
        dw = this.viewport.w;
        dh = this.viewport.h;
      } else {
        const lm = await this.call('Page.getLayoutMetrics');
        const vp = (lm && (lm.cssVisualViewport || lm.visualViewport)) || {};
        dw = vp.clientWidth;
        dh = vp.clientHeight;
        // Same size the screencast delivers, not a full-resolution screenshot.
        if (dw > 0 && dh > 0) {
          const scale = Math.min(2, this.maxW / dw, this.maxH / dh);
          if (scale > 0) clip = { x: 0, y: 0, width: dw, height: dh, scale };
        }
      }
      const shot = await this.call('Page.captureScreenshot', { format: 'jpeg', quality: 60, ...(clip ? { clip } : {}) });
      if (shot && typeof shot.data === 'string') {
        this.sendFrame(shot.data, { deviceWidth: dw, deviceHeight: dh, offsetTop: 0, pageScaleFactor: 1 });
      }
    } catch (_) { /* ignore */ }
  }

  /** Real window viewport / DPR / screen of the tab (read-only evaluate), only when nobody emulates it. */
  async readWindow() {
    if (this.emulating || emuOwner.has(this.cdpTarget)) return null;
    try {
      const r = await this.call('Runtime.evaluate', {
        expression: '[innerWidth,innerHeight,devicePixelRatio,screen.width,screen.height]',
        returnByValue: true,
      });
      const v = r && r.result && r.result.value;
      if (!Array.isArray(v) || v.length < 5) return null;
      return { w: num(v[0], 0, 100000), h: num(v[1], 0, 100000), dpr: num(v[2], 0, 16, 1), sw: num(v[3], 0, 100000), sh: num(v[4], 0, 100000) };
    } catch (_) {
      return null;
    }
  }

  async applyViewport() {
    const tid = this.cdpTarget;
    const want = this.viewport;
    try {
      if (want) {
        const owner = emuOwner.get(tid);
        const other = owner && owner !== this.id ? clients.get(owner) : null;
        if (other && other.emulating && other.cdpTarget === tid) {
          // Another viewer already emulates this tab: don't fight over the page size.
          this.emulating = false;
          return;
        }
        emuOwner.set(tid, this.id); // claim synchronously, before any await
        await this.call('Emulation.setDeviceMetricsOverride', {
          width: want.w,
          height: want.h,
          deviceScaleFactor: want.dsf || 1,
          mobile: want.mobile,
          screenWidth: want.w,
          screenHeight: want.h,
        });
        this.emulating = true;
      } else if (this.emulating) {
        await this.call('Emulation.clearDeviceMetricsOverride');
        this.emulating = false;
        this.dropEmulation(tid);
      }
    } catch (_) {
      /* emulation is best effort */
      this.emulating = false;
      if (emuOwner.get(tid) === this.id) emuOwner.delete(tid);
    }
  }

  async stopScreencast() {
    if (!this.screencasting) return;
    this.screencasting = false;
    const tid = this.cdpTarget;
    try { await this.call('Page.stopScreencast'); } catch (_) { /* ignore */ }
    if (this.emulating) {
      try { await this.call('Emulation.clearDeviceMetricsOverride'); } catch (_) { /* ignore */ }
      this.emulating = false;
      this.dropEmulation(tid);
    }
  }

  async bringToFront() {
    if (this.broughtToFront) return;
    this.broughtToFront = true;
    try { await this.call('Page.bringToFront'); } catch (_) { /* ignore */ }
  }

  // ---- client messages ------------------------------------------------------
  holdsLease() {
    return !!lease && lease.clientId === this.id;
  }

  rateOk() {
    const now = Date.now();
    if (now - this.inputWindow.at > 1000) this.inputWindow = { at: now, n: 0 };
    this.inputWindow.n += 1;
    return this.inputWindow.n <= INPUT_RATE_MAX;
  }

  async onMessage(raw, isBinary) {
    if (isBinary) return;
    let m;
    try { m = JSON.parse(raw.toString()); } catch (_) { return; }
    if (!m || typeof m !== 'object' || typeof m.t !== 'string') return;
    switch (m.t) {
      case 'ping':
        send(this.ws, { t: 'pong' });
        return;
      case 'watch': {
        const cap = parseFrameCap(m.w, m.h);
        this.maxW = cap.w;
        this.maxH = cap.h;
        const on = m.on === true;
        this.viewport = parseViewport(m.vp);
        if (on && !this.watching) {
          this.watching = true;
          if (this.cdp && this.cdp.readyState === WebSocket.OPEN) this.startScreencast().catch(() => {});
          else this.poll();
        } else if (on && this.watching) {
          if (this.screencasting) this.startScreencast().catch(() => {}); // new size
        } else if (!on && this.watching) {
          this.watching = false;
          this.stopScreencast().catch(() => {});
        }
        return;
      }
      case 'tab': {
        if (m.id === null) {
          this.follow = true;
          this.pinned = null;
        } else if (validTargetId(m.id)) {
          this.follow = false;
          this.pinned = m.id;
        }
        this.tabsSig = '';
        this.poll();
        return;
      }
      case 'take': {
        if (!this.available) {
          send(this.ws, { t: 'error', message: 'Browser Hermes belum berjalan.' });
          return;
        }
        if (lease && lease.clientId !== this.id) {
          const prev = clients.get(lease.clientId);
          if (prev) send(prev.ws, { t: 'error', message: `Kontrol diambil alih oleh ${this.user.username} dari perangkat lain.` });
          releaseLease('taken_by_other_viewer');
        }
        if (!lease) {
          lease = { clientId: this.id, userId: this.user.id, username: this.user.username, since: Date.now(), lastInput: Date.now() };
          auditFor(this, 'hermes.browser.takeover', `tab=${this.cdpTarget || '-'}`, 'warning');
          broadcastControl();
          if (this.cdp) this.bringToFront().catch(() => {});
        }
        return;
      }
      case 'release':
        if (this.holdsLease()) releaseLease('user');
        return;
      default:
        break;
    }
    // Everything below drives the browser: lease holder only.
    if (!this.holdsLease()) return;
    if (!this.rateOk()) return;
    if (m.t === 'newtab' || m.t === 'closetab') {
      lease.lastInput = Date.now();
      await this.tabAction(m);
      return;
    }
    if (!this.cdp || this.cdp.readyState !== WebSocket.OPEN) return;
    lease.lastInput = Date.now();
    const modifiers = int(m.m, 0, 15, 0);
    try {
      switch (m.t) {
        case 'mouse': {
          const type = { down: 'mousePressed', up: 'mouseReleased', move: 'mouseMoved' }[m.e];
          if (!type) return;
          const button = ['left', 'right', 'middle', 'none'].includes(m.b) ? m.b : 'none';
          const buttonsMask = { left: 1, right: 2, middle: 4, none: 0 }[button];
          await this.call('Input.dispatchMouseEvent', {
            type,
            x: num(m.x, 0, 20000),
            y: num(m.y, 0, 20000),
            button,
            buttons: type === 'mouseReleased' ? 0 : buttonsMask,
            clickCount: type === 'mouseMoved' ? 0 : int(m.c, 1, 3, 1),
            modifiers,
          });
          return;
        }
        case 'wheel':
          await this.call('Input.dispatchMouseEvent', {
            type: 'mouseWheel',
            x: num(m.x, 0, 20000),
            y: num(m.y, 0, 20000),
            deltaX: num(m.dx, -5000, 5000),
            deltaY: num(m.dy, -5000, 5000),
            modifiers,
          });
          return;
        case 'key': {
          const key = str(m.key, 32);
          const code = str(m.code, 32);
          const kc = int(m.kc, 0, 255, 0);
          if (!key) return;
          if (m.e === 'up') {
            await this.call('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: kc, modifiers });
            return;
          }
          if (m.e !== 'down') return;
          let text = str(m.text, 4);
          if (key === 'Enter') text = '\r';
          const hasText = text.length > 0 && !(modifiers & 2) && !(modifiers & 4);
          await this.call('Input.dispatchKeyEvent', {
            type: hasText ? 'keyDown' : 'rawKeyDown',
            key,
            code,
            windowsVirtualKeyCode: kc,
            nativeVirtualKeyCode: kc,
            modifiers,
            ...(hasText ? { text, unmodifiedText: text } : {}),
          });
          return;
        }
        case 'text': {
          const s = str(m.s, 4000);
          if (s) await this.call('Input.insertText', { text: s });
          return;
        }
        case 'nav': {
          if (m.a === 'reload') {
            await this.call('Page.reload');
          } else if (m.a === 'back' || m.a === 'forward') {
            const h = await this.call('Page.getNavigationHistory');
            const idx = (h.currentIndex || 0) + (m.a === 'back' ? -1 : 1);
            const entry = Array.isArray(h.entries) ? h.entries[idx] : null;
            if (entry) await this.call('Page.navigateToHistoryEntry', { entryId: entry.id });
          } else if (m.a === 'goto') {
            const target = parseHttpUrl(str(m.url, 2000));
            if (!target) {
              send(this.ws, { t: 'error', message: 'URL harus http:// atau https://' });
              return;
            }
            await this.call('Page.navigate', { url: target });
          }
          return;
        }
        default:
          return;
      }
    } catch (_) {
      /* CDP hiccup: ignore single input failures */
    }
  }

  /** Browser-level tab management over the discovered loopback CDP port (lease holder only). */
  async tabAction(m) {
    const port = this.port;
    if (!port || !this.available) {
      send(this.ws, { t: 'error', message: 'Browser Hermes belum berjalan.' });
      return;
    }
    const tabs = await listTabs(port);
    if (!tabs) return;
    if (m.t === 'newtab') {
      if (tabs.length >= 20) {
        send(this.ws, { t: 'error', message: 'Terlalu banyak tab terbuka (maks. 20).' });
        return;
      }
      // Always a blank tab; the address bar then navigates it through the validated nav path.
      let r = await httpRequest(port, '/json/new?about:blank', 'PUT');
      if (r && r.status === 405) r = await httpRequest(port, '/json/new?about:blank', 'GET');
      let t = null;
      try { t = r && r.status === 200 ? JSON.parse(r.body) : null; } catch (_) { t = null; }
      if (!t || !validTargetId(t.id)) {
        send(this.ws, { t: 'error', message: 'Gagal membuka tab baru.' });
        return;
      }
      auditFor(this, 'hermes.browser.tab_new', 'blank');
      this.follow = false;
      this.pinned = t.id;
      this.tabsSig = '';
      send(this.ws, { t: 'newtab', id: t.id });
      setTimeout(() => this.poll(), 150);
      return;
    }
    // closetab
    const tab = validTargetId(m.id) ? tabs.find((x) => x.id === m.id) : null;
    if (!tab) {
      send(this.ws, { t: 'error', message: 'Tab tidak ditemukan.' });
      return;
    }
    if (tabs.length <= 1) {
      send(this.ws, { t: 'error', message: 'Tab terakhir tidak bisa ditutup.' });
      return;
    }
    const r = await httpRequest(port, '/json/close/' + encodeURIComponent(tab.id), 'GET');
    if (!r || r.status !== 200) {
      send(this.ws, { t: 'error', message: 'Gagal menutup tab.' });
      return;
    }
    auditFor(this, 'hermes.browser.tab_close', `host=${auditHost(tab.url)}`);
    this.tabsSig = '';
    setTimeout(() => this.poll(), 250);
  }

  close(reason) {
    if (this.closed) return;
    this.closed = true;
    clearTimeout(this.pollTimer);
    clearInterval(this.recheckTimer);
    this.closeCdp();
    clients.delete(this.id);
    if (lease && lease.clientId === this.id) releaseLease(reason || 'disconnect');
  }
}

// ---------------------------------------------------------------------------
// Entry point (called by server.js)
// ---------------------------------------------------------------------------
function handleUpgrade(req, socket, head, ctx) {
  const user = ctx && ctx.user;
  // Defence in depth: server.js already enforces session + MFA.
  if (!user || user.role !== 'admin' || Number(user.mfa_enabled) !== 1) {
    common.audit({
      userId: user ? user.id : null,
      username: user ? user.username : null,
      action: 'security.forbidden',
      detail: `/ws/hermes-browser (role ${user ? user.role : '-'})`,
      ip: ctx ? ctx.ip : null,
      category: 'security',
      severity: 'warning',
      userAgent: ctx ? ctx.userAgent : null,
    });
    return common.rejectUpgrade(socket, 403, 'Forbidden');
  }
  let mine = pendingUpgrades.get(user.id) || 0; // handshakes in flight count too
  for (const c of clients.values()) if (c.user.id === user.id) mine += 1;
  if (mine >= MAX_PER_USER) return common.rejectUpgrade(socket, 429, 'Too Many Requests');

  pendingUpgrades.set(user.id, (pendingUpgrades.get(user.id) || 0) + 1);
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    const n = (pendingUpgrades.get(user.id) || 1) - 1;
    if (n > 0) pendingUpgrades.set(user.id, n); else pendingUpgrades.delete(user.id);
  };
  socket.once('close', release);
  wss.handleUpgrade(req, socket, head, (ws) => {
    release();
    const client = new Client(ws, ctx);
    clients.set(client.id, client);
    auditFor(client, 'hermes.browser.view', 'live view opened');
    ws.on('message', (data, isBinary) => { client.onMessage(data, isBinary).catch(() => {}); });
    ws.on('close', () => client.close('disconnect'));
    ws.on('error', () => client.close('error'));
    client.start();
  });
}

module.exports = { handleUpgrade, _test: { pollDelay, discover, listTabs, candidateDirs, httpRequest, pickBlankTabsToClose } };
