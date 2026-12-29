import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { FocusProvider } from '../../src/navigation/FocusContext';
import { ProfileSelectScreen } from '../../src/screens/ProfileSelectScreen';
import { ServerConnectScreen } from '../../src/screens/ServerConnectScreen';
import { WidgetRenderer } from '../../src/components/widgets/WidgetRenderer';
import { CatalogGridWidget } from '../../src/components/widgets/CatalogGridWidget';
import { SubtitleModal } from '../../src/components/player/SubtitleModal';
import { SettingsView } from '../../src/screens/SettingsView';
import { ApiClient } from '../../src/api/client';
import * as discoveryApi from '../../src/api/discovery';

describe('Server v0.8.0 Parity Features', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
  });

  it('ProfileSelectScreen signs in 1-click for has_pin: false profiles without opening PinPadModal', async () => {
    const onLogin = vi.fn().mockResolvedValue({ success: true });
    render(
      <FocusProvider>
        <ProfileSelectScreen
          serverName="Living Room"
          profiles={[
            { id: 'u1', username: 'Kids', role: 'user', has_pin: false, avatar_color: '#10B981' },
            { id: 'u2', username: 'Admin', role: 'admin', has_pin: true },
          ]}
          onLogin={onLogin}
        />
      </FocusProvider>
    );

    fireEvent.click(document.getElementById('profile-u1')!);

    await waitFor(() => {
      expect(onLogin).toHaveBeenCalledWith('u1', '');
    });
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('ServerConnectScreen shows setup-required banner when discovered server has setup_completed: false', async () => {
    const onServerSelected = vi.fn();
    const discoverSpy = vi.spyOn(discoveryApi, 'discoverLocalServers').mockResolvedValue([
      {
        url: 'http://192.168.1.50:8492',
        name: 'Fresh Kadr',
        server_id: 'srv-fresh',
        setup_completed: false,
      },
    ]);

    render(
      <FocusProvider>
        <ServerConnectScreen onServerSelected={onServerSelected} />
      </FocusProvider>
    );

    await waitFor(() => {
      expect(screen.getByTestId('setup-required-banner')).toBeInTheDocument();
    });
    expect(onServerSelected).not.toHaveBeenCalled();
    expect(screen.getByTestId('setup-required-banner')).toHaveTextContent('http://192.168.1.50:8492');
    discoverSpy.mockRestore();
  });

  it('WidgetRenderer renders dense_list widgets and invokes onSelectItem', () => {
    const onSelectItem = vi.fn();
    render(
      <FocusProvider>
        <WidgetRenderer
          serverUrl="http://localhost:8492"
          onSelectItem={onSelectItem}
          onPlayItem={vi.fn()}
          layout={{
            id: 'home',
            title: 'Home',
            widgets: [
              {
                type: 'dense_list',
                id: 'recent-dense',
                title: 'Compact Watchlist',
                total_count: 2,
                items: [
                  {
                    id: 501,
                    title: 'Arrival',
                    media_type: 'movie',
                    release_year: 2016,
                    duration_seconds: 6960,
                    rating: 7.9,
                    is_favorite: true,
                    badge: '4K',
                  },
                ],
              },
            ],
          }}
        />
      </FocusProvider>
    );

    expect(screen.getByTestId('dense-list-widget-recent-dense')).toBeInTheDocument();
    expect(screen.getByText('Arrival')).toBeInTheDocument();
    expect(screen.getByText('1h 56m')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('dense-row-501'));
    expect(onSelectItem).toHaveBeenCalledWith(501);
  });

  it('CatalogGridWidget cycles Filter and Sort controls cleanly', () => {
    render(
      <FocusProvider>
        <CatalogGridWidget
          serverUrl="http://localhost:8492"
          onSelectItem={vi.fn()}
          widget={{
            type: 'grid',
            id: 'movies-grid',
            title: 'All Movies',
            columns: 6,
            total_count: 3,
            items: [
              { id: 1, title: 'Zebra', media_type: 'movie', is_favorite: false, rating: 6.5 },
              { id: 2, title: 'Alpha', media_type: 'movie', is_favorite: true, rating: 8.8 },
              { id: 3, title: 'Middle', media_type: 'movie', is_favorite: false, playback_progress: 0.4 },
            ],
          }}
        />
      </FocusProvider>
    );

    const sortBtn = document.getElementById('grid-sort-movies-grid')!;
    const filterBtn = document.getElementById('grid-filter-movies-grid')!;

    // Sort: Default -> Name (A–Z)
    fireEvent.click(sortBtn);
    expect(sortBtn).toHaveTextContent('Sort: Name (A–Z)');
    const cards = Array.from(document.querySelectorAll('[id^="grid-movies-grid-"]')).map((el) => el.id);
    expect(cards).toEqual(['grid-movies-grid-2', 'grid-movies-grid-3', 'grid-movies-grid-1']);

    // Filter: All -> Favorites
    fireEvent.click(filterBtn);
    expect(filterBtn).toHaveTextContent('Filter: Favorites');
    const favCards = Array.from(document.querySelectorAll('[id^="grid-movies-grid-"]')).map((el) => el.id);
    expect(favCards).toEqual(['grid-movies-grid-2']);
  });

  it('SubtitleModal renders provider/SDH badges, warnings, and deletes downloaded subtitle tracks', async () => {
    const client = new ApiClient('http://localhost:8492');
    client.setToken('tok-1');
    const fetchSpy = vi.spyOn(client, 'fetch').mockImplementation(async (path: string, init?: RequestInit) => {
      if (path.includes('/search')) {
        return {
          configured: true,
          warnings: ['SubDL rate limited'],
          matches: [
            {
              file_id: 'subdl-99',
              provider: 'subdl',
              title: 'Dune.2021.1080p.SDH',
              language: 'eng',
              format: 'srt',
              hearing_impaired: true,
              download_count: 420,
            },
          ],
        } as any;
      }
      if (path === '/api/v1/subtitles/77' && init?.method === 'DELETE') {
        return undefined as any;
      }
      return {} as any;
    });
    const onSubtitleDeleted = vi.fn();

    render(
      <FocusProvider>
        <SubtitleModal
          isOpen={true}
          itemId={10}
          apiClient={client}
          subtitles={[
            {
              id: 77,
              language: 'eng',
              title: 'Downloaded English',
              format: 'srt',
              source: 'downloaded',
              stream_url: '/api/v1/subtitles/77/stream.vtt',
            } as any,
          ]}
          selectedSubtitleId={77}
          onSelectSubtitle={vi.fn()}
          onSubtitleDeleted={onSubtitleDeleted}
          onClose={vi.fn()}
        />
      </FocusProvider>
    );

    // Delete downloaded track
    fireEvent.click(screen.getByTestId('subtitle-delete-77'));
    await waitFor(() => {
      expect(onSubtitleDeleted).toHaveBeenCalledWith(77);
    });

    // Switch to Search Online tab and verify provider + SDH badges and warnings
    fireEvent.click(document.getElementById('sub-tab-search')!);
    await waitFor(() => {
      expect(screen.getByTestId('subtitle-provider-subdl-99')).toHaveTextContent('SubDL');
      expect(screen.getByTestId('subtitle-sdh-subdl-99')).toHaveTextContent('SDH');
      expect(screen.getByTestId('subtitle-search-warnings')).toHaveTextContent('SubDL rate limited');
    });
    fetchSpy.mockRestore();
  });

  it('SettingsView updates profile avatar color via PATCH /api/v1/users/me', async () => {
    const client = new ApiClient('http://localhost:8492');
    client.setToken('tok-old');
    const fetchSpy = vi.spyOn(client, 'fetch').mockResolvedValue({
      profile: { id: 'u1', username: 'Boody', role: 'admin', has_pin: true, avatar_color: '#10B981' },
      token: 'tok-rotated',
      user: { id: 'u1', username: 'Boody', role: 'admin' },
    });

    render(
      <FocusProvider>
        <SettingsView
          client={client}
          serverUrl="http://localhost:8492"
          username="Boody"
          userRole="admin"
        />
      </FocusProvider>
    );

    fireEvent.click(document.getElementById('settings-cat-account')!);
    fireEvent.click(document.getElementById('settings-avatar-color-emerald')!);

    await waitFor(() => {
      expect(fetchSpy).toHaveBeenCalledWith(
        '/api/v1/users/me',
        expect.objectContaining({
          method: 'PATCH',
          body: JSON.stringify({ avatar_color: '#10B981' }),
        })
      );
      expect(screen.getByTestId('settings-profile-save-status')).toHaveTextContent('Emerald');
    });
    fetchSpy.mockRestore();
  });
});
