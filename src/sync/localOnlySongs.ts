import { db as defaultDb, type WhipleashDB } from '../db';
import { nextWalTimestamp } from '../db/mutations/wal';
import { isMediaBlock, type EpochMs, type Song } from '../db/schema';
import { getSyncKV, parseSyncKVValue, serializeSyncKVValue } from '../db/syncKV';
import type { RemoteSetlistDTO } from './validators';

/**
 * Defensively normalizes a persisted `syncKV['localOnlySongIds']` value into a
 * deduplicated, deterministically sorted array of non-empty string song IDs.
 */
export function normalizeLocalOnlySongIds(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const unique = new Set<string>();
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim();
    if (trimmed.length > 0) {
      unique.add(trimmed);
    }
  }
  return Array.from(unique).sort();
}

export async function getLocalOnlySongIds(
  database: WhipleashDB = defaultDb,
): Promise<string[]> {
  const raw = await getSyncKV('localOnlySongIds', database);
  return normalizeLocalOnlySongIds(raw);
}

export async function getLocalOnlySongIdSet(
  database: WhipleashDB = defaultDb,
): Promise<Set<string>> {
  return new Set(await getLocalOnlySongIds(database));
}

export async function isSongLocalOnly(
  songId: string,
  database: WhipleashDB = defaultDb,
): Promise<boolean> {
  const set = await getLocalOnlySongIdSet(database);
  return set.has(songId);
}

export function collectSongReferencedMediaIds(song: Song): string[] {
  const ids = new Set<string>();
  if (song.coverMediaId) {
    ids.add(song.coverMediaId);
  }
  for (const block of song.blocks) {
    if (isMediaBlock(block)) {
      ids.add(block.mediaId);
    }
  }
  return Array.from(ids);
}

/**
 * Splits referenced media across all non-purged songs into:
 * - `syncedMediaIds`: media referenced by at least one synced (non-local-only) song
 * - `localOnlyExclusiveMediaIds`: media referenced ONLY by local-only songs
 *
 * Shared media referenced by both a local-only song and a synced song stays strictly
 * in `syncedMediaIds` so synced songs are never broken by per-song exclusion.
 */
export function collectMediaIdsBySyncScope(
  songs: readonly Song[],
  localOnlySongIds: ReadonlySet<string>,
): {
  syncedMediaIds: Set<string>;
  localOnlyExclusiveMediaIds: Set<string>;
} {
  const syncedMediaIds = new Set<string>();
  const localOnlyCandidateMediaIds = new Set<string>();

  for (const song of songs) {
    if (song.purgedAt != null) continue;
    const isLocalOnly = localOnlySongIds.has(song.id);
    const target = isLocalOnly ? localOnlyCandidateMediaIds : syncedMediaIds;
    if (song.coverMediaId) {
      target.add(song.coverMediaId);
    }
    for (const block of song.blocks) {
      if (isMediaBlock(block)) {
        target.add(block.mediaId);
      }
    }
  }

  const localOnlyExclusiveMediaIds = new Set<string>();
  for (const mediaId of localOnlyCandidateMediaIds) {
    if (!syncedMediaIds.has(mediaId)) {
      localOnlyExclusiveMediaIds.add(mediaId);
    }
  }

  return { syncedMediaIds, localOnlyExclusiveMediaIds };
}

/**
 * Ensures any synced Setlist referencing a local-only song carries `titleSnapshot`
 * so other devices without that song render the title cleanly instead of `[Deleted Song]`.
 */
export function enrichSetlistsWithLocalOnlySnapshots(
  setlists: readonly RemoteSetlistDTO[],
  localSongs: readonly Song[],
  localOnlySongIds: ReadonlySet<string>,
): { setlists: RemoteSetlistDTO[]; enriched: boolean } {
  if (localOnlySongIds.size === 0 || setlists.length === 0) {
    return { setlists: [...setlists], enriched: false };
  }

  const localSongTitleMap = new Map<string, string>();
  for (const song of localSongs) {
    if (song.purgedAt == null && localOnlySongIds.has(song.id) && song.title.trim()) {
      localSongTitleMap.set(song.id, song.title);
    }
  }

  if (localSongTitleMap.size === 0) {
    return { setlists: [...setlists], enriched: false };
  }

  let enriched = false;
  const nextSetlists = setlists.map((sl) => {
    if (sl.deletedAt !== null) return sl;
    let listChanged = false;
    const nextItems = sl.items.map((item) => {
      if (item.type !== 'song') return item;
      const title = localSongTitleMap.get(item.songId);
      if (!title || item.titleSnapshot === title) return item;
      listChanged = true;
      enriched = true;
      return { ...item, titleSnapshot: title };
    });
    return listChanged ? { ...sl, items: nextItems } : sl;
  });

  return { setlists: nextSetlists, enriched };
}

/**
 * Atomically updates a song's device-local cloud sync exclusion state.
 * - `localOnly = true`: adds `songId` to `syncKV['localOnlySongIds']`.
 * - `localOnly = false`: removes `songId`, marks `song.localDirty = 1`, and marks any
 *   locally cached non-synced media referenced by the song as `'local-only'` so the next
 *   sync uploads both media and song JSON cleanly across all 5 adapters.
 */
export async function setSongLocalOnlyLocalState(
  songId: string,
  localOnly: boolean,
  database: WhipleashDB = defaultDb,
  now: EpochMs = nextWalTimestamp(),
): Promise<boolean> {
  let changed = false;

  await database.transaction(
    'rw',
    [database.songs, database.mediaMeta, database.mediaBlobs, database.syncKV],
    async () => {
      const existingRow = await database.syncKV.get('localOnlySongIds');
      const current = new Set(
        normalizeLocalOnlySongIds(
          parseSyncKVValue('localOnlySongIds', existingRow?.value),
        ),
      );

      if (localOnly) {
        if (!current.has(songId)) {
          current.add(songId);
          changed = true;
        }
      } else {
        if (current.has(songId)) {
          current.delete(songId);
          changed = true;
        }

        const song = await database.songs.get(songId);
        if (song && song.purgedAt == null) {
          await database.songs.update(songId, {
            localDirty: 1,
            updatedAt: now,
          });

          const referencedMediaIds = collectSongReferencedMediaIds(song);
          for (const mediaId of referencedMediaIds) {
            const [blob, meta] = await Promise.all([
              database.mediaBlobs.get(mediaId),
              database.mediaMeta.get(mediaId),
            ]);
            if (blob && meta && meta.syncStatus !== 'synced' && meta.syncStatus !== 'local-only') {
              await database.mediaMeta.update(mediaId, { syncStatus: 'local-only' });
            }
          }
        }
      }

      const nextList = Array.from(current).sort();
      if (nextList.length === 0) {
        await database.syncKV.delete('localOnlySongIds');
      } else {
        await database.syncKV.put({
          key: 'localOnlySongIds',
          value: serializeSyncKVValue<'localOnlySongIds'>(nextList),
        });
      }

      await database.syncKV.put({
        key: 'hasUserEdited',
        value: serializeSyncKVValue<'hasUserEdited'>(true),
      });
    },
  );

  return changed;
}

export async function pruneLocalOnlySongIds(
  songIdsToRemove: readonly string[],
  database: WhipleashDB = defaultDb,
): Promise<void> {
  if (songIdsToRemove.length === 0) return;
  const removeSet = new Set(songIdsToRemove);

  await database.transaction('rw', database.syncKV, async () => {
    const existingRow = await database.syncKV.get('localOnlySongIds');
    if (!existingRow) return;
    const current = normalizeLocalOnlySongIds(
      parseSyncKVValue('localOnlySongIds', existingRow.value),
    );
    const next = current.filter((id) => !removeSet.has(id));
    if (next.length === current.length) return;
    if (next.length === 0) {
      await database.syncKV.delete('localOnlySongIds');
    } else {
      await database.syncKV.put({
        key: 'localOnlySongIds',
        value: serializeSyncKVValue<'localOnlySongIds'>(next),
      });
    }
  });
}

export async function clearLocalOnlySongIds(
  database: WhipleashDB = defaultDb,
): Promise<void> {
  await database.syncKV.delete('localOnlySongIds');
}
