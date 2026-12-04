import type { Song } from '../db/schema';
import {
  filterAndSortLibrarySongs,
  type LibraryFolderFilter,
  type LibrarySortBy,
  type LibraryStatusFilter,
  type RecentSongsMap,
} from './libraryState';

export type SongSortBy = LibrarySortBy | 'title' | 'updated';

export interface SongFilterCriteria {
  activeFolderId: LibraryFolderFilter;
  searchQuery: string;
  selectedTags: string[];
  status?: LibraryStatusFilter;
  sortBy: SongSortBy;
  recentSongs?: RecentSongsMap;
}

function normalizeSort(sortBy: SongSortBy): LibrarySortBy {
  if (sortBy === 'title') return 'titleAsc';
  if (sortBy === 'updated') return 'recentEdited';
  return sortBy;
}

export function filterSongs(songs: Song[], criteria: SongFilterCriteria): Song[] {
  return filterAndSortLibrarySongs(songs, {
    activeFolderId: criteria.activeFolderId,
    searchQuery: criteria.searchQuery,
    selectedTags: criteria.selectedTags,
    status: criteria.status ?? 'all',
    sort: normalizeSort(criteria.sortBy),
    recentSongs: criteria.recentSongs,
  });
}
