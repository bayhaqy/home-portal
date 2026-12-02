import { NextRequest, NextResponse } from 'next/server';
import { camera, cameraAudit, cameraGuard } from '@/lib/camera';

import { reqT } from '@/lib/i18n/core';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const BOUNDARY = 'frame';
const MAX_BUFFERED = 512 * 1024;

/**
 * GET /api/camera/stream — live MJPEG (multipart/x-mixed-replace) of the server webcam.
 * Opening it counts as a viewer: the camera starts on connect and stops ~5 s after the last viewer
 * leaves (unless Armed). Slow clients drop frames instead of buffering. Audited once per connection.
 */
export async function GET(req: NextRequest) {
  const g = cameraGuard(req);
  if (g.res) return g.res;
  const cam = camera();
  if (!cam.installed()) return NextResponse.json({ error: reqT(req)('camera.err.ffmpeg') }, { status: 503 });
  cameraAudit(req, g.user, 'camera.view', 'Live view server dibuka');

  const enc = new TextEncoder();
  let ctl: ReadableStreamDefaultController<Uint8Array> | null = null;
  let viewer: { detach(): void } | null = null;
  let done = false;
  const close = () => {
    if (done) return;
    done = true;
    viewer?.detach();
    try {
      ctl?.close();
    } catch {
      /* already closed */
    }
  };

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      ctl = controller;
      viewer = cam.attachViewer((jpeg) => {
        if (done || !ctl) return;
        if ((ctl.desiredSize ?? 1) < -MAX_BUFFERED) return; // slow client: skip this frame
        try {
          ctl.enqueue(enc.encode(`--${BOUNDARY}\r\nContent-Type: image/jpeg\r\nContent-Length: ${jpeg.length}\r\n\r\n`));
          ctl.enqueue(new Uint8Array(jpeg));
          ctl.enqueue(enc.encode('\r\n'));
        } catch {
          close();
        }
      });
      req.signal.addEventListener('abort', close, { once: true });
    },
    cancel() {
      close();
    },
  });
  return new Response(stream, {
    status: 200,
    headers: {
      'content-type': `multipart/x-mixed-replace; boundary=${BOUNDARY}`,
      'cache-control': 'no-store, no-transform',
      'x-accel-buffering': 'no',
      'x-content-type-options': 'nosniff',
      pragma: 'no-cache',
    },
  });
}
