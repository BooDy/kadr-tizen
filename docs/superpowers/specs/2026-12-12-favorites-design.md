# Favorites / Watchlist Support for Kadr Tizen TV Client

**Date:** 2026-12-12
**Status:** Approved Design
**Server API Compatibility:** Kadr Server v0.5.0+ (`GET /api/v1/favorites`, `PUT/DELETE /api/v1/favorites/{item_id}`, `CardViewModel.is_favorite`, `favorite:updated` SSE)

---

## 1. Overview & Goals

Add full per-user Favorites / Watchlist support to the Samsung Tizen TV client so users can:
1. Favorite or unfavorite any accessible movie, show, anime, episode, music track, or audiobook directly from `ItemDetailModal` with immediate optimistic UI feedback.
2. Browse, filter, sort, paginate, and queue-play (`Play All` / `Shuffle`) their favorites from a dedicated **Favorites** sidebar tab (`FavoritesView`).
3. See which items are favorited across all browse shelves, grids, spotlight banners, and search/favorites grids via a subtle heart badge on `TVCard` and `HeroSpotlightWidget`.
4. Stay synchronized in real time across devices via the server's `favorite:updated` SSE event without causing background reload storms.

---

## 2. Architecture & Modules

### 2.1 Types & Normalization
- **`src/types/ast.ts`**:
  - Add `is_favorite?: boolean` to `CardViewModel`.
- **`src/types/kadr.ts`**:
  - Add `is_favorite?: boolean` to `MediaItemDetail`.
- **`src/api/items.ts`**:
  - Preserve `is_favorite` in `normalizeMediaItemDetail` (checking both `safeData.is_favorite` and `card.is_favorite`, and keeping `result.card.is_favorite` synchronized when `safeData.card` is present).

### 2.2 Favorites API Client (`src/api/favorites.ts`)
Encapsulate all favorites REST endpoints in a dedicated module:
- Types:
  - `FavoriteSortOption = 'favorited_at:desc' | 'title:asc' | 'release_year:desc'`
  - `FavoriteMediaFilter = 'all' | 'movie' | 'show' | 'anime' | 'music' | 'audiobook' | 'home_videos'`
  - `FavoriteItemView { favorited_at: number; duration_seconds: number; resume_position_seconds?: number; card: CardViewModel }`
  - `FavoritesListResponse { items: FavoriteItemView[]; total_count: number; locked_item_count: number }`
  - `FavoriteStatusResponse { item_id: number; is_favorite: boolean }`
  - `FetchFavoritesParams { item_type?: FavoriteMediaFilter; library_id?: string; sort?: FavoriteSortOption; limit?: number; offset?: number }`
- Functions:
  - `fetchFavorites(client, params?, signal?)`: `GET /api/v1/favorites` (omitting `item_type` when `'all'` or empty; defaults `limit = 60`, `offset = 0`, `sort = 'favorited_at:desc'`).
  - `addFavorite(client, itemId)`: `PUT /api/v1/favorites/{itemId}`.
  - `removeFavorite(client, itemId)`: `DELETE /api/v1/favorites/{itemId}`.
  - `toggleFavorite(client, itemId, nextFavorite)`: dispatches `addFavorite` or `removeFavorite`.

### 2.3 Real-Time SSE Sync (`src/api/events.ts` & `src/App.tsx`)
- Add `FavoriteUpdatedPayload { user_id: string; item_id: number; is_favorite: boolean; timestamp: number }` to `src/api/events.ts`.
- Add `'favorite:updated'` to `eventNames` in `subscribeEvents`.
- In `src/App.tsx`:
  - Add `favoritesRefreshKey` state (number, starts at `0`) and pass it to `BrowseScreen`.
  - When `favorite:updated` arrives:
    - Extract payload (supporting both `{ type, payload }` envelope and raw payload shapes, matching `playlist:updated`).
    - If `inner?.user_id` is present and `currentUserId` is set and they differ, ignore the event (favorites are strictly per-user).
    - Increment `favoritesRefreshKey` and `screenRefreshKey` (so `FavoritesView` and Home's `"My Favorites"` rail stay live; unlike background enrichment, `favorite:updated` only fires on explicit user toggles).
    - If `inner?.item_id` matches `activeItem` or `suspendedItemDetail`, patch `is_favorite` (and `card.is_favorite`) in place so open detail modals reflect changes made on another device.
  - Also pass `onFavoriteChange(itemId, isFavorite)` to `ItemDetailModal` to sync `activeItem` and `suspendedItemDetail` immediately when toggled locally.

### 2.4 Item Detail Favorite Toggle (`src/screens/ItemDetailModal.tsx`)
- Add optional prop `onFavoriteChange?: (itemId: number | string, isFavorite: boolean) => void`.
- Resolve `isFavorite = Boolean(effectiveItem?.is_favorite ?? effectiveItem?.card?.is_favorite)`.
- Render a `SecondaryDetailActionButton` (`id="detail-favorite-btn"`) next to **Add to Playlist** whenever `resolvedId` is present (and not empty):
  - Icon: Lucide `Heart` (`fill="currentColor"` with rose/crimson highlight `#fb7185` when favorited; outline amber `#ffb871` when not).
  - Label: `"Favorited"` when favorited, `"Favorite"` when not.
- Click / Enter handler (`handleToggleFavorite`):
  - Guards against duplicate in-flight requests per item (`favoriteBusyRef`).
  - Optimistically updates `localItem.is_favorite` (and `localItem.card.is_favorite`) and calls `onFavoriteChange`.
  - Calls `toggleFavorite(fallbackClient, resolvedId, nextFavorite)`.
  - On error: reverts `localItem` and `onFavoriteChange` to the previous value. If `err?.status === 403` and the error indicates `LIBRARY_LOCKED` (matching watch-state error handling), calls `onLockedLibrary?.(resolvedLibraryId)`.

### 2.5 Dedicated `FavoritesView` & Sidebar Integration
- **`src/screens/BrowseScreen.tsx`**:
  - Add `favoritesRefreshKey?: number` and `onPlayQueue?: (items: PlaylistQueuePlayItem[], startIndex: number) => void` props (wire `onPlayQueue={handlePlayPlaylistQueue}` from `App.tsx`).
  - Add a **Favorites** sidebar tab (`id="nav-screen-favorites"`) right above **Playlists** (order: `Search`, `Favorites`, `Playlists`, `Settings`), using the `Heart` icon.
  - Update `isValidContentNode`, `isLeftmostContentNode`, `activeTab` guards, `ArrowRight`/`ArrowLeft`/`Back` transitions, and `BrowseMainContent` to render `<FavoritesView />` when `activeTab === 'favorites'`.
  - Export `getFirstFavoritesFocusableId()`, `isFavoritesContentNodeId(id)`, and `isFavoritesLeftmostNodeId(id)` from `FavoritesView.tsx` (matching `SearchView` and `SettingsView` conventions).
- **`src/screens/FavoritesView.tsx`**:
  - **Header**: `"My Favorites"` title, total count badge, and **Play All** (`favorites-play-all-btn`) + **Shuffle** (`favorites-shuffle-btn`) `PillButton` controls. Playable items exclude containers/non-direct-play types if needed or convert each `FavoriteItemView` into a `PlaylistQueuePlayItem` (`id`, `title`, `mediaType`, `posterUrl`, `durationSeconds`, `resumePositionMs`) and invoke `onPlayQueue`.
  - **Media Type Filter Row**: D-pad focusable pills (`favorites-filter-{key}`): `All`, `Movies`, `Shows`, `Anime`, `Music`, `Audiobooks`, `Home Videos`.
  - **Sort Row**: D-pad focusable pills (`favorites-sort-{key}`): `Recently Favorited` (`favorited_at:desc`), `Title A–Z` (`title:asc`), `Release Year` (`release_year:desc`).
  - **Locked Items Notice**: When `lockedItemCount > 0`, show a subtle info strip (`"{N} favorited item(s) in locked private libraries are hidden"`).
  - **Card Grid**: 5-column responsive grid of `TVCard` items (`id="favorite-card-{card.id}"`, `isFavorite={true}`), plus a `"Load More"` `PillButton` (`id="favorites-load-more-btn"`) when `items.length < totalCount` (appending the next page of 60 items).
  - **Flicker-Free Refresh**: When `refreshKey` increments for the same `(filter, sort)` key, refresh in place without flashing the loading spinner or unmounting focused cards. Use a `FavoritesFocusBridge` so if a focused card disappears (e.g. unfavorited on another device or via `ItemDetailModal`), focus cleanly moves to the first remaining card or active filter pill.
  - **Empty & Error States**: Clear empty state when `totalCount === 0` (differentiating "no favorites yet" vs "no favorites matching filter") and retryable error state (`favorites-retry-btn`).

### 2.6 Card & Spotlight Heart Indicator
- **`src/components/tv/TVCard.tsx`**:
  - Add optional prop `isFavorite?: boolean`.
  - When `isFavorite` is true, render a compact circular badge in the top-left corner of the poster (`top-2 left-2`, `bg-black/70 text-[#fb7185]`, `data-testid="card-favorite-badge"`) containing a filled `Heart` icon. (Top-right remains reserved for `badge`.)
- **Widgets**:
  - Pass `isFavorite={Boolean(card.is_favorite)}` in `CardCarouselWidget.tsx` and `CatalogGridWidget.tsx`.
  - In `HeroSpotlightWidget.tsx`, when `Boolean(data.is_favorite)`, display a subtle `"Favorited"` heart pill next to the metadata chips.

---

## 3. Error Handling & Edge Cases
- **Private / Locked Libraries**:
  - `GET /api/v1/favorites` automatically omits items from locked libraries and returns `locked_item_count`; `FavoritesView` surfaces the hidden count.
  - `PUT`/`DELETE /api/v1/favorites/{id}` returning `403 LIBRARY_LOCKED` reverts the optimistic state and triggers `onLockedLibrary` so the user can unlock the library via `PinPadModal`.
- **Stale / Cancelled Requests**:
  - `FavoritesView` uses an `AbortController` + cancellation flag when switching filters, sorts, or unmounting so out-of-order responses never overwrite newer state.
- **Unfavorite While Viewing `FavoritesView`**:
  - Opening an item from `FavoritesView` → clicking **Favorited** in `ItemDetailModal` to unfavorite → closing the modal cleanly removes the item via `favoritesRefreshKey` and `FavoritesFocusBridge` restores valid D-pad focus without stranding focus on a deleted node.
- **Session / Profile Switch**:
  - `App.tsx` resets `activeBrowseTab` to `'home'` on profile switch and server switch (existing behavior), and `FavoritesView` re-fetches for the new user's token.

---

## 4. Verification & Testing Strategy
1. **`tests/api/favorites.test.ts`**: Unit tests for `fetchFavorites` (query serialization, defaults, abort signal), `addFavorite`, `removeFavorite`, `toggleFavorite`, and `normalizeMediaItemDetail` preserving `is_favorite`.
2. **`tests/screens/FavoritesView.test.tsx`**: Rendering favorites grid, filter pills & sort pills triggering re-fetches, `Load More` pagination appending items, `Play All` & `Shuffle` invoking `onPlayQueue`, locked items banner, empty state, error retry, and flicker-free `refreshKey` updates preserving D-pad focus (and recovering focus when the focused item is removed).
3. **`tests/screens/FavoritesIntegration.test.tsx`**:
   - `ItemDetailModal`: renders `Favorite` / `Favorited`, optimistic toggle on click/Enter, rollback on error, `403 LIBRARY_LOCKED` triggers `onLockedLibrary`.
   - `TVCard` & widgets: renders heart badge when `is_favorite: true` and omits it when false/undefined.
   - `BrowseScreen`: sidebar `Favorites` tab D-pad navigation & rendering `FavoritesView`.
   - `App.tsx`: `favorite:updated` SSE event refreshes `FavoritesView` & Home shelves for the current user, ignores other users' events, and patches `activeItem` in place.
4. Full verification: `tsc -p tsconfig.json --noEmit`, `tsc -p tsconfig.node.json --noEmit`, `vitest run`, and `vite build`.
