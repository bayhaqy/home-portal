import { NextRequest, NextResponse } from 'next/server';
import { camera, cameraGuard } from '@/lib/camera';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** GET /api/camera/people/:id/thumb: the small (96 px) enrollment thumbnail so the admin can tell people apart. */
export async function GET(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const g = cameraGuard(req);
  if (g.res) return g.res;
  const n = Number((await ctx.params).id);
  if (!Number.isInteger(n) || n <= 0) return NextResponse.json({ error: 'Permintaan tidak valid' }, { status: 400 });
  const buf = camera().faces.thumb(n);
  if (!buf) return NextResponse.json({ error: 'Tidak ada gambar mini.' }, { status: 404 });
  return new Response(new Uint8Array(buf), {
    headers: {
      'content-type': 'image/jpeg',
      'cache-control': 'private, no-store',
      'x-content-type-options': 'nosniff',
      'content-security-policy': "default-src 'none'; sandbox; frame-ancestors 'none'",
    },
  });
}
