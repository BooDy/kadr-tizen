import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { FocusProvider } from '../../src/navigation/FocusContext';
import { SubtitleModal } from '../../src/components/player/SubtitleModal';
import { ApiClient } from '../../src/api/client';
import {
  attachSubtitleFile,
  browseItemSubtitleFiles,
} from '../../src/api/subtitles';
import type { SubtitleTrack } from '../../src/types/kadr';

describe('Manual Subtitle File Picker (subtitles API & SubtitleModal Browse Files)', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('browseItemSubtitleFiles and attachSubtitleFile call the expected server endpoints', async () => {
    const client = new ApiClient('http://127.0.0.1:8492');
    const fetchSpy = vi
      .spyOn(client, 'fetch')
      .mockResolvedValueOnce({
        current_path: 'Movies/Dune',
        parent_path: 'Movies',
        can_go_up: true,
        directories: [{ name: 'Subs', path: 'Movies/Dune/Subs' }],
        files: [
          { name: 'Dune.ar.srt', path: 'Movies/Dune/Dune.ar.srt', format: 'srt', size_bytes: 1200 },
        ],
      })
      .mockResolvedValueOnce({
        current_path: 'Movies/Dune/Subs',
        parent_path: 'Movies/Dune',
        can_go_up: true,
        directories: [],
        files: [],
      })
      .mockResolvedValueOnce({
        id: 99,
        media_item_id: 42,
        source: 'sidecar',
        language: 'ara',
        title: 'Dune.ar.srt',
        format: 'srt',
        is_default: false,
        is_forced: false,
        stream_url: '/api/v1/subtitles/99/stream.vtt',
      });

    const first = await browseItemSubtitleFiles(client, 42);
    expect(fetchSpy).toHaveBeenNthCalledWith(1, '/api/v1/items/42/subtitles/browse');
    expect(first.current_path).toBe('Movies/Dune');
    expect(first.files).toHaveLength(1);

    await browseItemSubtitleFiles(client, 42, 'Movies/Dune/Subs');
    expect(fetchSpy).toHaveBeenNthCalledWith(
      2,
      '/api/v1/items/42/subtitles/browse?path=Movies%2FDune%2FSubs'
    );

    const attached = await attachSubtitleFile(client, 42, 'Movies/Dune/Dune.ar.srt');
    expect(fetchSpy).toHaveBeenNthCalledWith(
      3,
      '/api/v1/items/42/subtitles/attach',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ path: 'Movies/Dune/Dune.ar.srt' }),
      })
    );
    expect(attached.id).toBe(99);
  });

  it('browses into subfolders, navigates up, and attaches a selected subtitle file in SubtitleModal', async () => {
    const client = new ApiClient('http://127.0.0.1:8492');
    const attachedTrack: SubtitleTrack = {
      id: 77,
      media_item_id: 101,
      source: 'sidecar',
      language: 'ara',
      title: 'Arabic.ar.srt',
      format: 'srt',
      is_default: false,
      is_forced: false,
      stream_url: '/api/v1/subtitles/77/stream.vtt',
    };

    const fetchSpy = vi.spyOn(client, 'fetch').mockImplementation(async (path: string) => {
      if (path === '/api/v1/items/101/subtitles/browse') {
        return {
          current_path: 'Movies/Dune',
          parent_path: 'Movies',
          can_go_up: true,
          directories: [{ name: 'Subs', path: 'Movies/Dune/Subs' }],
          files: [],
        };
      }
      if (path === '/api/v1/items/101/subtitles/browse?path=Movies%2FDune%2FSubs') {
        return {
          current_path: 'Movies/Dune/Subs',
          parent_path: 'Movies/Dune',
          can_go_up: true,
          directories: [],
          files: [
            {
              name: 'Arabic.ar.srt',
              path: 'Movies/Dune/Subs/Arabic.ar.srt',
              format: 'srt',
              size_bytes: 2048,
            },
          ],
        };
      }
      if (path === '/api/v1/items/101/subtitles/browse?path=Movies%2FDune') {
        return {
          current_path: 'Movies/Dune',
          parent_path: 'Movies',
          can_go_up: true,
          directories: [{ name: 'Subs', path: 'Movies/Dune/Subs' }],
          files: [],
        };
      }
      if (path === '/api/v1/items/101/subtitles/attach') {
        return attachedTrack;
      }
      return undefined;
    });

    const onSelectSubtitle = vi.fn();
    const onSubtitleDownloaded = vi.fn();

    render(
      <FocusProvider>
        <SubtitleModal
          isOpen={true}
          itemId={101}
          apiClient={client}
          subtitles={[]}
          selectedSubtitleId={null}
          onSelectSubtitle={onSelectSubtitle}
          onSubtitleDownloaded={onSubtitleDownloaded}
          onClose={vi.fn()}
        />
      </FocusProvider>
    );

    // Switch to Browse Files tab
    fireEvent.click(document.getElementById('sub-tab-browse')!);

    await waitFor(() => {
      expect(screen.getByTestId('subtitle-browse-path')).toHaveTextContent('/Movies/Dune');
      expect(document.getElementById('sub-browse-dir-0')).toHaveTextContent('Subs');
    });

    // Drill into Subs folder
    fireEvent.click(document.getElementById('sub-browse-dir-0')!);
    await waitFor(() => {
      expect(screen.getByTestId('subtitle-browse-path')).toHaveTextContent('/Movies/Dune/Subs');
      expect(document.getElementById('sub-browse-file-0')).toHaveTextContent('Arabic.ar.srt');
    });

    // Go back up via .. (Parent Folder), then back into Subs
    fireEvent.click(document.getElementById('sub-browse-up')!);
    await waitFor(() => {
      expect(screen.getByTestId('subtitle-browse-path')).toHaveTextContent('/Movies/Dune');
    });
    fireEvent.click(document.getElementById('sub-browse-dir-0')!);
    await waitFor(() => {
      expect(document.getElementById('sub-browse-file-0')).toBeInTheDocument();
    });

    // Select Arabic.ar.srt -> attaches, notifies callbacks, and switches back to Tracks tab
    fireEvent.click(document.getElementById('sub-browse-file-0')!);
    await waitFor(() => {
      expect(onSubtitleDownloaded).toHaveBeenCalledWith(attachedTrack);
      expect(onSelectSubtitle).toHaveBeenCalledWith(77);
    });
    expect(fetchSpy).toHaveBeenCalledWith(
      '/api/v1/items/101/subtitles/attach',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ path: 'Movies/Dune/Subs/Arabic.ar.srt' }),
      })
    );
  });

  it('shows empty state and retryable error state when browsing fails', async () => {
    const client = new ApiClient('http://127.0.0.1:8492');
    vi.spyOn(client, 'fetch')
      .mockRejectedValueOnce(new Error('Folder unreadable'))
      .mockResolvedValueOnce({
        current_path: '',
        parent_path: null,
        can_go_up: false,
        directories: [],
        files: [],
      });

    render(
      <FocusProvider>
        <SubtitleModal
          isOpen={true}
          itemId={102}
          apiClient={client}
          subtitles={[]}
          selectedSubtitleId={null}
          onSelectSubtitle={vi.fn()}
          onClose={vi.fn()}
        />
      </FocusProvider>
    );

    fireEvent.click(document.getElementById('sub-tab-browse')!);

    await waitFor(() => {
      expect(screen.getByTestId('subtitle-browse-error')).toHaveTextContent('Folder unreadable');
    });

    fireEvent.click(document.getElementById('sub-browse-retry')!);
    await waitFor(() => {
      expect(screen.getByTestId('subtitle-browse-empty')).toBeInTheDocument();
    });
  });
});
