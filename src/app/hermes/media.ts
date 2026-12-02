import { ht } from './i18n-helper';

// Client helpers for media that Hermes' tools produce (generated images, TTS
// audio, screenshots) and for media the assistant links to. Local files are
// served by /api/hermes/media (Hermes' own cache folders only); remote https
// files go through /api/hermes/proxy (SSRF-safe, same-origin, so the portal CSP
// stays closed). Anything else simply falls back to a plain link/label.

export type MediaKind = 'image' | 'audio' | 'video';
export type ArtifactKind = 'image' | 'audio' | 'video' | 'pdf' | 'csv' | 'text' | 'file';
export interface Artifact {
  kind: ArtifactKind;
  url: string;
  name?: string;
}

const IMG_EXT = /\.(png|jpe?g|gif|webp|avif|bmp)$/i;
const AUD_EXT = /\.(mp3|ogg|opus|oga|wav|m4a|aac|flac)$/i;
const VID_EXT = /\.(mp4|webm|ogv)$/i;
const PDF_EXT = /\.pdf$/i;
const CSV_EXT = /\.csv$/i;
const TXT_EXT = /\.(txt|md|markdown)$/i;
const DOC_EXT = /\.(docx?|xlsx?|pptx?|odt|ods|rtf|zip)$/i;
const ALL_EXT = 'png|jpe?g|gif|webp|avif|bmp|mp3|ogg|opus|oga|wav|m4a|aac|flac|mp4|webm|ogv|pdf|csv|txt|md|markdown|docx?|xlsx?|pptx?|odt|ods|rtf|zip';

export function isLocalPath(s: string): boolean {
  return /^[A-Za-z]:[\\/]/.test(s) || /^\/(?!\/)/.test(s) || /^~[\\/]/.test(s) || /^file:\/\//i.test(s);
}

function stripQuery(s: string): string {
  return s.replace(/[?#].*$/, '');
}

const DATA_IMG_HEAD = /^data:image\/(png|jpe?g|gif|webp|avif|bmp);base64,/i;

export function mediaKind(ref: string): MediaKind | null {
  const r = ref.trim();
  if (DATA_IMG_HEAD.test(r)) return 'image';
  if (/^data:audio\//i.test(r)) return 'audio';
  const p = stripQuery(r);
  if (IMG_EXT.test(p)) return 'image';
  if (AUD_EXT.test(p)) return 'audio';
  if (VID_EXT.test(p)) return 'video';
  return null;
}

/** Kind of ANY previewable artifact (media + pdf/csv/text), or null. */
export function artifactKind(ref: string): ArtifactKind | null {
  const k = mediaKind(ref);
  if (k) return k;
  const p = stripQuery(ref.trim());
  if (PDF_EXT.test(p)) return 'pdf';
  if (CSV_EXT.test(p)) return 'csv';
  if (TXT_EXT.test(p)) return 'text';
  if (DOC_EXT.test(p)) return 'file';
  return null;
}

/**
 * Same-origin URL the browser may load for a reference, or '' when it cannot be
 * served. https -> /api/hermes/proxy, local path -> /api/hermes/media,
 * data:image / existing portal URLs pass through. `download` adds &download=1.
 */
export function mediaUrl(src: string, opts: { download?: boolean } = {}): string {
  const r = src.trim().replace(/^["'`]+|["'`]+$/g, '');
  if (!r) return '';
  const dl = !!opts.download;
  if (DATA_IMG_HEAD.test(r) && /^data:[^,]+,[A-Za-z0-9+/=\s]+$/i.test(r)) return r;
  const portal = /^\/api\/hermes\/(?:media|proxy)\?/.exec(r);
  if (portal) {
    const base = r.replace(/&download=1\b/g, '');
    return dl ? `${base}&download=1` : base;
  }
  if (/^https:\/\//i.test(r)) return `/api/hermes/proxy?url=${encodeURIComponent(r)}${dl ? '&download=1' : ''}`;
  if (isLocalPath(r)) return `/api/hermes/media?path=${encodeURIComponent(r)}${dl ? '&download=1' : ''}`;
  return '';
}

/** URL the browser may load for a media reference, or null. */
export function mediaSrc(ref: string, download = false): string | null {
  return mediaUrl(ref, { download }) || null;
}

export function fileName(ref: string): string {
  if (ref.startsWith('data:')) return 'gambar';
  let p = stripQuery(ref).replace(/[\\/]+$/, '');
  const px = /^\/api\/hermes\/(?:media|proxy)\?/.test(ref) ? /[?&](?:path|url)=([^&]+)/.exec(ref)?.[1] : undefined;
  if (px) {
    try {
      p = stripQuery(decodeURIComponent(px)).replace(/[\\/]+$/, '');
    } catch {
      /* keep p */
    }
  }
  let n = p.split(/[\\/]/).pop() || p;
  try {
    n = decodeURIComponent(n);
  } catch {
    /* keep */
  }
  return n.slice(0, 120) || ht('hermes.media.file');
}

const MEDIA_TAG = /MEDIA:\s*(`[^`\n]+`|"[^"\n]+"|'[^'\n]+'|(?:[A-Za-z]:[\\/]|\/|~[\\/])[^\s"'`<>|]+)/g;
const ABS_MEDIA_PATH = new RegExp(`(?:[A-Za-z]:[\\\\/]|\\/(?=[A-Za-z]))[^\\s"'\`<>|,;)\\]]*?\\.(?:${ALL_EXT})\\b`, 'gi');
const DATA_IMG = /data:image\/(?:png|jpe?g|gif|webp|avif|bmp);base64,[A-Za-z0-9+/=]{40,}/g;
const HTTPS_MEDIA = new RegExp(`https:\\/\\/[^\\s"'<>)\\]]+?\\.(?:${ALL_EXT})(?=[?#,;:!\\s"'<>)\\]]|$)(?:\\?[^\\s"'<>)\\]]*)?`, 'gi');
const ANY_URL = /https?:\/\/[^\s"'<>)\]]+/g;
const MD_IMAGE_HTTPS = /!\[[^\]\n]*\]\((https:\/\/[^)\s]+)\)/g;

/** Media references found in free text / JSON text (deduplicated, bounded). */
export function extractMediaRefs(text: string | undefined | null, max = 8): string[] {
  if (!text) return [];
  const out: string[] = [];
  const push = (s: string) => {
    const v = s.trim().replace(/^["'`]+|["'`]+$/g, '').replace(/\\\\/g, '\\');
    if (v && !out.includes(v) && mediaKind(v)) out.push(v);
  };
  const t = text.length > 400_000 ? text.slice(0, 400_000) : text;
  for (const m of t.matchAll(MEDIA_TAG)) push(m[1] ?? '');
  // URL paths such as https://host/a/b.png must not be mistaken for local files
  for (const m of t.replace(ANY_URL, ' ').matchAll(ABS_MEDIA_PATH)) push(m[0]);
  for (const m of t.matchAll(DATA_IMG)) push(m[0]);
  for (const m of t.matchAll(HTTPS_MEDIA)) push(m[0]);
  return out.slice(0, max);
}

/**
 * Every previewable artifact in a text / tool result (images, audio, video,
 * PDF, CSV, text files; MEDIA: tags, absolute paths, https URLs, markdown
 * images without extension). Deduplicated by URL, bounded.
 */
export function extractArtifacts(text: string, max = 50): Artifact[] {
  if (!text) return [];
  const out: Artifact[] = [];
  const seen = new Set<string>();
  const push = (raw: string, forced?: ArtifactKind) => {
    const v = raw.trim().replace(/^["'`]+|["'`]+$/g, '').replace(/\\\\/g, '\\').replace(/[.,;:!?]+$/, '');
    if (!v || seen.has(v) || out.length >= max) return;
    const kind: ArtifactKind | null = forced ?? artifactKind(v);
    if (!kind) return;
    seen.add(v);
    out.push({ kind, url: v, name: v.startsWith('data:') ? undefined : fileName(v) });
  };
  const t = text.length > 400_000 ? text.slice(0, 400_000) : text;
  for (const m of t.matchAll(MD_IMAGE_HTTPS)) push(m[1] ?? '', 'image');
  for (const m of t.matchAll(MEDIA_TAG)) {
    const v = (m[1] ?? '').trim().replace(/^["'`]+|["'`]+$/g, '');
    if (artifactKind(v)) push(v);
    else if (v && !seen.has(v) && out.length < max) {
      seen.add(v);
      out.push({ kind: 'file', url: v, name: fileName(v) });
    }
  }
  for (const m of t.replace(ANY_URL, ' ').matchAll(ABS_MEDIA_PATH)) push(m[0]);
  for (const m of t.matchAll(DATA_IMG)) push(m[0]);
  for (const m of t.matchAll(HTTPS_MEDIA)) push(m[0]);
  return out;
}

/** Deep-collect string values under keys that typically carry media (image, file_path, url…). */
export function mediaFromJson(v: unknown, max = 8): string[] {
  const out: string[] = [];
  const walk = (x: unknown, depth: number) => {
    if (out.length >= max || depth > 6) return;
    if (typeof x === 'string') {
      const s = x.trim();
      if (s.length < 4096 || s.startsWith('data:image/')) {
        if (mediaKind(s) && (isLocalPath(s) || /^https:\/\//i.test(s) || s.startsWith('data:image/'))) {
          if (!out.includes(s)) out.push(s);
        }
      }
      return;
    }
    if (Array.isArray(x)) {
      for (const y of x) walk(y, depth + 1);
      return;
    }
    if (x && typeof x === 'object') for (const y of Object.values(x as Record<string, unknown>)) walk(y, depth + 1);
  };
  walk(v, 0);
  return out;
}
