# Manual Subtitle File Picker (Server + Tizen TV Client)

**Date:** 2026-12-26
**Status:** Approved Design

---

## 1. Overview

Allow users watching a video on the Kadr Samsung Tizen TV client to manually browse the Kadr server's library folders from inside the Subtitle modal and attach any `.srt`, `.vtt`, `.ass`, or `.ssa` subtitle/translation file to the video.

---

## 2. Kadr Server (`../kadr`)

### 2.1 Endpoints (`crates/kadr-server/src/api/subtitle_routes.rs` & `mod.rs`)

Both endpoints require `AuthUser` + `UnlockedLibraries` and enforce the same per-user library RBAC and private-library unlock checks as `list_subtitles`.

1. **`GET /api/v1/items/{item_id}/subtitles/browse?path=<relative_dir>`**
   - Resolves the media item's library root(s) (`library.paths`, falling back to `[library.path]`).
   - Determines the active root that contains `item.file_path` (falling back to the first existing library root).
   - If `path` query param is omitted or empty, defaults to the video's parent directory relative to that root (or `""` if the video is directly in the root).
   - Rejects any `path` containing `..` or resolving (after canonicalization) outside the library root with `403 Forbidden`.
   - Lists direct child directories (sorted case-insensitively) and direct child files whose extension is one of `.srt`, `.vtt`, `.ass`, `.ssa` (sorted case-insensitively).
   - Returns:
     ```json
     {
       "current_path": "Movies/Dune",
       "parent_path": "Movies",
       "can_go_up": true,
       "directories": [{ "name": "Subs", "path": "Movies/Dune/Subs" }],
       "files": [{ "name": "Dune.ar.srt", "path": "Movies/Dune/Dune.ar.srt", "format": "srt", "size_bytes": 48210 }]
     }
     ```
2. **`POST /api/v1/items/{item_id}/subtitles/attach`**
   - Request body: `{ "path": string, "language"?: string, "title"?: string }`
   - Validates `path` is within the item's library root (rejects traversal/outside-root with `403`), is an existing regular file (`404` if missing), has a supported extension (`.srt`, `.vtt`, `.ass`, `.ssa`, else `400`), and size `<= MAX_SUBTITLE_TEXT_BYTES` (16 MB, else `413`).
   - Infers language from filename when `language` is omitted (e.g. `.ar.srt` / `.ara.srt` → `ara`, `.en.srt` / `.eng.srt` → `eng`, `.fr.srt` → `fre`, `.es.srt` → `spa`, `.de.srt` → `ger`, else `und`), and defaults `title` to the filename.
   - Deduplicates: if the item already has a `SubtitleSource::Sidecar` track with the same canonical `file_path`, returns `200 OK` with that existing `SubtitleTrackResponse`.
   - Otherwise inserts a new `SubtitleTrack` (`source: SubtitleSource::Sidecar`, `file_path: Some(canonical_str)`), emits `SystemEvent::SubtitleDownloaded`, and returns `201 Created` with `SubtitleTrackResponse`.
   - Streaming via `GET /api/v1/subtitles/{id}/stream.vtt` automatically applies charset normalization and WebVTT conversion.

---

## 3. TV Client (`kadr-tizenos`)

### 3.1 API (`src/api/subtitles.ts`)
- Types: `SubtitleBrowseDirectory`, `SubtitleBrowseFile`, `SubtitleBrowseResponse`.
- `browseItemSubtitleFiles(client, itemId, path?)`: calls `GET /api/v1/items/{itemId}/subtitles/browse` (passing `?path=...` when `path !== undefined`).
- `attachSubtitleFile(client, itemId, path, opts?)`: calls `POST /api/v1/items/{itemId}/subtitles/attach` and returns `SubtitleTrack`.

### 3.2 Subtitle Modal (`src/components/player/SubtitleModal.tsx`)
- Add `'browse'` to `activeTab` (`'tracks' | 'browse' | 'search' | 'appearance' | 'timing'`) with a **Browse Files** tab button (`id="sub-tab-browse"`, `FolderOpen` icon).
- When the **Browse Files** tab is opened (or when `itemId` changes), fetches `browseItemSubtitleFiles(apiClient, itemId)` (omitting `path` so the server opens the video's folder).
- Renders:
  - Current relative path header (`/{current_path || ''}`)
  - `.. (Parent Folder)` button (`id="sub-browse-up"`) when `can_go_up` is true
  - Subdirectory rows (`id="sub-browse-dir-{i}"`) — selecting navigates into `dir.path`
  - Subtitle file rows (`id="sub-browse-file-{i}"`) with filename and format badge (`SRT`/`VTT`/`ASS`/`SSA`) — selecting calls `attachSubtitleFile`, shows a loading spinner while attaching, invokes `onSubtitleDownloaded?.(track)` and `onSelectSubtitle(track.id)`, and switches back to the `'tracks'` tab
  - Empty-folder state and retryable error state (`id="sub-browse-retry"`)
- Manages D-pad focus cleanly inside the `subtitle-modal` focus trap when switching tabs or directories.

---

## 4. Verification
- **Server (`../kadr`)**: Integration tests in `crates/kadr-server/tests/subtitle_browse_attach_test.rs` covering default folder browse, subdirectory navigation, extension filtering, path-traversal `403`, locked-library `403`, attach + deduplication + invalid-extension `400`, and streaming the attached `.srt` as WebVTT.
- **TV Client (`kadr-tizenos`)**: Unit tests for `src/api/subtitles.ts` and `SubtitleModal` tests covering the Browse Files tab, folder navigation, attaching a file, immediate selection, and empty/error states, plus `tsc`, `vitest run`, and `vite build`.
