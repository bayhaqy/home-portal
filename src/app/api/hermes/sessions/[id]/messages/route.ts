import { NextRequest, NextResponse } from 'next/server';
import { gatewayDown, hermesFetch, hermesGuard, relayJson, validSessionId } from '@/lib/hermes';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** GET /api/hermes/sessions/:id/messages — latest 300 transcript rows (redacted). */
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const g = hermesGuard(req);
  if (g.res) return g.res;
  const { id } = await params;
  if (!validSessionId(id)) return NextResponse.json({ error: 'ID sesi tidak valid' }, { status: 400 });
  try {
    return await relayJson(
      await hermesFetch(`/api/sessions/${encodeURIComponent(id)}/messages?limit=300&order=latest`, {
        timeoutMs: 10000,
      }),
    );
  } catch {
    return gatewayDown();
  }
}
