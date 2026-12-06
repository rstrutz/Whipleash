import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { WhipleashDB } from '../db';
import { cleanupUnusedLocalMedia } from '../db/media';
import {
  BIN_MAX_ITEMS,
  deleteFolder,
  deleteSongWithSetlistChoice,
  enforceBinCap,
  findActiveSetlistsReferencingSong,
  purgeSongForever,
  restoreFolderFromBin,
  restoreSongFromBin,
  updateSong,
} from '../db/mutations';
import type { Folder, Setlist, Song } from '../db/schema';
import { COLLAPSED_BLOCKS_KEY } from '../hooks/useCollapsedBlocks';
import type {
  ConnectLaunchResult,
  RemoteFileMeta,
  SyncAccountInfo,
  SyncProvider,
} from '../sync/providers/types';
import { runSync } from '../sync/syncRunner';
import { serializeFoldersEnvelope, serializeSongEnvelope } from '../sync/validators';

function makeSong(overrides: Partial<Song> & { id: string }): Song {
  return {
    folderId: null,
    title: `Song ${overrides.id}`,
    metadata: { bpm: 120 },
    blocks: [{ id: `blk-${overrides.id}`, type: 'lyrics', title: 'Verse', content: 'Lyrics' }],
    tags: ['live'],
    localDirty: 0,
    updatedAt: 1000,
    deletedAt: null,
    ...overrides,
  };
}

function makeFolder(overrides: Partial<Folder> & { id: string }): Folder {
  return {
    name: `Folder ${overrides.id}`,
    sortOrder: 0,
    icon: 'folder',
    localDirty: 0,
    updatedAt: 1000,
    deletedAt: null,
    ...overrides,
  };
}

function makeSetlist(overrides: Partial<Setlist> & { id: string }): Setlist {
  return {
    name: `Setlist ${overrides.id}`,
    items: [],
    localDirty: 0,
    updatedAt: 1000,
    deletedAt: null,
    ...overrides,
  };
}

describe('Phase 3: 30-Item Two-State Capped Bin, Safe Folder Unfile, Song-in-Setlist & Zero-OOM Orphan Cleanup', () => {
  let testDb: WhipleashDB;

  beforeEach(async () => {
    testDb = new WhipleashDB(`whipleash-bin-test-${crypto.randomUUID()}`);
    await testDb.open();
    window.localStorage.removeItem(COLLAPSED_BLOCKS_KEY);
  });

  afterEach(async () => {
    await testDb.delete();
    window.localStorage.removeItem(COLLAPSED_BLOCKS_KEY);
  });

  it('enforces the 30-item combined Song+Folder deterministic (deletedAt ASC, id ASC) FIFO auto-purge and prunes collapsedBlocks', async () => {
    // Seed 28 binned songs + 4 binned folders = 32 recoverable items (2 overflow)
    // Plus 3 deleted setlists (Setlists must NEVER count in Bin or receive purgedAt!)
    const collapsedSeed: Record<string, boolean> = {};

    // Tie on deletedAt=100 between 'song-a', 'song-b', and 'folder-a':
    // Codepoint ASC order: 'folder-a' < 'song-a' < 'song-b' -> 'folder-a' & 'song-a' MUST be the 2 purged!
    await testDb.folders.bulkAdd([
      makeFolder({ id: 'folder-a', deletedAt: 100, updatedAt: 100 }),
      makeFolder({ id: 'folder-z1', deletedAt: 500, updatedAt: 500 }),
      makeFolder({ id: 'folder-z2', deletedAt: 600, updatedAt: 600 }),
      makeFolder({ id: 'folder-z3', deletedAt: 700, updatedAt: 700 }),
    ]);

    const songs: Song[] = [
      makeSong({
        id: 'song-a',
        deletedAt: 100,
        updatedAt: 100,
        coverMediaId: 'cover-a',
        previousFolderId: 'folder-a',
      }),
      makeSong({ id: 'song-b', deletedAt: 100, updatedAt: 100 }),
    ];
    for (let i = 0; i < 26; i += 1) {
      const id = `song-pad-${String(i).padStart(2, '0')}`;
      songs.push(makeSong({ id, deletedAt: 1000 + i, updatedAt: 1000 + i }));
    }
    await testDb.songs.bulkAdd(songs);

    for (const s of songs) {
      collapsedSeed[s.blocks[0].id] = true;
    }
    window.localStorage.setItem(COLLAPSED_BLOCKS_KEY, JSON.stringify(collapsedSeed));

    await testDb.setlists.bulkAdd([
      makeSetlist({ id: 'sl-del-1', deletedAt: 50, updatedAt: 50 }),
      makeSetlist({ id: 'sl-del-2', deletedAt: 60, updatedAt: 60 }),
      makeSetlist({ id: 'sl-del-3', deletedAt: 70, updatedAt: 70 }),
    ]);

    const result = await enforceBinCap(testDb, 99_999);
    expect(result.purgedFolderIds).toEqual(['folder-a']);
    expect(result.purgedSongIds).toEqual(['song-a']);

    // Verify purged song stub stripped heavy fields & set localDirty=1
    const purgedSong = await testDb.songs.get('song-a');
    expect(purgedSong).toEqual({
      id: 'song-a',
      folderId: null,
      previousFolderId: null,
      title: '',
      metadata: {},
      blocks: [],
      tags: [],
      coverMediaId: undefined,
      updatedAt: 99_999,
      deletedAt: 100,
      purgedAt: 99_999,
      localDirty: 1,
    });

    // Verify collapsedBlocks pruned ONLY the purged song's block ID
    const collapsedAfter = JSON.parse(
      window.localStorage.getItem(COLLAPSED_BLOCKS_KEY) ?? '{}',
    ) as Record<string, boolean>;
    expect(collapsedAfter['blk-song-a']).toBeUndefined();
    expect(collapsedAfter['blk-song-b']).toBe(true);

    // Remaining recoverable count === 30
    const allSongs = await testDb.songs.toArray();
    const allFolders = await testDb.folders.toArray();
    const remainingRecoverable =
      allSongs.filter((s) => s.deletedAt !== null && s.purgedAt == null).length +
      allFolders.filter((f) => f.deletedAt !== null && f.purgedAt == null).length;
    expect(remainingRecoverable).toBe(BIN_MAX_ITEMS);

    // Setlists were untouched and NEVER received purgedAt
    const sl1 = await testDb.setlists.get('sl-del-1');
    expect(sl1?.deletedAt).toBe(50);
    expect(sl1).not.toHaveProperty('purgedAt');
  });

  it('converges deterministically at <= 30 recoverable items post-merge inside runSync', async () => {
    // 20 local binned songs + 15 remote binned songs = 35 -> post-merge enforceBinCap purges 5 oldest
    const localSongs: Song[] = [];
    for (let i = 0; i < 20; i += 1) {
      localSongs.push(
        makeSong({
          id: `loc-${String(i).padStart(2, '0')}`,
          deletedAt: 2000 + i,
          updatedAt: 2000 + i,
          localDirty: 0,
        }),
      );
    }
    await testDb.songs.bulkAdd(localSongs);

    const remoteFiles = new Map<string, ArrayBuffer>();
    const remoteMeta: RemoteFileMeta[] = [];
    const encode = (obj: unknown) => {
      const bytes = new TextEncoder().encode(JSON.stringify(obj));
      return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    };

    remoteFiles.set('meta/folders.json', encode(serializeFoldersEnvelope([], 1000)));
    for (let i = 0; i < 15; i += 1) {
      const id = `rem-${String(i).padStart(2, '0')}`;
      const song = makeSong({ id, deletedAt: 1000 + i, updatedAt: 1000 + i });
      const buf = encode(serializeSongEnvelope(song));
      const path = `songs/${id}.json`;
      remoteFiles.set(path, buf);
      remoteMeta.push({
        path,
        name: `${id}.json`,
        size: buf.byteLength,
        modifiedTime: '2026-12-01T00:00:00.000Z',
        rev: `rev-${i}`,
      });
    }

    const mockProvider: SyncProvider = {
      id: 'dropbox',
      supportsManualDrops: true,
      async isAuthenticated() {
        return true;
      },
      async getAccountInfo(): Promise<SyncAccountInfo> {
        return { provider: 'dropbox', accountId: 'acc-1' };
      },
      async startAuth(): Promise<ConnectLaunchResult> {
        return { status: 'cancelled' };
      },
      async disconnect() {},
      async listFiles(dir) {
        if (dir === 'meta') {
          return [
            {
              path: 'meta/folders.json',
              name: 'folders.json',
              size: remoteFiles.get('meta/folders.json')!.byteLength,
              modifiedTime: '2026-12-01T00:00:00.000Z',
              rev: 'rev-f',
            },
          ];
        }
        if (dir === 'songs') return remoteMeta;
        return [];
      },
      async readFile(path) {
        return { data: remoteFiles.get(path)!.slice(0), rev: 'rev-read' };
      },
      async writeFile(path, data) {
        const size = typeof data === 'string' ? data.length : data.byteLength;
        return {
          path,
          name: path.split('/').pop()!,
          size,
          modifiedTime: '2026-12-01T00:00:00.000Z',
          rev: 'rev-written',
        };
      },
      async deleteFile() {},
    };

    const res = await runSync({
      database: testDb,
      provider: mockProvider,
      isOnline: () => true,
      now: () => 50_000,
    });
    expect(res.status).toBe('synced');

    const allSongs = await testDb.songs.toArray();
    const recoverable = allSongs.filter((s) => s.deletedAt !== null && s.purgedAt == null);
    const purged = allSongs.filter((s) => s.purgedAt != null).map((s) => s.id).sort();
    expect(recoverable).toHaveLength(BIN_MAX_ITEMS);
    expect(purged).toEqual(['rem-00', 'rem-01', 'rem-02', 'rem-03', 'rem-04']);
  });

  it('safely unfiles songs with previousFolderId on folder delete, auto-reattaches still-Unfiled songs on restore, and respects manually moved songs', async () => {
    await testDb.folders.bulkAdd([
      makeFolder({ id: 'f-rock', name: 'Rock' }),
      makeFolder({ id: 'f-jazz', name: 'Jazz' }),
    ]);
    await testDb.songs.bulkAdd([
      makeSong({ id: 's-stay-unfiled', folderId: 'f-rock' }),
      makeSong({ id: 's-moved-elsewhere', folderId: 'f-rock' }),
      makeSong({ id: 's-explicit-unfiled', folderId: 'f-rock' }),
    ]);

    // Delete folder -> all 3 move to Unfiled with previousFolderId = 'f-rock'
    await deleteFolder('f-rock', testDb);
    expect((await testDb.folders.get('f-rock'))?.deletedAt).not.toBeNull();

    const afterDelete = await testDb.songs.bulkGet([
      's-stay-unfiled',
      's-moved-elsewhere',
      's-explicit-unfiled',
    ]);
    for (const s of afterDelete) {
      expect(s?.folderId).toBeNull();
      expect(s?.previousFolderId).toBe('f-rock');
      expect(s?.deletedAt).toBeNull();
    }

    // Manually move one song to Jazz, and manually move another explicitly to Unfiled
    await updateSong('s-moved-elsewhere', { folderId: 'f-jazz' }, testDb);
    await updateSong('s-explicit-unfiled', { folderId: null }, testDb);

    expect((await testDb.songs.get('s-moved-elsewhere'))?.previousFolderId).toBeNull();
    expect((await testDb.songs.get('s-explicit-unfiled'))?.previousFolderId).toBeNull();

    // Restore folder -> ONLY 's-stay-unfiled' re-attaches automatically!
    const restoreRes = await restoreFolderFromBin('f-rock', testDb);
    expect(restoreRes).toEqual({ restored: true, reattachedSongCount: 1 });

    expect((await testDb.songs.get('s-stay-unfiled'))?.folderId).toBe('f-rock');
    expect((await testDb.songs.get('s-stay-unfiled'))?.previousFolderId).toBeNull();
    expect((await testDb.songs.get('s-moved-elsewhere'))?.folderId).toBe('f-jazz');
    expect((await testDb.songs.get('s-explicit-unfiled'))?.folderId).toBeNull();

    // Restoring a binned song whose folder was deleted places it safely in Unfiled
    await testDb.songs.add(makeSong({ id: 's-orphan-folder', folderId: 'f-missing', deletedAt: 500 }));
    await restoreSongFromBin('s-orphan-folder', testDb);
    const restoredOrphan = await testDb.songs.get('s-orphan-folder');
    expect(restoredOrphan?.deletedAt).toBeNull();
    expect(restoredOrphan?.folderId).toBeNull();
  });

  it('handles Song-in-Setlist deletion for both keep-placeholder (titleSnapshot) and remove-from-setlists modes', async () => {
    await testDb.songs.bulkAdd([
      makeSong({ id: 's-keep', title: 'Midnight Static' }),
      makeSong({ id: 's-remove', title: 'Amber Horizon' }),
    ]);
    await testDb.setlists.bulkAdd([
      makeSetlist({
        id: 'sl-1',
        name: 'Gig 1',
        items: [
          { type: 'song', id: 'it-1', songId: 's-keep' },
          { type: 'song', id: 'it-2', songId: 's-remove' },
        ],
      }),
      makeSetlist({
        id: 'sl-deleted',
        name: 'Old Set',
        deletedAt: 500,
        items: [{ type: 'song', id: 'it-3', songId: 's-keep' }],
      }),
    ]);

    const refs = await findActiveSetlistsReferencingSong('s-keep', testDb);
    expect(refs.map((r) => r.id)).toEqual(['sl-1']);

    // Mode 1: keep-placeholder -> stamps titleSnapshot on matching item & bins song
    await deleteSongWithSetlistChoice('s-keep', 'keep-placeholder', testDb);
    const slAfterKeep = await testDb.setlists.get('sl-1');
    expect(slAfterKeep?.localDirty).toBe(1);
    expect(slAfterKeep?.items.find((i) => i.id === 'it-1')).toMatchObject({
      type: 'song',
      songId: 's-keep',
      titleSnapshot: 'Midnight Static',
    });
    expect((await testDb.songs.get('s-keep'))?.deletedAt).not.toBeNull();

    // Mode 2: remove-from-setlists -> removes item completely & bins song
    await deleteSongWithSetlistChoice('s-remove', 'remove-from-setlists', testDb);
    const slAfterRemove = await testDb.setlists.get('sl-1');
    expect(slAfterRemove?.items.map((i) => i.id)).toEqual(['it-1']);
    expect((await testDb.songs.get('s-remove'))?.deletedAt).not.toBeNull();
  });

  it('protects active AND recoverable binned songs (blocks[].mediaId + coverMediaId) during cleanupUnusedLocalMedia and reaps media after purge', async () => {
    await testDb.songs.bulkAdd([
      makeSong({
        id: 's-active',
        coverMediaId: 'm-active-cover',
        blocks: [
          { id: 'b1', type: 'pdf', title: 'Chart', mediaId: 'm-active-pdf', fileName: 'c.pdf' },
        ],
      }),
      makeSong({
        id: 's-binned',
        deletedAt: 2000,
        coverMediaId: 'm-binned-cover',
        blocks: [
          { id: 'b2', type: 'score', title: 'GP', mediaId: 'm-binned-score', fileName: 'r.gp' },
          {
            id: 'b3',
            type: 'audio',
            title: 'Backing',
            mediaId: 'm-binned-audio',
            fileName: 'b.mp3',
            mimeType: 'audio/mpeg',
          },
        ],
      }),
    ]);

    const mediaIds = [
      'm-active-cover',
      'm-active-pdf',
      'm-binned-cover',
      'm-binned-score',
      'm-binned-audio',
      'm-true-orphan',
    ];
    for (const mediaId of mediaIds) {
      await testDb.mediaMeta.add({
        mediaId,
        name: `${mediaId}.bin`,
        mimeType: 'application/octet-stream',
        size: 100,
        syncStatus: 'local-only',
      });
      await testDb.mediaBlobs.add({
        mediaId,
        data: new Uint8Array(100).buffer,
      });
    }

    // First cleanup: removes ONLY m-true-orphan; ALL active + binned media stay protected!
    const firstCleanup = await cleanupUnusedLocalMedia(testDb);
    expect(firstCleanup).toEqual({ removedCount: 1, reclaimedBytes: 100 });
    expect(await testDb.mediaBlobs.get('m-true-orphan')).toBeUndefined();
    expect(await testDb.mediaBlobs.get('m-binned-cover')).toBeDefined();
    expect(await testDb.mediaBlobs.get('m-binned-score')).toBeDefined();
    expect(await testDb.mediaBlobs.get('m-binned-audio')).toBeDefined();
    expect(await testDb.mediaBlobs.get('m-active-cover')).toBeDefined();
    expect(await testDb.mediaBlobs.get('m-active-pdf')).toBeDefined();

    // Permanently purge the binned song -> its cover + score + audio blobs are now cleanly reaped!
    const purgeCleanup = await purgeSongForever('s-binned', testDb);
    expect(purgeCleanup).toEqual({ removedCount: 3, reclaimedBytes: 300 });
    expect(await testDb.mediaBlobs.get('m-binned-cover')).toBeUndefined();
    expect(await testDb.mediaBlobs.get('m-binned-score')).toBeUndefined();
    expect(await testDb.mediaBlobs.get('m-binned-audio')).toBeUndefined();
    expect(await testDb.mediaMeta.get('m-binned-score')).toBeUndefined();
    expect(await testDb.mediaBlobs.get('m-active-cover')).toBeDefined();
    expect(await testDb.mediaBlobs.get('m-active-pdf')).toBeDefined();
  });
});
