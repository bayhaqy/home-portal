// Edge-safe (no node imports). Branding is driven by env so one build serves any deployment.
//   HOME_BRAND_NAME    display name (default "Home Portal")
//   HOME_PUBLIC_ORIGIN first origin's host is shown under the name (default: localhost:<HOME_PORT>)

export function brandName(): string {
  const v = String(process.env.HOME_BRAND_NAME ?? '').trim().slice(0, 40);
  return v || 'Home Portal';
}

export function publicHost(): string {
  const first = String(process.env.HOME_PUBLIC_ORIGIN ?? '').split(',')[0].trim();
  try {
    if (first) return new URL(first).host;
  } catch {
    /* fall through */
  }
  return `localhost:${Number(process.env.HOME_PORT) || 3101}`;
}
