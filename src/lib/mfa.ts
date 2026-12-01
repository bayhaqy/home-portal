import { brandName } from './brand';
import { generateSecret, generateURI, verifySync } from 'otplib';

export function generateMfaSecret(): string {
  return generateSecret();
}

export function buildOtpauthUrl(secret: string, username: string): string {
  return generateURI({
    issuer: brandName(),
    label: username,
    secret,
  });
}

// Replay protection: a TOTP code that was accepted once is rejected for the
// rest of its validity window. Kept on globalThis so every route bundle shares it.
const g = globalThis as unknown as { __mfaUsed?: Map<string, number> };
const used = (g.__mfaUsed ??= new Map<string, number>());
const REPLAY_TTL_MS = 120_000;

export function verifyMfaToken(secret: string, token: string, replayScope?: string): boolean {
  const code = token.replace(/\s+/g, '');
  if (!/^\d{6}$/.test(code)) return false;
  try {
    const result = verifySync({ secret, token: code, epochTolerance: 1 });
    if (!result.valid) return false;
    if (replayScope) {
      const now = Date.now();
      for (const [k, t] of used) if (now - t > REPLAY_TTL_MS) used.delete(k);
      const key = `${replayScope}:${code}`;
      if (used.has(key)) return false;
      used.set(key, now);
    }
    return true;
  } catch {
    return false;
  }
}
