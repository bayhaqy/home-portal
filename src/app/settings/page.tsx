import { redirect } from 'next/navigation';
import { cookies } from 'next/headers';
import { getSessionUserFromCookie, isMfaPending } from '@/lib/auth';
import { getT } from '@/lib/i18n/server';
import SettingsClient from './SettingsClient';

export const dynamic = 'force-dynamic';

export default async function SettingsPage() {
  const t = await getT();
  const cookieStore = await cookies();
  // The only page reachable while MFA enrollment is pending.
  const user = getSessionUserFromCookie(cookieStore.get('home_session')?.value ?? null, {
    allowMfaPending: true,
  });
  if (!user) redirect('/login');
  const pending = isMfaPending(user);

  return (
    <div className={pending ? 'mx-auto max-w-3xl space-y-5 px-4 py-8' : 'mx-auto max-w-3xl space-y-5'}>
      <div>
        <h1 className="page-title">{pending ? t('settings.title_mfa') : t('settings.title')}</h1>
        <p className="page-sub">
          {t('settings.account')} <span className="font-semibold text-ink-950">{user.username}</span> · {t('settings.role')} {user.role}
        </p>
      </div>
      <SettingsClient username={user.username} mfaEnabled={!pending} enrollmentRequired={pending} />
    </div>
  );
}
