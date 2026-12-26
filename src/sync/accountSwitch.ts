import { db as defaultDb, type WhipleashDB } from '../db';
import { clearAllPendingFlushes } from '../db/mutations/wal';
import { getSyncKV } from '../db/syncKV';
import { audioCoordinator } from '../utils/audioCoordinator';
import { clearStemMixPrefs } from '../utils/stemMixPrefs';
import { clearAllCachedStems } from '../utils/stemStorage';
import { clearWaveformPeaks } from '../utils/waveformPeaks';
import { getSyncProvider, type SyncProvider } from './providers';
import { broadcastSyncMessage } from './syncRunner';

export interface AccountSwitchOptions {
  database?: WhipleashDB;
  provider?: SyncProvider;
}

function pauseAllDomAudioElements(): void {
  audioCoordinator.stopAll();
  if (typeof document === 'undefined') return;
  try {
    const audioEls = document.querySelectorAll('audio');
    audioEls.forEach((el) => {
      if (!el.paused) {
        el.pause();
      }
    });
  } catch {
    // Ignore DOM pause errors in headless environments
  }
}

async function disconnectActiveProvider(options: AccountSwitchOptions): Promise<void> {
  const database = options.database ?? defaultDb;
  let provider = options.provider;
  if (!provider) {
    const conn = await getSyncKV('activeConnection', database);
    if (conn) {
      provider = getSyncProvider(conn.provider);
    }
  }
  if (provider) {
    await provider.disconnect().catch(() => {
      // Never block local account switching on remote revocation failures
    });
  }
}

/**
 * Account Switch Option 1 — Keep Local Library & Sync to New Account:
 * 1. Disconnect old provider.
 * 2. Atomically clear `syncRemoteIndex`, `adapterState`, `lastSyncAt`, `activeConnection`.
 * 3. Mark all local `folders`, `songs`, `setlists` as `localDirty = 1`.
 * 4. Inspect cached blobs via `mediaBlobs.toCollection().primaryKeys()` (ZERO `toArray()`):
 *    mark cached `mediaMeta` rows `'local-only'` and delete uncached `'remote-only'` / `'error'` rows.
 */
export async function switchKeepLocalData(
  options: AccountSwitchOptions = {},
): Promise<void> {
  const database = options.database ?? defaultDb;
  await disconnectActiveProvider(options);

  await database.transaction(
    'rw',
    [
      database.folders,
      database.songs,
      database.setlists,
      database.mediaMeta,
      database.mediaBlobs,
      database.syncKV,
    ],
    async () => {
      await database.syncKV.bulkDelete([
        'syncRemoteIndex',
        'adapterState',
        'lastSyncAt',
        'activeConnection',
      ]);

      await database.folders.toCollection().modify({ localDirty: 1 });
      await database.songs.toCollection().modify({ localDirty: 1 });
      await database.setlists.toCollection().modify({ localDirty: 1 });

      const cachedBlobKeys = new Set(
        (await database.mediaBlobs.toCollection().primaryKeys()) as string[],
      );
      const allMetas = await database.mediaMeta.toArray();

      const idsToDelete: string[] = [];
      const metasToMarkLocal: Array<{ mediaId: string }> = [];

      for (const meta of allMetas) {
        if (cachedBlobKeys.has(meta.mediaId)) {
          metasToMarkLocal.push({ mediaId: meta.mediaId });
        } else {
          idsToDelete.push(meta.mediaId);
        }
      }

      if (idsToDelete.length > 0) {
        await database.mediaMeta.bulkDelete(idsToDelete);
      }

      for (const { mediaId } of metasToMarkLocal) {
        await database.mediaMeta.update(mediaId, { syncStatus: 'local-only' });
      }
    },
  );
}

/**
 * Account Switch Option 2 — Clear Local Data & Start Fresh on New Account:
 * 1. Disconnect old provider, discard pending WAL, pause all active audio.
 * 2. Atomically wipe Dexie `folders`, `songs`, `setlists`, `mediaMeta`, `mediaBlobs`
 *    and sync KV connection/index state.
 * 3. Broadcast `ACCOUNT_RESET` over `BroadcastChannel('whipleash-sync')` so all open tabs
 *    discard pending WAL, stop active audio, reset sync state, and navigate to `/`.
 */
export async function switchClearLocalData(
  options: AccountSwitchOptions = {},
): Promise<void> {
  const database = options.database ?? defaultDb;
  await disconnectActiveProvider(options);

  clearAllPendingFlushes();
  clearWaveformPeaks();
  clearStemMixPrefs();
  await clearAllCachedStems();
  pauseAllDomAudioElements();

  await database.transaction(
    'rw',
    [
      database.folders,
      database.songs,
      database.setlists,
      database.mediaMeta,
      database.mediaBlobs,
      database.syncKV,
    ],
    async () => {
      await database.folders.clear();
      await database.songs.clear();
      await database.setlists.clear();
      await database.mediaMeta.clear();
      await database.mediaBlobs.clear();

      await database.syncKV.bulkDelete([
        'syncRemoteIndex',
        'adapterState',
        'lastSyncAt',
        'activeConnection',
        'hasUserEdited',
        'localOnlySongIds',
      ]);
    },
  );

  broadcastSyncMessage({
    type: 'ACCOUNT_RESET',
    at: Date.now(),
  });
}
