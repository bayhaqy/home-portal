'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useIntlTag, useT } from '@/lib/i18n/client';
import { Badge, Button, Dialog, EmptyState, Field, SegmentedControl, Skeleton, toast } from '@/components/ui';
import type { PowerProfile, PowerSuggestion, PowerSummary, PowerTariff, TariffPreset, Timeline, WattSeries } from '@/lib/power';
import { TimelineChart, WattChart } from './charts';

type Range = '1h' | '24h' | '7d';
type View = 'day' | 'month' | 'year';
interface Settings {
  profiles: PowerProfile[];
  tariff: PowerTariff;
  presets: TariffPreset[];
  suggestion: PowerSuggestion | null;
}

async function getJson<T>(url: string): Promise<T> {
  const r = await fetch(url, { cache: 'no-store', credentials: 'same-origin' });
  const j = (await r.json().catch(() => ({}))) as T & { error?: string };
  if (!r.ok) throw new Error(j.error || String(r.status));
  return j;
}

function wibNow(): { year: number; month: number } {
  const d = new Date(Date.now() + 7 * 3600 * 1000);
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1 };
}

export default function PowerClient({ isAdmin }: { isAdmin: boolean }) {
  const t = useT();
  const tag = useIntlTag();
  const [summary, setSummary] = useState<PowerSummary | null>(null);
  const [series, setSeries] = useState<WattSeries | null>(null);
  const [timeline, setTimeline] = useState<Timeline | null>(null);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [range, setRange] = useState<Range>('24h');
  const [view, setView] = useState<View>('day');
  const [ym, setYm] = useState(wibNow);
  const [sel, setSel] = useState<number | null>(null);
  const [open, setOpen] = useState(false);
  const [tick, setTick] = useState(0);

  const money = useMemo(() => new Intl.NumberFormat(tag, { style: 'currency', currency: 'IDR', maximumFractionDigits: 0 }), [tag]);
  const money2 = useMemo(() => new Intl.NumberFormat(tag, { style: 'currency', currency: 'IDR', maximumFractionDigits: 2 }), [tag]);
  const num = useCallback((v: number, d = 2) => new Intl.NumberFormat(tag, { maximumFractionDigits: d }).format(v), [tag]);

  // refresh every 30 s while the tab is visible
  useEffect(() => {
    const id = setInterval(() => { if (!document.hidden) setTick((x) => x + 1); }, 30000);
    return () => clearInterval(id);
  }, []);

  useEffect(() => {
    let off = false;
    getJson<PowerSummary>('/api/power/summary')
      .then((s) => { if (!off) { setSummary(s); setError(null); } })
      .catch((e: Error) => { if (!off) setError(e.message); });
    return () => { off = true; };
  }, [tick]);

  useEffect(() => {
    let off = false;
    getJson<WattSeries>(`/api/power/series?range=${range}`)
      .then((s) => { if (!off) setSeries(s); })
      .catch(() => { if (!off) setSeries(null); });
    return () => { off = true; };
  }, [range, tick]);

  useEffect(() => {
    let off = false;
    getJson<Timeline>(`/api/power/timeline?view=${view}&year=${ym.year}&month=${ym.month}`)
      .then((s) => { if (!off) setTimeline(s); })
      .catch(() => { if (!off) setTimeline(null); });
    return () => { off = true; };
  }, [view, ym, tick]);

  const loadSettings = useCallback(async () => {
    try { setSettings(await getJson<Settings>('/api/power/settings')); } catch { /* shown in dialog */ }
  }, []);
  useEffect(() => {
    let off = false;
    getJson<Settings>('/api/power/settings').then((x) => { if (!off) setSettings(x); }).catch(() => undefined);
    return () => { off = true; };
  }, []);

  const fmtMoney = useCallback((v: number) => money.format(v), [money]);
  const monthName = (y: number, m: number) =>
    new Intl.DateTimeFormat(tag, { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(Date.UTC(y, m - 1, 1));

  const live = summary?.live ?? null;
  const loading = !summary && !error;
  const now = wibNow();
  const canNext = view === 'day' ? ym.year * 12 + ym.month < now.year * 12 + now.month : view === 'month' ? ym.year < now.year : false;
  const shift = (d: number) => {
    setSel(null);
    setYm((p) => {
      if (view === 'day') {
        const idx = p.year * 12 + (p.month - 1) + d;
        return { year: Math.floor(idx / 12), month: (idx % 12) + 1 };
      }
      return { ...p, year: p.year + d };
    });
  };
  const periodLabel = view === 'day' ? monthName(ym.year, ym.month) : view === 'month' ? String(ym.year) : t('power.view_year');

  const sources = summary?.status?.sources;
  const sourceText = sources
    ? [sources.battery ? t('power.src.battery') : null, sources.nvidia ? t('power.src.nvidia') : null, sources.cpu ? t('power.src.cpu') : null]
        .filter(Boolean)
        .join(' · ')
    : '';

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h1 className="page-title">{t('power.title')}</h1>
          <p className="page-sub">{t('power.sub')}</p>
        </div>
        {isAdmin && (
          <Button onClick={() => { void loadSettings(); setOpen(true); }}>{t('power.settings')}</Button>
        )}
      </div>

      <p className="rounded-xl border border-line bg-sunken px-3 py-2 text-xs text-fg-muted">{t('power.honest_note')}</p>

      {error && (
        <div role="alert" className="card text-sm">
          <p className="font-semibold text-brand-700">{t('power.load_error')}</p>
          <p className="mt-1 text-fg-muted">{error}</p>
          <Button className="mt-3" onClick={() => setTick((x) => x + 1)}>{t('power.retry')}</Button>
        </div>
      )}

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        <section className="card" aria-labelledby="pw-live">
          <h2 id="pw-live" className="card-title">{t('power.live')}</h2>
          {loading ? (
            <div className="mt-3 space-y-2"><Skeleton className="h-10 w-32" /><Skeleton className="h-4 w-40" /></div>
          ) : live ? (
            <>
              <div className="mt-2 flex items-baseline gap-2">
                <span className="text-4xl font-bold tracking-tight text-fg tabular-nums">{num(live.watts, 1)}</span>
                <span className="text-lg text-fg-muted">W</span>
              </div>
              <div className="mt-2 flex flex-wrap gap-1.5">
                <Badge tone={live.measured ? 'ok' : 'info'}>{live.measured ? t('power.measured') : t('power.estimated')}</Badge>
                <Badge tone={live.on_battery ? 'warn' : 'neutral'}>{live.on_battery ? t('power.on_battery') : t('power.on_ac')}</Badge>
                {live.gpu_w ? <Badge tone="neutral">{t('power.gpu_w', { w: num(live.gpu_w, 1) })}</Badge> : null}
              </div>
              {!live.fresh && <p className="mt-2 text-xs text-amber-700">{t('power.stale')}</p>}
              <p className="mt-2 text-xs text-fg-muted">
                {live.cpu_util !== null ? t('power.cpu', { p: Math.round(live.cpu_util * 100) }) : ''}
                {sourceText ? ` · ${t('power.sources', { s: sourceText })}` : ''}
              </p>
            </>
          ) : (
            <EmptyState title={t('power.no_data')}>{t('power.no_data_hint')}</EmptyState>
          )}
        </section>

        <section className="card" aria-labelledby="pw-today">
          <h2 id="pw-today" className="card-title">{t('power.today')}</h2>
          {loading || !summary ? (
            <div className="mt-3 space-y-2"><Skeleton className="h-10 w-32" /><Skeleton className="h-4 w-24" /></div>
          ) : (
            <>
              <div className="mt-2 flex items-baseline gap-2">
                <span className="text-4xl font-bold tracking-tight text-fg tabular-nums">{num(summary.today.kwh, 3)}</span>
                <span className="text-lg text-fg-muted">kWh</span>
              </div>
              <p className="mt-2 text-lg font-semibold text-fg">{money.format(summary.today.cost)}</p>
              <p className="mt-1 text-xs text-fg-muted">
                {t('power.measured_part', { kwh: num(summary.today.measured_kwh, 3) })}
              </p>
            </>
          )}
        </section>

        <section className="card sm:col-span-2 lg:col-span-1" aria-labelledby="pw-bill">
          <h2 id="pw-bill" className="card-title">{t('power.bill')}</h2>
          {loading || !summary ? (
            <div className="mt-3 space-y-2"><Skeleton className="h-10 w-40" /><Skeleton className="h-4 w-32" /></div>
          ) : (
            <>
              <p className="card-sub">{monthName(Number(summary.month.key.slice(0, 4)), Number(summary.month.key.slice(5)))}</p>
              <dl className="mt-3 space-y-1.5 text-sm">
                <Row k={t('power.bill_todate')} v={`${money.format(summary.month.cost)} · ${num(summary.month.kwh, 2)} kWh`} strong />
                <Row k={t('power.bill_projected')} v={`${money.format(summary.month.projected_cost)} · ${num(summary.month.projected_kwh, 2)} kWh`} strong />
                {summary.month.fixed > 0 && <Row k={t('power.bill_fixed')} v={money.format(summary.month.fixed)} />}
                {summary.month.gap_h >= 0.1 && <Row k={t('power.bill_gap')} v={t('power.hours', { h: num(summary.month.gap_h, 1) })} />}
              </dl>
              {summary.month.confidence === 'low' && <p className="mt-2 text-xs text-amber-700">{t('power.bill_low')}</p>}
              <p className="mt-2 text-xs text-fg-muted">{t('power.bill_note')}</p>
            </>
          )}
        </section>
      </div>

      <section className="card" aria-labelledby="pw-watts">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 id="pw-watts" className="card-title">{t('power.watts_chart')}</h2>
          <SegmentedControl<Range>
            label={t('power.range')}
            value={range}
            onChange={setRange}
            options={[{ value: '1h', label: t('power.range_1h') }, { value: '24h', label: t('power.range_24h') }, { value: '7d', label: t('power.range_7d') }]}
          />
        </div>
        <div className="mt-3">
          {series ? (
            <WattChart
              series={series}
              tag={tag}
              labels={{ measured: t('power.measured'), estimated: t('power.estimated'), gap: t('power.gap_legend'), aria: t('power.watts_chart'), empty: t('power.no_series') }}
            />
          ) : (
            <Skeleton className="h-52 w-full" />
          )}
        </div>
      </section>

      <section className="card" aria-labelledby="pw-timeline">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 id="pw-timeline" className="card-title">{t('power.timeline')}</h2>
          <SegmentedControl<View>
            label={t('power.view')}
            value={view}
            onChange={(v) => { setView(v); setSel(null); }}
            options={[{ value: 'day', label: t('power.view_day') }, { value: 'month', label: t('power.view_month') }, { value: 'year', label: t('power.view_year') }]}
          />
        </div>
        <div className="mt-2 flex items-center gap-2">
          {view !== 'year' && (
            <Button size="sm" aria-label={t('power.prev')} onClick={() => shift(-1)}>‹</Button>
          )}
          <span className="min-w-28 text-center text-sm font-medium text-fg">{periodLabel}</span>
          {view !== 'year' && (
            <Button size="sm" aria-label={t('power.next')} disabled={!canNext} onClick={() => shift(1)}>›</Button>
          )}
        </div>
        <div className="mt-2">
          {timeline ? (
            <TimelineChart
              rows={timeline.rows}
              tag={tag}
              fmtMoney={fmtMoney}
              selected={sel}
              onSelect={setSel}
              labels={{
                measured: t('power.measured'), estimated: t('power.estimated'), cost: t('power.cost_rp'), kwh: 'kWh',
                aria: t('power.timeline'), empty: t('power.no_timeline'), gapH: t('power.gap_h', { h: '{h}' }),
              }}
            />
          ) : (
            <Skeleton className="h-56 w-full" />
          )}
        </div>
        {view !== 'day' && <p className="mt-2 text-xs text-fg-muted">{t('power.timeline_note')}</p>}
      </section>

      {summary && summary.devices.length > 1 && (
        <section className="card" aria-labelledby="pw-dev">
          <h2 id="pw-dev" className="card-title">{t('power.devices')}</h2>
          <div className="mt-2 overflow-x-auto">
            <table className="table">
              <thead><tr><th>{t('power.device')}</th><th className="text-right">kWh</th><th className="text-right">{t('power.cost_rp')}</th></tr></thead>
              <tbody>
                {summary.devices.map((d) => (
                  <tr key={d.id}><td>{d.name}</td><td className="text-right tabular-nums">{num(d.kwh, 3)}</td><td className="text-right tabular-nums">{money.format(d.cost)}</td></tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {open && settings && (
        <SettingsDialog
          settings={settings}
          money2={money2}
          num={num}
          onClose={() => setOpen(false)}
          onSaved={(s) => { setSettings(s); setTick((x) => x + 1); toast.ok(t('power.saved')); }}
        />
      )}
    </div>
  );
}

function Row({ k, v, strong }: { k: string; v: string; strong?: boolean }) {
  return (
    <div className="flex flex-wrap items-baseline justify-between gap-x-3">
      <dt className="text-fg-muted">{k}</dt>
      <dd className={strong ? 'font-semibold text-fg tabular-nums' : 'text-fg tabular-nums'}>{v}</dd>
    </div>
  );
}

function SettingsDialog({
  settings, money2, num, onClose, onSaved,
}: {
  settings: Settings;
  money2: Intl.NumberFormat;
  num: (v: number, d?: number) => string;
  onClose: () => void;
  onSaved: (s: Settings) => void;
}) {
  const t = useT();
  const first = settings.profiles[0];
  const [devId, setDevId] = useState(first?.id ?? 'local');
  const dev = settings.profiles.find((p) => p.id === devId) ?? first;
  const [name, setName] = useState(dev?.name ?? '');
  const [idle, setIdle] = useState(String(dev?.idle_w ?? 15));
  const [max, setMax] = useState(String(dev?.max_w ?? 65));
  const [extra, setExtra] = useState(String(dev?.extra_w ?? 0));
  const [preset, setPreset] = useState(settings.tariff.preset);
  const [price, setPrice] = useState(String(settings.tariff.price_per_kwh));
  const [ppj, setPpj] = useState(String(settings.tariff.ppj_pct));
  const [fixed, setFixed] = useState(String(settings.tariff.fixed_monthly));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const pickDevice = (id: string) => {
    const d = settings.profiles.find((p) => p.id === id);
    setDevId(id);
    if (d) { setName(d.name); setIdle(String(d.idle_w)); setMax(String(d.max_w)); setExtra(String(d.extra_w)); }
  };
  const pickPreset = (id: string) => {
    setPreset(id);
    const p = settings.presets.find((x) => x.id === id);
    if (p && p.price !== null) setPrice(String(p.price)); // the price stays editable afterwards
  };

  const send = async (body: Record<string, unknown>) => {
    setBusy(true);
    setErr(null);
    try {
      const r = await fetch('/api/power/settings', {
        method: 'PUT',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const j = (await r.json().catch(() => ({}))) as Settings & { error?: string };
      if (!r.ok) { setErr(j.error || t('common.failed')); return; }
      onSaved(j);
      if (body.applySuggestion) {
        const d = j.profiles.find((p) => p.id === devId);
        if (d) { setIdle(String(d.idle_w)); setMax(String(d.max_w)); }
      } else {
        onClose();
      }
    } catch {
      setErr(t('common.network_error'));
    } finally {
      setBusy(false);
    }
  };

  const save = () =>
    void send({
      profile: { id: devId, name, idle_w: idle, max_w: max, extra_w: extra },
      tariff: { preset, price_per_kwh: price, ppj_pct: ppj, fixed_monthly: fixed },
    });
  const sug = settings.suggestion;
  const presetLabel = (p: TariffPreset) => (p.id === 'other' ? t('power.preset_other') : p.label);
  const inputMode = 'decimal' as const;

  return (
    <Dialog
      open
      onClose={onClose}
      dismissable={!busy}
      size="lg"
      title={t('power.settings')}
      footer={
        <div className="flex justify-end gap-2">
          <Button onClick={onClose} disabled={busy}>{t('common.cancel')}</Button>
          <Button variant="primary" onClick={save} loading={busy}>{t('common.save')}</Button>
        </div>
      }
    >
      <div className="space-y-6">
        <fieldset className="space-y-3">
          <legend className="text-sm font-semibold text-fg">{t('power.profile')}</legend>
          {settings.profiles.length > 1 && (
            <Field label={t('power.device')} htmlFor="pw-dev-sel">
              <select id="pw-dev-sel" className="input" value={devId} onChange={(e) => pickDevice(e.target.value)}>
                {settings.profiles.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
            </Field>
          )}
          <Field label={t('power.f_name')} htmlFor="pw-name">
            <input id="pw-name" className="input" maxLength={40} value={name} onChange={(e) => setName(e.target.value)} />
          </Field>
          <div className="grid gap-3 sm:grid-cols-3">
            <Field label={t('power.f_idle')} htmlFor="pw-idle">
              <input id="pw-idle" className="input" inputMode={inputMode} value={idle} onChange={(e) => setIdle(e.target.value)} />
            </Field>
            <Field label={t('power.f_max')} htmlFor="pw-max">
              <input id="pw-max" className="input" inputMode={inputMode} value={max} onChange={(e) => setMax(e.target.value)} />
            </Field>
            <Field label={t('power.f_extra')} htmlFor="pw-extra">
              <input id="pw-extra" className="input" inputMode={inputMode} value={extra} onChange={(e) => setExtra(e.target.value)} />
            </Field>
          </div>
          <p className="text-xs text-fg-muted">{t('power.profile_hint')}</p>
          {sug && (
            <div className="rounded-xl border border-line bg-sunken p-3 text-sm">
              <p className="font-medium text-fg">{t('power.suggest_title')}</p>
              {sug.idle_w !== null && sug.max_w !== null ? (
                <>
                  <p className="mt-1 text-fg-muted">
                    {t('power.suggest_values', { idle: num(sug.idle_w, 1), max: num(sug.max_w, 1), n: sug.samples })}
                    {sug.confidence === 'low' ? ` ${t('power.suggest_low')}` : ''}
                  </p>
                  <Button className="mt-2" size="sm" disabled={busy} onClick={() => void send({ applySuggestion: devId })}>
                    {t('power.suggest_apply')}
                  </Button>
                </>
              ) : (
                <p className="mt-1 text-fg-muted">{t('power.suggest_wait', { w: num(sug.mean_w, 1), n: sug.samples })}</p>
              )}
            </div>
          )}
        </fieldset>

        <fieldset className="space-y-3">
          <legend className="text-sm font-semibold text-fg">{t('power.tariff')}</legend>
          <Field label={t('power.f_preset')} htmlFor="pw-preset">
            <select id="pw-preset" className="input" value={preset} onChange={(e) => pickPreset(e.target.value)}>
              {settings.presets.map((p) => (
                <option key={p.id} value={p.id}>
                  {presetLabel(p)}{p.price !== null ? ` · ${money2.format(p.price)}/kWh` : ''}
                </option>
              ))}
            </select>
          </Field>
          <Field label={t('power.f_price')} htmlFor="pw-price" hint={t('power.preset_note')}>
            <input id="pw-price" className="input" inputMode={inputMode} value={price} onChange={(e) => { setPrice(e.target.value); const p = settings.presets.find((x) => x.id === preset); if (p && p.price !== null && Number(e.target.value.replace(',', '.')) !== p.price) setPreset('other'); }} />
          </Field>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label={t('power.f_ppj')} htmlFor="pw-ppj" hint={t('power.f_ppj_hint')}>
              <input id="pw-ppj" className="input" inputMode={inputMode} value={ppj} onChange={(e) => setPpj(e.target.value)} />
            </Field>
            <Field label={t('power.f_fixed')} htmlFor="pw-fixed" hint={t('power.f_fixed_hint')}>
              <input id="pw-fixed" className="input" inputMode="numeric" value={fixed} onChange={(e) => setFixed(e.target.value)} />
            </Field>
          </div>
        </fieldset>

        {err && <p role="alert" className="text-sm text-brand-700">{err}</p>}
      </div>
    </Dialog>
  );
}
