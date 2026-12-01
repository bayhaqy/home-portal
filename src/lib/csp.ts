// Edge-safe (no node imports): used by middleware (per-request nonce) and next.config.ts (API fallback).
// script-src has NO 'unsafe-inline': pages get 'nonce-<random per request>' which Next applies to its own
// bootstrap/hydration scripts; 'self' covers the hashed /_next chunks, AudioWorklet and the push service worker.
// (No 'strict-dynamic': worklets/workers are loaded via 'self'.) 'wasm-unsafe-eval' = RNNoise WebAssembly only.
import { captchaEnabled } from './captcha';

const TURNSTILE = 'https://challenges.cloudflare.com';

function wsOrigins(): string {
  const port = Number(process.env.HOME_PORT) || 3101;
  const out = [`ws://127.0.0.1:${port}`, `ws://localhost:${port}`];
  for (const o of String(process.env.HOME_PUBLIC_ORIGIN ?? '').split(',')) {
    const m = /^https?:\/\/([a-z0-9.-]+(?::\d+)?)$/i.exec(o.trim().replace(/\/+$/, ''));
    if (m) out.unshift(`${/^https:/i.test(o.trim()) ? 'wss' : 'ws'}://${m[1]!.toLowerCase()}`);
  }
  return out.join(' ');
}

/** nonce -> strict nonce policy; legacy -> 'unsafe-inline' (default for pages, see HOME_CSP_NONCE); neither -> strict without inline (API). */
export function buildCsp(nonce?: string, legacy = false): string {
  const cf = captchaEnabled() ? ` ${TURNSTILE}` : '';
  const script = nonce ? `script-src 'self' 'nonce-${nonce}' 'wasm-unsafe-eval'` : legacy ? "script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'" : "script-src 'self' 'wasm-unsafe-eval'";
  return [
    "default-src 'self'",
    script + cf,
    "style-src 'self' 'unsafe-inline'", // React inline style attributes; styles cannot execute script
    "img-src 'self' data: blob:",
    "media-src 'self' blob: data:", // remote media is proxied same-origin by /api/hermes/proxy
    `frame-src 'self'${cf}`, // inline PDF viewer (same-origin proxy / media route only)
    "font-src 'self' data:",
    `connect-src 'self' ${wsOrigins()}${cf}`,
    "worker-src 'self' blob:",
    "manifest-src 'self'",
    "object-src 'none'",
    "frame-ancestors 'none'",
    "base-uri 'self'",
    "form-action 'self'",
  ].join('; ');
}

export function newNonce(): string {
  return btoa(crypto.randomUUID());
}
