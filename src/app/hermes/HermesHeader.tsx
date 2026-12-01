'use client';

import { useState } from 'react';
import type { Tone as RunTone } from './run-describe';
import { shortModel } from './lib';
import { Badge, Dot, IconButton, IconDownload, IconMenu, IconPanelLeft, IconPanelRight, IconPlus, IconSearch, MenuItem, Popover, type Tone } from '@/components/ui';

const TONE: Record<RunTone, Tone> = { busy: 'info', warn: 'warn', ok: 'ok', bad: 'accent', idle: 'neutral' };

export interface HermesHeaderProps {
  title: string;
  canRename: boolean;
  onRename: (t: string) => Promise<void>;
  gateway: { ok: boolean; reason?: string } | null;
  model: string;
  modelIsDefault: boolean;
  modelTooltip: string;
  pill: { label: string; tone: RunTone; busy: boolean } | null;
  isDesktop: boolean;
  onOpenDrawer: () => void;
  sidebarCollapsed: boolean;
  onToggleSidebar: () => void;
  onNewChat: () => void;
  canExport: boolean;
  onExport: (f: 'md' | 'json') => void;
  panelOpen: boolean;
  onTogglePanel: () => void;
  panelDot: boolean;
  panelDotLabel?: string;
  onOpenPalette?: () => void;
}

export default function HermesHeader(p: HermesHeaderProps) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(p.title);
  const [err, setErr] = useState<string | null>(null);

  const commit = async () => {
    const t = draft.trim();
    if (!t || t === p.title) {
      setEditing(false);
      return;
    }
    try {
      await p.onRename(t);
      setEditing(false);
      setErr(null);
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Gagal mengganti judul.');
    }
  };

  return (
    <header className="flex h-13 shrink-0 items-center gap-1 border-b border-line px-2 sm:px-3">
      {!p.isDesktop ? (
        <IconButton aria-label="Buka daftar sesi" icon={<IconMenu size={19} />} onClick={p.onOpenDrawer} tooltip={false} />
      ) : (
        p.sidebarCollapsed && <IconButton aria-label="Buka daftar sesi" icon={<IconPanelLeft />} onClick={p.onToggleSidebar} shortcut="Ctrl B" tooltipPlacement="right" />
      )}
      <div className="min-w-0 flex-1 px-1">
        {editing ? (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void commit();
            }}
          >
            <label className="sr-only" htmlFor="hermes-title">
              Judul sesi
            </label>
            <input
              id="hermes-title"
              className="h-8 w-full rounded-md border border-accent bg-surface px-2 text-sm font-semibold outline-none"
              value={draft}
              autoFocus
              maxLength={100}
              onChange={(e) => setDraft(e.target.value)}
              onBlur={() => void commit()}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  e.stopPropagation();
                  setEditing(false);
                  setErr(null);
                }
              }}
            />
          </form>
        ) : (
          <h1 className="truncate text-sm leading-5 font-semibold tracking-tight text-fg">
            {p.canRename ? (
              <button
                type="button"
                className="-mx-1 max-w-full truncate rounded-md px-1 text-left hover:bg-hover"
                title="Klik untuk mengganti judul"
                onClick={() => {
                  setDraft(p.title);
                  setEditing(true);
                }}
              >
                {p.title}
              </button>
            ) : (
              p.title
            )}
          </h1>
        )}
        {err && (
          <p className="text-[11px] text-brand-700" role="alert">
            {err}
          </p>
        )}
        <div className="flex h-4 min-w-0 items-center gap-1.5 text-[11px] leading-4 text-fg-subtle">
          {p.gateway === null ? (
            <span>Memeriksa gateway…</span>
          ) : p.gateway.ok ? (
            <>
              <Dot tone="ok" />
              {p.model && (
                <span className="truncate font-mono" title={p.modelTooltip}>
                  {shortModel(p.model)}
                  {p.modelIsDefault ? ' · bawaan' : ''}
                </span>
              )}
              {p.pill && (
                <Badge tone={TONE[p.pill.tone]} dot live={p.pill.busy} role="status" className="h-4 px-1.5 text-[10.5px]">
                  {p.pill.label}
                </Badge>
              )}
            </>
          ) : (
            <span className="truncate text-brand-700">{p.gateway.reason ?? 'Hermes tidak tersedia'}</span>
          )}
        </div>
      </div>

      {p.onOpenPalette && <IconButton aria-label="Buka palet perintah" icon={<IconSearch />} onClick={p.onOpenPalette} shortcut="Ctrl K" />}
      {!p.isDesktop && <IconButton aria-label="Chat baru" icon={<IconPlus size={19} />} onClick={p.onNewChat} tooltip={false} />}

      {p.canExport && (
        <Popover
          placement="bottom-end"
          label="Ekspor percakapan"
          trigger={(t) => (
            <span className="relative inline-flex">
              <IconButton {...t} aria-label="Ekspor percakapan" icon={<IconDownload />} tooltip="Ekspor percakapan" />
            </span>
          )}
        >
          {({ close }) => (
            <>
              {(['md', 'json'] as const).map((f) => (
                <MenuItem
                  key={f}
                  icon={<IconDownload size={15} />}
                  onClick={() => {
                    close();
                    p.onExport(f);
                  }}
                >
                  {f === 'md' ? 'Markdown (.md)' : 'JSON (.json)'}
                </MenuItem>
              ))}
            </>
          )}
        </Popover>
      )}

      <span className="relative inline-flex">
        <IconButton
          aria-label={p.panelOpen ? 'Sembunyikan panel' : `Tampilkan panel${p.panelDot ? ` — ${p.panelDotLabel ?? 'Hermes sedang bekerja'}` : ''}`}
          aria-pressed={p.panelOpen}
          icon={<IconPanelRight />}
          onClick={p.onTogglePanel}
          tooltip={p.panelOpen ? 'Sembunyikan panel' : 'Tampilkan panel'}
          shortcut="Ctrl ."
          tooltipPlacement="bottom"
          className="[&_svg]:transition-transform"
        />
        {p.panelDot && !p.panelOpen && <span className="ui-live pointer-events-none absolute top-1.5 right-1.5 size-2 rounded-full bg-accent ring-2 ring-surface" aria-hidden="true" />}
      </span>
    </header>
  );
}
