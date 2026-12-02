import { NextRequest, NextResponse } from 'next/server';
import { reqT } from '@/lib/i18n/core';
import { hermesAudit, hermesGuard } from '@/lib/hermes';
import { cleanCategory, cleanContent, cleanId, run } from '../../../../../../server/hermes-memory';
import { memoryError } from '../_shared';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Ctx = { params: Promise<{ id: string }> };

/** PATCH /api/hermes/memory/:id {content?, category?} — edit a fact. */
export async function PATCH(req: NextRequest, { params }: Ctx) {
  const tr = reqT(req);
  const g = hermesGuard(req, { mutating: true });
  if (g.res) return g.res;
  const id = cleanId((await params).id);
  if (!id) return NextResponse.json({ error: tr('hermes.api.bad_id') }, { status: 400 });
  const body = (await req.json().catch(() => ({}))) as { content?: unknown; category?: unknown };
  const content = body.content === undefined ? undefined : cleanContent(body.content);
  if (content === null) return NextResponse.json({ error: tr('hermes.api.fact_required') }, { status: 400 });
  const category = body.category === undefined ? undefined : cleanCategory(body.category);
  if (category === null) return NextResponse.json({ error: tr('hermes.api.bad_category_rule') }, { status: 400 });
  if (content === undefined && category === undefined) return NextResponse.json({ error: tr('hermes.api.no_changes') }, { status: 400 });
  const r = await run({ op: 'update', id, content, category });
  if (!r.ok) return memoryError(r.error, tr);
  hermesAudit(req, g.user, 'hermes.memory.update', `fact=${id}`);
  return NextResponse.json({ ok: true });
}

/** DELETE /api/hermes/memory/:id — forget a fact for good. */
export async function DELETE(req: NextRequest, { params }: Ctx) {
  const tr = reqT(req);
  const g = hermesGuard(req, { mutating: true });
  if (g.res) return g.res;
  const id = cleanId((await params).id);
  if (!id) return NextResponse.json({ error: tr('hermes.api.bad_id') }, { status: 400 });
  const r = await run({ op: 'delete', id });
  if (!r.ok) return memoryError(r.error, tr);
  hermesAudit(req, g.user, 'hermes.memory.delete', `fact=${id}`);
  return NextResponse.json({ ok: true });
}
