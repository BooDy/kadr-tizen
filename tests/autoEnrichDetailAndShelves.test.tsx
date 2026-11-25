import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { FocusProvider, useFocusContext } from '../src/navigation/FocusContext';
import App from '../src/App';
import { BrowseScreen } from '../src/screens/BrowseScreen';
import { FolderBrowserModal } from '../src/screens/FolderBrowserModal';
import { SearchView } from '../src/screens/SearchView';
import { ItemDetailModal } from '../src/screens/ItemDetailModal';
import { ApiClient } from '../src/api/client';
import * as authApi from '../src/api/auth';
import * as discoveryApi from '../src/api/discovery';
import * as eventsApi from '../src/api/events';
import * as foldersApi from '../src/api/folders';
import * as librariesApi from '../src/api/libraries';
import * as playlistsApi from '../src/api/playlists';
import * as screensApi from '../src/api/screens';
import * as searchApi from '../src/api/search';
import * as itemsApi from '../src/api/items';
import {
  MediaItemDetail,
  normalizeMediaItemDetail,
  autoEnrichMediaItem,
  collectCardsNeedingEnrich,
  enqueueAutoEnrichBatch,
  resetAutoEnrichSessionCache,
} from '../src/api/items';
import { ScreenLayout } from '../src/types/ast';
import { SearchResponse } from '../src/types/kadr';
import { TVKeys } from '../src/navigation/keys';

function FocusProbe() {
  const { focusedId } = useFocusContext();
  return <div data-testid="probe-focused-id">{focusedId ?? ''}</div>;
}

describe('Auto-enrich ItemDetailModal & shelf batch API helpers', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    resetAutoEnrichSessionCache?.();
  });

  it('does not render card.subtitle as synopsis paragraph when movie overview is undefined', async () => {
    const client = new ApiClient('http://localhost:8492');
    vi.spyOn(client, 'fetch').mockResolvedValue({
      status: 'unchanged',
      details: {
        id: 42,
        card: {
          id: 42,
          title: 'Inception',
          subtitle: '2010 • 1080p',
          poster_url: '/api/v1/artwork/42/poster',
          media_type: 'movie',
        },
      },
    });

    const movieMissingOverview: MediaItemDetail = {
      id: 42,
      title: 'Inception',
      overview: undefined,
      media_type: 'movie',
      poster_url: '/api/v1/artwork/42/poster',
      card: {
        id: 42,
        title: 'Inception',
        subtitle: '2010 • 1080p',
        poster_url: '/api/v1/artwork/42/poster',
        media_type: 'movie',
      },
    };

    render(
      <FocusProvider>
        <ItemDetailModal
          isOpen={true}
          item={movieMissingOverview}
          serverUrl="http://localhost:8492"
          client={client}
          onPlay={vi.fn()}
          onClose={vi.fn()}
        />
      </FocusProvider>
    );

    expect(screen.getByText('Inception')).toBeInTheDocument();
    expect(screen.queryByText('2010 • 1080p')).not.toBeInTheDocument();

    await waitFor(() => {
      expect(document.getElementById('detail-fetch-info-btn')).toBeInTheDocument();
    });
    expect(screen.queryByText('2010 • 1080p')).not.toBeInTheDocument();
  });

  it('automatically calls POST /api/v1/items/42/auto-enrich (force: false), displays enriching status, swaps overview and ?v= poster on updated, calls onItemUpdated, and keeps focus on detail-play-btn', async () => {
    const client = new ApiClient('http://localhost:8492');
    const onItemUpdated = vi.fn();

    let resolveEnrich!: (val: unknown) => void;
    const pendingEnrich = new Promise((resolve) => {
      resolveEnrich = resolve;
    });

    const fetchSpy = vi.spyOn(client, 'fetch').mockReturnValue(pendingEnrich as Promise<never>);

    const placeholderMovie: MediaItemDetail = {
      id: 42,
      title: 'Arrival',
      overview: undefined,
      media_type: 'movie',
      poster_url: '/api/v1/artwork/42/poster',
      poster_is_placeholder: true,
      card: {
        id: 42,
        title: 'Arrival',
        poster_url: '/api/v1/artwork/42/poster',
        poster_is_placeholder: true,
        media_type: 'movie',
      },
    };

    const { container } = render(
      <FocusProvider>
        <FocusProbe />
        <ItemDetailModal
          isOpen={true}
          item={placeholderMovie}
          serverUrl="http://localhost:8492"
          client={client}
          onItemUpdated={onItemUpdated}
          onPlay={vi.fn()}
          onClose={vi.fn()}
        />
      </FocusProvider>
    );

    // Request fired automatically once with force: false
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(fetchSpy).toHaveBeenCalledWith(
      '/api/v1/items/42/auto-enrich',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ force: false }),
      })
    );

    // Non-focusable enriching status is visible while overview is missing & request in flight
    expect(screen.getByTestId('detail-enriching-status')).toHaveTextContent(
      'Fetching description & poster…'
    );
    expect(document.getElementById('detail-fetch-info-btn')).not.toBeInTheDocument();

    // Focus starts and remains on detail-play-btn
    expect(screen.getByTestId('probe-focused-id').textContent).toBe('detail-play-btn');

    // Resolve enrichment with updated overview + cache-busted ?v=2 real poster
    await act(async () => {
      resolveEnrich({
        status: 'updated',
        details: {
          card: {
            id: 42,
            title: 'Arrival',
            poster_url: '/api/v1/artwork/42/poster?v=2',
            poster_is_placeholder: false,
            media_type: 'movie',
          },
          overview: 'A linguist works with the military to communicate with alien lifeforms.',
          media_type: 'movie',
        },
      });
      await pendingEnrich;
    });

    await waitFor(() => {
      expect(
        screen.getByText(
          'A linguist works with the military to communicate with alien lifeforms.'
        )
      ).toBeInTheDocument();
    });

    expect(screen.queryByTestId('detail-enriching-status')).not.toBeInTheDocument();
    expect(document.getElementById('detail-fetch-info-btn')).not.toBeInTheDocument();

    const posterImg = screen
      .getAllByAltText('Arrival')
      .find((img) => img.getAttribute('src')?.includes('/artwork/42/poster'));
    expect(posterImg).toHaveAttribute(
      'src',
      'http://localhost:8492/api/v1/artwork/42/poster?v=2'
    );

    expect(onItemUpdated).toHaveBeenCalledTimes(1);
    expect(onItemUpdated).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 42,
        overview: 'A linguist works with the military to communicate with alien lifeforms.',
        poster_url: '/api/v1/artwork/42/poster?v=2',
        poster_is_placeholder: false,
      })
    );

    // D-pad focus must NOT be stolen from detail-play-btn
    expect(screen.getByTestId('probe-focused-id').textContent).toBe('detail-play-btn');
    expect(document.activeElement?.id).toBe('detail-play-btn');

    // Zero gap-* classes anywhere in DOM
    expect(container.innerHTML).not.toMatch(/\bgap-/);
  });

  it('auto-enriches a TV show with poster_is_placeholder: true even when overview is present and normalizes omitted poster_is_placeholder to false', async () => {
    const client = new ApiClient('http://localhost:8492');
    const onItemUpdated = vi.fn();
    const fetchSpy = vi.spyOn(client, 'fetch').mockResolvedValue({
      status: 'updated',
      details: {
        id: 77,
        card: {
          id: 77,
          title: 'Andor',
          poster_url: '/api/v1/artwork/77/poster?v=3',
          media_type: 'show',
          // Backend omits poster_is_placeholder when false (skip_serializing_if = "Not::not")
        },
        overview: 'Prequel series to Rogue One.',
        episodes: [{ id: 701, title: 'Kassa', season: 1, episode: 1, playback_progress: 0 }],
      },
    });

    const showWithPlaceholder: MediaItemDetail = {
      id: 77,
      title: 'Andor',
      overview: 'Prequel series to Rogue One.',
      media_type: 'show',
      poster_url: '/api/v1/artwork/77/poster',
      poster_is_placeholder: true,
      episodes: [{ id: 701, title: 'Kassa', season: 1, episode: 1, playback_progress: 0 }],
    };

    render(
      <FocusProvider>
        <FocusProbe />
        <ItemDetailModal
          isOpen={true}
          item={showWithPlaceholder}
          serverUrl="http://localhost:8492"
          client={client}
          onItemUpdated={onItemUpdated}
          onPlay={vi.fn()}
          onClose={vi.fn()}
        />
      </FocusProvider>
    );

    await waitFor(() => {
      expect(fetchSpy).toHaveBeenCalledWith(
        '/api/v1/items/77/auto-enrich',
        expect.objectContaining({
          method: 'POST',
          body: JSON.stringify({ force: false }),
        })
      );
    });

    await waitFor(() => {
      const imgs = screen.getAllByAltText('Andor');
      expect(
        imgs.some(
          (img) => img.getAttribute('src') === 'http://localhost:8492/api/v1/artwork/77/poster?v=3'
        )
      ).toBe(true);
    });

    expect(onItemUpdated).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 77,
        poster_is_placeholder: false,
        card: expect.objectContaining({
          id: 77,
          poster_is_placeholder: false,
        }),
      })
    );
    const updatedArg = onItemUpdated.mock.calls[0][0] as MediaItemDetail;
    expect({ ...showWithPlaceholder, ...updatedArg }.poster_is_placeholder).toBe(false);
    expect(document.getElementById('detail-fetch-info-btn')).not.toBeInTheDocument();
    expect(screen.getByTestId('probe-focused-id').textContent).toBe('detail-play-btn');
  });

  it('cancels stale isEnriching status when item transitions in-place while modal stays open', async () => {
    const client = new ApiClient('http://localhost:8492');
    const onItemUpdated = vi.fn();

    let resolveItem42!: (val: unknown) => void;
    const pendingItem42 = new Promise((resolve) => {
      resolveItem42 = resolve;
    });

    const fetchSpy = vi.spyOn(client, 'fetch').mockReturnValueOnce(pendingItem42 as Promise<never>);

    const enrichingMovie: MediaItemDetail = {
      id: 42,
      title: 'Solaris',
      overview: undefined,
      media_type: 'movie',
      poster_url: '/api/v1/artwork/42/poster',
      poster_is_placeholder: true,
    };

    const ineligiblePluginItem: MediaItemDetail = {
      id: 99,
      title: 'Plugin Stream Clip',
      overview: undefined,
      media_type: 'movie',
      library_id: 'plugin://youtube/feed',
      folder_path: 'plugin://youtube/feed',
    };

    const { rerender } = render(
      <FocusProvider>
        <ItemDetailModal
          isOpen={true}
          item={enrichingMovie}
          serverUrl="http://localhost:8492"
          client={client}
          onItemUpdated={onItemUpdated}
          onPlay={vi.fn()}
          onClose={vi.fn()}
        />
      </FocusProvider>
    );

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('detail-enriching-status')).toBeInTheDocument();

    // Transition in-place while modal remains open to an ineligible plugin:// item
    rerender(
      <FocusProvider>
        <ItemDetailModal
          isOpen={true}
          item={ineligiblePluginItem}
          serverUrl="http://localhost:8492"
          client={client}
          onItemUpdated={onItemUpdated}
          onPlay={vi.fn()}
          onClose={vi.fn()}
        />
      </FocusProvider>
    );

    // Stale "Fetching description & poster…" status must clear immediately
    expect(screen.getByText('Plugin Stream Clip')).toBeInTheDocument();
    expect(screen.queryByTestId('detail-enriching-status')).not.toBeInTheDocument();
    expect(document.getElementById('detail-fetch-info-btn')).not.toBeInTheDocument();

    // Resolving the stale item 42 request afterwards must be ignored
    await act(async () => {
      resolveItem42({
        status: 'updated',
        details: {
          id: 42,
          title: 'Solaris',
          overview: 'Stale Solaris synopsis should never appear.',
          poster_url: '/api/v1/artwork/42/poster?v=2',
          media_type: 'movie',
        },
      });
      await pendingItem42;
    });

    expect(
      screen.queryByText('Stale Solaris synopsis should never appear.')
    ).not.toBeInTheDocument();
    expect(onItemUpdated).not.toHaveBeenCalled();
  });

  it('renders detail-fetch-info-btn when auto-enrich returns unchanged and overview is still missing, triggers force: true on activate, and restores focus cleanly when unmounted', async () => {
    const client = new ApiClient('http://localhost:8492');
    const onItemUpdated = vi.fn();

    const fetchSpy = vi
      .spyOn(client, 'fetch')
      .mockResolvedValueOnce({
        status: 'unchanged',
        details: {
          card: {
            id: 42,
            title: 'Blade Runner 2049',
            poster_url: '/api/v1/artwork/42/poster',
            poster_is_placeholder: true,
            media_type: 'movie',
          },
          media_type: 'movie',
        },
      })
      .mockResolvedValueOnce({
        status: 'updated',
        details: {
          card: {
            id: 42,
            title: 'Blade Runner 2049',
            poster_url: '/api/v1/artwork/42/poster?v=5',
            poster_is_placeholder: false,
            media_type: 'movie',
          },
          overview: 'Young Blade Runner K discovers a long-buried secret.',
          media_type: 'movie',
        },
      });

    const itemMissingOverview: MediaItemDetail = {
      id: 42,
      title: 'Blade Runner 2049',
      media_type: 'movie',
      poster_url: '/api/v1/artwork/42/poster',
      poster_is_placeholder: true,
    };

    const { container } = render(
      <FocusProvider>
        <FocusProbe />
        <ItemDetailModal
          isOpen={true}
          item={itemMissingOverview}
          serverUrl="http://localhost:8492"
          client={client}
          onItemUpdated={onItemUpdated}
          onPlay={vi.fn()}
          onClose={vi.fn()}
        />
      </FocusProvider>
    );

    // Wait for initial auto-enrich (force: false) to finish with unchanged
    await waitFor(() => {
      expect(document.getElementById('detail-fetch-info-btn')).toBeInTheDocument();
    });

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const fetchInfoBtn = document.getElementById('detail-fetch-info-btn') as HTMLButtonElement;
    expect(fetchInfoBtn).toHaveTextContent('Fetch Info');

    // Verify button placement right before detail-close-btn inside remote-action-strip
    const stripButtons = Array.from(
      document.getElementById('remote-action-strip')!.querySelectorAll('button')
    ).map((b) => b.id);
    const fetchIdx = stripButtons.indexOf('detail-fetch-info-btn');
    const closeIdx = stripButtons.indexOf('detail-close-btn');
    expect(fetchIdx).toBeGreaterThan(0);
    expect(closeIdx).toBe(fetchIdx + 1);

    // Move D-pad focus onto detail-fetch-info-btn and press Enter (OK)
    act(() => {
      fetchInfoBtn.focus();
    });
    expect(screen.getByTestId('probe-focused-id').textContent).toBe('detail-fetch-info-btn');

    await act(async () => {
      fireEvent.keyDown(window, { key: 'Enter', keyCode: TVKeys.ENTER });
    });

    await waitFor(() => {
      expect(fetchSpy).toHaveBeenCalledTimes(2);
      expect(fetchSpy).toHaveBeenLastCalledWith(
        '/api/v1/items/42/auto-enrich',
        expect.objectContaining({
          method: 'POST',
          body: JSON.stringify({ force: true }),
        })
      );
      expect(
        screen.getByText('Young Blade Runner K discovers a long-buried secret.')
      ).toBeInTheDocument();
    });

    // detail-fetch-info-btn unmounts once both overview & real poster are present,
    // and focus restores cleanly to detail-play-btn (never orphaned)
    expect(document.getElementById('detail-fetch-info-btn')).not.toBeInTheDocument();
    expect(screen.getByTestId('probe-focused-id').textContent).toBe('detail-play-btn');
    expect(document.activeElement?.id).toBe('detail-play-btn');
    expect(onItemUpdated).toHaveBeenCalledTimes(1);
    expect(container.innerHTML).not.toMatch(/\bgap-/);
  });

  it('adopts fresher res.details overview and real poster even when auto-enrich returns status === "skipped"', async () => {
    const client = new ApiClient('http://localhost:8492');
    const onItemUpdated = vi.fn();

    const fetchSpy = vi.spyOn(client, 'fetch').mockResolvedValueOnce({
      status: 'skipped',
      details: {
        card: {
          id: 55,
          title: 'Dune: Part Two',
          poster_url: '/api/v1/artwork/55/poster?v=777',
          // Backend omits poster_is_placeholder when false
          media_type: 'movie',
        },
        overview: 'Paul Atreides unites with the Fremen while seeking revenge against the conspirators.',
        media_type: 'movie',
      },
    });

    const staleItemFromShelf: MediaItemDetail = {
      id: 55,
      title: 'Dune: Part Two',
      overview: undefined,
      media_type: 'movie',
      poster_url: '/api/v1/artwork/55/poster',
      poster_is_placeholder: true,
      card: {
        id: 55,
        title: 'Dune: Part Two',
        poster_url: '/api/v1/artwork/55/poster',
        poster_is_placeholder: true,
        media_type: 'movie',
      },
    };

    const { container } = render(
      <FocusProvider>
        <FocusProbe />
        <ItemDetailModal
          isOpen={true}
          item={staleItemFromShelf}
          serverUrl="http://localhost:8492"
          client={client}
          onItemUpdated={onItemUpdated}
          onPlay={vi.fn()}
          onClose={vi.fn()}
        />
      </FocusProvider>
    );

    await waitFor(() => {
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      expect(
        screen.getByText(
          'Paul Atreides unites with the Fremen while seeking revenge against the conspirators.'
        )
      ).toBeInTheDocument();
    });

    const posterImg = screen
      .getAllByAltText('Dune: Part Two')
      .find((img) => img.getAttribute('src')?.includes('/artwork/55/poster'));
    expect(posterImg).toHaveAttribute(
      'src',
      'http://localhost:8492/api/v1/artwork/55/poster?v=777'
    );
    expect(document.getElementById('detail-fetch-info-btn')).not.toBeInTheDocument();
    expect(onItemUpdated).toHaveBeenCalledTimes(1);
    expect(onItemUpdated).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 55,
        overview:
          'Paul Atreides unites with the Fremen while seeking revenge against the conspirators.',
        poster_url: '/api/v1/artwork/55/poster?v=777',
        poster_is_placeholder: false,
      })
    );
    expect(screen.getByTestId('probe-focused-id').textContent).toBe('detail-play-btn');
    expect(container.innerHTML).not.toMatch(/\bgap-/);
  });

  describe('API helpers: normalizeMediaItemDetail, autoEnrichMediaItem, collectCardsNeedingEnrich, enqueueAutoEnrichBatch', () => {
    it('normalizes poster_is_placeholder and calls /auto-enrich', async () => {
      const normalized = normalizeMediaItemDetail(
        {
          card: {
            id: 19,
            title: 'Stalker',
            poster_url: '/api/v1/artwork/19/poster',
            poster_is_placeholder: true,
            media_type: 'movie',
          },
        },
        19
      );
      expect(normalized.id).toBe(19);
      expect(normalized.poster_is_placeholder).toBe(true);
      expect(normalized.card?.poster_is_placeholder).toBe(true);

      const omittedPlaceholder = normalizeMediaItemDetail(
        {
          card: {
            id: 19,
            title: 'Stalker',
            poster_url: '/api/v1/artwork/19/poster?v=1',
            media_type: 'movie',
          },
        },
        19
      );
      expect(omittedPlaceholder.poster_is_placeholder).toBe(false);
      expect(omittedPlaceholder.card?.poster_is_placeholder).toBe(false);

      const client = new ApiClient('http://localhost:8492');
      vi.spyOn(client, 'fetch').mockResolvedValueOnce({
        status: 'updated',
        details: {
          card: {
            id: 19,
            title: 'Stalker',
            poster_url: '/api/v1/artwork/19/poster?v=1',
            // omitted poster_is_placeholder on wire when false
            media_type: 'movie',
          },
          overview: 'A guide leads two men through the Zone.',
        },
      });

      const res = await autoEnrichMediaItem(client, 19, true);
      expect(res.status).toBe('updated');
      expect(res.details.overview).toBe('A guide leads two men through the Zone.');
      expect(res.details.poster_url).toBe('/api/v1/artwork/19/poster?v=1');
      expect(res.details.poster_is_placeholder).toBe(false);
      expect(res.details.card?.poster_is_placeholder).toBe(false);
    });

    it('filters eligible cards needing posters and session-dedupes batch requests up to 24 IDs silently', async () => {
      const cards = [
        { id: 1, media_type: 'movie', poster_url: null },
        { id: 2, media_type: 'show', poster_url: '/p/2', poster_is_placeholder: true },
        { id: 3, media_type: 'anime', poster_url: '' },
        { id: 4, media_type: 'movie', poster_url: '/p/4', poster_is_placeholder: false },
        { id: 5, media_type: 'music', poster_url: null },
        { id: 6, media_type: 'live_channel', poster_url: null },
        { id: 1, media_type: 'movie', poster_url: null }, // duplicate
      ];

      expect(collectCardsNeedingEnrich(cards)).toEqual([1, 2, 3]);

      const client = new ApiClient('http://localhost:8492');
      const fetchSpy = vi.spyOn(client, 'fetch').mockResolvedValue({ queued: 24 });

      const thirtyIds = Array.from({ length: 30 }, (_, i) => i + 100);
      await enqueueAutoEnrichBatch(client, thirtyIds);

      expect(fetchSpy).toHaveBeenCalledTimes(1);
      expect(fetchSpy).toHaveBeenCalledWith(
        '/api/v1/items/auto-enrich-batch',
        expect.objectContaining({
          method: 'POST',
          body: JSON.stringify({ item_ids: thirtyIds.slice(0, 24) }),
        })
      );

      // Re-submitting the first 24 IDs is a no-op; remaining 6 unseen IDs are sent
      await enqueueAutoEnrichBatch(client, thirtyIds.slice(0, 24));
      expect(fetchSpy).toHaveBeenCalledTimes(1);

      await enqueueAutoEnrichBatch(client, thirtyIds);
      expect(fetchSpy).toHaveBeenCalledTimes(2);
      expect(fetchSpy).toHaveBeenLastCalledWith(
        '/api/v1/items/auto-enrich-batch',
        expect.objectContaining({
          method: 'POST',
          body: JSON.stringify({ item_ids: thirtyIds.slice(24, 30) }),
        })
      );

      // Swallows network failures silently
      fetchSpy.mockRejectedValueOnce(new Error('Offline'));
      resetAutoEnrichSessionCache();
      await expect(enqueueAutoEnrichBatch(client, [1, 2])).resolves.toBeUndefined();
    });
  });

  describe('Shelf batch self-healing, flicker-free BrowseScreen refresh & App SSE wiring', () => {
    beforeEach(() => {
      localStorage.clear();
      searchApi.resetSavedSearchState();
    });

    it('queues POST /api/v1/items/auto-enrich-batch with only eligible movie/show/anime IDs on BrowseScreen and deduplicates across re-renders', async () => {
      const client = new ApiClient('http://localhost:8492');
      const fetchSpy = vi.spyOn(client, 'fetch').mockResolvedValue({ queued: 1 });

      vi.spyOn(screensApi, 'fetchScreens').mockResolvedValue([{ id: 'home', title: 'Home' }]);
      vi.spyOn(librariesApi, 'fetchLibraries').mockResolvedValue([]);

      const layoutWithPlaceholderAndMusic: ScreenLayout = {
        id: 'home',
        title: 'Home',
        widgets: [
          {
            id: 'carousel-mix',
            type: 'carousel',
            title: 'Recently Added',
            items: [
              {
                id: 401,
                title: 'Placeholder Movie',
                media_type: 'movie',
                poster_url: '/api/v1/artwork/401/poster',
                poster_is_placeholder: true,
              },
              {
                id: 402,
                title: 'Album Without Cover',
                media_type: 'music',
                poster_url: undefined,
              },
              {
                id: 403,
                title: 'Complete Movie',
                media_type: 'movie',
                poster_url: '/api/v1/artwork/403/poster?v=1',
                poster_is_placeholder: false,
              },
            ],
          },
        ],
      };

      vi.spyOn(screensApi, 'fetchScreenLayout').mockResolvedValue(layoutWithPlaceholderAndMusic);

      const { rerender } = render(
        <FocusProvider>
          <BrowseScreen
            client={client}
            serverUrl="http://localhost:8492"
            onSelectItem={vi.fn()}
            onPlayItem={vi.fn()}
            onSwitchProfile={vi.fn()}
            refreshKey={0}
          />
        </FocusProvider>
      );

      await waitFor(() => {
        expect(screen.getByText('Placeholder Movie')).toBeInTheDocument();
        expect(fetchSpy).toHaveBeenCalledTimes(1);
      });

      expect(fetchSpy).toHaveBeenCalledWith(
        '/api/v1/items/auto-enrich-batch',
        expect.objectContaining({
          method: 'POST',
          body: JSON.stringify({ item_ids: [401] }),
        })
      );

      // Re-rendering with a new refreshKey returning the same card must NOT re-post ID 401 in the same session
      rerender(
        <FocusProvider>
          <BrowseScreen
            client={client}
            serverUrl="http://localhost:8492"
            onSelectItem={vi.fn()}
            onPlayItem={vi.fn()}
            onSwitchProfile={vi.fn()}
            refreshKey={1}
          />
        </FocusProvider>
      );

      await waitFor(() => {
        expect(screensApi.fetchScreenLayout).toHaveBeenCalledTimes(2);
      });
      expect(fetchSpy).toHaveBeenCalledTimes(1);
    });

    it('refreshes BrowseScreen layout on refreshKey increment without flashing loading state or unmounting focused cards', async () => {
      const client = new ApiClient('http://localhost:8492');
      vi.spyOn(client, 'fetch').mockResolvedValue({ queued: 1 });
      vi.spyOn(screensApi, 'fetchScreens').mockResolvedValue([{ id: 'home', title: 'Home' }]);
      vi.spyOn(librariesApi, 'fetchLibraries').mockResolvedValue([]);

      const initialLayout: ScreenLayout = {
        id: 'home',
        title: 'Home',
        widgets: [
          {
            id: 'carousel-1',
            type: 'carousel',
            title: 'Featured Movies',
            items: [
              {
                id: 501,
                title: 'Dune',
                media_type: 'movie',
                poster_url: '/api/v1/artwork/501/poster',
                poster_is_placeholder: true,
              },
              {
                id: 502,
                title: 'Arrival',
                media_type: 'movie',
                poster_url: '/api/v1/artwork/502/poster?v=1',
              },
            ],
          },
        ],
      };

      let resolveRefreshLayout!: (layout: ScreenLayout) => void;
      const pendingRefreshLayout = new Promise<ScreenLayout>((resolve) => {
        resolveRefreshLayout = resolve;
      });

      const fetchLayoutSpy = vi
        .spyOn(screensApi, 'fetchScreenLayout')
        .mockResolvedValueOnce(initialLayout)
        .mockReturnValueOnce(pendingRefreshLayout);

      const { rerender } = render(
        <FocusProvider>
          <FocusProbe />
          <BrowseScreen
            client={client}
            serverUrl="http://localhost:8492"
            onSelectItem={vi.fn()}
            onPlayItem={vi.fn()}
            onSwitchProfile={vi.fn()}
            refreshKey={0}
          />
        </FocusProvider>
      );

      await waitFor(() => {
        expect(screen.getByText('Arrival')).toBeInTheDocument();
        expect(screen.getByTestId('probe-focused-id').textContent).toBe('card-carousel-1-501');
      });

      // Move D-pad focus right onto the second card in the carousel
      const secondCardBefore = document.getElementById('card-carousel-1-502') as HTMLElement;
      expect(secondCardBefore).toBeInTheDocument();
      act(() => {
        fireEvent.keyDown(window, { key: 'ArrowRight', keyCode: TVKeys.RIGHT });
      });
      expect(screen.getByTestId('probe-focused-id').textContent).toBe('card-carousel-1-502');

      // Increment refreshKey while layout is already rendered for activeTab ('home')
      rerender(
        <FocusProvider>
          <FocusProbe />
          <BrowseScreen
            client={client}
            serverUrl="http://localhost:8492"
            onSelectItem={vi.fn()}
            onPlayItem={vi.fn()}
            onSwitchProfile={vi.fn()}
            refreshKey={1}
          />
        </FocusProvider>
      );

      expect(fetchLayoutSpy).toHaveBeenCalledTimes(2);

      // While refresh is in-flight, loading state must NOT flash and WidgetRenderer/card must stay mounted with focus intact
      expect(screen.queryByText(/Loading home/i)).not.toBeInTheDocument();
      const secondCardDuring = document.getElementById('card-carousel-1-502');
      expect(secondCardDuring).toBe(secondCardBefore);
      expect(screen.getByTestId('probe-focused-id').textContent).toBe('card-carousel-1-502');

      // Resolve refresh with updated ?v=2 poster on item 501
      await act(async () => {
        resolveRefreshLayout({
          ...initialLayout,
          widgets: [
            {
              id: 'carousel-1',
              type: 'carousel',
              title: 'Featured Movies',
              items: [
                {
                  id: 501,
                  title: 'Dune',
                  media_type: 'movie',
                  poster_url: '/api/v1/artwork/501/poster?v=2',
                  poster_is_placeholder: false,
                },
                {
                  id: 502,
                  title: 'Arrival',
                  media_type: 'movie',
                  poster_url: '/api/v1/artwork/502/poster?v=1',
                },
              ],
            },
          ],
        });
        await pendingRefreshLayout;
      });

      await waitFor(() => {
        const duneImg = screen.getByAltText('Dune');
        expect(duneImg).toHaveAttribute(
          'src',
          'http://localhost:8492/api/v1/artwork/501/poster?v=2'
        );
      });

      expect(document.getElementById('card-carousel-1-502')).toBe(secondCardBefore);
      expect(screen.getByTestId('probe-focused-id').textContent).toBe('card-carousel-1-502');
    });

    it('queues background batch enrichment for FolderBrowserModal items and SearchView results', async () => {
      const client = new ApiClient('http://localhost:8492');
      const fetchSpy = vi.spyOn(client, 'fetch').mockResolvedValue({ queued: 2 });

      vi.spyOn(foldersApi, 'fetchLibraryFolders').mockResolvedValue({
        library_id: 'lib-shows',
        library_name: 'TV Shows',
        current_path: '',
        breadcrumbs: [{ name: 'TV Shows', path: '' }],
        directories: [],
        items: [
          {
            id: 601,
            title: 'Severance',
            media_type: 'show',
            poster_url: '/api/v1/artwork/601/poster',
            poster_is_placeholder: true,
          },
          {
            id: 602,
            title: 'Soundtrack Track',
            media_type: 'music',
            poster_url: undefined,
          },
        ],
        images: [],
      });

      const { unmount } = render(
        <FocusProvider>
          <FolderBrowserModal
            client={client}
            serverUrl="http://localhost:8492"
            libraryId="lib-shows"
            onClose={vi.fn()}
            onSelectItem={vi.fn()}
            onSelectImage={vi.fn()}
            onStartSlideshow={vi.fn()}
          />
        </FocusProvider>
      );

      await waitFor(() => {
        expect(screen.getByText('Severance')).toBeInTheDocument();
        expect(fetchSpy).toHaveBeenCalledWith(
          '/api/v1/items/auto-enrich-batch',
          expect.objectContaining({
            method: 'POST',
            body: JSON.stringify({ item_ids: [601] }),
          })
        );
      });

      unmount();
      fetchSpy.mockClear();
      resetAutoEnrichSessionCache();

      searchApi.setSavedSearchState({ query: 'blade', filter: 'all' });
      vi.spyOn(searchApi, 'fetchSearchResults').mockResolvedValue({
        query: 'blade',
        total: 3,
        items: [
          {
            id: 701,
            library_id: 'lib-movies',
            library_name: 'Movies',
            item_type: 'movie',
            title: 'Blade Runner',
            overview: null,
            poster_url: '/api/v1/artwork/701/poster?v=1',
            poster_is_placeholder: false,
            duration_seconds: 7000,
          },
          {
            id: 702,
            library_id: 'lib-anime',
            library_name: 'Anime',
            item_type: 'anime',
            title: 'Ghost in the Shell',
            overview: 'Cybernetic security agency.',
            poster_url: '/api/v1/artwork/702/poster',
            poster_is_placeholder: true,
            duration_seconds: 5000,
          },
          {
            id: 703,
            library_id: 'lib-music',
            library_name: 'Music',
            item_type: 'music',
            title: 'Blade Runner Blues',
            overview: null,
            poster_url: '',
            duration_seconds: 540,
          },
        ],
      });

      render(
        <FocusProvider>
          <SearchView
            client={client}
            serverUrl="http://localhost:8492"
            onSelectItem={vi.fn()}
            onPlayItem={vi.fn()}
          />
        </FocusProvider>
      );

      await waitFor(() => {
        expect(screen.getByText('Blade Runner')).toBeInTheDocument();
        expect(fetchSpy).toHaveBeenCalledTimes(1);
      });

      const postedBody = JSON.parse(String(fetchSpy.mock.calls[0][1]?.body));
      expect(postedBody.item_ids).toEqual(expect.arrayContaining([701, 702]));
      expect(postedBody.item_ids).toHaveLength(2);
    });

    it('preserves mounted cards and non-first D-pad focus in SearchView across refreshKey updates without flashing Searching state', async () => {
      const client = new ApiClient('http://localhost:8492');
      vi.spyOn(client, 'fetch').mockResolvedValue({ queued: 1 });

      searchApi.setSavedSearchState({ query: 'blade', filter: 'all' });

      let resolveRefreshSearch!: (res: SearchResponse) => void;
      const pendingRefreshSearch = new Promise<SearchResponse>((resolve) => {
        resolveRefreshSearch = resolve;
      });

      const initialItems = [
        {
          id: 701,
          library_id: 'lib-movies',
          library_name: 'Movies',
          item_type: 'movie',
          title: 'Blade Runner',
          overview: 'Deckard hunts replicants.',
          poster_url: '/api/v1/artwork/701/poster',
          poster_is_placeholder: true,
          duration_seconds: 7000,
        },
        {
          id: 702,
          library_id: 'lib-anime',
          library_name: 'Anime',
          item_type: 'anime',
          title: 'Ghost in the Shell',
          overview: 'Cybernetic security agency.',
          poster_url: '/api/v1/artwork/702/poster?v=1',
          poster_is_placeholder: false,
          duration_seconds: 5000,
        },
      ];

      const fetchSearchSpy = vi
        .spyOn(searchApi, 'fetchSearchResults')
        .mockResolvedValueOnce({
          query: 'blade',
          total: 2,
          items: initialItems,
        })
        .mockReturnValueOnce(pendingRefreshSearch);

      const { rerender } = render(
        <FocusProvider>
          <FocusProbe />
          <SearchView
            client={client}
            serverUrl="http://localhost:8492"
            refreshKey={0}
            onSelectItem={vi.fn()}
            onPlayItem={vi.fn()}
          />
        </FocusProvider>
      );

      await waitFor(() => {
        expect(screen.getByTestId('search-card-702')).toBeInTheDocument();
      });

      // Navigate D-pad from keypad ('search-key-a') -> 'search-action-space' -> 'search-query-input' -> 'search-card-701' -> 'search-card-702'
      act(() => {
        fireEvent.keyDown(window, { key: 'ArrowUp', keyCode: TVKeys.UP });
        fireEvent.keyDown(window, { key: 'ArrowUp', keyCode: TVKeys.UP });
        fireEvent.keyDown(window, { key: 'ArrowRight', keyCode: TVKeys.RIGHT });
        fireEvent.keyDown(window, { key: 'ArrowRight', keyCode: TVKeys.RIGHT });
      });
      expect(screen.getByTestId('probe-focused-id').textContent).toBe('search-card-702');
      const secondSearchCardBefore = document.getElementById('search-card-702') as HTMLElement;
      expect(secondSearchCardBefore).toBeInTheDocument();

      // Increment refreshKey (as triggered by library:updated SSE)
      rerender(
        <FocusProvider>
          <FocusProbe />
          <SearchView
            client={client}
            serverUrl="http://localhost:8492"
            refreshKey={1}
            onSelectItem={vi.fn()}
            onPlayItem={vi.fn()}
          />
        </FocusProvider>
      );

      expect(fetchSearchSpy).toHaveBeenCalledTimes(2);

      // Must NOT flash "Searching..." or unmount search-card-702 or lose focus mid-flight
      expect(screen.queryByTestId('search-loading')).not.toBeInTheDocument();
      expect(document.getElementById('search-card-702')).toBe(secondSearchCardBefore);
      expect(screen.getByTestId('probe-focused-id').textContent).toBe('search-card-702');

      // Resolve refresh with updated ?v=2 poster on card 701
      await act(async () => {
        resolveRefreshSearch({
          query: 'blade',
          total: 2,
          items: [
            {
              ...initialItems[0],
              poster_url: '/api/v1/artwork/701/poster?v=2',
              poster_is_placeholder: false,
            },
            initialItems[1],
          ],
        });
        await pendingRefreshSearch;
      });

      await waitFor(() => {
        expect(screen.getByAltText('Blade Runner')).toHaveAttribute(
          'src',
          'http://localhost:8492/api/v1/artwork/701/poster?v=2'
        );
      });

      expect(document.getElementById('search-card-702')).toBe(secondSearchCardBefore);
      expect(screen.getByTestId('probe-focused-id').textContent).toBe('search-card-702');
    });

    it('preserves mounted cards and non-first D-pad focus in FolderBrowserModal across refreshKey updates without flashing loading state', async () => {
      const client = new ApiClient('http://localhost:8492');
      vi.spyOn(client, 'fetch').mockResolvedValue({ queued: 1 });

      const initialFolderResponse = {
        library_id: 'lib-shows',
        library_name: 'TV Shows',
        current_path: '',
        breadcrumbs: [{ name: 'TV Shows', path: '' }],
        directories: [],
        items: [
          {
            id: 601,
            title: 'Severance',
            media_type: 'show',
            poster_url: '/api/v1/artwork/601/poster',
            poster_is_placeholder: true,
          },
          {
            id: 602,
            title: 'Silo',
            media_type: 'show',
            poster_url: '/api/v1/artwork/602/poster?v=1',
            poster_is_placeholder: false,
          },
        ],
        images: [],
      };

      let resolveRefreshFolder!: (res: typeof initialFolderResponse) => void;
      const pendingRefreshFolder = new Promise<typeof initialFolderResponse>((resolve) => {
        resolveRefreshFolder = resolve;
      });

      const fetchFolderSpy = vi
        .spyOn(foldersApi, 'fetchLibraryFolders')
        .mockResolvedValueOnce(initialFolderResponse)
        .mockReturnValueOnce(pendingRefreshFolder);

      const { rerender } = render(
        <FocusProvider>
          <FocusProbe />
          <FolderBrowserModal
            client={client}
            serverUrl="http://localhost:8492"
            libraryId="lib-shows"
            refreshKey={0}
            onClose={vi.fn()}
            onSelectItem={vi.fn()}
            onSelectImage={vi.fn()}
            onStartSlideshow={vi.fn()}
          />
        </FocusProvider>
      );

      await waitFor(() => {
        expect(screen.getByTestId('probe-focused-id').textContent).toBe('folder-item-601');
      });

      // Move D-pad focus right onto non-first card folder-item-602
      act(() => {
        fireEvent.keyDown(window, { key: 'ArrowRight', keyCode: TVKeys.RIGHT });
      });
      expect(screen.getByTestId('probe-focused-id').textContent).toBe('folder-item-602');
      const secondFolderCardBefore = document.getElementById('folder-item-602') as HTMLElement;
      expect(secondFolderCardBefore).toBeInTheDocument();

      // Increment refreshKey (as triggered by library:updated SSE)
      rerender(
        <FocusProvider>
          <FocusProbe />
          <FolderBrowserModal
            client={client}
            serverUrl="http://localhost:8492"
            libraryId="lib-shows"
            refreshKey={1}
            onClose={vi.fn()}
            onSelectItem={vi.fn()}
            onSelectImage={vi.fn()}
            onStartSlideshow={vi.fn()}
          />
        </FocusProvider>
      );

      expect(fetchFolderSpy).toHaveBeenCalledTimes(2);

      // Must NOT flash "Loading folder contents..." or unmount folder-item-602 or bounce focus to folder-browser-close-btn
      expect(screen.queryByText(/Loading folder contents/i)).not.toBeInTheDocument();
      expect(document.getElementById('folder-item-602')).toBe(secondFolderCardBefore);
      expect(screen.getByTestId('probe-focused-id').textContent).toBe('folder-item-602');

      // Resolve refresh with updated ?v=2 poster on item 601
      await act(async () => {
        resolveRefreshFolder({
          ...initialFolderResponse,
          items: [
            {
              ...initialFolderResponse.items[0],
              poster_url: '/api/v1/artwork/601/poster?v=2',
              poster_is_placeholder: false,
            },
            initialFolderResponse.items[1],
          ],
        });
        await pendingRefreshFolder;
      });

      await waitFor(() => {
        expect(screen.getByAltText('Severance')).toHaveAttribute(
          'src',
          'http://localhost:8492/api/v1/artwork/601/poster?v=2'
        );
      });

      expect(document.getElementById('folder-item-602')).toBe(secondFolderCardBefore);
      expect(screen.getByTestId('probe-focused-id').textContent).toBe('folder-item-602');
    });

    it('re-fetches BrowseScreen layout on library:updated SSE event, updates posters via onItemUpdated (including suspendedItemDetail), and resets session cache on server switch', async () => {
      localStorage.setItem('kadr_server_url', 'http://192.168.1.100:8492');
      localStorage.setItem('kadr_server_name', 'Living Room Server');

      vi.spyOn(discoveryApi, 'discoverLocalServers').mockResolvedValue([]);
      vi.spyOn(authApi, 'listProfiles').mockResolvedValue([
        { id: 'user-1', username: 'Alice', role: 'admin' },
      ]);
      vi.spyOn(authApi, 'authenticatePin').mockResolvedValue({
        success: true,
        data: {
          token: 'sse-test-token',
          user_id: 'user-1',
          username: 'Alice',
          role: 'admin',
        },
      });
      vi.spyOn(screensApi, 'fetchScreens').mockResolvedValue([{ id: 'home', title: 'Home' }]);
      vi.spyOn(librariesApi, 'fetchLibraries').mockResolvedValue([]);
      vi.spyOn(playlistsApi, 'fetchPlaylists').mockResolvedValue([]);

      let sseCallback: ((type: string, payload: unknown) => void) | null = null;
      vi.spyOn(eventsApi, 'subscribeEvents').mockImplementation((_url, _token, onEvent) => {
        sseCallback = onEvent;
        return vi.fn();
      });

      const layoutBefore: ScreenLayout = {
        id: 'home',
        title: 'Home',
        widgets: [
          {
            id: 'carousel-home',
            type: 'carousel',
            title: 'New Releases',
            items: [
              {
                id: 801,
                title: 'Nosferatu',
                media_type: 'movie',
                poster_url: '/api/v1/artwork/801/poster',
                poster_is_placeholder: true,
              },
            ],
          },
        ],
      };

      const layoutAfterSse: ScreenLayout = {
        ...layoutBefore,
        widgets: [
          {
            id: 'carousel-home',
            type: 'carousel',
            title: 'New Releases',
            items: [
              {
                id: 801,
                title: 'Nosferatu',
                media_type: 'movie',
                poster_url: '/api/v1/artwork/801/poster?v=9',
                poster_is_placeholder: false,
              },
            ],
          },
        ],
      };

      const fetchLayoutSpy = vi
        .spyOn(screensApi, 'fetchScreenLayout')
        .mockResolvedValueOnce(layoutBefore)
        .mockResolvedValue(layoutAfterSse);

      const clientFetchSpy = vi
        .spyOn(ApiClient.prototype, 'fetch')
        .mockImplementation(async (path, options) => {
          if (path === '/api/v1/items/801/auto-enrich') {
            const parsedBody = options?.body ? JSON.parse(String(options.body)) : {};
            if (!parsedBody.force) {
              return {
                status: 'unchanged',
                details: {
                  id: 801,
                  card: {
                    id: 801,
                    title: 'Nosferatu',
                    poster_url: '/api/v1/artwork/801/poster',
                    poster_is_placeholder: true,
                    media_type: 'movie',
                  },
                  library_id: 'lib-movies',
                  folder_path: 'Movies/Nosferatu',
                  media_type: 'movie',
                },
              };
            }
            return {
              status: 'updated',
              details: {
                id: 801,
                card: {
                  id: 801,
                  title: 'Nosferatu',
                  poster_url: '/api/v1/artwork/801/poster?v=10',
                  poster_is_placeholder: false,
                  media_type: 'movie',
                },
                overview: 'A gothic tale of obsession.',
                library_id: 'lib-movies',
                folder_path: 'Movies/Nosferatu',
                media_type: 'movie',
              },
            };
          }
          return { queued: 1 };
        });

      vi.spyOn(itemsApi, 'fetchMediaItem').mockResolvedValue({
        id: 801,
        title: 'Nosferatu',
        overview: undefined,
        poster_url: '/api/v1/artwork/801/poster',
        poster_is_placeholder: true,
        library_id: 'lib-movies',
        folder_path: 'Movies/Nosferatu',
        media_type: 'movie',
      });

      vi.spyOn(foldersApi, 'fetchLibraryFolders').mockResolvedValue({
        library_id: 'lib-movies',
        library_name: 'Movies',
        current_path: 'Movies/Nosferatu',
        breadcrumbs: [{ name: 'Movies', path: '' }],
        directories: [],
        items: [
          {
            id: 801,
            title: 'Nosferatu',
            media_type: 'movie',
            poster_url: '/api/v1/artwork/801/poster',
            poster_is_placeholder: true,
          },
        ],
        images: [],
      });

      render(<App />);

      await waitFor(() => {
        expect(screen.getByText('Alice')).toBeInTheDocument();
      });
      fireEvent.click(screen.getByText('Alice'));
      await waitFor(() => {
        expect(screen.getByText(/Enter PIN for Alice/i)).toBeInTheDocument();
      });
      fireEvent.keyDown(window, { key: '1', keyCode: 49 });
      fireEvent.keyDown(window, { key: '2', keyCode: 50 });
      fireEvent.keyDown(window, { key: '3', keyCode: 51 });
      fireEvent.keyDown(window, { key: '4', keyCode: 52 });

      await waitFor(() => {
        expect(screen.getByText('Nosferatu')).toBeInTheDocument();
      });

      expect(fetchLayoutSpy).toHaveBeenCalledTimes(1);
      expect(screen.getByAltText('Nosferatu')).toHaveAttribute(
        'src',
        'http://192.168.1.100:8492/api/v1/artwork/801/poster'
      );

      // Emit library:updated SSE event -> BrowseScreen re-fetches layout and swaps ?v=9 poster in place
      expect(sseCallback).toBeTypeOf('function');
      act(() => {
        sseCallback!('library:updated', { library_id: 'lib-movies' });
      });

      await waitFor(() => {
        expect(fetchLayoutSpy).toHaveBeenCalledTimes(2);
        expect(screen.getByAltText('Nosferatu')).toHaveAttribute(
          'src',
          'http://192.168.1.100:8492/api/v1/artwork/801/poster?v=9'
        );
      });

      // Open ItemDetailModal -> Browse Folder (creates suspendedItemDetail) -> open Nosferatu inside folder -> Fetch Info (force: true) -> onItemUpdated syncs both activeItem & suspendedItemDetail + refreshes BrowseScreen & FolderBrowserModal
      const countItemAutoEnrichCalls = () =>
        clientFetchSpy.mock.calls.filter(([p]) => p === '/api/v1/items/801/auto-enrich').length;

      fireEvent.click(screen.getByText('Nosferatu'));
      await waitFor(() => {
        expect(countItemAutoEnrichCalls()).toBe(1);
        expect(screen.queryByTestId('detail-enriching-status')).not.toBeInTheDocument();
        expect(document.getElementById('detail-fetch-info-btn')).toBeInTheDocument();
      });

      fireEvent.click(screen.getByRole('button', { name: /Browse Folder/i }));
      await waitFor(() => {
        expect(document.getElementById('folder-item-801')).toBeInTheDocument();
      });
      expect(foldersApi.fetchLibraryFolders).toHaveBeenCalledTimes(1);

      fireEvent.click(document.getElementById('folder-item-801')!);
      await waitFor(() => {
        expect(countItemAutoEnrichCalls()).toBe(2);
        expect(screen.queryByTestId('detail-enriching-status')).not.toBeInTheDocument();
        expect(document.getElementById('detail-fetch-info-btn')).toBeInTheDocument();
      });

      fireEvent.click(document.getElementById('detail-fetch-info-btn')!);
      await waitFor(() => {
        expect(screen.getByText('A gothic tale of obsession.')).toBeInTheDocument();
      });
      expect(fetchLayoutSpy).toHaveBeenCalledTimes(3);
      expect(foldersApi.fetchLibraryFolders).toHaveBeenCalledTimes(2);

      // Close inner ItemDetailModal -> close FolderBrowserModal -> suspendedItemDetail restores WITH the enriched overview!
      fireEvent.click(document.getElementById('detail-close-btn')!);
      await waitFor(() => {
        expect(document.getElementById('detail-close-btn')).not.toBeInTheDocument();
      });
      await waitFor(() => {
        const closeOrBackBtn = document.getElementById('folder-browser-close-btn');
        if (closeOrBackBtn) fireEvent.click(closeOrBackBtn);
        expect(document.getElementById('folder-browser-close-btn')).not.toBeInTheDocument();
      });
      await waitFor(() => {
        expect(screen.getByText('A gothic tale of obsession.')).toBeInTheDocument();
      });

      // Close restored ItemDetailModal, navigate to Settings -> Change Server -> resets session cache so ID 801 can be queued on a new server
      fireEvent.click(document.getElementById('detail-close-btn')!);
      await waitFor(() => {
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      });

      fireEvent.click(screen.getByText('Settings'));
      await waitFor(() => {
        expect(document.getElementById('settings-cat-account')).toBeInTheDocument();
      });
      fireEvent.click(document.getElementById('settings-cat-account')!);
      await waitFor(() => {
        expect(document.getElementById('settings-change-server-btn')).toBeInTheDocument();
      });
      fireEvent.click(document.getElementById('settings-change-server-btn')!);

      await waitFor(() => {
        expect(screen.getByText(/Connect to Kadr/i)).toBeInTheDocument();
      });

      // After switching server, session cache was cleared so ID 801 is eligible to be queued again
      clientFetchSpy.mockClear();
      const freshClient = new ApiClient('http://192.168.1.200:8492');
      await enqueueAutoEnrichBatch(freshClient, [801]);
      expect(clientFetchSpy).toHaveBeenCalledWith(
        '/api/v1/items/auto-enrich-batch',
        expect.objectContaining({
          method: 'POST',
          body: JSON.stringify({ item_ids: [801] }),
        })
      );
    });
  });
});
