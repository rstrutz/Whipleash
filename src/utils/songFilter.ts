import type { Song } from '../db/schema';

export type SongSortBy = 'title' | 'updated';

export interface SongFilterCriteria {
  activeFolderId: 'all' | string;
  searchQuery: string;
  selectedTags: string[];
  sortBy: SongSortBy;
}

/**
 * Pure local filtering for songs:
 * - Folder filter ('all' includes Unfiled songs where folderId === null)
 * - Multi-tag AND filter (case-insensitive)
 * - Instant local search strictly scoped to song.title, song.metadata.artist, and song.tags[]
 *   (NEVER searches song.quickNote or song.blocks)
 */
export function filterSongs(songs: Song[], criteria: SongFilterCriteria): Song[] {
  const { activeFolderId, searchQuery, selectedTags, sortBy } = criteria;
  const query = searchQuery.trim().toLowerCase();
  const requiredTagKeys = selectedTags.map((t) => t.trim().toLowerCase()).filter(Boolean);

  const filtered = songs.filter((song) => {
    if (song.deletedAt !== null) return false;

    if (activeFolderId !== 'all' && song.folderId !== activeFolderId) {
      return false;
    }

    if (requiredTagKeys.length > 0) {
      const songTagKeys = new Set(song.tags.map((t) => t.toLowerCase()));
      for (const reqKey of requiredTagKeys) {
        if (!songTagKeys.has(reqKey)) {
          return false;
        }
      }
    }

    if (query.length > 0) {
      const titleMatch = song.title.toLowerCase().includes(query);
      const artistMatch = (song.metadata.artist ?? '').toLowerCase().includes(query);
      const tagMatch = song.tags.some((t) => t.toLowerCase().includes(query));
      if (!titleMatch && !artistMatch && !tagMatch) {
        return false;
      }
    }

    return true;
  });

  return filtered.sort((a, b) => {
    if (sortBy === 'updated') {
      return b.updatedAt - a.updatedAt || a.title.localeCompare(b.title, undefined, { sensitivity: 'base' });
    }
    return a.title.localeCompare(b.title, undefined, { sensitivity: 'base' });
  });
}
