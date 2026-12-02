import { NextRequest, NextResponse } from 'next/server';
import { camera, cameraAudit, cameraGuard } from '@/lib/camera';

import { reqT } from '@/lib/i18n/core';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const MAX_BYTES = 1536 * 1024; // portal body cap is 2 MB

/**
 * POST /api/camera/people/:id/samples[?from=server]
 * Adds one enrollment sample. from=server uses the current frame of the server webcam (no body);
 * otherwise the body is one JPEG/PNG (browser camera frame or an uploaded photo, <= 1.5 MB).
 * The image is analysed in memory and discarded; only the 128-number embedding (and, for the first
 * sample, a 96 px thumbnail) is kept. Response: quality verdict + the updated person, never the embedding.
 */
export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const g = cameraGuard(req, { mutating: true });
  if (g.res) return g.res;
  const id = Number((await ctx.params).id);
  if (!Number.isInteger(id) || id <= 0) return NextResponse.json({ error: reqT(req)('camera.err.bad_request') }, { status: 400 });
  const fromServer = req.nextUrl.searchParams.get('from') === 'server';
  let jpeg: Buffer | undefined;
  if (!fromServer) {
    const len = Number(req.headers.get('content-length'));
    if (Number.isFinite(len) && len > MAX_BYTES) return NextResponse.json({ error: reqT(req)('camera.err.image_big') }, { status: 413 });
    jpeg = Buffer.from(await req.arrayBuffer());
    if (jpeg.length > MAX_BYTES) return NextResponse.json({ error: reqT(req)('camera.err.image_big') }, { status: 413 });
  }
  const r = await camera().faces.addSample(id, fromServer ? { from: 'server' } : { jpeg });
  if (r.ok) cameraAudit(req, g.user, 'camera.face.sample.add', `person=${id} samples=${r.person?.samples ?? '?'}`, 'warning');
  const { status, ...body } = r;
  return NextResponse.json(body, { status: r.ok ? 200 : (status ?? 422) });
}
