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

export function selectDualSecondary(
  prev: PopOutState,
  blockId: string,
  isDesktop: boolean,
): PopOutState {
  if (!prev.primaryId || prev.primaryId === blockId) return prev;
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
