import { NextRequest, NextResponse } from 'next/server';
import { reqT } from '@/lib/i18n/core';
import { hermesAudit, hermesGuard } from '@/lib/hermes';
import { hermesRuns } from '@/lib/hermes-runs';
import type { SendMode } from '@/lib/hermes-run-types';
import { PORTAL_POLICY } from '../portal-policy';
import { failResponse, readJson } from './shared';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const MODES = new Set(['auto', 'queue', 'steer', 'interrupt']);

/**
 * POST /api/hermes/runs {sessionId, message, mode?, model?, provider?, effort?, images?, title?}
 * Starts (or queues / steers / interrupts) an agent run that keeps going server-side, independent
 * of this request and of any browser (docs/en/HERMES-RUNS.md). -> {runId, sessionId, status, mode}
 * Input validation lives in the manager (server/hermes-runs.js) so every entry point shares it.
 */
export async function POST(req: NextRequest) {
  const tr = reqT(req);
  const g = hermesGuard(req, { mutating: true });
  if (g.res) return g.res;
  const body = await readJson(req);
  if (typeof body.sessionId !== 'string') return NextResponse.json({ error: tr('hermes.api.session_id_required') }, { status: 400 });
  const mode: SendMode = typeof body.mode === 'string' && MODES.has(body.mode) ? (body.mode as SendMode) : 'auto';
  const message = typeof body.message === 'string' ? body.message : '';
  const images = Array.isArray(body.images)
    ? (body.images as unknown[]).map((i) => ({ dataUrl: i && typeof i === 'object' ? String((i as { dataUrl?: unknown }).dataUrl ?? '') : '' }))
    : [];
  try {
    const out = await hermesRuns().start({
      sessionId: body.sessionId,
      message,
      mode,
      model: typeof body.model === 'string' ? body.model : undefined,
      provider: typeof body.provider === 'string' ? body.provider : undefined,
      effort: typeof body.effort === 'string' ? body.effort : undefined,
      images,
      title: typeof body.title === 'string' ? body.title : undefined,
      instructions: PORTAL_POLICY,
      userId: g.user.id,
      username: g.user.username,
    });
    // Content is never audited — only sizes, the session and the chosen model.
    if (out.mode === 'steer') {
      hermesAudit(req, g.user, 'hermes.run.steer', `run=${out.runId} len=${message.length}`);
    } else {
      if (out.mode === 'interrupt') hermesAudit(req, g.user, 'hermes.run.stop', `session=${out.sessionId} via=interrupt`);
      hermesAudit(
        req,
        g.user,
        'hermes.run.start',
        `run=${out.runId} session=${out.sessionId} len=${message.length} mode=${out.mode}${typeof body.model === 'string' && body.model ? ` model=${body.model}` : ''} images=${images.length}`,
      );
    }
    return NextResponse.json(out, { status: 202 });
  } catch (e) {
    return failResponse(e, req);
  }
}

/** GET /api/hermes/runs?active=1[&session=<id>][&limit=n] -> {runs: FeedRun[]} */
export async function GET(req: NextRequest) {
  const g = hermesGuard(req);
  if (g.res) return g.res;
  const sp = req.nextUrl.searchParams;
  const session = sp.get('session') || undefined;
  const runs = hermesRuns().listRuns({
    activeOnly: sp.get('active') === '1' || sp.get('active') === 'true',
    sessionId: session && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,255}$/.test(session) ? session : undefined,
    limit: Number(sp.get('limit')) || undefined,
  });
  return NextResponse.json({ runs });
}
