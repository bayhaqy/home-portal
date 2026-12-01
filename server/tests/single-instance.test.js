'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { acquire } = require('../single-instance');

const tmp = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'si-')), 'sub', 'home.pid');

test('first acquires, second is refused while first alive, release removes file', () => {
  const f = tmp();
  const a = acquire(f, { pid: 111, isAlive: () => true });
  assert.equal(a.ok, true);
  assert.equal(fs.readFileSync(f, 'utf8'), '111');
  const b = acquire(f, { pid: 222, isAlive: (p) => p === 111 });
  assert.deepEqual({ ok: b.ok, pid: b.pid }, { ok: false, pid: 111 });
  a.release();
  assert.equal(fs.existsSync(f), false);
});

test('stale pid file is replaced', () => {
  const f = tmp();
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, '999');
  const r = acquire(f, { pid: 333, isAlive: () => false });
  assert.equal(r.ok, true);
  assert.equal(fs.readFileSync(f, 'utf8'), '333');
  r.release();
});

test('garbage pid file is treated as stale; release does not remove another owner file', () => {
  const f = tmp();
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, 'abc');
  const r = acquire(f, { pid: 5, isAlive: () => true });
  assert.equal(r.ok, true);
  fs.writeFileSync(f, '77');
  r.release();
  assert.equal(fs.existsSync(f), true);
});
