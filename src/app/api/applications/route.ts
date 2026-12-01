import { NextRequest, NextResponse } from 'next/server';
import { listApps, addApp, validAppUrl } from '@/lib/apps';
import { logAudit, auditCtx } from '@/lib/audit';
import { guard } from '@/lib/security';
import { reqT } from '@/lib/i18n/core';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  const g = guard(req);
  if (g.res) return g.res;
  return NextResponse.json(listApps());
}

export async function POST(req: NextRequest) {
  const g = guard(req, { adminOnly: true });
  if (g.res) return g.res;
  const user = g.user;
  const t = reqT(req);

  const body = await req.json().catch(() => null);
  const name = typeof body?.name === 'string' ? body.name.trim() : '';
  const url = typeof body?.url === 'string' ? body.url.trim() : '';
  const description = typeof body?.description === 'string' ? body.description.trim().slice(0, 300) : '';
  const category = typeof body?.category === 'string' ? body.category.trim().slice(0, 32) : '';

  if (name.length < 1 || name.length > 64) {
    return NextResponse.json({ error: t('api.app_name') }, { status: 400 });
  }
  if (!validAppUrl(url)) {
    return NextResponse.json({ error: t('api.app_url') }, { status: 400 });
  }

  const created = addApp(name, url, description || null, category || null);
  logAudit({
    userId: user.id,
    username: user.username,
    action: 'applications.created',
    category: 'app',
    detail: `${created.name} (${created.url})`,
    ...auditCtx(req),
  });
  return NextResponse.json(created, { status: 201 });
}
