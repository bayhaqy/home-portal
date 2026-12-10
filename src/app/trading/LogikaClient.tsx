'use client';

import { useEffect, useState } from 'react';
import { useT } from '@/lib/i18n/client';

interface Row { key: string; label: string; value: string; kind: string }
interface Group { name: string; rows: Row[] }
interface LogicData {
  available: boolean;
  file: { name: string; updatedAtMs: number | null; hashShort: string | null } | null;
  groups: Group[];
  history: { wib: string | null; hashShort: string | null; changedKeys: string[] }[];
  plan: { date: string | null; regime: string | null; setups: { symbol: string; rows: Row[] }[] } | null;
  files: { name: string; exists: boolean; updatedAtMs: number | null }[];
  heartbeatAgeMs: number | null;
}

function fmtAge(ms: number | null): string {
  if (ms == null) return '-';
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ${m % 60}m`;
  return `${Math.floor(h / 24)}d ${h % 24}h`;
}

function fmtTime(ms: number | null): string {
  if (!ms) return '-';
  return new Date(ms).toLocaleString('id-ID', { timeZone: 'Asia/Jakarta', hour12: false });
}

const card = 'rounded-2xl border border-neutral-200 bg-white p-4 shadow-sm';

/**
 * Generic bot-configuration viewer. Shows the config file the user's bot
 * publishes in TRADING_DIR, its recent change history, the daily plan
 * and state-file freshness. Labels are derived from the config keys
 * themselves; no strategy rules are described or encoded here.
 */
export default function LogikaClient() {
  const t = useT();
  const [now] = useState(() => Date.now());
  const [d, setD] = useState<LogicData | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let alive = true;
    fetch('/api/trading/logic', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((v) => { if (alive) setD(v as LogicData); })
      .catch(() => { if (alive) setFailed(true); });
    return () => { alive = false; };
  }, []);

  const yesNo = (v: string) => (v === 'true' ? t('trading.logic.yes') : v === 'false' ? t('trading.logic.no') : v);

  return (
    <div className="space-y-4">
      <section className={card}>
        <h2 className="text-base font-semibold text-neutral-900">{t('trading.logic.title')}</h2>
        <p className="mt-1 max-w-3xl text-sm leading-relaxed text-neutral-600">{t('trading.logic.intro')}</p>
        {d?.file && (
          <p className="mt-2 text-xs text-neutral-500">
            {t('trading.logic.fileLabel')}: <span className="font-mono">{d.file.name}</span> · {t('trading.logic.updatedLabel')} {fmtTime(d.file.updatedAtMs)} WIB
            {d.file.hashShort && <> · sha256 <span className="font-mono">{d.file.hashShort}</span></>}
          </p>
        )}
      </section>

      {failed && <section className={card}><p className="text-sm text-red-600">{t('trading.logic.loadError')}</p></section>}
      {!d && !failed && <section className={card}><p className="text-sm text-neutral-500">{t('trading.logic.loading')}</p></section>}

      {d && !d.available && (
        <section className={card}>
          <h3 className="text-sm font-semibold text-neutral-900">{t('trading.logic.emptyTitle')}</h3>
          <p className="mt-1 text-sm leading-relaxed text-neutral-600">{t('trading.logic.emptyBody')}</p>
        </section>
      )}

      {d && d.groups.map((g) => (
        <section key={g.name} className={card}>
          <h3 className="text-sm font-semibold text-neutral-900">{g.name}</h3>
          <dl className="mt-2 divide-y divide-neutral-100">
            {g.rows.map((r) => (
              <div key={r.key} className="flex items-baseline justify-between gap-4 py-1.5">
                <dt className="text-sm text-neutral-600" title={r.key}>{r.label}</dt>
                <dd className="break-all text-right font-mono text-sm text-neutral-900">{r.kind === 'boolean' ? yesNo(r.value) : r.value}</dd>
              </div>
            ))}
          </dl>
        </section>
      ))}

      {d && d.plan && (
        <section className={card}>
          <h3 className="text-sm font-semibold text-neutral-900">{t('trading.logic.planTitle')}</h3>
          <p className="mt-1 text-xs text-neutral-500">
            {d.plan.date ?? '-'} {d.plan.regime && <>· {t('trading.strip.regime')}: {d.plan.regime}</>}
          </p>
          {d.plan.setups.length === 0 && <p className="mt-2 text-sm text-neutral-500">{t('trading.logic.planEmpty')}</p>}
          <div className="mt-3 grid gap-3 sm:grid-cols-2">
            {d.plan.setups.map((s, i) => (
              <div key={`${s.symbol}-${i}`} className="rounded-xl border border-neutral-100 bg-neutral-50 p-3">
                <p className="font-mono text-sm font-semibold text-neutral-900">{s.symbol}</p>
                <dl className="mt-1">
                  {s.rows.filter((r) => !r.key.endsWith('symbol')).map((r) => (
                    <div key={r.key} className="flex items-baseline justify-between gap-3 py-0.5">
                      <dt className="text-xs text-neutral-500" title={r.key}>{r.label}</dt>
                      <dd className="break-all text-right font-mono text-xs text-neutral-800">{r.kind === 'boolean' ? yesNo(r.value) : r.value}</dd>
                    </div>
                  ))}
                </dl>
              </div>
            ))}
          </div>
        </section>
      )}

      {d && d.history.length > 0 && (
        <section className={card}>
          <h3 className="text-sm font-semibold text-neutral-900">{t('trading.logic.historyTitle')}</h3>
          <ul className="mt-2 space-y-2">
            {d.history.map((h, i) => (
              <li key={i} className="text-sm text-neutral-600">
                <span className="font-mono text-xs text-neutral-500">{h.wib ?? '-'}</span>
                {h.hashShort && <span className="ml-2 font-mono text-xs text-neutral-400">#{h.hashShort}</span>}
                {h.changedKeys.length > 0 && (
                  <span className="ml-2">
                    {h.changedKeys.map((k) => (
                      <span key={k} className="mr-1 inline-block rounded bg-neutral-100 px-1.5 py-0.5 font-mono text-[11px] text-neutral-700">{k}</span>
                    ))}
                  </span>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}

      {d && (
        <section className={card}>
          <h3 className="text-sm font-semibold text-neutral-900">{t('trading.logic.filesTitle')}</h3>
          <p className="mt-1 text-xs text-neutral-500">{t('trading.strip.heartbeat')}: {fmtAge(d.heartbeatAgeMs)}</p>
          <ul className="mt-2 divide-y divide-neutral-100">
            {d.files.map((f) => (
              <li key={f.name} className="flex items-baseline justify-between gap-4 py-1.5 text-sm">
                <span className="font-mono text-neutral-700">{f.name}</span>
                <span className={f.exists ? 'text-neutral-500' : 'text-red-500'}>{f.exists ? `${fmtAge(f.updatedAtMs ? now - f.updatedAtMs : null)} ${t('trading.logic.ago')}` : t('trading.logic.missing')}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
