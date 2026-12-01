'use strict';
// Run: node --test server/tests/proc-reaper.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const { createReaper, selectOrphans, userDataDir } = require('../proc-reaper');

const H = 3600 * 1000;
const NOW = 1_000_000_000_000;
const ROOT = 'C:\\Users\\x\\AppData\\Local\\hermes';
const mk = (o) => Object.assign({ pid: 100, ppid: 1, name: 'chrome.exe', cmd: `"chrome.exe" --user-data-dir="${ROOT}\\browser-profile\\chrome"`, created: NOW - 10 * H }, o);

test('userDataDir parses quoted, bare and = forms', () => {
  assert.equal(userDataDir('chrome --user-data-dir="C:\\a b\\c" --x'), 'C:\\a b\\c');
  assert.equal(userDataDir('chrome --user-data-dir=C:\\a\\c --x'), 'C:\\a\\c');
  assert.equal(userDataDir('chrome --foo'), '');
});

test('selects only old orphans in Hermes dirs', () => {
  const procs = [
    mk({ pid: 100 }), // orphan, old -> yes
    mk({ pid: 101, created: NOW - 1 * H }), // too young
    mk({ pid: 102, ppid: 500 }), { pid: 500, ppid: 4, name: 'python.exe' }, // parent alive
    mk({ pid: 103, cmd: 'chrome.exe --user-data-dir="C:\\Profiles\\x\\Chrome\\User Data"' }), // owner profile
    mk({ pid: 104, cmd: 'chrome.exe' }), // no dir
    mk({ pid: 106, name: 'notepad.exe' }),
    mk({ pid: 107, cmd: `chrome.exe --user-data-dir="${ROOT}-evil\\p"` }), // prefix trick
  ];
  const r = selectOrphans(procs, { roots: [ROOT], now: NOW, maxAgeMs: 6 * H });
  assert.deepEqual(r.map((x) => x.pid), [100]);
});

test('report-only by default, kills with HOME_REAPER_KILL=1', async () => {
  const killed = [];
  const audits = [];
  const base = { listProcesses: async () => [mk({ pid: 100 })], roots: [ROOT], now: () => NOW, kill: async (p) => { killed.push(p); return true; }, audit: (e) => audits.push(e), log: () => {} };
  const a = await createReaper({ ...base, env: {} }).sweep();
  assert.equal(a.found.length, 1);
  assert.deepEqual(killed, []);
  assert.equal(audits[0].action, 'reaper.report');
  const b = await createReaper({ ...base, env: { HOME_REAPER_KILL: '1' } }).sweep();
  assert.deepEqual(killed, [100]);
  assert.deepEqual(b.killed, [100]);
});

test('max age env is configurable; list failure is swallowed', async () => {
  const r = createReaper({ env: { HOME_REAPER_MAX_AGE_HOURS: '12' }, listProcesses: async () => [mk({})], roots: [ROOT], now: () => NOW, log: () => {} });
  assert.equal((await r.sweep()).found.length, 0);
  const bad = createReaper({ env: {}, listProcesses: async () => { throw new Error('x'); }, log: () => {} });
  assert.deepEqual((await bad.sweep()).found, []);
});
