import { db as defaultDb, type WhipleashDB } from '../db';
import { extractLowerExtension, normalizeMimeByExtension } from '../db/media';
import { HAS_USER_EDITED_KV_KEY } from '../db/mutations';
import type { Folder, MediaMeta, Setlist, Song } from '../db/schema';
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

export const SYNC_SCHEMA_VERSION = 1;
export const LARGE_MEDIA_THRESHOLD_BYTES = 26_214_400; // 25 MB

export const LAST_SYNC_KV_KEY = 'lastSyncAt';
const DRIVE_FOLDER_ROOT_KEY = 'driveFolder:root';
const DRIVE_FOLDER_META_KEY = 'driveFolder:meta';
const DRIVE_FOLDER_SONGS_KEY = 'driveFolder:songs';
const DRIVE_FOLDER_MEDIA_KEY = 'driveFolder:media';

// ---------------------------------------------------------------------------
// Clean DTO Serialization (strips local-only sync tracking fields)
// ---------------------------------------------------------------------------

export type FolderDTO = Omit<Folder, 'baseUpdatedAt' | 'localDirty'>;
export type SetlistDTO = Omit<Setlist, 'baseUpdatedAt' | 'localDirty'>;
export type SongDTO = Omit<Song, 'driveFileId' | 'baseUpdatedAt' | 'localDirty'>;

export interface FoldersFileEnvelope {
  schemaVersion: 1;
  items: FolderDTO[];
}

export interface SetlistsFileEnvelope {
  schemaVersion: 1;
  items: SetlistDTO[];
}

export interface SongFileEnvelope {
  schemaVersion: 1;
  song: SongDTO;
}

export function toFolderDTO(folder: Folder): FolderDTO {
  const { baseUpdatedAt: _b, localDirty: _d, ...dto } = folder;
  return dto;
}

export function toSetlistDTO(setlist: Setlist): SetlistDTO {
  const { baseUpdatedAt: _b, localDirty: _d, ...dto } = setlist;
  return dto;
}

export function toSongDTO(song: Song): SongDTO {
  const { driveFileId: _f, baseUpdatedAt: _b, localDirty: _d, ...dto } = song;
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

/**
 * Checks whether any local record (folders, songs, setlists, or local-only media)
 * has pending unsynced edits.
 */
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
// Core 3-Way Sync Engine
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

  // Pre-flight check: require token with >= 60s remaining before starting batch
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

      try {
        // 1. Deterministic /Whipleash/ tree resolution (adopt oldest folder before creating)
        onProgress?.({
          phase: 'resolving-folders',
          label: 'Connecting to /Whipleash/…',
        });
        ensureTokenHealthy();

        const [cachedRoot, cachedMeta, cachedSongs, cachedMedia] = await Promise.all([
          database.syncKV.get(DRIVE_FOLDER_ROOT_KEY),
          database.syncKV.get(DRIVE_FOLDER_META_KEY),
          database.syncKV.get(DRIVE_FOLDER_SONGS_KEY),
          database.syncKV.get(DRIVE_FOLDER_MEDIA_KEY),
        ]);

        const rootId = await driveApi.ensureFolder('Whipleash', undefined, cachedRoot?.value);
        const [metaFolderId, songsFolderId, mediaFolderId] = await Promise.all([
          driveApi.ensureFolder('meta', rootId, cachedMeta?.value),
          driveApi.ensureFolder('songs', rootId, cachedSongs?.value),
          driveApi.ensureFolder('media', rootId, cachedMedia?.value),
        ]);

        await database.syncKV.bulkPut([
          { key: DRIVE_FOLDER_ROOT_KEY, value: rootId },
          { key: DRIVE_FOLDER_META_KEY, value: metaFolderId },
          { key: DRIVE_FOLDER_SONGS_KEY, value: songsFolderId },
          { key: DRIVE_FOLDER_MEDIA_KEY, value: mediaFolderId },
        ]);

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
          remoteMediaById.set(extractMediaIdFromRemoteName(mf.name), mf);
        }

        // 3. FIRST-SYNC UNTOUCHED-SEED GUARD (Integration Guard #1)
        // On a fresh second device where the user has NOT edited anything yet,
        // drop the untouched initial sample folders/songs before importing Drive data
        // so we never upload duplicate "Band / Personal / Covers" or sample songs.
        const [lastSyncKV, hasUserEditedKV] = await Promise.all([
          database.syncKV.get(LAST_SYNC_KV_KEY),
          database.syncKV.get(HAS_USER_EDITED_KV_KEY),
        ]);
        const isFirstSync = !lastSyncKV?.value;
        const hasUserEdited = hasUserEditedKV?.value === '1';

        if (isFirstSync && !hasUserEdited && remoteFoldersFile) {
          await database.transaction('rw', database.folders, database.songs, async () => {
            await database.folders.clear();
            await database.songs.clear();
          });
        }

        // 4. UPLOAD LOCAL MEDIA BEFORE SONG JSONs (Integration Guard #2)
        // Guarantees an interrupted sync never leaves a Drive song pointing to missing media.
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

            const remoteName = remoteMediaFileName(meta.mediaId, meta.ext);
            const existingRemote =
              remoteMediaByName.get(remoteName) ?? remoteMediaById.get(meta.mediaId);

            if (existingRemote) {
              // Immutable write-once file already exists on Drive — adopt driveFileId
              await database.mediaMeta.update(meta.mediaId, {
                driveFileId: existingRemote.id,
                syncStatus: 'synced',
              });
              continue;
            }

            const blobRecord = await database.mediaBlobs.get(meta.mediaId);
            if (!blobRecord) {
              continue;
            }

            const uploaded = await driveApi.uploadMediaBinary(
              remoteName,
              mediaFolderId,
              meta.mimeType,
              blobRecord.data,
            );
            remoteMediaByName.set(remoteName, uploaded);
            remoteMediaById.set(meta.mediaId, uploaded);

            await database.mediaMeta.update(meta.mediaId, {
              driveFileId: uploaded.id,
              syncStatus: 'synced',
            });
            uploadedMedia += 1;
          }
        }

        // 5. MERGE FOLDERS (meta/folders.json) — union by ID, resolve by newest updatedAt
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
            mergedFoldersToPut.push({
              ...remote,
              baseUpdatedAt: remote.updatedAt,
              localDirty: 0,
            });
            mergedFolderDTOs.push(remote);
          } else if (local && !remote) {
            mergedFoldersToPut.push({
              ...local,
              baseUpdatedAt: local.updatedAt,
              localDirty: 0,
            });
            mergedFolderDTOs.push(toFolderDTO(local));
            foldersNeedUpload = true;
          } else if (local && remote) {
            if (local.updatedAt > remote.updatedAt) {
              mergedFoldersToPut.push({
                ...local,
                baseUpdatedAt: local.updatedAt,
                localDirty: 0,
              });
              mergedFolderDTOs.push(toFolderDTO(local));
              foldersNeedUpload = true;
            } else {
              mergedFoldersToPut.push({
                ...remote,
                baseUpdatedAt: remote.updatedAt,
                localDirty: 0,
              });
              mergedFolderDTOs.push(remote);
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

        // 6. MERGE SETLISTS (meta/setlists.json) — 3-way merge with Conflict Copy preservation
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

          if (remote && !local) {
            mergedSetlistsToPut.push({
              ...remote,
              baseUpdatedAt: remote.updatedAt,
              localDirty: 0,
            });
            mergedSetlistDTOs.push(remote);
          } else if (local && !remote) {
            mergedSetlistsToPut.push({
              ...local,
              baseUpdatedAt: local.updatedAt,
              localDirty: 0,
            });
            mergedSetlistDTOs.push(toSetlistDTO(local));
            setlistsNeedUpload = true;
          } else if (local && remote) {
            if (local.localDirty === 0) {
              if (remote.updatedAt > local.updatedAt) {
                mergedSetlistsToPut.push({
                  ...remote,
                  baseUpdatedAt: remote.updatedAt,
                  localDirty: 0,
                });
              } else if (local.baseUpdatedAt !== remote.updatedAt) {
                mergedSetlistsToPut.push({
                  ...local,
                  baseUpdatedAt: remote.updatedAt,
                  localDirty: 0,
                });
              }
              mergedSetlistDTOs.push(remote);
            } else if (remote.updatedAt === local.baseUpdatedAt) {
              // Clean local edit on top of same remote base -> local wins
              mergedSetlistsToPut.push({
                ...local,
                baseUpdatedAt: local.updatedAt,
                localDirty: 0,
              });
              mergedSetlistDTOs.push(toSetlistDTO(local));
              setlistsNeedUpload = true;
            } else {
              // TRUE SETLIST CONFLICT: preserve local as Conflict Copy, accept remote in original ID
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
                createdAt: now,
                updatedAt: now,
                deletedAt: null,
                baseUpdatedAt: now,
                localDirty: 0,
              };

              mergedSetlistsToPut.push({
                ...remote,
                baseUpdatedAt: remote.updatedAt,
                localDirty: 0,
              });
              mergedSetlistsToPut.push(conflictCopy);

              mergedSetlistDTOs.push(remote);
              mergedSetlistDTOs.push(toSetlistDTO(conflictCopy));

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

        // 7. 3-WAY MERGE SONGS (songs/<songId>.json)
        onProgress?.({ phase: 'merging-songs', label: 'Syncing songs…' });
        ensureTokenHealthy();

        const localSongs = await database.songs.toArray();
        const localSongMap = new Map(localSongs.map((s) => [s.id, s]));

        const remoteSongFileMap = new Map<string, DriveFileRecord>();
        for (const sf of songFiles) {
          if (sf.name.endsWith('.json')) {
            const songId = sf.name.slice(0, -'.json'.length);
            remoteSongFileMap.set(songId, sf);
          }
        }

        const allSongIds = new Set([...localSongMap.keys(), ...remoteSongFileMap.keys()]);

        for (const songId of allSongIds) {
          ensureTokenHealthy();
          const local = localSongMap.get(songId);
          const remoteFile = remoteSongFileMap.get(songId);

          if (remoteFile && !local) {
            // Remote exists, local missing -> insert locally
            const env = await driveApi.downloadJson<SongFileEnvelope>(remoteFile.id);
            if (!env?.song) continue;
            const remoteSong = env.song;
            await database.songs.put({
              ...remoteSong,
              driveFileId: remoteFile.id,
              baseUpdatedAt: remoteSong.updatedAt,
              localDirty: 0,
            });
            continue;
          }

          if (local && !remoteFile) {
            // Local exists, no remote -> upload local
            const uploaded = await driveApi.uploadJson(
              `${local.id}.json`,
              songsFolderId,
              { schemaVersion: SYNC_SCHEMA_VERSION, song: toSongDTO(local) } satisfies SongFileEnvelope,
              null,
            );
            await database.songs.update(local.id, {
              driveFileId: uploaded.id,
              baseUpdatedAt: local.updatedAt,
              localDirty: 0,
            });
            continue;
          }

          if (local && remoteFile) {
            const env = await driveApi.downloadJson<SongFileEnvelope>(remoteFile.id);
            if (!env?.song) continue;
            const remote = env.song;

            if (local.localDirty === 0) {
              if (remote.updatedAt > local.updatedAt) {
                await database.songs.put({
                  ...remote,
                  driveFileId: remoteFile.id,
                  baseUpdatedAt: remote.updatedAt,
                  localDirty: 0,
                });
              } else if (
                local.driveFileId !== remoteFile.id ||
                local.baseUpdatedAt !== remote.updatedAt
              ) {
                await database.songs.update(local.id, {
                  driveFileId: remoteFile.id,
                  baseUpdatedAt: remote.updatedAt,
                  localDirty: 0,
                });
              }
            } else if (remote.updatedAt === local.baseUpdatedAt) {
              // Clean local update on same base -> push to Drive
              const uploaded = await driveApi.uploadJson(
                `${local.id}.json`,
                songsFolderId,
                { schemaVersion: SYNC_SCHEMA_VERSION, song: toSongDTO(local) } satisfies SongFileEnvelope,
                remoteFile.id,
              );
              await database.songs.update(local.id, {
                driveFileId: uploaded.id,
                baseUpdatedAt: local.updatedAt,
                localDirty: 0,
              });
            } else {
              // TRUE SONG CONFLICT: clone local under new UUID + accept remote into original songId
              const now = Date.now();
              const conflictId = crypto.randomUUID();
              const conflictTitle = `${local.title} (Conflict Copy)`;

              const conflictCopy: Song = {
                ...local,
                id: conflictId,
                title: conflictTitle,
                createdAt: now,
                updatedAt: now,
                deletedAt: null,
                driveFileId: null,
                baseUpdatedAt: null,
                localDirty: 1,
              };

              const acceptedRemote: Song = {
                ...remote,
                driveFileId: remoteFile.id,
                baseUpdatedAt: remote.updatedAt,
                localDirty: 0,
              };

              await database.transaction('rw', database.songs, async () => {
                await database.songs.put(acceptedRemote);
                await database.songs.put(conflictCopy);
              });

              // Immediately upload the Conflict Copy to Drive
              const uploadedCopy = await driveApi.uploadJson(
                `${conflictCopy.id}.json`,
                songsFolderId,
                {
                  schemaVersion: SYNC_SCHEMA_VERSION,
                  song: toSongDTO(conflictCopy),
                } satisfies SongFileEnvelope,
                null,
              );

              await database.songs.update(conflictCopy.id, {
                driveFileId: uploadedCopy.id,
                baseUpdatedAt: conflictCopy.updatedAt,
                localDirty: 0,
              });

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

        // 8. OPTION A SEQUENTIAL AUTO-DOWNLOAD OF REFERENCED MEDIA
        const allMergedSongs = await database.songs.toArray();
        const referencedMedia = new Map<
          string,
          { fileName: string; mimeType?: string; fileSize?: number }
        >();

        for (const song of allMergedSongs) {
          if (song.deletedAt !== null) continue;
          for (const block of song.blocks) {
            if (!block.mediaId) continue;
            if (!referencedMedia.has(block.mediaId)) {
              referencedMedia.set(block.mediaId, {
                fileName: block.fileName || block.title || block.mediaId,
                mimeType: block.mimeType,
                fileSize: block.fileSize,
              });
            }
          }
        }

        const existingBlobKeys = new Set(
          (await database.mediaBlobs.toCollection().primaryKeys()) as string[],
        );

        const downloadQueue: MediaMeta[] = [];

        for (const [mediaId, refInfo] of referencedMedia.entries()) {
          if (existingBlobKeys.has(mediaId)) {
            continue;
          }

          const remoteFile = remoteMediaById.get(mediaId);
          const existingMeta = await database.mediaMeta.get(mediaId);
          const fileName = existingMeta?.fileName || refInfo.fileName || remoteFile?.name || mediaId;
          const inferredExt =
            existingMeta?.ext ||
            extractLowerExtension(fileName) ||
            (remoteFile ? extractLowerExtension(remoteFile.name) : '');
          const { mimeType: normalizedMime } = normalizeMimeByExtension(
            inferredExt ? `file.${inferredExt}` : fileName,
            existingMeta?.mimeType || refInfo.mimeType || remoteFile?.mimeType,
          );
          const remoteSize = remoteFile?.size ? Number(remoteFile.size) : undefined;
          const fileSize =
            (remoteSize && Number.isFinite(remoteSize) ? remoteSize : undefined) ??
            existingMeta?.size ??
            refInfo.fileSize ??
            0;

          const isLarge = fileSize > LARGE_MEDIA_THRESHOLD_BYTES;
          const nextMeta: MediaMeta = {
            mediaId,
            driveFileId: remoteFile?.id ?? existingMeta?.driveFileId ?? null,
            fileName,
            ext: inferredExt,
            mimeType: normalizedMime,
            size: fileSize,
            syncStatus: isLarge ? 'skipped-large' : 'remote-only',
            createdAt: existingMeta?.createdAt ?? Date.now(),
          };

          await database.mediaMeta.put(nextMeta);

          if (isLarge) {
            skippedLargeMedia += 1;
          } else if (nextMeta.driveFileId) {
            downloadQueue.push(nextMeta);
          }
        }

        // Sequential 1-by-1 download into mediaBlobs with live progress & pre-file 401 guard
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
            const data = await driveApi.downloadBinary(item.driveFileId!);
            await database.transaction('rw', database.mediaBlobs, database.mediaMeta, async () => {
              await database.mediaBlobs.put({ mediaId: item.mediaId, data });
              await database.mediaMeta.update(item.mediaId, {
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
            throw err;
          }
        }

        const completedAt = Date.now();
        await database.syncKV.put({ key: LAST_SYNC_KV_KEY, value: String(completedAt) });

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
// On-Demand Single Large Media Download (> 25 MB skipped-large or remote-only)
// ---------------------------------------------------------------------------

export async function downloadSingleMediaOnDemand(
  mediaId: string,
  options: Pick<RunSyncOptions, 'database' | 'driveApi' | 'getToken' | 'onAuthExpired'> = {},
): Promise<{ ok: true; size: number } | { ok: false; reason: 'auth-required' | 'not-found' | 'error'; message?: string }> {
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
    let driveFileId = meta.driveFileId;

    // Resolve driveFileId from /Whipleash/media/ if not cached yet
    if (!driveFileId) {
      const cachedMediaFolder = await database.syncKV.get(DRIVE_FOLDER_MEDIA_KEY);
      if (cachedMediaFolder?.value) {
        const files = await driveApi.listFiles(
          `'${escapeQueryVal(cachedMediaFolder.value)}' in parents and trashed=false`,
        );
        const match = files.find((f) => extractMediaIdFromRemoteName(f.name) === mediaId);
        if (match) driveFileId = match.id;
      }
    }

    if (!driveFileId) {
      return {
        ok: false,
        reason: 'not-found',
        message: 'File has not been uploaded to Google Drive yet.',
      };
    }

    const data = await driveApi.downloadBinary(driveFileId);
    await database.transaction('rw', database.mediaBlobs, database.mediaMeta, async () => {
      await database.mediaBlobs.put({ mediaId, data });
      await database.mediaMeta.update(mediaId, {
        driveFileId,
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
// Reference-Counted Orphan Media Cleanup
// ONLY deletes a local mediaBlob when ZERO non-deleted songs (including Conflict Copies) reference it.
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
    for (const block of song.blocks) {
      if (block.mediaId) {
        referencedMediaIds.add(block.mediaId);
      }
    }
  }

  const allBlobs = await database.mediaBlobs.toArray();
  const orphanIds: string[] = [];
  let reclaimedBytes = 0;

  for (const blob of allBlobs) {
    if (!referencedMediaIds.has(blob.mediaId)) {
      orphanIds.push(blob.mediaId);
      reclaimedBytes += blob.data?.byteLength ?? 0;
    }
  }

  if (orphanIds.length === 0) {
    return { removedCount: 0, reclaimedBytes: 0 };
  }

  await database.transaction('rw', database.mediaBlobs, database.mediaMeta, async () => {
    await database.mediaBlobs.bulkDelete(orphanIds);
    await database.mediaMeta.bulkDelete(orphanIds);
  });

  return { removedCount: orphanIds.length, reclaimedBytes };
}
