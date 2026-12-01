import { NextRequest, NextResponse } from 'next/server';
import { deleteApp, getApp, updateApp, validAppUrl } from '@/lib/apps';
import { logAudit, auditCtx } from '@/lib/audit';
import { guard } from '@/lib/security';
import { reqT } from '@/lib/i18n/core';

export const dynamic = 'force-dynamic';

async function parseId(params: Promise<{ id: string }>): Promise<number | null> {
  const id = Number((await params).id);
  return Number.isInteger(id) && id > 0 ? id : null;
}

export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const g = guard(req, { adminOnly: true });
  if (g.res) return g.res;
  const user = g.user;
  const t = reqT(req);
  const id = await parseId(params);
  if (!id) return NextResponse.json({ error: 'Invalid id' }, { status: 400 });
  const cur = getApp(id);
  if (!cur) return NextResponse.json({ error: t('api.app_missing') }, { status: 404 });

  const body = await req.json().catch(() => null);
  const name = typeof body?.name === 'string' ? body.name.trim() : cur.name;
  const url = typeof body?.url === 'string' ? body.url.trim() : cur.url;
  const description =
    typeof body?.description === 'string' ? body.description.trim().slice(0, 300) : (cur.description ?? '');
  const category = typeof body?.category === 'string' ? body.category.trim().slice(0, 32) : (cur.category ?? '');
  if (name.length < 1 || name.length > 64) {
    return NextResponse.json({ error: t('api.app_name') }, { status: 400 });
  }
  if (!validAppUrl(url)) {
    return NextResponse.json({ error: t('api.app_url') }, { status: 400 });
  }
  const updated = updateApp(id, { name, url, description: description || null, category: category || null });
  logAudit({
    userId: user.id,
    username: user.username,
    action: 'applications.updated',
    category: 'app',
    detail: `#${id} ${name} (${url})`,
    ...auditCtx(req),
  });
  return NextResponse.json(updated);
}

export async function DELETE(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const g = guard(req, { adminOnly: true });
  if (g.res) return g.res;
  const user = g.user;
  const id = await parseId(params);
  if (!id) return NextResponse.json({ error: 'Invalid id' }, { status: 400 });
  const cur = getApp(id);
  deleteApp(id);
  logAudit({
    userId: user.id,
    username: user.username,
    action: 'applications.deleted',
    category: 'app',
    detail: cur ? `#${id} ${cur.name} (${cur.url})` : `Application #${id}`,
    ...auditCtx(req),
  });
  return NextResponse.json({ ok: true });
}
