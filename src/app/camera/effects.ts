// Client-side camera effects. Each effect draws one frame of `src` (an <img> MJPEG feed or a <video>)
// onto a 2D canvas. Pixel-heavy effects work on a small "work" canvas (<= 360-480 px wide) and are
// scaled up, so they stay cheap on an 8 GB laptop or a phone; the rest use GPU-friendly drawImage.
// Effects keep their own temporal state, so one instance per canvas (stage + each carousel thumbnail).

import { ct, ctag } from './lang';
import type { MessageKey } from '@/lib/i18n/core';
export type EffectId = 'normal' | 'night' | 'thermal' | 'glitch' | 'pixel' | 'cinema' | 'ghost' | 'neon' | 'kaleido' | 'privacy';

export interface EffectEnv {
  /** performance.now() in ms */
  t: number;
  /** ms since the previous draw of this instance */
  dt: number;
  /** 0..1 live motion energy (drives glitch / pixel intensity) */
  energy: number;
  reduced: boolean;
  /** 16x9 motion cells from the client detector (privacy effect) */
  cells: Uint8Array | null;
}

export interface Effect {
  draw(ctx: CanvasRenderingContext2D, src: CanvasImageSource, w: number, h: number, env: EffectEnv): void;
}

export const EFFECT_LIST: { id: EffectId; label: MessageKey; hint: MessageKey }[] = [
  { id: 'normal', label: 'camera.fx.normal', hint: 'camera.fx.normal_h' },
  { id: 'night', label: 'camera.fx.night', hint: 'camera.fx.night_h' },
  { id: 'thermal', label: 'camera.fx.thermal', hint: 'camera.fx.thermal_h' },
  { id: 'glitch', label: 'camera.fx.glitch', hint: 'camera.fx.glitch_h' },
  { id: 'pixel', label: 'camera.fx.pixel', hint: 'camera.fx.pixel_h' },
  { id: 'cinema', label: 'camera.fx.cinema', hint: 'camera.fx.cinema_h' },
  { id: 'ghost', label: 'camera.fx.ghost', hint: 'camera.fx.ghost_h' },
  { id: 'neon', label: 'camera.fx.neon', hint: 'camera.fx.neon_h' },
  { id: 'kaleido', label: 'camera.fx.kaleido', hint: 'camera.fx.kaleido_h' },
  { id: 'privacy', label: 'camera.fx.privacy', hint: 'camera.fx.privacy_h' },
];

const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);

class Work {
  c: HTMLCanvasElement;
  x: CanvasRenderingContext2D;
  w = 0;
  h = 0;
  constructor() {
    this.c = document.createElement('canvas');
    this.x = this.c.getContext('2d', { willReadFrequently: true })!;
  }
  fit(w: number, h: number, maxW: number) {
    const s = Math.min(1, maxW / Math.max(1, w));
    const nw = Math.max(2, Math.round(w * s));
    const nh = Math.max(2, Math.round(h * s));
    if (this.c.width !== nw || this.c.height !== nh) {
      this.c.width = nw;
      this.c.height = nh;
    }
    this.w = nw;
    this.h = nh;
    return this;
  }
  grab(src: CanvasImageSource) {
    this.x.drawImage(src, 0, 0, this.w, this.h);
    return this.x.getImageData(0, 0, this.w, this.h);
  }
  put(img: ImageData) {
    this.x.putImageData(img, 0, 0);
  }
}

function vignette(ctx: CanvasRenderingContext2D, w: number, h: number, strength: number) {
  const g = ctx.createRadialGradient(w / 2, h / 2, Math.min(w, h) * 0.35, w / 2, h / 2, Math.hypot(w, h) * 0.55);
  g.addColorStop(0, 'rgba(0,0,0,0)');
  g.addColorStop(1, `rgba(0,0,0,${strength})`);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, w, h);
}

function lutFrom(stops: [number, number, number, number][]): Uint8Array {
  const lut = new Uint8Array(256 * 3);
  for (let i = 0; i < 256; i++) {
    const v = i / 255;
    let k = 0;
    while (k < stops.length - 2 && v > stops[k + 1][0]) k++;
    const a = stops[k];
    const b = stops[k + 1];
    const f = clamp((v - a[0]) / (b[0] - a[0] || 1), 0, 1);
    lut[i * 3] = a[1] + (b[1] - a[1]) * f;
    lut[i * 3 + 1] = a[2] + (b[2] - a[2]) * f;
    lut[i * 3 + 2] = a[3] + (b[3] - a[3]) * f;
  }
  return lut;
}

const THERMAL = lutFrom([
  [0, 8, 0, 36],
  [0.2, 58, 0, 118],
  [0.42, 172, 20, 92],
  [0.62, 244, 72, 18],
  [0.82, 255, 192, 32],
  [1, 255, 255, 230],
]);

const NEON = lutFrom([
  [0, 239, 68, 68],
  [0.33, 236, 28, 140],
  [0.66, 124, 58, 237],
  [1, 34, 211, 238],
]);

const luma = (r: number, g: number, b: number) => r * 0.3 + g * 0.59 + b * 0.11;

// ---------------------------------------------------------------------------------------------
function normal(): Effect {
  return {
    draw(ctx, src, w, h) {
      ctx.drawImage(src, 0, 0, w, h);
    },
  };
}

function night(): Effect {
  const wk = new Work();
  let gain = 2;
  const gamma = new Uint8Array(256);
  for (let i = 0; i < 256; i++) gamma[i] = Math.min(255, 255 * Math.pow(i / 255, 0.72));
  return {
    draw(ctx, src, w, h, env) {
      wk.fit(w, h, 360);
      const img = wk.grab(src);
      const d = img.data;
      let sum = 0;
      let n = 0;
      for (let i = 0; i < d.length; i += 64) {
        sum += luma(d[i], d[i + 1], d[i + 2]);
        n++;
      }
      const target = clamp(120 / Math.max(8, sum / Math.max(1, n)), 1, 5);
      gain += (target - gain) * 0.08;
      const W = wk.w;
      for (let p = 0, i = 0; i < d.length; i += 4, p++) {
        const y = (p / W) | 0;
        let l = gamma[Math.min(255, (luma(d[i], d[i + 1], d[i + 2]) * gain) | 0)];
        l = clamp(l + (Math.random() - 0.5) * 30, 0, 255) * (y & 1 ? 0.8 : 1);
        d[i] = l * 0.16;
        d[i + 1] = l;
        d[i + 2] = l * 0.34;
      }
      wk.put(img);
      ctx.imageSmoothingEnabled = true;
      ctx.drawImage(wk.c, 0, 0, w, h);
      if (!env.reduced) {
        ctx.fillStyle = `rgba(40,255,110,${0.025 + 0.02 * Math.sin(env.t / 90)})`;
        ctx.fillRect(0, 0, w, h);
      }
      vignette(ctx, w, h, 0.7);
    },
  };
}

function thermal(): Effect {
  const wk = new Work();
  let lo = 40;
  let hi = 200;
  return {
    draw(ctx, src, w, h) {
      wk.fit(w, h, 320);
      const img = wk.grab(src);
      const d = img.data;
      let mn = 255;
      let mx = 0;
      for (let i = 0; i < d.length; i += 48) {
        const l = luma(d[i], d[i + 1], d[i + 2]);
        if (l < mn) mn = l;
        if (l > mx) mx = l;
      }
      lo += (mn - lo) * 0.1;
      hi += (Math.max(mx, lo + 40) - hi) * 0.1;
      const span = Math.max(30, hi - lo);
      for (let i = 0; i < d.length; i += 4) {
        const v = clamp((luma(d[i], d[i + 1], d[i + 2]) - lo) / span, 0, 1);
        const k = (v * 255) | 0;
        // contour lines every 1/14 of the range make it read as a heat map, not a tinted photo
        const band = (v * 14) % 1 < 0.07 ? 0.78 : 1;
        d[i] = THERMAL[k * 3] * band;
        d[i + 1] = THERMAL[k * 3 + 1] * band;
        d[i + 2] = THERMAL[k * 3 + 2] * band;
      }
      wk.put(img);
      ctx.imageSmoothingEnabled = true;
      ctx.drawImage(wk.c, 0, 0, w, h);
      vignette(ctx, w, h, 0.35);
    },
  };
}

function glitch(): Effect {
  const wk = new Work();
  let copy: Uint8ClampedArray | null = null;
  let nextBurst = 0;
  let burstUntil = 0;
  return {
    draw(ctx, src, w, h, env) {
      wk.fit(w, h, 480);
      const img = wk.grab(src);
      const d = img.data;
      if (!copy || copy.length !== d.length) copy = new Uint8ClampedArray(d.length);
      copy.set(d);
      const W = wk.w;
      const H = wk.h;
      const bursting = !env.reduced && env.t < burstUntil;
      if (!env.reduced && env.t > nextBurst) {
        burstUntil = env.t + 90 + Math.random() * 120;
        nextBurst = env.t + 600 + Math.random() * 1600 - env.energy * 500;
      }
      const base = env.reduced ? 2 : 2 + env.energy * 8 + (bursting ? 6 : 0);
      const dx = Math.round(base);
      for (let y = 0; y < H; y++) {
        const jitter = bursting && Math.random() < 0.06 ? Math.round((Math.random() - 0.5) * 24) : 0;
        for (let x = 0; x < W; x++) {
          const i = (y * W + x) * 4;
          const xr = clamp(x + dx + jitter, 0, W - 1);
          const xb = clamp(x - dx + jitter, 0, W - 1);
          d[i] = copy[(y * W + xr) * 4];
          d[i + 2] = copy[(y * W + xb) * 4 + 2];
        }
      }
      wk.put(img);
      ctx.imageSmoothingEnabled = true;
      ctx.drawImage(wk.c, 0, 0, w, h);
      if (bursting) {
        for (let k = 0; k < 4; k++) {
          const sy = Math.random() * h;
          const sh = Math.random() * h * 0.12 + 4;
          ctx.drawImage(ctx.canvas, 0, sy, w, sh, (Math.random() - 0.5) * w * 0.14, sy, w, sh);
        }
        ctx.fillStyle = 'rgba(239,68,68,0.10)';
        ctx.fillRect(0, Math.random() * h, w, 3 + Math.random() * 8);
      }
      ctx.fillStyle = 'rgba(0,0,0,0.16)';
      for (let y = 0; y < h; y += 4) ctx.fillRect(0, y, w, 1);
    },
  };
}

function pixel(): Effect {
  const small = document.createElement('canvas');
  const sx = small.getContext('2d')!;
  return {
    draw(ctx, src, w, h, env) {
      const block = Math.max(6, Math.round(w / (env.reduced ? 56 : 68 - env.energy * 28)));
      const sw = Math.max(2, Math.round(w / block));
      const sh = Math.max(2, Math.round(h / block));
      if (small.width !== sw || small.height !== sh) {
        small.width = sw;
        small.height = sh;
      }
      sx.drawImage(src, 0, 0, sw, sh);
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(small, 0, 0, w, h);
      ctx.imageSmoothingEnabled = true;
    },
  };
}

function cinema(): Effect {
  const noise = document.createElement('canvas');
  noise.width = 160;
  noise.height = 160;
  const nx = noise.getContext('2d')!;
  const nd = nx.createImageData(160, 160);
  for (let i = 0; i < nd.data.length; i += 4) {
    const v = Math.random() * 255;
    nd.data[i] = nd.data[i + 1] = nd.data[i + 2] = v;
    nd.data[i + 3] = 255;
  }
  nx.putImageData(nd, 0, 0);
  let pat: CanvasPattern | null = null;
  return {
    draw(ctx, src, w, h, env) {
      const hasFilter = 'filter' in ctx;
      if (hasFilter) ctx.filter = 'contrast(1.12) saturate(1.18) sepia(0.14)';
      ctx.drawImage(src, 0, 0, w, h);
      if (hasFilter) ctx.filter = 'none';
      // teal shadows / orange highlights
      const g = ctx.createLinearGradient(0, 0, 0, h);
      g.addColorStop(0, 'rgba(0,110,130,0.26)');
      g.addColorStop(1, 'rgba(255,140,60,0.2)');
      ctx.globalCompositeOperation = 'soft-light';
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, w, h);
      // film grain: a fixed noise tile jumping around
      pat = pat ?? ctx.createPattern(noise, 'repeat');
      if (pat) {
        ctx.save();
        const ox = env.reduced ? 0 : Math.random() * 160;
        const oy = env.reduced ? 0 : Math.random() * 160;
        ctx.translate(-ox, -oy);
        ctx.globalAlpha = 0.16;
        ctx.fillStyle = pat;
        ctx.fillRect(ox, oy, w, h);
        ctx.restore();
      }
      ctx.globalCompositeOperation = 'source-over';
      vignette(ctx, w, h, 0.5);
      const bar = Math.round(h * 0.125);
      ctx.fillStyle = '#000';
      ctx.fillRect(0, 0, w, bar);
      ctx.fillRect(0, h - bar, w, bar);
    },
  };
}

function ghost(): Effect {
  const wk = new Work();
  const acc = new Work();
  let primed = false;
  return {
    draw(ctx, src, w, h, env) {
      wk.fit(w, h, 320);
      acc.fit(w, h, 320);
      if (!primed) {
        acc.x.drawImage(src, 0, 0, acc.w, acc.h);
        primed = true;
      }
      const cur = wk.grab(src);
      const avg = acc.x.getImageData(0, 0, acc.w, acc.h);
      const d = cur.data;
      const a = avg.data;
      for (let i = 0; i < d.length; i += 4) {
        const diff = (Math.abs(d[i] - a[i]) + Math.abs(d[i + 1] - a[i + 1]) + Math.abs(d[i + 2] - a[i + 2])) / 3;
        const base = luma(d[i], d[i + 1], d[i + 2]) * 0.34;
        const trail = clamp((diff - 12) * 5, 0, 255);
        d[i] = Math.min(255, base + trail);
        d[i + 1] = Math.min(255, base * 0.85 + trail * 0.22);
        d[i + 2] = Math.min(255, base * 0.85 + trail * 0.18);
      }
      wk.put(cur);
      ctx.imageSmoothingEnabled = true;
      ctx.drawImage(wk.c, 0, 0, w, h);
      // slow exponential average = the "echo" the diff is measured against (time based, fps independent)
      acc.x.globalAlpha = 1 - Math.exp(-Math.min(200, env.dt) / 300);
      acc.x.drawImage(src, 0, 0, acc.w, acc.h);
      acc.x.globalAlpha = 1;
    },
  };
}

function neon(): Effect {
  const wk = new Work();
  const bloom = document.createElement('canvas');
  const bx = bloom.getContext('2d')!;
  let lum = new Uint8Array(0);
  return {
    draw(ctx, src, w, h, env) {
      wk.fit(w, h, 320);
      const img = wk.grab(src);
      const d = img.data;
      const W = wk.w;
      const H = wk.h;
      if (lum.length !== W * H) lum = new Uint8Array(W * H);
      for (let p = 0, i = 0; p < lum.length; p++, i += 4) lum[p] = luma(d[i], d[i + 1], d[i + 2]);
      const off = env.reduced ? 0 : (env.t / 30) | 0;
      for (let y = 0; y < H; y++) {
        const ym = Math.max(0, y - 1) * W;
        const yp = Math.min(H - 1, y + 1) * W;
        for (let x = 0; x < W; x++) {
          const xm = Math.max(0, x - 1);
          const xp = Math.min(W - 1, x + 1);
          const gx = lum[ym + xp] + 2 * lum[y * W + xp] + lum[yp + xp] - lum[ym + xm] - 2 * lum[y * W + xm] - lum[yp + xm];
          const gy = lum[yp + xm] + 2 * lum[yp + x] + lum[yp + xp] - lum[ym + xm] - 2 * lum[ym + x] - lum[ym + xp];
          const m = Math.min(255, (Math.abs(gx) + Math.abs(gy)) * 0.9);
          const c = ((((x / W) * 140 + off) | 0) & 255) * 3;
          const k = Math.pow(m / 255, 0.8);
          const i = (y * W + x) * 4;
          const base = lum[y * W + x] * 0.1;
          d[i] = Math.min(255, base + NEON[c] * k);
          d[i + 1] = Math.min(255, base + NEON[c + 1] * k);
          d[i + 2] = Math.min(255, base + NEON[c + 2] * k);
        }
      }
      wk.put(img);
      ctx.imageSmoothingEnabled = true;
      ctx.drawImage(wk.c, 0, 0, w, h);
      // bloom: a tiny copy scaled up with smoothing, added on top
      const bw = Math.max(8, Math.round(w / 14));
      const bh = Math.max(6, Math.round(h / 14));
      if (bloom.width !== bw || bloom.height !== bh) {
        bloom.width = bw;
        bloom.height = bh;
      }
      bx.drawImage(wk.c, 0, 0, bw, bh);
      ctx.globalCompositeOperation = 'lighter';
      ctx.globalAlpha = 0.8;
      ctx.drawImage(bloom, 0, 0, w, h);
      ctx.globalAlpha = 1;
      ctx.globalCompositeOperation = 'source-over';
    },
  };
}

function kaleido(): Effect {
  return {
    draw(ctx, src, w, h, env) {
      const n = 6;
      const a = (Math.PI * 2) / n;
      const cx = w / 2;
      const cy = h / 2;
      const R = Math.hypot(cx, cy) * 1.05;
      const ang = env.reduced ? 0 : env.t * 0.00011;
      ctx.fillStyle = '#000';
      ctx.fillRect(0, 0, w, h);
      for (let i = 0; i < n; i++) {
        ctx.save();
        ctx.translate(cx, cy);
        ctx.rotate(i * a + ang);
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.lineTo(R, 0);
        ctx.arc(0, 0, R, 0, a);
        ctx.closePath();
        ctx.clip();
        if (i % 2) {
          ctx.rotate(a / 2);
          ctx.scale(1, -1);
          ctx.rotate(-a / 2);
        }
        ctx.scale(1.35, 1.35);
        ctx.drawImage(src, -cx, -cy, w, h);
        ctx.restore();
      }
    },
  };
}

function privacy(): Effect {
  const small = document.createElement('canvas');
  const sx = small.getContext('2d')!;
  const level = new Float32Array(16 * 9);
  return {
    draw(ctx, src, w, h, env) {
      ctx.drawImage(src, 0, 0, w, h);
      const sw = Math.max(4, Math.round(w / 26));
      const sh = Math.max(3, Math.round(h / 26));
      if (small.width !== sw || small.height !== sh) {
        small.width = sw;
        small.height = sh;
      }
      const cells = env.cells;
      for (let i = 0; i < level.length; i++) level[i] *= 0.9;
      if (cells) {
        for (let cy = 0; cy < 9; cy++) {
          for (let cx = 0; cx < 16; cx++) {
            if (cells[cy * 16 + cx] > 3) {
              for (let dy = -1; dy <= 1; dy++) {
                for (let dx = -1; dx <= 1; dx++) {
                  const x = cx + dx;
                  const y = cy + dy;
                  if (x < 0 || y < 0 || x > 15 || y > 8) continue;
                  const v = dx === 0 && dy === 0 ? 1 : 0.7;
                  if (level[y * 16 + x] < v) level[y * 16 + x] = v;
                }
              }
            }
          }
        }
      }
      sx.drawImage(src, 0, 0, sw, sh);
      const cw = w / 16;
      const ch = h / 9;
      ctx.imageSmoothingEnabled = false;
      for (let i = 0; i < level.length; i++) {
        if (level[i] < 0.06) continue;
        const x = (i % 16) * cw;
        const y = Math.floor(i / 16) * ch;
        ctx.save();
        ctx.beginPath();
        ctx.rect(x, y, cw + 0.5, ch + 0.5);
        ctx.clip();
        ctx.globalAlpha = Math.min(1, level[i] * 1.3);
        ctx.drawImage(small, 0, 0, w, h);
        ctx.restore();
      }
      ctx.imageSmoothingEnabled = true;
      ctx.globalAlpha = 1;
    },
  };
}

const FACTORY: Record<EffectId, () => Effect> = { normal, night, thermal, glitch, pixel, cinema, ghost, neon, kaleido, privacy };

export function createEffect(id: EffectId): Effect {
  return FACTORY[id]();
}

// ---- overlays drawn after the effect (so they are part of recordings made "with effects") -------

export interface HudInfo {
  recording: boolean;
  recSec: number;
  label: string;
  score: number;
  armed: boolean;
  now: Date;
  t: number;
  reduced: boolean;
}

export function drawHud(ctx: CanvasRenderingContext2D, w: number, h: number, i: HudInfo) {
  const fs = Math.max(10, Math.round(w / 58));
  const pad = Math.round(fs * 1.1);
  const arm = fs * 2.2;
  ctx.save();
  ctx.lineWidth = Math.max(1.5, fs / 8);
  ctx.strokeStyle = 'rgba(255,255,255,0.7)';
  for (const [x, y, sx, sy] of [[pad, pad, 1, 1], [w - pad, pad, -1, 1], [pad, h - pad, 1, -1], [w - pad, h - pad, -1, -1]] as const) {
    ctx.beginPath();
    ctx.moveTo(x + sx * arm, y);
    ctx.lineTo(x, y);
    ctx.lineTo(x, y + sy * arm);
    ctx.stroke();
  }
  ctx.font = `600 ${fs}px "JetBrains Mono", Consolas, monospace`;
  ctx.textBaseline = 'top';
  ctx.shadowColor = 'rgba(0,0,0,0.8)';
  ctx.shadowBlur = 4;
  ctx.fillStyle = '#fff';
  const stamp = i.now.toLocaleString(ctag(), { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }).replace(/\./g, ':');
  ctx.textAlign = 'right';
  ctx.fillText(stamp, w - pad - arm * 0.5, pad + arm * 0.45);
  ctx.textAlign = 'left';
  if (i.recording) {
    const blink = i.reduced || Math.floor(i.t / 500) % 2 === 0;
    if (blink) {
      ctx.fillStyle = '#ef4444';
      ctx.beginPath();
      ctx.arc(pad + arm * 0.5 + fs * 0.45, pad + arm * 0.45 + fs * 0.55, fs * 0.45, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.fillStyle = '#fff';
    const mm = String(Math.floor(i.recSec / 60)).padStart(2, '0');
    const ss = String(Math.floor(i.recSec % 60)).padStart(2, '0');
    ctx.fillText(`REC ${mm}:${ss}`, pad + arm * 0.5 + fs * 1.3, pad + arm * 0.45);
  } else if (i.armed) {
    ctx.fillStyle = '#fca5a5';
    ctx.fillText('SIAGA', pad + arm * 0.5, pad + arm * 0.45);
  }
  ctx.fillStyle = 'rgba(255,255,255,0.85)';
  ctx.fillText(i.label.toUpperCase(), pad + arm * 0.5, h - pad - arm * 0.45 - fs);
  ctx.textAlign = 'right';
  ctx.fillText(ct()('camera.hud.motion', { n: i.score.toFixed(1) }), w - pad - arm * 0.5, h - pad - arm * 0.45 - fs);
  if (!i.reduced) {
    const y = ((i.t / 40) % (h + 40)) - 20;
    const g = ctx.createLinearGradient(0, y - 14, 0, y + 14);
    g.addColorStop(0, 'rgba(239,68,68,0)');
    g.addColorStop(0.5, 'rgba(239,68,68,0.10)');
    g.addColorStop(1, 'rgba(239,68,68,0)');
    ctx.shadowBlur = 0;
    ctx.fillStyle = g;
    ctx.fillRect(0, y - 14, w, 28);
  }
  ctx.restore();
}

let heatCanvas: HTMLCanvasElement | null = null;

/** Smooth heat layer from a 16x9 count grid (bilinear upscaling turns cells into soft blobs). */
export function drawHeat(ctx: CanvasRenderingContext2D, w: number, h: number, grid: number[], gw = 16, gh = 9) {
  let max = 1;
  for (const v of grid) if (v > max) max = v;
  if (!heatCanvas) heatCanvas = document.createElement('canvas');
  heatCanvas.width = gw;
  heatCanvas.height = gh;
  const hx = heatCanvas.getContext('2d')!;
  const img = hx.createImageData(gw, gh);
  for (let i = 0; i < grid.length; i++) {
    const v = Math.pow(grid[i] / max, 0.6);
    img.data[i * 4] = 239;
    img.data[i * 4 + 1] = 68 + 150 * Math.max(0, v - 0.55) * 2.2;
    img.data[i * 4 + 2] = 68 * (1 - v);
    img.data[i * 4 + 3] = Math.round(v * 215);
  }
  hx.putImageData(img, 0, 0);
  ctx.save();
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.globalAlpha = 0.85;
  ctx.drawImage(heatCanvas, 0, 0, w, h);
  ctx.restore();
}

export function drawBox(ctx: CanvasRenderingContext2D, w: number, h: number, box: number[], t: number, reduced: boolean) {
  const [bx, by, bw, bh] = box;
  const x = bx * w;
  const y = by * h;
  const ww = bw * w;
  const hh = bh * h;
  const L = Math.min(ww, hh, 36) * 0.35 + 6;
  ctx.save();
  ctx.strokeStyle = '#ef4444';
  ctx.lineWidth = Math.max(2, w / 360);
  ctx.shadowColor = 'rgba(239,68,68,0.9)';
  ctx.shadowBlur = reduced ? 0 : 8 + 4 * Math.sin(t / 160);
  for (const [cx, cy, sx, sy] of [[x, y, 1, 1], [x + ww, y, -1, 1], [x, y + hh, 1, -1], [x + ww, y + hh, -1, -1]] as const) {
    ctx.beginPath();
    ctx.moveTo(cx + sx * L, cy);
    ctx.lineTo(cx, cy);
    ctx.lineTo(cx, cy + sy * L);
    ctx.stroke();
  }
  ctx.restore();
}

// ---------------------------------------------------------------- face labels

export interface FaceDraw {
  x: number;
  y: number;
  w: number;
  h: number;
  name: string | null;
  known: boolean;
  unknown: boolean;
  pending: boolean;
}

function rr(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  if (typeof ctx.roundRect === 'function') ctx.roundRect(x, y, w, h, r);
  else ctx.rect(x, y, w, h);
}

/**
 * Rounded face box + name chip (known = black chip, unknown = red, undecided = ghost "..."). Drawn on
 * the effect canvas so it works with every effect and is part of snapshots/recordings. `box` is the
 * (already smoothed) normalised rectangle; sizes scale with the canvas so it looks the same zoomed.
 */
export function drawFace(ctx: CanvasRenderingContext2D, w: number, h: number, f: FaceDraw, alpha = 1) {
  const x = f.x * w, y = f.y * h, ww = f.w * w, hh = f.h * h;
  const u = Math.max(1, w / 640); // 1 unit = 1 px on a 640 px wide frame
  const color = f.known ? '#ffffff' : f.unknown ? '#ef4444' : 'rgba(255,255,255,0.65)';
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.lineWidth = 2.5 * u;
  ctx.strokeStyle = color;
  ctx.shadowColor = f.unknown ? 'rgba(239,68,68,0.85)' : 'rgba(0,0,0,0.55)';
  ctx.shadowBlur = 8 * u;
  if (f.pending) ctx.setLineDash([6 * u, 5 * u]);
  rr(ctx, x, y, ww, hh, Math.min(ww, hh) * 0.22);
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.shadowBlur = 0;

  const label = f.known && f.name ? f.name : f.unknown ? ct()('camera.hud.unknown') : ct()('camera.hud.identifying');
  const fs = Math.max(11, 13 * u);
  ctx.font = `600 ${fs}px system-ui, -apple-system, "Segoe UI", sans-serif`;
  const padX = 9 * u, ch = fs + 10 * u;
  const dot = f.known || f.unknown ? 7 * u : 0;
  const cw = Math.min(w - 8, ctx.measureText(label).width + padX * 2 + (dot ? dot + 5 * u : 0));
  let cx = Math.min(Math.max(4, x), Math.max(4, w - cw - 4));
  let cy = y - ch - 5 * u;
  if (cy < 4) cy = Math.min(h - ch - 4, y + hh + 5 * u); // no room above: put the chip under the face
  cx = Math.max(4, cx);
  ctx.fillStyle = f.known ? '#0a0a0a' : f.unknown ? '#dc2626' : 'rgba(10,10,10,0.55)';
  rr(ctx, cx, cy, cw, ch, ch / 2);
  ctx.fill();
  if (f.known) {
    ctx.fillStyle = '#ef4444';
    ctx.beginPath();
    ctx.arc(cx + padX + dot / 2 - 2 * u, cy + ch / 2, dot / 2, 0, Math.PI * 2);
    ctx.fill();
  } else if (f.unknown) {
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.arc(cx + padX + dot / 2 - 2 * u, cy + ch / 2, dot / 2, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.fillStyle = '#ffffff';
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  const tx = cx + padX + (dot ? dot + 3 * u : 0);
  ctx.save();
  ctx.beginPath();
  ctx.rect(tx, cy, cw - (tx - cx) - padX / 2, ch);
  ctx.clip();
  ctx.fillText(label, tx, cy + ch / 2 + 0.5);
  ctx.restore();
  ctx.restore();
}

/** Eases tracked boxes toward their latest targets so labels glide instead of jumping (~1.5 Hz data, 24 fps draw). */
export class FaceSmoother {
  private cur = new Map<number, { box: [number, number, number, number]; born: number; item: FaceDraw }>();

  step(items: (FaceDraw & { id: number })[], now: number, k = 0.3): { item: FaceDraw; alpha: number }[] {
    const seen = new Set<number>();
    const out: { item: FaceDraw; alpha: number }[] = [];
    for (const it of items) {
      seen.add(it.id);
      let c = this.cur.get(it.id);
      if (!c) {
        c = { box: [it.x, it.y, it.w, it.h], born: now, item: it };
        this.cur.set(it.id, c);
      } else {
        c.box[0] += (it.x - c.box[0]) * k;
        c.box[1] += (it.y - c.box[1]) * k;
        c.box[2] += (it.w - c.box[2]) * k;
        c.box[3] += (it.h - c.box[3]) * k;
        c.item = it;
      }
      out.push({ item: { ...it, x: c.box[0], y: c.box[1], w: c.box[2], h: c.box[3] }, alpha: Math.min(1, (now - c.born) / 200 + 0.2) });
    }
    for (const id of this.cur.keys()) if (!seen.has(id)) this.cur.delete(id);
    return out;
  }
}
