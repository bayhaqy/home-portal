import { NextRequest, NextResponse } from 'next/server';
import { isOriginAllowed } from '@/lib/origin';
import { logAudit, auditCtx } from '@/lib/audit';
import { getSessionUserFromCookie } from '@/lib/auth';

// Target of the middleware's CSRF rewrite. It re-checks the origin itself, so
// calling it directly with a valid Origin just yields 404 (no audit spam).
function blocked(req: NextRequest): NextResponse {
  if (isOriginAllowed(req.headers)) {
    return NextResponse.json({ error: 'Not found' }, { status: 404 });
  }
  const user = getSessionUserFromCookie(req.headers.get('cookie'));
  const what = (req.headers.get('x-csrf-path') ?? 'unknown').slice(0, 120);
  logAudit({
    userId: user?.id ?? null,
    username: user?.username ?? null,
    action: 'security.csrf.blocked',
    detail: `${what} origin=${(req.headers.get('origin') ?? req.headers.get('referer') ?? 'none').slice(0, 120)}`,
    severity: 'warning',
    ...auditCtx(req),
  });
  return NextResponse.json({ error: 'Forbidden (origin)' }, { status: 403 });
}

export const POST = blocked;
export const PUT = blocked;
export const PATCH = blocked;
export const DELETE = blocked;
