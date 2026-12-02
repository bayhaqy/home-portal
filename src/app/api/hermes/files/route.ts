import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { NextRequest, NextResponse } from 'next/server';
import { hermesAudit, hermesGuard, hermesHome } from '@/lib/hermes';
import { reqT } from '@/lib/i18n/core';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * File manager over Hermes' OWN media folders (the same allowlisted roots as /api/hermes/media).
 *   GET    ?dir=<rel>                         list folders + files (empty dir = the roots)
 *   DELETE ?dir=<rel> | ?file=<rel>           remove a sub-folder (with content) or one file
 *   POST   ?action=mkdir|rename|move|upload   create folder / rename / move / upload
 * Hard limits: only inside an allowlisted root (realpath checked), never a root itself, never through a
 * symlink, never overwrite, no executable/script names, no upload bigger than UPLOAD_MAX.
 */
const roots = createRequire(path.join(process.cwd(), 'package.json'))(path.join(process.cwd(), 'server', 'hermes-media-roots.js')) as {
  ROOTS: string[];
  TYPES: Record<string, string>;
  allowedRoots(home: string, opts?: { browserHarness?: boolean }): string[];
};

const norm = (p: string) => (process.platform === 'win32' ? p.toLowerCase() : p);
const MAX_ENTRIES = 1500;
const UPLOAD_MAX = 60 * 1024 * 1024;
const BLOCKED_EXT = new Set(['.exe', '.bat', '.cmd', '.com', '.ps1', '.psm1', '.vbs', '.vbe', '.js', '.jse', '.wsf', '.msi', '.dll', '.lnk', '.scr', '.hta', '.jar', '.reg', '.sh', '.py', '.pyw', '.cpl', '.msc', '.url']);
const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i;

type Kind = 'image' | 'video' | 'audio' | 'pdf' | 'file';
function kindOf(mime: string | undefined): Kind {
  if (!mime) return 'file';
  if (mime.startsWith('image/')) return 'image';
  if (mime.startsWith('video/')) return 'video';
  if (mime.startsWith('audio/')) return 'audio';
  if (mime === 'application/pdf') return 'pdf';
  return 'file';
}

const toRel = (p: string) => p.split(path.sep).join('/');
const err = (error: string, status: number, extra: Record<string, unknown> = {}) => NextResponse.json({ error, ...extra }, { status });

function splitRel(rel: string): string[] | null {
  if (rel.length > 600 || /[\0\r\n:*?"<>|]/.test(rel)) return null;
  const parts = rel.split(/[\\/]+/).filter(Boolean);
  if (parts.some((s) => s === '..' || s === '.')) return null;
  return parts;
}

function rootOf(real: string): string | null {
  const r = norm(real);
  for (const root of roots.allowedRoots(hermesHome(), { browserHarness: false })) {
    const n = norm(root);
    if (r === n || r.startsWith(n + path.sep)) return root;
  }
  return null;
}

/** An existing entry (file or folder) inside a root; symlinks are refused. */
function resolveEntry(rel: string): { real: string; root: string; isDir: boolean; isRoot: boolean; size: number } | null {
  const parts = splitRel(rel);
  if (!parts || !parts.length) return null;
  const full = path.join(hermesHome(), ...parts);
  let real: string;
  try {
    if (fs.lstatSync(full).isSymbolicLink()) return null;
    real = fs.realpathSync.native(full);
  } catch {
    return null;
  }
  const root = rootOf(real);
  if (!root) return null;
  const st = fs.statSync(real);
  return { real, root, isDir: st.isDirectory(), isRoot: norm(real) === norm(root), size: st.size };
}

const resolveDir = (rel: string) => {
  const e = resolveEntry(rel);
  return e && e.isDir ? e : null;
};

/** A new file/folder name: one path segment, safe on Windows, not a script/executable. */
function validName(n: unknown, { file }: { file: boolean }): string | null {
  if (typeof n !== 'string') return null;
  const s = n.normalize('NFC').trim();
  if (!s || s.length > 120 || s === '.' || s === '..') return null;
  if (/[\\/:*?"<>|\0-\x1f]/.test(s) || /[. ]$/.test(s) || RESERVED.test(s)) return null;
  if (file && BLOCKED_EXT.has(path.extname(s).toLowerCase())) return null;
  return s;
}

/** Bounded recursive size/count of one folder. */
function measure(dir: string): { files: number; bytes: number } {
  let files = 0;
  let bytes = 0;
  let seen = 0;
  const stack = [dir];
  while (stack.length && seen < 6000) {
    const d = stack.pop()!;
    let ents: fs.Dirent[];
    try {
      ents = fs.readdirSync(d, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of ents) {
      if (++seen > 6000) break;
      if (e.isSymbolicLink()) continue;
      const full = path.join(d, e.name);
      if (e.isDirectory()) stack.push(full);
      else if (e.isFile()) {
        try {
          bytes += fs.statSync(full).size;
          files++;
        } catch {
          /* vanished */
        }
      }
    }
  }
  return { files, bytes };
}

export async function GET(req: NextRequest) {
  const tr = reqT(req);
  const g = hermesGuard(req);
  if (g.res) return g.res;
  const dir = (req.nextUrl.searchParams.get('dir') ?? '').trim();
  const home = hermesHome();

  if (!dir) {
    const items = [];
    for (const r of roots.ROOTS) {
      const rel = toRel(r);
      const d = resolveDir(rel);
      if (!d) continue;
      const m = measure(d.real);
      items.push({ kind: 'dir' as const, name: rel, rel, files: m.files, bytes: m.bytes, mtime: fs.statSync(d.real).mtimeMs, root: true });
    }
    return NextResponse.json({ dir: '', parent: null, items, truncated: false, canWrite: false });
  }

  const d = resolveDir(dir);
  if (!d) return err(tr('fapi.dir_missing'), 404);
  const rel = toRel(path.relative(home, d.real));
  const parentRel = d.isRoot ? '' : toRel(path.relative(home, path.dirname(d.real)));

  let ents: fs.Dirent[] = [];
  try {
    ents = fs.readdirSync(d.real, { withFileTypes: true });
  } catch {
    return err(tr('fapi.dir_unreadable'), 500);
  }
  const items = [];
  let truncated = false;
  for (const e of ents) {
    if (items.length >= MAX_ENTRIES) {
      truncated = true;
      break;
    }
    if (e.isSymbolicLink()) continue;
    const full = path.join(d.real, e.name);
    try {
      if (e.isDirectory()) {
        const st = fs.statSync(full);
        items.push({ kind: 'dir' as const, name: e.name, rel: toRel(path.relative(home, full)), mtime: st.mtimeMs, root: false });
      } else if (e.isFile()) {
        const mime = roots.TYPES[path.extname(e.name).toLowerCase()];
        const st = fs.statSync(full);
        items.push({ kind: kindOf(mime), name: e.name, rel: toRel(path.relative(home, full)), path: full, size: st.size, mtime: st.mtimeMs, previewable: !!mime });
      }
    } catch {
      /* vanished between readdir and stat */
    }
  }
  return NextResponse.json({ dir: rel, parent: parentRel, items, truncated, canWrite: true });
}

export async function DELETE(req: NextRequest) {
  const tr = reqT(req);
  const g = hermesGuard(req, { mutating: true });
  if (g.res) return g.res;
  const sp = req.nextUrl.searchParams;
  const file = (sp.get('file') ?? '').trim();
  const dir = (sp.get('dir') ?? '').trim();
  const rel = file || dir;
  if (!rel) return err(tr('fapi.target_required'), 400);
  const t = resolveEntry(rel);
  if (!t) return err(tr('fapi.gone'), 404, { gone: true });
  if (t.isRoot) return err(tr('fapi.root_no_delete'), 403);
  if (file && t.isDir) return err(tr('fapi.is_dir'), 400);
  if (!file && !t.isDir) return err(tr('fapi.is_file'), 400);
  const m = t.isDir ? measure(t.real) : { files: 1, bytes: t.size };
  try {
    fs.rmSync(t.real, { recursive: t.isDir, force: true });
  } catch {
    return err(tr('fapi.delete_failed'), 409);
  }
  hermesAudit(req, g.user, t.isDir ? 'hermes.files.delete_folder' : 'hermes.files.delete', `${path.basename(t.real)} (${m.files} berkas, ${m.bytes} B)`, 'warning');
  return NextResponse.json({ ok: true, freed: m.bytes, files: m.files });
}

export async function POST(req: NextRequest) {
  const tr = reqT(req);
  const g = hermesGuard(req, { mutating: true });
  if (g.res) return g.res;
  const sp = req.nextUrl.searchParams;
  const action = sp.get('action') ?? '';

  if (action === 'upload') {
    const d = resolveDir((sp.get('dir') ?? '').trim());
    if (!d) return err(tr('fapi.dest_invalid'), 404);
    const name = validName(sp.get('name'), { file: true });
    if (!name) return err(tr('fapi.name_blocked'), 400);
    const len = Number(req.headers.get('content-length') ?? '0');
    if (len > UPLOAD_MAX) return err(tr('fapi.too_big', { mb: UPLOAD_MAX / 1024 / 1024 }), 413);
    const buf = Buffer.from(await req.arrayBuffer());
    if (buf.length > UPLOAD_MAX) return err(tr('fapi.too_big', { mb: UPLOAD_MAX / 1024 / 1024 }), 413);
    const dest = path.join(d.real, name);
    try {
      fs.writeFileSync(dest, buf, { flag: 'wx' }); // never overwrite
    } catch (e) {
      return (e as NodeJS.ErrnoException).code === 'EEXIST' ? err(tr('fapi.exists_file'), 409) : err(tr('fapi.save_failed'), 500);
    }
    hermesAudit(req, g.user, 'hermes.files.upload', `${name} (${buf.length} B)`, 'info');
    return NextResponse.json({ ok: true, name, size: buf.length });
  }

  let body: Record<string, unknown> = {};
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return err(tr('fapi.bad_request'), 400);
  }
  const str = (k: string) => (typeof body[k] === 'string' ? (body[k] as string).trim() : '');

  if (action === 'mkdir') {
    const d = resolveDir(str('dir'));
    if (!d) return err(tr('fapi.parent_invalid'), 404);
    const name = validName(str('name'), { file: false });
    if (!name) return err(tr('fapi.folder_name_blocked'), 400);
    const dest = path.join(d.real, name);
    if (fs.existsSync(dest)) return err(tr('fapi.exists_item'), 409);
    try {
      fs.mkdirSync(dest);
    } catch {
      return err(tr('fapi.mkdir_failed'), 500);
    }
    hermesAudit(req, g.user, 'hermes.files.mkdir', name, 'info');
    return NextResponse.json({ ok: true });
  }

  if (action === 'rename' || action === 'move') {
    const t = resolveEntry(str('target'));
    if (!t) return err(tr('fapi.item_missing'), 404);
    if (t.isRoot) return err(tr('fapi.root_no_change'), 403);
    let destDir: string;
    let newName: string;
    if (action === 'rename') {
      const n = validName(str('name'), { file: !t.isDir });
      if (!n) return err(tr('fapi.name_blocked_short'), 400);
      newName = n;
      destDir = path.dirname(t.real);
    } else {
      const d = resolveDir(str('toDir'));
      if (!d) return err(tr('fapi.dest_invalid'), 404);
      if (t.isDir && (norm(d.real) === norm(t.real) || norm(d.real).startsWith(norm(t.real) + path.sep))) return err(tr('fapi.move_into_self'), 400);
      newName = path.basename(t.real);
      destDir = d.real;
    }
    const dest = path.join(destDir, newName);
    if (norm(dest) === norm(t.real)) return NextResponse.json({ ok: true, unchanged: true });
    if (fs.existsSync(dest)) return err(tr('fapi.exists_there'), 409);
    try {
      fs.renameSync(t.real, dest);
    } catch {
      return err(tr('fapi.move_failed'), 409);
    }
    hermesAudit(req, g.user, `hermes.files.${action}`, `${path.basename(t.real)} -> ${newName}`, 'info');
    return NextResponse.json({ ok: true });
  }

  return err(tr('fapi.unknown_action'), 400);
}
