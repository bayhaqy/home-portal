# Home Portal

[English](README.md) | Bahasa Indonesia

Dasbor web self-hosted untuk mesin milik Anda sendiri: terminal browser, remote desktop, peluncur
aplikasi dengan status live, akses multi-pengguna dengan peran dan MFA, serta log audit, semuanya
di balik satu login. Dibangun dengan Next.js 16 dan server Node kecil buatan sendiri (WebSocket
untuk terminal/desktop).

> Antarmuka tersedia dalam bahasa Inggris (default) dan Indonesia. Pengunjung berganti bahasa lewat tombol EN | ID (disimpan di cookie `portal.lang`); bahasa default server diatur oleh `HOME_DEFAULT_LOCALE`.

## Fitur

- **Terminal web** (xterm.js + node-pty): PowerShell/cmd di Windows, bash/sh di Linux/macOS. Tab tetap hidup saat koneksi terputus.
- **Remote desktop di browser** (host Windows).
- **Halaman Aplikasi**: simpan tautan aplikasi self-hosted Anda, dengan pengecekan online/offline dan penemuan opsional dari konfigurasi Cloudflare Tunnel.
- **Pengguna dan peran** (`admin`, `operator`, `viewer`), MFA TOTP, perangkat tepercaya, pengelolaan sesi aktif.
- **Log audit** untuk login, sesi terminal, dan peristiwa keamanan, dengan ekspor CSV.
- **Pengerasan keamanan**: bcrypt, penguncian login, pemeriksaan CSRF/origin, allowlist Host, CSP (mode nonce ketat opsional), Cloudflare Turnstile dan login Cloudflare Access opsional.
- **PWA**: dapat dipasang di layar utama ponsel.
- **Modul opsional, semuanya nonaktif secara default**: dasbor Trading (`TRADING_ENABLED`), integrasi agen Hermes (`HERMES_ENABLED`), Kamera (`CAMERA_ENABLED`).

Catatan platform: terminal web, aplikasi, pengguna, audit, dan pengaturan berjalan di Windows dan Linux.
Remote desktop, broker terminal elevated, dan pembersih browser yatim hanya untuk Windows.

## Prasyarat

- Node.js **22.13 atau lebih baru** (memakai `node:sqlite` bawaan) dan npm.
- Linux: `build-essential` dan `python3` bila `node-pty` perlu dikompilasi (`sudo apt install build-essential python3`).
- Windows: PowerShell 5.1+; Visual Studio Build Tools hanya jika tidak ada `node-pty` prebuilt yang cocok dengan versi Node Anda.
- Sekitar 2 GB RAM kosong untuk build satu kali.

## Mulai cepat

### Windows

```powershell
git clone <repository-url> home-portal
cd home-portal
powershell -ExecutionPolicy Bypass -File .\install.ps1 -AdminUser admin -Autostart -Start
```

`install.ps1` memeriksa Node.js, menjalankan `npm ci`, build, membuat `.env` dari `.env.example`,
membuat pengguna admin (password acak dicetak satu kali), dan dengan `-Autostart` mendaftarkan
scheduled task `HomePortal-AutoStart` yang berjalan saat logon sebagai pengguna saat ini, tanpa
elevasi. Opsi: `-Port`, `-PublicOrigin`, `-SkipBuild`. Hapus autostart dengan
`Unregister-ScheduledTask -TaskName HomePortal-AutoStart -Confirm:$false`.

### Linux

```bash
git clone <repository-url> home-portal
cd home-portal
./install.sh --admin admin --systemd --start
```

`install.sh` melakukan pemeriksaan dan build yang sama; `--systemd` memasang unit user
`~/.config/systemd/user/home-portal.service` (tanpa root). Agar jalan saat boot tanpa sesi login,
jalankan `sudo loginctl enable-linger $USER`. Opsi: `--port`, `--origin`, `--skip-build`.

### Manual

```bash
npm ci
cp .env.example .env        # sesuaikan bila perlu
npm run build               # NODE_OPTIONS=--max-old-space-size=2048 pada mesin kecil
npm run setup-admin -- admin
npm start                   # http://127.0.0.1:3101
```

### Admin pertama (bootstrap)

Tidak ada kredensial default dan tidak ada pendaftaran terbuka. Admin pertama dibuat dari shell server:

```
npm run setup-admin -- <username> [password]
```

Tanpa password, password acak dibuat dan dicetak satu kali. Masuk, lalu ganti password dan aktifkan
MFA di Pengaturan. Pengguna berikutnya dibuat oleh admin di halaman Pengguna.

## Konfigurasi

Semua dikonfigurasi lewat variabel lingkungan atau file `.env` di root proyek (variabel lingkungan
asli menang). Hanya `HOME_PUBLIC_ORIGIN` yang relevan untuk percobaan pertama, dan hanya bila Anda
mengakses portal lewat nama host. `.env.example` mendokumentasikan setiap variabel.

| Variabel | Default | Fungsi |
| --- | --- | --- |
| `HOME_BRAND_NAME` | `Home Portal` | Nama tampilan (sidebar, login, judul, penerbit MFA) |
| `HOME_PUBLIC_ORIGIN` | kosong | Origin publik, dipisah koma, mis. `https://home.example.com` |
| `HOME_DEFAULT_LOCALE` | `en` | Bahasa UI default (`en` atau `id`) untuk pengunjung tanpa cookie `portal.lang` |
| `HOME_PORT` | `3101` | Port yang didengarkan |
| `HOME_HOST` | `127.0.0.1` | Alamat bind |
| `HOME_CSP_NONCE` | `0` | `1` = CSP nonce ketat per permintaan |
| `TURNSTILE_SITE_KEY` / `TURNSTILE_SECRET_KEY` | kosong | Aktifkan Cloudflare Turnstile di form login (keduanya wajib) |
| `HOME_CAPTCHA_ENFORCE` | `1` | `0` = simpan kunci tetapi tidak diberlakukan |
| `CLOUDFLARE_ACCESS_TEAM_DOMAIN` / `CLOUDFLARE_ACCESS_AUD` / `CLOUDFLARE_ACCESS_TRUSTED_MFA` | kosong / kosong / `0` | Login Cloudflare Access |
| `TRADING_ENABLED` / `TRADING_DIR` | `0` / `./data/trading` | Modul dasbor Trading |
| `CAMERA_ENABLED` | `0` | Modul Kamera (butuh ffmpeg) |
| `HERMES_ENABLED` | `0` | Integrasi Hermes |
| `HERMES_BASE_URL` / `HERMES_API_KEY` / `HERMES_HOME` | kosong | Lokasi dan kunci server API Hermes |
| `HERMES_WEBAPP_URL` / `HERMES_DASHBOARD_URL` / `HERMES_DASHBOARD_PORT` | default loopback | Web app dan dasbor Hermes |
| `HERMES_PYTHON`, `HERMES_BROWSER_CDP_DIRS`, `HERMES_BROWSER_CDP_PORTS` | kosong | Pembantu vault dan tampilan browser Hermes |
| `BW_CLI_PATH` | kosong | Path Bitwarden CLI untuk halaman Vault |
| `HOME_REAPER_KILL` / `HOME_REAPER_MAX_AGE_HOURS` | `0` / `6` | Pembersih browser yatim (Windows) |
| `BROKER_PORT` | `3102` | Port broker terminal elevated (Windows) |

Mulai ulang server setelah mengubah `.env`. Variabel yang dibaca saat build (misalnya `HOME_CSP_NONCE`)
memerlukan build ulang.

## Dasbor trading (opsional)

Dasbor multi-halaman opsional yang hanya membaca (read-only) untuk bot
trading yang menerbitkan state-nya sebagai file JSON. Dasbor ini tidak
pernah menempatkan order dan tidak pernah mengakses akun bursa: ia hanya
membaca file yang ditulis bot Anda dan mengambil candle/ticker publik
untuk grafik.

Halaman: Posisi (kartu posisi live, saldo, catatan analis), Keputusan
(rencana hari ini dan watchlist), Riwayat (trade tertutup dan transaksi
bursa), Ekuitas (kurva ekuitas dengan tampilan IDR sadar-FX), Backtest
(contoh textbook moving-average crossover pada candle publik), Sentimen
(snapshot pasar dan Fear & Greed), dan Logika (penampil generik untuk file
konfigurasi bot Anda sendiri beserta riwayat perubahannya).

Aktifkan di `.env`:

```ini
TRADING_ENABLED=1
TRADING_DIR=/path/to/trading-bot
```

`TRADING_DIR` harus berisi direktori `state/`. Dasbor membaca file-file
berikut bila ada (semua opsional; file yang hilang hanya menampilkan
keadaan kosong):

| File | Isi |
| --- | --- |
| `state/heartbeat.json` | Heartbeat bot: waktu siklus terakhir, ekuitas, jumlah posisi terbuka, status halt/error |
| `state/open_positions.json` | Posisi terbuka per simbol (`qty`, `avg_entry`, `stop_loss`, `take_profit_1`, `take_profit_2`, `opened_wib`, `tp_placed`) |
| `state/account_snapshot.json` | Saldo, harga per aset, dan kurs USD/IDR |
| `state/market_snapshot.json` | Harga/indikator per pair, pilihan scanner, sentimen, batas risiko |
| `state/daily_strategy.json` | Rencana harian: `allowed_symbols` dan `setups` (sebuah setup dapat memakai `confirm_required`) |
| `state/scan.json` | Simbol hasil scan/watchlist terbaru |
| `state/trade_ledger.json` | Trade tertutup (`symbol`, `qty`, `entry`, `exit`, `pnl_usdt`, `reason`, waktu buka/tutup) |
| `state/equity_baseline.json` | Jangkar baseline ekuitas untuk rekonstruksi |
| `state/equity_history.json` | Snapshot ekuitas (`at_wib`, `equity_usdt`, `usd_idr` opsional) |
| `state/effective-config.json` | Konfigurasi efektif bot, ditampilkan apa adanya di halaman Logika (`config.json` juga bisa) |
| `state/config-history.jsonl` | Satu objek JSON per baris: snapshot `{ "wib": "...", "config": { ... } }`, dibandingkan untuk daftar perubahan |
| `state/analysis_notes.json` | Catatan analis opsional per posisi/setup |

Timestamp memakai field `*_wib` dalam format `YYYY-MM-DD HH:MM:SS WIB`.

Catatan:

- Candle dan ticker berasal dari endpoint data pasar publik
  (`MARKET_DATA_BASE_URL`, default: API data publik Binance). Tanpa API key.
- Halaman ekuitas menambahkan baris snapshot ke `state/equity_history.json`
  di dalam `TRADING_DIR` saat melihat nilai ekuitas baru, sehingga kurva
  terus bertambah meski bot Anda tidak mencatat riwayat sendiri.
- Data contoh sintetis tersedia di `examples/trading-sample`. Arahkan
  `TRADING_DIR` ke sana (dengan `TRADING_ENABLED=1`) untuk melihat semua
  halaman tanpa bot. Semua nilainya rekaan.


## Opsional: publikasi dengan Cloudflare Tunnel

Portal hanya mendengarkan di loopback, cocok untuk tunnel atau reverse proxy.

1. Pasang `cloudflared` dan buat tunnel (`cloudflared tunnel login`, `cloudflared tunnel create portal`).
2. Arahkan sebuah hostname ke tunnel dan arahkan ingress ke portal:

   ```yaml
   tunnel: <tunnel-id>
   credentials-file: <path-to-credentials>.json
   ingress:
     - hostname: home.example.com
       service: http://127.0.0.1:3101
     - service: http_status:404
   ```

3. Atur `HOME_PUBLIC_ORIGIN=https://home.example.com` di `.env` lalu mulai ulang.
4. Sangat disarankan: aktifkan Turnstile (`TURNSTILE_*`) dan/atau kebijakan Cloudflare Access, serta MFA di setiap akun.

Reverse proxy lain (Caddy, nginx, Traefik) bekerja dengan cara yang sama; teruskan upgrade WebSocket untuk `/ws/*`.

## Catatan keamanan

- Terminal memberi shell di host. Publikasikan portal hanya lewat HTTPS, dengan MFA di setiap akun.
- Biarkan `HOME_HOST` di `127.0.0.1` kecuali firewall atau proxy melindungi port tersebut.
- `.env` dan `data/` (database SQLite, rahasia) diabaikan git; jangan pernah di-commit atau dibagikan.
- Broker elevated Windows (`scripts/register-elevated-broker.ps1`) memungkinkan admin ber-MFA membuka shell Administrator tanpa prompt UAC. Pasang hanya bila Anda membutuhkannya.
- Lihat [SECURITY.id.md](SECURITY.id.md) ([English](SECURITY.md)) untuk daftar periksa pengerasan dan cara melaporkan kerentanan.

## Pengembangan

```bash
npm ci
npm run typecheck   # tsc --noEmit
npm run lint        # eslint
npm test            # pemeriksaan kunci i18n + node --test server/tests
npm run build
```

`docs/en/GUIDE.md` dan `docs/id/GUIDE.id.md` adalah panduan di dalam aplikasi; setelah mengeditnya jalankan `npm run docs` untuk membuat ulang `src/app/docs/content.ts`.

### Terjemahan

String UI ada di `src/lib/i18n/en.ts` (utama) dan `src/lib/i18n/id.ts` (sekunder). Pakai `useT()` di komponen klien dan `getT()` (dari `@/lib/i18n/server`) di komponen server. `npm run check:i18n` gagal bila kedua kamus berbeda kunci atau placeholder, atau bila kode memakai kunci yang tidak dikenal. Dokumentasi: bahasa Inggris di `README.md`, `SECURITY.md`, `docs/en/`; bahasa Indonesia di `README.id.md`, `SECURITY.id.md`, `docs/id/`.

## Pembaruan

```bash
git pull
npm ci
npm run build
# mulai ulang layanan (scheduled task / unit systemd / npm start)
```

Database SQLite di `data/` dimigrasi otomatis saat start.

## Lisensi

MIT. Lihat [LICENSE](LICENSE).
