import { NextRequest, NextResponse } from 'next/server';
import { hermesAudit, hermesGuard, validRunId } from '@/lib/hermes';
import { hermesRuns } from '@/lib/hermes-runs';
import { failResponse, legacyRelay } from '../../shared';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** POST /api/hermes/runs/:run/stop — interrupt the run (or acknowledge an `unknown` one). */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const g = hermesGuard(req, { mutating: true });
  if (g.res) return g.res;
  const { id } = await params;
  if (!validRunId(id)) return NextResponse.json({ error: 'Permintaan tidak valid' }, { status: 400 });
  const api = hermesRuns();
  try {
    if (!api.getRun(id)) {
      const res = await legacyRelay(id, 'stop');
      hermesAudit(req, g.user, 'hermes.run.stop', `run=${id} legacy status=${res.status}`);
      return res;
    }
    const out = await api.stop(id);
    hermesAudit(req, g.user, 'hermes.run.stop', `run=${id}`);
    return NextResponse.json(out);
  } catch (e) {
    return failResponse(e);
  }
}
