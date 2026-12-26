import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { FocusProvider } from '../../src/navigation/FocusContext';
import { FolderBrowserModal } from '../../src/screens/FolderBrowserModal';
import { ItemDetailModal } from '../../src/screens/ItemDetailModal';
import { ApiClient } from '../../src/api/client';
import * as foldersApi from '../../src/api/folders';
import type { LibraryFolderResponse } from '../../src/types/kadr';

vi.mock('../../src/api/folders');

describe('FolderBrowserModal sorting & folder queue', () => {
  let client: ApiClient;

  const unsortedEpisodesFolder: LibraryFolderResponse = {
    library_id: 'lib-shows',
    library_name: 'TV Shows',
    current_path: 'MyShow/Season 1',
    parent_path: 'MyShow',
    breadcrumbs: [
      { name: 'TV Shows', path: '' },
      { name: 'MyShow', path: 'MyShow' },
      { name: 'Season 1', path: 'MyShow/Season 1' },
    ],
    directories: [],
    items: [
      {
        id: 30,
        title: 'Episode 10',
        media_type: 'episode',
        release_year: 2023,
        added_at: 1000,
      },
      {
        id: 10,
        title: 'Episode 2',
        media_type: 'episode',
        release_year: 2024,
        added_at: 3000,
      },
      {
        id: 20,
        title: 'Episode 1',
        media_type: 'episode',
        release_year: 2022,
        added_at: 2000,
      },
    ],
    images: [],
  };

  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    client = new ApiClient('http://localhost:8492');
    vi.mocked(foldersApi.fetchLibraryFolders).mockResolvedValue(unsortedEpisodesFolder);
  });

  function getRenderedCardIds(): string[] {
    return Array.from(document.querySelectorAll('[id^="folder-item-"]')).map((el) => el.id);
  }

  it('sorts folder items by natural name ascending by default and cycles sort modes', async () => {
    render(
      <FocusProvider>
        <FolderBrowserModal
          client={client}
          serverUrl="http://localhost:8492"
          libraryId="lib-shows"
          initialPath="MyShow/Season 1"
          onClose={vi.fn()}
          onSelectItem={vi.fn()}
          onSelectImage={vi.fn()}
          onStartSlideshow={vi.fn()}
          onPlayQueue={vi.fn()}
        />
      </FocusProvider>
    );

    await waitFor(() => {
      expect(screen.getByText('Episode 1')).toBeInTheDocument();
    });

    // Default: Name (A–Z) natural order -> Episode 1 (20), Episode 2 (10), Episode 10 (30)
    const sortBtn = document.getElementById('folder-sort-btn')!;
    expect(sortBtn).toHaveTextContent('Sort: Name (A–Z)');
    expect(getRenderedCardIds()).toEqual(['folder-item-20', 'folder-item-10', 'folder-item-30']);

    // Click -> Name (Z–A)
    fireEvent.click(sortBtn);
    expect(sortBtn).toHaveTextContent('Sort: Name (Z–A)');
    expect(getRenderedCardIds()).toEqual(['folder-item-30', 'folder-item-10', 'folder-item-20']);

    // Click -> Last Added (added_at desc: 10 [3000], 20 [2000], 30 [1000])
    fireEvent.click(sortBtn);
    expect(sortBtn).toHaveTextContent('Sort: Last Added');
    expect(getRenderedCardIds()).toEqual(['folder-item-10', 'folder-item-20', 'folder-item-30']);

    // Click -> Oldest Added (added_at asc: 30 [1000], 20 [2000], 10 [3000])
    fireEvent.click(sortBtn);
    expect(sortBtn).toHaveTextContent('Sort: Oldest Added');
    expect(getRenderedCardIds()).toEqual(['folder-item-30', 'folder-item-20', 'folder-item-10']);

    // Click -> Release Year (year desc: 10 [2024], 30 [2023], 20 [2022])
    fireEvent.click(sortBtn);
    expect(sortBtn).toHaveTextContent('Sort: Release Year');
    expect(getRenderedCardIds()).toEqual(['folder-item-10', 'folder-item-30', 'folder-item-20']);
  });

  it('passes the sorted folder queue to onSelectItem when selecting an episode', async () => {
    const onSelectItem = vi.fn();

    render(
      <FocusProvider>
        <FolderBrowserModal
          client={client}
          serverUrl="http://localhost:8492"
          libraryId="lib-shows"
          initialPath="MyShow/Season 1"
          onClose={vi.fn()}
          onSelectItem={onSelectItem}
          onSelectImage={vi.fn()}
          onStartSlideshow={vi.fn()}
        />
      </FocusProvider>
    );

    await waitFor(() => {
      expect(screen.getByText('Episode 2')).toBeInTheDocument();
    });

    fireEvent.click(document.getElementById('folder-item-10')!);

    expect(onSelectItem).toHaveBeenCalledTimes(1);
    const [selectedId, queue] = onSelectItem.mock.calls[0];
    expect(selectedId).toBe(10);
    expect(queue.map((q: { id: number | string }) => q.id)).toEqual([20, 10, 30]);
  });
});

describe('ItemDetailModal episode with sibling episodes array', () => {
  it('plays the selected episode itself instead of hijacking to the first episode as a Show', async () => {
    const onPlay = vi.fn();
    const episodeDetail = {
      id: 202,
      title: 'Episode 2: Cat in the Bag',
      media_type: 'episode',
      card: {
        id: 202,
        title: 'Episode 2: Cat in the Bag',
        media_type: 'episode',
      },
      episodes: [
        { id: 201, title: 'Pilot', season: 1, episode: 1, playback_progress: 0 },
        { id: 202, title: 'Cat in the Bag', season: 1, episode: 2, playback_progress: 0 },
        { id: 203, title: 'And the Bags in the River', season: 1, episode: 3, playback_progress: 0 },
      ],
    };

    render(
      <FocusProvider>
        <ItemDetailModal
          item={episodeDetail as any}
          isOpen={true}
          onClose={vi.fn()}
          onPlay={onPlay}
          serverUrl="http://localhost:8492"
        />
      </FocusProvider>
    );

    const playBtn = document.getElementById('detail-play-btn')!;
    expect(playBtn).toBeTruthy();
    fireEvent.click(playBtn);

    expect(onPlay).toHaveBeenCalledTimes(1);
    expect(onPlay.mock.calls[0][0]).toBe(202);
  });
});
