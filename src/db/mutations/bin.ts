import { db as defaultDb, type WhipleashDB } from '../index';
import { cleanupUnusedLocalMedia, type OrphanCleanupResult } from '../media';
import { isAudioBlock, type EpochMs, type Folder, type Song } from '../schema';
import { serializeSyncKVValue } from '../syncKV';
import { pruneCollapsedBlockIds } from '../../hooks/useCollapsedBlocks';
import { pruneLocalOnlySongIds } from '../../sync/localOnlySongs';
import { pruneAutoScrollSpeeds } from '../../utils/autoScroll';
import { pruneCardHeights } from '../../utils/cardHeights';
import { pruneStemMixPrefs } from '../../utils/stemMixPrefs';
import { pruneCachedStems } from '../../utils/stemStorage';
import { pruneTemplateLookupPending } from '../../utils/templateLookupPending';
import { pruneWaveformPeaks } from '../../utils/waveformPeaks';
import { removeSongPendingFlushes } from './wal';

export const BIN_MAX_ITEMS = 30;

export interface BinCapResult {
  purgedSongIds: string[];
  purgedFolderIds: string[];
}

export function toPurgedSongRecord(song: Song, purgedAt: EpochMs): Song {
  return {
    id: song.id,
    folderId: null,
    previousFolderId: null,
    title: '',
    metadata: {},
    blocks: [],
    tags: [],
    coverMediaId: undefined,
    updatedAt: purgedAt,
    deletedAt: song.deletedAt ?? purgedAt,
    purgedAt,
    localDirty: 1,
  };
}

export function toPurgedFolderRecord(folder: Folder, purgedAt: EpochMs): Folder {
  return {
    id: folder.id,
    name: '',
    sortOrder: 0,
    icon: 'folder',
    updatedAt: purgedAt,
    deletedAt: folder.deletedAt ?? purgedAt,
    purgedAt,
    localDirty: 1,
  };
}

function compareCodepoints(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

/**
 * Enforces the 30-item combined Song + Folder recoverable Bin cap.
 * Setlists have `deletedAt` ONLY and are NEVER counted or purged here.
 * Whenever recoverable items exceed `BIN_MAX_ITEMS` (30), sorts deterministically
 * by `deletedAt ASC, id ASC` and transitions oldest overflow items into compact
 * ~120-byte `purgedAt` tombstone stubs (pruning `whipleash:collapsedBlocks`).
 */
export async function enforceBinCap(
  database: WhipleashDB = defaultDb,
  now: EpochMs = Date.now(),
): Promise<BinCapResult> {
  const purgedSongIds: string[] = [];
  const purgedFolderIds: string[] = [];
  const blockIdsToPrune: string[] = [];
  const audioMediaIdsToPrune: string[] = [];

  await database.transaction('rw', database.songs, database.folders, async () => {
    const [allSongs, allFolders] = await Promise.all([
      database.songs.toArray(),
      database.folders.toArray(),
    ]);

    type RecoverableEntry =
      | { kind: 'song'; id: string; deletedAt: EpochMs; song: Song }
      | { kind: 'folder'; id: string; deletedAt: EpochMs; folder: Folder };

    const recoverable: RecoverableEntry[] = [];

    for (const song of allSongs) {
      if (song.deletedAt !== null && song.purgedAt == null) {
        recoverable.push({ kind: 'song', id: song.id, deletedAt: song.deletedAt, song });
      }
    }
    for (const folder of allFolders) {
      if (folder.deletedAt !== null && folder.purgedAt == null) {
        recoverable.push({ kind: 'folder', id: folder.id, deletedAt: folder.deletedAt, folder });
      }
    }

    if (recoverable.length <= BIN_MAX_ITEMS) return;

    recoverable.sort((a, b) => a.deletedAt - b.deletedAt || compareCodepoints(a.id, b.id));

    const overflowCount = recoverable.length - BIN_MAX_ITEMS;
    const toPurge = recoverable.slice(0, overflowCount);

    const songsToPut: Song[] = [];
    const foldersToPut: Folder[] = [];

    for (const entry of toPurge) {
      if (entry.kind === 'song') {
        for (const blk of entry.song.blocks) {
          blockIdsToPrune.push(blk.id);
          if (isAudioBlock(blk)) {
            audioMediaIdsToPrune.push(blk.mediaId);
          }
        }
        songsToPut.push(toPurgedSongRecord(entry.song, now));
        purgedSongIds.push(entry.id);
      } else {
        foldersToPut.push(toPurgedFolderRecord(entry.folder, now));
        purgedFolderIds.push(entry.id);
      }
    }

    if (songsToPut.length > 0) {
      await database.songs.bulkPut(songsToPut);
    }
    if (foldersToPut.length > 0) {
      await database.folders.bulkPut(foldersToPut);
    }
  });

  if (blockIdsToPrune.length > 0) {
    pruneCollapsedBlockIds(blockIdsToPrune);
    pruneCardHeights(blockIdsToPrune);
  }
  if (purgedSongIds.length > 0) {
    pruneAutoScrollSpeeds(purgedSongIds);
    pruneTemplateLookupPending(purgedSongIds);
    await pruneLocalOnlySongIds(purgedSongIds, database);
  }
  if (audioMediaIdsToPrune.length > 0) {
    pruneWaveformPeaks(audioMediaIdsToPrune);
    pruneStemMixPrefs(audioMediaIdsToPrune);
    await pruneCachedStems(audioMediaIdsToPrune);
  }

  return { purgedSongIds, purgedFolderIds };
}

/**
 * Restores a recoverable binned Song. If its original folder is missing, binned,
 * or purged, safely places it in Unfiled (`folderId: null`).
 */
export async function restoreSongFromBin(
  songId: string,
  database: WhipleashDB = defaultDb,
  now: EpochMs = Date.now(),
): Promise<boolean> {
  let restored = false;

  await database.transaction('rw', database.songs, database.folders, database.syncKV, async () => {
    const song = await database.songs.get(songId);
    if (!song || song.deletedAt === null || song.purgedAt != null) return;

    let nextFolderId = song.folderId;
    if (nextFolderId) {
      const folder = await database.folders.get(nextFolderId);
      if (!folder || folder.deletedAt !== null || folder.purgedAt != null) {
        nextFolderId = null;
      }
    }

    await database.songs.update(songId, {
      deletedAt: null,
      folderId: nextFolderId,
      updatedAt: now,
      localDirty: 1,
    });
    await database.syncKV.put({
      key: 'hasUserEdited',
      value: serializeSyncKVValue<'hasUserEdited'>(true),
    });
    restored = true;
  });

  return restored;
}

/**
 * Restores a recoverable binned Folder and automatically re-attaches every active
 * Unfiled (`folderId === null`) song whose `previousFolderId === folderId`.
 */
export async function restoreFolderFromBin(
  folderId: string,
  database: WhipleashDB = defaultDb,
  now: EpochMs = Date.now(),
): Promise<{ restored: boolean; reattachedSongCount: number }> {
  let restored = false;
  let reattachedSongCount = 0;

  await database.transaction('rw', database.folders, database.songs, database.syncKV, async () => {
    const folder = await database.folders.get(folderId);
    if (!folder || folder.deletedAt === null || folder.purgedAt != null) return;

    await database.folders.update(folderId, {
      deletedAt: null,
      updatedAt: now,
      localDirty: 1,
    });

    const allSongs = await database.songs.toArray();
    const toReattach = allSongs.filter(
      (s) =>
        s.deletedAt === null &&
        s.purgedAt == null &&
        s.folderId === null &&
        s.previousFolderId === folderId,
    );

    if (toReattach.length > 0) {
      await database.songs.bulkPut(
        toReattach.map((s) => ({
          ...s,
          folderId,
          previousFolderId: null,
          updatedAt: now,
          localDirty: 1,
        })),
      );
      reattachedSongCount = toReattach.length;
    }

    await database.syncKV.put({
      key: 'hasUserEdited',
      value: serializeSyncKVValue<'hasUserEdited'>(true),
    });
    restored = true;
  });

  return { restored, reattachedSongCount };
}

export async function purgeSongForever(
  songId: string,
  database: WhipleashDB = defaultDb,
  now: EpochMs = Date.now(),
): Promise<OrphanCleanupResult> {
  removeSongPendingFlushes(songId);
  const blockIds: string[] = [];
  const audioMediaIds: string[] = [];

  await database.transaction('rw', database.songs, database.syncKV, async () => {
    const song = await database.songs.get(songId);
    if (!song || song.purgedAt != null) return;
    for (const blk of song.blocks) {
      blockIds.push(blk.id);
      if (isAudioBlock(blk)) {
        audioMediaIds.push(blk.mediaId);
      }
    }
    await database.songs.put(toPurgedSongRecord(song, now));
    await database.syncKV.put({
      key: 'hasUserEdited',
      value: serializeSyncKVValue<'hasUserEdited'>(true),
    });
  });

  if (blockIds.length > 0) {
    pruneCollapsedBlockIds(blockIds);
    pruneCardHeights(blockIds);
  }
  if (audioMediaIds.length > 0) {
    pruneWaveformPeaks(audioMediaIds);
    pruneStemMixPrefs(audioMediaIds);
    await pruneCachedStems(audioMediaIds);
  }
  pruneAutoScrollSpeeds([songId]);
  pruneTemplateLookupPending([songId]);
  await pruneLocalOnlySongIds([songId], database);

  return cleanupUnusedLocalMedia(database);
}

export async function purgeFolderForever(
  folderId: string,
  database: WhipleashDB = defaultDb,
  now: EpochMs = Date.now(),
): Promise<OrphanCleanupResult> {
  await database.transaction('rw', database.folders, database.syncKV, async () => {
    const folder = await database.folders.get(folderId);
    if (!folder || folder.purgedAt != null) return;
    await database.folders.put(toPurgedFolderRecord(folder, now));
    await database.syncKV.put({
      key: 'hasUserEdited',
      value: serializeSyncKVValue<'hasUserEdited'>(true),
    });
  });

  return cleanupUnusedLocalMedia(database);
}

export async function emptyBin(
  database: WhipleashDB = defaultDb,
  now: EpochMs = Date.now(),
): Promise<{ purgedSongs: number; purgedFolders: number; cleanup: OrphanCleanupResult }> {
  const blockIds: string[] = [];
  const audioMediaIds: string[] = [];
  const purgedSongIds: string[] = [];
  let purgedSongs = 0;
  let purgedFolders = 0;

  await database.transaction('rw', database.songs, database.folders, database.syncKV, async () => {
    const [allSongs, allFolders] = await Promise.all([
      database.songs.toArray(),
      database.folders.toArray(),
    ]);

    const binnedSongs = allSongs.filter((s) => s.deletedAt !== null && s.purgedAt == null);
    const binnedFolders = allFolders.filter((f) => f.deletedAt !== null && f.purgedAt == null);

    if (binnedSongs.length > 0) {
      for (const song of binnedSongs) {
        removeSongPendingFlushes(song.id);
        purgedSongIds.push(song.id);
        for (const blk of song.blocks) {
          blockIds.push(blk.id);
          if (isAudioBlock(blk)) {
            audioMediaIds.push(blk.mediaId);
          }
        }
      }
      await database.songs.bulkPut(binnedSongs.map((s) => toPurgedSongRecord(s, now)));
      purgedSongs = binnedSongs.length;
    }

    if (binnedFolders.length > 0) {
      await database.folders.bulkPut(binnedFolders.map((f) => toPurgedFolderRecord(f, now)));
      purgedFolders = binnedFolders.length;
    }

    if (purgedSongs > 0 || purgedFolders > 0) {
      await database.syncKV.put({
        key: 'hasUserEdited',
        value: serializeSyncKVValue<'hasUserEdited'>(true),
      });
    }
  });

  if (blockIds.length > 0) {
    pruneCollapsedBlockIds(blockIds);
    pruneCardHeights(blockIds);
  }
  if (purgedSongIds.length > 0) {
    pruneAutoScrollSpeeds(purgedSongIds);
    pruneTemplateLookupPending(purgedSongIds);
    await pruneLocalOnlySongIds(purgedSongIds, database);
  }
  if (audioMediaIds.length > 0) {
    pruneWaveformPeaks(audioMediaIds);
    pruneStemMixPrefs(audioMediaIds);
    await pruneCachedStems(audioMediaIds);
  }

  const cleanup = await cleanupUnusedLocalMedia(database);
  return { purgedSongs, purgedFolders, cleanup };
}
