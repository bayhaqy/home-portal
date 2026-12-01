import type { Metadata } from 'next';
import { cookies } from 'next/headers';
import { getSessionUserFromCookie } from '@/lib/auth';
import { canAccess } from '@/lib/rbac';
import { notFound } from 'next/navigation';
import { featureOn } from '@/lib/features';
import HermesClient from './HermesClient';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Hermes' };

export default async function HermesPage() {
  if (!featureOn('hermes')) notFound();
  const cookieStore = await cookies();
  const user = getSessionUserFromCookie(cookieStore.get('home_session')?.value ?? null);
  if (!user || user.role !== 'admin' || !canAccess(user.role, 'hermes')) {
    return <p className="text-sm text-brand-700">Akses ditolak.</p>;
  }
  return <HermesClient username={user.username} mfaEnabled={Number(user.mfa_enabled) === 1} />;
}
