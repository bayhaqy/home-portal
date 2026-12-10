import { cookies } from 'next/headers';
import { getLocale } from '@/lib/i18n/server';
import { makeT } from '@/lib/i18n/core';
import { getSessionUserFromCookie } from '@/lib/auth';
import RiwayatIsland from '../RiwayatIsland';
import { Section } from '../_components/shared';

export const dynamic = 'force-dynamic';

/**
 * Riwayat tab: Stage 1 RiwayatIsland full page. The single win-rate number is
 * the DB summary bar rendered by the island — no separate header stat, so the
 * two can never disagree.
 */
export default async function RiwayatPage() {
  const locale = await getLocale();
  const t = makeT(locale);
  const cookieStore = await cookies();
  const user = getSessionUserFromCookie(cookieStore.get('home_session')?.value ?? null);
  if (!user) return null;

  return (
    <Section title={t('trading.hist.title')} desc={t('trading.hist.desc')}>
      <RiwayatIsland />
    </Section>
  );
}
