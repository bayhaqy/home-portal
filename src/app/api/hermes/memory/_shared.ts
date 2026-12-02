import { NextResponse } from 'next/server';
import type { TFn } from '@/lib/i18n/core';

/** Maps a helper error code to a generic client message (never the raw error, never fact text). */
export function memoryError(code: unknown, tr: TFn): NextResponse {
  if (code === 'duplicate') return NextResponse.json({ error: tr('hermes.api.mem_dup') }, { status: 409 });
  if (code === 'not_found') return NextResponse.json({ error: tr('hermes.api.mem_nf') }, { status: 404 });
  return NextResponse.json({ error: tr('hermes.api.mem_down') }, { status: 502 });
}
