import 'fake-indexeddb/auto';
import { act, createElement, useEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WhipleashDB } from '../index';
import type { Song } from '../schema';
import { getSyncKV } from '../syncKV';
import * as blocksMutations from './blocks';
import { bakeSongTranspose, restoreSongTransposeSnapshot } from './songs';
import {
  blockWalKey,
  clearPendingFlush,
  hasPendingWalFlushes,
  nextWalTimestamp,
  PENDING_FLUSHES_KEY,
  readPendingFlushMap,
  replayPendingSongFlushes,
  songMetadataWalKey,
  songTitleWalKey,
  stagePendingFlush,
} from './wal';
import { useBlockContentAutoSave } from '../../hooks/useBlockContentAutoSave';

// Enable React 19 act() support in jsdom
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function createFixtureSong(overrides: Partial<Song> = {}): Song {
  return {
    id: 'song-1',
    folderId: null,
    title: 'Initial Title',
    metadata: { artist: 'Band A', bpm: 120 },
    tags: [],
    blocks: [
      { id: 'blk-lyrics', title: 'Lyrics', type: 'lyrics', content: 'Old lyrics' },
      { id: 'blk-notes', title: 'Notes', type: 'notes', content: 'Old notes' },
      { id: 'blk-tab', title: 'Tab', type: 'tab', content: 'e|--0--|' },
    ],
    localDirty: 0,
    updatedAt: 1_000,
    deletedAt: null,
    ...overrides,
  };
}

describe('Unified sessionStorage WAL & visibilitychange flush guard', () => {
  let testDb: WhipleashDB;

  beforeEach(() => {
    window.sessionStorage.clear();
    testDb = new WhipleashDB(`whipleash-wal-test-${crypto.randomUUID()}`);
  });

  afterEach(async () => {
    window.sessionStorage.clear();
    testDb.close();
    await testDb.delete();
  });

  it('persists keyed WAL entries for Lyrics, Notes, Tab, Title, and Metadata and replays atomically', async () => {
    const song = createFixtureSong({ updatedAt: 1_000 });
    await testDb.songs.add(song);

    const t1 = nextWalTimestamp(2_000);
    const t2 = nextWalTimestamp(2_000);
    const t3 = nextWalTimestamp(2_000);
    const t4 = nextWalTimestamp(2_000);
    const t5 = nextWalTimestamp(2_000);

    // Strictly monotonic timestamps even within the same millisecond
    expect(t1 < t2 && t2 < t3 && t3 < t4 && t4 < t5).toBe(true);

    stagePendingFlush(blockWalKey(song.id, 'blk-lyrics'), {
      kind: 'blockContent',
      songId: song.id,
      blockId: 'blk-lyrics',
      content: 'Updated verse lyrics',
      updatedAt: t1,
    });
    stagePendingFlush(blockWalKey(song.id, 'blk-notes'), {
      kind: 'blockContent',
      songId: song.id,
      blockId: 'blk-notes',
      content: 'Capo 2 on bridge',
      updatedAt: t2,
    });
    stagePendingFlush(blockWalKey(song.id, 'blk-tab'), {
      kind: 'blockContent',
      songId: song.id,
      blockId: 'blk-tab',
      content: 'e|--2--5--7--|',
      updatedAt: t3,
    });
    stagePendingFlush(songTitleWalKey(song.id), {
      kind: 'songTitle',
      songId: song.id,
      title: 'Renamed Title',
      updatedAt: t4,
    });
    stagePendingFlush(songMetadataWalKey(song.id), {
      kind: 'songMetadata',
      songId: song.id,
      metadata: { artist: 'Band A', bpm: 136, key: 'Em', startingNote: 'E4', endingNote: 'Em (hold)' },
      updatedAt: t5,
    });

    expect(hasPendingWalFlushes()).toBe(true);
    expect(Object.keys(readPendingFlushMap())).toHaveLength(5);

    await replayPendingSongFlushes(testDb);

    const updated = await testDb.songs.get(song.id);
    expect(updated).toBeDefined();
    expect(updated?.title).toBe('Renamed Title');
    expect(updated?.metadata).toEqual({
      artist: 'Band A',
      bpm: 136,
      key: 'Em',
      startingNote: 'E4',
      endingNote: 'Em (hold)',
    });
    expect(updated?.blocks).toEqual([
      { id: 'blk-lyrics', title: 'Lyrics', type: 'lyrics', content: 'Updated verse lyrics' },
      { id: 'blk-notes', title: 'Notes', type: 'notes', content: 'Capo 2 on bridge' },
      { id: 'blk-tab', title: 'Tab', type: 'tab', content: 'e|--2--5--7--|' },
    ]);
    expect(updated?.updatedAt).toBe(t5);
    expect(updated?.localDirty).toBe(1);
    expect(await getSyncKV('hasUserEdited', testDb)).toBe(true);

    // WAL storage cleared after successful replay
    expect(hasPendingWalFlushes()).toBe(false);
    expect(window.sessionStorage.getItem(PENDING_FLUSHES_KEY)).toBeNull();
  });

  it('respects flush ordering: ignores stale WAL entries and preserves newer staged keys on clear', async () => {
    const song = createFixtureSong({ updatedAt: 5_000 });
    await testDb.songs.add(song);

    const key = blockWalKey(song.id, 'blk-lyrics');
    stagePendingFlush(key, {
      kind: 'blockContent',
      songId: song.id,
      blockId: 'blk-lyrics',
      content: 'Stale edit',
      updatedAt: 4_000, // older than song.updatedAt (5_000)
    });

    // Clearing with mismatched timestamp must NOT erase the staged entry
    clearPendingFlush(key, 3_000);
    expect(hasPendingWalFlushes()).toBe(true);

    // Replay ignores stale entry (< 5_000) but drains the stale WAL slot
    await replayPendingSongFlushes(testDb);

    const stored = await testDb.songs.get(song.id);
    expect(stored?.blocks[0]).toEqual({
      id: 'blk-lyrics',
      title: 'Lyrics',
      type: 'lyrics',
      content: 'Old lyrics',
    });
    expect(stored?.updatedAt).toBe(5_000);
    expect(hasPendingWalFlushes()).toBe(false);
  });

  it('fires ZERO duplicate writes across visibilitychange (hidden) -> pagehide -> beforeunload', async () => {
    const writeSpy = vi
      .spyOn(blocksMutations, 'updateSongBlockContent')
      .mockResolvedValue(undefined);

    const song = createFixtureSong();
    let triggerChange: ((next: string) => void) | null = null;

    function TestHarness() {
      const { handleChange } = useBlockContentAutoSave(song, 'blk-lyrics', 'Old lyrics');
      useEffect(() => {
        triggerChange = handleChange;
      }, [handleChange]);
      return null;
    }

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root: Root = createRoot(container);

    try {
      await act(async () => {
        root.render(createElement(TestHarness));
      });

      expect(triggerChange).not.toBeNull();

      await act(async () => {
        triggerChange!('Unsaved rehearsal lyric line');
      });

      expect(writeSpy).toHaveBeenCalledTimes(0);

      // Simulate mobile/desktop teardown sequence: visibilitychange(hidden) + pagehide + beforeunload
      Object.defineProperty(document, 'visibilityState', {
        configurable: true,
        value: 'hidden',
      });

      await act(async () => {
        document.dispatchEvent(new Event('visibilitychange'));
        window.dispatchEvent(new Event('pagehide'));
        window.dispatchEvent(new Event('beforeunload'));
      });

      // Exactly ONE write across all three teardown events — ZERO double-write race
      expect(writeSpy).toHaveBeenCalledTimes(1);
      expect(writeSpy).toHaveBeenCalledWith(
        'song-1',
        'blk-lyrics',
        'Unsaved rehearsal lyric line',
      );
    } finally {
      await act(async () => {
        root.unmount();
      });
      container.remove();
      Object.defineProperty(document, 'visibilityState', {
        configurable: true,
        value: 'visible',
      });
    }
  });

  it('bakes transpose atomically across key, startingNote, and endingNote and restores losslessly on Undo', async () => {
    const song = createFixtureSong({
      metadata: {
        key: 'Em',
        startingNote: 'B4 (vocal)',
        endingNote: 'Em (hold)',
      },
      blocks: [
        { id: 'blk-lyrics', title: 'Lyrics', type: 'lyrics', content: '[Em]Hold the [G]line' },
      ],
    });
    await testDb.songs.add(song);

    const snapshot = await bakeSongTranspose(song.id, 2, testDb);
    expect(snapshot).not.toBeNull();

    const baked = await testDb.songs.get(song.id);
    expect(baked?.metadata).toEqual({
      key: 'F#m',
      startingNote: 'C#5 (vocal)',
      endingNote: 'F#m (hold)',
    });
    expect(baked?.blocks[0]).toEqual({
      id: 'blk-lyrics',
      title: 'Lyrics',
      type: 'lyrics',
      content: '[F#m]Hold the [A]line',
    });

    await restoreSongTransposeSnapshot(snapshot!, testDb);
    const restored = await testDb.songs.get(song.id);
    expect(restored?.metadata).toEqual({
      key: 'Em',
      startingNote: 'B4 (vocal)',
      endingNote: 'Em (hold)',
    });
    expect(restored?.blocks[0]).toEqual({
      id: 'blk-lyrics',
      title: 'Lyrics',
      type: 'lyrics',
      content: '[Em]Hold the [G]line',
    });
  });
});
