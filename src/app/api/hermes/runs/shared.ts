import { NextRequest, NextResponse } from 'next/server';
import { gatewayDown, hermesFetch, relayJson } from '@/lib/hermes';
import { isRunError } from '@/lib/hermes-runs';
import { defaultLocale, makeT, reqT } from '@/lib/i18n/core';

/** Map a manager error to an HTTP response (429 carries Retry-After). */
export function failResponse(e: unknown, req?: NextRequest): NextResponse {
  const tr = req ? reqT(req) : makeT(defaultLocale());
  if (isRunError(e)) {
    const headers: Record<string, string> = {};
    if (e.status === 429 && e.retryAfter) headers['Retry-After'] = String(e.retryAfter);
    if (e.status >= 500) console.error('[hermes.runs]', e.status, e.message);
    const msg = e.status >= 500 ? tr('hermes.api.server_error') : e.message;
    return NextResponse.json({ error: msg, ...(e.code ? { code: e.code } : {}) }, { status: e.status, headers });
  }
  console.error('[hermes.runs] unexpected', e instanceof Error ? e.message : 'error');
  return NextResponse.json({ error: tr('hermes.api.server_error') }, { status: 500 });
}

export async function readJson(req: NextRequest): Promise<Record<string, unknown>> {
  const b = (await req.json().catch(() => null)) as unknown;
  return b && typeof b === 'object' && !Array.isArray(b) ? (b as Record<string, unknown>) : {};
}

/**
 * Runs started through the OLD chat/stream proxy are unknown to the run manager; their stop/steer/
 * approval/status still go straight to Hermes (kept until the UI has moved to /api/hermes/runs).
 */
export async function legacyRelay(
  id: string,
  action: 'status' | 'stop' | 'steer' | 'approval',
  payload: Record<string, unknown> = {},
): Promise<NextResponse> {
  try {
    const res =
      action === 'status'
        ? await hermesFetch(`/v1/runs/${encodeURIComponent(id)}`, { timeoutMs: 8000 })
        : await hermesFetch(`/v1/runs/${encodeURIComponent(id)}/${action}`, {
            method: 'POST',
            body: JSON.stringify(payload),
            timeoutMs: 10000,
          });
    return await relayJson(res);
  } catch {
    return gatewayDown();
  }
}

/** SSE response headers. */
export const SSE_HEADERS = {
  'content-type': 'text/event-stream; charset=utf-8',
  'cache-control': 'no-cache, no-transform',
  'x-accel-buffering': 'no',
};
