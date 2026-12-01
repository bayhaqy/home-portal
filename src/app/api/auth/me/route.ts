import { NextRequest, NextResponse } from 'next/server';
import { guard } from '@/lib/security';

export async function GET(req: NextRequest) {
  const g = guard(req, { allowMfaPending: true });
  if (g.res) return g.res;
  return NextResponse.json({
    username: g.user.username,
    role: g.user.role,
    mfa_enabled: g.user.mfa_enabled,
    mfaEnrollmentRequired: Number(g.user.mfa_enabled) !== 1,
  });
}
