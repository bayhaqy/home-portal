import { NextRequest, NextResponse } from 'next/server';
import { deleteSession, getSession, getUserById } from '@/lib/db';
import { SESSION_COOKIE, sessionCookieOptions } from '@/lib/auth';
import { logAudit, auditCtx } from '@/lib/audit';

export async function POST(req: NextRequest) {
  const token = req.cookies.get(SESSION_COOKIE)?.value;
  if (token) {
    const session = getSession(token);
    if (session) {
      logAudit({
        userId: session.user_id,
        username: getUserById(session.user_id)?.username ?? null,
        action: 'auth.logout',
        ...auditCtx(req),
      });
      deleteSession(session.token); // DB key (hashed), not the cookie
    }
  }
  const res = NextResponse.json({ ok: true });
  res.cookies.set(SESSION_COOKIE, '', sessionCookieOptions(req.headers, 0));
  return res;
}
