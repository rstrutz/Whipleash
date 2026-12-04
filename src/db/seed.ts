import { db } from './index';
import { replayPendingSongFlushes } from './mutations';
import type { Folder, Song } from './schema';
import { getSyncKV, serializeSyncKVValue } from './syncKV';

let seedPromise: Promise<void> | null = null;

export function ensureSeeded(): Promise<void> {
  if (!seedPromise) {
    seedPromise = runSeed().catch((err) => {
      seedPromise = null;
      throw err;
    });
  }
  return seedPromise;
}

async function runSeed(): Promise<void> {
  await db.transaction('rw', db.folders, db.songs, db.syncKV, async () => {
    const marker = await getSyncKV('seeded', db);
    if (marker !== undefined) {
      return;
    }

    const [folderCount, songCount] = await Promise.all([
      db.folders.count(),
      db.songs.count(),
    ]);

    const now = Date.now();

    if (folderCount === 0 && songCount === 0) {
      const bandId = crypto.randomUUID();
      const personalId = crypto.randomUUID();
      const coversId = crypto.randomUUID();

      const seedFolders: Folder[] = [
        {
          id: bandId,
          name: 'Band',
          sortOrder: 0,
          icon: 'guitar',
          isSample: true,
          localDirty: 1,
          updatedAt: now,
          deletedAt: null,
        },
        {
          id: personalId,
          name: 'Personal',
          sortOrder: 1,
          icon: 'music',
          isSample: true,
          localDirty: 1,
          updatedAt: now,
          deletedAt: null,
        },
        {
          id: coversId,
          name: 'Covers',
          sortOrder: 2,
          icon: 'disc',
          isSample: true,
          localDirty: 1,
          updatedAt: now,
          deletedAt: null,
        },
      ];

      const seedSongs: Song[] = [
        {
          id: crypto.randomUUID(),
          folderId: bandId,
          title: 'Midnight Static',
          tags: ['opener', 'riff', 'live'],
          metadata: {
            artist: 'The Echoes',
            tuning: 'Drop D',
            key: 'Dm',
            bpm: 132,
            timeSignature: '4/4',
            instrument: 'Lead Guitar',
            status: 'ready',
            duration: '4:12',
          },
          blocks: [],
          isSample: true,
          localDirty: 1,
          updatedAt: now,
          deletedAt: null,
        },
        {
          id: crypto.randomUUID(),
          folderId: personalId,
          title: 'Amber Horizon',
          tags: ['acoustic', 'fingerstyle', 'ballad'],
          metadata: {
            artist: 'Original',
            tuning: 'DADGAD',
            key: 'D',
            bpm: 94,
            capo: 2,
            timeSignature: '6/8',
            instrument: 'Acoustic',
            status: 'learning',
            duration: '3:45',
          },
          blocks: [],
          isSample: true,
          localDirty: 1,
          updatedAt: now,
          deletedAt: null,
        },
      ];

      await db.folders.bulkAdd(seedFolders);
      await db.songs.bulkAdd(seedSongs);
    }

    await db.syncKV.put({
      key: 'seeded',
      value: serializeSyncKVValue<'seeded'>(now),
    });
  });

  await replayPendingSongFlushes();
}
