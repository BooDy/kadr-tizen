import { describe, it, expect, vi } from 'vitest';
import { ApiClient } from '../../src/api/client';
import {
  fetchFavorites,
  addFavorite,
  removeFavorite,
  toggleFavorite,
} from '../../src/api/favorites';
import { normalizeMediaItemDetail } from '../../src/api/items';

describe('favorites API client & is_favorite normalization', () => {
  it('fetches favorites with default query params and normalizes missing fields', async () => {
    const client = new ApiClient('http://127.0.0.1:8492');
    const fetchSpy = vi.spyOn(client, 'fetch').mockResolvedValueOnce({
      items: [
        {
          favorited_at: 1700000000,
          duration_seconds: 5400,
          card: { id: 10, title: 'Dune', media_type: 'movie', is_favorite: true },
        },
      ],
      total_count: 1,
      locked_item_count: 0,
    });

    const res = await fetchFavorites(client);

    expect(fetchSpy).toHaveBeenCalledWith(
      '/api/v1/favorites?sort=favorited_at%3Adesc&limit=60&offset=0',
      expect.objectContaining({ signal: undefined })
    );
    expect(res.total_count).toBe(1);
    expect(res.locked_item_count).toBe(0);
    expect(res.items).toHaveLength(1);
    expect(res.items[0].card.is_favorite).toBe(true);
  });

  it('serializes item_type, library_id, sort, limit, offset, and abort signal while omitting item_type="all"', async () => {
    const client = new ApiClient('http://127.0.0.1:8492');
    const fetchSpy = vi.spyOn(client, 'fetch').mockResolvedValue({
      items: [],
      total_count: 0,
      locked_item_count: 2,
    });

    const controller = new AbortController();
    await fetchFavorites(
      client,
      { item_type: 'all', sort: 'title:asc', limit: 30, offset: 60 },
      controller.signal
    );
    expect(fetchSpy).toHaveBeenLastCalledWith(
      '/api/v1/favorites?sort=title%3Aasc&limit=30&offset=60',
      { signal: controller.signal }
    );

    await fetchFavorites(client, {
      item_type: 'movie',
      library_id: 'lib-1',
      sort: 'release_year:desc',
      limit: 20,
      offset: 0,
    });
    expect(fetchSpy).toHaveBeenLastCalledWith(
      '/api/v1/favorites?item_type=movie&library_id=lib-1&sort=release_year%3Adesc&limit=20&offset=0',
      { signal: undefined }
    );
  });

  it('calls PUT /api/v1/favorites/{id} for addFavorite and DELETE for removeFavorite / toggleFavorite', async () => {
    const client = new ApiClient('http://127.0.0.1:8492');
    const fetchSpy = vi
      .spyOn(client, 'fetch')
      .mockResolvedValueOnce({ item_id: 42, is_favorite: true })
      .mockResolvedValueOnce({ item_id: 42, is_favorite: false })
      .mockResolvedValueOnce({ item_id: 42, is_favorite: true })
      .mockResolvedValueOnce({ item_id: 42, is_favorite: false });

    const added = await addFavorite(client, 42);
    expect(added).toEqual({ item_id: 42, is_favorite: true });
    expect(fetchSpy).toHaveBeenNthCalledWith(1, '/api/v1/favorites/42', { method: 'PUT' });

    const removed = await removeFavorite(client, 42);
    expect(removed).toEqual({ item_id: 42, is_favorite: false });
    expect(fetchSpy).toHaveBeenNthCalledWith(2, '/api/v1/favorites/42', { method: 'DELETE' });

    await toggleFavorite(client, 42, true);
    expect(fetchSpy).toHaveBeenNthCalledWith(3, '/api/v1/favorites/42', { method: 'PUT' });

    await toggleFavorite(client, 42, false);
    expect(fetchSpy).toHaveBeenNthCalledWith(4, '/api/v1/favorites/42', { method: 'DELETE' });
  });

  it('preserves is_favorite in normalizeMediaItemDetail from top-level and nested card', () => {
    const fromCard = normalizeMediaItemDetail(
      {
        id: 7,
        card: { id: 7, title: 'Arrival', media_type: 'movie', is_favorite: true },
      },
      7
    );
    expect(fromCard.is_favorite).toBe(true);
    expect(fromCard.card?.is_favorite).toBe(true);

    const fromTop = normalizeMediaItemDetail(
      {
        id: 8,
        title: 'Heat',
        is_favorite: true,
        card: { id: 8, title: 'Heat', media_type: 'movie' },
      },
      8
    );
    expect(fromTop.is_favorite).toBe(true);
    expect(fromTop.card?.is_favorite).toBe(true);

    const omitted = normalizeMediaItemDetail({ id: 9, title: 'Memento' }, 9);
    expect(omitted.is_favorite).toBe(false);
  });
});
