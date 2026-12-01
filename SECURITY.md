# Security policy

English | [Bahasa Indonesia](SECURITY.id.md)

Home Portal can open shells and remote-desktop sessions on the host it runs on, so treat it like an
SSH server: expose it deliberately and keep it patched.

## Reporting a vulnerability

Please do not open a public issue for security problems. Report them privately through the
repository host's private vulnerability reporting (or the maintainers' contact listed on the
project page). Include the version, steps to reproduce and the impact. You will get an
acknowledgement and a fix or mitigation plan as soon as the maintainers can provide one.

## Supported versions

Only the latest release receives security fixes.

## Hardening checklist for operators

- Keep the default bind address (`127.0.0.1`) and publish the portal through a reverse proxy or a
  Cloudflare Tunnel with TLS. Set `HOME_PUBLIC_ORIGIN` to the exact public origin.
- Create accounts with strong, unique passwords and enable MFA (TOTP) for every account. The Vault,
  administrator terminal and other sensitive features require MFA on the account.
- Enable Cloudflare Turnstile (`TURNSTILE_SITE_KEY` / `TURNSTILE_SECRET_KEY`) and/or Cloudflare Access
  in front of the login page when the portal is reachable from the internet.
- Never commit `.env` or the `data/` folder (SQLite database, broker secret, push keys). Both are
  git-ignored by default.
- The Windows elevated terminal broker (`scripts/register-elevated-broker.ps1`) removes the UAC
  boundary for portal admins. Do not install it unless you need administrator shells remotely.
- Optional modules (trading, camera, Hermes) are disabled by default; enable only what you use.
- Review the audit log (Audit Log page) regularly. Logins, terminal sessions and executed terminal
  commands are recorded.

## Built-in protections

Server-side sessions with idle and absolute expiry, bcrypt password hashing, login rate limiting and
lockout, TOTP MFA, role based access control, Host-header allowlist, same-origin (CSRF) checks on
state-changing requests, WebSocket origin checks, request body size limits, security response
headers and a Content-Security-Policy (strict nonce mode available via `HOME_CSP_NONCE=1`).
