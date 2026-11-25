import { ApiClient } from './client';
import { MediaItemDetail } from '../types/kadr';

export type { MediaItemDetail };

export type AutoEnrichStatus = 'updated' | 'unchanged' | 'skipped';

export interface AutoEnrichResult {
  status: AutoEnrichStatus;
  details: MediaItemDetail;
}

const AUTO_ENRICH_CACHE_LIMIT = 2000;
const AUTO_ENRICH_BATCH_LIMIT = 24;
const ELIGIBLE_AUTO_ENRICH_TYPES = new Set(['movie', 'show', 'anime']);
const autoEnrichSessionCache = new Set<string>();

function toPositiveItemId(raw: number | string | undefined | null): number | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw === 'number') {
    return Number.isInteger(raw) && raw > 0 ? raw : null;
  }
  const trimmed = String(raw).trim();
  if (!trimmed || !/^\d+$/.test(trimmed)) return null;
  const parsed = Number(trimmed);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
}

export function normalizeMediaItemDetail(
  data: any,
  fallbackId?: number | string
): MediaItemDetail {
  const safeData = data && typeof data === 'object' ? data : {};
  const card = safeData.card || {};
  const technical = safeData.technical || {};

  const resolvedId = safeData.id ?? card.id ?? fallbackId ?? '';
  const resolvedTitle = safeData.title ?? card.title ?? '';
  const resolvedOverview = safeData.overview ?? card.overview;
  const resolvedPosterUrl = safeData.poster_url ?? card.poster_url;
  const resolvedBackdropUrl = safeData.backdrop_url ?? card.backdrop_url;
  const resolvedMediaType = safeData.media_type ?? card.media_type;
  const resolvedReleaseYear = safeData.release_year ?? card.release_year;
  const resolvedResolution = safeData.resolution ?? technical.resolution;

  const durationSec =
    safeData.duration_seconds ?? technical.duration_seconds ?? card.duration_seconds;
  const durationMs = safeData.duration_ms ?? (durationSec ? durationSec * 1000 : undefined);

  let resumeMs = safeData.resume_position_ms;
  if (resumeMs === undefined) {
    if (safeData.resume_position_seconds !== undefined && safeData.resume_position_seconds > 0) {
      resumeMs = safeData.resume_position_seconds * 1000;
    } else if (card.playback_progress !== undefined && card.playback_progress > 0 && durationMs) {
      resumeMs = Math.round(card.playback_progress * durationMs);
    }
  }

  const result: MediaItemDetail = {
    ...safeData,
    id: resolvedId,
    title: resolvedTitle,
  };

  if (resolvedOverview !== undefined) result.overview = resolvedOverview;
  if (resolvedPosterUrl !== undefined) result.poster_url = resolvedPosterUrl;
  const isPlaceholderPoster = Boolean(
    safeData.poster_is_placeholder ?? card.poster_is_placeholder
  );
  result.poster_is_placeholder = isPlaceholderPoster;
  if (safeData.card && typeof safeData.card === 'object') {
    result.card = {
      ...safeData.card,
      poster_is_placeholder: Boolean(
        safeData.card.poster_is_placeholder ?? safeData.poster_is_placeholder
      ),
    };
  }
  if (resolvedBackdropUrl !== undefined) result.backdrop_url = resolvedBackdropUrl;
  if (resolvedMediaType !== undefined) result.media_type = resolvedMediaType;
  if (resolvedReleaseYear !== undefined) result.release_year = resolvedReleaseYear;
  if (resolvedResolution !== undefined) result.resolution = resolvedResolution;
  if (durationSec !== undefined) result.duration_seconds = durationSec;
  if (durationMs !== undefined) result.duration_ms = durationMs;
  if (resumeMs !== undefined) result.resume_position_ms = resumeMs;
  if (safeData.episodes !== undefined || card.episodes !== undefined) {
    result.episodes = safeData.episodes ?? card.episodes;
  }

  return result;
}

export async function fetchMediaItem(
  client: ApiClient,
  itemId: number | string
): Promise<MediaItemDetail> {
  const data = await client.fetch<any>(`/api/v1/items/${itemId}`);
  if (!data) {
    throw new Error(`Media item not found: ${itemId}`);
  }
  return normalizeMediaItemDetail(data, itemId);
}

export async function autoEnrichMediaItem(
  client: ApiClient,
  itemId: number | string,
  force = false
): Promise<AutoEnrichResult> {
  if (!client || typeof client.fetch !== 'function') {
    return {
      status: 'skipped',
      details: normalizeMediaItemDetail({}, itemId),
    };
  }

  const res = await client.fetch<{ status?: AutoEnrichStatus; details?: any } | undefined>(
    `/api/v1/items/${itemId}/auto-enrich`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ force }),
    }
  );

  if (!res || typeof res !== 'object' || !res.status) {
    return {
      status: 'skipped',
      details: normalizeMediaItemDetail(res?.details ?? {}, itemId),
    };
  }

  return {
    status: res.status,
    details: normalizeMediaItemDetail(res.details ?? {}, itemId),
  };
}

export function collectCardsNeedingEnrich(
  cards: ReadonlyArray<{
    id?: number | string;
    media_type?: string;
    poster_url?: string | null;
    poster_is_placeholder?: boolean;
  }>
): number[] {
  const result: number[] = [];
  const seen = new Set<number>();

  for (const card of cards) {
    if (!card) continue;
    const mediaType = String(card.media_type ?? '').toLowerCase();
    if (!ELIGIBLE_AUTO_ENRICH_TYPES.has(mediaType)) continue;

    const missingOrPlaceholderPoster =
      !card.poster_url || card.poster_url.trim() === '' || Boolean(card.poster_is_placeholder);
    if (!missingOrPlaceholderPoster) continue;

    const numericId = toPositiveItemId(card.id);
    if (numericId === null || seen.has(numericId)) continue;

    seen.add(numericId);
    result.push(numericId);
  }

  return result;
}

export async function enqueueAutoEnrichBatch(
  client: ApiClient,
  itemIds: Array<number | string>
): Promise<void> {
  if (!client || typeof client.fetch !== 'function' || itemIds.length === 0) {
    return;
  }

  const batch: number[] = [];
  const batchSeen = new Set<string>();

  for (const rawId of itemIds) {
    const numId = toPositiveItemId(rawId);
    if (numId === null) continue;
    const key = String(numId);
    if (autoEnrichSessionCache.has(key) || batchSeen.has(key)) continue;

    batchSeen.add(key);
    batch.push(numId);
    if (batch.length >= AUTO_ENRICH_BATCH_LIMIT) {
      break;
    }
  }

  if (batch.length === 0) {
    return;
  }

  for (const numId of batch) {
    const key = String(numId);
    if (autoEnrichSessionCache.size >= AUTO_ENRICH_CACHE_LIMIT) {
      const oldest = autoEnrichSessionCache.values().next().value;
      if (oldest !== undefined) {
        autoEnrichSessionCache.delete(oldest);
      }
    }
    autoEnrichSessionCache.add(key);
  }

  try {
    await client.fetch('/api/v1/items/auto-enrich-batch', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ item_ids: batch }),
    });
  } catch {
    // Background batch enrichment errors are ignored silently
  }
}

export function resetAutoEnrichSessionCache(): void {
  autoEnrichSessionCache.clear();
}
