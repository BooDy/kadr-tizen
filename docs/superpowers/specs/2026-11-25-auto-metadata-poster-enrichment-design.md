# Automatic Zero-Key Movie & Series Description and Poster Enrichment — Design Spec

**Date:** 2026-11-25
**Target Platforms:**
- Server: `kadr` (Rust / Axum / SQLite) — `/home/boody/work/personal/kadr`
- TV Client: `kadr-tizenos` (`Tizen 5.0+` / Chromium 69 & Web Dev Harness) — `/home/boody/work/personal/kadr-tizenos`
- Web Client: `kadr/web` (React / TypeScript SPA) — `/home/boody/work/personal/kadr/web`

---

## 1. Purpose & Problem Statement

Movies and TV series added to a self-hosted Kadr library frequently lack local `.nfo` metadata sidecars and local `poster.jpg` artwork. Today:
1. **No Out-of-the-Box Metadata Lookup:** `kadr` only includes an opt-in TMDb integration (`crates/kadr-server/src/metadata/`) that is disabled by default and requires the administrator to register for and configure a TMDb API key. Without an API key, `overview` remains empty and no official poster is ever fetched.
2. **Auto-Extracted `ffmpeg` Thumbnails Mask Missing Posters:** During ingestion (`IngestPipeline::process_file`) and lazy artwork streaming (`artwork_routes.rs`), when no local sidecar poster exists, Kadr extracts a 16:9 video frame into `<data_dir>/thumbnails/<hash>.jpg` and stores it in `metadata.poster_path` (and `IngestWorker` copies episode thumbnails onto newly created `Show` records). Clients have no way to distinguish an `ffmpeg` screenshot placeholder from a real theatrical poster, and `/api/v1/artwork/{id}/poster` sets `Cache-Control: public, max-age=86400`, causing upgraded posters to remain stale in client caches without URL cache-busting.
3. **Existing Libraries & Client Views Do Not Self-Heal:**
   - Already-ingested libraries with missing descriptions or `ffmpeg` frame thumbnails never automatically upgrade when browsed or opened on a client.
   - In `kadr-tizenos`, `ItemDetailModal.tsx` falls back from missing `overview` to `card.subtitle` (`"2024 • 1080p"`), repeating technical specs instead of a synopsis, and `App.tsx` does not refresh `BrowseScreen` shelves when `library:updated` SSE events arrive.

---

## 2. Goals & Non-Goals

### Goals
- **Zero-Key Out-of-the-Box Enrichment:** Automatically resolve missing plot descriptions (`overview`) and vertical theatrical posters for Movies and Series (`Movie`, `Show`, `Anime`) using keyless public APIs (**IMDb Suggestion JSON**, **TVMaze**, and **Wikidata / Wikipedia REST**), enabled by default with zero configuration.
- **Dual Triggering (Scan + Lazy Client On-Demand):**
  1. Automatically enrich newly scanned Movies and Series in the background after `IngestWorker` flushes a batch.
  2. Lazily enrich already-ingested Movies and Series when opened in Detail Modals (`POST /api/v1/items/{id}/auto-enrich`) or rendered on Browse/Folder/Search shelves with missing/placeholder posters (`POST /api/v1/items/auto-enrich-batch`).
- **Placeholder Upgrade Without Clobbering User Assets:** Replace `ffmpeg` frame-grab placeholders (`thumbnails/`) with downloaded posters stored locally in `<data_dir>/artwork/`, while never overwriting local sidecars (`poster.jpg`, `.nfo`) or user-locked metadata overrides (`locked_fields`).
- **Live Focus-Safe Client Updates:** Update `kadr-tizenos` and `kadr/web` so descriptions and cache-busted (`?v=`) posters swap in live without stealing D-pad or keyboard focus, with a manual **`Fetch Info`** (`force: true`) retry button when an item remains unmatched.

### Non-Goals
- Removing or breaking the existing optional TMDb manual `Identify` / Admin scraper workflow (existing TMDb endpoints and settings remain intact; if TMDb is also explicitly enabled and configured, TMDb enrichment continues to work as before).
- Sending filenames from PIN-locked **Private Libraries** (`library.is_private == true`) or personal media types (`HomeVideos`, `Music`, `Audiobook`, `LiveChannel`) to external APIs during automatic background or lazy lookups.

---

## 3. Server Architecture (`kadr`)

### 3.1 Zero-Key `PublicMetadataResolver` (`crates/kadr-server/src/metadata/public.rs`)

`PublicMetadataResolver` uses `reqwest::Client` with a polite `User-Agent` (`KadrMediaServer/0.4 (+https://github.com/BooDy/kadr)`), `5s` per-request timeout, `8s` overall per-item timeout, and injectable base URLs (`PublicProviderUrls`) for deterministic offline mock-HTTP tests.

#### Title Normalization
Before querying external endpoints, `clean_lookup_title(&str)` strips leftover bracketed tags (`[1080p]`, `(1080p)`), trailing year suffixes (`"Inception (2010)"` -> `"Inception"` + fallback year `2010`), and extra punctuation while preserving Unicode scripts (Arabic, Japanese, Latin, etc.).

#### Movie Resolution Pipeline (`MediaType::Movie`)
1. **IMDb Suggestion JSON** (`GET https://v3.sg.media-imdb.com/suggestion/x/{encoded_query}.json`):
   - Queries `"{title} {year}"` (or `"{title}"` if no year or zero hits).
   - Filters candidates with `qid` in `["movie", "tvMovie", "video", "short"]`.
   - Scores candidates by case-insensitive normalized title match and `release_year` (`±1` year tolerance when item has `release_year`).
   - Extracts `imdb_id` (`id`, e.g. `"tt1375666"`), high-res vertical `poster_url` (`i.imageUrl`), `release_year` (`y`), and lead cast (`s`).
2. **Wikidata `P345` Bridge -> Wikipedia REST Summary** (for plain-text `overview` and fallback poster):
   - If `imdb_id` was found, queries `GET https://www.wikidata.org/w/api.php?action=query&list=search&srsearch=haswbstatement:P345={imdb_id}&format=json` to get the exact Wikidata Q-ID (avoiding title disambiguation errors), then fetches sitelinks (`wbgetentities&props=sitelinks`) for the configured language prefix (e.g. `enwiki`, `arwiki`, fallback `enwiki`), and calls `GET https://{lang}.wikipedia.org/api/rest_v1/page/summary/{encoded_title}`.
   - If IMDb Suggestion yielded no match (e.g. regional/Arabic indie cinema), searches Wikipedia directly (`w/api.php?action=query&list=search&srsearch={title} {year} film`) and fetches `/api/rest_v1/page/summary/{top_title}` if the summary/description indicates a film.
   - Extracts `extract` (trimmed plain-text synopsis) and `originalimage.source` / `thumbnail.source` as fallback `poster_url`.

#### Series Resolution Pipeline (`MediaType::Show` | `MediaType::Anime`)
1. **IMDb Suggestion JSON** (`qid` in `["tvSeries", "tvMiniSeries"]`):
   - Resolves `imdb_id` (`tt...`) and theatrical vertical `poster_url` (`i.imageUrl`).
2. **TVMaze Public API**:
   - If `imdb_id` is known, calls `GET https://api.tvmaze.com/lookup/shows?imdb={imdb_id}` (follows 301 redirect up to 2 hops); otherwise calls `GET https://api.tvmaze.com/search/shows?q={title}` and picks the best title + premiere-year (`±1` year) match.
   - Extracts `summary` (stripping HTML tags `<p>`, `<b>`, `<i>`, `<br>` and decoding basic HTML entities into clean plain text), `image.original` / `image.medium` (preferring IMDb high-res or TVMaze `original` portrait), plus opportunistic `genres`, `rating.average`, and `network.name` / `webChannel.name` (`studio`).
3. **Wikipedia Fallback**:
   - If `overview` or `poster_url` is still missing, runs the Wikidata `P345` / Wikipedia television series summary lookup.

### 3.2 Placeholder Poster Detection & Cache-Busting (`kadr-core` & `kadr-server`)

1. **Pure Placeholder Check (`is_placeholder_poster`)**:
   - `is_thumbnail_poster_path(path: &str) -> bool` returns `true` when a normalized path (`\` -> `/`) contains `/thumbnails/` or starts with `thumbnails/`.
   - `is_placeholder_poster(item: &MediaItem) -> bool` returns `true` when `item.metadata.poster_path` is non-empty AND (`item.metadata.extra.get("poster_source").and_then(|v| v.as_str()) == Some("thumbnail")` OR `is_thumbnail_poster_path(poster_path)`).
   - `has_real_poster(item: &MediaItem) -> bool` returns `true` when `item.metadata.poster_path` is non-empty AND `!is_placeholder_poster(item)`.
   - In `IngestPipeline::process_file` and `artwork_routes.rs`, when an `ffmpeg` thumbnail is assigned to `poster_path`, `metadata.extra.insert("poster_source", "thumbnail")` is set; when a sidecar poster is found on disk, `metadata.extra.insert("poster_source", "sidecar")` is set.
2. **AST & Search Field + Cache-Busted `poster_url` (`CardViewModel`, `ItemDetailsPayload` & `SearchResultItem`)**:
   - Add `#[serde(default, skip_serializing_if = "std::ops::Not::not")] pub poster_is_placeholder: bool` to both `CardViewModel` (`crates/kadr-core/src/ast.rs`) and `SearchResultItem` (`crates/kadr-core/src/search.rs`). Since `ItemDetailsPayload` embeds `card: CardViewModel`, detail, shelf, and search responses all expose `poster_is_placeholder` consistently.
   - In `to_card_view_model_with_favorite` (`crates/kadr-server/src/resolver/card.rs`) and `SearchRepository::search` (`crates/kadr-storage/src/repos/search_repo.rs`):
     - `poster_is_placeholder` is set when the item has no real poster (`is_placeholder_poster(item)` or `poster_path` is empty on `SearchResultItem`).
     - If `item.metadata.extra.get("poster_rev")` contains a positive integer/string `rev`, `poster_url` is formatted as `format!("/api/v1/artwork/{id}/poster?v={rev}")` so browsers and Samsung Tizen WebViews immediately bypass cached `ffmpeg` screenshots once real artwork lands.

### 3.3 Non-Locking Persistence & Rescan Preservation (`kadr-storage`)

1. **`MediaItemRepository::apply_auto_enrichment(id: i64, patch: &AutoEnrichmentPatch)`**:
   - Runs in a SQLite write transaction:
     - Never modifies any field listed in `item.locked_fields`.
     - Sets `metadata.overview` only if currently empty (`None` or blank).
     - Sets `metadata.poster_path`, `extra["poster_source"] = "downloaded"`, and `extra["poster_rev"] = <unix_ts>` only if `!has_real_poster(&item)`.
     - Opportunistically fills empty `genres`, `rating`, `actors`, `director`, `studio`, and `release_year` if currently unset and unlocked.
     - Records `extra["auto_enrich_attempted_at"] = <unix_ts>`, `extra["auto_enrich_status"] = "matched" | "unmatched"`, and optional `extra["imdb_id"]` / `extra["tvmaze_id"]`.
     - **Does not append to `locked_fields`**, ensuring local sidecars dropped on disk later still take precedence.
2. **Rescan Preservation in `MediaItemRepository::upsert_batch`**:
   - When updating an existing row on rescan for unlocked fields:
     - Preserves `ex_meta.overview` when incoming `item.metadata.overview` is `None`.
     - Preserves `ex_meta.poster_path` (plus `poster_source` and `poster_rev`) when incoming `item.metadata.poster_path` is `None` or `is_thumbnail_poster_path(...)` AND `ex_meta` already has a real non-thumbnail poster (`!is_placeholder_poster`). If the user adds a real sidecar (`poster_source == "sidecar"`), the sidecar wins.
     - Preserves `ex_meta.genres`, `ex_meta.rating`, `ex_meta.actors`, `ex_meta.director`, `ex_meta.studio`, and `ex_meta.extra` enrichment keys (`imdb_id`, `tvmaze_id`, `auto_enrich_attempted_at`, `auto_enrich_status`) when incoming filesystem scan values are empty.

### 3.4 Settings, Concurrency, Cooldowns & Endpoints (`kadr-server`)

1. **Settings (`crates/kadr-server/src/metadata/settings.rs`)**:
   - Add SQLite setting key `KEY_PUBLIC_AUTO_ENRICH = "metadata.public_auto_enrich"` defaulting to **`true`**.
   - Extend `StoredMetadataSettings`, `MetadataSettingsResponse`, and `MetadataSettingsUpdate` with `pub public_auto_enrich: bool` (`#[serde(default = "default_true")]` on responses).
2. **Eligibility, Cooldown & Concurrency (`MetadataService`)**:
   - Eligible types: `MediaType::Movie`, `MediaType::Show`, `MediaType::Anime`.
   - Needs enrichment when: `overview` is blank (and unlocked) OR (`!has_real_poster(item)` and `"poster_path"` is unlocked).
   - **7-Day Cooldown (`604_800` seconds)**: If `force == false` and `extra["auto_enrich_attempted_at"]` is within `now - 604_800` and item still lacks missing fields, skip immediately (`AutoEnrichOutcome::Skipped`).
   - **Privacy Guardrail**: If `library.is_private` and `force == false`, skip immediately without external network calls.
   - **Concurrency & In-Flight Deduplication**: `MetadataService` holds an `Arc<tokio::sync::Semaphore>` (`2` permits) and an `Arc<tokio::sync::Mutex<HashMap<i64, Arc<tokio::sync::Notify>>>>` so concurrent requests for the same `item_id` share a single upstream run and wait on `Notify::notified()`.
   - **Scan Hook (`enrich_ingested_batch`)**: Runs whenever either `(settings.enabled && settings.auto_fetch_on_scan && !settings.api_key.is_empty())` (existing TMDb path) OR `settings.public_auto_enrich` (default zero-key path) is active, enriching newly ingested Movies and parent `Show` records and publishing `SystemEvent::LibraryUpdated`.
3. **New REST Endpoints (`crates/kadr-server/src/api/metadata_routes.rs`)**:
   - `POST /api/v1/items/{id}/auto-enrich`
     - Auth: `AuthUser` + `UnlockedLibraries` (standard & admin users).
     - Body (optional JSON, defaults empty): `{ "force": Option<bool> }`.
     - Behavior: Verifies item visibility. If `item.item_type == MediaType::Episode`, looks up its parent `Show` via `series_title` in `item.library_id` and targets the parent `Show` for enrichment while still returning `ItemDetailsPayload` for `{id}`. Runs `MetadataService::auto_enrich_item(target_id, force)`. Emits `SystemEvent::LibraryUpdated` if updated.
     - Response `200 OK`:
       ```json
       {
         "status": "updated",
         "details": { "...ItemDetailsPayload..." }
       }
       ```
       (`status` is `"updated"`, `"unchanged"`, or `"skipped"`).
   - `POST /api/v1/items/auto-enrich-batch`
     - Auth: `AuthUser` + `UnlockedLibraries`.
     - Body: `{ "item_ids": Vec<i64> }` (truncated server-side to max `24` unique IDs).
     - Behavior: Filters out non-existent items, items in locked/private libraries, and items not eligible or on cooldown; spawns background enrichment on `MetadataService` semaphore; emits one `SystemEvent::LibraryUpdated` per library where `>= 1` item updated.
     - Response `202 Accepted`: `{ "queued": usize }`.
   - `POST /api/v1/admin/libraries/{id}/auto-enrich`
     - Auth: `RequireAdmin` + `UnlockedLibraries`.
     - Behavior: Runs zero-key `MetadataService::auto_enrich_library(&library_id)` across all eligible Movies/Shows in the library (similar to existing `/tmdb/enrich`, returning `EnrichLibraryResult { scanned, matched, skipped, errors }`) and emits `SystemEvent::LibraryUpdated` when `matched > 0`.

---

## 4. Client Architecture

### 4.1 Samsung Tizen TV Client (`kadr-tizenos`)

1. **Types & API Client (`src/types/ast.ts`, `src/types/kadr.ts`, `src/api/items.ts`)**:
   - Add `poster_is_placeholder?: boolean` to `CardViewModel` and `MediaItemDetail`.
   - Map `poster_is_placeholder` in `fetchMediaItem` (and helper `normalizeMediaItemDetail(data)` reused by both `fetchMediaItem` and `autoEnrichMediaItem`).
   - Add:
     - `autoEnrichMediaItem(client: ApiClient, itemId: number | string, force = false): Promise<{ status: 'updated' | 'unchanged' | 'skipped'; details: MediaItemDetail }>`
     - `enqueueAutoEnrichBatch(client: ApiClient, itemIds: Array<number | string>): Promise<void>` (deduplicated against a module-level session `Set<string>` capped at 2,000 entries, chunked to 24 IDs, swallowing network errors silently so browsing never fails offline).
2. **`ItemDetailModal.tsx` Fixes & Live Auto-Enrich**:
   - **Overview Fix**: Replace `const resolvedOverview = effectiveItem?.overview ?? effectiveItem?.card?.subtitle;` with `const resolvedOverview = effectiveItem?.overview?.trim() ? effectiveItem.overview.trim() : undefined;`.
   - **Eligibility Check**: `isAutoEnrichEligible` is `true` when `media_type` is `'movie'`, `'show'`, or `'anime'` (or `isShow`) and not a `plugin://` virtual item. `needsMetadataOrPoster` is `true` when `!resolvedOverview || !resolvedPosterUrl || Boolean(effectiveItem?.poster_is_placeholder ?? effectiveItem?.card?.poster_is_placeholder)`.
   - **Auto-Trigger Effect**: When `effectiveOpen && isAutoEnrichEligible && needsMetadataOrPoster` for a `resolvedId` not yet auto-checked in this modal mount, sets `enriching = true` and calls `autoEnrichMediaItem(fallbackClient, resolvedId, false)`:
     - Renders a subtle non-focusable status line (`data-testid="detail-enriching-status"`: *"Fetching description & poster…"*) in the synopsis slot when `!resolvedOverview && enriching`.
     - On `status === 'updated'`, updates `localItem` with `res.details` and invokes optional `onItemUpdated?.(res.details)` so `App.tsx` updates `activeItem` and bumps `screenRefreshKey`. Active D-pad focus (`remote-action-strip` / episode cards) is untouched.
   - **Manual Retry Button (`Fetch Info`)**: When `isAutoEnrichEligible && needsMetadataOrPoster && !enriching` (after initial check completes, or for manual retry), renders a `SecondaryDetailActionButton` (`id="detail-fetch-info-btn"`, label `"Fetch Info"`, icon `Sparkles`) in `remote-action-strip` before `Back` that triggers `autoEnrichMediaItem(fallbackClient, resolvedId, true)`. Strictly uses explicit `mr-4 mb-2` margins with **zero CSS flex `gap-*` classes** per Tizen Chromium 69 CI rules.
3. **Shelf Self-Healing & SSE Refresh (`BrowseScreen.tsx`, `FolderBrowserModal.tsx`, `SearchView.tsx`, `App.tsx`)**:
   - Add a small helper `collectCardsNeedingEnrich(cards: CardViewModel[]): number[]` returning IDs of `'movie' | 'show' | 'anime'` cards where `!card.poster_url || card.poster_is_placeholder`.
   - Invoke `enqueueAutoEnrichBatch(client, ids)` inside effects when `BrowseScreen` hydrates a `ScreenLayout`, `FolderBrowserModal` loads folder `items`, or `SearchView` receives `SearchResultItem[]` (for Movie/Show items missing `overview` or `poster_url`).
   - In `App.tsx` SSE subscription (`type === 'library:updated'`), also call `setScreenRefreshKey((k) => k + 1)` so `BrowseScreen` re-fetches layouts cleanly in the background (preserving current `FocusContext` node ID) and renders the newly cached `?v=` posters.

### 4.2 Web Client & Admin UI (`kadr/web`)

1. **Types & API (`web/src/types/index.ts`, `web/src/api/client.ts`)**:
   - Add `poster_is_placeholder?: boolean` to `CardViewModel` and `public_auto_enrich: boolean` to `MetadataSettings` / `UpdateMetadataSettingsPayload`.
   - Add `api.autoEnrichItem(itemId: number, force?: boolean)`, `api.autoEnrichBatch(itemIds: number[])` (with session-level deduplication `Set<number>`), and `api.autoEnrichLibrary(libraryId: string)`.
   - Ensure `ItemDetailsModal.tsx` and card components use `card.poster_url` directly (preserving `?v=` query parameters) rather than stripping query params with hardcoded `/api/v1/artwork/${id}/poster` when `card.poster_url` is present.
2. **`ItemDetailsModal.tsx` & `BrowseScreen.tsx` / `FolderBrowser.tsx`**:
   - In `ItemDetailsModal.tsx`: When opened for a `'movie' | 'show' | 'anime'` item missing `overview` or real poster (`!card?.poster_url || card?.poster_is_placeholder`), automatically call `api.autoEnrichItem(itemId, false)`, display an inline *"Fetching description & poster…"* indicator if `overview` is empty, and apply `res.details` + increment `artworkRev` when `"updated"`. Show a **`Fetch Info`** button (available to all users, calling `force = true`) in the header actions when metadata or real poster is still missing.
   - In `BrowseScreen.tsx` and `FolderBrowser.tsx`: Trigger `api.autoEnrichBatch(ids)` for visible Movie/Show cards where `!card.poster_url || card.poster_is_placeholder`. (`BrowseScreen` already listens to `library:updated` SSE events to refresh shelves.)
3. **`MetadataSettingsPanel.tsx` & Library Admin**:
   - Add an **"Automatic Public Metadata & Posters (Zero API Key)"** toggle card (`public_auto_enrich`, default checked) at the top of `MetadataSettingsPanel` explaining that Kadr automatically fetches missing movie/series descriptions and posters from public sources without an API key (skipping private libraries).

---

## 5. Error Handling & Edge Cases

- **Offline / Air-Gapped LAN Operation:** All upstream HTTP errors or DNS timeouts in `PublicMetadataResolver` log at `debug`/`warn`, stamp cooldown metadata so offline servers don't stall repeated clicks, and return `"unchanged"` gracefully so local playback and `ffmpeg` fallback thumbnails continue working 100% offline.
- **Ambiguous Short Titles:** Year matching (`±1` year when `release_year` was parsed from filename/folder) prevents remakes or homonyms from matching the wrong decade; when filename has no year, exact normalized title match is prioritized over partial substring matches.
- **SSRF Protection on Poster Downloads:** Reuses Kadr's existing `ArtworkDownloader` (`ensure_public_host`, `https://` enforcement, `15 MiB` cap, magic-byte JPEG/PNG/WebP validation, atomic `.tmp` rename).
- **Tizen 5.0 / Chromium 69 Constraints:** Zero CSS Flexbox `gap-*` classes in `kadr-tizenos/src/`; no `backdrop-filter` blur; D-pad focus IDs remain deterministic when `Fetch Info` mounts/unmounts.

---

## 6. Testing & Verification Plan

1. **`kadr` Server (`cargo test --workspace`)**:
   - Unit & mock-HTTP (`axum` local test server) tests in `kadr-server` for `PublicMetadataResolver` (Movie IMDb + Wikidata `P345` + Wikipedia summary; Show IMDb + TVMaze HTML stripping + fallback; unmatched cooldown; `force: true` bypass; `is_private` library skip; concurrent in-flight deduplication).
   - Storage tests in `kadr-storage` for `apply_auto_enrichment` (respects `locked_fields`, upgrades `thumbnails/` placeholder, preserves sidecars, does not lock fields) and `upsert_batch` rescan preservation vs new sidecar override.
   - Resolver tests verifying `poster_is_placeholder` and `?v=<poster_rev>` URL generation.
2. **`kadr-tizenos` TV Client (`npm test && npm run build`)**:
   - `ItemDetailModal` tests: no `card.subtitle` fallback when `overview` is absent; auto-calls `/auto-enrich` for movies/shows lacking overview or with `poster_is_placeholder: true`; swaps overview & `?v=` poster in place while keeping focus on `detail-play-btn`; `detail-fetch-info-btn` triggers `force: true`.
   - Batch shelf enrichment & `App.tsx` SSE `library:updated` -> `screenRefreshKey` tests.
   - Repo-wide `(! grep -rn "gap-" src/)` check + dual `tsconfig` Chrome 69 production build.
3. **`kadr/web` Client (`npm test && npm run build`)**:
   - `ItemDetailsModal`, `BrowseScreen`, and `MetadataSettingsPanel` Vitest tests + production Vite bundle build so `kadr` serves the updated SPA.
