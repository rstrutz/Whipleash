import JSZip from 'jszip';
import { db as defaultDb, type WhipleashDB } from '../db';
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
 * Builds an in-memory JSZip archive matching the exact `/Whipleash/` Drive layout:
 * - meta/folders.json
 * - meta/setlists.json
 * - songs/<songId>.json
 * - media/<mediaId>.<ext>
 */
export async function buildLocalBackupZip(
  database: WhipleashDB = defaultDb,
): Promise<BackupZipResult> {
  const [folders, setlists, songs, mediaMetas, mediaBlobs] = await Promise.all([
    database.folders.toArray(),
    database.setlists.toArray(),
    database.songs.toArray(),
    database.mediaMeta.toArray(),
    database.mediaBlobs.toArray(),
  ]);

  const zip = new JSZip();

  // meta/folders.json & meta/setlists.json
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

  // songs/<songId>.json
  for (const song of songs) {
    const songEnvelope: SongFileEnvelope = {
      schemaVersion: SYNC_SCHEMA_VERSION,
      song: toSongDTO(song),
    };
    zip.file(`songs/${song.id}.json`, JSON.stringify(songEnvelope, null, 2));
  }

  // media/<mediaId>.<ext> (all locally cached mediaBlobs)
  const metaMap = new Map(mediaMetas.map((m) => [m.mediaId, m]));
  let mediaCount = 0;

  for (const blobRecord of mediaBlobs) {
    const meta = metaMap.get(blobRecord.mediaId);
    const fileName = remoteMediaFileName(blobRecord.mediaId, meta?.ext ?? '');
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
