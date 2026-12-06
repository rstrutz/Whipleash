import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { WhipleashDB } from '../index';
import { isAudioBlock, type SavedAudioLoop, type Song } from '../schema';
import { getSyncKV } from '../syncKV';
import { mutateSongBlockLoops } from './blocks';

function createSongWithAudio(loops?: SavedAudioLoop[]): Song {
  return {
    id: 'song-loops-1',
    folderId: null,
    title: 'Loop Race Fixture',
    metadata: { bpm: 120, timeSignature: '4/4' },
    tags: [],
    blocks: [
      {
        id: 'blk-audio-1',
        title: 'Backing Track',
        type: 'audio',
        mediaId: 'media-audio-1',
        fileName: 'backing.wav',
        mimeType: 'audio/wav',
        ...(loops ? { loops } : {}),
      },
      {
        id: 'blk-lyrics-1',
        title: 'Lyrics',
        type: 'lyrics',
        content: 'Verse 1',
      },
      {
        id: 'blk-unknown-1',
        title: 'Future Block',
        type: 'futureWidget',
        __unknownRaw: true,
        payload: { keep: true },
      },
    ],
    localDirty: 0,
    updatedAt: 1_000,
    deletedAt: null,
  };
}

describe('Phase 6 H4: transactional mutateSongBlockLoops', () => {
  let testDb: WhipleashDB;

  beforeEach(() => {
    testDb = new WhipleashDB(`whipleash-loops-test-${crypto.randomUUID()}`);
  });

  afterEach(async () => {
    testDb.close();
    await testDb.delete();
  });

  it('never resurrects stale loops under rapid concurrent deletes', async () => {
    const loopA: SavedAudioLoop = { id: 'loop-a', label: 'Intro', start: 0.5, end: 8.0 };
    const loopB: SavedAudioLoop = { id: 'loop-b', label: 'Solo', start: 12.0, end: 24.5 };
    const loopC: SavedAudioLoop = { id: 'loop-c', label: 'Outro', start: 30.0, end: 42.0 };
    await testDb.songs.add(createSongWithAudio([loopA, loopB, loopC]));

    // Fire rapid consecutive deletes concurrently without waiting for React re-render
    await Promise.all([
      mutateSongBlockLoops(
        'song-loops-1',
        'blk-audio-1',
        (loops) => loops.filter((l) => l.id !== 'loop-a'),
        testDb,
      ),
      mutateSongBlockLoops(
        'song-loops-1',
        'blk-audio-1',
        (loops) => loops.filter((l) => l.id !== 'loop-b'),
        testDb,
      ),
    ]);

    const stored = await testDb.songs.get('song-loops-1');
    const audioBlock = stored?.blocks.find((b) => b.id === 'blk-audio-1');
    expect(audioBlock && isAudioBlock(audioBlock) ? audioBlock.loops : null).toEqual([loopC]);
    expect(stored?.localDirty).toBe(1);
    expect(await getSyncKV('hasUserEdited', testDb)).toBe(true);
  });

  it('handles interleaved save, rename, delete-all, and undo cleanly without disturbing sibling blocks', async () => {
    const loop1: SavedAudioLoop = { id: 'loop-1', label: 'Verse', start: 2.0, end: 10.0 };
    const loop2: SavedAudioLoop = { id: 'loop-2', label: 'Bridge', start: 18.0, end: 26.0 };
    await testDb.songs.add(createSongWithAudio([loop1]));

    await Promise.all([
      mutateSongBlockLoops(
        'song-loops-1',
        'blk-audio-1',
        (loops) => [...loops, loop2],
        testDb,
      ),
      mutateSongBlockLoops(
        'song-loops-1',
        'blk-audio-1',
        (loops) => loops.map((l) => (l.id === 'loop-1' ? { ...l, label: 'Verse 1' } : l)),
        testDb,
      ),
    ]);

    let stored = await testDb.songs.get('song-loops-1');
    let audioBlock = stored?.blocks.find((b) => b.id === 'blk-audio-1');
    expect(audioBlock && isAudioBlock(audioBlock) ? audioBlock.loops : null).toEqual([
      { ...loop1, label: 'Verse 1' },
      loop2,
    ]);

    // Deleting all loops omits the `loops` property cleanly
    await mutateSongBlockLoops('song-loops-1', 'blk-audio-1', () => [], testDb);
    stored = await testDb.songs.get('song-loops-1');
    audioBlock = stored?.blocks.find((b) => b.id === 'blk-audio-1');
    expect(audioBlock && isAudioBlock(audioBlock) ? 'loops' in audioBlock : true).toBe(false);

    // Undo re-inserts at clamped index cleanly
    await mutateSongBlockLoops(
      'song-loops-1',
      'blk-audio-1',
      (existing) => {
        const next = existing.slice();
        next.splice(Math.min(1, next.length), 0, loop2);
        return next;
      },
      testDb,
    );
    stored = await testDb.songs.get('song-loops-1');
    audioBlock = stored?.blocks.find((b) => b.id === 'blk-audio-1');
    expect(audioBlock && isAudioBlock(audioBlock) ? audioBlock.loops : null).toEqual([loop2]);

    // Non-audio & unknown blocks are ignored safely
    expect(
      await mutateSongBlockLoops('song-loops-1', 'blk-lyrics-1', () => [loop1], testDb),
    ).toBeNull();
    expect(
      await mutateSongBlockLoops('song-loops-1', 'blk-unknown-1', () => [loop1], testDb),
    ).toBeNull();
    expect(stored?.blocks[2]).toEqual({
      id: 'blk-unknown-1',
      title: 'Future Block',
      type: 'futureWidget',
      __unknownRaw: true,
      payload: { keep: true },
    });
  });
});
