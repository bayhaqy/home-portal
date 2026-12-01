'use strict';
// CommonJS twin of the gateway-config reader in src/lib/hermes.ts (server.js side cannot import TS).
// Reads host/port/key of Hermes' API server at RUNTIME; the key never leaves this process and is
// never logged. Override for tests: HERMES_BASE_URL (+ HERMES_API_KEY).
const fs = require('fs');
const os = require('os');
const path = require('path');

function hermesHome() {
  if (process.env.HERMES_HOME) return process.env.HERMES_HOME;
  const local = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  return path.join(local, 'hermes');
}

function unquote(v) {
  let s = String(v).trim();
  const hash = s.search(/\s#/);
  if (hash !== -1 && !/^["']/.test(s)) s = s.slice(0, hash).trim();
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) s = s.slice(1, -1);
  return s;
}

function readYamlApiServer(text) {
  const out = {};
  let inPlatforms = false;
  let childIndent = -1;
  let inApi = false;
  let apiFieldIndent = -1;
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim() || line.trim().startsWith('#')) continue;
    const indent = line.length - line.trimStart().length;
    if (indent === 0) { inPlatforms = /^platforms:\s*$/.test(line); childIndent = -1; inApi = false; continue; }
    if (!inPlatforms) continue;
    if (childIndent === -1) childIndent = indent;
    if (indent <= childIndent) { inApi = indent === childIndent && /^\s+api_server:\s*$/.test(line); apiFieldIndent = -1; continue; }
    if (!inApi) continue;
    if (apiFieldIndent === -1) apiFieldIndent = indent;
    if (indent !== apiFieldIndent) continue;
    const m = /^\s+(key|host|port):\s*(.*)$/.exec(line);
    if (!m) continue;
    const val = unquote(m[2] || '');
    if (m[1] === 'key' && val) out.key = val;
    if (m[1] === 'host' && val) out.host = val;
    if (m[1] === 'port' && /^\d+$/.test(val)) out.port = Number(val);
  }
  return out;
}

/** Fresh read each call (cheap: two small files) so a rotated key is picked up without a restart. */
function readConf() {
  if (process.env.HERMES_BASE_URL) {
    return { baseUrl: process.env.HERMES_BASE_URL.replace(/\/+$/, ''), key: process.env.HERMES_API_KEY || 'test-key-test-key-test' };
  }
  const home = hermesHome();
  let yaml = {};
  try { yaml = readYamlApiServer(fs.readFileSync(path.join(home, 'config.yaml'), 'utf8')); } catch (_) { /* missing */ }
  let key = process.env.HERMES_API_KEY || yaml.key || '';
  if (!key) {
    try {
      for (const line of fs.readFileSync(path.join(home, '.env'), 'utf8').split(/\r?\n/)) {
        const m = /^\s*API_SERVER_KEY\s*=\s*(.*)$/.exec(line);
        if (m) { key = unquote(m[1] || ''); break; }
      }
    } catch (_) { /* missing */ }
  }
  let host = yaml.host || '127.0.0.1';
  if (host !== '127.0.0.1' && host !== '::1') host = '127.0.0.1';
  return { baseUrl: `http://${host === '::1' ? '[::1]' : host}:${yaml.port || 8642}`, key };
}

module.exports = { readConf, hermesHome };
