'use client';

import { useState } from 'react';
import { fmtDuration, fmtTokens, shortModel } from './lib';
import { statusLabel, statusTone } from './run-describe';
import type { RunView } from './run-state';

const TONE_BADGE = { busy: 'badge-amber', warn: 'badge-amber', ok: 'badge-green', bad: 'badge-red', idle: 'badge-gray' } as const;

function Row({ k, children }: { k: string; children: React.ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-3 border-b border-line py-2 text-xs last:border-0">
      <dt className="shrink-0 text-fg-muted">{k}</dt>
      <dd className="min-w-0 text-right font-semibold break-all text-fg">{children}</dd>
    </div>
  );
}

export default function InfoPanel({
  sessionId,
  model,
  effortLabel,
  views,
  sessionTokens,
  onExport,
}: {
  sessionId: string | null;
  model: string;
  effortLabel: string;
  views: RunView[];
  sessionTokens?: { input?: number | null; output?: number | null };
  onExport?: (format: 'md' | 'json') => void;
}) {
  const [copied, setCopied] = useState(false);
  const input = views.reduce((n, v) => n + (v.usage?.inputTokens ?? 0), 0);
  const output = views.reduce((n, v) => n + (v.usage?.outputTokens ?? 0), 0);
  const cost = views.reduce((n, v) => n + (v.usage?.costUsd ?? 0), 0);
  const sIn = sessionTokens?.input ?? 0;
  const sOut = sessionTokens?.output ?? 0;
  return (
    <div className="h-full overflow-y-auto p-3 text-sm">
      <dl>
        <Row k="ID sesi">
          {sessionId ? (
            <button
              type="button"
              className="font-mono text-[11px] underline-offset-2 hover:underline"
              title="Salin ID sesi"
              onClick={() => {
                void navigator.clipboard?.writeText(sessionId).then(() => {
                  setCopied(true);
                  setTimeout(() => setCopied(false), 1500);
                });
              }}
            >
              {copied ? 'Tersalin' : sessionId}
            </button>
          ) : (
            <span className="text-fg-subtle">belum dibuat</span>
          )}
        </Row>
        <Row k="Model">{model ? shortModel(model) : '—'}</Row>
        <Row k="Usaha berpikir">{effortLabel}</Row>
        <Row k="Token sesi">{sIn || sOut ? `${fmtTokens(sIn)} masuk · ${fmtTokens(sOut)} keluar` : '—'}</Row>
        <Row k="Token tugas (halaman ini)">{input || output ? `${fmtTokens(input)} masuk · ${fmtTokens(output)} keluar` : '—'}</Row>
        <Row k="Perkiraan biaya">{cost ? `$${cost < 0.01 ? cost.toFixed(4) : cost.toFixed(2)}` : '—'}</Row>
      </dl>

      <h3 className="mt-5 text-xs font-semibold tracking-wide text-fg-muted uppercase">Tugas</h3>
      {views.length === 0 ? (
        <p className="mt-2 rounded-lg bg-sunken p-3 text-xs text-fg-muted">Belum ada tugas aktif di sesi ini.</p>
      ) : (
        <ul className="mt-2 space-y-1.5">
          {[...views].reverse().map((v) => (
            <li key={v.runId} className="rounded-lg border border-line bg-surface p-2 text-xs">
              <div className="flex items-center gap-2">
                <span className={TONE_BADGE[statusTone(v.status)]}>{statusLabel(v.status) || v.status}</span>
                <span className="ml-auto tnum text-fg-subtle">{v.endedAt ? fmtDuration(v.endedAt - v.startedAt) : ''}</span>
              </div>
              <div className="mt-1 line-clamp-2 break-words text-fg-muted">{v.userDisplay || '(tanpa teks)'}</div>
              <div className="mt-0.5 font-mono text-[10px] text-fg-subtle">{v.runId}</div>
            </li>
          ))}
        </ul>
      )}

      {sessionId && onExport && (
        <>
          <h3 className="mt-5 text-xs font-semibold tracking-wide text-fg-muted uppercase">Ekspor</h3>
          <div className="mt-2 flex gap-2">
            <button type="button" className="btn-outline btn-sm min-h-10" onClick={() => onExport('md')}>
              Markdown
            </button>
            <button type="button" className="btn-outline btn-sm min-h-10" onClick={() => onExport('json')}>
              JSON
            </button>
          </div>
        </>
      )}
    </div>
  );
}
