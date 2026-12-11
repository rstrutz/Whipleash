import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { WhipleashDB } from '../db';
import { updateFolder } from '../db/mutations/folders';
import type { Folder, FolderSongBlueprint } from '../db/schema';
import { buildLocalBackupZip, inspectBackupZip, restoreBackupZip } from './backupZip';
import { mergeFolders } from './mergeFolders';
import { buildShareBundleZip, importShareBundle, inspectShareBundle } from './shareBundle';
import {
  normalizeFolderSongBlueprint,
  toRemoteFolderDTO,
  validateFoldersEnvelope,
} from './validators';

describe('Folder.defaultBlueprint validation, sync merge, share bundle, and backup round-trip', () => {
  let sourceDb: WhipleashDB;
  let targetDb: WhipleashDB;

  beforeEach(async () => {
    sourceDb = new WhipleashDB(`whipleash-bp-src-${crypto.randomUUID()}`);
    targetDb = new WhipleashDB(`whipleash-bp-dst-${crypto.randomUUID()}`);
    await sourceDb.open();
    await targetDb.open();
  });

  afterEach(async () => {
    await sourceDb.delete();
    await targetDb.delete();
  });

  it('validates and sanitizes defaultBlueprint in validators and strips it on purgedAt stubs', () => {
    const cleaned = normalizeFolderSongBlueprint({
      blockTypes: ['lyrics', 'audio', 'chords', 'lyrics', 'score', 'tab', 'notes'],
      tuning: '  Drop D  ',
      instrument: 'Guitar',
      timeSignature: '6/8',
      extraContent: 'must be ignored',
    });
    expect(cleaned).toEqual({
      blockTypes: ['lyrics', 'chords', 'tab', 'notes'],
      tuning: 'Drop D',
      instrument: 'Guitar',
      timeSignature: '6/8',
    });

    const env = validateFoldersEnvelope({
      schemaVersion: 2,
      updatedAt: 5000,
      folders: [
        {
          id: 'f-1',
          name: 'Originals',
          sortOrder: 0,
          updatedAt: 5000,
          deletedAt: null,
          defaultBlueprint: {
            blockTypes: ['lyrics', 'pdf', 'chords'],
            tuning: 'Eb Std',
          },
        },
      ],
    });
    expect(env.folders[0].defaultBlueprint).toEqual({
      blockTypes: ['lyrics', 'chords'],
      tuning: 'Eb Std',
    });

    const purgedDto = toRemoteFolderDTO({
      id: 'f-purged',
      name: 'Gone',
      sortOrder: 0,
      localDirty: 1,
      updatedAt: 6000,
      deletedAt: 5500,
      purgedAt: 6000,
      defaultBlueprint: cleaned,
    });
    expect(purgedDto.defaultBlueprint).toBeUndefined();
  });

  it('preserves defaultBlueprint across mergeFolders conflict copies and updateFolder mutations', async () => {
    const bp: FolderSongBlueprint = {
      blockTypes: ['lyrics', 'chords'],
      tuning: 'Drop D',
      timeSignature: '4/4',
    };
    const localFolder: Folder = {
      id: 'f-1',
      name: 'Band Local',
      sortOrder: 0,
      defaultBlueprint: bp,
      localDirty: 1,
      updatedAt: 2000,
      deletedAt: null,
    };
    await sourceDb.folders.add(localFolder);

    // updateFolder can set and clear defaultBlueprint cleanly
    await updateFolder('f-1', { defaultBlueprint: null }, sourceDb);
    expect((await sourceDb.folders.get('f-1'))?.defaultBlueprint).toBeUndefined();
    await updateFolder('f-1', { defaultBlueprint: bp }, sourceDb);
    expect((await sourceDb.folders.get('f-1'))?.defaultBlueprint).toEqual(bp);

    const merged = mergeFolders(
      [localFolder],
      [
        {
          id: 'f-1',
          name: '',
          sortOrder: 0,
          updatedAt: 1500,
          deletedAt: 1500,
          purgedAt: 1600,
        },
      ],
      true,
      { now: 3000 },
    );
    expect(merged.conflicts).toHaveLength(1);
    expect(merged.mergedLocal.some((f) => f.defaultBlueprint?.tuning === 'Drop D')).toBe(true);
  });

  it('preserves Folder.defaultBlueprint across .whipleash.zip share bundle and full .zip backup/restore', async () => {
    const bp: FolderSongBlueprint = {
      blockTypes: ['lyrics', 'tab', 'notes'],
      tuning: 'Drop D',
      instrument: 'Guitar',
      timeSignature: '3/4',
    };
    await sourceDb.folders.add({
      id: 'f-bp',
      name: 'Acoustic Set',
      sortOrder: 0,
      defaultBlueprint: bp,
      localDirty: 0,
      updatedAt: 1000,
      deletedAt: null,
    });
    await sourceDb.songs.add({
      id: 's-bp',
      folderId: 'f-bp',
      title: 'Campfire Song',
      metadata: { tuning: 'Drop D' },
      blocks: [],
      tags: [],
      localDirty: 0,
      updatedAt: 1000,
      deletedAt: null,
    });

    // 1. Share bundle round-trip
    const builtShare = await buildShareBundleZip(
      { kind: 'folder', folderId: 'f-bp' },
      { skipAudio: false, database: sourceDb },
    );
    const shareFile = new File(
      [await builtShare.zip.generateAsync({ type: 'arraybuffer' })],
      builtShare.fileName,
      { type: 'application/zip' },
    );
    const inspectedShare = await inspectShareBundle(shareFile);
    expect(inspectedShare.ok).toBe(true);
    if (!inspectedShare.ok) return;
    expect(inspectedShare.bundle.folders[0].defaultBlueprint).toEqual(bp);

    const imported = await importShareBundle(inspectedShare.bundle, { database: targetDb });
    const importedFolder = await targetDb.folders.get(imported.importedFolderIds[0]);
    expect(importedFolder?.defaultBlueprint).toEqual(bp);

    // 2. Full backup ZIP round-trip
    const builtBackup = await buildLocalBackupZip({ database: sourceDb });
    const backupFile = new File(
      [await builtBackup.zip.generateAsync({ type: 'arraybuffer' })],
      'backup.zip',
      { type: 'application/zip' },
    );
    const inspectedBackup = await inspectBackupZip(backupFile);
    expect(inspectedBackup.ok).toBe(true);
    if (!inspectedBackup.ok) return;
    expect(inspectedBackup.backup.folders[0].defaultBlueprint).toEqual(bp);

    await targetDb.folders.clear();
    await targetDb.songs.clear();
    await restoreBackupZip(inspectedBackup.backup, {
      mode: 'replace',
      cloudAction: 'disconnect',
      database: targetDb,
    });
    const restoredFolder = await targetDb.folders.get('f-bp');
    expect(restoredFolder?.defaultBlueprint).toEqual(bp);
  });
});
