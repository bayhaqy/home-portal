// Pure text helpers for Mode Suara: markdown -> speakable text and a streaming sentence chunker.
// No imports (unit-tested directly by server/tests/voice.test.js).

const ABBREV = /(?:^|[\s(])(?:dr|drs|prof|ir|jl|no|hal|mis|dll|dsb|dst|yg|dgn|tgl|bln|thn|st|mr|mrs|ms|vs|sdr|sdri|pt|cv|tn|ny|kab|kec|hlm|rp)\.$/i;

/** Marker lines the portal strips from chat (credentials / workspace); never read aloud. */
const MARKER = /\[\[[^\]]*\]\]/g;

/** Markdown / chat output -> plain text suitable for a speech engine. Never throws. */
export function cleanForSpeech(input: string): string {
  let t = String(input ?? '');
  t = t.replace(/```[\s\S]*?```/g, ' '); // fenced code
  t = t.replace(/```[\s\S]*$/g, ' '); // unterminated fence
  t = t.replace(MARKER, ' ');
  t = t.replace(/<[^>\n]{1,200}>/g, ' '); // html tags
  t = t.replace(/!\[[^\]]*\]\([^)]*\)/g, ' '); // images
  t = t.replace(/\[([^\]]+)\]\((?:[^)]*)\)/g, '$1'); // links -> label
  t = t.replace(/\bhttps?:\/\/\S+/gi, ' '); // bare urls
  t = t.replace(/\bwww\.\S+/gi, ' ');
  t = t.replace(/`([^`\n]+)`/g, '$1'); // inline code
  t = t.replace(/^\s{0,3}#{1,6}\s+/gm, ''); // headings
  t = t.replace(/^\s{0,3}>\s?/gm, ''); // blockquote
  t = t.replace(/^\s*[-*+]\s+/gm, ''); // bullets
  t = t.replace(/^\s*\d+[.)]\s+/gm, ''); // numbered
  t = t.replace(/^\s*\|?[\s:|-]{3,}\|?\s*$/gm, ' '); // table rules / hr
  t = t.replace(/^\s*\|\s*/gm, '').replace(/\s*\|\s*$/gm, '').replace(/\s*\|\s*/g, ', '); // table cells
  t = t.replace(/(\*\*|__|~~)/g, '');
  t = t.replace(/[*_#^~]+/g, ' ');
  t = t.replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}\u{200D}]/gu, ''); // emoji
  t = t.replace(/\s*\n+\s*/g, '. ').replace(/([.!?…:;,])\s*\.\s/g, '$1 ');
  t = t.replace(/\s+/g, ' ').trim();
  return t.replace(/^[.,;:\s]+/, '');
}

export interface ChunkerOptions {
  /** Don't emit a sentence shorter than this unless flushed (merged into the next). */
  minChars?: number;
  /** Hard cap per chunk; longer sentences are split at a comma/space (Chrome TTS cuts ~15 s). */
  maxChars?: number;
  /** The very first chunk may be shorter, to start speaking sooner. */
  firstMinChars?: number;
}

/** Index of the first char that must not be spoken yet (unclosed code fence / [[marker]]), or -1. */
function unsafeStart(s: string): number {
  let idx = -1;
  const fences = s.split('```').length - 1;
  if (fences % 2 === 1) idx = s.lastIndexOf('```');
  const m = s.lastIndexOf('[[');
  if (m !== -1 && s.indexOf(']]', m) === -1 && (idx === -1 || m < idx)) idx = m;
  // a lone trailing "[" may become "[["
  if (idx === -1 && s.endsWith('[')) idx = s.length - 1;
  return idx;
}

/** Position just after the first sentence boundary in `s`, or -1. A boundary needs lookahead (space/newline). */
export function findBoundary(s: string): number {
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '\n') {
      if (i > 0) return i + 1;
      continue;
    }
    if (c === '.' || c === '!' || c === '?' || c === '…' || c === '。') {
      let j = i;
      while (j + 1 < s.length && /[.!?…"')\]]/.test(s[j + 1])) j++;
      const next = s[j + 1];
      if (next === undefined) return -1; // need more text to know it is the end
      if (!/\s/.test(next)) {
        i = j;
        continue; // 3.5, example.com
      }
      if (c === '.') {
        const head = s.slice(Math.max(0, i - 8), i + 1);
        if (ABBREV.test(head) || /(?:^|\s)[A-Za-z]\.$/.test(head)) {
          i = j;
          continue;
        }
      }
      return j + 1;
    }
  }
  return -1;
}

function splitLong(s: string, max: number): string[] {
  const out: string[] = [];
  let rest = s.trim();
  while (rest.length > max) {
    let cut = rest.lastIndexOf(', ', max);
    if (cut < max * 0.4) cut = rest.lastIndexOf('; ', max);
    if (cut < max * 0.4) cut = rest.lastIndexOf(' ', max);
    if (cut < 1) cut = max;
    out.push(rest.slice(0, cut + 1).trim());
    rest = rest.slice(cut + 1).trim();
  }
  if (rest) out.push(rest);
  return out;
}

/**
 * Streaming sentence chunker: push() raw assistant markdown deltas, get speakable sentences
 * (already cleaned) as soon as each is complete; flush() at the end of the reply.
 */
export class SentenceChunker {
  private buf = '';
  private pending = '';
  private emitted = 0;
  private readonly min: number;
  private readonly max: number;
  private readonly firstMin: number;

  constructor(o: ChunkerOptions = {}) {
    this.min = o.minChars ?? 24;
    this.max = o.maxChars ?? 200;
    this.firstMin = o.firstMinChars ?? 12;
  }

  push(delta: string): string[] {
    this.buf += delta;
    return this.drain(false);
  }

  flush(): string[] {
    return this.drain(true);
  }

  reset(): void {
    this.buf = '';
    this.pending = '';
    this.emitted = 0;
  }

  private drain(final: boolean): string[] {
    const out: string[] = [];
    const unsafe = final ? -1 : unsafeStart(this.buf);
    let safe = unsafe === -1 ? this.buf : this.buf.slice(0, unsafe);
    let tail = unsafe === -1 ? '' : this.buf.slice(unsafe);
    // complete fenced blocks are dropped first so a boundary inside code never splits garbage
    safe = safe.replace(/```[\s\S]*?```/g, ' ');
    for (;;) {
      const b = final ? -1 : findBoundary(safe);
      if (b === -1) break;
      const raw = safe.slice(0, b);
      safe = safe.slice(b);
      this.take(raw, out, false);
    }
    if (final) {
      this.take(safe, out, true);
      tail = '';
      safe = '';
      if (this.pending) {
        this.emitText(this.pending, out);
        this.pending = '';
      }
    }
    this.buf = safe + tail;
    return out;
  }

  private take(raw: string, out: string[], final: boolean): void {
    const clean = cleanForSpeech(raw);
    if (!clean) return;
    this.pending = this.pending ? `${this.pending} ${clean}` : clean;
    const need = this.emitted === 0 ? this.firstMin : this.min;
    if (this.pending.length >= need || final) {
      this.emitText(this.pending, out);
      this.pending = '';
    }
  }

  private emitText(text: string, out: string[]): void {
    for (const part of splitLong(text, this.max)) {
      if (!/[\p{L}\p{N}]/u.test(part)) continue;
      out.push(part);
      this.emitted++;
    }
  }
}

/**
 * Text of the final output that has not been spoken yet, given everything already fed to the chunker.
 * Streams (deltas/interims) usually already covered the output.
 */
export function remainderToSpeak(spokenRaw: string, output: string): string {
  const out = (output ?? '').trim();
  const spoken = (spokenRaw ?? '').trim();
  if (!out) return '';
  if (!spoken) return out;
  if (out.startsWith(spoken)) return out.slice(spoken.length).trim();
  const co = cleanForSpeech(out);
  const cs = cleanForSpeech(spoken);
  if (!co) return '';
  if (cs.includes(co)) return '';
  if (co.startsWith(cs)) return co.slice(cs.length).trim();
  return out; // interims differed from the final answer: speak the final answer once
}

const LOOK = /\b(lihat(?:in|kan)?|perhatikan|tunjuk(?:kan)?|ini apa|itu apa|apa ini|apa itu|kamera|foto(?:in)?|look at|what is this|what's this|see this)\b/i;
/** Utterances that explicitly ask Hermes to look through the camera ("lihat ini"). */
export function wantsLook(text: string): boolean {
  return LOOK.test(text || '');
}
