import { NextRequest, NextResponse } from 'next/server';
import { camera, cameraAudit, cameraGuard } from '@/lib/camera';

import { reqT } from '@/lib/i18n/core';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const CHUNK_MAX = 1536 * 1024; // keep below the portal's 2 MB request cap

/**
 * POST /api/camera/upload?sid=<hex16-32>&n=<index>&last=0|1[&kind=clip|snapshot&dur=<sec>&score=<0-100>&mk=motion|manual]
 * Body: raw bytes of one chunk (application/octet-stream, <= 1.5 MB). Used by the "Perangkat ini"
 * source to store recordings/snapshots in the same library (source=browser). Chunks must arrive in
 * order from index 0 and belong to the uploading user; the container is verified by magic bytes
 * (webm/mp4/jpeg/png) and the total is capped (200 MB). Audited once per finished upload.
 */
export async function POST(req: NextRequest) {
  const g = cameraGuard(req, { mutating: true });
  if (g.res) return g.res;
  const sp = req.nextUrl.searchParams;
  const n = Number(sp.get('n'));
  if (!Number.isInteger(n) || n < 0 || n > 400) return NextResponse.json({ error: reqT(req)('camera.err.bad_request') }, { status: 400 });
  const len = Number(req.headers.get('content-length'));
  if (Number.isFinite(len) && len > CHUNK_MAX) return NextResponse.json({ error: reqT(req)('camera.err.chunk_big') }, { status: 413 });
  const buf = Buffer.from(await req.arrayBuffer());
  const kind = sp.get('kind') === 'snapshot' ? 'snapshot' : 'clip';
  const last = sp.get('last') === '1';
  const r = await camera().uploadChunk({
    userId: g.user.id,
    sid: sp.get('sid') ?? '',
    n,
    last,
    buf,
    kind,
    source: sp.get('src') === 'server' ? 'server' : 'browser',
    durationSec: Number(sp.get('dur')) || 0,
    score: sp.get('score') === null ? undefined : Number(sp.get('score')),
    meta: {
      kind: sp.get('mk') ?? undefined,
      // names are re-checked against the whitelist by the manager; `unknown` is a count
      people: (sp.get('pp') ?? '').split('|').filter((n) => n && n.length <= 40).slice(0, 12),
      unknown: Number(sp.get('uk')) || 0,
      audio: sp.get('au') === '1', // the clip carries microphone audio (flag only)
    },
  });
  if (!r.ok) return NextResponse.json({ error: r.error }, { status: r.status ?? 400 });
  if (last && r.event) cameraAudit(req, g.user, 'camera.upload', `event=${r.event.id} type=${r.event.type} source=${r.event.source} bytes=${r.event.bytes}`);
  return NextResponse.json({ ok: true, event: r.event ?? null });
}
