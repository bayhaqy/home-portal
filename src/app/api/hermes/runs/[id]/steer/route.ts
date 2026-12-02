import { NextRequest, NextResponse } from 'next/server';
import { reqT } from '@/lib/i18n/core';
import { hermesAudit, hermesGuard, validRunId } from '@/lib/hermes';
import { hermesRuns } from '@/lib/hermes-runs';
import { failResponse, legacyRelay, readJson } from '../../shared';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** POST /api/hermes/runs/:run/steer {text} — inject guidance; 409 when the run is not `running`. */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const tr = reqT(req);
  const g = hermesGuard(req, { mutating: true });
  if (g.res) return g.res;
  const { id } = await params;
  if (!validRunId(id)) return NextResponse.json({ error: tr('hermes.api.bad_request') }, { status: 400 });
  const body = await readJson(req);
  const text = typeof body.text === 'string' ? body.text.trim() : '';
  if (!text) return NextResponse.json({ error: tr('hermes.api.empty_text') }, { status: 400 });
  const api = hermesRuns();
  try {
    if (!api.getRun(id)) {
      const res = await legacyRelay(id, 'steer', { text: text.slice(0, 2000) });
      hermesAudit(req, g.user, 'hermes.run.steer', `run=${id} len=${text.length} legacy status=${res.status}`);
      return res;
    }
    const out = await api.steer(id, text);
    hermesAudit(req, g.user, 'hermes.run.steer', `run=${id} len=${text.length}`);
    return NextResponse.json(out);
  } catch (e) {
    return failResponse(e, req);
  }
}
