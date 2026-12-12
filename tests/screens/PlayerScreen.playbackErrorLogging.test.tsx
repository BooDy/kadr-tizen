import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, act, fireEvent } from '@testing-library/react';
import { PlayerScreen } from '../../src/screens/PlayerScreen';
import { createPlayerDriver } from '../../src/player/driver';
import { ApiClient } from '../../src/api/client';
import * as playbackApi from '../../src/api/playback';
import {
  reportPlaybackError,
  sanitizeDiagnosticText,
  type PlaybackErrorReport,
} from '../../src/api/playback';
import * as itemsApi from '../../src/api/items';
import * as subtitlesApi from '../../src/api/subtitles';
import { FocusProvider } from '../../src/navigation/FocusContext';

let mockDriver: {
  name: string;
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
  timeUpdateCallback?: (posMs: number, durMs: number) => void;
  stateChangeCallback?: (state: any) => void;
  errorCallback?: (err: string) => void;
  seekFailureCallback?: (targetMs: number) => void;
};

let nextDriverInitImpl: (() => Promise<void>) | null = null;

vi.mock('../../src/api/subtitles', () => ({
  fetchItemSubtitles: vi.fn(),
}));

vi.mock('../../src/api/items', () => ({
  fetchMediaItem: vi.fn(),
}));

vi.mock('../../src/player/driver', () => ({
  createPlayerDriver: vi.fn(() => {
    const customInit = nextDriverInitImpl;
    nextDriverInitImpl = null;
    mockDriver = {
      name: 'Tizen AVPlay',
      init: vi.fn().mockImplementation(customInit ?? (async () => {})),
      play: vi.fn(),
      pause: vi.fn(),
      seekTo: vi.fn(),
      destroy: vi.fn(),
      setSubtitleTrack: vi.fn(),
      setMediaHints: vi.fn(),
      onTimeUpdate: vi.fn((cb) => {
        mockDriver.timeUpdateCallback = cb;
      }),
      onStateChange: vi.fn((cb) => {
        mockDriver.stateChangeCallback = cb;
      }),
      onError: vi.fn((cb) => {
        mockDriver.errorCallback = cb;
      }),
      onSeekFailure: vi.fn((cb) => {
        mockDriver.seekFailureCallback = cb;
      }),
    };
    return mockDriver;
  }),
}));

function getReportedErrors(fetchSpy: any): Array<{
  url: string;
  headers: Record<string, string>;
  body: PlaybackErrorReport;
}> {
  return fetchSpy.mock.calls
    .filter((call: any[]) => String(call[0]).includes('/api/v1/playback/errors'))
    .map((call: any[]) => ({
      url: String(call[0]),
      headers: (call[1]?.headers ?? {}) as Record<string, string>,
      body: JSON.parse(String(call[1]?.body ?? '{}')) as PlaybackErrorReport,
    }));
}

describe('Playback & Seek Error Reporting (PlayerScreen & playback API)', () => {
  let apiClient: ApiClient;
  let fetchSpy: any;
  let streamProbeHandler: ((url: string, init?: RequestInit) => Promise<any> | any) | null = null;

  beforeEach(() => {
    nextDriverInitImpl = null;
    streamProbeHandler = null;
    apiClient = new ApiClient('http://127.0.0.1:8492');
    apiClient.setToken('secret-token-123');

    vi.mocked(itemsApi.fetchMediaItem).mockResolvedValue({
      id: 101,
      title: 'Dexter: New Blood',
      technical: {
        video_codec: 'h264',
        audio_codec: 'aac',
        container: 'mp4',
      },
    } as any);
    vi.mocked(subtitlesApi.fetchItemSubtitles).mockResolvedValue([]);
    vi.spyOn(playbackApi, 'reportPlaybackProgress').mockResolvedValue(undefined);
    vi.spyOn(playbackApi, 'startPlaybackSession').mockResolvedValue({
      session_id: 'sess-tv-42',
      media_item_id: 101,
      duration_seconds: 3600,
      resume_position_seconds: 0,
    });
    vi.spyOn(playbackApi, 'reportSessionProgress').mockResolvedValue(undefined);
    vi.spyOn(playbackApi, 'endPlaybackSession').mockResolvedValue(undefined);

    fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input: any, init?: any) => {
      const url = typeof input === 'string' ? input : input?.url || String(input);
      if (url.includes('/api/v1/stream/') || url.includes('/hls/master.m3u8')) {
        if (streamProbeHandler) {
          return streamProbeHandler(url, init);
        }
        if (url.includes('/hls/master.m3u8')) {
          return {
            ok: true,
            status: 200,
            headers: new Headers(),
            text: async () =>
              '#EXTM3U\n/api/v1/media/101/hls/sessions/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee/index.m3u8\n',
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

  it('sanitizeDiagnosticText redacts token, unlock_token, unlock_tokens, and unlocked values without corrupting surrounding text', () => {
    const raw =
      'Failed loading "http://192.168.1.10:8492/api/v1/media/101/hls/master.m3u8?video_codec=h264&token=eyJhbGciOi.secret.sig&unlock_token=ut_98765&unlock_tokens=ut_1,ut_2&unlocked=lib1_tok,lib2_tok&start_time=40.000" | container=mp4';
    const sanitized = sanitizeDiagnosticText(raw);

    expect(sanitized).toBe(
      'Failed loading "http://192.168.1.10:8492/api/v1/media/101/hls/master.m3u8?video_codec=h264&token=[REDACTED]&unlock_token=[REDACTED]&unlock_tokens=[REDACTED]&unlocked=[REDACTED]&start_time=40.000" | container=mp4'
    );
    expect(sanitized).not.toContain('eyJhbGciOi');
    expect(sanitized).not.toContain('ut_98765');
    expect(sanitized).not.toContain('ut_1');
    expect(sanitized).not.toContain('lib1_tok');
  });

  it('dispatches STREAM_PROBE_FAILED on terminal HTTP 404 for /api/v1/stream/101 with redacted URL in details', async () => {
    vi.spyOn(apiClient, 'getUnlockTokens').mockReturnValue(['unlock-secret-999']);
    streamProbeHandler = (url) => {
      if (url.includes('/hls/master.m3u8')) {
        return {
          ok: false,
          status: 409,
          headers: new Headers(),
          json: async () => ({ error: 'PLAYBACK_DIRECT_ONLY' }),
        };
      }
      return {
        ok: false,
        status: 404,
        headers: new Headers(),
        json: async () => ({ error: 'Media file missing from disk' }),
      };
    };

    render(
      <FocusProvider>
        <PlayerScreen
          serverUrl="http://127.0.0.1:8492"
          token="secret-token-123"
          itemId="101"
          title="Dexter: New Blood"
          technical={{ video_codec: 'h264', audio_codec: 'aac', container: 'mp4' }}
          apiClient={apiClient}
          onExit={vi.fn()}
        />
      </FocusProvider>
    );

    await waitFor(() => {
      const reports = getReportedErrors(fetchSpy);
      const probeError = reports.find((r) => r.body.error_code === 'STREAM_PROBE_FAILED');
      expect(probeError).toBeDefined();
      expect(probeError!.url).toBe('http://127.0.0.1:8492/api/v1/playback/errors');
      expect(probeError!.headers).toMatchObject({
        'Content-Type': 'application/json',
        Authorization: 'Bearer secret-token-123',
      });
      expect(probeError!.body).toMatchObject({
        severity: 'error',
        error_code: 'STREAM_PROBE_FAILED',
        stage: 'start',
        delivery_mode: 'direct',
        media_item_id: 101,
        media_title: 'Dexter: New Blood',
        driver: 'Tizen AVPlay',
      });
      expect(probeError!.body.details).toContain('url=http://127.0.0.1:8492/api/v1/stream/101');
      expect(probeError!.body.details).toContain('token=[REDACTED]');
      expect(probeError!.body.details).toContain('unlocked=[REDACTED]');
      expect(probeError!.body.details).not.toContain('secret-token-123');
      expect(probeError!.body.details).not.toContain('unlock-secret-999');
      expect(JSON.stringify(probeError!.body)).not.toContain('secret-token-123');
      expect(JSON.stringify(probeError!.body)).not.toContain('unlock-secret-999');
    });
  });

  it('dispatches DIRECT_SEEK_HLS_FALLBACK warning when driver.onSeekFailure fires during Direct Play while switching to HLS', async () => {
    let hlsCalls = 0;
    streamProbeHandler = (url) => {
      if (url.includes('/hls/master.m3u8')) {
        hlsCalls += 1;
        if (hlsCalls === 1) {
          return {
            ok: false,
            status: 409,
            headers: new Headers(),
            json: async () => ({ error: 'PLAYBACK_DIRECT_ONLY' }),
          };
        }
        return {
          ok: true,
          status: 200,
          headers: new Headers(),
          text: async () => '#EXTM3U\n',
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
      <PlayerScreen
        serverUrl="http://127.0.0.1:8492"
        token="secret-token-123"
        itemId={101}
        title="Dexter: New Blood"
        technical={{ video_codec: 'h264', audio_codec: 'aac', container: 'mp4' }}
        apiClient={apiClient}
        onExit={vi.fn()}
      />
    );

    await waitFor(() => {
      expect(mockDriver.init).toHaveBeenCalledWith(
        expect.any(HTMLElement),
        expect.stringContaining('/api/v1/stream/101'),
        0
      );
    });

    await act(async () => {
      mockDriver.seekFailureCallback?.(1840000);
    });

    await waitFor(() => {
      const lastInitUrl = mockDriver.init.mock.calls[mockDriver.init.mock.calls.length - 1][1];
      expect(lastInitUrl).toContain('/api/v1/media/101/hls/master.m3u8');
      expect(lastInitUrl).toContain('start_time=1840.000');
    });

    const reports = getReportedErrors(fetchSpy);
    const seekFallback = reports.find((r) => r.body.error_code === 'DIRECT_SEEK_HLS_FALLBACK');
    expect(seekFallback).toBeDefined();
    expect(seekFallback!.body).toMatchObject({
      severity: 'warning',
      error_code: 'DIRECT_SEEK_HLS_FALLBACK',
      stage: 'seek',
      delivery_mode: 'direct',
      target_seconds: 1840,
      media_item_id: 101,
      driver: 'Tizen AVPlay',
    });
  });

  it('dispatches midstream DRIVER_ERROR after playback has started, deduplicates identical calls, and re-enables reporting on manual Retry', async () => {
    render(
      <FocusProvider>
        <PlayerScreen
          serverUrl="http://127.0.0.1:8492"
          token="secret-token-123"
          itemId={101}
          title="Dexter: New Blood"
          technical={{ video_codec: 'h264', audio_codec: 'aac', container: 'mp4' }}
          apiClient={apiClient}
          onExit={vi.fn()}
        />
      </FocusProvider>
    );

    await waitFor(() => {
      expect(mockDriver.init).toHaveBeenCalled();
    });

    act(() => {
      mockDriver.timeUpdateCallback?.(45000, 3600000);
    });

    // Exhaust all 4 playback methods (avplay:hls -> avplay:direct -> html5:hls -> html5:direct);
    // the terminal failure dispatches midstream DRIVER_ERROR (deduplicated on repeat)
    for (let i = 0; i < 3; i++) {
      act(() => {
        mockDriver.errorCallback?.('AVPlay decode failure');
      });
      await waitFor(() => {
        expect(mockDriver.init).toHaveBeenCalledTimes(1);
      });
    }

    act(() => {
      mockDriver.timeUpdateCallback?.(45000, 3600000);
    });

    act(() => {
      mockDriver.errorCallback?.('AVPlay decode failure');
      mockDriver.errorCallback?.('AVPlay decode failure');
    });

    await waitFor(() => {
      const driverErrors = getReportedErrors(fetchSpy).filter(
        (r) => r.body.error_code === 'DRIVER_ERROR'
      );
      expect(driverErrors).toHaveLength(1);
      expect(driverErrors[0].body).toMatchObject({
        severity: 'error',
        error_code: 'DRIVER_ERROR',
        stage: 'midstream',
        delivery_mode: 'direct',
        position_seconds: 45,
        media_item_id: 101,
        session_id: 'sess-tv-42',
        message: 'AVPlay decode failure',
      });
    });

    // Clicking manual Retry resets deduplication keys so a subsequent terminal failure is reported
    const driverCallsBeforeRetry = vi.mocked(createPlayerDriver).mock.calls.length;
    const retryBtn = await screen.findByRole('button', { name: /retry playback/i });
    fireEvent.click(retryBtn);

    await waitFor(() => {
      expect(vi.mocked(createPlayerDriver).mock.calls.length).toBeGreaterThan(
        driverCallsBeforeRetry
      );
      expect(mockDriver.init).toHaveBeenCalledTimes(1);
    });

    for (let i = 0; i < 3; i++) {
      act(() => {
        mockDriver.errorCallback?.('AVPlay decode failure');
      });
      await waitFor(() => {
        expect(mockDriver.init).toHaveBeenCalledTimes(1);
      });
    }

    act(() => {
      mockDriver.timeUpdateCallback?.(46000, 3600000);
    });

    act(() => {
      mockDriver.errorCallback?.('AVPlay decode failure');
    });

    await waitFor(() => {
      const driverErrors = getReportedErrors(fetchSpy).filter(
        (r) => r.body.error_code === 'DRIVER_ERROR'
      );
      expect(driverErrors).toHaveLength(2);
    });
  });

  it('classifies post-seek/resumed HLS driver.onError as midstream once onTimeUpdate has fired', async () => {
    vi.spyOn(playbackApi, 'startPlaybackSession').mockResolvedValue({
      session_id: 'sess-tv-resume',
      media_item_id: 101,
      duration_seconds: 3600,
      resume_position_seconds: 600,
    });

    render(
      <FocusProvider>
        <PlayerScreen
          serverUrl="http://127.0.0.1:8492"
          token="secret-token-123"
          itemId={101}
          title="Dexter: New Blood"
          technical={{ video_codec: 'hevc', audio_codec: 'dts', container: 'mkv' }}
          apiClient={apiClient}
          onExit={vi.fn()}
        />
      </FocusProvider>
    );

    await waitFor(() => {
      const lastCall = mockDriver.init.mock.calls[mockDriver.init.mock.calls.length - 1];
      expect(lastCall).toBeDefined();
      expect(lastCall[1]).toContain('/api/v1/media/101/hls/master.m3u8');
      expect(lastCall[1]).toContain('start_time=600.000');
    });

    // Session auto-resume populated hlsSeekOffsetMsRef.current = 600000; once onTimeUpdate
    // fires (hasPlayedCurrentStream = true), a later driver.onError must report 'midstream'
    // (as a warning on fallback, and as DRIVER_ERROR once all fallback methods are exhausted).
    act(() => {
      mockDriver.timeUpdateCallback?.(25000, 3000000);
    });

    act(() => {
      mockDriver.errorCallback?.('AVPlay midstream network stall');
    });

    await waitFor(() => {
      const fallbackWarnings = getReportedErrors(fetchSpy).filter(
        (r) => r.body.error_code === 'HLS_TO_DIRECT_FALLBACK'
      );
      expect(fallbackWarnings).toHaveLength(1);
      expect(fallbackWarnings[0].body).toMatchObject({
        severity: 'warning',
        error_code: 'HLS_TO_DIRECT_FALLBACK',
        stage: 'midstream',
        delivery_mode: 'hls',
        position_seconds: 625,
        media_item_id: 101,
      });
      expect(fallbackWarnings[0].body.target_seconds).toBeUndefined();
    });
  });

  it('dispatches HLS_TO_DIRECT_FALLBACK warning when HLS pre-flight returns HTTP 500 and falls back to Direct Play', async () => {
    streamProbeHandler = (url) => {
      if (url.includes('/hls/master.m3u8')) {
        return {
          ok: false,
          status: 500,
          headers: new Headers(),
          json: async () => ({ error: 'Transcoding failed: ffmpeg exited with code 1' }),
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
      <PlayerScreen
        serverUrl="http://127.0.0.1:8492"
        token="secret-token-123"
        itemId={101}
        title="Dexter: New Blood"
        technical={{ video_codec: 'h264', audio_codec: 'aac', container: 'mp4' }}
        apiClient={apiClient}
        onExit={vi.fn()}
      />
    );

    await waitFor(() => {
      expect(mockDriver.init).toHaveBeenCalledWith(
        expect.any(HTMLElement),
        expect.stringContaining('/api/v1/stream/101'),
        0
      );
    });

    const reports = getReportedErrors(fetchSpy);
    const fallbackReport = reports.find((r) => r.body.error_code === 'HLS_TO_DIRECT_FALLBACK');
    expect(fallbackReport).toBeDefined();
    expect(fallbackReport!.body).toMatchObject({
      severity: 'warning',
      error_code: 'HLS_TO_DIRECT_FALLBACK',
      stage: 'start',
      delivery_mode: 'hls',
      media_item_id: 101,
    });
    expect(screen.queryByText('Playback Error')).not.toBeInTheDocument();
  });

  it('dispatches DRIVER_INIT_FAILED on driver.init rejection and BUFFER_WATCHDOG_TIMEOUT on 10s stall, swallowing telemetry network errors', async () => {
    fetchSpy.mockImplementation(async (input: any) => {
      const url = typeof input === 'string' ? input : input?.url || String(input);
      if (url.includes('/api/v1/playback/errors')) {
        throw new Error('Telemetry endpoint unreachable');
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
        status: 200,
        headers: new Headers({ 'Content-Type': 'application/json' }),
        json: async () => ({}),
      } as unknown as Response;
    });

    // Reject init on all 4 fallback methods so terminal DRIVER_INIT_FAILED is emitted
    let remainingInitFails = 4;
    const rejectingInit = () => Promise.reject(new Error('AVPlay open failed?token=secret-token-123'));
    vi.mocked(createPlayerDriver).mockImplementation(() => {
      const customInit = remainingInitFails > 0 ? (remainingInitFails--, rejectingInit) : async () => {};
      mockDriver = {
        name: 'Tizen AVPlay',
        init: vi.fn().mockImplementation(customInit),
        play: vi.fn(),
        pause: vi.fn(),
        seekTo: vi.fn(),
        destroy: vi.fn(),
        setSubtitleTrack: vi.fn(),
        setMediaHints: vi.fn(),
        onTimeUpdate: vi.fn((cb) => {
          mockDriver.timeUpdateCallback = cb;
        }),
        onStateChange: vi.fn((cb) => {
          mockDriver.stateChangeCallback = cb;
        }),
        onError: vi.fn((cb) => {
          mockDriver.errorCallback = cb;
        }),
        onSeekFailure: vi.fn((cb) => {
          mockDriver.seekFailureCallback = cb;
        }),
      };
      return mockDriver;
    });

    const { unmount } = render(
      <PlayerScreen
        serverUrl="http://127.0.0.1:8492"
        token="secret-token-123"
        itemId={101}
        title="Dexter: New Blood"
        apiClient={apiClient}
        onExit={vi.fn()}
      />
    );

    await waitFor(() => {
      const initErr = getReportedErrors(fetchSpy).find(
        (r) => r.body.error_code === 'DRIVER_INIT_FAILED'
      );
      expect(initErr).toBeDefined();
      expect(initErr!.body).toMatchObject({
        severity: 'error',
        error_code: 'DRIVER_INIT_FAILED',
        stage: 'start',
        message: 'AVPlay open failed?token=[REDACTED]',
      });
    });
    expect(screen.getByText('Playback Error')).toBeInTheDocument();
    unmount();

    // Direct call to reportPlaybackError also never throws on network rejection
    await expect(
      reportPlaybackError('http://127.0.0.1:8492', 'secret-token-123', {
        severity: 'error',
        stage: 'start',
        delivery_mode: 'direct',
        error_code: 'BUFFER_WATCHDOG_TIMEOUT',
        message: 'Buffering timeout after 10s',
      })
    ).resolves.toBeUndefined();

    // Verify BUFFER_WATCHDOG_TIMEOUT fires after 10s when buffering never progresses
    vi.useFakeTimers();
    render(
      <PlayerScreen
        serverUrl="http://127.0.0.1:8492"
        token="secret-token-123"
        itemId={202}
        title="Stalled Stream"
        apiClient={apiClient}
        onExit={vi.fn()}
      />
    );

    // Advance through all 4 fallback methods (10s each) so terminal BUFFER_WATCHDOG_TIMEOUT fires
    for (let i = 0; i < 4; i++) {
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
        vi.advanceTimersByTime(10000);
      });
    }

    const watchdogErr = getReportedErrors(fetchSpy).find(
      (r) => r.body.media_item_id === 202 && r.body.error_code === 'BUFFER_WATCHDOG_TIMEOUT'
    );
    expect(watchdogErr).toBeDefined();
    expect(watchdogErr!.body).toMatchObject({
      severity: 'error',
      error_code: 'BUFFER_WATCHDOG_TIMEOUT',
      stage: 'start',
      media_item_id: 202,
    });
  });
});
