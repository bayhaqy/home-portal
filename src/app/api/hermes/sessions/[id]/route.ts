import { NextRequest, NextResponse } from 'next/server';
import { reqT } from '@/lib/i18n/core';
import { gatewayDown, hermesAudit, hermesFetch, hermesGuard, relayJson, validSessionId } from '@/lib/hermes';
import { hermesWorkspace } from '@/lib/hermes-workspace';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Ctx = { params: Promise<{ id: string }> };

/** PATCH /api/hermes/sessions/:id {title?, pinned?, archived?} — rename / pin / archive. */
export async function PATCH(req: NextRequest, { params }: Ctx) {
  const tr = reqT(req);
  const g = hermesGuard(req, { mutating: true });
  if (g.res) return g.res;
  const { id } = await params;
  if (!validSessionId(id)) return NextResponse.json({ error: tr('hermes.api.bad_session_id') }, { status: 400 });
  const body = (await req.json().catch(() => ({}))) as { title?: unknown; pinned?: unknown; archived?: unknown };
  const patch: { title?: string; pinned?: boolean; archived?: boolean } = {};
  if (body.title !== undefined) {
    const title = typeof body.title === 'string' ? body.title.replace(/[\r\n\0]/g, ' ').trim().slice(0, 100) : '';
    if (!title) return NextResponse.json({ error: tr('hermes.api.title_required') }, { status: 400 });
    patch.title = title;
  }
  if (typeof body.pinned === 'boolean') patch.pinned = body.pinned;
  if (typeof body.archived === 'boolean') patch.archived = body.archived;
  if (patch.archived && hermesWorkspace().isMain(id)) return NextResponse.json({ error: tr('hermes.api.main_no_archive') }, { status: 409 });
  if (Object.keys(patch).length === 0) return NextResponse.json({ error: tr('hermes.api.no_changes') }, { status: 400 });
  try {
    const res = await hermesFetch(`/api/sessions/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
      timeoutMs: 8000,
    });
    if (res.ok) {
      if (patch.title !== undefined) hermesAudit(req, g.user, 'hermes.session.rename', `session=${id}`);
      if (patch.pinned !== undefined) hermesAudit(req, g.user, 'hermes.session.pin', `session=${id} pinned=${patch.pinned}`);
      if (patch.archived !== undefined) hermesAudit(req, g.user, 'hermes.session.archive', `session=${id} archived=${patch.archived}`);
    }
    return await relayJson(res);
  } catch {
    return gatewayDown();
  }
}

/** DELETE /api/hermes/sessions/:id — Hermes refuses (409) while a turn is running. */
export async function DELETE(req: NextRequest, { params }: Ctx) {
  const tr = reqT(req);
  const g = hermesGuard(req, { mutating: true });
  if (g.res) return g.res;
  const { id } = await params;
  if (!validSessionId(id)) return NextResponse.json({ error: tr('hermes.api.bad_session_id') }, { status: 400 });
  if (hermesWorkspace().isMain(id)) return NextResponse.json({ error: tr('hermes.api.main_no_delete') }, { status: 409 });
  try {
    const res = await hermesFetch(`/api/sessions/${encodeURIComponent(id)}`, { method: 'DELETE', timeoutMs: 15000 });
    if (res.status === 409) {
      return NextResponse.json({ error: tr('hermes.api.session_busy') }, { status: 409 });
    }
    if (res.ok) hermesAudit(req, g.user, 'hermes.session.delete', `session=${id}`);
    return await relayJson(res);
  } catch {
    return gatewayDown();
  }
}
