// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { WhipleashDB } from '../db';
import {
  BIN_MAX_ITEMS,
  createSong,
  deleteSong,
  deleteSongWithSetlistChoice,
  emptyBin,
  enforceBinCap,
  purgeSongForever,
} from '../db/mutations';
import {
  dismissTemplateLookupPending,
  isTemplateLookupPending,
  markTemplateLookupPending,
  pruneTemplateLookupPending,
  readTemplateLookupPending,
  TEMPLATE_LOOKUP_PENDING_KEY,
  TEMPLATE_LOOKUP_PENDING_MAX,
} from './templateLookupPending';

describe('whipleash:templateLookupPending helper', () => {
  let db: WhipleashDB;

  beforeEach(() => {
    window.localStorage.clear();
    db = new WhipleashDB(`whipleash-template-pending-test-${crypto.randomUUID()}`);
  });

  afterEach(async () => {
    await db.delete();
    window.localStorage.clear();
  });

  it('adds, checks, refreshes recency, and manually dismisses pending songIds', () => {
    expect(readTemplateLookupPending()).toEqual([]);
    expect(isTemplateLookupPending('song-a')).toBe(false);

    markTemplateLookupPending('song-a');
    markTemplateLookupPending('song-b');
    expect(readTemplateLookupPending()).toEqual(['song-a', 'song-b']);
    expect(isTemplateLookupPending('song-a')).toBe(true);

    // Re-marking an existing ID moves it to the most-recent end without duplicating
    markTemplateLookupPending('song-a');
    expect(readTemplateLookupPending()).toEqual(['song-b', 'song-a']);

    // Manual dismiss removes the song cleanly
    dismissTemplateLookupPending('song-b');
    expect(readTemplateLookupPending()).toEqual(['song-a']);
    expect(isTemplateLookupPending('song-b')).toBe(false);

    // Dismissing the last entry removes the storage key cleanly
    dismissTemplateLookupPending('song-a');
    expect(readTemplateLookupPending()).toEqual([]);
    expect(window.localStorage.getItem(TEMPLATE_LOOKUP_PENDING_KEY)).toBeNull();
  });

  it('enforces the 50-entry LRU cap by evicting oldest entries first', () => {
    expect(TEMPLATE_LOOKUP_PENDING_MAX).toBe(50);

    for (let i = 1; i <= 55; i += 1) {
      markTemplateLookupPending(`song-${i}`);
    }

    const stored = readTemplateLookupPending();
    expect(stored).toHaveLength(50);
    // Oldest 5 evicted
    expect(stored[0]).toBe('song-6');
    expect(stored[49]).toBe('song-55');
    expect(isTemplateLookupPending('song-1')).toBe(false);
    expect(isTemplateLookupPending('song-5')).toBe(false);
    expect(isTemplateLookupPending('song-6')).toBe(true);
    expect(isTemplateLookupPending('song-55')).toBe(true);

    // Refreshing song-6 then adding song-56 evicts song-7 instead of song-6
    markTemplateLookupPending('song-6');
    markTemplateLookupPending('song-56');
    expect(isTemplateLookupPending('song-6')).toBe(true);
    expect(isTemplateLookupPending('song-7')).toBe(false);
    expect(isTemplateLookupPending('song-56')).toBe(true);
  });

  it('prunes songIds directly and automatically on song delete and purge mutations', async () => {
    markTemplateLookupPending('manual-1');
    markTemplateLookupPending('manual-2');
    expect(pruneTemplateLookupPending(['manual-1', 'missing'])).toBe(1);
    expect(readTemplateLookupPending()).toEqual(['manual-2']);

    // 1. Soft-delete via deleteSong
    const s1 = await createSong({ title: 'Delete One', folderId: null }, db);
    markTemplateLookupPending(s1.id);
    expect(isTemplateLookupPending(s1.id)).toBe(true);
    await deleteSong(s1.id, db);
    expect(isTemplateLookupPending(s1.id)).toBe(false);

    // 2. Soft-delete via deleteSongWithSetlistChoice
    const s2 = await createSong({ title: 'Delete Two', folderId: null }, db);
    markTemplateLookupPending(s2.id);
    await deleteSongWithSetlistChoice(s2.id, 'remove-from-setlists', db);
    expect(isTemplateLookupPending(s2.id)).toBe(false);

    // 3. Direct purgeSongForever
    const s3 = await createSong({ title: 'Purge Forever', folderId: null }, db);
    markTemplateLookupPending(s3.id);
    await purgeSongForever(s3.id, db);
    expect(isTemplateLookupPending(s3.id)).toBe(false);

    // 4. emptyBin purges remaining binned songs
    const s4 = await createSong({ title: 'Empty Bin Song', folderId: null }, db);
    await db.songs.update(s4.id, { deletedAt: Date.now() - 1000 });
    markTemplateLookupPending(s4.id);
    await emptyBin(db);
    expect(isTemplateLookupPending(s4.id)).toBe(false);

    // 5. enforceBinCap overflow purge prunes evicted song IDs
    const overflowSong = await createSong({ title: 'Oldest Binned', folderId: null }, db);
    await db.songs.update(overflowSong.id, { deletedAt: 100 });
    markTemplateLookupPending(overflowSong.id);
    for (let i = 0; i < BIN_MAX_ITEMS; i += 1) {
      const filler = await createSong({ title: `Filler ${i}`, folderId: null }, db);
      await db.songs.update(filler.id, { deletedAt: 1000 + i });
    }
    await enforceBinCap(db);
    expect(isTemplateLookupPending(overflowSong.id)).toBe(false);
  });
});
