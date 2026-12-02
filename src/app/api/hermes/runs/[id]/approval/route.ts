import { NextRequest, NextResponse } from 'next/server';
import { reqT } from '@/lib/i18n/core';
import { hermesAudit, hermesGuard, validRunId } from '@/lib/hermes';
import { hermesRuns } from '@/lib/hermes-runs';
import { failResponse, legacyRelay, readJson } from '../../shared';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const CHOICES = new Set(['once', 'session', 'always', 'deny']);

/** POST /api/hermes/runs/:run/approval {choice, requestId?|request_id?} */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const tr = reqT(req);
  const g = hermesGuard(req, { mutating: true });
  if (g.res) return g.res;
  const { id } = await params;
  if (!validRunId(id)) return NextResponse.json({ error: tr('hermes.api.bad_request') }, { status: 400 });
  const body = await readJson(req);
  const choice = typeof body.choice === 'string' ? body.choice : '';
  if (!CHOICES.has(choice)) return NextResponse.json({ error: tr('hermes.api.bad_choice') }, { status: 400 });
  const rawId = body.requestId ?? body.request_id;
  const requestId = typeof rawId === 'string' && rawId.length > 0 && rawId.length <= 256 ? rawId : undefined;
  const sev = choice === 'deny' ? 'info' : 'warning';
  const api = hermesRuns();
  try {
    if (!api.getRun(id)) {
      const res = await legacyRelay(id, 'approval', { choice, ...(requestId ? { request_id: requestId } : {}) });
      hermesAudit(req, g.user, 'hermes.run.approval', `run=${id} choice=${choice} legacy status=${res.status}`, sev);
      return res;
    }
    const out = await api.approval(id, { choice, requestId });
    hermesAudit(req, g.user, 'hermes.run.approval', `run=${id} choice=${choice}`, sev);
    return NextResponse.json(out);
  } catch (e) {
    return failResponse(e, req);
  }
}
