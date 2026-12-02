'use strict';
// Server-side bridge to Hermes' "holographic" memory provider: validation (pure, unit-tested) + a hard-timeout
// execFile of server/hermes-memory.py with Hermes' bundled Python (no shell; request JSON on stdin only).
// Fact text is never logged. Override: HERMES_HOME, HERMES_PYTHON.
const { execFile } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const MAX_FACT = 2000;
const MAX_LIST = 500;
const TIMEOUT_MS = 10000;
const SLUG = /^[a-z0-9][a-z0-9_-]{0,31}$/;
const MARK = '@@HM@@';

function hermesHome() {
  if (process.env.HERMES_HOME) return process.env.HERMES_HOME;
  const local = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  return path.join(local, 'hermes');
}

function pythonPath(home = hermesHome()) {
  if (process.env.HERMES_PYTHON && fs.existsSync(process.env.HERMES_PYTHON)) return process.env.HERMES_PYTHON;
  try {
    const dirs = fs.readdirSync(path.join(home, 'tools')).filter((d) => d.toLowerCase().startsWith('python-')).sort().reverse();
    for (const d of dirs) {
      const exe = path.join(home, 'tools', d, process.platform === 'win32' ? 'python.exe' : 'bin/python3');
      if (fs.existsSync(exe)) return exe;
    }
  } catch { /* none */ }
  return null;
}

/** Normalised fact text, or null when empty / too long / not a string. */
function cleanContent(v) {
  if (typeof v !== 'string') return null;
  const s = v.replace(/\0/g, '').trim();
  return s && s.length <= MAX_FACT ? s : null;
}

/** Category slug (lowercased), or null when not a safe slug. */
function cleanCategory(v) {
  if (typeof v !== 'string') return null;
  const s = v.trim().toLowerCase();
  return SLUG.test(s) ? s : null;
}

function cleanId(v) {
  const n = typeof v === 'string' && /^\d{1,12}$/.test(v) ? Number(v) : v;
  return Number.isSafeInteger(n) && n >= 1 ? n : null;
}

function cleanLimit(v) {
  const n = Number(v);
  return Number.isFinite(n) && n >= 1 ? Math.min(Math.floor(n), MAX_LIST) : MAX_LIST;
}

/** Parse the helper's stdout: the last marker line. Returns an object or null. */
function parseReply(stdout) {
  const s = String(stdout);
  const i = s.lastIndexOf(MARK);
  if (i === -1) return null;
  try {
    const j = JSON.parse(s.slice(i + MARK.length).split('\n')[0]);
    return j && typeof j === 'object' ? j : null;
  } catch { return null; }
}

/** req = {op:'list'|'create'|'update'|'delete', ...}. Resolves to the helper's reply; never rejects. */
function run(req) {
  return new Promise((resolve) => {
    const home = hermesHome();
    const py = pythonPath(home);
    if (!py) return resolve({ ok: false, error: 'no_python' });
    // __dirname can be rewritten by the Next bundler: fall back to <cwd>/server (the portal runs from its repo root)
    const script = [__dirname, path.join(process.cwd(), 'server')].map((d) => path.join(d, 'hermes-memory.py')).find((f) => fs.existsSync(f)) || path.join(process.cwd(), 'server', 'hermes-memory.py');
    const env = { ...process.env, PYTHONIOENCODING: 'utf-8' };
    delete env.PYTHONHOME; delete env.PYTHONPATH; delete env.VIRTUAL_ENV;
    const child = execFile(py, ['-I', script, home], { timeout: TIMEOUT_MS, windowsHide: true, maxBuffer: 4 * 1024 * 1024, env }, (err, stdout) => {
      const reply = parseReply(stdout);
      if (reply) return resolve(reply);
      resolve({ ok: false, error: err && err.killed ? 'timeout' : 'failed' });
    });
    child.stdin.on('error', () => {});
    child.stdin.end(JSON.stringify(req));
  });
}

module.exports = { MAX_FACT, MAX_LIST, TIMEOUT_MS, cleanContent, cleanCategory, cleanId, cleanLimit, parseReply, pythonPath, run };
