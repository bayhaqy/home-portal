import type { Metadata } from 'next';
import { notFound, redirect } from 'next/navigation';
import { featureOn } from '@/lib/features';
import { cookies } from 'next/headers';
import { getSessionUserFromCookie } from '@/lib/auth';
import { loadTradingData, num, type StrategySetup } from '@/lib/trading';
import { CustomizeButton, PrefsProvider, Slot } from './prefs';
import TradingRefresh from './TradingRefresh';
import { EquityChart, FearGreedGauge, PriceLadder } from './charts';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Trading' };

function fmtUsd(v: number | null | undefined, decimals = 2): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return '—';
  return `$${v.toLocaleString('en-US', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  })}`;
}

function fmtPrice(v: number | null | undefined): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return '—';
  const decimals = v >= 100 ? 2 : v >= 1 ? 3 : 4;
  return v.toLocaleString('en-US', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
}

function fmtSignedPct(v: number | null | undefined): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return '—';
  const sign = v > 0 ? '+' : '';
  return `${sign}${v.toFixed(2)}%`;
}

function shortSymbol(symbol: string): string {
  return symbol.replace(/_USDT$/, '');
}

function fgLabel(value: number): string {
  if (value < 25) return 'Ketakutan Ekstrem';
  if (value < 45) return 'Takut';
  if (value < 55) return 'Netral';
  if (value < 75) return 'Serakah';
  return 'Sangat Serakah';
}

function resolveFearGreed(v: unknown): number | null {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    const n = num(o.value ?? o.index ?? o.score);
    if (n !== null) return n;
  }
  return null;
}

function posText(pos: Record<string, unknown>, ...keys: string[]): string | null {
  for (const k of keys) {
    const v = pos[k];
    if (typeof v === 'string' && v.trim() !== '') return v;
    if (typeof v === 'number' && Number.isFinite(v)) return String(v);
    if (typeof v === 'boolean') return v ? 'Ya' : 'Tidak';
  }
  return null;
}

function posNum(pos: Record<string, unknown>, ...keys: string[]): number | null {
  for (const k of keys) {
    const n = num(pos[k]);
    if (n !== null) return n;
  }
  return null;
}

function Section({
  title,
  desc,
  children,
}: {
  title: string;
  desc?: string;
  children: React.ReactNode;
}) {
  return (
    <section className="card">
      <h2 className="card-title">{title}</h2>
      {desc ? <p className="mt-1 text-sm text-neutral-600">{desc}</p> : null}
      <div className="mt-4">{children}</div>
    </section>
  );
}

function Kpi({
  label,
  value,
  sub,
  tone,
}: {
  label: string;
  value: string;
  sub?: string;
  tone?: 'green' | 'red' | 'amber' | 'slate';
}) {
  const toneClass =
    tone === 'green'
      ? 'text-emerald-700'
      : tone === 'red'
        ? 'text-brand-700'
        : tone === 'amber'
          ? 'text-amber-700'
          : 'text-ink-950';
  return (
    <div className="card">
      <div className="text-xs font-semibold uppercase tracking-wide text-neutral-600">{label}</div>
      <div className={`mt-2 text-2xl font-semibold ${toneClass}`}>{value}</div>
      {sub ? <div className="mt-1 text-sm text-neutral-600">{sub}</div> : null}
    </div>
  );
}

function RiskItem({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-xl border border-neutral-200 bg-neutral-50 px-3 py-2">
      <div className="text-xs text-neutral-600">{label}</div>
      <div className="text-sm font-semibold">{value}</div>
    </div>
  );
}

function riskText(limits: Record<string, unknown> | undefined, key: string, fallback: string): string {
  if (!limits) return fallback;
  const v = limits[key];
  if (typeof v === 'number' && Number.isFinite(v)) return String(v);
  if (typeof v === 'string' && v.trim() !== '') return v;
  if (typeof v === 'boolean') return v ? 'Ya' : 'Tidak';
  return fallback;
}

export default async function TradingPage() {
  if (!featureOn('trading')) notFound();
  const cookieStore = await cookies();
  const user = getSessionUserFromCookie(cookieStore.get('home_session')?.value ?? null);
  if (!user) redirect('/login');

  const data = await loadTradingData();
  const { heartbeat, strategy, universe, allowedSymbols, snapshot, baseline } = data;

  const equity = num(heartbeat?.equity_usdt) ?? num(snapshot?.account?.usdt_free) ?? null;
  const baselineEquity = num(baseline?.equity_usdt);
  const dayPnlPct =
    equity !== null && baselineEquity !== null && baselineEquity > 0
      ? ((equity - baselineEquity) / baselineEquity) * 100
      : null;

  const lastCycle = heartbeat?.last_cycle_at_wib ?? heartbeat?.last_cycle_wib ?? null;
  const haltMessage =
    typeof heartbeat?.halted === 'string' && heartbeat.halted.trim() !== ''
      ? heartbeat.halted
      : null;

  const setups: StrategySetup[] = Array.isArray(strategy?.setups) ? strategy.setups : [];
  const buySetups = setups.filter((s) => s.action !== 'HOLD');
  const holdSetups = setups.filter((s) => s.action === 'HOLD');
  const invalidSetups =
  allowedSymbols.length > 0
      ? buySetups.filter((s) => !allowedSymbols.includes(s.symbol))
      : [];

  const isHalted = haltMessage !== null || invalidSetups.length > 0;
  const statusLabel = !strategy
    ? 'Data strategi tidak tersedia'
    : isHalted
      ? 'HALTED'
      : 'AKTIF';

  const positionEntries = Object.entries(data.positions);
  const recentTrades = [...data.trades].reverse().slice(0, 10);
  const fearGreed = resolveFearGreed(snapshot?.sentiment?.fear_greed);
  const equitySeries = data.equitySeries;
  const perf = snapshot?.recent_performance;
  const limits = snapshot?.risk_limits;
  const picks = Array.isArray(snapshot?.scanner_picks) ? snapshot.scanner_picks : [];

  const updatedAt = new Date().toLocaleString('id-ID', {
    timeZone: 'Asia/Jakarta',
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });

  return (
    <PrefsProvider>
      {/* Header */}
      <div className="flex flex-wrap items-start gap-3">
        <div>
          <h1 className="page-title">Trading</h1>
          <p className="mt-1 text-sm text-neutral-600">
            Bot trading — status, posisi, keputusan, dan logika. Data dibaca langsung dari
            folder TRADING_DIR dan diperbarui otomatis (interval bisa diatur di &quot;Atur tampilan&quot;).
          </p>
        </div>
        <div className="ml-auto flex items-center gap-2">
          <span className="text-sm text-neutral-600">Diperbarui {updatedAt} WIB</span>
          <CustomizeButton />
          <TradingRefresh />
        </div>
      </div>

      {/* Halt banner */}
      {isHalted && strategy ? (
        <div className="rounded-xl border border-amber-300 bg-amber-50 p-4">
          <div className="text-sm font-semibold text-amber-800">
            Robot sedang halted — tidak ada entry baru sampai strategi baru ditulis.
          </div>
          <p className="mt-1 text-sm text-amber-700">
            {invalidSetups.length > 0
              ? `Setup ${invalidSetups.map((s) => shortSymbol(s.symbol)).join(', ')} tidak ada di daftar yang diizinkan (pairs / saham config / universe) hari ini, jadi eksekutor menolak seluruh strategi.`
              : haltMessage}
            {' '}Strategi baru ditulis tiap pagi jam 07:05 dari universe terbaru — tidak perlu diedit manual.
          </p>
        </div>
      ) : null}

      {/* KPI cards */}
      <Slot id="kpi">
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Kpi
          label="Ekuitas"
          value={fmtUsd(equity)}
          sub={
            baselineEquity !== null
              ? `Baseline harian ${fmtUsd(baselineEquity)}`
              : 'Baseline belum tersedia'
          }
        />
        <Kpi
          label="P&L Hari Ini"
          value={fmtSignedPct(dayPnlPct)}
          sub="vs baseline harian 07:00"
          tone={dayPnlPct !== null ? (dayPnlPct < 0 ? 'red' : 'green') : 'slate'}
        />
        <Kpi
          label="Regime Pasar"
          value={strategy?.market_regime ?? '—'}
          sub={`Saham: ${strategy?.stock_regime ?? '—'} · Emas: ${strategy?.gold_regime ?? '—'}`}
          tone={strategy?.market_regime === 'BEARISH' ? 'red' : 'slate'}
        />
        <Kpi
          label="Posisi Terbuka"
          value={`${positionEntries.length} / 2`}
          sub={
            data.tradesByDay
              ? `Trade hari ini: ${Object.values(data.tradesByDay).reduce((a, b) => a + b, 0)} / 10`
              : undefined
          }
        />
      </div>
      </Slot>

      {/* Grafik ekuitas + Fear & Greed */}
      <Slot id="charts">
      <div className="grid gap-6 lg:grid-cols-3">
        <div className="card lg:col-span-2">
          <h2 className="card-title">Grafik Ekuitas</h2>
          <p className="card-sub">Ekuitas robot dari data nyata - rekonstruksi dari trade ledger dan baseline harian.</p>
          <EquityChart series={equitySeries} />
          <p className="mt-3 text-xs leading-relaxed text-neutral-500">{equitySeries?.sourceNote ?? "Belum ada data ekuitas."}</p>
        </div>
        <div className="card">
          <h2 className="card-title">Fear &amp; Greed</h2>
          <p className="card-sub">Sentimen pasar crypto saat ini.</p>
          <FearGreedGauge value={fearGreed} />
          <p className="mt-3 text-xs leading-relaxed text-neutral-500">Indeks 0-100 dari market snapshot. Nilai rendah berarti pasar sedang takut - robot jadi lebih selektif.</p>
        </div>
      </div>
      </Slot>
      {/* Info strip */}
      <Slot id="info">
      <div className="flex flex-wrap gap-x-6 gap-y-1 card !py-3 text-sm text-neutral-700">
        <span>
          Fear &amp; Greed:{' '}
          <strong className="text-ink-950">
            {fearGreed !== null ? `${fearGreed} (${fgLabel(fearGreed)})` : '—'}
          </strong>
        </span>
        <span>
          Siklus terakhir:{' '}
          <strong className="text-ink-950">{lastCycle ?? '—'}</strong>
        </span>
        <span>
          Strategi berlaku s/d:{' '}
          <strong className="text-ink-950">{strategy?.valid_until_wib ?? '—'}</strong>
        </span>
        <span>
          Universe:{' '}
          <strong className="text-ink-950">
            {universe.length > 0 ? `${universe.length} simbol` : '—'}
          </strong>
        </span>
      </div>
      </Slot>

      {/* Open positions */}
      <Slot id="positions">
      <Section
        title="Posisi Terbuka"
        desc="Posisi yang sedang dipegang robot beserta stop-loss dan take-profitnya."
      >
        {positionEntries.length === 0 ? (
          <p className="rounded-xl border border-dashed border-neutral-300 bg-neutral-50 px-4 py-6 text-center text-sm text-neutral-600">
            Tidak ada posisi terbuka — robot sedang flat. Entry baru hanya dibuka kalau ada setup
            yang lolos semua saringan.
          </p>
        ) : (
          <div className="grid gap-4 md:grid-cols-2">
            {positionEntries.map(([symbol, pos]) => (
              <div key={symbol} className="rounded-xl border border-neutral-200 p-4">
                <div className="flex items-center justify-between">
                  <span className="text-lg font-semibold">{shortSymbol(symbol)}</span>
                  <span className="rounded bg-emerald-100 px-2 py-0.5 text-xs font-semibold text-emerald-800">
                    TERBUKA
                  </span>
                </div>
                <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-2 text-sm">
                  <div>
                    <dt className="text-xs text-neutral-600">Jumlah</dt>
                    <dd className="font-medium">
                      {posNum(pos, 'qty', 'quantity')?.toLocaleString('en-US') ?? '—'}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-xs text-neutral-600">Harga masuk</dt>
                    <dd className="font-medium">
                      {fmtPrice(posNum(pos, 'avg_entry', 'entry_price', 'entry'))}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-xs text-neutral-600">Stop-loss</dt>
                    <dd className="font-medium text-brand-700">
                      {fmtPrice(posNum(pos, 'stop_loss', 'stop'))}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-xs text-neutral-600">Take-profit</dt>
                    <dd className="font-medium text-emerald-700">
                      {fmtPrice(posNum(pos, 'take_profit_1', 'tp1'))}
                      {' / '}
                      {fmtPrice(posNum(pos, 'take_profit_2', 'tp2'))}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-xs text-neutral-600">Dibuka</dt>
                    <dd className="font-medium">
                      {posText(pos, 'opened_wib', 'opened', 'opened_at') ?? '—'}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-xs text-neutral-600">TP terpasang</dt>
                    <dd className="font-medium">
                      {posText(pos, 'tp_placed') ?? '—'}
                    </dd>
                  </div>
                </dl>
        {(() => {
  const entry = posNum(pos, 'avg_entry', 'avg entry', 'entry price', 'entry');
  const stopLoss = posNum(pos, 'stop_loss', 'stop loss', 'stop');
  const tp1 = posNum(pos, 'take_profit_1', 'take profit 1', 'tp1');
  const tp2 = posNum(pos, 'take_profit_2', 'take profit 2', 'tp2');
          const qty = posNum(pos, 'qty', 'quantity');
          const live = num(snapshot?.pairs?.[symbol]?.last_price);
  if (entry == null || stopLoss == null || tp1 == null || tp2 == null) return null;
          return (
            <div className="mt-4">
              <PriceLadder entry={entry} stopLoss={stopLoss} takeProfit1={tp1} takeProfit2={tp2} live={live} qty={qty ?? null} />
            </div>
          );
        })()}
              </div>
            ))}
          </div>
        )}
        {data.positionsUpdatedWib ? (
          <p className="mt-3 text-xs text-neutral-500">
            Terakhir diperbarui {data.positionsUpdatedWib}
          </p>
        ) : null}
      </Section>
      </Slot>

      {/* Today's decisions */}
      <Slot id="decisions">
      <Section
        title="Keputusan Trading Hari Ini"
        desc="Strategi yang ditulis pagi ini — tiap setup disertai alasannya, supaya jelas kenapa robot mau beli (atau tidak)."
      >
        {!strategy ? (
          <p className="text-sm text-neutral-600">
            File strategi harian tidak ditemukan. Strategi baru ditulis tiap pagi jam 07:05.
          </p>
        ) : (
          <>
            <p className="text-sm text-neutral-700">
              Dibuat {strategy.generated_at_wib ?? '—'} · Berlaku sampai{' '}
              {strategy.valid_until_wib ?? '—'} · Regime {strategy.market_regime ?? '—'}
              {strategy.rationale_summary ? ` · ${strategy.rationale_summary}` : ''}
            </p>
            <div className="mt-4 space-y-4">
              {buySetups.map((s) => {
                const isAllowed = allowedSymbols.length === 0 || allowedSymbols.includes(s.symbol);
                const riskUsd =
                  s.entry_price && s.stop_loss && s.allocation_usdt && s.entry_price > 0
                    ? (s.allocation_usdt * (s.entry_price - s.stop_loss)) / s.entry_price
                    : null;
                return (
                  <div key={s.symbol} className="rounded-xl border border-neutral-200 p-4">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-base font-semibold">{shortSymbol(s.symbol)}</span>
                      <span
                        className={`rounded px-2 py-0.5 text-xs font-semibold ${
                          s.action === 'BUY_LIMIT'
                            ? 'bg-emerald-100 text-emerald-800'
                            : 'bg-neutral-100 text-neutral-800'
                        }`}
                      >
                        {s.action}
                      </span>
                      <span className="rounded bg-neutral-100 px-2 py-0.5 text-xs text-neutral-700">
                        {s.setup_type ?? 'setup'}
                      </span>
                      <span
                        className={`rounded px-2 py-0.5 text-xs font-semibold ${
                          isAllowed
                            ? 'bg-emerald-100 text-emerald-800'
                            : 'bg-red-100 text-red-800'
                        }`}
                      >
                        {isAllowed ? 'Diizinkan' : 'Di luar daftar yang diizinkan — tidak akan dieksekusi'}
                      </span>
                      <span className="ml-auto text-sm text-neutral-600">
                        Alokasi {fmtUsd(s.allocation_usdt ?? null, 0)}
                      </span>
                    </div>
                    <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-2 text-sm sm:grid-cols-4">
                      <div>
                        <dt className="text-xs text-neutral-600">Entry (zona)</dt>
                        <dd className="font-medium">
                          {fmtPrice(s.entry_zone_min)} – {fmtPrice(s.entry_zone_max)}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-xs text-neutral-600">Stop-loss</dt>
                        <dd className="font-medium text-brand-700">{fmtPrice(s.stop_loss)}</dd>
                      </div>
                      <div>
                        <dt className="text-xs text-neutral-600">Take-profit 1 / 2</dt>
                        <dd className="font-medium text-emerald-700">
                          {fmtPrice(s.take_profit_1)} / {fmtPrice(s.take_profit_2)}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-xs text-neutral-600">Risiko maks</dt>
                        <dd className="font-medium">{riskUsd !== null ? `~${fmtUsd(riskUsd)}` : '—'}</dd>
                      </div>
                    </dl>
                    <p className="mt-3 text-sm text-neutral-700">
                      <span className="font-medium text-neutral-900">Alasan: </span>
                      {s.rationale_summary ?? '—'}
                    </p>
                    <p className="mt-1 text-xs text-neutral-500">
                      Order kedaluwarsa {s.order_expiry_minutes ?? '—'} menit · Batal kalau harga
                      tembus {fmtPrice(s.cancel_if_price_breaks)} · Konfirmasi Haiku:{' '}
                      {s.require_haiku_confirmation ? 'ya' : 'tidak'}
                      {s.allow_bearish_entry ? ' · Entry counter-trend diizinkan' : ''}
                    </p>
                  </div>
                );
              })}
              {holdSetups.length > 0 ? (
                <div className="rounded-xl border border-neutral-200 p-4">
                  <div className="text-sm font-medium">Pantau saja (HOLD)</div>
                  <p className="mt-1 text-sm text-neutral-700">
                    {holdSetups.map((s) => shortSymbol(s.symbol)).join(', ')} — tidak ada entry
                    baru, hanya dipantau.
                  </p>
                </div>
              ) : null}
            </div>
          </>
        )}
      </Section>
      </Slot>

      {/* Scanner picks + universe prices */}
      <Slot id="scanner">
      <Section
        title="Yang Lagi Dipantau Scanner"
        desc="Aset dengan skor tertinggi dari pemindaian terakhir — belum tentu dibeli; harus lolos riset dan cek TradingView dulu."
      >
        {picks.length === 0 ? (
          <p className="text-sm text-neutral-600">Belum ada hasil pemindaian.</p>
        ) : (
          <div className="grid gap-3 md:grid-cols-2">
            {picks.map((p) => (
              <div key={p.symbol ?? 'unknown'} className="rounded-xl border border-neutral-200 p-4">
                <div className="flex items-center gap-2">
                  <span className="font-semibold">{shortSymbol(p.symbol ?? '—')}</span>
                  <span className="text-sm text-neutral-600">{p.setup_type ?? ''}</span>
                  <span className="ml-auto rounded bg-ink-950 px-2 py-0.5 text-xs font-semibold text-white">
                    Skor {p.score ?? '—'}
                  </span>
                </div>
                {Array.isArray(p.why) && p.why.length > 0 ? (
                  <ul className="mt-2 list-disc space-y-0.5 pl-5 text-sm text-neutral-700">
                    {p.why.map((w, i) => (
                      <li key={i}>{w}</li>
                    ))}
                  </ul>
                ) : null}
              </div>
            ))}
          </div>
        )}
        {universe.length > 0 ? (
          <div className="mt-4 overflow-x-auto">
            <table className="table min-w-[32rem]">
              <thead>
                <tr className="border-b text-left text-xs uppercase tracking-wide text-neutral-600">
                  <th className="py-2 pr-4">Universe hari ini</th>
                  <th className="py-2 pr-4">Harga terakhir</th>
                  <th className="py-2">24 jam</th>
                </tr>
              </thead>
              <tbody>
                {universe.map((sym) => {
                  const pair = snapshot?.pairs?.[sym];
                  return (
                    <tr key={sym} className="border-b border-neutral-100 last:border-0">
                      <td className="py-2 pr-4 font-medium">{shortSymbol(sym)}</td>
                      <td className="py-2 pr-4">{fmtPrice(pair?.last_price)}</td>
                      <td
                        className={
                          (pair?.change_pct ?? 0) < 0 ? 'text-brand-700' : 'text-emerald-700'
                        }
                      >
                        {fmtSignedPct(pair?.change_pct)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : null}
      </Section>
      </Slot>

      {/* Trade history */}
      <Slot id="trades">
      <Section
        title="Riwayat Trade Terakhir"
        desc="Hasil trade yang sudah ditutup — lengkap dengan alasan keluarnya."
      >
        {perf ? (
          <div className="mb-4 flex flex-wrap gap-x-6 gap-y-1 text-sm text-neutral-700">
            <span>
              7 hari terakhir: <strong className="text-ink-950">{perf.exits_7d ?? '—'} trade</strong>
            </span>
            <span>
              Win rate:{' '}
              <strong className="text-ink-950">
                {perf.win_rate_pct !== undefined ? `${perf.win_rate_pct}%` : '—'}
              </strong>
            </span>
            <span>
              Net P&amp;L:{' '}
              <strong
                className={
                  (perf.net_pnl_usdt_7d ?? 0) < 0 ? 'text-brand-700' : 'text-emerald-700'
                }
              >
                {perf.net_pnl_usdt_7d !== undefined
                  ? `${perf.net_pnl_usdt_7d < 0 ? '-' : '+'}${fmtUsd(Math.abs(perf.net_pnl_usdt_7d))}`
                  : '—'}
              </strong>
            </span>
          </div>
        ) : null}
        {recentTrades.length === 0 ? (
          <p className="text-sm text-neutral-600">Belum ada trade yang tercatat.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="table min-w-[32rem]">
              <thead>
                <tr className="border-b text-left text-xs uppercase tracking-wide text-neutral-600">
                  <th className="py-2 pr-3">Simbol</th>
                  <th className="py-2 pr-3">Masuk → Keluar</th>
                  <th className="py-2 pr-3">P&amp;L</th>
                  <th className="py-2 pr-3">Alasan keluar</th>
                  <th className="py-2">Ditutup</th>
                </tr>
              </thead>
              <tbody>
                {recentTrades.map((t, i) => (
                  <tr key={i} className="border-b border-neutral-100 last:border-0">
                    <td className="py-2 pr-3 font-medium">{shortSymbol(t.symbol ?? '—')}</td>
                    <td className="py-2 pr-3">
                      {fmtPrice(num(t.entry))} → {fmtPrice(num(t.exit))}
                    </td>
                    <td
                      className={`py-2 pr-3 font-medium ${
                        (t.pnl_usdt ?? 0) < 0 ? 'text-brand-700' : 'text-emerald-700'
                      }`}
                    >
                      {t.pnl_usdt !== undefined ? fmtUsd(t.pnl_usdt) : '—'} (
                      {fmtSignedPct(t.pnl_pct)})
                    </td>
                    <td className="py-2 pr-3 text-neutral-700">{t.reason ?? '—'}</td>
                    <td className="py-2 text-neutral-700">{t.closed_wib ?? '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Section>
      </Slot>

      {/* Robot logic */}
      <Slot id="logic">
      <Section
        title="Logika Robot"
        desc="Cara robot mengambil keputusan — singkat, supaya gampang dicek kapan saja."
      >
        <h3 className="text-sm font-semibold">Cara kerja</h3>
        <ol className="mt-2 list-decimal space-y-1 pl-5 text-sm text-neutral-700">
          <li>
            <strong className="text-neutral-900">Kumpul data.</strong> Market collector memindai
            ratusan pasar USDT di Tokocrypto dan memberi skor tiap aset (tren, momentum, volume,
            likuiditas).
          </li>
          <li>
            <strong className="text-neutral-900">Saring universe.</strong> Hanya aset yang lolos
            likuiditas, spread, dan skor yang masuk universe hari ini.
          </li>
          <li>
            <strong className="text-neutral-900">Strategi harian.</strong> Tiap pagi jam 07:05
            ditulis strategi baru: setup entry, stop-loss, take-profit, dan alokasi.
          </li>
          <li>
            <strong className="text-neutral-900">Eksekutor.</strong> Tiap 5 menit memeriksa harga
            dan menempatkan order; guard tiap 1 menit menjaga stop-loss.
          </li>
          <li>
            <strong className="text-neutral-900">Keluar.</strong> Posisi ditutup lewat take-profit,
            stop-loss, atau max-hold 10 jam.
          </li>
        </ol>

        <h3 className="mt-5 text-sm font-semibold">Aturan risiko (berlaku selalu)</h3>
        <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-3">
          <RiskItem
            label="Risiko maks per trade"
            value={`${riskText(limits, 'max_risk_per_trade_pct', '5')}% ekuitas`}
          />
          <RiskItem
            label="Batas rugi harian"
            value={`${riskText(limits, 'max_daily_drawdown_pct', '10')}%`}
          />
          <RiskItem
            label="Batas rugi mingguan"
            value={`${riskText(limits, 'max_weekly_drawdown_pct', '20')}%`}
          />
          <RiskItem
            label="Posisi bersamaan (maks)"
            value={riskText(limits, 'max_concurrent_positions', '2')}
          />
          <RiskItem
            label="Trade per hari (maks)"
            value={riskText(limits, 'max_trades_per_day', '10')}
          />
          <RiskItem
            label="Max-hold per posisi"
            value={`${riskText(limits, 'position_max_hold_hours', '10')} jam`}
          />
        </div>
        <ul className="mt-3 list-disc space-y-1 pl-5 text-sm text-neutral-700">
          <li>Alokasi standar 50 USDT per setup; setup high-conviction sampai 100 USDT.</li>
          <li>
            Akurasi entry: cek analisa komunitas TradingView dulu; entry hanya di dekat support
            terkonfirmasi; jangan kejar harga naik dan jangan beli di bawah resistance; stop-loss
            selalu di bawah support nyata.
          </li>
          <li>Di market BEARISH, robot jauh lebih selektif — lebih sedikit setup, hanya yang terkuat.</li>
        </ul>

        <h3 className="mt-5 text-sm font-semibold">Kenapa robot bisa halt?</h3>
        <p className="mt-1 text-sm text-neutral-700">
          Strategi harian hanya berlaku untuk simbol yang diizinkan hari itu. Kalau sebuah
          simbol keluar dari daftar yang diizinkan, eksekutor menolak seluruh strategi supaya
          tidak ada order yang salah tempat. Ini pengaman, bukan error. Strategi baru yang sudah
          disesuaikan dengan universe terbaru ditulis tiap pagi jam 07:05.
        </p>
      </Section>
      </Slot>

      <p className="text-xs text-neutral-500">
        Status: {statusLabel}
        {lastCycle ? ` · Siklus terakhir ${lastCycle}` : ''}
        {' · '}Data dibaca langsung (read-only) dari folder robot di PC ini.
      </p>
    </PrefsProvider>
  );
}
