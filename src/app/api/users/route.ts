import { NextRequest, NextResponse } from 'next/server';
import { listUsers, createUser, getUserByUsername } from '@/lib/db';
import { hashPassword } from '@/lib/auth';
import { logAudit, auditCtx } from '@/lib/audit';
import { ROLES } from '@/lib/rbac';
import { guard, publicUser } from '@/lib/security';
import { validatePassword } from '@/lib/password-policy';
import { reqT } from '@/lib/i18n/core';

type Role = 'admin' | 'operator' | 'viewer';

export async function GET(req: NextRequest) {
  const g = guard(req, { perm: 'users' });
  if (g.res) return g.res;
  // mfa_secret must never leave the server.
  return NextResponse.json(listUsers().map((u) => publicUser(u)));
}

export async function POST(req: NextRequest) {
  const g = guard(req, { perm: 'users' });
  if (g.res) return g.res;
  const admin = g.user;

  const body = await req.json().catch(() => null);
  const username = typeof body?.username === 'string' ? body.username.trim() : '';
  const password = typeof body?.password === 'string' ? body.password : '';
  const role = typeof body?.role === 'string' ? body.role : '';

  if (!/^[A-Za-z0-9_.-]{3,32}$/.test(username)) {
    return NextResponse.json(
      { error: 'Username must be 3-32 characters (letters, numbers, _ . -)' },
      { status: 400 },
    );
  }
  const policy = validatePassword(password, username, reqT(req));
  if (policy) return NextResponse.json({ error: policy }, { status: 400 });
  if (!(ROLES as readonly string[]).includes(role)) {
    return NextResponse.json({ error: 'Invalid role' }, { status: 400 });
  }
  if (getUserByUsername(username)) {
    return NextResponse.json({ error: 'Username already exists' }, { status: 400 });
  }

  const created = createUser(username, hashPassword(password), role as Role);
  logAudit({
    userId: admin.id,
    username: admin.username,
    action: 'users.created',
    detail: `${created.username} (${created.role})`,
    ...auditCtx(req),
  });
  return NextResponse.json(
    {
      id: created.id,
      username: created.username,
      role: created.role,
      email: created.email,
      mfa_enabled: created.mfa_enabled,
      disabled: created.disabled,
      created_at: created.created_at,
    },
    { status: 201 },
  );
}
