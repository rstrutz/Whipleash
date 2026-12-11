import { describe, expect, it } from 'vitest';
import {
  INITIAL_POPOUT_STATE,
  closeDualPaneB,
  enterPopOutFullscreen,
  exitPopOutFullscreen,
  openPopOutFullscreenDirect,
  openPopOutSide,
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
