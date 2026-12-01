// Pure formatting helpers for session export (Markdown / JSON). No server imports.

export interface ExportMessage {
  id?: number;
  role?: string;
  content?: unknown;
  tool_calls?: { id?: string; function?: { name?: string; arguments?: string } }[] | null;
  tool_name?: string | null;
  tool_call_id?: string | null;
  timestamp?: number | null;
  reasoning?: string | null;
  reasoning_content?: string | null;
  model?: string | null;
}

export interface ExportSession {
  id: string;
  title?: string | null;
  model?: string | null;
  source?: string | null;
  started_at?: number | null;
}

const MAX_RESULT = 2000;

export function wib(ts?: number | null): string {
  if (!ts) return '';
  return (
    new Date(ts * 1000).toLocaleString('id-ID', {
      timeZone: 'Asia/Jakarta',
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    }) + ' WIB'
  );
}

function text(c: unknown): string {
  if (c == null) return '';
  if (typeof c === 'string') return c;
  if (Array.isArray(c)) {
    return c
      .map((p) => {
        if (typeof p === 'string') return p;
        const o = p as { type?: string; text?: string };
        if (typeof o?.text === 'string') return o.text;
        return o?.type === 'image_url' || o?.type === 'input_image' ? '[gambar]' : '';
      })
      .filter(Boolean)
      .join('\n');
  }
  try {
    return JSON.stringify(c);
  } catch {
    return String(c);
  }
}

function trunc(s: string, n = MAX_RESULT): string {
  return s.length > n ? `${s.slice(0, n)}\n… [dipotong, ${s.length - n} karakter lagi]` : s;
}

function fence(s: string): string {
  const longest = Math.max(2, ...(s.match(/`+/g) ?? []).map((m) => m.length));
  const f = '`'.repeat(longest + 1);
  return `${f}\n${s}\n${f}`;
}

export function toMarkdown(session: ExportSession, messages: ExportMessage[], redact: (s: string) => string = (s) => s): string {
  const out: string[] = [];
  out.push(`# ${redact((session.title || 'Sesi Hermes').replace(/[\r\n]+/g, ' '))}`);
  const meta = [`ID: \`${session.id}\``];
  if (session.source) meta.push(`Sumber: ${session.source}`);
  if (session.model) meta.push(`Model: ${session.model}`);
  if (session.started_at) meta.push(`Mulai: ${wib(session.started_at)}`);
  meta.push(`Pesan: ${messages.length}`);
  out.push(meta.join(' · '), '');
  for (const m of messages) {
    const role = m.role ?? '';
    if (role === 'session_meta' || role === 'system') continue;
    const when = wib(m.timestamp);
    if (role === 'user') {
      out.push(`## Anda${when ? ` — ${when}` : ''}`, '', redact(text(m.content)), '');
    } else if (role === 'assistant') {
      out.push(`## Hermes${when ? ` — ${when}` : ''}${m.model ? ` · ${m.model}` : ''}`, '');
      const r = m.reasoning || m.reasoning_content;
      if (r) {
        out.push(
          ...redact(trunc(r.trim(), 4000))
            .split('\n')
            .map((l) => `> ${l}`),
          '',
        );
      }
      const body = text(m.content);
      if (body.trim()) out.push(redact(body), '');
      for (const tc of m.tool_calls ?? []) {
        const name = tc.function?.name ?? 'tool';
        out.push(`**Alat: ${name}**`, '', fence(redact(trunc(tc.function?.arguments ?? '', 600))), '');
      }
    } else if (role === 'tool') {
      out.push(`**Hasil${m.tool_name ? `: ${m.tool_name}` : ''}**`, '', fence(redact(trunc(text(m.content)))), '');
    } else {
      out.push(`## ${role || 'pesan'}${when ? ` — ${when}` : ''}`, '', redact(trunc(text(m.content))), '');
    }
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd() + '\n';
}

export function safeFilename(title: string | null | undefined, id: string, ext: string): string {
  const base = (title || 'sesi-hermes')
    .normalize('NFKD')
    .replace(/[^\w\- ]+/g, '')
    .trim()
    .replace(/\s+/g, '-')
    .slice(0, 50)
    .replace(/^-+|-+$/g, '');
  const short = id.replace(/[^A-Za-z0-9]/g, '').slice(-8);
  return `${base || 'sesi-hermes'}-${short}.${ext}`;
}
