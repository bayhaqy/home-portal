'use client';

import { useT } from '@/lib/i18n/client';
import { useEffect, useRef, useState } from 'react';

/**
 * Shared freshness hook: polls /api/trading/state every 15 s and exposes the
 * mtimes + a monotonically increasing `rev` counter that ticks whenever ANY
 * watched mtime changes. Panels use `rev` in their fetch dependency so they
 * refetch only when something actually moved — replacing router.refresh() as
 * the source of data freshness (the manual Refresh button still works).
 */

export interface StateResp {
  serverTimeMs: number;
  serverTimeWib: string;
  mtimes: Record<string, number | null>;
  sync: { ran: boolean; inserted: number; total: number } | null;
}

const POLL_MS = 15_000;

export function useTradingState() {
  const [state, setState] = useState<StateResp | null>(null);
  const [rev, setRev] = useState(0);
  const [lastFetchMs, setLastFetchMs] = useState<number | null>(null);
  const prevMtimes = useRef<string>('');

  useEffect(() => {
    let alive = true;
    const load = async () => {
      try {
        const res = await fetch('/api/trading/state', { cache: 'no-store' });
        if (!res.ok) return;
        const json = (await res.json()) as StateResp;
        if (!alive) return;
        const key = JSON.stringify(json.mtimes);
        if (prevMtimes.current && prevMtimes.current !== key) {
          setRev((r) => r + 1); // a watched file changed → panels refetch
        }
        prevMtimes.current = key;
        setState(json);
        setLastFetchMs(Date.now());
      } catch {
        /* keep last good state */
      }
    };
    void load();
    const id = setInterval(() => void load(), POLL_MS);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, []);

  return { state, rev, lastFetchMs };
}

function fmtWib(ms: number | null): string | null {
  if (ms === null) return null;
  return new Date(ms).toLocaleTimeString('id-ID', {
    timeZone: 'Asia/Jakarta',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

/** 'updated HH:MM:SS WIB' badge. Falls back to nothing until data exists. */
export function FreshnessBadge({
  mtimeMs,
  label,
  className = '',
}: {
  mtimeMs: number | null;
  label?: string;
  className?: string;
}) {
  const t = useT();
  const time = fmtWib(mtimeMs);
  if (!time) return null;
  return (
    <span className={`text-[11px] text-neutral-500 ${className}`}>
      {label ?? t('trading.fresh.updated')} {time} WIB
    </span>
  );
}
