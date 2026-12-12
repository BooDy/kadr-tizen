import { useState, useEffect, useCallback, useMemo, useRef, memo } from 'react';
import { Heart, Play, Shuffle, Lock, Loader2, RotateCcw } from 'lucide-react';
import { ApiClient } from '../api/client';
import {
  FAVORITES_PAGE_SIZE,
  FavoriteItemView,
  FavoriteMediaFilter,
  FavoriteSortOption,
  fetchFavorites,
} from '../api/favorites';
import { shufflePlaylistItems } from '../api/playlists';
import { useFocusContext } from '../navigation/FocusContext';
import { PillButton } from '../components/tv/PillButton';
import { TVCard } from '../components/tv/TVCard';
import { getAuthenticatedImageUrl } from '../utils/imageUrl';
import type { PlaylistQueuePlayItem } from './PlaylistDetailModal';

export interface FavoritesViewProps {
  client: ApiClient;
  serverUrl: string;
  token?: string;
  refreshKey?: number;
  onSelectItem: (itemId: number) => void;
  onPlayQueue?: (items: PlaylistQueuePlayItem[], startIndex: number) => void;
  onNavigateToSidebar?: () => void;
}

const FILTER_OPTIONS: ReadonlyArray<{ key: FavoriteMediaFilter; label: string }> = [
  { key: 'all', label: 'All' },
  { key: 'movie', label: 'Movies' },
  { key: 'show', label: 'Shows' },
  { key: 'anime', label: 'Anime' },
  { key: 'music', label: 'Music' },
  { key: 'audiobook', label: 'Audiobooks' },
  { key: 'home_videos', label: 'Home Videos' },
];

const SORT_OPTIONS: ReadonlyArray<{ key: FavoriteSortOption; label: string }> = [
  { key: 'favorited_at:desc', label: 'Recently Favorited' },
  { key: 'title:asc', label: 'Title A–Z' },
  { key: 'release_year:desc', label: 'Release Year' },
];

const GRID_COLUMNS = 5;

export function getFirstFavoritesFocusableId(): string {
  return 'favorites-filter-all';
}

export function isFavoritesContentNodeId(id: string | null | undefined): boolean {
  if (!id) return false;
  return (
    id === 'favorites-play-all-btn' ||
    id === 'favorites-shuffle-btn' ||
    id === 'favorites-load-more-btn' ||
    id === 'favorites-retry-btn' ||
    id.startsWith('favorites-filter-') ||
    id.startsWith('favorites-sort-') ||
    id.startsWith('favorite-card-')
  );
}

export function isFavoritesLeftmostNodeId(id: string | null | undefined): boolean {
  if (!id) return false;
  if (
    id === 'favorites-play-all-btn' ||
    id === 'favorites-filter-all' ||
    id === 'favorites-sort-favorited_at:desc' ||
    id === 'favorites-load-more-btn' ||
    id === 'favorites-retry-btn'
  ) {
    return true;
  }
  if (id.startsWith('favorite-card-')) {
    if (typeof document === 'undefined') return false;
    const el = document.getElementById(id);
    if (!el) return false;
    const colAttr = el.getAttribute('data-grid-col');
    return colAttr === '0';
  }
  return false;
}

function isAnyModalActive(activeTrap?: string | null): boolean {
  if (activeTrap) return true;
  if (typeof document !== 'undefined') {
    return Boolean(
      document.querySelector(
        '[aria-modal="true"], [role="dialog"], [role="alertdialog"], [data-modal-overlay="true"]'
      )
    );
  }
  return false;
}

interface FavoritesFocusBridgeProps {
  loading: boolean;
  firstItemId: number | null;
  activeFilter: FavoriteMediaFilter;
  hasError: boolean;
}

function FavoritesFocusBridge({
  loading,
  firstItemId,
  activeFilter,
  hasError,
}: FavoritesFocusBridgeProps) {
  const { focusedId, setFocusedId, activeTrap } = useFocusContext();

  useEffect(() => {
    if (loading || isAnyModalActive(activeTrap)) return;
    const isOnSidebar = Boolean(focusedId && focusedId.startsWith('nav-'));
    const isCurrentValid = Boolean(
      focusedId &&
        isFavoritesContentNodeId(focusedId) &&
        typeof document !== 'undefined' &&
        document.getElementById(focusedId)
    );
    if (!isOnSidebar && !isCurrentValid) {
      if (hasError) {
        setFocusedId('favorites-retry-btn');
      } else if (firstItemId !== null) {
        setFocusedId(`favorite-card-${firstItemId}`);
      } else {
        setFocusedId(`favorites-filter-${activeFilter}`);
      }
    }
  }, [loading, activeTrap, focusedId, firstItemId, activeFilter, hasError, setFocusedId]);

  return null;
}

function toQueueItems(
  items: FavoriteItemView[],
  serverUrl: string,
  token?: string
): PlaylistQueuePlayItem[] {
  return items.map((entry) => ({
    id: entry.card.id,
    title: entry.card.title,
    subtitle: entry.card.subtitle,
    mediaType: entry.card.media_type,
    durationSeconds: entry.duration_seconds > 0 ? entry.duration_seconds : undefined,
    resumeMs:
      entry.resume_position_seconds && entry.resume_position_seconds > 0
        ? entry.resume_position_seconds * 1000
        : undefined,
    posterUrl: getAuthenticatedImageUrl(serverUrl, entry.card.poster_url, token),
  }));
}

export const FavoritesView = memo(function FavoritesView({
  client,
  serverUrl,
  token,
  refreshKey = 0,
  onSelectItem,
  onPlayQueue,
}: FavoritesViewProps) {
  const [activeFilter, setActiveFilter] = useState<FavoriteMediaFilter>('all');
  const [activeSort, setActiveSort] = useState<FavoriteSortOption>('favorited_at:desc');
  const [items, setItems] = useState<FavoriteItemView[]>([]);
  const [totalCount, setTotalCount] = useState<number>(0);
  const [lockedItemCount, setLockedItemCount] = useState<number>(0);
  const [loading, setLoading] = useState<boolean>(true);
  const [loadingMore, setLoadingMore] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [retryNonce, setRetryNonce] = useState<number>(0);

  const loadedKeyRef = useRef<string | null>(null);
  const errorRef = useRef<string | null>(error);
  errorRef.current = error;
  const loadedCountRef = useRef<number>(FAVORITES_PAGE_SIZE);
  loadedCountRef.current = Math.max(FAVORITES_PAGE_SIZE, items.length);

  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();
    const queryKey = `${activeFilter}::${activeSort}`;
    const isInPlaceRefresh = loadedKeyRef.current === queryKey && !errorRef.current;

    if (!isInPlaceRefresh) {
      loadedKeyRef.current = null;
      setLoading(true);
    }
    setError(null);

    const requestLimit = isInPlaceRefresh ? Math.min(200, loadedCountRef.current) : FAVORITES_PAGE_SIZE;

    fetchFavorites(
      client,
      {
        item_type: activeFilter,
        sort: activeSort,
        limit: requestLimit,
        offset: 0,
      },
      controller.signal
    )
      .then((res) => {
        if (cancelled || controller.signal.aborted) return;
        loadedKeyRef.current = queryKey;
        setItems(res.items);
        setTotalCount(res.total_count);
        setLockedItemCount(res.locked_item_count);
        setLoading(false);
      })
      .catch((err: unknown) => {
        if (cancelled || controller.signal.aborted) return;
        if (err instanceof Error && err.name === 'AbortError') return;
        loadedKeyRef.current = null;
        const msg = err instanceof Error ? err.message : 'Failed to load favorites';
        setError(msg || 'Failed to load favorites');
        setLoading(false);
      });

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [client, activeFilter, activeSort, refreshKey, retryNonce]);

  const handleLoadMore = useCallback(() => {
    if (loadingMore || loading || items.length >= totalCount) return;
    setLoadingMore(true);
    fetchFavorites(client, {
      item_type: activeFilter,
      sort: activeSort,
      limit: FAVORITES_PAGE_SIZE,
      offset: items.length,
    })
      .then((res) => {
        setItems((prev) => {
          const existingIds = new Set(prev.map((p) => p.card.id));
          const merged = [...prev];
          for (const entry of res.items) {
            if (!existingIds.has(entry.card.id)) {
              existingIds.add(entry.card.id);
              merged.push(entry);
            }
          }
          return merged;
        });
        setTotalCount(res.total_count);
        setLockedItemCount(res.locked_item_count);
      })
      .catch((err: unknown) => {
        console.warn('[FavoritesView] Failed to load more favorites:', err);
      })
      .finally(() => {
        setLoadingMore(false);
      });
  }, [client, activeFilter, activeSort, items.length, totalCount, loadingMore, loading]);

  const playableQueue = useMemo(
    () => toQueueItems(items, serverUrl, token),
    [items, serverUrl, token]
  );

  const handlePlayAll = useCallback(() => {
    if (playableQueue.length === 0 || !onPlayQueue) return;
    onPlayQueue(playableQueue, 0);
  }, [playableQueue, onPlayQueue]);

  const handleShufflePlay = useCallback(() => {
    if (playableQueue.length === 0 || !onPlayQueue) return;
    const shuffled = shufflePlaylistItems(playableQueue);
    onPlayQueue(shuffled, 0);
  }, [playableQueue, onPlayQueue]);

  const handleRetry = useCallback(() => {
    loadedKeyRef.current = null;
    setRetryNonce((n) => n + 1);
  }, []);

  const firstItemId = items.length > 0 ? items[0].card.id : null;
  const hasMore = items.length < totalCount;

  return (
    <div data-testid="favorites-view" className="w-full min-h-full flex flex-col">
      <FavoritesFocusBridge
        loading={loading}
        firstItemId={firstItemId}
        activeFilter={activeFilter}
        hasError={Boolean(error)}
      />

      {/* Header */}
      <div className="flex items-center justify-between flex-wrap mb-6">
        <div className="flex items-center">
          <div className="w-12 h-12 rounded-2xl bg-[#4A1616] border border-[#fb7185]/30 flex items-center justify-center mr-4 shrink-0">
            <Heart className="w-6 h-6 text-[#fb7185] fill-current" />
          </div>
          <div>
            <h1 className="text-4xl font-extrabold text-[#F5E5E5] tracking-tight">
              My Favorites
            </h1>
            <p className="text-sm text-[#B89898] mt-0.5">
              {loading
                ? 'Loading favorites…'
                : `${totalCount} ${totalCount === 1 ? 'item' : 'items'}`}
            </p>
          </div>
        </div>

        {items.length > 0 && onPlayQueue && (
          <div className="flex items-center">
            <PillButton
              id="favorites-play-all-btn"
              groupId="favorites-actions"
              order={1}
              variant="primary"
              icon={<Play className="w-4 h-4 fill-current" />}
              marginRight="12px"
              onSelect={handlePlayAll}
            >
              Play All
            </PillButton>
            <PillButton
              id="favorites-shuffle-btn"
              groupId="favorites-actions"
              order={2}
              variant="secondary"
              icon={<Shuffle className="w-4 h-4" />}
              marginRight="0px"
              onSelect={handleShufflePlay}
            >
              Shuffle
            </PillButton>
          </div>
        )}
      </div>

      {/* Media Type Filter Row */}
      <div
        data-testid="favorites-filter-bar"
        className="flex items-center flex-wrap mb-3"
      >
        {FILTER_OPTIONS.map((opt, idx) => {
          const isActive = activeFilter === opt.key;
          return (
            <div key={opt.key} className="mb-2">
              <PillButton
                id={`favorites-filter-${opt.key}`}
                groupId="favorites-filters"
                order={idx + 1}
                size="sm"
                variant={isActive ? 'current' : 'secondary'}
                marginRight="10px"
                onSelect={() => setActiveFilter(opt.key)}
              >
                {opt.label}
              </PillButton>
            </div>
          );
        })}
      </div>

      {/* Sort Row */}
      <div
        data-testid="favorites-sort-bar"
        className="flex items-center flex-wrap mb-6"
      >
        <span className="text-xs font-semibold uppercase tracking-wider text-[#B89898] mr-3 mb-2">
          Sort:
        </span>
        {SORT_OPTIONS.map((opt, idx) => {
          const isActive = activeSort === opt.key;
          return (
            <div key={opt.key} className="mb-2">
              <PillButton
                id={`favorites-sort-${opt.key}`}
                groupId="favorites-sorts"
                order={idx + 1}
                size="sm"
                variant={isActive ? 'current' : 'secondary'}
                marginRight="10px"
                onSelect={() => setActiveSort(opt.key)}
              >
                {opt.label}
              </PillButton>
            </div>
          );
        })}
      </div>

      {/* Locked Private Library Notice */}
      {lockedItemCount > 0 && (
        <div
          data-testid="favorites-locked-notice"
          className="flex items-center px-4 py-3 mb-6 rounded-xl bg-[#3B1111] border border-[#FFB800]/30 text-[#FFB800] text-sm font-medium"
        >
          <Lock className="w-4 h-4 mr-2.5 shrink-0" />
          <span>
            {lockedItemCount}{' '}
            {lockedItemCount === 1
              ? 'favorited item in a locked private library is hidden'
              : 'favorited items in locked private libraries are hidden'}
          </span>
        </div>
      )}

      {/* Body */}
      {loading ? (
        <div className="flex-1 flex items-center justify-center py-24 text-[#B89898] text-xl">
          <Loader2 className="w-7 h-7 animate-spin mr-3 text-[#FF6B00]" />
          Loading favorites…
        </div>
      ) : error ? (
        <div className="flex-1 flex flex-col items-center justify-center py-20 text-center">
          <p className="text-xl font-bold text-[#F5E5E5] mb-2">Unable to load favorites</p>
          <p className="text-sm text-[#B89898] mb-6 max-w-md">{error}</p>
          <PillButton
            id="favorites-retry-btn"
            groupId="favorites-error"
            order={1}
            variant="primary"
            icon={<RotateCcw className="w-4 h-4" />}
            marginRight="0px"
            onSelect={handleRetry}
          >
            Retry
          </PillButton>
        </div>
      ) : items.length === 0 ? (
        <div
          data-testid="favorites-empty-state"
          className="flex-1 flex flex-col items-center justify-center py-20 text-center"
        >
          <div className="w-20 h-20 rounded-full bg-[#3B1111] border border-[rgba(245,229,229,0.08)] flex items-center justify-center mb-5">
            <Heart className="w-10 h-10 text-[#5C3C3C]" />
          </div>
          <h2 className="text-2xl font-bold text-[#F5E5E5] mb-2">
            {activeFilter === 'all' ? 'No Favorites Yet' : 'No Matching Favorites'}
          </h2>
          <p className="text-base text-[#B89898] max-w-lg">
            {activeFilter === 'all'
              ? 'Open any movie, show, or track and select Favorite to build your personal watchlist.'
              : 'Try choosing another media filter above to see your other favorited items.'}
          </p>
        </div>
      ) : (
        <>
          <div
            data-testid="favorites-grid"
            className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-5"
          >
            {items.map((entry, idx) => {
              const card = entry.card;
              const imgUrl = getAuthenticatedImageUrl(serverUrl, card.poster_url, token);
              const subtitle =
                card.season && card.episode
                  ? `S${String(card.season).padStart(2, '0')}E${String(card.episode).padStart(2, '0')}`
                  : card.subtitle || (card.release_year ? String(card.release_year) : undefined);
              const progressPercent = card.playback_progress
                ? Math.round(card.playback_progress * 100)
                : undefined;

              return (
                <div
                  key={card.id}
                  data-grid-col={String(idx % GRID_COLUMNS)}
                  className="mb-6 mr-6"
                >
                  <TVCard
                    id={`favorite-card-${card.id}`}
                    groupId="favorites-grid"
                    order={idx + 1}
                    title={card.title}
                    subtitle={subtitle}
                    imageUrl={imgUrl}
                    badge={card.badge}
                    isFavorite={true}
                    progressPercent={progressPercent}
                    onSelect={() => onSelectItem(card.id)}
                  />
                </div>
              );
            })}
          </div>

          {hasMore && (
            <div className="flex justify-center pt-4 pb-8">
              <PillButton
                id="favorites-load-more-btn"
                groupId="favorites-pagination"
                order={1}
                variant="secondary"
                marginRight="0px"
                onSelect={handleLoadMore}
              >
                {loadingMore
                  ? 'Loading more…'
                  : `Load More (${items.length} of ${totalCount})`}
              </PillButton>
            </div>
          )}
        </>
      )}
    </div>
  );
});
