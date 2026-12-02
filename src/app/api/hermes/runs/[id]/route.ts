import { NextRequest, NextResponse } from 'next/server';
import { reqT } from '@/lib/i18n/core';
import { hermesGuard, validRunId } from '@/lib/hermes';
import { hermesRuns } from '@/lib/hermes-runs';
import { legacyRelay } from '../shared';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * GET /api/hermes/runs/:run — run metadata + status (RunMeta; `status` is also what the old
 * recovery poll reads). Runs unknown to the manager (old chat/stream path) fall back to Hermes.
 */
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const tr = reqT(req);
  const g = hermesGuard(req);
  if (g.res) return g.res;
  const { id } = await params;
  if (!validRunId(id)) return NextResponse.json({ error: tr('hermes.api.bad_request') }, { status: 400 });
  const meta = hermesRuns().getRun(id);
  if (!meta) return legacyRelay(id, 'status');
  return NextResponse.json(meta);
}
