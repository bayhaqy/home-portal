import { cookies } from 'next/headers';
import { getSessionUserFromCookie } from '@/lib/auth';
import { canAccess } from '@/lib/rbac';
import { getT } from '@/lib/i18n/server';
import DesktopViewer from './DesktopViewer';

export const dynamic = 'force-dynamic';

export const metadata = {
  title: 'Remote Desktop',
};

export default async function RemoteDesktopPage() {
  const t = await getT();
  const cookieStore = await cookies();
  const user = getSessionUserFromCookie(cookieStore.get('home_session')?.value ?? null);
  if (!user || !canAccess(user.role, 'rdp')) {
    return (
      <div className="card">
        <h1 className="page-title">Remote Desktop</h1>
        <p className="page-sub">{t('remote.denied')}</p>
      </div>
    );
  }

  return (
    <div className="-m-4 sm:-m-6">
      <DesktopViewer username={user.username} />
    </div>
  );
}
