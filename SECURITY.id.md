# Kebijakan keamanan

[English](SECURITY.md) | Bahasa Indonesia

Home Portal dapat membuka shell dan sesi remote desktop di host tempatnya berjalan, jadi perlakukan
seperti server SSH: publikasikan dengan sengaja dan jaga agar tetap diperbarui.

## Melaporkan kerentanan

Mohon jangan membuka issue publik untuk masalah keamanan. Laporkan secara privat lewat fitur
pelaporan kerentanan privat milik layanan hosting repositori (atau kontak pengelola yang tercantum
di halaman proyek). Sertakan versi, langkah reproduksi, dan dampaknya. Anda akan menerima
konfirmasi dan rencana perbaikan atau mitigasi secepat yang dapat diberikan pengelola.

## Versi yang didukung

Hanya rilis terbaru yang menerima perbaikan keamanan.

## Daftar periksa pengerasan untuk operator

- Pertahankan alamat bind default (`127.0.0.1`) dan publikasikan portal lewat reverse proxy atau
  Cloudflare Tunnel dengan TLS. Atur `HOME_PUBLIC_ORIGIN` ke origin publik yang persis.
- Buat akun dengan password yang kuat dan unik, lalu aktifkan MFA (TOTP) untuk setiap akun. Vault,
  terminal administrator, dan fitur sensitif lain mensyaratkan MFA pada akun.
- Aktifkan Cloudflare Turnstile (`TURNSTILE_SITE_KEY` / `TURNSTILE_SECRET_KEY`) dan/atau Cloudflare
  Access di depan halaman login bila portal dapat dijangkau dari internet.
- Jangan pernah meng-commit `.env` atau folder `data/` (database SQLite, rahasia broker, kunci push).
  Keduanya diabaikan git secara default.
- Broker terminal elevated Windows (`scripts/register-elevated-broker.ps1`) menghilangkan batas UAC
  bagi admin portal. Jangan dipasang kecuali Anda butuh shell administrator dari jarak jauh.
- Modul opsional (trading, kamera, Hermes) nonaktif secara default; aktifkan hanya yang dipakai.
- Tinjau log audit (halaman Log Audit) secara berkala. Login, sesi terminal, dan perintah terminal
  yang dijalankan dicatat.

## Perlindungan bawaan

Sesi di sisi server dengan kedaluwarsa idle dan absolut, hashing password bcrypt, pembatasan laju
dan penguncian login, MFA TOTP, kontrol akses berbasis peran, allowlist header Host, pemeriksaan
same-origin (CSRF) pada permintaan yang mengubah state, pemeriksaan origin WebSocket, batas ukuran
body permintaan, header respons keamanan, dan Content-Security-Policy (mode nonce ketat tersedia
lewat `HOME_CSP_NONCE=1`).
