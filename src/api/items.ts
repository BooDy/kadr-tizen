import { ApiClient } from './client';
import { MediaItemDetail } from '../types/kadr';

export type { MediaItemDetail };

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
  const isFavorite = Boolean(safeData.is_favorite ?? card.is_favorite);
  result.is_favorite = isFavorite;
  if (safeData.card && typeof safeData.card === 'object') {
    result.card = {
      ...safeData.card,
      poster_is_placeholder: Boolean(
        safeData.card.poster_is_placeholder ?? safeData.poster_is_placeholder
      ),
      is_favorite: isFavorite,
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
