import { db as defaultDb, type WhipleashDB } from '../index';
import type { Folder } from '../schema';
import { serializeSyncKVValue } from '../syncKV';

export async function createFolder(
  input: {
    name: string;
    icon?: string;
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

  const folder: Folder = {
    id: crypto.randomUUID(),
    name,
    sortOrder: maxOrder + 1,
    ...(input.icon?.trim() ? { icon: input.icon.trim() } : {}),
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
  patch: Partial<Pick<Folder, 'name' | 'icon' | 'sortOrder'>>,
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
 * Soft-deletes a folder and atomically moves all songs in that folder
 * to Unfiled (folderId = null), marking every affected song dirty.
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
      .modify({
        folderId: null,
        updatedAt: now,
        localDirty: 1,
      });

    await database.syncKV.put({
      key: 'hasUserEdited',
      value: serializeSyncKVValue<'hasUserEdited'>(true),
    });
  });
}
