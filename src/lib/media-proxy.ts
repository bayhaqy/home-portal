// Validation + fetching helpers for the Hermes media proxy (/api/hermes/proxy).
// Self-contained (node: imports only) so it can be unit-tested with plain node.
//
// SSRF defence: https only, port 443 only, no credentials in the URL, DNS is
// resolved HERE, every returned address must be public, and the connection is
// pinned to the validated IP (custom lookup) so a DNS rebind between check and
// connect cannot redirect us. Redirects are followed manually (<= 3) and every
// hop goes through the same validation.
import crypto from 'node:crypto';
import dns from 'node:dns';
import fs from 'node:fs';
import https from 'node:https';
import net from 'node:net';
import path from 'node:path';
import type { IncomingMessage } from 'node:http';

export const MAX_REDIRECTS = 3;
export const TIMEOUT_MS = 15_000;
export const LIMITS = { image: 20 * 1024 * 1024, pdf: 30 * 1024 * 1024, stream: 200 * 1024 * 1024, text: 5 * 1024 * 1024 };
export const CACHE_MAX_BYTES = 200 * 1024 * 1024;
export const CACHE_MAX_FILE = 8 * 1024 * 1024; // only "small" images are cached on disk
export const CACHE_TTL_MS = 7 * 24 * 3600 * 1000;

export class ProxyError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

// ------------------------------------------------------------- IP validation

function parseV4(ip: string): number[] | null {
  const p = ip.split('.');
  if (p.length !== 4) return null;
  const n = p.map((x) => (/^\d{1,3}$/.test(x) ? Number(x) : NaN));
  return n.every((x) => x >= 0 && x <= 255) ? n : null;
}

export function isPrivateV4(ip: string): boolean {
  const o = parseV4(ip);
  if (!o) return true; // unparsable => refuse
  const [a, b, c] = o as [number, number, number, number];
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
  if (a === 169 && b === 254) return true; // link-local / cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true;
  if (a === 192 && b === 88 && c === 99) return true;
  if (a === 192 && b === 168) return true;
  if (a === 198 && (b === 18 || b === 19)) return true;
  if (a === 198 && b === 51 && c === 100) return true;
  if (a === 203 && b === 0 && c === 113) return true;
  if (a >= 224) return true; // multicast + reserved + broadcast
  return false;
}

function parseV6(ip: string): number[] | null {
  let s = ip.toLowerCase();
  const pct = s.indexOf('%');
  if (pct >= 0) s = s.slice(0, pct);
  // embedded dotted IPv4 tail
  const tail = /(\d{1,3}(?:\.\d{1,3}){3})$/.exec(s);
  if (tail) {
    const v4 = parseV4(tail[1] ?? '');
    if (!v4) return null;
    const hi = ((v4[0] ?? 0) << 8) | (v4[1] ?? 0);
    const lo = ((v4[2] ?? 0) << 8) | (v4[3] ?? 0);
    s = s.slice(0, s.length - (tail[1] ?? '').length) + hi.toString(16) + ':' + lo.toString(16);
  }
  const dbl = s.split('::');
  if (dbl.length > 2) return null;
  const head = dbl[0] ? dbl[0].split(':') : [];
  const rest = dbl.length === 2 && dbl[1] ? dbl[1].split(':') : [];
  let groups: string[];
  if (dbl.length === 2) {
    const missing = 8 - head.length - rest.length;
    if (missing < 1) return null;
    groups = [...head, ...Array<string>(missing).fill('0'), ...rest];
  } else groups = head;
  if (groups.length !== 8) return null;
  const out = groups.map((g) => (/^[0-9a-f]{1,4}$/.test(g) ? parseInt(g, 16) : NaN));
  return out.every((x) => Number.isFinite(x)) ? out : null;
}

export function isPrivateV6(ip: string): boolean {
  const g = parseV6(ip);
  if (!g) return true;
  const [g0, g1] = g as [number, number, number, number, number, number, number, number];
  // IPv4-mapped (::ffff:a.b.c.d) and IPv4-compatible (::a.b.c.d) -> judge the embedded v4
  if (g.slice(0, 5).every((x) => x === 0) && (g[5] === 0xffff || g[5] === 0)) {
    return isPrivateV4(`${(g[6] ?? 0) >> 8}.${(g[6] ?? 0) & 255}.${(g[7] ?? 0) >> 8}.${(g[7] ?? 0) & 255}`);
  }
  // Only global unicast 2000::/3 is acceptable; everything else (::1, ::, fc00::/7,
  // fe80::/10, ff00::/8, 64:ff9b::/96 NAT64, ...) is refused.
  if (g0 < 0x2000 || g0 > 0x3fff) return true;
  if (g0 === 0x2001 && (g1 <= 0x01ff || g1 === 0x0db8)) return true; // IETF protocol / Teredo / doc
  if (g0 === 0x2002) return true; // 6to4
  if (g0 === 0x3fff && g1 <= 0x0fff) return true; // documentation
  return false;
}

export function isPrivateIp(ip: string): boolean {
  const v = net.isIP(ip);
  if (v === 4) return isPrivateV4(ip);
  if (v === 6) return isPrivateV6(ip);
  return true;
}

// ----------------------------------------------------------- URL validation

export function validateUrl(raw: string): URL {
  if (!raw || raw.length > 2048 || /[\0\r\n]/.test(raw)) throw new ProxyError(400, 'URL tidak valid.');
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new ProxyError(400, 'URL tidak valid.');
  }
  if (u.protocol !== 'https:') throw new ProxyError(400, 'Hanya https yang diizinkan.');
  if (u.username || u.password) throw new ProxyError(400, 'URL dengan kredensial ditolak.');
  if (u.port && u.port !== '443') throw new ProxyError(400, 'Port selain 443 ditolak.');
  const host = u.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (!host) throw new ProxyError(400, 'URL tidak valid.');
  if (net.isIP(host)) {
    if (isPrivateIp(host)) throw new ProxyError(403, 'Alamat jaringan internal ditolak.');
  } else if (host === 'localhost' || /\.(local|localhost|internal|localdomain|lan|home|corp|intranet)$/.test(host) || !host.includes('.')) {
    throw new ProxyError(403, 'Nama host internal ditolak.');
  }
  return u;
}

export type Resolver = (host: string) => Promise<{ address: string; family: number }[]>;

const defaultResolver: Resolver = (host) => dns.promises.lookup(host, { all: true, verbatim: true });

/** Resolve a host and require EVERY address to be public. Returns the one to pin. */
export async function resolvePublic(host: string, resolver: Resolver = defaultResolver): Promise<{ address: string; family: number }> {
  const h = host.replace(/^\[|\]$/g, '');
  if (net.isIP(h)) {
    if (isPrivateIp(h)) throw new ProxyError(403, 'Alamat jaringan internal ditolak.');
    return { address: h, family: net.isIP(h) };
  }
  let addrs: { address: string; family: number }[];
  try {
    addrs = await resolver(h);
  } catch {
    throw new ProxyError(502, 'Host tidak ditemukan.');
  }
  if (!addrs.length) throw new ProxyError(502, 'Host tidak ditemukan.');
  if (addrs.some((a) => isPrivateIp(a.address))) throw new ProxyError(403, 'Host mengarah ke jaringan internal.');
  return addrs[0] as { address: string; family: number };
}

// ------------------------------------------------------------ type handling

export type Family = 'image' | 'pdf' | 'video' | 'audio' | 'text';

const ALLOWED: { re: RegExp; family: Family; ext: string }[] = [
  { re: /^image\/png$/, family: 'image', ext: 'png' },
  { re: /^image\/jpe?g$/, family: 'image', ext: 'jpg' },
  { re: /^image\/gif$/, family: 'image', ext: 'gif' },
  { re: /^image\/webp$/, family: 'image', ext: 'webp' },
  { re: /^image\/avif$/, family: 'image', ext: 'avif' },
  { re: /^image\/bmp$/, family: 'image', ext: 'bmp' },
  { re: /^video\/mp4$/, family: 'video', ext: 'mp4' },
  { re: /^video\/webm$/, family: 'video', ext: 'webm' },
  { re: /^video\/ogg$/, family: 'video', ext: 'ogv' },
  { re: /^audio\/(mpeg|mp3)$/, family: 'audio', ext: 'mp3' },
  { re: /^audio\/ogg$/, family: 'audio', ext: 'ogg' },
  { re: /^audio\/(wav|x-wav|wave)$/, family: 'audio', ext: 'wav' },
  { re: /^audio\/webm$/, family: 'audio', ext: 'webm' },
  { re: /^audio\/aac$/, family: 'audio', ext: 'aac' },
  { re: /^audio\/(mp4|x-m4a)$/, family: 'audio', ext: 'm4a' },
  { re: /^audio\/flac$/, family: 'audio', ext: 'flac' },
  { re: /^application\/pdf$/, family: 'pdf', ext: 'pdf' },
  { re: /^text\/plain$/, family: 'text', ext: 'txt' },
  { re: /^text\/csv$/, family: 'text', ext: 'csv' },
  { re: /^text\/markdown$/, family: 'text', ext: 'md' },
];

export function classifyType(contentType: string | undefined | null): { type: string; family: Family; ext: string } | null {
  const t = (contentType ?? '').split(';')[0]?.trim().toLowerCase() ?? '';
  if (!t) return null;
  const hit = ALLOWED.find((a) => a.re.test(t));
  if (!hit) return null;
  // Canonical type to send back (never echo odd aliases)
  const canon: Record<string, string> = { 'audio/mp3': 'audio/mpeg', 'audio/x-wav': 'audio/wav', 'audio/wave': 'audio/wav', 'audio/x-m4a': 'audio/mp4', 'image/jpg': 'image/jpeg' };
  return { type: canon[t] ?? t, family: hit.family, ext: hit.ext };
}

/** Real type from magic bytes for images / PDF, or null when it matches nothing. */
export function sniffType(b: Uint8Array): string | null {
  const s = (i: number, str: string) => str.split('').every((c, k) => b[i + k] === c.charCodeAt(0));
  if (b.length >= 8 && b[0] === 0x89 && s(1, 'PNG') && b[4] === 0x0d && b[5] === 0x0a) return 'image/png';
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.length >= 6 && (s(0, 'GIF87a') || s(0, 'GIF89a'))) return 'image/gif';
  if (b.length >= 12 && s(0, 'RIFF') && s(8, 'WEBP')) return 'image/webp';
  if (b.length >= 12 && s(4, 'ftyp') && (s(8, 'avif') || s(8, 'avis'))) return 'image/avif';
  if (b.length >= 2 && s(0, 'BM')) return 'image/bmp';
  if (b.length >= 5 && s(0, '%PDF-')) return 'application/pdf';
  return null;
}

/** Plain text must look like text: no NUL bytes and not an HTML/SVG/XML document. */
export function looksLikeText(b: Uint8Array): boolean {
  const n = Math.min(b.length, 4096);
  for (let i = 0; i < n; i++) if (b[i] === 0) return false;
  const head = Buffer.from(b.subarray(0, 512)).toString('utf8').trimStart().toLowerCase();
  return !/^(<!doctype|<html|<svg|<\?xml|<script|<head|<body)/.test(head);
}

export function safeFilename(urlPath: string, type: string, ext: string): string {
  let base = '';
  try {
    base = decodeURIComponent(urlPath.split('/').filter(Boolean).pop() ?? '');
  } catch {
    base = urlPath.split('/').filter(Boolean).pop() ?? '';
  }
  base = base.replace(/[^A-Za-z0-9._-]/g, '_').replace(/^\.+/, '').slice(0, 80);
  if (!base) base = 'berkas';
  if (!new RegExp(`\\.${ext}$`, 'i').test(base) && !(type === 'image/jpeg' && /\.jpe?g$/i.test(base))) base = `${base.replace(/\.[A-Za-z0-9]{1,5}$/, '')}.${ext}`;
  return base;
}

// -------------------------------------------------------------- fetch (pinned)

export interface UpstreamResult {
  res: IncomingMessage;
  finalUrl: URL;
}

function requestPinned(u: URL, ip: { address: string; family: number }, headers: Record<string, string>): Promise<IncomingMessage> {
  return new Promise((resolve, reject) => {
    const req = https.request(
      {
        protocol: 'https:',
        host: u.hostname.replace(/^\[|\]$/g, ''),
        port: 443,
        method: 'GET',
        path: u.pathname + u.search,
        agent: false,
        servername: net.isIP(u.hostname.replace(/^\[|\]$/g, '')) ? undefined : u.hostname,
        headers: { Host: u.host, ...headers },
        timeout: TIMEOUT_MS,
        // Pin: the socket connects to the address we validated, whatever DNS says now.
        lookup: ((_h: string, opts: unknown, cb: (...a: unknown[]) => void) => {
          if (opts && typeof opts === 'object' && (opts as { all?: boolean }).all) cb(null, [{ address: ip.address, family: ip.family }]);
          else cb(null, ip.address, ip.family);
        }) as never,
      },
      (res) => resolve(res),
    );
    const timer = setTimeout(() => req.destroy(new Error('timeout')), TIMEOUT_MS);
    req.on('response', () => clearTimeout(timer));
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', (e) => {
      clearTimeout(timer);
      reject(e);
    });
    req.end();
  });
}

/** GET with manual, re-validated redirects. No cookies / credentials are ever sent. */
export async function fetchUpstream(
  rawUrl: string,
  opts: { range?: string | null; resolver?: Resolver; request?: typeof requestPinned } = {},
): Promise<UpstreamResult> {
  let u = validateUrl(rawUrl);
  const request = opts.request ?? requestPinned;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const ip = await resolvePublic(u.hostname, opts.resolver);
    const headers: Record<string, string> = {
      'User-Agent': 'Mozilla/5.0 (compatible; MediaFetcher/1.0)',
      Accept: 'image/*,video/*,audio/*,application/pdf,text/plain,text/csv,text/markdown;q=0.9,*/*;q=0.1',
      'Accept-Encoding': 'identity',
    };
    if (opts.range && /^bytes=\d*-\d*$/.test(opts.range)) headers.Range = opts.range;
    let res: IncomingMessage;
    try {
      res = await request(u, ip, headers);
    } catch {
      throw new ProxyError(502, 'Gagal mengambil berkas dari sumber.');
    }
    const code = res.statusCode ?? 0;
    if (code >= 300 && code < 400 && res.headers.location) {
      res.resume();
      if (hop === MAX_REDIRECTS) throw new ProxyError(502, 'Terlalu banyak pengalihan.');
      let next: URL;
      try {
        next = new URL(res.headers.location, u);
      } catch {
        throw new ProxyError(502, 'Pengalihan tidak valid.');
      }
      u = validateUrl(next.toString()); // re-validate scheme / host / port every hop
      continue;
    }
    if (code !== 200 && code !== 206) {
      res.resume();
      throw new ProxyError(code === 404 ? 404 : 502, `Sumber membalas ${code || 'error'}.`);
    }
    return { res, finalUrl: u };
  }
  throw new ProxyError(502, 'Terlalu banyak pengalihan.');
}

/** Read the body fully, aborting past `max` bytes. */
export function readCapped(res: IncomingMessage, max: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let n = 0;
    res.on('data', (c: Buffer) => {
      n += c.length;
      if (n > max) {
        res.destroy();
        reject(new ProxyError(413, 'Berkas terlalu besar.'));
        return;
      }
      chunks.push(c);
    });
    res.on('end', () => resolve(Buffer.concat(chunks)));
    res.on('error', () => reject(new ProxyError(502, 'Koneksi ke sumber terputus.')));
    res.on('aborted', () => reject(new ProxyError(502, 'Koneksi ke sumber terputus.')));
  });
}

// ------------------------------------------------------------------- cache

export function cacheDir(): string {
  return path.join(process.cwd(), 'data', 'media-cache');
}

const keyOf = (url: string) => crypto.createHash('sha256').update(url).digest('hex');

export function cacheGet(url: string): { data: Buffer; type: string; name: string } | null {
  try {
    const k = keyOf(url);
    const meta = JSON.parse(fs.readFileSync(path.join(cacheDir(), `${k}.json`), 'utf8')) as { type: string; name: string; at: number };
    if (Date.now() - meta.at > CACHE_TTL_MS) {
      fs.rmSync(path.join(cacheDir(), `${k}.json`), { force: true });
      fs.rmSync(path.join(cacheDir(), `${k}.bin`), { force: true });
      return null;
    }
    return { data: fs.readFileSync(path.join(cacheDir(), `${k}.bin`)), type: meta.type, name: meta.name };
  } catch {
    return null;
  }
}

let lastPrune = 0;

export function cachePut(url: string, data: Buffer, type: string, name: string): void {
  if (data.length > CACHE_MAX_FILE) return;
  try {
    fs.mkdirSync(cacheDir(), { recursive: true });
    const k = keyOf(url);
    fs.writeFileSync(path.join(cacheDir(), `${k}.bin`), data);
    fs.writeFileSync(path.join(cacheDir(), `${k}.json`), JSON.stringify({ type, name, at: Date.now() }));
    if (Date.now() - lastPrune > 10 * 60 * 1000) {
      lastPrune = Date.now();
      cachePrune();
    }
  } catch {
    /* cache is best-effort */
  }
}

/** Drop expired entries, then oldest-first until under CACHE_MAX_BYTES. */
export function cachePrune(max = CACHE_MAX_BYTES): void {
  try {
    const dir = cacheDir();
    const entries: { k: string; at: number; size: number }[] = [];
    for (const f of fs.readdirSync(dir)) {
      if (!f.endsWith('.json')) continue;
      const k = f.slice(0, -5);
      try {
        const m = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')) as { at: number };
        const size = fs.statSync(path.join(dir, `${k}.bin`)).size;
        entries.push({ k, at: m.at, size });
      } catch {
        fs.rmSync(path.join(dir, f), { force: true });
        fs.rmSync(path.join(dir, `${k}.bin`), { force: true });
      }
    }
    let total = entries.reduce((s, e) => s + e.size, 0);
    entries.sort((a, b) => a.at - b.at);
    for (const e of entries) {
      if (total <= max && Date.now() - e.at <= CACHE_TTL_MS) continue;
      fs.rmSync(path.join(dir, `${e.k}.json`), { force: true });
      fs.rmSync(path.join(dir, `${e.k}.bin`), { force: true });
      total -= e.size;
    }
  } catch {
    /* ignore */
  }
}

// ------------------------------------------------------------- rate limit

const hits = new Map<string, number[]>();

/** Sliding-window per-user limiter (in memory; resets on restart). */
export function rateLimited(userId: string | number, limit = 300, windowMs = 60_000): boolean {
  const now = Date.now();
  const k = String(userId);
  const arr = (hits.get(k) ?? []).filter((t) => now - t < windowMs);
  if (arr.length >= limit) {
    hits.set(k, arr);
    return true;
  }
  arr.push(now);
  hits.set(k, arr);
  if (hits.size > 500) for (const [key, v] of hits) if (!v.some((t) => now - t < windowMs)) hits.delete(key);
  return false;
}

let active = 0;
export const MAX_CONCURRENT = 6;
export const acquireSlot = (): boolean => (active >= MAX_CONCURRENT ? false : (active++, true));
export const releaseSlot = (): void => {
  active = Math.max(0, active - 1);
};
