import { db as defaultDb, type WhipleashDB } from './index';
import { isMediaBlock, type MediaBlobRecord, type MediaMeta } from './schema';
import { isQuotaExceededError } from '../utils/errors';
import { pruneStemMixPrefs } from '../utils/stemMixPrefs';
import { pruneCachedStems } from '../utils/stemStorage';
import { pruneWaveformPeaks } from '../utils/waveformPeaks';

const EXT_TO_MIME: Record<string, string> = {
  m4a: 'audio/mp4',
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  ogg: 'audio/ogg',
  webm: 'audio/webm',
  flac: 'audio/flac',
  aac: 'audio/aac',
  pdf: 'application/pdf',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  svg: 'image/svg+xml',
  gp: 'application/x-guitar-pro',
  gp3: 'application/x-guitar-pro',
  gp4: 'application/x-guitar-pro',
  gp5: 'application/x-guitar-pro',
  gpx: 'application/x-guitar-pro',
  ptb: 'application/x-powertab',
  mxl: 'application/vnd.recordare.musicxml',
  musicxml: 'application/vnd.recordare.musicxml+xml',
  xml: 'application/vnd.recordare.musicxml+xml',
};

const MIME_ALIASES: Record<string, string> = {
  'audio/x-m4a': 'audio/mp4',
  'audio/m4a': 'audio/mp4',
  'audio/x-wav': 'audio/wav',
  'audio/x-flac': 'audio/flac',
};

export class MediaQuotaError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'QuotaExceededError';
  }
}

export function extractLowerExtension(fileName: string): string {
  const trimmed = fileName.trim();
  const lastDot = trimmed.lastIndexOf('.');
  if (lastDot <= 0 || lastDot === trimmed.length - 1) return '';
  return trimmed.slice(lastDot + 1).toLowerCase();
}

export function normalizeMimeByExtension(
  fileName: string,
  fallbackType?: string,
): { ext: string; mimeType: string } {
  const ext = extractLowerExtension(fileName);
  const mapped = ext ? EXT_TO_MIME[ext] : undefined;
  const trimmedFallback = fallbackType?.trim() ?? '';
  const aliasedFallback = trimmedFallback
    ? (MIME_ALIASES[trimmedFallback.toLowerCase()] ?? trimmedFallback)
    : '';

  return {
    ext,
    mimeType: mapped ?? (aliasedFallback || 'application/octet-stream'),
  };
}

/**
 * Checks navigator.storage.estimate() before loading binary payloads into RAM so
 * oversized imports fail fast with a MediaQuotaError rather than crashing.
 */
export async function precheckStorageQuotaBytes(
  requiredBytes: number,
  label: string,
): Promise<void> {
  if (typeof navigator === 'undefined' || !navigator.storage?.estimate) {
    return;
  }

  let estimate: StorageEstimate;
  try {
    estimate = await navigator.storage.estimate();
  } catch {
    return;
  }

  if (
    typeof estimate.quota === 'number' &&
    Number.isFinite(estimate.quota) &&
    estimate.quota > 0 &&
    typeof estimate.usage === 'number' &&
    Number.isFinite(estimate.usage)
  ) {
    const remaining = Math.max(0, estimate.quota - estimate.usage);
    if (requiredBytes > remaining) {
      throw new MediaQuotaError(
        `Not enough storage space for "${label}" (${formatFileSize(requiredBytes)} required, ${formatFileSize(remaining)} available). Free up space or clean up unused media in Settings.`,
      );
    }
  }
}

async function precheckStorageQuota(file: File): Promise<void> {
  await precheckStorageQuotaBytes(file.size, file.name);
}

/**
 * Pre-checks storage quota, reads the File into an ArrayBuffer (NEVER stores raw File
 * objects in IndexedDB), normalizes MIME by extension / alias, and persists V2
 * MediaMeta + MediaBlobRecord inside a single atomic Dexie readwrite transaction.
 */
export async function saveMediaFile(
  file: File,
  database: WhipleashDB = defaultDb,
): Promise<MediaMeta> {
  await precheckStorageQuota(file);

  const data = await file.arrayBuffer();
  const { mimeType } = normalizeMimeByExtension(file.name, file.type);
  const mediaId = crypto.randomUUID();

  const meta: MediaMeta = {
    mediaId,
    name: file.name,
    mimeType,
    size: data.byteLength,
    syncStatus: 'local-only',
  };

  const blobRecord: MediaBlobRecord = {
    mediaId,
    data,
  };

  try {
    await database.transaction('rw', database.mediaMeta, database.mediaBlobs, async () => {
      await database.mediaMeta.add(meta);
      await database.mediaBlobs.add(blobRecord);
    });
  } catch (err) {
    if (isQuotaExceededError(err)) {
      throw new MediaQuotaError(
        `Device storage is full. Could not save "${file.name}". Free up space or clean up unused media in Settings.`,
      );
    }
    throw err;
  }

  return meta;
}

export interface MediaObjectUrlHandle {
  url: string;
  meta: MediaMeta;
  revoke: () => void;
}

/**
 * Reconstructs a Blob from MediaBlobRecord + MediaMeta.mimeType and returns a
 * revocable Object URL. Call revoke() on component unmount or mediaId change.
 */
export async function getMediaObjectUrl(
  mediaId: string,
  database: WhipleashDB = defaultDb,
): Promise<MediaObjectUrlHandle | null> {
  const [meta, record] = await Promise.all([
    database.mediaMeta.get(mediaId),
    database.mediaBlobs.get(mediaId),
  ]);

  if (!meta || !record) return null;

  const blob = new Blob([record.data], { type: meta.mimeType });
  const url = URL.createObjectURL(blob);
  let revoked = false;

  return {
    url,
    meta,
    revoke: () => {
      if (revoked) return;
      revoked = true;
      URL.revokeObjectURL(url);
    },
  };
}

export function formatFileSize(bytes: number | undefined): string {
  if (bytes === undefined || !Number.isFinite(bytes) || bytes < 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb < 10 ? kb.toFixed(1) : Math.round(kb)} KB`;
  const mb = kb / 1024;
  if (mb < 1024) return `${mb < 10 ? mb.toFixed(2) : mb.toFixed(1)} MB`;
  const gb = mb / 1024;
  return `${gb.toFixed(2)} GB`;
}

export interface OrphanCleanupResult {
  removedCount: number;
  reclaimedBytes: number;
}

/**
 * Local orphan-media cleanup:
 * - Protects BOTH active AND recoverable binned songs (`!song.purgedAt`) across
 *   both `blocks[].mediaId` (`score`, `pdf`, `audio`, `file`) and `song.coverMediaId`.
 * - Enumerates cached local blobs via `primaryKeys()` (never `mediaBlobs.toArray()`).
 * - Deletes unreferenced local blobs and orphaned `mediaMeta` rows atomically.
 */
export async function cleanupUnusedLocalMedia(
  database: WhipleashDB = defaultDb,
): Promise<OrphanCleanupResult> {
  const songs = await database.songs.toArray();
  const liveMediaIds = new Set<string>();

  for (const song of songs) {
    if (song.purgedAt != null) continue;
    if (song.coverMediaId) {
      liveMediaIds.add(song.coverMediaId);
    }
    for (const block of song.blocks) {
      if (isMediaBlock(block)) {
        liveMediaIds.add(block.mediaId);
      }
    }
  }

  const [allBlobKeys, allMetas] = await Promise.all([
    database.mediaBlobs.toCollection().primaryKeys() as Promise<string[]>,
    database.mediaMeta.toArray(),
  ]);

  const orphanBlobIds = allBlobKeys.filter((mediaId) => !liveMediaIds.has(mediaId));
  const orphanMetaIds = allMetas
    .map((m) => m.mediaId)
    .filter((mediaId) => !liveMediaIds.has(mediaId));

  if (orphanBlobIds.length === 0 && orphanMetaIds.length === 0) {
    return { removedCount: 0, reclaimedBytes: 0 };
  }

  const metaById = new Map(allMetas.map((m) => [m.mediaId, m]));
  let reclaimedBytes = 0;
  for (const mediaId of orphanBlobIds) {
    reclaimedBytes += metaById.get(mediaId)?.size ?? 0;
  }

  await database.transaction('rw', database.mediaBlobs, database.mediaMeta, async () => {
    if (orphanBlobIds.length > 0) {
      await database.mediaBlobs.bulkDelete(orphanBlobIds);
    }
    if (orphanMetaIds.length > 0) {
      await database.mediaMeta.bulkDelete(orphanMetaIds);
    }
  });

  const orphanIds = [...orphanBlobIds, ...orphanMetaIds];
  pruneWaveformPeaks(orphanIds);
  pruneStemMixPrefs(orphanIds);
  await pruneCachedStems(orphanIds);

  return {
    removedCount: orphanBlobIds.length,
    reclaimedBytes,
  };
}
