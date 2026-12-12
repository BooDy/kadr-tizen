# Favorites / Watchlist Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Implement full per-user Favorites / Watchlist support across the Kadr Tizen TV client (API client, ItemDetailModal toggle, FavoritesView sidebar tab with filtering/sorting/pagination/queue-play, TVCard & widget heart badges, and real-time `favorite:updated` SSE sync).

**Architecture:** Isolate REST calls and types in `src/api/favorites.ts`, extend `CardViewModel` / `MediaItemDetail` with `is_favorite`, add optimistic toggle + `403 LIBRARY_LOCKED` rollback in `ItemDetailModal`, create a self-contained `FavoritesView` screen wired into `BrowseScreen`'s sidebar, display heart indicators in `TVCard` and widgets, and wire `favorite:updated` SSE events in `App.tsx`.

**Tech Stack:** React 19, TypeScript, Tailwind CSS v4, Lucide React (`Heart`, `Play`, `Shuffle`, `Lock`, `Loader2`, `RotateCcw`), Vitest + React Testing Library.

## Global Constraints

- Target runtime is Samsung Tizen 5.0+ (Chromium 69): avoid CSS `gap`, `backdrop-blur`, and modern CSS-only syntax that breaks on Chromium 69; use margins/flex spacing and `tv-focus-ring` for focus.
- Follow existing D-pad focus navigation conventions (`useFocusable`, `FocusContext`, `PillButton`, `TVCard`, `SidebarCard`, `*FocusBridge`).
- `favorite:updated` SSE events are strictly per-user; ignore events whose `user_id` does not match the active user.
- Do not re-introduce client-side metadata enrichment or `library:updated` home-screen reloads.
- Every task must compile under both `tsc -p tsconfig.json --noEmit` and `tsc -p tsconfig.node.json --noEmit` and pass `vitest run`.

---

## File Structure

- **Create**: `src/api/favorites.ts` — REST client (`fetchFavorites`, `addFavorite`, `removeFavorite`, `toggleFavorite`) and types (`FavoriteItemView`, `FavoritesListResponse`, `FavoriteStatusResponse`, `FavoriteSortOption`, `FavoriteMediaFilter`).
- **Modify**: `src/types/ast.ts`, `src/types/kadr.ts`, `src/api/items.ts` — add and preserve `is_favorite?: boolean`.
- **Modify**: `src/api/events.ts` — add `FavoriteUpdatedPayload` and subscribe to `'favorite:updated'`.
- **Modify**: `src/components/tv/TVCard.tsx`, `src/components/widgets/CardCarouselWidget.tsx`, `src/components/widgets/CatalogGridWidget.tsx`, `src/components/widgets/HeroSpotlightWidget.tsx` — render heart badge when `isFavorite` / `is_favorite` is true.
- **Modify**: `src/screens/ItemDetailModal.tsx` — add `detail-favorite-btn` with optimistic toggle, rollback on failure, `403 LIBRARY_LOCKED` callback, and `onFavoriteChange` notification.
- **Create**: `src/screens/FavoritesView.tsx` — dedicated Favorites screen with media-type filters, sort pills, `Play All` / `Shuffle` queue actions, 5-column `TVCard` grid, `Load More` pagination, locked-items notice, empty/error states, and flicker-free refresh + `FavoritesFocusBridge`.
- **Modify**: `src/screens/BrowseScreen.tsx`, `src/App.tsx` — add `nav-screen-favorites` sidebar tab, D-pad transitions, `favoritesRefreshKey`, `onPlayQueue`, `onFavoriteChange`, and `favorite:updated` SSE wiring.
- **Create Tests**: `tests/api/favorites.test.ts`, `tests/screens/FavoritesView.test.tsx`, `tests/screens/FavoritesIntegration.test.tsx`.

---

### Task 1: Favorites API Client, Types & `is_favorite` Normalization

**Files:**
- Modify: `src/types/ast.ts`
- Modify: `src/types/kadr.ts`
- Modify: `src/api/items.ts`
- Create: `src/api/favorites.ts`
- Test: `tests/api/favorites.test.ts`

**Interfaces:**
- Produces in `src/types/ast.ts`: `CardViewModel.is_favorite?: boolean`
- Produces in `src/types/kadr.ts`: `MediaItemDetail.is_favorite?: boolean`
- Produces in `src/api/favorites.ts`:
  - `FavoriteSortOption = 'favorited_at:desc' | 'title:asc' | 'release_year:desc'`
  - `FavoriteMediaFilter = 'all' | 'movie' | 'show' | 'anime' | 'music' | 'audiobook' | 'home_videos'`
  - `FavoriteItemView`, `FavoritesListResponse`, `FavoriteStatusResponse`, `FetchFavoritesParams`
  - `fetchFavorites(client: ApiClient, params?: FetchFavoritesParams, signal?: AbortSignal): Promise<FavoritesListResponse>`
  - `addFavorite(client: ApiClient, itemId: number | string): Promise<FavoriteStatusResponse>`
  - `removeFavorite(client: ApiClient, itemId: number | string): Promise<FavoriteStatusResponse>`
  - `toggleFavorite(client: ApiClient, itemId: number | string, nextFavorite: boolean): Promise<FavoriteStatusResponse>`

- [ ] **Step 1: Write the failing unit tests in `tests/api/favorites.test.ts`**
  Test `fetchFavorites` query serialization (omitting `item_type` when `'all'`, passing `sort`, `limit`, `offset`, `signal`), default response normalization, `addFavorite` (`PUT /api/v1/favorites/{id}`), `removeFavorite` (`DELETE /api/v1/favorites/{id}`), `toggleFavorite`, and `normalizeMediaItemDetail` preserving `is_favorite` from both top-level and nested `card`.
- [ ] **Step 2: Run `npx vitest run tests/api/favorites.test.ts` and verify failure**
- [ ] **Step 3: Implement `is_favorite?: boolean` in `src/types/ast.ts`, `src/types/kadr.ts`, `src/api/items.ts`, and create `src/api/favorites.ts`**
- [ ] **Step 4: Run `npx vitest run tests/api/favorites.test.ts` and verify PASS**

---

### Task 2: Card & Widget Heart Badges (`TVCard`, Carousel, Grid, HeroSpotlight)

**Files:**
- Modify: `src/components/tv/TVCard.tsx`
- Modify: `src/components/widgets/CardCarouselWidget.tsx`
- Modify: `src/components/widgets/CatalogGridWidget.tsx`
- Modify: `src/components/widgets/HeroSpotlightWidget.tsx`
- Test: `tests/screens/FavoritesIntegration.test.tsx` (card & widget badge cases)

**Interfaces:**
- Consumes: `CardViewModel.is_favorite`
- Produces: `TVCardProps.isFavorite?: boolean` rendering `<span data-testid="card-favorite-badge" ...><Heart ... /></span>` in top-left of poster when true; `HeroSpotlightWidget` rendering `<span data-testid="hero-favorite-badge" ...>` when `item.is_favorite` is true.

- [ ] **Step 1: Write failing tests for `TVCard` and widget heart badges**
- [ ] **Step 2: Run test to verify failure**
- [ ] **Step 3: Update `TVCard.tsx`, `CardCarouselWidget.tsx`, `CatalogGridWidget.tsx`, `HeroSpotlightWidget.tsx`**
- [ ] **Step 4: Re-run tests and verify PASS**

---

### Task 3: Favorite Toggle in `ItemDetailModal`

**Files:**
- Modify: `src/screens/ItemDetailModal.tsx`
- Test: `tests/screens/FavoritesIntegration.test.tsx` (ItemDetailModal toggle cases)

**Interfaces:**
- Consumes: `toggleFavorite` from `src/api/favorites.ts`, `MediaItemDetail.is_favorite`
- Produces: `ItemDetailModalProps.onFavoriteChange?: (itemId: number | string, isFavorite: boolean) => void`, secondary action button `id="detail-favorite-btn"` (`"Favorite"` / `"Favorited"`), optimistic update + rollback + `403 LIBRARY_LOCKED` -> `onLockedLibrary`.

- [ ] **Step 1: Add failing tests for `ItemDetailModal` favorite toggle (initial state, optimistic toggle PUT/DELETE, rollback on error, `403 LIBRARY_LOCKED`)**
- [ ] **Step 2: Run test to verify failure**
- [ ] **Step 3: Implement `detail-favorite-btn` and `handleToggleFavorite` in `src/screens/ItemDetailModal.tsx`**
- [ ] **Step 4: Run tests (including existing `tests/screens/ItemDetailModal.test.tsx`) and verify PASS**

---

### Task 4: Dedicated `FavoritesView` Screen

**Files:**
- Create: `src/screens/FavoritesView.tsx`
- Test: `tests/screens/FavoritesView.test.tsx`

**Interfaces:**
- Consumes: `fetchFavorites`, `FavoriteItemView`, `FavoriteMediaFilter`, `FavoriteSortOption` from `src/api/favorites.ts`; `TVCard`; `PillButton`; `PlaylistQueuePlayItem` from `PlaylistDetailModal.tsx`.
- Produces:
  - `FavoritesViewProps { client: ApiClient; serverUrl: string; token?: string; refreshKey?: number; onSelectItem: (itemId: number) => void; onPlayQueue?: (items: PlaylistQueuePlayItem[], startIndex: number) => void; onNavigateToSidebar?: () => void }`
  - `FavoritesView` component
  - `getFirstFavoritesFocusableId(): string`
  - `isFavoritesContentNodeId(id: string | null | undefined): boolean`
  - `isFavoritesLeftmostNodeId(id: string | null | undefined): boolean`

- [ ] **Step 1: Write failing tests in `tests/screens/FavoritesView.test.tsx`**
  Cover: grid rendering, media-type filter & sort pills re-fetching with exact query params, `Load More` pagination appending items, `Play All` & `Shuffle` building `PlaylistQueuePlayItem[]` and invoking `onPlayQueue`, locked-items banner when `locked_item_count > 0`, empty & error retry states, flicker-free `refreshKey` updates preserving focus and recovering focus if the focused card disappears.
- [ ] **Step 2: Run `npx vitest run tests/screens/FavoritesView.test.tsx` and verify failure**
- [ ] **Step 3: Implement `src/screens/FavoritesView.tsx`**
- [ ] **Step 4: Run `npx vitest run tests/screens/FavoritesView.test.tsx` and verify PASS**

---

### Task 5: Sidebar Tab in `BrowseScreen`, SSE `favorite:updated`, and `App.tsx` Wiring

**Files:**
- Modify: `src/api/events.ts`
- Modify: `src/screens/BrowseScreen.tsx`
- Modify: `src/App.tsx`
- Test: `tests/screens/FavoritesIntegration.test.tsx` (BrowseScreen sidebar + App SSE cases)

**Interfaces:**
- Consumes: `FavoritesView`, `getFirstFavoritesFocusableId`, `isFavoritesContentNodeId`, `isFavoritesLeftmostNodeId`, `FavoriteUpdatedPayload`
- Produces:
  - `events.ts`: `FavoriteUpdatedPayload` and `'favorite:updated'` subscription
  - `BrowseScreenProps`: `favoritesRefreshKey?: number`, `onPlayQueue?: (items: PlaylistQueuePlayItem[], startIndex: number) => void`
  - Sidebar item `id="nav-screen-favorites"` above `nav-screen-playlists`
  - `App.tsx`: `favoritesRefreshKey` state, `favorite:updated` SSE handler (per-user filtering, refreshing Favorites + Home shelves, patching `activeItem` / `suspendedItemDetail`), and `onFavoriteChange` wiring.

- [ ] **Step 1: Add failing tests for `BrowseScreen` Favorites tab navigation and `App.tsx` `favorite:updated` SSE sync (current user updates, other user ignored, `activeItem` patched in place)**
- [ ] **Step 2: Run tests to verify failure**
- [ ] **Step 3: Update `src/api/events.ts`, `src/screens/BrowseScreen.tsx`, and `src/App.tsx`**
- [ ] **Step 4: Run `npx vitest run tests/screens/FavoritesIntegration.test.tsx tests/App.test.tsx tests/screens/BrowseScreen.test.tsx`**

---

### Task 6: Final Verification

- [ ] **Step 1: Run `npx tsc -p tsconfig.json --noEmit && npx tsc -p tsconfig.node.json --noEmit`**
- [ ] **Step 2: Run full test suite `npx vitest run`**
- [ ] **Step 3: Run production build `npx vite build`**
