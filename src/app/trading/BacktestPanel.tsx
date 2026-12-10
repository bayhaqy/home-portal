'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { useT } from '@/lib/i18n/client';
import PriceChart, { type ChartMarker } from './PriceChart';

interface Trade { entryT: number; exitT: number; entry: number; exit: number; qty: number; pnlUsd: number; pnlPct: number; reason: string }
interface Result {
  ok: boolean; symbol: string; interval: string; bars: number; source: string;
  params: Record<string, number>;
  metrics: { trades: number; winRatePct: number | null; profitFactor: number | null; expectancyUsd: number | null; totalReturnPct: number; maxDrawdownPct: number; cagrPct: number | null; exposurePct: number; buyHoldReturnPct: number | null; finalEquity: number };
  equityCurve: { t: number; equity: number }[];
  trades: Trade[];
  candles: { t: number; o: number; h: number; l: number; c: number }[];
}

const card = 'rounded-2xl border border-neutral-200 bg-white p-4 shadow-sm';
const inputCls = 'w-full rounded-lg border border-neutral-300 bg-white px-2 py-1.5 text-sm text-neutral-900';
const labelCls = 'mb-1 block text-xs font-medium text-neutral-500';

function fmtUsd(v: number | null | undefined): string {
  if (v == null || !Number.isFinite(v)) return '-';
  return `$${v.toLocaleString('en-US', { maximumFractionDigits: 2 })}`;
}
function fmtPct(v: number | null | undefined): string {
  if (v == null || !Number.isFinite(v)) return '-';
  return `${v.toFixed(2)}%`;
}
function fmtNum(v: number | null | undefined, digits = 2): string {
  if (v == null || !Number.isFinite(v)) return '-';
  return v.toFixed(digits);
}
function fmtTime(ms: number): string {
  return new Date(ms).toLocaleString('id-ID', { timeZone: 'Asia/Jakarta', hour12: false, day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
}

function NumField({ label, value, onChange, step = 'any', min, max }: { label: string; value: number; onChange: (v: number) => void; step?: string; min?: number; max?: number }) {
  return (
    <label className="block">
      <span className={labelCls}>{label}</span>
      <input type="number" className={inputCls} value={value} step={step} min={min} max={max} onChange={(e) => onChange(Number(e.target.value))} />
    </label>
  );
}

function Metric({ label, value, tone }: { label: string; value: string; tone?: 'good' | 'bad' }) {
  const color = tone === 'good' ? 'text-emerald-600' : tone === 'bad' ? 'text-red-600' : 'text-neutral-900';
  return (
    <div className="rounded-xl bg-neutral-50 p-3">
      <p className="text-[11px] uppercase tracking-wide text-neutral-500">{label}</p>
      <p className={`mt-0.5 text-lg font-semibold ${color}`}>{value}</p>
    </div>
  );
}

/**
 * Example-strategy backtest panel. Runs the textbook moving-average
 * crossover implemented by /api/trading/backtest over public market data
 * and can copy an equivalent TradingView Pine Script. The strategy and
 * its default parameters are neutral examples, not recommendations.
 */
export default function BacktestPanel({ usdIdrRate }: { usdIdrRate: number }) {
  const t = useT();
  const [symbol, setSymbol] = useState('BTCUSDT');
  const [interval, setIntervalTf] = useState('1h');
  const [bars, setBars] = useState(500);
  const [fast, setFast] = useState(10);
  const [slow, setSlow] = useState(30);
  const [rsiPeriod, setRsiPeriod] = useState(14);
  const [rsiMax, setRsiMax] = useState(0);
  const [slPct, setSlPct] = useState(2);
  const [tpPct, setTpPct] = useState(4);
  const [allocPct, setAllocPct] = useState(20);
  const [feeBps, setFeeBps] = useState(10);
  const [slippageBps, setSlippageBps] = useState(5);
  const [equity, setEquity] = useState(10000);
  const [res, setRes] = useState<Result | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const eqRef = useRef<HTMLDivElement | null>(null);

  const run = () => {
    const qs = new URLSearchParams({ symbol, interval, bars: String(bars), fast: String(fast), slow: String(slow), rsiPeriod: String(rsiPeriod), rsiMax: String(rsiMax), slPct: String(slPct), tpPct: String(tpPct), allocPct: String(allocPct), feeBps: String(feeBps), slippageBps: String(slippageBps), equity: String(equity) });
    fetch(`/api/trading/backtest?${qs.toString()}`, { cache: 'no-store' })
      .then((r) => r.json().catch(() => null).then((d) => ({ r, d })))
      .then(({ r, d }) => {
        if (!r.ok || !d?.ok) throw new Error(d?.error === 'not_enough_data' ? t('trading.backtest.notEnoughData') : t('trading.backtest.runError'));
        setRes(d as Result);
      })
      .catch((e) => { setError(e instanceof Error ? e.message : t('trading.backtest.runError')); setRes(null); })
      .finally(() => setLoading(false));
  };

  useEffect(() => { run(); /* initial run */ }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const markers: ChartMarker[] = useMemo(() => {
    if (!res) return [];
    const out: ChartMarker[] = [];
    for (const tr of res.trades) {
      out.push({ t: tr.entryT, type: 'entry', price: tr.entry, text: t('trading.backtest.markerEntry') });
      out.push({ t: tr.exitT, type: tr.reason === 'sl' ? 'sl' : tr.reason === 'tp' ? 'tp1' : 'be', price: tr.exit, text: tr.reason.toUpperCase() });
    }
    return out.sort((a, b) => a.t - b.t);
  }, [res, t]);

  useEffect(() => {
    if (!res || !eqRef.current) return;
    let chart: { remove: () => void } | null = null;
    let cancelled = false;
    void (async () => {
      const lc = await import('lightweight-charts');
      if (cancelled || !eqRef.current) return;
      const c = lc.createChart(eqRef.current, {
        height: 240,
        autoSize: true,
        layout: { background: { color: 'transparent' }, textColor: '#525252' },
        grid: { vertLines: { color: '#f0f0f0' }, horzLines: { color: '#f0f0f0' } },
        timeScale: { timeVisible: true, secondsVisible: false },
      });
      chart = c;
      const series = c.addSeries(lc.LineSeries, { color: '#2563eb', lineWidth: 2 });
      series.setData(res.equityCurve.map((p) => ({ time: Math.floor(p.t / 1000) as never, value: p.equity })));
      c.timeScale().fitContent();
    })();
    return () => { cancelled = true; chart?.remove(); };
  }, [res]);

  const pine = useMemo(() => {
    const comm = (feeBps / 100).toFixed(3);
    return [
      '//@version=5',
      `strategy("MA Crossover (example)", overlay=true, default_qty_type=strategy.percent_of_equity, default_qty_value=${allocPct}, commission_type=strategy.commission.percent, commission_value=${comm})`,
      `fastLen = input.int(${fast}, "Fast SMA")`,
      `slowLen = input.int(${slow}, "Slow SMA")`,
      `rsiLen = input.int(${rsiPeriod}, "RSI period")`,
      `rsiMax = input.float(${rsiMax}, "RSI max (0 = off)")`,
      `slPct = input.float(${slPct}, "Stop-loss %")`,
      `tpPct = input.float(${tpPct}, "Take-profit %")`,
      'fast = ta.sma(close, fastLen)',
      'slow = ta.sma(close, slowLen)',
      'r = ta.rsi(close, rsiLen)',
      'longCond = ta.crossover(fast, slow) and (rsiMax == 0 or r <= rsiMax)',
      'if longCond',
      '    strategy.entry("Long", strategy.long)',
      'if strategy.position_size > 0',
      '    strategy.exit("Exit", "Long", stop=strategy.position_avg_price * (1 - slPct / 100), limit=strategy.position_avg_price * (1 + tpPct / 100))',
      'if ta.crossunder(fast, slow)',
      '    strategy.close("Long")',
      'plot(fast, "Fast SMA", color.blue)',
      'plot(slow, "Slow SMA", color.orange)',
    ].join('\n');
  }, [fast, slow, rsiPeriod, rsiMax, slPct, tpPct, allocPct, feeBps]);

  const copyPine = async () => {
    try {
      await navigator.clipboard.writeText(pine);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch { /* clipboard unavailable */ }
  };

  const m = res?.metrics;
  const finalIdr = m && usdIdrRate > 0 ? m.finalEquity * usdIdrRate : null;

  return (
    <div className="space-y-4">
      <section className={card}>
        <h2 className="text-base font-semibold text-neutral-900">{t('trading.backtest.title')}</h2>
        <p className="mt-1 max-w-3xl text-sm leading-relaxed text-neutral-600">{t('trading.backtest.intro')}</p>
        <p className="mt-2 text-xs leading-relaxed text-neutral-500">{t('trading.backtest.disclaimer')}</p>
      </section>

      <section className={card}>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <label className="block">
            <span className={labelCls}>{t('trading.backtest.symbol')}</span>
            <input className={inputCls} value={symbol} onChange={(e) => setSymbol(e.target.value.toUpperCase())} placeholder="BTCUSDT" />
          </label>
          <label className="block">
            <span className={labelCls}>{t('trading.backtest.interval')}</span>
            <select className={inputCls} value={interval} onChange={(e) => setIntervalTf(e.target.value)}>
              {['15m', '1h', '4h', '1d', '1w'].map((v) => <option key={v} value={v}>{v}</option>)}
            </select>
          </label>
          <NumField label={t('trading.backtest.bars')} value={bars} onChange={setBars} min={60} max={1000} />
          <NumField label={t('trading.backtest.equity')} value={equity} onChange={setEquity} min={100} />
          <NumField label={t('trading.backtest.fast')} value={fast} onChange={setFast} min={2} max={100} />
          <NumField label={t('trading.backtest.slow')} value={slow} onChange={setSlow} min={3} max={200} />
          <NumField label={t('trading.backtest.rsiPeriod')} value={rsiPeriod} onChange={setRsiPeriod} min={2} max={50} />
          <NumField label={t('trading.backtest.rsiMax')} value={rsiMax} onChange={setRsiMax} min={0} max={100} />
          <NumField label={t('trading.backtest.slPct')} value={slPct} onChange={setSlPct} min={0.1} max={50} />
          <NumField label={t('trading.backtest.tpPct')} value={tpPct} onChange={setTpPct} min={0.1} max={100} />
          <NumField label={t('trading.backtest.allocPct')} value={allocPct} onChange={setAllocPct} min={1} max={100} />
          <NumField label={t('trading.backtest.feeBps')} value={feeBps} onChange={setFeeBps} min={0} max={200} />
          <NumField label={t('trading.backtest.slippageBps')} value={slippageBps} onChange={setSlippageBps} min={0} max={200} />
        </div>
        <div className="mt-4 flex items-center gap-3">
          <button type="button" onClick={() => { setLoading(true); setError(null); run(); }} disabled={loading} className="rounded-lg bg-neutral-900 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">
            {loading ? t('trading.backtest.running') : t('trading.backtest.run')}
          </button>
          {res && <span className="text-xs text-neutral-500">{res.symbol} · {res.interval} · {res.bars} {t('trading.backtest.barsUnit')} · {res.source}</span>}
          {error && <span className="text-sm text-red-600">{error}</span>}
        </div>
      </section>

      {res && m && (
        <>
          <section className={card}>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
              <Metric label={t('trading.backtest.mTrades')} value={String(m.trades)} />
              <Metric label={t('trading.backtest.mWinRate')} value={fmtPct(m.winRatePct)} />
              <Metric label={t('trading.backtest.mProfitFactor')} value={fmtNum(m.profitFactor)} />
              <Metric label={t('trading.backtest.mExpectancy')} value={fmtUsd(m.expectancyUsd)} tone={m.expectancyUsd != null ? (m.expectancyUsd >= 0 ? 'good' : 'bad') : undefined} />
              <Metric label={t('trading.backtest.mReturn')} value={fmtPct(m.totalReturnPct)} tone={m.totalReturnPct >= 0 ? 'good' : 'bad'} />
              <Metric label={t('trading.backtest.mMaxDd')} value={fmtPct(m.maxDrawdownPct)} tone="bad" />
              <Metric label={t('trading.backtest.mCagr')} value={fmtPct(m.cagrPct)} />
              <Metric label={t('trading.backtest.mExposure')} value={fmtPct(m.exposurePct)} />
              <Metric label={t('trading.backtest.mBuyHold')} value={fmtPct(m.buyHoldReturnPct)} />
              <Metric label={t('trading.backtest.mFinalEquity')} value={fmtUsd(m.finalEquity)} tone={m.finalEquity >= equity ? 'good' : 'bad'} />
            </div>
            {finalIdr != null && <p className="mt-2 text-xs text-neutral-500">{t('trading.backtest.finalIdr')}: Rp {Math.round(finalIdr).toLocaleString('id-ID')}</p>}
          </section>

          <section className={card}>
            <h3 className="mb-2 text-sm font-semibold text-neutral-900">{t('trading.backtest.priceChart')}</h3>
            <PriceChart candles={res.candles.map((c) => ({ ...c, v: 0 }))} markers={markers} height={320} symbol={res.symbol} />
          </section>

          <section className={card}>
            <h3 className="mb-2 text-sm font-semibold text-neutral-900">{t('trading.backtest.equityChart')}</h3>
            <div ref={eqRef} className="w-full" />
          </section>

          <section className={card}>
            <h3 className="mb-2 text-sm font-semibold text-neutral-900">{t('trading.backtest.tradesTitle')}</h3>
            {res.trades.length === 0 ? (
              <p className="text-sm text-neutral-500">{t('trading.backtest.noTrades')}</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead>
                    <tr className="border-b border-neutral-200 text-xs uppercase tracking-wide text-neutral-500">
                      <th className="py-2 pr-3">{t('trading.backtest.colEntry')}</th>
                      <th className="py-2 pr-3">{t('trading.backtest.colExit')}</th>
                      <th className="py-2 pr-3 text-right">{t('trading.backtest.colEntryPrice')}</th>
                      <th className="py-2 pr-3 text-right">{t('trading.backtest.colExitPrice')}</th>
                      <th className="py-2 pr-3 text-right">{t('trading.backtest.colPnl')}</th>
                      <th className="py-2 text-right">{t('trading.backtest.colReason')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {[...res.trades].reverse().map((tr, i) => (
                      <tr key={i} className="border-b border-neutral-100">
                        <td className="py-1.5 pr-3 text-neutral-600">{fmtTime(tr.entryT)}</td>
                        <td className="py-1.5 pr-3 text-neutral-600">{fmtTime(tr.exitT)}</td>
                        <td className="py-1.5 pr-3 text-right font-mono">{fmtNum(tr.entry, 4)}</td>
                        <td className="py-1.5 pr-3 text-right font-mono">{fmtNum(tr.exit, 4)}</td>
                        <td className={`py-1.5 pr-3 text-right font-mono ${tr.pnlUsd >= 0 ? 'text-emerald-600' : 'text-red-600'}`}>{fmtUsd(tr.pnlUsd)} ({fmtPct(tr.pnlPct)})</td>
                        <td className="py-1.5 text-right font-mono text-neutral-500">{tr.reason.toUpperCase()}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </>
      )}

      <section className={card}>
        <div className="mb-2 flex items-center justify-between gap-3">
          <h3 className="text-sm font-semibold text-neutral-900">{t('trading.backtest.pineTitle')}</h3>
          <button type="button" onClick={() => void copyPine()} className="rounded-lg border border-neutral-300 px-3 py-1.5 text-sm font-medium text-neutral-700">
            {copied ? t('trading.backtest.copied') : t('trading.backtest.copyPine')}
          </button>
        </div>
        <p className="mb-2 text-xs leading-relaxed text-neutral-500">{t('trading.backtest.pineHint')}</p>
        <pre className="overflow-x-auto rounded-xl bg-neutral-50 p-3 font-mono text-xs leading-relaxed text-neutral-800">{pine}</pre>
      </section>
    </div>
  );
}
