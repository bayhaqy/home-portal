import type { Metadata } from 'next';
import { cookies } from 'next/headers';
import { getSessionUserFromCookie } from '@/lib/auth';
import { canAccess } from '@/lib/rbac';
import { getT } from '@/lib/i18n/server';
import TerminalClient from './TerminalClient';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Terminal' };

export default async function TerminalPage() {
  const t = await getT();
  const cookieStore = await cookies();
  const user = getSessionUserFromCookie(cookieStore.get('home_session')?.value ?? null);
  if (!user || !canAccess(user.role, 'terminal')) {
    return (
      <div className="card">
        <h1 className="card-title">{t('terminal.denied_title')}</h1>
        <p className="card-sub">{t('terminal.denied_body')}</p>
      </div>
    );
  }
  // Elevated tabs: admin role (terminal_admin) with MFA enabled. The WebSocket
  // server enforces the same rule; this only drives the menu state.
  const canElevate = canAccess(user.role, 'terminal_admin') && user.mfa_enabled === 1;
  return <TerminalClient canElevate={canElevate} />;
}
