import { db as defaultDb, type WhipleashDB } from '../db';
import { normalizeMimeByExtension } from '../db/media';

export interface ShareRawFileResult {
  method: 'web-share' | 'download' | 'cancelled';
  fileName: string;
}

export function triggerBlobDownload(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  try {
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    a.remove();
  } finally {
    window.setTimeout(() => URL.revokeObjectURL(url), 5_000);
  }
}

/**
 * Tier 2 — Direct Raw File Sharing:
 * Checks local blob presence strictly by primary key (`Audit A1`), throwing a
 * friendly "Download from cloud first" error when `remote-only` or uncached.
 * Uses `navigator.share({ files: [file] })` when supported, falling back to `<a download>`.
 */
export async function shareRawMediaFile(
  mediaId: string,
  fallbackFileName = 'attachment',
  database: WhipleashDB = defaultDb,
): Promise<ShareRawFileResult> {
  const [meta, blobRecord] = await Promise.all([
    database.mediaMeta.get(mediaId),
    database.mediaBlobs.get(mediaId),
  ]);

  if (!blobRecord) {
    throw new Error('This file is not cached on this device yet. Download from cloud first.');
  }

  const fileName = meta?.name || fallbackFileName;
  const { mimeType } = normalizeMimeByExtension(fileName, meta?.mimeType);
  const file = new File([blobRecord.data], fileName, { type: mimeType });

  if (
    typeof navigator !== 'undefined' &&
    typeof navigator.share === 'function' &&
    typeof navigator.canShare === 'function' &&
    navigator.canShare({ files: [file] })
  ) {
    try {
      await navigator.share({
        files: [file],
        title: fileName,
      });
      return { method: 'web-share', fileName };
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        return { method: 'cancelled', fileName };
      }
      // Fall back cleanly to direct download if OS share sheet fails
    }
  }

  triggerBlobDownload(file, fileName);
  return { method: 'download', fileName };
}
