import { NextRequest, NextResponse } from 'next/server';
import { reqT } from '@/lib/i18n/core';
import sharp from 'sharp';
import { camera, cameraAudit, cameraGuard, NO_STORE } from '@/lib/camera';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const WAIT_MS = 5000;
const MIN_GAP_MS = 400;
let lastAt = 0;

/**
 * GET /api/hermes/voice/frame -> one JPEG (<= 640 px wide) of the home-server webcam, for a voice turn.
 * Never saved: it is grabbed through a short-lived viewer attachment (camera starts if needed and stops
 * ~5 s after the last viewer), downscaled in memory and returned with no-store. Same guard as the camera
 * API (admin + MFA); rate-limited. The frame is neither logged nor audited (only that it was taken).
 */
export async function GET(req: NextRequest) {
  const tr = reqT(req);
  const g = cameraGuard(req);
  if (g.res) return g.res;
  const cam = camera();
  if (!cam.installed()) return NextResponse.json({ error: tr('hermes.api.no_ffmpeg') }, { status: 503 });
  const now = Date.now();
  if (now - lastAt < MIN_GAP_MS) return NextResponse.json({ error: tr('hermes.api.too_fast') }, { status: 429, headers: { 'retry-after': '1' } });
  lastAt = now;

  const jpeg = await new Promise<Buffer | null>((resolve) => {
    let done = false;
    let viewer: { detach(): void } | null = null;
    const finish = (b: Buffer | null) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      setTimeout(() => viewer?.detach(), 0);
      resolve(b);
    };
    const timer = setTimeout(() => finish(null), WAIT_MS);
    viewer = cam.attachViewer((b: Buffer) => finish(b));
  });
  if (!jpeg) return NextResponse.json({ error: tr('hermes.api.webcam_none') }, { status: 503, headers: NO_STORE });
  try {
    const out = await sharp(jpeg).rotate().resize({ width: 640, withoutEnlargement: true }).jpeg({ quality: 70, mozjpeg: false }).toBuffer();
    cameraAudit(req, g.user, 'camera.voice.frame', 'source=server');
    return new Response(new Uint8Array(out), { status: 200, headers: { 'content-type': 'image/jpeg', 'cache-control': 'no-store, no-transform', 'x-content-type-options': 'nosniff' } });
  } catch {
    return NextResponse.json({ error: tr('hermes.api.webcam_bad') }, { status: 502, headers: NO_STORE });
  }
}
