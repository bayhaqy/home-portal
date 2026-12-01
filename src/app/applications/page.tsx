import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { cookies } from 'next/headers';
import { getSessionUserFromCookie } from '@/lib/auth';
import { listApps, discoverApps } from '@/lib/apps';
import { getT } from '@/lib/i18n/server';
import ApplicationsClient from './ApplicationsClient';

export const dynamic = 'force-dynamic';
export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('apps.title') };
}

export default async function ApplicationsPage() {
  const t = await getT();
  const cookieStore = await cookies();
  const user = getSessionUserFromCookie(cookieStore.get('home_session')?.value ?? null);
  if (!user) redirect('/login');

  const isAdmin = user.role === 'admin';
  const apps = listApps();
  const discovered = isAdmin ? discoverApps() : [];

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      <div>
        <h1 className="page-title">{t('apps.title')}</h1>
        <p className="page-sub">{t('apps.sub')}</p>
      </div>
      <ApplicationsClient initialApps={apps} initialDiscovered={discovered} isAdmin={isAdmin} />
    </div>
  );
}
