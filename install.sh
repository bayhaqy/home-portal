#!/usr/bin/env bash
# Installs Home Portal on Linux: checks Node.js, installs dependencies, builds, creates .env,
# optionally creates the first admin and a systemd *user* unit (no root needed).
#
# Usage: ./install.sh [--port N] [--origin https://home.example.com] [--admin USER] [--systemd] [--skip-build] [--start]
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$ROOT"
PORT=3101; ORIGIN=""; ADMIN=""; SYSTEMD=0; SKIP_BUILD=0; START=0
MIN_MAJOR=22; MIN_MINOR=13

while [ $# -gt 0 ]; do
  case "$1" in
    --port) PORT="$2"; shift 2 ;;
    --origin) ORIGIN="$2"; shift 2 ;;
    --admin) ADMIN="$2"; shift 2 ;;
    --systemd) SYSTEMD=1; shift ;;
    --skip-build) SKIP_BUILD=1; shift ;;
    --start) START=1; shift ;;
    -h|--help) sed -n '2,5p' "$0"; exit 0 ;;
    *) echo "unknown option: $1" >&2; exit 2 ;;
  esac
done

step() { printf '==> %s\n' "$1"; }

step "Checking Node.js (>= ${MIN_MAJOR}.${MIN_MINOR})"
command -v node >/dev/null || { echo "Node.js not found. Install Node.js ${MIN_MAJOR}.${MIN_MINOR}+ (https://nodejs.org/) and re-run." >&2; exit 1; }
command -v npm  >/dev/null || { echo "npm not found." >&2; exit 1; }
NV="$(node -v | sed 's/^v//')"
MAJOR="${NV%%.*}"; REST="${NV#*.}"; MINOR="${REST%%.*}"
if [ "$MAJOR" -lt "$MIN_MAJOR" ] || { [ "$MAJOR" -eq "$MIN_MAJOR" ] && [ "$MINOR" -lt "$MIN_MINOR" ]; }; then
  echo "Node.js $NV is too old; need ${MIN_MAJOR}.${MIN_MINOR} or newer." >&2; exit 1
fi
echo "    node $NV"
for t in make g++ python3; do
  command -v "$t" >/dev/null || echo "    note: '$t' not found - node-pty may fail to compile (Debian/Ubuntu: sudo apt install build-essential python3)"
done

step "Installing dependencies (npm ci)"
if [ -f package-lock.json ]; then npm ci; else npm install; fi

step "Preparing .env"
if [ ! -f .env ]; then
  cp .env.example .env
  sed -i "s|^HOME_PORT=.*|HOME_PORT=${PORT}|" .env
  sed -i "s|^HOME_PUBLIC_ORIGIN=.*|HOME_PUBLIC_ORIGIN=${ORIGIN}|" .env
  chmod 600 .env
  echo "    created .env (edit it to enable optional features)"
else
  echo "    .env already exists - left unchanged"
fi

if [ "$SKIP_BUILD" -eq 0 ]; then
  step "Building (next build)"
  NODE_OPTIONS="--max-old-space-size=2048" npm run build
fi

if [ -n "$ADMIN" ]; then
  step "Creating admin user '$ADMIN'"
  node scripts/setup-admin.js "$ADMIN"
else
  echo "No admin created. Create one with:  npm run setup-admin -- <username> [password]"
fi

if [ "$SYSTEMD" -eq 1 ]; then
  step "Installing systemd user unit home-portal.service"
  command -v systemctl >/dev/null || { echo "systemctl not found; skipping." >&2; SYSTEMD=0; }
fi
if [ "$SYSTEMD" -eq 1 ]; then
  UNIT_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"
  mkdir -p "$UNIT_DIR"
  cat > "$UNIT_DIR/home-portal.service" <<UNIT
[Unit]
Description=Home Portal
After=network-online.target

[Service]
Type=simple
WorkingDirectory=$ROOT
ExecStart=$(command -v node) server.js
Restart=on-failure
RestartSec=5

[Install]
WantedBy=default.target
UNIT
  systemctl --user daemon-reload
  systemctl --user enable home-portal.service
  echo "    enabled. To start at boot without logging in:  sudo loginctl enable-linger $USER"
  if [ "$START" -eq 1 ]; then systemctl --user restart home-portal.service; echo "    started."; fi
elif [ "$START" -eq 1 ]; then
  step "Starting Home Portal"
  mkdir -p logs
  nohup node server.js > logs/portal.log 2>&1 &
  echo "    pid $!"
fi

echo
echo "Done. Start manually with:  npm start"
echo "Open http://127.0.0.1:${PORT} and sign in."
