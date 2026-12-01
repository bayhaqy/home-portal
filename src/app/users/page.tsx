import type { Metadata } from 'next';
import { cookies } from 'next/headers';
import { getSessionUserFromCookie } from '@/lib/auth';
import { listUsers } from '@/lib/db';
import { getT } from '@/lib/i18n/server';
import UsersClient from './UsersClient';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('users.title') };
}

export default async function UsersPage() {
  const t = await getT();
  const cookieStore = await cookies();
  const user = getSessionUserFromCookie(cookieStore.get('home_session')?.value ?? null);
  if (!user || user.role !== 'admin') {
    return <p className="text-sm text-brand-700">{t('users.denied')}</p>;
  }

  const users = listUsers().map((u) => ({
    id: u.id,
    username: u.username,
    role: u.role,
    email: u.email,
    mfa_enabled: u.mfa_enabled,
    disabled: u.disabled,
    created_at: u.created_at,
  }));

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      <div>
        <h1 className="page-title">{t('users.title')}</h1>
        <p className="page-sub">{t('users.sub')}</p>
      </div>
      <UsersClient initialUsers={users} currentUserId={user.id} />
    </div>
  );
}
