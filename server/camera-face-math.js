'use strict';
// Pure face-recognition logic (no I/O, no onnx): YuNet output decoding, landmark alignment,
// enrollment quality checks, whitelist matching (cosine + margin) and the IoU tracker that keeps
// labels stable. Unit-tested in server/tests/camera-faces.test.js.

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

// ArcFace/SFace 112x112 template: right eye, left eye, nose, right mouth corner, left mouth corner
// (YuNet lists them in the same order, "right" = the subject's right = image left).
const TEMPLATE = [
  [38.2946, 51.6963],
  [73.5318, 51.5014],
  [56.0252, 71.7366],
  [41.5493, 92.3655],
  [70.7299, 92.2041],
];
const ALIGN = 112;

// ------------------------------------------------------------------ vectors
function normalize(v) {
  let s = 0;
  for (let i = 0; i < v.length; i++) s += v[i] * v[i];
  const n = Math.sqrt(s) || 1;
  const out = new Float32Array(v.length);
  for (let i = 0; i < v.length; i++) out[i] = v[i] / n;
  return out;
}

/** Cosine similarity of two vectors (any length-equal numeric arrays). */
function cosine(a, b) {
  if (!a || !b || a.length !== b.length || !a.length) return -1;
  let d = 0, x = 0, y = 0;
  for (let i = 0; i < a.length; i++) { d += a[i] * b[i]; x += a[i] * a[i]; y += b[i] * b[i]; }
  return d / (Math.sqrt(x * y) || 1);
}

/** float32 vector <-> Buffer (SQLite BLOB). */
const embToBuffer = (v) => Buffer.from(v.buffer, v.byteOffset, v.byteLength);
function bufferToEmb(buf) {
  if (!buf || buf.length % 4) return null;
  const copy = new Uint8Array(buf.length);
  copy.set(buf);
  return new Float32Array(copy.buffer);
}

// ------------------------------------------------------------------ detector output
function iou(a, b) {
  const x1 = Math.max(a[0], b[0]), y1 = Math.max(a[1], b[1]);
  const x2 = Math.min(a[0] + a[2], b[0] + b[2]), y2 = Math.min(a[1] + a[3], b[1] + b[3]);
  const inter = Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
  const u = a[2] * a[3] + b[2] * b[3] - inter;
  return u > 0 ? inter / u : 0;
}

/** boxes: [{box:[x,y,w,h], score}] -> kept subset (greedy NMS, best first). */
function nms(boxes, thr = 0.3) {
  const sorted = boxes.slice().sort((p, q) => q.score - p.score);
  const keep = [];
  for (const b of sorted) if (keep.every((k) => iou(k.box, b.box) < thr)) keep.push(b);
  return keep;
}

/**
 * Decode YuNet (2023mar) raw outputs for an input of inW x inH (multiples of 32).
 * outs: {cls_8,cls_16,cls_32,obj_*,bbox_*,kps_*} -> Float32Array-likes (leading batch dim of 1).
 * Returns [{box:[x,y,w,h], score, lm:[[x,y]x5]}] in input pixels.
 */
function decodeYunet(outs, inW, inH, scoreThr = 0.7, nmsThr = 0.3) {
  const found = [];
  for (const s of [8, 16, 32]) {
    const cols = Math.floor(inW / s), rows = Math.floor(inH / s);
    const cls = outs['cls_' + s], obj = outs['obj_' + s], bb = outs['bbox_' + s], kp = outs['kps_' + s];
    if (!cls || !obj || !bb || !kp) continue;
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const i = r * cols + c;
        const score = Math.sqrt(clamp(cls[i], 0, 1) * clamp(obj[i], 0, 1));
        if (!(score >= scoreThr)) continue;
        const cx = (c + bb[i * 4]) * s, cy = (r + bb[i * 4 + 1]) * s;
        const w = Math.exp(bb[i * 4 + 2]) * s, h = Math.exp(bb[i * 4 + 3]) * s;
        const lm = [];
        for (let n = 0; n < 5; n++) lm.push([(kp[i * 10 + n * 2] + c) * s, (kp[i * 10 + n * 2 + 1] + r) * s]);
        found.push({ box: [cx - w / 2, cy - h / 2, w, h], score, lm });
      }
    }
  }
  return nms(found, nmsThr);
}

// ------------------------------------------------------------------ alignment
/** Least-squares similarity transform src->dst (scale+rotation+translation, no reflection). */
function similarity(src, dst) {
  const n = src.length;
  let mx = 0, my = 0, qx = 0, qy = 0;
  for (let i = 0; i < n; i++) { mx += src[i][0]; my += src[i][1]; qx += dst[i][0]; qy += dst[i][1]; }
  mx /= n; my /= n; qx /= n; qy /= n;
  let num1 = 0, num2 = 0, den = 0;
  for (let i = 0; i < n; i++) {
    const sx = src[i][0] - mx, sy = src[i][1] - my, dx = dst[i][0] - qx, dy = dst[i][1] - qy;
    num1 += sx * dx + sy * dy;
    num2 += sx * dy - sy * dx;
    den += sx * sx + sy * sy;
  }
  if (den < 1e-9) return null;
  const a = num1 / den, b = num2 / den;
  return { a, b, tx: qx - (a * mx - b * my), ty: qy - (b * mx + a * my) };
}

/**
 * Warp the face to 112x112 RGB, planar (CHW) float32 0..255, the layout SFace expects.
 * rgb: interleaved RGB bytes of the w x h image; lm: 5 landmarks in the same pixel space.
 */
function alignFace(rgb, w, h, lm) {
  const T = similarity(lm, TEMPLATE);
  if (!T) return null;
  const det = T.a * T.a + T.b * T.b;
  const out = new Float32Array(3 * ALIGN * ALIGN);
  const plane = ALIGN * ALIGN;
  for (let y = 0; y < ALIGN; y++) {
    for (let x = 0; x < ALIGN; x++) {
      const ux = x - T.tx, uy = y - T.ty;
      const sx = (T.a * ux + T.b * uy) / det, sy = (-T.b * ux + T.a * uy) / det;
      const x0 = Math.floor(sx), y0 = Math.floor(sy);
      const fx = sx - x0, fy = sy - y0;
      const o = y * ALIGN + x;
      for (let ch = 0; ch < 3; ch++) {
        const px = (xx, yy) => (xx < 0 || yy < 0 || xx >= w || yy >= h ? 0 : rgb[(yy * w + xx) * 3 + ch]);
        const v = px(x0, y0) * (1 - fx) * (1 - fy) + px(x0 + 1, y0) * fx * (1 - fy) + px(x0, y0 + 1) * (1 - fx) * fy + px(x0 + 1, y0 + 1) * fx * fy;
        out[ch * plane + o] = v;
      }
    }
  }
  return out;
}

/** Variance of the Laplacian of the grey version of an aligned (CHW) crop: a cheap sharpness score. */
function sharpness(chw) {
  const n = ALIGN, plane = n * n;
  const g = new Float32Array(plane);
  for (let i = 0; i < plane; i++) g[i] = chw[i] * 0.299 + chw[plane + i] * 0.587 + chw[2 * plane + i] * 0.114;
  let sum = 0, sum2 = 0, cnt = 0;
  // inner area only: the corners of the warped crop are mostly background/black border
  for (let y = 18; y < n - 18; y++) {
    for (let x = 18; x < n - 18; x++) {
      const l = g[(y - 1) * n + x] + g[(y + 1) * n + x] + g[y * n + x - 1] + g[y * n + x + 1] - 4 * g[y * n + x];
      sum += l; sum2 += l * l; cnt++;
    }
  }
  const mean = sum / cnt;
  return sum2 / cnt - mean * mean;
}

// ------------------------------------------------------------------ quality
/** Horizontal head turn from landmarks: ~0 frontal, +/-0.5 strongly turned (image coordinates). */
function yawOf(lm) {
  const [re, le, nose] = lm;
  const eyeDist = Math.hypot(le[0] - re[0], le[1] - re[1]) || 1;
  return ((nose[0] - (re[0] + le[0]) / 2) / eyeDist);
}

/** Roll in degrees from the eye line. */
const rollOf = (lm) => (Math.atan2(lm[1][1] - lm[0][1], lm[1][0] - lm[0][0]) * 180) / Math.PI;

const QUALITY = { minScore: 0.8, minPx: 80, minSharp: 50, maxYaw: 0.42, maxRoll: 28 };

/**
 * Enrollment gate for ONE detection list. img: {w,h} of the analysed image (pixels).
 * -> {ok, reasons:[codes], messages:[Indonesian], yaw, px, sharp}
 */
function assessEnrollment(faces, img, sharpVal) {
  const reasons = [];
  if (!faces.length) reasons.push('no_face');
  else if (faces.length > 1) reasons.push('many_faces');
  let yaw = 0, px = 0;
  if (faces.length === 1) {
    const f = faces[0];
    px = Math.min(f.box[2], f.box[3]);
    yaw = yawOf(f.lm);
    if (f.score < QUALITY.minScore) reasons.push('low_conf');
    if (px < QUALITY.minPx) reasons.push('too_small');
    const [x, y, w, h] = f.box;
    if (x < -0.02 * img.w || y < -0.02 * img.h || x + w > 1.02 * img.w || y + h > 1.02 * img.h) reasons.push('cut_off');
    if (Math.abs(yaw) > QUALITY.maxYaw) reasons.push('turned');
    if (Math.abs(rollOf(f.lm)) > QUALITY.maxRoll) reasons.push('tilted');
    if (sharpVal !== undefined && sharpVal < QUALITY.minSharp) reasons.push('blurry');
  }
  return { ok: reasons.length === 0, reasons, messages: reasons.map((r) => QUALITY_MSG[r] || r), yaw: Math.round(yaw * 100) / 100, px: Math.round(px), sharp: sharpVal === undefined ? undefined : Math.round(sharpVal) };
}

const QUALITY_MSG = {
  no_face: 'Wajah tidak terlihat. Hadap kamera dengan cahaya cukup.',
  many_faces: 'Ada lebih dari satu wajah. Pastikan hanya satu orang di gambar.',
  low_conf: 'Wajah kurang jelas. Perbaiki pencahayaan.',
  too_small: 'Wajah terlalu kecil. Dekatkan wajah ke kamera.',
  cut_off: 'Wajah terpotong di tepi gambar.',
  turned: 'Wajah terlalu menoleh. Hadap lebih lurus ke kamera.',
  tilted: 'Kepala terlalu miring. Tegakkan kepala.',
  blurry: 'Gambar buram. Tahan kamera/wajah diam dan perbaiki cahaya.',
  similar: 'Wajah ini sangat mirip dengan orang lain di daftar.',
  mismatch: 'Wajah ini berbeda dari contoh orang ini sebelumnya.',
};

// ------------------------------------------------------------------ matching
const MATCH = { threshold: 0.45, margin: 0.08, strongDelta: 0.12, minThreshold: 0.3, maxThreshold: 0.7 };

/** Per-person score = mean of the best two sample similarities (one lucky sample cannot decide alone). */
function personScore(emb, samples) {
  const sims = samples.map((s) => cosine(emb, s)).sort((a, b) => b - a);
  if (!sims.length) return -1;
  const k = Math.min(2, sims.length);
  let t = 0;
  for (let i = 0; i < k; i++) t += sims[i];
  return t / k;
}

/**
 * gallery: [{personId, name, embs:[Float32Array]}]. -> {known, personId?, name?, score, second, strong}
 * Known only if the best person reaches `threshold` AND beats the runner-up person by `margin`.
 */
function matchEmbedding(emb, gallery, opt = {}) {
  const threshold = clamp(Number(opt.threshold) || MATCH.threshold, MATCH.minThreshold, MATCH.maxThreshold);
  const margin = opt.margin ?? MATCH.margin;
  let best = null, bestScore = -1, second = -1;
  for (const p of gallery) {
    const s = personScore(emb, p.embs);
    if (s > bestScore) { second = bestScore; bestScore = s; best = p; }
    else if (s > second) second = s;
  }
  const round = (v) => Math.round(v * 1000) / 1000;
  if (!best || bestScore < threshold || (second > -1 && bestScore - second < margin)) {
    return { known: false, score: round(Math.max(bestScore, -1)), second: round(second) };
  }
  return { known: true, personId: best.personId, name: best.name, score: round(bestScore), second: round(second), strong: bestScore >= threshold + MATCH.strongDelta };
}

/** Faces too small / unsure give unreliable embeddings: do not judge them (neither known nor unknown). */
function judgeable(face, img) {
  return face.score >= 0.75 && Math.min(face.box[2], face.box[3]) >= Math.max(40, img.w * 0.065);
}

// ------------------------------------------------------------------ tracker
/**
 * IoU tracker on normalised boxes with identity smoothing:
 *  - a name is shown after 2 agreeing matches (or 1 strong), and kept until 3 contradicting ones;
 *  - "unknown" needs 2 consecutive unknown judgements (no flicker, no one-frame false alarms);
 *  - a lost track is kept for graceMs so labels do not blink.
 */
class FaceTracker {
  constructor(o = {}) {
    this.iouMin = o.iouMin ?? 0.2;
    this.graceMs = o.graceMs ?? 1500;
    this.confirmKnown = o.confirmKnown ?? 2;
    this.confirmUnknown = o.confirmUnknown ?? 2;
    this.dropAfter = o.dropAfter ?? 3;
    this.tracks = [];
    this.seq = 0;
  }

  reset() { this.tracks = []; }

  /** dets: [{box:[x,y,w,h], match: matchEmbedding()-result | null}] -> {tracks, newKnown, newUnknown} */
  update(dets, now) {
    const pairs = [];
    this.tracks.forEach((t, ti) => dets.forEach((d, di) => { const v = iou(t.box, d.box); if (v >= this.iouMin) pairs.push([v, ti, di]); }));
    pairs.sort((a, b) => b[0] - a[0]);
    const usedT = new Set(), usedD = new Set();
    const newKnown = [], newUnknown = [];
    for (const [, ti, di] of pairs) {
      if (usedT.has(ti) || usedD.has(di)) continue;
      usedT.add(ti); usedD.add(di);
      this.#observe(this.tracks[ti], dets[di], now, newKnown, newUnknown);
    }
    dets.forEach((d, di) => {
      if (usedD.has(di)) return;
      const t = { id: ++this.seq, box: d.box.slice(), known: false, personId: null, name: null, score: 0, unknown: false, cand: null, unknownStreak: 0, contra: 0, lastSeen: now, firstSeen: now, announcedKnown: false, announcedUnknown: false };
      this.tracks.push(t);
      this.#observe(t, d, now, newKnown, newUnknown, true);
    });
    this.tracks = this.tracks.filter((t) => now - t.lastSeen <= this.graceMs);
    return {
      tracks: this.tracks.map((t) => ({ id: t.id, box: t.box, name: t.known ? t.name : null, personId: t.known ? t.personId : null, known: t.known, unknown: t.unknown, pending: !t.known && !t.unknown, score: t.score, stale: t.lastSeen !== now })),
      newKnown, newUnknown,
    };
  }

  #observe(t, d, now, newKnown, newUnknown, fresh) {
    if (!fresh) {
      const k = 0.6; // smooth box motion
      for (let i = 0; i < 4; i++) t.box[i] = t.box[i] + (d.box[i] - t.box[i]) * k;
    }
    t.lastSeen = now;
    const m = d.match;
    if (!m) return; // not judgeable: keep whatever we know
    if (m.known) {
      if (t.known && t.personId === m.personId) { t.contra = 0; t.score = m.score; return; }
      if (t.known) { if (++t.contra < this.dropAfter) return; t.known = false; t.cand = null; }
      t.unknownStreak = 0;
      if (t.cand && t.cand.personId === m.personId) t.cand.n++; else t.cand = { personId: m.personId, name: m.name, n: 1 };
      if (t.cand.n >= this.confirmKnown || m.strong) {
        t.known = true; t.personId = m.personId; t.name = m.name; t.score = m.score; t.unknown = false; t.contra = 0; t.cand = null;
        if (!t.announcedKnown) { t.announcedKnown = true; newKnown.push({ id: t.id, personId: t.personId, name: t.name }); }
      }
      return;
    }
    // unknown judgement
    if (t.known) {
      if (++t.contra >= this.dropAfter) { t.known = false; t.cand = null; t.contra = 0; t.unknownStreak = 0; }
      return;
    }
    t.cand = null;
    t.score = m.score;
    if (++t.unknownStreak >= this.confirmUnknown) {
      t.unknown = true;
      if (!t.announcedUnknown) { t.announcedUnknown = true; newUnknown.push({ id: t.id }); }
    }
  }
}

/**
 * Payload of the `camera.motion` signal. Backward compatible: the original fields stay, `people` (names only,
 * max 12) and `unknown` (count) are added. Never contains images or embeddings.
 */
function motionPayload(base, people, unknown) {
  const names = [...new Set((people || []).filter((n) => typeof n === 'string' && n))].slice(0, 12);
  return { ...base, people: names, unknown: Math.max(0, Math.min(20, Math.round(Number(unknown) || 0))) };
}

module.exports = {
  motionPayload,
  TEMPLATE, ALIGN, QUALITY, QUALITY_MSG, MATCH, FaceTracker,
  normalize, cosine, embToBuffer, bufferToEmb, iou, nms, decodeYunet, similarity, alignFace, sharpness,
  yawOf, rollOf, assessEnrollment, personScore, matchEmbedding, judgeable, clamp,
};
