'use strict';
// Motion detection primitives shared by the server (server/camera.js) and the browser source
// (src/app/camera, bundled client-side). Pure: no node or DOM APIs, so it is unit-tested
// (server/tests/camera.test.js) and runs identically in both places.
//
// Input is a greyscale frame (Uint8Array/Uint8ClampedArray, width*height). The detector keeps a
// running-average background, thresholds the per-pixel difference, honours include/exclude zones
// and reports the changed share of the active area, a bounding box and a coarse heat grid.

const GRID_W = 16;
const GRID_H = 9;

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

/** sensitivity 1..100 -> per-pixel grey threshold (higher sensitivity = smaller threshold). */
function thresholdFor(sensitivity) {
  return clamp(Math.round(44 - clamp(Number(sensitivity) || 0, 1, 100) * 0.38), 6, 44);
}

/**
 * zones: [{x,y,w,h, mode:'include'|'exclude'}] normalised 0..1. When at least one include zone
 * exists only those areas count; exclude zones are then removed. Returns {mask, active}.
 */
function buildMask(width, height, zones) {
  const mask = new Uint8Array(width * height);
  const list = Array.isArray(zones) ? zones.filter((z) => z && Number.isFinite(z.x + z.y + z.w + z.h)) : [];
  const includes = list.filter((z) => z.mode !== 'exclude');
  mask.fill(includes.length ? 0 : 1);
  const paint = (z, v) => {
    const x0 = clamp(Math.floor(z.x * width), 0, width);
    const y0 = clamp(Math.floor(z.y * height), 0, height);
    const x1 = clamp(Math.ceil((z.x + z.w) * width), 0, width);
    const y1 = clamp(Math.ceil((z.y + z.h) * height), 0, height);
    for (let y = y0; y < y1; y++) mask.fill(v, y * width + x0, y * width + x1);
  };
  for (const z of includes) paint(z, 1);
  for (const z of list) if (z.mode === 'exclude') paint(z, 0);
  let active = 0;
  for (let i = 0; i < mask.length; i++) active += mask[i];
  return { mask, active };
}

class MotionDetector {
  /**
   * @param {{width?:number,height?:number,sensitivity?:number,minArea?:number,zones?:any[],alpha?:number}} [o]
   * minArea = minimum changed share of the active area, in percent.
   */
  constructor(o = {}) {
    this.width = o.width || 160;
    this.height = o.height || 90;
    this.alpha = o.alpha || 0.06;
    this.bg = null;
    this.configure(o);
  }

  configure(o = {}) {
    if (o.sensitivity !== undefined) this.sensitivity = clamp(Number(o.sensitivity) || 60, 1, 100);
    if (this.sensitivity === undefined) this.sensitivity = 60;
    if (o.minArea !== undefined) this.minArea = clamp(Number(o.minArea) || 0.8, 0.05, 50);
    if (this.minArea === undefined) this.minArea = 0.8;
    if (o.zones !== undefined || !this.maskInfo) {
      this.maskInfo = buildMask(this.width, this.height, o.zones);
    }
    this.threshold = thresholdFor(this.sensitivity);
  }

  reset() {
    this.bg = null;
  }

  /**
   * @param {Uint8Array|Uint8ClampedArray} gray width*height luma
   * @returns {{score:number, hit:boolean, box:number[]|null, cells:Uint8Array, lighting:boolean}}
   *   score = changed percent of the active area (0..100); box = [x,y,w,h] normalised.
   */
  process(gray) {
    const n = this.width * this.height;
    const cells = new Uint8Array(GRID_W * GRID_H);
    if (!gray || gray.length < n) return { score: 0, hit: false, box: null, cells, lighting: false };
    if (!this.bg) {
      this.bg = new Float32Array(n);
      for (let i = 0; i < n; i++) this.bg[i] = gray[i];
      return { score: 0, hit: false, box: null, cells, lighting: false };
    }
    const { mask, active } = this.maskInfo;
    const bg = this.bg;
    const T = this.threshold;
    const w = this.width;
    const cw = w / GRID_W;
    const ch = this.height / GRID_H;
    let changed = 0;
    let x0 = w, y0 = this.height, x1 = -1, y1 = -1;
    for (let i = 0; i < n; i++) {
      const d = gray[i] - bg[i];
      if (mask[i] && (d > T || d < -T)) {
        changed++;
        const x = i % w;
        const y = (i - x) / w;
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
        const c = Math.floor(y / ch) * GRID_W + Math.floor(x / cw);
        if (cells[c] < 255) cells[c]++;
      }
    }
    const frac = active > 0 ? changed / active : 0;
    // Global brightness jump (auto exposure, light switch): not motion. Re-base the background.
    if (frac > 0.6) {
      for (let i = 0; i < n; i++) bg[i] = gray[i];
      return { score: 0, hit: false, box: null, cells: new Uint8Array(GRID_W * GRID_H), lighting: true };
    }
    const hit = frac * 100 >= this.minArea;
    // Slow adaptation while something moves so a person standing still is not absorbed instantly.
    const a = hit ? this.alpha * 0.25 : this.alpha;
    for (let i = 0; i < n; i++) bg[i] += (gray[i] - bg[i]) * a;
    const box = hit && x1 >= x0 ? [x0 / w, y0 / this.height, (x1 - x0 + 1) / w, (y1 - y0 + 1) / this.height] : null;
    return { score: Math.round(frac * 1000) / 10, hit, box, cells, lighting: false };
  }
}

/**
 * Debounce / hysteresis around per-frame hits. update(hit, nowMs) -> 'start' | 'end' | null.
 * Start after `hitsToStart` consecutive hits; end when no hit for `postRollMs` (the rolling
 * post-roll). `active` and `lastHitAt` are readable.
 */
class MotionGate {
  constructor(o = {}) {
    this.hitsToStart = Math.max(1, o.hitsToStart || 2);
    this.postRollMs = Math.max(0, o.postRollMs ?? 6000);
    this.active = false;
    this.streak = 0;
    this.lastHitAt = 0;
  }

  update(hit, now) {
    if (hit) {
      this.lastHitAt = now;
      this.streak++;
      if (!this.active && this.streak >= this.hitsToStart) {
        this.active = true;
        return 'start';
      }
      return null;
    }
    this.streak = 0;
    if (this.active && now - this.lastHitAt >= this.postRollMs) {
      this.active = false;
      return 'end';
    }
    return null;
  }

  reset() {
    this.active = false;
    this.streak = 0;
    this.lastHitAt = 0;
  }
}

module.exports = { MotionDetector, MotionGate, buildMask, thresholdFor, GRID_W, GRID_H };
