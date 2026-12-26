import type { CardViewModel } from '../types/ast';
import type { FolderDirectory } from '../types/kadr';

export type FolderSortOption =
  | 'name_asc'
  | 'name_desc'
  | 'added_desc'
  | 'added_asc'
  | 'year_desc';

export interface FolderSortMeta {
  value: FolderSortOption;
  label: string;
}

export const FOLDER_SORT_OPTIONS: readonly FolderSortMeta[] = [
  { value: 'name_asc', label: 'Name (A–Z)' },
  { value: 'name_desc', label: 'Name (Z–A)' },
  { value: 'added_desc', label: 'Last Added' },
  { value: 'added_asc', label: 'Oldest Added' },
  { value: 'year_desc', label: 'Release Year' },
];

export const FOLDER_SORT_STORAGE_KEY = 'kadr_folder_sort_v1';

const VALID_SORT_VALUES = new Set<string>(FOLDER_SORT_OPTIONS.map((opt) => opt.value));

const naturalCollator =
  typeof Intl !== 'undefined' && typeof Intl.Collator === 'function'
    ? new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })
    : null;

export function compareNaturalStrings(a: string, b: string): number {
  if (naturalCollator) {
    return naturalCollator.compare(a, b);
  }
  return a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });
}

export function getFolderSortLabel(sort: FolderSortOption): string {
  const found = FOLDER_SORT_OPTIONS.find((opt) => opt.value === sort);
  return found ? found.label : FOLDER_SORT_OPTIONS[0].label;
}

export function getNextFolderSort(current: FolderSortOption): FolderSortOption {
  const idx = FOLDER_SORT_OPTIONS.findIndex((opt) => opt.value === current);
  if (idx === -1) return FOLDER_SORT_OPTIONS[0].value;
  return FOLDER_SORT_OPTIONS[(idx + 1) % FOLDER_SORT_OPTIONS.length].value;
}

export function loadFolderSort(): FolderSortOption {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      const raw = window.localStorage.getItem(FOLDER_SORT_STORAGE_KEY);
      if (raw && VALID_SORT_VALUES.has(raw)) {
        return raw as FolderSortOption;
      }
    }
  } catch {
    // Ignore storage read errors on restricted TV environments
  }
  return 'name_asc';
}

export function saveFolderSort(sort: FolderSortOption): void {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(FOLDER_SORT_STORAGE_KEY, sort);
    }
  } catch {
    // Ignore storage write errors on restricted TV environments
  }
}

function getAddedSortKey(item: CardViewModel): number {
  if (typeof item.added_at === 'number' && Number.isFinite(item.added_at) && item.added_at > 0) {
    return item.added_at;
  }
  return typeof item.id === 'number' && Number.isFinite(item.id) ? item.id : 0;
}

export function sortFolderItems(
  items: readonly CardViewModel[],
  sort: FolderSortOption = 'name_asc'
): CardViewModel[] {
  if (items.length <= 1) return [...items];

  return [...items].sort((a, b) => {
    switch (sort) {
      case 'name_asc':
        return compareNaturalStrings(a.title || '', b.title || '') || a.id - b.id;
      case 'name_desc':
        return compareNaturalStrings(b.title || '', a.title || '') || b.id - a.id;
      case 'added_desc': {
        const diff = getAddedSortKey(b) - getAddedSortKey(a);
        return diff !== 0 ? diff : compareNaturalStrings(a.title || '', b.title || '');
      }
      case 'added_asc': {
        const diff = getAddedSortKey(a) - getAddedSortKey(b);
        return diff !== 0 ? diff : compareNaturalStrings(a.title || '', b.title || '');
      }
      case 'year_desc': {
        const yearA = a.release_year ?? 0;
        const yearB = b.release_year ?? 0;
        if (yearB !== yearA) return yearB - yearA;
        return compareNaturalStrings(a.title || '', b.title || '') || a.id - b.id;
      }
      default:
        return compareNaturalStrings(a.title || '', b.title || '') || a.id - b.id;
    }
  });
}

export function sortFolderDirectories(
  directories: readonly FolderDirectory[],
  sort: FolderSortOption = 'name_asc'
): FolderDirectory[] {
  if (directories.length <= 1) return [...directories];

  const dir = sort === 'name_desc' ? -1 : 1;
  return [...directories].sort((a, b) => dir * compareNaturalStrings(a.name || '', b.name || ''));
}
