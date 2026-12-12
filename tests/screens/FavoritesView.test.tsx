import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { FocusProvider, useFocusContext } from '../../src/navigation/FocusContext';
import { FavoritesView } from '../../src/screens/FavoritesView';
import { ApiClient } from '../../src/api/client';
import * as favoritesApi from '../../src/api/favorites';
import type { FavoriteItemView } from '../../src/api/favorites';

function FocusProbe() {
  const { focusedId } = useFocusContext();
  return <div data-testid="probe-focused-id">{focusedId ?? ''}</div>;
}

const makeFav = (id: number, title: string, mediaType = 'movie'): FavoriteItemView => ({
  favorited_at: 1700000000 + id,
  duration_seconds: 5400,
  resume_position_seconds: id === 1 ? 120 : undefined,
  card: {
    id,
    title,
    media_type: mediaType,
    poster_url: `/api/v1/artwork/${id}/poster`,
    release_year: 2020 + (id % 5),
    is_favorite: true,
  },
});

describe('FavoritesView', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('renders favorites grid, locked-items notice, and supports filter + sort re-fetches', async () => {
    const client = new ApiClient('http://127.0.0.1:8492');
    const fetchSpy = vi
      .spyOn(favoritesApi, 'fetchFavorites')
      .mockResolvedValueOnce({
        items: [makeFav(1, 'Dune'), makeFav(2, 'Severance', 'show')],
        total_count: 2,
        locked_item_count: 3,
      })
      .mockResolvedValueOnce({
        items: [makeFav(1, 'Dune')],
        total_count: 1,
        locked_item_count: 0,
      })
      .mockResolvedValueOnce({
        items: [makeFav(1, 'Dune')],
        total_count: 1,
        locked_item_count: 0,
      });

    const onSelectItem = vi.fn();
    render(
      <FocusProvider>
        <FavoritesView
          client={client}
          serverUrl="http://127.0.0.1:8492"
          token="tok"
          onSelectItem={onSelectItem}
        />
      </FocusProvider>
    );

    await waitFor(() => {
      expect(screen.getByText('Dune')).toBeInTheDocument();
      expect(screen.getByText('Severance')).toBeInTheDocument();
    });

    expect(screen.getByTestId('favorites-locked-notice')).toHaveTextContent(
      '3 favorited items in locked private libraries are hidden'
    );
    expect(screen.getAllByTestId('card-favorite-badge')).toHaveLength(2);

    // Click Movies filter -> re-fetches with item_type: 'movie'
    fireEvent.click(document.getElementById('favorites-filter-movie')!);
    await waitFor(() => {
      expect(fetchSpy).toHaveBeenCalledWith(
        client,
        expect.objectContaining({ item_type: 'movie', sort: 'favorited_at:desc', offset: 0 }),
        expect.any(AbortSignal)
      );
    });

    // Click Title A–Z sort -> re-fetches with sort: 'title:asc'
    fireEvent.click(document.getElementById('favorites-sort-title:asc')!);
    await waitFor(() => {
      expect(fetchSpy).toHaveBeenCalledWith(
        client,
        expect.objectContaining({ item_type: 'movie', sort: 'title:asc', offset: 0 }),
        expect.any(AbortSignal)
      );
    });

    // Clicking a card invokes onSelectItem
    fireEvent.click(document.getElementById('favorite-card-1')!);
    expect(onSelectItem).toHaveBeenCalledWith(1);
  });

  it('supports Load More pagination, Play All, and Shuffle queue playback', async () => {
    const client = new ApiClient('http://127.0.0.1:8492');
    const fetchSpy = vi
      .spyOn(favoritesApi, 'fetchFavorites')
      .mockResolvedValueOnce({
        items: [makeFav(1, 'Dune'), makeFav(2, 'Arrival')],
        total_count: 3,
        locked_item_count: 0,
      })
      .mockResolvedValueOnce({
        items: [makeFav(3, 'Interstellar')],
        total_count: 3,
        locked_item_count: 0,
      });

    const onPlayQueue = vi.fn();
    render(
      <FocusProvider>
        <FavoritesView
          client={client}
          serverUrl="http://127.0.0.1:8492"
          token="tok"
          onSelectItem={vi.fn()}
          onPlayQueue={onPlayQueue}
        />
      </FocusProvider>
    );

    await waitFor(() => {
      expect(document.getElementById('favorites-load-more-btn')).toBeInTheDocument();
    });

    fireEvent.click(document.getElementById('favorites-load-more-btn')!);
    await waitFor(() => {
      expect(screen.getByText('Interstellar')).toBeInTheDocument();
    });
    expect(fetchSpy).toHaveBeenLastCalledWith(
      client,
      expect.objectContaining({ offset: 2 })
    );
    expect(document.getElementById('favorites-load-more-btn')).not.toBeInTheDocument();

    // Play All
    fireEvent.click(document.getElementById('favorites-play-all-btn')!);
    expect(onPlayQueue).toHaveBeenCalledTimes(1);
    const [queue, startIdx] = onPlayQueue.mock.calls[0];
    expect(startIdx).toBe(0);
    expect(queue.map((q: { id: number }) => q.id)).toEqual([1, 2, 3]);
    expect(queue[0].resumeMs).toBe(120000);

    // Shuffle
    fireEvent.click(document.getElementById('favorites-shuffle-btn')!);
    expect(onPlayQueue).toHaveBeenCalledTimes(2);
    expect(onPlayQueue.mock.calls[1][0]).toHaveLength(3);
  });

  it('refreshes in place on refreshKey increment without flashing loading state and recovers focus if focused card is removed', async () => {
    const client = new ApiClient('http://127.0.0.1:8492');
    let resolveRefresh!: (res: favoritesApi.FavoritesListResponse) => void;
    const pendingRefresh = new Promise<favoritesApi.FavoritesListResponse>((resolve) => {
      resolveRefresh = resolve;
    });

    vi.spyOn(favoritesApi, 'fetchFavorites')
      .mockResolvedValueOnce({
        items: [makeFav(10, 'Blade Runner'), makeFav(11, 'Heat')],
        total_count: 2,
        locked_item_count: 0,
      })
      .mockReturnValueOnce(pendingRefresh);

    const { rerender } = render(
      <FocusProvider>
        <FocusProbe />
        <FavoritesView
          client={client}
          serverUrl="http://127.0.0.1:8492"
          refreshKey={0}
          onSelectItem={vi.fn()}
        />
      </FocusProvider>
    );

    await waitFor(() => {
      expect(screen.getByText('Blade Runner')).toBeInTheDocument();
      expect(screen.getByTestId('probe-focused-id').textContent).toBe('favorite-card-10');
    });

    // Refresh in place
    rerender(
      <FocusProvider>
        <FocusProbe />
        <FavoritesView
          client={client}
          serverUrl="http://127.0.0.1:8492"
          refreshKey={1}
          onSelectItem={vi.fn()}
        />
      </FocusProvider>
    );

    // Must NOT flash loading spinner
    expect(screen.queryByText(/Loading favorites/i)).not.toBeInTheDocument();
    expect(screen.getByText('Blade Runner')).toBeInTheDocument();

    // Resolve with item 10 removed -> focus cleanly moves to remaining item 11
    await act(async () => {
      resolveRefresh({
        items: [makeFav(11, 'Heat')],
        total_count: 1,
        locked_item_count: 0,
      });
      await pendingRefresh;
    });

    await waitFor(() => {
      expect(screen.queryByText('Blade Runner')).not.toBeInTheDocument();
      expect(screen.getByTestId('probe-focused-id').textContent).toBe('favorite-card-11');
    });
  });

  it('renders empty state and retryable error state', async () => {
    const client = new ApiClient('http://127.0.0.1:8492');
    vi.spyOn(favoritesApi, 'fetchFavorites')
      .mockRejectedValueOnce(new Error('Network down'))
      .mockResolvedValueOnce({
        items: [],
        total_count: 0,
        locked_item_count: 0,
      });

    render(
      <FocusProvider>
        <FavoritesView
          client={client}
          serverUrl="http://127.0.0.1:8492"
          onSelectItem={vi.fn()}
        />
      </FocusProvider>
    );

    await waitFor(() => {
      expect(screen.getByText('Unable to load favorites')).toBeInTheDocument();
    });

    fireEvent.click(document.getElementById('favorites-retry-btn')!);
    await waitFor(() => {
      expect(screen.getByTestId('favorites-empty-state')).toBeInTheDocument();
      expect(screen.getByText('No Favorites Yet')).toBeInTheDocument();
    });
  });
});
