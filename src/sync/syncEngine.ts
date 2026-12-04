import { db as defaultDb, type WhipleashDB } from '../db';
import { extractLowerExtension, normalizeMimeByExtension } from '../db/media';
import {
  isMediaBlock,
  SUPPORTED_SCHEMA_VERSION,
  type Folder,
  type MediaMeta,
  type Setlist,
  type Song,
} from '../db/schema';
import {
  getSyncKV,
  setSyncKV,
  type SyncAdapterState,
  type SyncRemoteIndexState,
} from '../db/syncKV';
import {
  clearAccessToken,
  getValidAccessToken,
  TOKEN_EXPIRY_BUFFER_MS,
} from './auth';
import {
  createDriveApi,
  DriveAuthError,
  type DriveApiClient,
  type DriveFileRecord,
} from './driveApi';

export const SYNC_SCHEMA_VERSION = SUPPORTED_SCHEMA_VERSION;
export const LARGE_MEDIA_THRESHOLD_BYTES = 26_214_400; // 25 MB

// ---------------------------------------------------------------------------
// Clean V2 DTO Serialization (strips localDirty before remote upload)
// ---------------------------------------------------------------------------

export type FolderDTO = Omit<Folder, 'localDirty'>;
export type SetlistDTO = Omit<Setlist, 'localDirty'>;
export type SongDTO = Omit<Song, 'localDirty'>;

export interface FoldersFileEnvelope {
  schemaVersion: typeof SUPPORTED_SCHEMA_VERSION;
  items: FolderDTO[];
}

export interface SetlistsFileEnvelope {
  schemaVersion: typeof SUPPORTED_SCHEMA_VERSION;
  items: SetlistDTO[];
}

export interface SongFileEnvelope {
  schemaVersion: typeof SUPPORTED_SCHEMA_VERSION;
  song: SongDTO;
}

export function toFolderDTO(folder: Folder): FolderDTO {
  const { localDirty: _d, ...dto } = folder;
  return dto;
}

export function toSetlistDTO(setlist: Setlist): SetlistDTO {
  const { localDirty: _d, ...dto } = setlist;
  return dto;
}

export function toSongDTO(song: Song): SongDTO {
  const { localDirty: _d, ...dto } = song;
  return dto;
}

export function remoteMediaFileName(mediaId: string, ext: string): string {
  const cleanExt = ext.trim().replace(/^\./, '').toLowerCase();
  return cleanExt ? `${mediaId}.${cleanExt}` : mediaId;
}

export function extractMediaIdFromRemoteName(name: string): string {
  const dot = name.indexOf('.');
  return dot > 0 ? name.slice(0, dot) : name;
}

// ---------------------------------------------------------------------------
// Sync Types & Multi-Tab Lock
// ---------------------------------------------------------------------------

export interface SyncConflictItem {
  kind: 'song' | 'setlist';
  originalId: string;
  conflictId: string;
  originalTitle: string;
  conflictTitle: string;
}

export interface SyncProgress {
  phase:
    | 'resolving-folders'
    | 'uploading-media'
    | 'merging-meta'
    | 'merging-songs'
    | 'caching-media';
  label: string;
  completed?: number;
  total?: number;
}

export interface SyncRunResult {
  status: 'synced' | 'offline' | 'auth-required' | 'busy' | 'error';
  conflicts: SyncConflictItem[];
  uploadedMedia: number;
  downloadedMedia: number;
  skippedLargeMedia: number;
  pausedMediaRemaining: number;
  errorMessage?: string;
  completedAt?: number;
}

let inMemorySyncLock = false;

async function withSyncLock<T>(
  fn: () => Promise<T>,
  onBusy: () => T,
): Promise<T> {
  const navLocks =
    typeof navigator !== 'undefined' && 'locks' in navigator ? navigator.locks : undefined;

  if (navLocks && typeof navLocks.request === 'function') {
    return await navLocks.request(
      'whipleash-sync',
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

export interface RunSyncOptions {
  database?: WhipleashDB;
  driveApi?: DriveApiClient;
  getToken?: (bufferMs?: number) => string | null;
  onAuthExpired?: () => void;
  isOnline?: () => boolean;
  onProgress?: (progress: SyncProgress) => void;
}

function escapeQueryVal(v: string): string {
  return v.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

export async function hasPendingDirtyRecords(
  database: WhipleashDB = defaultDb,
): Promise<boolean> {
  const [dirtyFolders, dirtySongs, dirtySetlists, localMedia] = await Promise.all([
    database.folders.where('localDirty').equals(1).count(),
    database.songs.where('localDirty').equals(1).count(),
    database.setlists.where('localDirty').equals(1).count(),
    database.mediaMeta.where('syncStatus').equals('local-only').count(),
  ]);
  return dirtyFolders + dirtySongs + dirtySetlists + localMedia > 0;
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

// ---------------------------------------------------------------------------
// Temporary V1 Drive Sync Bridge (Phase 2 replaces with SyncProvider)
// Uses typed syncKV['adapterState'] for Drive IDs and syncKV['syncRemoteIndex']
// for 3-way merge baselines, keeping V2 Dexie tables 100% provider-agnostic.
// ---------------------------------------------------------------------------

export async function runSync(options: RunSyncOptions = {}): Promise<SyncRunResult> {
  const database = options.database ?? defaultDb;
  const getToken = options.getToken ?? getValidAccessToken;
  const onAuthExpired = options.onAuthExpired ?? clearAccessToken;
  const isOnline =
    options.isOnline ??
    (() => (typeof navigator === 'undefined' ? true : navigator.onLine));
  const onProgress = options.onProgress;

  if (!isOnline()) {
    return {
      status: 'offline',
      conflicts: [],
      uploadedMedia: 0,
      downloadedMedia: 0,
      skippedLargeMedia: 0,
      pausedMediaRemaining: 0,
    };
  }

  if (!getToken(TOKEN_EXPIRY_BUFFER_MS)) {
    return {
      status: 'auth-required',
      conflicts: [],
      uploadedMedia: 0,
      downloadedMedia: 0,
      skippedLargeMedia: 0,
      pausedMediaRemaining: 0,
    };
  }

  const driveApi =
    options.driveApi ??
    createDriveApi({
      getAccessToken: () => getToken(0),
    });

  return withSyncLock<SyncRunResult>(
    async () => {
      const conflicts: SyncConflictItem[] = [];
      let uploadedMedia = 0;
      let downloadedMedia = 0;
      let skippedLargeMedia = 0;
      let pausedMediaRemaining = 0;

      const ensureTokenHealthy = () => {
        if (!getToken(TOKEN_EXPIRY_BUFFER_MS)) {
          throw new DriveAuthError('Access token expiring soon; reconnect to resume.');
        }
      };

      const adapterState: SyncAdapterState = {
        ...((await getSyncKV('adapterState', database)) ?? {}),
      };
      const driveSongFileIds: Record<string, string> = {
        ...(adapterState.driveSongFileIds ?? {}),
      };
      const driveMediaFileIds: Record<string, string> = {
        ...(adapterState.driveMediaFileIds ?? {}),
      };
      adapterState.driveSongFileIds = driveSongFileIds;
      adapterState.driveMediaFileIds = driveMediaFileIds;

      const remoteIndex: SyncRemoteIndexState = {
        folders: { ...((await getSyncKV('syncRemoteIndex', database))?.folders ?? {}) },
        setlists: { ...((await getSyncKV('syncRemoteIndex', database))?.setlists ?? {}) },
        songs: { ...((await getSyncKV('syncRemoteIndex', database))?.songs ?? {}) },
      };

      const persistSyncMeta = async () => {
        await Promise.all([
          setSyncKV('adapterState', adapterState, database),
          setSyncKV('syncRemoteIndex', remoteIndex, database),
        ]);
      };

      try {
        // 1. Resolve /Whipleash/ tree
        onProgress?.({
          phase: 'resolving-folders',
          label: 'Connecting to /Whipleash/…',
        });
        ensureTokenHealthy();

        const rootId = await driveApi.ensureFolder(
          'Whipleash',
          undefined,
          adapterState.driveRootFolderId,
        );
        const [metaFolderId, songsFolderId, mediaFolderId] = await Promise.all([
          driveApi.ensureFolder('meta', rootId, adapterState.driveMetaFolderId),
          driveApi.ensureFolder('songs', rootId, adapterState.driveSongsFolderId),
          driveApi.ensureFolder('media', rootId, adapterState.driveMediaFolderId),
        ]);

        adapterState.driveRootFolderId = rootId;
        adapterState.driveMetaFolderId = metaFolderId;
        adapterState.driveSongsFolderId = songsFolderId;
        adapterState.driveMediaFolderId = mediaFolderId;
        await setSyncKV('adapterState', adapterState, database);

        // 2. Paginated listings of meta/, songs/, media/
        const [metaFiles, songFiles, mediaFiles] = await Promise.all([
          driveApi.listFiles(`'${escapeQueryVal(metaFolderId)}' in parents and trashed=false`),
          driveApi.listFiles(`'${escapeQueryVal(songsFolderId)}' in parents and trashed=false`),
          driveApi.listFiles(`'${escapeQueryVal(mediaFolderId)}' in parents and trashed=false`),
        ]);

        const remoteFoldersFile = metaFiles.find((f) => f.name === 'folders.json') ?? null;
        const remoteSetlistsFile = metaFiles.find((f) => f.name === 'setlists.json') ?? null;

        const remoteMediaByName = new Map<string, DriveFileRecord>();
        const remoteMediaById = new Map<string, DriveFileRecord>();
        for (const mf of mediaFiles) {
          remoteMediaByName.set(mf.name, mf);
          const id = extractMediaIdFromRemoteName(mf.name);
          remoteMediaById.set(id, mf);
          driveMediaFileIds[id] = mf.id;
        }

        // 3. First-sync untouched-seed guard
        const [lastSyncAt, hasUserEdited] = await Promise.all([
          getSyncKV('lastSyncAt', database),
          getSyncKV('hasUserEdited', database),
        ]);
        const isFirstSync = lastSyncAt === undefined;

        if (isFirstSync && !hasUserEdited && remoteFoldersFile) {
          await database.transaction('rw', database.folders, database.songs, async () => {
            await database.folders.clear();
            await database.songs.clear();
          });
        }

        // 4. Upload local media before song JSONs
        const localOnlyMedia = await database.mediaMeta
          .where('syncStatus')
          .equals('local-only')
          .toArray();

        if (localOnlyMedia.length > 0) {
          for (let i = 0; i < localOnlyMedia.length; i++) {
            ensureTokenHealthy();
            const meta = localOnlyMedia[i];
            onProgress?.({
              phase: 'uploading-media',
              label: `Uploading media ${i + 1} / ${localOnlyMedia.length}…`,
              completed: i,
              total: localOnlyMedia.length,
            });

            const ext = extractLowerExtension(meta.name);
            const remoteName = remoteMediaFileName(meta.mediaId, ext);
            const existingRemote =
              remoteMediaByName.get(remoteName) ?? remoteMediaById.get(meta.mediaId);

            if (existingRemote) {
              driveMediaFileIds[meta.mediaId] = existingRemote.id;
              await database.mediaMeta.update(meta.mediaId, { syncStatus: 'synced' });
              continue;
            }

            const blobRecord = await database.mediaBlobs.get(meta.mediaId);
            if (!blobRecord) continue;

            const uploaded = await driveApi.uploadMediaBinary(
              remoteName,
              mediaFolderId,
              meta.mimeType,
              blobRecord.data,
            );
            remoteMediaByName.set(remoteName, uploaded);
            remoteMediaById.set(meta.mediaId, uploaded);
            driveMediaFileIds[meta.mediaId] = uploaded.id;

            await database.mediaMeta.update(meta.mediaId, { syncStatus: 'synced' });
            uploadedMedia += 1;
          }
        }

        // 5. Merge folders
        onProgress?.({ phase: 'merging-meta', label: 'Syncing folders & setlists…' });
        ensureTokenHealthy();

        const localFolders = await database.folders.toArray();
        const remoteFoldersEnvelope = remoteFoldersFile
          ? await driveApi.downloadJson<FoldersFileEnvelope>(remoteFoldersFile.id)
          : null;
        const remoteFolders = Array.isArray(remoteFoldersEnvelope?.items)
          ? remoteFoldersEnvelope.items
          : [];

        const localFolderMap = new Map(localFolders.map((f) => [f.id, f]));
        const remoteFolderMap = new Map(remoteFolders.map((f) => [f.id, f]));
        const allFolderIds = new Set([...localFolderMap.keys(), ...remoteFolderMap.keys()]);

        const mergedFoldersToPut: Folder[] = [];
        const mergedFolderDTOs: FolderDTO[] = [];
        let foldersNeedUpload = !remoteFoldersFile && localFolders.length > 0;

        for (const folderId of allFolderIds) {
          const local = localFolderMap.get(folderId);
          const remote = remoteFolderMap.get(folderId);

          if (remote && !local) {
            mergedFoldersToPut.push({ ...remote, localDirty: 0 });
            mergedFolderDTOs.push(remote);
            remoteIndex.folders![folderId] = remote.updatedAt;
          } else if (local && !remote) {
            mergedFoldersToPut.push({ ...local, localDirty: 0 });
            mergedFolderDTOs.push(toFolderDTO(local));
            remoteIndex.folders![folderId] = local.updatedAt;
            foldersNeedUpload = true;
          } else if (local && remote) {
            if (local.updatedAt > remote.updatedAt) {
              mergedFoldersToPut.push({ ...local, localDirty: 0 });
              mergedFolderDTOs.push(toFolderDTO(local));
              remoteIndex.folders![folderId] = local.updatedAt;
              foldersNeedUpload = true;
            } else {
              mergedFoldersToPut.push({ ...remote, localDirty: 0 });
              mergedFolderDTOs.push(remote);
              remoteIndex.folders![folderId] = remote.updatedAt;
            }
          }
        }

        if (foldersNeedUpload) {
          await driveApi.uploadJson(
            'folders.json',
            metaFolderId,
            { schemaVersion: SYNC_SCHEMA_VERSION, items: mergedFolderDTOs } satisfies FoldersFileEnvelope,
            remoteFoldersFile?.id,
          );
        }
        if (mergedFoldersToPut.length > 0) {
          await database.folders.bulkPut(mergedFoldersToPut);
        }

        // 6. Merge setlists (3-way with Conflict Copy)
        ensureTokenHealthy();

        const localSetlists = await database.setlists.toArray();
        const remoteSetlistsEnvelope = remoteSetlistsFile
          ? await driveApi.downloadJson<SetlistsFileEnvelope>(remoteSetlistsFile.id)
          : null;
        const remoteSetlists = Array.isArray(remoteSetlistsEnvelope?.items)
          ? remoteSetlistsEnvelope.items
          : [];

        const localSetlistMap = new Map(localSetlists.map((s) => [s.id, s]));
        const remoteSetlistMap = new Map(remoteSetlists.map((s) => [s.id, s]));
        const allSetlistIds = new Set([...localSetlistMap.keys(), ...remoteSetlistMap.keys()]);

        const mergedSetlistsToPut: Setlist[] = [];
        const mergedSetlistDTOs: SetlistDTO[] = [];
        let setlistsNeedUpload = !remoteSetlistsFile && localSetlists.length > 0;

        for (const setlistId of allSetlistIds) {
          const local = localSetlistMap.get(setlistId);
          const remote = remoteSetlistMap.get(setlistId);
          const baseUpdatedAt = remoteIndex.setlists![setlistId] ?? null;

          if (remote && !local) {
            mergedSetlistsToPut.push({ ...remote, localDirty: 0 });
            mergedSetlistDTOs.push(remote);
            remoteIndex.setlists![setlistId] = remote.updatedAt;
          } else if (local && !remote) {
            mergedSetlistsToPut.push({ ...local, localDirty: 0 });
            mergedSetlistDTOs.push(toSetlistDTO(local));
            remoteIndex.setlists![setlistId] = local.updatedAt;
            setlistsNeedUpload = true;
          } else if (local && remote) {
            if (local.localDirty === 0) {
              if (remote.updatedAt > local.updatedAt) {
                mergedSetlistsToPut.push({ ...remote, localDirty: 0 });
              }
              remoteIndex.setlists![setlistId] = remote.updatedAt;
              mergedSetlistDTOs.push(remote);
            } else if (remote.updatedAt === baseUpdatedAt) {
              mergedSetlistsToPut.push({ ...local, localDirty: 0 });
              mergedSetlistDTOs.push(toSetlistDTO(local));
              remoteIndex.setlists![setlistId] = local.updatedAt;
              setlistsNeedUpload = true;
            } else {
              const now = Date.now();
              const conflictId = crypto.randomUUID();
              const conflictTitle = `${local.name} (Conflict Copy)`;
              const conflictCopy: Setlist = {
                ...local,
                id: conflictId,
                name: conflictTitle,
                items: local.items.map((item) => ({
                  ...item,
                  id: crypto.randomUUID(),
                })),
                updatedAt: now,
                deletedAt: null,
                localDirty: 0,
              };

              mergedSetlistsToPut.push({ ...remote, localDirty: 0 });
              mergedSetlistsToPut.push(conflictCopy);
              mergedSetlistDTOs.push(remote);
              mergedSetlistDTOs.push(toSetlistDTO(conflictCopy));

              remoteIndex.setlists![setlistId] = remote.updatedAt;
              remoteIndex.setlists![conflictId] = now;

              conflicts.push({
                kind: 'setlist',
                originalId: setlistId,
                conflictId,
                originalTitle: local.name,
                conflictTitle,
              });
              setlistsNeedUpload = true;
            }
          }
        }

        if (setlistsNeedUpload) {
          await driveApi.uploadJson(
            'setlists.json',
            metaFolderId,
            { schemaVersion: SYNC_SCHEMA_VERSION, items: mergedSetlistDTOs } satisfies SetlistsFileEnvelope,
            remoteSetlistsFile?.id,
          );
        }
        if (mergedSetlistsToPut.length > 0) {
          await database.setlists.bulkPut(mergedSetlistsToPut);
        }

        // 7. 3-way merge songs
        onProgress?.({ phase: 'merging-songs', label: 'Syncing songs…' });
        ensureTokenHealthy();

        const localSongs = await database.songs.toArray();
        const localSongMap = new Map(localSongs.map((s) => [s.id, s]));

        const remoteSongFileMap = new Map<string, DriveFileRecord>();
        for (const sf of songFiles) {
          if (sf.name.endsWith('.json')) {
            const songId = sf.name.slice(0, -'.json'.length);
            remoteSongFileMap.set(songId, sf);
            driveSongFileIds[songId] = sf.id;
          }
        }

        const allSongIds = new Set([...localSongMap.keys(), ...remoteSongFileMap.keys()]);

        for (const songId of allSongIds) {
          ensureTokenHealthy();
          const local = localSongMap.get(songId);
          const remoteFile = remoteSongFileMap.get(songId);
          const baseUpdatedAt = remoteIndex.songs![songId]?.updatedAt ?? null;

          if (remoteFile && !local) {
            const env = await driveApi.downloadJson<SongFileEnvelope>(remoteFile.id);
            if (!env?.song) continue;
            await database.songs.put({ ...env.song, localDirty: 0 });
            driveSongFileIds[songId] = remoteFile.id;
            remoteIndex.songs![songId] = { updatedAt: env.song.updatedAt };
            continue;
          }

          if (local && !remoteFile) {
            const uploaded = await driveApi.uploadJson(
              `${local.id}.json`,
              songsFolderId,
              { schemaVersion: SYNC_SCHEMA_VERSION, song: toSongDTO(local) } satisfies SongFileEnvelope,
              null,
            );
            driveSongFileIds[local.id] = uploaded.id;
            remoteIndex.songs![local.id] = { updatedAt: local.updatedAt };
            await database.songs.update(local.id, { localDirty: 0 });
            continue;
          }

          if (local && remoteFile) {
            const env = await driveApi.downloadJson<SongFileEnvelope>(remoteFile.id);
            if (!env?.song) continue;
            const remote = env.song;

            if (local.localDirty === 0) {
              if (remote.updatedAt > local.updatedAt) {
                await database.songs.put({ ...remote, localDirty: 0 });
              }
              driveSongFileIds[local.id] = remoteFile.id;
              remoteIndex.songs![local.id] = { updatedAt: remote.updatedAt };
            } else if (remote.updatedAt === baseUpdatedAt) {
              const uploaded = await driveApi.uploadJson(
                `${local.id}.json`,
                songsFolderId,
                { schemaVersion: SYNC_SCHEMA_VERSION, song: toSongDTO(local) } satisfies SongFileEnvelope,
                remoteFile.id,
              );
              driveSongFileIds[local.id] = uploaded.id;
              remoteIndex.songs![local.id] = { updatedAt: local.updatedAt };
              await database.songs.update(local.id, { localDirty: 0 });
            } else {
              const now = Date.now();
              const conflictId = crypto.randomUUID();
              const conflictTitle = `${local.title} (Conflict Copy)`;

              const conflictCopy: Song = {
                ...local,
                id: conflictId,
                title: conflictTitle,
                updatedAt: now,
                deletedAt: null,
                localDirty: 1,
              };

              const acceptedRemote: Song = {
                ...remote,
                localDirty: 0,
              };

              await database.transaction('rw', database.songs, async () => {
                await database.songs.put(acceptedRemote);
                await database.songs.put(conflictCopy);
              });

              const uploadedCopy = await driveApi.uploadJson(
                `${conflictCopy.id}.json`,
                songsFolderId,
                {
                  schemaVersion: SYNC_SCHEMA_VERSION,
                  song: toSongDTO(conflictCopy),
                } satisfies SongFileEnvelope,
                null,
              );

              driveSongFileIds[songId] = remoteFile.id;
              remoteIndex.songs![songId] = { updatedAt: remote.updatedAt };
              driveSongFileIds[conflictCopy.id] = uploadedCopy.id;
              remoteIndex.songs![conflictCopy.id] = { updatedAt: conflictCopy.updatedAt };

              await database.songs.update(conflictCopy.id, { localDirty: 0 });

              conflicts.push({
                kind: 'song',
                originalId: songId,
                conflictId,
                originalTitle: local.title,
                conflictTitle,
              });
            }
          }
        }

        // 8. Sequential media caching (uses primaryKeys(), never mediaBlobs.toArray())
        const allMergedSongs = await database.songs.toArray();
        const referencedMedia = new Map<string, { fileName: string; mimeType?: string }>();

        for (const song of allMergedSongs) {
          if (song.deletedAt !== null) continue;
          if (song.coverMediaId && !referencedMedia.has(song.coverMediaId)) {
            referencedMedia.set(song.coverMediaId, {
              fileName: `${song.coverMediaId}.jpg`,
              mimeType: 'image/jpeg',
            });
          }
          for (const block of song.blocks) {
            if (!isMediaBlock(block)) continue;
            if (!referencedMedia.has(block.mediaId)) {
              referencedMedia.set(block.mediaId, {
                fileName: block.fileName || block.title || block.mediaId,
                mimeType: 'mimeType' in block ? block.mimeType : undefined,
              });
            }
          }
        }

        const existingBlobKeys = new Set(
          (await database.mediaBlobs.toCollection().primaryKeys()) as string[],
        );

        const downloadQueue: Array<{ meta: MediaMeta; driveFileId: string }> = [];

        for (const [mediaId, refInfo] of referencedMedia.entries()) {
          if (existingBlobKeys.has(mediaId)) continue;

          const remoteFile = remoteMediaById.get(mediaId);
          const existingMeta = await database.mediaMeta.get(mediaId);
          const name = existingMeta?.name || refInfo.fileName || remoteFile?.name || mediaId;
          const inferredExt =
            extractLowerExtension(name) ||
            (remoteFile ? extractLowerExtension(remoteFile.name) : '');
          const { mimeType: normalizedMime } = normalizeMimeByExtension(
            inferredExt ? `file.${inferredExt}` : name,
            existingMeta?.mimeType || refInfo.mimeType || remoteFile?.mimeType,
          );
          const remoteSize = remoteFile?.size ? Number(remoteFile.size) : undefined;
          const size =
            (remoteSize && Number.isFinite(remoteSize) ? remoteSize : undefined) ??
            existingMeta?.size ??
            0;

          const isLarge = size > LARGE_MEDIA_THRESHOLD_BYTES;
          const nextMeta: MediaMeta = {
            mediaId,
            name,
            mimeType: normalizedMime,
            size,
            syncStatus: 'remote-only',
          };

          await database.mediaMeta.put(nextMeta);
          const driveFileId = remoteFile?.id ?? driveMediaFileIds[mediaId];
          if (driveFileId) {
            driveMediaFileIds[mediaId] = driveFileId;
          }

          if (isLarge) {
            skippedLargeMedia += 1;
          } else if (driveFileId) {
            downloadQueue.push({ meta: nextMeta, driveFileId });
          }
        }

        await persistSyncMeta();

        for (let i = 0; i < downloadQueue.length; i++) {
          const item = downloadQueue[i];
          if (!getToken(TOKEN_EXPIRY_BUFFER_MS)) {
            pausedMediaRemaining = downloadQueue.length - i;
            onAuthExpired();
            return {
              status: 'auth-required',
              conflicts,
              uploadedMedia,
              downloadedMedia,
              skippedLargeMedia,
              pausedMediaRemaining,
            };
          }

          onProgress?.({
            phase: 'caching-media',
            label: `Caching media ${i + 1} / ${downloadQueue.length}…`,
            completed: i,
            total: downloadQueue.length,
          });

          try {
            const data = await driveApi.downloadBinary(item.driveFileId);
            await database.transaction('rw', database.mediaBlobs, database.mediaMeta, async () => {
              await database.mediaBlobs.put({ mediaId: item.meta.mediaId, data });
              await database.mediaMeta.update(item.meta.mediaId, {
                size: data.byteLength,
                syncStatus: 'synced',
              });
            });
            downloadedMedia += 1;
          } catch (err) {
            if (err instanceof DriveAuthError) {
              pausedMediaRemaining = downloadQueue.length - i;
              onAuthExpired();
              return {
                status: 'auth-required',
                conflicts,
                uploadedMedia,
                downloadedMedia,
                skippedLargeMedia,
                pausedMediaRemaining,
              };
            }
            await database.mediaMeta.update(item.meta.mediaId, { syncStatus: 'error' });
            throw err;
          }
        }

        const completedAt = Date.now();
        await setSyncKV('lastSyncAt', completedAt, database);

        return {
          status: 'synced',
          conflicts,
          uploadedMedia,
          downloadedMedia,
          skippedLargeMedia,
          pausedMediaRemaining: 0,
          completedAt,
        };
      } catch (err) {
        await persistSyncMeta().catch(() => {});
        if (err instanceof DriveAuthError) {
          onAuthExpired();
          return {
            status: 'auth-required',
            conflicts,
            uploadedMedia,
            downloadedMedia,
            skippedLargeMedia,
            pausedMediaRemaining,
          };
        }
        return {
          status: 'error',
          conflicts,
          uploadedMedia,
          downloadedMedia,
          skippedLargeMedia,
          pausedMediaRemaining,
          errorMessage: err instanceof Error ? err.message : 'Sync failed unexpectedly.',
        };
      }
    },
    () => ({
      status: 'busy',
      conflicts: [],
      uploadedMedia: 0,
      downloadedMedia: 0,
      skippedLargeMedia: 0,
      pausedMediaRemaining: 0,
    }),
  );
}

// ---------------------------------------------------------------------------
// On-Demand Single Remote Media Download
// ---------------------------------------------------------------------------

export type DownloadMediaFailureReason = 'auth-required' | 'not-found' | 'error';

export async function downloadSingleMediaOnDemand(
  mediaId: string,
  options: Pick<RunSyncOptions, 'database' | 'driveApi' | 'getToken' | 'onAuthExpired'> = {},
): Promise<
  | { ok: true; size: number }
  | { ok: false; reason: DownloadMediaFailureReason; message?: string }
> {
  const database = options.database ?? defaultDb;
  const getToken = options.getToken ?? getValidAccessToken;
  const onAuthExpired = options.onAuthExpired ?? clearAccessToken;

  if (!getToken(TOKEN_EXPIRY_BUFFER_MS)) {
    return { ok: false, reason: 'auth-required' };
  }

  const meta = await database.mediaMeta.get(mediaId);
  if (!meta) {
    return { ok: false, reason: 'not-found', message: 'Media metadata not found.' };
  }

  const driveApi =
    options.driveApi ??
    createDriveApi({
      getAccessToken: () => getToken(0),
    });

  try {
    const adapterState = (await getSyncKV('adapterState', database)) ?? {};
    let driveFileId = adapterState.driveMediaFileIds?.[mediaId];

    if (!driveFileId && adapterState.driveMediaFolderId) {
      const files = await driveApi.listFiles(
        `'${escapeQueryVal(adapterState.driveMediaFolderId)}' in parents and trashed=false`,
      );
      const match = files.find((f) => extractMediaIdFromRemoteName(f.name) === mediaId);
      if (match) {
        driveFileId = match.id;
        await setSyncKV(
          'adapterState',
          {
            ...adapterState,
            driveMediaFileIds: {
              ...(adapterState.driveMediaFileIds ?? {}),
              [mediaId]: match.id,
            },
          },
          database,
        );
      }
    }

    if (!driveFileId) {
      return {
        ok: false,
        reason: 'not-found',
        message: 'File has not been uploaded to cloud storage yet.',
      };
    }

    const data = await driveApi.downloadBinary(driveFileId);
    await database.transaction('rw', database.mediaBlobs, database.mediaMeta, async () => {
      await database.mediaBlobs.put({ mediaId, data });
      await database.mediaMeta.update(mediaId, {
        size: data.byteLength,
        syncStatus: 'synced',
      });
    });

    return { ok: true, size: data.byteLength };
  } catch (err) {
    if (err instanceof DriveAuthError) {
      onAuthExpired();
      return { ok: false, reason: 'auth-required' };
    }
    return {
      ok: false,
      reason: 'error',
      message: err instanceof Error ? err.message : 'Download failed.',
    };
  }
}

// ---------------------------------------------------------------------------
// Zero-OOM Reference-Counted Orphan Media Cleanup
// Uses primaryKeys() + mediaMeta.bulkGet() — NEVER calls mediaBlobs.toArray().
// ---------------------------------------------------------------------------

export interface OrphanCleanupResult {
  removedCount: number;
  reclaimedBytes: number;
}

export async function cleanupUnusedLocalMedia(
  database: WhipleashDB = defaultDb,
): Promise<OrphanCleanupResult> {
  const activeSongs = (await database.songs.toArray()).filter((s) => s.deletedAt === null);
  const referencedMediaIds = new Set<string>();

  for (const song of activeSongs) {
    if (song.coverMediaId) {
      referencedMediaIds.add(song.coverMediaId);
    }
    for (const block of song.blocks) {
      if (isMediaBlock(block)) {
        referencedMediaIds.add(block.mediaId);
      }
    }
  }

  const allBlobKeys = (await database.mediaBlobs.toCollection().primaryKeys()) as string[];
  const orphanIds = allBlobKeys.filter((mediaId) => !referencedMediaIds.has(mediaId));

  if (orphanIds.length === 0) {
    return { removedCount: 0, reclaimedBytes: 0 };
  }

  const orphanMetas = await database.mediaMeta.bulkGet(orphanIds);
  let reclaimedBytes = 0;
  for (const meta of orphanMetas) {
    reclaimedBytes += meta?.size ?? 0;
  }

  await database.transaction('rw', database.mediaBlobs, database.mediaMeta, async () => {
    await database.mediaBlobs.bulkDelete(orphanIds);
    await database.mediaMeta.bulkDelete(orphanIds);
  });

  return { removedCount: orphanIds.length, reclaimedBytes };
}
