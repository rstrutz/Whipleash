import type { EpochMs, Song, SongStatus } from '../db/schema';

export const LIBRARY_CONTEXT_KEY = 'whipleash:libraryContext';
export const RECENT_SONGS_KEY = 'whipleash:recentSongs';
export const TAB_FONT_SIZES_KEY = 'whipleash:tabFontSizes';
export const DEFAULT_ROUTE_KEY = 'whipleash:defaultRoute';
export const POPOUT_SPLIT_RATIO_KEY = 'whipleash:popOutSplitRatio';
export const PDF_NIGHT_PAPER_KEY = 'whipleash:pdfNightPaper';

export const MAX_RECENT_SONGS = 50;
export const MAX_TAB_FONT_SIZES = 50;
export const MIN_TAB_FONT_SIZE = 11;
export const MAX_TAB_FONT_SIZE = 18;
export const DEFAULT_TAB_FONT_SIZE = 13;

export type LibraryFolderFilter = 'all' | 'unfiled' | string;
export type LibraryStatusFilter = 'all' | SongStatus;
export type LibraryViewMode = 'list' | 'grid';
export type LibrarySortBy =
  | 'recentOpened'
  | 'recentEdited'
  | 'titleAsc'
  | 'titleDesc'
  | 'artistAsc';

export type DefaultRouteMode = 'home' | 'library';

export const LIBRARY_SORT_OPTIONS: ReadonlyArray<{ value: LibrarySortBy; label: string }> = [
  { value: 'recentOpened', label: 'Recently Opened' },
  { value: 'recentEdited', label: 'Recently Edited' },
  { value: 'titleAsc', label: 'Title A–Z' },
  { value: 'titleDesc', label: 'Title Z–A' },
  { value: 'artistAsc', label: 'Artist A–Z' },
];

const VALID_SORTS = new Set<string>(LIBRARY_SORT_OPTIONS.map((o) => o.value));
const VALID_STATUSES = new Set<string>(['all', 'idea', 'learning', 'ready']);

export interface PersistedLibraryContext {
  activeFolderId: LibraryFolderFilter;
  selectedTags: string[];
  status: LibraryStatusFilter;
  sort: LibrarySortBy;
  viewMode: LibraryViewMode;
  orderedSongIds: string[];
}

export function defaultLibraryContext(): PersistedLibraryContext {
  return {
    activeFolderId: 'all',
    selectedTags: [],
    status: 'all',
    sort: 'titleAsc',
    viewMode: 'list',
    orderedSongIds: [],
  };
}

export function readLibraryContext(): PersistedLibraryContext {
  if (typeof window === 'undefined') return defaultLibraryContext();
  try {
    const raw = window.localStorage.getItem(LIBRARY_CONTEXT_KEY);
    if (!raw) return defaultLibraryContext();
    const parsed = JSON.parse(raw) as Partial<PersistedLibraryContext>;
    const sort: LibrarySortBy =
      typeof parsed.sort === 'string' && VALID_SORTS.has(parsed.sort)
        ? (parsed.sort as LibrarySortBy)
        : 'titleAsc';
    const status: LibraryStatusFilter =
      typeof parsed.status === 'string' && VALID_STATUSES.has(parsed.status)
        ? (parsed.status as LibraryStatusFilter)
        : 'all';
    const viewMode: LibraryViewMode = parsed.viewMode === 'grid' ? 'grid' : 'list';

    return {
      activeFolderId:
        typeof parsed.activeFolderId === 'string' && parsed.activeFolderId.length > 0
          ? parsed.activeFolderId
          : 'all',
      selectedTags: Array.isArray(parsed.selectedTags)
        ? parsed.selectedTags.filter((t): t is string => typeof t === 'string' && t.trim().length > 0)
        : [],
      status,
      sort,
      viewMode,
      orderedSongIds: Array.isArray(parsed.orderedSongIds)
        ? parsed.orderedSongIds.filter((id): id is string => typeof id === 'string')
        : [],
    };
  } catch {
    return defaultLibraryContext();
  }
}

export function writeLibraryContext(ctx: PersistedLibraryContext): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(LIBRARY_CONTEXT_KEY, JSON.stringify(ctx));
  } catch {
    // Ignore storage quota/private-mode errors
  }
}

// ---------------------------------------------------------------------------
// Capped Recent Songs (`whipleash:recentSongs`, max 50 entries)
// ---------------------------------------------------------------------------

export type RecentSongsMap = Record<string, EpochMs>;

export function readRecentSongs(): RecentSongsMap {
  if (typeof window === 'undefined') return {};
  try {
    const raw = window.localStorage.getItem(RECENT_SONGS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};

    const clean: RecentSongsMap = {};
    for (const [songId, ts] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof songId === 'string' && songId.length > 0 && typeof ts === 'number' && Number.isFinite(ts)) {
        clean[songId] = ts;
      }
    }
    return clean;
  } catch {
    return {};
  }
}

export function recordRecentSong(
  songId: string,
  openedAt: EpochMs = Date.now(),
): RecentSongsMap {
  if (!songId) return readRecentSongs();
  const current = readRecentSongs();
  current[songId] = openedAt;

  // Enforce strict 50-entry cap keeping the most recently opened songs
  const entries = Object.entries(current).sort(
    (a, b) => b[1] - a[1] || a[0].localeCompare(b[0]),
  );
  const cappedEntries = entries.slice(0, MAX_RECENT_SONGS);
  const capped: RecentSongsMap = {};
  for (const [id, ts] of cappedEntries) {
    capped[id] = ts;
  }

  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(RECENT_SONGS_KEY, JSON.stringify(capped));
    } catch {
      // Ignore storage errors
    }
  }
  return capped;
}

// ---------------------------------------------------------------------------
// Capped Tab Font Sizes (`whipleash:tabFontSizes`, max 50 entries, 11–18px)
// ---------------------------------------------------------------------------

export function clampTabFontSize(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_TAB_FONT_SIZE;
  return Math.round(Math.min(MAX_TAB_FONT_SIZE, Math.max(MIN_TAB_FONT_SIZE, value)));
}

export function readTabFontSizes(): Record<string, number> {
  if (typeof window === 'undefined') return {};
  try {
    const raw = window.localStorage.getItem(TAB_FONT_SIZES_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};

    const clean: Record<string, number> = {};
    for (const [songId, size] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof songId === 'string' && songId.length > 0 && typeof size === 'number' && Number.isFinite(size)) {
        clean[songId] = clampTabFontSize(size);
      }
    }
    return clean;
  } catch {
    return {};
  }
}

export function getTabFontSize(songId: string): number {
  const map = readTabFontSizes();
  return songId in map ? map[songId] : DEFAULT_TAB_FONT_SIZE;
}

export function saveTabFontSize(songId: string, size: number): Record<string, number> {
  const clamped = clampTabFontSize(size);
  const map = readTabFontSizes();
  // Move updated songId to most-recent tail for deterministic LRU 50-entry capping
  delete map[songId];
  map[songId] = clamped;

  const entries = Object.entries(map);
  const trimmedEntries =
    entries.length > MAX_TAB_FONT_SIZES
      ? entries.slice(entries.length - MAX_TAB_FONT_SIZES)
      : entries;

  const capped: Record<string, number> = {};
  for (const [id, val] of trimmedEntries) {
    capped[id] = val;
  }

  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(TAB_FONT_SIZES_KEY, JSON.stringify(capped));
    } catch {
      // Ignore storage errors
    }
  }
  return capped;
}

// ---------------------------------------------------------------------------
// Default Route, Pop-Out Split Ratio & PDF Night Paper Preferences
// ---------------------------------------------------------------------------

export function readDefaultRoute(): DefaultRouteMode {
  if (typeof window === 'undefined') return 'home';
  try {
    return window.localStorage.getItem(DEFAULT_ROUTE_KEY) === 'library' ? 'library' : 'home';
  } catch {
    return 'home';
  }
}

export function writeDefaultRoute(mode: DefaultRouteMode): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(DEFAULT_ROUTE_KEY, mode);
  } catch {
    // Ignore storage errors
  }
}

export function clampSplitRatio(value: number): number {
  if (!Number.isFinite(value)) return 0.5;
  return Math.round(Math.min(0.75, Math.max(0.25, value)) * 1000) / 1000;
}

export function readPopOutSplitRatio(): number {
  if (typeof window === 'undefined') return 0.5;
  try {
    const raw = window.localStorage.getItem(POPOUT_SPLIT_RATIO_KEY);
    if (raw === null) return 0.5;
    return clampSplitRatio(Number(raw));
  } catch {
    return 0.5;
  }
}

export function writePopOutSplitRatio(ratio: number): number {
  const clamped = clampSplitRatio(ratio);
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(POPOUT_SPLIT_RATIO_KEY, String(clamped));
    } catch {
      // Ignore storage errors
    }
  }
  return clamped;
}

export function readPdfNightPaper(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.localStorage.getItem(PDF_NIGHT_PAPER_KEY) === 'true';
  } catch {
    return false;
  }
}

export function writePdfNightPaper(enabled: boolean): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(PDF_NIGHT_PAPER_KEY, String(enabled));
  } catch {
    // Ignore storage errors
  }
}

// ---------------------------------------------------------------------------
// Pure Library Filtering & 5-Mode Sorting Engine
// ---------------------------------------------------------------------------

export interface LibraryFilterSortCriteria {
  activeFolderId: LibraryFolderFilter;
  searchQuery?: string;
  selectedTags?: string[];
  status?: LibraryStatusFilter;
  sort: LibrarySortBy;
  recentSongs?: RecentSongsMap;
}

function compareTitles(a: Song, b: Song): number {
  return a.title.localeCompare(b.title, undefined, { sensitivity: 'base' });
}

/**
 * Pure local filtering & sorting for songs:
 * - Folder filter: 'all' (everything), 'unfiled' (folderId === null), or specific folderId
 * - Status filter: 'all' | 'idea' | 'learning' | 'ready'
 * - Multi-tag AND filter (case-insensitive)
 * - Instant search scoped to song.title, song.metadata.artist, and song.tags[]
 * - 5 deterministic sort modes (recentOpened falls back to updatedAt DESC for unopened songs)
 */
export function filterAndSortLibrarySongs(
  songs: Song[],
  criteria: LibraryFilterSortCriteria,
): Song[] {
  const {
    activeFolderId,
    searchQuery = '',
    selectedTags = [],
    status = 'all',
    sort,
    recentSongs = {},
  } = criteria;

  const query = searchQuery.trim().toLowerCase();
  const requiredTagKeys = selectedTags.map((t) => t.trim().toLowerCase()).filter(Boolean);

  const filtered = songs.filter((song) => {
    if (song.deletedAt !== null || song.purgedAt != null) return false;

    if (activeFolderId === 'unfiled') {
      if (song.folderId !== null) return false;
    } else if (activeFolderId !== 'all') {
      if (song.folderId !== activeFolderId) return false;
    }

    if (status !== 'all') {
      if (song.metadata.status !== status) return false;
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
    switch (sort) {
      case 'recentOpened': {
        const aOpened = recentSongs[a.id];
        const bOpened = recentSongs[b.id];
        if (aOpened !== undefined && bOpened !== undefined) {
          return bOpened - aOpened || b.updatedAt - a.updatedAt || compareTitles(a, b);
        }
        if (aOpened !== undefined) return -1;
        if (bOpened !== undefined) return 1;
        return b.updatedAt - a.updatedAt || compareTitles(a, b);
      }

      case 'recentEdited':
        return b.updatedAt - a.updatedAt || compareTitles(a, b);

      case 'titleDesc':
        return compareTitles(b, a);

      case 'artistAsc': {
        const aArtist = a.metadata.artist?.trim() ?? '';
        const bArtist = b.metadata.artist?.trim() ?? '';
        if (aArtist && !bArtist) return -1;
        if (!aArtist && bArtist) return 1;
        if (aArtist && bArtist) {
          const cmp = aArtist.localeCompare(bArtist, undefined, { sensitivity: 'base' });
          if (cmp !== 0) return cmp;
        }
        return compareTitles(a, b);
      }

      case 'titleAsc':
      default:
        return compareTitles(a, b);
    }
  });
}
