# Hermes Run Manager: API contract (internal)

Indonesian version: [HERMES-RUNS.id.md](../id/HERMES-RUNS.id.md).

Goal: Hermes tasks run on the **portal server**, not tied to a browser tab.
Closing the tab, switching menus or opening from another phone does not stop the task; the page
only "watches" and can reconnect from the last position.

## Architecture

- The portal server starts a run through Hermes `POST /v1/runs` (it runs as a separate task in
  Hermes and is not cancelled when the connection drops).
- One **tailer** per active run (a singleton module on `globalThis`, in the `server.js` process)
  continuously reads `GET /v1/runs/{id}/events`, normalizes the events, stores them in SQLite
  (`hermes_runs`, `hermes_run_events`, 7-day retention), and forwards them to the browser over
  the portal's SSE. Reconnecting to Hermes uses `Last-Event-ID`. If `/events` returns 404 or
  `replay.truncated`, it falls back to `GET /v1/runs/{id}` + `GET /api/sessions/{sid}/messages`.
- The browser **never** connects to Hermes; only to the portal API below.
- When the portal restarts, runs that have not finished are continued by the tailer (resume from `last_seq`).
- The Hermes API key is only read on the server (`src/lib/hermes.ts`).

## Normalized events (SSE `event: <type>`, `id: <seq>`, JSON data)

All events carry `seq` (increasing per run, assigned by the portal), `ts` (epoch ms), `runId`, `sessionId`.

| type | extra payload |
|---|---|
| `run.started` | `model?`, `userText` |
| `run.queued` | `position?` (queued in the Hermes session FIFO) |
| `message.delta` | `text` |
| `message.interim` | `text` (comment in the middle of a task) |
| `reasoning` | `text` |
| `tool.started` | `toolCallId`, `tool`, `args`, `preview?` |
| `tool.completed` | `toolCallId`, `tool`, `ok`, `durationMs?`, `preview?`, `error?` |
| `approval.request` | `requestId`, `command`, `description`, `choices[]` |
| `approval.settled` | `requestId`, `choice` |
| `clarify.request` | `requestId`, `question`, `choices?[]` |
| `clarify.settled` | `requestId`, `answer?` |
| `subagent.start` / `subagent.complete` | `subagentId`, `parentId?`, `goal?`, `status?`, `summary?`, `durationMs?` |
| `todo.update` | `items[{id,text,status}]` (from the `todo` tool) |
| `run.steered` | `accepted`, `text` |
| `run.stopping` | – |
| `run.completed` | `output`, `usage?`, `model?`, `pendingSteer?` |
| `run.failed` | `error` |
| `run.cancelled` / `run.interrupted` | `partial?` |

Short run status (`status`): `queued | running | waiting_approval | waiting_input | stopping | completed | failed | cancelled | interrupted | unknown`.

## Portal endpoints (all: admin + `hermes` permission + MFA, CSRF for mutating methods)

- `POST /api/hermes/runs`
  body `{ sessionId, message, mode?: 'auto'|'queue'|'steer'|'interrupt', model?, provider?, effort?, images?: [{dataUrl}], title? }`
  - `auto` (default): idle session → start a run; busy session → **queue** (the new run gets status `queued`).
  - `steer`: inject into the active run (`/steer`); 409 → automatically falls back to `queue`.
  - `interrupt`: `/stop` the active run, then start a new run.
  - The portal policy (`portal-policy.ts`) is sent as `instructions` with every run.
  response `{ runId, sessionId, status, mode }`
- `GET /api/hermes/runs?active=1` → `{ runs: [{runId, sessionId, status, startedAt, lastEventAt, lastSeq, model, title, pendingApproval?, pendingClarify?}] }`
- `GET /api/hermes/runs/{runId}` → metadata + status
- `GET /api/hermes/runs/{runId}/events?after=<seq>` → SSE: replay from the DB after `seq`, then live; `: ping` heartbeat every 15 s; closed after a terminal event.
- `POST /api/hermes/runs/{runId}/stop`
- `POST /api/hermes/runs/{runId}/steer` `{ text }`
- `POST /api/hermes/runs/{runId}/approval` `{ choice: 'once'|'session'|'always'|'deny', requestId }`
- `POST /api/hermes/runs/{runId}/clarify` `{ answer, requestId }`
- `GET /api/hermes/feed` → cross-session SSE: initial `snapshot {runs[]}` then `run.status {runId, sessionId, status, title}`, `run.done {…}`, `approval.pending {…}`; used by the sidebar (status badge) and notifications.
- Sessions (CRUD, fork, pin/archive, export) stay under `/api/hermes/sessions/**`.

## Known Hermes limits

- `max_concurrent_runs` = 10 (429 + `Retry-After`).
- Two messages in the same session go into Hermes' durable FIFO (status `queued`).
- `steer` is only valid while the status is `running`.
- `clarify`/`approval` only exist on `/v1/runs` runs (not `chat/stream`).
- Files/documents are not supported as content parts; images (data URL) are supported.

## Hermes Workspace (proactive Main chat, goals, ideas)

Modules: `server/hermes-workspace.js` (+ `-core.js` pure logic, `-store.js` SQLite, `-api.js` dispatcher). Singleton `globalThis.__hermesWorkspace`, booted from `server.js`. API: `/api/hermes/workspace/**` (admin + `hermes` permission + MFA, CSRF for mutations): `GET ''` status, `POST main`, `POST read`, `POST wake`, `GET|PUT settings`, `GET|POST goals`, `PATCH|DELETE goals/{id}`, `POST goals/{id}/tasks`, `PATCH|DELETE tasks/{id}`, `GET|POST ideas`, `PATCH|DELETE ideas/{id}`, `POST ideas/{id}/promote`, `GET gallery` (camera library, `available:false` when the `camera_events` table does not exist yet).

- **Wake** = an ordinary run through the run manager into the Main session: the user text stays `⏰ [Workspace] Trigger: ...`, the digest summary is sent in `instructions` (not stored in the transcript), and the run title is `⏰ Workspace`. An answer that is exactly `[[NOTHING]]` is hidden by the UI (`workspace-chat.ts`) and triggers no notification/unread. Conditions: no active run in Main, not quiet hours (unless camera alerts are allowed), daily limit not exceeded, 10-minute camera pause, 30-second debounce for consecutive signals. The interval is skipped when the digest is empty.
- **Signals** from `server/signals.js`: `camera.*` (phases `end`/`stop` ignored) and `goal.*`; goal deadlines are detected by a 60-second tick (once per goal per day).
- **Markers** from the final text of EVERY finished run (not only wake): `[[GOAL_ADD title= category= due= notes= priority=]]`, `[[GOAL_UPDATE id= status= title= category= due=]]`, `[[TASK_ADD goal=<id|last> title=]]`, `[[TASK_DONE id=]]`, `[[IDEA_ADD text=]]`. Strictly validated (length-limited, real dates, whitelisted status, max 10 per message, ignored inside code blocks), applied once per run (table `hermes_workspace_applied`), audited as `hermes.workspace.*` without the text content, and removed from the display.
- **Automatic category**: a one-shot call to a hidden session "Workspace · category" (effort `minimal`, 60-second timeout, session rotated every 30 uses); on failure -> "Other", retried up to 3 times with a 5-minute pause.
- Tests: `node --test server/tests/hermes-workspace.test.js`.

## Routes to Hermes: portal vs webapp (see `docs/HERMES-PARITY.md`)

Chat, runs and sessions (`/v1/runs`, `/api/sessions`) use the gateway API key in the SAME gateway process as webapp.example.com (listeners 8642 and 9120 belong to one process), so sessions and their transcripts have a single source. Webapp-only features (skills, memory, analytics, audio, cron history) are not on listener 8642; the portal reaches them through `server/hermes-webapp-client.js` (`/api/hermes/webapp/**`). Scheduled tasks (cron) use `/api/jobs` on the gateway with the same API key = the same job store as the webapp.
