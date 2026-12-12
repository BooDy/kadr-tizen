export type PlaybackEngine = 'avplay' | 'html5';
export type PlaybackDelivery = 'hls' | 'direct';

export interface PlaybackMethod {
  engine: PlaybackEngine;
  delivery: PlaybackDelivery;
}

export type PlaybackMethodKey = `${PlaybackEngine}:${PlaybackDelivery}`;

export function playbackMethodKey(method: PlaybackMethod): PlaybackMethodKey {
  return `${method.engine}:${method.delivery}`;
}

export interface NextFallbackOptions {
  current: PlaybackMethod;
  tried: ReadonlySet<PlaybackMethodKey>;
  /** True when the native AVPlay engine is available and not disabled by settings/audio mode. */
  avplayAvailable: boolean;
  /** True when the server's HLS endpoint itself failed for this item (skip all `*:hls` methods). */
  hlsUnavailable: boolean;
}

/**
 * Returns the ordered fallback sequence of playback methods starting from `current`:
 *   1. Alternate delivery on the current engine (e.g. avplay:hls -> avplay:direct)
 *   2. Same delivery on the alternate engine (e.g. html5:hls)
 *   3. Alternate delivery on the alternate engine (e.g. html5:direct)
 *
 * Methods already in `tried`, methods using `avplay` when unavailable, and `*:hls` methods when
 * `hlsUnavailable` is true are skipped. Returns `null` once every available method has been tried.
 */
export function getNextFallbackMethod(options: NextFallbackOptions): PlaybackMethod | null {
  const { current, tried, avplayAvailable, hlsUnavailable } = options;
  const altDelivery: PlaybackDelivery = current.delivery === 'hls' ? 'direct' : 'hls';
  const altEngine: PlaybackEngine = current.engine === 'avplay' ? 'html5' : 'avplay';

  const candidates: PlaybackMethod[] = [
    { engine: current.engine, delivery: altDelivery },
    { engine: altEngine, delivery: 'hls' },
    { engine: altEngine, delivery: 'direct' },
  ];

  for (const candidate of candidates) {
    if (candidate.engine === 'avplay' && !avplayAvailable) {
      continue;
    }
    if (candidate.delivery === 'hls' && hlsUnavailable) {
      continue;
    }
    if (tried.has(playbackMethodKey(candidate))) {
      continue;
    }
    return candidate;
  }

  return null;
}

export function formatPlaybackMethodLabel(method: PlaybackMethod): string {
  const engineLabel = method.engine === 'avplay' ? 'Tizen AVPlay' : 'HTML5 Video';
  const deliveryLabel = method.delivery === 'hls' ? 'HLS' : 'Direct Play';
  return `${engineLabel} (${deliveryLabel})`;
}
