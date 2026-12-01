# Hermes Run Manager — kontrak API (internal)

English version: [HERMES-RUNS.md](../en/HERMES-RUNS.md).

Tujuan: tugas Hermes berjalan di **server portal**, bukan terikat ke tab browser.
Menutup tab / pindah menu / buka dari HP lain tidak menghentikan tugas; halaman
hanya "menonton" dan bisa menyambung lagi dari posisi terakhir.

## Arsitektur

- Server portal memulai run lewat Hermes `POST /v1/runs` (berjalan sebagai task
  terpisah di Hermes, tidak dibatalkan saat koneksi putus).
- Satu **tailer** per run aktif (modul singleton di `globalThis`, di proses
  `server.js`) membaca `GET /v1/runs/{id}/events` terus-menerus, menormalkan event,
  menyimpannya ke SQLite (`hermes_runs`, `hermes_run_events`, retensi 7 hari), lalu
  meneruskannya ke browser lewat SSE portal. Reconnect ke Hermes memakai
  `Last-Event-ID`. Jika `/events` 404 atau `replay.truncated`, fallback ke
  `GET /v1/runs/{id}` + `GET /api/sessions/{sid}/messages`.
- Browser **tidak pernah** terhubung ke Hermes; hanya ke API portal di bawah.
- Saat portal restart, run yang belum selesai dilanjutkan oleh tailer (resume dari `last_seq`).
- Kunci API Hermes hanya dibaca di server (`src/lib/hermes.ts`).

## Event ternormalisasi (SSE `event: <type>`, `id: <seq>`, data JSON)

Semua event punya `seq` (naik per run, ditetapkan portal), `ts` (ms epoch), `runId`, `sessionId`.

| type | payload tambahan |
|---|---|
| `run.started` | `model?`, `userText` |
| `run.queued` | `position?` (antre di FIFO sesi Hermes) |
| `message.delta` | `text` |
| `message.interim` | `text` (komentar di tengah tugas) |
| `reasoning` | `text` |
| `tool.started` | `toolCallId`, `tool`, `args`, `preview?` |
| `tool.completed` | `toolCallId`, `tool`, `ok`, `durationMs?`, `preview?`, `error?` |
| `approval.request` | `requestId`, `command`, `description`, `choices[]` |
| `approval.settled` | `requestId`, `choice` |
| `clarify.request` | `requestId`, `question`, `choices?[]` |
| `clarify.settled` | `requestId`, `answer?` |
| `subagent.start` / `subagent.complete` | `subagentId`, `parentId?`, `goal?`, `status?`, `summary?`, `durationMs?` |
| `todo.update` | `items[{id,text,status}]` (dari tool `todo`) |
| `run.steered` | `accepted`, `text` |
| `run.stopping` | – |
| `run.completed` | `output`, `usage?`, `model?`, `pendingSteer?` |
| `run.failed` | `error` |
| `run.cancelled` / `run.interrupted` | `partial?` |

Status ringkas run (`status`): `queued | running | waiting_approval | waiting_input | stopping | completed | failed | cancelled | interrupted | unknown`.

## Endpoint portal (semua: admin + izin `hermes` + MFA, CSRF untuk method mutasi)

- `POST /api/hermes/runs`
  body `{ sessionId, message, mode?: 'auto'|'queue'|'steer'|'interrupt', model?, provider?, effort?, images?: [{dataUrl}], title? }`
  - `auto` (default): sesi idle → mulai run; sesi sibuk → **antrekan** (run baru berstatus `queued`).
  - `steer`: sisipkan ke run aktif (`/steer`); 409 → otomatis jatuh ke `queue`.
  - `interrupt`: `/stop` run aktif lalu mulai run baru.
  - Kebijakan portal (`portal-policy.ts`) dikirim sebagai `instructions` setiap run.
  respons `{ runId, sessionId, status, mode }`
- `GET /api/hermes/runs?active=1` → `{ runs: [{runId, sessionId, status, startedAt, lastEventAt, lastSeq, model, title, pendingApproval?, pendingClarify?}] }`
- `GET /api/hermes/runs/{runId}` → metadata + status
- `GET /api/hermes/runs/{runId}/events?after=<seq>` → SSE: replay dari DB setelah `seq`, lalu live; heartbeat `: ping` tiap 15 dtk; ditutup setelah event terminal.
- `POST /api/hermes/runs/{runId}/stop`
- `POST /api/hermes/runs/{runId}/steer` `{ text }`
- `POST /api/hermes/runs/{runId}/approval` `{ choice: 'once'|'session'|'always'|'deny', requestId }`
- `POST /api/hermes/runs/{runId}/clarify` `{ answer, requestId }`
- `GET /api/hermes/feed` → SSE lintas sesi: snapshot awal `snapshot {runs[]}` lalu `run.status {runId, sessionId, status, title}`, `run.done {…}`, `approval.pending {…}`; dipakai sidebar (badge status) & notifikasi.
- Sesi (CRUD, fork, pin/arsip, ekspor) tetap di `/api/hermes/sessions/**`.

## Batasan Hermes yang diketahui

- `max_concurrent_runs` = 10 (429 + `Retry-After`).
- Dua pesan di sesi yang sama masuk FIFO durable Hermes (status `queued`).
- `steer` hanya valid saat status `running`.
- `clarify`/`approval` hanya ada di run `/v1/runs` (bukan `chat/stream`).
- File/dokumen tidak didukung sebagai content part; gambar (data URL) didukung.

## Hermes Workspace (Main chat proaktif, goals, ide)

Modul: `server/hermes-workspace.js` (+ `-core.js` logika murni, `-store.js` SQLite, `-api.js` dispatcher). Singleton `globalThis.__hermesWorkspace`, di-boot dari `server.js`. API: `/api/hermes/workspace/**` (admin + izin `hermes` + MFA, CSRF untuk mutasi): `GET ''` status, `POST main`, `POST read`, `POST wake`, `GET|PUT settings`, `GET|POST goals`, `PATCH|DELETE goals/{id}`, `POST goals/{id}/tasks`, `PATCH|DELETE tasks/{id}`, `GET|POST ideas`, `PATCH|DELETE ideas/{id}`, `POST ideas/{id}/promote`, `GET gallery` (pustaka kamera, `available:false` bila tabel `camera_events` belum ada).

- **Wake** = run biasa lewat manajer run ke sesi Main: teks user tetap `⏰ [Workspace] Pemicu: ...`, ringkasan digest dikirim di `instructions` (tidak tersimpan di transkrip), judul run `⏰ Workspace`. Jawaban persis `[[NOTHING]]` disembunyikan UI (`workspace-chat.ts`) dan tidak memicu notifikasi/unread. Syarat: tidak ada run aktif di Main, bukan jam tenang (kecuali peringatan kamera diizinkan), belum melewati batas harian, jeda kamera 10 menit, debounce 30 dtk untuk sinyal beruntun. Interval dilewati bila digest kosong.
- **Sinyal** dari `server/signals.js`: `camera.*` (fase `end`/`stop` diabaikan) dan `goal.*`; tenggat goal dideteksi tick 60 dtk (sekali per goal per hari).
- **Penanda** dari teks final SETIAP run selesai (bukan hanya wake): `[[GOAL_ADD title= category= due= notes= priority=]]`, `[[GOAL_UPDATE id= status= title= category= due=]]`, `[[TASK_ADD goal=<id|last> title=]]`, `[[TASK_DONE id=]]`, `[[IDEA_ADD text=]]`. Divalidasi ketat (panjang dibatasi, tanggal nyata, status whitelist, maks. 10 per pesan, diabaikan di dalam blok kode), diterapkan sekali per run (tabel `hermes_workspace_applied`), dicatat audit `hermes.workspace.*` tanpa isi teks, dan dihapus dari tampilan.
- **Kategori otomatis**: panggilan satu kali ke sesi tersembunyi "Workspace · kategori" (effort `minimal`, timeout 60 dtk, rotasi sesi tiap 30 pemakaian); gagal -> "Lainnya", dicoba lagi hingga 3 kali dengan jeda 5 menit.
- Tes: `node --test server/tests/hermes-workspace.test.js`.

## Jalur ke Hermes: portal vs webapp (lihat `docs/HERMES-PARITY.md`)

Chat, run, dan sesi (`/v1/runs`, `/api/sessions`) memakai kunci API gateway di proses gateway yang SAMA dengan webapp.example.com (listener 8642 dan 9120 milik satu proses), jadi sesi dan transkripnya satu sumber. Fitur khusus webapp (skill, memori, analitik, audio, riwayat cron) tidak ada di listener 8642; portal mencapainya lewat `server/hermes-webapp-client.js` (`/api/hermes/webapp/**`). Tugas terjadwal (cron) memakai `/api/jobs` pada gateway dengan kunci API yang sama = penyimpanan job yang sama dengan webapp.
