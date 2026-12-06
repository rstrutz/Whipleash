import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WhipleashDB } from './index';
import {
  DEMO_FOLDER_ID,
  DEMO_MEDIA_ASSETS,
  DEMO_MEDIA_IDS,
  DEMO_SETLIST_FRIDAY_ID,
  DEMO_SONG_AMBER_ID,
  DEMO_SONG_MIDNIGHT_ID,
} from './demoPack';
import {
  clearDemoContent,
  hasSyncedDemoContent,
  hydrateMissingDemoMedia,
  restoreDemoContent,
  runSeed,
} from './seed';
import { isAudioBlock, isMediaBlock, type Song } from './schema';
import { getSyncKV, setSyncKV } from './syncKV';
import { validateSongBlock } from '../sync/validators';

function createMockFetch(mode: 'online' | 'offline'): typeof fetch {
  return vi.fn(async (input: RequestInfo | URL) => {
    if (mode === 'offline') {
      throw new TypeError('Failed to fetch (offline)');
    }
    const url = typeof input === 'string' ? input : input.toString();
    const bytes = new TextEncoder().encode(`mock-demo-bytes:${url}`);
    const arrayBuffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    return {
      ok: true,
      status: 200,
      arrayBuffer: async () => arrayBuffer,
    } as unknown as Response;
  });
}

describe('Phase 8 Demo Pack Seeding & Clear Demo Content', () => {
  let db: WhipleashDB;

  beforeEach(async () => {
    db = new WhipleashDB(`WhipleashSeedTest_${crypto.randomUUID()}`);
    await db.open();
  });

  afterEach(async () => {
    db.close();
    await db.delete();
  });

  it('seeds deterministic sample-* IDs with isSample: true, localDirty: 0, valid blocks, and hydrated blobs', async () => {
    const mockFetch = createMockFetch('online');
    await runSeed({ database: db, fetchImpl: mockFetch, now: () => 1_700_000_000_000 });

    const [folders, songs, setlists, metas, blobKeys, seededAt] = await Promise.all([
      db.folders.toArray(),
      db.songs.toArray(),
      db.setlists.toArray(),
      db.mediaMeta.toArray(),
      db.mediaBlobs.toCollection().primaryKeys() as Promise<string[]>,
      getSyncKV('seeded', db),
    ]);

    expect(seededAt).toBe(1_700_000_000_000);
    expect(folders).toHaveLength(1);
    expect(folders[0].id).toBe(DEMO_FOLDER_ID);
    expect(folders[0].name).toBe('Demo Repertoire');
    expect(folders[0].isSample).toBe(true);
    expect(folders[0].localDirty).toBe(0);

    expect(songs).toHaveLength(2);
    const midnight = songs.find((s) => s.id === DEMO_SONG_MIDNIGHT_ID);
    const amber = songs.find((s) => s.id === DEMO_SONG_AMBER_ID);
    expect(midnight).toBeDefined();
    expect(amber).toBeDefined();

    for (const song of songs) {
      expect(song.id.startsWith('sample-')).toBe(true);
      expect(song.isSample).toBe(true);
      expect(song.localDirty).toBe(0);
      expect(song.deletedAt).toBeNull();
      for (const blk of song.blocks) {
        expect(blk.id.startsWith('sample-')).toBe(true);
        // Every seeded block must pass strict frozen V2 validateSongBlock
        expect(() => validateSongBlock(blk, `seed/${song.id}`)).not.toThrow();
      }
    }

    // Verify Midnight Static (Demo) contract: E Std, Lyrics, Chords, .m4a + 2 Saved Loops, PDF, Notes, cover
    expect(midnight!.metadata.tuning).toBe('E Std');
    expect(midnight!.coverMediaId).toBe(DEMO_MEDIA_IDS.midnightCover);
    expect(midnight!.blocks.map((b) => b.type)).toEqual([
      'lyrics',
      'chords',
      'audio',
      'pdf',
      'notes',
    ]);
    const audioBlock = midnight!.blocks.find(isAudioBlock);
    expect(audioBlock?.fileName.endsWith('.m4a')).toBe(true);
    expect(audioBlock?.loops).toHaveLength(2);

    // Verify Amber Horizon (Demo) contract: Drop D, .mxl Score, ASCII Tab, Notes, cover
    expect(amber!.metadata.tuning).toBe('Drop D');
    expect(amber!.coverMediaId).toBe(DEMO_MEDIA_IDS.amberCover);
    expect(amber!.blocks.map((b) => b.type)).toEqual(['score', 'tab', 'notes']);

    // Verify Friday Gig (Demo) Setlist
    expect(setlists).toHaveLength(1);
    expect(setlists[0].id).toBe(DEMO_SETLIST_FRIDAY_ID);
    expect(setlists[0].name).toBe('Friday Gig (Demo)');
    expect(setlists[0].isSample).toBe(true);
    expect(setlists[0].localDirty).toBe(0);
    const songItemIds = setlists[0].items
      .filter((i) => i.type === 'song')
      .map((i) => i.songId);
    expect(songItemIds).toEqual([DEMO_SONG_MIDNIGHT_ID, DEMO_SONG_AMBER_ID]);

    // Verify all 5 sample-* mediaMeta + mediaBlobs persisted cleanly
    expect(metas).toHaveLength(DEMO_MEDIA_ASSETS.length);
    expect(metas.every((m) => m.mediaId.startsWith('sample-media-'))).toBe(true);
    expect(new Set(blobKeys)).toEqual(new Set(DEMO_MEDIA_ASSETS.map((a) => a.mediaId)));
  });

  it('is strictly idempotent across repeated calls and never re-seeds after clearing', async () => {
    const fetch1 = createMockFetch('online');
    await runSeed({ database: db, fetchImpl: fetch1, now: () => 1000 });
    expect(fetch1).toHaveBeenCalledTimes(DEMO_MEDIA_ASSETS.length);

    const fetch2 = createMockFetch('online');
    await runSeed({ database: db, fetchImpl: fetch2, now: () => 2000 });
    expect(fetch2).not.toHaveBeenCalled();

    // Clear demo content locally, then re-run seed — must NOT resurrect cleared demo songs
    await clearDemoContent({ database: db, now: () => 3000 });
    await runSeed({ database: db, fetchImpl: fetch2, now: () => 4000 });

    expect(await db.songs.count()).toBe(0);
    expect(await db.folders.count()).toBe(0);
    expect(await db.setlists.count()).toBe(0);
  });

  it('seeds entities cleanly offline when demo assets fail to fetch, then hydrates later when online', async () => {
    const offlineFetch = createMockFetch('offline');
    await runSeed({ database: db, fetchImpl: offlineFetch, now: () => 5000 });

    expect(await db.songs.count()).toBe(2);
    expect(await db.mediaMeta.count()).toBe(DEMO_MEDIA_ASSETS.length);
    expect(await db.mediaBlobs.count()).toBe(0);

    // Later, when online returns, hydrateMissingDemoMedia fills every missing sample blob
    const onlineFetch = createMockFetch('online');
    const hydrated = await hydrateMissingDemoMedia({ database: db, fetchImpl: onlineFetch });

    expect(hydrated.hydratedCount).toBe(DEMO_MEDIA_ASSETS.length);
    expect(hydrated.missingCount).toBe(0);
    expect(await db.mediaBlobs.count()).toBe(DEMO_MEDIA_ASSETS.length);
  });

  it('Clear Demo Content hard-deletes pure-local samples straight from Dexie (skipping Bin) and unfiles user songs safely', async () => {
    await runSeed({ database: db, fetchImpl: createMockFetch('online'), now: () => 10_000 });

    // User creates their own song inside Demo Repertoire folder with their own media
    const userSong: Song = {
      id: 'user-song-1',
      folderId: DEMO_FOLDER_ID,
      title: 'My Custom Riff',
      metadata: { tuning: 'E Std' },
      blocks: [
        {
          id: 'user-blk-1',
          type: 'file',
          title: 'Chord Sketch',
          mediaId: 'user-media-1',
          fileName: 'sketch.png',
          mimeType: 'image/png',
        },
      ],
      tags: ['original'],
      localDirty: 1,
      updatedAt: 11_000,
      deletedAt: null,
    };
    await db.songs.add(userSong);
    await db.mediaMeta.add({
      mediaId: 'user-media-1',
      name: 'sketch.png',
      mimeType: 'image/png',
      size: 16,
      syncStatus: 'local-only',
    });
    await db.mediaBlobs.add({
      mediaId: 'user-media-1',
      data: new ArrayBuffer(16),
    });

    expect(await hasSyncedDemoContent(db)).toBe(false);

    const res = await clearDemoContent({ database: db, now: () => 12_000 });

    expect(res.hardDeletedFolders).toBe(1);
    expect(res.hardDeletedSongs).toBe(2);
    expect(res.hardDeletedSetlists).toBe(1);
    expect(res.tombstonedFolders).toBe(0);
    expect(res.tombstonedSongs).toBe(0);
    expect(res.tombstonedSetlists).toBe(0);
    expect(res.removedMediaCount).toBe(DEMO_MEDIA_ASSETS.length);
    expect(res.hadSyncedItems).toBe(false);

    // Zero sample rows, zero Bin entries, zero purgedAt stubs
    expect(await db.folders.count()).toBe(0);
    expect(await db.setlists.count()).toBe(0);
    const remainingSongs = await db.songs.toArray();
    expect(remainingSongs).toHaveLength(1);
    expect(remainingSongs[0].id).toBe('user-song-1');
    expect(remainingSongs[0].folderId).toBeNull(); // Safely moved to Unfiled!

    // All sample-* media removed, user media untouched
    const remainingMetaIds = (await db.mediaMeta.toArray()).map((m) => m.mediaId);
    const remainingBlobIds = (await db.mediaBlobs.toCollection().primaryKeys()) as string[];
    expect(remainingMetaIds).toEqual(['user-media-1']);
    expect(remainingBlobIds).toEqual(['user-media-1']);
  });

  it('Clear Demo Content emits purgedAt stubs for synced Songs/Folders and deletedAt ONLY for synced Setlists', async () => {
    await runSeed({ database: db, fetchImpl: createMockFetch('online'), now: () => 20_000 });

    // Simulate all demo items having been synced to cloud previously
    await setSyncKV(
      'syncRemoteIndex',
      {
        folders: { [DEMO_FOLDER_ID]: 20_000 },
        setlists: { [DEMO_SETLIST_FRIDAY_ID]: 20_000 },
        songs: {
          [DEMO_SONG_MIDNIGHT_ID]: { updatedAt: 20_000, remoteRev: 'rev-1' },
          [DEMO_SONG_AMBER_ID]: { updatedAt: 19_000, remoteRev: 'rev-2' },
        },
      },
      db,
    );

    expect(await hasSyncedDemoContent(db)).toBe(true);

    const res = await clearDemoContent({ database: db, now: () => 25_000 });

    expect(res.hadSyncedItems).toBe(true);
    expect(res.hardDeletedSongs).toBe(0);
    expect(res.hardDeletedFolders).toBe(0);
    expect(res.hardDeletedSetlists).toBe(0);
    expect(res.tombstonedFolders).toBe(1);
    expect(res.tombstonedSongs).toBe(2);
    expect(res.tombstonedSetlists).toBe(1);
    expect(res.removedMediaCount).toBe(DEMO_MEDIA_ASSETS.length);

    // Synced Folder & Songs become compact purgedAt stubs (skipping recoverable Bin)
    const folder = await db.folders.get(DEMO_FOLDER_ID);
    expect(folder?.purgedAt).toBe(25_000);
    expect(folder?.deletedAt).toBe(25_000);
    expect(folder?.localDirty).toBe(1);

    const songs = await db.songs.toArray();
    expect(songs).toHaveLength(2);
    for (const s of songs) {
      expect(s.purgedAt).toBe(25_000);
      expect(s.deletedAt).toBe(25_000);
      expect(s.localDirty).toBe(1);
      expect(s.blocks).toEqual([]);
      expect(s.coverMediaId).toBeUndefined();
    }

    // Recoverable Bin count is strictly 0 (deletedAt !== null && purgedAt == null)
    const recoverableBinSongs = songs.filter((s) => s.deletedAt !== null && s.purgedAt == null);
    expect(recoverableBinSongs).toHaveLength(0);

    // Synced Setlist gets deletedAt tombstone ONLY (NEVER purgedAt!)
    const setlist = await db.setlists.get(DEMO_SETLIST_FRIDAY_ID);
    expect(setlist?.deletedAt).toBe(25_000);
    expect(setlist?.localDirty).toBe(1);
    expect('purgedAt' in (setlist ?? {})).toBe(false);

    // Local sample-* media blobs and metadata are cleaned up
    expect(await db.mediaBlobs.count()).toBe(0);
    expect(await db.mediaMeta.count()).toBe(0);
    expect(await getSyncKV('hasUserEdited', db)).toBe(true);
  });

  it('restoreDemoContent revives cleared or purged demo songs cleanly', async () => {
    await runSeed({ database: db, fetchImpl: createMockFetch('online'), now: () => 30_000 });
    await clearDemoContent({ database: db, now: () => 31_000 });
    expect(await db.songs.count()).toBe(0);

    const restored = await restoreDemoContent({
      database: db,
      fetchImpl: createMockFetch('online'),
      now: () => 32_000,
    });

    expect(restored.restoredFolders).toBe(1);
    expect(restored.restoredSongs).toBe(2);
    expect(restored.restoredSetlists).toBe(1);
    expect(restored.hydratedMediaCount).toBe(DEMO_MEDIA_ASSETS.length);
    expect(restored.offlineMediaPending).toBe(0);

    const midnight = await db.songs.get(DEMO_SONG_MIDNIGHT_ID);
    expect(midnight?.deletedAt).toBeNull();
    expect(midnight?.purgedAt).toBeUndefined();
    expect(midnight?.blocks.filter(isMediaBlock)).toHaveLength(2);
  });
});
