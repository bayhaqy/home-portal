'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { planCleanup, run, usage } = require('../hermes-media-cleanup');

const DAY = 86400_000;
const MB = 1024 * 1024;
const now = Date.UTC(2026, 10, 29, 12);

test('plan: deletes only files older than retention', () => {
  const files = [
    { file: 'a', size: MB, mtimeMs: now - 40 * DAY },
    { file: 'b', size: MB, mtimeMs: now - 5 * DAY },
  ];
  const p = planCleanup(files, { now, retentionDays: 30 });
  assert.deepEqual(p.delete.map((f) => f.file), ['a']);
  assert.equal(p.bytes, MB);
});

test('plan: size cap trims oldest first, 0 = no cap', () => {
  const files = [1, 2, 3, 4].map((i) => ({ file: 'f' + i, size: 100 * MB, mtimeMs: now - i * DAY }));
  const p = planCleanup(files, { now, retentionDays: 365, maxMb: 250 });
  assert.deepEqual(p.delete.map((f) => f.file), ['f4', 'f3']);
  assert.equal(planCleanup(files, { now, retentionDays: 365, maxMb: 0 }).delete.length, 0);
});

test('plan: files younger than 10 minutes are never picked', () => {
  const files = [{ file: 'new', size: 500 * MB, mtimeMs: now - 60_000 }, { file: 'old', size: MB, mtimeMs: now - 2 * DAY }];
  const p = planCleanup(files, { now, retentionDays: 0, maxMb: 1 });
  assert.deepEqual(p.delete.map((f) => f.file), ['old']);
});

// Fixtures live ONLY in a fresh temp dir passed as `home`; nothing else is touched.
function fixture() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'hmc-'));
  const mk = (rel, ageDays, size = 1024) => {
    const p = path.join(home, rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, Buffer.alloc(size, 1));
    const t = new Date(Date.now() - ageDays * DAY);
    fs.utimesSync(p, t, t);
    return p;
  };
  return { home, mk };
}

test('run: deletes old media in allowed roots, leaves everything else alone', () => {
  const { home, mk } = fixture();
  const oldImg = mk('image_cache/old.png', 60);
  const newImg = mk('image_cache/new.png', 1);
  const nested = mk(path.join('cache', 'audio', 'x', 'old.mp3'), 90);
  const wrongExt = mk('image_cache/old.exe', 90);
  const outside = mk('config/secret.png', 90); // not an allowlisted root
  const dry = run(home, { retentionDays: 30, dryRun: true, browserHarness: false });
  assert.equal(dry.count, 2);
  assert.equal(dry.deleted, 0);
  assert.ok(fs.existsSync(oldImg));
  const r = run(home, { retentionDays: 30, browserHarness: false });
  assert.equal(r.deleted, 2);
  assert.ok(!fs.existsSync(oldImg) && !fs.existsSync(nested));
  for (const p of [newImg, wrongExt, outside]) assert.ok(fs.existsSync(p), p);
  assert.equal(usage(home, { browserHarness: false }).count, 1);
});

test('run: missing home is harmless', () => {
  const r = run(path.join(os.tmpdir(), 'hmc-does-not-exist'), { retentionDays: 1, browserHarness: false, dryRun: true });
  assert.equal(r.deleted, 0);
});

test('documents are served for download but never auto-deleted', () => {
  const roots = require('../hermes-media-roots');
  for (const ext of ['.docx', '.xlsx', '.pptx', '.zip', '.json']) {
    assert.ok(roots.TYPES[ext], `${ext} is served`);
    assert.ok(roots.DOWNLOAD_ONLY.has(ext), `${ext} is attachment-only`);
  }
  assert.ok(!roots.DOWNLOAD_ONLY.has('.png') && !roots.DOWNLOAD_ONLY.has('.pdf'));
});
