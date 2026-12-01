'use strict';
/*
 * Orphan Chromium reaper. Hermes launches throwaway browsers with its own
 * --user-data-dir; if Hermes dies they can linger forever and eat RAM.
 *
 * Hourly sweep: find chrome/msedge processes that
 *   1. carry a --user-data-dir under the Hermes home (never the owner's normal
 *      profile),
 *   2. whose parent process no longer exists, and
 *   3. are older than HOME_REAPER_MAX_AGE_HOURS (default 6).
 * Default is REPORT ONLY (log + audit). Set HOME_REAPER_KILL=1 to taskkill /T /F them.
 */
const path = require('path');
const os = require('os');
const { execFile } = require('child_process');

const HOUR = 60 * 60 * 1000;
const BROWSER_NAMES = new Set(['chrome.exe', 'msedge.exe', 'chrome', 'msedge']);

function hermesHome(env = process.env) {
  if (env.HERMES_HOME) return env.HERMES_HOME;
  const local = env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  return path.join(local, 'hermes');
}

const norm = (p) => String(p || '').replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase();

/** Extracts the --user-data-dir value from a command line (quoted or bare), or ''. */
function userDataDir(cmd) {
  const m = /--user-data-dir(?:=|\s+)(?:"([^"]+)"|(\S+))/i.exec(String(cmd || ''));
  return m ? (m[1] || m[2] || '') : '';
}

/**
 * Pure selection. procs: [{pid, ppid, name, cmd, created(ms epoch)}].
 * roots: absolute Hermes dirs; a profile qualifies only when inside one of them.
 */
function selectOrphans(procs, { roots, now = Date.now(), maxAgeMs = 6 * HOUR } = {}) {
  const rootN = (roots || []).map(norm).filter(Boolean);
  const pids = new Set(procs.map((p) => p.pid));
  const out = [];
  for (const p of procs) {
    if (!BROWSER_NAMES.has(String(p.name || '').toLowerCase())) continue;
    const cmd = String(p.cmd || '');
    const dir = norm(userDataDir(cmd));
    if (!dir || !rootN.some((r) => dir === r || dir.startsWith(r + '\\'))) continue;
    if (pids.has(p.ppid)) continue; // parent alive (also covers child renderers of a live browser)
    if (!Number.isFinite(p.created) || now - p.created < maxAgeMs) continue;
    out.push({ pid: p.pid, ppid: p.ppid, name: p.name, ageHours: Math.round(((now - p.created) / HOUR) * 10) / 10, dir });
  }
  return out;
}

const PS = [
  'Get-CimInstance Win32_Process | ForEach-Object {',
  '[pscustomobject]@{ pid=[int]$_.ProcessId; ppid=[int]$_.ParentProcessId; name=$_.Name;',
  "cmd=$(if ($_.Name -match '^(chrome|msedge)\\.exe$') { $_.CommandLine } else { $null });",
  'created=$(if ($_.CreationDate) { [int64]([datetimeoffset]$_.CreationDate).ToUnixTimeMilliseconds() } else { $null }) }',
  '} | ConvertTo-Json -Compress',
].join(' ');

function listProcesses() {
  return new Promise((resolve, reject) => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', PS], { windowsHide: true, maxBuffer: 32 * 1024 * 1024, timeout: 60000 }, (err, stdout) => {
      if (err) return reject(err);
      try {
        const j = JSON.parse(String(stdout).trim() || '[]');
        resolve(Array.isArray(j) ? j : [j]);
      } catch (e) { reject(e); }
    });
  });
}

function killTree(pid) {
  return new Promise((resolve) => {
    execFile('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, timeout: 30000 }, (err) => resolve(!err));
  });
}

function createReaper(opts = {}) {
  const env = opts.env || process.env;
  const list = opts.listProcesses || listProcesses;
  const kill = opts.kill || killTree;
  const audit = opts.audit || (() => {});
  const log = opts.log || ((m) => console.log(`[proc-reaper] ${m}`));
  const roots = opts.roots || [hermesHome(env)];
  const hours = Number(env.HOME_REAPER_MAX_AGE_HOURS);
  const maxAgeMs = (Number.isFinite(hours) && hours > 0 ? hours : 6) * HOUR;
  const killMode = env.HOME_REAPER_KILL === '1';

  async function sweep() {
    let procs;
    try { procs = await list(); } catch (e) { log(`process list failed: ${e && e.message}`); return { found: [], killed: [] }; }
    const found = selectOrphans(procs, { roots, now: opts.now ? opts.now() : Date.now(), maxAgeMs });
    const killed = [];
    for (const o of found) {
      const detail = `pid=${o.pid} ${o.name} age=${o.ageHours}h orphan hermes-profile ${killMode ? 'KILL' : 'report-only'}`;
      log(detail);
      try { audit({ action: killMode ? 'reaper.kill' : 'reaper.report', detail, category: 'system', severity: 'warning' }); } catch (_) { /* ignore */ }
      if (killMode && (await kill(o.pid))) killed.push(o.pid);
    }
    return { found, killed };
  }

  function start(intervalMs = HOUR) {
    const first = setTimeout(() => { sweep().catch(() => {}); }, 60 * 1000);
    first.unref();
    const t = setInterval(() => { sweep().catch(() => {}); }, intervalMs);
    t.unref();
    return () => { clearTimeout(first); clearInterval(t); };
  }

  return { sweep, start, killMode, maxAgeMs };
}

module.exports = { createReaper, selectOrphans, userDataDir, listProcesses, hermesHome };
