import { NextRequest, NextResponse } from 'next/server';
import { buildCsp, newNonce } from '@/lib/csp';
import { isOriginAllowed, MUTATING_METHODS } from '@/lib/origin';

const PUBLIC_PATHS = [
  '/login',
  '/api/auth/login',
  '/api/auth/logout',
  '/api/auth/access',
  '/api/auth/captcha',
  '/api/security/csrf',
  '/favicon.ico',
  '/icon.svg',
  '/manifest.webmanifest',
  '/sw.js',
  '/apple-icon.png',
];

/** Continue to the page with a per-request CSP nonce (Next reads it from the request CSP header and stamps its scripts). */
function proceed(req: NextRequest) {
  // Nonce CSP is OPT-IN (HOME_CSP_NONCE=1). Off by default: pages keep the static CSP from next.config.ts.
  if (process.env.HOME_CSP_NONCE !== '1' || req.nextUrl.pathname.startsWith('/api/')) return NextResponse.next();
  const nonce = newNonce();
  const csp = buildCsp(nonce);
  const headers = new Headers(req.headers);
  headers.set('x-nonce', nonce);
  headers.set('content-security-policy', csp);
  const res = NextResponse.next({ request: { headers } });
  res.headers.set('Content-Security-Policy', csp);
  return res;
}

export function middleware(req: NextRequest) {
  const { pathname } = req.nextUrl;

  // CSRF: state-changing /api requests must come from our own origin. The
  // edge runtime cannot write the audit log (node:sqlite), so a rejected request
  // is rewritten to a node-runtime route that re-checks the origin, audits
  // security.csrf.blocked and answers 403.
  if (
    pathname.startsWith('/api/') &&
    MUTATING_METHODS.has(req.method) &&
    pathname !== '/api/security/csrf' &&
    !isOriginAllowed(req.headers)
  ) {
    const headers = new Headers(req.headers);
    headers.set('x-csrf-path', `${req.method} ${pathname}`);
    return NextResponse.rewrite(new URL('/api/security/csrf', req.url), { request: { headers } });
  }

  if (
    PUBLIC_PATHS.some((p) => pathname === p || pathname.startsWith(p + '/')) ||
    pathname.startsWith('/_next/')
  ) {
    return proceed(req);
  }

  // Edge runtime: only check that a session cookie EXISTS. Pages and API
  // routes do the real DB validation (expiry, role, disabled).
  const session = req.cookies.get('home_session');
  if (!session?.value) {
    // Cloudflare Access in front: a valid Access JWT means the user already
    // authenticated at the edge — hand them to the access route, which
    // verifies the token and creates a home session for the mapped user.
    if (req.headers.get('cf-access-jwt-assertion')) {
      const url = new URL('/api/auth/access', req.url);
      url.searchParams.set('next', pathname);
      return NextResponse.redirect(url);
    }
    return NextResponse.redirect(new URL('/login', req.url));
  }
  return proceed(req);
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico).*)'],
};
