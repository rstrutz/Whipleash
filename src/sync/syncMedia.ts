import { db as defaultDb, type WhipleashDB } from '../db';
import { extractLowerExtension, normalizeMimeByExtension } from '../db/media';
import { isMediaBlock, type MediaMeta } from '../db/schema';
import { getSyncKV, type MediaCacheMode } from '../db/syncKV';
import { SyncAuthError, SyncConflictError } from './errors';
import { getSyncProvider, type RemoteFileMeta, type SyncProvider } from './providers';

export const LARGE_MEDIA_THRESHOLD_BYTES = 26_214_400; // 25 MB
export const COVER_ART_MAX_AUTO_CACHE_BYTES = 30_720; // 30 KB
export const REMOTE_ORPHAN_GRACE_MS = 7 * 24 * 60 * 60 * 1_000; // 7 days

export interface MediaSyncErrorItem {
  mediaId: string;
  name: string;
  direction: 'upload' | 'download';
  message: string;
}

export interface MediaUploadResult {
  uploadedCount: number;
  mediaErrors: MediaSyncErrorItem[];
  updatedRemoteFiles: RemoteFileMeta[];
}

export interface MediaCacheResult {
  downloadedCount: number;
  skippedLargeMedia: number;
  pausedMediaRemaining: number;
  authRequired: boolean;
  mediaErrors: MediaSyncErrorItem[];
}

export interface RemoteOrphanCleanupResult {
  deletedPaths: string[];
}

export interface OrphanCleanupResult {
  removedCount: number;
  reclaimedBytes: number;
}

export function remoteMediaFileName(mediaId: string, ext: string): string {
  const cleanExt = ext.trim().replace(/^\./, '').toLowerCase();
  return cleanExt ? `${mediaId}.${cleanExt}` : mediaId;
}

export function extractMediaIdFromRemoteName(name: string): string {
  const dot = name.indexOf('.');
  return dot > 0 ? name.slice(0, dot) : name;
}

/**
 * Media-before-JSON upload pass: uploads all `syncStatus === 'local-only'` blobs
 * BEFORE song JSONs are written so songs never reference missing remote blobs.
 * Isolates non-401 per-item failures cleanly (`syncStatus = 'error'`).
 */
export async function uploadLocalMedia(
  provider: SyncProvider,
  database: WhipleashDB,
  remoteMediaFiles: RemoteFileMeta[],
  opts?: {
    signal?: AbortSignal;
    onProgress?: (completed: number, total: number, label: string) => void;
  },
): Promise<MediaUploadResult> {
  const remoteByName = new Map<string, RemoteFileMeta>();
  const remoteById = new Map<string, RemoteFileMeta>();
  const updatedRemoteFiles = [...remoteMediaFiles];

  for (const rf of remoteMediaFiles) {
    remoteByName.set(rf.name, rf);
    remoteById.set(extractMediaIdFromRemoteName(rf.name), rf);
  }

  const localOnlyMedia = await database.mediaMeta
    .where('syncStatus')
    .equals('local-only')
    .toArray();

  let uploadedCount = 0;
  const mediaErrors: MediaSyncErrorItem[] = [];

  for (let i = 0; i < localOnlyMedia.length; i += 1) {
    const meta = localOnlyMedia[i];
    opts?.onProgress?.(i, localOnlyMedia.length, `Uploading media ${i + 1} / ${localOnlyMedia.length}…`);

    const ext = extractLowerExtension(meta.name);
    const remoteName = remoteMediaFileName(meta.mediaId, ext);
    const existingRemote = remoteByName.get(remoteName) ?? remoteById.get(meta.mediaId);

    if (existingRemote) {
      await database.mediaMeta.update(meta.mediaId, { syncStatus: 'synced' });
      continue;
    }

    const blobRecord = await database.mediaBlobs.get(meta.mediaId);
    if (!blobRecord) {
      continue;
    }

    const remotePath = `media/${remoteName}`;
    try {
      const uploaded = await provider.writeFile(remotePath, blobRecord.data, {
        contentType: meta.mimeType || 'application/octet-stream',
        signal: opts?.signal,
      });
      remoteByName.set(uploaded.name, uploaded);
      remoteById.set(meta.mediaId, uploaded);
      updatedRemoteFiles.push(uploaded);
      await database.mediaMeta.update(meta.mediaId, { syncStatus: 'synced' });
      uploadedCount += 1;
    } catch (err) {
      if (err instanceof SyncAuthError) {
        throw err;
      }
      if (err instanceof SyncConflictError) {
        // Media files are immutable by UUID; conflict means another device already uploaded it.
        await database.mediaMeta.update(meta.mediaId, { syncStatus: 'synced' });
        continue;
      }

      // Per-media non-401 error isolation
      await database.mediaMeta.update(meta.mediaId, { syncStatus: 'error' });
      mediaErrors.push({
        mediaId: meta.mediaId,
        name: meta.name,
        direction: 'upload',
        message: err instanceof Error ? err.message : 'Media upload failed.',
      });
    }
  }

  return {
    uploadedCount,
    mediaErrors,
    updatedRemoteFiles,
  };
}

/**
 * Sequential remote media caching pass:
 * - ZERO `db.mediaBlobs.toArray()` (uses `primaryKeys()` only — Audit A1).
 * - Honors `syncKV['mediaCacheMode']`:
 *   - `'auto'` (default): caches remote media <= 25 MB; marks > 25 MB as `'remote-only'`.
 *   - `'on-demand'`: marks non-cover remote media as `'remote-only'`.
 *   - ALWAYS auto-caches cover art (<= 30 KB referenced by `song.coverMediaId`) in BOTH modes.
 * - Isolates per-media non-401 errors (`syncStatus = 'error'`) without aborting remaining items.
 */
export async function cacheRemoteMedia(
  provider: SyncProvider,
  database: WhipleashDB,
  remoteMediaFiles: RemoteFileMeta[],
  opts?: {
    signal?: AbortSignal;
    onProgress?: (completed: number, total: number, label: string) => void;
  },
): Promise<MediaCacheResult> {
  const remoteById = new Map<string, RemoteFileMeta>();
  for (const rf of remoteMediaFiles) {
    remoteById.set(extractMediaIdFromRemoteName(rf.name), rf);
  }

  const [allSongs, existingBlobKeysRaw, cacheModeRaw] = await Promise.all([
    database.songs.toArray(),
    database.mediaBlobs.toCollection().primaryKeys() as Promise<string[]>,
    getSyncKV('mediaCacheMode', database),
  ]);

  const mediaCacheMode: MediaCacheMode = cacheModeRaw === 'on-demand' ? 'on-demand' : 'auto';
  const existingBlobKeys = new Set(existingBlobKeysRaw);

  const referencedMedia = new Map<
    string,
    { fileName: string; mimeType?: string; isCover: boolean }
  >();

  for (const song of allSongs) {
    if (song.deletedAt !== null || song.purgedAt != null) continue;

    if (song.coverMediaId) {
      const prev = referencedMedia.get(song.coverMediaId);
      referencedMedia.set(song.coverMediaId, {
        fileName: prev?.fileName || `${song.coverMediaId}.jpg`,
        mimeType: prev?.mimeType || 'image/jpeg',
        isCover: true,
      });
    }

    for (const block of song.blocks) {
      if (!isMediaBlock(block)) continue;
      if (!referencedMedia.has(block.mediaId)) {
        referencedMedia.set(block.mediaId, {
          fileName: block.fileName || block.title || block.mediaId,
          mimeType: 'mimeType' in block ? block.mimeType : undefined,
          isCover: false,
        });
      }
    }
  }

  const downloadQueue: Array<{ meta: MediaMeta; remoteFile: RemoteFileMeta }> = [];
  let skippedLargeMedia = 0;

  for (const [mediaId, refInfo] of referencedMedia.entries()) {
    if (existingBlobKeys.has(mediaId)) continue;

    const remoteFile = remoteById.get(mediaId);
    const existingMeta = await database.mediaMeta.get(mediaId);

    const name = existingMeta?.name || refInfo.fileName || remoteFile?.name || mediaId;
    const inferredExt =
      extractLowerExtension(name) ||
      (remoteFile ? extractLowerExtension(remoteFile.name) : '');
    const { mimeType: normalizedMime } = normalizeMimeByExtension(
      inferredExt ? `file.${inferredExt}` : name,
      existingMeta?.mimeType || refInfo.mimeType,
    );

    const size =
      (remoteFile && Number.isFinite(remoteFile.size) && remoteFile.size > 0
        ? remoteFile.size
        : undefined) ??
      existingMeta?.size ??
      0;

    const nextMeta: MediaMeta = {
      mediaId,
      name,
      mimeType: normalizedMime,
      size,
      syncStatus: 'remote-only',
    };
    await database.mediaMeta.put(nextMeta);

    if (!remoteFile) continue;

    const isAutoCacheCover =
      refInfo.isCover && (size === 0 || size <= COVER_ART_MAX_AUTO_CACHE_BYTES);

    if (isAutoCacheCover) {
      downloadQueue.push({ meta: nextMeta, remoteFile });
      continue;
    }

    if (mediaCacheMode === 'on-demand') {
      continue;
    }

    if (size > LARGE_MEDIA_THRESHOLD_BYTES) {
      skippedLargeMedia += 1;
      continue;
    }

    downloadQueue.push({ meta: nextMeta, remoteFile });
  }

  let downloadedCount = 0;
  const mediaErrors: MediaSyncErrorItem[] = [];

  for (let i = 0; i < downloadQueue.length; i += 1) {
    const item = downloadQueue[i];
    opts?.onProgress?.(i, downloadQueue.length, `Caching media ${i + 1} / ${downloadQueue.length}…`);

    try {
      const { data } = await provider.readFile(item.remoteFile.path, opts?.signal);
      await database.transaction('rw', database.mediaBlobs, database.mediaMeta, async () => {
        await database.mediaBlobs.put({ mediaId: item.meta.mediaId, data });
        await database.mediaMeta.update(item.meta.mediaId, {
          size: data.byteLength,
          syncStatus: 'synced',
        });
      });
      downloadedCount += 1;
    } catch (err) {
      if (err instanceof SyncAuthError) {
        return {
          downloadedCount,
          skippedLargeMedia,
          pausedMediaRemaining: downloadQueue.length - i,
          authRequired: true,
          mediaErrors,
        };
      }

      // Per-media non-401 error isolation
      await database.mediaMeta.update(item.meta.mediaId, { syncStatus: 'error' });
      mediaErrors.push({
        mediaId: item.meta.mediaId,
        name: item.meta.name,
        direction: 'download',
        message: err instanceof Error ? err.message : 'Media download failed.',
      });
    }
  }

  return {
    downloadedCount,
    skippedLargeMedia,
    pausedMediaRemaining: 0,
    authRequired: false,
    mediaErrors,
  };
}

/**
 * Safe 7-Day Grace Remote `/media/` Orphan Cleanup:
 * ONLY call after a complete, error-free sync cycle where all active + binned songs are known.
 * Deletes remote `media/<id>.<ext>` unreferenced by every `!song.purgedAt` song
 * (both `blocks[].mediaId` AND `coverMediaId`) AND whose remote `modifiedTime` > 7 days old.
 */
export async function cleanupOrphanRemoteMedia(
  provider: SyncProvider,
  database: WhipleashDB,
  remoteMediaFiles: RemoteFileMeta[],
  now = Date.now(),
  signal?: AbortSignal,
): Promise<RemoteOrphanCleanupResult> {
  if (remoteMediaFiles.length === 0) {
    return { deletedPaths: [] };
  }

  const allSongs = await database.songs.toArray();
  const protectedMediaIds = new Set<string>();

  for (const song of allSongs) {
    // Protect ALL non-purged songs (both active AND soft-deleted/binned songs!)
    if (song.purgedAt != null) continue;
    if (song.coverMediaId) {
      protectedMediaIds.add(song.coverMediaId);
    }
    for (const block of song.blocks) {
      if (isMediaBlock(block)) {
        protectedMediaIds.add(block.mediaId);
      }
    }
  }

  const deletedPaths: string[] = [];

  for (const file of remoteMediaFiles) {
    const mediaId = extractMediaIdFromRemoteName(file.name);
    if (!mediaId || protectedMediaIds.has(mediaId)) continue;

    const modifiedMs = Date.parse(file.modifiedTime);
    if (!Number.isFinite(modifiedMs)) continue;
    if (now - modifiedMs <= REMOTE_ORPHAN_GRACE_MS) continue;

    try {
      await provider.deleteFile(file.path, signal);
      deletedPaths.push(file.path);
    } catch (err) {
      if (err instanceof SyncAuthError) {
        throw err;
      }
      // Best-effort remote orphan cleanup — ignore individual non-auth delete failures
    }
  }

  return { deletedPaths };
}

// ---------------------------------------------------------------------------
// On-Demand Single Remote Media Download (Provider-Agnostic)
// ---------------------------------------------------------------------------

export type DownloadMediaFailureReason = 'auth-required' | 'not-found' | 'error';

export async function downloadSingleMediaOnDemand(
  mediaId: string,
  options: {
    database?: WhipleashDB;
    provider?: SyncProvider;
    signal?: AbortSignal;
  } = {},
): Promise<
  | { ok: true; size: number }
  | { ok: false; reason: DownloadMediaFailureReason; message?: string }
> {
  const database = options.database ?? defaultDb;

  let provider = options.provider;
  if (!provider) {
    const conn = await getSyncKV('activeConnection', database);
    if (!conn) {
      return { ok: false, reason: 'auth-required', message: 'Not connected to cloud sync.' };
    }
    provider = getSyncProvider(conn.provider);
  }

  const authed = await provider.isAuthenticated();
  if (!authed) {
    return { ok: false, reason: 'auth-required' };
  }

  const meta = await database.mediaMeta.get(mediaId);
  if (!meta) {
    return { ok: false, reason: 'not-found', message: 'Media metadata not found.' };
  }

  try {
    const remoteFiles = await provider.listFiles('media', options.signal);
    const match = remoteFiles.find((f) => extractMediaIdFromRemoteName(f.name) === mediaId);
    if (!match) {
      return {
        ok: false,
        reason: 'not-found',
        message: 'File has not been uploaded to cloud storage yet.',
      };
    }

    const { data } = await provider.readFile(match.path, options.signal);
    await database.transaction('rw', database.mediaBlobs, database.mediaMeta, async () => {
      await database.mediaBlobs.put({ mediaId, data });
      await database.mediaMeta.update(mediaId, {
        size: data.byteLength,
        syncStatus: 'synced',
      });
    });

    return { ok: true, size: data.byteLength };
  } catch (err) {
    if (err instanceof SyncAuthError) {
      return { ok: false, reason: 'auth-required' };
    }
    await database.mediaMeta.update(mediaId, { syncStatus: 'error' }).catch(() => {});
    return {
      ok: false,
      reason: 'error',
      message: err instanceof Error ? err.message : 'Download failed.',
    };
  }
}

// ---------------------------------------------------------------------------
// Zero-OOM Reference-Counted Local Orphan Media Cleanup
// Uses primaryKeys() + mediaMeta.bulkGet() — NEVER calls mediaBlobs.toArray().
// ---------------------------------------------------------------------------

export async function cleanupUnusedLocalMedia(
  database: WhipleashDB = defaultDb,
): Promise<OrphanCleanupResult> {
  const activeSongs = (await database.songs.toArray()).filter(
    (s) => s.deletedAt === null && s.purgedAt == null,
  );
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
