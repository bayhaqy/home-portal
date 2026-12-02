import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { cookies } from 'next/headers';
import { getSessionUserFromCookie } from '@/lib/auth';
import { getLocale } from '@/lib/i18n/server';
import { makeT } from '@/lib/i18n/core';
import PowerClient from './PowerClient';

export const dynamic = 'force-dynamic';
export async function generateMetadata(): Promise<Metadata> {
  return { title: makeT(await getLocale())('power.title') };
}

export default async function PowerPage() {
  const cookieStore = await cookies();
  const user = getSessionUserFromCookie(cookieStore.get('home_session')?.value ?? null);
  if (!user) redirect('/login');
  return <PowerClient isAdmin={user.role === 'admin'} />;
}
