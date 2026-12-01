// Binary frame format sent by server/desktop.js (see header comment there).
//   [u8 2][u32 seq][u16 count][u16 curX][u16 curY][u8 flags]
//   count x { u16 x, u16 y, u16 w, u16 h, u32 len, JPEG bytes }
// All integers little-endian. Coordinates are in frame pixels (sw x sh).

export interface FrameTile {
  x: number;
  y: number;
  w: number;
  h: number;
  data: Uint8Array<ArrayBuffer>;
}

export interface Frame {
  seq: number;
  /** Cursor position in frame px, or null when not on this monitor. */
  cursor: { x: number; y: number } | null;
  tiles: FrameTile[];
}

export interface MonitorInfo {
  x: number;
  y: number;
  w: number;
  h: number;
  primary: boolean;
}

export interface ScreenInfo {
  /** Physical monitor size. */
  w: number;
  h: number;
  /** Frame (canvas) size after scaling. */
  sw: number;
  sh: number;
  scale: number;
  monitor: number;
  monitors: MonitorInfo[];
}

export function parseFrame(buf: ArrayBuffer): Frame | null {
  if (buf.byteLength < 12) return null;
  const dv = new DataView(buf);
  if (dv.getUint8(0) !== 2) return null;
  const seq = dv.getUint32(1, true);
  const count = dv.getUint16(5, true);
  const cx = dv.getUint16(7, true);
  const cy = dv.getUint16(9, true);
  let o = 12;
  const tiles: FrameTile[] = [];
  for (let i = 0; i < count; i++) {
    if (o + 12 > buf.byteLength) return null;
    const x = dv.getUint16(o, true);
    const y = dv.getUint16(o + 2, true);
    const w = dv.getUint16(o + 4, true);
    const h = dv.getUint16(o + 6, true);
    const len = dv.getUint32(o + 8, true);
    o += 12;
    if (o + len > buf.byteLength) return null;
    tiles.push({ x, y, w, h, data: new Uint8Array(buf, o, len) });
    o += len;
  }
  return { seq, cursor: cx === 0xffff ? null : { x: cx, y: cy }, tiles };
}

export function isScreenInfo(v: unknown): v is ScreenInfo {
  if (!v || typeof v !== 'object') return false;
  const o = v as Record<string, unknown>;
  return (
    typeof o.w === 'number' &&
    typeof o.h === 'number' &&
    typeof o.sw === 'number' &&
    typeof o.sh === 'number' &&
    Array.isArray(o.monitors)
  );
}

/** Decode one JPEG tile. createImageBitmap where available, <img> fallback. */
export async function decodeTile(data: Uint8Array<ArrayBuffer>): Promise<CanvasImageSource & { close?: () => void }> {
  const blob = new Blob([data], { type: 'image/jpeg' });
  if (typeof createImageBitmap === 'function') {
    try {
      return await createImageBitmap(blob);
    } catch {
      /* fall through */
    }
  }
  const url = URL.createObjectURL(blob);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    return img;
  } finally {
    URL.revokeObjectURL(url);
  }
}
