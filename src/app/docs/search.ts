// Pure helpers for the guide search (no React, no imports: unit-tested with node:test).

export interface SearchEntry {
  /** Anchor to jump to (section id or ### sub-heading id, same as render.tsx). */
  anchor: string;
  sectionId: string;
  sectionTitle: string;
  /** Plain text of one block (paragraph, list item, table row, callout, heading). */
  text: string;
}

export function normalize(s: string): string {
  return s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
}

function slug(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}

function plain(s: string): string {
  return s
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

export function buildIndex(md: string): SearchEntry[] {
  const lines = md.replace(/\r\n/g, '\n').split('\n');
  const out: SearchEntry[] = [];
  let sectionId = '';
  let sectionTitle = '';
  let anchor = '';
  let inCode = false;
  const add = (text: string) => {
    const t = plain(text);
    if (t && sectionId) out.push({ anchor, sectionId, sectionTitle, text: t });
  };
  let para: string[] = [];
  const flush = () => {
    if (para.length) add(para.join(' '));
    para = [];
  };
  for (const line of lines) {
    if (line.startsWith('```')) {
      flush();
      inCode = !inCode;
      continue;
    }
    if (inCode) {
      add(line);
      continue;
    }
    if (line.startsWith('## ')) {
      flush();
      const m = /^##\s+(.*?)(?:\s*\{#([\w-]+)\})?\s*$/.exec(line);
      if (!m) continue;
      sectionTitle = plain(m[1]);
      sectionId = m[2] ?? slug(m[1]);
      anchor = sectionId;
      add(sectionTitle);
      continue;
    }
    if (line.startsWith('### ')) {
      flush();
      const t = line.slice(4).trim();
      anchor = `${sectionId || 'x'}-${slug(t)}`;
      add(t);
      continue;
    }
    if (line.startsWith('# ') || !line.trim()) {
      flush();
      continue;
    }
    if (line.startsWith('|')) {
      flush();
      if (/^\|[\s:|-]+\|$/.test(line)) continue;
      add(line.replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim()).join(' | '));
      continue;
    }
    if (/^(-\s+|\d+\.\s+)/.test(line)) {
      flush();
      add(line.replace(/^(-\s+|\d+\.\s+)/, ''));
      continue;
    }
    if (line.startsWith('>')) {
      flush();
      add(line.replace(/^>\s?/, ''));
      continue;
    }
    para.push(line);
  }
  flush();
  return out;
}

export function tokenize(query: string): string[] {
  return normalize(query).split(/\s+/).filter(Boolean);
}

export function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Match ranges [start, end) in `text` for the given normalized terms.
 * NFD normalisation may change length, so we normalise per character to keep indices aligned.
 */
export function findRanges(text: string, terms: string[]): [number, number][] {
  if (terms.length === 0) return [];
  let norm = '';
  const map: number[] = []; // norm index -> original index
  for (let i = 0; i < text.length; i++) {
    const n = normalize(text[i]);
    for (let j = 0; j < n.length; j++) {
      norm += n[j];
      map.push(i);
    }
  }
  const re = new RegExp(terms.map(escapeRegex).join('|'), 'g');
  const ranges: [number, number][] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(norm)) !== null) {
    if (m[0].length === 0) {
      re.lastIndex++;
      continue;
    }
    const s = map[m.index];
    const e = map[m.index + m[0].length - 1] + 1;
    const last = ranges[ranges.length - 1];
    if (last && s <= last[1]) last[1] = Math.max(last[1], e);
    else ranges.push([s, e]);
  }
  return ranges;
}

export interface SearchHit {
  entry: SearchEntry;
  ranges: [number, number][];
}

/** AND semantics: every term must occur in the block text. */
export function search(index: SearchEntry[], query: string, limit = 50): { hits: SearchHit[]; total: number } {
  const terms = tokenize(query);
  if (terms.length === 0) return { hits: [], total: 0 };
  const hits: SearchHit[] = [];
  let total = 0;
  for (const entry of index) {
    const n = normalize(entry.text);
    if (!terms.every((t) => n.includes(t))) continue;
    total++;
    if (hits.length < limit) hits.push({ entry, ranges: findRanges(entry.text, terms) });
  }
  return { hits, total };
}

/** Trim long text around the first match; returns the snippet and shifted ranges. */
export function snippet(text: string, ranges: [number, number][], max = 160): { text: string; ranges: [number, number][] } {
  if (text.length <= max) return { text, ranges };
  const first = ranges[0]?.[0] ?? 0;
  const start = Math.max(0, Math.min(first - 40, text.length - max));
  const end = Math.min(text.length, start + max);
  const pre = start > 0 ? '…' : '';
  const post = end < text.length ? '…' : '';
  const shifted: [number, number][] = [];
  for (const [s, e] of ranges) {
    if (e <= start || s >= end) continue;
    shifted.push([Math.max(s, start) - start + pre.length, Math.min(e, end) - start + pre.length]);
  }
  return { text: pre + text.slice(start, end) + post, ranges: shifted };
}
