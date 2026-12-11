import { db as defaultDb, type WhipleashDB } from '../index';
import type { Folder, FolderColorId, FolderSongBlueprint } from '../schema';
import { serializeSyncKVValue } from '../syncKV';
import { normalizeFolderColor, normalizeFolderSongBlueprint } from '../../sync/validators';
import { enforceBinCap } from './bin';

export async function createFolder(
  input: {
    name: string;
    icon?: string;
    color?: FolderColorId | null;
  },
  database: WhipleashDB = defaultDb,
): Promise<Folder> {
  const name = input.name.trim();
  if (!name) {
    throw new Error('Folder name is required.');
  }

  const now = Date.now();
  const existing = await database.folders.toArray();
  const maxOrder = existing.reduce(
    (max, f) => (f.deletedAt === null ? Math.max(max, f.sortOrder) : max),
    -1,
  );
  const color = normalizeFolderColor(input.color);

  const folder: Folder = {
    id: crypto.randomUUID(),
    name,
    sortOrder: maxOrder + 1,
    ...(input.icon?.trim() ? { icon: input.icon.trim() } : {}),
    ...(color ? { color } : {}),
    localDirty: 1,
    updatedAt: now,
    deletedAt: null,
  };

  await database.transaction('rw', database.folders, database.syncKV, async () => {
    await database.folders.add(folder);
    await database.syncKV.put({
      key: 'hasUserEdited',
      value: serializeSyncKVValue<'hasUserEdited'>(true),
    });
  });

  return folder;
}

export async function updateFolder(
  id: string,
  patch: Partial<Pick<Folder, 'name' | 'icon' | 'sortOrder'>> & {
    color?: FolderColorId | null;
    defaultBlueprint?: FolderSongBlueprint | null;
  },
  database: WhipleashDB = defaultDb,
): Promise<void> {
  const updates: Partial<Folder> = {
    updatedAt: Date.now(),
    localDirty: 1,
  };

  if (patch.name !== undefined) {
    const trimmed = patch.name.trim();
    if (!trimmed) throw new Error('Folder name is required.');
    updates.name = trimmed;
  }
  if (patch.icon !== undefined) {
    updates.icon = patch.icon.trim() || undefined;
  }
  if (patch.color !== undefined) {
    updates.color = normalizeFolderColor(patch.color);
  }
  if (patch.defaultBlueprint !== undefined) {
    updates.defaultBlueprint =
      patch.defaultBlueprint === null
        ? undefined
        : normalizeFolderSongBlueprint(patch.defaultBlueprint);
  }
  if (patch.sortOrder !== undefined) {
    updates.sortOrder = patch.sortOrder;
  }

  await database.transaction('rw', database.folders, database.syncKV, async () => {
    await database.folders.update(id, updates);
    await database.syncKV.put({
      key: 'hasUserEdited',
      value: serializeSyncKVValue<'hasUserEdited'>(true),
    });
  });
}

/**
 * Atomically persists a dense `0..N-1` sortOrder across active folders in a single
 * Dexie transaction so cloud sync picks up the new ordering via `meta/folders.json`.
 */
export async function reorderFolders(
  orderedFolderIds: string[],
  database: WhipleashDB = defaultDb,
): Promise<void> {
  const now = Date.now();

  await database.transaction('rw', database.folders, database.syncKV, async () => {
    const all = await database.folders.toArray();
    const active = all
      .filter((f) => f.deletedAt === null && f.purgedAt == null)
      .sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name));

    const byId = new Map(active.map((f) => [f.id, f]));
    const nextOrder: Folder[] = [];
    const seen = new Set<string>();

    for (const folderId of orderedFolderIds) {
      const folder = byId.get(folderId);
      if (folder && !seen.has(folderId)) {
        nextOrder.push(folder);
        seen.add(folderId);
      }
    }
    for (const folder of active) {
      if (!seen.has(folder.id)) {
        nextOrder.push(folder);
      }
    }

    const updated: Folder[] = [];
    for (let idx = 0; idx < nextOrder.length; idx += 1) {
      const folder = nextOrder[idx];
      if (folder.sortOrder !== idx) {
        updated.push({
          ...folder,
          sortOrder: idx,
          updatedAt: now,
          localDirty: 1,
        });
      }
    }

    if (updated.length === 0) return;

    await database.folders.bulkPut(updated);
    await database.syncKV.put({
      key: 'hasUserEdited',
      value: serializeSyncKVValue<'hasUserEdited'>(true),
    });
  });
}

/**
 * Soft-deletes a folder (moves to Bin) and atomically moves all active songs in
 * that folder to Unfiled (`folderId: null`, recording `previousFolderId: id`) so
 * restoring the folder from Bin automatically re-attaches them.
 * Songs are NEVER deleted when a folder is deleted.
 */
export async function deleteFolder(
  id: string,
  database: WhipleashDB = defaultDb,
): Promise<void> {
  const now = Date.now();

  await database.transaction('rw', database.folders, database.songs, database.syncKV, async () => {
    await database.folders.update(id, {
      deletedAt: now,
      updatedAt: now,
      localDirty: 1,
    });

    await database.songs
      .where('folderId')
      .equals(id)
      .filter((s) => s.deletedAt === null && s.purgedAt == null)
      .modify({
        folderId: null,
        previousFolderId: id,
        updatedAt: now,
        localDirty: 1,
      });

    await database.syncKV.put({
      key: 'hasUserEdited',
      value: serializeSyncKVValue<'hasUserEdited'>(true),
    });
  });

  await enforceBinCap(database, now);
}
