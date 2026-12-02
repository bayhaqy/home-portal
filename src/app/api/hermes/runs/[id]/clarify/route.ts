import { NextRequest, NextResponse } from 'next/server';
import { reqT } from '@/lib/i18n/core';
import { hermesAudit, hermesGuard, validRunId } from '@/lib/hermes';
import { hermesRuns } from '@/lib/hermes-runs';
import { failResponse, readJson } from '../../shared';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** POST /api/hermes/runs/:run/clarify {answer, requestId?|request_id?} */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const tr = reqT(req);
  const g = hermesGuard(req, { mutating: true });
  if (g.res) return g.res;
  const { id } = await params;
  if (!validRunId(id)) return NextResponse.json({ error: tr('hermes.api.bad_request') }, { status: 400 });
  const body = await readJson(req);
  const answer = typeof body.answer === 'string' ? body.answer : '';
  if (!answer.trim() || answer.length > 16000) return NextResponse.json({ error: tr('hermes.api.bad_answer') }, { status: 400 });
  const rawId = body.requestId ?? body.request_id;
  const requestId = typeof rawId === 'string' && rawId.length > 0 && rawId.length <= 256 ? rawId : undefined;
  try {
    const out = await hermesRuns().clarify(id, { answer, requestId });
    hermesAudit(req, g.user, 'hermes.run.clarify', `run=${id} len=${answer.length}`);
    return NextResponse.json(out);
  } catch (e) {
    return failResponse(e, req);
  }
}
