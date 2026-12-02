import { NextRequest, NextResponse } from 'next/server';
import { camera, cameraAudit, cameraGuard, readJson } from '@/lib/camera';

import { reqT } from '@/lib/i18n/core';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Ctx = { params: Promise<{ id: string }> };

async function personId(ctx: Ctx): Promise<number | null> {
  const n = Number((await ctx.params).id);
  return Number.isInteger(n) && n > 0 ? n : null;
}

/** PATCH /api/camera/people/:id {name?, note?} -> {person}. Renames follow into past events. */
export async function PATCH(req: NextRequest, ctx: Ctx) {
  const g = cameraGuard(req, { mutating: true });
  if (g.res) return g.res;
  const id = await personId(ctx);
  if (!id) return NextResponse.json({ error: reqT(req)('camera.err.bad_request') }, { status: 400 });
  const body = await readJson(req);
  const patch: { name?: unknown; note?: unknown } = {};
  if ('name' in body) patch.name = body.name;
  if ('note' in body) patch.note = body.note;
  const r = camera().faces.update(id, patch);
  if (!r.ok || !r.person) return NextResponse.json({ error: r.error || reqT(req)('camera.err.save') }, { status: r.status ?? 400 });
  cameraAudit(req, g.user, r.renamed ? 'camera.face.person.rename' : 'camera.face.person.edit', `person=${id}`, 'warning');
  return NextResponse.json({ person: r.person });
}

/** DELETE /api/camera/people/:id: removes the person, every embedding and the thumbnail for real. */
export async function DELETE(req: NextRequest, ctx: Ctx) {
  const g = cameraGuard(req, { mutating: true });
  if (g.res) return g.res;
  const id = await personId(ctx);
  if (!id) return NextResponse.json({ error: reqT(req)('camera.err.bad_request') }, { status: 400 });
  const r = camera().faces.remove(id);
  if (!r.ok) return NextResponse.json({ error: r.error || reqT(req)('camera.err.delete') }, { status: r.status ?? 400 });
  cameraAudit(req, g.user, 'camera.face.person.delete', `person=${id} samples=${r.samples ?? 0}`, 'warning');
  return NextResponse.json({ ok: true });
}
