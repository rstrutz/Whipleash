import { db } from './index';
import { replayPendingSongFlushes } from './mutations';
import type { Folder, Song } from './schema';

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
    const marker = await db.syncKV.get('seeded');
    if (marker) {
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
          color: '#f59e0b',
          sortOrder: 0,
          createdAt: now,
          updatedAt: now,
          deletedAt: null,
          baseUpdatedAt: null,
          localDirty: 1,
        },
        {
          id: personalId,
          name: 'Personal',
          color: '#10b981',
          sortOrder: 1,
          createdAt: now,
          updatedAt: now,
          deletedAt: null,
          baseUpdatedAt: null,
          localDirty: 1,
        },
        {
          id: coversId,
          name: 'Covers',
          color: '#38bdf8',
          sortOrder: 2,
          createdAt: now,
          updatedAt: now,
          deletedAt: null,
          baseUpdatedAt: null,
          localDirty: 1,
        },
      ];

      const seedSongs: Song[] = [
        {
          id: crypto.randomUUID(),
          folderId: bandId,
          title: 'Midnight Static',
          tags: ['opener', 'riff', 'live'],
          quickNote:
            'Count in 4 clicks on hi-hat. Engage dotted-eighth delay right before the bridge breakdown.',
          metadata: {
            artist: 'The Echoes',
            tuning: 'Drop D',
            key: 'Dm',
            bpm: 132,
            timeSignature: '4/4',
            instrumentRole: 'Lead Guitar',
            status: 'ready',
            duration: '4:12',
          },
          blocks: [],
          createdAt: now,
          updatedAt: now,
          deletedAt: null,
          driveFileId: null,
          baseUpdatedAt: null,
          localDirty: 1,
        },
        {
          id: crypto.randomUUID(),
          folderId: personalId,
          title: 'Amber Horizon',
          tags: ['acoustic', 'fingerstyle', 'ballad'],
          quickNote:
            'Keep thumb alternating steady on D and A strings during verse 2. Slight ritardando on outro.',
          metadata: {
            artist: 'Original',
            tuning: 'DADGAD',
            key: 'D',
            bpm: 94,
            capo: 2,
            timeSignature: '6/8',
            instrumentRole: 'Acoustic',
            status: 'learning',
            duration: '3:45',
          },
          blocks: [],
          createdAt: now,
          updatedAt: now,
          deletedAt: null,
          driveFileId: null,
          baseUpdatedAt: null,
          localDirty: 1,
        },
      ];

      await db.folders.bulkAdd(seedFolders);
      await db.songs.bulkAdd(seedSongs);
    }

    await db.syncKV.put({ key: 'seeded', value: String(now) });
  });

  await replayPendingSongFlushes();
}
