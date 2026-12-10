'use client';

import { useEffect, useState } from 'react';
import { useT } from '@/lib/i18n/client';
import { fmtUsd, fgLabel } from './shared';

interface StatusData {
  serverTimeMs: number;
  heartbeat: { lastCycleWib: string | null; mtimeMs: number | null; ageMs: number | null };
  stopRisk: { usd: number; pct: number | null; dailyDrawdownLimitPct: number | null };
  positions: { open: number; max: number | null };
  equity: { usd: number | null; idr: number | null; rate: number };
  fearGreed: number | null;
  regime: string | null;
}

function fmtAge(ms: number | null): string {
  if (ms == null) return '-';
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m`;
  return `${Math.floor(m / 60)}h ${m % 60}m`;
}

function Item({ label, value, tone }: { label: string; value: string; tone?: 'ok' | 'warn' | 'bad' }) {
  const color = tone === 'bad' ? 'text-red-600' : tone === 'warn' ? 'text-amber-600' : tone === 'ok' ? 'text-emerald-600' : 'text-neutral-900';
  return (
    <span className="inline-flex items-baseline gap-1.5 whitespace-nowrap">
      <span className="text-[11px] uppercase tracking-wide text-neutral-500">{label}</span>
      <span className={`text-[13px] font-semibold ${color}`}>{value}</span>
    </span>
  );
}

/**
 * Sticky status strip: bot heartbeat freshness, open positions, aggregate
 * open stop-risk, equity and market mood. Values come from /api/trading/status
 * and simply reflect the bot state files; no trading rules are encoded here.
 */
export default function StatusStrip() {
  const t = useT();
  const [s, setS] = useState<StatusData | null>(null);

  useEffect(() => {
    let alive = true;
    const load = () => {
      fetch('/api/trading/status', { cache: 'no-store' })
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => { if (alive && d) setS(d as StatusData); })
        .catch(() => {});
    };
    load();
    const id = setInterval(load, 30000);
    return () => { alive = false; clearInterval(id); };
  }, []);

  if (!s) return null;
  const hbAge = s.heartbeat.ageMs;
  const hbTone = hbAge == null ? 'bad' : hbAge > 30 * 60000 ? 'bad' : hbAge > 10 * 60000 ? 'warn' : 'ok';
  const riskPct = s.stopRisk.pct;
  const riskTone = riskPct == null ? undefined : s.stopRisk.dailyDrawdownLimitPct != null && riskPct > s.stopRisk.dailyDrawdownLimitPct ? 'bad' : 'ok';
  const barPct = riskPct == null ? 0 : s.stopRisk.dailyDrawdownLimitPct ? Math.min(100, (riskPct / s.stopRisk.dailyDrawdownLimitPct) * 100) : Math.min(100, riskPct * 5);

  return (
    <div className="sticky top-0 z-30 -mx-4 mb-4 border-b border-neutral-200 bg-white/90 px-4 py-2 backdrop-blur">
      <div className="flex flex-wrap items-center gap-x-5 gap-y-1">
        <Item label={t('trading.strip.heartbeat')} value={fmtAge(hbAge)} tone={hbTone} />
        <Item label={t('trading.strip.positions')} value={s.positions.max != null ? `${s.positions.open}/${s.positions.max}` : `${s.positions.open}`} />
        <span className="inline-flex items-center gap-2 whitespace-nowrap">
          <Item label={t('trading.strip.stopRisk')} value={riskPct == null ? '-' : `${riskPct.toFixed(1)}%`} tone={riskTone} />
          <span className="h-1.5 w-16 overflow-hidden rounded bg-neutral-200">
            <span className={`block h-full ${riskTone === 'bad' ? 'bg-red-500' : 'bg-emerald-500'}`} style={{ width: `${barPct}%` }} />
          </span>
        </span>
        <Item label={t('trading.strip.equity')} value={s.equity.usd == null ? '-' : fmtUsd(s.equity.usd)} />
        {s.fearGreed != null && <Item label={t('trading.strip.fearGreed')} value={`${s.fearGreed} ${fgLabel(t, s.fearGreed)}`} />}
        {s.regime && <Item label={t('trading.strip.regime')} value={s.regime} />}
        <span className="text-[11px] text-neutral-400">{t('trading.strip.limits', { max: s.positions.max ?? '—', dd: s.stopRisk.dailyDrawdownLimitPct != null ? `${s.stopRisk.dailyDrawdownLimitPct}%` : '—' })}</span>
      </div>
    </div>
  );
}
