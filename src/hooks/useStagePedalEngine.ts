import { useEffect, useRef, type RefObject } from 'react';
import { isTypingTarget } from '../config/shortcuts';
import { useOverlay } from '../context/OverlayContext';
import type { PopOutState } from '../components/song/UniversalPopOut';
import type { StagePedalMode } from '../utils/stagePrefs';
import {
  classifyStagePedalKey,
  computeStageScrollDelta,
  resolveStageScrollTarget,
  type StageScrollSurface,
} from '../utils/stagePedal';

interface UseStagePedalEngineOptions {
  stageModeActive: boolean;
  pedalMode: StagePedalMode;
  popOut: PopOutState;
  isDesktop: boolean;
  lastInteractedSurfaceRef: RefObject<StageScrollSurface>;
  mainScrollRef: RefObject<HTMLDivElement | null>;
  popOutRootRef: RefObject<HTMLDivElement | null>;
  onPrevSong: () => void;
  onNextSong: () => void;
  onPedalAction?: () => void;
}

function isSeparatorTarget(target: EventTarget | null): boolean {
  if (!target || typeof Element === 'undefined' || !(target instanceof Element)) return false;
  return target.getAttribute('role') === 'separator';
}

/**
 * 3-Profile Bluetooth Pedal Engine active only inside Stage Mode.
 * Never handles Escape (Guardrail #14) and attaches zero listeners outside Stage Mode.
 */
export function useStagePedalEngine({
  stageModeActive,
  pedalMode,
  popOut,
  isDesktop,
  lastInteractedSurfaceRef,
  mainScrollRef,
  popOutRootRef,
  onPrevSong,
  onNextSong,
  onPedalAction,
}: UseStagePedalEngineOptions): void {
  const { hasOpenLayer1 } = useOverlay();

  const stateRef = useRef({
    stageModeActive,
    pedalMode,
    popOut,
    isDesktop,
    hasOpenLayer1,
    onPrevSong,
    onNextSong,
    onPedalAction,
  });
  stateRef.current = {
    stageModeActive,
    pedalMode,
    popOut,
    isDesktop,
    hasOpenLayer1,
    onPrevSong,
    onNextSong,
    onPedalAction,
  };

  useEffect(() => {
    if (!stageModeActive) return;

    const onKeyDown = (e: KeyboardEvent) => {
      const cur = stateRef.current;
      const isTyping =
        isTypingTarget(document.activeElement) ||
        isTypingTarget(e.target) ||
        isSeparatorTarget(document.activeElement) ||
        isSeparatorTarget(e.target);

      const action = classifyStagePedalKey(e, {
        stageModeActive: cur.stageModeActive,
        isTyping,
        hasOpenLayer1: cur.hasOpenLayer1,
        pedalMode: cur.pedalMode,
      });

      if (!action) return;

      e.preventDefault();
      e.stopPropagation();
      cur.onPedalAction?.();

      if (action.mode === 'song') {
        if (action.direction === 'prev') {
          cur.onPrevSong();
        } else {
          cur.onNextSong();
        }
        return;
      }

      const targetEl = resolveStageScrollTarget({
        popOut: cur.popOut,
        isDesktop: cur.isDesktop,
        lastInteractedSurface: lastInteractedSurfaceRef.current,
        mainEl: mainScrollRef.current,
        popOutRootEl: popOutRootRef.current,
      });

      if (!targetEl) return;
      const delta = computeStageScrollDelta(targetEl.clientHeight, action.direction);
      if (delta === 0) return;

      if (typeof targetEl.scrollBy === 'function') {
        targetEl.scrollBy({ top: delta, behavior: 'smooth' });
      } else {
        targetEl.scrollTop += delta;
      }
    };

    window.addEventListener('keydown', onKeyDown, { capture: true });
    return () => {
      window.removeEventListener('keydown', onKeyDown, { capture: true });
    };
  }, [stageModeActive, lastInteractedSurfaceRef, mainScrollRef, popOutRootRef]);
}
