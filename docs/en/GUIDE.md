# Home Portal Guide

A short guide to using the portal: web terminal, remote desktop, applications, users and audit from one door. The same content is available in the app under the **Guide** menu (`/docs`). Full installation documentation is in `README.md`.

## 1. Sign in & sessions {#masuk}

### Creating the first admin
The portal does not create accounts automatically. Create the first admin from the server terminal:

```
npm run setup-admin -- <username> [password]
```

If the password is left empty, a random password is printed once. Change it in **Settings** right after signing in.

### Signing in
1. Open the portal address and enter your username and password.
2. If MFA is on, enter the 6-digit code from your authenticator app.

> **Important:** MFA is strongly recommended for all accounts and **required** for sensitive features (Vault and the administrator terminal).

### Sessions
- A session lasts at most **12 hours** and ends automatically after **2 hours idle**.
- In **Settings** you can see the signed-in devices and sign them out.
- Several wrong passwords in a row lock sign-in temporarily.

## 2. Terminal {#terminal}

A shell straight from the browser (PowerShell/cmd on Windows, bash/sh on Linux). Permission: admin and operator. Tabs stay alive on the server so you can resume after the connection drops.

## 3. Remote Desktop {#desktop}

The host (Windows) screen is shown in the browser. Permission: admin and operator. This feature is only available on Windows.

## 4. Applications {#aplikasi}

A list of application links with online/offline status. Admins can add, edit and delete entries.

## 5. Users & roles {#pengguna}

- **admin**: all features, including Users and Audit Log.
- **operator**: terminal, remote desktop, account settings.
- **viewer**: view only, and manage their own account.

## 6. Audit Log {#audit}

Records sign-ins, terminal sessions, executed commands and security events. Admin only; can be exported to CSV.

## 7. Optional modules {#modul}

Disabled by default; enable them in the `.env` file:

- `TRADING_ENABLED=1` — trading bot dashboard (reads state files from `TRADING_DIR`).
- `HERMES_ENABLED=1` — Hermes agent integration (chat, runs, workspace).
- `CAMERA_ENABLED=1` — camera page (needs ffmpeg).

Restart the server after changing `.env`.
