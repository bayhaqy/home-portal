import type { Metadata } from 'next';
import { cookies } from 'next/headers';
import { getSessionUserFromCookie } from '@/lib/auth';
import { canAccess } from '@/lib/rbac';
import { getT } from '@/lib/i18n/server';
import VaultClient from './VaultClient';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Vault' };

export default async function VaultPage() {
  const t = await getT();
  const cookieStore = await cookies();
  const user = getSessionUserFromCookie(cookieStore.get('home_session')?.value ?? null);
  if (!user || user.role !== 'admin' || !canAccess(user.role, 'vault')) {
    return <p className="text-sm text-brand-700">{t('vault.denied')}</p>;
  }
  const mfaEnabled = Number(user.mfa_enabled) === 1;
  return (
    <div className="mx-auto max-w-6xl space-y-4">
      <div>
        <h1 className="page-title">Vault</h1>
        <p className="page-sub">{t('vault.page_sub')}</p>
      </div>
      {mfaEnabled ? (
        <VaultClient />
      ) : (
        <div className="card">
          <h2 className="card-title">{t('vault.mfa_title')}</h2>
          <p className="card-sub">
            {t('vault.mfa_body')}{' '}
            <a href="/settings" className="font-semibold text-brand-700 underline">
              {t('vault.mfa_settings')}
            </a>
            .
          </p>
        </div>
      )}
    </div>
  );
}
