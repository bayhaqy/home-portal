import { NextResponse } from 'next/server';
import { captchaSiteKey } from '@/lib/captcha';

export const dynamic = 'force-dynamic';

// Public (login page): only ever returns the Turnstile SITE key, never the secret.
export function GET() {
  return NextResponse.json({ siteKey: captchaSiteKey() }, { headers: { 'Cache-Control': 'no-store' } });
}
