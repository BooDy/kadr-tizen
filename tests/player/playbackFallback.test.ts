import { describe, it, expect } from 'vitest';
import {
  getNextFallbackMethod,
  playbackMethodKey,
  type PlaybackMethod,
  type PlaybackMethodKey,
} from '../../src/player/playbackFallback';

function walkCascade(
  initial: PlaybackMethod,
  opts: { avplayAvailable: boolean; hlsUnavailable?: boolean }
): PlaybackMethodKey[] {
  const tried = new Set<PlaybackMethodKey>();
  const sequence: PlaybackMethodKey[] = [];
  let current: PlaybackMethod | null = initial;
  while (current) {
    const key = playbackMethodKey(current);
    tried.add(key);
    sequence.push(key);
    current = getNextFallbackMethod({
      current,
      tried,
      avplayAvailable: opts.avplayAvailable,
      hlsUnavailable: Boolean(opts.hlsUnavailable),
    });
  }
  return sequence;
}

describe('playbackFallback', () => {
  it('tries all 4 methods on Tizen TV starting from avplay:hls', () => {
    expect(walkCascade({ engine: 'avplay', delivery: 'hls' }, { avplayAvailable: true })).toEqual([
      'avplay:hls',
      'avplay:direct',
      'html5:hls',
      'html5:direct',
    ]);
  });

  it('tries all 4 methods on Tizen TV starting from avplay:direct', () => {
    expect(
      walkCascade({ engine: 'avplay', delivery: 'direct' }, { avplayAvailable: true })
    ).toEqual(['avplay:direct', 'avplay:hls', 'html5:hls', 'html5:direct']);
  });

  it('skips html5:hls when HLS is unavailable on the server', () => {
    expect(
      walkCascade(
        { engine: 'avplay', delivery: 'hls' },
        { avplayAvailable: true, hlsUnavailable: true }
      )
    ).toEqual(['avplay:hls', 'avplay:direct', 'html5:direct']);
  });

  it('only tries html5 methods when avplay is unavailable (HTML5 setting, browser, or audio-only)', () => {
    expect(walkCascade({ engine: 'html5', delivery: 'hls' }, { avplayAvailable: false })).toEqual([
      'html5:hls',
      'html5:direct',
    ]);
    expect(
      walkCascade({ engine: 'html5', delivery: 'direct' }, { avplayAvailable: false })
    ).toEqual(['html5:direct', 'html5:hls']);
  });

  it('returns null immediately when HTML5-only and HLS is unavailable after direct fails', () => {
    const tried = new Set<PlaybackMethodKey>(['html5:direct']);
    expect(
      getNextFallbackMethod({
        current: { engine: 'html5', delivery: 'direct' },
        tried,
        avplayAvailable: false,
        hlsUnavailable: true,
      })
    ).toBeNull();
  });
});
