import { NextRequest, NextResponse } from 'next/server';
import { guard } from '@/lib/security';
import { isOriginAllowed } from '@/lib/origin';
import { logAudit, auditCtx } from '@/lib/audit';
import { reqT } from '@/lib/i18n/core';
import type { UserRow } from '@/lib/auth';

export const NO_STORE = { 'Cache-Control': 'no-store' };

type G = { user: UserRow; res?: undefined } | { user?: undefined; res: NextResponse };

/** Any signed-in user may read; changes are admin-only and need a same-site Origin (CSRF). */
export function powerGuard(req: NextRequest, opts: { mutating?: boolean } = {}): G {
  const g = guard(req, opts.mutating ? { adminOnly: true } : {});
  if (g.res) return g;
  if (opts.mutating && !isOriginAllowed(req.headers)) {
    logAudit({
      userId: g.user.id,
      username: g.user.username,
      action: 'security.csrf.blocked',
      detail: `${req.method} ${req.nextUrl.pathname}`,
      category: 'security',
      severity: 'warning',
      ...auditCtx(req),
    });
    return { res: NextResponse.json({ error: 'Forbidden' }, { status: 403 }) };
  }
  return { user: g.user };
}

/** Generic 500 (details only go to the server log). */
export function powerFail(req: NextRequest, err: unknown): NextResponse {
  console.error('[power] api error:', err instanceof Error ? err.message : 'unknown');
  return NextResponse.json({ error: reqT(req)('power.err.generic') }, { status: 500, headers: NO_STORE });
}

export function deviceParam(req: NextRequest): string | undefined {
  const d = req.nextUrl.searchParams.get('device');
  return d && /^[a-z0-9_-]{1,32}$/.test(d) ? d : undefined;
}
