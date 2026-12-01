# Panduan Home Portal

Panduan singkat pemakaian portal: terminal web, remote desktop, aplikasi, pengguna, dan audit dari satu pintu. Isi yang sama tersedia di aplikasi pada menu **Panduan** (`/docs`). Dokumentasi instalasi lengkap ada di `README.id.md`.

## 1. Masuk & sesi {#masuk}

### Membuat admin pertama
Portal tidak membuat akun otomatis. Buat admin pertama dari terminal server:

```
npm run setup-admin -- <username> [password]
```

Jika password dikosongkan, password acak dicetak sekali. Segera ganti di **Settings** setelah masuk.

### Masuk
1. Buka alamat portal lalu isi username dan password.
2. Jika MFA aktif, masukkan 6 digit kode dari aplikasi authenticator.

> **Penting:** MFA sangat disarankan untuk semua akun dan **wajib** untuk fitur sensitif (Vault dan terminal administrator).

### Sesi
- Sesi berlaku maksimal **12 jam** dan berakhir otomatis bila **idle 2 jam**.
- Di **Settings** Anda dapat melihat perangkat yang masuk dan mengeluarkannya.
- Beberapa kali salah password mengunci login sementara.

## 2. Terminal {#terminal}

Shell langsung dari browser (PowerShell/cmd di Windows, bash/sh di Linux). Izin: admin dan operator. Tab tetap hidup di server sehingga bisa dilanjutkan setelah koneksi terputus.

## 3. Remote Desktop {#desktop}

Layar host (Windows) ditampilkan di browser. Izin: admin dan operator. Fitur ini hanya tersedia di Windows.

## 4. Aplikasi {#aplikasi}

Daftar tautan aplikasi dengan status online/offline. Admin dapat menambah, mengubah, dan menghapus entri.

## 5. Pengguna & peran {#pengguna}

- **admin**: semua fitur, termasuk Users dan Audit Log.
- **operator**: terminal, remote desktop, pengaturan akun.
- **viewer**: hanya melihat dan mengatur akun sendiri.

## 6. Audit Log {#audit}

Mencatat login, sesi terminal, perintah yang dijalankan, dan peristiwa keamanan. Hanya untuk admin; dapat diekspor ke CSV.

## 7. Modul opsional {#modul}

Dinonaktifkan secara default; aktifkan lewat file `.env`:

- `TRADING_ENABLED=1` — dasbor bot trading (membaca berkas status dari `TRADING_DIR`).
- `HERMES_ENABLED=1` — integrasi agen Hermes (chat, runs, workspace).
- `CAMERA_ENABLED=1` — halaman kamera (butuh ffmpeg).

Mulai ulang server setelah mengubah `.env`.
