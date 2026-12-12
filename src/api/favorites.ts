import { ApiClient } from './client';
import { CardViewModel } from '../types/ast';

export type FavoriteSortOption = 'favorited_at:desc' | 'title:asc' | 'release_year:desc';

export type FavoriteMediaFilter =
  | 'all'
  | 'movie'
  | 'show'
  | 'anime'
  | 'music'
  | 'audiobook'
  | 'home_videos';

export interface FavoriteItemView {
  favorited_at: number;
  duration_seconds: number;
  resume_position_seconds?: number;
  card: CardViewModel;
}

export interface FavoritesListResponse {
  items: FavoriteItemView[];
  total_count: number;
  locked_item_count: number;
}

export interface FavoriteStatusResponse {
  item_id: number;
  is_favorite: boolean;
}

export interface FetchFavoritesParams {
  item_type?: FavoriteMediaFilter;
  library_id?: string;
  sort?: FavoriteSortOption;
  limit?: number;
  offset?: number;
}

export const FAVORITES_PAGE_SIZE = 60;

export async function fetchFavorites(
  client: ApiClient,
  params: FetchFavoritesParams = {},
  signal?: AbortSignal
): Promise<FavoritesListResponse> {
  const qs = new URLSearchParams();
  if (params.item_type && params.item_type !== 'all') {
    qs.set('item_type', params.item_type);
  }
  if (params.library_id && params.library_id.trim()) {
    qs.set('library_id', params.library_id.trim());
  }
  qs.set('sort', params.sort || 'favorited_at:desc');
  qs.set('limit', String(params.limit ?? FAVORITES_PAGE_SIZE));
  qs.set('offset', String(params.offset ?? 0));

  const res = await client.fetch<Partial<FavoritesListResponse> | undefined>(
    `/api/v1/favorites?${qs.toString()}`,
    { signal }
  );

  return {
    items: Array.isArray(res?.items) ? res.items : [],
    total_count: typeof res?.total_count === 'number' ? res.total_count : 0,
    locked_item_count: typeof res?.locked_item_count === 'number' ? res.locked_item_count : 0,
  };
}

export async function addFavorite(
  client: ApiClient,
  itemId: number | string
): Promise<FavoriteStatusResponse> {
  const res = await client.fetch<Partial<FavoriteStatusResponse> | undefined>(
    `/api/v1/favorites/${encodeURIComponent(String(itemId))}`,
    { method: 'PUT' }
  );
  return {
    item_id: typeof res?.item_id === 'number' ? res.item_id : Number(itemId),
    is_favorite: res?.is_favorite ?? true,
  };
}

export async function removeFavorite(
  client: ApiClient,
  itemId: number | string
): Promise<FavoriteStatusResponse> {
  const res = await client.fetch<Partial<FavoriteStatusResponse> | undefined>(
    `/api/v1/favorites/${encodeURIComponent(String(itemId))}`,
    { method: 'DELETE' }
  );
  return {
    item_id: typeof res?.item_id === 'number' ? res.item_id : Number(itemId),
    is_favorite: res?.is_favorite ?? false,
  };
}

export function toggleFavorite(
  client: ApiClient,
  itemId: number | string,
  nextFavorite: boolean
): Promise<FavoriteStatusResponse> {
  return nextFavorite ? addFavorite(client, itemId) : removeFavorite(client, itemId);
}
