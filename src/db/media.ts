import { db } from './index';
import type { MediaBlobRecord, MediaMeta } from './schema';

const EXT_TO_MIME: Record<string, string> = {
  m4a: 'audio/mp4',
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  ogg: 'audio/ogg',
  flac: 'audio/flac',
  pdf: 'application/pdf',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
};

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
  return {
    ext,
    mimeType: mapped ?? (fallbackType || 'application/octet-stream'),
  };
}

/**
 * Reads the File into an ArrayBuffer (NEVER stores raw File objects in IndexedDB),
 * normalizes MIME strictly by extension, and persists MediaMeta + MediaBlobRecord
 * inside a single atomic Dexie readwrite transaction.
 */
export async function saveMediaFile(file: File): Promise<MediaMeta> {
  const data = await file.arrayBuffer();
  const { ext, mimeType } = normalizeMimeByExtension(file.name, file.type);
  const mediaId = crypto.randomUUID();
  const createdAt = Date.now();

  const meta: MediaMeta = {
    mediaId,
    driveFileId: null,
    fileName: file.name,
    ext,
    mimeType,
    size: data.byteLength,
    syncStatus: 'local-only',
    createdAt,
  };

  const blobRecord: MediaBlobRecord = {
    mediaId,
    data,
  };

  await db.transaction('rw', db.mediaMeta, db.mediaBlobs, async () => {
    await db.mediaMeta.add(meta);
    await db.mediaBlobs.add(blobRecord);
  });

  return meta;
}

export interface MediaObjectUrlHandle {
  url: string;
  meta: MediaMeta;
  revoke: () => void;
}

/**
 * Reconstructs a Blob from MediaBlobRecord + MediaMeta.mimeType and returns a
 * revocable Object URL. Call revoke() strictly on component unmount or mediaId change.
 */
export async function getMediaObjectUrl(
  mediaId: string,
): Promise<MediaObjectUrlHandle | null> {
  const [meta, record] = await Promise.all([
    db.mediaMeta.get(mediaId),
    db.mediaBlobs.get(mediaId),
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
