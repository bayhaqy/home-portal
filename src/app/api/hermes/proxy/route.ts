import { Readable } from 'node:stream';
import { NextRequest, NextResponse } from 'next/server';
import { reqT } from '@/lib/i18n/core';
import { hermesAudit, hermesGuard } from '@/lib/hermes';
import type { TFn } from '@/lib/i18n/core';
import {
  LIMITS,
  ProxyError,
  acquireSlot,
  cacheGet,
  cachePut,
  classifyType,
  fetchUpstream,
  looksLikeText,
  rateLimited,
  readCapped,
  releaseSlot,
  safeFilename,
  sniffType,
} from '@/lib/media-proxy';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * GET /api/hermes/proxy?url=https://…[&download=1]
 *
 * Lets the chat show remote (https) images / video / audio / PDF / CSV / text
 * without opening the portal CSP to the internet: the browser only ever talks
 * to this same-origin route. Design (details in src/lib/media-proxy.ts):
 *   - admin + 'hermes' permission (hermesGuard), per-user rate limit
 *   - https/443 only, DNS resolved by us, all addresses must be public, the
 *     connection is pinned to the validated IP, <=3 manual redirects each
 *     re-validated, no cookies/credentials, generic User-Agent, 15 s timeout
 *   - content-type allowlist (no SVG/HTML), magic-byte sniffing for images/PDF,
 *     size caps, nosniff + sandbox CSP, attachment on download=1
 */

// The browser's PDF viewer refuses to render inside a sandboxed document, so PDFs get a
// locked-down CSP without the sandbox directive. frame-ancestors 'self' lets our own
// iframe embed it (next.config also relaxes X-Frame-Options to SAMEORIGIN for this route).
const MEDIA_CSP = "default-src 'none'; sandbox; frame-ancestors 'self'";
const PDF_CSP = "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'self'";

function headersFor(type: string, name: string, download: boolean): Record<string, string> {
  return {
    'Content-Type': type,
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': type === 'application/pdf' ? PDF_CSP : MEDIA_CSP,
    'Cache-Control': 'private, max-age=3600',
    'Content-Disposition': `${download ? 'attachment' : 'inline'}; filename="${name}"`,
    'Cross-Origin-Resource-Policy': 'same-origin',
  };
}

const fail = (e: unknown, tr: TFn) => {
  if (e instanceof ProxyError) {
    if (e.status >= 500) console.error('[hermes.proxy]', e.status, e.message);
    return NextResponse.json({ error: e.status >= 500 ? tr('hermes.api.proxy_fail') : e.message }, { status: e.status });
  }
  console.error('[hermes.proxy] unexpected', e instanceof Error ? e.message : 'error');
  return NextResponse.json({ error: tr('hermes.api.proxy_fail') }, { status: 502 });
};

export async function GET(req: NextRequest) {
  const tr = reqT(req);
  const g = hermesGuard(req);
  if (g.res) return g.res;
  if (rateLimited(g.user.id)) return NextResponse.json({ error: tr('hermes.api.proxy_rate') }, { status: 429, headers: { 'Retry-After': '30' } });

  const raw = req.nextUrl.searchParams.get('url') ?? '';
  const download = req.nextUrl.searchParams.get('download') === '1';
  const range = req.headers.get('range');

  // Disk cache first (small images only; no Range involved).
  if (!range) {
    const hit = cacheGet(raw);
    if (hit) return new Response(new Uint8Array(hit.data), { status: 200, headers: { ...headersFor(hit.type, hit.name, download), 'Content-Length': String(hit.data.length) } });
  }

  if (!acquireSlot()) return NextResponse.json({ error: tr('hermes.api.proxy_busy') }, { status: 429, headers: { 'Retry-After': '5' } });
  let released = false;
  let streaming = false;
  const release = () => {
    if (!released) {
      released = true;
      releaseSlot();
    }
  };

  try {
    const { res, finalUrl } = await fetchUpstream(raw, { range });
    if (!/^bytes=(?!0-)/.test(range ?? '')) hermesAudit(req, g.user, 'hermes.media.proxy', `host=${finalUrl.hostname}`);
    const cls = classifyType(res.headers['content-type']);
    if (!cls) {
      res.destroy();
      throw new ProxyError(415, tr('hermes.api.proxy_type'));
    }
    const name = safeFilename(finalUrl.pathname, cls.type, cls.ext);
    const declared = Number(res.headers['content-length'] ?? NaN);

    // ---- buffered families: images, PDF, text
    if (cls.family === 'image' || cls.family === 'pdf' || cls.family === 'text') {
      const cap = cls.family === 'image' ? LIMITS.image : cls.family === 'pdf' ? LIMITS.pdf : LIMITS.text;
      if (Number.isFinite(declared) && declared > cap) {
        res.destroy();
        throw new ProxyError(413, tr('hermes.api.proxy_big'));
      }
      const data = await readCapped(res, cap);
      let type = cls.type;
      if (cls.family === 'text') {
        if (!looksLikeText(data)) throw new ProxyError(415, tr('hermes.api.proxy_text'));
        type = `${cls.type}; charset=utf-8`;
      } else {
        const sniffed = sniffType(data);
        if (!sniffed) throw new ProxyError(415, tr('hermes.api.proxy_mismatch'));
        // The bytes decide: image header must be an image, PDF a PDF.
        if ((cls.family === 'pdf') !== (sniffed === 'application/pdf')) throw new ProxyError(415, tr('hermes.api.proxy_mismatch'));
        type = sniffed;
      }
      const finalName = type.startsWith('image/') || type === 'application/pdf' ? safeFilename(finalUrl.pathname, type, classifyType(type)?.ext ?? cls.ext) : name;
      if (cls.family === 'image') cachePut(raw, data, type, finalName);
      return new Response(new Uint8Array(data), { status: 200, headers: { ...headersFor(type, finalName, download), 'Content-Length': String(data.length) } });
    }

    // ---- streamed families: video / audio (Range passthrough, 200 MB cap)
    if (Number.isFinite(declared) && declared > LIMITS.stream) {
      res.destroy();
      throw new ProxyError(413, tr('hermes.api.proxy_big'));
    }
    const h = headersFor(cls.type, name, download);
    h['Accept-Ranges'] = res.headers['accept-ranges'] === 'bytes' ? 'bytes' : 'none';
    if (Number.isFinite(declared)) h['Content-Length'] = String(declared);
    const cr = res.headers['content-range'];
    if (res.statusCode === 206 && typeof cr === 'string' && /^bytes \d+-\d+\/(\d+|\*)$/.test(cr)) h['Content-Range'] = cr;
    const status = res.statusCode === 206 && h['Content-Range'] ? 206 : 200;
    let sent = 0;
    res.on('data', (c: Buffer) => {
      sent += c.length;
      if (sent > LIMITS.stream) res.destroy();
    });
    streaming = true;
    res.on('close', release);
    const stream = Readable.toWeb(res) as unknown as ReadableStream<Uint8Array>;
    return new Response(stream, { status, headers: h });
  } catch (e) {
    release();
    return fail(e, tr);
  } finally {
    if (!streaming) release();
  }
}
