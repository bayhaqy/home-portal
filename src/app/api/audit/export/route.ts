import { NextRequest, NextResponse } from 'next/server';
import { queryAudit, logAudit, auditCtx, filterFromParams } from '@/lib/audit';
import { guard } from '@/lib/security';

const MAX_ROWS = 50_000;

// Neutralise spreadsheet formula injection and quote per RFC 4180.
function cell(v: unknown): string {
  let s = v === null || v === undefined ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return `"${s.replace(/"/g, '""')}"`;
}

export async function GET(req: NextRequest) {
  const g = guard(req, { perm: 'audit', adminOnly: true });
  if (g.res) return g.res;

  const filter = filterFromParams(req.nextUrl.searchParams);
  const { rows, total } = queryAudit(filter, MAX_ROWS, 0);

  const header = ['id', 'waktu_utc', 'kategori', 'severity', 'user', 'aksi', 'detail', 'ip', 'user_agent', 'session_ref'];
  const lines = [header.map(cell).join(',')];
  for (const r of rows) {
    lines.push(
      [r.id, r.created_at, r.category, r.severity, r.username, r.action, r.detail, r.ip, r.user_agent, r.session_ref]
        .map(cell)
        .join(','),
    );
  }

  logAudit({
    userId: g.user.id,
    username: g.user.username,
    action: 'audit.export',
    detail: `${rows.length}/${total} baris, filter ${JSON.stringify(filter)}`.slice(0, 500),
    category: 'security',
    ...auditCtx(req),
  });

  const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
  return new NextResponse('﻿' + lines.join('\r\n') + '\r\n', {
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="audit-${stamp}.csv"`,
      'Cache-Control': 'no-store',
    },
  });
}
