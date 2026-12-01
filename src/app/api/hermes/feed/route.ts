import { NextRequest } from 'next/server';
import { hermesGuard, redactSecrets } from '@/lib/hermes';
import { hermesRuns } from '@/lib/hermes-runs';
import type { FeedMessage } from '@/lib/hermes-run-types';
import { SSE_HEADERS } from '../runs/shared';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const HEARTBEAT_MS = 15_000;
const MAX_BUFFERED = 1024 * 1024;

/**
 * GET /api/hermes/feed — cross-session SSE: `snapshot {runs[]}` of ACTIVE runs, then
 * `run.status`, `run.done`, `approval.pending`. Used by the sidebar badges and notifications.
 */
export async function GET(req: NextRequest) {
  const g = hermesGuard(req);
  if (g.res) return g.res;
  const api = hermesRuns();
  const enc = new TextEncoder();
  let hb: ReturnType<typeof setInterval> | null = null;
  let done = false;
  let unsub: (() => void) | null = null;
  let ctl: ReadableStreamDefaultController<Uint8Array> | null = null;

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
      if ((ctl.desiredSize ?? 0) < -MAX_BUFFERED) close();
    } catch {
      close();
    }
  };
  const send = (m: FeedMessage) => write(redactSecrets(`event: ${m.type}\ndata: ${JSON.stringify(m)}\n\n`));

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      ctl = controller;
      write(': open\n\n');
      const f = api.subscribeFeed(send);
      unsub = f.unsubscribe;
      send(f.snapshot);
      hb = setInterval(() => write(': ping\n\n'), HEARTBEAT_MS);
      req.signal.addEventListener('abort', close, { once: true });
    },
    cancel() {
      close();
    },
  });
  return new Response(stream, { status: 200, headers: SSE_HEADERS });
}
