import { NextRequest, NextResponse } from 'next/server';
import { discoverApps } from '@/lib/apps';
import { guard } from '@/lib/security';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  const g = guard(req, { adminOnly: true });
  if (g.res) return g.res;
  return NextResponse.json({ discovered: discoverApps() });
}
