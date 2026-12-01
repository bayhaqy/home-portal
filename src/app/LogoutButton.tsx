'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Icon } from './components/Icons';
import { useT } from '@/lib/i18n/client';

export default function LogoutButton() {
  const router = useRouter();
  const t = useT();
  const [busy, setBusy] = useState(false);

  async function onLogout() {
    setBusy(true);
    try {
      await fetch('/api/auth/logout', { method: 'POST' });
    } finally {
      router.push('/login');
      router.refresh();
    }
  }

  return (
    <button
      type="button"
      onClick={onLogout}
      disabled={busy}
      aria-label={t('shell.logout')}
      className="btn-outline btn-sm !min-h-11 sm:!min-h-9"
    >
      <Icon name="logout" className="h-4 w-4" />
      <span className="hidden sm:inline">{busy ? t('shell.logout_busy') : t('shell.logout')}</span>
    </button>
  );
}
