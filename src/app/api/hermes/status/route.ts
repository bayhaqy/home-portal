import { NextRequest, NextResponse } from 'next/server';
import { reqT } from '@/lib/i18n/core';
import { hermesConfigured, hermesFetch, hermesGuard } from '@/lib/hermes';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** GET /api/hermes/status — is the Hermes gateway reachable and is the key usable? */
export async function GET(req: NextRequest) {
  const tr = reqT(req);
  const g = hermesGuard(req);
  if (g.res) return g.res;
  if (!hermesConfigured()) {
    return NextResponse.json({ ok: false, reason: tr('hermes.api.no_key') });
  }
  try {
    const res = await hermesFetch('/v1/capabilities', { timeoutMs: 4000 });
    if (res.status === 401) {
      return NextResponse.json({ ok: false, reason: 'Kunci API Hermes ditolak gateway.' });
    }
    if (!res.ok) return NextResponse.json({ ok: false, reason: `Gateway Hermes HTTP ${res.status}` });
    const caps = (await res.json().catch(() => null)) as { features?: Record<string, unknown> } | null;
    const f = caps?.features ?? {};
    return NextResponse.json({
      ok: true,
      features: {
        stop: f.run_stop === true,
        steer: f.run_steer === true,
        approval: f.run_approval_response === true,
      },
    });
  } catch {
    return NextResponse.json({ ok: false, reason: tr('hermes.api.gw_down') });
  }
}
