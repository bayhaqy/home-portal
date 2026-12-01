'use strict';
// Run: node --test server/tests/camera.test.js
// Pure logic: motion detector + gate, path safety, retention plans, settings validation, JPEG splitter,
// and the manager's purge/library against a THROWAWAY sqlite file + temp dir (no webcam, no ffmpeg).
const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('os');
const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');
const { MotionDetector, MotionGate, buildMask, thresholdFor } = require('../camera-motion');
const { safeJoin, sniffMedia, planPurge, planBufferPrune, dayKey } = require('../camera-paths');
const { createCamera, cleanSettings, JpegSplitter, DEFAULTS } = require('../camera');

const W = 160, H = 90;
const flat = (v) => new Uint8Array(W * H).fill(v);
function withBlock(base, x0, y0, bw, bh, v) {
  const f = Uint8Array.from(base);
  for (let y = y0; y < y0 + bh; y++) for (let x = x0; x < x0 + bw; x++) f[y * W + x] = v;
  return f;
}

test('motion: static scene is quiet, a moving block triggers with a box', () => {
  const d = new MotionDetector({ sensitivity: 60, minArea: 0.8 });
  const bg = flat(100);
  d.process(bg);
  for (let i = 0; i < 5; i++) assert.equal(d.process(bg).hit, false);
  const r = d.process(withBlock(bg, 40, 20, 30, 30, 220));
  assert.equal(r.hit, true);
  assert.ok(r.score > 5 && r.score < 10, `score ${r.score}`);
  assert.ok(r.box[0] > 0.2 && r.box[2] < 0.3);
});

test('motion: below min area and below threshold is ignored', () => {
  const d = new MotionDetector({ sensitivity: 60, minArea: 2 });
  const bg = flat(100);
  d.process(bg);
  assert.equal(d.process(withBlock(bg, 10, 10, 8, 8, 220)).hit, false); // 0.4% < 2%
  assert.equal(d.process(withBlock(bg, 10, 10, 60, 60, 105)).hit, false); // tiny luma change
});

test('motion: global brightness jump is treated as lighting, not motion', () => {
  const d = new MotionDetector({ sensitivity: 90, minArea: 0.5 });
  d.process(flat(80));
  const r = d.process(flat(200));
  assert.equal(r.hit, false);
  assert.equal(r.lighting, true);
  assert.equal(d.process(flat(200)).hit, false); // background re-based
});

test('motion: zones - exclude hides an area, include restricts to it', () => {
  const bg = flat(100);
  const moved = withBlock(bg, 10, 10, 30, 30, 230);
  const ex = new MotionDetector({ zones: [{ x: 0, y: 0, w: 0.4, h: 0.6, mode: 'exclude' }] });
  ex.process(bg);
  assert.equal(ex.process(moved).hit, false);
  const inc = new MotionDetector({ zones: [{ x: 0.6, y: 0.5, w: 0.4, h: 0.5, mode: 'include' }] });
  inc.process(bg);
  assert.equal(inc.process(moved).hit, false);
  const inc2 = new MotionDetector({ zones: [{ x: 0, y: 0, w: 0.5, h: 0.5, mode: 'include' }] });
  inc2.process(bg);
  assert.equal(inc2.process(moved).hit, true);
  assert.equal(buildMask(W, H, []).active, W * H);
});

test('motion: sensitivity maps to a falling threshold', () => {
  assert.ok(thresholdFor(100) < thresholdFor(50));
  assert.ok(thresholdFor(50) < thresholdFor(1));
});

test('gate: needs consecutive hits, ends after the post-roll', () => {
  const g = new MotionGate({ hitsToStart: 2, postRollMs: 5000 });
  assert.equal(g.update(true, 0), null);
  assert.equal(g.update(false, 100), null); // streak broken
  assert.equal(g.update(true, 200), null);
  assert.equal(g.update(true, 300), 'start');
  assert.equal(g.update(false, 2000), null);
  assert.equal(g.update(true, 3000), null); // motion again resets the clock
  assert.equal(g.update(false, 7000), null);
  assert.equal(g.update(false, 8100), 'end');
  assert.equal(g.active, false);
});

test('paths: safeJoin rejects traversal and absolute/device paths', () => {
  const base = path.join(os.tmpdir(), 'camlib');
  assert.ok(safeJoin(base, 'rec/2026-11-29/a.mp4').startsWith(path.resolve(base)));
  for (const bad of ['../x', 'rec/../../x', '/etc/passwd', 'C:/x', 'rec\\..\\x', '', 'rec//a', 'a\0b', '..', 'rec/..']) {
    assert.equal(safeJoin(base, bad), null, bad);
  }
  assert.equal(safeJoin(base, undefined), null);
});

test('paths: sniffMedia and dayKey', () => {
  assert.equal(sniffMedia(Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0, 0, 0, 0, 0, 0, 0, 0])), 'webm');
  assert.equal(sniffMedia(Buffer.concat([Buffer.alloc(4), Buffer.from('ftypisom'), Buffer.alloc(4)])), 'mp4');
  assert.equal(sniffMedia(Buffer.from('<html><script>alert(1)</script>')), null);
  assert.equal(dayKey(new Date(2026, 10, 5)), '2026-11-05');
});

test('retention: age first, then oldest until under the size cap, protect respected', () => {
  const now = Date.now();
  const day = 86400000;
  const ev = [
    { id: 1, ts: now - 20 * day, bytes: 100 },
    { id: 2, ts: now - 10 * day, bytes: 100 },
    { id: 3, ts: now - 5 * day, bytes: 100 },
    { id: 4, ts: now - 1 * day, bytes: 100 },
  ];
  assert.deepEqual(planPurge(ev, { now, retentionDays: 14, maxBytes: 0 }), [1]);
  assert.deepEqual(planPurge(ev, { now, retentionDays: 14, maxBytes: 200 }), [1, 2]);
  assert.deepEqual(planPurge(ev, { now, retentionDays: 14, maxBytes: 200, protect: [2] }), [1, 3]);
  assert.deepEqual(planPurge(ev, { now, retentionDays: 30, maxBytes: 1000 }), []);
});

test('buffer prune keeps newest N and anything a recording needs', () => {
  assert.deepEqual(planBufferPrune([5, 1, 2, 3, 4, 6, 7, 8, 9, 10], 4), [1, 2, 3, 4, 5, 6]);
  assert.deepEqual(planBufferPrune([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 4, 3), [1, 2]);
  assert.deepEqual(planBufferPrune([1, 2], 8), []);
});

test('settings: clamps, drops unknown keys, validates zones and device', () => {
  const s = cleanSettings({ sensitivity: 500, retentionDays: -3, maxDiskGb: 'x', evil: 1, liveWidth: 1234, armOnBoot: 'yes', device: 'a"b',
    zones: [{ x: 0.9, y: 0.1, w: 0.5, h: 0.5, mode: 'exclude' }, { x: 0, y: 0, w: 0.001, h: 1 }, null] });
  assert.equal(s.sensitivity, 100);
  assert.equal(s.retentionDays, 1);
  assert.equal(s.maxDiskGb, DEFAULTS.maxDiskGb);
  assert.equal(s.liveWidth, DEFAULTS.liveWidth);
  assert.equal(s.armOnBoot, false);
  assert.equal(s.device, '');
  assert.equal(s.evil, undefined);
  assert.equal(s.zones.length, 1);
  assert.ok(s.zones[0].x + s.zones[0].w <= 1.0000001);
});

test('jpeg splitter: reassembles frames across arbitrary chunking', () => {
  const frame = (n) => Buffer.concat([Buffer.from([0xff, 0xd8]), Buffer.alloc(n, 7), Buffer.from([0xff, 0xd9])]);
  const all = Buffer.concat([frame(10), frame(300), frame(5)]);
  const got = [];
  const sp = new JpegSplitter((f) => got.push(f.length));
  for (let i = 0; i < all.length; i += 7) sp.push(all.subarray(i, i + 7));
  assert.deepEqual(got, [14, 304, 9]);
});

function tmpCam() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cam-'));
  const db = new DatabaseSync(path.join(root, 'test.db'));
  const audits = [];
  const cam = createCamera({ db, root, audit: (e) => audits.push(e), emitSignal: () => {}, log: () => {} });
  return { root, db, cam, audits };
}

function cleanup(t) {
  try { t.db.close(); } catch (_) { /* ignore */ }
  try { fs.rmSync(t.root, { recursive: true, force: true }); } catch (_) { /* temp dir, best effort */ }
}

function seed(t, ageDays, bytes, name) {
  const day = dayKey(new Date(Date.now() - ageDays * 86400000));
  const rel = `rec/${day}/${name}.mp4`;
  fs.mkdirSync(path.join(t.root, 'data', 'camera', 'rec', day), { recursive: true });
  fs.writeFileSync(path.join(t.root, 'data', 'camera', rel), Buffer.alloc(bytes, 1));
  const r = t.db.prepare("INSERT INTO camera_events (ts,type,source,duration,file,bytes) VALUES (?,?,?,?,?,?)").run(Date.now() - ageDays * 86400000, 'motion', 'server', 5, rel, bytes);
  return { id: Number(r.lastInsertRowid), rel };
}

test('manager: purge removes old + over-quota rows and their files; media lookups are id-based and safe', () => {
  const t = tmpCam();
  t.cam.updateSettings({ retentionDays: 14, maxDiskGb: 0.2 });
  const old = seed(t, 30, 1000, 'old');
  const mid = seed(t, 5, 1000, 'mid');
  const keep = seed(t, 1, 1000, 'new');
  assert.ok(t.cam.mediaFor(mid.id, 'file'));
  assert.equal(t.cam.mediaFor(999, 'file'), null);
  t.db.prepare('UPDATE camera_events SET file = ? WHERE id = ?').run('../../home.db', keep.id);
  assert.equal(t.cam.mediaFor(keep.id, 'file'), null, 'traversal in DB is refused');
  t.db.prepare('UPDATE camera_events SET file = ? WHERE id = ?').run(keep.rel, keep.id);
  const r = t.cam.purge();
  assert.equal(r.deleted, 1);
  assert.equal(t.cam.getEvent(old.id), null);
  assert.ok(t.cam.getEvent(mid.id));
  assert.equal(fs.existsSync(path.join(t.root, 'data', 'camera', old.rel)), false);
  // tighten quota to ~0: oldest remaining go first
  t.db.prepare('UPDATE camera_events SET bytes = 150000000').run();
  t.cam.updateSettings({ maxDiskGb: 0.2 });
  const r2 = t.cam.purge();
  assert.equal(r2.deleted, 1);
  assert.equal(t.cam.getEvent(mid.id), null);
  assert.ok(t.cam.getEvent(keep.id));
  cleanup(t);
});

test('manager: list filters, day index, delete', () => {
  const t = tmpCam();
  const a = seed(t, 0, 10, 'a');
  seed(t, 2, 10, 'b');
  t.db.prepare("UPDATE camera_events SET type = 'snapshot' WHERE id = ?").run(a.id);
  assert.equal(t.cam.listEvents({}).events.length, 2);
  assert.equal(t.cam.listEvents({ type: 'snapshot' }).events.length, 1);
  assert.equal(t.cam.listEvents({ day: dayKey() }).events.length, 1);
  assert.equal(t.cam.listDays().length, 2);
  assert.equal(t.cam.deleteEvent(a.id), true);
  assert.equal(t.cam.listEvents({}).events.length, 1);
  cleanup(t);
});

test('manager: chunked upload validates magic bytes, order and owner', async () => {
  const t = tmpCam();
  const sid = 'a'.repeat(16);
  const webm = Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.alloc(64, 1)]);
  assert.equal((await t.cam.uploadChunk({ userId: 1, sid, n: 0, last: true, kind: 'clip', buf: Buffer.from('<script>alert(1)</script>') })).status, 415);
  assert.equal((await t.cam.uploadChunk({ userId: 1, sid, n: 0, last: false, kind: 'clip', buf: webm })).ok, true);
  assert.equal((await t.cam.uploadChunk({ userId: 2, sid, n: 1, last: true, kind: 'clip', buf: webm })).status, 404);
  assert.equal((await t.cam.uploadChunk({ userId: 1, sid, n: 5, last: true, kind: 'clip', buf: webm })).status, 409);
  const sid2 = 'b'.repeat(16);
  await t.cam.uploadChunk({ userId: 1, sid: sid2, n: 0, last: false, kind: 'clip', buf: webm });
  const done = await t.cam.uploadChunk({ userId: 1, sid: sid2, n: 1, last: true, kind: 'clip', buf: Buffer.alloc(10, 2), durationSec: 12 });
  assert.equal(done.ok, true);
  assert.equal(done.event.source, 'browser');
  assert.equal(done.event.type, 'upload');
  assert.ok(t.cam.mediaFor(done.event.id, 'file'));
  assert.equal((await t.cam.uploadChunk({ userId: 1, sid: 'zz', n: 0, last: true, buf: webm })).status, 400);
  cleanup(t);
});
