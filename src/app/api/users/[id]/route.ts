import { NextRequest, NextResponse } from 'next/server';
import {
  getUserById,
  listUsers,
  updateUserRole,
  setUserDisabled,
  setUserPassword,
  setUserEmail,
  deleteUser,
  deleteSessionsForUser,
} from '@/lib/db';
import { hashPassword } from '@/lib/auth';
import { logAudit, auditCtx } from '@/lib/audit';
import { ROLES } from '@/lib/rbac';
import { guard } from '@/lib/security';
import { validatePassword } from '@/lib/password-policy';
import { reqT } from '@/lib/i18n/core';

type Role = 'admin' | 'operator' | 'viewer';

function parseId(params: { id: string }): number | null {
  const id = Number(params.id);
  return Number.isInteger(id) && id > 0 ? id : null;
}

function otherActiveAdmins(excludeId: number): number {
  return listUsers().filter((u) => u.role === 'admin' && !u.disabled && u.id !== excludeId).length;
}

export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const g = guard(req, { perm: 'users' });
  if (g.res) return g.res;
  const admin = g.user;
  const ctx = auditCtx(req);
  const id = parseId(await params);
  if (id === null) return NextResponse.json({ error: 'Invalid id' }, { status: 400 });
  const target = getUserById(id);
  if (!target) return NextResponse.json({ error: 'User not found' }, { status: 404 });

  const body = await req.json().catch(() => null);

  // Validate everything first so a bad field cannot leave a half-applied change.
  if (body?.role !== undefined) {
    if (typeof body.role !== 'string' || !(ROLES as readonly string[]).includes(body.role)) {
      return NextResponse.json({ error: 'Invalid role' }, { status: 400 });
    }
    if (target.role === 'admin' && body.role !== 'admin' && otherActiveAdmins(id) < 1) {
      return NextResponse.json({ error: 'Cannot demote the last admin' }, { status: 400 });
    }
  }
  if (body?.disabled !== undefined && body.disabled === true) {
    if (id === admin.id) {
      return NextResponse.json({ error: 'You cannot disable yourself' }, { status: 400 });
    }
    if (target.role === 'admin' && otherActiveAdmins(id) < 1) {
      return NextResponse.json({ error: 'Cannot disable the last admin' }, { status: 400 });
    }
  }
  let email: string | null | undefined;
  if (body?.email !== undefined) {
    const e = typeof body.email === 'string' ? body.email.trim() : '';
    if (e !== '' && (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) || e.length > 254)) {
      return NextResponse.json({ error: 'Invalid email' }, { status: 400 });
    }
    email = e === '' ? null : e;
  }
  const newPassword =
    typeof body?.password === 'string' && body.password.length > 0 ? body.password : null;
  if (newPassword) {
    const policy = validatePassword(newPassword, target.username, reqT(req));
    if (policy) return NextResponse.json({ error: policy }, { status: 400 });
  }

  if (body?.role !== undefined && body.role !== target.role) {
    updateUserRole(id, body.role as Role);
    deleteSessionsForUser(id, id === admin.id ? admin.sessionToken : undefined);
    logAudit({
      userId: admin.id,
      username: admin.username,
      action: 'users.role',
      detail: `${target.username}: ${target.role} -> ${body.role}`,
      severity: 'warning',
      ...ctx,
    });
  }

  if (body?.disabled !== undefined) {
    setUserDisabled(id, body.disabled === true);
    if (body.disabled === true) deleteSessionsForUser(id);
    logAudit({
      userId: admin.id,
      username: admin.username,
      action: body.disabled === true ? 'users.disabled' : 'users.enabled',
      detail: target.username,
      ...ctx,
    });
  }

  if (email !== undefined) {
    setUserEmail(id, email);
    logAudit({
      userId: admin.id,
      username: admin.username,
      action: 'users.email',
      detail: `${target.username} -> ${email ?? '(none)'}`,
      ...ctx,
    });
  }

  if (newPassword) {
    setUserPassword(id, hashPassword(newPassword));
    const n = deleteSessionsForUser(id, id === admin.id ? admin.sessionToken : undefined);
    logAudit({
      userId: admin.id,
      username: admin.username,
      action: 'users.password_reset',
      detail: `${target.username} (${n} sessions revoked)`,
      severity: 'warning',
      ...ctx,
    });
  }

  return NextResponse.json({ ok: true });
}

export async function DELETE(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const g = guard(req, { perm: 'users' });
  if (g.res) return g.res;
  const admin = g.user;
  const id = parseId(await params);
  if (id === null) return NextResponse.json({ error: 'Invalid id' }, { status: 400 });
  if (id === admin.id) {
    return NextResponse.json({ error: 'You cannot delete yourself' }, { status: 400 });
  }
  const target = getUserById(id);
  if (!target) return NextResponse.json({ error: 'User not found' }, { status: 404 });
  if (target.role === 'admin' && otherActiveAdmins(id) < 1) {
    return NextResponse.json({ error: 'Cannot delete the last admin' }, { status: 400 });
  }
  deleteUser(id);
  logAudit({
    userId: admin.id,
    username: admin.username,
    action: 'users.deleted',
    detail: target.username,
    severity: 'warning',
    ...auditCtx(req),
  });
  return NextResponse.json({ ok: true });
}
