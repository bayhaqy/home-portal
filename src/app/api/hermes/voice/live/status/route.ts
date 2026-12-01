import { NextRequest, NextResponse } from 'next/server';
import { hermesGuard } from '@/lib/hermes';
import { webappClient } from '@/lib/hermes-webapp';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * GET /api/hermes/voice/live/status -> {available, reason?, model?, voice?} for "Mode Live (GPT-Live)".
 * Read-only, non-secret (Hermes' own voice-live/status through the allowlisted server client): says whether an
 * OpenAI key resolves in Hermes. Nothing is started and nothing is billed by this check.
 */
export async function GET(req: NextRequest) {
  const g = hermesGuard(req);
  if (g.res) return g.res;
  const headers = { 'cache-control': 'no-store' };
  try {
    const r = await webappClient().call({ method: 'GET', path: '/api/audio/voice-live/status' });
    if (r.status !== 200) return NextResponse.json({ available: false, reason: 'Hermes tidak dapat dihubungi.' }, { headers });
    const b = (r.body ?? {}) as { available?: boolean; reason?: string | null; model?: string | null; voice?: string | null };
    return NextResponse.json({ available: !!b.available, reason: b.available ? undefined : 'Kunci OpenAI belum diatur di Hermes.', model: b.model ?? undefined, voice: b.voice ?? undefined }, { headers });
  } catch (e) {
    console.error('[hermes.voice.live.status]', e instanceof Error ? e.message : 'error');
    const msg = 'Hermes tidak dapat dihubungi.';
    return NextResponse.json({ available: false, reason: msg }, { headers });
  }
}
