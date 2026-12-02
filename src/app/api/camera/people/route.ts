import { NextRequest, NextResponse } from 'next/server';
import { camera, cameraAudit, cameraGuard, NO_STORE, readJson } from '@/lib/camera';

import { reqT } from '@/lib/i18n/core';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** GET /api/camera/people -> {people:[{id,name,note,created,samples,hasThumb}], limits}. Never embeddings. */
export async function GET(req: NextRequest) {
  const g = cameraGuard(req);
  if (g.res) return g.res;
  return NextResponse.json(camera().faces.status(), { headers: NO_STORE });
}

/** POST /api/camera/people {name, note?} -> {person}. Creates an (empty) whitelist entry. */
export async function POST(req: NextRequest) {
  const g = cameraGuard(req, { mutating: true });
  if (g.res) return g.res;
  const body = await readJson(req);
  const r = camera().faces.create(body.name, body.note);
  if (!r.ok || !r.person) return NextResponse.json({ error: r.error || reqT(req)('camera.err.add_person') }, { status: 400 });
  cameraAudit(req, g.user, 'camera.face.person.add', `person=${r.person.id}`, 'warning');
  return NextResponse.json({ person: r.person });
}
