# Automatic Zero-Key Movie & Series Metadata and Poster Enrichment Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Automatically fetch missing plot descriptions (`overview`) and vertical theatrical posters for Movies and Series (`Movie`, `Show`, `Anime`) out-of-the-box with zero API keys—both during library scans and lazily when viewed on `kadr-tizenos` or `kadr/web`—replacing `ffmpeg` frame-grab placeholders while preserving local sidecars, locked overrides, private-library isolation, and TV D-pad focus.

**Architecture:** `kadr` gains a built-in zero-key `PublicMetadataResolver` (`IMDb Suggestion JSON` + `TVMaze` + `Wikidata P345 -> Wikipedia REST Summary`), enabled by default (`metadata.public_auto_enrich = true`), backed by a non-locking `apply_auto_enrichment` SQLite update, 7-day negative-cache cooldown, 2-permit concurrency semaphore with in-flight deduplication, `?v=<poster_rev>` artwork cache-busting, and `POST /api/v1/items/{id}/auto-enrich` + `POST /api/v1/items/auto-enrich-batch`. Both `kadr-tizenos` and `kadr/web` detect missing descriptions or `poster_is_placeholder` thumbnails, trigger single-item or batch enrichment automatically, and swap updated descriptions and posters live without disturbing focus.

**Tech Stack:** Rust 2021 (`axum 0.8`, `reqwest 0.12`, `rusqlite` / `deadpool-sqlite`, `tokio`), TypeScript 5.7, React 19, Vitest, Vite (`@vitejs/plugin-legacy` targeting `chrome69` for Samsung Tizen 5.0+).

## Global Constraints

- **Zero API Key Requirement:** Public metadata & poster enrichment MUST work out-of-the-box (`metadata.public_auto_enrich = true` by default) with zero external API keys; existing optional TMDb endpoints and admin settings MUST remain backward-compatible.
- **Zero New Dependencies:** Use existing Cargo crates (`reqwest`, `serde_json`, `urlencoding`, `tokio`, `axum`) and existing npm packages across `/home/boody/work/personal/kadr` and `/home/boody/work/personal/kadr-tizenos`.
- **Tizen 5.0 / Chromium 69 Gate (`kadr-tizenos`):** Zero CSS Flexbox `gap-*` classes in `/home/boody/work/personal/kadr-tizenos/src/` (`! grep -rn "gap-" src/` MUST exit `0`); zero `backdrop-filter` blur; preserve active D-pad focus across live metadata/poster updates.
- **Privacy & User Asset Protection:** Never send filenames from PIN-locked private libraries (`library.is_private == true`) during automatic background or lazy enrichment (`force == false`); never overwrite `locked_fields`, non-empty `overview`, or non-thumbnail sidecar/downloaded posters.
- **Dual Repository Paths:**
  - Server & Web SPA repo: `/home/boody/work/personal/kadr`
  - Samsung Tizen TV client repo: `/home/boody/work/personal/kadr-tizenos`

---

## File Map

### `/home/boody/work/personal/kadr` (Server + Web Client)
- Modify: `crates/kadr-core/src/models.rs` — add `AutoEnrichmentPatch`, `is_thumbnail_poster_path`, `is_placeholder_poster`, `has_real_poster`, `poster_revision_param` helpers.
- Modify: `crates/kadr-core/src/ast.rs` — add `poster_is_placeholder: bool` to `CardViewModel`.
- Modify: `crates/kadr-core/src/search.rs` — add `poster_is_placeholder: bool` to `SearchResultItem`.
- Modify: `crates/kadr-ingest/src/watcher/pipeline.rs` — stamp `metadata.extra["poster_source"]` (`"sidecar"` vs `"thumbnail"`).
- Modify: `crates/kadr-ingest/src/watcher/worker.rs` — stamp `poster_source` appropriately when creating parent `Show` records.
- Modify: `crates/kadr-server/src/api/artwork_routes.rs` — stamp `metadata.extra["poster_source"] = "thumbnail"` when lazily extracting fallback video frames.
- Modify: `crates/kadr-server/src/resolver/card.rs` — populate `poster_is_placeholder` and append `?v=<poster_rev>` to `poster_url`.
- Modify: `crates/kadr-storage/src/repos/search_repo.rs` — populate `poster_is_placeholder` and append `?v=<poster_rev>` to `SearchResultItem.poster_url`.
- Modify: `crates/kadr-storage/src/repos/media_item_repo.rs` — add `apply_auto_enrichment` (non-locking) and update `upsert_batch` to preserve unlocked auto-enriched metadata/downloaded posters across rescans when no local sidecars exist.
- Create: `crates/kadr-storage/tests/auto_enrichment_storage_test.rs` — storage tests for `apply_auto_enrichment` and `upsert_batch` rescan preservation.
- Create: `crates/kadr-server/src/metadata/public.rs` — `PublicMetadataResolver`, `PublicProviderUrls`, `PublicResolvedMetadata`, title cleaner, HTML tag/entity stripper, IMDb Suggestion + TVMaze + Wikidata/Wikipedia pipelines, and unit tests.
- Modify: `crates/kadr-server/src/metadata/settings.rs` — add `KEY_PUBLIC_AUTO_ENRICH = "metadata.public_auto_enrich"` (`public_auto_enrich: bool`, default `true`).
- Modify: `crates/kadr-server/src/metadata/mod.rs` — integrate `PublicMetadataResolver`, 2-permit semaphore, in-flight `Notify` deduplication, 7-day cooldown, private-library guard, `auto_enrich_item`, `enqueue_auto_enrich_batch`, `auto_enrich_library`, and scan-time `enrich_ingested_batch`.
- Modify: `crates/kadr-server/src/api/metadata_routes.rs` — mount `POST /api/v1/items/{id}/auto-enrich`, `POST /api/v1/items/auto-enrich-batch`, and `POST /api/v1/admin/libraries/{id}/auto-enrich`.
- Create: `crates/kadr-server/tests/auto_enrich_api_test.rs` — end-to-end mock-HTTP tests for public movie/series auto-enrichment, cooldown, `force: true`, private-library skip, and `?v=` cache-busting.
- Modify: `web/src/types/index.ts` — add `poster_is_placeholder?: boolean`, `public_auto_enrich: boolean`, `AutoEnrichItemResponse`.
- Modify: `web/src/api/client.ts` — add `autoEnrichItem`, session-deduped `autoEnrichBatch`, `autoEnrichLibrary`, and `collectCardsNeedingEnrich`.
- Modify: `web/src/components/browse/CarouselWidget.tsx`, `GridWidget.tsx`, `FolderBrowser.tsx` — reset `imageFailed` on `posterUrl` change; trigger `autoEnrichBatch` and silently refresh on `library:updated`.
- Modify: `web/src/components/browse/BrowseScreen.tsx` — trigger `autoEnrichBatch` on layout hydration and silently refresh layout on `library:updated` SSE / `kadr:metadata-updated` custom event.
- Modify: `web/src/components/browse/ItemDetailsModal.tsx` — automatic `autoEnrichItem` on open when missing `overview` or real poster, inline loading status, `Fetch Info` (`force: true`) button, and `kadr:metadata-updated` dispatch.
- Modify: `web/src/components/admin/MetadataSettingsPanel.tsx` — add top-level `Automatic Public Metadata & Posters` toggle (`public_auto_enrich`).

### `/home/boody/work/personal/kadr-tizenos` (Samsung Tizen TV Client)
- Modify: `src/types/ast.ts` & `src/types/kadr.ts` — add `poster_is_placeholder?: boolean` to `CardViewModel`, `MediaItemDetail`, and `SearchResultItem`.
- Modify: `src/api/items.ts` — extract `normalizeMediaItemDetail`, add `autoEnrichMediaItem`, `enqueueAutoEnrichBatch` (with session deduplication `Set`), and `collectCardsNeedingEnrich`.
- Modify: `src/screens/ItemDetailModal.tsx` — remove `card.subtitle` fallback for `resolvedOverview`; add focus-safe automatic `autoEnrichMediaItem` effect + inline `"Fetching description & poster…"` status + `detail-fetch-info-btn` (`force: true`) secondary `TVButton`.
- Modify: `src/screens/BrowseScreen.tsx`, `src/screens/FolderBrowserModal.tsx`, `src/screens/SearchView.tsx`, `src/App.tsx` — trigger `enqueueAutoEnrichBatch` for visible cards lacking real posters; make `BrowseScreen` `refreshKey` updates flicker-free when `layout` is already loaded for `activeTab`; bump `screenRefreshKey` on SSE `library:updated` and `onItemUpdated`.
- Create/Modify: `tests/autoEnrichDetailAndShelves.test.tsx` — Vitest coverage for missing overview fix, focus-safe live enrichment, `Fetch Info` retry, batch deduplication, and SSE `library:updated` refresh.

---

### Task 1: Placeholder Poster Detection, AST/Search Flags & `?v=` Cache-Busting (`kadr`)

**Files:**
- Modify: `/home/boody/work/personal/kadr/crates/kadr-core/src/models.rs`
- Modify: `/home/boody/work/personal/kadr/crates/kadr-core/src/ast.rs`
- Modify: `/home/boody/work/personal/kadr/crates/kadr-core/src/search.rs`
- Modify: `/home/boody/work/personal/kadr/crates/kadr-ingest/src/watcher/pipeline.rs`
- Modify: `/home/boody/work/personal/kadr/crates/kadr-ingest/src/watcher/worker.rs`
- Modify: `/home/boody/work/personal/kadr/crates/kadr-server/src/api/artwork_routes.rs`
- Modify: `/home/boody/work/personal/kadr/crates/kadr-server/src/resolver/card.rs`
- Modify: `/home/boody/work/personal/kadr/crates/kadr-storage/src/repos/search_repo.rs`

**Interfaces:**
- Produces in `kadr_core::models`:
  - `pub struct AutoEnrichmentPatch`
  - `pub fn is_thumbnail_poster_path(path: &str) -> bool`
  - `pub fn is_placeholder_poster_metadata(meta: &MediaMetadata) -> bool`
  - `pub fn is_placeholder_poster(item: &MediaItem) -> bool`
  - `pub fn has_real_poster(item: &MediaItem) -> bool`
  - `pub fn poster_rev_value(meta: &MediaMetadata) -> Option<String>`
- Produces on `CardViewModel` and `SearchResultItem`: `pub poster_is_placeholder: bool`

- [ ] **Step 1: Write failing unit tests in `kadr-core/src/models.rs` and `kadr-server/src/resolver/card.rs`**

Append unit tests to `/home/boody/work/personal/kadr/crates/kadr-core/src/models.rs`:

```rust
#[cfg(test)]
mod poster_helper_tests {
    use super::*;

    #[test]
    fn distinguishes_ffmpeg_thumbnail_from_real_poster() {
        let mut item = MediaItem::default();
        assert!(!has_real_poster(&item));
        assert!(!is_placeholder_poster(&item));

        item.metadata.poster_path = Some("/var/lib/kadr/data/thumbnails/abc123.jpg".to_string());
        assert!(is_placeholder_poster(&item));
        assert!(!has_real_poster(&item));

        item.metadata.poster_path = Some("/var/lib/kadr/data/artwork/item_7_poster.jpg".to_string());
        item.metadata
            .extra
            .insert("poster_source".to_string(), serde_json::json!("downloaded"));
        assert!(!is_placeholder_poster(&item));
        assert!(has_real_poster(&item));
    }
}
```

And append a unit test to `/home/boody/work/personal/kadr/crates/kadr-server/src/resolver/card.rs`:

```rust
#[cfg(test)]
mod auto_enrich_card_tests {
    use super::*;
    use kadr_core::models::{MediaItem, MediaType};

    #[test]
    fn card_marks_thumbnail_placeholder_and_appends_poster_rev() {
        let mut thumb_item = MediaItem {
            id: Some(42),
            title: "Inception".to_string(),
            item_type: MediaType::Movie,
            ..Default::default()
        };
        thumb_item.metadata.poster_path = Some("./data/thumbnails/frame42.jpg".to_string());

        let thumb_card = to_card_view_model(&thumb_item, None);
        assert_eq!(thumb_card.poster_url.as_deref(), Some("/api/v1/artwork/42/poster"));
        assert!(thumb_card.poster_is_placeholder);

        let mut real_item = thumb_item.clone();
        real_item.metadata.poster_path = Some("./data/artwork/item_42_poster.jpg".to_string());
        real_item
            .metadata
            .extra
            .insert("poster_rev".to_string(), serde_json::json!(1764058800_i64));
        let real_card = to_card_view_model(&real_item, None);
        assert_eq!(
            real_card.poster_url.as_deref(),
            Some("/api/v1/artwork/42/poster?v=1764058800")
        );
        assert!(!real_card.poster_is_placeholder);
    }
}
```

- [ ] **Step 2: Run `cargo test` in `/home/boody/work/personal/kadr` to verify compilation fails**

Run: `cargo test --manifest-path /home/boody/work/personal/kadr/Cargo.toml -p kadr-core -p kadr-server auto_enrich_card_tests`
Expected: FAIL (`has_real_poster` / `poster_is_placeholder` not found).

- [ ] **Step 3: Implement helper functions, AST/Search fields, `poster_source` tagging, and `?v=` URL formatting**

1. In `/home/boody/work/personal/kadr/crates/kadr-core/src/models.rs`, add:

```rust
/// Non-locking metadata patch applied by automatic background/lazy enrichment.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct AutoEnrichmentPatch {
    pub overview: Option<String>,
    pub poster_path: Option<String>,
    pub poster_rev: Option<i64>,
    pub release_year: Option<i32>,
    pub director: Option<String>,
    pub actors: Vec<String>,
    pub genres: Vec<String>,
    pub studio: Option<String>,
    pub rating: Option<f32>,
    pub imdb_id: Option<String>,
    pub tvmaze_id: Option<i64>,
    pub attempted_at: i64,
    pub matched: bool,
}

pub fn is_thumbnail_poster_path(path: &str) -> bool {
    let norm = path.trim().replace('\\', "/");
    norm.contains("/thumbnails/") || norm.starts_with("thumbnails/") || norm.starts_with("./thumbnails/")
}

pub fn is_placeholder_poster_metadata(meta: &MediaMetadata) -> bool {
    let Some(path) = meta.poster_path.as_deref().map(str::trim).filter(|s| !s.is_empty()) else {
        return false;
    };
    if meta.extra.get("poster_source").and_then(|v| v.as_str()) == Some("thumbnail") {
        return true;
    }
    is_thumbnail_poster_path(path)
}

pub fn is_placeholder_poster(item: &MediaItem) -> bool {
    is_placeholder_poster_metadata(&item.metadata)
}

pub fn has_real_poster_metadata(meta: &MediaMetadata) -> bool {
    let has_path = meta
        .poster_path
        .as_deref()
        .map(str::trim)
        .is_some_and(|s| !s.is_empty());
    has_path && !is_placeholder_poster_metadata(meta)
}

pub fn has_real_poster(item: &MediaItem) -> bool {
    has_real_poster_metadata(&item.metadata)
}

pub fn poster_rev_value(meta: &MediaMetadata) -> Option<String> {
    match meta.extra.get("poster_rev") {
        Some(serde_json::Value::Number(n)) => Some(n.to_string()),
        Some(serde_json::Value::String(s)) if !s.trim().is_empty() => Some(s.trim().to_string()),
        _ => None,
    }
}
```

2. In `/home/boody/work/personal/kadr/crates/kadr-core/src/ast.rs`, add to `CardViewModel`:
```rust
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub poster_is_placeholder: bool,
```
(Update any struct literal initializers of `CardViewModel` across `kadr-server` to set `poster_is_placeholder` or `..Default::default()`.)

3. In `/home/boody/work/personal/kadr/crates/kadr-core/src/search.rs`, add to `SearchResultItem`:
```rust
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub poster_is_placeholder: bool,
```

4. In `/home/boody/work/personal/kadr/crates/kadr-server/src/resolver/card.rs`, update `poster_url` and `CardViewModel` construction:
```rust
    let poster_url = item
        .metadata
        .poster_path
        .as_ref()
        .filter(|p| !p.trim().is_empty())
        .map(|_| match kadr_core::models::poster_rev_value(&item.metadata) {
            Some(rev) => format!("/api/v1/artwork/{id}/poster?v={rev}"),
            None => format!("/api/v1/artwork/{id}/poster"),
        });
    let poster_is_placeholder =
        poster_url.is_some() && kadr_core::models::is_placeholder_poster(item);
```
and pass `poster_is_placeholder` into `CardViewModel { ... }`.

5. In `/home/boody/work/personal/kadr/crates/kadr-storage/src/repos/search_repo.rs`:
   - In `resolve_poster_url(id, metadata)`: if returning local `/api/v1/artwork/{id}/poster` and `kadr_core::models::poster_rev_value(metadata)` is `Some(rev)`, return `format!("/api/v1/artwork/{id}/poster?v={rev}")`.
   - Compute `let poster_is_placeholder = !kadr_core::models::has_real_poster_metadata(&metadata) && metadata.extra.get("poster_url").and_then(|v| v.as_str()).map(str::trim).unwrap_or("").is_empty();` and pass `poster_is_placeholder` in `SearchResultItem`.

6. In `/home/boody/work/personal/kadr/crates/kadr-ingest/src/watcher/pipeline.rs` (lines 153-167):
   - When `artwork.poster` is `Some(...)`, set `meta.extra.insert("poster_source".to_string(), serde_json::json!("sidecar"));`.
   - When `extractor.extract_thumbnail` produces `poster_path`, set `meta.extra.insert("poster_source".to_string(), serde_json::json!("thumbnail"));`.
   - In `worker.rs` (`find_series_artwork`), return `(Option<String>, Option<String>, Option<&'static str>)` so sidecar series posters record `"sidecar"` while inherited episode thumbnails record `"thumbnail"` if `is_thumbnail_poster_path` is true.
   - In `artwork_routes.rs` (lines 78-88), when `extract_thumbnail` populates `updated.metadata.poster_path`, also insert `"poster_source": "thumbnail"` into `updated.metadata.extra`.

- [ ] **Step 4: Run `cargo test` across affected crates to verify PASS**

Run: `cargo test --manifest-path /home/boody/work/personal/kadr/Cargo.toml -p kadr-core -p kadr-ingest -p kadr-storage -p kadr-server --lib`
Expected: PASS.

- [ ] **Step 5: Commit in `/home/boody/work/personal/kadr`**

```bash
git -C /home/boody/work/personal/kadr add crates/kadr-core crates/kadr-ingest crates/kadr-storage crates/kadr-server
git -C /home/boody/work/personal/kadr commit -m "feat(core): track placeholder thumbnails, poster_is_placeholder flag, and poster_rev cache-busting"
```

---

### Task 2: Non-Locking `apply_auto_enrichment` & Rescan Preservation (`kadr-storage`)

**Files:**
- Modify: `/home/boody/work/personal/kadr/crates/kadr-storage/src/repos/media_item_repo.rs`
- Create: `/home/boody/work/personal/kadr/crates/kadr-storage/tests/auto_enrichment_storage_test.rs`

**Interfaces:**
- Consumes: `kadr_core::models::{AutoEnrichmentPatch, has_real_poster_metadata, is_placeholder_poster_metadata, is_thumbnail_poster_path}`
- Produces on `MediaItemRepository`:
  - `pub async fn apply_auto_enrichment(&self, id: i64, patch: &AutoEnrichmentPatch) -> Result<Option<(MediaItem, bool)>>` (returns `(updated_item, changed_visible_metadata)`)

- [ ] **Step 1: Write failing integration tests in `crates/kadr-storage/tests/auto_enrichment_storage_test.rs`**

Create `/home/boody/work/personal/kadr/crates/kadr-storage/tests/auto_enrichment_storage_test.rs`:

```rust
use std::path::PathBuf;
use tempfile::tempdir;

use kadr_core::models::{AutoEnrichmentPatch, Library, MediaItem, MediaMetadata, MediaType, MetadataUpdate, TechnicalInfo};
use kadr_storage::pool::{create_pool, initialize_database};
use kadr_storage::repos::{LibraryRepository, MediaItemRepository};

#[tokio::test]
async fn apply_auto_enrichment_upgrades_thumbnail_without_locking_and_survives_rescan_until_sidecar_added() {
    let dir = tempdir().unwrap();
    let pool = create_pool(&dir.path().join("test.db"), 2).unwrap();
    initialize_database(&pool).await.unwrap();

    let lib_repo = LibraryRepository::new(pool.clone());
    let media_repo = MediaItemRepository::new(pool);

    let lib = Library {
        id: "lib-movies".to_string(),
        name: "Movies".to_string(),
        path: PathBuf::from("/media/movies"),
        paths: vec![PathBuf::from("/media/movies")],
        media_type: MediaType::Movie,
        is_private: false,
        pin_hash: None,
        created_at: 1000,
    };
    lib_repo.insert(&lib).await.unwrap();

    let mut initial_meta = MediaMetadata::default();
    initial_meta.poster_path = Some("/data/thumbnails/hash1.jpg".to_string());
    initial_meta.extra.insert("poster_source".into(), serde_json::json!("thumbnail"));

    let movie = MediaItem {
        id: None,
        library_id: lib.id.clone(),
        item_type: MediaType::Movie,
        title: "Inception".to_string(),
        original_title: None,
        release_year: Some(2010),
        added_at: 1000,
        file_path: PathBuf::from("/media/movies/Inception.2010.mkv"),
        file_name: "Inception.2010.mkv".to_string(),
        file_size: 1024,
        technical: TechnicalInfo::default(),
        metadata: initial_meta.clone(),
        locked_fields: Vec::new(),
    };
    media_repo.upsert_batch(&[movie.clone()]).await.unwrap();
    let saved = media_repo
        .find_by_path(std::path::Path::new("/media/movies/Inception.2010.mkv"))
        .await
        .unwrap()
        .unwrap();
    let item_id = saved.id.unwrap();

    let patch = AutoEnrichmentPatch {
        overview: Some("A thief who steals corporate secrets through dream-sharing.".into()),
        poster_path: Some("/data/artwork/item_1_poster.jpg".into()),
        poster_rev: Some(1764059000),
        release_year: Some(2010),
        director: Some("Christopher Nolan".into()),
        actors: vec!["Leonardo DiCaprio".into()],
        genres: vec!["Sci-Fi".into()],
        studio: None,
        rating: Some(8.8),
        imdb_id: Some("tt1375666".into()),
        tvmaze_id: None,
        attempted_at: 1764059000,
        matched: true,
    };

    let (enriched, changed) = media_repo
        .apply_auto_enrichment(item_id, &patch)
        .await
        .unwrap()
        .unwrap();
    assert!(changed);
    assert!(enriched.locked_fields.is_empty(), "auto-enrichment must not lock fields");
    assert_eq!(
        enriched.metadata.overview.as_deref(),
        Some("A thief who steals corporate secrets through dream-sharing.")
    );
    assert_eq!(
        enriched.metadata.poster_path.as_deref(),
        Some("/data/artwork/item_1_poster.jpg")
    );
    assert_eq!(
        enriched.metadata.extra.get("poster_rev").and_then(|v| v.as_i64()),
        Some(1764059000)
    );

    // 1. Rescan with NO sidecars (only ffmpeg thumbnail and overview=None): enriched values MUST survive
    media_repo.upsert_batch(&[movie.clone()]).await.unwrap();
    let after_rescan = media_repo.get_by_id(item_id).await.unwrap().unwrap();
    assert_eq!(
        after_rescan.metadata.overview.as_deref(),
        Some("A thief who steals corporate secrets through dream-sharing.")
    );
    assert_eq!(
        after_rescan.metadata.poster_path.as_deref(),
        Some("/data/artwork/item_1_poster.jpg")
    );

    // 2. Rescan AFTER user drops local sidecar poster.jpg & .nfo on disk: local sidecars MUST win!
    let mut with_sidecar = movie.clone();
    with_sidecar.metadata.overview = Some("Custom local NFO synopsis.".into());
    with_sidecar.metadata.poster_path = Some("/media/movies/poster.jpg".into());
    with_sidecar
        .metadata
        .extra
        .insert("poster_source".into(), serde_json::json!("sidecar"));
    media_repo.upsert_batch(&[with_sidecar]).await.unwrap();
    let after_sidecar = media_repo.get_by_id(item_id).await.unwrap().unwrap();
    assert_eq!(
        after_sidecar.metadata.overview.as_deref(),
        Some("Custom local NFO synopsis.")
    );
    assert_eq!(
        after_sidecar.metadata.poster_path.as_deref(),
        Some("/media/movies/poster.jpg")
    );
}

#[tokio::test]
async fn apply_auto_enrichment_never_overwrites_locked_or_existing_real_values() {
    let dir = tempdir().unwrap();
    let pool = create_pool(&dir.path().join("test2.db"), 2).unwrap();
    initialize_database(&pool).await.unwrap();

    let lib_repo = LibraryRepository::new(pool.clone());
    let media_repo = MediaItemRepository::new(pool);

    let lib = Library {
        id: "lib-shows".to_string(),
        name: "Shows".to_string(),
        path: PathBuf::from("/media/shows"),
        paths: vec![PathBuf::from("/media/shows")],
        media_type: MediaType::Show,
        is_private: false,
        pin_hash: None,
        created_at: 1000,
    };
    lib_repo.insert(&lib).await.unwrap();

    let mut meta = MediaMetadata::default();
    meta.poster_path = Some("/media/shows/Breaking Bad/poster.jpg".into());
    meta.extra.insert("poster_source".into(), serde_json::json!("sidecar"));

    let show = MediaItem {
        id: None,
        library_id: lib.id.clone(),
        item_type: MediaType::Show,
        title: "Breaking Bad".to_string(),
        added_at: 1000,
        file_path: PathBuf::from("/media/shows/Breaking Bad"),
        metadata: meta,
        ..Default::default()
    };
    media_repo.upsert_batch(&[show]).await.unwrap();
    let saved = media_repo
        .find_show_by_title(&lib.id, "Breaking Bad")
        .await
        .unwrap()
        .unwrap();
    let id = saved.id.unwrap();

    // Lock overview as empty via manual patch
    media_repo
        .update_metadata(
            id,
            &MetadataUpdate {
                overview: Some(Some("User curated overview".into())),
                ..Default::default()
            },
        )
        .await
        .unwrap();

    let patch = AutoEnrichmentPatch {
        overview: Some("Public scraped overview".into()),
        poster_path: Some("/data/artwork/item_1_poster.jpg".into()),
        poster_rev: Some(999),
        attempted_at: 2000,
        matched: true,
        ..Default::default()
    };
    let (res, changed) = media_repo
        .apply_auto_enrichment(id, &patch)
        .await
        .unwrap()
        .unwrap();
    assert!(!changed);
    assert_eq!(res.metadata.overview.as_deref(), Some("User curated overview"));
    assert_eq!(
        res.metadata.poster_path.as_deref(),
        Some("/media/shows/Breaking Bad/poster.jpg")
    );
}
```

- [ ] **Step 2: Run the storage test to confirm it fails**

Run: `cargo test --manifest-path /home/boody/work/personal/kadr/Cargo.toml -p kadr-storage --test auto_enrichment_storage_test`
Expected: FAIL (`apply_auto_enrichment` method does not exist).

- [ ] **Step 3: Implement `apply_auto_enrichment` and rescan preservation in `media_item_repo.rs`**

In `/home/boody/work/personal/kadr/crates/kadr-storage/src/repos/media_item_repo.rs`:
1. In `upsert_batch` (around lines 129-192), for unlocked fields when `existing_row` is `Some(ex)`:
   - `release_year`: if `!lock_set.contains("release_year")`, use `item.release_year.or(ex_year)`.
   - `overview`: if `!lock_set.contains("overview") && meta.overview.as_deref().map(str::trim).unwrap_or("").is_empty()`, preserve `ex_meta.overview`.
   - `poster_path`: if `!lock_set.contains("poster_path")`, check `let incoming_real = kadr_core::models::has_real_poster_metadata(&meta); let existing_real = kadr_core::models::has_real_poster_metadata(&ex_meta);`. If `!incoming_real && existing_real`, preserve `ex_meta.poster_path` AND preserve `ex_meta.extra`'s `"poster_source"` and `"poster_rev"`; if `incoming_real` (e.g. a new sidecar), bump `poster_rev` to current unix timestamp so clients reload the new sidecar!
   - Also preserve unlocked opportunistic fields (`director`, `actors`, `genres`, `studio`, `rating`) when incoming scan field is empty, and carry forward `ex_meta.extra` keys `imdb_id`, `tvmaze_id`, `auto_enrich_attempted_at`, `auto_enrich_status` if not present on `meta.extra`.
2. Add `pub async fn apply_auto_enrichment(&self, id: i64, patch: &AutoEnrichmentPatch) -> Result<Option<(MediaItem, bool)>>`:
   - Runs in a write transaction on `self.pool.get().await?`.
   - Loads current `MediaItem` via `SELECT_COLUMNS`; returns `Ok(None)` if missing.
   - Builds `lock_set` from `item.locked_fields` (never mutates `locked_fields`).
   - Tracks `let mut changed = false;`.
   - Applies `patch.overview` if `!lock_set.contains("overview")` and `item.metadata.overview` is empty -> sets `changed = true`.
   - Applies `patch.poster_path` if `!lock_set.contains("poster_path")` and `!kadr_core::models::has_real_poster(&item)` -> sets `item.metadata.poster_path`, inserts `"poster_source": "downloaded"`, inserts `"poster_rev"` (`patch.poster_rev`), sets `changed = true`.
   - Opportunistically fills empty unlocked `release_year`, `director`, `actors`, `genres`, `studio`, `rating`.
   - Always updates `extra["auto_enrich_attempted_at"] = json!(patch.attempted_at)` and `extra["auto_enrich_status"] = json!(if patch.matched { "matched" } else { "unmatched" })`, plus `imdb_id` / `tvmaze_id` if present.
   - Persists `UPDATE media_items SET release_year = ?1, metadata = ?2 WHERE id = ?3`, commits, and returns `Ok(Some((item, changed)))`.

- [ ] **Step 4: Run all `kadr-storage` tests to verify PASS**

Run: `cargo test --manifest-path /home/boody/work/personal/kadr/Cargo.toml -p kadr-storage`
Expected: PASS (including `metadata_overrides_test` and `auto_enrichment_storage_test`).

- [ ] **Step 5: Commit in `/home/boody/work/personal/kadr`**

```bash
git -C /home/boody/work/personal/kadr add crates/kadr-storage
git -C /home/boody/work/personal/kadr commit -m "feat(storage): add non-locking apply_auto_enrichment and rescan sidecar-aware preservation"
```

---

### Task 3: Zero-Key `PublicMetadataResolver` (`IMDb Suggestion` + `TVMaze` + `Wikidata/Wikipedia`)

**Files:**
- Create: `/home/boody/work/personal/kadr/crates/kadr-server/src/metadata/public.rs`
- Modify: `/home/boody/work/personal/kadr/crates/kadr-server/src/metadata/mod.rs` (export `pub mod public;`)

**Interfaces:**
- Produces in `crate::metadata::public`:
  - `pub struct PublicProviderUrls { pub imdb_suggestion_base: String, pub tvmaze_base: String, pub wikidata_api_url: String, pub wikipedia_base_template: String }` (`wikipedia_base_template` defaults to `"https://{lang}.wikipedia.org"`, replaceable with a single mock URL in tests)
  - `pub struct PublicResolvedMetadata { pub overview: Option<String>, pub poster_url: Option<String>, pub release_year: Option<i32>, pub director: Option<String>, pub actors: Vec<String>, pub genres: Vec<String>, pub studio: Option<String>, pub rating: Option<f32>, pub imdb_id: Option<String>, pub tvmaze_id: Option<i64> }`
  - `pub struct PublicMetadataResolver` with `pub fn new() -> Self`, `pub fn with_urls(urls: PublicProviderUrls) -> Self`, `pub async fn resolve(&self, media_type: MediaType, title: &str, year: Option<i32>, language: &str) -> Option<PublicResolvedMetadata>`
  - `pub fn clean_lookup_title(raw: &str) -> (String, Option<i32>)`
  - `pub fn strip_html_tags(raw: &str) -> String`

- [ ] **Step 1: Create `public.rs` with comprehensive failing unit + mock-HTTP tests first**

Create `/home/boody/work/personal/kadr/crates/kadr-server/src/metadata/public.rs` containing stub structs/methods returning `None` and `#[cfg(test)] mod tests` with:
1. `clean_lookup_title_strips_tags_and_extracts_trailing_year`: verifies `"Inception (2010) [1080p]"` -> `("Inception", Some(2010))` and `"باب الحديد 1958"` / `"Breaking.Bad"` clean properly.
2. `strip_html_tags_cleans_tvmaze_summary`: verifies `"<p><b>Breaking Bad</b> follows Walter &amp; Jesse.</p>"` -> `"Breaking Bad follows Walter & Jesse."`.
3. `resolves_movie_via_imdb_wikidata_and_wikipedia`: spins up a local `axum::Router` on `127.0.0.1:0` serving mock `/x/inception%202010.json` (returning `tt1375666` + poster URL + cast), mock Wikidata `P345=tt1375666` -> `Q25188` -> `enwiki: "Inception"`, and mock `/api/rest_v1/page/summary/Inception` (returning `extract` plot summary), asserting `resolver.resolve(MediaType::Movie, "Inception", Some(2010), "en-US").await` returns both exact `overview` and `poster_url`.
4. `resolves_series_via_imdb_and_tvmaze`: spins up a local `axum::Router` serving IMDb `tvSeries` (`tt0903747`) + TVMaze `/lookup/shows?imdb=tt0903747` with HTML `<p>` summary, genres, rating, and portrait image, asserting `resolver.resolve(MediaType::Show, "Breaking Bad", Some(2008), "en-US").await` returns stripped plain-text `overview`, `poster_url`, `genres`, and `rating`.
5. `falls_back_to_wikipedia_search_when_imdb_misses`: verifies regional/indie movie missing from IMDb Suggestion still resolves via Wikipedia search + REST summary when description mentions `"film"`.

- [ ] **Step 2: Run `cargo test` for `metadata::public` to verify tests fail**

Run: `cargo test --manifest-path /home/boody/work/personal/kadr/Cargo.toml -p kadr-server metadata::public::tests`
Expected: FAIL on assertions (`resolve` stub returns `None`).

- [ ] **Step 3: Implement `PublicMetadataResolver` in `crates/kadr-server/src/metadata/public.rs`**

Implement:
1. `clean_lookup_title(raw: &str) -> (String, Option<i32>)`:
   - Strips bracketed noise `[...]` and quality tags `(1080p|720p|2160p|4K|BluRay|WEB-DL|x264|x265|HEVC)`.
   - Extracts trailing `(YYYY)` (`1888..=2100`) if present, replaces `.` and `_` with spaces when no spaces exist, collapses whitespace.
2. `strip_html_tags(raw: &str) -> String`:
   - Converts `<br>`, `<br/>`, `</p>` to spaces/newlines, strips `<...>` tags, decodes `&amp;`, `&quot;`, `&#39;`, `&apos;`, `&lt;`, `&gt;`, `&nbsp;`, collapses whitespace, and trims.
3. **IMDb Suggestion client**:
   - Note: IMDb's suggestion path uses `https://v3.sg.media-imdb.com/suggestion/{first_ascii_alnum_lower_or_x}/{urlencoding::encode(q)}.json` (using `'x'` or lowercase first ASCII alphanumeric character—note we verified `/suggestion/x/{query}.json` works universally for all queries!). Use `{imdb_suggestion_base}/x/{encoded}.json`.
   - Filters `d` items by allowed `qid` (`["movie", "tvMovie", "short", "video"]` for movies; `["tvSeries", "tvMiniSeries"]` for shows/anime).
   - Scores exact normalized title match (`+100`), prefix/contains (`+40`), and year proximity (`y == year` -> `+50`, `(y - year).abs() == 1` -> `+25`, `> 2` years off when `year.is_some()` -> reject unless title is unique exact match without year conflict).
4. **TVMaze client**:
   - `lookup_by_imdb(imdb_id)` (`{tvmaze_base}/lookup/shows?imdb={imdb_id}`, reqwest default redirect policy follows the 301 to `/shows/{id}` automatically) and fallback `search_shows(title, year)` (`{tvmaze_base}/search/shows?q={encoded}`).
   - Extracts `summary` via `strip_html_tags`, `image.original.or(image.medium)`, `genres`, `rating.average`, `network.name.or(webChannel.name)`, `premiered` year.
5. **Wikidata `P345` + Wikipedia REST Summary client**:
   - Given `imdb_id`, queries `{wikidata_api_url}?action=query&list=search&srsearch=haswbstatement:P345={imdb_id}&format=json` -> takes first Q-ID `title` (e.g. `"Q25188"`), then `{wikidata_api_url}?action=wbgetentities&ids={qid}&props=sitelinks&format=json`.
   - Extracts language code prefix from `language` (e.g. `"ar-EG"` -> `"ar"`, `"en-US"` -> `"en"`), checks `{lang}wiki` sitelink first, falling back to `"enwiki"`.
   - Fetches `{wiki_base}/api/rest_v1/page/summary/{urlencoding::encode(&page_title.replace(' ', "_"))}` -> extracts `extract` (ignoring `"disambiguation"` type pages) and `originalimage.source.or(thumbnail.source)`.
   - Direct Wikipedia search fallback when `imdb_id` is `None`: queries `{wiki_base}/w/api.php?action=query&list=search&srsearch={encoded_query}&limit=3&format=json` (`"{title} {year} film"` for Movie, `"{title} television series"` for Show), checks `/api/rest_v1/page/summary/{top}`, and accepts if `type != "disambiguation"` and (`description` or `extract` mentions film/movie/animated/series/anime/مسلسل/فيلم).
6. Wrap `resolve(...)` in `tokio::time::timeout(Duration::from_secs(8), ...)`.

- [ ] **Step 4: Run `metadata::public` unit tests to verify PASS**

Run: `cargo test --manifest-path /home/boody/work/personal/kadr/Cargo.toml -p kadr-server metadata::public::tests`
Expected: PASS (all 5 unit/mock-HTTP tests green).

- [ ] **Step 5: Commit in `/home/boody/work/personal/kadr`**

```bash
git -C /home/boody/work/personal/kadr add crates/kadr-server/src/metadata
git -C /home/boody/work/personal/kadr commit -m "feat(metadata): add zero-key PublicMetadataResolver (IMDb + TVMaze + Wikidata/Wikipedia)"
```

---

### Task 4: `MetadataService` Orchestration, Settings, Cooldown, Batch Queue & REST Routes (`kadr-server`)

**Files:**
- Modify: `/home/boody/work/personal/kadr/crates/kadr-server/src/metadata/settings.rs`
- Modify: `/home/boody/work/personal/kadr/crates/kadr-server/src/metadata/mod.rs`
- Modify: `/home/boody/work/personal/kadr/crates/kadr-server/src/api/metadata_routes.rs`
- Create: `/home/boody/work/personal/kadr/crates/kadr-server/tests/auto_enrich_api_test.rs`

**Interfaces:**
- Produces in `crate::metadata::settings`:
  - `pub const KEY_PUBLIC_AUTO_ENRICH: &str = "metadata.public_auto_enrich";`
  - `StoredMetadataSettings.public_auto_enrich: bool` (defaults to `true`)
  - `MetadataSettingsResponse.public_auto_enrich: bool`
  - `MetadataSettingsUpdate.public_auto_enrich: Option<bool>`
- Produces on `MetadataService`:
  - `pub fn with_public_resolver(mut self, resolver: PublicMetadataResolver) -> Self`
  - `pub async fn auto_enrich_item(&self, item_id: i64, force: bool) -> Result<AutoEnrichStatus, MetadataServiceError>` where `pub enum AutoEnrichStatus { Updated, Unchanged, Skipped }`
  - `pub async fn enqueue_auto_enrich_batch(self: &Arc<Self>, item_ids: Vec<i64>, event_bus: Arc<EventBus>) -> usize`
  - `pub async fn auto_enrich_library(&self, library_id: &str) -> Result<EnrichLibraryResult, MetadataServiceError>`
- Produces HTTP endpoints:
  - `POST /api/v1/items/{id}/auto-enrich` -> `200 OK` `{ "status": "updated" | "unchanged" | "skipped", "details": ItemDetailsPayload }`
  - `POST /api/v1/items/auto-enrich-batch` -> `202 Accepted` `{ "queued": usize }`
  - `POST /api/v1/admin/libraries/{id}/auto-enrich` -> `200 OK` `EnrichLibraryResult`

- [ ] **Step 1: Write failing E2E API tests in `crates/kadr-server/tests/auto_enrich_api_test.rs`**

Create `/home/boody/work/personal/kadr/crates/kadr-server/tests/auto_enrich_api_test.rs` testing:
1. `GET /api/v1/admin/settings/metadata` returns `public_auto_enrich: true` by default on a fresh database, and `PUT` toggles it.
2. Standard (non-admin) authenticated user calling `POST /api/v1/items/{id}/auto-enrich` on a Movie that currently has only a `thumbnails/` placeholder poster and `overview: None`:
   - Downloads the mock vertical JPEG poster via `ArtworkDownloader` (`allow_private_hosts: true` in test), saves to `artwork/item_{id}_poster.jpg`,
   - Returns `status: "updated"`, `details.overview == Some(...)`, `details.card.poster_is_placeholder == false`, and `details.card.poster_url` containing `?v=`.
3. Unmatched item stamps `auto_enrich_attempted_at`; immediate second `POST /api/v1/items/{id}/auto-enrich` (`force: false`) returns `status: "skipped"` with `0` upstream HTTP hits, while `{ "force": true }` bypasses cooldown and hits upstream again.
4. Item inside `is_private: true` library returns `status: "skipped"` when `force: false` even when unlocked, making `0` upstream HTTP calls.
5. `POST /api/v1/items/auto-enrich-batch` returns `202 Accepted` `{ "queued": 1 }`, enriches in the background, and emits `SystemEvent::LibraryUpdated` on `EventBus`.

- [ ] **Step 2: Run the new integration test to confirm it fails**

Run: `cargo test --manifest-path /home/boody/work/personal/kadr/Cargo.toml -p kadr-server --test auto_enrich_api_test`
Expected: FAIL (missing `public_auto_enrich` field, `with_public_resolver`, and routes).

- [ ] **Step 3: Implement settings, `MetadataService` orchestration, scan hook, and routes**

1. **`crates/kadr-server/src/metadata/settings.rs`**:
   - Add `pub const KEY_PUBLIC_AUTO_ENRICH: &str = "metadata.public_auto_enrich";`.
   - Set `public_auto_enrich: true` in `StoredMetadataSettings::default()`.
   - Read/write `KEY_PUBLIC_AUTO_ENRICH` in `load_metadata_settings` and `update_metadata_settings`, and include `public_auto_enrich` in `MetadataSettingsResponse` and `MetadataSettingsUpdate` (update existing unit tests in `settings.rs` / `MetadataSettingsPanel` tests if any check exact struct fields).
2. **`crates/kadr-server/src/metadata/mod.rs`**:
   - Add fields to `MetadataService`:
     - `lib_repo: LibraryRepository` (initialized via `LibraryRepository::new(media_repo.pool().clone())`)
     - `public_resolver: PublicMetadataResolver`
     - `enrich_semaphore: Arc<tokio::sync::Semaphore>` (`Semaphore::new(2)`)
     - `in_flight: Arc<tokio::sync::Mutex<HashMap<i64, Arc<tokio::sync::Notify>>>>`
   - Define `pub const AUTO_ENRICH_COOLDOWN_SECS: i64 = 7 * 86_400;`.
   - Implement helper `needs_public_enrichment(item: &MediaItem) -> (bool, bool)` returning `(needs_overview, needs_poster)`:
     - Only for `MediaType::Movie | MediaType::Show | MediaType::Anime`.
     - `needs_overview`: `!item.locked_fields.iter().any(|f| f == "overview") && item.metadata.overview.as_deref().map(str::trim).unwrap_or("").is_empty()`.
     - `needs_poster`: `!item.locked_fields.iter().any(|f| f == "poster_path") && !kadr_core::models::has_real_poster(item)`.
   - Implement `is_on_cooldown(item: &MediaItem, now: i64) -> bool`: reads `item.metadata.extra.get("auto_enrich_attempted_at").and_then(|v| v.as_i64())` and returns `ts > 0 && now.saturating_sub(ts) < AUTO_ENRICH_COOLDOWN_SECS`.
   - Implement `auto_enrich_item(&self, item_id: i64, force: bool) -> Result<AutoEnrichStatus, MetadataServiceError>`:
     - Checks settings (`if !force && !settings.public_auto_enrich { return Ok(AutoEnrichStatus::Skipped); }`).
     - Loads item + library; if `lib.is_private && !force`, returns `Ok(AutoEnrichStatus::Skipped)`.
     - Checks `(needs_overview, needs_poster)`; if neither needed, returns `Ok(AutoEnrichStatus::Skipped)`.
     - If `!force && is_on_cooldown(&item, now)`, returns `Ok(AutoEnrichStatus::Skipped)`.
     - **In-flight deduplication**: locks `self.in_flight`; if `item_id` already has a `Notify`, clones it, drops lock, awaits `notify.notified().await`, and returns `Ok(AutoEnrichStatus::Unchanged)` (caller re-resolves latest DB item!). Otherwise inserts `Arc::new(Notify::new())` (with a drop/cleanup guard that removes `item_id` and calls `notify.notify_waiters()`).
     - Acquires `let _permit = self.enrich_semaphore.acquire().await.ok();`.
     - Calls `self.public_resolver.resolve(item.item_type, &item.title, item.release_year, &settings.language).await`.
     - If `needs_poster` and `resolved.poster_url` is `Some(url)`, downloads via `self.download_artwork(item_id, ArtworkSlot::Poster, &url).await` (logging warn on error without failing `overview`).
     - Builds `AutoEnrichmentPatch` with `attempted_at: now` and calls `self.media_repo.apply_auto_enrichment(item_id, &patch).await`.
     - Returns `Updated` if `changed == true`, else `Unchanged`.
   - Update `enrich_ingested_batch`:
     - First runs TMDb auto-fetch if `settings.enabled && settings.auto_fetch_on_scan && !settings.api_key.trim().is_empty()`.
     - Then, if `settings.public_auto_enrich`, iterates candidate Movies and parent `Show` items (skipping `is_private` libraries) and calls `self.auto_enrich_item(item_id, false).await`, adding `item.library_id` to `updated_libs` when `Updated`, then emitting `SystemEvent::LibraryUpdated`.
   - Implement `enqueue_auto_enrich_batch(self: &Arc<Self>, item_ids: Vec<i64>, event_bus: Arc<EventBus>) -> usize` and `auto_enrich_library(&self, library_id: &str) -> Result<EnrichLibraryResult, MetadataServiceError>`.
3. **`crates/kadr-server/src/api/metadata_routes.rs`**:
   - Register `.route("/api/v1/items/{id}/auto-enrich", post(auto_enrich_item_handler))`, `.route("/api/v1/items/auto-enrich-batch", post(auto_enrich_batch_handler))`, and `.route("/api/v1/admin/libraries/{id}/auto-enrich", post(auto_enrich_library_handler))`.
   - In `auto_enrich_item_handler`: uses `AuthUser` + `UnlockedLibraries`; accepts optional JSON body `Option<Json<AutoEnrichBody>>` (`#[derive(Default, Deserialize)] pub struct AutoEnrichBody { #[serde(default)] pub force: bool }`) or empty body (`axum::body::Bytes` parsed with fallback to `AutoEnrichBody::default()` so clients sending either `{}` or empty POST succeed!). If `item.item_type == MediaType::Episode`, resolves parent `Show` via `media_repo.find_show_by_title(&item.library_id, series_title)` and enriches that `Show` ID, then resolves `ItemDetailsPayload` for `item_id`. Emits `emit_library_updated` when `status == Updated`.

- [ ] **Step 4: Run full server test suite (`cargo test --workspace`)**

Run: `cargo test --manifest-path /home/boody/work/personal/kadr/Cargo.toml --workspace`
Expected: PASS across all crates and E2E suites.

- [ ] **Step 5: Commit in `/home/boody/work/personal/kadr`**

```bash
git -C /home/boody/work/personal/kadr add crates/kadr-server
git -C /home/boody/work/personal/kadr commit -m "feat(server): wire zero-key auto-enrich endpoints, batch queue, cooldown, and scan hook"
```

---

### Task 5: `kadr-tizenos` API Client & Focus-Safe `ItemDetailModal` Auto-Enrichment

**Files:**
- Modify: `/home/boody/work/personal/kadr-tizenos/src/types/ast.ts`
- Modify: `/home/boody/work/personal/kadr-tizenos/src/types/kadr.ts`
- Modify: `/home/boody/work/personal/kadr-tizenos/src/api/items.ts`
- Modify: `/home/boody/work/personal/kadr-tizenos/src/screens/ItemDetailModal.tsx`
- Create: `/home/boody/work/personal/kadr-tizenos/tests/autoEnrichDetailAndShelves.test.tsx`

**Interfaces:**
- Produces in `src/api/items.ts`:
  - `export type AutoEnrichStatus = 'updated' | 'unchanged' | 'skipped';`
  - `export interface AutoEnrichResult { status: AutoEnrichStatus; details: MediaItemDetail; }`
  - `export function normalizeMediaItemDetail(data: any, fallbackId?: number | string): MediaItemDetail`
  - `export async function autoEnrichMediaItem(client: ApiClient, itemId: number | string, force?: boolean): Promise<AutoEnrichResult>`
  - `export async function enqueueAutoEnrichBatch(client: ApiClient, itemIds: Array<number | string>): Promise<void>`
  - `export function collectCardsNeedingEnrich(cards: ReadonlyArray<{ id?: number | string; media_type?: string; poster_url?: string | null; poster_is_placeholder?: boolean }>): number[]`
  - `export function resetAutoEnrichSessionCache(): void` (for deterministic unit tests)
- Adds prop to `ItemDetailModalProps`:
  - `onItemUpdated?: (updated: MediaItemDetail) => void;`

- [ ] **Step 1: Write failing Vitest tests for `ItemDetailModal` in `tests/autoEnrichDetailAndShelves.test.tsx`**

Create `/home/boody/work/personal/kadr-tizenos/tests/autoEnrichDetailAndShelves.test.tsx` covering:
1. Opening `ItemDetailModal` for a movie with `overview: undefined` and `card.subtitle: "2010 • 1080p"` does **not** render `"2010 • 1080p"` as the synopsis paragraph.
2. Opening `ItemDetailModal` for a movie or show missing `overview` or with `poster_is_placeholder: true` automatically calls `POST /api/v1/items/42/auto-enrich` (`force: false`), displays `data-testid="detail-enriching-status"`, swaps in the returned `overview` and `?v=` poster URL when `status === 'updated'`, calls `onItemUpdated`, and keeps D-pad focus on `detail-play-btn`.
3. When `auto-enrich` returns `status: 'unchanged'` and `overview` is still missing, renders `id="detail-fetch-info-btn"` (`Fetch Info`), and activating it calls `POST /api/v1/items/42/auto-enrich` with `{ force: true }`.

- [ ] **Step 2: Run Vitest on the new test file to verify it fails**

Run: `npm --prefix /home/boody/work/personal/kadr-tizenos test -- --run tests/autoEnrichDetailAndShelves.test.tsx`
Expected: FAIL (`card.subtitle` is still rendered as overview; no `/auto-enrich` request fired).

- [ ] **Step 3: Implement TV types, `src/api/items.ts` helpers, and `ItemDetailModal.tsx` updates**

1. Add `poster_is_placeholder?: boolean;` to `CardViewModel` (`src/types/ast.ts`), `MediaItemDetail` (`src/types/kadr.ts`), and `SearchResultItem` (`src/types/kadr.ts`).
2. In `/home/boody/work/personal/kadr-tizenos/src/api/items.ts`:
   - Refactor `fetchMediaItem` normalization into `export function normalizeMediaItemDetail(data: any, fallbackId?: number | string): MediaItemDetail`, mapping `result.poster_is_placeholder = Boolean(data.poster_is_placeholder ?? card.poster_is_placeholder);`.
   - Implement `autoEnrichMediaItem(client, itemId, force = false)` posting `{ force }` to `/api/v1/items/${itemId}/auto-enrich` and normalizing `res.details` with `normalizeMediaItemDetail(res.details, itemId)`.
   - Implement session-deduped `enqueueAutoEnrichBatch(client, itemIds)` (module `Set<string>` capped at `2000`, slicing up to `24` new numeric IDs, posting `{ item_ids }` to `/api/v1/items/auto-enrich-batch` and catching errors silently) + `collectCardsNeedingEnrich` (filtering `media_type` in `['movie', 'show', 'anime']` where `!card.poster_url || Boolean(card.poster_is_placeholder)`).
3. In `/home/boody/work/personal/kadr-tizenos/src/screens/ItemDetailModal.tsx`:
   - Import `Sparkles` from `lucide-react` and `autoEnrichMediaItem` from `../api/items`.
   - Fix line 685:
     ```ts
     const resolvedOverview =
       typeof effectiveItem?.overview === 'string' && effectiveItem.overview.trim().length > 0
         ? effectiveItem.overview.trim()
         : undefined;
     ```
   - Compute:
     ```ts
     const resolvedMediaType = (
       effectiveItem?.media_type ??
       effectiveItem?.card?.media_type ??
       (isShow ? 'show' : '')
     ).toLowerCase();
     const isPlaceholderPoster = Boolean(
       effectiveItem?.poster_is_placeholder ?? effectiveItem?.card?.poster_is_placeholder
     );
     const isAutoEnrichEligible =
       resolvedId !== undefined &&
       resolvedId !== null &&
       !String(resolvedLibraryId ?? '').startsWith('plugin://') &&
       !String(resolvedFolderPath ?? '').startsWith('plugin://') &&
       (resolvedMediaType === 'movie' ||
         resolvedMediaType === 'show' ||
         resolvedMediaType === 'anime' ||
         isShow);
     const needsMetadataOrPoster =
       !resolvedOverview || !resolvedPosterUrl || isPlaceholderPoster;
     ```
   - Add state `[isEnriching, setIsEnriching] = useState(false)` and `autoCheckedIdRef = useRef<string | null>(null)`.
   - Add `useEffect` that runs once per `String(resolvedId)` when `effectiveOpen && isAutoEnrichEligible && needsMetadataOrPoster`, calling `autoEnrichMediaItem(fallbackClient, resolvedId, false)`. When `res.status === 'updated'` and still viewing the same `resolvedId`, call `setLocalItem(res.details)` and `onItemUpdated?.(res.details)`.
   - Add `handleManualFetchInfo` callback calling `autoEnrichMediaItem(fallbackClient, resolvedId, true)`.
   - Render non-focusable `<p data-testid="detail-enriching-status" className="text-[#a8a29e] italic text-lg mb-5">Fetching description &amp; poster…</p>` when `!resolvedOverview && isEnriching`.
   - When `isAutoEnrichEligible && needsMetadataOrPoster && !isEnriching`, include `SecondaryDetailActionButton` with `id="detail-fetch-info-btn"`, `label="Fetch Info"`, and `<Sparkles className="w-5 h-5 mr-2.5 text-[#ffb871] shrink-0" style={{ marginRight: '10px' }} />` in `remote-action-strip` right before `detail-close-btn` (zero `gap-*` classes!).

- [ ] **Step 4: Run Vitest to verify tests pass**

Run: `npm --prefix /home/boody/work/personal/kadr-tizenos test -- --run tests/autoEnrichDetailAndShelves.test.tsx tests/ItemDetailModal.test.tsx`
Expected: PASS.

- [ ] **Step 5: Commit in `/home/boody/work/personal/kadr-tizenos`**

```bash
git -C /home/boody/work/personal/kadr-tizenos add src/types/ast.ts src/types/kadr.ts src/api/items.ts src/screens/ItemDetailModal.tsx tests/autoEnrichDetailAndShelves.test.tsx
git -C /home/boody/work/personal/kadr-tizenos commit -m "feat(detail): auto-fetch missing movie/series description & poster and remove subtitle fallback"
```

---

### Task 6: `kadr-tizenos` Shelf Batch Self-Healing, Flicker-Free Refresh & SSE Wiring

**Files:**
- Modify: `/home/boody/work/personal/kadr-tizenos/src/screens/BrowseScreen.tsx`
- Modify: `/home/boody/work/personal/kadr-tizenos/src/screens/FolderBrowserModal.tsx`
- Modify: `/home/boody/work/personal/kadr-tizenos/src/screens/SearchView.tsx`
- Modify: `/home/boody/work/personal/kadr-tizenos/src/App.tsx`
- Modify: `/home/boody/work/personal/kadr-tizenos/tests/autoEnrichDetailAndShelves.test.tsx`

**Interfaces:**
- Consumes: `enqueueAutoEnrichBatch`, `collectCardsNeedingEnrich` from `src/api/items.ts`; `onItemUpdated` on `ItemDetailModal`.

- [ ] **Step 1: Add failing shelf batch-enrich & SSE refresh tests to `tests/autoEnrichDetailAndShelves.test.tsx`**

Append tests verifying:
1. Rendering `BrowseScreen` with a carousel containing a `movie` card (`poster_is_placeholder: true`) and a `music` card (`poster_url: undefined`) fires `POST /api/v1/items/auto-enrich-batch` with **only** the movie's ID, and re-rendering the same card does not re-post the already-queued ID in the same session.
2. When `BrowseScreen` already has a `layout` rendered for `activeTab` and `refreshKey` increments, it fetches the updated `ScreenLayout` without flashing the loading state (`WidgetRenderer` remains mounted with active focus intact).
3. In `App.tsx`, receiving a `library:updated` SSE event re-fetches the active `BrowseScreen` layout so updated `?v=` posters appear automatically.

- [ ] **Step 2: Run Vitest to confirm new shelf/SSE tests fail**

Run: `npm --prefix /home/boody/work/personal/kadr-tizenos test -- --run tests/autoEnrichDetailAndShelves.test.tsx`
Expected: FAIL (`auto-enrich-batch` not called; `App.tsx` does not bump `screenRefreshKey` on `library:updated`).

- [ ] **Step 3: Wire batch enrichment & flicker-free SSE refresh in `BrowseScreen`, `FolderBrowserModal`, `SearchView`, and `App.tsx`**

1. In `/home/boody/work/personal/kadr-tizenos/src/screens/BrowseScreen.tsx`:
   - Track `loadedLayoutTabRef = useRef<string | null>(null)` (cleared when switching to `'playlists' | 'search' | 'settings'`). In the layout-fetch `useEffect` (line 1033), only call `setLoading(true)` when `loadedLayoutTabRef.current !== activeTab || layoutRef.current === null`, so `refreshKey` updates swap `layout` in place without unmounting focused cards! Set `loadedLayoutTabRef.current = activeTab` when `fetchScreenLayout` resolves.
   - Add a `useEffect` on `layout`: collect cards from `hero_banner` (`widget.data`), `carousel` (`widget.items`), and `grid` (`widget.items`), pass to `collectCardsNeedingEnrich`, and if non-empty call `void enqueueAutoEnrichBatch(client, ids)`.
2. In `/home/boody/work/personal/kadr-tizenos/src/screens/FolderBrowserModal.tsx`:
   - When `folderData?.items` loads, pass `folderData.items` to `collectCardsNeedingEnrich` and call `void enqueueAutoEnrichBatch(client, ids)`.
3. In `/home/boody/work/personal/kadr-tizenos/src/screens/SearchView.tsx`:
   - When `results` loads, filter `results` where `(r.item_type === 'movie' || r.item_type === 'show' || r.item_type === 'anime') && (!r.overview || !r.poster_url || r.poster_is_placeholder)` and call `void enqueueAutoEnrichBatch(client, ids)`.
4. In `/home/boody/work/personal/kadr-tizenos/src/App.tsx`:
   - In the SSE subscription (`type === 'library:updated'`, line 195), add `setScreenRefreshKey((k) => k + 1);`.
   - Pass `onItemUpdated={(updated) => { setActiveItem(updated); setScreenRefreshKey((k) => k + 1); if (folderBrowserState) setFolderRefreshKey((k) => k + 1); }}` to `<ItemDetailModal />`.
   - Also call `resetAutoEnrichSessionCache()` inside `handleSwitchServer` so switching servers resets the session set cleanly.

- [ ] **Step 4: Run full `kadr-tizenos` CI gates (zero-`gap-*`, full Vitest suite, dual `tsconfig` + Chrome 69 build)**

Run: `cd /home/boody/work/personal/kadr-tizenos && (! grep -rn "gap-" src/) && npm test -- --run && npm run build`
Expected: PASS (0 `gap-*` matches, all 69+ test files passing, clean `chrome69` bundle build).

- [ ] **Step 5: Commit in `/home/boody/work/personal/kadr-tizenos`**

```bash
git -C /home/boody/work/personal/kadr-tizenos add src/screens/BrowseScreen.tsx src/screens/FolderBrowserModal.tsx src/screens/SearchView.tsx src/App.tsx tests/autoEnrichDetailAndShelves.test.tsx
git -C /home/boody/work/personal/kadr-tizenos commit -m "feat(browse): self-heal missing shelf posters in background and refresh on library:updated SSE"
```

---

### Task 7: `kadr/web` Client Auto-Enrich, Shelf Live Refresh & Admin Toggle

**Files:**
- Modify: `/home/boody/work/personal/kadr/web/src/types/index.ts`
- Modify: `/home/boody/work/personal/kadr/web/src/api/client.ts`
- Modify: `/home/boody/work/personal/kadr/web/src/components/browse/CarouselWidget.tsx`
- Modify: `/home/boody/work/personal/kadr/web/src/components/browse/GridWidget.tsx`
- Modify: `/home/boody/work/personal/kadr/web/src/components/browse/FolderBrowser.tsx`
- Modify: `/home/boody/work/personal/kadr/web/src/components/browse/BrowseScreen.tsx`
- Modify: `/home/boody/work/personal/kadr/web/src/components/browse/ItemDetailsModal.tsx`
- Modify: `/home/boody/work/personal/kadr/web/src/components/admin/MetadataSettingsPanel.tsx`
- Modify: `/home/boody/work/personal/kadr/web/src/components/browse/ItemDetailsModal.test.tsx`
- Modify: `/home/boody/work/personal/kadr/web/src/components/admin/MetadataSettingsPanel.test.tsx`

**Interfaces:**
- Produces in `web/src/types/index.ts`:
  - `CardViewModel.poster_is_placeholder?: boolean`
  - `MetadataSettings.public_auto_enrich?: boolean` (treated as `true` when undefined for safety)
  - `UpdateMetadataSettingsPayload.public_auto_enrich?: boolean`
  - `export interface AutoEnrichItemResponse { status: 'updated' | 'unchanged' | 'skipped'; details: ItemDetailsPayload; }`
- Produces on `ApiClient` (`web/src/api/client.ts`):
  - `autoEnrichItem(itemId: number, force = false): Promise<AutoEnrichItemResponse>`
  - `autoEnrichBatch(itemIds: number[]): Promise<{ queued: number }>` (deduped per session `Set<number>`)
  - `autoEnrichLibrary(libraryId: string): Promise<EnrichLibraryResponse>`
  - `collectCardsNeedingEnrich(cards: CardViewModel[]): number[]`

- [ ] **Step 1: Add failing Vitest tests in `ItemDetailsModal.test.tsx` and `MetadataSettingsPanel.test.tsx`**

1. In `/home/boody/work/personal/kadr/web/src/components/browse/ItemDetailsModal.test.tsx`, add tests verifying:
   - Opening `ItemDetailsModal` for a movie with `overview: undefined` and `card.poster_is_placeholder: true` automatically calls `api.autoEnrichItem(itemId, false)` and updates rendered synopsis + poster when `status === 'updated'`.
   - Clicking the **`Fetch Info`** button calls `api.autoEnrichItem(itemId, true)` even for a non-admin standard user.
2. In `/home/boody/work/personal/kadr/web/src/components/admin/MetadataSettingsPanel.test.tsx`, add a test verifying the **`Automatic Public Metadata & Posters`** checkbox renders checked when `public_auto_enrich: true` and sends `public_auto_enrich` in `updateMetadataSettings`.

- [ ] **Step 2: Run web Vitest on those two files to verify failure**

Run: `npm --prefix /home/boody/work/personal/kadr/web test -- --run src/components/browse/ItemDetailsModal.test.tsx src/components/admin/MetadataSettingsPanel.test.tsx`
Expected: FAIL (`api.autoEnrichItem` missing; `Automatic Public Metadata & Posters` checkbox missing).

- [ ] **Step 3: Implement web client auto-enrichment, `imageFailed` resets, silent shelf refresh, and Admin toggle**

1. **`web/src/types/index.ts` & `web/src/api/client.ts`**:
   - Add types and `autoEnrichItem`, session-deduped `autoEnrichBatch` (chunking up to 24 IDs, swallowing background errors), `autoEnrichLibrary`, and `collectCardsNeedingEnrich`.
2. **`CarouselWidget.tsx`, `GridWidget.tsx`, and `FolderBrowser.tsx`**:
   - Add `useEffect(() => { setImageFailed(false); }, [posterUrl]);` in `MediaCard` / `GridCard` so cards whose initial poster 404'd immediately render the newly enriched `?v=` poster once updated.
3. **`ItemDetailsModal.tsx`**:
   - Add `[autoEnriching, setAutoEnriching] = useState(false)` and `autoCheckedIdRef = useRef<number | null>(null)`.
   - When `details` loads for a `'movie' | 'show' | 'anime'` item missing `details.overview?.trim()` or `!details.card?.poster_url || details.card?.poster_is_placeholder`, if `typeof api.autoEnrichItem === 'function'` and `autoCheckedIdRef.current !== itemId`:
     - Mark `autoCheckedIdRef.current = itemId`, set `autoEnriching = true`, call `api.autoEnrichItem(itemId, false)`.
     - On `res.status === 'updated'`, call `handleMetadataUpdated(res.details)` and dispatch `window.dispatchEvent(new CustomEvent('kadr:metadata-updated'))`.
   - Show *"Fetching description & poster…"* in the synopsis block while `!details.overview && autoEnriching`, and render a **`Fetch Info`** button (for any authenticated user when eligible & still missing overview or real poster, calling `api.autoEnrichItem(itemId, true)`). Also dispatch `kadr:metadata-updated` inside `handleMetadataUpdated` so manual edits/Identify also refresh shelves!
4. **`BrowseScreen.tsx` & `FolderBrowser.tsx`**:
   - On layout/folder load, extract visible cards via `collectCardsNeedingEnrich` and call `void api.autoEnrichBatch(ids)` (guarded by `typeof api.autoEnrichBatch === 'function'` so mocked `api` objects in unrelated unit tests never throw!).
   - Subscribe to `window` `'kadr:metadata-updated'` AND (when `typeof EventSource !== 'undefined'`) SSE `/api/v1/events` (`library:updated`, with `?token=` via `api.getToken()`) to trigger a **silent** background re-fetch (`getScreen` / `getLibraryFolders` without flipping `loading = true`) so shelf posters swap smoothly without skeleton flicker.
5. **`MetadataSettingsPanel.tsx`**:
   - Add state `[publicAutoEnrich, setPublicAutoEnrich] = useState<boolean>(initialSettings?.public_auto_enrich ?? true)`, sync from `getMetadataSettings()` (`res.public_auto_enrich ?? true`), include `public_auto_enrich: publicAutoEnrich` in `handleSave`, and render a top checkbox section labeled **`Automatic Public Metadata & Posters`** (`aria-label="Automatic Public Metadata & Posters"`).

- [ ] **Step 4: Run the full `kadr/web` test suite, build `web/dist`, and verify full Rust workspace**

Run: `npm --prefix /home/boody/work/personal/kadr/web test -- --run && npm --prefix /home/boody/work/personal/kadr/web run build && cargo test --manifest-path /home/boody/work/personal/kadr/Cargo.toml --workspace`
Expected: PASS across all web Vitest suites, clean `web/dist` production build, and green `cargo test --workspace`.

- [ ] **Step 5: Commit in `/home/boody/work/personal/kadr`**

```bash
git -C /home/boody/work/personal/kadr add web
git -C /home/boody/work/personal/kadr commit -m "feat(web): add automatic movie/series metadata & poster enrichment, live shelf refresh, and admin toggle"
```
