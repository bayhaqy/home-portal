// Collect every file/media Hermes produced in a session (pure; uses media.ts helpers).
import { extractMediaRefs, fileName, isLocalPath, mediaFromJson, mediaKind, mediaSrc, type MediaKind } from './media';
import { tryJson, type Item } from './lib';

export type FileKind = MediaKind | 'pdf' | 'file';

export interface SessionFile {
  ref: string;
  name: string;
  kind: FileKind;
  /** URL to open inline (null: cannot be loaded by the browser) */
  src: string | null;
  download: string | null;
  source: string;
}

const DOC_PATH = /(?:[A-Za-z]:[\\/]|\/(?=[A-Za-z]))[^\s"'`<>|,;)\]]*?\.(?:pdf|docx?|xlsx?|pptx?|csv|zip|txt|md|json)\b/gi;
const MEDIA_DOC_TAG = /MEDIA:\s*(`[^`\n]+`|"[^"\n]+"|'[^'\n]+'|(?:[A-Za-z]:[\\/]|\/|~[\\/])[^\s"'`<>|]+)/g;

function docKind(ref: string): FileKind | null {
  const p = ref.replace(/[?#].*$/, '');
  if (/\.pdf$/i.test(p)) return 'pdf';
  if (/\.(docx?|xlsx?|pptx?|csv|zip|txt|md|json)$/i.test(p)) return 'file';
  return null;
}

function docRefs(text: string): string[] {
  const out: string[] = [];
  const t = text.length > 400_000 ? text.slice(0, 400_000) : text;
  const push = (s: string) => {
    const v = s.trim().replace(/^["'`]+|["'`]+$/g, '').replace(/\\\\/g, '\\');
    if (v && isLocalPath(v) && docKind(v) && !out.includes(v)) out.push(v);
  };
  for (const m of t.matchAll(DOC_PATH)) push(m[0]);
  for (const m of t.matchAll(MEDIA_DOC_TAG)) push(m[1] ?? '');
  return out;
}

/** Newest first, deduplicated by reference. */
export function collectFiles(items: Item[], max = 120): SessionFile[] {
  const seen = new Set<string>();
  const out: SessionFile[] = [];
  const add = (ref: string, source: string) => {
    if (out.length >= max) return;
    const key = ref.startsWith('data:') ? `${ref.length}:${ref.slice(-48)}` : ref;
    if (seen.has(key)) return;
    const mk = mediaKind(ref);
    const kind: FileKind | null = mk ?? docKind(ref);
    if (!kind) return;
    seen.add(key);
    out.push({ ref, name: fileName(ref), kind, src: mediaSrc(ref), download: mediaSrc(ref, true), source });
  };
  for (let i = items.length - 1; i >= 0; i--) {
    const it = items[i];
    if (!it) continue;
    if (it.kind === 'tool') {
      for (const img of it.images ?? []) add(img, it.name);
      const res = it.result ?? '';
      if (res) {
        const j = tryJson(res);
        const refs = j ? mediaFromJson(j) : [];
        for (const r of refs) add(r, it.name);
        for (const r of extractMediaRefs(res)) add(r, it.name);
        for (const r of docRefs(res)) add(r, it.name);
      }
    } else if (it.kind === 'assistant') {
      for (const r of extractMediaRefs(it.text)) add(r, 'Jawaban');
      for (const r of docRefs(it.text)) add(r, 'Jawaban');
    }
  }
  return out;
}
