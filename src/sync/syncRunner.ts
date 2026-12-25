import { db as defaultDb, type WhipleashDB } from '../db';
import { enforceBinCap, toPurgedSongRecord } from '../db/mutations/bin';
import { nextWalTimestamp } from '../db/mutations/wal';
import { isMediaBlock, type EpochMs, type Setlist, type Song } from '../db/schema';
import { pruneCollapsedBlockIds } from '../hooks/useCollapsedBlocks';
import { pruneTemplateLookupPending } from '../utils/templateLookupPending';
import {
  getSyncKV,
  parseSyncKVValue,
  serializeSyncKVValue,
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
import {
  collectMediaIdsBySyncScope,
  enrichSetlistsWithLocalOnlySnapshots,
  getLocalOnlySongIdSet,
  normalizeLocalOnlySongIds,
} from './localOnlySongs';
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
  extractMediaIdFromRemoteName,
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
  const localOnlySongIds = await getLocalOnlySongIdSet(database);

  if (localOnlySongIds.size === 0) {
    const [dirtyFolders, dirtySongs, dirtySetlists, localMedia] = await Promise.all([
      database.folders.where('localDirty').equals(1).count(),
      database.songs.where('localDirty').equals(1).count(),
      database.setlists.where('localDirty').equals(1).count(),
      database.mediaMeta.where('syncStatus').equals('local-only').count(),
    ]);
    return dirtyFolders + dirtySongs + dirtySetlists + localMedia;
  }

  const [dirtyFolders, allSongs, dirtySetlists, localOnlyMediaMetas] = await Promise.all([
    database.folders.where('localDirty').equals(1).count(),
    database.songs.toArray(),
    database.setlists.where('localDirty').equals(1).count(),
    database.mediaMeta.where('syncStatus').equals('local-only').toArray(),
  ]);

  let dirtySongs = 0;
  for (const song of allSongs) {
    if (song.localDirty === 1 && !localOnlySongIds.has(song.id)) {
      dirtySongs += 1;
    }
  }

  const { localOnlyExclusiveMediaIds } = collectMediaIdsBySyncScope(allSongs, localOnlySongIds);
  let localMedia = 0;
  for (const meta of localOnlyMediaMetas) {
    if (!localOnlyExclusiveMediaIds.has(meta.mediaId)) {
      localMedia += 1;
    }
  }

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
      const localOnlySongIds = await getLocalOnlySongIdSet(database);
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
            localOnlySongIds.size === 0 &&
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

        // 3. Upload local media BEFORE writing any song JSONs (skipping media exclusive to local-only songs)
        const preUploadSongs = localOnlySongIds.size > 0 ? await database.songs.toArray() : [];
        const { localOnlyExclusiveMediaIds } =
          localOnlySongIds.size > 0
            ? collectMediaIdsBySyncScope(preUploadSongs, localOnlySongIds)
            : { localOnlyExclusiveMediaIds: new Set<string>() };

        const uploadRes = await uploadLocalMedia(activeProvider, database, initialMediaFiles, {
          signal: options.signal,
          excludedMediaIds: localOnlyExclusiveMediaIds,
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

          const snapshotEnriched =
            localOnlySongIds.size > 0
              ? enrichSetlistsWithLocalOnlySnapshots(
                  merged.mergedRemoteDTOs,
                  preUploadSongs,
                  localOnlySongIds,
                )
              : { setlists: merged.mergedRemoteDTOs, enriched: false };

          if (merged.needsUpload || snapshotEnriched.enriched) {
            const payload = JSON.stringify(
              serializeSetlistsEnvelope(snapshotEnriched.setlists, nowFn()),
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
            // If a local song was replaced by a remote purgedAt stub, prune its local state entries
            if (currentLocal) {
              const nextOriginal = decision.localToPut.find((s) => s.id === currentLocal.id);
              if (nextOriginal?.purgedAt != null) {
                if (currentLocal.blocks.length > 0) {
                  pruneCollapsedBlockIds(currentLocal.blocks.map((b) => b.id));
                }
                pruneTemplateLookupPending([currentLocal.id]);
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

        // Incremental filter: SKIP local-only songs & unchanged songs with ZERO readFile() calls
        const songsToProcess: Array<{ songId: string; remoteFile?: RemoteFileMeta }> = [];
        for (const songId of allSongIds) {
          if (localOnlySongIds.has(songId)) {
            continue;
          }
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
          excludedSongIds: localOnlySongIds,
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

export interface RemoveSongFromCloudResult {
  status: 'removed' | 'offline' | 'auth-required' | 'busy' | 'error';
  newSongId?: string;
  deletedRemoteMediaCount: number;
  repointedSetlistCount?: number;
  errorMessage?: string;
}

/**
 * Atomic cross-device-safe Option 2 detach ("Remove from cloud, keep here only"):
 * 1. Pushes a standard `purgedAt` tombstone stub on the old synced ID across all 5
 *    `SyncProvider` adapters so remote deletion propagates across synced devices without
 *    resurrection or local wipe (and deletes remote media exclusive to this song).
 * 2. Atomically clones the local song onto a fresh UUID (preserving blocks & local media),
 *    re-points active local Setlist items to the new UUID with `titleSnapshot`, writes the
 *    `purgedAt` tombstone locally on the old ID, adds the new UUID to `syncKV.localOnlySongIds`,
 *    updates `syncRemoteIndex`, and resets cached exclusive `mediaMeta` to `'local-only'`
 *    via sequential `.get(id)` (zero `mediaBlobs.toArray()`).
 * Runs under `withSyncLock` (`navigator.locks`) so it never races with Auto-Pull.
 */
export async function removeSongFromCloudAndMarkLocalOnly(
  songId: string,
  options: {
    database?: WhipleashDB;
    provider?: SyncProvider;
    isOnline?: () => boolean;
    signal?: AbortSignal;
    now?: () => EpochMs;
    createId?: () => string;
  } = {},
): Promise<RemoveSongFromCloudResult> {
  const database = options.database ?? defaultDb;
  const isOnline =
    options.isOnline ??
    (() => (typeof navigator === 'undefined' ? true : navigator.onLine));
  const nowFn = options.now ?? (() => nextWalTimestamp());
  const createId = options.createId ?? (() => crypto.randomUUID());

  if (!isOnline()) {
    return {
      status: 'offline',
      deletedRemoteMediaCount: 0,
      errorMessage: 'Go online to remove the cloud copy, or stop syncing on this device now.',
    };
  }

  let provider = options.provider;
  if (!provider) {
    const conn = await getSyncKV('activeConnection', database);
    if (!conn) {
      return {
        status: 'auth-required',
        deletedRemoteMediaCount: 0,
        errorMessage: 'No cloud storage connected.',
      };
    }
    provider = getSyncProvider(conn.provider);
  }

  const authed = await provider.isAuthenticated();
  if (!authed) {
    return {
      status: 'auth-required',
      deletedRemoteMediaCount: 0,
      errorMessage: 'Reconnect cloud storage to remove the cloud copy.',
    };
  }

  const activeProvider = provider;

  return withSyncLock<RemoveSongFromCloudResult>(
    async () => {
      let deletedRemoteMediaCount = 0;

      try {
        const [allSongs, existingLocalOnly, storedIndex] = await Promise.all([
          database.songs.toArray(),
          getLocalOnlySongIdSet(database),
          getSyncKV('syncRemoteIndex', database),
        ]);

        const targetSong = allSongs.find((s) => s.id === songId);
        if (!targetSong || targetSong.purgedAt != null) {
          return {
            status: 'error',
            deletedRemoteMediaCount: 0,
            errorMessage: 'Song could not be found locally.',
          };
        }

        const detachTime = nowFn();
        const purgedOldRecord = toPurgedSongRecord(targetSong, detachTime);
        const purgedStubDTO = toPurgedSongStub(purgedOldRecord, detachTime);
        const serializedPurgedStub = JSON.stringify(serializeSongEnvelope(purgedStubDTO));
        const remotePath = `songs/${songId}.json`;
        const cachedRev = storedIndex?.songs?.[songId]?.remoteRev;

        // 1. Write standard purgedAt tombstone to cloud storage (propagates deletion across devices
        //    with zero resurrection; aborts before any local mutation if remote write fails).
        let writtenStubMeta: RemoteFileMeta;
        try {
          writtenStubMeta = await activeProvider.writeFile(remotePath, serializedPurgedStub, {
            contentType: 'application/json',
            ...(cachedRev ? { expectedRev: cachedRev } : {}),
            signal: options.signal,
          });
        } catch (err) {
          if (err instanceof SyncConflictError) {
            const refreshedSongs = await activeProvider.listFiles('songs', options.signal);
            const currentRemote = refreshedSongs.find((f) => f.name === `${songId}.json`);
            writtenStubMeta = await activeProvider.writeFile(remotePath, serializedPurgedStub, {
              contentType: 'application/json',
              ...(currentRemote?.rev ? { expectedRev: currentRemote.rev } : {}),
              signal: options.signal,
            });
          } else {
            throw err;
          }
        }

        // 2. Delete remote media files referenced ONLY by this song (never shared synced media)
        const targetScope = new Set(existingLocalOnly);
        targetScope.add(songId);
        const { syncedMediaIds } = collectMediaIdsBySyncScope(allSongs, targetScope);

        const exclusiveToTarget = new Set<string>();
        if (targetSong.coverMediaId && !syncedMediaIds.has(targetSong.coverMediaId)) {
          exclusiveToTarget.add(targetSong.coverMediaId);
        }
        for (const block of targetSong.blocks) {
          if (isMediaBlock(block) && !syncedMediaIds.has(block.mediaId)) {
            exclusiveToTarget.add(block.mediaId);
          }
        }

        if (exclusiveToTarget.size > 0) {
          const remoteMediaFiles = await activeProvider.listFiles('media', options.signal);
          for (const rf of remoteMediaFiles) {
            const mediaId = extractMediaIdFromRemoteName(rf.name);
            if (!exclusiveToTarget.has(mediaId)) continue;
            try {
              await activeProvider.deleteFile(rf.path, options.signal);
              deletedRemoteMediaCount += 1;
            } catch (err) {
              if (err instanceof SyncAuthError) throw err;
              // Best-effort remote media cleanup; purged tombstone is already written
            }
          }
        }

        // 3. Atomic local detach: clone to fresh UUID, re-point local Setlists, write purgedAt
        //    tombstone on old ID, add new UUID to localOnlySongIds, update syncRemoteIndex,
        //    and reset locally cached exclusive mediaMeta to 'local-only'.
        const newSongId = createId();
        let repointedSetlistCount = 0;

        await database.transaction(
          'rw',
          [
            database.songs,
            database.setlists,
            database.mediaMeta,
            database.mediaBlobs,
            database.syncKV,
          ],
          async () => {
            const latestSong = (await database.songs.get(songId)) ?? targetSong;
            const detachedClone: Song = {
              ...latestSong,
              id: newSongId,
              updatedAt: detachTime,
              deletedAt: null,
              purgedAt: undefined,
              localDirty: 0,
            };

            await database.songs.put(detachedClone);
            await database.songs.put({
              ...purgedStubDTO,
              previousFolderId: null,
              coverMediaId: undefined,
              localDirty: 0,
            });

            // Re-point active local Setlist items referencing old songId to newSongId
            const allSetlists = await database.setlists.toArray();
            const setlistsToUpdate: Setlist[] = [];
            for (const sl of allSetlists) {
              if (sl.deletedAt !== null) continue;
              let changed = false;
              const nextItems = sl.items.map((item) => {
                if (item.type === 'song' && item.songId === songId) {
                  changed = true;
                  return {
                    ...item,
                    songId: newSongId,
                    titleSnapshot: latestSong.title || item.titleSnapshot,
                  };
                }
                return item;
              });
              if (changed) {
                setlistsToUpdate.push({
                  ...sl,
                  items: nextItems,
                  updatedAt: detachTime,
                  localDirty: 1,
                });
              }
            }
            if (setlistsToUpdate.length > 0) {
              await database.setlists.bulkPut(setlistsToUpdate);
              repointedSetlistCount = setlistsToUpdate.length;
            }

            const existingRow = await database.syncKV.get('localOnlySongIds');
            const currentIds = new Set(
              normalizeLocalOnlySongIds(
                parseSyncKVValue('localOnlySongIds', existingRow?.value),
              ),
            );
            currentIds.delete(songId);
            currentIds.add(newSongId);
            await database.syncKV.put({
              key: 'localOnlySongIds',
              value: serializeSyncKVValue<'localOnlySongIds'>(Array.from(currentIds).sort()),
            });

            const idxRow = await database.syncKV.get('syncRemoteIndex');
            const idx = parseSyncKVValue('syncRemoteIndex', idxRow?.value) ?? {
              folders: {},
              setlists: {},
              songs: {},
            };
            await database.syncKV.put({
              key: 'syncRemoteIndex',
              value: serializeSyncKVValue<'syncRemoteIndex'>({
                ...idx,
                songs: {
                  ...(idx.songs ?? {}),
                  [songId]: {
                    updatedAt: purgedStubDTO.updatedAt,
                    remoteRev: writtenStubMeta.rev,
                    remoteModifiedTime: writtenStubMeta.modifiedTime,
                  },
                },
              }),
            });

            await database.syncKV.put({
              key: 'hasUserEdited',
              value: serializeSyncKVValue<'hasUserEdited'>(true),
            });

            // Reset locally cached exclusive mediaMeta to 'local-only' so toggling cloud sync
            // back ON later re-uploads them cleanly (zero mediaBlobs.toArray() scan).
            for (const mediaId of exclusiveToTarget) {
              const [blob, meta] = await Promise.all([
                database.mediaBlobs.get(mediaId),
                database.mediaMeta.get(mediaId),
              ]);
              if (blob && meta && meta.syncStatus === 'synced') {
                await database.mediaMeta.update(mediaId, { syncStatus: 'local-only' });
              }
            }
          },
        );

        return {
          status: 'removed',
          newSongId,
          deletedRemoteMediaCount,
          repointedSetlistCount,
        };
      } catch (err) {
        if (err instanceof SyncAuthError) {
          return {
            status: 'auth-required',
            deletedRemoteMediaCount,
            errorMessage: 'Cloud session expired. Reconnect in Settings to remove the cloud copy.',
          };
        }
        return {
          status: 'error',
          deletedRemoteMediaCount,
          errorMessage:
            err instanceof Error ? err.message : 'Could not remove the cloud copy right now.',
        };
      }
    },
    () => ({
      status: 'busy',
      deletedRemoteMediaCount: 0,
      errorMessage: 'Sync is currently in progress. Please wait a moment and try again.',
    }),
  );
}
