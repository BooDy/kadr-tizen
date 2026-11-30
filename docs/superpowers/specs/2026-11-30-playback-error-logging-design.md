# Playback & Seek Error Logging — Design Spec

**Date:** 2026-11-30
**Target Platforms:**
- Server: `kadr` (Rust / Axum / SQLite) — `/home/boody/work/personal/kadr`
- TV Client: `kadr-tizenos` (`Tizen 5.0+` / Chromium 69 & Web Dev Harness) — `/home/boody/work/personal/kadr-tizenos`
- Web Client: `kadr/web` (React / TypeScript SPA) — `/home/boody/work/personal/kadr/web`

---

## 1. Purpose & Problem Statement

When video playback fails at initial start, during a seek, or mid-stream, Kadr currently leaves almost no diagnostic trail on the server:
1. **No Client Telemetry Ingestion:** Neither `kadr-tizenos` (`PlayerScreen.tsx`) nor `kadr/web` (`CinemaPlayer.tsx` / `useHlsPlayback.ts`) reports player errors or seek fallbacks to the server. TV playback errors only render an on-screen QR code (`ErrorQRCode.tsx`), and Direct-Play seek failures (`driver.onSeekFailure`) silently switch to HLS without recording why `ffmpeg` spun up or why a seek stalled.
2. **Incomplete & Ephemeral Server Stream Logging:** While `HlsSessionManager` logs `ffmpeg` non-zero exits via `tracing::error!` to stdout, HLS playlist/segment timeouts (`504 Gateway Timeout` in `hls_routes.rs`) and Direct-Stream file/seek/range errors (`404` / `416` / `500` in `streaming/handler.rs`) return HTTP error statuses silently. Nothing is persisted in SQLite or surfaced in the Web Admin Telemetry UI.

---

## 2. Goals & Non-Goals

### Goals
- **Unified Server Funnel (`PlaybackErrorService`):** Capture both **client-reported** playback/seek failures and **server-detected** Direct-Stream / HLS failures through one service that emits structured `tracing` logs (`error!` / `warn!`), persists a bounded history in SQLite, and broadcasts live `playback:error` SSE events.
- **Both Hard Failures & Recovered Fallbacks:** Record terminal playback failures as `severity = "error"` and silent automatic recoveries (such as TV Direct-Play seek falling back to HLS, TV HLS falling back to Direct Play, Web Direct Play falling back to HLS, or `hls.js` media error recovery) as `severity = "warning"`.
- **Bounded Resource Footprint:** Prune SQLite `playback_errors` atomically to the newest **500** rows on insert (keeping storage overhead under ~250 KB), bound string fields on UTF-8 character boundaries, and suppress bursty duplicate events within a 5-second window.
- **Live Web Admin Inspection (`TelemetryDashboard.tsx`):** Add a **Playback Diagnostics** panel in the Web Admin Telemetry tab with severity filtering (`All` / `Errors` / `Warnings`), expandable diagnostic details (e.g. `ffmpeg` `stderr` tail, codecs, error codes), live SSE updates, and a **Clear Logs** button.

### Non-Goals
- Full lifecycle event logging for healthy playback sessions (start/pause/heartbeat telemetry remains in the existing lightweight in-memory `SessionRegistry` and `session:synced` SSE event).
- Removing the TV's offline `<ErrorQRCode />` overlay (kept intact so errors remain readable even when the server itself is unreachable on the LAN).
- Blocking or delaying video playback, fallback transitions, or retries if error reporting fails.

---

## 3. Server Architecture (`kadr`)

### 3.1 Domain Types & SSE Event (`crates/kadr-core`)

Add playback error domain models (exported from `kadr_core::events` / `kadr_core::models`):

- `PlaybackErrorSeverity`: `Error` (`"error"`), `Warning` (`"warning"`)
- `PlaybackErrorSource`: `Client` (`"client"`), `Server` (`"server"`)
- `PlaybackErrorStage`: `Start` (`"start"`), `Seek` (`"seek"`), `Midstream` (`"midstream"`)
- `PlaybackDeliveryMode`: `Direct` (`"direct"`), `Hls` (`"hls"`)
- `PlaybackErrorRecord`:
  - `id: i64`
  - `created_at: i64` (Unix epoch seconds)
  - `severity: PlaybackErrorSeverity`
  - `source: PlaybackErrorSource`
  - `client_name: Option<String>` (e.g. `"Tizen TV"`, `"Web"`)
  - `driver: Option<String>` (e.g. `"Tizen AVPlay"`, `"HTML5 Video"`, `"hls.js"`, `"ffmpeg"`, `"direct-stream"`)
  - `user_id: Option<String>`
  - `username: Option<String>`
  - `media_item_id: Option<i64>`
  - `media_title: Option<String>`
  - `session_id: Option<String>`
  - `hls_session_id: Option<String>`
  - `stage: PlaybackErrorStage`
  - `delivery_mode: PlaybackDeliveryMode`
  - `position_seconds: Option<i64>`
  - `target_seconds: Option<i64>`
  - `error_code: String`
  - `message: String`
  - `details: Option<String>`

Extend `SystemEvent` in `crates/kadr-core/src/events.rs`:
- Variant: `#[serde(rename = "playback:error")] PlaybackError(PlaybackErrorRecord)`
- `SystemEvent::event_type()` returns `"playback:error"`.

### 3.2 SQLite Schema & Repository (`crates/kadr-storage`)

#### Migration `017_playback_errors.sql`
Registered in `crates/kadr-storage/src/migrations.rs`:

```sql
CREATE TABLE IF NOT EXISTS playback_errors (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    created_at INTEGER NOT NULL,
    severity TEXT NOT NULL CHECK (severity IN ('error', 'warning')),
    source TEXT NOT NULL CHECK (source IN ('client', 'server')),
    client_name TEXT,
    driver TEXT,
    user_id TEXT,
    username TEXT,
    media_item_id INTEGER,
    media_title TEXT,
    session_id TEXT,
    hls_session_id TEXT,
    stage TEXT NOT NULL CHECK (stage IN ('start', 'seek', 'midstream')),
    delivery_mode TEXT NOT NULL CHECK (delivery_mode IN ('direct', 'hls')),
    position_seconds INTEGER,
    target_seconds INTEGER,
    error_code TEXT NOT NULL,
    message TEXT NOT NULL,
    details TEXT
);

CREATE INDEX IF NOT EXISTS idx_playback_errors_id_desc
    ON playback_errors (id DESC);
CREATE INDEX IF NOT EXISTS idx_playback_errors_severity_id_desc
    ON playback_errors (severity, id DESC);
```

`media_item_id` intentionally omits a cascading foreign key so diagnostic rows remain readable when a missing/corrupt media item is later removed or rescanned, and so `404` probes on stale IDs can still be recorded if desired.

#### `PlaybackErrorRepository` (`crates/kadr-storage/src/repos/playback_error_repo.rs`)
- `insert_and_prune(&self, input: &NewPlaybackError, max_rows: usize) -> Result<PlaybackErrorRecord>`:
  - Runs inside a single SQLite transaction (`unchecked_transaction()`):
    1. Inserts the row and captures `last_insert_rowid()`.
    2. Executes ring-buffer retention pruning (`max_rows = 500`):
       ```sql
       DELETE FROM playback_errors
       WHERE id NOT IN (
           SELECT id FROM playback_errors ORDER BY id DESC LIMIT ?1
       )
       ```
    3. Commits and returns the hydrated `PlaybackErrorRecord`.
- `list(&self, severity: Option<PlaybackErrorSeverity>, source: Option<PlaybackErrorSource>, limit: usize) -> Result<Vec<PlaybackErrorRecord>>`:
  - Clamps `limit` to `1..=500` (default `100`), orders by `id DESC`.
- `clear_all(&self) -> Result<usize>`:
  - Deletes all rows from `playback_errors` and returns deleted row count.

### 3.3 `PlaybackErrorService` (`crates/kadr-server/src/playback/errors.rs`)

Injected into the Axum router via `Extension<Arc<PlaybackErrorService>>` (with fallback insertion in the default-services middleware in `crates/kadr-server/src/api/mod.rs` so test routers work seamlessly).

Responsibilities of `PlaybackErrorService::record(&self, mut entry: NewPlaybackError) -> Option<PlaybackErrorRecord>`:
1. **UTF-8-Safe String Bounding:**
   - `client_name`, `driver`, `error_code`, `session_id`, `hls_session_id`, `user_id`, `username`: max `128` chars.
   - `media_title`: max `256` chars.
   - `message`: max `512` chars (defaults to `error_code` if trimmed message is empty).
   - `details`: max `4096` chars (omitted as `None` if empty/whitespace).
2. **5-Second Burst Deduplication:**
   - Maintains a `Mutex<HashMap<DedupKey, Instant>>` keyed by `(source, media_item_id, session_id, hls_session_id, stage, error_code)`.
   - Sweeps entries older than `5s` on access; if a matching key is still within `5s`, returns `None` without writing duplicate rows or spamming SSE.
3. **Media Metadata Enrichment:**
   - When `media_item_id` is `Some(item_id)`, looks up `MediaItemRepository::get_by_id(item_id)`:
     - Populates `media_title` (`item.metadata.title`) if `entry.media_title` is `None`.
     - Appends a compact technical summary (`file=<path> | container=<c> | video=<v> | audio=<a> | resolution=<r>`) to `details` if not already present (respecting the 4,096-char cap).
4. **Structured Logging, Persistence & SSE Broadcast:**
   - Emits `tracing::error!` (for `PlaybackErrorSeverity::Error`) or `tracing::warn!` (for `PlaybackErrorSeverity::Warning`) with structured fields (`source`, `error_code`, `stage`, `delivery_mode`, `media_item_id`, `media_title`, `client_name`, `driver`, `user`, `position_seconds`, `target_seconds`, `message`).
   - Persists via `PlaybackErrorRepository::insert_and_prune(&entry, 500)`. If SQLite fails, logs `tracing::error!` and returns `None` without failing the caller.
   - Publishes `SystemEvent::PlaybackError(record.clone())` to `EventBus`.

### 3.4 REST API Endpoints

| Method & Path | Auth | Behavior |
|---|---|---|
| `POST /api/v1/playback/errors` | `AuthUser` | Accepts `ClientPlaybackErrorRequest`, sets `source = Client`, `user_id = Some(user.id)`, `username = Some(user.username)`. Returns `201 Created` (`Json<PlaybackErrorRecord>`) when recorded, or `202 Accepted` (`{"deduplicated": true}`) when suppressed by the 5s burst window. |
| `GET /api/v1/system/playback-errors` | `RequireAdmin` | Query params: `limit` (optional, default `100`, max `500`), `severity` (`error` \| `warning`), `source` (`client` \| `server`). Returns `200 OK` `{"items": Vec<PlaybackErrorRecord>}`. |
| `DELETE /api/v1/system/playback-errors` | `RequireAdmin` | Clears all stored playback errors via `PlaybackErrorService::clear_all()`. Returns `200 OK` `{"deleted": usize}`. |

#### `ClientPlaybackErrorRequest` Payload
```json
{
  "severity": "warning",
  "client_name": "Tizen TV",
  "driver": "Tizen AVPlay",
  "media_item_id": 42,
  "media_title": "Inception",
  "session_id": "9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d",
  "hls_session_id": null,
  "stage": "seek",
  "delivery_mode": "direct",
  "position_seconds": 135,
  "target_seconds": 1840,
  "error_code": "DIRECT_SEEK_HLS_FALLBACK",
  "message": "Direct Play seek to 1840s failed; switching to HLS transcode",
  "details": "video=hevc | audio=eac3 | container=mkv"
}
```

### 3.5 Server Stream & HLS Instrumentation

1. **HLS Routes (`crates/kadr-server/src/api/hls_routes.rs` & `streaming/hls/session.rs`):**
   - Store `start_time_secs: f64` and `media_item_id: i64` on `HlsSession` when created in `HlsSessionManager::create_session` so downstream playlist/segment handlers retain item & seek context.
   - Extract `Option<AuthUser>` on `get_master_playlist`, `get_media_playlist`, and `get_segment` (non-breaking since `AuthUser` implements `OptionalFromRequestParts`, capturing user identity whenever `?token=` or `Authorization` is supplied).
   - Stage derivation:
     - `get_master_playlist`: `Seek` if `start_time > 0.0`, else `Start` (`target_seconds = Some(start_time as i64)` when `> 0.0`).
     - `get_media_playlist`: `Seek` if `session.start_time_secs > 0.0`, else `Start`.
     - `get_segment`: `Seek` if `segment == "segment_0000.ts"` and `session.start_time_secs > 0.0`, `Start` if `segment == "segment_0000.ts"`, else `Midstream`.
   - Recorded server events (`source = Server`, `delivery_mode = Hls`, `driver = Some("ffmpeg")`):
     - `HLS_FILE_MISSING` (`error`, HTTP `404`): `!item.file_path.exists()`.
     - `FFMPEG_SPAWN_FAILED` (`error`, HTTP `500`): `HlsError::SpawnFailed(msg)`.
     - `FFMPEG_EXITED` (`error`, HTTP `502`): `HlsError::TranscodeFailed(stderr)` — attaches the 4 KB `ffmpeg` `stderr` tail in `details`.
     - `HLS_TIMEOUT` (`error`, HTTP `504`): `HlsError::Timeout` waiting for `playlist.m3u8` or `segment_XXXX.ts`.

2. **Direct Stream Handler (`crates/kadr-server/src/streaming/handler.rs`):**
   - Extract `Option<AuthUser>` and `Extension<Arc<PlaybackErrorService>>`.
   - Stage derivation: `Start` when `Range` starts at byte `0` (or no `Range` header), `Seek` when `Range` requests a non-zero start byte offset.
   - Recorded server events (`source = Server`, `delivery_mode = Direct`, `driver = Some("direct-stream")`):
     - `STREAM_FILE_MISSING` (`error`, HTTP `404`): `!item.file_path.exists()`.
     - `STREAM_IO_ERROR` (`error`, HTTP `500`): `File::open`, `file.metadata()`, or `file.seek()` failure.
     - `STREAM_RANGE_UNSATISFIABLE` (`warning`, HTTP `416`): byte range start `>= file_size` or `start > end`.

---

## 4. Client Reporting Architecture

### 4.1 Samsung Tizen TV (`kadr-tizenos`)

1. **API Helper (`src/api/playback.ts`):**
   - Add `PlaybackErrorReport` interface and `reportPlaybackError(serverUrl: string, token: string, report: PlaybackErrorReport): Promise<void>`.
   - Uses `fetch(`${cleanUrl}/api/v1/playback/errors`, ...)` with `.catch(() => {})` so network or server errors never reject or affect playback state.

2. **`PlayerScreen.tsx` Integration:**
   - Maintain `reportedErrorKeysRef = useRef<Set<string>>(new Set())` cleared whenever `itemId` changes. Dedup key: `${report.error_code}:${report.stage}:${report.delivery_mode}:${report.target_seconds ?? ''}`.
   - Helper `emitPlaybackIssue(...)` gathers:
     - `client_name`: `'Tizen TV'` (or `'Tizen Web Harness'` when `isBrowserEnv` is true)
     - `driver`: `driver.name` (`'Tizen AVPlay'` or `'HTML5 Video'`)
     - `media_item_id`: numeric `itemId` (skipped if non-numeric)
     - `media_title`: `title`
     - `session_id`: `sessionManager.getSessionId()` (exposed via getter on `SessionManager`)
     - `hls_session_id`: `activeHlsSessionId`
     - `delivery_mode`: `isHls ? 'hls' : 'direct'`
     - `stage`: `'seek'` when `targetSeekMsRef.current !== null || hlsSeekOffsetMsRef.current !== null`, `'start'` when `!hasPlayedCurrentStream && !hasStartedPlaybackRef.current`, else `'midstream'`
     - `position_seconds`: `Math.floor(positionMsRef.current / 1000)`
     - `target_seconds`: `Math.floor((targetSeekMsRef.current ?? hlsSeekOffsetMsRef.current) / 1000)` when seeking, else `undefined`
     - `details`: codec/container summary from `technicalInfoRef.current` + sanitized stream path (stripping `?token=...` query secrets!).
   - **Reported Events:**
     - `DIRECT_SEEK_HLS_FALLBACK` (`warning`, `stage: 'seek'`): Inside `driver.onSeekFailure` when Direct Play seek fails at `failedTargetMs` and switches to HLS.
     - `HLS_TO_DIRECT_FALLBACK` (`warning`): Inside `probeStream` (lines 2034–2058) and `driver.onError` (lines 1904–1913) when HLS fails before first frame and switches to Direct Play.
     - `DRIVER_INIT_FAILED` (`error`): Inside `handleInitError`.
     - `DRIVER_ERROR` (`error`): Terminal branch of `driver.onError`.
     - `BUFFER_WATCHDOG_TIMEOUT` (`error`): Inside the 10-second `bufferWatchdog` timeout.
     - `STREAM_PROBE_FAILED` (`error`): Terminal branches of `probeStream` (`404`, non-OK status without fallback, or network `catch`).

### 4.2 Web Cinema Player (`kadr/web`)

1. **API Client & Types (`web/src/types/index.ts`, `web/src/api/client.ts`):**
   - Add `PlaybackErrorRecord`, `PlaybackErrorReport`, `PlaybackErrorSeverity`, `PlaybackErrorSource`, `PlaybackErrorStage`, `PlaybackDeliveryMode`, and extend `SystemEvent` union with `{ type: 'playback:error'; payload: PlaybackErrorRecord }`.
   - Add `api.reportPlaybackError(report)` (fire-and-forget `.catch(() => {})`), `api.getPlaybackErrors(params?)`, and `api.clearPlaybackErrors()`.

2. **`useHlsPlayback.ts` & `CinemaPlayer.tsx`:**
   - Pass an optional `onPlaybackIssue?: (issue: WebPlaybackIssue) => void` callback into `useHlsPlayback`, wired by `CinemaPlayer.tsx` (which attaches `session_id: sessionIdRef.current`, `media_title: itemDetails?.card?.title`, codec details, and deduplicates per `itemId`).
   - Track recent seek intent in `useHlsPlayback` (`lastSeekTargetRef` with a 5-second window) so failures immediately following `seekTo(targetSeconds)` report `stage: 'seek'` and `target_seconds`.
   - Attach `hls.on(HlsCtor.Events.ERROR, (_evt, data) => ...)` in `useHlsPlayback.ts`:
     - Ignore non-fatal `hls.js` events (`!data.fatal`).
     - On first fatal `HlsCtor.ErrorTypes.MEDIA_ERROR`, invoke `hls.recoverMediaError()` once and emit `HLS_JS_MEDIA_RECOVERED` (`warning`).
     - On subsequent fatal `MEDIA_ERROR` or any other fatal `hls.js` error (`NETWORK_ERROR`, `OTHER_ERROR`), emit `HLS_JS_FATAL_ERROR` (`error`) with `data.details` / HTTP response code in `details`.
   - In `handleVideoError`:
     - When `!decision.useHls && !effectiveForceHls` (switching Direct Play $\rightarrow$ HLS), emit `DIRECT_TO_HLS_FALLBACK` (`warning`).
     - When already in HLS mode (`decision.useHls || effectiveForceHls`), emit `VIDEO_ELEMENT_ERROR` (`error`) with `HTMLMediaElement.error?.code` and `.message`.

---

## 5. Web Telemetry UI (`kadr/web/src/components/telemetry/TelemetryDashboard.tsx`)

Add a **Playback Diagnostics** card directly above the **Live SSE Event Feed**:
- **Data Loading:**
  - Calls `api.getPlaybackErrors({ limit: 100 })` on mount and alongside `fetchTelemetry()` when clicking **Refresh Metrics**.
  - Listens for `playback:error` on `/api/v1/events`:
    1. Prepends incoming `PlaybackErrorRecord` to the Playback Diagnostics state (deduplicated by `id`, capped at 100 in UI state).
    2. Appends to the **Live SSE Event Feed** with a styled `playback:error` pill (`AlertTriangle` icon) and concise summary (`ERROR • FFMPEG_EXITED • Inception (#42) @ seek`).
- **Controls:**
  - Client-side severity filter tabs: **All**, **Errors**, **Warnings** showing counts from loaded items.
  - **Clear Logs** button calling `api.clearPlaybackErrors()` and emptying the displayed list.
- **Row Layout:**
  - Severity badge (`ERROR` in `bg-cta/15 text-cta border-cta/30`; `WARNING` in `bg-highlight/15 text-highlight border-highlight/30`) + monospaced `error_code`.
  - Media label (`media_title` + `#media_item_id`), stage & delivery pill (`seek • direct`, `start • hls`, `midstream • hls`), and formatted position/target (`02:15 → 30:40` or `@ 02:15`).
  - Origin metadata (`Tizen TV • Tizen AVPlay`, `Web • hls.js`, or `Server • ffmpeg`), optional username, and timestamp.
  - Human-readable `message` and, when `details` is non-empty, a **Details** toggle button that expands a scrollable monospaced `<pre>` block (`max-h-48 overflow-auto`).

---

## 6. Security & Privacy Considerations

- **Token Sanitization:** Client error reports MUST strip `?token=...` query parameters from any URL included in `details` or `message` before sending or logging.
- **Auth Boundaries:** Any authenticated user profile (`AuthUser`) can submit `POST /api/v1/playback/errors` so non-admin family profiles on TVs report errors properly, while reading (`GET /api/v1/system/playback-errors`) and clearing (`DELETE /api/v1/system/playback-errors`) require `RequireAdmin`. Note that `/api/v1/events` is the existing LAN SSE bus; `PlaybackErrorRecord` never contains tokens, PINs, or credentials.

---

## 7. Testing Strategy

1. **`kadr` Rust Workspace (`cargo test --workspace`):**
   - `kadr-storage`: Migration `017` schema test, `insert_and_prune` 500-row cap verification, `severity`/`source` filtering, and `clear_all`.
   - `kadr-server`:
     - `PlaybackErrorService` unit tests for UTF-8 boundary truncation, 5-second burst deduplication, `media_title` lookup, and `SystemEvent::PlaybackError` broadcast.
     - API integration tests for `POST /api/v1/playback/errors` (member auth `201`, burst dedup `202`, unauthenticated `401`), `GET /api/v1/system/playback-errors` (admin `200`, non-admin `403`), and `DELETE /api/v1/system/playback-errors`.
     - Stream & HLS route tests verifying that a `404` missing file on `/api/v1/stream/{id}` and a failed `ffmpeg` spawn/transcode on `/api/v1/media/{id}/hls/master.m3u8` automatically persist server error rows.
2. **`kadr/web` (`npm --prefix web test` & `npm --prefix web run build`):**
   - `useHlsPlayback` / `CinemaPlayer` tests verifying `DIRECT_TO_HLS_FALLBACK`, `HLS_JS_MEDIA_RECOVERED`, and `HLS_JS_FATAL_ERROR` reports.
   - `TelemetryDashboard.test.tsx` tests verifying Playback Diagnostics rendering, `All`/`Errors`/`Warnings` filter tabs, expandable `details` drawer, `Clear Logs` action, and live `playback:error` SSE handling.
3. **`kadr-tizenos` (`npm test`, `! grep -rn "gap-" src/`, & `npm run build`):**
   - `playback.ts` unit test for `reportPlaybackError` payload + network error swallowing + token query stripping.
   - `PlayerScreen` unit tests verifying `DIRECT_SEEK_HLS_FALLBACK`, `HLS_TO_DIRECT_FALLBACK`, `BUFFER_WATCHDOG_TIMEOUT`, and `DRIVER_ERROR` reporting with accurate `stage` (`start` vs `seek` vs `midstream`) and per-item deduplication.
