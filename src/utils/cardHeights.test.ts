// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { WhipleashDB } from '../db';
import { deleteSongBlock, emptyBin, purgeSongForever } from '../db/mutations';
import type { Song, SongBlock } from '../db/schema';
import {
  CARD_HEIGHTS_MAX_ENTRIES,
  CARD_HEIGHTS_STORAGE_KEY,
  MAX_CARD_HEIGHT_PX,
  MIN_CARD_HEIGHT_PX,
  clampCardHeight,
  deleteCardHeight,
  getCardHeight,
  isCardHeightResizable,
  readCardHeights,
  writeCardHeight,
} from './cardHeights';

describe('Per-card height storage, bounds, eligibility & pruning (cardHeights.ts)', () => {
  let testDb: WhipleashDB;

  beforeEach(() => {
    window.localStorage.clear();
    testDb = new WhipleashDB(`whipleash-card-heights-${crypto.randomUUID()}`);
  });

  afterEach(async () => {
    window.localStorage.clear();
    testDb.close();
    await testDb.delete();
  });

  it('clamps heights to safe bounds and enforces the 100-entry LRU cap', () => {
    expect(clampCardHeight(40)).toBe(MIN_CARD_HEIGHT_PX);
    expect(clampCardHeight(5000)).toBe(MAX_CARD_HEIGHT_PX);
    expect(clampCardHeight(Number.NaN)).toBe(MIN_CARD_HEIGHT_PX);
    expect(clampCardHeight(412.6)).toBe(413);

    for (let i = 1; i <= 115; i += 1) {
      writeCardHeight(`blk-${i}`, 320 + (i % 100));
    }

    const stored = readCardHeights();
    expect(Object.keys(stored)).toHaveLength(CARD_HEIGHTS_MAX_ENTRIES);
    expect(getCardHeight('blk-115')).toBeDefined();
    expect(getCardHeight('blk-16')).toBeDefined();
    expect(getCardHeight('blk-15')).toBeUndefined();
    expect(window.localStorage.getItem(CARD_HEIGHTS_STORAGE_KEY)).not.toBeNull();

    expect(deleteCardHeight('blk-115')).toBe(true);
    expect(getCardHeight('blk-115')).toBeUndefined();
  });

  it('allows resizing only on eligible tall/scrollable blocks and image file previews', () => {
    const blocks: Array<{ block: SongBlock; expected: boolean }> = [
      { block: { id: '1', title: '', type: 'lyrics', content: '' }, expected: true },
      { block: { id: '2', title: '', type: 'chords', sections: [] }, expected: true },
      { block: { id: '3', title: '', type: 'tab', content: '' }, expected: true },
      { block: { id: '4', title: '', type: 'score', mediaId: 'm1', fileName: 'a.gp' }, expected: true },
      { block: { id: '5', title: '', type: 'pdf', mediaId: 'm2', fileName: 'a.pdf' }, expected: true },
      { block: { id: '6', title: '', type: 'notes', content: '' }, expected: true },
      {
        block: { id: '7', title: '', type: 'file', mediaId: 'm3', fileName: 'rig.png', mimeType: 'image/png' },
        expected: true,
      },
      {
        block: { id: '8', title: '', type: 'file', mediaId: 'm4', fileName: 'patch.syx', mimeType: 'application/octet-stream' },
        expected: false,
      },
      {
        block: { id: '9', title: '', type: 'audio', mediaId: 'm5', fileName: 'a.mp3', mimeType: 'audio/mpeg' },
        expected: false,
      },
      { block: { id: '10', title: '', type: 'youtube', url: 'https://youtu.be/abc' }, expected: false },
      { block: { id: '11', title: '', type: 'future-x', __unknownRaw: true }, expected: false },
    ];

    for (const { block, expected } of blocks) {
      expect(isCardHeightResizable(block)).toBe(expected);
    }
  });

  it('prunes whipleash:cardHeights on block delete, purgeSongForever, and emptyBin', async () => {
    const song1: Song = {
      id: 'song-1',
      folderId: null,
      title: 'Height Prune Song 1',
      metadata: {},
      tags: [],
      blocks: [
        { id: 'blk-del', title: 'Lyrics', type: 'lyrics', content: 'A' },
        { id: 'blk-purge', title: 'Notes', type: 'notes', content: 'B' },
      ],
      localDirty: 0,
      updatedAt: 1_000,
      deletedAt: null,
    };
    const song2: Song = {
      id: 'song-2',
      folderId: null,
      title: 'Height Prune Song 2',
      metadata: {},
      tags: [],
      blocks: [{ id: 'blk-bin', title: 'Tab', type: 'tab', content: 'e|---|' }],
      localDirty: 0,
      updatedAt: 1_000,
      deletedAt: 2_000,
    };
    await testDb.songs.bulkAdd([song1, song2]);

    writeCardHeight('blk-del', 360);
    writeCardHeight('blk-purge', 440);
    writeCardHeight('blk-bin', 520);

    // 1. Block delete prunes deleted block only
    await deleteSongBlock('song-1', 'blk-del', testDb);
    expect(getCardHeight('blk-del')).toBeUndefined();
    expect(getCardHeight('blk-purge')).toBe(440);

    // 2. Permanent song purge prunes remaining blocks of that song
    await purgeSongForever('song-1', testDb, 3_000);
    expect(getCardHeight('blk-purge')).toBeUndefined();
    expect(getCardHeight('blk-bin')).toBe(520);

    // 3. Empty Bin prunes binned song blocks
    await emptyBin(testDb, 4_000);
    expect(getCardHeight('blk-bin')).toBeUndefined();
  });
});
