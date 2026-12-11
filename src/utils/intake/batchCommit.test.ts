import 'fake-indexeddb/auto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { WhipleashDB } from '../../db';
import { createSong } from '../../db/mutations/songs';
import { commitFolderIntake, undoSingleIntakeDrop } from './batchCommit';
import { buildIntakePlan } from './filenameGrouping';

const PTB_FIXTURE = resolve(process.cwd(), 'tests/fixtures/sample-v17.ptb');

describe('commitFolderIntake & undoSingleIntakeDrop', () => {
  let testDb: WhipleashDB;

  beforeEach(async () => {
    testDb = new WhipleashDB(`whipleash-intake-test-${crypto.randomUUID()}`);
    await testDb.open();
  });

  afterEach(async () => {
    await testDb.delete();
  });

  it('commits multi-file grouped import in one Dexie transaction and never overwrites existing manual fields on attach', async () => {
    // Existing song in target folder with manual artist & key
    const existing = await createSong(
      {
        title: 'Iron Riff',
        folderId: 'folder-1',
        metadata: { artist: 'Manual Artist', key: 'Em' },
      },
      testDb,
    );

    const ptbBytes = readFileSync(PTB_FIXTURE);
    const ptbFile = new File([ptbBytes], 'Iron Riff.ptb');
    const lyricsFile = new File(
      ['{artist: Ignored Artist}\n{bpm: 132}\n[Em]First line'],
      'Iron Riff.cho',
      { type: 'text/plain' },
    );
    const newSongFile = new File(
      ['Tuning: Drop D\nCapo: 2\n\n[Dm]Second song line'],
      '02 - New Band - Second Song.txt',
      { type: 'text/plain' },
    );

    const plan = buildIntakePlan([ptbFile, lyricsFile, newSongFile], 'folder-1', [existing], [
      { id: 'folder-1', name: 'Rock', sortOrder: 0, localDirty: 0, updatedAt: 1, deletedAt: null },
    ]);

    const result = await commitFolderIntake(
      plan.groups.map((g) => ({
        id: g.id,
        included: true,
        title: g.title,
        artist: g.artist,
        action: g.defaultAction,
        files: g.files,
      })),
      {
        targetFolderId: 'folder-1',
        defaultInstrument: 'bass',
        chordNotation: 'intl',
        database: testDb,
      },
    );

    expect(result.updatedSongIds).toEqual([existing.id]);
    expect(result.createdSongIds).toHaveLength(1);
    expect(result.importedMediaCount).toBe(1);

    const updatedExisting = await testDb.songs.get(existing.id);
    expect(updatedExisting).toBeDefined();
    // Existing manual fields strictly preserved
    expect(updatedExisting?.metadata.artist).toBe('Manual Artist');
    expect(updatedExisting?.metadata.key).toBe('Em');
    // Blank BPM filled from attached ChordPro file
    expect(updatedExisting?.metadata.bpm).toBe(132);
    // Blocks inserted at top of stack
    expect(updatedExisting?.blocks.map((b) => b.type)).toEqual(['score', 'lyrics']);

    const createdSong = await testDb.songs.get(result.createdSongIds[0]);
    expect(createdSong?.title).toBe('Second Song');
    expect(createdSong?.metadata.artist).toBe('New Band');
    expect(createdSong?.metadata.tuning).toBe('Drop D');
    expect(createdSong?.metadata.capo).toBe(2);
    expect(createdSong?.folderId).toBe('folder-1');

    // hasUserEdited persisted in syncKV
    const kv = await testDb.syncKV.get('hasUserEdited');
    expect(kv?.value).toBe('true');
  });

  it('reverts a single-file immediate create cleanly via undoSingleIntakeDrop including media blobs', async () => {
    const ptbBytes = readFileSync(PTB_FIXTURE);
    const file = new File([ptbBytes], 'Standalone Riff.ptb');
    const plan = buildIntakePlan([file], null, [], []);
    expect(plan.isSingleUnmatchedFastPath).toBe(true);

    const res = await commitFolderIntake(
      [
        {
          id: plan.groups[0].id,
          included: true,
          title: plan.groups[0].title,
          artist: plan.groups[0].artist,
          action: { mode: 'new' },
          files: plan.groups[0].files,
        },
      ],
      {
        targetFolderId: null,
        defaultInstrument: 'guitar',
        chordNotation: 'intl',
        database: testDb,
      },
    );

    expect(res.singleCreateUndo).toBeDefined();
    expect(await testDb.songs.count()).toBe(1);
    expect(await testDb.mediaBlobs.count()).toBe(1);

    await undoSingleIntakeDrop(res.singleCreateUndo!, testDb);

    expect(await testDb.songs.count()).toBe(0);
    expect(await testDb.mediaMeta.count()).toBe(0);
    expect(await testDb.mediaBlobs.count()).toBe(0);
  });
});
