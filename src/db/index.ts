import Dexie, { type Table } from 'dexie';
import type {
  Folder,
  MediaBlobRecord,
  MediaMeta,
  Setlist,
  Song,
  SyncKV,
} from './schema';

export type DbLifecycleEvent = 'versionchange' | 'blocked';
type DbLifecycleListener = (event: DbLifecycleEvent) => void;

const lifecycleListeners = new Set<DbLifecycleListener>();
let lastLifecycleEvent: DbLifecycleEvent | null = null;

function emitDbLifecycle(event: DbLifecycleEvent): void {
  lastLifecycleEvent = event;
  for (const listener of lifecycleListeners) {
    try {
      listener(event);
    } catch {
      // Isolate listener errors from Dexie event pipeline
    }
  }
}

export function subscribeDbLifecycle(listener: DbLifecycleListener): () => void {
  lifecycleListeners.add(listener);
  if (lastLifecycleEvent) {
    listener(lastLifecycleEvent);
  }
  return () => {
    lifecycleListeners.delete(listener);
  };
}

export class WhipleashDB extends Dexie {
  folders!: Table<Folder, string>;
  songs!: Table<Song, string>;
  setlists!: Table<Setlist, string>;
  mediaMeta!: Table<MediaMeta, string>;
  mediaBlobs!: Table<MediaBlobRecord, string>;
  syncKV!: Table<SyncKV, string>;

  constructor(name = 'WhipleashDB') {
    super(name);

    this.version(1).stores({
      folders:    'id, sortOrder, localDirty, updatedAt, deletedAt',
      songs:      'id, folderId, title, *tags, localDirty, updatedAt, deletedAt',
      setlists:   'id, name, localDirty, updatedAt, deletedAt',
      mediaMeta:  'mediaId, syncStatus',
      mediaBlobs: 'mediaId',
      syncKV:     'key',
    });
  }
}

export const db = new WhipleashDB();

db.on('versionchange', () => {
  db.close();
  emitDbLifecycle('versionchange');
});

db.on('blocked', () => {
  emitDbLifecycle('blocked');
});
