import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { FocusProvider, useFocusContext } from '../src/navigation/FocusContext';
import { ItemDetailModal } from '../src/screens/ItemDetailModal';
import { ApiClient } from '../src/api/client';
import {
  MediaItemDetail,
  normalizeMediaItemDetail,
  autoEnrichMediaItem,
  collectCardsNeedingEnrich,
  enqueueAutoEnrichBatch,
  resetAutoEnrichSessionCache,
} from '../src/api/items';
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
});
