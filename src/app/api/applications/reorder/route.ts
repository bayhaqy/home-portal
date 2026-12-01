import { NextRequest, NextResponse } from 'next/server';
import { moveApp } from '@/lib/apps';
import { logAudit, auditCtx } from '@/lib/audit';
import { guard } from '@/lib/security';
import { reqT } from '@/lib/i18n/core';

export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  const g = guard(req, { adminOnly: true });
  if (g.res) return g.res;
  const user = g.user;
  const t = reqT(req);
  const body = await req.json().catch(() => null);
  const id = Number(body?.id);
  const dir = body?.direction;
  if (!Number.isInteger(id) || id <= 0 || (dir !== 'up' && dir !== 'down')) {
    return NextResponse.json({ error: t('api.bad_request') }, { status: 400 });
  }
  if (!moveApp(id, dir)) return NextResponse.json({ error: t('api.app_missing') }, { status: 404 });
  logAudit({
    userId: user.id,
    username: user.username,
    action: 'applications.reordered',
    category: 'app',
    detail: `#${id} ${dir}`,
    ...auditCtx(req),
  });
  return NextResponse.json({ ok: true });
}
