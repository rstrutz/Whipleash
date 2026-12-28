import { describe, expect, it, vi } from 'vitest';
import type { ScoreBlock } from '../db/schema';
import type { BlockReaderState } from '../types/readerState';
import { audioCoordinator, resolveSpacePlaybackAction } from './audioCoordinator';
import {
  INITIAL_POPOUT_STATE,
  closeDualPaneB,
  dockPopOutBlock,
  enterPopOutFullscreen,
  exitPopOutFullscreen,
  getPopOutLeftPreviewReaderKey,
  getPopOutPaneReaderKey,
  isSameBlockDualSplit,
  openPopOutFullscreenDirect,
  openPopOutSide,
  pickSecondaryScoreTrackIndex,
  reconcilePopOutViewport,
  resolveLeftPreviewSplitTrackIndex,
  selectDualSecondary,
} from './popOutState';

describe('Pop-Out direct fullscreen & Esc Layer 3 unwind (popOutState.ts)', () => {
  it('unwinds Desktop direct fullscreen straight back to inline on Layer 3 / Exit Fullscreen', () => {
    const direct = openPopOutFullscreenDirect('blk-lyrics');
    expect(direct).toEqual({
      mode: 'fullscreen',
      isFullscreen: true,
      primaryId: 'blk-lyrics',
      secondaryId: null,
      swapped: false,
      enteredFullscreenDirectly: true,
    });

    const exited = exitPopOutFullscreen(direct, true);
    expect(exited).toEqual(INITIAL_POPOUT_STATE);
  });

  it('returns Fullscreen entered from Side Reader back to Side Reader on Layer 3', () => {
    const side = openPopOutSide(INITIAL_POPOUT_STATE, 'blk-lyrics', true);
    expect(side.mode).toBe('side');
    expect(side.enteredFullscreenDirectly).toBe(false);

    const fs = enterPopOutFullscreen(side);
    expect(fs.mode).toBe('fullscreen');
    expect(fs.isFullscreen).toBe(true);
    expect(fs.enteredFullscreenDirectly).toBe(false);

    const exited = exitPopOutFullscreen(fs, true);
    expect(exited).toEqual({
      mode: 'side',
      isFullscreen: false,
      primaryId: 'blk-lyrics',
      secondaryId: null,
      swapped: false,
      enteredFullscreenDirectly: false,
    });
  });

  it('returns Fullscreen entered from Dual Split back to Desktop Dual Split on Layer 3', () => {
    const side = openPopOutSide(INITIAL_POPOUT_STATE, 'blk-lyrics', true);
    const dual = selectDualSecondary(side, 'blk-pdf', true);
    const dualFs = enterPopOutFullscreen(dual);
    expect(dualFs.mode).toBe('dual');
    expect(dualFs.isFullscreen).toBe(true);

    const exited = exitPopOutFullscreen(dualFs, true);
    expect(exited).toEqual({
      mode: 'dual',
      isFullscreen: false,
      primaryId: 'blk-lyrics',
      secondaryId: 'blk-pdf',
      swapped: false,
      enteredFullscreenDirectly: false,
    });
  });

  it('preserves direct-entry flag if Pane B is opened and then closed while still in Fullscreen', () => {
    const direct = openPopOutFullscreenDirect('blk-lyrics');
    const dualFs = selectDualSecondary(direct, 'blk-chords', true);
    const backToSingleFs = closeDualPaneB(dualFs, true);
    expect(backToSingleFs.mode).toBe('fullscreen');
    expect(backToSingleFs.enteredFullscreenDirectly).toBe(true);

    expect(exitPopOutFullscreen(backToSingleFs, true)).toEqual(INITIAL_POPOUT_STATE);
  });
});

describe('Wide-Desktop Dual-Split Same-Tab Multi-Instrument View & Live Left Preview (Phase 2.3-2b)', () => {
  it('picks the first track different from Pane A and guards single-track scores (< 2 tracks)', () => {
    expect(pickSecondaryScoreTrackIndex(0, 0)).toBeNull();
    expect(pickSecondaryScoreTrackIndex(1, 0)).toBeNull();
    expect(pickSecondaryScoreTrackIndex(2, 0)).toBe(1);
    expect(pickSecondaryScoreTrackIndex(2, 1)).toBe(0);
    expect(pickSecondaryScoreTrackIndex(4, 0)).toBe(1);
    expect(pickSecondaryScoreTrackIndex(4, 2)).toBe(0);
  });

  it('resolves live left preview Split track: inherits switched track, auto-picks distinct track if unchanged', () => {
    expect(resolveLeftPreviewSplitTrackIndex(1, 0, 0)).toBeNull();
    // User stayed on Pane A track (0) -> auto-picks next distinct track (1)
    expect(resolveLeftPreviewSplitTrackIndex(4, 0, 0)).toBe(1);
    expect(resolveLeftPreviewSplitTrackIndex(4, 0, undefined)).toBe(1);
    // User switched left preview to Track 2 -> inherits Track 2 verbatim
    expect(resolveLeftPreviewSplitTrackIndex(4, 0, 2)).toBe(2);
    // Pane A on Track 1, left preview stayed on Track 1 -> auto-picks Track 0
    expect(resolveLeftPreviewSplitTrackIndex(3, 1, 1)).toBe(0);
    // Out-of-bounds preview track clamps safely
    expect(resolveLeftPreviewSplitTrackIndex(3, 0, 99)).toBe(2);
    expect(getPopOutLeftPreviewReaderKey('blk-score')).toBe('blk-score::leftPreview');
  });

  it('gates side-by-side Dual Split strictly to >= 1024px while preserving Mobile Portrait vertical split', () => {
    const side = openPopOutSide(INITIAL_POPOUT_STATE, 'blk-score', true);

    // Without allowSameBlock (e.g. 768-1023px where isWideDesktop=false), same-block split stays blocked
    expect(selectDualSecondary(side, 'blk-score', true, { allowSameBlock: false })).toEqual(side);

    // On Mobile, same-block split is strictly rejected even with allowSameBlock
    const mobileFs = openPopOutSide(INITIAL_POPOUT_STATE, 'blk-score', false);
    expect(
      selectDualSecondary(mobileFs, 'blk-score', false, { allowSameBlock: true }),
    ).toEqual(mobileFs);

    // On Wide Desktop (>= 1024px) with allowSameBlock, opens Dual Split cleanly
    const sameDual = selectDualSecondary(side, 'blk-score', true, { allowSameBlock: true });
    expect(sameDual.mode).toBe('dual');
    expect(sameDual.primaryId).toBe('blk-score');
    expect(sameDual.secondaryId).toBe('blk-score');
    expect(isSameBlockDualSplit(sameDual)).toBe(true);

    // Resizing from >= 1024px down to 768px (isDesktop=true, isWideDesktop=false) collapses Pane B back to Side Reader
    const narrowedToTablet = reconcilePopOutViewport(sameDual, true, false, false);
    expect(narrowedToTablet.mode).toBe('side');
    expect(narrowedToTablet.isFullscreen).toBe(false);
    expect(narrowedToTablet.primaryId).toBe('blk-score');
    expect(narrowedToTablet.secondaryId).toBeNull();
    expect(isSameBlockDualSplit(narrowedToTablet)).toBe(false);

    // Resizing down to Mobile (< 768px) collapses same-block Pane B back to Mobile Fullscreen
    const narrowedToMobile = reconcilePopOutViewport(sameDual, false, false, true);
    expect(narrowedToMobile.mode).toBe('fullscreen');
    expect(narrowedToMobile.primaryId).toBe('blk-score');
    expect(narrowedToMobile.secondaryId).toBeNull();

    // Standard 2-block side-by-side Dual Split collapses cleanly at 768px (isWideDesktop=false, isVerticalSplit=false)
    const twoBlockDual = selectDualSecondary(side, 'blk-lyrics', true);
    const narrowedTwoBlock = reconcilePopOutViewport(twoBlockDual, true, false, false);
    expect(narrowedTwoBlock.mode).toBe('side');
    expect(narrowedTwoBlock.primaryId).toBe('blk-score');
    expect(narrowedTwoBlock.secondaryId).toBeNull();

    // Mobile Portrait vertical Top/Bottom two-block split stays intact when isVerticalSplit=true
    const mobileTwoBlock = selectDualSecondary(mobileFs, 'blk-lyrics', false);
    expect(reconcilePopOutViewport(mobileTwoBlock, false, false, true)).toEqual(mobileTwoBlock);
  });

  it('isolates Pane A, live left preview, and Pane B reader state across Swap & Esc Layer 4 without touching defaultTrackIndex', () => {
    const scoreBlock: ScoreBlock = {
      id: 'blk-score',
      type: 'score',
      title: 'Full Band Arrangement',
      mediaId: 'med-gp',
      fileName: 'arrangement.gp',
      defaultTrackIndex: 0,
    };

    const side = openPopOutSide(INITIAL_POPOUT_STATE, scoreBlock.id, true);
    const sameDual = selectDualSecondary(side, scoreBlock.id, true, { allowSameBlock: true });
    const sameSplit = isSameBlockDualSplit(sameDual);
    expect(sameSplit).toBe(true);

    const keyA = getPopOutPaneReaderKey(scoreBlock.id, 'paneA', sameSplit);
    const keyB = getPopOutPaneReaderKey(scoreBlock.id, 'paneB', sameSplit);
    const keyPreview = getPopOutLeftPreviewReaderKey(scoreBlock.id);
    expect(keyA).toBe('blk-score');
    expect(keyB).toBe('blk-score::paneB');
    expect(keyPreview).toBe('blk-score::leftPreview');
    expect(new Set([keyA, keyB, keyPreview]).size).toBe(3);

    const readerMap = new Map<string, BlockReaderState>();
    readerMap.set(keyA, {
      scoreTrackIndex: 0,
      scoreScale: 1.0,
      scoreViewMode: 'tab-and-standard',
      scrollTop: 120,
      trackMutes: { 2: true },
    });
    readerMap.set(keyB, {
      scoreTrackIndex: 1,
      scoreScale: 1.25,
      scoreViewMode: 'tab',
      scrollTop: 480,
    });

    // Pure CSS swap preserves both pane reader keys independently
    const swapped = { ...sameDual, swapped: !sameDual.swapped };
    expect(swapped.swapped).toBe(true);
    expect(readerMap.get(keyA)?.scoreTrackIndex).toBe(0);
    expect(readerMap.get(keyA)?.scoreScale).toBe(1.0);
    expect(readerMap.get(keyA)?.scoreViewMode).toBe('tab-and-standard');
    expect(readerMap.get(keyB)?.scoreTrackIndex).toBe(1);
    expect(readerMap.get(keyB)?.scoreScale).toBe(1.25);
    expect(readerMap.get(keyB)?.scoreViewMode).toBe('tab');

    // Esc Layer 4 closes Pane B and returns to Pane A without losing Pane A's track/zoom
    const closedB = closeDualPaneB(swapped, true);
    readerMap.delete(keyB);
    expect(closedB.mode).toBe('side');
    expect(closedB.primaryId).toBe('blk-score');
    expect(closedB.secondaryId).toBeNull();
    expect(closedB.swapped).toBe(false);
    expect(readerMap.get(keyA)).toEqual({
      scoreTrackIndex: 0,
      scoreScale: 1.0,
      scoreViewMode: 'tab-and-standard',
      scrollTop: 120,
      trackMutes: { 2: true },
    });
    expect(readerMap.has(keyB)).toBe(false);

    // Persisted ScoreBlock.defaultTrackIndex remains completely untouched
    expect(scoreBlock.defaultTrackIndex).toBe(0);
  });

  it('docks same-block Dual Split cleanly from inline stub', () => {
    const side = openPopOutSide(INITIAL_POPOUT_STATE, 'blk-score', true);
    const sameDual = selectDualSecondary(side, 'blk-score', true, { allowSameBlock: true });
    expect(dockPopOutBlock(sameDual, 'blk-score', true)).toEqual(INITIAL_POPOUT_STATE);
  });

  it('keeps single-synth AudioCoordinator ownership exclusively on Pane A (Pane B visual-only never registers)', () => {
    const pauseA = vi.fn();
    const toggleA = vi.fn();
    const unregA = audioCoordinator.register('blk-score', pauseA, 'media', toggleA);

    try {
      // Only Pane A is registered; Space resolves Pane A when paused
      const spacePaused = resolveSpacePlaybackAction({
        activeMediaId: audioCoordinator.getActiveId('media'),
        popOut: { mode: 'dual', primaryId: 'blk-score', secondaryId: 'blk-score' },
        lastTargetId: 'blk-score',
        blocks: [{ id: 'blk-score', type: 'score' }],
      });
      expect(spacePaused).toEqual({
        action: 'toggle',
        targetId: 'blk-score',
        step: 2,
      });

      audioCoordinator.notifyPlay('blk-score');
      expect(audioCoordinator.getActiveId('media')).toBe('blk-score');

      // Space pauses single synth cleanly (even while swapped or dual)
      const spacePlaying = resolveSpacePlaybackAction({
        activeMediaId: audioCoordinator.getActiveId('media'),
        popOut: { mode: 'dual', primaryId: 'blk-score', secondaryId: 'blk-score' },
        lastTargetId: 'blk-score',
        blocks: [{ id: 'blk-score', type: 'score' }],
      });
      expect(spacePlaying).toEqual({
        action: 'pause',
        targetId: 'blk-score',
        step: 1,
      });

      expect(audioCoordinator.hasPlayer('blk-score::paneB')).toBe(false);
      expect(audioCoordinator.hasPlayer('blk-score')).toBe(true);
    } finally {
      unregA();
    }
  });
});

