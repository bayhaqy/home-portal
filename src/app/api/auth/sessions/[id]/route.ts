import { NextRequest, NextResponse } from 'next/server';
import { listSessionsForUser, deleteSession } from '@/lib/db';
import { sessionPublicId } from '@/lib/auth';
import { logAudit, auditCtx } from '@/lib/audit';
import { guard } from '@/lib/security';
import { reqT } from '@/lib/i18n/core';

export async function DELETE(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const g = guard(req);
  if (g.res) return g.res;
  const t = reqT(req);
  const { id } = await params;
  if (!/^[0-9a-f]{24}$/.test(id)) return NextResponse.json({ error: 'Invalid id' }, { status: 400 });

  // Only the caller's own sessions are ever considered.
  const target = listSessionsForUser(g.user.id).find((s) => sessionPublicId(s.token) === id);
  if (!target) return NextResponse.json({ error: t('api.session_missing') }, { status: 404 });
  if (target.token === g.user.sessionToken) {
    return NextResponse.json({ error: t('api.session_use_logout') }, { status: 400 });
  }
  deleteSession(target.token);
  logAudit({
    userId: g.user.id,
    username: g.user.username,
    action: 'auth.session.revoked',
    detail: `${target.ip ?? '?'} (${target.user_agent?.slice(0, 80) ?? '?'})`,
    ...auditCtx(req),
  });
  return NextResponse.json({ ok: true });
}
