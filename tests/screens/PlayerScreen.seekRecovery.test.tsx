import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, fireEvent, act } from '@testing-library/react';
import { PlayerScreen } from '../../src/screens/PlayerScreen';
import { ApiClient } from '../../src/api/client';
import { TVKeys } from '../../src/navigation/keys';
import * as driverFactory from '../../src/player/driver';
import * as playbackApi from '../../src/api/playback';
import { TizenAvplayDriver } from '../../src/player/avplay-driver';

vi.mock('../../src/player/driver', () => ({
  createPlayerDriver: vi.fn(),
}));
vi.mock('../../src/api/subtitles', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/api/subtitles')>();
  return {
    ...actual,
    fetchItemSubtitles: vi.fn().mockResolvedValue([]),
  };
});
vi.mock('../../src/api/audio', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/api/audio')>();
  return {
    ...actual,
    fetchAudioTracks: vi.fn().mockResolvedValue([]),
  };
});
vi.mock('../../src/api/items', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/api/items')>();
  return {
    ...actual,
    fetchMediaItem: vi.fn().mockResolvedValue(null),
  };
});

describe('Seek Recovery & Diagnostics', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    localStorage.clear();
  });

  afterEach(() => {
    vi.useRealTimers();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    delete (window as any).webapis;
  });

  it('AvplayPlayerDriver triggers onSeekFailure and onComplete when seekTo hangs past 5s safety timer', async () => {
    const avplayMock = {
      open: vi.fn(),
      setDisplayRect: vi.fn(),
      setDisplayMethod: vi.fn(),
      setSilentSubtitle: vi.fn(),
      setListener: vi.fn(),
      prepareAsync: vi.fn((onSuccess: () => void) => onSuccess()),
      play: vi.fn(),
      stop: vi.fn(),
      close: vi.fn(),
      getState: vi.fn().mockReturnValue('PLAYING'),
      getDuration: vi.fn().mockReturnValue(600000),
      getCurrentTime: vi.fn().mockReturnValue(10000),
      // Hung seekTo: invokes neither success nor error callback
      seekTo: vi.fn(),
    };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (window as any).webapis = { avplay: avplayMock };

    const driver = new TizenAvplayDriver();
    const onSeekFail = vi.fn();
    const onComplete = vi.fn();
    driver.onSeekFailure(onSeekFail);

    const container = document.createElement('div');
    await driver.init(container, 'http://localhost:8492/api/v1/stream/42', 0);

    driver.seekTo(120000, onComplete);
    expect(onSeekFail).not.toHaveBeenCalled();

    vi.advanceTimersByTime(5100);

    expect(onSeekFail).toHaveBeenCalledWith(120000);
    expect(onComplete).toHaveBeenCalledTimes(1);
    driver.destroy();
  });

  it('PlayerScreen detects silent Direct Play seek snap-back to 0:00, logs seek diagnostic, and switches to HLS at targetMs', async () => {
    let timeCb: ((pos: number, dur: number) => void) | undefined;
    let stateCb: ((s: 'idle' | 'buffering' | 'playing' | 'paused' | 'ended' | 'error') => void) | undefined;
    const createdDrivers: Array<{ init: ReturnType<typeof vi.fn>; seekTo: ReturnType<typeof vi.fn> }> = [];

    vi.mocked(driverFactory.createPlayerDriver).mockImplementation(() => {
      const drv = {
        name: 'Tizen AVPlay',
        init: vi.fn().mockResolvedValue(undefined),
        play: vi.fn(),
        pause: vi.fn(),
        seekTo: vi.fn((_ms: number, cb?: () => void) => {
          // Simulate AVPlay silently calling onSuccess even though playback snaps back to 0:00
          cb?.();
        }),
        destroy: vi.fn(),
        onTimeUpdate: vi.fn((cb) => {
          timeCb = cb;
        }),
        onStateChange: vi.fn((cb) => {
          stateCb = cb;
        }),
        onError: vi.fn(),
        onSeekFailure: vi.fn(),
        setMediaHints: vi.fn(),
        setSubtitleTrack: vi.fn(),
      };
      createdDrivers.push(drv);
      return drv;
    });

    const reportSpy = vi.spyOn(playbackApi, 'reportPlaybackError').mockResolvedValue(undefined);
    let hlsCalls = 0;
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('/hls/master.m3u8')) {
        hlsCalls++;
        if (hlsCalls === 1) {
          // Initial HLS probe returns 409 so player starts in Direct Play
          return { ok: false, status: 409, statusText: 'Conflict', json: async () => ({}) } as unknown as Response;
        }
        return { ok: true, status: 200, text: async () => '#EXTM3U\n' } as unknown as Response;
      }
      return { ok: true, status: 200, body: { cancel: vi.fn() } } as unknown as Response;
    });
    const client = new ApiClient('http://127.0.0.1:8492');
    client.setToken('tok-test');

    render(
      <PlayerScreen
        client={client}
        serverUrl="http://127.0.0.1:8492"
        token="tok-test"
        itemId={42}
        title="Test Episode"
        technical={{
          duration_seconds: 1800,
          container: 'mp4',
          video_codec: 'h264',
          audio_codec: 'aac',
        }}
        onExit={vi.fn()}
      />
    );

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    // Direct Play starts at 20s
    act(() => {
      stateCb?.('playing');
      timeCb?.(20000, 1800000);
    });

    const directDriver = createdDrivers[createdDrivers.length - 1];
    expect(directDriver.init).toHaveBeenCalledWith(
      expect.any(HTMLElement),
      expect.stringContaining('/api/v1/stream/42'),
      0
    );

    // Fast-forward 60s (20s -> 80s) via Right arrow taps
    act(() => {
      for (let i = 0; i < 6; i++) {
        fireEvent.keyDown(window, { keyCode: TVKeys.RIGHT, key: 'ArrowRight' });
      }
      vi.advanceTimersByTime(1000);
    });

    expect(directDriver.seekTo).toHaveBeenCalled();
    const soughtTargetMs = directDriver.seekTo.mock.calls[0][0] as number;
    expect(soughtTargetMs).toBeGreaterThanOrEqual(60000);

    // Advance past the 1200ms post-seek lock window, then driver reports snap-back to 0:00 (500ms)
    await act(async () => {
      vi.advanceTimersByTime(1600);
      timeCb?.(500, 1800000);
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    // Should have logged a seek diagnostic and reloaded in HLS at soughtTargetMs
    expect(reportSpy).toHaveBeenCalledWith(
      'http://127.0.0.1:8492',
      'tok-test',
      expect.objectContaining({
        stage: 'seek',
        delivery_mode: 'direct',
        error_code: 'DIRECT_SEEK_SNAPBACK_HLS_FALLBACK',
        target_seconds: Math.floor(soughtTargetMs / 1000),
      })
    );

    const hlsDriver = createdDrivers[createdDrivers.length - 1];
    expect(hlsDriver).not.toBe(directDriver);
    expect(hlsDriver.init).toHaveBeenCalledWith(
      expect.any(HTMLElement),
      expect.stringContaining(`/api/v1/media/42/hls/master.m3u8`),
      0
    );
    expect(hlsDriver.init.mock.calls[0][1]).toContain(
      `start_time=${(soughtTargetMs / 1000).toFixed(3)}`
    );
    reportSpy.mockRestore();
    fetchSpy.mockRestore();
  });

  it('PlayerScreen still reports a seek diagnostic when onSeekFailure fires and HLS fallback is skipped', async () => {
    let seekFailCb: ((targetMs: number) => void) | undefined;
    let stateCb: ((s: 'idle' | 'buffering' | 'playing' | 'paused' | 'ended' | 'error') => void) | undefined;

    vi.mocked(driverFactory.createPlayerDriver).mockImplementation(() => ({
      name: 'Tizen AVPlay',
      init: vi.fn().mockResolvedValue(undefined),
      play: vi.fn(),
      pause: vi.fn(),
      seekTo: vi.fn(),
      destroy: vi.fn(),
      onTimeUpdate: vi.fn(),
      onStateChange: vi.fn((cb) => {
        stateCb = cb;
      }),
      onError: vi.fn(),
      onSeekFailure: vi.fn((cb) => {
        seekFailCb = cb;
      }),
      setMediaHints: vi.fn(),
      setSubtitleTrack: vi.fn(),
    }));

    const reportSpy = vi.spyOn(playbackApi, 'reportPlaybackError').mockResolvedValue(undefined);
    const client = new ApiClient('http://127.0.0.1:8492');
    client.setToken('tok-test');

    // Audio-less video bypasses HLS, so onSeekFailure cannot switch to HLS
    render(
      <PlayerScreen
        client={client}
        serverUrl="http://127.0.0.1:8492"
        token="tok-test"
        itemId={43}
        title="Silent Clip"
        technical={{
          duration_seconds: 600,
          container: 'mp4',
          video_codec: 'h264',
          audio_codec: '',
        }}
        onExit={vi.fn()}
      />
    );

    act(() => {
      stateCb?.('playing');
      seekFailCb?.(90000);
    });

    expect(reportSpy).toHaveBeenCalledWith(
      'http://127.0.0.1:8492',
      'tok-test',
      expect.objectContaining({
        stage: 'seek',
        delivery_mode: 'direct',
        error_code: 'DIRECT_SEEK_FAILED',
        target_seconds: 90,
      })
    );
    reportSpy.mockRestore();
  });

  it('reportPlaybackError sends X-Kadr-Unlocked and X-Library-Unlock-Token headers for private libraries', async () => {
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue({ ok: true, status: 201 } as unknown as Response);

    await playbackApi.reportPlaybackError(
      'http://127.0.0.1:8492',
      'tok-test',
      {
        severity: 'error',
        stage: 'seek',
        delivery_mode: 'hls',
        error_code: 'DRIVER_ERROR',
        message: 'Seek failed',
      },
      ['unlock-private-1', 'unlock-private-2']
    );

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [, init] = fetchSpy.mock.calls[0];
    const headers = init?.headers as Record<string, string>;
    expect(headers['Authorization']).toBe('Bearer tok-test');
    expect(headers['X-Kadr-Unlocked']).toBe('unlock-private-1,unlock-private-2');
    expect(headers['X-Library-Unlock-Token']).toBe('unlock-private-1');
    fetchSpy.mockRestore();
  });

  it('PlayerScreen sends unlock headers on HLS session DELETE and awaits cleanup before starting the next seek transcode', async () => {
    let timeCb: ((pos: number, dur: number) => void) | undefined;
    let stateCb: ((s: 'idle' | 'buffering' | 'playing' | 'paused' | 'ended' | 'error') => void) | undefined;

    vi.mocked(driverFactory.createPlayerDriver).mockImplementation(() => ({
      name: 'Tizen AVPlay',
      init: vi.fn().mockResolvedValue(undefined),
      play: vi.fn(),
      pause: vi.fn(),
      seekTo: vi.fn(),
      destroy: vi.fn(),
      onTimeUpdate: vi.fn((cb) => {
        timeCb = cb;
      }),
      onStateChange: vi.fn((cb) => {
        stateCb = cb;
      }),
      onError: vi.fn(),
      onSeekFailure: vi.fn(),
      setMediaHints: vi.fn(),
      setSubtitleTrack: vi.fn(),
    }));

    const session1Id = '11111111-1111-4111-8111-111111111111';
    const session2Id = '22222222-2222-4222-8222-222222222222';
    const requestLog: string[] = [];
    let deleteHeaders: Record<string, string> | undefined;
    let resolveDelete: (() => void) | null = null;
    let masterCalls = 0;

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const method = (init?.method || 'GET').toUpperCase();
      requestLog.push(`${method} ${url}`);

      if (method === 'DELETE' && url.includes(`/hls/sessions/${session1Id}`)) {
        deleteHeaders = init?.headers as Record<string, string>;
        await new Promise<void>((resolve) => {
          resolveDelete = resolve;
        });
        return { ok: true, status: 204 } as unknown as Response;
      }

      if (url.includes('/hls/master.m3u8')) {
        masterCalls++;
        const sid = masterCalls === 1 ? session1Id : session2Id;
        return {
          ok: true,
          status: 200,
          text: async () => `#EXTM3U\n/api/v1/media/44/hls/sessions/${sid}/playlist.m3u8\n`,
        } as unknown as Response;
      }

      return { ok: true, status: 200, body: { cancel: vi.fn() } } as unknown as Response;
    });

    const client = new ApiClient('http://127.0.0.1:8492');
    client.setToken('tok-test');
    client.setLibraryUnlockToken('private-lib', 'unlock-secret-99');

    render(
      <PlayerScreen
        client={client}
        serverUrl="http://127.0.0.1:8492"
        token="tok-test"
        itemId={44}
        title="Private Video"
        technical={{
          duration_seconds: 1800,
          container: 'mkv',
          video_codec: 'hevc',
          audio_codec: 'eac3',
        }}
        onExit={vi.fn()}
      />
    );

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    act(() => {
      stateCb?.('playing');
      timeCb?.(30000, 1800000);
    });

    // Seek forward in HLS mode -> triggers cleanup of session1Id before probing session2Id
    act(() => {
      fireEvent.keyDown(window, { keyCode: TVKeys.RIGHT, key: 'ArrowRight' });
      vi.advanceTimersByTime(1000);
    });

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    // DELETE must have been sent with unlock headers, and the second master.m3u8 must NOT have been fetched yet
    expect(deleteHeaders).toBeDefined();
    expect(deleteHeaders?.['X-Kadr-Unlocked']).toBe('unlock-secret-99');
    expect(deleteHeaders?.['X-Library-Unlock-Token']).toBe('unlock-secret-99');
    expect(masterCalls).toBe(1);

    // Once DELETE finishes, the second master.m3u8 probe proceeds
    await act(async () => {
      resolveDelete?.();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(masterCalls).toBe(2);
    const deleteIdx = requestLog.findIndex((entry) => entry.startsWith('DELETE '));
    let secondMasterIdx = -1;
    for (let i = requestLog.length - 1; i >= 0; i--) {
      if (requestLog[i].includes('/hls/master.m3u8')) {
        secondMasterIdx = i;
        break;
      }
    }
    expect(deleteIdx).toBeGreaterThan(-1);
    expect(secondMasterIdx).toBeGreaterThan(deleteIdx);
    fetchSpy.mockRestore();
  });

  it('PlayerScreen shows center translucent Play/Pause feedback badge without showing progress bar on pause/resume, and reveals progress bar on Down', async () => {
    let stateCb: ((s: 'idle' | 'buffering' | 'playing' | 'paused' | 'ended' | 'error') => void) | undefined;
    const pauseMock = vi.fn(() => stateCb?.('paused'));
    const playMock = vi.fn(() => stateCb?.('playing'));

    vi.mocked(driverFactory.createPlayerDriver).mockImplementation(() => ({
      name: 'Tizen AVPlay',
      init: vi.fn().mockResolvedValue(undefined),
      play: playMock,
      pause: pauseMock,
      seekTo: vi.fn(),
      destroy: vi.fn(),
      onTimeUpdate: vi.fn(),
      onStateChange: vi.fn((cb) => {
        stateCb = cb;
      }),
      onError: vi.fn(),
      onSeekFailure: vi.fn(),
      setMediaHints: vi.fn(),
      setSubtitleTrack: vi.fn(),
    }));

    const client = new ApiClient('http://127.0.0.1:8492');
    client.setToken('tok-test');

    render(
      <PlayerScreen
        client={client}
        serverUrl="http://127.0.0.1:8492"
        token="tok-test"
        itemId={55}
        title="Cinema Test"
        onExit={vi.fn()}
      />
    );

    // Start playing, flush effect to arm 4s auto-hide timer, then advance timers
    act(() => {
      stateCb?.('playing');
    });
    act(() => {
      vi.advanceTimersByTime(4500);
    });
    expect(document.querySelector('[data-testid="player-osd"]')).toBeNull();

    // Pause via Enter -> shows center Pause badge, does NOT show progress bar / OSD
    act(() => {
      fireEvent.keyDown(window, { keyCode: TVKeys.ENTER, key: 'Enter' });
    });
    expect(pauseMock).toHaveBeenCalledTimes(1);
    expect(document.querySelector('[data-testid="player-osd"]')).toBeNull();
    const pauseBadge = document.querySelector('[data-testid="player-center-feedback"]');
    expect(pauseBadge).not.toBeNull();
    expect(pauseBadge?.getAttribute('data-feedback')).toBe('pause');

    // Badge fades out after 1.2s
    act(() => {
      vi.advanceTimersByTime(1300);
    });
    expect(document.querySelector('[data-testid="player-center-feedback"]')).toBeNull();

    // Resume via Enter -> shows center Play badge, still does NOT show progress bar / OSD
    act(() => {
      fireEvent.keyDown(window, { keyCode: TVKeys.ENTER, key: 'Enter' });
    });
    expect(playMock).toHaveBeenCalledTimes(1);
    expect(document.querySelector('[data-testid="player-osd"]')).toBeNull();
    const playBadge = document.querySelector('[data-testid="player-center-feedback"]');
    expect(playBadge?.getAttribute('data-feedback')).toBe('play');

    // Press Down -> reveals progress bar / OSD with progress focused
    act(() => {
      fireEvent.keyDown(window, { keyCode: TVKeys.DOWN, key: 'ArrowDown' });
    });
    expect(document.querySelector('[data-testid="player-osd"]')).not.toBeNull();
    expect(
      document.querySelector('[data-testid="player-progress-bar"]')?.getAttribute('data-focused')
    ).toBe('true');
  });

  it('TizenAvplayDriver still calls play() after 3.5s when READY-state seekTo(0) hangs on HLS start', async () => {
    const playSpy = vi.fn();
    const avplayMock = {
      open: vi.fn(),
      setDisplayRect: vi.fn(),
      setDisplayMethod: vi.fn(),
      setSilentSubtitle: vi.fn(),
      setListener: vi.fn(),
      prepareAsync: vi.fn((onSuccess: () => void) => onSuccess()),
      play: playSpy,
      stop: vi.fn(),
      close: vi.fn(),
      getState: vi.fn().mockReturnValue('READY'),
      getDuration: vi.fn().mockReturnValue(600000),
      getCurrentTime: vi.fn().mockReturnValue(0),
      // Hung READY-state seekTo(0): never invokes success or error
      seekTo: vi.fn(),
    };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (window as any).webapis = { avplay: avplayMock };

    const driver = new TizenAvplayDriver();
    const container = document.createElement('div');
    await driver.init(container, 'http://localhost:8492/api/v1/media/42/hls/master.m3u8', 0);

    expect(playSpy).not.toHaveBeenCalled();

    vi.advanceTimersByTime(3600);

    expect(playSpy).toHaveBeenCalledTimes(1);
    driver.destroy();
  });

  it('PlayerScreen recovers from a silent black-screen stall (playing state with 0ms progress for 8s) by switching playback method', async () => {
    let stateCb: ((s: 'idle' | 'buffering' | 'playing' | 'paused' | 'ended' | 'error') => void) | undefined;
    const createdDrivers: Array<{ init: ReturnType<typeof vi.fn>; destroy: ReturnType<typeof vi.fn> }> = [];

    vi.mocked(driverFactory.createPlayerDriver).mockImplementation(() => {
      const drv = {
        name: 'Tizen AVPlay',
        init: vi.fn().mockResolvedValue(undefined),
        play: vi.fn(),
        pause: vi.fn(),
        seekTo: vi.fn(),
        destroy: vi.fn(),
        onTimeUpdate: vi.fn(),
        onStateChange: vi.fn((cb) => {
          stateCb = cb;
        }),
        onError: vi.fn(),
        onSeekFailure: vi.fn(),
        setMediaHints: vi.fn(),
        setSubtitleTrack: vi.fn(),
      };
      createdDrivers.push(drv);
      return drv;
    });

    const reportSpy = vi.spyOn(playbackApi, 'reportPlaybackError').mockResolvedValue(undefined);
    const client = new ApiClient('http://127.0.0.1:8492');
    client.setToken('tok-test');

    render(
      <PlayerScreen
        client={client}
        serverUrl="http://127.0.0.1:8492"
        token="tok-test"
        itemId={88}
        title="Black Screen Movie"
        onExit={vi.fn()}
      />
    );

    expect(createdDrivers.length).toBe(1);

    // Driver emits 'playing' but NEVER emits onTimeUpdate(pos > 0)
    act(() => {
      stateCb?.('playing');
    });

    act(() => {
      vi.advanceTimersByTime(8100);
    });

    // First driver should be destroyed and a fallback driver should be initialized
    expect(createdDrivers[0].destroy).toHaveBeenCalled();
    expect(createdDrivers.length).toBe(2);
    expect(reportSpy).toHaveBeenCalledWith(
      'http://127.0.0.1:8492',
      'tok-test',
      expect.objectContaining({
        severity: 'warning',
        message: expect.stringContaining('black screen'),
      })
    );
    reportSpy.mockRestore();
  });
});
