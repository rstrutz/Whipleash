import type { MinimalKeyEvent } from '../config/shortcuts';
import type { PopOutState } from '../components/song/UniversalPopOut';
import type { StagePedalMode } from './stagePrefs';

export type StagePedalDirection = 'prev' | 'next';
export type StageScrollSurface = 'main' | 'popout-primary' | 'popout-secondary';

export interface ClassifyPedalOptions {
  stageModeActive: boolean;
  isTyping: boolean;
  hasOpenLayer1: boolean;
  pedalMode: StagePedalMode;
}

export interface StagePedalAction {
  mode: StagePedalMode;
  direction: StagePedalDirection;
}

const PREV_KEYS = new Set(['PageUp', 'ArrowLeft', 'ArrowUp']);
const NEXT_KEYS = new Set(['PageDown', 'ArrowRight', 'ArrowDown']);

/**
 * Classifies hardware Bluetooth foot pedal keys across all 3 standard profiles
 * (PageUp/PageDown, ArrowLeft/ArrowRight, ArrowUp/ArrowDown) STRICTLY inside Stage Mode.
 *
 * Defers cleanly to:
 * - Outside Stage Mode (ArrowUp/ArrowDown remain native scroll)
 * - Modifier combinations (e.g. Shift+Left/Right stay global song traversal)
 * - Typing targets (text inputs, textareas, selects, contenteditable, <input type="range"> scrubbers)
 * - Open Layer 1 modals, bottom sheets, dropdowns, and popovers
 */
export function classifyStagePedalKey(
  e: MinimalKeyEvent,
  options: ClassifyPedalOptions,
): StagePedalAction | null {
  if (!options.stageModeActive) return null;
  if (options.hasOpenLayer1) return null;
  if (options.isTyping) return null;
  if (e.isComposing === true || e.keyCode === 229) return null;
  if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return null;
  if (e.repeat) return null;

  if (PREV_KEYS.has(e.key)) {
    return { mode: options.pedalMode, direction: 'prev' };
  }
  if (NEXT_KEYS.has(e.key)) {
    return { mode: options.pedalMode, direction: 'next' };
  }
  return null;
}

function findScrollableSurfaceInPane(paneEl: HTMLElement | null): HTMLElement | null {
  if (!paneEl) return null;
  const tagged = paneEl.querySelector<HTMLElement>('[data-stage-scroll-surface="true"]');
  if (tagged) return tagged;
  return paneEl;
}

/**
 * Deterministic Stage Mode scroll target resolver:
 * 1. Fullscreen Pop-Out (last-interacted pane if Dual Fullscreen, else Pane A)
 * 2. Last-Interacted Pane (Dual Split Pane A/B OR Desktop Side Reader vs Main)
 * 3. Main Stage Stack
 */
export function resolveStageScrollTarget(params: {
  popOut: PopOutState;
  isDesktop: boolean;
  lastInteractedSurface: StageScrollSurface;
  mainEl: HTMLElement | null;
  popOutRootEl: HTMLElement | null;
}): HTMLElement | null {
  const { popOut, isDesktop, lastInteractedSurface, mainEl, popOutRootEl } = params;
  const isPopOutOpen = popOut.mode !== 'closed' && Boolean(popOut.primaryId);
  const isDual = popOut.mode === 'dual' && Boolean(popOut.primaryId && popOut.secondaryId);
  const isFullscreenOverlay = isPopOutOpen && (popOut.isFullscreen || !isDesktop);

  const getPaneEl = (role: 'single' | 'paneA' | 'paneB'): HTMLElement | null => {
    if (!popOutRootEl) return null;
    return popOutRootEl.querySelector<HTMLElement>(`[data-testid="popout-pane-${role}"]`);
  };

  // Priority 1: Fullscreen Pop-Out
  if (isFullscreenOverlay) {
    if (isDual) {
      const targetRole = lastInteractedSurface === 'popout-secondary' ? 'paneB' : 'paneA';
      const resolved = findScrollableSurfaceInPane(getPaneEl(targetRole));
      if (resolved) return resolved;
    } else {
      const resolved = findScrollableSurfaceInPane(getPaneEl('single'));
      if (resolved) return resolved;
    }
  }

  // Priority 2: Desktop Dual Split (Main Stage Stack is hidden)
  if (isDual) {
    const targetRole = lastInteractedSurface === 'popout-secondary' ? 'paneB' : 'paneA';
    const resolved = findScrollableSurfaceInPane(getPaneEl(targetRole));
    if (resolved) return resolved;
  }

  // Priority 2b: Desktop Side Reader — follow last-interacted pane (Side Reader vs Main)
  if (isPopOutOpen && isDesktop && popOut.mode === 'side') {
    if (lastInteractedSurface === 'popout-primary') {
      const resolved = findScrollableSurfaceInPane(getPaneEl('single'));
      if (resolved) return resolved;
    }
  }

  // Priority 3: Main Stage Stack
  return mainEl;
}

export function computeStageScrollDelta(clientHeight: number, direction: StagePedalDirection): number {
  const step = Math.round(Math.max(0, clientHeight) * 0.82);
  return direction === 'next' ? step : -step;
}
