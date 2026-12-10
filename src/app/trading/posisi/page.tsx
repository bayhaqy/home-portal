import { cookies } from 'next/headers';
import { getLocale } from '@/lib/i18n/server';
import { makeT } from '@/lib/i18n/core';
import { getSessionUserFromCookie } from '@/lib/auth';
import { loadTradingData, num, type StrategySetup } from '@/lib/trading';
import { getUsdIdr } from '@/lib/trading-insights';
import { Kpi, fmtIdr, fmtSignedPct, fmtUsd, riskText } from '../_components/shared';
import PosisiClient from '../PosisiClient';

export const dynamic = 'force-dynamic';

/** Posisi tab: KPI strip + Saldo Exchange + single selection-driven chart area. */
export default async function PosisiPage() {
  const locale = await getLocale();
  const t = makeT(locale);
  const cookieStore = await cookies();
  const user = getSessionUserFromCookie(cookieStore.get('home_session')?.value ?? null);
  if (!user) return null;

  const data = await loadTradingData();
  const usdIdr = await getUsdIdr();
  const idrRate = usdIdr?.rate ?? null;
  const { heartbeat, strategy, snapshot, baseline } = data;

  const equity = num(heartbeat?.equity_usdt) ?? num(snapshot?.account?.usdt_free) ?? null;
  const baselineEquity = num(baseline?.equity_usdt);
  const dayPnlPct =
    equity !== null && baselineEquity !== null && baselineEquity > 0
      ? ((equity - baselineEquity) / baselineEquity) * 100
      : null;

  const positionEntries = Object.entries(data.positions);
  const limits = snapshot?.risk_limits;
  const setups: StrategySetup[] = Array.isArray(strategy?.setups) ? strategy.setups : [];

  return (
    <>
      {/* KPI scope captions: equity = all balances, stop-risk = bot positions only */}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Kpi
          label={t('trading.kpi.equity')}
          value={fmtUsd(equity)}
          sub={
            baselineEquity !== null
              ? `${fmtIdr(equity, idrRate)} · ${t('trading.kpi.baseline', { value: fmtUsd(baselineEquity) })} · ${t('trading.kpi.all_balances')}`
              : `${fmtIdr(equity, idrRate)} · ${t('trading.kpi.no_baseline')} · ${t('trading.kpi.all_balances')}`
          }
        />
        <Kpi
          label={t('trading.kpi.pnl_today')}
          value={fmtSignedPct(dayPnlPct)}
          sub={`${t('trading.kpi.vs_baseline')} · ${t('trading.kpi.bot_positions')}`}
          tone={dayPnlPct !== null ? (dayPnlPct < 0 ? 'red' : 'green') : 'slate'}
        />
        <Kpi
          label={t('trading.kpi.regime')}
          value={strategy?.market_regime ?? '—'}
          sub={t('trading.kpi.regime_sub', { stock: strategy?.stock_regime ?? '—', gold: strategy?.gold_regime ?? '—' })}
          tone={strategy?.market_regime === 'BEARISH' ? 'red' : 'slate'}
        />
        <Kpi
          label={t('trading.kpi.open_positions')}
          value={`${positionEntries.length} / ${riskText(t, limits, 'max_concurrent_positions', '—')}`}
          sub={
            data.tradesByDay
              ? `${t('trading.kpi.trades_today', { n: Object.values(data.tradesByDay).reduce((a, b) => a + b, 0) })} · ${t('trading.kpi.bot_positions')}`
              : t('trading.kpi.bot_positions')
          }
        />
      </div>

      {/* Saldo Exchange + the single, selection-driven chart area */}
      <PosisiClient />
    </>
  );
}
