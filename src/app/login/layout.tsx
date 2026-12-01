import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { getSessionUserFromCookie, SESSION_COOKIE } from '@/lib/auth';

export const dynamic = 'force-dynamic';

// Server-side guard: an already-authenticated visitor never sees the login form.
// Decided by full session validation (DB, idle/absolute/trusted expiry, MFA),
// never by cookie presence, so a stale cookie still shows the form (no loops).
// The login page does not use a ?next= param (layouts cannot read searchParams),
// so the redirect target is always '/'.
export default async function LoginLayout({ children }: { children: React.ReactNode }) {
  const cookieStore = await cookies();
  const user = getSessionUserFromCookie(cookieStore.get(SESSION_COOKIE)?.value ?? null);
  if (user) redirect('/');
  return <>{children}</>;
}
