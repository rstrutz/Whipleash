import type JSZip from 'jszip';
import { db as defaultDb, type WhipleashDB } from '../db';
import { extractLowerExtension, normalizeMimeByExtension } from '../db/media';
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
  type SongBlock,
} from '../db/schema';
import { serializeSyncKVValue } from '../db/syncKV';
import { SyncSchemaTooNewError, SyncValidationError } from './errors';
import {
  isPickerAbortError,
  streamZipEntriesToBlob,
  streamZipEntriesToFileHandle,
  type SaveFileHandleLike,
  type ZipStreamEntry,
} from './streamingZip';
import { extractMediaIdFromRemoteName, remoteMediaFileName } from './syncMedia';
import {
  serializeFoldersEnvelope,
  serializeSetlistsEnvelope,
  serializeSongEnvelope,
  toRemoteFolderDTO,
  toRemoteSetlistDTO,
  toRemoteSongDTO,
  validateFoldersEnvelope,
  validateSetlistsEnvelope,
  validateSongEnvelope,
  type RemoteFolderDTO,
  type RemoteSetlistDTO,
  type RemoteSongDTO,
} from './validators';

export const SHARE_CAP_MOBILE_BYTES = 50 * 1024 * 1024; // 50 MB
export const SHARE_CAP_DESKTOP_BYTES = 150 * 1024 * 1024; // 150 MB

export const RAW_FILE_BOUNDARY_TIP =
  'This looks like a raw media/chart file. Open a song and attach it directly inside the song workspace instead.';

export type ShareBundleTarget =
  | { kind: 'song'; songId: string }
  | { kind: 'folder'; folderId: string }
  | { kind: 'setlist'; setlistId: string };

export interface ShareMediaMetaDTO {
  mediaId: string;
  name: string;
  mimeType: string;
  size: number;
}

export interface ShareBundleManifest {
  format: 'whipleash-share';
  schemaVersion: typeof SUPPORTED_SCHEMA_VERSION;
  kind: 'song' | 'folder' | 'setlist';
  exportedAt: EpochMs;
  appVersion: '2.0.0';
  title: string;
  skippedAudio: boolean;
  omittedBinnedSongs: number;
  counts: {
    folders: number;
    songs: number;
    setlists: number;
    mediaFiles: number;
  };
}

export interface SharePreflightResult {
  kind: 'song' | 'folder' | 'setlist';
  title: string;
  folderCount: number;
  songCount: number;
  setlistCount: number;
  mediaFileCount: number;
  estimatedBytes: number;
  audioBytes: number;
  hasAudioBlocks: boolean;
  uncachedMediaCount: number;
  omittedBinnedSongs: number;
  capBytes: number;
  exceedsCap: boolean;
  recommendSkipAudio: boolean;
}

export interface BuiltShareBundle {
  blob: Blob;
  fileName: string;
  totalBytes: number;
  manifest: ShareBundleManifest;
}

export interface ParsedShareBundle {
  manifest: ShareBundleManifest;
  folders: RemoteFolderDTO[];
  setlists: RemoteSetlistDTO[];
  songs: RemoteSongDTO[];
  mediaMetas: ShareMediaMetaDTO[];
  mediaZipPaths: Map<string, string>;
  totalMediaBytes: number;
  zip: JSZip;
}

export type InspectShareBundleResult =
  | { ok: true; bundle: ParsedShareBundle }
  | { ok: false; reason: 'raw-file'; message: string }
  | { ok: false; reason: 'is-full-backup'; file: File; message: string }
  | { ok: false; reason: 'schema-too-new'; foundVersion: number; message: string }
  | { ok: false; reason: 'invalid-bundle'; message: string };

export interface ImportShareBundleResult {
  kind: 'song' | 'folder' | 'setlist';
  importedFolderIds: string[];
  importedSongIds: string[];
  importedSetlistIds: string[];
  importedMediaCount: number;
}

function slugifyFileName(raw: string): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
  return cleaned || 'whipleash-share';
}

export function buildShareBundleFileName(title: string): string {
  return `${slugifyFileName(title)}.whipleash.zip`;
}

function stripExportedSong(song: Song, skipAudio: boolean): RemoteSongDTO {
  const dto = toRemoteSongDTO(song);
  delete dto.purgedAt;
  delete dto.previousFolderId;
  delete dto.isSample;
  if (skipAudio) {
    // Skip ONLY audio blocks; retain score (.gp/.gpx/.mxl), pdf, file, coverMediaId, and all text/chord blocks
    dto.blocks = dto.blocks.filter((b) => isUnknownSongBlock(b) || !isAudioBlock(b));
  }
  return dto;
}

function stripExportedFolder(folder: Folder): RemoteFolderDTO {
  const dto = toRemoteFolderDTO(folder);
  delete dto.purgedAt;
  delete dto.isSample;
  return dto;
}

interface ResolvedShareEntities {
  kind: 'song' | 'folder' | 'setlist';
  title: string;
  folders: Folder[];
  songs: Song[];
  setlists: Setlist[];
  omittedBinnedSongs: number;
}

async function resolveShareEntities(
  target: ShareBundleTarget,
  database: WhipleashDB,
): Promise<ResolvedShareEntities> {
  if (target.kind === 'song') {
    const song = await database.songs.get(target.songId);
    if (!song || song.deletedAt !== null || song.purgedAt != null) {
      throw new Error('Song not found or currently in the Bin.');
    }
    return {
      kind: 'song',
      title: song.title,
      folders: [],
      songs: [song],
      setlists: [],
      omittedBinnedSongs: 0,
    };
  }

  if (target.kind === 'folder') {
    const folder = await database.folders.get(target.folderId);
    if (!folder || folder.deletedAt !== null || folder.purgedAt != null) {
      throw new Error('Folder not found or currently in the Bin.');
    }
    const allSongs = await database.songs.toArray();
    const folderSongs = allSongs.filter(
      (s) => s.folderId === folder.id && s.deletedAt === null && s.purgedAt == null,
    );
    return {
      kind: 'folder',
      title: folder.name,
      folders: [folder],
      songs: folderSongs,
      setlists: [],
      omittedBinnedSongs: 0,
    };
  }

  // target.kind === 'setlist'
  const setlist = await database.setlists.get(target.setlistId);
  if (!setlist || setlist.deletedAt !== null) {
    throw new Error('Setlist not found.');
  }

  const allSongs = await database.songs.toArray();
  const activeSongMap = new Map<string, Song>();
  for (const s of allSongs) {
    if (s.deletedAt === null && s.purgedAt == null) {
      activeSongMap.set(s.id, s);
    }
  }

  const includedSongsMap = new Map<string, Song>();
  const filteredItems: SetlistItem[] = [];
  let omittedBinnedSongs = 0;

  for (const item of setlist.items) {
    if (item.type === 'divider') {
      filteredItems.push(item);
      continue;
    }
    const activeSong = activeSongMap.get(item.songId);
    if (!activeSong) {
      omittedBinnedSongs += 1;
      continue;
    }
    includedSongsMap.set(activeSong.id, activeSong);
    filteredItems.push(item);
  }

  const sanitizedSetlist: Setlist = {
    ...setlist,
    items: filteredItems,
  };

  return {
    kind: 'setlist',
    title: setlist.name,
    folders: [],
    songs: Array.from(includedSongsMap.values()),
    setlists: [sanitizedSetlist],
    omittedBinnedSongs,
  };
}

function collectMediaRefs(
  songs: Song[],
  skipAudio: boolean,
): { includedMediaIds: Set<string>; audioMediaIds: Set<string>; hasAudioBlocks: boolean } {
  const includedMediaIds = new Set<string>();
  const audioMediaIds = new Set<string>();
  let hasAudioBlocks = false;

  for (const song of songs) {
    if (song.coverMediaId) {
      includedMediaIds.add(song.coverMediaId);
    }
    for (const block of song.blocks) {
      if (isUnknownSongBlock(block)) continue;
      if (isAudioBlock(block)) {
        hasAudioBlocks = true;
        audioMediaIds.add(block.mediaId);
        if (!skipAudio) {
          includedMediaIds.add(block.mediaId);
        }
      } else if (isMediaBlock(block)) {
        includedMediaIds.add(block.mediaId);
      }
    }
  }

  return { includedMediaIds, audioMediaIds, hasAudioBlocks };
}

/**
 * Zero-blob preflight estimator for Tier 1 `.whipleash.zip` share bundles.
 * Uses `mediaMeta.size` and `mediaBlobs.toCollection().primaryKeys()` ONLY (ZERO `mediaBlobs.toArray()`).
 */
export async function preflightShareBundle(
  target: ShareBundleTarget,
  opts: {
    skipAudio: boolean;
    isMobile: boolean;
    canStreamToDisk?: boolean;
    database?: WhipleashDB;
  },
): Promise<SharePreflightResult> {
  const database = opts.database ?? defaultDb;
  const resolved = await resolveShareEntities(target, database);
  const { includedMediaIds, audioMediaIds, hasAudioBlocks } = collectMediaRefs(
    resolved.songs,
    opts.skipAudio,
  );

  const [allMetas, cachedKeysRaw] = await Promise.all([
    database.mediaMeta.toArray(),
    database.mediaBlobs.toCollection().primaryKeys() as Promise<string[]>,
  ]);

  const metaById = new Map(allMetas.map((m) => [m.mediaId, m]));
  const cachedKeys = new Set(cachedKeysRaw);

  let mediaBytes = 0;
  let audioBytes = 0;
  let uncachedMediaCount = 0;
  let cachedIncludedCount = 0;

  for (const id of audioMediaIds) {
    audioBytes += metaById.get(id)?.size ?? 0;
  }

  for (const mediaId of includedMediaIds) {
    const meta = metaById.get(mediaId);
    const isCached = cachedKeys.has(mediaId) && meta?.syncStatus !== 'remote-only';
    if (!isCached) {
      uncachedMediaCount += 1;
    } else {
      mediaBytes += meta?.size ?? 0;
      cachedIncludedCount += 1;
    }
  }

  const estimatedJsonBytes =
    2048 + resolved.songs.length * 4096 + resolved.folders.length * 512 + resolved.setlists.length * 1024;
  const estimatedBytes = mediaBytes + estimatedJsonBytes;
  const streamingDesktop = Boolean(!opts.isMobile && opts.canStreamToDisk);
  const capBytes = opts.isMobile
    ? SHARE_CAP_MOBILE_BYTES
    : streamingDesktop
      ? Number.POSITIVE_INFINITY
      : SHARE_CAP_DESKTOP_BYTES;
  const exceedsCap = streamingDesktop ? false : estimatedBytes > capBytes;

  return {
    kind: resolved.kind,
    title: resolved.title,
    folderCount: resolved.folders.length,
    songCount: resolved.songs.length,
    setlistCount: resolved.setlists.length,
    mediaFileCount: cachedIncludedCount,
    estimatedBytes,
    audioBytes,
    hasAudioBlocks,
    uncachedMediaCount,
    omittedBinnedSongs: resolved.omittedBinnedSongs,
    capBytes,
    exceedsCap,
    recommendSkipAudio: exceedsCap && hasAudioBlocks,
  };
}

interface PreparedShareStream {
  entries: AsyncIterable<ZipStreamEntry>;
  fileName: string;
  getManifest: () => ShareBundleManifest;
}

async function prepareShareBundleStream(
  target: ShareBundleTarget,
  opts: {
    skipAudio: boolean;
    database?: WhipleashDB;
  },
): Promise<PreparedShareStream> {
  const database = opts.database ?? defaultDb;
  const [resolved, allMetas] = await Promise.all([
    resolveShareEntities(target, database),
    database.mediaMeta.toArray(),
  ]);

  const metaById = new Map(allMetas.map((m) => [m.mediaId, m]));
  const { includedMediaIds } = collectMediaRefs(resolved.songs, opts.skipAudio);
  const exportedAt = Date.now();
  const lastModified = new Date(exportedAt);

  const exportedFolders = resolved.folders.map(stripExportedFolder);
  const exportedSetlists = resolved.setlists.map((sl) => {
    const dto = toRemoteSetlistDTO(sl);
    delete dto.isSample;
    return dto;
  });
  const exportedSongs = resolved.songs.map((s) => stripExportedSong(s, opts.skipAudio));

  let manifest: ShareBundleManifest = {
    format: 'whipleash-share',
    schemaVersion: SUPPORTED_SCHEMA_VERSION,
    kind: resolved.kind,
    exportedAt,
    appVersion: '2.0.0',
    title: resolved.title,
    skippedAudio: opts.skipAudio,
    omittedBinnedSongs: resolved.omittedBinnedSongs,
    counts: {
      folders: exportedFolders.length,
      songs: exportedSongs.length,
      setlists: exportedSetlists.length,
      mediaFiles: 0,
    },
  };

  async function* generateEntries(): AsyncGenerator<ZipStreamEntry> {
    if (exportedFolders.length > 0) {
      yield {
        name: 'meta/folders.json',
        input: JSON.stringify(serializeFoldersEnvelope(exportedFolders, exportedAt), null, 2),
        lastModified,
      };
    }

    if (exportedSetlists.length > 0) {
      yield {
        name: 'meta/setlists.json',
        input: JSON.stringify(serializeSetlistsEnvelope(exportedSetlists, exportedAt), null, 2),
        lastModified,
      };
    }

    for (const songDto of exportedSongs) {
      yield {
        name: `songs/${songDto.id}.json`,
        input: JSON.stringify(serializeSongEnvelope(songDto), null, 2),
        lastModified,
      };
    }

    // Sequentially read each included media blob by primary key (ZERO mediaBlobs.toArray())
    const bundledMediaMetas: ShareMediaMetaDTO[] = [];
    for (const mediaId of includedMediaIds) {
      const blobRecord = await database.mediaBlobs.get(mediaId);
      if (!blobRecord) continue;

      const meta = metaById.get(mediaId);
      const name = meta?.name || mediaId;
      const ext = extractLowerExtension(name);
      const { mimeType } = normalizeMimeByExtension(name, meta?.mimeType);
      const fileName = remoteMediaFileName(mediaId, ext);

      yield {
        name: `media/${fileName}`,
        input: blobRecord.data,
        lastModified,
      };

      bundledMediaMetas.push({
        mediaId,
        name,
        mimeType,
        size: blobRecord.data.byteLength,
      });
    }

    yield {
      name: 'meta/mediaMeta.json',
      input: JSON.stringify(
        {
          schemaVersion: SUPPORTED_SCHEMA_VERSION,
          mediaMeta: bundledMediaMetas,
        },
        null,
        2,
      ),
      lastModified,
    };

    manifest = {
      format: 'whipleash-share',
      schemaVersion: SUPPORTED_SCHEMA_VERSION,
      kind: resolved.kind,
      exportedAt,
      appVersion: '2.0.0',
      title: resolved.title,
      skippedAudio: opts.skipAudio,
      omittedBinnedSongs: resolved.omittedBinnedSongs,
      counts: {
        folders: exportedFolders.length,
        songs: exportedSongs.length,
        setlists: exportedSetlists.length,
        mediaFiles: bundledMediaMetas.length,
      },
    };

    yield {
      name: 'manifest.json',
      input: JSON.stringify(manifest, null, 2),
      lastModified,
    };
  }

  return {
    entries: generateEntries(),
    fileName: buildShareBundleFileName(resolved.title),
    getManifest: () => manifest,
  };
}

/**
 * Builds a V2 `.whipleash.zip` share bundle lazily using `client-zip` STORE-mode streaming,
 * reading each cached blob sequentially by primary key (Safari / Firefox / Mobile fallback).
 */
export async function buildShareBundleZip(
  target: ShareBundleTarget,
  opts: {
    skipAudio: boolean;
    database?: WhipleashDB;
  },
): Promise<BuiltShareBundle> {
  const prepared = await prepareShareBundleStream(target, opts);
  const blob = await streamZipEntriesToBlob(prepared.entries);
  const manifest = prepared.getManifest();

  return {
    blob,
    fileName: prepared.fileName,
    totalBytes: blob.size,
    manifest,
  };
}

/**
 * Desktop Chromium direct-to-disk `.whipleash.zip` streaming export.
 * Requires `fileHandlePromise` acquired synchronously on click via `requestStreamingSaveFileHandle()`.
 */
export async function exportShareBundleToFileHandle(
  target: ShareBundleTarget,
  opts: {
    skipAudio: boolean;
    fileHandlePromise: Promise<SaveFileHandleLike>;
    database?: WhipleashDB;
  },
): Promise<
  | { cancelled: true }
  | { cancelled: false; fileName: string; totalBytes: number; manifest: ShareBundleManifest }
> {
  let fileHandle: SaveFileHandleLike;
  try {
    fileHandle = await opts.fileHandlePromise;
  } catch (err) {
    if (isPickerAbortError(err)) {
      return { cancelled: true };
    }
    throw err;
  }

  const prepared = await prepareShareBundleStream(target, {
    skipAudio: opts.skipAudio,
    database: opts.database,
  });
  const { sizeBytes } = await streamZipEntriesToFileHandle(prepared.entries, fileHandle);
  return {
    cancelled: false,
    fileName: fileHandle.name || prepared.fileName,
    totalBytes: sizeBytes,
    manifest: prepared.getManifest(),
  };
}

function isArchiveFileName(name: string): boolean {
  const lower = name.trim().toLowerCase();
  return lower.endsWith('.zip') || lower.endsWith('.whipleash');
}

export function validateMediaMetaList(raw: unknown): ShareMediaMetaDTO[] {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new SyncValidationError('mediaMeta.json must be a JSON object.', 'meta/mediaMeta.json');
  }
  const obj = raw as Record<string, unknown>;
  if (typeof obj.schemaVersion === 'number' && obj.schemaVersion > SUPPORTED_SCHEMA_VERSION) {
    throw new SyncSchemaTooNewError(obj.schemaVersion, SUPPORTED_SCHEMA_VERSION);
  }
  if (obj.schemaVersion !== SUPPORTED_SCHEMA_VERSION) {
    throw new SyncValidationError(
      `Unsupported schemaVersion in meta/mediaMeta.json.`,
      'meta/mediaMeta.json',
    );
  }
  if (!Array.isArray(obj.mediaMeta)) {
    throw new SyncValidationError('meta/mediaMeta.json missing mediaMeta array.', 'meta/mediaMeta.json');
  }

  const out: ShareMediaMetaDTO[] = [];
  for (const item of obj.mediaMeta) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new SyncValidationError('Invalid mediaMeta entry.', 'meta/mediaMeta.json');
    }
    const rec = item as Record<string, unknown>;
    if (typeof rec.mediaId !== 'string' || !rec.mediaId) {
      throw new SyncValidationError('mediaMeta entry missing mediaId.', 'meta/mediaMeta.json');
    }
    const name = typeof rec.name === 'string' && rec.name ? rec.name : rec.mediaId;
    const { mimeType } = normalizeMimeByExtension(
      name,
      typeof rec.mimeType === 'string' ? rec.mimeType : undefined,
    );
    const size =
      typeof rec.size === 'number' && Number.isFinite(rec.size) && rec.size >= 0 ? rec.size : 0;
    out.push({
      mediaId: rec.mediaId,
      name,
      mimeType,
      size,
    });
  }
  return out;
}

/**
 * Inspects and validates a `.whipleash.zip` share bundle via `validators.ts`.
 * Enforces the Raw File Boundary and `schemaVersion <= 2` forward-compat guard.
 */
export async function inspectShareBundle(file: File): Promise<InspectShareBundleResult> {
  if (!isArchiveFileName(file.name)) {
    return {
      ok: false,
      reason: 'raw-file',
      message: RAW_FILE_BOUNDARY_TIP,
    };
  }

  const { default: JSZipCtor } = await import('jszip');
  let zip: JSZip;
  try {
    const buffer = await file.arrayBuffer();
    zip = await JSZipCtor.loadAsync(buffer);
  } catch {
    return {
      ok: false,
      reason: 'raw-file',
      message: RAW_FILE_BOUNDARY_TIP,
    };
  }

  const manifestFile = zip.file('manifest.json');
  if (!manifestFile) {
    return {
      ok: false,
      reason: 'invalid-bundle',
      message: 'This archive is missing manifest.json and is not a valid Whipleash V2 bundle.',
    };
  }

  let manifestRaw: unknown;
  try {
    manifestRaw = JSON.parse(await manifestFile.async('text')) as unknown;
  } catch {
    return {
      ok: false,
      reason: 'invalid-bundle',
      message: 'manifest.json inside this bundle is corrupted.',
    };
  }

  if (!manifestRaw || typeof manifestRaw !== 'object' || Array.isArray(manifestRaw)) {
    return {
      ok: false,
      reason: 'invalid-bundle',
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

  if (mObj.format === 'whipleash-backup') {
    return {
      ok: false,
      reason: 'is-full-backup',
      file,
      message: 'This file is a full Whipleash Library Backup. Opening Restore Backup preview instead.',
    };
  }

  if (mObj.format !== 'whipleash-share' || mObj.schemaVersion !== SUPPORTED_SCHEMA_VERSION) {
    return {
      ok: false,
      reason: 'invalid-bundle',
      message: 'Unsupported bundle format or schema version (Whipleash V2 requires schemaVersion 2).',
    };
  }

  const kind = mObj.kind;
  if (kind !== 'song' && kind !== 'folder' && kind !== 'setlist') {
    return {
      ok: false,
      reason: 'invalid-bundle',
      message: 'Share bundle has an unrecognized kind.',
    };
  }

  try {
    let folders: RemoteFolderDTO[] = [];
    const foldersEntry = zip.file('meta/folders.json');
    if (foldersEntry) {
      const parsed = JSON.parse(await foldersEntry.async('text')) as unknown;
      folders = validateFoldersEnvelope(parsed, 'meta/folders.json').folders;
    }

    let setlists: RemoteSetlistDTO[] = [];
    const setlistsEntry = zip.file('meta/setlists.json');
    if (setlistsEntry) {
      const parsed = JSON.parse(await setlistsEntry.async('text')) as unknown;
      setlists = validateSetlistsEnvelope(parsed, 'meta/setlists.json').setlists;
    }

    const songs: RemoteSongDTO[] = [];
    const songPaths = Object.keys(zip.files).filter(
      (p) => p.startsWith('songs/') && p.endsWith('.json') && !zip.files[p].dir,
    );
    for (const songPath of songPaths) {
      const parsed = JSON.parse(await zip.files[songPath].async('text')) as unknown;
      const env = validateSongEnvelope(parsed, songPath);
      songs.push(env.song);
    }

    let mediaMetas: ShareMediaMetaDTO[] = [];
    const mediaMetaEntry = zip.file('meta/mediaMeta.json');
    if (mediaMetaEntry) {
      const parsed = JSON.parse(await mediaMetaEntry.async('text')) as unknown;
      mediaMetas = validateMediaMetaList(parsed);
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

    const manifest: ShareBundleManifest = {
      format: 'whipleash-share',
      schemaVersion: SUPPORTED_SCHEMA_VERSION,
      kind,
      exportedAt:
        typeof mObj.exportedAt === 'number' && Number.isFinite(mObj.exportedAt)
          ? mObj.exportedAt
          : Date.now(),
      appVersion: '2.0.0',
      title:
        typeof mObj.title === 'string' && mObj.title.trim()
          ? mObj.title.trim()
          : songs[0]?.title || folders[0]?.name || setlists[0]?.name || 'Shared Bundle',
      skippedAudio: Boolean(mObj.skippedAudio),
      omittedBinnedSongs:
        typeof mObj.omittedBinnedSongs === 'number' && Number.isFinite(mObj.omittedBinnedSongs)
          ? mObj.omittedBinnedSongs
          : 0,
      counts: {
        folders: folders.length,
        songs: songs.length,
        setlists: setlists.length,
        mediaFiles: mediaZipPaths.size,
      },
    };

    return {
      ok: true,
      bundle: {
        manifest,
        folders,
        setlists,
        songs,
        mediaMetas,
        mediaZipPaths,
        totalMediaBytes,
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
      reason: 'invalid-bundle',
      message: err instanceof Error ? err.message : 'Failed to validate share bundle contents.',
    };
  }
}

function remapSongBlocks(
  blocks: SongBlock[],
  mediaIdMap: Map<string, string>,
): SongBlock[] {
  return blocks.map((block) => {
    const newBlockId = crypto.randomUUID();
    if (isUnknownSongBlock(block)) {
      return {
        ...block,
        id: newBlockId,
      };
    }
    if (isMediaBlock(block)) {
      const remappedMediaId = mediaIdMap.get(block.mediaId) ?? crypto.randomUUID();
      return {
        ...block,
        id: newBlockId,
        mediaId: remappedMediaId,
      };
    }
    if (block.type === 'chords') {
      return {
        ...block,
        id: newBlockId,
        sections: block.sections.map((sec) => ({
          ...sec,
          id: crypto.randomUUID(),
          items: sec.items.map((item) => ({
            ...item,
            id: crypto.randomUUID(),
          })),
        })),
      };
    }
    return {
      ...block,
      id: newBlockId,
    };
  });
}

/**
 * Imports a validated `.whipleash.zip` share bundle with **fresh UUIDs and fresh `mediaId`s**
 * (Micro-Decision #10), remapping `folderId`, `setlist.items[].songId`, `blocks[].mediaId`,
 * and `song.coverMediaId` atomically so importing the same bundle multiple times never collides.
 */
export async function importShareBundle(
  parsed: ParsedShareBundle,
  opts: {
    targetFolderId?: string | null;
    database?: WhipleashDB;
  } = {},
): Promise<ImportShareBundleResult> {
  const database = opts.database ?? defaultDb;
  const now = Date.now();

  const folderIdMap = new Map<string, string>();
  const songIdMap = new Map<string, string>();
  const mediaIdMap = new Map<string, string>();

  // Mint fresh mediaIds for every media entry present in the bundle (or referenced in songs)
  for (const oldMediaId of parsed.mediaZipPaths.keys()) {
    mediaIdMap.set(oldMediaId, crypto.randomUUID());
  }
  for (const m of parsed.mediaMetas) {
    if (!mediaIdMap.has(m.mediaId)) {
      mediaIdMap.set(m.mediaId, crypto.randomUUID());
    }
  }

  const existingFolders = await database.folders.toArray();
  let nextSortOrder = existingFolders.reduce(
    (max, f) => (f.deletedAt === null && f.purgedAt == null ? Math.max(max, f.sortOrder) : max),
    -1,
  );

  const foldersToAdd: Folder[] = [];
  for (const rawFolder of parsed.folders) {
    const newId = crypto.randomUUID();
    folderIdMap.set(rawFolder.id, newId);
    nextSortOrder += 1;
    foldersToAdd.push({
      id: newId,
      name: rawFolder.name,
      sortOrder: nextSortOrder,
      icon: rawFolder.icon ?? 'folder',
      ...(rawFolder.color ? { color: rawFolder.color } : {}),
      ...(rawFolder.defaultBlueprint ? { defaultBlueprint: rawFolder.defaultBlueprint } : {}),
      localDirty: 1,
      updatedAt: now,
      deletedAt: null,
    });
  }

  const songsToAdd: Song[] = [];
  for (const rawSong of parsed.songs) {
    const newSongId = crypto.randomUUID();
    songIdMap.set(rawSong.id, newSongId);

    const nextFolderId =
      parsed.manifest.kind === 'folder' && rawSong.folderId
        ? (folderIdMap.get(rawSong.folderId) ?? null)
        : (opts.targetFolderId ?? null);

    const remappedCover = rawSong.coverMediaId
      ? mediaIdMap.get(rawSong.coverMediaId)
      : undefined;

    songsToAdd.push({
      id: newSongId,
      folderId: nextFolderId,
      previousFolderId: null,
      title: rawSong.title,
      metadata: rawSong.metadata,
      blocks: remapSongBlocks(rawSong.blocks, mediaIdMap),
      tags: rawSong.tags,
      ...(remappedCover ? { coverMediaId: remappedCover } : {}),
      localDirty: 1,
      updatedAt: now,
      deletedAt: null,
    });
  }

  const setlistsToAdd: Setlist[] = [];
  for (const rawSetlist of parsed.setlists) {
    const newSetlistId = crypto.randomUUID();
    const remappedItems: SetlistItem[] = rawSetlist.items.map((item) => {
      if (item.type === 'divider') {
        return {
          type: 'divider',
          id: crypto.randomUUID(),
          label: item.label,
          ...(item.breakMinutes !== undefined ? { breakMinutes: item.breakMinutes } : {}),
        };
      }
      const mappedSongId = songIdMap.get(item.songId) ?? item.songId;
      return {
        type: 'song',
        id: crypto.randomUUID(),
        songId: mappedSongId,
        ...(item.titleSnapshot ? { titleSnapshot: item.titleSnapshot } : {}),
        ...(item.note ? { note: item.note } : {}),
      };
    });

    setlistsToAdd.push({
      id: newSetlistId,
      name: rawSetlist.name,
      items: remappedItems,
      ...(rawSetlist.startTime ? { startTime: rawSetlist.startTime } : {}),
      localDirty: 1,
      updatedAt: now,
      deletedAt: null,
    });
  }

  // Stream media blobs sequentially one-by-one from the ZIP into IndexedDB
  const metaByOldId = new Map(parsed.mediaMetas.map((m) => [m.mediaId, m]));
  let importedMediaCount = 0;

  for (const [oldMediaId, zipPath] of parsed.mediaZipPaths.entries()) {
    const entry = parsed.zip.file(zipPath);
    if (!entry) continue;

    const newMediaId = mediaIdMap.get(oldMediaId)!;
    const data = await entry.async('arraybuffer');
    const oldMeta = metaByOldId.get(oldMediaId);
    const fileName = oldMeta?.name || zipPath.slice('media/'.length);
    const { mimeType } = normalizeMimeByExtension(fileName, oldMeta?.mimeType);

    const newMeta: MediaMeta = {
      mediaId: newMediaId,
      name: fileName,
      mimeType,
      size: data.byteLength,
      syncStatus: 'local-only',
    };

    await database.transaction('rw', database.mediaMeta, database.mediaBlobs, async () => {
      await database.mediaMeta.add(newMeta);
      await database.mediaBlobs.add({ mediaId: newMediaId, data });
    });
    importedMediaCount += 1;
  }

  // Commit entities atomically once media blobs are safely persisted
  await database.transaction(
    'rw',
    [database.folders, database.songs, database.setlists, database.syncKV],
    async () => {
      if (foldersToAdd.length > 0) {
        await database.folders.bulkAdd(foldersToAdd);
      }
      if (songsToAdd.length > 0) {
        await database.songs.bulkAdd(songsToAdd);
      }
      if (setlistsToAdd.length > 0) {
        await database.setlists.bulkAdd(setlistsToAdd);
      }
      await database.syncKV.put({
        key: 'hasUserEdited',
        value: serializeSyncKVValue<'hasUserEdited'>(true),
      });
    },
  );

  return {
    kind: parsed.manifest.kind,
    importedFolderIds: foldersToAdd.map((f) => f.id),
    importedSongIds: songsToAdd.map((s) => s.id),
    importedSetlistIds: setlistsToAdd.map((s) => s.id),
    importedMediaCount,
  };
}
