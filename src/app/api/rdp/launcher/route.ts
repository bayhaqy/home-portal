import { NextRequest, NextResponse } from 'next/server';
import { reqT } from '@/lib/i18n/core';

// Public RDP through the Cloudflare Tunnel (rdp.example.com) was disabled on
// 2026-11-28 for security, so the cloudflared + mstsc launcher no longer works.
// Remote access from outside home is the in-browser Remote Desktop instead.
export async function GET(req: NextRequest) {
  return NextResponse.json(
    {
      error: reqT(req)('api.rdp_disabled'),
    },
    { status: 410 },
  );
}
