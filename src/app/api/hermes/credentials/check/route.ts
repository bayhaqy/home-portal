import { NextRequest, NextResponse } from 'next/server';
import { reqT } from '@/lib/i18n/core';
import { hermesGuard } from '@/lib/hermes';
import { vaultList } from '@/lib/hermes-vault';
import { getStatus, isUnlocked, listItems } from '@/lib/bitwarden';
import { loginOrigins, sharedIds } from '@/lib/vault-hermes';
import { hintMatches, hostOf, intentFromSite, sameSite } from '@/app/hermes/login-intent';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const BW_TIMEOUT_MS = 6000;

type BwState = 'unlocked' | 'locked' | 'unauthenticated' | 'unavailable' | 'timeout';

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T | 'timeout'> {
  let t: ReturnType<typeof setTimeout> | undefined;
  const timer = new Promise<'timeout'>((r) => {
    t = setTimeout(() => r('timeout'), ms);
  });
  return Promise.race([p, timer]).finally(() => clearTimeout(t));
}

/**
 * GET /api/hermes/credentials/check?site=<origin|domain|brand|word>
 * Is there a saved login for this site? Checks Hermes' own vault (item origins)
 * and Bitwarden (login URIs + item names, only when unlocked by the portal).
 * Returns booleans/metadata only — never usernames, labels or secret values.
 */
export async function GET(req: NextRequest) {
  const tr = reqT(req);
  const g = hermesGuard(req);
  if (g.res) return g.res;
  const raw = (req.nextUrl.searchParams.get('site') ?? '').slice(0, 300);
  const site = intentFromSite(raw);
  if (!site) return NextResponse.json({ error: tr('hermes.api.bad_param') }, { status: 400 });
  const host = hostOf(site.origin);
  const matches = (h: string, label: string) => (host ? sameSite(h, host) : hintMatches(site.hint, h, label));

  // Hermes vault (the one browser_vault fills from)
  const hermes: { status: 'ok' | 'error'; match: boolean } = { status: 'ok', match: false };
  try {
    const r = await vaultList();
    if ('error' in r) hermes.status = 'error';
    else hermes.match = r.items.some((it) => it.kind === 'login' && matches(hostOf(it.origin), it.label));
  } catch {
    hermes.status = 'error';
  }

  // Bitwarden (portal-side). Never unlocks, never extends the idle timer beyond a list.
  const bitwarden: { status: BwState; match: boolean | null; shared: boolean | null } = { status: 'unavailable', match: null, shared: null };
  try {
    const st = await withTimeout(getStatus(), BW_TIMEOUT_MS);
    if (st === 'timeout') bitwarden.status = 'timeout';
    else if (st.status === 'unlocked' && isUnlocked()) {
      bitwarden.status = 'unlocked';
      const l = await withTimeout(listItems(), BW_TIMEOUT_MS);
      if (l === 'timeout') bitwarden.status = 'timeout';
      else {
        const hits = l.items.filter((it) => it.type === 1 && (loginOrigins(it).some((o) => matches(hostOf(o), '')) || (!host && hintMatches(site.hint, '', it.name ?? ''))));
        bitwarden.match = hits.length > 0;
        if (hits.length) {
          const shared = sharedIds();
          bitwarden.shared = hits.some((h) => shared.has(h.id));
        }
      }
    } else bitwarden.status = st.status === 'unlocked' ? 'locked' : st.status;
  } catch {
    bitwarden.status = 'unavailable';
  }

  return NextResponse.json({
    site: { origin: site.origin, hint: site.hint },
    hermes,
    bitwarden,
    // browser_vault can only fill from Hermes' vault (or a Bitwarden item shared into it)
    found: hermes.match || bitwarden.shared === true,
  });
}
