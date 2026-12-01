'use strict';
// Run: node --test server/tests/camera-faces.test.js
// Face recognition logic: matcher/threshold/margin, tracker, enrollment quality, alignment math,
// whitelist store (throwaway sqlite), signal payload, and - when the pinned models are installed -
// the real detector + embedder on a synthetic (face-free) image. Optional: set FACE_TEST_IMAGE to a
// photo with exactly one face to also check detection/embedding stability (the image is only read).
const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('os');
const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');
const M = require('../camera-face-math');
const { createFaces, cleanName } = require('../camera-faces');
const { createCamera } = require('../camera');
const { MODELS, modelsDir } = require('../camera-face-models');

const ROOT = path.join(__dirname, '..', '..');

/** Deterministic unit vector from a seed. */
function vec(seed, n = 128) {
  const v = new Float32Array(n);
  let x = seed * 9301 + 49297;
  for (let i = 0; i < n; i++) { x = (x * 233280 + 1) % 2147483647; v[i] = (x / 2147483647) - 0.5; }
  return M.normalize(v);
}
/** vector at a given cosine to `base` (adds an orthogonal component). */
function nearVec(base, cos, seed) {
  const o = vec(seed);
  let d = 0;
  for (let i = 0; i < o.length; i++) d += o[i] * base[i];
  const orth = new Float32Array(o.length);
  for (let i = 0; i < o.length; i++) orth[i] = o[i] - d * base[i];
  const on = M.normalize(orth);
  const out = new Float32Array(o.length);
  const s = Math.sqrt(1 - cos * cos);
  for (let i = 0; i < o.length; i++) out[i] = cos * base[i] + s * on[i];
  return M.normalize(out);
}

test('cosine / normalize / blob round trip', () => {
  const a = vec(1), b = vec(2);
  assert.ok(Math.abs(M.cosine(a, a) - 1) < 1e-5);
  assert.ok(Math.abs(M.cosine(a, b)) < 0.35);
  assert.equal(M.cosine(a, new Float32Array(4)), -1);
  const back = M.bufferToEmb(M.embToBuffer(a));
  assert.equal(back.length, 128);
  assert.ok(M.cosine(a, back) > 0.9999);
  assert.equal(M.bufferToEmb(Buffer.alloc(7)), null);
});

test('matcher: known only above the threshold AND clear of the runner-up', () => {
  const ana = vec(10), budi = vec(20);
  const gallery = [
    { personId: 1, name: 'Ana', embs: [nearVec(ana, 0.9, 11), nearVec(ana, 0.85, 12), ana] },
    { personId: 2, name: 'Budi', embs: [budi, nearVec(budi, 0.9, 21)] },
  ];
  const hit = M.matchEmbedding(nearVec(ana, 0.8, 30), gallery, { threshold: 0.45 });
  assert.equal(hit.known, true);
  assert.equal(hit.name, 'Ana');
  assert.ok(hit.score > 0.6);

  const stranger = M.matchEmbedding(vec(99), gallery, { threshold: 0.45 });
  assert.equal(stranger.known, false);
  assert.equal(stranger.name, undefined);

  // a face between two people: both above threshold, margin too small -> refused (no wrong name)
  const mix = M.normalize(Float32Array.from(ana, (v, i) => v + budi[i]));
  const ambiguous = M.matchEmbedding(mix, gallery, { threshold: 0.3, margin: 0.08 });
  assert.equal(ambiguous.known, false);

  // stricter threshold rejects what a looser one accepts
  const probe = nearVec(ana, 0.5, 31);
  assert.equal(M.matchEmbedding(probe, gallery, { threshold: 0.3 }).known, true);
  assert.equal(M.matchEmbedding(probe, gallery, { threshold: 0.65 }).known, false);
  // threshold is clamped to a sane range, empty gallery is unknown
  assert.equal(M.matchEmbedding(probe, [], { threshold: 0.1 }).known, false);
  assert.equal(M.matchEmbedding(vec(5), gallery, { threshold: 0.0001 }).known, false);
});

test('matcher: one lucky sample is not enough (mean of the best two)', () => {
  const ana = vec(40);
  const g = [{ personId: 1, name: 'Ana', embs: [ana, vec(42), vec(43)] }];
  const probe = nearVec(ana, 0.95, 44);
  const r = M.matchEmbedding(probe, g, { threshold: 0.6 });
  assert.equal(r.known, false, `score ${r.score}`);
});

test('judgeable: tiny or unsure faces are not judged', () => {
  const img = { w: 640, h: 360 };
  assert.equal(M.judgeable({ score: 0.9, box: [0, 0, 80, 90] }, img), true);
  assert.equal(M.judgeable({ score: 0.9, box: [0, 0, 30, 30] }, img), false);
  assert.equal(M.judgeable({ score: 0.6, box: [0, 0, 80, 90] }, img), false);
});

test('tracker: names need 2 agreeing matches (1 if strong), unknown needs 2 judgements, grace keeps labels', () => {
  const tr = new M.FaceTracker();
  const box = [0.4, 0.3, 0.2, 0.3];
  const known = { known: true, personId: 1, name: 'Ana', score: 0.6, strong: false };
  const unk = { known: false, score: 0.1, second: 0 };

  let r = tr.update([{ box, match: known }], 1000);
  assert.equal(r.tracks[0].pending, true);
  assert.equal(r.newKnown.length, 0);
  r = tr.update([{ box: [0.41, 0.3, 0.2, 0.3], match: known }], 1700);
  assert.equal(r.tracks[0].name, 'Ana');
  assert.equal(r.newKnown.length, 1);
  // one contradicting frame does not flip the label
  r = tr.update([{ box, match: unk }], 2400);
  assert.equal(r.tracks[0].name, 'Ana');
  assert.equal(r.newUnknown.length, 0);
  // an unjudgeable frame changes nothing
  r = tr.update([{ box, match: null }], 3100);
  assert.equal(r.tracks[0].name, 'Ana');
  // face disappears: label held during grace, gone afterwards
  r = tr.update([], 4000);
  assert.equal(r.tracks.length, 1);
  assert.equal(r.tracks[0].stale, true);
  r = tr.update([], 6000);
  assert.equal(r.tracks.length, 0);

  const strong = new M.FaceTracker();
  r = strong.update([{ box, match: { ...known, strong: true } }], 0);
  assert.equal(r.tracks[0].name, 'Ana');

  const tu = new M.FaceTracker();
  r = tu.update([{ box, match: unk }], 0);
  assert.equal(r.tracks[0].pending, true);
  assert.equal(r.newUnknown.length, 0);
  r = tu.update([{ box, match: unk }], 700);
  assert.equal(r.tracks[0].unknown, true);
  assert.equal(r.newUnknown.length, 1);
  r = tu.update([{ box, match: unk }], 1400); // announced once only
  assert.equal(r.newUnknown.length, 0);
});

test('tracker: sticky identity drops after 3 contradictions, tracks follow by IoU and stay separate', () => {
  const tr = new M.FaceTracker();
  const a = [0.1, 0.2, 0.2, 0.3], b = [0.65, 0.2, 0.2, 0.3];
  const ana = { known: true, personId: 1, name: 'Ana', score: 0.7, strong: true };
  const unk = { known: false, score: 0.1, second: 0 };
  tr.update([{ box: a, match: ana }, { box: b, match: unk }], 0);
  let r = tr.update([{ box: a, match: unk }, { box: b, match: unk }], 700);
  assert.equal(r.tracks.length, 2);
  r = tr.update([{ box: a, match: unk }, { box: b, match: unk }], 1400);
  assert.equal(r.tracks.find((t) => t.box[0] < 0.3).name, 'Ana');
  r = tr.update([{ box: a, match: unk }, { box: b, match: unk }], 2100);
  assert.equal(r.tracks.find((t) => t.box[0] < 0.3).name, null); // 3rd contradiction
  assert.equal(r.tracks.find((t) => t.box[0] > 0.5).unknown, true);
  const ids = new Set(r.tracks.map((t) => t.id));
  assert.equal(ids.size, 2);
});

test('detector output decoding + NMS + IoU', () => {
  // one confident cell at stride 32, row 2 col 3 of a 640 grid (20x20)
  const cells = 20 * 20;
  const outs = {};
  for (const s of [8, 16, 32]) {
    const n = (640 / s) ** 2;
    outs['cls_' + s] = new Float32Array(n);
    outs['obj_' + s] = new Float32Array(n);
    outs['bbox_' + s] = new Float32Array(n * 4);
    outs['kps_' + s] = new Float32Array(n * 10);
  }
  const i = 2 * 20 + 3;
  outs.cls_32[i] = 0.9; outs.obj_32[i] = 0.9;
  outs.bbox_32.set([0.5, 0.5, Math.log(2), Math.log(2.5)], i * 4);
  for (let k = 0; k < 5; k++) outs.kps_32.set([k * 0.1, 0.2], i * 10 + k * 2);
  // a duplicate neighbour cell: NMS must drop it
  outs.cls_32[i + 1] = 0.8; outs.obj_32[i + 1] = 0.8;
  outs.bbox_32.set([-0.5, 0.5, Math.log(2), Math.log(2.5)], (i + 1) * 4);
  const faces = M.decodeYunet(outs, 640, 640, 0.7, 0.3);
  assert.equal(cells > 0, true);
  assert.equal(faces.length, 1);
  const f = faces[0];
  assert.ok(Math.abs(f.box[2] - 64) < 1e-3 && Math.abs(f.box[3] - 80) < 1e-3);
  assert.ok(Math.abs(f.box[0] + f.box[2] / 2 - (3.5 * 32)) < 1e-3);
  assert.equal(f.lm.length, 5);
  assert.ok(Math.abs(M.iou([0, 0, 10, 10], [5, 0, 10, 10]) - 1 / 3) < 1e-6);
  assert.equal(M.iou([0, 0, 1, 1], [5, 5, 1, 1]), 0);
});

test('alignment: similarity transform recovers scale/rotation and warps the eyes onto the template', () => {
  // landmarks = template scaled x2.5, rotated 10 degrees, shifted
  const ang = (10 * Math.PI) / 180, k = 2.5;
  const lm = M.TEMPLATE.map(([x, y]) => [k * (Math.cos(ang) * x - Math.sin(ang) * y) + 120, k * (Math.sin(ang) * x + Math.cos(ang) * y) + 60]);
  const T = M.similarity(lm, M.TEMPLATE);
  assert.ok(Math.abs(Math.hypot(T.a, T.b) - 1 / k) < 1e-6);
  for (let i = 0; i < 5; i++) {
    const x = T.a * lm[i][0] - T.b * lm[i][1] + T.tx, y = T.b * lm[i][0] + T.a * lm[i][1] + T.ty;
    assert.ok(Math.hypot(x - M.TEMPLATE[i][0], y - M.TEMPLATE[i][1]) < 1e-6);
  }
  // paint a white dot on the source at the "nose" landmark: it must land at the template nose
  const w = 400, h = 300;
  const rgb = new Uint8Array(w * h * 3);
  const [nx, ny] = lm[2];
  for (let y = Math.round(ny) - 3; y <= Math.round(ny) + 3; y++) for (let x = Math.round(nx) - 3; x <= Math.round(nx) + 3; x++) rgb.fill(255, (y * w + x) * 3, (y * w + x) * 3 + 3);
  const out = M.alignFace(rgb, w, h, lm);
  assert.equal(out.length, 3 * 112 * 112);
  const tx = Math.round(M.TEMPLATE[2][0]), ty = Math.round(M.TEMPLATE[2][1]);
  assert.ok(out[ty * 112 + tx] > 200, 'nose dot at template position');
  assert.ok(out[10 * 112 + 10] < 5, 'elsewhere stays dark');
  assert.equal(M.similarity([[1, 1], [1, 1]], [[0, 0], [1, 1]]), null);
});

test('enrollment quality: one face, big enough, sharp, near-frontal', () => {
  const img = { w: 640, h: 480 };
  const good = { score: 0.93, box: [200, 100, 150, 190], lm: [[240, 170], [310, 170], [275, 205], [250, 245], [300, 245]] };
  assert.equal(M.assessEnrollment([good], img, 300).ok, true);
  assert.deepEqual(M.assessEnrollment([], img).reasons, ['no_face']);
  assert.deepEqual(M.assessEnrollment([good, good], img).reasons, ['many_faces']);
  assert.ok(M.assessEnrollment([{ ...good, box: [200, 100, 50, 60] }], img, 300).reasons.includes('too_small'));
  assert.ok(M.assessEnrollment([good], img, 10).reasons.includes('blurry'));
  assert.ok(M.assessEnrollment([{ ...good, score: 0.5 }], img, 300).reasons.includes('low_conf'));
  assert.ok(M.assessEnrollment([{ ...good, box: [-40, 100, 150, 190] }], img, 300).reasons.includes('cut_off'));
  const turned = { ...good, lm: [[240, 170], [310, 170], [315, 205], [250, 245], [300, 245]] };
  assert.ok(M.assessEnrollment([turned], img, 300).reasons.includes('turned'));
  const tilted = { ...good, lm: [[240, 150], [310, 200], [275, 205], [250, 245], [300, 245]] };
  assert.ok(M.assessEnrollment([tilted], img, 300).reasons.includes('tilted'));
  const bad = M.assessEnrollment([{ ...good, box: [200, 100, 50, 60] }], img, 300);
  assert.ok(bad.messages[0].length > 10, 'Indonesian message present');
  assert.ok(Math.abs(M.yawOf(good.lm)) < 0.05);
});

test('sharpness: flat crop scores ~0, textured crop scores high', () => {
  const flat = new Float32Array(3 * 112 * 112).fill(128);
  assert.ok(M.sharpness(flat) < 1);
  const tex = new Float32Array(3 * 112 * 112);
  for (let i = 0; i < tex.length; i++) tex[i] = (i * 7919) % 2 ? 230 : 20;
  assert.ok(M.sharpness(tex) > 1000);
});

test('motion signal payload: backward compatible, names only, capped', () => {
  const base = { phase: 'start', id: 7, score: 4.2, source: 'server', ts: 1 };
  const p0 = M.motionPayload(base, [], 0);
  assert.deepEqual(p0, { ...base, people: [], unknown: 0 });
  const p1 = M.motionPayload({ ...base, phase: 'end', duration: 12 }, ['Ana', 'Ana', 'Budi', 5, ''], 2);
  assert.deepEqual(p1.people, ['Ana', 'Budi']);
  assert.equal(p1.unknown, 2);
  assert.equal(p1.duration, 12);
  assert.equal(p1.phase, 'end');
  assert.equal(M.motionPayload(base, Array.from({ length: 30 }, (_, i) => 'N' + i), 999).people.length, 12);
  assert.equal(M.motionPayload(base, undefined, -4).unknown, 0);
  assert.deepEqual(Object.keys(M.motionPayload(base, ['Ana'], 1)).sort(), ['id', 'people', 'phase', 'score', 'source', 'ts', 'unknown']);
});

function memFaces() {
  const db = new DatabaseSync(':memory:');
  const faces = createFaces({ db, root: ROOT, getSharp: () => require('sharp'), log: () => {} });
  return { db, faces };
}

test('whitelist store: names validated, limits, rename follows events, delete is real', () => {
  assert.equal(cleanName('  Ibu  Ani '), 'Ibu Ani');
  assert.equal(cleanName('<script>'), null);
  assert.equal(cleanName(''), null);
  assert.equal(cleanName('a'.repeat(41)), null);
  assert.equal(cleanName("D'Angelo"), "D'Angelo");

  const { db, faces } = memFaces();
  const a = faces.createPerson('Ana', 'keluarga');
  assert.equal(a.ok, true);
  assert.equal(faces.createPerson('ana', '').ok, false, 'case-insensitive duplicate');
  assert.equal(faces.createPerson('', '').ok, false);
  const b = faces.createPerson('Budi', '').person;
  // fake samples straight into the table
  const ins = db.prepare('INSERT INTO camera_face_embeddings (person_id, embedding, created) VALUES (?,?,?)');
  for (let i = 0; i < 3; i++) ins.run(a.person.id, M.embToBuffer(vec(100 + i)), Date.now());
  ins.run(b.id, M.embToBuffer(vec(200)), Date.now());
  assert.equal(faces.listPeople().find((p) => p.id === a.person.id).samples, 3);
  assert.deepEqual(Object.keys(faces.listPeople()[0]).sort(), ['created', 'hasThumb', 'id', 'name', 'note', 'samples'], 'no embedding in listings');

  let renamed = null;
  assert.equal(faces.updatePerson(b.id, { name: 'Ana' }).ok, false, 'name taken');
  const rn = faces.updatePerson(b.id, { name: 'Bayu' }, (o, n) => { renamed = [o, n]; });
  assert.equal(rn.ok, true);
  assert.deepEqual(renamed, ['Budi', 'Bayu']);

  let removed = null;
  const del = faces.deletePerson(a.person.id, (n) => { removed = n; });
  assert.equal(del.ok, true);
  assert.equal(removed, 'Ana');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM camera_face_embeddings WHERE person_id = ?').get(a.person.id).n, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM camera_people WHERE id = ?').get(a.person.id).n, 0);
  assert.equal(faces.deletePerson(999).ok, false);
});

test('events: people/unknown surface, filter by person, rename and delete rewrite history', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'camfaces-'));
  const db = new DatabaseSync(path.join(dir, 't.db'));
  const signals = [];
  const fakeFaces = {
    installed: () => true, isBusy: () => false, names: () => ['Ana'], peopleCount: () => 1, shutdown() {}, limits: {},
    listPeople: () => [], personThumb: () => null,
    recognize: async () => ({ w: 640, h: 360, whitelist: 1, dets: [{ box: [0.4, 0.3, 0.15, 0.25], score: 0.9, match: { known: false, score: 0.1, second: 0 } }] }),
  };
  const cam = createCamera({ db, root: dir, audit: () => {}, emitSignal: (k, p) => signals.push([k, p]), log: () => {}, faces: fakeFaces });
  const ins = db.prepare("INSERT INTO camera_events (ts, type, source, file, meta, bytes) VALUES (?, 'motion', 'server', ?, ?, 10)");
  ins.run(1000, 'rec/x/a.mp4', JSON.stringify({ people: ['Ana', 'Budi'], unknown: 1 }));
  ins.run(2000, 'rec/x/b.mp4', JSON.stringify({ people: ['Budi'] }));
  ins.run(3000, 'rec/x/c.mp4', JSON.stringify({}));
  const all = cam.listEvents({}).events;
  assert.equal(all.length, 3);
  const a = all.find((e) => e.hasFile && e.people && e.people.includes('Ana'));
  assert.deepEqual(a.people, ['Ana', 'Budi']);
  assert.equal(a.unknown, 1);
  assert.equal(cam.listEvents({ person: 'Budi' }).events.length, 2);
  assert.equal(cam.listEvents({ person: 'Ana' }).events.length, 1);
  assert.equal(cam.listEvents({ person: 'Nobody' }).events.length, 0);
  assert.equal(cam.listEvents({ unknown: true }).events.length, 1);
  assert.equal(cam.listEvents({ person: "x' OR 1=1 --" }).events.length, 0, 'filter is parameterised');
  const peek = (id) => JSON.parse(db.prepare('SELECT meta FROM camera_events WHERE id = ?').get(id).meta);
  assert.deepEqual(peek(1).people, ['Ana', 'Budi']);

  // browser frames: armed + unknown face confirmed on the 2nd judgement -> one signal with names only
  cam.updateSettings({ faces: true, faceAlertUnknown: true });
  const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(800, 1)]);
  const sid = 'a'.repeat(16);
  const r1 = await cam.faces.recognizeDevice({ userId: 1, sid, jpeg, armed: true });
  assert.equal(r1.ok, true);
  assert.equal(r1.faces[0].pending, true);
  assert.equal(signals.length, 0);
  const busy = await cam.faces.recognizeDevice({ userId: 1, sid, jpeg, armed: true });
  assert.equal(busy.busy, true, 'rate limited');
  await new Promise((r) => setTimeout(r, 500));
  const r2 = await cam.faces.recognizeDevice({ userId: 1, sid, jpeg, armed: true });
  assert.equal(r2.faces[0].unknown, true);
  assert.equal(r2.newUnknown, 1);
  assert.equal(signals.length, 1);
  assert.equal(signals[0][0], 'camera.motion');
  assert.deepEqual(signals[0][1].people, []);
  assert.equal(signals[0][1].unknown, 1);
  assert.equal(signals[0][1].phase, 'unknown');
  assert.equal(JSON.stringify(signals[0][1]).includes('emb'), false);
  // wrong user cannot reuse a session; recognition off -> refused
  assert.equal((await cam.faces.recognizeDevice({ userId: 2, sid, jpeg, armed: false })).ok, false);
  cam.updateSettings({ faces: false });
  assert.equal((await cam.faces.recognizeDevice({ userId: 1, sid, jpeg, armed: true })).status, 409);
  assert.equal((await cam.faces.recognizeDevice({ userId: 1, sid: 'zz', jpeg, armed: true })).ok, false);
  cam.shutdown();
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('rename / delete rewrite the names stored in past events (real manager)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'camfaces2-'));
  const db = new DatabaseSync(path.join(dir, 't.db'));
  const cam = createCamera({ db, root: dir, audit: () => {}, emitSignal: () => {}, log: () => {} });
  const ana = cam.faces.create('Ana', '').person;
  const budi = cam.faces.create('Budi', '').person;
  db.prepare("INSERT INTO camera_events (ts, type, source, file, meta, bytes) VALUES (1, 'motion', 'server', 'rec/x/a.mp4', ?, 1)").run(JSON.stringify({ people: ['Ana', 'Budi'], unknown: 1 }));
  const peek = () => JSON.parse(db.prepare('SELECT meta FROM camera_events WHERE id = 1').get().meta);
  assert.equal(cam.faces.update(ana.id, { name: 'Ani' }).ok, true);
  assert.deepEqual(peek().people, ['Ani', 'Budi']);
  assert.equal(cam.faces.remove(budi.id).ok, true);
  assert.deepEqual(peek().people, ['Ani']);
  assert.equal(cam.faces.remove(ana.id).ok, true);
  assert.equal(peek().people, undefined);
  assert.equal(peek().unknown, 1);
  assert.equal(cam.status().faces.people, 0);
  cam.shutdown();
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('settings: face fields validated and clamped', () => {
  const { cleanSettings, DEFAULTS } = require('../camera');
  assert.equal(DEFAULTS.faces, false, 'off until the owner enables it');
  const s = cleanSettings({ faces: true, faceThreshold: 5, faceAlertUnknown: 'yes' });
  assert.equal(s.faces, true);
  assert.equal(s.faceThreshold, 0.7);
  assert.equal(s.faceAlertUnknown, false, 'only literal true enables');
  assert.equal(cleanSettings({ faceThreshold: 0.01 }).faceThreshold, 0.3);
  assert.equal(cleanSettings({ faceThreshold: 'x' }).faceThreshold, DEFAULTS.faceThreshold);
});

const modelsOk = Object.values(MODELS).every((m) => { try { return fs.statSync(path.join(modelsDir(ROOT), m.file)).size === m.size; } catch { return false; } });

test('real detector + embedder: runs on a synthetic face-free image, enrollment refuses it, models freed', { skip: !modelsOk && 'models not installed' }, async () => {
  const sharp = require('sharp');
  const { db, faces } = memFaces();
  const blank = await sharp({ create: { width: 640, height: 360, channels: 3, background: { r: 90, g: 120, b: 150 } } }).jpeg().toBuffer();
  const r = await faces.analyze(blank, { maxSide: 640 });
  assert.equal(r.faces.length, 0);
  assert.equal(faces.isLoaded(), true);
  const person = faces.createPerson('Tes', '').person;
  const res = await faces.addSample(person.id, blank);
  assert.equal(res.ok, false);
  assert.deepEqual(res.reasons, ['no_face']);
  assert.equal(faces.getPerson(person.id).samples, 0);
  const rec = await faces.recognize(blank, { threshold: 0.45 });
  assert.deepEqual(rec.dets, []);
  await faces.free();
  assert.equal(faces.isLoaded(), false);
  faces.shutdown();
  db.close();
});

const photo = process.env.FACE_TEST_IMAGE;
test('real pipeline on FACE_TEST_IMAGE: stable embedding, same person matches, others do not', { skip: (!modelsOk || !photo || !fs.existsSync(photo)) && 'set FACE_TEST_IMAGE to a one-face photo' }, async () => {
  const sharp = require('sharp');
  const { db, faces } = memFaces();
  const img = fs.readFileSync(photo);
  const a = await faces.analyze(img, { maxSide: 640 });
  assert.equal(a.faces.length, 1);
  const variant = await sharp(img).modulate({ brightness: 0.75 }).blur(0.7).jpeg({ quality: 65 }).toBuffer();
  const b = await faces.analyze(variant, { maxSide: 640 });
  assert.ok(M.cosine(a.faces[0].emb, b.faces[0].emb) > 0.8);
  const p = faces.createPerson('Tes', '').person;
  assert.equal((await faces.addSample(p.id, img)).ok, true);
  const rec = await faces.recognize(variant, { threshold: 0.45 });
  assert.equal(rec.dets[0].match.known, true);
  assert.equal(rec.dets[0].match.name, 'Tes');
  faces.shutdown();
  db.close();
});
