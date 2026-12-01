import { NextRequest, NextResponse } from 'next/server';
import { gatewayDown, hermesAudit, hermesFetch, hermesGuard, relayJson, validSessionId } from '@/lib/hermes';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const stamp = () =>
  new Date().toLocaleString('id-ID', {
    timeZone: 'Asia/Jakarta',
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });

/** POST /api/hermes/sessions/:id/fork {title?} — branch a session into a new one with a unique title. */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const g = hermesGuard(req, { mutating: true });
  if (g.res) return g.res;
  const { id } = await params;
  if (!validSessionId(id)) return NextResponse.json({ error: 'ID sesi tidak valid' }, { status: 400 });
  const body = (await req.json().catch(() => ({}))) as { title?: unknown };
  let title = typeof body.title === 'string' ? body.title.replace(/[\r\n\0]/g, ' ').trim() : '';
  try {
    if (!title) {
      let base = '';
      const cur = await hermesFetch(`/api/sessions/${encodeURIComponent(id)}`, { timeoutMs: 8000 });
      if (cur.ok) {
        const j = (await cur.json().catch(() => null)) as { session?: { title?: string | null } } | null;
        base = (j?.session?.title ?? '').replace(/\s·\s[^·]*$/, '').replace(/\s\(cabang\)$/, '').trim();
      }
      title = `${base || 'Sesi'} (cabang) · ${stamp()}`;
    }
    title = title.slice(0, 100);
    const res = await hermesFetch(`/api/sessions/${encodeURIComponent(id)}/fork`, {
      method: 'POST',
      body: JSON.stringify({ title }),
      timeoutMs: 15000,
    });
    if (res.ok) hermesAudit(req, g.user, 'hermes.session.fork', `session=${id}`);
    return await relayJson(res);
  } catch {
    return gatewayDown();
  }
}
