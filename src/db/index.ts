import Dexie, { type Table } from 'dexie';
import type {
  Folder,
  MediaBlobRecord,
  MediaMeta,
  Setlist,
  Song,
  SyncKV,
} from './schema';

export class WhipleashDB extends Dexie {
  folders!: Table<Folder, string>;
  songs!: Table<Song, string>;
  setlists!: Table<Setlist, string>;
  mediaMeta!: Table<MediaMeta, string>;
  mediaBlobs!: Table<MediaBlobRecord, string>;
  syncKV!: Table<SyncKV, string>;

  constructor() {
    super('WhipleashDB');

    this.version(1).stores({
      folders:    'id, sortOrder, localDirty, updatedAt, deletedAt',
      songs:      'id, folderId, title, *tags, localDirty, updatedAt, deletedAt',
      setlists:   'id, name, localDirty, updatedAt, deletedAt',
      mediaMeta:  'mediaId, driveFileId, syncStatus',
      mediaBlobs: 'mediaId',
      syncKV:     'key',
    });
  }
}

export const db = new WhipleashDB();
