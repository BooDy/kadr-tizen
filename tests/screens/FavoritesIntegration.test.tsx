import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { FocusProvider } from '../../src/navigation/FocusContext';
import App from '../../src/App';
import { BrowseScreen } from '../../src/screens/BrowseScreen';
import { ItemDetailModal } from '../../src/screens/ItemDetailModal';
import { TVCard } from '../../src/components/tv/TVCard';
import { HeroSpotlightWidget } from '../../src/components/widgets/HeroSpotlightWidget';
import { ApiClient } from '../../src/api/client';
import * as authApi from '../../src/api/auth';
import * as discoveryApi from '../../src/api/discovery';
import * as eventsApi from '../../src/api/events';
import * as favoritesApi from '../../src/api/favorites';
import * as itemsApi from '../../src/api/items';
import * as librariesApi from '../../src/api/libraries';
import * as playlistsApi from '../../src/api/playlists';
import * as screensApi from '../../src/api/screens';

describe('Favorites TV client integration', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
  });

  it('renders heart badges on TVCard and HeroSpotlightWidget only when favorited', () => {
    const { rerender } = render(
      <FocusProvider>
        <TVCard id="c1" groupId="g" title="Dune" isFavorite={true} />
        <TVCard id="c2" groupId="g" title="Arrival" isFavorite={false} />
        <HeroSpotlightWidget
          serverUrl="http://127.0.0.1:8492"
          onPlay={vi.fn()}
          onDetails={vi.fn()}
          widget={{
            id: 'hero-1',
            type: 'hero_banner',
            data: { id: 1, title: 'Dune', media_type: 'movie', is_favorite: true },
          }}
        />
      </FocusProvider>
    );

    expect(screen.getAllByTestId('card-favorite-badge')).toHaveLength(1);
    expect(screen.getByTestId('hero-favorite-badge')).toBeInTheDocument();

    rerender(
      <FocusProvider>
        <HeroSpotlightWidget
          serverUrl="http://127.0.0.1:8492"
          onPlay={vi.fn()}
          onDetails={vi.fn()}
          widget={{
            id: 'hero-1',
            type: 'hero_banner',
            data: { id: 1, title: 'Dune', media_type: 'movie', is_favorite: false },
          }}
        />
      </FocusProvider>
    );
    expect(screen.queryByTestId('hero-favorite-badge')).not.toBeInTheDocument();
  });

  it('toggles Favorite optimistically in ItemDetailModal, rolls back on error, and triggers onLockedLibrary on 403', async () => {
    const client = new ApiClient('http://127.0.0.1:8492');
    const toggleSpy = vi
      .spyOn(favoritesApi, 'toggleFavorite')
      .mockResolvedValueOnce({ item_id: 42, is_favorite: true })
      .mockRejectedValueOnce(Object.assign(new Error('HTTP 403: LIBRARY_LOCKED'), { status: 403 }));

    const onFavoriteChange = vi.fn();
    const onLockedLibrary = vi.fn();

    render(
      <FocusProvider>
        <ItemDetailModal
          isOpen={true}
          client={client}
          serverUrl="http://127.0.0.1:8492"
          item={{
            id: 42,
            title: 'Blade Runner',
            media_type: 'movie',
            library_id: 'lib-priv',
            is_favorite: false,
          }}
          onPlay={vi.fn()}
          onClose={vi.fn()}
          onFavoriteChange={onFavoriteChange}
          onLockedLibrary={onLockedLibrary}
        />
      </FocusProvider>
    );

    const favBtn = document.getElementById('detail-favorite-btn')!;
    expect(favBtn).toHaveTextContent('Favorite');

    // 1. Add favorite -> optimistic switch to Favorited
    fireEvent.click(favBtn);
    expect(favBtn).toHaveTextContent('Favorited');
    expect(onFavoriteChange).toHaveBeenLastCalledWith(42, true);
    await waitFor(() => expect(toggleSpy).toHaveBeenCalledWith(client, 42, true));

    // 2. Remove favorite fails with 403 LIBRARY_LOCKED -> rolls back to Favorited and invokes onLockedLibrary
    fireEvent.click(favBtn);
    expect(favBtn).toHaveTextContent('Favorite');
    await waitFor(() => {
      expect(favBtn).toHaveTextContent('Favorited');
      expect(onLockedLibrary).toHaveBeenCalledWith('lib-priv');
    });
  });

  it('navigates to FavoritesView via BrowseScreen sidebar tab', async () => {
    const client = new ApiClient('http://127.0.0.1:8492');
    vi.spyOn(screensApi, 'fetchScreens').mockResolvedValue([{ id: 'home', title: 'Home' }]);
    vi.spyOn(screensApi, 'fetchScreenLayout').mockResolvedValue({
      id: 'home',
      title: 'Home',
      widgets: [],
    });
    vi.spyOn(librariesApi, 'fetchLibraries').mockResolvedValue([]);
    vi.spyOn(favoritesApi, 'fetchFavorites').mockResolvedValue({
      items: [
        {
          favorited_at: 1700000000,
          duration_seconds: 5400,
          card: { id: 77, title: 'Interstellar', media_type: 'movie', is_favorite: true },
        },
      ],
      total_count: 1,
      locked_item_count: 0,
    });

    render(
      <FocusProvider>
        <BrowseScreen
          client={client}
          serverUrl="http://127.0.0.1:8492"
          onSelectItem={vi.fn()}
          onPlayItem={vi.fn()}
          onSwitchProfile={vi.fn()}
        />
      </FocusProvider>
    );

    const favTab = await screen.findByText('Favorites');
    fireEvent.click(favTab);

    await waitFor(() => {
      expect(screen.getByTestId('favorites-view')).toBeInTheDocument();
      expect(screen.getByText('Interstellar')).toBeInTheDocument();
    });
  });

  it('syncs favorite:updated SSE events for the active user only and patches open ItemDetailModal', async () => {
    localStorage.setItem('kadr_server_url', 'http://192.168.1.100:8492');
    localStorage.setItem('kadr_server_name', 'Living Room');

    vi.spyOn(discoveryApi, 'discoverLocalServers').mockResolvedValue([]);
    vi.spyOn(authApi, 'listProfiles').mockResolvedValue([
      { id: 'user-alice', username: 'Alice', role: 'admin' },
    ]);
    vi.spyOn(authApi, 'authenticatePin').mockResolvedValue({
      success: true,
      data: {
        token: 'tok-alice',
        user_id: 'user-alice',
        username: 'Alice',
        role: 'admin',
      },
    });
    vi.spyOn(screensApi, 'fetchScreens').mockResolvedValue([{ id: 'home', title: 'Home' }]);
    const fetchLayoutSpy = vi.spyOn(screensApi, 'fetchScreenLayout').mockResolvedValue({
      id: 'home',
      title: 'Home',
      widgets: [
        {
          id: 'carousel-1',
          type: 'carousel',
          title: 'Movies',
          items: [{ id: 88, title: 'Heat', media_type: 'movie', is_favorite: false }],
        },
      ],
    });
    vi.spyOn(librariesApi, 'fetchLibraries').mockResolvedValue([]);
    vi.spyOn(playlistsApi, 'fetchPlaylists').mockResolvedValue([]);
    vi.spyOn(itemsApi, 'fetchMediaItem').mockResolvedValue({
      id: 88,
      title: 'Heat',
      media_type: 'movie',
      is_favorite: false,
    });

    let sseCallback: ((type: string, payload: unknown) => void) | null = null;
    vi.spyOn(eventsApi, 'subscribeEvents').mockImplementation((_url, _token, onEvent) => {
      sseCallback = onEvent;
      return vi.fn();
    });

    render(<App />);

    await waitFor(() => expect(screen.getByText('Alice')).toBeInTheDocument());
    fireEvent.click(screen.getByText('Alice'));
    await waitFor(() => expect(screen.getByText(/Enter PIN for Alice/i)).toBeInTheDocument());
    fireEvent.keyDown(window, { key: '1', keyCode: 49 });
    fireEvent.keyDown(window, { key: '2', keyCode: 50 });
    fireEvent.keyDown(window, { key: '3', keyCode: 51 });
    fireEvent.keyDown(window, { key: '4', keyCode: 52 });

    await waitFor(() => expect(screen.getByText('Heat')).toBeInTheDocument());
    expect(fetchLayoutSpy).toHaveBeenCalledTimes(1);

    // Open Heat detail modal
    fireEvent.click(screen.getByText('Heat'));
    await waitFor(() => expect(document.getElementById('detail-favorite-btn')).toHaveTextContent('Favorite'));

    // Another user's favorite:updated event is ignored
    act(() => {
      sseCallback?.('favorite:updated', {
        user_id: 'user-bob',
        item_id: 88,
        is_favorite: true,
        timestamp: 1700000001,
      });
    });
    expect(document.getElementById('detail-favorite-btn')).toHaveTextContent('Favorite');
    expect(fetchLayoutSpy).toHaveBeenCalledTimes(1);

    // Active user's favorite:updated event patches open detail modal AND refreshes home shelves
    act(() => {
      sseCallback?.('favorite:updated', {
        user_id: 'user-alice',
        item_id: 88,
        is_favorite: true,
        timestamp: 1700000002,
      });
    });
    await waitFor(() => {
      expect(document.getElementById('detail-favorite-btn')).toHaveTextContent('Favorited');
      expect(fetchLayoutSpy).toHaveBeenCalledTimes(2);
    });
  });
});
