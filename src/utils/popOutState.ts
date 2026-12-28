export type PopOutMode = 'closed' | 'side' | 'fullscreen' | 'dual';

export interface PopOutState {
  mode: PopOutMode;
  isFullscreen: boolean;
  primaryId: string | null;
  secondaryId: string | null;
  swapped: boolean;
  enteredFullscreenDirectly: boolean;
}

export const INITIAL_POPOUT_STATE: PopOutState = {
  mode: 'closed',
  isFullscreen: false,
  primaryId: null,
  secondaryId: null,
  swapped: false,
  enteredFullscreenDirectly: false,
};

export function openPopOutSide(
  prev: PopOutState,
  blockId: string,
  isDesktop: boolean,
): PopOutState {
  if (!isDesktop) {
    return {
      mode: 'fullscreen',
      isFullscreen: true,
      primaryId: blockId,
      secondaryId: null,
      swapped: false,
      enteredFullscreenDirectly: true,
    };
  }

  if (prev.mode === 'dual') {
    if (prev.primaryId === blockId || prev.secondaryId === blockId) return prev;
    return { ...prev, primaryId: blockId };
  }

  return {
    mode: 'side',
    isFullscreen: false,
    primaryId: blockId,
    secondaryId: null,
    swapped: false,
    enteredFullscreenDirectly: false,
  };
}

export function openPopOutFullscreenDirect(blockId: string): PopOutState {
  return {
    mode: 'fullscreen',
    isFullscreen: true,
    primaryId: blockId,
    secondaryId: null,
    swapped: false,
    enteredFullscreenDirectly: true,
  };
}

export function enterPopOutFullscreen(prev: PopOutState): PopOutState {
  if (prev.mode === 'closed' || !prev.primaryId) return prev;
  return {
    ...prev,
    mode: prev.mode === 'dual' ? 'dual' : 'fullscreen',
    isFullscreen: true,
  };
}

export function exitPopOutFullscreen(prev: PopOutState, isDesktop: boolean): PopOutState {
  if (!isDesktop) {
    return INITIAL_POPOUT_STATE;
  }
  if (prev.mode === 'dual') {
    return {
      ...prev,
      isFullscreen: false,
      enteredFullscreenDirectly: false,
    };
  }
  if (prev.enteredFullscreenDirectly) {
    return INITIAL_POPOUT_STATE;
  }
  if (prev.primaryId) {
    return {
      ...prev,
      mode: 'side',
      isFullscreen: false,
      enteredFullscreenDirectly: false,
    };
  }
  return INITIAL_POPOUT_STATE;
}

export function isSameBlockDualSplit(state: PopOutState): boolean {
  return (
    state.mode === 'dual' &&
    Boolean(state.primaryId) &&
    state.primaryId === state.secondaryId
  );
}

/**
 * Picks the first track index strictly different from `primaryTrackIndex` for
 * Wide-Desktop (`>= 1024px`) Same-Tab Multi-Instrument Dual Split. Returns `null`
 * for single-track scores (`trackCount < 2`).
 */
export function pickSecondaryScoreTrackIndex(
  trackCount: number,
  primaryTrackIndex: number,
): number | null {
  if (!Number.isFinite(trackCount) || trackCount < 2) return null;
  const clampedPrimary = Math.max(0, Math.min(trackCount - 1, Math.trunc(primaryTrackIndex)));
  for (let i = 0; i < trackCount; i += 1) {
    if (i !== clampedPrimary) return i;
  }
  return null;
}

/**
 * Resolves the track index Pane B should open on when promoting the live left-side
 * multi-track tab preview into 50/50 Dual Split:
 * - Inherits `previewTrackIndex` when the user switched it to a distinct track.
 * - Auto-picks the next distinct track if the user clicked `Split` without switching
 *   away from Pane A's track so Pane A and Pane B never open on identical tracks.
 */
export function resolveLeftPreviewSplitTrackIndex(
  trackCount: number,
  paneATrackIndex: number,
  previewTrackIndex?: number,
): number | null {
  if (!Number.isFinite(trackCount) || trackCount < 2) return null;
  const clampedPaneA = Math.max(0, Math.min(trackCount - 1, Math.trunc(paneATrackIndex)));
  if (
    typeof previewTrackIndex === 'number' &&
    Number.isFinite(previewTrackIndex)
  ) {
    const clampedPreview = Math.max(0, Math.min(trackCount - 1, Math.trunc(previewTrackIndex)));
    if (clampedPreview !== clampedPaneA) {
      return clampedPreview;
    }
  }
  return pickSecondaryScoreTrackIndex(trackCount, clampedPaneA);
}

export function getPopOutLeftPreviewReaderKey(blockId: string): string {
  return `${blockId}::leftPreview`;
}

export function getPopOutPaneReaderKey(
  blockId: string,
  paneRole: 'single' | 'paneA' | 'paneB',
  isSameBlockSplit: boolean,
): string {
  return paneRole === 'paneB' && isSameBlockSplit ? `${blockId}::paneB` : blockId;
}

export function getPopOutPaneAudioId(
  blockId: string,
  paneRole: 'single' | 'paneA' | 'paneB',
  isSameBlockSplit: boolean,
): string {
  return paneRole === 'paneB' && isSameBlockSplit ? `${blockId}::paneB` : blockId;
}

export function selectDualSecondary(
  prev: PopOutState,
  blockId: string,
  isDesktop: boolean,
  opts?: { allowSameBlock?: boolean },
): PopOutState {
  if (!prev.primaryId) return prev;
  if (prev.primaryId === blockId) {
    if (!isDesktop || !opts?.allowSameBlock) return prev;
  }
  return {
    ...prev,
    mode: 'dual',
    isFullscreen: isDesktop ? prev.isFullscreen : true,
    secondaryId: blockId,
  };
}

export function closeDualPaneB(prev: PopOutState, isDesktop: boolean): PopOutState {
  if (prev.mode !== 'dual' || !prev.primaryId) return prev;
  return {
    mode: isDesktop ? (prev.isFullscreen ? 'fullscreen' : 'side') : 'fullscreen',
    isFullscreen: isDesktop ? prev.isFullscreen : true,
    primaryId: prev.primaryId,
    secondaryId: null,
    swapped: false,
    enteredFullscreenDirectly: prev.isFullscreen ? prev.enteredFullscreenDirectly : false,
  };
}

export function dockPopOutBlock(
  prev: PopOutState,
  blockId: string,
  isDesktop: boolean,
): PopOutState {
  if (prev.mode === 'dual') {
    if (prev.primaryId === blockId && prev.secondaryId === blockId) {
      return INITIAL_POPOUT_STATE;
    }
    if (prev.primaryId === blockId && prev.secondaryId) {
      return {
        mode: isDesktop ? (prev.isFullscreen ? 'fullscreen' : 'side') : 'fullscreen',
        isFullscreen: isDesktop ? prev.isFullscreen : true,
        primaryId: prev.secondaryId,
        secondaryId: null,
        swapped: false,
        enteredFullscreenDirectly: prev.isFullscreen ? prev.enteredFullscreenDirectly : false,
      };
    }
    if (prev.secondaryId === blockId && prev.primaryId) {
      return {
        mode: isDesktop ? (prev.isFullscreen ? 'fullscreen' : 'side') : 'fullscreen',
        isFullscreen: isDesktop ? prev.isFullscreen : true,
        primaryId: prev.primaryId,
        secondaryId: null,
        swapped: false,
        enteredFullscreenDirectly: prev.isFullscreen ? prev.enteredFullscreenDirectly : false,
      };
    }
  }
  if (prev.primaryId === blockId) {
    return INITIAL_POPOUT_STATE;
  }
  return prev;
}

export function reconcilePopOutBlocks(
  prev: PopOutState,
  validBlockIds: ReadonlySet<string>,
  isDesktop: boolean,
): PopOutState {
  if (prev.mode === 'closed') return prev;
  const hasPrimary = Boolean(prev.primaryId && validBlockIds.has(prev.primaryId));
  const hasSecondary = Boolean(prev.secondaryId && validBlockIds.has(prev.secondaryId));

  if (prev.mode === 'dual') {
    if (!hasPrimary && !hasSecondary) return INITIAL_POPOUT_STATE;
    if (!hasPrimary && hasSecondary) {
      return {
        mode: isDesktop ? (prev.isFullscreen ? 'fullscreen' : 'side') : 'fullscreen',
        isFullscreen: isDesktop ? prev.isFullscreen : true,
        primaryId: prev.secondaryId,
        secondaryId: null,
        swapped: false,
        enteredFullscreenDirectly: prev.isFullscreen ? prev.enteredFullscreenDirectly : false,
      };
    }
    if (hasPrimary && !hasSecondary) {
      return {
        mode: isDesktop ? (prev.isFullscreen ? 'fullscreen' : 'side') : 'fullscreen',
        isFullscreen: isDesktop ? prev.isFullscreen : true,
        primaryId: prev.primaryId,
        secondaryId: null,
        swapped: false,
        enteredFullscreenDirectly: prev.isFullscreen ? prev.enteredFullscreenDirectly : false,
      };
    }
    return prev;
  }

  return hasPrimary ? prev : INITIAL_POPOUT_STATE;
}

/**
 * Collapses side-by-side Dual Split cleanly when the viewport narrows below `1024px`:
 * - `768–1023px` (tablet) or `< 1024px` landscape: collapses Pane B back to Side Reader / single-pane.
 * - Mobile Portrait (`< 768px` & portrait, `isVerticalSplit = true`): preserves vertical Top/Bottom
 *   two-block Dual Split while still collapsing Wide-Desktop-only same-block Dual Split.
 */
export function reconcilePopOutViewport(
  prev: PopOutState,
  isDesktop: boolean,
  isWideDesktop = isDesktop,
  isVerticalSplit = false,
): PopOutState {
  if (prev.mode !== 'dual') return prev;
  if (!isWideDesktop && (isSameBlockDualSplit(prev) || !isVerticalSplit)) {
    return closeDualPaneB(prev, isDesktop);
  }
  return prev;
}
