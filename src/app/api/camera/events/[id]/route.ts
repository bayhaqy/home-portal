import fs from 'node:fs';
import { Readable } from 'node:stream';
import { NextRequest, NextResponse } from 'next/server';
import { camera, cameraAudit, cameraGuard } from '@/lib/camera';

import { reqT } from '@/lib/i18n/core';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * GET /api/camera/events/:id?kind=file|thumb[&download=1]
 * Serves a recording / snapshot / thumbnail from data/camera. The client only ever names an event
 * id; the path comes from the database and is re-validated to stay inside data/camera. HTTP Range
 * is supported (Safari needs it for <video>). Played (first byte range) and downloaded files are audited.
 */
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const g = cameraGuard(req);
  if (g.res) return g.res;
  const { id } = await params;
  const n = Number(id);
  if (!Number.isInteger(n) || n <= 0) return NextResponse.json({ error: reqT(req)('camera.err.bad_request') }, { status: 400 });
  const kind = req.nextUrl.searchParams.get('kind') === 'thumb' ? 'thumb' : 'file';
  const download = req.nextUrl.searchParams.get('download') === '1';
  const f = camera().mediaFor(n, kind);
  if (!f) return NextResponse.json({ error: reqT(req)('camera.err.file_not_found') }, { status: 404 });

  const headers: Record<string, string> = {
    'Content-Type': f.type,
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'private, max-age=600',
    'Content-Security-Policy': "default-src 'none'; sandbox; frame-ancestors 'none'",
    'Content-Disposition': `${download ? 'attachment' : 'inline'}; filename="${f.name.replace(/[^A-Za-z0-9._-]/g, '_')}"`,
    'Accept-Ranges': 'bytes',
  };

  let start = 0;
  let end = f.size - 1;
  let status = 200;
  const range = req.headers.get('range');
  if (range && f.size > 0) {
    const m = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
    if (!m || (!m[1] && !m[2])) return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${f.size}` } });
    if (m[1]) {
      start = Number(m[1]);
      end = m[2] ? Math.min(Number(m[2]), f.size - 1) : f.size - 1;
    } else {
      start = Math.max(0, f.size - Number(m[2]));
    }
    if (!Number.isFinite(start) || start > end || start >= f.size) {
      return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${f.size}` } });
    }
    status = 206;
    headers['Content-Range'] = `bytes ${start}-${end}/${f.size}`;
  }
  headers['Content-Length'] = String(f.size === 0 ? 0 : end - start + 1);

  if (kind === 'file' && (download || start === 0)) {
    cameraAudit(req, g.user, download ? 'camera.download' : 'camera.play', `event=${n} type=${f.event.type} source=${f.event.source}`);
  }
  if (f.size === 0) return new Response(null, { status: 200, headers });
  const stream = fs.createReadStream(f.abs, { start, end });
  req.signal.addEventListener('abort', () => stream.destroy(), { once: true });
  return new Response(Readable.toWeb(stream) as unknown as ReadableStream<Uint8Array>, { status, headers });
}

/** DELETE /api/camera/events/:id — removes the row and its files. Audited. */
export async function DELETE(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const g = cameraGuard(req, { mutating: true });
  if (g.res) return g.res;
  const { id } = await params;
  const n = Number(id);
  if (!Number.isInteger(n) || n <= 0) return NextResponse.json({ error: reqT(req)('camera.err.bad_request') }, { status: 400 });
  const ev = camera().getEvent(n);
  if (!ev) return NextResponse.json({ error: reqT(req)('camera.err.rec_not_found') }, { status: 404 });
  if (!camera().deleteEvent(n)) return NextResponse.json({ error: reqT(req)('camera.err.rec_running') }, { status: 409 });
  cameraAudit(req, g.user, 'camera.delete', `event=${n} type=${ev.type} source=${ev.source}`, 'warning');
  return NextResponse.json({ ok: true });
}
