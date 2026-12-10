# Home Portal

English | [Bahasa Indonesia](README.id.md)

A self-hosted web dashboard for the machine you own: a browser terminal, remote desktop, an app
launcher with live status, multi-user access with roles and MFA, and an audit log, all behind one
login. Built with Next.js 16 and a small custom Node server (WebSockets for terminal/desktop).

> The interface is available in English (default) and Indonesian. Visitors switch language with the EN | ID toggle (stored in a `portal.lang` cookie); the server default comes from `HOME_DEFAULT_LOCALE`.

## Features

- **Web terminal** (xterm.js + node-pty): PowerShell/cmd on Windows, bash/sh on Linux/macOS. Tabs survive reconnects.
- **Remote desktop in the browser** (Windows hosts).
- **Applications page**: bookmark your self-hosted apps, with online/offline checks and optional discovery from a Cloudflare Tunnel config.
- **Users and roles** (`admin`, `operator`, `viewer`), TOTP MFA, trusted devices, active-session management.
- **Audit log** of logins, terminal sessions and security events, with CSV export.
- **Hardening**: bcrypt, login lockout, CSRF/origin checks, Host allowlist, CSP (optional strict nonce mode), optional Cloudflare Turnstile and Cloudflare Access login.
- **PWA**: installable on a phone home screen.
- **Optional modules, all off by default**: Trading dashboard (`TRADING_ENABLED`), Hermes agent integration (`HERMES_ENABLED`), Camera (`CAMERA_ENABLED`).

Platform notes: the web terminal, applications, users, audit and settings work on Windows and Linux.
Remote desktop, the elevated terminal broker and the orphan-browser reaper are Windows only.

## Requirements

- Node.js **22.13 or newer** (uses the built-in `node:sqlite`) and npm.
- Linux: `build-essential` and `python3` if `node-pty` has to compile (`sudo apt install build-essential python3`).
- Windows: PowerShell 5.1+; Visual Studio Build Tools only if no prebuilt `node-pty` matches your Node version.
- About 2 GB of free RAM for the one-time build.

## Quick start

### Windows

```powershell
git clone <repository-url> home-portal
cd home-portal
powershell -ExecutionPolicy Bypass -File .\install.ps1 -AdminUser admin -Autostart -Start
```

`install.ps1` checks Node.js, runs `npm ci`, builds, creates `.env` from `.env.example`, creates the
admin user (the random password is printed once), and with `-Autostart` registers a scheduled task
`HomePortal-AutoStart` that runs at logon as the current user, not elevated. Options: `-Port`,
`-PublicOrigin`, `-SkipBuild`. Remove autostart with
`Unregister-ScheduledTask -TaskName HomePortal-AutoStart -Confirm:$false`.

### Linux

```bash
git clone <repository-url> home-portal
cd home-portal
./install.sh --admin admin --systemd --start
```

`install.sh` does the same checks and builds; `--systemd` installs a user unit
`~/.config/systemd/user/home-portal.service` (no root). For start-at-boot without a login session run
`sudo loginctl enable-linger $USER`. Options: `--port`, `--origin`, `--skip-build`.

### Manual

```bash
npm ci
cp .env.example .env        # edit as needed
npm run build               # NODE_OPTIONS=--max-old-space-size=2048 on small machines
npm run setup-admin -- admin
npm start                   # http://127.0.0.1:3101
```

### First admin (bootstrap)

There are no default credentials and no open sign-up. The first admin is created from the server shell:

```
npm run setup-admin -- <username> [password]
```

Without a password a random one is generated and printed once. Sign in, then change it and enable MFA
under Settings. Further users are created by admins on the Users page.

## Configuration

Everything is configured through environment variables or a `.env` file in the project root (real
environment variables win). Only `HOME_PUBLIC_ORIGIN` is relevant for a first run, and only when you
reach the portal through a hostname. `.env.example` documents every variable.

| Variable | Default | Purpose |
| --- | --- | --- |
| `HOME_BRAND_NAME` | `Home Portal` | Display name (sidebar, login, title, MFA issuer) |
| `HOME_PUBLIC_ORIGIN` | empty | Public origin(s), comma separated, e.g. `https://home.example.com` |
| `HOME_DEFAULT_LOCALE` | `en` | Default UI language (`en` or `id`) for visitors without a `portal.lang` cookie |
| `HOME_PORT` | `3101` | Listen port |
| `HOME_HOST` | `127.0.0.1` | Bind address |
| `HOME_CSP_NONCE` | `0` | `1` = strict per-request nonce CSP |
| `TURNSTILE_SITE_KEY` / `TURNSTILE_SECRET_KEY` | empty | Enable Cloudflare Turnstile on the login form (both required) |
| `HOME_CAPTCHA_ENFORCE` | `1` | `0` = keep keys but do not enforce |
| `CLOUDFLARE_ACCESS_TEAM_DOMAIN` / `CLOUDFLARE_ACCESS_AUD` / `CLOUDFLARE_ACCESS_TRUSTED_MFA` | empty / empty / `0` | Cloudflare Access login |
| `TRADING_ENABLED` / `TRADING_DIR` | `0` / `./data/trading` | Trading dashboard module |
| `CAMERA_ENABLED` | `0` | Camera module (needs ffmpeg) |
| `HERMES_ENABLED` | `0` | Hermes integration |
| `HERMES_BASE_URL` / `HERMES_API_KEY` / `HERMES_HOME` | empty | Hermes API server location and key |
| `HERMES_WEBAPP_URL` / `HERMES_DASHBOARD_URL` / `HERMES_DASHBOARD_PORT` | loopback defaults | Hermes web app and dashboard |
| `HERMES_PYTHON`, `HERMES_BROWSER_CDP_DIRS`, `HERMES_BROWSER_CDP_PORTS` | empty | Hermes vault and browser view helpers |
| `BW_CLI_PATH` | empty | Bitwarden CLI path for the Vault page |
| `HOME_REAPER_KILL` / `HOME_REAPER_MAX_AGE_HOURS` | `0` / `6` | Orphan browser reaper (Windows) |
| `BROKER_PORT` | `3102` | Elevated terminal broker port (Windows) |

Restart the server after changing `.env`. Variables read at build time (for example `HOME_CSP_NONCE`)
need a rebuild.

## Trading dashboard (optional)

An optional, read-only multi-page dashboard for a trading bot that publishes
its state as JSON files. It never places orders and never talks to an
exchange account: it only reads the files your bot writes and fetches public
candles/tickers for charts.

Pages: Positions (live position cards, balances, analyst notes), Decisions
(today's plan and watchlist), History (closed trades and exchange
transactions), Equity (equity curve with an FX-aware IDR view), Backtest (a
textbook moving-average-crossover example on public candles), Sentiment
(market snapshot and Fear & Greed), and Logic (a generic viewer for your
bot's own configuration file and its change history).

Enable it in `.env`:

```ini
TRADING_ENABLED=1
TRADING_DIR=/path/to/trading-bot
```

`TRADING_DIR` must contain a `state/` directory. The dashboard reads these
files when present (all optional; missing files simply show empty states):

| File | Contents |
| --- | --- |
| `state/heartbeat.json` | Bot heartbeat: last cycle time, equity, open counts, halt/error state |
| `state/open_positions.json` | Open positions keyed by symbol (`qty`, `avg_entry`, `stop_loss`, `take_profit_1`, `take_profit_2`, `opened_wib`, `tp_placed`) |
| `state/account_snapshot.json` | Balances, per-asset prices and the USD/IDR rate |
| `state/market_snapshot.json` | Per-pair prices/indicators, scanner picks, sentiment, risk limits |
| `state/daily_strategy.json` | Daily plan: `allowed_symbols` and `setups` (a setup may set `confirm_required`) |
| `state/scan.json` | Latest scan/watchlist symbols |
| `state/trade_ledger.json` | Closed trades (`symbol`, `qty`, `entry`, `exit`, `pnl_usdt`, `reason`, open/close times) |
| `state/equity_baseline.json` | Equity baseline anchor for reconstruction |
| `state/equity_history.json` | Equity snapshots (`at_wib`, `equity_usdt`, optional `usd_idr`) |
| `state/effective-config.json` | The bot's effective configuration, shown as-is on the Logic page (`config.json` also works) |
| `state/config-history.jsonl` | One JSON object per line: `{ "wib": "...", "config": { ... } }` snapshots, diffed for the change list |
| `state/analysis_notes.json` | Optional analyst notes per position/setup |

Timestamps use `*_wib` fields in `YYYY-MM-DD HH:MM:SS WIB` form.

Notes:

- Candles and tickers come from a public market-data endpoint
  (`MARKET_DATA_BASE_URL`, default: Binance public data API). No API keys.
- The equity page appends a snapshot row to `state/equity_history.json`
  inside `TRADING_DIR` when it observes a new equity value, so the curve
  keeps growing even if your bot does not record history itself.
- A synthetic sample data set ships in `examples/trading-sample`. Point
  `TRADING_DIR` at it (with `TRADING_ENABLED=1`) to preview every page
  without a bot. All values in it are invented.

## Optional: publish with a Cloudflare Tunnel

The portal listens on loopback only, which suits a tunnel or reverse proxy.

1. Install `cloudflared` and create a tunnel (`cloudflared tunnel login`, `cloudflared tunnel create portal`).
2. Route a hostname to it and point the ingress at the portal:

   ```yaml
   tunnel: <tunnel-id>
   credentials-file: <path-to-credentials>.json
   ingress:
     - hostname: home.example.com
       service: http://127.0.0.1:3101
     - service: http_status:404
   ```

3. Set `HOME_PUBLIC_ORIGIN=https://home.example.com` in `.env` and restart.
4. Strongly recommended: enable Turnstile (`TURNSTILE_*`) and/or a Cloudflare Access policy, and MFA on every account.

Any other reverse proxy (Caddy, nginx, Traefik) works the same way; forward WebSocket upgrades for `/ws/*`.

## Security notes

- The terminal gives a shell on the host. Expose the portal only over HTTPS, with MFA on every account.
- Keep `HOME_HOST` at `127.0.0.1` unless a firewall or proxy protects the port.
- `.env` and `data/` (SQLite database, secrets) are git-ignored; never commit or share them.
- The Windows elevated broker (`scripts/register-elevated-broker.ps1`) lets MFA-enabled admins open Administrator shells without a UAC prompt. Install it only if you need that.
- See [SECURITY.md](SECURITY.md) ([Bahasa Indonesia](SECURITY.id.md)) for the hardening checklist and how to report vulnerabilities.

## Development

```bash
npm ci
npm run typecheck   # tsc --noEmit
npm run lint        # eslint
npm test            # i18n key check + node --test server/tests
npm run build
```

`docs/en/GUIDE.md` and `docs/id/GUIDE.id.md` are the in-app guides; after editing them run `npm run docs` to regenerate `src/app/docs/content.ts`.

### Translations

UI strings live in `src/lib/i18n/en.ts` (primary) and `src/lib/i18n/id.ts` (secondary). Use `useT()` in client components and `getT()` (from `@/lib/i18n/server`) in server components. `npm run check:i18n` fails when the two dictionaries differ in keys or placeholders, or when code uses an unknown key. Documentation: English in `README.md`, `SECURITY.md`, `docs/en/`; Indonesian in `README.id.md`, `SECURITY.id.md`, `docs/id/`.

## Updating

```bash
git pull
npm ci
npm run build
# restart the service (scheduled task / systemd unit / npm start)
```

The SQLite database in `data/` is migrated automatically on start.

## License

MIT. See [LICENSE](LICENSE).
