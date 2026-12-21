import type JSZip from 'jszip';
import { db as defaultDb, type WhipleashDB } from '../db';
import { extractLowerExtension, normalizeMimeByExtension } from '../db/media';
import { enforceBinCap, toPurgedFolderRecord, toPurgedSongRecord } from '../db/mutations/bin';
import { clearAllPendingFlushes } from '../db/mutations/wal';
import {
  isAudioBlock,
  isMediaBlock,
  isUnknownSongBlock,
  SUPPORTED_SCHEMA_VERSION,
  type EpochMs,
  type Folder,
  type MediaMeta,
  type Setlist,
  type SetlistItem,
  type Song,
} from '../db/schema';
import { getSyncKV, serializeSyncKVValue } from '../db/syncKV';
import { audioCoordinator } from '../utils/audioCoordinator';
import { SyncSchemaTooNewError } from './errors';
import { getSyncProvider, type SyncProvider } from './providers';
import { triggerBlobDownload } from './rawShare';
import { validateMediaMetaList, type ShareMediaMetaDTO } from './shareBundle';
import {
  isPickerAbortError,
  streamZipEntriesToBlob,
  streamZipEntriesToFileHandle,
  type SaveFileHandleLike,
  type ZipStreamEntry,
} from './streamingZip';
import { extractMediaIdFromRemoteName, remoteMediaFileName } from './syncMedia';
import { broadcastSyncMessage } from './syncRunner';
import {
  serializeFoldersEnvelope,
  serializeSetlistsEnvelope,
  serializeSongEnvelope,
  toRemoteSetlistDTO,
  toRemoteSongDTO,
  validateFoldersEnvelope,
  validateSetlistsEnvelope,
  validateSongEnvelope,
  type RemoteFolderDTO,
  type RemoteSetlistDTO,
  type RemoteSongDTO,
} from './validators';

export const BACKUP_WARN_MOBILE_BYTES = 100 * 1024 * 1024; // 100 MB
export const BACKUP_WARN_DESKTOP_BYTES = 400 * 1024 * 1024; // 400 MB

export interface BackupManifest {
  format: 'whipleash-backup';
  schemaVersion: typeof SUPPORTED_SCHEMA_VERSION;
  exportedAt: EpochMs;
  appVersion: '2.0.0';
  includesAudio: boolean;
  counts: {
    folders: number;
    songs: number;
    setlists: number;
    binnedItems: number;
    mediaFiles: number;
  };
}

export interface BackupPreflightResult {
  folderCount: number;
  songCount: number;
  setlistCount: number;
  binnedCount: number;
  mediaCount: number;
  audioMediaCount: number;
  totalBytes: number;
  audioBytes: number;
  nonAudioBytes: number;
  warnBytes: number;
  exceedsWarning: boolean;
}

export interface BackupZipResult {
  blob: Blob;
  fileName: string;
  sizeBytes: number;
  manifest: BackupManifest;
  folderCount: number;
  setlistCount: number;
  songCount: number;
  binnedCount: number;
  mediaCount: number;
}

export function buildBackupZipFileName(skipLargeAudio = false): string {
  const today = new Date().toISOString().slice(0, 10);
  const suffix = skipLargeAudio ? '-no-audio' : '';
  return `whipleash-backup-${today}${suffix}.zip`;
}

export interface ParsedBackupZip {
  manifest: BackupManifest;
  folders: RemoteFolderDTO[];
  setlists: RemoteSetlistDTO[];
  songs: RemoteSongDTO[];
  mediaMetas: ShareMediaMetaDTO[];
  mediaZipPaths: Map<string, string>;
  totalMediaBytes: number;
  quotaWarning?: string;
  zip: JSZip;
}

export type InspectBackupZipResult =
  | { ok: true; backup: ParsedBackupZip }
  | { ok: false; reason: 'is-share-bundle'; file: File; message: string }
  | { ok: false; reason: 'schema-too-new'; foundVersion: number; message: string }
  | { ok: false; reason: 'invalid-backup'; message: string };

export type RestoreBackupOptions =
  | {
      mode: 'merge';
      database?: WhipleashDB;
      now?: EpochMs;
    }
  | {
      mode: 'replace';
      cloudAction: 'disconnect' | 'overwrite-cloud';
      database?: WhipleashDB;
      provider?: SyncProvider;
      now?: EpochMs;
    };

export interface RestoreBackupResult {
  mode: 'merge' | 'replace';
  restoredFolders: number;
  restoredSongs: number;
  restoredSetlists: number;
  restoredMedia: number;
  skippedIdentical: number;
  createdCopies: number;
  shouldTriggerSync: boolean;
}

function collectLiveReferencedMedia(
  songs: Song[],
  skipLargeAudio: boolean,
): { includedIds: Set<string>; audioIds: Set<string> } {
  const includedIds = new Set<string>();
  const audioIds = new Set<string>();

  for (const song of songs) {
    if (song.purgedAt != null) continue;
    if (song.coverMediaId) {
      includedIds.add(song.coverMediaId);
    }
    for (const block of song.blocks) {
      if (isUnknownSongBlock(block)) continue;
      if (isAudioBlock(block)) {
        audioIds.add(block.mediaId);
        if (!skipLargeAudio) {
          includedIds.add(block.mediaId);
        }
      } else if (isMediaBlock(block)) {
        includedIds.add(block.mediaId);
      }
    }
  }

  return { includedIds, audioIds };
}

/**
 * Zero-blob preflight size check for full library backups.
 */
export async function preflightBackupZip(
  isMobile: boolean,
  database: WhipleashDB = defaultDb,
  opts?: { canStreamToDisk?: boolean },
): Promise<BackupPreflightResult> {
  const [folders, setlists, songs, mediaMetas, blobKeys] = await Promise.all([
    database.folders.toArray(),
    database.setlists.toArray(),
    database.songs.toArray(),
    database.mediaMeta.toArray(),
    database.mediaBlobs.toCollection().primaryKeys() as Promise<string[]>,
  ]);

  const exportFolders = folders.filter((f) => f.purgedAt == null);
  const exportSetlists = setlists.filter((s) => s.deletedAt === null);
  const exportSongs = songs.filter((s) => s.purgedAt == null);
  const binnedCount =
    exportFolders.filter((f) => f.deletedAt !== null).length +
    exportSongs.filter((s) => s.deletedAt !== null).length;

  const { includedIds, audioIds } = collectLiveReferencedMedia(exportSongs, false);
  const metaMap = new Map(mediaMetas.map((m) => [m.mediaId, m]));
  const cachedSet = new Set(blobKeys);

  let totalMediaBytes = 0;
  let audioBytes = 0;
  let mediaCount = 0;
  let audioMediaCount = 0;

  for (const mediaId of includedIds) {
    if (!cachedSet.has(mediaId)) continue;
    const size = metaMap.get(mediaId)?.size ?? 0;
    totalMediaBytes += size;
    mediaCount += 1;
    if (audioIds.has(mediaId)) {
      audioBytes += size;
      audioMediaCount += 1;
    }
  }

  const jsonOverhead = 4096 + exportSongs.length * 4096 + exportFolders.length * 512 + exportSetlists.length * 1024;
  const totalBytes = totalMediaBytes + jsonOverhead;
  const nonAudioBytes = Math.max(0, totalBytes - audioBytes);
  const canStream = Boolean(!isMobile && opts?.canStreamToDisk);
  const warnBytes = isMobile ? BACKUP_WARN_MOBILE_BYTES : BACKUP_WARN_DESKTOP_BYTES;

  return {
    folderCount: exportFolders.length,
    songCount: exportSongs.length,
    setlistCount: exportSetlists.length,
    binnedCount,
    mediaCount,
    audioMediaCount,
    totalBytes,
    audioBytes,
    nonAudioBytes,
    warnBytes,
    exceedsWarning: canStream ? false : totalBytes > warnBytes,
  };
}

interface PreparedBackupStream {
  entries: AsyncIterable<ZipStreamEntry>;
  getSummary: () => {
    manifest: BackupManifest;
    folderCount: number;
    setlistCount: number;
    songCount: number;
    binnedCount: number;
    mediaCount: number;
  };
}

async function prepareBackupStream(options: {
  database?: WhipleashDB;
  skipLargeAudio?: boolean;
} = {}): Promise<PreparedBackupStream> {
  const database = options.database ?? defaultDb;
  const skipLargeAudio = Boolean(options.skipLargeAudio);

  const [folders, setlists, songs, mediaMetas, blobKeys] = await Promise.all([
    database.folders.toArray(),
    database.setlists.toArray(),
    database.songs.toArray(),
    database.mediaMeta.toArray(),
    database.mediaBlobs.toCollection().primaryKeys() as Promise<string[]>,
  ]);

  // Exclude purgedAt stubs (Folders & Songs) and deletedAt tombstones (Setlists)
  const exportFolders = folders.filter((f) => f.purgedAt == null);
  const exportSetlists = setlists.filter((s) => s.deletedAt === null);
  const exportSongs = songs.filter((s) => s.purgedAt == null);
  const binnedCount =
    exportFolders.filter((f) => f.deletedAt !== null).length +
    exportSongs.filter((s) => s.deletedAt !== null).length;

  const { includedIds } = collectLiveReferencedMedia(exportSongs, skipLargeAudio);
  const cachedKeySet = new Set(blobKeys);
  const metaMap = new Map(mediaMetas.map((m) => [m.mediaId, m]));
  const exportedAt = Date.now();
  const lastModified = new Date(exportedAt);

  let finalManifest: BackupManifest = {
    format: 'whipleash-backup',
    schemaVersion: SUPPORTED_SCHEMA_VERSION,
    exportedAt,
    appVersion: '2.0.0',
    includesAudio: !skipLargeAudio,
    counts: {
      folders: exportFolders.length,
      songs: exportSongs.length,
      setlists: exportSetlists.length,
      binnedItems: binnedCount,
      mediaFiles: 0,
    },
  };
  let exportedMediaCount = 0;

  async function* generateEntries(): AsyncGenerator<ZipStreamEntry> {
    yield {
      name: 'meta/folders.json',
      input: JSON.stringify(serializeFoldersEnvelope(exportFolders, exportedAt), null, 2),
      lastModified,
    };
    yield {
      name: 'meta/setlists.json',
      input: JSON.stringify(serializeSetlistsEnvelope(exportSetlists, exportedAt), null, 2),
      lastModified,
    };

    for (const song of exportSongs) {
      yield {
        name: `songs/${song.id}.json`,
        input: JSON.stringify(serializeSongEnvelope(song), null, 2),
        lastModified,
      };
    }

    // Stream ONLY referenced live media blobs sequentially one-by-one by primary key (Guardrail #2)
    const exportedMediaMetas: ShareMediaMetaDTO[] = [];
    for (const mediaId of includedIds) {
      if (!cachedKeySet.has(mediaId)) continue;
      const blobRecord = await database.mediaBlobs.get(mediaId);
      if (!blobRecord) continue;

      const meta = metaMap.get(mediaId);
      const name = meta?.name || mediaId;
      const ext = extractLowerExtension(name);
      const { mimeType } = normalizeMimeByExtension(name, meta?.mimeType);
      const fileName = remoteMediaFileName(mediaId, ext);

      yield {
        name: `media/${fileName}`,
        input: blobRecord.data,
        lastModified,
      };

      exportedMediaMetas.push({
        mediaId,
        name,
        mimeType,
        size: blobRecord.data.byteLength,
      });
    }

    exportedMediaCount = exportedMediaMetas.length;

    yield {
      name: 'meta/mediaMeta.json',
      input: JSON.stringify(
        {
          schemaVersion: SUPPORTED_SCHEMA_VERSION,
          mediaMeta: exportedMediaMetas,
        },
        null,
        2,
      ),
      lastModified,
    };

    finalManifest = {
      format: 'whipleash-backup',
      schemaVersion: SUPPORTED_SCHEMA_VERSION,
      exportedAt,
      appVersion: '2.0.0',
      includesAudio: !skipLargeAudio,
      counts: {
        folders: exportFolders.length,
        songs: exportSongs.length,
        setlists: exportSetlists.length,
        binnedItems: binnedCount,
        mediaFiles: exportedMediaCount,
      },
    };

    yield {
      name: 'manifest.json',
      input: JSON.stringify(finalManifest, null, 2),
      lastModified,
    };
  }

  return {
    entries: generateEntries(),
    getSummary: () => ({
      manifest: finalManifest,
      folderCount: exportFolders.length,
      setlistCount: exportSetlists.length,
      songCount: exportSongs.length,
      binnedCount,
      mediaCount: exportedMediaCount,
    }),
  };
}

/**
 * Pure V2-native full `.zip` library backup builder (`schemaVersion: 2`, zero V1 heuristics):
 * - Excludes `purgedAt` stubs, deleted Setlist tombstones, and unreferenced orphan blobs.
 * - Includes `manifest.json` and `meta/mediaMeta.json`.
 * - Lazily streams cached media blobs sequentially one-by-one via `client-zip` STORE mode
 *   (never `mediaBlobs.toArray()`, zero `jszip` export double-buffering).
 */
export async function buildLocalBackupZip(
  options: {
    database?: WhipleashDB;
    skipLargeAudio?: boolean;
  } = {},
): Promise<BackupZipResult> {
  const prepared = await prepareBackupStream(options);
  const blob = await streamZipEntriesToBlob(prepared.entries);
  const summary = prepared.getSummary();
  const fileName = buildBackupZipFileName(options.skipLargeAudio);

  return {
    blob,
    fileName,
    sizeBytes: blob.size,
    ...summary,
  };
}

export async function exportLocalBackupZip(
  options: {
    database?: WhipleashDB;
    skipLargeAudio?: boolean;
    fileName?: string;
    /** Pre-acquired synchronously on user click via `requestStreamingSaveFileHandle()`. */
    fileHandlePromise?: Promise<SaveFileHandleLike> | null;
  } = {},
): Promise<{
  fileName: string;
  sizeBytes: number;
  songCount: number;
  mediaCount: number;
  cancelled?: boolean;
  streamedToDisk?: boolean;
}> {
  const fileName = options.fileName || buildBackupZipFileName(options.skipLargeAudio);

  if (options.fileHandlePromise) {
    let fileHandle: SaveFileHandleLike;
    try {
      fileHandle = await options.fileHandlePromise;
    } catch (err) {
      if (isPickerAbortError(err)) {
        return {
          fileName,
          sizeBytes: 0,
          songCount: 0,
          mediaCount: 0,
          cancelled: true,
        };
      }
      throw err;
    }

    const prepared = await prepareBackupStream({
      database: options.database,
      skipLargeAudio: options.skipLargeAudio,
    });
    const { sizeBytes } = await streamZipEntriesToFileHandle(prepared.entries, fileHandle);
    const summary = prepared.getSummary();
    return {
      fileName: fileHandle.name || fileName,
      sizeBytes,
      songCount: summary.songCount,
      mediaCount: summary.mediaCount,
      streamedToDisk: true,
    };
  }

  const built = await buildLocalBackupZip(options);
  triggerBlobDownload(built.blob, fileName);

  return {
    fileName,
    sizeBytes: built.sizeBytes,
    songCount: built.songCount,
    mediaCount: built.mediaCount,
    streamedToDisk: false,
  };
}

/**
 * Inspects and validates a V2 `.zip` full backup archive.
 * Smart auto-handoff: if a `whipleash-share` bundle is passed here, returns
 * `{ ok: false, reason: 'is-share-bundle', file }` so the UI hands off seamlessly
 * to `<ImportPreviewModal>`.
 */
export async function inspectBackupZip(file: File): Promise<InspectBackupZipResult> {
  const { default: JSZipCtor } = await import('jszip');
  let zip: JSZip;
  try {
    const buffer = await file.arrayBuffer();
    zip = await JSZipCtor.loadAsync(buffer);
  } catch {
    return {
      ok: false,
      reason: 'invalid-backup',
      message: 'Selected file is not a valid .zip archive.',
    };
  }

  const manifestEntry = zip.file('manifest.json');
  if (!manifestEntry) {
    return {
      ok: false,
      reason: 'invalid-backup',
      message:
        'Missing manifest.json. Whipleash V2 only restores native V2 backups (schemaVersion: 2).',
    };
  }

  let manifestRaw: unknown;
  try {
    manifestRaw = JSON.parse(await manifestEntry.async('text')) as unknown;
  } catch {
    return {
      ok: false,
      reason: 'invalid-backup',
      message: 'manifest.json inside this backup is corrupted.',
    };
  }

  if (!manifestRaw || typeof manifestRaw !== 'object' || Array.isArray(manifestRaw)) {
    return {
      ok: false,
      reason: 'invalid-backup',
      message: 'manifest.json must be a JSON object.',
    };
  }

  const mObj = manifestRaw as Record<string, unknown>;
  if (typeof mObj.schemaVersion === 'number' && mObj.schemaVersion > SUPPORTED_SCHEMA_VERSION) {
    const err = new SyncSchemaTooNewError(mObj.schemaVersion, SUPPORTED_SCHEMA_VERSION);
    return {
      ok: false,
      reason: 'schema-too-new',
      foundVersion: err.foundVersion,
      message: err.message,
    };
  }

  // Smart Auto-Handoff for .whipleash.zip Share Bundles
  if (mObj.format === 'whipleash-share') {
    return {
      ok: false,
      reason: 'is-share-bundle',
      file,
      message: 'Detected a shared Whipleash bundle. Opening Import Preview.',
    };
  }

  if (mObj.format !== 'whipleash-backup' || mObj.schemaVersion !== SUPPORTED_SCHEMA_VERSION) {
    return {
      ok: false,
      reason: 'invalid-backup',
      message: 'Unsupported backup format or schema version (Whipleash V2 requires schemaVersion 2).',
    };
  }

  try {
    const foldersEntry = zip.file('meta/folders.json');
    const setlistsEntry = zip.file('meta/setlists.json');
    const mediaMetaEntry = zip.file('meta/mediaMeta.json');

    const folders = foldersEntry
      ? validateFoldersEnvelope(JSON.parse(await foldersEntry.async('text')), 'meta/folders.json')
          .folders.filter((f) => f.purgedAt == null)
      : [];

    const setlists = setlistsEntry
      ? validateSetlistsEnvelope(
          JSON.parse(await setlistsEntry.async('text')),
          'meta/setlists.json',
        ).setlists.filter((s) => s.deletedAt === null)
      : [];

    const mediaMetas = mediaMetaEntry
      ? validateMediaMetaList(JSON.parse(await mediaMetaEntry.async('text')))
      : [];

    const songs: RemoteSongDTO[] = [];
    const songPaths = Object.keys(zip.files).filter(
      (p) => p.startsWith('songs/') && p.endsWith('.json') && !zip.files[p].dir,
    );
    for (const songPath of songPaths) {
      const env = validateSongEnvelope(JSON.parse(await zip.files[songPath].async('text')), songPath);
      if (env.song.purgedAt == null) {
        songs.push(env.song);
      }
    }

    const mediaZipPaths = new Map<string, string>();
    for (const path of Object.keys(zip.files)) {
      if (!path.startsWith('media/') || zip.files[path].dir) continue;
      const fileName = path.slice('media/'.length);
      if (!fileName || fileName.includes('/')) continue;
      const mediaId = extractMediaIdFromRemoteName(fileName);
      if (mediaId) {
        mediaZipPaths.set(mediaId, path);
      }
    }

    const metaMap = new Map(mediaMetas.map((m) => [m.mediaId, m]));
    let totalMediaBytes = 0;
    for (const mediaId of mediaZipPaths.keys()) {
      totalMediaBytes += metaMap.get(mediaId)?.size ?? 0;
    }

    let quotaWarning: string | undefined;
    if (typeof navigator !== 'undefined' && navigator.storage?.estimate) {
      try {
        const est = await navigator.storage.estimate();
        if (
          typeof est.quota === 'number' &&
          typeof est.usage === 'number' &&
          est.quota > 0 &&
          Number.isFinite(est.quota)
        ) {
          const remaining = Math.max(0, est.quota - est.usage);
          if (totalMediaBytes > remaining * 0.85) {
            quotaWarning = `Browser storage space is tight (${Math.round(remaining / (1024 * 1024))} MB free vs. ${Math.round(totalMediaBytes / (1024 * 1024))} MB backup media).`;
          }
        }
      } catch {
        // Non-fatal quota check failure
      }
    }

    const binnedItems =
      folders.filter((f) => f.deletedAt !== null).length +
      songs.filter((s) => s.deletedAt !== null).length;

    const manifest: BackupManifest = {
      format: 'whipleash-backup',
      schemaVersion: SUPPORTED_SCHEMA_VERSION,
      exportedAt:
        typeof mObj.exportedAt === 'number' && Number.isFinite(mObj.exportedAt)
          ? mObj.exportedAt
          : Date.now(),
      appVersion: '2.0.0',
      includesAudio: mObj.includesAudio !== false,
      counts: {
        folders: folders.length,
        songs: songs.length,
        setlists: setlists.length,
        binnedItems,
        mediaFiles: mediaZipPaths.size,
      },
    };

    return {
      ok: true,
      backup: {
        manifest,
        folders,
        setlists,
        songs,
        mediaMetas,
        mediaZipPaths,
        totalMediaBytes,
        quotaWarning,
        zip,
      },
    };
  } catch (err) {
    if (err instanceof SyncSchemaTooNewError) {
      return {
        ok: false,
        reason: 'schema-too-new',
        foundVersion: err.foundVersion,
        message: err.message,
      };
    }
    return {
      ok: false,
      reason: 'invalid-backup',
      message: err instanceof Error ? err.message : 'Failed to validate backup archive.',
    };
  }
}

// ---------------------------------------------------------------------------
// Content Equality Comparators for Non-Destructive Merge Restore
// (Ignores localDirty, updatedAt, and isSample)
// ---------------------------------------------------------------------------

function canonicalStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalStringify(item)).join(',')}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => a.localeCompare(b));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalStringify(v)}`).join(',')}}`;
}

function foldersEqualIgnoringTimestamps(a: Folder, b: RemoteFolderDTO): boolean {
  return (
    a.name === b.name &&
    a.sortOrder === b.sortOrder &&
    (a.icon ?? 'folder') === (b.icon ?? 'folder') &&
    (a.color ?? undefined) === (b.color ?? undefined) &&
    canonicalStringify(a.defaultBlueprint ?? null) ===
      canonicalStringify(b.defaultBlueprint ?? null) &&
    a.deletedAt === b.deletedAt
  );
}

function songsEqualIgnoringTimestamps(a: Song, b: RemoteSongDTO): boolean {
  const aDto = toRemoteSongDTO(a);
  return (
    aDto.folderId === b.folderId &&
    aDto.title === b.title &&
    aDto.deletedAt === b.deletedAt &&
    (aDto.coverMediaId ?? undefined) === (b.coverMediaId ?? undefined) &&
    canonicalStringify(aDto.metadata) === canonicalStringify(b.metadata) &&
    canonicalStringify(aDto.tags) === canonicalStringify(b.tags) &&
    canonicalStringify(aDto.blocks) === canonicalStringify(b.blocks)
  );
}

function setlistsEqualIgnoringTimestamps(a: Setlist, b: RemoteSetlistDTO): boolean {
  const aDto = toRemoteSetlistDTO(a);
  return (
    aDto.name === b.name &&
    aDto.deletedAt === b.deletedAt &&
    (aDto.startTime ?? undefined) === (b.startTime ?? undefined) &&
    canonicalStringify(aDto.items) === canonicalStringify(b.items)
  );
}

function pauseAllAudioElements(): void {
  audioCoordinator.stopAll();
  if (typeof document === 'undefined') return;
  try {
    document.querySelectorAll('audio').forEach((el) => {
      if (!el.paused) el.pause();
    });
  } catch {
    // Ignore DOM pause issues
  }
}

/**
 * Dual-Mode `.zip` Restore:
 * - `mode: 'merge'` (default, non-destructive): restores missing items, skips identical same-ID
 *   items, and imports differing same-ID Folders, Songs, AND Setlists as `"<Name/Title> (Restored)"`
 *   copies with fresh UUIDs.
 * - `mode: 'replace'` (destructive):
 *   - `cloudAction: 'disconnect'`: disconnects cloud provider, wipes Dexie + sync KV, broadcasts
 *     `ACCOUNT_RESET`, and restores backup cleanly as a local library.
 *   - `cloudAction: 'overwrite-cloud'`: emits `purgedAt` stubs for previously synced local Songs &
 *     Folders absent from backup, emits `deletedAt` tombstones (NO `purgedAt`) for absent Setlists,
 *     restores all backup records with `updatedAt = now, localDirty = 1`, broadcasts `ACCOUNT_RESET`,
 *     and signals caller to sync.
 */
export async function restoreBackupZip(
  parsed: ParsedBackupZip,
  options: RestoreBackupOptions,
): Promise<RestoreBackupResult> {
  const database = options.database ?? defaultDb;
  const now = options.now ?? Date.now();
  const metaById = new Map(parsed.mediaMetas.map((m) => [m.mediaId, m]));

  // ---------------- MODE 1: NON-DESTRUCTIVE MERGE ----------------
  if (options.mode === 'merge') {
    const [existingFolders, existingSongs, existingSetlists, existingBlobKeysRaw] =
      await Promise.all([
        database.folders.toArray(),
        database.songs.toArray(),
        database.setlists.toArray(),
        database.mediaBlobs.toCollection().primaryKeys() as Promise<string[]>,
      ]);

    const existingFolderMap = new Map(existingFolders.map((f) => [f.id, f]));
    const existingSongMap = new Map(existingSongs.map((s) => [s.id, s]));
    const existingSetlistMap = new Map(existingSetlists.map((s) => [s.id, s]));
    const existingBlobKeys = new Set(existingBlobKeysRaw);

    const folderIdRemap = new Map<string, string>();
    const songIdRemap = new Map<string, string>();

    const foldersToPut: Folder[] = [];
    const songsToPut: Song[] = [];
    const setlistsToPut: Setlist[] = [];

    let skippedIdentical = 0;
    let createdCopies = 0;

    // 1. Folders
    for (const remoteFolder of parsed.folders) {
      const local = existingFolderMap.get(remoteFolder.id);
      if (!local || local.purgedAt != null) {
        foldersToPut.push({
          ...remoteFolder,
          localDirty: 1,
          updatedAt: Math.max(remoteFolder.updatedAt, now),
        });
      } else if (foldersEqualIgnoringTimestamps(local, remoteFolder)) {
        skippedIdentical += 1;
      } else {
        const freshId = crypto.randomUUID();
        folderIdRemap.set(remoteFolder.id, freshId);
        foldersToPut.push({
          ...remoteFolder,
          id: freshId,
          name: `${remoteFolder.name} (Restored)`,
          localDirty: 1,
          updatedAt: now,
          deletedAt: remoteFolder.deletedAt,
        });
        createdCopies += 1;
      }
    }

    // 2. Songs
    for (const remoteSong of parsed.songs) {
      const local = existingSongMap.get(remoteSong.id);
      const mappedFolderId =
        remoteSong.folderId && folderIdRemap.has(remoteSong.folderId)
          ? folderIdRemap.get(remoteSong.folderId)!
          : remoteSong.folderId;

      if (!local || local.purgedAt != null) {
        songsToPut.push({
          ...remoteSong,
          folderId: mappedFolderId,
          localDirty: 1,
          updatedAt: Math.max(remoteSong.updatedAt, now),
        });
      } else if (songsEqualIgnoringTimestamps(local, remoteSong)) {
        skippedIdentical += 1;
      } else {
        const freshId = crypto.randomUUID();
        songIdRemap.set(remoteSong.id, freshId);
        songsToPut.push({
          ...remoteSong,
          id: freshId,
          folderId: mappedFolderId,
          title: `${remoteSong.title} (Restored)`,
          blocks: remoteSong.blocks.map((blk) => ({
            ...blk,
            id: crypto.randomUUID(),
          })),
          localDirty: 1,
          updatedAt: now,
          deletedAt: remoteSong.deletedAt,
        });
        createdCopies += 1;
      }
    }

    // 3. Setlists (NO purgedAt on Setlist)
    for (const remoteSetlist of parsed.setlists) {
      const local = existingSetlistMap.get(remoteSetlist.id);
      const remapItems = (items: SetlistItem[], mintItemIds: boolean): SetlistItem[] =>
        items.map((item) => {
          const id = mintItemIds ? crypto.randomUUID() : item.id;
          if (item.type === 'divider') {
            return {
              type: 'divider',
              id,
              label: item.label,
              ...(item.breakMinutes !== undefined ? { breakMinutes: item.breakMinutes } : {}),
            };
          }
          const songId = songIdRemap.get(item.songId) ?? item.songId;
          return {
            type: 'song',
            id,
            songId,
            ...(item.titleSnapshot ? { titleSnapshot: item.titleSnapshot } : {}),
            ...(item.note ? { note: item.note } : {}),
          };
        });

      if (!local || local.deletedAt !== null) {
        setlistsToPut.push({
          ...remoteSetlist,
          items: remapItems(remoteSetlist.items, false),
          localDirty: 1,
          updatedAt: Math.max(remoteSetlist.updatedAt, now),
        });
      } else if (setlistsEqualIgnoringTimestamps(local, remoteSetlist)) {
        skippedIdentical += 1;
      } else {
        const freshId = crypto.randomUUID();
        setlistsToPut.push({
          ...remoteSetlist,
          id: freshId,
          name: `${remoteSetlist.name} (Restored)`,
          items: remapItems(remoteSetlist.items, true),
          localDirty: 1,
          updatedAt: now,
          deletedAt: null,
        });
        createdCopies += 1;
      }
    }

    // 4. Stream missing media blobs sequentially one-by-one from ZIP
    let restoredMedia = 0;
    for (const [mediaId, zipPath] of parsed.mediaZipPaths.entries()) {
      if (existingBlobKeys.has(mediaId)) continue;
      const entry = parsed.zip.file(zipPath);
      if (!entry) continue;

      const data = await entry.async('arraybuffer');
      const rawMeta = metaById.get(mediaId);
      const fileName = rawMeta?.name || zipPath.slice('media/'.length);
      const { mimeType } = normalizeMimeByExtension(fileName, rawMeta?.mimeType);

      const meta: MediaMeta = {
        mediaId,
        name: fileName,
        mimeType,
        size: data.byteLength,
        syncStatus: 'local-only',
      };

      await database.transaction('rw', database.mediaMeta, database.mediaBlobs, async () => {
        await database.mediaMeta.put(meta);
        await database.mediaBlobs.put({ mediaId, data });
      });
      restoredMedia += 1;
    }

    // 5. Commit entities atomically
    await database.transaction(
      'rw',
      [database.folders, database.songs, database.setlists, database.syncKV],
      async () => {
        if (foldersToPut.length > 0) await database.folders.bulkPut(foldersToPut);
        if (songsToPut.length > 0) await database.songs.bulkPut(songsToPut);
        if (setlistsToPut.length > 0) await database.setlists.bulkPut(setlistsToPut);
        await database.syncKV.put({
          key: 'hasUserEdited',
          value: serializeSyncKVValue<'hasUserEdited'>(true),
        });
      },
    );

    await enforceBinCap(database, now);

    return {
      mode: 'merge',
      restoredFolders: foldersToPut.length,
      restoredSongs: songsToPut.length,
      restoredSetlists: setlistsToPut.length,
      restoredMedia,
      skippedIdentical,
      createdCopies,
      shouldTriggerSync: false,
    };
  }

  // ---------------- MODE 2: DESTRUCTIVE REPLACE ----------------
  clearAllPendingFlushes();
  pauseAllAudioElements();

  if (options.cloudAction === 'disconnect') {
    let provider = options.provider;
    if (!provider) {
      const conn = await getSyncKV('activeConnection', database);
      if (conn) {
        provider = getSyncProvider(conn.provider);
      }
    }
    if (provider) {
      await provider.disconnect().catch(() => {});
    }

    const foldersToPut: Folder[] = parsed.folders.map((f) => ({
      ...f,
      localDirty: 1,
      updatedAt: now,
    }));
    const songsToPut: Song[] = parsed.songs.map((s) => ({
      ...s,
      localDirty: 1,
      updatedAt: now,
    }));
    const setlistsToPut: Setlist[] = parsed.setlists.map((sl) => ({
      ...sl,
      localDirty: 1,
      updatedAt: now,
    }));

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
        await database.folders.clear();
        await database.songs.clear();
        await database.setlists.clear();
        await database.mediaMeta.clear();
        await database.mediaBlobs.clear();

        await database.syncKV.bulkDelete([
          'syncRemoteIndex',
          'adapterState',
          'lastSyncAt',
          'activeConnection',
          'localOnlySongIds',
        ]);

        if (foldersToPut.length > 0) await database.folders.bulkPut(foldersToPut);
        if (songsToPut.length > 0) await database.songs.bulkPut(songsToPut);
        if (setlistsToPut.length > 0) await database.setlists.bulkPut(setlistsToPut);
        await database.syncKV.put({
          key: 'hasUserEdited',
          value: serializeSyncKVValue<'hasUserEdited'>(true),
        });
      },
    );

    let restoredMedia = 0;
    for (const [mediaId, zipPath] of parsed.mediaZipPaths.entries()) {
      const entry = parsed.zip.file(zipPath);
      if (!entry) continue;
      const data = await entry.async('arraybuffer');
      const rawMeta = metaById.get(mediaId);
      const fileName = rawMeta?.name || zipPath.slice('media/'.length);
      const { mimeType } = normalizeMimeByExtension(fileName, rawMeta?.mimeType);

      await database.transaction('rw', database.mediaMeta, database.mediaBlobs, async () => {
        await database.mediaMeta.put({
          mediaId,
          name: fileName,
          mimeType,
          size: data.byteLength,
          syncStatus: 'local-only',
        });
        await database.mediaBlobs.put({ mediaId, data });
      });
      restoredMedia += 1;
    }

    await enforceBinCap(database, now);
    broadcastSyncMessage({ type: 'ACCOUNT_RESET', at: now });

    return {
      mode: 'replace',
      restoredFolders: foldersToPut.length,
      restoredSongs: songsToPut.length,
      restoredSetlists: setlistsToPut.length,
      restoredMedia,
      skippedIdentical: 0,
      createdCopies: 0,
      shouldTriggerSync: false,
    };
  }

  // Replace + Overwrite Connected Cloud (Sync-Mirror Option)
  const [prevFolders, prevSongs, prevSetlists] = await Promise.all([
    database.folders.toArray(),
    database.songs.toArray(),
    database.setlists.toArray(),
  ]);

  const backupFolderIds = new Set(parsed.folders.map((f) => f.id));
  const backupSongIds = new Set(parsed.songs.map((s) => s.id));
  const backupSetlistIds = new Set(parsed.setlists.map((sl) => sl.id));

  // Previously existing Songs & Folders absent from backup -> purgedAt stubs
  const absentFolderStubs: Folder[] = prevFolders
    .filter((f) => !backupFolderIds.has(f.id))
    .map((f) => toPurgedFolderRecord(f, now));

  const absentSongStubs: Song[] = prevSongs
    .filter((s) => !backupSongIds.has(s.id))
    .map((s) => toPurgedSongRecord(s, now));

  // Previously existing Setlists absent from backup -> deletedAt tombstones ONLY (NO purgedAt!)
  const absentSetlistTombstones: Setlist[] = prevSetlists
    .filter((sl) => !backupSetlistIds.has(sl.id))
    .map((sl) => ({
      id: sl.id,
      name: sl.name,
      items: [],
      localDirty: 1,
      updatedAt: now,
      deletedAt: sl.deletedAt ?? now,
    }));

  const restoredFolders: Folder[] = parsed.folders.map((f) => ({
    ...f,
    localDirty: 1,
    updatedAt: now,
  }));
  const restoredSongs: Song[] = parsed.songs.map((s) => ({
    ...s,
    localDirty: 1,
    updatedAt: now,
  }));
  const restoredSetlists: Setlist[] = parsed.setlists.map((sl) => ({
    ...sl,
    localDirty: 1,
    updatedAt: now,
  }));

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
      await database.folders.clear();
      await database.songs.clear();
      await database.setlists.clear();
      await database.mediaMeta.clear();
      await database.mediaBlobs.clear();
      await database.syncKV.delete('localOnlySongIds');

      await database.folders.bulkPut([...absentFolderStubs, ...restoredFolders]);
      await database.songs.bulkPut([...absentSongStubs, ...restoredSongs]);
      await database.setlists.bulkPut([...absentSetlistTombstones, ...restoredSetlists]);
      await database.syncKV.put({
        key: 'hasUserEdited',
        value: serializeSyncKVValue<'hasUserEdited'>(true),
      });
    },
  );

  let restoredMedia = 0;
  for (const [mediaId, zipPath] of parsed.mediaZipPaths.entries()) {
    const entry = parsed.zip.file(zipPath);
    if (!entry) continue;
    const data = await entry.async('arraybuffer');
    const rawMeta = metaById.get(mediaId);
    const fileName = rawMeta?.name || zipPath.slice('media/'.length);
    const { mimeType } = normalizeMimeByExtension(fileName, rawMeta?.mimeType);

    await database.transaction('rw', database.mediaMeta, database.mediaBlobs, async () => {
      await database.mediaMeta.put({
        mediaId,
        name: fileName,
        mimeType,
        size: data.byteLength,
        syncStatus: 'local-only',
      });
      await database.mediaBlobs.put({ mediaId, data });
    });
    restoredMedia += 1;
  }

  await enforceBinCap(database, now);
  broadcastSyncMessage({ type: 'ACCOUNT_RESET', at: now });

  return {
    mode: 'replace',
    restoredFolders: restoredFolders.length,
    restoredSongs: restoredSongs.length,
    restoredSetlists: restoredSetlists.length,
    restoredMedia,
    skippedIdentical: 0,
    createdCopies: 0,
    shouldTriggerSync: true,
  };
}
