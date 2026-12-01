import { NextRequest } from 'next/server';
import { camera, cameraGuard } from '@/lib/camera';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const HEARTBEAT_MS = 15_000;

/** GET /api/camera/state — SSE of the camera status (motion meter, REC, armed, errors). No frames. */
export async function GET(req: NextRequest) {
  const g = cameraGuard(req);
  if (g.res) return g.res;
  const cam = camera();
  const enc = new TextEncoder();
  let ctl: ReadableStreamDefaultController<Uint8Array> | null = null;
  let hb: ReturnType<typeof setInterval> | null = null;
  let unsub: (() => void) | null = null;
  let done = false;
  const close = () => {
    if (done) return;
    done = true;
    if (hb) clearInterval(hb);
    unsub?.();
    try {
      ctl?.close();
    } catch {
      /* already closed */
    }
  };
  const write = (s: string) => {
    if (done || !ctl) return;
    try {
      ctl.enqueue(enc.encode(s));
      if ((ctl.desiredSize ?? 0) < -512 * 1024) close();
    } catch {
      close();
    }
  };
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      ctl = controller;
      write(': open\n\n');
      unsub = cam.subscribeState((s) => write(`event: status\ndata: ${JSON.stringify(s)}\n\n`));
      hb = setInterval(() => write(': ping\n\n'), HEARTBEAT_MS);
      req.signal.addEventListener('abort', close, { once: true });
    },
    cancel() {
      close();
    },
  });
  return new Response(stream, {
    status: 200,
    headers: {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      'x-accel-buffering': 'no',
    },
  });
}
