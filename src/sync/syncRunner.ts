import { db as defaultDb, type WhipleashDB } from '../db';
import { enforceBinCap } from '../db/mutations/bin';
import { isMediaBlock, type EpochMs, type Song } from '../db/schema';
import { pruneCollapsedBlockIds } from '../hooks/useCollapsedBlocks';
import {
  getSyncKV,
  setSyncKV,
  type SyncRemoteIndexState,
} from '../db/syncKV';
import {
  SyncAuthError,
  SyncConflictError,
  SyncSchemaTooNewError,
} from './errors';
import {
  runInboxAutoIngest,
  type InboxIngestSummary,
} from './inboxIngest';
import { mergeFolders, type SyncConflictItem } from './mergeFolders';
import { mergeSetlists } from './mergeSetlists';
import { isUntouchedSampleLibrary, mergeSingleSong, toPurgedSongStub } from './mergeSongs';
import {
  getProviderRootPath,
  getSyncProvider,
  type RemoteFileMeta,
  type SyncProvider,
  type SyncProviderId,
} from './providers';
import {
  cacheRemoteMedia,
  cleanupOrphanRemoteMedia,
  uploadLocalMedia,
  type MediaSyncErrorItem,
} from './syncMedia';
import {
  parseJsonArrayBuffer,
  serializeFoldersEnvelope,
  serializeSetlistsEnvelope,
  serializeSongEnvelope,
  toRemoteSongDTO,
  validateFoldersEnvelope,
  validateSetlistsEnvelope,
  validateSongEnvelope,
  type RemoteSongDTO,
} from './validators';

export type { SyncConflictItem, MediaSyncErrorItem, InboxIngestSummary };

export const SYNC_LOCK_NAME = 'whipleash-sync';
export const SYNC_CHANNEL_NAME = 'whipleash-sync';
export const SONG_DOWNLOAD_CONCURRENCY = 4;

const TAB_ID =
  typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `tab-${Math.random().toString(36).slice(2)}`;

export type SyncBroadcastMessage =
  | { type: 'SYNC_STARTED'; tabId: string; provider: SyncProviderId; at: number }
  | {
      type: 'SYNC_COMPLETED';
      tabId: string;
      provider: SyncProviderId;
      completedAt: number;
      status: SyncRunResult['status'];
    }
  | { type: 'ACCOUNT_RESET'; tabId: string; at: number };

export function broadcastSyncMessage(
  payload:
    | { type: 'SYNC_STARTED'; provider: SyncProviderId; at?: number }
    | {
        type: 'SYNC_COMPLETED';
        provider: SyncProviderId;
        completedAt: number;
        status: SyncRunResult['status'];
      }
    | { type: 'ACCOUNT_RESET'; at?: number },
): void {
  if (typeof BroadcastChannel === 'undefined') return;
  try {
    const channel = new BroadcastChannel(SYNC_CHANNEL_NAME);
    const message: SyncBroadcastMessage =
      payload.type === 'SYNC_STARTED'
        ? {
            type: 'SYNC_STARTED',
            tabId: TAB_ID,
            provider: payload.provider,
            at: payload.at ?? Date.now(),
          }
        : payload.type === 'SYNC_COMPLETED'
          ? {
              type: 'SYNC_COMPLETED',
              tabId: TAB_ID,
              provider: payload.provider,
              completedAt: payload.completedAt,
              status: payload.status,
            }
          : {
              type: 'ACCOUNT_RESET',
              tabId: TAB_ID,
              at: payload.at ?? Date.now(),
            };
    channel.postMessage(message);
    channel.close();
  } catch {
    // Ignore restricted BroadcastChannel environments
  }
}

export function subscribeSyncChannel(
  listener: (message: SyncBroadcastMessage) => void,
): () => void {
  if (typeof BroadcastChannel === 'undefined') {
    return () => {};
  }
  try {
    const channel = new BroadcastChannel(SYNC_CHANNEL_NAME);
    const onMessage = (event: MessageEvent<unknown>) => {
      const data = event.data as SyncBroadcastMessage | undefined;
      if (!data || typeof data !== 'object' || !('type' in data)) return;
      if (data.tabId === TAB_ID) return; // Only react to messages from OTHER tabs
      listener(data);
    };
    channel.addEventListener('message', onMessage);
    return () => {
      channel.removeEventListener('message', onMessage);
      channel.close();
    };
  } catch {
    return () => {};
  }
}

// ---------------------------------------------------------------------------
// Cross-Tab Lock (`navigator.locks` with In-Memory Fallback)
// ---------------------------------------------------------------------------

let inMemorySyncLock = false;

async function withSyncLock<T>(fn: () => Promise<T>, onBusy: () => T): Promise<T> {
  const navLocks =
    typeof navigator !== 'undefined' && 'locks' in navigator ? navigator.locks : undefined;

  if (navLocks && typeof navLocks.request === 'function') {
    return await navLocks.request(
      SYNC_LOCK_NAME,
      { ifAvailable: true },
      async (lock) => {
        if (!lock) return onBusy();
        if (inMemorySyncLock) return onBusy();
        inMemorySyncLock = true;
        try {
          return await fn();
        } finally {
          inMemorySyncLock = false;
        }
      },
    );
  }

  if (inMemorySyncLock) return onBusy();
  inMemorySyncLock = true;
  try {
    return await fn();
  } finally {
    inMemorySyncLock = false;
  }
}

// ---------------------------------------------------------------------------
// Sync Progress, Result & Pending Counts
// ---------------------------------------------------------------------------

export interface SyncProgress {
  phase:
    | 'listing'
    | 'uploading-media'
    | 'merging-meta'
    | 'merging-songs'
    | 'ingesting-inbox'
    | 'caching-media';
  label: string;
  completed?: number;
  total?: number;
}

export interface SyncRunResult {
  status: 'synced' | 'offline' | 'auth-required' | 'busy' | 'schema-too-new' | 'error';
  conflicts: SyncConflictItem[];
  uploadedMedia: number;
  downloadedMedia: number;
  skippedLargeMedia: number;
  pausedMediaRemaining: number;
  mediaErrors: MediaSyncErrorItem[];
  deletedRemoteOrphans: number;
  inboxIngest?: InboxIngestSummary;
  schemaTooNewVersion?: number;
  errorMessage?: string;
  completedAt?: number;
}

export interface RunSyncOptions {
  database?: WhipleashDB;
  provider?: SyncProvider;
  isOnline?: () => boolean;
  onProgress?: (progress: SyncProgress) => void;
  signal?: AbortSignal;
  now?: () => EpochMs;
  skipInboxIngest?: boolean;
  inboxAutoIngestEnabled?: boolean;
}

export async function hasPendingDirtyRecords(
  database: WhipleashDB = defaultDb,
): Promise<boolean> {
  return (await countPendingDirtyRecords(database)) > 0;
}

export async function countPendingDirtyRecords(
  database: WhipleashDB = defaultDb,
): Promise<number> {
  const [dirtyFolders, dirtySongs, dirtySetlists, localMedia] = await Promise.all([
    database.folders.where('localDirty').equals(1).count(),
    database.songs.where('localDirty').equals(1).count(),
    database.setlists.where('localDirty').equals(1).count(),
    database.mediaMeta.where('syncStatus').equals('local-only').count(),
  ]);
  return dirtyFolders + dirtySongs + dirtySetlists + localMedia;
}

async function runPool<T>(
  items: T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<void>,
): Promise<void> {
  if (items.length === 0) return;
  let nextIdx = 0;
  let firstFatalError: unknown = null;

  const runner = async () => {
    while (nextIdx < items.length && firstFatalError === null) {
      const idx = nextIdx;
      nextIdx += 1;
      try {
        await worker(items[idx], idx);
      } catch (err) {
        if (firstFatalError === null) {
          firstFatalError = err;
        }
        return;
      }
    }
  };

  const workers = Array.from({ length: Math.min(concurrency, items.length) }, () => runner());
  await Promise.all(workers);

  if (firstFatalError !== null) {
    throw firstFatalError;
  }
}

function emptyResult(status: SyncRunResult['status']): SyncRunResult {
  return {
    status,
    conflicts: [],
    uploadedMedia: 0,
    downloadedMedia: 0,
    skippedLargeMedia: 0,
    pausedMediaRemaining: 0,
    mediaErrors: [],
    deletedRemoteOrphans: 0,
  };
}

/**
 * Discards untouched local sample folders, songs, setlists, and sample-* media
 * blobs/meta when connecting to a non-empty cloud.
 */
async function discardUntouchedSampleLibrary(
  database: WhipleashDB,
  sampleSongMediaIds: Set<string>,
): Promise<void> {
  const allMetaRows = await database.mediaMeta.toArray();
  const sampleMediaIds = allMetaRows
    .map((m) => m.mediaId)
    .filter((id) => id.startsWith('sample-') || sampleSongMediaIds.has(id));

  await database.transaction(
    'rw',
    [
      database.folders,
      database.songs,
      database.setlists,
      database.mediaMeta,
      database.mediaBlobs,
    ],
    async () => {
      await database.folders.clear();
      await database.songs.clear();
      await database.setlists.clear();
      if (sampleMediaIds.length > 0) {
        await database.mediaMeta.bulkDelete(sampleMediaIds);
        await database.mediaBlobs.bulkDelete(sampleMediaIds);
      }
    },
  );
}

// ---------------------------------------------------------------------------
// Main Provider-Agnostic Sync Runner
// ---------------------------------------------------------------------------

export async function runSync(options: RunSyncOptions = {}): Promise<SyncRunResult> {
  const database = options.database ?? defaultDb;
  const isOnline =
    options.isOnline ??
    (() => (typeof navigator === 'undefined' ? true : navigator.onLine));
  const nowFn = options.now ?? (() => Date.now());
  const onProgress = options.onProgress;

  if (!isOnline()) {
    return emptyResult('offline');
  }

  let provider = options.provider;
  if (!provider) {
    const conn = await getSyncKV('activeConnection', database);
    if (!conn) {
      return emptyResult('auth-required');
    }
    provider = getSyncProvider(conn.provider);
  }

  const authed = await provider.isAuthenticated();
  if (!authed) {
    return emptyResult('auth-required');
  }

  const activeProvider = provider;

  return withSyncLock<SyncRunResult>(
    async () => {
      const conflicts: SyncConflictItem[] = [];
      let uploadedMedia = 0;
      let downloadedMedia = 0;
      let skippedLargeMedia = 0;
      let pausedMediaRemaining = 0;
      let deletedRemoteOrphans = 0;
      let inboxIngest: InboxIngestSummary | undefined;
      const mediaErrors: MediaSyncErrorItem[] = [];

      broadcastSyncMessage({
        type: 'SYNC_STARTED',
        provider: activeProvider.id,
        at: nowFn(),
      });

      const storedIndex = await getSyncKV('syncRemoteIndex', database);
      const remoteIndex: SyncRemoteIndexState = {
        folders: { ...(storedIndex?.folders ?? {}) },
        setlists: { ...(storedIndex?.setlists ?? {}) },
        songs: { ...(storedIndex?.songs ?? {}) },
      };

      const persistRemoteIndex = async () => {
        await setSyncKV('syncRemoteIndex', remoteIndex, database);
      };

      try {
        // 1. Single parallel listing of meta/, songs/, media/
        const rootPath = getProviderRootPath(activeProvider.id);
        onProgress?.({
          phase: 'listing',
          label: `Checking ${rootPath}…`,
        });

        const [metaFiles, songFiles, initialMediaFiles] = await Promise.all([
          activeProvider.listFiles('meta', options.signal),
          activeProvider.listFiles('songs', options.signal),
          activeProvider.listFiles('media', options.signal),
        ]);

        let remoteFoldersFile = metaFiles.find((f) => f.name === 'folders.json') ?? null;
        let remoteSetlistsFile = metaFiles.find((f) => f.name === 'setlists.json') ?? null;
        const remoteCloudIsNonEmpty =
          remoteFoldersFile !== null || remoteSetlistsFile !== null || songFiles.length > 0;

        // 2. Untouched isSample Seed Guard — works across both Dropbox & Google Drive
        if (remoteCloudIsNonEmpty) {
          const [localFoldersCheck, localSongsCheck, localSetlistsCheck, hasUserEdited] =
            await Promise.all([
              database.folders.toArray(),
              database.songs.toArray(),
              database.setlists.toArray(),
              getSyncKV('hasUserEdited', database),
            ]);

          if (
            isUntouchedSampleLibrary(
              localFoldersCheck,
              localSongsCheck,
              localSetlistsCheck,
              hasUserEdited,
            )
          ) {
            const sampleMediaIds = new Set<string>();
            for (const s of localSongsCheck) {
              if (s.coverMediaId) sampleMediaIds.add(s.coverMediaId);
              for (const blk of s.blocks) {
                if (isMediaBlock(blk)) sampleMediaIds.add(blk.mediaId);
              }
            }
            await discardUntouchedSampleLibrary(database, sampleMediaIds);
            remoteIndex.folders = {};
            remoteIndex.setlists = {};
            remoteIndex.songs = {};
          }
        }

        // 3. Upload local media BEFORE writing any song JSONs
        const uploadRes = await uploadLocalMedia(activeProvider, database, initialMediaFiles, {
          signal: options.signal,
          onProgress: (completed, total, label) =>
            onProgress?.({ phase: 'uploading-media', label, completed, total }),
        });
        uploadedMedia = uploadRes.uploadedCount;
        mediaErrors.push(...uploadRes.mediaErrors);
        const remoteMediaFiles = uploadRes.updatedRemoteFiles;

        // 4. Sync meta/folders.json (with single retry on SyncConflictError)
        onProgress?.({ phase: 'merging-meta', label: 'Syncing folders & setlists…' });

        const syncFoldersOnce = async (currentRemoteFile: RemoteFileMeta | null) => {
          const localFolders = await database.folders.toArray();
          let remoteFolders: ReturnType<typeof validateFoldersEnvelope>['folders'] = [];
          let expectedRev = currentRemoteFile?.rev;

          if (currentRemoteFile) {
            const { data, rev } = await activeProvider.readFile(
              currentRemoteFile.path,
              options.signal,
            );
            expectedRev = rev || currentRemoteFile.rev;
            const parsed = parseJsonArrayBuffer(data, currentRemoteFile.path);
            const envelope = validateFoldersEnvelope(parsed, currentRemoteFile.path);
            remoteFolders = envelope.folders;
          }

          const merged = mergeFolders(
            localFolders,
            remoteFolders,
            currentRemoteFile !== null,
            { now: nowFn() },
          );

          if (merged.needsUpload) {
            const payload = JSON.stringify(
              serializeFoldersEnvelope(merged.mergedRemoteDTOs, nowFn()),
            );
            await activeProvider.writeFile('meta/folders.json', payload, {
              contentType: 'application/json',
              expectedRev,
              signal: options.signal,
            });
          }

          if (merged.mergedLocal.length > 0) {
            await database.folders.bulkPut(merged.mergedLocal);
          }
          remoteIndex.folders = merged.updatedIndex;
          conflicts.push(...merged.conflicts);
        };

        try {
          await syncFoldersOnce(remoteFoldersFile);
        } catch (err) {
          if (err instanceof SyncConflictError) {
            const refreshedMeta = await activeProvider.listFiles('meta', options.signal);
            remoteFoldersFile = refreshedMeta.find((f) => f.name === 'folders.json') ?? null;
            await syncFoldersOnce(remoteFoldersFile);
          } else {
            throw err;
          }
        }

        // 5. Sync meta/setlists.json (with single retry on SyncConflictError)
        const syncSetlistsOnce = async (currentRemoteFile: RemoteFileMeta | null) => {
          const localSetlists = await database.setlists.toArray();
          let remoteSetlists: ReturnType<typeof validateSetlistsEnvelope>['setlists'] = [];
          let expectedRev = currentRemoteFile?.rev;

          if (currentRemoteFile) {
            const { data, rev } = await activeProvider.readFile(
              currentRemoteFile.path,
              options.signal,
            );
            expectedRev = rev || currentRemoteFile.rev;
            const parsed = parseJsonArrayBuffer(data, currentRemoteFile.path);
            const envelope = validateSetlistsEnvelope(parsed, currentRemoteFile.path);
            remoteSetlists = envelope.setlists;
          }

          const merged = mergeSetlists(
            localSetlists,
            remoteSetlists,
            remoteIndex.setlists ?? {},
            currentRemoteFile !== null,
            { now: nowFn() },
          );

          if (merged.needsUpload) {
            const payload = JSON.stringify(
              serializeSetlistsEnvelope(merged.mergedRemoteDTOs, nowFn()),
            );
            await activeProvider.writeFile('meta/setlists.json', payload, {
              contentType: 'application/json',
              expectedRev,
              signal: options.signal,
            });
          }

          if (merged.mergedLocal.length > 0) {
            await database.setlists.bulkPut(merged.mergedLocal);
          }
          remoteIndex.setlists = merged.updatedIndex;
          conflicts.push(...merged.conflicts);
        };

        try {
          await syncSetlistsOnce(remoteSetlistsFile);
        } catch (err) {
          if (err instanceof SyncConflictError) {
            const refreshedMeta = await activeProvider.listFiles('meta', options.signal);
            remoteSetlistsFile = refreshedMeta.find((f) => f.name === 'setlists.json') ?? null;
            await syncSetlistsOnce(remoteSetlistsFile);
          } else {
            throw err;
          }
        }

        // 6. Songs Incremental Diff + Bounded Concurrency Pool (max 4 parallel)
        onProgress?.({ phase: 'merging-songs', label: 'Syncing songs…' });

        const localSongs = await database.songs.toArray();
        const localSongMap = new Map(localSongs.map((s) => [s.id, s]));

        const remoteSongFileMap = new Map<string, RemoteFileMeta>();
        for (const sf of songFiles) {
          if (sf.name.endsWith('.json') && sf.name.length > '.json'.length) {
            const songId = sf.name.slice(0, -'.json'.length);
            remoteSongFileMap.set(songId, sf);
          }
        }

        const allSongIds = Array.from(
          new Set([...localSongMap.keys(), ...remoteSongFileMap.keys()]),
        );

        const downloadAndMergeSong = async (
          songId: string,
          remoteFile: RemoteFileMeta | undefined,
          attempt: number,
        ): Promise<void> => {
          const currentLocal = await database.songs.get(songId);
          const cachedIndex = remoteIndex.songs?.[songId];
          const baseUpdatedAt = cachedIndex?.updatedAt ?? null;
          const remotePath = `songs/${songId}.json`;

          // Case A: Local only -> upload brand new song JSON
          if (currentLocal && !remoteFile) {
            const decision = mergeSingleSong(currentLocal, undefined, baseUpdatedAt, {
              now: nowFn(),
            });
            if (decision.uploadOriginal) {
              try {
                const written = await activeProvider.writeFile(
                  remotePath,
                  JSON.stringify(serializeSongEnvelope(decision.uploadOriginal)),
                  { contentType: 'application/json', signal: options.signal },
                );
                if (decision.localToPut.length > 0) {
                  await database.songs.bulkPut(decision.localToPut);
                }
                remoteIndex.songs![songId] = {
                  updatedAt: decision.uploadOriginal.updatedAt,
                  remoteRev: written.rev,
                  remoteModifiedTime: written.modifiedTime,
                };
              } catch (err) {
                if (err instanceof SyncConflictError && attempt === 0) {
                  const refreshed = await activeProvider.listFiles('songs', options.signal);
                  const found = refreshed.find((f) => f.name === `${songId}.json`);
                  await downloadAndMergeSong(songId, found, 1);
                  return;
                }
                throw err;
              }
            }
            return;
          }

          // Case B: Unchanged remote + local dirty -> fast-path upload without redundant download
          const remoteUnchangedSinceIndex =
            Boolean(remoteFile) &&
            Boolean(cachedIndex?.remoteRev) &&
            cachedIndex?.remoteRev === remoteFile?.rev;

          if (currentLocal && remoteFile && currentLocal.localDirty === 1 && remoteUnchangedSinceIndex) {
            const dto =
              currentLocal.purgedAt != null
                ? toPurgedSongStub(currentLocal, nowFn())
                : toRemoteSongDTO(currentLocal);
            try {
              const written = await activeProvider.writeFile(
                remotePath,
                JSON.stringify(serializeSongEnvelope(dto)),
                {
                  contentType: 'application/json',
                  expectedRev: remoteFile.rev,
                  signal: options.signal,
                },
              );
              if (currentLocal.purgedAt != null) {
                await database.songs.put({ ...dto, localDirty: 0 });
              } else {
                await database.songs.update(songId, { localDirty: 0 });
              }
              remoteIndex.songs![songId] = {
                updatedAt: dto.updatedAt,
                remoteRev: written.rev,
                remoteModifiedTime: written.modifiedTime,
              };
              return;
            } catch (err) {
              if (err instanceof SyncConflictError && attempt === 0) {
                // Fall through to full read + 3-way merge + single retry
              } else {
                throw err;
              }
            }
          }

          // Case C: Remote exists & needs download/validation/3-way merge
          if (!remoteFile) return;

          const { data, rev } = await activeProvider.readFile(remoteFile.path, options.signal);
          const actualRev = rev || remoteFile.rev;
          const parsed = parseJsonArrayBuffer(data, remoteFile.path);
          const envelope = validateSongEnvelope(parsed, remoteFile.path);
          const remoteSong: RemoteSongDTO = envelope.song;

          const decision = mergeSingleSong(currentLocal, remoteSong, baseUpdatedAt, {
            now: nowFn(),
          });

          if (decision.localToPut.length > 0) {
            // If a local song was replaced by a remote purgedAt stub, prune its collapsedBlocks entries
            if (currentLocal && currentLocal.blocks.length > 0) {
              const nextOriginal = decision.localToPut.find((s) => s.id === currentLocal.id);
              if (nextOriginal?.purgedAt != null) {
                pruneCollapsedBlockIds(currentLocal.blocks.map((b) => b.id));
              }
            }
            await database.songs.bulkPut(decision.localToPut);
          }

          // Upload original if local won / purged
          if (decision.uploadOriginal) {
            try {
              const written = await activeProvider.writeFile(
                remotePath,
                JSON.stringify(serializeSongEnvelope(decision.uploadOriginal)),
                {
                  contentType: 'application/json',
                  expectedRev: actualRev,
                  signal: options.signal,
                },
              );
              remoteIndex.songs![songId] = {
                updatedAt: decision.uploadOriginal.updatedAt,
                remoteRev: written.rev,
                remoteModifiedTime: written.modifiedTime,
              };
            } catch (err) {
              if (err instanceof SyncConflictError && attempt === 0) {
                await downloadAndMergeSong(
                  songId,
                  { ...remoteFile, rev: '' },
                  1,
                );
                return;
              }
              throw err;
            }
          } else {
            remoteIndex.songs![songId] = {
              updatedAt: remoteSong.updatedAt,
              remoteRev: actualRev,
              remoteModifiedTime: remoteFile.modifiedTime,
            };
          }

          // Upload newly minted Conflict Copy if any
          if (decision.uploadConflictCopy) {
            const copy = decision.uploadConflictCopy;
            const writtenCopy = await activeProvider.writeFile(
              `songs/${copy.id}.json`,
              JSON.stringify(serializeSongEnvelope(copy)),
              { contentType: 'application/json', signal: options.signal },
            );
            await database.songs.update(copy.id, { localDirty: 0 });
            remoteIndex.songs![copy.id] = {
              updatedAt: copy.updatedAt,
              remoteRev: writtenCopy.rev,
              remoteModifiedTime: writtenCopy.modifiedTime,
            };
          }

          if (decision.conflict) {
            conflicts.push(decision.conflict);
          }
        };

        // Incremental filter: SKIP unchanged songs with ZERO readFile() calls
        const songsToProcess: Array<{ songId: string; remoteFile?: RemoteFileMeta }> = [];
        for (const songId of allSongIds) {
          const local: Song | undefined = localSongMap.get(songId);
          const remoteFile = remoteSongFileMap.get(songId);
          const cached = remoteIndex.songs?.[songId];

          if (local && remoteFile && local.localDirty === 0 && cached) {
            const revMatches = Boolean(cached.remoteRev) && cached.remoteRev === remoteFile.rev;
            const modMatches =
              !cached.remoteRev &&
              Boolean(cached.remoteModifiedTime) &&
              cached.remoteModifiedTime === remoteFile.modifiedTime;

            if (revMatches || modMatches) {
              continue; // Zero readFile() calls!
            }
          }

          songsToProcess.push({ songId, remoteFile });
        }

        let processedSongs = 0;
        await runPool(songsToProcess, SONG_DOWNLOAD_CONCURRENCY, async ({ songId, remoteFile }) => {
          await downloadAndMergeSong(songId, remoteFile, 0);
          processedSongs += 1;
          onProgress?.({
            phase: 'merging-songs',
            label: `Syncing songs (${processedSongs} / ${songsToProcess.length})…`,
            completed: processedSongs,
            total: songsToProcess.length,
          });
        });

        await persistRemoteIndex();

        // Enforce 30-item combined Song + Folder Bin cap deterministically post-merge
        await enforceBinCap(database, nowFn());

        // 6b. Provider-Agnostic /Inbox/ Auto-Ingest (manual-drop providers only, capped at 20 files/cycle)
        if (activeProvider.supportsManualDrops && !options.skipInboxIngest) {
          inboxIngest = await runInboxAutoIngest(activeProvider, database, {
            signal: options.signal,
            enabled: options.inboxAutoIngestEnabled,
            onProgress: (completed, total, label) =>
              onProgress?.({ phase: 'ingesting-inbox', label, completed, total }),
          });
        }

        // 7. Sequential Media Caching Pass (honors mediaCacheMode + always caches <= 30 KB covers)
        const cacheRes = await cacheRemoteMedia(activeProvider, database, remoteMediaFiles, {
          signal: options.signal,
          onProgress: (completed, total, label) =>
            onProgress?.({ phase: 'caching-media', label, completed, total }),
        });

        downloadedMedia = cacheRes.downloadedCount;
        skippedLargeMedia = cacheRes.skippedLargeMedia;
        pausedMediaRemaining = cacheRes.pausedMediaRemaining;
        mediaErrors.push(...cacheRes.mediaErrors);

        if (cacheRes.authRequired) {
          broadcastSyncMessage({
            type: 'SYNC_COMPLETED',
            provider: activeProvider.id,
            completedAt: nowFn(),
            status: 'auth-required',
          });
          return {
            status: 'auth-required',
            conflicts,
            uploadedMedia,
            downloadedMedia,
            skippedLargeMedia,
            pausedMediaRemaining,
            mediaErrors,
            deletedRemoteOrphans,
          };
        }

        // 8. Safe 7-Day Grace Remote /media/ Orphan Cleanup
        // ONLY runs after a complete, error-free sync cycle where all active + binned songs are known.
        if (mediaErrors.length === 0) {
          const orphanRes = await cleanupOrphanRemoteMedia(
            activeProvider,
            database,
            remoteMediaFiles,
            nowFn(),
            options.signal,
          );
          deletedRemoteOrphans = orphanRes.deletedPaths.length;
        }

        // 9. Advance lastSyncAt (even when isolated non-401 per-media errors occurred)
        const completedAt = nowFn();
        await setSyncKV('lastSyncAt', completedAt, database);

        broadcastSyncMessage({
          type: 'SYNC_COMPLETED',
          provider: activeProvider.id,
          completedAt,
          status: 'synced',
        });

        return {
          status: 'synced',
          conflicts,
          uploadedMedia,
          downloadedMedia,
          skippedLargeMedia,
          pausedMediaRemaining: 0,
          mediaErrors,
          deletedRemoteOrphans,
          ...(inboxIngest ? { inboxIngest } : {}),
          completedAt,
        };
      } catch (err) {
        await persistRemoteIndex().catch(() => {});

        if (err instanceof SyncSchemaTooNewError) {
          return {
            status: 'schema-too-new',
            conflicts,
            uploadedMedia,
            downloadedMedia,
            skippedLargeMedia,
            pausedMediaRemaining,
            mediaErrors,
            deletedRemoteOrphans,
            schemaTooNewVersion: err.foundVersion,
            errorMessage: err.message,
          };
        }

        if (err instanceof SyncAuthError) {
          broadcastSyncMessage({
            type: 'SYNC_COMPLETED',
            provider: activeProvider.id,
            completedAt: nowFn(),
            status: 'auth-required',
          });
          return {
            status: 'auth-required',
            conflicts,
            uploadedMedia,
            downloadedMedia,
            skippedLargeMedia,
            pausedMediaRemaining,
            mediaErrors,
            deletedRemoteOrphans,
          };
        }

        return {
          status: 'error',
          conflicts,
          uploadedMedia,
          downloadedMedia,
          skippedLargeMedia,
          pausedMediaRemaining,
          mediaErrors,
          deletedRemoteOrphans,
          errorMessage: err instanceof Error ? err.message : 'Sync failed unexpectedly.',
        };
      }
    },
    () => emptyResult('busy'),
  );
}
