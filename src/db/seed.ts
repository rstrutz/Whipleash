import { db as defaultDb, type WhipleashDB } from './index';
import {
  buildDemoPackEntities,
  DEMO_MEDIA_ASSETS,
  getDemoMediaAssetSpec,
  isDemoMediaId,
} from './demoPack';
import { replayPendingSongFlushes } from './mutations';
import { toPurgedFolderRecord, toPurgedSongRecord } from './mutations/bin';
import { removeSongPendingFlushes } from './mutations/wal';
import {
  isMediaBlock,
  type EpochMs,
  type Folder,
  type MediaBlobRecord,
  type Setlist,
  type Song,
} from './schema';
import { getSyncKV, serializeSyncKVValue } from './syncKV';
import { pruneCollapsedBlockIds } from '../hooks/useCollapsedBlocks';
import { pruneStemMixPrefs } from '../utils/stemMixPrefs';
import { pruneCachedStems } from '../utils/stemStorage';
import { pruneTemplateLookupPending } from '../utils/templateLookupPending';
import { audioCoordinator } from '../utils/audioCoordinator';

let seedPromise: Promise<void> | null = null;
let hydratePromise: Promise<HydrateDemoMediaResult> | null = null;

export interface SeedOptions {
  database?: WhipleashDB;
  fetchImpl?: typeof fetch;
  now?: () => EpochMs;
}

export interface HydrateDemoMediaResult {
  hydratedCount: number;
  missingCount: number;
}

export interface ClearDemoContentResult {
  hardDeletedSongs: number;
  hardDeletedFolders: number;
  hardDeletedSetlists: number;
  tombstonedSongs: number;
  tombstonedFolders: number;
  tombstonedSetlists: number;
  removedMediaCount: number;
  hadSyncedItems: boolean;
}

export interface RestoreDemoContentResult {
  restoredSongs: number;
  restoredFolders: number;
  restoredSetlists: number;
  hydratedMediaCount: number;
  offlineMediaPending: number;
}

async function fetchDemoAssetBuffers(
  mediaIds: readonly string[],
  fetchImpl?: typeof fetch,
): Promise<Map<string, ArrayBuffer>> {
  const results = new Map<string, ArrayBuffer>();
  const resolvedFetch =
    fetchImpl ?? (typeof globalThis.fetch === 'function' ? globalThis.fetch.bind(globalThis) : null);

  if (!resolvedFetch) {
    return results;
  }

  if (!fetchImpl && typeof navigator !== 'undefined' && navigator.onLine === false) {
    return results;
  }

  await Promise.allSettled(
    mediaIds.map(async (mediaId) => {
      const spec = getDemoMediaAssetSpec(mediaId);
      if (!spec) return;
      try {
        const res = await resolvedFetch(spec.publicPath, { cache: 'no-cache' });
        if (!res.ok) return;
        const buf = await res.arrayBuffer();
        if (buf.byteLength > 0) {
          results.set(mediaId, buf);
        }
      } catch {
        // Offline or network unreachable — leave blob unfetched cleanly
      }
    }),
  );

  return results;
}

export function ensureSeeded(): Promise<void> {
  if (!seedPromise) {
    seedPromise = runSeed().catch((err) => {
      seedPromise = null;
      throw err;
    });
  }
  return seedPromise;
}

export async function runSeed(options: SeedOptions = {}): Promise<void> {
  const database = options.database ?? defaultDb;
  const nowFn = options.now ?? (() => Date.now());

  const existingMarker = await getSyncKV('seeded', database);
  if (existingMarker === undefined) {
    const [folderCount, songCount, setlistCount] = await Promise.all([
      database.folders.count(),
      database.songs.count(),
      database.setlists.count(),
    ]);

    const shouldSeedPack = folderCount === 0 && songCount === 0 && setlistCount === 0;

    // Fetch public/demo-assets/* BEFORE opening IndexedDB transaction (never hold IDB tx across network I/O)
    const fetchedBuffers = shouldSeedPack
      ? await fetchDemoAssetBuffers(
          DEMO_MEDIA_ASSETS.map((a) => a.mediaId),
          options.fetchImpl,
        )
      : new Map<string, ArrayBuffer>();

    const fetchedSizes = new Map<string, number>();
    for (const [mediaId, buf] of fetchedBuffers.entries()) {
      fetchedSizes.set(mediaId, buf.byteLength);
    }

    await database.transaction(
      'rw',
      [
        database.folders,
        database.songs,
        database.setlists,
        database.mediaMeta,
        database.mediaBlobs,
        database.syncKV,
      ],
      async () => {
        const markerInside = await getSyncKV('seeded', database);
        if (markerInside !== undefined) {
          return;
        }

        const [fCount, sCount, slCount] = await Promise.all([
          database.folders.count(),
          database.songs.count(),
          database.setlists.count(),
        ]);

        const now = nowFn();

        if (fCount === 0 && sCount === 0 && slCount === 0) {
          const pack = buildDemoPackEntities(now, fetchedSizes);
          await database.folders.bulkPut(pack.folders);
          await database.songs.bulkPut(pack.songs);
          await database.setlists.bulkPut(pack.setlists);
          await database.mediaMeta.bulkPut(pack.mediaMeta);

          if (fetchedBuffers.size > 0) {
            const blobs: MediaBlobRecord[] = [];
            for (const [mediaId, data] of fetchedBuffers.entries()) {
              blobs.push({ mediaId, data });
            }
            await database.mediaBlobs.bulkPut(blobs);
          }
        }

        await database.syncKV.put({
          key: 'seeded',
          value: serializeSyncKVValue<'seeded'>(now),
        });
      },
    );
  }

  if (database === defaultDb) {
    await replayPendingSongFlushes();
  }
}

/**
 * Self-heals unfetched `sample-media-*` blobs on the next online visit without
 * ever calling `mediaBlobs.toArray()` (uses `primaryKeys()` only).
 */
export async function hydrateMissingDemoMedia(
  options: SeedOptions = {},
): Promise<HydrateDemoMediaResult> {
  const database = options.database ?? defaultDb;

  const run = async (): Promise<HydrateDemoMediaResult> => {
    const [songs, existingBlobKeys] = await Promise.all([
      database.songs.toArray(),
      database.mediaBlobs.toCollection().primaryKeys() as Promise<string[]>,
    ]);

    const existingBlobSet = new Set(existingBlobKeys);
    const neededDemoMediaIds = new Set<string>();

    for (const song of songs) {
      if (song.purgedAt != null) continue;
      if (song.coverMediaId && isDemoMediaId(song.coverMediaId) && !existingBlobSet.has(song.coverMediaId)) {
        neededDemoMediaIds.add(song.coverMediaId);
      }
      for (const blk of song.blocks) {
        if (isMediaBlock(blk) && isDemoMediaId(blk.mediaId) && !existingBlobSet.has(blk.mediaId)) {
          neededDemoMediaIds.add(blk.mediaId);
        }
      }
    }

    if (neededDemoMediaIds.size === 0) {
      return { hydratedCount: 0, missingCount: 0 };
    }

    const idsToFetch = Array.from(neededDemoMediaIds);
    const fetched = await fetchDemoAssetBuffers(idsToFetch, options.fetchImpl);

    if (fetched.size === 0) {
      return { hydratedCount: 0, missingCount: idsToFetch.length };
    }

    let hydratedCount = 0;

    await database.transaction(
      'rw',
      [database.songs, database.mediaMeta, database.mediaBlobs],
      async () => {
        // Re-verify still referenced by active/binned songs so a concurrent Clear Demo Content stays clean
        const currentSongs = await database.songs.toArray();
        const stillReferenced = new Set<string>();
        for (const song of currentSongs) {
          if (song.purgedAt != null) continue;
          if (song.coverMediaId) stillReferenced.add(song.coverMediaId);
          for (const blk of song.blocks) {
            if (isMediaBlock(blk)) stillReferenced.add(blk.mediaId);
          }
        }

        for (const [mediaId, data] of fetched.entries()) {
          if (!stillReferenced.has(mediaId)) continue;
          const spec = getDemoMediaAssetSpec(mediaId);
          const existingMeta = await database.mediaMeta.get(mediaId);

          await database.mediaBlobs.put({ mediaId, data });
          if (existingMeta) {
            await database.mediaMeta.update(mediaId, { size: data.byteLength });
          } else if (spec) {
            await database.mediaMeta.put({
              mediaId,
              name: spec.fileName,
              mimeType: spec.mimeType,
              size: data.byteLength,
              syncStatus: 'local-only',
            });
          }
          hydratedCount += 1;
        }
      },
    );

    return {
      hydratedCount,
      missingCount: Math.max(0, idsToFetch.length - hydratedCount),
    };
  };

  if (database === defaultDb && !options.fetchImpl) {
    if (!hydratePromise) {
      hydratePromise = run().finally(() => {
        hydratePromise = null;
      });
    }
    return hydratePromise;
  }

  return run();
}

/**
 * Checks whether any active or recoverable `isSample` entity has already been
 * synced to cloud (present in `syncKV['syncRemoteIndex']`), so UI can warn
 * before emitting cloud tombstones.
 */
export async function hasSyncedDemoContent(
  database: WhipleashDB = defaultDb,
): Promise<boolean> {
  const [folders, songs, setlists, remoteIndex] = await Promise.all([
    database.folders.toArray(),
    database.songs.toArray(),
    database.setlists.toArray(),
    getSyncKV('syncRemoteIndex', database),
  ]);

  if (!remoteIndex) return false;

  const syncedFolder = folders.some(
    (f) => f.isSample === true && f.purgedAt == null && Boolean(remoteIndex.folders?.[f.id]),
  );
  const syncedSong = songs.some(
    (s) => s.isSample === true && s.purgedAt == null && Boolean(remoteIndex.songs?.[s.id]),
  );
  const syncedSetlist = setlists.some(
    (sl) =>
      sl.isSample === true && sl.deletedAt === null && Boolean(remoteIndex.setlists?.[sl.id]),
  );

  return syncedFolder || syncedSong || syncedSetlist;
}

/**
 * Watertight Demo Content Cleanup:
 * - Pure-local `isSample` items + their `sample-*` media are HARD-DELETED straight
 *   from Dexie (skipping Bin, leaving zero tombstone stubs).
 * - Synced `isSample` items (present in `syncKV['syncRemoteIndex']`) emit compact
 *   `purgedAt` stubs for Songs & Folders (`localDirty: 1`) and `deletedAt` tombstones
 *   ONLY for Setlists (NEVER `purgedAt` on Setlists).
 * - Preserves all user-created items (safely unfiling any user song placed inside a
 *   cleared demo folder).
 * - Zero `mediaBlobs.toArray()` (uses `primaryKeys()` only).
 */
export async function clearDemoContent(
  options: { database?: WhipleashDB; now?: () => EpochMs } = {},
): Promise<ClearDemoContentResult> {
  const database = options.database ?? defaultDb;
  const now = (options.now ?? (() => Date.now()))();

  if (database === defaultDb) {
    audioCoordinator.pauseChannel('media');
  }

  const blockIdsToPrune: string[] = [];
  const clearedSongIds: string[] = [];
  const removedMediaIds: string[] = [];

  const result: ClearDemoContentResult = {
    hardDeletedSongs: 0,
    hardDeletedFolders: 0,
    hardDeletedSetlists: 0,
    tombstonedSongs: 0,
    tombstonedFolders: 0,
    tombstonedSetlists: 0,
    removedMediaCount: 0,
    hadSyncedItems: false,
  };

  await database.transaction(
    'rw',
    [
      database.folders,
      database.songs,
      database.setlists,
      database.mediaMeta,
      database.mediaBlobs,
      database.syncKV,
    ],
    async () => {
      const [allFolders, allSongs, allSetlists, remoteIndex] = await Promise.all([
        database.folders.toArray(),
        database.songs.toArray(),
        database.setlists.toArray(),
        getSyncKV('syncRemoteIndex', database),
      ]);

      const pureLocalFolderIds: string[] = [];
      const syncedFoldersToPurge: Folder[] = [];
      const clearedFolderIdSet = new Set<string>();

      for (const folder of allFolders) {
        if (folder.isSample !== true || folder.purgedAt != null) continue;
        clearedFolderIdSet.add(folder.id);
        const isSynced = Boolean(remoteIndex?.folders?.[folder.id]);
        if (isSynced) {
          syncedFoldersToPurge.push(toPurgedFolderRecord(folder, now));
        } else {
          pureLocalFolderIds.push(folder.id);
        }
      }

      const pureLocalSongIds: string[] = [];
      const syncedSongsToPurge: Song[] = [];
      const clearedSongIdSet = new Set<string>();
      const sampleReferencedMediaIds = new Set<string>();

      for (const song of allSongs) {
        if (song.isSample !== true || song.purgedAt != null) continue;
        clearedSongIdSet.add(song.id);
        clearedSongIds.push(song.id);

        if (song.coverMediaId) {
          sampleReferencedMediaIds.add(song.coverMediaId);
        }
        for (const blk of song.blocks) {
          blockIdsToPrune.push(blk.id);
          if (isMediaBlock(blk)) {
            sampleReferencedMediaIds.add(blk.mediaId);
          }
        }

        const isSynced = Boolean(remoteIndex?.songs?.[song.id]);
        if (isSynced) {
          syncedSongsToPurge.push(toPurgedSongRecord(song, now));
        } else {
          pureLocalSongIds.push(song.id);
        }
      }

      const pureLocalSetlistIds: string[] = [];
      const syncedSetlistsToDelete: Setlist[] = [];

      for (const setlist of allSetlists) {
        if (setlist.isSample !== true || setlist.deletedAt !== null) continue;
        const isSynced = Boolean(remoteIndex?.setlists?.[setlist.id]);
        if (isSynced) {
          // Setlists use `deletedAt` tombstones ONLY — NEVER `purgedAt`
          const tombstoned: Setlist = {
            id: setlist.id,
            name: setlist.name,
            items: setlist.items,
            isSample: setlist.isSample,
            updatedAt: now,
            deletedAt: now,
            localDirty: 1,
          };
          syncedSetlistsToDelete.push(tombstoned);
        } else {
          pureLocalSetlistIds.push(setlist.id);
        }
      }

      // Safely unfile any non-sample song placed inside a cleared sample folder
      const userSongsToUnfile: Song[] = [];
      if (clearedFolderIdSet.size > 0) {
        for (const song of allSongs) {
          if (clearedSongIdSet.has(song.id) || song.purgedAt != null) continue;
          const needsFolderClear =
            song.folderId !== null && clearedFolderIdSet.has(song.folderId);
          const needsPrevClear =
            song.previousFolderId != null && clearedFolderIdSet.has(song.previousFolderId);
          if (needsFolderClear || needsPrevClear) {
            userSongsToUnfile.push({
              ...song,
              folderId: needsFolderClear ? null : song.folderId,
              previousFolderId: needsPrevClear ? null : song.previousFolderId,
              updatedAt: now,
              localDirty: 1,
            });
          }
        }
      }

      if (pureLocalFolderIds.length > 0) {
        await database.folders.bulkDelete(pureLocalFolderIds);
      }
      if (syncedFoldersToPurge.length > 0) {
        await database.folders.bulkPut(syncedFoldersToPurge);
      }

      if (pureLocalSongIds.length > 0) {
        await database.songs.bulkDelete(pureLocalSongIds);
      }
      if (syncedSongsToPurge.length > 0) {
        await database.songs.bulkPut(syncedSongsToPurge);
      }
      if (userSongsToUnfile.length > 0) {
        await database.songs.bulkPut(userSongsToUnfile);
      }

      if (pureLocalSetlistIds.length > 0) {
        await database.setlists.bulkDelete(pureLocalSetlistIds);
      }
      if (syncedSetlistsToDelete.length > 0) {
        await database.setlists.bulkPut(syncedSetlistsToDelete);
      }

      // Compute remaining live media refs across surviving non-purged songs
      const remainingSongs = await database.songs.toArray();
      const remainingLiveMediaIds = new Set<string>();
      for (const song of remainingSongs) {
        if (song.purgedAt != null) continue;
        if (song.coverMediaId) remainingLiveMediaIds.add(song.coverMediaId);
        for (const blk of song.blocks) {
          if (isMediaBlock(blk)) remainingLiveMediaIds.add(blk.mediaId);
        }
      }

      // Remove unreferenced sample-* media using primaryKeys() only (Guardrail #2)
      const [allBlobKeys, allMetas] = await Promise.all([
        database.mediaBlobs.toCollection().primaryKeys() as Promise<string[]>,
        database.mediaMeta.toArray(),
      ]);

      const mediaIdsToRemove = new Set<string>();
      for (const key of allBlobKeys) {
        if (
          (key.startsWith('sample-') || sampleReferencedMediaIds.has(key)) &&
          !remainingLiveMediaIds.has(key)
        ) {
          mediaIdsToRemove.add(key);
        }
      }
      for (const meta of allMetas) {
        if (
          (meta.mediaId.startsWith('sample-') || sampleReferencedMediaIds.has(meta.mediaId)) &&
          !remainingLiveMediaIds.has(meta.mediaId)
        ) {
          mediaIdsToRemove.add(meta.mediaId);
        }
      }

      const removeList = Array.from(mediaIdsToRemove);
      if (removeList.length > 0) {
        removedMediaIds.push(...removeList);
        await database.mediaBlobs.bulkDelete(removeList);
        await database.mediaMeta.bulkDelete(removeList);
      }

      const emittedTombstones =
        syncedFoldersToPurge.length +
        syncedSongsToPurge.length +
        syncedSetlistsToDelete.length;

      if (emittedTombstones > 0 || userSongsToUnfile.length > 0) {
        await database.syncKV.put({
          key: 'hasUserEdited',
          value: serializeSyncKVValue<'hasUserEdited'>(true),
        });
      }

      result.hardDeletedFolders = pureLocalFolderIds.length;
      result.hardDeletedSongs = pureLocalSongIds.length;
      result.hardDeletedSetlists = pureLocalSetlistIds.length;
      result.tombstonedFolders = syncedFoldersToPurge.length;
      result.tombstonedSongs = syncedSongsToPurge.length;
      result.tombstonedSetlists = syncedSetlistsToDelete.length;
      result.removedMediaCount = removeList.length;
      result.hadSyncedItems = emittedTombstones > 0;
    },
  );

  for (const songId of clearedSongIds) {
    removeSongPendingFlushes(songId);
  }
  if (clearedSongIds.length > 0) {
    pruneTemplateLookupPending(clearedSongIds);
  }
  if (blockIdsToPrune.length > 0) {
    pruneCollapsedBlockIds(blockIdsToPrune);
  }
  if (removedMediaIds.length > 0) {
    pruneStemMixPrefs(removedMediaIds);
    await pruneCachedStems(removedMediaIds);
  }

  return result;
}

/**
 * Restores the complete V2.0 Demo Pack cleanly (creating missing items or
 * reviving cleared/purged deterministic `sample-*` items) and hydrates demo media
 * when online. Never throws offline.
 */
export async function restoreDemoContent(
  options: SeedOptions = {},
): Promise<RestoreDemoContentResult> {
  const database = options.database ?? defaultDb;
  const now = (options.now ?? (() => Date.now()))();

  const fetchedBuffers = await fetchDemoAssetBuffers(
    DEMO_MEDIA_ASSETS.map((a) => a.mediaId),
    options.fetchImpl,
  );
  const fetchedSizes = new Map<string, number>();
  for (const [mediaId, buf] of fetchedBuffers.entries()) {
    fetchedSizes.set(mediaId, buf.byteLength);
  }

  let restoredFolders = 0;
  let restoredSongs = 0;
  let restoredSetlists = 0;

  await database.transaction(
    'rw',
    [
      database.folders,
      database.songs,
      database.setlists,
      database.mediaMeta,
      database.mediaBlobs,
      database.syncKV,
    ],
    async () => {
      const remoteIndex = await getSyncKV('syncRemoteIndex', database);
      const dirtyOverrides = {
        folders: new Set(Object.keys(remoteIndex?.folders ?? {})),
        songs: new Set(Object.keys(remoteIndex?.songs ?? {})),
        setlists: new Set(Object.keys(remoteIndex?.setlists ?? {})),
      };

      const pack = buildDemoPackEntities(now, fetchedSizes, dirtyOverrides);

      // Remove any obsolete legacy isSample items (e.g. from prior versions) not in the current pack
      const currentFolderIds = new Set(pack.folders.map((f) => f.id));
      const currentSongIds = new Set(pack.songs.map((s) => s.id));
      const currentSetlistIds = new Set(pack.setlists.map((sl) => sl.id));
      const [existingFolders, existingSongs, existingSetlists] = await Promise.all([
        database.folders.toArray(),
        database.songs.toArray(),
        database.setlists.toArray(),
      ]);
      const staleFolderIds = existingFolders
        .filter((f) => f.isSample === true && !currentFolderIds.has(f.id))
        .map((f) => f.id);
      const staleSongIds = existingSongs
        .filter((s) => s.isSample === true && !currentSongIds.has(s.id))
        .map((s) => s.id);
      const staleSetlistIds = existingSetlists
        .filter((sl) => sl.isSample === true && !currentSetlistIds.has(sl.id))
        .map((sl) => sl.id);
      if (staleFolderIds.length > 0) await database.folders.bulkDelete(staleFolderIds);
      if (staleSongIds.length > 0) await database.songs.bulkDelete(staleSongIds);
      if (staleSetlistIds.length > 0) await database.setlists.bulkDelete(staleSetlistIds);

      await database.folders.bulkPut(pack.folders);
      await database.songs.bulkPut(pack.songs);
      await database.setlists.bulkPut(pack.setlists);
      await database.mediaMeta.bulkPut(pack.mediaMeta);

      if (fetchedBuffers.size > 0) {
        const blobs: MediaBlobRecord[] = [];
        for (const [mediaId, data] of fetchedBuffers.entries()) {
          blobs.push({ mediaId, data });
        }
        await database.mediaBlobs.bulkPut(blobs);
      }

      const existingSeeded = await getSyncKV('seeded', database);
      if (existingSeeded === undefined) {
        await database.syncKV.put({
          key: 'seeded',
          value: serializeSyncKVValue<'seeded'>(now),
        });
      }

      restoredFolders = pack.folders.length;
      restoredSongs = pack.songs.length;
      restoredSetlists = pack.setlists.length;
    },
  );

  return {
    restoredSongs,
    restoredFolders,
    restoredSetlists,
    hydratedMediaCount: fetchedBuffers.size,
    offlineMediaPending: Math.max(0, DEMO_MEDIA_ASSETS.length - fetchedBuffers.size),
  };
}
