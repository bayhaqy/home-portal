import { NextRequest, NextResponse } from 'next/server';
import { reqT } from '@/lib/i18n/core';
import {
  gatewayDown,
  hermesAudit,
  hermesFetch,
  hermesGuard,
  redactSecrets,
  relayJson,
  validSessionId,
} from '@/lib/hermes';
import { PORTAL_POLICY } from '../../../portal-policy';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Typed text + inlined text attachments. */
const MAX_MESSAGE = 120_000;
const MAX_IMAGES = 6;
/** Hermes' aiohttp app caps bodies at 10 MB; stay well below. */
const MAX_IMAGE_BYTES_TOTAL = 7 * 1024 * 1024;
const IMAGE_RE = /^data:image\/(png|jpeg|webp|gif);base64,[A-Za-z0-9+/=]+$/;
const MODEL_RE = /^[A-Za-z0-9._:/@+-]{1,200}$/;
const PROVIDER_RE = /^[A-Za-z0-9_.-]{2,80}$/;
/** A run whose browser went away is still drained to completion, but not forever. */
const DETACHED_MAX_MS = 45 * 60 * 1000;

/**
 * POST /api/hermes/sessions/:id/chat — one agent turn, streamed.
 * Body: {message, images?: dataURL[], model?, provider?}
 *   Every turn also carries the portal policy as `instructions` (Hermes'
 *   ephemeral system prompt — never persisted, never shown as user text).
 *   images   -> OpenAI-style content parts (Hermes accepts text + image_url)
 *   model    -> per-turn model; sent with require_model_lock so it also wins
 *               over the model persisted on the session row (Hermes' own
 *               precedence: confirmed lock > session /model > session row >
 *               request body).
 * Proxies Hermes' SSE (`/api/sessions/:id/chat/stream`): run.started,
 * message.started, assistant.delta, tool.progress (reasoning), tool.*,
 * approval.request, assistant.completed, run.completed|cancelled|failed,
 * error, done.
 *
 * Hermes interrupts a run when its SSE client disconnects. If the BROWSER
 * goes away (tab closed, flaky mobile link, tunnel hiccup) we keep reading
 * the upstream stream server-side so the turn finishes and lands in the
 * session history; the page then recovers by polling. The explicit stop is
 * POST /api/hermes/runs/:run/stop.
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const tr = reqT(req);
  const g = hermesGuard(req, { mutating: true });
  if (g.res) return g.res;
  const { id } = await params;
  if (!validSessionId(id)) return NextResponse.json({ error: tr('hermes.api.bad_session_id') }, { status: 400 });
  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  const message = typeof body?.message === 'string' ? body.message : '';
  const imagesRaw = Array.isArray(body?.images) ? (body.images as unknown[]) : [];
  if (imagesRaw.length > MAX_IMAGES) {
    return NextResponse.json({ error: tr('hermes.api.max_images', { n: MAX_IMAGES }) }, { status: 400 });
  }
  const images: string[] = [];
  let imageBytes = 0;
  for (const im of imagesRaw) {
    if (typeof im !== 'string' || !IMAGE_RE.test(im)) {
      return NextResponse.json({ error: tr('hermes.api.bad_image') }, { status: 400 });
    }
    imageBytes += im.length;
    images.push(im);
  }
  if (imageBytes > MAX_IMAGE_BYTES_TOTAL) {
    return NextResponse.json({ error: tr('hermes.api.images_big') }, { status: 400 });
  }
  if (!message.trim() && images.length === 0) return NextResponse.json({ error: tr('hermes.api.empty_message') }, { status: 400 });
  if (message.length > MAX_MESSAGE) {
    return NextResponse.json({ error: tr('hermes.api.too_long', { n: MAX_MESSAGE }) }, { status: 400 });
  }
  const model = typeof body?.model === 'string' && MODEL_RE.test(body.model) ? body.model : '';
  const provider = typeof body?.provider === 'string' && PROVIDER_RE.test(body.provider) ? body.provider : '';

  // Content is never audited — only sizes, the session and the chosen model.
  hermesAudit(
    req,
    g.user,
    'hermes.chat.message',
    `session=${id} len=${message.length}${images.length ? ` images=${images.length}` : ''}${model ? ` model=${provider ? `${provider}::` : ''}${model}` : ''}`,
  );

  const upstreamBody: Record<string, unknown> = {
    message: images.length
      ? [
          ...(message.trim() ? [{ type: 'text', text: message }] : []),
          ...images.map((url) => ({ type: 'image_url', image_url: { url } })),
        ]
      : message,
    // Portal policy as Hermes' per-turn ephemeral system prompt: not stored in the
    // transcript, not shown as user text (see ../../../portal-policy.ts).
    instructions: PORTAL_POLICY,
  };
  if (model) {
    upstreamBody.model = model;
    if (provider) upstreamBody.provider = provider;
    upstreamBody.require_model_lock = true;
  }

  const upstreamAbort = new AbortController();
  let upstream: Response;
  try {
    upstream = await hermesFetch(`/api/sessions/${encodeURIComponent(id)}/chat/stream`, {
      method: 'POST',
      headers: { accept: 'text/event-stream' },
      body: JSON.stringify(upstreamBody),
      signal: upstreamAbort.signal,
    });
  } catch {
    return gatewayDown();
  }
  const ctype = upstream.headers.get('content-type') ?? '';
  if (!upstream.ok || !upstream.body || !ctype.includes('text/event-stream')) {
    // Errors, or e.g. a queued Bot Chat delivery answered as JSON.
    return relayJson(upstream);
  }

  const reader = upstream.body.getReader();
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  let buf = '';
  let finished = false;
  let detached = false;

  // Browser went away: keep consuming so Hermes doesn't see a disconnect.
  const detach = () => {
    if (detached || finished) return;
    detached = true;
    const timer = setTimeout(() => upstreamAbort.abort(), DETACHED_MAX_MS);
    timer.unref?.();
    void (async () => {
      try {
        for (;;) {
          const { done } = await reader.read();
          if (done) break;
        }
      } catch {
        /* upstream closed/aborted */
      } finally {
        finished = true;
        clearTimeout(timer);
      }
    })();
  };
  req.signal.addEventListener('abort', detach, { once: true });

  const stream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (detached) return;
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (detached) return;
          if (done) {
            finished = true;
            buf += decoder.decode();
            if (buf) controller.enqueue(encoder.encode(redactSecrets(buf)));
            controller.close();
            return;
          }
          buf += decoder.decode(value, { stream: true });
          // Redact per complete SSE frame so a secret is never split across chunks.
          const cut = buf.lastIndexOf('\n\n');
          if (cut !== -1) {
            const frames = buf.slice(0, cut + 2);
            buf = buf.slice(cut + 2);
            controller.enqueue(encoder.encode(redactSecrets(frames)));
            return;
          }
          if (buf.length > 4 * 1024 * 1024) {
            controller.enqueue(encoder.encode(redactSecrets(buf)));
            buf = '';
            return;
          }
        }
      } catch {
        // enqueue failed (client gone) or upstream errored.
        try {
          controller.close();
        } catch {
          /* already closed */
        }
        if (!finished) detach();
      }
    },
    cancel() {
      detach();
    },
  });

  const sid = upstream.headers.get('x-hermes-session-id');
  return new Response(stream, {
    status: 200,
    headers: {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      'x-accel-buffering': 'no',
      ...(sid ? { 'x-hermes-session-id': sid } : {}),
    },
  });
}
