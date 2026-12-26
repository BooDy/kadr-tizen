# Changelog

All notable changes to the Kadr Samsung Tizen TV client (`kadr-tizenos`) will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [v1.2.0] - 2026-12-26

### Added
- **Manual Subtitle File Picker (`Browse Files`)**: Added a D-pad-navigable **Browse Files** tab in `SubtitleModal` to browse library folders for local `.srt`, `.vtt`, `.ass`, `.ssa`, and `.sub` files and attach them directly to the active video (requiring Kadr Server v0.8.0+).
- **Folder Browser Natural Sorting & Sort Selector**: Folders now default to natural numeric **Name (A–Z)** order (so `Episode 2` sorts before `Episode 10`), with a header **Sort** button (`Name (A–Z)`, `Name (Z–A)`, `Last Added`, `Oldest Added`, `Release Year`) persisted in `localStorage` and applied across directories, media cards, `Play All`, and selected item queues.

### Fixed
- **Series Next / Previous Controls in Player**: Fixed missing `Prev` / `Next` episode buttons in `PlayerOSD` when playing an episode directly or from the Folder Browser by guarding `isShow` on `ItemDetailModal`, passing the sorted folder queue from `FolderBrowserModal`, and hydrating sibling series or folder episodes automatically in `App.tsx`.

## [v1.1.0] - 2026-12-12

### Added
- **Favorites / Watchlist Support**: Added per-user Favorites integration for Kadr Server v0.5.0+:
  - Optimistic **Favorite / Favorited** toggle button in `ItemDetailModal` with rollback on failure and `403 LIBRARY_LOCKED` unlock-flow handling.
  - Dedicated **Favorites** sidebar tab (`FavoritesView`) with media-type filters (`All`, `Movies`, `Shows`, `Anime`, `Music`, `Audiobooks`, `Home Videos`), sorting (`Recently Favorited`, `Title A–Z`, `Release Year`), `Load More` pagination, `Play All` / `Shuffle` queue playback, locked private-library item notice, and flicker-free in-place refresh.
  - Heart indicator badges on `TVCard` (across carousels, catalog grids, and Favorites) and `HeroSpotlightWidget`.
  - Real-time per-user `favorite:updated` SSE synchronization across devices and open detail modals.
- **Automatic Playback Method Fallback Cascade**: When playback fails on one method (driver error, init failure, 10s buffering timeout, or HLS pre-flight error), `PlayerScreen` now automatically tries every remaining available playback method (`AVPlay HLS` → `AVPlay Direct` → `HTML5 HLS` → `HTML5 Direct`, or `HTML5 HLS` → `HTML5 Direct` in HTML5-only mode) before rendering the error dialog, preserving playback position on midstream fallback and stopping immediately on terminal Direct Stream `404`s.
- **Playback & Seek Error Diagnostics**: Client playback and seek errors/fallbacks are reported to the server (`POST /api/v1/playback/errors`) with automatic token redaction and accurate post-seek midstream classification.

### Fixed
- **TV Responsiveness & Browse Performance**: Removed client-initiated metadata lookup batches and home-screen `library:updated` reload cascades so remote D-pad navigation stays responsive after login (relying on server-side metadata backfill).
- **Chromium 69 Overlay Color Rendering**: Fixed the Vite Tizen CSS downlevel step to accurately convert CSS Color 4 `oklab()` / `oklch()` colors to `rgb()` / `rgba()` instead of replacing them with hardcoded brand yellow/orange, fixing unreadable white-on-yellow descriptions on `ItemDetailModal` and translucent overlays across the app.
- **Flicker-Free SSE Refreshes**: Preserved D-pad focus and avoided loading flashes in `SearchView` and `FolderBrowserModal` during background refreshes.

## [v1.0.0] - 2026-11-23

### Added
- Initial stable release of the Kadr Samsung Tizen TV client (Tizen 5.0 / 5.5+ Chromium 69+, `webapis.avplay` + HTML5/`hls.js` hybrid player, Declarative Widget AST browsing, Multi-Audio & Subtitle engine, Music & Audiobook stage, Global Search, Playlists, Virtualized grids, Settings & TV Diagnostics, and `.wgt` CI/CD release pipeline).
