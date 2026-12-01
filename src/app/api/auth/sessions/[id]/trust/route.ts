import { NextRequest, NextResponse } from 'next/server';
import { countTrustedSessions, listSessionsForUser, MAX_TRUSTED_DEVICES, SESSION_TRUST_MS, setSessionTrusted } from '@/lib/db';
import { SESSION_COOKIE, sessionCookieOptions, sessionPublicId } from '@/lib/auth';
import { auditCtx, logAudit } from '@/lib/audit';
import { guard } from '@/lib/security';
import { reqT } from '@/lib/i18n/core';

/**
 * POST /api/auth/sessions/<id>/trust  { trusted: boolean }
 * Trusted device = this browser stays signed in (no 2 h idle / 12 h limit) until unused for 90 days.
 * Only the CURRENT device can be trusted (you are on it, and it already passed password + MFA);
 * any of your own devices can be un-trusted. Max MAX_TRUSTED_DEVICES per user. Audited.
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const g = guard(req);
  if (g.res) return g.res;
  const t = reqT(req);
  const { id } = await params;
  if (!/^[0-9a-f]{24}$/.test(id)) return NextResponse.json({ error: 'Invalid id' }, { status: 400 });
  const body = (await req.json().catch(() => null)) as { trusted?: unknown } | null;
  if (!body || typeof body.trusted !== 'boolean') return NextResponse.json({ error: t('api.bad_body') }, { status: 400 });

  const target = listSessionsForUser(g.user.id).find((s) => sessionPublicId(s.token) === id);
  if (!target) return NextResponse.json({ error: t('api.session_missing') }, { status: 404 });
  const isCurrent = target.token === g.user.sessionToken;

  if (body.trusted) {
    if (!isCurrent) return NextResponse.json({ error: t('api.trust_self') }, { status: 400 });
    if (Number(target.trusted) !== 1 && countTrustedSessions(g.user.id) >= MAX_TRUSTED_DEVICES) {
      return NextResponse.json({ error: t('api.trust_max', { n: MAX_TRUSTED_DEVICES }) }, { status: 409 });
    }
  }
  setSessionTrusted(target.token, body.trusted);
  logAudit({
    userId: g.user.id,
    username: g.user.username,
    action: body.trusted ? 'auth.device.trusted' : 'auth.device.untrusted',
    detail: `${target.ip ?? '?'} (${target.user_agent?.slice(0, 80) ?? '?'})`,
    ...auditCtx(req),
  });
  const res = NextResponse.json({ ok: true, trusted: body.trusted });
  if (isCurrent) {
    // the browser cookie must outlive the default 12 h too (same raw value, new lifetime)
    const raw = req.cookies.get(SESSION_COOKIE)?.value;
    if (raw) res.cookies.set(SESSION_COOKIE, raw, sessionCookieOptions(req.headers, body.trusted ? SESSION_TRUST_MS / 1000 : undefined));
  }
  return res;
}
