'use strict';
// Local face recognition for the camera (no cloud): YuNet detector + SFace 128-d embeddings run with
// onnxruntime-node on the CPU. Models are verified (SHA-256), loaded lazily on first use and released
// again after an idle period, so an unused feature costs no RAM. Whitelist = SQLite tables
// camera_people / camera_face_embeddings. Embeddings and face crops never leave this process through
// any API (routes only get ids, names, counts and a small thumbnail through an authenticated route).
// See SECURITY.md for the honest limits.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { MODELS, modelsDir } = require('./camera-face-models');
const M = require('./camera-face-math');

// The YuNet ONNX has a fixed 640x640 input: images are letterboxed (padded right/bottom) into it.
const DET_SIDE = 640;
const IDLE_FREE_MS = 45 * 1000;
const MAX_PEOPLE = 20;
const MAX_SAMPLES = 10;
const NAME_RE = /^[\p{L}\p{N}][\p{L}\p{N} .'_-]{0,39}$/u;

const cleanName = (v) => {
  const s = typeof v === 'string' ? v.normalize('NFC').replace(/\s+/g, ' ').trim() : '';
  return NAME_RE.test(s) ? s : null;
};
const cleanNote = (v) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 120) : '');

function createFaces(deps) {
  const { db, root } = deps;
  const log = deps.log || (() => {});
  const getSharp = deps.getSharp;
  const DIR = modelsDir(root);

  db.exec(`
    CREATE TABLE IF NOT EXISTS camera_people (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      note TEXT NOT NULL DEFAULT '',
      created INTEGER NOT NULL,
      thumb BLOB
    );
    CREATE TABLE IF NOT EXISTS camera_face_embeddings (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      person_id INTEGER NOT NULL REFERENCES camera_people(id) ON DELETE CASCADE,
      embedding BLOB NOT NULL,
      created INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_face_emb_person ON camera_face_embeddings(person_id);
  `);

  // ------------------------------------------------------------------ models (lazy, freed when idle)
  let ort = null;
  let sessions = null;
  let loading = null;
  let verified = false;
  let idleTimer = null;
  let chain = Promise.resolve();
  let busy = 0;
  let gallery = null;

  const modelPath = (k) => path.join(DIR, MODELS[k].file);
  const installed = () => Object.keys(MODELS).every((k) => { try { return fs.statSync(modelPath(k)).size === MODELS[k].size; } catch (_) { return false; } });

  function verifyModels() {
    if (verified) return;
    for (const k of Object.keys(MODELS)) {
      const h = crypto.createHash('sha256').update(fs.readFileSync(modelPath(k))).digest('hex');
      if (h !== MODELS[k].sha256) throw new Error(`model ${k}: SHA-256 tidak cocok`);
    }
    verified = true;
  }

  async function load() {
    if (sessions) return sessions;
    if (loading) return loading;
    loading = (async () => {
      if (!installed()) throw new Error('Model wajah belum terpasang. Jalankan: node scripts/install-face-models.js');
      verifyModels();
      ort = ort || require('onnxruntime-node');
      const opt = { executionProviders: ['cpu'], graphOptimizationLevel: 'all', intraOpNumThreads: 2, interOpNumThreads: 1, enableCpuMemArena: false, logSeverityLevel: 3 };
      const [det, emb] = await Promise.all([
        ort.InferenceSession.create(modelPath('yunet'), opt),
        ort.InferenceSession.create(modelPath('sface'), opt),
      ]);
      sessions = { det, emb, detIn: det.inputNames[0], embIn: emb.inputNames[0] };
      return sessions;
    })().finally(() => { loading = null; });
    return loading;
  }

  async function free() {
    const s = sessions;
    sessions = null;
    gallery = null;
    if (!s) return;
    try { await s.det.release(); } catch (_) { /* ignore */ }
    try { await s.emb.release(); } catch (_) { /* ignore */ }
  }

  function touch() {
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = setTimeout(() => { if (!busy) void free(); else touch(); }, IDLE_FREE_MS);
    idleTimer.unref();
  }

  /** Serialise inference (one image at a time keeps CPU/RAM bounded). */
  function queue(fn) {
    busy++;
    const p = chain.then(fn, fn);
    chain = p.catch(() => {}).finally(() => { busy--; });
    return p;
  }

  // ------------------------------------------------------------------ pipeline
  async function decode(jpeg, maxSide) {
    const sharp = getSharp();
    if (!sharp) throw new Error('sharp tidak tersedia');
    const { data, info } = await sharp(jpeg, { failOn: 'none', limitInputPixels: 40e6 })
      .rotate()
      .resize({ width: maxSide, height: maxSide, fit: 'inside', withoutEnlargement: true })
      .removeAlpha()
      .toColourspace('srgb')
      .raw()
      .toBuffer({ resolveWithObject: true });
    return { rgb: data, w: info.width, h: info.height };
  }

  async function detect(s, img) {
    const scale = Math.min(1, DET_SIDE / Math.max(img.w, img.h));
    const dw = Math.max(32, Math.round(img.w * scale)), dh = Math.max(32, Math.round(img.h * scale));
    let src = img.rgb;
    if (scale < 1) {
      src = await getSharp()(img.rgb, { raw: { width: img.w, height: img.h, channels: 3 } }).resize(dw, dh, { fit: 'fill' }).raw().toBuffer();
    }
    const W = DET_SIDE, H = DET_SIDE;
    const input = new Float32Array(3 * W * H); // BGR planar, 0..255, zero padding right/bottom
    const plane = W * H;
    for (let y = 0; y < dh; y++) {
      for (let x = 0; x < dw; x++) {
        const i = (y * dw + x) * 3, o = y * W + x;
        input[o] = src[i + 2];
        input[plane + o] = src[i + 1];
        input[2 * plane + o] = src[i];
      }
    }
    const out = await s.det.run({ [s.detIn]: new ort.Tensor('float32', input, [1, 3, H, W]) });
    const raw = {};
    for (const k of Object.keys(out)) raw[k] = out[k].data;
    const inv = 1 / scale;
    return M.decodeYunet(raw, W, H, 0.7, 0.3).map((f) => ({
      box: f.box.map((v) => v * inv),
      score: f.score,
      lm: f.lm.map(([x, y]) => [x * inv, y * inv]),
    }));
  }

  async function embed(s, img, face) {
    const aligned = M.alignFace(img.rgb, img.w, img.h, face.lm);
    if (!aligned) return null;
    const out = await s.emb.run({ [s.embIn]: new ort.Tensor('float32', aligned, [1, 3, M.ALIGN, M.ALIGN]) });
    const v = out[s.emb.outputNames[0]].data;
    return { emb: M.normalize(v), sharp: M.sharpness(aligned), aligned };
  }

  /** Decode + detect (+ embed when `embeds`). Faces in image pixels. */
  function analyze(jpeg, { maxSide = 640, embeds = true } = {}) {
    return queue(async () => {
      const s = await load();
      touch();
      const img = await decode(jpeg, maxSide);
      const faces = await detect(s, img);
      faces.sort((a, b) => b.box[2] * b.box[3] - a.box[2] * a.box[3]);
      const list = faces.slice(0, 8);
      if (embeds) {
        for (const f of list) {
          if (f.score < 0.6) continue;
          const e = await embed(s, img, f);
          if (e) { f.emb = e.emb; f.sharp = e.sharp; f.crop = e.aligned; }
        }
      }
      return { w: img.w, h: img.h, rgb: img.rgb, faces: list };
    });
  }

  // ------------------------------------------------------------------ whitelist store
  function loadGallery() {
    if (gallery) return gallery;
    const people = db.prepare('SELECT id, name FROM camera_people ORDER BY id').all();
    const rows = db.prepare('SELECT person_id, embedding FROM camera_face_embeddings').all();
    const byId = new Map(people.map((p) => [Number(p.id), { personId: Number(p.id), name: p.name, embs: [] }]));
    for (const r of rows) {
      const e = M.bufferToEmb(r.embedding);
      const p = byId.get(Number(r.person_id));
      if (e && p && e.length === 128) p.embs.push(e);
    }
    gallery = [...byId.values()].filter((p) => p.embs.length);
    return gallery;
  }
  const invalidate = () => { gallery = null; };

  const peopleCount = () => Number(db.prepare('SELECT COUNT(*) AS n FROM camera_people').get().n);
  const names = () => db.prepare('SELECT name FROM camera_people').all().map((r) => r.name);

  function listPeople() {
    const rows = db.prepare(`SELECT p.id, p.name, p.note, p.created, (p.thumb IS NOT NULL) AS has_thumb,
        (SELECT COUNT(*) FROM camera_face_embeddings e WHERE e.person_id = p.id) AS samples
      FROM camera_people p ORDER BY p.name COLLATE NOCASE`).all();
    return rows.map((r) => ({ id: Number(r.id), name: r.name, note: r.note, created: Number(r.created), samples: Number(r.samples), hasThumb: !!r.has_thumb }));
  }

  const getPerson = (id) => listPeople().find((p) => p.id === Number(id)) || null;

  function createPerson(name, note) {
    const n = cleanName(name);
    if (!n) return { ok: false, error: 'Nama tidak valid (1-40 huruf/angka).' };
    if (peopleCount() >= MAX_PEOPLE) return { ok: false, error: `Maksimal ${MAX_PEOPLE} orang di daftar.` };
    if (names().some((x) => x.toLowerCase() === n.toLowerCase())) return { ok: false, error: 'Nama itu sudah ada di daftar.' };
    const r = db.prepare('INSERT INTO camera_people (name, note, created) VALUES (?,?,?)').run(n, cleanNote(note), Date.now());
    invalidate();
    return { ok: true, person: getPerson(Number(r.lastInsertRowid)) };
  }

  /** Rename / edit note. Names stored in past events follow the rename (callback). */
  function updatePerson(id, patch, onRenamed) {
    const p = getPerson(id);
    if (!p) return { ok: false, status: 404, error: 'Orang tidak ditemukan.' };
    let name = p.name;
    if (patch && 'name' in patch) {
      const n = cleanName(patch.name);
      if (!n) return { ok: false, status: 400, error: 'Nama tidak valid (1-40 huruf/angka).' };
      if (names().some((x) => x.toLowerCase() === n.toLowerCase() && x !== p.name)) return { ok: false, status: 409, error: 'Nama itu sudah ada di daftar.' };
      name = n;
    }
    const note = patch && 'note' in patch ? cleanNote(patch.note) : p.note;
    db.prepare('UPDATE camera_people SET name = ?, note = ? WHERE id = ?').run(name, note, p.id);
    invalidate();
    if (name !== p.name && onRenamed) onRenamed(p.name, name);
    return { ok: true, person: getPerson(p.id), renamed: name !== p.name };
  }

  /** Real deletion: rows, thumbnail and (secure_delete + WAL truncate) the freed pages. */
  function deletePerson(id, onDeleted) {
    const p = getPerson(id);
    if (!p) return { ok: false, status: 404, error: 'Orang tidak ditemukan.' };
    try { db.exec('PRAGMA secure_delete = ON'); } catch (_) { /* best effort */ }
    try {
      db.prepare('DELETE FROM camera_face_embeddings WHERE person_id = ?').run(p.id);
      db.prepare('DELETE FROM camera_people WHERE id = ?').run(p.id);
    } finally {
      try { db.exec('PRAGMA secure_delete = OFF'); } catch (_) { /* ignore */ }
    }
    try { db.exec('PRAGMA wal_checkpoint(TRUNCATE)'); } catch (_) { /* ignore */ }
    invalidate();
    if (onDeleted) onDeleted(p.name);
    return { ok: true, name: p.name, samples: p.samples };
  }

  function personThumb(id) {
    const r = db.prepare('SELECT thumb FROM camera_people WHERE id = ?').get(Number(id));
    return r && r.thumb ? Buffer.from(r.thumb) : null;
  }

  async function makeThumb(face, img) {
    const sharp = getSharp();
    const [x, y, w, h] = face.box;
    const pad = 0.35;
    const left = Math.max(0, Math.round(x - w * pad)), top = Math.max(0, Math.round(y - h * pad));
    const right = Math.min(img.w, Math.round(x + w * (1 + pad))), bottom = Math.min(img.h, Math.round(y + h * (1 + pad)));
    const side = Math.max(8, Math.min(right - left, bottom - top));
    return sharp(img.rgb, { raw: { width: img.w, height: img.h, channels: 3 } })
      .extract({ left, top, width: Math.min(side, img.w - left), height: Math.min(side, img.h - top) })
      .resize(96, 96, { fit: 'cover' })
      .jpeg({ quality: 72 })
      .toBuffer();
  }

  /**
   * Add one enrollment sample from a JPEG. -> {ok, reasons, messages, yaw, px, sharp, person?, error?}
   * Quality gate: exactly one face, large enough, sharp, near-frontal, consistent with earlier
   * samples of the same person and not confusable with someone else already in the list.
   */
  async function addSample(personId, jpeg) {
    const p = getPerson(personId);
    if (!p) return { ok: false, status: 404, error: 'Orang tidak ditemukan.', reasons: [], messages: [] };
    if (p.samples >= MAX_SAMPLES) return { ok: false, status: 409, error: `Maksimal ${MAX_SAMPLES} contoh per orang.`, reasons: [], messages: [] };
    let r;
    try { r = await analyze(jpeg, { maxSide: 960 }); } catch (e) {
      log('enroll analyze failed:', e && e.message);
      return { ok: false, status: 503, error: 'Pengenal wajah tidak bisa dijalankan.', reasons: [], messages: [] };
    }
    const f = r.faces.length === 1 ? r.faces[0] : null;
    const q = M.assessEnrollment(r.faces, { w: r.w, h: r.h }, f && f.sharp);
    if (!q.ok || !f || !f.emb) return { ...q, ok: false, status: 422, error: q.messages[0] || 'Wajah tidak bisa dipakai.' };

    const mine = db.prepare('SELECT embedding FROM camera_face_embeddings WHERE person_id = ?').all(p.id).map((x) => M.bufferToEmb(x.embedding)).filter(Boolean);
    if (mine.length >= 2 && M.personScore(f.emb, mine) < 0.3) {
      return { ...q, ok: false, status: 422, reasons: ['mismatch'], messages: [M.QUALITY_MSG.mismatch], error: M.QUALITY_MSG.mismatch };
    }
    const others = loadGallery().filter((g) => g.personId !== p.id);
    const clash = others.map((g) => ({ name: g.name, s: M.personScore(f.emb, g.embs) })).sort((a, b) => b.s - a.s)[0];
    if (clash && clash.s >= 0.55) {
      const msg = `${M.QUALITY_MSG.similar} (${clash.name})`;
      return { ...q, ok: false, status: 422, reasons: ['similar'], messages: [msg], error: msg };
    }
    db.prepare('INSERT INTO camera_face_embeddings (person_id, embedding, created) VALUES (?,?,?)').run(p.id, M.embToBuffer(f.emb), Date.now());
    if (!p.hasThumb || mine.length === 0) {
      try { db.prepare('UPDATE camera_people SET thumb = ? WHERE id = ?').run(await makeThumb(f, r), p.id); } catch (e) { log('thumb failed:', e && e.message); }
    }
    invalidate();
    return { ok: true, ...q, person: getPerson(p.id) };
  }

  /** Recognise every face in a JPEG against the whitelist. dets use normalised boxes. */
  async function recognize(jpeg, { threshold, maxSide = 640 } = {}) {
    const r = await analyze(jpeg, { maxSide });
    const g = loadGallery();
    const img = { w: r.w, h: r.h };
    const dets = r.faces.map((f) => {
      const judge = !!f.emb && M.judgeable(f, img);
      return {
        box: [f.box[0] / r.w, f.box[1] / r.h, f.box[2] / r.w, f.box[3] / r.h],
        score: f.score,
        match: judge && g.length ? M.matchEmbedding(f.emb, g, { threshold }) : judge ? { known: false, score: 0, second: -1 } : null,
      };
    });
    return { w: r.w, h: r.h, dets, whitelist: g.length };
  }

  function shutdown() {
    if (idleTimer) clearTimeout(idleTimer);
    void free();
  }

  return {
    installed, recognize, analyze, listPeople, getPerson, createPerson, updatePerson, deletePerson, personThumb, addSample,
    peopleCount, names, invalidate, shutdown, free,
    isBusy: () => busy > 0,
    isLoaded: () => !!sessions,
    limits: { MAX_PEOPLE, MAX_SAMPLES },
  };
}

module.exports = { createFaces, cleanName, cleanNote };
