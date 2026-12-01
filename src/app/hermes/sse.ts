// Minimal SSE frame parser (pure, unit-testable). Handles CRLF, multi-line data,
// comments (": ping") and partial frames across chunks.

export interface SseFrame {
  event: string;
  id?: string;
  data: string;
}

/** Feed accumulated text; returns complete frames and the unparsed remainder. */
export function parseSse(buffer: string): { frames: SseFrame[]; rest: string } {
  const text = buffer.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const frames: SseFrame[] = [];
  let rest = text;
  let idx: number;
  while ((idx = rest.indexOf('\n\n')) !== -1) {
    const raw = rest.slice(0, idx);
    rest = rest.slice(idx + 2);
    let event = 'message';
    let id: string | undefined;
    const data: string[] = [];
    for (const line of raw.split('\n')) {
      if (!line || line.startsWith(':')) continue;
      const c = line.indexOf(':');
      const field = c === -1 ? line : line.slice(0, c);
      const val = c === -1 ? '' : line.slice(c + 1).replace(/^ /, '');
      if (field === 'event') event = val;
      else if (field === 'id') id = val;
      else if (field === 'data') data.push(val);
    }
    if (data.length) frames.push({ event, id, data: data.join('\n') });
  }
  return { frames, rest };
}
