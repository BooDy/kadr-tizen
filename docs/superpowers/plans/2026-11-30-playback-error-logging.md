# Playback & Seek Error Logging Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Record, store, stream, and display both client-reported and server-detected video playback/seek errors and silent fallbacks across `kadr` (Rust server), `kadr/web` (Web player + Admin Telemetry UI), and `kadr-tizenos` (Samsung Tizen TV client).

**Architecture:** Introduce a ring-buffered SQLite table (`playback_errors`, capped at 500 rows) and a unified `PlaybackErrorService` in `kadr-server` that bounds UTF-8 strings, deduplicates 5-second bursts, resolves media titles/codec details, emits structured `tracing::error!` / `tracing::warn!` logs, writes to SQLite, and broadcasts `SystemEvent::PlaybackError` (`playback:error`) over SSE. Instrument server Direct-Stream & HLS failure paths, wire fire-and-forget client error/fallback reporting in `kadr/web` and `kadr-tizenos`, and render a live **Playback Diagnostics** panel in `TelemetryDashboard.tsx`.

**Tech Stack:** Rust (`axum`, `rusqlite`, `rusqlite_migration`, `deadpool-sqlite`, `serde`, `tracing`, `tokio`), React 18/19 + TypeScript + Tailwind CSS (`kadr/web` & `kadr-tizenos`), Vitest + Testing Library.

## Global Constraints

- **Two Git Repositories:**
  - Server + Web SPA: `/home/boody/work/personal/kadr`
  - Samsung Tizen TV Client: `/home/boody/work/personal/kadr-tizenos`
- **SQLite Retention Cap:** Prune `playback_errors` atomically inside `insert_and_prune` to at most **500** newest rows (`ORDER BY id DESC LIMIT 500`). Omit foreign-key cascade on `media_item_id` so diagnostic logs survive item deletion.
- **UTF-8 String Bounds:** Truncate on character boundaries (`char_indices`), never raw byte slices: `client_name`/`driver`/`error_code`/`session_id`/`hls_session_id`/`user_id`/`username` ≤ `128` chars, `media_title` ≤ `256` chars, `message` ≤ `512` chars, `details` ≤ `4096` chars.
- **Token Sanitization:** Never store or transmit raw JWTs or unlock tokens (`?token=...`, `?unlock_token=...`, `?unlocked=...`) in `message` or `details`; redact them to `[REDACTED]`.
- **Non-Blocking Telemetry:** Error reporting on both clients and server must never block, delay, or throw into playback, fallback, or retry flows.
- **Tizen Chromium 69 Compatibility (`kadr-tizenos`):** Never use CSS flex/grid `gap-*` classes in `kadr-tizenos/src/` (`! grep -rn "gap-" src/` must exit `0`), and `npm run build` (`chrome69` target) must succeed cleanly.
- **Vitest Invocation in `kadr-tizenos`:** `package.json` already defines `"test": "vitest run"`; run single test files with `npx vitest run <path>` (do not pass duplicate `-- --run`).

---

## File Structure

### Repository 1: `/home/boody/work/personal/kadr`
- Modify: `crates/kadr-core/src/events.rs` — Add `PlaybackErrorSeverity`, `PlaybackErrorSource`, `PlaybackErrorStage`, `PlaybackDeliveryMode`, `PlaybackErrorRecord`, `NewPlaybackError`, and `SystemEvent::PlaybackError`.
- Create: `crates/kadr-storage/src/migrations/017_playback_errors.sql` — Create `playback_errors` table and `(id DESC)` / `(severity, id DESC)` indexes.
- Modify: `crates/kadr-storage/src/migrations.rs` — Register migration `017_playback_errors.sql`.
- Create: `crates/kadr-storage/src/repos/playback_error_repo.rs` — Implement `PlaybackErrorRepository` (`insert_and_prune`, `list`, `clear_all`).
- Modify: `crates/kadr-storage/src/repos/mod.rs` — Export `PlaybackErrorRepository`.
- Create: `crates/kadr-server/src/playback/errors.rs` — Implement `PlaybackErrorService` + REST handlers (`report_client_playback_error`, `list_playback_errors`, `clear_playback_errors`) + token redaction & UTF-8 truncation helpers.
- Modify: `crates/kadr-server/src/playback/mod.rs` — Export `errors` module and handlers/service.
- Modify: `crates/kadr-server/src/api/mod.rs` — Mount `POST /api/v1/playback/errors`, `GET /api/v1/system/playback-errors`, `DELETE /api/v1/system/playback-errors`, and inject `Arc<PlaybackErrorService>` in router & fallback middleware.
- Modify: `crates/kadr-server/src/streaming/handler.rs` — Record `STREAM_FILE_MISSING` (`404`), `STREAM_IO_ERROR` (`500`), and `STREAM_RANGE_UNSATISFIABLE` (`416` warning) via `PlaybackErrorService`.
- Modify: `crates/kadr-server/src/api/hls_routes.rs` — Record `HLS_FILE_MISSING` (`404`), `FFMPEG_SPAWN_FAILED` (`500`), `FFMPEG_EXITED` (`500`, including `ffmpeg` `stderr` diagnostics), and `HLS_TIMEOUT` (`504`) via `PlaybackErrorService`.
- Modify: `web/src/types/index.ts` — Add playback error TypeScript types and `playback:error` variant on `SystemEvent`.
- Modify: `web/src/api/client.ts` — Add `sanitizeDiagnosticText`, `reportPlaybackError`, `getPlaybackErrors`, and `clearPlaybackErrors`.
- Modify: `web/src/player/useHlsPlayback.ts` — Track seek intent & playback state, attach `Hls.Events.ERROR` handler with single `recoverMediaError()` retry, and invoke optional `onPlaybackIssue` for `DIRECT_TO_HLS_FALLBACK`, `VIDEO_ELEMENT_ERROR`, `HLS_JS_MEDIA_RECOVERED`, and `HLS_JS_FATAL_ERROR`.
- Modify: `web/src/components/player/CinemaPlayer.tsx` — Wire `onPlaybackIssue` from `useHlsPlayback` to `api.reportPlaybackError` with per-item deduplication, `session_id`, `media_title`, and codec summary.
- Modify: `web/src/player/useHlsPlayback.test.tsx` — Add unit tests for `DIRECT_TO_HLS_FALLBACK`, `HLS_JS_MEDIA_RECOVERED`, `HLS_JS_FATAL_ERROR`, and seek-stage tagging.
- Modify: `web/src/components/telemetry/TelemetryDashboard.tsx` — Add **Playback Diagnostics** panel (`All`/`Errors`/`Warnings` filters, expandable `<pre>` details, `Clear Logs` button) and live `playback:error` SSE handling.
- Modify: `web/src/components/telemetry/TelemetryDashboard.test.tsx` — Add tests for Playback Diagnostics rendering, severity filtering, details toggle, `Clear Logs`, and live `playback:error` SSE prepend.

### Repository 2: `/home/boody/work/personal/kadr-tizenos`
- Modify: `src/api/playback.ts` — Add `PlaybackErrorReport`, `sanitizeDiagnosticText`, and fire-and-forget `reportPlaybackError`.
- Modify: `src/screens/PlayerScreen.tsx` — Add per-item deduplicated `emitPlaybackIssue` helper and instrument `DIRECT_SEEK_HLS_FALLBACK`, `HLS_TO_DIRECT_FALLBACK`, `DRIVER_INIT_FAILED`, `DRIVER_ERROR`, `BUFFER_WATCHDOG_TIMEOUT`, and terminal `STREAM_PROBE_FAILED`.
- Create: `tests/screens/PlayerScreen.playbackErrorLogging.test.tsx` — Test start/seek/midstream stage detection, fallback warnings, terminal errors, token redaction, and deduplication.

---

### Task 1: Domain Models, SQLite Migration `017`, & `PlaybackErrorRepository` (`kadr-core` + `kadr-storage`)

**Working Directory:** `/home/boody/work/personal/kadr`

**Files:**
- Modify: `/home/boody/work/personal/kadr/crates/kadr-core/src/events.rs`
- Create: `/home/boody/work/personal/kadr/crates/kadr-storage/src/migrations/017_playback_errors.sql`
- Modify: `/home/boody/work/personal/kadr/crates/kadr-storage/src/migrations.rs`
- Create: `/home/boody/work/personal/kadr/crates/kadr-storage/src/repos/playback_error_repo.rs`
- Modify: `/home/boody/work/personal/kadr/crates/kadr-storage/src/repos/mod.rs`

**Interfaces:**
- Consumes: `deadpool_sqlite::Pool`, `crate::error::Result` in `kadr-storage`.
- Produces:
  - In `kadr_core::events`:
    - `PlaybackErrorSeverity` (`Error`, `Warning`, with `as_str(&self) -> &'static str` & `from_str_opt(&str) -> Option<Self>`)
    - `PlaybackErrorSource` (`Client`, `Server`, with `as_str` & `from_str_opt`)
    - `PlaybackErrorStage` (`Start`, `Seek`, `Midstream`, with `as_str` & `from_str_opt`)
    - `PlaybackDeliveryMode` (`Direct`, `Hls`, with `as_str` & `from_str_opt`)
    - `PlaybackErrorRecord` & `NewPlaybackError`
    - `SystemEvent::PlaybackError(PlaybackErrorRecord)` (`event_type() -> "playback:error"`)
  - In `kadr_storage::repos`:
    - `PlaybackErrorRepository::new(pool: Pool) -> Self`
    - `PlaybackErrorRepository::insert_and_prune(&self, entry: &NewPlaybackError, max_rows: usize) -> Result<PlaybackErrorRecord>`
    - `PlaybackErrorRepository::list(&self, severity: Option<PlaybackErrorSeverity>, source: Option<PlaybackErrorSource>, limit: usize) -> Result<Vec<PlaybackErrorRecord>>`
    - `PlaybackErrorRepository::clear_all(&self) -> Result<usize>`

- [ ] **Step 1: Write failing tests in `kadr-core` and `kadr-storage`**

Add unit tests at the bottom of `crates/kadr-core/src/events.rs`:

```rust
#[cfg(test)]
mod playback_error_event_tests {
    use super::*;

    #[test]
    fn serializes_playback_error_system_event() {
        let rec = PlaybackErrorRecord {
            id: 7,
            created_at: 1_700_000_123,
            severity: PlaybackErrorSeverity::Warning,
            source: PlaybackErrorSource::Client,
            client_name: Some("Tizen TV".to_string()),
            driver: Some("Tizen AVPlay".to_string()),
            user_id: Some("u1".to_string()),
            username: Some("boody".to_string()),
            media_item_id: Some(42),
            media_title: Some("Inception".to_string()),
            session_id: Some("sess-1".to_string()),
            hls_session_id: None,
            stage: PlaybackErrorStage::Seek,
            delivery_mode: PlaybackDeliveryMode::Direct,
            position_seconds: Some(120),
            target_seconds: Some(1800),
            error_code: "DIRECT_SEEK_HLS_FALLBACK".to_string(),
            message: "Direct Play seek failed; switching to HLS".to_string(),
            details: Some("video=hevc".to_string()),
        };

        let event = SystemEvent::PlaybackError(rec.clone());
        assert_eq!(event.event_type(), "playback:error");

        let json = serde_json::to_string(&event).unwrap();
        assert!(json.contains("\"type\":\"playback:error\""));
        let roundtrip: SystemEvent = serde_json::from_str(&json).unwrap();
        assert_eq!(roundtrip, SystemEvent::PlaybackError(rec));
    }
}
```

Create `crates/kadr-storage/src/repos/playback_error_repo.rs` with unit tests first (and minimal stub signatures or full test module):

```rust
#[cfg(test)]
mod tests {
    use super::*;
    use crate::pool::{create_in_memory_pool, initialize_database};
    use kadr_core::events::{
        NewPlaybackError, PlaybackDeliveryMode, PlaybackErrorSeverity, PlaybackErrorSource,
        PlaybackErrorStage,
    };

    fn sample_entry(idx: i64, severity: PlaybackErrorSeverity, source: PlaybackErrorSource) -> NewPlaybackError {
        NewPlaybackError {
            created_at: 1_700_000_000 + idx,
            severity,
            source,
            client_name: Some("Tizen TV".to_string()),
            driver: Some("Tizen AVPlay".to_string()),
            user_id: Some("u1".to_string()),
            username: Some("boody".to_string()),
            media_item_id: Some(100 + idx),
            media_title: Some(format!("Movie {idx}")),
            session_id: Some(format!("sess-{idx}")),
            hls_session_id: None,
            stage: PlaybackErrorStage::Seek,
            delivery_mode: PlaybackDeliveryMode::Direct,
            position_seconds: Some(30),
            target_seconds: Some(600),
            error_code: format!("ERR_{idx}"),
            message: format!("Failure {idx}"),
            details: Some("codec=hevc".to_string()),
        }
    }

    #[tokio::test]
    async fn insert_list_filter_and_clear_work() {
        let pool = create_in_memory_pool().unwrap();
        initialize_database(&pool).await.unwrap();
        let repo = PlaybackErrorRepository::new(pool);

        let r1 = repo
            .insert_and_prune(
                &sample_entry(1, PlaybackErrorSeverity::Warning, PlaybackErrorSource::Client),
                500,
            )
            .await
            .unwrap();
        let r2 = repo
            .insert_and_prune(
                &sample_entry(2, PlaybackErrorSeverity::Error, PlaybackErrorSource::Server),
                500,
            )
            .await
            .unwrap();

        assert!(r2.id > r1.id);

        let all = repo.list(None, None, 100).await.unwrap();
        assert_eq!(all.len(), 2);
        assert_eq!(all[0].error_code, "ERR_2");
        assert_eq!(all[1].error_code, "ERR_1");

        let only_errors = repo
            .list(Some(PlaybackErrorSeverity::Error), None, 100)
            .await
            .unwrap();
        assert_eq!(only_errors.len(), 1);
        assert_eq!(only_errors[0].error_code, "ERR_2");

        let only_client = repo
            .list(None, Some(PlaybackErrorSource::Client), 100)
            .await
            .unwrap();
        assert_eq!(only_client.len(), 1);
        assert_eq!(only_client[0].error_code, "ERR_1");

        let deleted = repo.clear_all().await.unwrap();
        assert_eq!(deleted, 2);
        assert!(repo.list(None, None, 100).await.unwrap().is_empty());
    }

    #[tokio::test]
    async fn insert_and_prune_enforces_ring_buffer_cap() {
        let pool = create_in_memory_pool().unwrap();
        initialize_database(&pool).await.unwrap();
        let repo = PlaybackErrorRepository::new(pool);

        for i in 1..=8 {
            repo.insert_and_prune(
                &sample_entry(i, PlaybackErrorSeverity::Error, PlaybackErrorSource::Client),
                5,
            )
            .await
            .unwrap();
        }

        let remaining = repo.list(None, None, 100).await.unwrap();
        assert_eq!(remaining.len(), 5);
        assert_eq!(remaining[0].error_code, "ERR_8");
        assert_eq!(remaining[4].error_code, "ERR_4");
    }
}
```

- [ ] **Step 2: Run tests to verify failure**

Run in `/home/boody/work/personal/kadr`:
`cargo test -p kadr-core playback_error_event_tests`
Expected: FAIL (missing `PlaybackErrorRecord` and `SystemEvent::PlaybackError`).

- [ ] **Step 3: Implement domain types, SQL migration `017`, and `PlaybackErrorRepository`**

1. Update `/home/boody/work/personal/kadr/crates/kadr-core/src/events.rs` to add:

```rust
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum PlaybackErrorSeverity {
    Error,
    Warning,
}

impl PlaybackErrorSeverity {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Error => "error",
            Self::Warning => "warning",
        }
    }

    pub fn from_str_opt(s: &str) -> Option<Self> {
        match s.trim().to_ascii_lowercase().as_str() {
            "error" => Some(Self::Error),
            "warning" => Some(Self::Warning),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum PlaybackErrorSource {
    Client,
    Server,
}

impl PlaybackErrorSource {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Client => "client",
            Self::Server => "server",
        }
    }

    pub fn from_str_opt(s: &str) -> Option<Self> {
        match s.trim().to_ascii_lowercase().as_str() {
            "client" => Some(Self::Client),
            "server" => Some(Self::Server),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum PlaybackErrorStage {
    Start,
    Seek,
    Midstream,
}

impl PlaybackErrorStage {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Start => "start",
            Self::Seek => "seek",
            Self::Midstream => "midstream",
        }
    }

    pub fn from_str_opt(s: &str) -> Option<Self> {
        match s.trim().to_ascii_lowercase().as_str() {
            "start" => Some(Self::Start),
            "seek" => Some(Self::Seek),
            "midstream" => Some(Self::Midstream),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum PlaybackDeliveryMode {
    Direct,
    Hls,
}

impl PlaybackDeliveryMode {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Direct => "direct",
            Self::Hls => "hls",
        }
    }

    pub fn from_str_opt(s: &str) -> Option<Self> {
        match s.trim().to_ascii_lowercase().as_str() {
            "direct" => Some(Self::Direct),
            "hls" => Some(Self::Hls),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PlaybackErrorRecord {
    pub id: i64,
    pub created_at: i64,
    pub severity: PlaybackErrorSeverity,
    pub source: PlaybackErrorSource,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub client_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub driver: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub user_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub username: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub media_item_id: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub media_title: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub session_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hls_session_id: Option<String>,
    pub stage: PlaybackErrorStage,
    pub delivery_mode: PlaybackDeliveryMode,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub position_seconds: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target_seconds: Option<i64>,
    pub error_code: String,
    pub message: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub details: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct NewPlaybackError {
    pub created_at: i64,
    pub severity: PlaybackErrorSeverity,
    pub source: PlaybackErrorSource,
    pub client_name: Option<String>,
    pub driver: Option<String>,
    pub user_id: Option<String>,
    pub username: Option<String>,
    pub media_item_id: Option<i64>,
    pub media_title: Option<String>,
    pub session_id: Option<String>,
    pub hls_session_id: Option<String>,
    pub stage: PlaybackErrorStage,
    pub delivery_mode: PlaybackDeliveryMode,
    pub position_seconds: Option<i64>,
    pub target_seconds: Option<i64>,
    pub error_code: String,
    pub message: String,
    pub details: Option<String>,
}
```

Add variant `#[serde(rename = "playback:error")] PlaybackError(PlaybackErrorRecord),` to `SystemEvent` and `Self::PlaybackError(_) => "playback:error",` in `SystemEvent::event_type()`.

2. Create `/home/boody/work/personal/kadr/crates/kadr-storage/src/migrations/017_playback_errors.sql`:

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

Register `M::up(include_str!("migrations/017_playback_errors.sql")),` in `crates/kadr-storage/src/migrations.rs`.

3. Implement `/home/boody/work/personal/kadr/crates/kadr-storage/src/repos/playback_error_repo.rs`:

```rust
use crate::error::Result;
use deadpool_sqlite::Pool;
use kadr_core::events::{
    NewPlaybackError, PlaybackDeliveryMode, PlaybackErrorRecord, PlaybackErrorSeverity,
    PlaybackErrorSource, PlaybackErrorStage,
};
use rusqlite::params;

#[derive(Clone)]
pub struct PlaybackErrorRepository {
    pool: Pool,
}

fn map_playback_error_row(row: &rusqlite::Row) -> rusqlite::Result<PlaybackErrorRecord> {
    let severity_str: String = row.get(2)?;
    let source_str: String = row.get(3)?;
    let stage_str: String = row.get(12)?;
    let delivery_str: String = row.get(13)?;

    Ok(PlaybackErrorRecord {
        id: row.get(0)?,
        created_at: row.get(1)?,
        severity: PlaybackErrorSeverity::from_str_opt(&severity_str)
            .unwrap_or(PlaybackErrorSeverity::Error),
        source: PlaybackErrorSource::from_str_opt(&source_str)
            .unwrap_or(PlaybackErrorSource::Server),
        client_name: row.get(4)?,
        driver: row.get(5)?,
        user_id: row.get(6)?,
        username: row.get(7)?,
        media_item_id: row.get(8)?,
        media_title: row.get(9)?,
        session_id: row.get(10)?,
        hls_session_id: row.get(11)?,
        stage: PlaybackErrorStage::from_str_opt(&stage_str).unwrap_or(PlaybackErrorStage::Start),
        delivery_mode: PlaybackDeliveryMode::from_str_opt(&delivery_str)
            .unwrap_or(PlaybackDeliveryMode::Direct),
        position_seconds: row.get(14)?,
        target_seconds: row.get(15)?,
        error_code: row.get(16)?,
        message: row.get(17)?,
        details: row.get(18)?,
    })
}

impl PlaybackErrorRepository {
    pub fn new(pool: Pool) -> Self {
        Self { pool }
    }

    pub async fn insert_and_prune(
        &self,
        entry: &NewPlaybackError,
        max_rows: usize,
    ) -> Result<PlaybackErrorRecord> {
        let entry = entry.clone();
        let cap = max_rows.max(1) as i64;
        let conn = self.pool.get().await?;
        conn.interact(move |c| {
            let tx = c.unchecked_transaction()?;
            tx.execute(
                "INSERT INTO playback_errors (
                    created_at, severity, source, client_name, driver,
                    user_id, username, media_item_id, media_title,
                    session_id, hls_session_id, stage, delivery_mode,
                    position_seconds, target_seconds, error_code, message, details
                 ) VALUES (
                    ?1, ?2, ?3, ?4, ?5,
                    ?6, ?7, ?8, ?9,
                    ?10, ?11, ?12, ?13,
                    ?14, ?15, ?16, ?17, ?18
                 )",
                params![
                    entry.created_at,
                    entry.severity.as_str(),
                    entry.source.as_str(),
                    entry.client_name,
                    entry.driver,
                    entry.user_id,
                    entry.username,
                    entry.media_item_id,
                    entry.media_title,
                    entry.session_id,
                    entry.hls_session_id,
                    entry.stage.as_str(),
                    entry.delivery_mode.as_str(),
                    entry.position_seconds,
                    entry.target_seconds,
                    entry.error_code,
                    entry.message,
                    entry.details,
                ],
            )?;
            let id = tx.last_insert_rowid();
            tx.execute(
                "DELETE FROM playback_errors
                 WHERE id NOT IN (
                     SELECT id FROM playback_errors ORDER BY id DESC LIMIT ?1
                 )",
                params![cap],
            )?;
            tx.commit()?;

            Ok(PlaybackErrorRecord {
                id,
                created_at: entry.created_at,
                severity: entry.severity,
                source: entry.source,
                client_name: entry.client_name,
                driver: entry.driver,
                user_id: entry.user_id,
                username: entry.username,
                media_item_id: entry.media_item_id,
                media_title: entry.media_title,
                session_id: entry.session_id,
                hls_session_id: entry.hls_session_id,
                stage: entry.stage,
                delivery_mode: entry.delivery_mode,
                position_seconds: entry.position_seconds,
                target_seconds: entry.target_seconds,
                error_code: entry.error_code,
                message: entry.message,
                details: entry.details,
            })
        })
        .await?
    }

    pub async fn list(
        &self,
        severity: Option<PlaybackErrorSeverity>,
        source: Option<PlaybackErrorSource>,
        limit: usize,
    ) -> Result<Vec<PlaybackErrorRecord>> {
        let clamped_limit = limit.clamp(1, 500) as i64;
        let conn = self.pool.get().await?;
        conn.interact(move |c| {
            let mut clauses: Vec<&'static str> = Vec::new();
            let mut values: Vec<rusqlite::types::Value> = Vec::new();

            if let Some(sev) = severity {
                clauses.push("severity = ?");
                values.push(rusqlite::types::Value::Text(sev.as_str().to_string()));
            }
            if let Some(src) = source {
                clauses.push("source = ?");
                values.push(rusqlite::types::Value::Text(src.as_str().to_string()));
            }

            let where_sql = if clauses.is_empty() {
                String::new()
            } else {
                format!("WHERE {}", clauses.join(" AND "))
            };
            values.push(rusqlite::types::Value::Integer(clamped_limit));

            let sql = format!(
                "SELECT
                    id, created_at, severity, source, client_name, driver,
                    user_id, username, media_item_id, media_title,
                    session_id, hls_session_id, stage, delivery_mode,
                    position_seconds, target_seconds, error_code, message, details
                 FROM playback_errors
                 {where_sql}
                 ORDER BY id DESC
                 LIMIT ?"
            );
            let mut stmt = c.prepare(&sql)?;
            let rows = stmt.query_map(rusqlite::params_from_iter(values), map_playback_error_row)?;
            let mut out = Vec::new();
            for r in rows {
                out.push(r?);
            }
            Ok(out)
        })
        .await?
    }

    pub async fn clear_all(&self) -> Result<usize> {
        let conn = self.pool.get().await?;
        conn.interact(|c| {
            let deleted = c.execute("DELETE FROM playback_errors", [])?;
            Ok(deleted)
        })
        .await?
    }
}
```

Re-export `pub mod playback_error_repo;` and `pub use playback_error_repo::PlaybackErrorRepository;` in `crates/kadr-storage/src/repos/mod.rs`.

- [ ] **Step 4: Run tests to verify they pass**

Run in `/home/boody/work/personal/kadr`:
`cargo test -p kadr-core && cargo test -p kadr-storage`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
cd /home/boody/work/personal/kadr && git add crates/kadr-core/src/events.rs crates/kadr-storage/src/migrations/017_playback_errors.sql crates/kadr-storage/src/migrations.rs crates/kadr-storage/src/repos/playback_error_repo.rs crates/kadr-storage/src/repos/mod.rs && git commit -m "feat(storage): add playback_errors migration, domain types, and repository"
```

---

### Task 2: `PlaybackErrorService` & Playback Error REST Endpoints (`kadr-server`)

**Working Directory:** `/home/boody/work/personal/kadr`

**Files:**
- Create: `/home/boody/work/personal/kadr/crates/kadr-server/src/playback/errors.rs`
- Modify: `/home/boody/work/personal/kadr/crates/kadr-server/src/playback/mod.rs`
- Modify: `/home/boody/work/personal/kadr/crates/kadr-server/src/api/mod.rs`

**Interfaces:**
- Consumes: `PlaybackErrorRepository`, `MediaItemRepository`, `EventBus`, `AuthUser`, `RequireAdmin`.
- Produces:
  - `PlaybackErrorService::new(repo: PlaybackErrorRepository, media_repo: MediaItemRepository, event_bus: Arc<EventBus>) -> Self`
  - `PlaybackErrorService::record(&self, entry: NewPlaybackError) -> Option<PlaybackErrorRecord>`
  - `PlaybackErrorService::list(&self, severity: Option<PlaybackErrorSeverity>, source: Option<PlaybackErrorSource>, limit: usize) -> Result<Vec<PlaybackErrorRecord>, String>`
  - `PlaybackErrorService::clear_all(&self) -> Result<usize, String>`
  - `redact_query_tokens(input: &str) -> String`
  - `truncate_chars(input: &str, max_chars: usize) -> String`
  - HTTP Handlers:
    - `POST /api/v1/playback/errors` -> `report_client_playback_error` (`AuthUser`)
    - `GET /api/v1/system/playback-errors` -> `list_playback_errors` (`RequireAdmin`)
    - `DELETE /api/v1/system/playback-errors` -> `clear_playback_errors` (`RequireAdmin`)

- [ ] **Step 1: Write failing unit & router integration tests in `crates/kadr-server/src/playback/errors.rs`**

Include tests covering:
1. `truncate_chars` handles multi-byte UTF-8 (Arabic/emoji) safely without panicking and `redact_query_tokens` scrubs `token=...`, `unlock_token=...`, and `unlocked=...`.
2. `PlaybackErrorService::record` auto-resolves `media_title` + technical summary from `MediaItemRepository`, publishes `SystemEvent::PlaybackError` on `EventBus`, and deduplicates identical `(source, media_item_id, session_id, hls_session_id, stage, error_code)` calls within 5 seconds.
3. Router HTTP tests:
   - `POST /api/v1/playback/errors` returns `401` when unauthenticated, `201 Created` for a standard `UserRole::Standard` user, and `202 Accepted` (`{"deduplicated": true}`) on immediate duplicate.
   - `GET /api/v1/system/playback-errors` returns `403` for `UserRole::Standard` and `200 OK` (`{"items": [...]}`) for `UserRole::Admin` with `severity` & `source` query filtering.
   - `DELETE /api/v1/system/playback-errors` returns `403` for `UserRole::Standard` and `200 OK` (`{"deleted": 1}`) for `UserRole::Admin`.

- [ ] **Step 2: Run tests to verify failure**

Run in `/home/boody/work/personal/kadr`:
`cargo test -p kadr-server playback::errors`
Expected: FAIL (module/handlers not yet wired).

- [ ] **Step 3: Implement `PlaybackErrorService`, handlers, and router wiring**

1. Create `/home/boody/work/personal/kadr/crates/kadr-server/src/playback/errors.rs`:

```rust
use crate::auth::jwt::{AuthUser, RequireAdmin};
use crate::events::EventBus;
use axum::{
    extract::{Extension, Query},
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use kadr_core::events::{
    NewPlaybackError, PlaybackDeliveryMode, PlaybackErrorRecord, PlaybackErrorSeverity,
    PlaybackErrorSource, PlaybackErrorStage, SystemEvent,
};
use kadr_core::models::MediaItem;
use kadr_storage::repos::{MediaItemRepository, PlaybackErrorRepository};
use serde::Deserialize;
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

pub const PLAYBACK_ERROR_MAX_ROWS: usize = 500;
const DEDUP_WINDOW: Duration = Duration::from_secs(5);

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
struct DedupKey {
    source: PlaybackErrorSource,
    media_item_id: Option<i64>,
    session_id: Option<String>,
    hls_session_id: Option<String>,
    stage: PlaybackErrorStage,
    error_code: String,
}

pub fn truncate_chars(input: &str, max_chars: usize) -> String {
    if max_chars == 0 {
        return String::new();
    }
    match input.char_indices().nth(max_chars) {
        Some((byte_idx, _)) => input[..byte_idx].to_string(),
        None => input.to_string(),
    }
}

pub fn redact_query_tokens(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut rest = input;
    loop {
        let candidates = ["unlock_token=", "token=", "unlocked="];
        let earliest = candidates
            .iter()
            .filter_map(|pat| rest.find(pat).map(|idx| (idx, *pat)))
            .min_by_key(|(idx, pat)| (*idx, std::cmp::Reverse(pat.len())));
        let Some((idx, pat)) = earliest else {
            break;
        };
        let key_end = idx + pat.len();
        out.push_str(&rest[..key_end]);
        let after_key = &rest[key_end..];
        let val_end = after_key
            .find(|c: char| c == '&' || c.is_whitespace() || c == '"' || c == '\'' || c == '|')
            .unwrap_or(after_key.len());
        out.push_str("[REDACTED]");
        rest = &after_key[val_end..];
    }
    out.push_str(rest);
    out
}

fn clean_opt(val: Option<String>, max_chars: usize, redact: bool) -> Option<String> {
    let raw = val?;
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    let sanitized = if redact {
        redact_query_tokens(trimmed)
    } else {
        trimmed.to_string()
    };
    Some(truncate_chars(&sanitized, max_chars))
}

pub fn format_item_technical_summary(item: &MediaItem) -> String {
    let container = item.technical.container.as_deref().unwrap_or("unknown");
    let vcodec = item.technical.video_codec.as_deref().unwrap_or("none");
    let acodec = item.technical.audio_codec.as_deref().unwrap_or("none");
    let res = item.technical.resolution.as_deref().unwrap_or("unknown");
    format!(
        "file={} | container={} | video={} | audio={} | resolution={}",
        item.file_path.display(),
        container,
        vcodec,
        acodec,
        res
    )
}

pub struct PlaybackErrorService {
    repo: PlaybackErrorRepository,
    media_repo: MediaItemRepository,
    event_bus: Arc<EventBus>,
    dedup: Mutex<HashMap<DedupKey, Instant>>,
}

impl PlaybackErrorService {
    pub fn new(
        repo: PlaybackErrorRepository,
        media_repo: MediaItemRepository,
        event_bus: Arc<EventBus>,
    ) -> Self {
        Self {
            repo,
            media_repo,
            event_bus,
            dedup: Mutex::new(HashMap::new()),
        }
    }

    fn should_suppress(&self, key: DedupKey) -> bool {
        let now = Instant::now();
        let mut guard = self.dedup.lock().unwrap_or_else(|e| e.into_inner());
        guard.retain(|_, ts| now.duration_since(*ts) < DEDUP_WINDOW);
        if guard.contains_key(&key) {
            return true;
        }
        guard.insert(key, now);
        false
    }

    pub async fn record(&self, mut entry: NewPlaybackError) -> Option<PlaybackErrorRecord> {
        let now_unix = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_secs() as i64;
        if entry.created_at <= 0 {
            entry.created_at = now_unix;
        }

        entry.client_name = clean_opt(entry.client_name, 128, false);
        entry.driver = clean_opt(entry.driver, 128, false);
        entry.user_id = clean_opt(entry.user_id, 128, false);
        entry.username = clean_opt(entry.username, 128, false);
        entry.session_id = clean_opt(entry.session_id, 128, false);
        entry.hls_session_id = clean_opt(entry.hls_session_id, 128, false);
        entry.media_title = clean_opt(entry.media_title, 256, false);

        let normalized_code = entry.error_code.trim();
        entry.error_code = if normalized_code.is_empty() {
            "PLAYBACK_ERROR".to_string()
        } else {
            truncate_chars(normalized_code, 128)
        };

        let sanitized_msg = redact_query_tokens(entry.message.trim());
        entry.message = if sanitized_msg.is_empty() {
            entry.error_code.clone()
        } else {
            truncate_chars(&sanitized_msg, 512)
        };

        entry.details = clean_opt(entry.details, 4096, true);

        let dedup_key = DedupKey {
            source: entry.source,
            media_item_id: entry.media_item_id,
            session_id: entry.session_id.clone(),
            hls_session_id: entry.hls_session_id.clone(),
            stage: entry.stage,
            error_code: entry.error_code.clone(),
        };
        if self.should_suppress(dedup_key) {
            return None;
        }

        if let Some(item_id) = entry.media_item_id {
            if let Ok(Some(item)) = self.media_repo.get_by_id(item_id).await {
                if entry.media_title.is_none() && !item.metadata.title.trim().is_empty() {
                    entry.media_title = Some(truncate_chars(item.metadata.title.trim(), 256));
                }
                let tech_line = format_item_technical_summary(&item);
                let combined_details = match &entry.details {
                    Some(existing) if existing.contains("container=") || existing.contains("file=") => {
                        existing.clone()
                    }
                    Some(existing) => format!("{tech_line}\n{existing}"),
                    None => tech_line,
                };
                entry.details = Some(truncate_chars(&combined_details, 4096));
            }
        }

        match entry.severity {
            PlaybackErrorSeverity::Error => {
                tracing::error!(
                    source = entry.source.as_str(),
                    error_code = %entry.error_code,
                    stage = entry.stage.as_str(),
                    delivery_mode = entry.delivery_mode.as_str(),
                    media_item_id = ?entry.media_item_id,
                    media_title = ?entry.media_title,
                    client_name = ?entry.client_name,
                    driver = ?entry.driver,
                    username = ?entry.username,
                    position_seconds = ?entry.position_seconds,
                    target_seconds = ?entry.target_seconds,
                    message = %entry.message,
                    "Playback error recorded"
                );
            }
            PlaybackErrorSeverity::Warning => {
                tracing::warn!(
                    source = entry.source.as_str(),
                    error_code = %entry.error_code,
                    stage = entry.stage.as_str(),
                    delivery_mode = entry.delivery_mode.as_str(),
                    media_item_id = ?entry.media_item_id,
                    media_title = ?entry.media_title,
                    client_name = ?entry.client_name,
                    driver = ?entry.driver,
                    username = ?entry.username,
                    position_seconds = ?entry.position_seconds,
                    target_seconds = ?entry.target_seconds,
                    message = %entry.message,
                    "Playback fallback/warning recorded"
                );
            }
        }

        match self
            .repo
            .insert_and_prune(&entry, PLAYBACK_ERROR_MAX_ROWS)
            .await
        {
            Ok(record) => {
                self.event_bus
                    .publish(SystemEvent::PlaybackError(record.clone()));
                Some(record)
            }
            Err(err) => {
                tracing::error!(error = %err, "Failed to persist playback error to SQLite");
                None
            }
        }
    }

    pub async fn list(
        &self,
        severity: Option<PlaybackErrorSeverity>,
        source: Option<PlaybackErrorSource>,
        limit: usize,
    ) -> Result<Vec<PlaybackErrorRecord>, String> {
        self.repo
            .list(severity, source, limit)
            .await
            .map_err(|e| e.to_string())
    }

    pub async fn clear_all(&self) -> Result<usize, String> {
        self.repo.clear_all().await.map_err(|e| e.to_string())
    }
}

#[derive(Debug, Deserialize)]
pub struct ClientPlaybackErrorRequest {
    pub severity: Option<PlaybackErrorSeverity>,
    pub client_name: Option<String>,
    pub driver: Option<String>,
    pub media_item_id: Option<i64>,
    pub media_title: Option<String>,
    pub session_id: Option<String>,
    pub hls_session_id: Option<String>,
    pub stage: Option<PlaybackErrorStage>,
    pub delivery_mode: Option<PlaybackDeliveryMode>,
    pub position_seconds: Option<i64>,
    pub target_seconds: Option<i64>,
    pub error_code: String,
    pub message: String,
    pub details: Option<String>,
}

pub async fn report_client_playback_error(
    auth_user: AuthUser,
    Extension(service): Extension<Arc<PlaybackErrorService>>,
    Json(payload): Json<ClientPlaybackErrorRequest>,
) -> Response {
    let entry = NewPlaybackError {
        created_at: 0,
        severity: payload.severity.unwrap_or(PlaybackErrorSeverity::Error),
        source: PlaybackErrorSource::Client,
        client_name: payload.client_name.or_else(|| Some("Unknown Client".to_string())),
        driver: payload.driver,
        user_id: Some(auth_user.id),
        username: Some(auth_user.username),
        media_item_id: payload.media_item_id,
        media_title: payload.media_title,
        session_id: payload.session_id,
        hls_session_id: payload.hls_session_id,
        stage: payload.stage.unwrap_or(PlaybackErrorStage::Start),
        delivery_mode: payload.delivery_mode.unwrap_or(PlaybackDeliveryMode::Direct),
        position_seconds: payload.position_seconds,
        target_seconds: payload.target_seconds,
        error_code: payload.error_code,
        message: payload.message,
        details: payload.details,
    };

    match service.record(entry).await {
        Some(record) => (StatusCode::CREATED, Json(record)).into_response(),
        None => (
            StatusCode::ACCEPTED,
            Json(serde_json::json!({ "deduplicated": true })),
        )
            .into_response(),
    }
}

#[derive(Debug, Default, Deserialize)]
pub struct ListPlaybackErrorsQuery {
    pub limit: Option<usize>,
    pub severity: Option<String>,
    pub source: Option<String>,
}

pub async fn list_playback_errors(
    _admin: RequireAdmin,
    Query(query): Query<ListPlaybackErrorsQuery>,
    Extension(service): Extension<Arc<PlaybackErrorService>>,
) -> Response {
    let severity = query
        .severity
        .as_deref()
        .and_then(PlaybackErrorSeverity::from_str_opt);
    let source = query
        .source
        .as_deref()
        .and_then(PlaybackErrorSource::from_str_opt);
    let limit = query.limit.unwrap_or(100).clamp(1, 500);

    match service.list(severity, source, limit).await {
        Ok(items) => (StatusCode::OK, Json(serde_json::json!({ "items": items }))).into_response(),
        Err(err) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": err })),
        )
            .into_response(),
    }
}

pub async fn clear_playback_errors(
    _admin: RequireAdmin,
    Extension(service): Extension<Arc<PlaybackErrorService>>,
) -> Response {
    match service.clear_all().await {
        Ok(deleted) => (
            StatusCode::OK,
            Json(serde_json::json!({ "deleted": deleted })),
        )
            .into_response(),
        Err(err) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": err })),
        )
            .into_response(),
    }
}
```

2. Export `pub mod errors;` and `pub use errors::{clear_playback_errors, list_playback_errors, report_client_playback_error, PlaybackErrorService};` in `crates/kadr-server/src/playback/mod.rs`.

3. In `crates/kadr-server/src/api/mod.rs`:
   - Import `PlaybackErrorRepository` from `kadr_storage::repos`.
   - Instantiate `let playback_error_repo = PlaybackErrorRepository::new(media_repo.pool().clone());` and `let playback_error_service = Arc::new(crate::playback::PlaybackErrorService::new(playback_error_repo, media_repo.clone(), event_bus.clone()));`.
   - Register routes:
     - `.route("/api/v1/playback/errors", post(crate::playback::report_client_playback_error))`
     - `.route("/api/v1/system/playback-errors", get(crate::playback::list_playback_errors).delete(crate::playback::clear_playback_errors))`
   - Insert `default_playback_errors = playback_error_service.clone()` in the fallback middleware (lines 303–348) when `req.extensions().get::<Arc<crate::playback::PlaybackErrorService>>().is_none()`.

- [ ] **Step 4: Run tests to verify they pass**

Run in `/home/boody/work/personal/kadr`:
`cargo test -p kadr-server playback::errors`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
cd /home/boody/work/personal/kadr && git add crates/kadr-server/src/playback/errors.rs crates/kadr-server/src/playback/mod.rs crates/kadr-server/src/api/mod.rs && git commit -m "feat(server): add PlaybackErrorService and playback error REST endpoints"
```

---

### Task 3: Server Direct-Stream & HLS Error Instrumentation (`kadr-server`)

**Working Directory:** `/home/boody/work/personal/kadr`

**Files:**
- Modify: `/home/boody/work/personal/kadr/crates/kadr-server/src/streaming/handler.rs`
- Modify: `/home/boody/work/personal/kadr/crates/kadr-server/src/api/hls_routes.rs`

**Interfaces:**
- Consumes: `PlaybackErrorService`, `NewPlaybackError`, `PlaybackErrorSeverity`, `PlaybackErrorSource`, `PlaybackErrorStage`, `PlaybackDeliveryMode`, `AuthUser`.
- Produces: Automatic server-side `PlaybackErrorRecord` logging on:
  - Direct stream (`/api/v1/stream/{item_id}`):
    - `STREAM_FILE_MISSING` (`Error`, HTTP `404`)
    - `STREAM_IO_ERROR` (`Error`, HTTP `500` on metadata or `file.seek`)
    - `STREAM_RANGE_UNSATISFIABLE` (`Warning`, HTTP `416`)
  - HLS (`/api/v1/media/{item_id}/hls/master.m3u8` & `/api/v1/media/{item_id}/hls/sessions/{session_id}/{segment}`):
    - `HLS_FILE_MISSING` (`Error`, HTTP `404`)
    - `FFMPEG_SPAWN_FAILED` (`Error`, HTTP `500` on `HlsError::ProcessSpawn`)
    - `FFMPEG_EXITED` (`Error`, HTTP `500` on `HlsError::ProcessExited`, attaching `ffmpeg` `stderr` tail)
    - `HLS_TIMEOUT` (`Error`, HTTP `504` on `HlsError::Timeout`, attaching `session.stderr_diagnostics().await` if non-empty)

- [ ] **Step 1: Write failing integration tests in `streaming/handler.rs` and `api/hls_routes.rs`**

1. In `crates/kadr-server/src/streaming/handler.rs` (`#[cfg(test)] mod tests`), add async router tests verifying:
   - Requesting `GET /api/v1/stream/{id}` with `Range: bytes=1048576-` for an item whose `file_path` does not exist on disk returns `404` and records `STREAM_FILE_MISSING` (`source = Server`, `stage = Seek`, `delivery_mode = Direct`).
   - Requesting `GET /api/v1/stream/{id}` with `Range: bytes=99999999-` on an existing 16-byte file returns `416` and records `STREAM_RANGE_UNSATISFIABLE` (`severity = Warning`).

2. In `crates/kadr-server/src/api/hls_routes.rs` (`#[cfg(test)] mod tests`), add async router tests verifying:
   - Requesting `GET /api/v1/media/{id}/hls/master.m3u8?start_time=600` when `file_path` is missing returns `404` and records `HLS_FILE_MISSING` (`stage = Seek`, `target_seconds = Some(600)`, `delivery_mode = Hls`).
   - Requesting `GET /api/v1/media/{id}/hls/master.m3u8` when `ffmpeg_path` points to a non-existent binary (`/nonexistent/ffmpeg-missing`) returns `500` and records `FFMPEG_SPAWN_FAILED` (`source = Server`, `driver = Some("ffmpeg")`).

- [ ] **Step 2: Run tests to verify failure**

Run in `/home/boody/work/personal/kadr`:
`cargo test -p kadr-server streaming::handler::tests && cargo test -p kadr-server api::hls_routes::tests`
Expected: FAIL (no rows recorded in `PlaybackErrorService`).

- [ ] **Step 3: Instrument `streaming/handler.rs` and `api/hls_routes.rs`**

1. In `crates/kadr-server/src/streaming/handler.rs`:
   - Add `error_service: Option<Extension<Arc<crate::playback::PlaybackErrorService>>>,` to `stream_media_item`.
   - Derive `stage` from the `Range` header: if `headers.get(header::RANGE)` contains a non-zero start byte (e.g. `bytes=N-` where `N > 0`), `PlaybackErrorStage::Seek`, else `PlaybackErrorStage::Start`.
   - Record via helper `record_stream_issue(&error_service, &auth_user, &item, stage, severity, error_code, message, details).await` on:
     - `File::open` error -> `STREAM_FILE_MISSING` (`Error`)
     - `file.metadata()` error -> `STREAM_IO_ERROR` (`Error`)
     - `file.seek(...)` error -> `STREAM_IO_ERROR` (`Error`)
     - `RangeResult::Unsatisfiable` -> `STREAM_RANGE_UNSATISFIABLE` (`Warning`)

2. In `crates/kadr-server/src/api/hls_routes.rs`:
   - Add `error_service: Option<Extension<Arc<crate::playback::PlaybackErrorService>>>,` to `master_playlist` and `auth_user: Option<AuthUser>, error_service: Option<Extension<Arc<crate::playback::PlaybackErrorService>>>,` to `stream_segment`.
   - In `master_playlist`:
     - Derive `start_secs = query.start_time.unwrap_or(0.0)`; `stage = if start_secs > 0.0 { PlaybackErrorStage::Seek } else { PlaybackErrorStage::Start }`; `target_seconds = if start_secs > 0.0 { Some(start_secs as i64) } else { None }`.
     - When `!tokio::fs::try_exists(&item.file_path)`: record `HLS_FILE_MISSING` (`Error`).
     - On `get_or_create_session_for_source` error:
       - `HlsError::ProcessSpawn(e)` -> record `FFMPEG_SPAWN_FAILED` (`Error`, `details = Some(e.to_string())`)
       - `HlsError::ProcessExited(stderr)` -> record `FFMPEG_EXITED` (`Error`, `details = Some(stderr)`)
       - Other `err` (excluding `Disabled` / `CapacityExceeded`) -> record `HLS_SESSION_ERROR` (`Error`, `details = Some(err.to_string())`)
     - On `wait_for_playlist(&session, 15)` error:
       - `HlsError::Timeout(res)` -> grab `let diag = session.stderr_diagnostics().await;`, record `HLS_TIMEOUT` (`Error`, `hls_session_id = Some(session.session_id.clone())`, `details = (!diag.is_empty()).then_some(diag)`).
       - `HlsError::ProcessExited(stderr)` -> record `FFMPEG_EXITED` (`Error`, `hls_session_id = Some(session.session_id.clone())`, `details = Some(stderr)`).
       - Other `err` -> record `HLS_PLAYLIST_ERROR` (`Error`, `hls_session_id = Some(session.session_id.clone())`, `details = Some(err.to_string())`).
   - In `stream_segment`:
     - Derive `stage` from `seq` & `session.params.start_time`: if `seq == 0 && session.params.start_time > 0.0` -> `Seek`, else if `seq == 0` -> `Start`, else `Midstream`. `target_seconds = if session.params.start_time > 0.0 { Some(session.params.start_time as i64) } else { None }`.
     - On `wait_for_segment(&session, seq, 15)` error:
       - `HlsError::Timeout(res)` -> grab `let diag = session.stderr_diagnostics().await;`, record `HLS_TIMEOUT` (`Error`, `hls_session_id = Some(session.session_id.clone())`, `details = (!diag.is_empty()).then_some(diag)`).
       - `HlsError::ProcessExited(stderr)` -> record `FFMPEG_EXITED` (`Error`, `hls_session_id = Some(session.session_id.clone())`, `details = Some(stderr)`).
       - Other `err` -> record `HLS_SEGMENT_ERROR` (`Error`, `hls_session_id = Some(session.session_id.clone())`, `details = Some(err.to_string())`).

- [ ] **Step 4: Run tests across the full Rust workspace**

Run in `/home/boody/work/personal/kadr`:
`cargo test --workspace`
Expected: PASS (all crates and existing tests green).

- [ ] **Step 5: Commit**

```bash
cd /home/boody/work/personal/kadr && git add crates/kadr-server/src/streaming/handler.rs crates/kadr-server/src/api/hls_routes.rs && git commit -m "feat(streaming): record direct-stream and HLS server errors in PlaybackErrorService"
```

---

### Task 4: Web API Client, Types, & Cinema Player Error/Fallback Reporting (`kadr/web`)

**Working Directory:** `/home/boody/work/personal/kadr`

**Files:**
- Modify: `/home/boody/work/personal/kadr/web/src/types/index.ts`
- Modify: `/home/boody/work/personal/kadr/web/src/api/client.ts`
- Modify: `/home/boody/work/personal/kadr/web/src/player/useHlsPlayback.ts`
- Modify: `/home/boody/work/personal/kadr/web/src/components/player/CinemaPlayer.tsx`
- Modify: `/home/boody/work/personal/kadr/web/src/player/useHlsPlayback.test.tsx`

**Interfaces:**
- Consumes: `POST /api/v1/playback/errors`, `GET /api/v1/system/playback-errors`, `DELETE /api/v1/system/playback-errors`.
- Produces:
  - In `web/src/types/index.ts`:
    - `PlaybackErrorSeverity = 'error' | 'warning'`
    - `PlaybackErrorSource = 'client' | 'server'`
    - `PlaybackErrorStage = 'start' | 'seek' | 'midstream'`
    - `PlaybackDeliveryMode = 'direct' | 'hls'`
    - `PlaybackErrorRecord`
    - `PlaybackErrorReport`
    - `PlaybackErrorsQueryParams`
    - `SystemEvent` union extended with `| { type: 'playback:error'; payload: PlaybackErrorRecord } | { type: 'plugin:error'; payload: { plugin_id: string; message: string; timestamp: number } }`
  - In `web/src/api/client.ts`:
    - `sanitizeDiagnosticText(text: string): string`
    - `api.reportPlaybackError(report: PlaybackErrorReport): Promise<void>` (swallows errors silently, never triggers `this.logout()` on failure)
    - `api.getPlaybackErrors(params?: PlaybackErrorsQueryParams): Promise<{ items: PlaybackErrorRecord[] }>`
    - `api.clearPlaybackErrors(): Promise<{ deleted: number }>`
  - In `web/src/player/useHlsPlayback.ts`:
    - `WebPlaybackIssue` interface & optional `onPlaybackIssue?: (issue: WebPlaybackIssue) => void` in `UseHlsPlaybackParams`.

- [ ] **Step 1: Write failing tests in `web/src/player/useHlsPlayback.test.tsx`**

Extend `MockHls` in `web/src/player/useHlsPlayback.test.tsx` with `recoverMediaError = vi.fn();` and add test cases verifying:
1. Calling `handleVideoError(120)` while in Direct Play emits `onPlaybackIssue` with `error_code: 'DIRECT_TO_HLS_FALLBACK'`, `severity: 'warning'`, `delivery_mode: 'direct'`, and switches to HLS.
2. Calling `seekTo(900)` followed immediately by `handleVideoError(15)` tags `stage: 'seek'` and `target_seconds: 900`.
3. Triggering a fatal `Hls.Events.ERROR` with `type: 'mediaError'` calls `hls.recoverMediaError()` once and emits `HLS_JS_MEDIA_RECOVERED` (`severity: 'warning'`), whereas a second fatal `mediaError` (or fatal `networkError`) emits `HLS_JS_FATAL_ERROR` (`severity: 'error'`).
4. `sanitizeDiagnosticText` redacts `token=abc` and `unlock_token=xyz` to `[REDACTED]`.

- [ ] **Step 2: Run tests to verify failure**

Run in `/home/boody/work/personal/kadr`:
`npm --prefix web test -- src/player/useHlsPlayback.test.tsx`
Expected: FAIL (`onPlaybackIssue` / `sanitizeDiagnosticText` not yet implemented).

- [ ] **Step 3: Implement types, API client methods, `useHlsPlayback` issue hooks, and `CinemaPlayer` wiring**

1. Add types to `web/src/types/index.ts`:

```ts
export type PlaybackErrorSeverity = 'error' | 'warning';
export type PlaybackErrorSource = 'client' | 'server';
export type PlaybackErrorStage = 'start' | 'seek' | 'midstream';
export type PlaybackDeliveryMode = 'direct' | 'hls';

export interface PlaybackErrorRecord {
  id: number;
  created_at: number;
  severity: PlaybackErrorSeverity;
  source: PlaybackErrorSource;
  client_name?: string;
  driver?: string;
  user_id?: string;
  username?: string;
  media_item_id?: number;
  media_title?: string;
  session_id?: string;
  hls_session_id?: string;
  stage: PlaybackErrorStage;
  delivery_mode: PlaybackDeliveryMode;
  position_seconds?: number;
  target_seconds?: number;
  error_code: string;
  message: string;
  details?: string;
}

export interface PlaybackErrorReport {
  severity?: PlaybackErrorSeverity;
  client_name?: string;
  driver?: string;
  media_item_id?: number;
  media_title?: string;
  session_id?: string | null;
  hls_session_id?: string | null;
  stage?: PlaybackErrorStage;
  delivery_mode?: PlaybackDeliveryMode;
  position_seconds?: number;
  target_seconds?: number;
  error_code: string;
  message: string;
  details?: string;
}

export interface PlaybackErrorsQueryParams {
  limit?: number;
  severity?: PlaybackErrorSeverity;
  source?: PlaybackErrorSource;
}
```

And add `{ type: 'playback:error'; payload: PlaybackErrorRecord }` to `SystemEvent` in `web/src/types/index.ts`.

2. In `web/src/api/client.ts`:

```ts
export function sanitizeDiagnosticText(input: string): string {
  return input.replace(/((?:unlock_)?token|unlocked)=([^&\s"'|]+)/gi, '$1=[REDACTED]');
}
```

Add on `ApiClient`:

```ts
  public async reportPlaybackError(report: PlaybackErrorReport): Promise<void> {
    try {
      const token = this.getToken();
      if (!token || typeof fetch !== 'function') return;
      const sanitized: PlaybackErrorReport = {
        ...report,
        message: sanitizeDiagnosticText(report.message),
        details: report.details ? sanitizeDiagnosticText(report.details) : undefined,
      };
      await fetch(`${this.baseUrl}/api/v1/playback/errors`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(sanitized),
      });
    } catch {
      // Never disrupt playback on telemetry network failure
    }
  }

  public async getPlaybackErrors(
    params?: PlaybackErrorsQueryParams
  ): Promise<{ items: PlaybackErrorRecord[] }> {
    const query = new URLSearchParams();
    if (params?.limit !== undefined) query.set('limit', String(params.limit));
    if (params?.severity) query.set('severity', params.severity);
    if (params?.source) query.set('source', params.source);
    const qs = query.toString();
    return this.request<{ items: PlaybackErrorRecord[] }>(
      `/api/v1/system/playback-errors${qs ? `?${qs}` : ''}`
    );
  }

  public async clearPlaybackErrors(): Promise<{ deleted: number }> {
    return this.request<{ deleted: number }>('/api/v1/system/playback-errors', {
      method: 'DELETE',
    });
  }
```

3. In `web/src/player/useHlsPlayback.ts`:
   - Export `WebPlaybackIssue`:
     ```ts
     export interface WebPlaybackIssue {
       severity: PlaybackErrorSeverity;
       driver: string;
       hls_session_id?: string | null;
       stage: PlaybackErrorStage;
       delivery_mode: PlaybackDeliveryMode;
       position_seconds?: number;
       target_seconds?: number;
       error_code: string;
       message: string;
       details?: string;
     }
     ```
   - Track `hasPlayedRef = useRef(false)` (set `true` on video `'playing'` / `'timeupdate'` when `currentTime > 0`) and `recentSeekRef = useRef<{ targetSeconds: number; atMs: number } | null>(null)` (updated in `seekTo(targetSeconds)` for a 5-second window; reset on `itemId` change).
   - Helper `resolveStageAndTarget(fallbackStart?: number)` returns `stage: 'seek'` + `target_seconds` if `recentSeekRef.current && Date.now() - recentSeekRef.current.atMs < 5000`, else `stage: hasPlayedRef.current ? 'midstream' : 'start'`.
   - In the `hls.js` setup block:
     - Track `let mediaRecoveryAttempted = false;` per `Hls` instance.
     - Attach `hls.on(HlsCtor.Events.ERROR, (_evt, data) => { ... })`:
       - If `!data?.fatal || cancelled`, return.
       - Extract `hlsSid = activeHlsSessionRef.current?.sessionId ?? null`.
       - If `data.type === HlsCtor.ErrorTypes.MEDIA_ERROR && !mediaRecoveryAttempted && typeof hls.recoverMediaError === 'function'`:
         - `mediaRecoveryAttempted = true; hls.recoverMediaError();`
         - Emit `HLS_JS_MEDIA_RECOVERED` (`severity: 'warning'`, `driver: 'hls.js'`, `delivery_mode: 'hls'`).
         - Return.
       - Otherwise emit `HLS_JS_FATAL_ERROR` (`severity: 'error'`, `driver: 'hls.js'`, `delivery_mode: 'hls'`, `details: sanitizeDiagnosticText(\`type=\${data.type ?? 'unknown'} | details=\${data.details ?? 'unknown'}\${data.response?.code ? \` | http=\${data.response.code}\` : ''}\`)`).
   - In `handleVideoError(currentEffectiveTime)`:
     - Read `mediaErr = videoRef.current?.error`.
     - When `!decision.useHls && !effectiveForceHls`: emit `DIRECT_TO_HLS_FALLBACK` (`severity: 'warning'`, `driver: 'HTML5 Video'`, `delivery_mode: 'direct'`), then switch `setForceHls(true)` as before.
     - Otherwise emit `VIDEO_ELEMENT_ERROR` (`severity: 'error'`, `driver: 'HTML5 Video'`, `delivery_mode: 'hls'`).

4. In `web/src/components/player/CinemaPlayer.tsx`:
   - Maintain `reportedIssueKeysRef = useRef<Set<string>>(new Set())` cleared on `itemId` change.
   - Pass `onPlaybackIssue` to `useHlsPlayback`, deduplicating on `${issue.error_code}:${issue.stage}:${issue.delivery_mode}:${issue.target_seconds ?? ''}` and calling `api.reportPlaybackError({ ...issue, client_name: 'Web', media_item_id: itemId, media_title: itemDetails?.card?.title, session_id: sessionIdRef.current })`.

- [ ] **Step 4: Run Web unit tests**

Run in `/home/boody/work/personal/kadr`:
`npm --prefix web test -- src/player/useHlsPlayback.test.tsx src/components/player/CinemaPlayer.test.tsx`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
cd /home/boody/work/personal/kadr && git add web/src/types/index.ts web/src/api/client.ts web/src/player/useHlsPlayback.ts web/src/components/player/CinemaPlayer.tsx web/src/player/useHlsPlayback.test.tsx && git commit -m "feat(web-player): report playback errors and fallbacks to server"
```

---

### Task 5: Web Telemetry Dashboard Playback Diagnostics Panel (`kadr/web`)

**Working Directory:** `/home/boody/work/personal/kadr`

**Files:**
- Modify: `/home/boody/work/personal/kadr/web/src/components/telemetry/TelemetryDashboard.tsx`
- Modify: `/home/boody/work/personal/kadr/web/src/components/telemetry/TelemetryDashboard.test.tsx`

**Interfaces:**
- Consumes: `api.getPlaybackErrors`, `api.clearPlaybackErrors`, `PlaybackErrorRecord`, `PlaybackErrorSeverity`, SSE event `'playback:error'`.
- Produces: **Playback Diagnostics** panel in `TelemetryDashboard` with `All` / `Errors` / `Warnings` filter tabs, expandable `<pre>` details block, `Clear Logs` button, and live SSE updates.

- [ ] **Step 1: Write failing tests in `web/src/components/telemetry/TelemetryDashboard.test.tsx`**

Add tests verifying:
1. Loads initial playback errors via `api.getPlaybackErrors` and renders error/warning badges, media title (`Inception`), stage/delivery (`seek • direct`), and position/target (`02:00 → 30:00`).
2. Clicking **Warnings** / **Errors** / **All** filter tabs filters visible diagnostic rows and shows accurate badge counts.
3. Clicking **Details** on a row expands the `<pre>` block containing `ffmpeg` `stderr` / codec diagnostics, and clicking again collapses it.
4. Emitting a live `playback:error` SSE event on `MockEventSource` immediately prepends the new row to the Playback Diagnostics panel and adds a `playback:error` entry to the Live SSE Event Feed.
5. Clicking **Clear Logs** calls `api.clearPlaybackErrors()` and clears the displayed rows.

- [ ] **Step 2: Run tests to verify failure**

Run in `/home/boody/work/personal/kadr`:
`npm --prefix web test -- src/components/telemetry/TelemetryDashboard.test.tsx`
Expected: FAIL (Playback Diagnostics panel not yet rendered).

- [ ] **Step 3: Implement Playback Diagnostics panel & SSE integration in `TelemetryDashboard.tsx`**

Update `/home/boody/work/personal/kadr/web/src/components/telemetry/TelemetryDashboard.tsx`:
- Add state:
  - `const [playbackErrors, setPlaybackErrors] = useState<PlaybackErrorRecord[]>([]);`
  - `const [severityFilter, setSeverityFilter] = useState<'all' | PlaybackErrorSeverity>('all');`
  - `const [expandedErrorIds, setExpandedErrorIds] = useState<Set<number>>(new Set());`
  - `const [isClearingErrors, setIsClearingErrors] = useState(false);`
- Fetch `api.getPlaybackErrors({ limit: 100 })` inside `fetchPlaybackErrors` (wrapped in `try { const res = await api.getPlaybackErrors({ limit: 100 }); if (res && Array.isArray(res.items)) setPlaybackErrors(res.items); } catch { /* ignore */ }` so unmocked test environments never throw), called on mount and when clicking **Refresh Metrics**.
- Add `'playback:error'` to `eventNames` in the `EventSource` effect:
  - When `parsedEvent.type === 'playback:error'`, prepend `parsedEvent.payload` to `playbackErrors` (`setPlaybackErrors((prev) => [rec, ...prev.filter((x) => x.id !== rec.id)].slice(0, 100))`).
  - Render `playback:error` in `renderEventPill` (with `AlertTriangle` icon) and `renderEventPayload` (`${payload.severity.toUpperCase()} • ${payload.error_code} • ${payload.media_title || `#${payload.media_item_id ?? '?'}`} (${payload.stage})`).
- Render the **Playback Diagnostics** panel directly above the **Live SSE Event Feed** card:
  - Header with `AlertTriangle` icon, title `Playback Diagnostics`, filter buttons (`All`, `Errors`, `Warnings` with `data-testid="playback-filter-all"`, `"playback-filter-error"`, `"playback-filter-warning"`), and `Clear Logs` button (`data-testid="clear-playback-errors-btn"`, disabled when `playbackErrors.length === 0 || isClearingErrors`).
  - Empty state when filtered list is empty (`No playback errors or fallbacks recorded.`).
  - Row items showing severity badge (`ERROR` / `WARNING`), `error_code`, `media_title` (`#media_item_id`), `stage • delivery_mode`, formatted `position_seconds` / `target_seconds` (`MM:SS` or `HH:MM:SS`), origin (`client_name || 'Server'` + `driver` + `username`), timestamp, `message`, and a `Details` toggle button (`data-testid={`toggle-error-details-${item.id}`}`) when `item.details` is truthy.

- [ ] **Step 4: Run full Web test suite & production build**

Run in `/home/boody/work/personal/kadr`:
`npm --prefix web test && npm --prefix web run build`
Expected: PASS (all Web test files pass and Vite production bundle builds with exit 0).

- [ ] **Step 5: Commit**

```bash
cd /home/boody/work/personal/kadr && git add web/src/components/telemetry/TelemetryDashboard.tsx web/src/components/telemetry/TelemetryDashboard.test.tsx && git commit -m "feat(telemetry-ui): add live Playback Diagnostics panel to TelemetryDashboard"
```

---

### Task 6: Samsung Tizen TV Playback & Seek Error Reporting (`kadr-tizenos`)

**Working Directory:** `/home/boody/work/personal/kadr-tizenos`

**Files:**
- Modify: `/home/boody/work/personal/kadr-tizenos/src/api/playback.ts`
- Modify: `/home/boody/work/personal/kadr-tizenos/src/screens/PlayerScreen.tsx`
- Create: `/home/boody/work/personal/kadr-tizenos/tests/screens/PlayerScreen.playbackErrorLogging.test.tsx`

**Interfaces:**
- Consumes: `POST /api/v1/playback/errors`, `PlaybackSessionManager.getSessionId()` in `src/player/session.ts`.
- Produces:
  - In `src/api/playback.ts`:
    - `PlaybackErrorReport` interface
    - `sanitizeDiagnosticText(text: string): string`
    - `reportPlaybackError(serverUrl: string, token: string, report: PlaybackErrorReport): Promise<void>`
  - In `src/screens/PlayerScreen.tsx`:
    - Automatic fire-and-forget reporting of `DIRECT_SEEK_HLS_FALLBACK` (`warning`), `HLS_TO_DIRECT_FALLBACK` (`warning`), `DRIVER_INIT_FAILED` (`error`), `DRIVER_ERROR` (`error`), `BUFFER_WATCHDOG_TIMEOUT` (`error`), and `STREAM_PROBE_FAILED` (`error`).

- [ ] **Step 1: Write failing tests in `tests/screens/PlayerScreen.playbackErrorLogging.test.tsx`**

Create `/home/boody/work/personal/kadr-tizenos/tests/screens/PlayerScreen.playbackErrorLogging.test.tsx` testing:
1. `sanitizeDiagnosticText` redacts `token=...`, `unlock_token=...`, and `unlocked=...` query values without corrupting surrounding text.
2. Terminal `STREAM_PROBE_FAILED` (e.g. HTTP `404` on `/api/v1/stream/101`) dispatches `POST /api/v1/playback/errors` with `severity: 'error'`, `error_code: 'STREAM_PROBE_FAILED'`, `stage: 'start'`, `media_item_id: 101`, `driver: 'Tizen AVPlay'`, and redacted URL in `details` (never containing the raw `secret-token-123`).
3. `driver.onSeekFailure(1840000)` during Direct Play dispatches `POST /api/v1/playback/errors` with `severity: 'warning'`, `error_code: 'DIRECT_SEEK_HLS_FALLBACK'`, `stage: 'seek'`, `delivery_mode: 'direct'`, and `target_seconds: 1840` while switching to HLS.
4. `driver.onError('AVPlay decode failure')` after playback has started (`onTimeUpdate(45000, 3600000)`) dispatches `severity: 'error'`, `error_code: 'DRIVER_ERROR'`, `stage: 'midstream'`, `position_seconds: 45`, and deduplicates repeated identical calls for the same item.
5. HLS pre-flight `500` that triggers automatic Direct-Play fallback dispatches `severity: 'warning'`, `error_code: 'HLS_TO_DIRECT_FALLBACK'`, `delivery_mode: 'hls'`.

- [ ] **Step 2: Run tests to verify failure**

Run in `/home/boody/work/personal/kadr-tizenos`:
`npx vitest run tests/screens/PlayerScreen.playbackErrorLogging.test.tsx`
Expected: FAIL (`reportPlaybackError` / `sanitizeDiagnosticText` not exported from `src/api/playback.ts`).

- [ ] **Step 3: Implement `reportPlaybackError` in `src/api/playback.ts` and instrument `src/screens/PlayerScreen.tsx`**

1. In `/home/boody/work/personal/kadr-tizenos/src/api/playback.ts`, add:

```ts
export interface PlaybackErrorReport {
  severity: 'error' | 'warning';
  client_name?: string;
  driver?: string;
  media_item_id?: number;
  media_title?: string;
  session_id?: string | null;
  hls_session_id?: string | null;
  stage: 'start' | 'seek' | 'midstream';
  delivery_mode: 'direct' | 'hls';
  position_seconds?: number;
  target_seconds?: number;
  error_code: string;
  message: string;
  details?: string;
}

export function sanitizeDiagnosticText(input: string): string {
  return input.replace(/((?:unlock_)?token|unlocked)=([^&\s"'|]+)/gi, '$1=[REDACTED]');
}

export async function reportPlaybackError(
  serverUrl: string,
  token: string,
  report: PlaybackErrorReport
): Promise<void> {
  if (!serverUrl || !token || typeof fetch !== 'function') return;
  const cleanUrl = serverUrl.replace(/\/+$/, '');
  const sanitized: PlaybackErrorReport = {
    ...report,
    message: sanitizeDiagnosticText(report.message),
    details: report.details ? sanitizeDiagnosticText(report.details) : undefined,
  };
  try {
    await fetch(`${cleanUrl}/api/v1/playback/errors`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(sanitized),
    }).catch(() => {});
  } catch {
    // Never interrupt TV playback or UI recovery on telemetry error
  }
}
```

2. In `/home/boody/work/personal/kadr-tizenos/src/screens/PlayerScreen.tsx`:
   - Import `reportPlaybackError` and `PlaybackErrorReport` from `../api/playback`.
   - Add `const reportedErrorKeysRef = useRef<Set<string>>(new Set());` and clear `reportedErrorKeysRef.current.clear();` in the per-`itemId` reset effect (and on manual Retry in `clearPlaybackErrorState` so a user-initiated Retry can report if it fails again).
   - Inside the main playback effect (where `driver`, `streamUrl`, `isHls`, `hasPlayedCurrentStream`, and `activeHlsSessionId` are in scope), define helper `emitPlaybackIssue`:
     ```ts
     const emitPlaybackIssue = (params: {
       severity: 'error' | 'warning';
       errorCode: string;
       message: string;
       overrideStage?: 'start' | 'seek' | 'midstream';
       overrideTargetMs?: number | null;
       extraDetails?: string;
     }) => {
       const numericId = typeof itemId === 'number' ? itemId : parseInt(String(itemId), 10);
       const pendingTargetMs =
         params.overrideTargetMs !== undefined
           ? params.overrideTargetMs
           : targetSeekMsRef.current ?? hlsSeekOffsetMsRef.current;
       const stage: 'start' | 'seek' | 'midstream' =
         params.overrideStage ??
         (pendingTargetMs !== null && pendingTargetMs > 0
           ? 'seek'
           : hasPlayedCurrentStream || hasStartedPlaybackRef.current
             ? 'midstream'
             : 'start');
       const deliveryMode: 'direct' | 'hls' = isHls ? 'hls' : 'direct';
       const targetSeconds =
         pendingTargetMs !== null && pendingTargetMs !== undefined && pendingTargetMs >= 0
           ? Math.floor(pendingTargetMs / 1000)
           : undefined;
       const dedupKey = `${params.errorCode}:${stage}:${deliveryMode}:${targetSeconds ?? ''}`;
       if (reportedErrorKeysRef.current.has(dedupKey)) {
         return;
       }
       reportedErrorKeysRef.current.add(dedupKey);

       const tech = technicalInfoRef.current ?? technical;
       const detailParts: string[] = [];
       if (tech) {
         detailParts.push(
           `container=${tech.container || 'unknown'} | video=${tech.video_codec || 'none'} | audio=${tech.audio_codec || 'none'}`
         );
       }
       detailParts.push(`url=${redactStreamUrl(streamUrl)}`);
       if (params.extraDetails) {
         detailParts.push(params.extraDetails);
       }

       void reportPlaybackError(serverUrl, token, {
         severity: params.severity,
         client_name: isBrowserEnv ? 'Tizen Web Harness' : 'Tizen TV',
         driver: driver.name || (effectiveForceHtml5 ? 'HTML5 Video' : 'Tizen AVPlay'),
         media_item_id: Number.isFinite(numericId) ? numericId : undefined,
         media_title: title || undefined,
         session_id: sessionManager.getSessionId(),
         hls_session_id: activeHlsSessionId,
         stage,
         delivery_mode: deliveryMode,
         position_seconds: Math.max(0, Math.floor(positionMsRef.current / 1000)),
         target_seconds: targetSeconds,
         error_code: params.errorCode,
         message: params.message,
         details: detailParts.join('\n'),
       });
     };
     ```
   - Call `emitPlaybackIssue` in each failure/fallback branch:
     - `bufferWatchdog` (line ~1781): `errorCode: 'BUFFER_WATCHDOG_TIMEOUT'`, `severity: 'error'`, `message: 'Buffering timeout after 10s'`.
     - `driver.onError` auto-fallback to Direct Play (line ~1904): `errorCode: 'HLS_TO_DIRECT_FALLBACK'`, `severity: 'warning'`, `message: \`HLS playback failed before start (\${err || 'unknown'}); switching to Direct Play\``.
     - `driver.onError` terminal (line ~1915): `errorCode: 'DRIVER_ERROR'`, `severity: 'error'`, `message: err || 'Playback failed'`.
     - `driver.onSeekFailure` (line ~1928): when switching to HLS, `errorCode: 'DIRECT_SEEK_HLS_FALLBACK'`, `severity: 'warning'`, `overrideStage: 'seek'`, `overrideTargetMs: failedTargetMs`, `message: \`Direct Play seek to \${Math.floor(failedTargetMs / 1000)}s failed; switching to HLS\``.
     - `handleInitError` (line ~1967): `errorCode: 'DRIVER_INIT_FAILED'`, `severity: 'error'`, `message: err?.message || String(err)`.
     - `probeStream` HLS -> Direct Play fallback (line ~2044): `errorCode: 'HLS_TO_DIRECT_FALLBACK'`, `severity: 'warning'`, `message: \`HLS pre-flight returned HTTP \${probeRes.status}; switching to Direct Play\``.
     - `probeStream` terminal `404` (line ~2075), terminal HLS `!probeRes.ok` (line ~2105), and network `catch` error branch: `errorCode: 'STREAM_PROBE_FAILED'`, `severity: 'error'`, `message: <formatted message>`.

- [ ] **Step 4: Run full Tizen test suite, `gap-*` guard, and `chrome69` bundle build**

Run in `/home/boody/work/personal/kadr-tizenos`:
`(! grep -rn "gap-" src/) && npm test && npm run build`
Expected: PASS (0 `gap-*` matches, all test suites pass, `chrome69` bundle builds cleanly).

- [ ] **Step 5: Commit**

```bash
cd /home/boody/work/personal/kadr-tizenos && git add src/api/playback.ts src/screens/PlayerScreen.tsx tests/screens/PlayerScreen.playbackErrorLogging.test.tsx && git commit -m "feat(player): report playback and seek errors and fallbacks to server"
```
