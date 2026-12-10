import { cookies } from 'next/headers';
import { getSessionUserFromCookie } from '@/lib/auth';
import EquityClient from '../EquityClient';

export const dynamic = 'force-dynamic';

/** Equity tab (Stage 5): FX-aware equity series + drawdown + period stats. */
export default async function EquityPage() {
  const cookieStore = await cookies();
  const user = getSessionUserFromCookie(cookieStore.get('home_session')?.value ?? null);
  if (!user) return null;

  return <EquityClient />;
}

