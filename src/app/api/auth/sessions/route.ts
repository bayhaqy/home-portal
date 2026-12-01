import { NextRequest, NextResponse } from 'next/server';
import { listSessionsForUser } from '@/lib/db';
import { sessionPublicId } from '@/lib/auth';
import { describeUserAgent, isMobileUserAgent } from '@/lib/ua';
import { guard } from '@/lib/security';
import { reqT } from '@/lib/i18n/core';

export async function GET(req: NextRequest) {
  const g = guard(req);
  if (g.res) return g.res;
  const t = reqT(req);
  const now = Date.now();
  const sessions = listSessionsForUser(g.user.id)
    .filter((s) => new Date(s.expires_at).getTime() > now)
    .map((s) => ({
      id: sessionPublicId(s.token),
      device: describeUserAgent(s.user_agent, t('ua.unknown')),
      mobile: isMobileUserAgent(s.user_agent),
      ip: s.ip,
      createdAt: s.created_at,
      lastSeen: s.last_seen ?? s.created_at,
      current: s.token === g.user.sessionToken,
      trusted: Number(s.trusted) === 1,
    }));
  return NextResponse.json({ sessions });
}
