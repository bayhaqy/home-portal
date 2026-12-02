import { cookies } from 'next/headers';
import { getSessionUserFromCookie } from '@/lib/auth';
import { canAccess } from '@/lib/rbac';
import type { Metadata } from 'next';
import { getT } from '@/lib/i18n/server';
import { notFound } from 'next/navigation';
import { featureOn } from '@/lib/features';
import CameraClient from './CameraClient';

export const dynamic = 'force-dynamic';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: t('camera.title') };
}

export default async function CameraPage() {
  if (!featureOn('camera')) notFound();
  const t = await getT();
  const cookieStore = await cookies();
  const user = getSessionUserFromCookie(cookieStore.get('home_session')?.value ?? null);
  if (!user || user.role !== 'admin' || !canAccess(user.role, 'camera')) {
    return (
      <div className="card">
        <h1 className="page-title">{t('camera.title')}</h1>
        <p className="page-sub">{t('camera.denied_admin')}</p>
      </div>
    );
  }
  return <CameraClient />;
}
