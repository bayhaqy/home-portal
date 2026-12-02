import fs from 'node:fs';
import os from 'node:os';
import { createRequire } from 'node:module';
import path from 'node:path';
import { Readable } from 'node:stream';
import { NextRequest, NextResponse } from 'next/server';
import { reqT } from '@/lib/i18n/core';
import { hermesAudit, hermesGuard, hermesHome } from '@/lib/hermes';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * GET /api/hermes/media?path=<absolute path>[&download=1]
 *
 * Serves images/audio/video/PDF/CSV/text that Hermes' tools wrote to its OWN media caches
 * (image_generate, text_to_speech, computer_use / browser screenshots, vision
 * uploads) so the chat can show them. Security:
 *   - admin + 'hermes' permission (hermesGuard), GET only, no CORS
 *   - the path is resolved AND realpath'ed (junctions/symlinks followed) and
 *     must sit inside one of the allowlisted cache roots below (no traversal)
 *   - extension allowlist (no SVG/HTML: never anything the browser can execute)
 *   - size cap, nosniff, sandboxing CSP, private caching
 */

// ROOTS / TYPES / allowedRoots live in server/hermes-media-roots.js: one source shared with the
// auto-cleanup job, so what may be served is exactly what may be deleted.
const roots = createRequire(path.join(process.cwd(), 'package.json'))(path.join(process.cwd(), 'server', 'hermes-media-roots.js')) as {
  TYPES: Record<string, string>;
  DOWNLOAD_ONLY: Set<string>;
  allowedRoots(home: string, opts?: { browserHarness?: boolean }): string[];
};
const TYPES = roots.TYPES;

const MAX_BYTES = 200 * 1024 * 1024;

const DOWNLOADS_EXT = new Set(['.docx', '.xlsx', '.pptx', '.doc', '.xls', '.ppt', '.odt', '.ods', '.rtf', '.pdf', '.csv']);
function downloadsRoot(): string | null {
  try {
    return fs.realpathSync.native(path.join(os.homedir(), 'Downloads'));
  } catch {
    return null;
  }
}

const norm = (p: string) => (process.platform === 'win32' ? p.toLowerCase() : p);

const allowedRoots = () => roots.allowedRoots(hermesHome());

/** Map Hermes' display forms (~/.hermes/…, $HERMES_HOME/…) to the real home. */
function expandHome(p: string): string {
  const m = /^(?:~[\\/]\.hermes|\$HERMES_HOME|%HERMES_HOME%)(?=[\\/])/i.exec(p);
  return m ? path.join(hermesHome(), p.slice(m[0].length)) : p;
}

function resolveSafe(raw: string): { file: string; type: string; size: number } | null {
  if (!raw || raw.length > 1024 || /[\0\r\n]/.test(raw)) return null;
  let p = raw.trim().replace(/^file:\/\/\/?/i, '');
  try {
    if (/%[0-9a-f]{2}/i.test(p) && raw.startsWith('file:')) p = decodeURIComponent(p);
  } catch {
    return null;
  }
  p = expandHome(p);
  if (!path.isAbsolute(p)) return null;
  if (process.platform === 'win32' && /^[\\/]{2}/.test(p)) return null; // no UNC / device paths
  const type = TYPES[path.extname(p).toLowerCase()];
  if (!type) return null;
  let real: string;
  try {
    real = fs.realpathSync.native(path.resolve(p));
  } catch {
    return null;
  }
  // The extension must still hold after following links.
  if (TYPES[path.extname(real).toLowerCase()] !== type) return null;
  const r = norm(real);
  const within = (root: string) => r.startsWith(norm(root.endsWith(path.sep) ? root : root + path.sep));
  // Documents the agent saved in the owner's Downloads folder (Office files, PDF, CSV only: never .txt/.json/.zip,
  // which could be anything the owner keeps there).
  const inDownloads = DOWNLOADS_EXT.has(path.extname(real).toLowerCase()) && downloadsRoot() !== null && within(downloadsRoot() as string);
  if (!allowedRoots().some(within) && !inDownloads) return null;
  let st: fs.Stats;
  try {
    st = fs.statSync(real);
  } catch {
    return null;
  }
  if (!st.isFile() || st.size > MAX_BYTES) return null;
  return { file: real, type, size: st.size };
}

export async function GET(req: NextRequest) {
  const tr = reqT(req);
  const g = hermesGuard(req);
  if (g.res) return g.res;
  const raw = req.nextUrl.searchParams.get('path') ?? '';
  const f = resolveSafe(raw);
  if (!f) return NextResponse.json({ error: tr('hermes.api.media_missing') }, { status: 404 });

  const name = path.basename(f.file).replace(/[^A-Za-z0-9._-]/g, '_');
  const headers: Record<string, string> = {
    'Content-Type': f.type,
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'private, max-age=600',
    // Chrome will not render a PDF inside a sandboxed document; PDFs get a locked-down CSP without it.
    'Content-Security-Policy': f.type === 'application/pdf' ? "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'self'" : "default-src 'none'; sandbox; frame-ancestors 'self'",
    'Content-Disposition': `${req.nextUrl.searchParams.get('download') === '1' || roots.DOWNLOAD_ONLY.has(path.extname(f.file).toLowerCase()) ? 'attachment' : 'inline'}; filename="${name}"`,
    'Accept-Ranges': 'bytes',
  };

  // Byte ranges (Safari needs them for <audio>/<video>).
  let start = 0;
  let end = f.size - 1;
  let status = 200;
  const range = req.headers.get('range');
  if (range && f.size > 0) {
    const m = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
    if (!m || (!m[1] && !m[2])) {
      return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${f.size}` } });
    }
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
  if (f.size === 0) return new Response(null, { status: 200, headers });

  const stream = fs.createReadStream(f.file, { start, end });
  return new Response(Readable.toWeb(stream) as unknown as ReadableStream<Uint8Array>, { status, headers });
}

/**
 * DELETE /api/hermes/media?path=<absolute path>
 * Permanently removes ONE file the GET route could serve (same resolveSafe allowlist + realpath
 * checks). Audited with basename + size only. 404 = already gone.
 */
export async function DELETE(req: NextRequest) {
  const tr = reqT(req);
  const g = hermesGuard(req, { mutating: true });
  if (g.res) return g.res;
  const raw = req.nextUrl.searchParams.get('path') ?? '';
  const f = resolveSafe(raw);
  if (!f) {
    // Distinguish "already gone" (UI may drop it) from "exists but outside Hermes' own folders" (stays; say why).
    let exists = false;
    try {
      let p = raw.trim().replace(/^file:\/\/\/?/i, '');
      p = expandHome(p);
      exists = path.isAbsolute(p) && p.length < 1024 && !/[\0\r\n]/.test(p) && fs.existsSync(p);
    } catch {
      exists = false;
    }
    if (exists) return NextResponse.json({ error: tr('hermes.api.media_outside'), outside: true }, { status: 403 });
    return NextResponse.json({ error: tr('hermes.api.media_gone'), gone: true }, { status: 404 });
  }
  try {
    fs.unlinkSync(f.file);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return NextResponse.json({ error: tr('hermes.api.media_gone') }, { status: 404 });
    return NextResponse.json({ error: tr('hermes.api.media_busy') }, { status: 409 });
  }
  hermesAudit(req, g.user, 'hermes.media.delete', `${path.basename(f.file)} (${f.size} B)`, 'warning');
  return NextResponse.json({ ok: true, freed: f.size });
}
