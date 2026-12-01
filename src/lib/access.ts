import crypto from 'node:crypto';

/**
 * Cloudflare Access login for the home portal.
 *
 * When a Cloudflare Access application protects home.example.com,
 * Cloudflare forwards a Cf-Access-Jwt-Assertion header with every request.
 * This module verifies that JWT (RS256, Cloudflare's JWKS) and returns the
 * authenticated user's email, which is mapped to a home-app user by email.
 *
 * Setup (after the Access application is created in the Cloudflare dashboard):
 *   CLOUDFLARE_ACCESS_TEAM_DOMAIN = <team>.cloudflareaccess.com
 *   CLOUDFLARE_ACCESS_AUD         = the application's AUD tag (UUID)
 * Until both are set, this feature is inert and password login is unchanged.
 */

const TEAM_DOMAIN = process.env.CLOUDFLARE_ACCESS_TEAM_DOMAIN ?? '';
const AUD = process.env.CLOUDFLARE_ACCESS_AUD ?? '';

interface Jwk {
  kty: string;
  kid: string;
  n?: string;
  e?: string;
}

let jwksCache: { keys: Jwk[]; fetchedAt: number } | null = null;

function b64urlDecode(input: string): Buffer {
  return Buffer.from(input.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
}

export async function verifyAccessJwt(assertion: string): Promise<{ email: string } | null> {
  if (!TEAM_DOMAIN || !AUD) return null;
  const parts = assertion.split('.');
  if (parts.length !== 3) return null;

  let header: { kid?: string; alg?: string };
  let payload: { aud?: string | string[]; exp?: number; iss?: string; email?: string };
  try {
    header = JSON.parse(b64urlDecode(parts[0]).toString('utf8')) as typeof header;
    payload = JSON.parse(b64urlDecode(parts[1]).toString('utf8')) as typeof payload;
  } catch {
    return null;
  }

  if (header.alg !== 'RS256' || !header.kid) return null;
  const auds = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
  if (!auds.includes(AUD)) return null;
  if (typeof payload.exp !== 'number' || payload.exp * 1000 < Date.now()) return null;
  if (payload.iss !== `https://${TEAM_DOMAIN}`) return null;
  if (!payload.email || typeof payload.email !== 'string') return null;

  const now = Date.now();
  if (!jwksCache || now - jwksCache.fetchedAt > 600_000) {
    try {
      const res = await fetch(`https://${TEAM_DOMAIN}/cdn-cgi/access/certs`, {
        cache: 'no-store',
      });
      if (!res.ok) return null;
      const jwks = (await res.json()) as { keys?: Jwk[] };
      if (!Array.isArray(jwks.keys)) return null;
      jwksCache = { keys: jwks.keys, fetchedAt: now };
    } catch {
      return null;
    }
  }

  const jwk = jwksCache.keys.find(
    (k) => k.kid === header.kid && k.kty === 'RSA' && k.n && k.e,
  );
  if (!jwk) return null;

  let key: crypto.KeyObject;
  try {
    key = crypto.createPublicKey({ key: jwk as unknown as crypto.JsonWebKey, format: 'jwk' });
  } catch {
    return null;
  }
  const verifier = crypto.createVerify('RSA-SHA256');
  verifier.update(`${parts[0]}.${parts[1]}`);
  let ok = false;
  try {
    ok = verifier.verify(key, b64urlDecode(parts[2]));
  } catch {
    return null;
  }
  return ok ? { email: payload.email } : null;
}
