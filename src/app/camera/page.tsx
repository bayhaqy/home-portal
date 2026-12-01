import { cookies } from 'next/headers';
import { getSessionUserFromCookie } from '@/lib/auth';
import { canAccess } from '@/lib/rbac';
import { notFound } from 'next/navigation';
import { featureOn } from '@/lib/features';
import CameraClient from './CameraClient';

export const dynamic = 'force-dynamic';

export const metadata = {
  title: 'Kamera',
};

export default async function CameraPage() {
  if (!featureOn('camera')) notFound();
  const cookieStore = await cookies();
  const user = getSessionUserFromCookie(cookieStore.get('home_session')?.value ?? null);
  if (!user || user.role !== 'admin' || !canAccess(user.role, 'camera')) {
    return (
      <div className="card">
        <h1 className="page-title">Kamera</h1>
        <p className="page-sub">Akses ditolak — fitur ini hanya untuk admin.</p>
      </div>
    );
  }
  return <CameraClient />;
}
