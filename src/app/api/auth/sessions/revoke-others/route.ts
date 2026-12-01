import { NextRequest, NextResponse } from 'next/server';
import { deleteSessionsForUser } from '@/lib/db';
import { logAudit, auditCtx } from '@/lib/audit';
import { guard } from '@/lib/security';

export async function POST(req: NextRequest) {
  const g = guard(req);
  if (g.res) return g.res;
  const n = deleteSessionsForUser(g.user.id, g.user.sessionToken);
  logAudit({
    userId: g.user.id,
    username: g.user.username,
    action: 'auth.session.revoke_all',
    detail: `${n} other sessions revoked`,
    ...auditCtx(req),
  });
  return NextResponse.json({ ok: true, revoked: n });
}
