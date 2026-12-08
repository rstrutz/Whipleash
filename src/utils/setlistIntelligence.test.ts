// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Setlist, Song } from '../db/schema';
import {
  analyzeSetlist,
  formatMissingDurationEnglish,
  formatSetDurationEnglish,
  formatSongCountEnglish,
  parseDurationSeconds,
} from './setlistIntelligence';
import {
  DEFAULT_SETLIST_EXPORT_CONFIG,
  MAX_SETLIST_EXPORT_OVERRIDE_SETLISTS,
  SETLIST_EXPORT_CONFIG_KEY,
  SETLIST_EXPORT_OVERRIDES_KEY,
  readAllSetlistExportOverrides,
  readSetlistExportConfig,
  readSetlistExportOverrides,
  writeSetlistExportConfig,
  writeSetlistExportOverrides,
} from './setlistExportPrefs';
import { classifyStagePedalKey, computeStageScrollDelta } from './stagePedal';
import { STAGE_PEDAL_MODE_KEY, readStagePedalMode, writeStagePedalMode } from './stagePrefs';
import { computeSetlistTraversal } from './traversal';
import { ScreenWakeLockController } from './wakeLock';

function makeSong(overrides: Partial<Song> & { id: string; title: string }): Song {
  return {
    folderId: null,
    metadata: {},
    blocks: [],
    tags: [],
    localDirty: 0,
    updatedAt: 1700000000000,
    deletedAt: null,
    ...overrides,
  };
}

describe('Phase 7 CI Module #9 — Setlist Intelligence (setlistIntelligence.ts)', () => {
  it('parses valid m:ss and h:mm:ss durations defensively and rejects malformed strings', () => {
    expect(parseDurationSeconds('3:45')).toBe(225);
    expect(parseDurationSeconds('03:05')).toBe(185);
    expect(parseDurationSeconds(' 12:00 ')).toBe(720);
    expect(parseDurationSeconds('0:45')).toBe(45);
    expect(parseDurationSeconds('1:02:30')).toBe(3750);

    expect(parseDurationSeconds('0:00')).toBeNull();
    expect(parseDurationSeconds('3:60')).toBeNull();
    expect(parseDurationSeconds('3:5')).toBeNull();
    expect(parseDurationSeconds('-2:10')).toBeNull();
    expect(parseDurationSeconds('~4 min')).toBeNull();
    expect(parseDurationSeconds('3:')).toBeNull();
    expect(parseDurationSeconds('')).toBeNull();
    expect(parseDurationSeconds(undefined)).toBeNull();
  });

  it('formats English-only duration, song count, and missing-duration labels cleanly', () => {
    expect(formatSongCountEnglish(0)).toBe('0 songs');
    expect(formatSongCountEnglish(1)).toBe('1 song');
    expect(formatSongCountEnglish(8)).toBe('8 songs');

    expect(formatSetDurationEnglish(0)).toBe('0 min');
    expect(formatSetDurationEnglish(20)).toBe('< 1 min');
    expect(formatSetDurationEnglish(50 * 60)).toBe('50 min');
    expect(formatSetDurationEnglish(75 * 60)).toBe('1h 15m');
    expect(formatSetDurationEnglish(120 * 60)).toBe('2h');

    expect(formatMissingDurationEnglish(1)).toBe('1 song missing duration');
    expect(formatMissingDurationEnglish(3)).toBe('3 songs missing duration');
  });

  it('computes section counts, durations, missing-duration honesty, binned vs purged status, and tuning switches', () => {
    const s1 = makeSong({
      id: 's1',
      title: 'Opener',
      metadata: { tuning: 'Drop D', duration: '3:45' },
    });
    const s2 = makeSong({
      id: 's2',
      title: 'Drop D Followup',
      metadata: { tuning: '  drop   d ', duration: '4:15' },
    });
    const s3 = makeSong({
      id: 's3',
      title: 'Standard Rock',
      metadata: { tuning: 'E Std', duration: 'bad-dur' }, // malformed -> missing
    });
    const s4 = makeSong({
      id: 's4',
      title: 'Blank Tuning Interlude',
      metadata: { duration: '2:00' }, // blank tuning resets chain
    });
    const s5 = makeSong({
      id: 's5',
      title: 'Acoustic Ballad',
      metadata: { tuning: 'DADGAD', duration: '5:00' },
    });
    const s6 = makeSong({
      id: 's6',
      title: 'Encore Jam',
      metadata: { tuning: 'Eb', duration: '4:00' },
    });
    const binned = makeSong({
      id: 's-binned',
      title: 'Binned Song',
      deletedAt: 1700000100000,
    });
    const purged = makeSong({
      id: 's-purged',
      title: '',
      deletedAt: 1700000100000,
      purgedAt: 1700000200000,
    });

    const songMap = new Map<string, Song>([
      [s1.id, s1],
      [s2.id, s2],
      [s3.id, s3],
      [s4.id, s4],
      [s5.id, s5],
      [s6.id, s6],
      [binned.id, binned],
      [purged.id, purged],
    ]);

    const setlist: Setlist = {
      id: 'sl-1',
      name: 'Friday Gig',
      items: [
        { type: 'divider', id: 'div-1', label: 'Set 1' },
        { type: 'song', id: 'it-1', songId: s1.id, titleSnapshot: s1.title },
        { type: 'song', id: 'it-2', songId: s2.id, titleSnapshot: s2.title }, // same normalized Drop D -> no switch
        { type: 'song', id: 'it-binned', songId: binned.id, titleSnapshot: 'Binned Song' }, // skipped!
        { type: 'song', id: 'it-3', songId: s3.id, titleSnapshot: s3.title }, // Drop D -> E Std switch!
        { type: 'song', id: 'it-4', songId: s4.id, titleSnapshot: s4.title }, // blank tuning -> resets
        { type: 'song', id: 'it-5', songId: s5.id, titleSnapshot: s5.title }, // after blank -> no false switch
        { type: 'divider', id: 'div-2', label: 'Encore' },
        { type: 'song', id: 'it-purged', songId: purged.id, titleSnapshot: 'Purged Classic' },
        { type: 'song', id: 'it-6', songId: s6.id, titleSnapshot: s6.title }, // after divider -> no switch!
        { type: 'song', id: 'it-dup', songId: s1.id, titleSnapshot: s1.title }, // Eb -> Drop D switch (duplicate song!)
      ],
      localDirty: 0,
      updatedAt: 1700000000000,
      deletedAt: null,
    };

    const result = analyzeSetlist(setlist, songMap);

    expect(result.totalPlayableCount).toBe(7);
    expect(result.binnedCount).toBe(1);
    expect(result.purgedCount).toBe(1);
    expect(result.deletedCount).toBe(2);
    expect(result.firstPlayable).toEqual({ songId: 's1', itemId: 'it-1' });

    // Durations: 3:45 (225) + 4:15 (255) + 2:00 (120) + 5:00 (300) + 4:00 (240) + 3:45 (225) = 1365s
    expect(result.totalKnownDurationSeconds).toBe(1365);
    expect(result.totalMissingDurationCount).toBe(1);

    // Section 1: 5 playable songs, 900s known, 1 missing
    const sec1 = result.sectionByDividerId.get('div-1');
    expect(sec1).toMatchObject({
      playableCount: 5,
      knownDurationSeconds: 900,
      missingDurationCount: 1,
      hasAllDurations: false,
    });

    // Section 2 (Encore): 2 playable songs, 465s known, 0 missing
    const sec2 = result.sectionByDividerId.get('div-2');
    expect(sec2).toMatchObject({
      playableCount: 2,
      knownDurationSeconds: 465,
      missingDurationCount: 0,
      hasAllDurations: true,
    });

    // Tuning switches: it-3 (Drop D -> E Std, skipping binned) and it-dup (Eb -> Drop D)
    expect(result.tuningSwitchCount).toBe(2);
    expect(result.tuningSwitchesByItemId.get('it-2')).toBeUndefined();
    expect(result.tuningSwitchesByItemId.get('it-3')).toEqual({
      fromTuning: 'drop   d',
      toTuning: 'E Std',
    });
    expect(result.tuningSwitchesByItemId.get('it-5')).toBeUndefined();
    expect(result.tuningSwitchesByItemId.get('it-6')).toBeUndefined();
    expect(result.tuningSwitchesByItemId.get('it-dup')).toEqual({
      fromTuning: 'Eb',
      toTuning: 'Drop D',
    });

    // Duplicate song occurrences get distinct running numbers
    expect(result.songNumberByItemId.get('it-1')).toBe(1);
    expect(result.songNumberByItemId.get('it-dup')).toBe(7);

    // Binned vs Purged classification on analyzed items
    const binnedEntry = result.items.find((e) => e.item.id === 'it-binned');
    const purgedEntry = result.items.find((e) => e.item.id === 'it-purged');
    expect(binnedEntry?.status).toBe('binned');
    expect(purgedEntry?.status).toBe('purged');
  });

  it('reports zero playable songs cleanly when setlist only contains dividers and deleted songs', () => {
    const setlist: Setlist = {
      id: 'sl-empty',
      name: 'Empty Gig',
      items: [
        { type: 'divider', id: 'd1', label: 'Set 1' },
        { type: 'song', id: 'i1', songId: 'missing-id', titleSnapshot: 'Gone' },
      ],
      localDirty: 0,
      updatedAt: 1700000000000,
      deletedAt: null,
    };

    const res = analyzeSetlist(setlist, new Map());
    expect(res.totalPlayableCount).toBe(0);
    expect(res.firstPlayable).toBeNull();
    expect(res.purgedCount).toBe(1);
  });

  it('emits duplicate-safe &item= URLs in computeSetlistTraversal and falls back to first match if item omitted', () => {
    const s1 = makeSong({ id: 's1', title: 'Neon Overdrive' });
    const s2 = makeSong({ id: 's2', title: 'Glass Horizon' });
    const setlist: Setlist = {
      id: 'sl-dup',
      name: 'Dup Set',
      items: [
        { type: 'song', id: 'it-a', songId: 's1' },
        { type: 'song', id: 'it-b', songId: 's2' },
        { type: 'song', id: 'it-c', songId: 's1' },
      ],
      localDirty: 0,
      updatedAt: 1700000000000,
      deletedAt: null,
    };
    const map = new Map([
      [s1.id, s1],
      [s2.id, s2],
    ]);

    const secondOccurrence = computeSetlistTraversal(setlist, map, 's1', 'it-c');
    expect(secondOccurrence.currentIndex).toBe(2);
    expect(secondOccurrence.prev?.to).toBe('/songs/s2?fromSetlist=sl-dup&item=it-b');
    expect(secondOccurrence.next).toBeNull();

    const omittedItem = computeSetlistTraversal(setlist, map, 's1', null);
    expect(omittedItem.currentIndex).toBe(0);
    expect(omittedItem.next?.to).toBe('/songs/s2?fromSetlist=sl-dup&item=it-b');
  });
});

describe('Phase 7 Device-Local Prefs (export config, 20-setlist overrides cap, pedal mode)', () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it('applies exact whipleash:setlistExportConfig defaults and persists updates', () => {
    const defaults = readSetlistExportConfig();
    expect(defaults).toEqual(DEFAULT_SETLIST_EXPORT_CONFIG);
    expect(defaults.length).toBe(true);
    expect(defaults.counts).toBe(true);
    expect(defaults.setDuration).toBe(true);
    expect(defaults.dashes).toBe(true);
    expect(defaults.notes).toBe(true);
    expect(defaults.key).toBe(false);
    expect(defaults.tuning).toBe(false);
    expect(defaults.capo).toBe(false);
    expect(defaults.bpm).toBe(false);
    expect(defaults.startingNote).toBe(false);
    expect(defaults.endingNote).toBe(false);

    writeSetlistExportConfig({ key: true, endingNote: true, dashes: false });
    expect(window.localStorage.getItem(SETLIST_EXPORT_CONFIG_KEY)).toBeTruthy();
    const updated = readSetlistExportConfig();
    expect(updated.key).toBe(true);
    expect(updated.endingNote).toBe(true);
    expect(updated.dashes).toBe(false);
    expect(updated.length).toBe(true);
  });

  it('enforces the 20-setlist LRU cap on whipleash:setlistExportOverrides', () => {
    for (let i = 1; i <= 25; i += 1) {
      writeSetlistExportOverrides(`sl-${i}`, {
        [`item-${i}`]: { key: true },
      });
    }

    const all = readAllSetlistExportOverrides();
    const keys = Object.keys(all);
    expect(keys.length).toBe(MAX_SETLIST_EXPORT_OVERRIDE_SETLISTS);
    expect(all['sl-1']).toBeUndefined();
    expect(all['sl-5']).toBeUndefined();
    expect(all['sl-6']).toEqual({ 'item-6': { key: true } });
    expect(readSetlistExportOverrides('sl-25')).toEqual({ 'item-25': { key: true } });
    expect(window.localStorage.getItem(SETLIST_EXPORT_OVERRIDES_KEY)).toBeTruthy();
  });

  it('persists whipleash:stagePedalMode defaulting to scroll', () => {
    expect(readStagePedalMode()).toBe('scroll');
    writeStagePedalMode('song');
    expect(window.localStorage.getItem(STAGE_PEDAL_MODE_KEY)).toBe('song');
    expect(readStagePedalMode()).toBe('song');
  });
});

describe('Phase 7 3-Profile Bluetooth Pedal Classifier & Screen Wake Lock', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('matches all 3 pedal profiles ONLY inside Stage Mode and defers to typing/Layer-1/Shift', () => {
    const mk = (key: string, extra: Record<string, unknown> = {}) => ({
      key,
      metaKey: false,
      ctrlKey: false,
      altKey: false,
      shiftKey: false,
      repeat: false,
      ...extra,
    });

    // Outside Stage Mode -> never intercepts
    expect(
      classifyStagePedalKey(mk('ArrowDown'), {
        stageModeActive: false,
        isTyping: false,
        hasOpenLayer1: false,
        pedalMode: 'scroll',
      }),
    ).toBeNull();

    // Inside Stage Mode -> all 3 profiles
    const stageOpts = {
      stageModeActive: true,
      isTyping: false,
      hasOpenLayer1: false,
      pedalMode: 'scroll' as const,
    };
    expect(classifyStagePedalKey(mk('PageUp'), stageOpts)).toEqual({ mode: 'scroll', direction: 'prev' });
    expect(classifyStagePedalKey(mk('PageDown'), stageOpts)).toEqual({ mode: 'scroll', direction: 'next' });
    expect(classifyStagePedalKey(mk('ArrowLeft'), stageOpts)).toEqual({ mode: 'scroll', direction: 'prev' });
    expect(classifyStagePedalKey(mk('ArrowRight'), stageOpts)).toEqual({ mode: 'scroll', direction: 'next' });
    expect(classifyStagePedalKey(mk('ArrowUp'), stageOpts)).toEqual({ mode: 'scroll', direction: 'prev' });
    expect(classifyStagePedalKey(mk('ArrowDown'), stageOpts)).toEqual({ mode: 'scroll', direction: 'next' });

    // Defers to Shift+Arrow (song traversal), typing/range scrubbers, and Layer 1 modals
    expect(classifyStagePedalKey(mk('ArrowRight', { shiftKey: true }), stageOpts)).toBeNull();
    expect(classifyStagePedalKey(mk('ArrowDown'), { ...stageOpts, isTyping: true })).toBeNull();
    expect(classifyStagePedalKey(mk('PageDown'), { ...stageOpts, hasOpenLayer1: true })).toBeNull();

    // 82% scroll step calculation
    expect(computeStageScrollDelta(1000, 'next')).toBe(820);
    expect(computeStageScrollDelta(1000, 'prev')).toBe(-820);
  });

  it('acquires Screen Wake Lock synchronously, reacquires on visibilitychange, and falls back to 1-shot pointerdown on Safari rejection', async () => {
    let releaseListeners: Array<() => void> = [];
    const makeSentinel = () => {
      const s = {
        released: false,
        addEventListener: vi.fn((evt: string, fn: () => void) => {
          if (evt === 'release') releaseListeners.push(fn);
        }),
        removeEventListener: vi.fn(),
        release: vi.fn(async () => {
          s.released = true;
        }),
      };
      return s;
    };

    const s1 = makeSentinel();
    const s2 = makeSentinel();
    const requestMock = vi
      .fn()
      .mockResolvedValueOnce(s1)
      .mockRejectedValueOnce(new DOMException('NotAllowedError'))
      .mockResolvedValueOnce(s2);

    Object.defineProperty(navigator, 'wakeLock', {
      configurable: true,
      value: { request: requestMock },
    });

    const controller = new ScreenWakeLockController();
    controller.acquire();
    // Synchronous call before any microtask
    expect(requestMock).toHaveBeenCalledTimes(1);

    await Promise.resolve();
    expect(controller.getSnapshot().status).toBe('active');

    // Simulate OS release while tab becomes visible -> background request rejects -> arms one-shot fallback
    releaseListeners.forEach((fn) => fn());
    releaseListeners = [];
    await Promise.resolve();
    await Promise.resolve();
    expect(requestMock).toHaveBeenCalledTimes(2);
    expect(controller.getSnapshot().status).toBe('reacquiring');

    // One-shot Safari pointerdown gesture reacquires cleanly
    window.dispatchEvent(new Event('pointerdown'));
    await Promise.resolve();
    expect(requestMock).toHaveBeenCalledTimes(3);
    expect(controller.getSnapshot().status).toBe('active');

    // Synchronous release cleans up
    controller.release();
    expect(controller.getSnapshot().status).toBe('idle');
    expect(s2.release).toHaveBeenCalledTimes(1);
  });
});
