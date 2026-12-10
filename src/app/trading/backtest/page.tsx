import { cookies } from 'next/headers';
import { getSessionUserFromCookie } from '@/lib/auth';
import { getUsdIdr } from '@/lib/trading-insights';
import BacktestPanel from '../BacktestPanel';

export const dynamic = 'force-dynamic';

/** Backtest tab: Example-strategy backtest (run + Pine Script copy). */
export default async function BacktestPage() {
  const cookieStore = await cookies();
  const user = getSessionUserFromCookie(cookieStore.get('home_session')?.value ?? null);
  if (!user) return null;

  const usdIdr = await getUsdIdr();
  return <BacktestPanel usdIdrRate={usdIdr?.rate ?? 0} />;
}
