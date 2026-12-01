import type { Metadata } from 'next';
import { cookies } from 'next/headers';
import { getSessionUserFromCookie } from '@/lib/auth';
import { canAccess } from '@/lib/rbac';
import TerminalClient from './TerminalClient';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Terminal' };

export default async function TerminalPage() {
  const cookieStore = await cookies();
  const user = getSessionUserFromCookie(cookieStore.get('home_session')?.value ?? null);
  if (!user || !canAccess(user.role, 'terminal')) {
    return (
      <div className="card">
        <h1 className="card-title">Akses ditolak</h1>
        <p className="card-sub">Akun Anda tidak memiliki izin terminal.</p>
      </div>
    );
  }
  // Elevated tabs: admin role (terminal_admin) with MFA enabled. The WebSocket
  // server enforces the same rule; this only drives the menu state.
  const canElevate = canAccess(user.role, 'terminal_admin') && user.mfa_enabled === 1;
  return <TerminalClient canElevate={canElevate} />;
}
