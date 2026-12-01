// Plain-Indonesian descriptions of what a run is doing (pure helpers).
import { isActive, isTerminal, type RunStatus } from '@/lib/hermes-run-types';
import { asObj, toolFamily, tryJson, type ToolItem } from './lib';
import type { RunView } from './run-state';

export const IDLE_WARN_MS = 120_000;

function argObj(item: Pick<ToolItem, 'args'>): Record<string, unknown> {
  return asObj(tryJson(item.args)) ?? {};
}
const str = (v: unknown): string => (typeof v === 'string' ? v : '');

function hostName(u: string): string {
  try {
    return new URL(/^[a-z]+:\/\//i.test(u) ? u : `https://${u}`).hostname.replace(/^www\./, '');
  } catch {
    return u.slice(0, 40);
  }
}

function baseName(p: string): string {
  return p.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || p;
}

/** Short action phrase for a tool call, e.g. "Membuka canva.com…". */
export function toolAction(name: string, argsText: string): string {
  const n = name.toLowerCase();
  const a = argObj({ args: argsText });
  // Live tool.started has no args: args may just be the preview text.
  const url = str(a.url) || str(a.href) || (/https?:\/\/[^\s"']+/.exec(argsText)?.[0] ?? '');
  if (n === 'browser_navigate' || n === 'browser_open' || (n.startsWith('browser') && /navigate|open|goto/.test(n))) return url ? `Membuka ${hostName(url)}…` : 'Membuka halaman web…';
  if (/^browser_(click|press|tap)/.test(n)) return 'Mengklik elemen di browser…';
  if (/^browser_(type|fill|input)/.test(n)) return 'Mengisi formulir di browser…';
  if (/^browser_(snapshot|screenshot|vision)/.test(n)) return 'Melihat halaman browser…';
  if (n === 'browser_vault') return 'Memakai kredensial tersimpan…';
  if (n.startsWith('browser')) return 'Memakai browser…';
  switch (toolFamily(name)) {
    case 'terminal':
      return 'Menjalankan perintah…';
    case 'file': {
      const p = str(a.path) || str(a.file_path) || str(a.file);
      if (/^(write|patch|edit)/.test(n)) return p ? `Menulis ${baseName(p)}…` : 'Menulis berkas…';
      if (/^(search|list)/.test(n)) return 'Mencari berkas…';
      return p ? `Membaca ${baseName(p)}…` : 'Membaca berkas…';
    }
    case 'web': {
      const q = str(a.query) || str(a.q);
      if (/extract|fetch|http/.test(n) && (url || Array.isArray(a.urls))) return `Membaca ${hostName(url || str((a.urls as unknown[])[0]))}…`;
      return q ? `Mencari “${q.slice(0, 40)}”…` : 'Mencari di web…';
    }
    case 'screen':
      return 'Memakai layar PC…';
    case 'vision':
      return 'Menganalisis gambar…';
    case 'image':
      return 'Membuat gambar…';
    case 'audio':
      return 'Membuat suara…';
    case 'memory':
      return 'Mengingat / mencari riwayat…';
    case 'delegate':
      return 'Menjalankan sub-agen…';
    case 'todo':
      return 'Menyusun rencana…';
    case 'code':
      return 'Menjalankan kode…';
    case 'clarify':
      return 'Menyiapkan pertanyaan untuk Anda…';
    case 'vault':
      return 'Memakai kredensial tersimpan…';
    default:
      return `Memakai alat ${name}…`;
  }
}

/** What the run is doing right now (status row text). */
export function describeAction(v: RunView): string {
  switch (v.status) {
    case 'queued':
      return v.queuedPosition && v.queuedPosition > 1 ? `Antre di Hermes (urutan ${v.queuedPosition})` : 'Antre di Hermes';
    case 'waiting_approval':
      return 'Menunggu persetujuan Anda';
    case 'waiting_input':
      return 'Butuh input Anda';
    case 'stopping':
      return 'Menghentikan…';
    case 'completed':
      return 'Selesai';
    case 'failed':
      return 'Gagal';
    case 'cancelled':
    case 'interrupted':
      return 'Dihentikan';
    default:
      break;
  }
  for (let i = v.items.length - 1; i >= 0; i--) {
    const it = v.items[i];
    if (!it) continue;
    if (it.kind === 'tool' && it.status === 'running') return toolAction(it.name, it.args);
    if (it.kind === 'assistant' && it.streaming) return 'Menulis jawaban…';
    if (it.kind === 'thinking' && it.streaming) return 'Berpikir…';
    break;
  }
  const lastTool = [...v.items].reverse().find((i): i is ToolItem => i.kind === 'tool');
  if (lastTool) return 'Memproses hasil…';
  return v.items.length ? 'Bekerja…' : 'Memulai…';
}

export type Tone = 'busy' | 'warn' | 'ok' | 'bad' | 'idle';

export function statusTone(s: RunStatus): Tone {
  if (s === 'waiting_approval' || s === 'waiting_input') return 'warn';
  if (s === 'failed') return 'bad';
  if (s === 'completed') return 'ok';
  if (s === 'cancelled' || s === 'interrupted') return 'idle';
  if (s === 'queued' || s === 'stopping') return 'idle';
  return 'busy';
}

export function statusLabel(s: RunStatus | undefined): string {
  switch (s) {
    case 'queued':
      return 'Antre';
    case 'running':
      return 'Berjalan';
    case 'waiting_approval':
      return 'Butuh persetujuan';
    case 'waiting_input':
      return 'Butuh input';
    case 'stopping':
      return 'Menghentikan';
    case 'completed':
      return 'Selesai';
    case 'failed':
      return 'Gagal';
    case 'cancelled':
      return 'Dihentikan';
    case 'interrupted':
      return 'Terputus';
    default:
      return '';
  }
}

/** The run to emphasise: a live one (non-queued first), else undefined. */
export function pickActive(views: RunView[]): RunView | null {
  const live = views.filter((v) => isActive(v.status));
  return live.find((v) => v.status !== 'queued') ?? live[0] ?? null;
}

export function isIdle(v: RunView, now: number): boolean {
  return (v.status === 'running' || v.status === 'stopping') && now - v.lastEventAt >= IDLE_WARN_MS;
}

export function elapsedMs(v: RunView, now: number): number {
  const end = isTerminal(v.status) ? (v.endedAt ?? v.lastEventAt) : now;
  return Math.max(0, end - v.startedAt);
}

export function clock(ms: number): string {
  const s = Math.floor(ms / 1000);
  const m = Math.floor(s / 60);
  const h = Math.floor(m / 60);
  const pad = (n: number) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m % 60)}:${pad(s % 60)}` : `${m}:${pad(s % 60)}`;
}
