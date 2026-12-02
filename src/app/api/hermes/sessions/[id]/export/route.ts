import { NextRequest, NextResponse } from 'next/server';
import { reqT } from '@/lib/i18n/core';
import { gatewayDown, hermesAudit, hermesFetch, hermesGuard, redactJson, redactSecrets, validSessionId } from '@/lib/hermes';
import { safeFilename, toMarkdown, type ExportMessage, type ExportSession } from '@/lib/hermes-export';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const PAGE = 200;
const MAX_PAGES = 100;

/** GET /api/hermes/sessions/:id/export?format=md|json — full transcript as an attachment. */
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const tr = reqT(req);
  const g = hermesGuard(req);
  if (g.res) return g.res;
  const { id } = await params;
  if (!validSessionId(id)) return NextResponse.json({ error: tr('hermes.api.bad_session_id') }, { status: 400 });
  const format = req.nextUrl.searchParams.get('format') === 'json' ? 'json' : 'md';
  try {
    const sres = await hermesFetch(`/api/sessions/${encodeURIComponent(id)}`, { timeoutMs: 8000 });
    if (!sres.ok) {
      return NextResponse.json(
        { error: sres.status === 404 ? tr('hermes.api.session_nf') : `Hermes HTTP ${sres.status}` },
        { status: sres.status === 404 ? 404 : 502 },
      );
    }
    const sj = (await sres.json().catch(() => null)) as { session?: ExportSession } | null;
    const session: ExportSession = sj?.session ?? { id };

    const messages: ExportMessage[] = [];
    for (let page = 0; page < MAX_PAGES; page++) {
      const r = await hermesFetch(`/api/sessions/${encodeURIComponent(id)}/messages?limit=${PAGE}&offset=${messages.length}`, {
        timeoutMs: 15000,
      });
      if (!r.ok) return NextResponse.json({ error: `Hermes HTTP ${r.status}` }, { status: 502 });
      const j = (await r.json().catch(() => null)) as { data?: ExportMessage[]; has_more?: boolean } | null;
      const rows = Array.isArray(j?.data) ? j.data : [];
      messages.push(...rows);
      if (rows.length === 0 || j?.has_more === false) break;
    }

    hermesAudit(req, g.user, 'hermes.session.export', `session=${id} format=${format}`);
    const filename = safeFilename(session.title, id, format === 'json' ? 'json' : 'md');
    const headers = {
      'Content-Disposition': `attachment; filename="${filename}"`,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    };
    if (format === 'json') {
      const body = JSON.stringify(redactJson({ session, messages }), null, 2);
      return new NextResponse(body, { headers: { ...headers, 'Content-Type': 'application/json; charset=utf-8' } });
    }
    return new NextResponse(toMarkdown(session, messages, redactSecrets), {
      headers: { ...headers, 'Content-Type': 'text/markdown; charset=utf-8' },
    });
  } catch {
    return gatewayDown();
  }
}
