'use client';

import { Badge, IconCheck } from '@/components/ui';

import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { shortModel } from './lib';

export interface ModelChoice {
  provider: string;
  model: string;
}

export interface ModelsData {
  current: { model: string; provider: string };
  providers: { slug: string; name: string; current: boolean; models: string[]; unavailable?: string[] }[];
}

const MAX_SHOWN = 600; // effectively all: the full inventory, same as the Hermes webapp

export default function ModelPicker({
  data,
  loading,
  error,
  choice,
  sessionModel,
  onOpen,
  onChange,
  disabled,
}: {
  data: ModelsData | null;
  loading: boolean;
  error: string | null;
  /** null = Hermes default (config.yaml) */
  choice: ModelChoice | null;
  /** Model recorded on the open session (what actually ran last). */
  sessionModel?: string | null;
  onOpen: () => void;
  onChange: (c: ModelChoice | null) => void;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const rootRef = useRef<HTMLDivElement | null>(null);
  const searchRef = useRef<HTMLInputElement | null>(null);
  const listId = useId();

  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent | TouchEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onDoc);
    document.addEventListener('touchstart', onDoc);
    document.addEventListener('keydown', onKey);
    setTimeout(() => searchRef.current?.focus(), 0);
    return () => {
      document.removeEventListener('mousedown', onDoc);
      document.removeEventListener('touchstart', onDoc);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const defaultLabel = data?.current.model ? shortModel(data.current.model) : 'Bawaan Hermes';
  const label = choice ? shortModel(choice.model) : sessionModel ? shortModel(sessionModel) : defaultLabel;
  const title = choice
    ? `Model dipilih: ${choice.provider ? `${choice.provider} · ` : ''}${choice.model}`
    : `Model bawaan dari konfigurasi Hermes${data?.current.model ? `: ${data.current.provider} · ${data.current.model}` : ''}${
        sessionModel ? ` (sesi ini terakhir memakai ${sessionModel})` : ''
      }`;

  const filtered = useMemo(() => {
    if (!data) return [];
    const needle = q.trim().toLowerCase();
    let budget = MAX_SHOWN;
    const out: { slug: string; name: string; models: string[]; more: number; bad: Set<string> }[] = [];
    for (const p of data.providers) {
      const bad = new Set(p.unavailable ?? []);
      const pool = [...p.models, ...(p.unavailable ?? [])]; // usable first, then the flagged ones
      const ms = needle ? pool.filter((m) => m.toLowerCase().includes(needle) || p.name.toLowerCase().includes(needle)) : pool;
      if (!ms.length) continue;
      const shown = ms.slice(0, Math.max(0, budget));
      budget -= shown.length;
      out.push({ slug: p.slug, name: p.name, models: shown, more: ms.length - shown.length, bad });
      if (budget <= 0) break;
    }
    return out;
  }, [data, q]);

  const pick = (c: ModelChoice | null) => {
    onChange(c);
    setOpen(false);
    setQ('');
  };

  return (
    <div ref={rootRef} className="relative">
      <button
        type="button"
        className="ui-press flex h-8 max-w-[7.5rem] items-center sm:max-w-[14rem] gap-1.5 rounded-lg px-2 text-xs font-medium text-fg-muted hover:bg-hover hover:text-fg disabled:opacity-50 [@media(pointer:coarse)]:h-11"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        title={title}
        disabled={disabled}
        onClick={() => {
          if (!open) onOpen();
          setOpen((o) => !o);
        }}
      >
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="h-3.5 w-3.5 shrink-0" aria-hidden="true">
          <path d="M12 2l2.4 5.6L20 10l-5.6 2.4L12 18l-2.4-5.6L4 10l5.6-2.4z" />
        </svg>
        <span className="truncate">{label}</span>
        {choice && <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-brand-600" aria-label="(dipilih manual)" />}
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="h-3 w-3 shrink-0" aria-hidden="true">
          <path d="M6 9l6 6 6-6" />
        </svg>
      </button>
      {open && (
        <div className="absolute bottom-full left-0 z-50 mb-2 flex max-h-[60dvh] w-[min(22rem,calc(100vw-2rem))] flex-col overflow-hidden rounded-xl bg-surface shadow-pop">
          <div className="border-b border-line p-2">
            <label htmlFor={`${listId}-q`} className="sr-only">
              Cari model
            </label>
            <input
              id={`${listId}-q`}
              ref={searchRef}
              className="h-8 w-full rounded-md border border-line-strong bg-surface px-2.5 text-base outline-none placeholder:text-fg-subtle focus-visible:border-accent sm:text-sm"
              placeholder="Cari model…"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              autoComplete="off"
            />
          </div>
          <ul id={listId} role="listbox" aria-label="Pilih model" className="min-h-0 flex-1 overflow-y-auto p-1 text-sm">
            <li role="option" aria-selected={!choice}>
              <button
                type="button"
                className={`flex w-full flex-col items-start rounded-lg px-3 py-2 text-left hover:bg-hover ${!choice ? 'bg-accent-soft' : ''}`}
                onClick={() => pick(null)}
              >
                <span className="font-semibold">Bawaan Hermes</span>
                <span className="text-[11px] text-neutral-500">
                  {data?.current.model ? `${data.current.provider} · ${data.current.model}` : 'Diatur di config.yaml Hermes (model.default)'}
                </span>
              </button>
            </li>
            {loading && !data && <li className="px-3 py-3 text-xs text-neutral-500">Memuat daftar model…</li>}
            {error && !data && <li className="px-3 py-3 text-xs text-brand-700">{error}</li>}
            {filtered.map((p) => (
              <li key={p.slug} role="presentation">
                <div className="sticky top-0 bg-white px-3 pt-2 pb-1 text-[10px] font-bold tracking-wide text-neutral-400 uppercase">{p.name}</div>
                <ul role="presentation">
                  {p.models.map((m) => {
                    const sel = !!choice && choice.provider === p.slug && choice.model === m;
                    return (
                      <li key={m} role="option" aria-selected={sel}>
                        <button
                          type="button"
                          className={`flex min-h-9 w-full items-center gap-2 rounded-lg px-3 py-1.5 text-left font-mono text-xs hover:bg-hover ${sel ? 'bg-accent-soft text-brand-800' : ''}`}
                          onClick={() => pick({ provider: p.slug, model: m })}
                        >
                          <span className="min-w-0 flex-1 truncate">{m}</span>
                          {p.bad.has(m) && <Badge tone="warn" className="h-4 px-1 font-sans" title="Hermes menandai model ini tidak tersedia untuk akun Anda">tidak tersedia</Badge>}
                          {/:free$/.test(m) && <Badge tone="ok" className="h-4 px-1 font-sans">gratis</Badge>}
                          {sel && <IconCheck size={14} className="text-accent" />}
                        </button>
                      </li>
                    );
                  })}
                  {p.more > 0 && <li className="px-3 py-1 text-[11px] text-neutral-400">+{p.more} lainnya — persempit pencarian</li>}
                </ul>
              </li>
            ))}
            {data && filtered.length === 0 && q && <li className="px-3 py-3 text-xs text-neutral-500">Tidak ada model cocok.</li>}
          </ul>
          <p className="border-t border-line px-3 py-2 text-[11px] leading-snug text-fg-subtle">
            Pilihan berlaku untuk pesan berikutnya dan dikunci ke sesi ini. Hanya penyedia yang sudah login di Hermes yang tampil.
          </p>
        </div>
      )}
    </div>
  );
}
