import { NextRequest, NextResponse } from 'next/server';
import { gatewayDown, hermesAudit, hermesFetch, hermesGuard, relayJson } from '@/lib/hermes';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * GET /api/hermes/sessions?all=1&archived=1
 *  - all=1      : every source (cli/whatsapp/...), default only api_server (this portal)
 *  - archived=1 : include archived sessions (Hermes returns them always; default hides them here)
 * Rows carry pinned/archived/model/last_active/message_count straight from Hermes.
 */
export async function GET(req: NextRequest) {
  const g = hermesGuard(req);
  if (g.res) return g.res;
  const sp = req.nextUrl.searchParams;
  const all = sp.get('all') === '1';
  const withArchived = sp.get('archived') === '1';
  const qs = new URLSearchParams({ limit: '200' });
  if (!all) qs.set('source', 'api_server');
  try {
    const res = await hermesFetch(`/api/sessions?${qs.toString()}`, { timeoutMs: 8000 });
    if (!res.ok || withArchived) return await relayJson(res);
    const out = await relayJson(res);
    const body = (await out.json().catch(() => null)) as { data?: { archived?: boolean }[] } | null;
    if (body && Array.isArray(body.data)) body.data = body.data.filter((s) => !s.archived);
    return NextResponse.json(body);
  } catch {
    return gatewayDown();
  }
}

/** POST /api/hermes/sessions {title?} — create an empty api_server session. */
export async function POST(req: NextRequest) {
  const g = hermesGuard(req, { mutating: true });
  if (g.res) return g.res;
  const body = (await req.json().catch(() => ({}))) as { title?: unknown };
  const title = typeof body.title === 'string' ? body.title.replace(/[\r\n\0]/g, ' ').trim().slice(0, 100) : '';
  try {
    const res = await hermesFetch('/api/sessions', {
      method: 'POST',
      body: JSON.stringify({ source: 'api_server', ...(title ? { title } : {}) }),
      timeoutMs: 8000,
    });
    const out = await relayJson(res);
    if (res.ok) {
      const data = (await out.clone().json().catch(() => null)) as { session?: { id?: string } } | null;
      hermesAudit(req, g.user, 'hermes.session.create', `session=${data?.session?.id ?? '-'}`);
    }
    return out;
  } catch {
    return gatewayDown();
  }
}

