import { NextRequest, NextResponse } from 'next/server';
import { reqT } from '@/lib/i18n/core';
import { gatewayDown, hermesAudit, hermesFetch, hermesGuard, relayJson, validSessionId } from '@/lib/hermes';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const stamp = (loc: string) =>
  new Date().toLocaleString(loc, {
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
  const tr = reqT(req);
  const g = hermesGuard(req, { mutating: true });
  if (g.res) return g.res;
  const { id } = await params;
  if (!validSessionId(id)) return NextResponse.json({ error: tr('hermes.api.bad_session_id') }, { status: 400 });
  const body = (await req.json().catch(() => ({}))) as { title?: unknown; beforeMessageId?: unknown };
  const cut = Number(body.beforeMessageId);
  const before = Number.isInteger(cut) && cut > 0 ? cut : undefined;
  let title = typeof body.title === 'string' ? body.title.replace(/[\r\n\0]/g, ' ').trim() : '';
  try {
    if (!title) {
      let base = '';
      const cur = await hermesFetch(`/api/sessions/${encodeURIComponent(id)}`, { timeoutMs: 8000 });
      if (cur.ok) {
        const j = (await cur.json().catch(() => null)) as { session?: { title?: string | null } } | null;
        base = (j?.session?.title ?? '').replace(/\s·\s[^·]*$/, '').replace(/\s\((cabang|branch)\)$/, '').trim();
      }
      title = `${base || tr('hermes.api.session_word')} (${tr('hermes.api.branch_word')}) · ${stamp(tr('hermes.loc'))}`;
    }
    title = title.slice(0, 100);
    const res = await hermesFetch(`/api/sessions/${encodeURIComponent(id)}/fork`, {
      method: 'POST',
      body: JSON.stringify(before ? { title, before_message_id: before } : { title }),
      timeoutMs: 15000,
    });
    if (res.ok) hermesAudit(req, g.user, 'hermes.session.fork', `session=${id}`);
    return await relayJson(res);
  } catch {
    return gatewayDown();
  }
}
