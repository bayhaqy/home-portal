import { NextRequest, NextResponse } from 'next/server';
import { camera, cameraAudit, cameraGuard } from '@/lib/camera';

import { reqT } from '@/lib/i18n/core';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const MAX_BUFFERED = 128 * 1024; // ~4 s of audio; beyond that a slow client simply loses chunks
const MAX_SECONDS = 30 * 60; // a listening session ends by itself after 30 minutes

/**
 * GET /api/camera/listen — live audio from the server microphone as a chunked stream of raw PCM
 * (signed 16-bit little-endian, 16 kHz, mono; plain chunked HTTP so it passes the Cloudflare Tunnel
 * like the MJPEG feed does). Only while "Rekam suara" is on. Opening it counts as a viewer of the
 * camera process (the mic stays open only while somebody listens or Siaga is on). Admin session, GET
 * with the session cookie only (read-only, no state change). Audited at start and stop; no audio is stored.
 */
export async function GET(req: NextRequest) {
  const g = cameraGuard(req);
  if (g.res) return g.res;
  const cam = camera();
  if (!cam.installed()) return NextResponse.json({ error: reqT(req)('camera.err.ffmpeg') }, { status: 503 });
  if (!cam.getSettings().audio) return NextResponse.json({ error: reqT(req)('camera.err.audio_off') }, { status: 409 });

  let ctl: ReadableStreamDefaultController<Uint8Array> | null = null;
  let listener: { detach(): void } | null = null;
  let done = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const t0 = Date.now();
  const close = () => {
    if (done) return;
    done = true;
    if (timer) clearTimeout(timer);
    listener?.detach();
    cameraAudit(req, g.user, 'camera.listen.stop', `Dengar langsung server berhenti (${Math.round((Date.now() - t0) / 1000)} dtk)`);
    try {
      ctl?.close();
    } catch {
      /* already closed */
    }
  };

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      ctl = controller;
      listener = cam.attachListener(
        (pcm) => {
          if (done || !ctl) return;
          if ((ctl.desiredSize ?? 1) < -MAX_BUFFERED) return;
          try {
            ctl.enqueue(new Uint8Array(pcm));
          } catch {
            close();
          }
        },
        close,
      );
      if (!listener) {
        done = true;
        controller.close();
        return;
      }
      cameraAudit(req, g.user, 'camera.listen.start', 'Dengar langsung mikrofon server dimulai', 'warning');
      timer = setTimeout(close, MAX_SECONDS * 1000);
      req.signal.addEventListener('abort', close, { once: true });
    },
    cancel() {
      close();
    },
  });
  if (done) return NextResponse.json({ error: reqT(req)('camera.err.mic_unavailable') }, { status: 429 });
  return new Response(stream, {
    status: 200,
    headers: {
      'content-type': 'application/octet-stream',
      'x-audio-format': 's16le;rate=16000;channels=1',
      'cache-control': 'no-store, no-transform',
      'x-accel-buffering': 'no',
      'x-content-type-options': 'nosniff',
      pragma: 'no-cache',
    },
  });
}
