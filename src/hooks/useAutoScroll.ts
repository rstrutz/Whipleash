import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { isTypingTarget } from '../config/shortcuts';
import {
  AUTO_SCROLL_BOTTOM_EPSILON_PX,
  AUTO_SCROLL_DEFAULT_MULTIPLIER,
  clampAutoScrollMultiplier,
  formatAutoScrollDuration,
  isAutoScrollOverflowing,
  isPointerOnVerticalScrollbar,
  isUnexpectedManualScroll,
  resolveAutoScrollDurationSeconds,
  shouldYieldAutoScrollOnKey,
  stepAutoScrollFrame,
  stepAutoScrollMultiplier,
} from '../utils/autoScroll';

export interface UseAutoScrollOptions {
  /** Whether auto-scroll may run in the current view state. */
  enabled: boolean;
  /** Raw song `metadata.duration` string (e.g. `"3:45"`). */
  duration?: string | null;
  /** Resolves the active scroll container element (handles lazy PDF/Score surfaces). */
  getScrollElement: () => HTMLElement | null;
  /** Optional ancestor container observed to detect late-mounted scroll surfaces (PDF/Score). */
  getObserveRoot?: () => HTMLElement | null;
  /** Current speed multiplier (`0.25`–`4.0`). */
  multiplier: number;
  /** Called whenever the user changes speed multiplier. */
  onMultiplierChange: (next: number) => void;
  /** Active surface zoom or text-size scale factor (default `1.0`). */
  contentScale?: number;
  /** True when Stage Mode is active (adds Left/Right foot pedal keys to yield set). */
  stageModeActive?: boolean;
  /** Any identity change here immediately stops and resets auto-scroll (e.g. songId/blockId). */
  resetKey?: string;
}

export interface AutoScrollController {
  isRunning: boolean;
  canScroll: boolean;
  multiplier: number;
  durationSeconds: number | null;
  formattedDuration: string | null;
  paceSource: 'duration' | 'fallback';
  yieldedByUser: boolean;
  start: () => void;
  pause: () => void;
  toggle: () => void;
  yieldToManualInput: () => void;
  decreaseMultiplier: () => void;
  increaseMultiplier: () => void;
  resetMultiplier: () => void;
  setMultiplier: (next: number) => void;
}

const INTERACTIVE_TOUCH_SELECTOR =
  'button, a, input, select, textarea, [role="button"], [role="slider"]';

function isInteractiveTouchTarget(target: EventTarget | null): boolean {
  if (!target || typeof Element === 'undefined' || !(target instanceof Element)) {
    return false;
  }
  return Boolean(target.closest(INTERACTIVE_TOUCH_SELECTOR));
}

/**
 * requestAnimationFrame auto-scroll hook with fractional pixel accumulation,
 * dt clamping, and manual-input yield. Never listens for Escape (Guardrail #14)
 * and attaches zero listeners while paused.
 */
export function useAutoScroll({
  enabled,
  duration,
  getScrollElement,
  getObserveRoot,
  multiplier,
  onMultiplierChange,
  contentScale = 1.0,
  stageModeActive = false,
  resetKey = '',
}: UseAutoScrollOptions): AutoScrollController {
  const [isRunning, setIsRunning] = useState(false);
  const [canScroll, setCanScroll] = useState(false);
  const [yieldedByUser, setYieldedByUser] = useState(false);

  const safeMultiplier = useMemo(() => clampAutoScrollMultiplier(multiplier), [multiplier]);
  const durationSeconds = useMemo(
    () => resolveAutoScrollDurationSeconds(duration),
    [duration],
  );
  const formattedDuration = useMemo(
    () => formatAutoScrollDuration(durationSeconds),
    [durationSeconds],
  );
  const paceSource: 'duration' | 'fallback' = durationSeconds !== null ? 'duration' : 'fallback';

  const getScrollElementRef = useRef(getScrollElement);
  getScrollElementRef.current = getScrollElement;
  const getObserveRootRef = useRef(getObserveRoot);
  getObserveRootRef.current = getObserveRoot;
  const multiplierRef = useRef(safeMultiplier);
  multiplierRef.current = safeMultiplier;
  const contentScaleRef = useRef(contentScale);
  contentScaleRef.current = contentScale;
  const durationSecondsRef = useRef(durationSeconds);
  durationSecondsRef.current = durationSeconds;
  const stageModeActiveRef = useRef(stageModeActive);
  stageModeActiveRef.current = stageModeActive;
  const isRunningRef = useRef(isRunning);
  isRunningRef.current = isRunning;

  const accumulatorRef = useRef(0);
  const lastFrameMsRef = useRef<number | null>(null);
  const expectedScrollTopRef = useRef<number | null>(null);
  const lastGeometryRef = useRef<{ scrollHeight: number; clientHeight: number } | null>(null);

  const stopLoopState = useCallback((markYielded: boolean) => {
    accumulatorRef.current = 0;
    lastFrameMsRef.current = null;
    expectedScrollTopRef.current = null;
    lastGeometryRef.current = null;
    setIsRunning(false);
    setYieldedByUser(markYielded);
  }, []);

  // Stop and reset on song/item/block switch or when surface is disabled
  useEffect(() => {
    stopLoopState(false);
  }, [resetKey, stopLoopState]);

  useEffect(() => {
    if (!enabled) {
      stopLoopState(false);
    }
  }, [enabled, stopLoopState]);

  // Reactively track pane scrollability (scrollHeight > clientHeight + 1) across resize, font & content changes
  useEffect(() => {
    if (!enabled) {
      setCanScroll(false);
      return;
    }

    let resizeObserver: ResizeObserver | null = null;
    let mutationObserver: MutationObserver | null = null;
    let observedScrollEl: HTMLElement | null = null;
    let observedChildren = new Set<Element>();

    const syncResizeTargets = (el: HTMLElement | null) => {
      if (!resizeObserver) return;
      if (observedScrollEl !== el) {
        resizeObserver.disconnect();
        observedChildren = new Set<Element>();
        observedScrollEl = el;
        if (el) {
          resizeObserver.observe(el);
        }
      }
      if (!el) return;

      const nextChildren = new Set<Element>(Array.from(el.children));
      for (const prevChild of observedChildren) {
        if (!nextChildren.has(prevChild)) {
          resizeObserver.unobserve(prevChild);
        }
      }
      for (const child of nextChildren) {
        if (!observedChildren.has(child)) {
          resizeObserver.observe(child);
        }
      }
      observedChildren = nextChildren;
    };

    const measure = () => {
      const el = getScrollElementRef.current();
      syncResizeTargets(el);

      const nextCanScroll = Boolean(
        el && isAutoScrollOverflowing(el.scrollHeight, el.clientHeight),
      );
      setCanScroll((prev) => (prev === nextCanScroll ? prev : nextCanScroll));

      // Stop active rAF loop if layout change eliminates overflow
      if (!nextCanScroll && isRunningRef.current) {
        stopLoopState(false);
      }
    };

    if (typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(() => {
        measure();
      });
    }

    measure();

    const mutationTarget = getObserveRootRef.current?.() ?? getScrollElementRef.current();
    if (typeof MutationObserver !== 'undefined' && mutationTarget) {
      mutationObserver = new MutationObserver(() => {
        measure();
      });
      mutationObserver.observe(mutationTarget, {
        childList: true,
        subtree: true,
        characterData: true,
      });
    }

    window.addEventListener('resize', measure, { passive: true });

    return () => {
      window.removeEventListener('resize', measure);
      resizeObserver?.disconnect();
      mutationObserver?.disconnect();
    };
  }, [enabled, resetKey, stopLoopState]);

  const pause = useCallback(() => {
    stopLoopState(false);
  }, [stopLoopState]);

  const yieldToManualInput = useCallback(() => {
    if (!isRunningRef.current) return;
    stopLoopState(true);
  }, [stopLoopState]);

  const start = useCallback(() => {
    if (!enabled) return;
    const el = getScrollElementRef.current();
    if (!el) return;

    if (!isAutoScrollOverflowing(el.scrollHeight, el.clientHeight)) {
      setCanScroll(false);
      stopLoopState(false);
      return;
    }

    const maxScroll = Math.max(0, el.scrollHeight - el.clientHeight);
    if (maxScroll <= AUTO_SCROLL_BOTTOM_EPSILON_PX) {
      setCanScroll(false);
      stopLoopState(false);
      return;
    }

    // If user explicitly taps Play while already at the bottom, start a fresh pass from the top
    if (el.scrollTop >= maxScroll - AUTO_SCROLL_BOTTOM_EPSILON_PX) {
      el.scrollTop = 0;
    }

    accumulatorRef.current = 0;
    lastFrameMsRef.current = null;
    expectedScrollTopRef.current = el.scrollTop;
    lastGeometryRef.current = {
      scrollHeight: el.scrollHeight,
      clientHeight: el.clientHeight,
    };
    setYieldedByUser(false);
    setIsRunning(true);
  }, [enabled, stopLoopState]);

  const toggle = useCallback(() => {
    if (isRunningRef.current) {
      pause();
    } else {
      start();
    }
  }, [pause, start]);

  const setMultiplier = useCallback(
    (next: number) => {
      onMultiplierChange(clampAutoScrollMultiplier(next));
    },
    [onMultiplierChange],
  );

  const decreaseMultiplier = useCallback(() => {
    onMultiplierChange(stepAutoScrollMultiplier(multiplierRef.current, -1));
  }, [onMultiplierChange]);

  const increaseMultiplier = useCallback(() => {
    onMultiplierChange(stepAutoScrollMultiplier(multiplierRef.current, 1));
  }, [onMultiplierChange]);

  const resetMultiplier = useCallback(() => {
    onMultiplierChange(AUTO_SCROLL_DEFAULT_MULTIPLIER);
  }, [onMultiplierChange]);

  // Core rAF loop & manual-input yield listeners (attached ONLY while running & enabled)
  useEffect(() => {
    if (!enabled || !isRunning) return;

    const el = getScrollElementRef.current();
    if (!el) {
      stopLoopState(false);
      return;
    }

    let active = true;
    let rafId: number | null = null;

    expectedScrollTopRef.current = el.scrollTop;
    lastGeometryRef.current = {
      scrollHeight: el.scrollHeight,
      clientHeight: el.clientHeight,
    };
    lastFrameMsRef.current = null;

    const cancelFrame = () => {
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
        rafId = null;
      }
    };

    const triggerManualYield = () => {
      if (!active) return;
      active = false;
      cancelFrame();
      stopLoopState(true);
    };

    const onWheel = () => {
      triggerManualYield();
    };

    const onTouchMove = () => {
      triggerManualYield();
    };

    const onTouchStart = (e: TouchEvent) => {
      if (isInteractiveTouchTarget(e.target)) return;
      triggerManualYield();
    };

    const onPointerDown = (e: PointerEvent) => {
      if (e.target !== el) return;
      const rect = el.getBoundingClientRect();
      if (
        isPointerOnVerticalScrollbar({
          clientX: e.clientX,
          rectLeft: rect.left,
          clientWidth: el.clientWidth,
          offsetWidth: el.offsetWidth,
        })
      ) {
        triggerManualYield();
      }
    };

    const onScroll = () => {
      if (!active) return;
      const prevGeom = lastGeometryRef.current;
      const curScrollHeight = el.scrollHeight;
      const curClientHeight = el.clientHeight;

      // Tolerate layout reflow / Side <-> Dual <-> Fullscreen pane resize without false-yielding
      if (
        prevGeom &&
        (Math.abs(curScrollHeight - prevGeom.scrollHeight) > 2 ||
          Math.abs(curClientHeight - prevGeom.clientHeight) > 2)
      ) {
        lastGeometryRef.current = {
          scrollHeight: curScrollHeight,
          clientHeight: curClientHeight,
        };
        expectedScrollTopRef.current = el.scrollTop;
        return;
      }

      if (
        isUnexpectedManualScroll({
          currentScrollTop: el.scrollTop,
          expectedScrollTop: expectedScrollTopRef.current,
        })
      ) {
        triggerManualYield();
      }
    };

    const onKeyDown = (e: KeyboardEvent) => {
      const isTyping =
        isTypingTarget(document.activeElement) || isTypingTarget(e.target);
      if (
        shouldYieldAutoScrollOnKey(e, {
          stageModeActive: stageModeActiveRef.current,
          isTyping,
        })
      ) {
        triggerManualYield();
      }
    };

    el.addEventListener('wheel', onWheel, { passive: true });
    el.addEventListener('touchmove', onTouchMove, { passive: true });
    el.addEventListener('touchstart', onTouchStart, { passive: true });
    el.addEventListener('pointerdown', onPointerDown, { passive: true });
    el.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('keydown', onKeyDown, { capture: true });

    const tick = (nowMs: number) => {
      if (!active) return;

      const currentEl = getScrollElementRef.current();
      if (!currentEl || !currentEl.isConnected) {
        active = false;
        stopLoopState(false);
        return;
      }

      const prevMs = lastFrameMsRef.current;
      lastFrameMsRef.current = nowMs;
      const dtMs = prevMs === null ? 0 : nowMs - prevMs;

      lastGeometryRef.current = {
        scrollHeight: currentEl.scrollHeight,
        clientHeight: currentEl.clientHeight,
      };

      const step = stepAutoScrollFrame(accumulatorRef.current, {
        dtMs,
        scrollHeight: currentEl.scrollHeight,
        clientHeight: currentEl.clientHeight,
        currentScrollTop: currentEl.scrollTop,
        durationSeconds: durationSecondsRef.current,
        multiplier: multiplierRef.current,
        contentScale: contentScaleRef.current,
      });

      accumulatorRef.current = step.nextAccumulatorPx;

      if (step.appliedPx > 0) {
        currentEl.scrollTop = step.nextScrollTop;
        // Read back post-assignment scrollTop so browser rounding never triggers false manual yield
        expectedScrollTopRef.current = currentEl.scrollTop;
      } else {
        expectedScrollTopRef.current = currentEl.scrollTop;
      }

      const liveMaxScroll = Math.max(0, currentEl.scrollHeight - currentEl.clientHeight);
      if (
        step.reachedBottom ||
        currentEl.scrollTop >= liveMaxScroll - AUTO_SCROLL_BOTTOM_EPSILON_PX
      ) {
        active = false;
        stopLoopState(false);
        return;
      }

      rafId = window.requestAnimationFrame(tick);
    };

    rafId = window.requestAnimationFrame(tick);

    return () => {
      active = false;
      cancelFrame();
      el.removeEventListener('wheel', onWheel);
      el.removeEventListener('touchmove', onTouchMove);
      el.removeEventListener('touchstart', onTouchStart);
      el.removeEventListener('pointerdown', onPointerDown);
      el.removeEventListener('scroll', onScroll);
      window.removeEventListener('keydown', onKeyDown, { capture: true });
      accumulatorRef.current = 0;
      lastFrameMsRef.current = null;
      expectedScrollTopRef.current = null;
      lastGeometryRef.current = null;
    };
  }, [enabled, isRunning, stopLoopState]);

  return useMemo(
    () => ({
      isRunning,
      canScroll,
      multiplier: safeMultiplier,
      durationSeconds,
      formattedDuration,
      paceSource,
      yieldedByUser,
      start,
      pause,
      toggle,
      yieldToManualInput,
      decreaseMultiplier,
      increaseMultiplier,
      resetMultiplier,
      setMultiplier,
    }),
    [
      isRunning,
      canScroll,
      safeMultiplier,
      durationSeconds,
      formattedDuration,
      paceSource,
      yieldedByUser,
      start,
      pause,
      toggle,
      yieldToManualInput,
      decreaseMultiplier,
      increaseMultiplier,
      resetMultiplier,
      setMultiplier,
    ],
  );
}
