// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';
import type { Song } from '../db/schema';
import {
  DEFAULT_TAB_FONT_SIZE,
  LIBRARY_CONTEXT_KEY,
  MAX_RECENT_SONGS,
  MAX_TAB_FONT_SIZES,
  MAX_TAB_FONT_SIZE,
  MIN_TAB_FONT_SIZE,
  RECENT_SONGS_KEY,
  TAB_FONT_SIZES_KEY,
  filterAndSortLibrarySongs,
  getTabFontSize,
  readLibraryContext,
  readRecentSongs,
  readTabFontSizes,
  recordRecentSong,
  saveTabFontSize,
  writeLibraryContext,
} from './libraryState';

function makeSong(partial: Partial<Song> & { id: string; title: string }): Song {
  return {
    id: partial.id,
    title: partial.title,
    folderId: partial.folderId ?? null,
    previousFolderId: null,
    coverMediaId: partial.coverMediaId,
    tags: partial.tags ?? [],
    metadata: partial.metadata ?? {},
    blocks: [],
    updatedAt: partial.updatedAt ?? 1_000,
    deletedAt: partial.deletedAt ?? null,
    purgedAt: partial.purgedAt ?? null,
    localDirty: 0,
  };
}

describe('Phase 4: Unified Library Persistence, Filtering & Capped Storage (libraryState.ts)', () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it('persists and restores whipleash:libraryContext across folder, status, tags, viewMode, and all 5 sorts', () => {
    expect(readLibraryContext().viewMode).toBe('list');

    writeLibraryContext({
      activeFolderId: 'unfiled',
      selectedTags: ['acoustic', 'gig'],
      status: 'ready',
      sort: 'recentOpened',
      viewMode: 'grid',
      orderedSongIds: ['s2', 's1'],
    });

    expect(window.localStorage.getItem(LIBRARY_CONTEXT_KEY)).not.toBeNull();
    expect(readLibraryContext()).toEqual({
      activeFolderId: 'unfiled',
      selectedTags: ['acoustic', 'gig'],
      status: 'ready',
      sort: 'recentOpened',
      viewMode: 'grid',
      orderedSongIds: ['s2', 's1'],
    });

    // Unrecognized viewMode safely falls back to 'list'
    window.localStorage.setItem(
      LIBRARY_CONTEXT_KEY,
      JSON.stringify({ activeFolderId: 'all', viewMode: 'masonry' }),
    );
    expect(readLibraryContext().viewMode).toBe('list');
  });

  it('filters by All / Unfiled / Folder, Status, multi-tag AND, and sorts cleanly across all 5 modes', () => {
    const songs: Song[] = [
      makeSong({
        id: 's1',
        title: 'Zebra',
        folderId: 'f1',
        tags: ['Rock', 'Gig'],
        metadata: { artist: 'Beta Band', status: 'ready' },
        updatedAt: 3_000,
      }),
      makeSong({
        id: 's2',
        title: 'Alpha',
        folderId: null,
        tags: ['rock', 'Acoustic'],
        metadata: { artist: 'Alpha Trio', status: 'learning' },
        updatedAt: 5_000,
      }),
      makeSong({
        id: 's3',
        title: 'Middle',
        folderId: 'f1',
        tags: ['Rock', 'Gig', 'DropD'],
        metadata: { status: 'idea' },
        updatedAt: 4_000,
      }),
      makeSong({
        id: 's4',
        title: 'Deleted Song',
        folderId: 'f1',
        tags: ['Rock'],
        deletedAt: 9_000,
      }),
    ];

    // Unfiled filter excludes folder songs and soft-deleted songs
    const unfiled = filterAndSortLibrarySongs(songs, {
      activeFolderId: 'unfiled',
      sort: 'titleAsc',
    });
    expect(unfiled.map((s) => s.id)).toEqual(['s2']);

    // Multi-tag AND + folder filter (case-insensitive)
    const multiTag = filterAndSortLibrarySongs(songs, {
      activeFolderId: 'f1',
      selectedTags: ['rock', 'gig'],
      sort: 'titleAsc',
    });
    expect(multiTag.map((s) => s.id)).toEqual(['s3', 's1']);

    // Status filter
    const readyOnly = filterAndSortLibrarySongs(songs, {
      activeFolderId: 'all',
      status: 'ready',
      sort: 'titleAsc',
    });
    expect(readyOnly.map((s) => s.id)).toEqual(['s1']);

    // Sort: titleAsc / titleDesc
    expect(
      filterAndSortLibrarySongs(songs, { activeFolderId: 'all', sort: 'titleAsc' }).map(
        (s) => s.id,
      ),
    ).toEqual(['s2', 's3', 's1']);
    expect(
      filterAndSortLibrarySongs(songs, { activeFolderId: 'all', sort: 'titleDesc' }).map(
        (s) => s.id,
      ),
    ).toEqual(['s1', 's3', 's2']);

    // Sort: recentEdited (updatedAt DESC)
    expect(
      filterAndSortLibrarySongs(songs, { activeFolderId: 'all', sort: 'recentEdited' }).map(
        (s) => s.id,
      ),
    ).toEqual(['s2', 's3', 's1']);

    // Sort: artistAsc (songs with artist come before blank artist)
    expect(
      filterAndSortLibrarySongs(songs, { activeFolderId: 'all', sort: 'artistAsc' }).map(
        (s) => s.id,
      ),
    ).toEqual(['s2', 's1', 's3']);

    // Sort: recentOpened (opened songs first by openedAt DESC, unopened fall back to updatedAt DESC)
    const recentOpened = filterAndSortLibrarySongs(songs, {
      activeFolderId: 'all',
      sort: 'recentOpened',
      recentSongs: { s1: 99_000 },
    });
    expect(recentOpened.map((s) => s.id)).toEqual(['s1', 's2', 's3']);
  });

  it('caps whipleash:recentSongs strictly at 50 most recent entries', () => {
    for (let i = 1; i <= 65; i += 1) {
      recordRecentSong(`song-${i}`, 1_000 + i);
    }

    const stored = readRecentSongs();
    const keys = Object.keys(stored);
    expect(keys.length).toBe(MAX_RECENT_SONGS);
    expect(stored['song-65']).toBe(1_065);
    expect(stored['song-16']).toBe(1_016);
    expect(stored['song-15']).toBeUndefined();
    expect(window.localStorage.getItem(RECENT_SONGS_KEY)).not.toBeNull();
  });

  it('caps whipleash:tabFontSizes strictly at 50 entries and clamps font sizes to 11–18px', () => {
    expect(getTabFontSize('unknown-song')).toBe(DEFAULT_TAB_FONT_SIZE);

    saveTabFontSize('clamp-low', 6);
    saveTabFontSize('clamp-high', 30);
    expect(getTabFontSize('clamp-low')).toBe(MIN_TAB_FONT_SIZE);
    expect(getTabFontSize('clamp-high')).toBe(MAX_TAB_FONT_SIZE);

    window.localStorage.clear();
    for (let i = 1; i <= 60; i += 1) {
      saveTabFontSize(`tab-${i}`, 14);
    }

    const stored = readTabFontSizes();
    expect(Object.keys(stored).length).toBe(MAX_TAB_FONT_SIZES);
    expect(stored['tab-60']).toBe(14);
    expect(stored['tab-11']).toBe(14);
    expect(stored['tab-10']).toBeUndefined();
    expect(window.localStorage.getItem(TAB_FONT_SIZES_KEY)).not.toBeNull();
  });
});
