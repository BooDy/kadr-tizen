import { describe, it, expect, beforeEach } from 'vitest';
import type { CardViewModel } from '../../src/types/ast';
import type { FolderDirectory } from '../../src/types/kadr';
import {
  FOLDER_SORT_STORAGE_KEY,
  getFolderSortLabel,
  getNextFolderSort,
  loadFolderSort,
  saveFolderSort,
  sortFolderDirectories,
  sortFolderItems,
} from '../../src/utils/folderSort';

function makeItem(overrides: Partial<CardViewModel> & { id: number; title: string }): CardViewModel {
  return {
    media_type: 'episode',
    ...overrides,
  };
}

describe('folderSort', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('sorts items by natural numeric name ascending by default', () => {
    const items = [
      makeItem({ id: 3, title: 'Episode 10' }),
      makeItem({ id: 1, title: 'Episode 2' }),
      makeItem({ id: 2, title: 'episode 1' }),
    ];

    const sorted = sortFolderItems(items);
    expect(sorted.map((i) => i.title)).toEqual(['episode 1', 'Episode 2', 'Episode 10']);
  });

  it('sorts items by natural numeric name descending', () => {
    const items = [
      makeItem({ id: 1, title: 'Episode 2' }),
      makeItem({ id: 2, title: 'Episode 10' }),
      makeItem({ id: 3, title: 'Episode 1' }),
    ];

    const sorted = sortFolderItems(items, 'name_desc');
    expect(sorted.map((i) => i.title)).toEqual(['Episode 10', 'Episode 2', 'Episode 1']);
  });

  it('sorts items by added_at descending (Last Added) and ascending (Oldest Added)', () => {
    const items = [
      makeItem({ id: 10, title: 'Middle', added_at: 2000 }),
      makeItem({ id: 11, title: 'Newest', added_at: 3000 }),
      makeItem({ id: 12, title: 'Oldest', added_at: 1000 }),
    ];

    expect(sortFolderItems(items, 'added_desc').map((i) => i.title)).toEqual([
      'Newest',
      'Middle',
      'Oldest',
    ]);
    expect(sortFolderItems(items, 'added_asc').map((i) => i.title)).toEqual([
      'Oldest',
      'Middle',
      'Newest',
    ]);
  });

  it('falls back to id when added_at is missing for added sort modes', () => {
    const items = [
      makeItem({ id: 5, title: 'Item B' }),
      makeItem({ id: 20, title: 'Item A' }),
      makeItem({ id: 1, title: 'Item C' }),
    ];

    expect(sortFolderItems(items, 'added_desc').map((i) => i.id)).toEqual([20, 5, 1]);
    expect(sortFolderItems(items, 'added_asc').map((i) => i.id)).toEqual([1, 5, 20]);
  });

  it('sorts items by release year descending with natural title tie-breaker', () => {
    const items = [
      makeItem({ id: 1, title: 'Movie B', release_year: 2024 }),
      makeItem({ id: 2, title: 'Movie A', release_year: 2024 }),
      makeItem({ id: 3, title: 'Old Classic', release_year: 1995 }),
      makeItem({ id: 4, title: 'Unknown Year' }),
    ];

    expect(sortFolderItems(items, 'year_desc').map((i) => i.title)).toEqual([
      'Movie A',
      'Movie B',
      'Old Classic',
      'Unknown Year',
    ]);
  });

  it('sorts directories naturally ascending, and descending when name_desc is selected', () => {
    const dirs: FolderDirectory[] = [
      { name: 'Season 10', path: 'Show/Season 10', item_count: 8 },
      { name: 'Season 2', path: 'Show/Season 2', item_count: 10 },
      { name: 'Season 1', path: 'Show/Season 1', item_count: 12 },
    ];

    expect(sortFolderDirectories(dirs, 'name_asc').map((d) => d.name)).toEqual([
      'Season 1',
      'Season 2',
      'Season 10',
    ]);
    expect(sortFolderDirectories(dirs, 'name_desc').map((d) => d.name)).toEqual([
      'Season 10',
      'Season 2',
      'Season 1',
    ]);
    expect(sortFolderDirectories(dirs, 'added_desc').map((d) => d.name)).toEqual([
      'Season 1',
      'Season 2',
      'Season 10',
    ]);
  });

  it('cycles sort options and persists preference in localStorage', () => {
    expect(loadFolderSort()).toBe('name_asc');
    expect(getFolderSortLabel('name_asc')).toBe('Name (A–Z)');

    const next1 = getNextFolderSort('name_asc');
    expect(next1).toBe('name_desc');
    saveFolderSort(next1);
    expect(localStorage.getItem(FOLDER_SORT_STORAGE_KEY)).toBe('name_desc');
    expect(loadFolderSort()).toBe('name_desc');

    expect(getNextFolderSort('year_desc')).toBe('name_asc');
  });
});
