import { cookies } from 'next/headers';
import { getSessionUserFromCookie } from '@/lib/auth';
import LogikaClient from '../LogikaClient';

export const dynamic = 'force-dynamic';

/** Configuration tab: bot config viewer + daily plan. */
export default async function LogikaPage() {
  const cookieStore = await cookies();
  const user = getSessionUserFromCookie(cookieStore.get('home_session')?.value ?? null);
  if (!user) return null;

  return <LogikaClient />;
}
