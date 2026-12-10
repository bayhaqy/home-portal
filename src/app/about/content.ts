// About page content: tech stack summary and change history (bilingual).
// Keep entries generic: describe what changed, not how any private
// deployment is wired.

export interface ChangeEntry {
  date: string;
  title: { en: string; id: string };
  items: { en: string[]; id: string[] };
}

export const STACK: { en: string; id: string }[] = [
  {
    en: 'Next.js (App Router) with a custom server, TypeScript and Tailwind CSS',
    id: 'Next.js (App Router) dengan server kustom, TypeScript, dan Tailwind CSS',
  },
  {
    en: 'SQLite for users, sessions, audit log and module data',
    id: 'SQLite untuk pengguna, sesi, log audit, dan data modul',
  },
  {
    en: 'Session login with optional TOTP two-factor authentication and role-based access (admin / user)',
    id: 'Login sesi dengan autentikasi dua faktor TOTP opsional dan akses berbasis peran (admin / pengguna)',
  },
  {
    en: 'Optional modules behind feature flags: trading dashboard, camera, power monitoring, AI assistant',
    id: 'Modul opsional di balik feature flag: dasbor trading, kamera, pemantauan listrik, asisten AI',
  },
  {
    en: 'Bilingual interface (English / Indonesian) with per-user language preference',
    id: 'Antarmuka dwibahasa (Inggris / Indonesia) dengan preferensi bahasa per pengguna',
  },
  {
    en: 'Runs on your own machine or home server; expose it only through a reverse proxy or tunnel you control',
    id: 'Berjalan di mesin atau server rumah Anda sendiri; buka aksesnya hanya lewat reverse proxy atau tunnel yang Anda kendalikan',
  },
];

export const CHANGES: ChangeEntry[] = [
  {
    date: '2026-12-06',
    title: {
      en: 'Trading dashboard: multi-page rebuild',
      id: 'Dasbor trading: pembangunan ulang multi-halaman',
    },
    items: {
      en: [
        'The optional trading module is now a multi-page dashboard: Positions, Decisions, History, Equity, Backtest, Sentiment and Logic.',
        'Interactive price and equity charts (lightweight-charts) with live position overlays.',
        'A generic configuration viewer shows your own bot config and its change history, exactly as your bot writes it.',
        'The backtest page ships a textbook moving-average crossover example with a matching Pine Script snippet.',
        'The module stays optional and off by default; point TRADING_DIR at your own bot state files to use it.',
      ],
      id: [
        'Modul trading opsional kini menjadi dasbor multi-halaman: Posisi, Keputusan, Riwayat, Equity, Backtest, Sentimen, dan Logika.',
        'Grafik harga dan equity interaktif (lightweight-charts) dengan overlay posisi live.',
        'Penampil konfigurasi generik menampilkan konfigurasi bot Anda sendiri beserta riwayat perubahannya, persis seperti yang ditulis bot Anda.',
        'Halaman backtest menyertakan contoh textbook crossover moving average beserta cuplikan Pine Script yang setara.',
        'Modul tetap opsional dan nonaktif secara bawaan; arahkan TRADING_DIR ke berkas state bot Anda sendiri untuk menggunakannya.',
      ],
    },
  },
  {
    date: '2026-12-04',
    title: {
      en: 'Terminal and workspace improvements',
      id: 'Peningkatan terminal dan ruang kerja',
    },
    items: {
      en: [
        'Terminal tabs are no longer limited; unused blank tabs are swept automatically.',
        'Documents from the Downloads folder are listed alongside the other document sources.',
        'Assorted polish across the Hermes assistant, camera and power pages.',
      ],
      id: [
        'Tab terminal tidak lagi dibatasi; tab kosong yang tidak terpakai dibersihkan otomatis.',
        'Dokumen dari folder Downloads kini ditampilkan bersama sumber dokumen lainnya.',
        'Berbagai penyempurnaan pada halaman asisten Hermes, kamera, dan listrik.',
      ],
    },
  },
  {
    date: '2026-12-02',
    title: {
      en: 'AI assistant, files and security',
      id: 'Asisten AI, berkas, dan keamanan',
    },
    items: {
      en: [
        'The Hermes assistant can use additional AI models and works with attached files.',
        'Hardened session handling and request checks across the portal.',
      ],
      id: [
        'Asisten Hermes dapat memakai model AI tambahan dan bekerja dengan berkas lampiran.',
        'Penanganan sesi dan pemeriksaan request diperketat di seluruh portal.',
      ],
    },
  },
  {
    date: '2026-12-01',
    title: {
      en: 'Hermes chat, language and guides',
      id: 'Chat Hermes, bahasa, dan panduan',
    },
    items: {
      en: [
        'Hermes chat gained message editing and a slash-command menu.',
        'Full English / Indonesian language switching and an in-app guide.',
        'Power monitoring page with usage history.',
      ],
      id: [
        'Chat Hermes mendapat fitur edit pesan dan menu perintah slash.',
        'Pengalihan bahasa Inggris / Indonesia penuh dan panduan di dalam aplikasi.',
        'Halaman pemantauan listrik dengan riwayat pemakaian.',
      ],
    },
  },
  {
    date: '2026-11-28',
    title: {
      en: 'Security hardening and the public edition',
      id: 'Penguatan keamanan dan edisi publik',
    },
    items: {
      en: [
        'Security audit pass: stricter access control, audit logging and remote-desktop safeguards.',
        'First public, open-source edition: no personal data, optional modules off by default.',
      ],
      id: [
        'Audit keamanan: kontrol akses lebih ketat, log audit, dan pengamanan remote desktop.',
        'Edisi publik open-source pertama: tanpa data pribadi, modul opsional nonaktif secara bawaan.',
      ],
    },
  },
  {
    date: '2026-11-28',
    title: {
      en: 'First version',
      id: 'Versi pertama',
    },
    items: {
      en: [
        'Initial release: application launcher, terminal, remote desktop, users and settings in one self-hosted portal.',
      ],
      id: [
        'Rilis awal: peluncur aplikasi, terminal, remote desktop, pengguna, dan pengaturan dalam satu portal self-hosted.',
      ],
    },
  },
];
