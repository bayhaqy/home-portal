import { NextRequest, NextResponse } from 'next/server';
import { reqT } from '@/lib/i18n/core';
import { hermesAudit, hermesGuard } from '@/lib/hermes';
import { memoryError } from './_shared';
import { cleanCategory, cleanContent, cleanLimit, run } from '../../../../../server/hermes-memory';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** GET /api/hermes/memory?q=&category=&limit= — list / search the holographic facts. */
export async function GET(req: NextRequest) {
  const tr = reqT(req);
  const g = hermesGuard(req);
  if (g.res) return g.res;
  const sp = req.nextUrl.searchParams;
  const rawCat = sp.get('category');
  const category = rawCat ? cleanCategory(rawCat) : undefined;
  if (rawCat && !category) return NextResponse.json({ error: tr('hermes.api.bad_category') }, { status: 400 });
  const r = await run({ op: 'list', query: (sp.get('q') ?? '').slice(0, 200), category, limit: cleanLimit(sp.get('limit')) });
  if (!r.ok) return memoryError(r.error, tr);
  return NextResponse.json({ facts: r.facts, total: r.total, categories: r.categories });
}

/** POST /api/hermes/memory {content, category?} — add a fact. */
export async function POST(req: NextRequest) {
  const tr = reqT(req);
  const g = hermesGuard(req, { mutating: true });
  if (g.res) return g.res;
  const body = (await req.json().catch(() => ({}))) as { content?: unknown; category?: unknown };
  const content = cleanContent(body.content);
  if (!content) return NextResponse.json({ error: tr('hermes.api.fact_required') }, { status: 400 });
  const category = body.category === undefined || body.category === '' ? 'general' : cleanCategory(body.category);
  if (!category) return NextResponse.json({ error: tr('hermes.api.bad_category_rule') }, { status: 400 });
  const r = await run({ op: 'create', content, category });
  if (!r.ok) return memoryError(r.error, tr);
  hermesAudit(req, g.user, 'hermes.memory.create', `fact=${String(r.id)}`);
  return NextResponse.json({ ok: true, id: r.id });
}
