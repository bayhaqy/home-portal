import { NextRequest, NextResponse } from 'next/server';
import { reqT } from '@/lib/i18n/core';
import { hermesGuard, redactSecrets, validRunId } from '@/lib/hermes';
import { hermesRuns, type RunSubscription } from '@/lib/hermes-runs';
import type { RunEvent } from '@/lib/hermes-run-types';
import { SSE_HEADERS } from '../../shared';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const TERMINAL = new Set(['run.completed', 'run.failed', 'run.cancelled', 'run.interrupted']);
const HEARTBEAT_MS = 15_000;
/** A browser that stops reading for this much buffered data is dropped (it can reattach with ?after=). */
const MAX_BUFFERED = 4 * 1024 * 1024;

/**
 * GET /api/hermes/runs/:run/events?after=<seq> — SSE: replay from the DB after `seq` (also honours
 * Last-Event-ID), then live; `: ping` every 15 s; closes after the terminal event.
 * The browser connection is only a VIEWER: its disconnect (request.signal) merely unsubscribes —
 * the run manager's tailer keeps reading Hermes.
 */
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const tr = reqT(req);
  const g = hermesGuard(req);
  if (g.res) return g.res;
  const { id } = await params;
  if (!validRunId(id)) return NextResponse.json({ error: tr('hermes.api.bad_request') }, { status: 400 });
  const api = hermesRuns();
  if (!api.getRun(id)) return NextResponse.json({ error: tr('hermes.api.run_missing') }, { status: 404 });
  const raw = req.nextUrl.searchParams.get('after') ?? req.headers.get('last-event-id');
  const after = raw !== null && /^\d{1,12}$/.test(raw) ? Number(raw) : 0;

  const enc = new TextEncoder();
  let sub: RunSubscription | null = null;
  let hb: ReturnType<typeof setInterval> | null = null;
  let done = false;
  let ctl: ReadableStreamDefaultController<Uint8Array> | null = null;

  const close = () => {
    if (done) return;
    done = true;
    if (hb) clearInterval(hb);
    sub?.unsubscribe();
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

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      ctl = controller;
      write(': open\n\n');
      sub = api.subscribe(id, after, (ev: RunEvent) => {
        write(redactSecrets(`id: ${ev.seq}\nevent: ${ev.type}\ndata: ${JSON.stringify(ev)}\n\n`));
        if (TERMINAL.has(ev.type)) close();
      });
      if (!sub || sub.terminal) {
        close();
        return;
      }
      if (done) {
        sub.unsubscribe();
        return;
      }
      hb = setInterval(() => write(': ping\n\n'), HEARTBEAT_MS);
      req.signal.addEventListener('abort', close, { once: true });
    },
    cancel() {
      close();
    },
  });
  return new Response(stream, { status: 200, headers: SSE_HEADERS });
}
