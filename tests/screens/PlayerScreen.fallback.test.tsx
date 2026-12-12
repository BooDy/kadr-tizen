import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, act, fireEvent } from '@testing-library/react';
import { PlayerScreen } from '../../src/screens/PlayerScreen';
import { ApiClient } from '../../src/api/client';
import { FocusProvider } from '../../src/navigation/FocusContext';
import { savePlaybackSettings } from '../../src/player/playbackSettings';
import * as itemsApi from '../../src/api/items';
import * as subtitlesApi from '../../src/api/subtitles';
import * as playbackApi from '../../src/api/playback';

interface MockDriverInstance {
  name: string;
  forceHtml5: boolean;
  init: ReturnType<typeof vi.fn>;
  play: ReturnType<typeof vi.fn>;
  pause: ReturnType<typeof vi.fn>;
  seekTo: ReturnType<typeof vi.fn>;
  destroy: ReturnType<typeof vi.fn>;
  setSubtitleTrack: ReturnType<typeof vi.fn>;
  setMediaHints: ReturnType<typeof vi.fn>;
  onTimeUpdate: ReturnType<typeof vi.fn>;
  onStateChange: ReturnType<typeof vi.fn>;
  onError: ReturnType<typeof vi.fn>;
  onSeekFailure: ReturnType<typeof vi.fn>;
  timeCallback?: (posMs: number, durMs: number) => void;
  stateCallback?: (state: any) => void;
  errorCallback?: (err: string) => void;
}

const createdDrivers: MockDriverInstance[] = [];
let nextInitImpl: ((driver: MockDriverInstance) => Promise<void>) | null = null;

vi.mock('../../src/api/subtitles', () => ({
  fetchItemSubtitles: vi.fn(),
}));

vi.mock('../../src/api/items', () => ({
  fetchMediaItem: vi.fn(),
}));

vi.mock('../../src/player/driver', () => ({
  createPlayerDriver: vi.fn((forceHtml5 = false) => {
    const inst: MockDriverInstance = {
      name: forceHtml5 ? 'HTML5 Video' : 'Tizen AVPlay',
      forceHtml5,
      init: vi.fn().mockImplementation(async () => {
        if (nextInitImpl) {
          return nextInitImpl(inst);
        }
      }),
      play: vi.fn(),
      pause: vi.fn(),
      seekTo: vi.fn(),
      destroy: vi.fn(),
      setSubtitleTrack: vi.fn(),
      setMediaHints: vi.fn(),
      onTimeUpdate: vi.fn((cb) => {
        inst.timeCallback = cb;
      }),
      onStateChange: vi.fn((cb) => {
        inst.stateCallback = cb;
      }),
      onError: vi.fn((cb) => {
        inst.errorCallback = cb;
      }),
      onSeekFailure: vi.fn(),
    };
    createdDrivers.push(inst);
    return inst;
  }),
}));

function latestDriver(): MockDriverInstance {
  return createdDrivers[createdDrivers.length - 1];
}

function getAttemptSignatures(): string[] {
  return createdDrivers.map((d) => {
    const url = String(d.init.mock.calls[0]?.[1] ?? '');
    const delivery = url.includes('/hls/master.m3u8') ? 'hls' : 'direct';
    const engine = d.forceHtml5 ? 'html5' : 'avplay';
    return `${engine}:${delivery}`;
  });
}

describe('PlayerScreen Automatic Playback Method Fallback Cascade', () => {
  const apiClient = new ApiClient('http://127.0.0.1:8492');
  let streamProbeHandler: ((url: string) => any) | null = null;

  beforeEach(() => {
    localStorage.clear();
    createdDrivers.length = 0;
    nextInitImpl = null;
    streamProbeHandler = null;
    savePlaybackSettings({ hlsMaxHeight: 1080, preferredPlayerEngine: 'auto' });

    vi.mocked(itemsApi.fetchMediaItem).mockResolvedValue({
      id: 501,
      title: 'Fallback Test Movie',
      technical: { video_codec: 'hevc', audio_codec: 'dts', container: 'mkv' },
    } as any);
    vi.mocked(subtitlesApi.fetchItemSubtitles).mockResolvedValue([]);
    vi.spyOn(playbackApi, 'reportPlaybackProgress').mockResolvedValue(undefined);
    vi.spyOn(playbackApi, 'reportPlaybackError').mockResolvedValue(undefined);

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input: any) => {
      const url = typeof input === 'string' ? input : input?.url || String(input);
      if (url.includes('/api/v1/stream/') || url.includes('/hls/master.m3u8')) {
        if (streamProbeHandler) {
          return streamProbeHandler(url);
        }
        if (url.includes('/hls/master.m3u8')) {
          return {
            ok: true,
            status: 200,
            headers: new Headers(),
            text: async () => '#EXTM3U\n',
            json: async () => ({}),
          } as unknown as Response;
        }
        return {
          ok: true,
          status: 206,
          headers: new Headers(),
          json: async () => ({}),
        } as unknown as Response;
      }
      return {
        ok: true,
        status: 200,
        headers: new Headers({ 'Content-Type': 'application/json' }),
        json: async () => ({}),
      } as unknown as Response;
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('automatically tries avplay:hls -> avplay:direct -> html5:hls -> html5:direct before showing the error dialog', async () => {
    render(
      <FocusProvider>
        <PlayerScreen
          serverUrl="http://127.0.0.1:8492"
          token="test-token"
          itemId={501}
          title="Fallback Test Movie"
          apiClient={apiClient}
          onExit={vi.fn()}
        />
      </FocusProvider>
    );

    // 1. avplay:hls
    await waitFor(() => expect(createdDrivers).toHaveLength(1));
    await waitFor(() => expect(latestDriver().init).toHaveBeenCalledTimes(1));
    expect(getAttemptSignatures()).toEqual(['avplay:hls']);

    // Fail 1 -> switches to avplay:direct without showing error dialog
    act(() => latestDriver().errorCallback?.('AVPlay HLS decode error'));
    await waitFor(() => expect(createdDrivers).toHaveLength(2));
    await waitFor(() => expect(latestDriver().init).toHaveBeenCalledTimes(1));
    expect(getAttemptSignatures()).toEqual(['avplay:hls', 'avplay:direct']);
    expect(screen.queryByText('Playback Error')).not.toBeInTheDocument();

    // Fail 2 -> switches to html5:hls without showing error dialog
    act(() => latestDriver().errorCallback?.('AVPlay Direct error'));
    await waitFor(() => expect(createdDrivers).toHaveLength(3));
    await waitFor(() => expect(latestDriver().init).toHaveBeenCalledTimes(1));
    expect(getAttemptSignatures()).toEqual(['avplay:hls', 'avplay:direct', 'html5:hls']);
    expect(screen.queryByText('Playback Error')).not.toBeInTheDocument();

    // Fail 3 -> switches to html5:direct without showing error dialog
    act(() => latestDriver().errorCallback?.('HTML5 HLS error'));
    await waitFor(() => expect(createdDrivers).toHaveLength(4));
    await waitFor(() => expect(latestDriver().init).toHaveBeenCalledTimes(1));
    expect(getAttemptSignatures()).toEqual([
      'avplay:hls',
      'avplay:direct',
      'html5:hls',
      'html5:direct',
    ]);
    expect(screen.queryByText('Playback Error')).not.toBeInTheDocument();

    // Fail 4 (all methods exhausted) -> renders error dialog
    act(() => latestDriver().errorCallback?.('HTML5 Direct error'));
    expect(await screen.findByText('Playback Error')).toBeInTheDocument();
    expect(screen.getByText(/HTML5 Direct error/i)).toBeInTheDocument();

    // Clicking "Retry Playback" resets the cascade back to avplay:hls
    const retryBtn = screen.getByRole('button', { name: /retry playback/i });
    fireEvent.click(retryBtn);
    await waitFor(() => expect(createdDrivers).toHaveLength(5));
    await waitFor(() => expect(latestDriver().init).toHaveBeenCalledTimes(1));
    expect(getAttemptSignatures()[4]).toBe('avplay:hls');
    expect(screen.queryByText('Playback Error')).not.toBeInTheDocument();
  });

  it('stops falling back and plays smoothly when an intermediate method succeeds', async () => {
    render(
      <FocusProvider>
        <PlayerScreen
          serverUrl="http://127.0.0.1:8492"
          token="test-token"
          itemId={501}
          title="Fallback Test Movie"
          apiClient={apiClient}
          onExit={vi.fn()}
        />
      </FocusProvider>
    );

    // 1. avplay:hls fails
    await waitFor(() => expect(createdDrivers).toHaveLength(1));
    await waitFor(() => expect(latestDriver().init).toHaveBeenCalledTimes(1));
    act(() => latestDriver().errorCallback?.('AVPlay HLS error'));

    // 2. avplay:direct fails
    await waitFor(() => expect(createdDrivers).toHaveLength(2));
    await waitFor(() => expect(latestDriver().init).toHaveBeenCalledTimes(1));
    act(() => latestDriver().errorCallback?.('AVPlay Direct error'));

    // 3. html5:hls succeeds!
    await waitFor(() => expect(createdDrivers).toHaveLength(3));
    await waitFor(() => expect(latestDriver().init).toHaveBeenCalledTimes(1));
    act(() => {
      latestDriver().stateCallback?.('playing');
      latestDriver().timeCallback?.(5000, 120000);
    });

    expect(getAttemptSignatures()).toEqual(['avplay:hls', 'avplay:direct', 'html5:hls']);
    expect(screen.queryByText('Playback Error')).not.toBeInTheDocument();
  });

  it('skips html5:hls when HLS pre-flight returns HTTP 500, trying avplay:direct then html5:direct', async () => {
    let hlsProbes = 0;
    streamProbeHandler = (url) => {
      if (url.includes('/hls/master.m3u8')) {
        hlsProbes += 1;
        return {
          ok: false,
          status: 500,
          headers: new Headers(),
          json: async () => ({ error: 'Transcoding failed: ffmpeg exited' }),
        };
      }
      return {
        ok: true,
        status: 206,
        headers: new Headers(),
        json: async () => ({}),
      };
    };

    render(
      <FocusProvider>
        <PlayerScreen
          serverUrl="http://127.0.0.1:8492"
          token="test-token"
          itemId={501}
          title="Broken HLS Movie"
          apiClient={apiClient}
          onExit={vi.fn()}
        />
      </FocusProvider>
    );

    // HLS probe 500 skips avplay:hls init -> tries avplay:direct
    await waitFor(() => expect(createdDrivers).toHaveLength(2));
    await waitFor(() => expect(latestDriver().init).toHaveBeenCalledTimes(1));
    expect(latestDriver().forceHtml5).toBe(false);
    expect(String(latestDriver().init.mock.calls[0][1])).toContain('/api/v1/stream/501');

    // avplay:direct fails -> skips html5:hls and goes directly to html5:direct
    act(() => latestDriver().errorCallback?.('AVPlay Direct error'));
    await waitFor(() => expect(createdDrivers).toHaveLength(3));
    await waitFor(() => expect(latestDriver().init).toHaveBeenCalledTimes(1));
    expect(latestDriver().forceHtml5).toBe(true);
    expect(String(latestDriver().init.mock.calls[0][1])).toContain('/api/v1/stream/501');
    expect(hlsProbes).toBe(1);

    // html5:direct fails -> shows error dialog
    act(() => latestDriver().errorCallback?.('HTML5 Direct error'));
    expect(await screen.findByText('Playback Error')).toBeInTheDocument();
    expect(hlsProbes).toBe(1);
  });

  it('falls back across all methods when driver.init rejects', async () => {
    nextInitImpl = async () => {
      throw new Error('Driver init rejected');
    };

    render(
      <FocusProvider>
        <PlayerScreen
          serverUrl="http://127.0.0.1:8492"
          token="test-token"
          itemId={501}
          title="Init Fail Movie"
          apiClient={apiClient}
          onExit={vi.fn()}
        />
      </FocusProvider>
    );

    await waitFor(() => {
      expect(screen.getByText('Playback Error')).toBeInTheDocument();
    });
    expect(getAttemptSignatures()).toEqual([
      'avplay:hls',
      'avplay:direct',
      'html5:hls',
      'html5:direct',
    ]);
  });

  it('preserves playback position when falling back after a midstream error', async () => {
    render(
      <FocusProvider>
        <PlayerScreen
          serverUrl="http://127.0.0.1:8492"
          token="test-token"
          itemId={501}
          title="Midstream Fail Movie"
          apiClient={apiClient}
          onExit={vi.fn()}
        />
      </FocusProvider>
    );

    await waitFor(() => expect(createdDrivers).toHaveLength(1));
    await waitFor(() => expect(latestDriver().init).toHaveBeenCalledTimes(1));

    act(() => {
      latestDriver().stateCallback?.('playing');
      latestDriver().timeCallback?.(45000, 3600000);
    });
    act(() => {
      latestDriver().errorCallback?.('Midstream decode stall');
    });

    // Falls back to avplay:direct starting at 45000ms
    await waitFor(() => expect(createdDrivers).toHaveLength(2));
    await waitFor(() => expect(latestDriver().init).toHaveBeenCalledTimes(1));
    expect(latestDriver().init.mock.calls[0][2]).toBe(45000);
  });

  it('only tries html5:hls -> html5:direct when HTML5 engine is preferred in settings', async () => {
    savePlaybackSettings({ hlsMaxHeight: 1080, preferredPlayerEngine: 'html5' });

    render(
      <FocusProvider>
        <PlayerScreen
          serverUrl="http://127.0.0.1:8492"
          token="test-token"
          itemId={501}
          title="HTML5 Preferred Movie"
          apiClient={apiClient}
          onExit={vi.fn()}
        />
      </FocusProvider>
    );

    await waitFor(() => expect(createdDrivers).toHaveLength(1));
    await waitFor(() => expect(latestDriver().init).toHaveBeenCalledTimes(1));
    expect(getAttemptSignatures()).toEqual(['html5:hls']);

    act(() => latestDriver().errorCallback?.('HTML5 HLS error'));
    await waitFor(() => expect(createdDrivers).toHaveLength(2));
    await waitFor(() => expect(latestDriver().init).toHaveBeenCalledTimes(1));
    expect(getAttemptSignatures()).toEqual(['html5:hls', 'html5:direct']);
    expect(screen.queryByText('Playback Error')).not.toBeInTheDocument();

    act(() => latestDriver().errorCallback?.('HTML5 Direct error'));
    expect(await screen.findByText('Playback Error')).toBeInTheDocument();
  });
});
