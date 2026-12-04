import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { FocusProvider, useFocusContext } from '../src/navigation/FocusContext';
import { BrowseScreen } from '../src/screens/BrowseScreen';
import { FolderBrowserModal } from '../src/screens/FolderBrowserModal';
import { SearchView } from '../src/screens/SearchView';
import { ItemDetailModal } from '../src/screens/ItemDetailModal';
import { ApiClient } from '../src/api/client';
import * as foldersApi from '../src/api/folders';
import * as librariesApi from '../src/api/libraries';
import * as screensApi from '../src/api/screens';
import * as searchApi from '../src/api/search';
import { MediaItemDetail, normalizeMediaItemDetail } from '../src/api/items';
import { ScreenLayout } from '../src/types/ast';
import { SearchResponse } from '../src/types/kadr';
import { TVKeys } from '../src/navigation/keys';

/**
 * Metadata/poster lookups are a server-side concern. The TV client only renders what the
 * server already has and must never trigger a lookup itself (it costs requests, re-renders and
 * remote responsiveness).
 */

function FocusProbe() {
  const { focusedId } = useFocusContext();
  return <div data-testid="probe-focused-id">{focusedId ?? ''}</div>;
}

const isLookupCall = ([path]: unknown[]) => String(path).includes('auto-enrich');

describe('ItemDetailModal metadata display', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('does not render card.subtitle as synopsis, and never triggers a metadata lookup', async () => {
    const client = new ApiClient('http://localhost:8492');
    const fetchSpy = vi.spyOn(client, 'fetch').mockResolvedValue(undefined);

    const movieMissingOverview: MediaItemDetail = {
      id: 42,
      title: 'Inception',
      overview: undefined,
      media_type: 'movie',
      poster_url: '/api/v1/artwork/42/poster',
      poster_is_placeholder: true,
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
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50));
    });
    expect(fetchSpy.mock.calls.filter(isLookupCall)).toHaveLength(0);
    expect(document.getElementById('detail-fetch-info-btn')).not.toBeInTheDocument();
    expect(screen.queryByText(/Fetching description/i)).not.toBeInTheDocument();
  });

  it('normalizes poster_is_placeholder, defaulting omitted values to false', () => {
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
  });
});

describe('Browse surfaces: no client-side lookups, flicker-free refresh', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
    searchApi.resetSavedSearchState();
  });

  it('BrowseScreen, FolderBrowserModal and SearchView never request metadata lookups for poster-less items', async () => {
    const client = new ApiClient('http://localhost:8492');
    const fetchSpy = vi.spyOn(client, 'fetch').mockResolvedValue(undefined);
    vi.spyOn(screensApi, 'fetchScreens').mockResolvedValue([{ id: 'home', title: 'Home' }]);
    vi.spyOn(librariesApi, 'fetchLibraries').mockResolvedValue([]);
    vi.spyOn(screensApi, 'fetchScreenLayout').mockResolvedValue({
      id: 'home',
      title: 'Home',
      widgets: [
        {
          id: 'carousel-1',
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
          ],
        },
      ],
    });

    const browse = render(
      <FocusProvider>
        <BrowseScreen
          client={client}
          serverUrl="http://localhost:8492"
          onSelectItem={vi.fn()}
          onPlayItem={vi.fn()}
          onSwitchProfile={vi.fn()}
        />
      </FocusProvider>
    );
    await waitFor(() => expect(screen.getByText('Placeholder Movie')).toBeInTheDocument());
    browse.unmount();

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
      ],
      images: [],
    });
    const folder = render(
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
    await waitFor(() => expect(screen.getByText('Severance')).toBeInTheDocument());
    folder.unmount();

    searchApi.setSavedSearchState({ query: 'blade', filter: 'all' });
    vi.spyOn(searchApi, 'fetchSearchResults').mockResolvedValue({
      query: 'blade',
      total: 1,
      items: [
        {
          id: 701,
          library_id: 'lib-movies',
          library_name: 'Movies',
          item_type: 'movie',
          title: 'Blade Runner',
          overview: null,
          poster_url: '/api/v1/artwork/701/poster',
          poster_is_placeholder: true,
          duration_seconds: 7000,
        },
      ],
    });
    render(
      <FocusProvider>
        <SearchView client={client} serverUrl="http://localhost:8492" onSelectItem={vi.fn()} onPlayItem={vi.fn()} />
      </FocusProvider>
    );
    await waitFor(() => expect(screen.getByText('Blade Runner')).toBeInTheDocument());
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50));
    });

    expect(fetchSpy.mock.calls.filter(isLookupCall)).toHaveLength(0);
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
});
