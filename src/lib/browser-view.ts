// Pure geometry + input helpers for the Hermes browser panel (BrowserPanel.tsx).
// No DOM / React here so it can be unit-tested with `node --test` (erasable TS only).

export type OrientMode = 'auto' | 'portrait' | 'landscape' | 'native';
export interface Viewport {
  w: number;
  h: number;
  mobile: boolean;
  /** Device scale factor to emulate (crispness); 1..2. */
  dsf?: number;
}
export interface Size {
  w: number;
  h: number;
}
/** Zoom (1 = fit to the box) and translation of the stage, in box-local px. */
export interface View {
  z: number;
  tx: number;
  ty: number;
}
export interface Meta {
  w: number;
  h: number;
}
export interface Rect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export const ZOOM_MIN = 1;
export const ZOOM_MAX = 5;

const PORTRAIT: Viewport = { w: 390, h: 844, mobile: true };
const LANDSCAPE: Viewport = { w: 1280, h: 720, mobile: false };

function clamp(n: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, n));
}

export function resolveOrientation(mode: OrientMode, boxW: number, boxH: number): 'portrait' | 'landscape' {
  if (mode === 'portrait' || mode === 'landscape') return mode;
  return boxH > boxW ? 'portrait' : 'landscape';
}

/** Biggest screencast frame / emulated viewport edge we ever ask for. */
export const MAX_EDGE = 2560;

function quant(n: number, step: number): number {
  return Math.round(n / step) * step;
}

/**
 * Viewport to emulate over CDP.
 *  - `native`  ("Fit layar laptop"): no emulation (null); the real window is scaled to fit.
 *  - `auto`    ("Isi panel"): page CSS size ~ panel size, so the page fills the panel with no
 *              letterbox and 1 page px ~ 1 screen px (phone layout in a narrow panel, desktop
 *              layout in the big overlay). Sizes are quantised so tiny resizes don't relayout.
 *  - `portrait` / `landscape`: fixed presets (390x844 phone, 1280x720 desktop).
 */
export function viewportFor(mode: OrientMode, boxW: number, boxH: number): Viewport | null {
  if (mode === 'native') return null;
  const orient = resolveOrientation(mode, boxW, boxH);
  if (mode !== 'auto' || !(boxW >= 50) || !(boxH >= 50)) return orient === 'portrait' ? { ...PORTRAIT } : { ...LANDSCAPE };
  const w = clamp(quant(boxW, 10), 360, 1600);
  const h = clamp(quant((w * boxH) / boxW, 8), 240, 2400);
  return { w, h, mobile: w < 600 };
}

/** Device scale for an emulated viewport shown in a box: crisp when upscaled, never below 1 or above 2. */
export function dsfFor(vp: Viewport | null, boxW: number, boxH: number, dpr: number): number {
  if (!vp || !(boxW > 0) || !(boxH > 0) || !(vp.w > 0) || !(vp.h > 0)) return 1;
  const shown = Math.min(boxW / vp.w, boxH / vp.h); // screen css px per page css px
  return clamp(Math.round(shown * clamp(dpr || 1, 1, 2) * 4) / 4, 1, 2);
}

/**
 * Max screencast frame size to request: the panel's physical pixels (box x dpr x zoom
 * quality). CDP fits the frame inside this keeping the page aspect, so whatever the page
 * aspect is, the frame ends up as sharp as the displayed size, not bigger.
 */
export function frameRequest(boxW: number, boxH: number, dpr: number, quality = 1): Size {
  const d = clamp(dpr || 1, 1, 2);
  const w = Math.round((boxW > 0 ? boxW : 800) * d * quality);
  const h = Math.round((boxH > 0 ? boxH : 600) * d * quality);
  return { w: clamp(w, 320, MAX_EDGE), h: clamp(h, 240, MAX_EDGE) };
}

/** How much of the panel the frame covers when fitted (0..1): tells when "Isi panel" would help. */
export function fillRatio(box: Size, frame: Size): number {
  const fit = fitSize(box.w, box.h, frame.w, frame.h);
  return box.w > 0 && box.h > 0 ? (fit.w * fit.h) / (box.w * box.h) : 1;
}

/** Page scale shown on screen (screen css px per page css px), for the "tiny" hint. */
export function shownScale(box: Size, frame: Size): number {
  const fit = fitSize(box.w, box.h, frame.w, frame.h);
  return frame.w > 0 ? fit.w / frame.w : 1;
}

export function clampZoom(z: number): number {
  if (!Number.isFinite(z)) return ZOOM_MIN;
  return clamp(z, ZOOM_MIN, ZOOM_MAX);
}

/** Size of the frame when contained in the box (zoom 1). */
export function fitSize(boxW: number, boxH: number, frameW: number, frameH: number): Size {
  if (!(boxW > 0) || !(boxH > 0) || !(frameW > 0) || !(frameH > 0)) return { w: 0, h: 0 };
  const s = Math.min(boxW / frameW, boxH / frameH);
  return { w: frameW * s, h: frameH * s };
}

/** Keep the zoomed stage covering the box (or centred when it is smaller than the box). */
export function clampView(v: View, box: Size, fit: Size): View {
  const z = clampZoom(v.z);
  const cw = fit.w * z;
  const ch = fit.h * z;
  const tx = cw <= box.w ? (box.w - cw) / 2 : clamp(v.tx, box.w - cw, 0);
  const ty = ch <= box.h ? (box.h - ch) / 2 : clamp(v.ty, box.h - ch, 0);
  return { z, tx: Number.isFinite(tx) ? tx : 0, ty: Number.isFinite(ty) ? ty : 0 };
}

export function fitView(box: Size, fit: Size): View {
  return clampView({ z: 1, tx: 0, ty: 0 }, box, fit);
}

/** Zoom to `newZ` keeping the content point under (ax, ay) (box-local px) fixed. */
export function zoomAround(v: View, newZ: number, ax: number, ay: number, box: Size, fit: Size): View {
  const cur = clampView(v, box, fit);
  const z = clampZoom(newZ);
  const cx = (ax - cur.tx) / cur.z;
  const cy = (ay - cur.ty) / cur.z;
  return clampView({ z, tx: ax - cx * z, ty: ay - cy * z }, box, fit);
}

/** Zoom level at which one page CSS px equals one screen CSS px (the "1:1" button). */
export function actualZoom(fit: Size, pageW: number): number {
  if (!(fit.w > 0) || !(pageW > 0)) return 1;
  return clampZoom(pageW / fit.w);
}

export interface PinchStart {
  dist: number;
  mx: number;
  my: number;
  view: View;
}

/** Two-finger gesture: scale by the finger-distance ratio around the start midpoint, pan with the midpoint. */
export function pinchView(start: PinchStart, dist: number, mx: number, my: number, box: Size, fit: Size): View {
  const ratio = start.dist > 0 ? dist / start.dist : 1;
  const base = clampView(start.view, box, fit);
  const z = clampZoom(base.z * ratio);
  const cx = (start.mx - base.tx) / base.z;
  const cy = (start.my - base.ty) / base.z;
  return clampView({ z, tx: mx - cx * z, ty: my - cy * z }, box, fit);
}

/** Translate the stage by (dx, dy) screen px. */
export function panView(v: View, dx: number, dy: number, box: Size, fit: Size): View {
  return clampView({ z: v.z, tx: v.tx + dx, ty: v.ty + dy }, box, fit);
}

/**
 * Map a pointer position to page CSS px. `rect` is the canvas' on-screen bounding
 * rect (which already includes zoom/pan transforms); `meta` is the emulated page
 * size. Returns null for points outside the drawn frame or a degenerate rect.
 */
export function clientToPage(clientX: number, clientY: number, rect: Rect, meta: Meta, allowOutside = false): { x: number; y: number } | null {
  if (!(rect.width > 0) || !(rect.height > 0) || !(meta.w > 0) || !(meta.h > 0)) return null;
  const fx = (clientX - rect.left) / rect.width;
  const fy = (clientY - rect.top) / rect.height;
  if (!allowOutside && (fx < 0 || fx > 1 || fy < 0 || fy > 1)) return null;
  return { x: Math.round(fx * meta.w), y: Math.round(fy * meta.h) };
}

/** Address-bar text to an http(s) URL; bare words become a search. null when unusable. */
export function normalizeUrlInput(raw: string): string | null {
  const s = raw.trim();
  if (!s || s.length > 2000) return null;
  if (/^[a-z][a-z0-9+.-]*:/i.test(s) && !/^[a-z0-9.-]+:\d+(\/|$)/i.test(s)) {
    return /^https?:\/\//i.test(s) ? s : null;
  }
  if (/\s/.test(s) || (!s.includes('.') && !/^localhost(:\d+)?(\/|$)/i.test(s))) {
    return `https://www.google.com/search?q=${encodeURIComponent(s)}`;
  }
  return `https://${s}`;
}

/** Short label for a tab chip. */
export function tabLabel(t: { title?: string; url?: string }): string {
  const title = (t.title || '').trim();
  if (title) return title;
  const url = t.url || '';
  if (!url || url === 'about:blank') return 'Tab baru';
  try {
    return new URL(url).hostname || url;
  } catch {
    return url.slice(0, 40);
  }
}
