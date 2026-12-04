import type JSZip from 'jszip';
import { db as defaultDb, type WhipleashDB } from '../db';
import { extractLowerExtension } from '../db/media';
import {
  remoteMediaFileName,
  SYNC_SCHEMA_VERSION,
  toFolderDTO,
  toSetlistDTO,
  toSongDTO,
  type FoldersFileEnvelope,
  type SetlistsFileEnvelope,
  type SongFileEnvelope,
} from './syncEngine';

export interface BackupZipResult {
  zip: JSZip;
  folderCount: number;
  setlistCount: number;
  songCount: number;
  mediaCount: number;
}

/**
 * Builds a JSZip archive lazily (dynamic import keeps jszip out of the initial
 * entry bundle) and streams cached media blobs strictly one-by-one by primary key
 * (ZERO db.mediaBlobs.toArray() full-table scans).
 */
export async function buildLocalBackupZip(
  database: WhipleashDB = defaultDb,
): Promise<BackupZipResult> {
  const [{ default: JSZipCtor }, folders, setlists, songs, mediaMetas, blobKeys] =
    await Promise.all([
      import('jszip'),
      database.folders.toArray(),
      database.setlists.toArray(),
      database.songs.toArray(),
      database.mediaMeta.toArray(),
      database.mediaBlobs.toCollection().primaryKeys() as Promise<string[]>,
    ]);

  const zip = new JSZipCtor();

  const foldersEnvelope: FoldersFileEnvelope = {
    schemaVersion: SYNC_SCHEMA_VERSION,
    items: folders.map(toFolderDTO),
  };
  const setlistsEnvelope: SetlistsFileEnvelope = {
    schemaVersion: SYNC_SCHEMA_VERSION,
    items: setlists.map(toSetlistDTO),
  };

  zip.file('meta/folders.json', JSON.stringify(foldersEnvelope, null, 2));
  zip.file('meta/setlists.json', JSON.stringify(setlistsEnvelope, null, 2));

  for (const song of songs) {
    const songEnvelope: SongFileEnvelope = {
      schemaVersion: SYNC_SCHEMA_VERSION,
      song: toSongDTO(song),
    };
    zip.file(`songs/${song.id}.json`, JSON.stringify(songEnvelope, null, 2));
  }

  // Read cached media blobs strictly one-by-one by primary key
  const metaMap = new Map(mediaMetas.map((m) => [m.mediaId, m]));
  let mediaCount = 0;

  for (const mediaId of blobKeys) {
    const blobRecord = await database.mediaBlobs.get(mediaId);
    if (!blobRecord) continue;
    const meta = metaMap.get(mediaId);
    const ext = meta ? extractLowerExtension(meta.name) : '';
    const fileName = remoteMediaFileName(mediaId, ext);
    zip.file(`media/${fileName}`, blobRecord.data);
    mediaCount += 1;
  }

  return {
    zip,
    folderCount: folders.length,
    setlistCount: setlists.length,
    songCount: songs.length,
    mediaCount,
  };
}

export async function exportLocalBackupZip(
  database: WhipleashDB = defaultDb,
): Promise<{
  fileName: string;
  sizeBytes: number;
  songCount: number;
  mediaCount: number;
}> {
  const { zip, songCount, mediaCount } = await buildLocalBackupZip(database);
  const blob = await zip.generateAsync({ type: 'blob' });

  const today = new Date().toISOString().slice(0, 10);
  const fileName = `whipleash-backup-${today}.zip`;
  const url = URL.createObjectURL(blob);

  try {
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    a.remove();
  } finally {
    window.setTimeout(() => URL.revokeObjectURL(url), 5000);
  }

  return {
    fileName,
    sizeBytes: blob.size,
    songCount,
    mediaCount,
  };
}
