import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { WhipleashDB } from '../index';
import { getSyncKV } from '../syncKV';
import { createFolder, reorderFolders, updateFolder } from './folders';

describe('Folder colors & atomic dense reordering (folders.ts)', () => {
  let testDb: WhipleashDB;

  beforeEach(() => {
    testDb = new WhipleashDB(`whipleash-folders-test-${crypto.randomUUID()}`);
  });

  afterEach(async () => {
    testDb.close();
    await testDb.delete();
  });

  it('persists curated Folder.color on create/update and clears cleanly back to default', async () => {
    const created = await createFolder(
      { name: 'Band', icon: 'guitar', color: 'cobalt' },
      testDb,
    );
    expect(created.color).toBe('cobalt');
    expect((await testDb.folders.get(created.id))?.color).toBe('cobalt');

    await updateFolder(created.id, { color: 'emerald' }, testDb);
    expect((await testDb.folders.get(created.id))?.color).toBe('emerald');

    await updateFolder(created.id, { color: null }, testDb);
    expect((await testDb.folders.get(created.id))?.color).toBeUndefined();

    // Unrecognized colors silently drop to undefined
    await updateFolder(
      created.id,
      { color: 'neon-lime' as unknown as undefined },
      testDb,
    );
    expect((await testDb.folders.get(created.id))?.color).toBeUndefined();
  });

  it('writes dense 0..N-1 sortOrder atomically and flags changed folders localDirty = 1', async () => {
    await testDb.folders.bulkAdd([
      {
        id: 'f-a',
        name: 'Acoustic',
        sortOrder: 0,
        icon: 'guitar',
        localDirty: 0,
        updatedAt: 1_000,
        deletedAt: null,
      },
      {
        id: 'f-b',
        name: 'Band',
        sortOrder: 5,
        icon: 'drum',
        color: 'amber',
        localDirty: 0,
        updatedAt: 1_000,
        deletedAt: null,
      },
      {
        id: 'f-c',
        name: 'Covers',
        sortOrder: 10,
        icon: 'mic',
        color: 'teal',
        localDirty: 0,
        updatedAt: 1_000,
        deletedAt: null,
      },
      {
        id: 'f-binned',
        name: 'Old',
        sortOrder: 2,
        icon: 'archive',
        localDirty: 0,
        updatedAt: 1_000,
        deletedAt: 5_000,
      },
    ]);

    await reorderFolders(['f-c', 'f-a', 'f-b'], testDb);

    const fC = (await testDb.folders.get('f-c'))!;
    const fA = (await testDb.folders.get('f-a'))!;
    const fB = (await testDb.folders.get('f-b'))!;
    const fBinned = (await testDb.folders.get('f-binned'))!;

    expect([fC.sortOrder, fA.sortOrder, fB.sortOrder]).toEqual([0, 1, 2]);
    expect(fC.localDirty).toBe(1);
    expect(fA.localDirty).toBe(1);
    expect(fB.localDirty).toBe(1);
    // Binned folder stays untouched
    expect(fBinned.sortOrder).toBe(2);
    expect(fBinned.localDirty).toBe(0);
    expect(await getSyncKV('hasUserEdited', testDb)).toBe(true);
  });
});
