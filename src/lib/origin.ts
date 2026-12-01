// Edge-safe (no node imports): used by middleware and the CSRF audit route.
// Public origin(s) come from HOME_PUBLIC_ORIGIN (comma-separated, e.g. https://home.example.com); loopback is always allowed.
function buildAllowed(): Set<string> {
  const port = Number(process.env.HOME_PORT) || 3101;
  const out = new Set<string>([`http://127.0.0.1:${port}`, `http://localhost:${port}`]);
  for (const o of String(process.env.HOME_PUBLIC_ORIGIN ?? '').split(',')) {
    const v = o.trim().replace(/\/+$/, '').toLowerCase();
    if (/^https?:\/\/[a-z0-9.-]+(:\d+)?$/.test(v)) out.add(v);
  }
  return out;
}
export const ALLOWED_ORIGINS = buildAllowed();

export const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

type H = { get(name: string): string | null };

/**
 * Same-site check for a state-changing request: Origin must be allowed, or
 * (when there is no Origin) the Referer's origin must be. Neither header ->
 * rejected. Sec-Fetch-Site: cross-site is always rejected.
 */
export function isOriginAllowed(headers: H): boolean {
  if (headers.get('sec-fetch-site') === 'cross-site') return false;
  const origin = headers.get('origin');
  if (origin) return ALLOWED_ORIGINS.has(origin.trim().toLowerCase());
  const referer = headers.get('referer');
  if (referer) {
    try {
      return ALLOWED_ORIGINS.has(new URL(referer).origin.toLowerCase());
    } catch {
      return false;
    }
  }
  return false;
}
