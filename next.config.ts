import type { NextConfig } from 'next';

import { buildCsp } from './src/lib/csp';

// Pages get a per-request nonce CSP from src/middleware.ts (no 'unsafe-inline' in script-src).
// This static one only covers API/other responses the middleware does not stamp.
const csp = buildCsp();
const nonceMode = process.env.HOME_CSP_NONCE === '1'; // opt-in strict CSP (middleware adds the nonce)
const pageCsp = buildCsp(undefined, true);

const securityHeaders = [
  { key: 'X-Frame-Options', value: 'DENY' },
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  {
    key: 'Permissions-Policy',
    value:
      'camera=(self), microphone=(self), geolocation=(), clipboard-read=(self), clipboard-write=(self), screen-wake-lock=(self), fullscreen=(self)',
  },
  { key: 'Strict-Transport-Security', value: 'max-age=31536000; includeSubDomains' },
  { key: 'Cross-Origin-Opener-Policy', value: 'same-origin' },
];

const nextConfig: NextConfig = {
  // Next's built-in type checker is memory hungry and low-RAM hosts can run out of memory
  // during `next build`. Types are verified separately with `npm run typecheck`.
  typescript: { ignoreBuildErrors: true },
  poweredByHeader: false,
  productionBrowserSourceMaps: false,
  async headers() {
    return [
      { source: '/:path*', headers: nonceMode ? securityHeaders : [{ key: 'Content-Security-Policy', value: pageCsp }, ...securityHeaders] },
      { source: '/api/:path*', headers: [{ key: 'Content-Security-Policy', value: csp }] },
      // Same-origin embedding (PDF viewer iframe) for the media routes only; they set their own strict CSP.
      {
        source: '/api/hermes/:kind(proxy|media)',
        headers: [
          { key: 'X-Frame-Options', value: 'SAMEORIGIN' },
          { key: 'Content-Security-Policy', value: "default-src 'none'; frame-ancestors 'self'" },
        ],
      },
    ];
  },
};

export default nextConfig;
