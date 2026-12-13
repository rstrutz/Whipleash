import { db as defaultDb, type WhipleashDB } from '../index';
import type { Setlist, SetlistItem, Song, SongMetadata } from '../schema';
import { serializeSyncKVValue } from '../syncKV';
import {
  MAX_SETLIST_NOTE_CHARS,
  normalizeSetlistBreakMinutes,
  normalizeSetlistStartTime,
} from '../../sync/validators';
import { sanitizeMetadata } from './songs';

export async function createSetlist(
  input: { name: string },
  database: WhipleashDB = defaultDb,
): Promise<Setlist> {
  const name = input.name.trim();
  if (!name) {
    throw new Error('Setlist name is required.');
  }

  const now = Date.now();
  const setlist: Setlist = {
    id: crypto.randomUUID(),
    name,
    items: [],
    localDirty: 1,
    updatedAt: now,
    deletedAt: null,
  };

  await database.transaction('rw', database.setlists, database.syncKV, async () => {
    await database.setlists.add(setlist);
    await database.syncKV.put({
      key: 'hasUserEdited',
      value: serializeSyncKVValue<'hasUserEdited'>(true),
    });
  });

  return setlist;
}

export async function updateSetlist(
  id: string,
  patch: { name?: string; startTime?: string | null },
  database: WhipleashDB = defaultDb,
): Promise<void> {
  const updates: Partial<Setlist> = {
    updatedAt: Date.now(),
    localDirty: 1,
  };

  if (patch.name !== undefined) {
    const trimmed = patch.name.trim();
    if (!trimmed) throw new Error('Setlist name is required.');
    updates.name = trimmed;
  }

  if (patch.startTime !== undefined) {
    updates.startTime =
      patch.startTime === null ? undefined : normalizeSetlistStartTime(patch.startTime);
  }

  await database.transaction('rw', database.setlists, database.syncKV, async () => {
    await database.setlists.update(id, updates);
    await database.syncKV.put({
      key: 'hasUserEdited',
      value: serializeSyncKVValue<'hasUserEdited'>(true),
    });
  });
}

export async function updateSetlistStartTime(
  setlistId: string,
  startTime: string | null,
  database: WhipleashDB = defaultDb,
): Promise<void> {
  const normalized = startTime === null ? undefined : normalizeSetlistStartTime(startTime);
  const now = Date.now();

  await database.transaction('rw', database.setlists, database.syncKV, async () => {
    const setlist = await database.setlists.get(setlistId);
    if (!setlist || setlist.deletedAt !== null) return;
    if ((setlist.startTime ?? undefined) === normalized) return;

    await database.setlists.update(setlistId, {
      startTime: normalized,
      updatedAt: now,
      localDirty: 1,
    });
    await database.syncKV.put({
      key: 'hasUserEdited',
      value: serializeSyncKVValue<'hasUserEdited'>(true),
    });
  });
}

/**
 * Duplicates a setlist, assigning fresh unique item IDs to every song & divider item.
 */
export async function duplicateSetlist(
  sourceId: string,
  database: WhipleashDB = defaultDb,
): Promise<Setlist> {
  const source = await database.setlists.get(sourceId);
  if (!source || source.deletedAt !== null) {
    throw new Error('Setlist not found.');
  }

  const now = Date.now();
  const clonedItems: SetlistItem[] = source.items.map((item) =>
    item.type === 'song'
      ? {
          type: 'song',
          id: crypto.randomUUID(),
          songId: item.songId,
          ...(item.titleSnapshot ? { titleSnapshot: item.titleSnapshot } : {}),
          ...(item.note ? { note: item.note } : {}),
        }
      : {
          type: 'divider',
          id: crypto.randomUUID(),
          label: item.label,
          ...(item.breakMinutes !== undefined ? { breakMinutes: item.breakMinutes } : {}),
        },
  );

  const copy: Setlist = {
    id: crypto.randomUUID(),
    name: `${source.name} (Copy)`,
    items: clonedItems,
    ...(source.startTime ? { startTime: source.startTime } : {}),
    localDirty: 1,
    updatedAt: now,
    deletedAt: null,
  };

  await database.transaction('rw', database.setlists, database.syncKV, async () => {
    await database.setlists.add(copy);
    await database.syncKV.put({
      key: 'hasUserEdited',
      value: serializeSyncKVValue<'hasUserEdited'>(true),
    });
  });

  return copy;
}

export async function deleteSetlist(
  id: string,
  database: WhipleashDB = defaultDb,
): Promise<void> {
  const now = Date.now();

  await database.transaction('rw', database.setlists, database.syncKV, async () => {
    await database.setlists.update(id, {
      deletedAt: now,
      updatedAt: now,
      localDirty: 1,
    });
    await database.syncKV.put({
      key: 'hasUserEdited',
      value: serializeSyncKVValue<'hasUserEdited'>(true),
    });
  });
}

export async function addSongsToSetlist(
  setlistId: string,
  songIds: string[],
  titleSnapshots?: Record<string, string>,
  database: WhipleashDB = defaultDb,
): Promise<SetlistItem[]> {
  if (songIds.length === 0) return [];
  const now = Date.now();

  const newItems: SetlistItem[] = songIds.map((songId) => {
    const snapshot = titleSnapshots?.[songId]?.trim();
    return {
      type: 'song',
      id: crypto.randomUUID(),
      songId,
      ...(snapshot ? { titleSnapshot: snapshot } : {}),
    };
  });

  await database.transaction('rw', database.setlists, database.syncKV, async () => {
    const setlist = await database.setlists.get(setlistId);
    if (!setlist || setlist.deletedAt !== null) {
      throw new Error('Setlist not found.');
    }
    await database.setlists.update(setlistId, {
      items: [...setlist.items, ...newItems],
      updatedAt: now,
      localDirty: 1,
    });
    await database.syncKV.put({
      key: 'hasUserEdited',
      value: serializeSyncKVValue<'hasUserEdited'>(true),
    });
  });

  return newItems;
}

export async function addDividerToSetlist(
  setlistId: string,
  label = 'Set 1',
  database: WhipleashDB = defaultDb,
): Promise<SetlistItem> {
  const now = Date.now();
  const divider: SetlistItem = {
    type: 'divider',
    id: crypto.randomUUID(),
    label: label.trim() || 'Set 1',
  };

  await database.transaction('rw', database.setlists, database.syncKV, async () => {
    const setlist = await database.setlists.get(setlistId);
    if (!setlist || setlist.deletedAt !== null) {
      throw new Error('Setlist not found.');
    }
    await database.setlists.update(setlistId, {
      items: [...setlist.items, divider],
      updatedAt: now,
      localDirty: 1,
    });
    await database.syncKV.put({
      key: 'hasUserEdited',
      value: serializeSyncKVValue<'hasUserEdited'>(true),
    });
  });

  return divider;
}

export async function updateSetlistDividerLabel(
  setlistId: string,
  itemId: string,
  label: string,
  database: WhipleashDB = defaultDb,
): Promise<void> {
  const trimmed = label.trim() || 'Section';
  const now = Date.now();

  await database.transaction('rw', database.setlists, database.syncKV, async () => {
    const setlist = await database.setlists.get(setlistId);
    if (!setlist || setlist.deletedAt !== null) return;

    const idx = setlist.items.findIndex(
      (item) => item.id === itemId && item.type === 'divider',
    );
    if (idx === -1) return;

    const existing = setlist.items[idx];
    if (existing.type !== 'divider' || existing.label === trimmed) return;

    const nextItems = setlist.items.slice();
    nextItems[idx] = { ...existing, label: trimmed };

    await database.setlists.update(setlistId, {
      items: nextItems,
      updatedAt: now,
      localDirty: 1,
    });
    await database.syncKV.put({
      key: 'hasUserEdited',
      value: serializeSyncKVValue<'hasUserEdited'>(true),
    });
  });
}

export async function updateSetlistDividerBreakMinutes(
  setlistId: string,
  itemId: string,
  breakMinutes: number | null,
  database: WhipleashDB = defaultDb,
): Promise<void> {
  const valid =
    breakMinutes === null ? undefined : normalizeSetlistBreakMinutes(breakMinutes);
  // Store strictly positive break durations; 0 or null clears the optional break field
  const normalized = valid !== undefined && valid > 0 ? valid : undefined;
  const now = Date.now();

  await database.transaction('rw', database.setlists, database.syncKV, async () => {
    const setlist = await database.setlists.get(setlistId);
    if (!setlist || setlist.deletedAt !== null) return;

    const idx = setlist.items.findIndex(
      (item) => item.id === itemId && item.type === 'divider',
    );
    if (idx === -1) return;

    const existing = setlist.items[idx];
    if (existing.type !== 'divider') return;
    if ((existing.breakMinutes ?? undefined) === normalized) return;

    const nextDivider: Extract<SetlistItem, { type: 'divider' }> = {
      type: 'divider',
      id: existing.id,
      label: existing.label,
      ...(normalized !== undefined ? { breakMinutes: normalized } : {}),
    };

    const nextItems = setlist.items.slice();
    nextItems[idx] = nextDivider;

    await database.setlists.update(setlistId, {
      items: nextItems,
      updatedAt: now,
      localDirty: 1,
    });
    await database.syncKV.put({
      key: 'hasUserEdited',
      value: serializeSyncKVValue<'hasUserEdited'>(true),
    });
  });
}

export async function updateSetlistItemNote(
  setlistId: string,
  itemId: string,
  note: string,
  database: WhipleashDB = defaultDb,
): Promise<void> {
  const clamped = note.trim().slice(0, MAX_SETLIST_NOTE_CHARS);
  const now = Date.now();

  await database.transaction('rw', database.setlists, database.syncKV, async () => {
    const setlist = await database.setlists.get(setlistId);
    if (!setlist || setlist.deletedAt !== null) return;

    const idx = setlist.items.findIndex(
      (item) => item.id === itemId && item.type === 'song',
    );
    if (idx === -1) return;

    const existing = setlist.items[idx];
    if (existing.type !== 'song') return;
    if ((existing.note ?? '') === clamped) return;

    const nextItem: Extract<SetlistItem, { type: 'song' }> = {
      type: 'song',
      id: existing.id,
      songId: existing.songId,
      ...(existing.titleSnapshot ? { titleSnapshot: existing.titleSnapshot } : {}),
      ...(clamped ? { note: clamped } : {}),
    };

    const nextItems = setlist.items.slice();
    nextItems[idx] = nextItem;

    await database.setlists.update(setlistId, {
      items: nextItems,
      updatedAt: now,
      localDirty: 1,
    });
    await database.syncKV.put({
      key: 'hasUserEdited',
      value: serializeSyncKVValue<'hasUserEdited'>(true),
    });
  });
}

export async function removeSetlistItem(
  setlistId: string,
  itemId: string,
  database: WhipleashDB = defaultDb,
): Promise<void> {
  const now = Date.now();

  await database.transaction('rw', database.setlists, database.syncKV, async () => {
    const setlist = await database.setlists.get(setlistId);
    if (!setlist || setlist.deletedAt !== null) return;

    const nextItems = setlist.items.filter((item) => item.id !== itemId);
    if (nextItems.length === setlist.items.length) return;

    await database.setlists.update(setlistId, {
      items: nextItems,
      updatedAt: now,
      localDirty: 1,
    });
    await database.syncKV.put({
      key: 'hasUserEdited',
      value: serializeSyncKVValue<'hasUserEdited'>(true),
    });
  });
}

export async function reorderSetlistItems(
  setlistId: string,
  orderedItemIds: string[],
  database: WhipleashDB = defaultDb,
): Promise<void> {
  const now = Date.now();

  await database.transaction('rw', database.setlists, database.syncKV, async () => {
    const setlist = await database.setlists.get(setlistId);
    if (!setlist || setlist.deletedAt !== null) return;

    const byId = new Map(setlist.items.map((item) => [item.id, item]));
    const nextItems: SetlistItem[] = [];
    const seen = new Set<string>();

    for (const id of orderedItemIds) {
      const item = byId.get(id);
      if (item && !seen.has(id)) {
        nextItems.push(item);
        seen.add(id);
      }
    }

    for (const item of setlist.items) {
      if (!seen.has(item.id)) {
        nextItems.push(item);
      }
    }

    await database.setlists.update(setlistId, {
      items: nextItems,
      updatedAt: now,
      localDirty: 1,
    });
    await database.syncKV.put({
      key: 'hasUserEdited',
      value: serializeSyncKVValue<'hasUserEdited'>(true),
    });
  });
}

export type PastedSetlistCommitRow =
  | { kind: 'divider'; label: string }
  | { kind: 'link'; songId: string; titleSnapshot?: string }
  | {
      kind: 'create';
      title: string;
      artist?: string;
      metadata?: Partial<SongMetadata>;
    };

export interface CommitPastedSetlistResult {
  createdSongIds: string[];
  addedItemCount: number;
  linkedCount: number;
  dividerCount: number;
}

/**
 * Commits a pasted setlist (creating any missing songs into `targetFolderId` and
 * appending dividers + song items in pasted order) in ONE single Dexie `rw` transaction.
 */
export async function commitPastedSetlist(
  setlistId: string,
  rows: PastedSetlistCommitRow[],
  targetFolderId: string | null,
  database: WhipleashDB = defaultDb,
): Promise<CommitPastedSetlistResult> {
  if (rows.length === 0) {
    return { createdSongIds: [], addedItemCount: 0, linkedCount: 0, dividerCount: 0 };
  }

  const now = Date.now();
  const createdSongIds: string[] = [];
  let linkedCount = 0;
  let dividerCount = 0;
  let addedItemCount = 0;

  await database.transaction(
    'rw',
    [database.songs, database.setlists, database.syncKV],
    async () => {
      const setlist = await database.setlists.get(setlistId);
      if (!setlist || setlist.deletedAt !== null) {
        throw new Error('Setlist not found.');
      }

      const songsToAdd: Song[] = [];
      const newItems: SetlistItem[] = [];

      for (const row of rows) {
        if (row.kind === 'divider') {
          const label = row.label.trim() || 'Set';
          newItems.push({
            type: 'divider',
            id: crypto.randomUUID(),
            label,
          });
          dividerCount += 1;
          continue;
        }

        if (row.kind === 'link') {
          const snapshot = row.titleSnapshot?.trim();
          newItems.push({
            type: 'song',
            id: crypto.randomUUID(),
            songId: row.songId,
            ...(snapshot ? { titleSnapshot: snapshot } : {}),
          });
          linkedCount += 1;
          continue;
        }

        const trimmedTitle = row.title.trim();
        if (!trimmedTitle) continue;

        const songId = crypto.randomUUID();
        const metadata = sanitizeMetadata({
          ...row.metadata,
          ...(row.artist?.trim() ? { artist: row.artist.trim() } : {}),
        });

        songsToAdd.push({
          id: songId,
          folderId: targetFolderId,
          title: trimmedTitle,
          metadata,
          blocks: [],
          tags: [],
          localDirty: 1,
          updatedAt: now,
          deletedAt: null,
        });
        createdSongIds.push(songId);
        newItems.push({
          type: 'song',
          id: crypto.randomUUID(),
          songId,
          titleSnapshot: trimmedTitle,
        });
      }

      addedItemCount = newItems.length;
      if (songsToAdd.length > 0) {
        await database.songs.bulkAdd(songsToAdd);
      }
      if (newItems.length > 0) {
        await database.setlists.update(setlistId, {
          items: [...setlist.items, ...newItems],
          updatedAt: now,
          localDirty: 1,
        });
      }

      await database.syncKV.put({
        key: 'hasUserEdited',
        value: serializeSyncKVValue<'hasUserEdited'>(true),
      });
    },
  );

  return {
    createdSongIds,
    addedItemCount,
    linkedCount,
    dividerCount,
  };
}
