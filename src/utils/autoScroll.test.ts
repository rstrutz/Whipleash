// @vitest-environment jsdom
import { act, createElement, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  AUTO_SCROLL_FALLBACK_DURATION_SEC,
  AUTO_SCROLL_FALLBACK_MAX_PX_PER_SEC,
  AUTO_SCROLL_FALLBACK_MIN_PX_PER_SEC,
  AUTO_SCROLL_MAX_DT_MS,
  AUTO_SCROLL_SPEEDS_MAX_ENTRIES,
  AUTO_SCROLL_SPEEDS_STORAGE_KEY,
  clampAutoScrollMultiplier,
  computeAutoScrollBaseRate,
  formatAutoScrollDuration,
  formatAutoScrollMultiplier,
  getTextScaleAutoScrollFactor,
  isAutoScrollOverflowing,
  isPointerOnVerticalScrollbar,
  isUnexpectedManualScroll,
  pruneAutoScrollSpeeds,
  readAutoScrollSpeed,
  resolveAutoScrollDurationSeconds,
  shouldYieldAutoScrollOnKey,
  stepAutoScrollFrame,
  stepAutoScrollMultiplier,
  writeAutoScrollSpeed,
} from './autoScroll';
import { useAutoScroll, type AutoScrollController } from '../hooks/useAutoScroll';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('autoScroll pure engine (src/utils/autoScroll.ts)', () => {
  it('parses valid song durations and falls back on missing or malformed strings', () => {
    expect(resolveAutoScrollDurationSeconds('3:45')).toBe(225);
    expect(resolveAutoScrollDurationSeconds('0:45')).toBe(45);
    expect(resolveAutoScrollDurationSeconds('1:02:30')).toBe(3750);
    expect(resolveAutoScrollDurationSeconds('')).toBeNull();
    expect(resolveAutoScrollDurationSeconds(undefined)).toBeNull();
    expect(resolveAutoScrollDurationSeconds('~4 min')).toBeNull();
    expect(resolveAutoScrollDurationSeconds('0:00')).toBeNull();

    expect(formatAutoScrollDuration(225)).toBe('3:45');
    expect(formatAutoScrollDuration(45)).toBe('0:45');
    expect(formatAutoScrollDuration(3750)).toBe('1:02:30');
    expect(formatAutoScrollDuration(null)).toBeNull();

    const withDuration = computeAutoScrollBaseRate({
      scrollHeight: 1900,
      clientHeight: 1000,
      durationSeconds: 225,
    });
    expect(withDuration).toEqual({
      maxScroll: 900,
      basePxPerSec: 4,
      source: 'duration',
      durationSeconds: 225,
    });

    const fallback = computeAutoScrollBaseRate({
      scrollHeight: 1900,
      clientHeight: 1000,
      durationSeconds: null,
    });
    expect(fallback).toEqual({
      maxScroll: 900,
      basePxPerSec: 900 / AUTO_SCROLL_FALLBACK_DURATION_SEC,
      source: 'fallback',
      durationSeconds: null,
    });

    const unscrollable = computeAutoScrollBaseRate({
      scrollHeight: 600,
      clientHeight: 800,
      durationSeconds: 225,
    });
    expect(unscrollable.source).toBe('unscrollable');
    expect(unscrollable.basePxPerSec).toBe(0);
  });

  it('calibrates fallback speed dynamically across wide/zoomed-out desktop vs narrow/zoomed-in phone charts', () => {
    // Wide desktop fullscreen (short overflow, zoomed out 0.75x) slows smoothly to floor * scale
    const wideZoomedOut = computeAutoScrollBaseRate({
      scrollHeight: 1200,
      clientHeight: 820,
      durationSeconds: null,
      contentScale: 0.75,
    });
    expect(wideZoomedOut.basePxPerSec).toBeCloseTo(
      AUTO_SCROLL_FALLBACK_MIN_PX_PER_SEC * 0.75,
      5,
    );

    // Narrow wrapped phone chart (tall overflow, xl text scale) paces proportionally faster
    const narrowWrappedPhone = computeAutoScrollBaseRate({
      scrollHeight: 5000,
      clientHeight: 680,
      durationSeconds: null,
      contentScale: getTextScaleAutoScrollFactor('xl'),
    });
    expect(narrowWrappedPhone.basePxPerSec).toBeCloseTo(4320 / AUTO_SCROLL_FALLBACK_DURATION_SEC, 5);
    expect(narrowWrappedPhone.basePxPerSec).toBeGreaterThan(wideZoomedOut.basePxPerSec * 5);

    // High-zoom multi-page PDF scales ceiling by zoom factor
    const giantZoomedPdf = computeAutoScrollBaseRate({
      scrollHeight: 25000,
      clientHeight: 800,
      durationSeconds: null,
      contentScale: 1.75,
    });
    expect(giantZoomedPdf.basePxPerSec).toBeCloseTo(
      AUTO_SCROLL_FALLBACK_MAX_PX_PER_SEC * 1.75,
      5,
    );
  });

  it('persists per-song auto-scroll speeds in whipleash:autoScrollSpeeds with 50-entry LRU cap & pruning', () => {
    window.localStorage.clear();
    expect(readAutoScrollSpeed('song-unknown')).toBe(1.0);

    writeAutoScrollSpeed('song-a', 1.75);
    expect(readAutoScrollSpeed('song-a')).toBe(1.75);

    // Resetting to 1.0x clears the song entry cleanly
    writeAutoScrollSpeed('song-a', 1.0);
    expect(readAutoScrollSpeed('song-a')).toBe(1.0);

    // Enforce strict 50-entry LRU cap
    for (let i = 1; i <= 60; i += 1) {
      writeAutoScrollSpeed(`song-${i}`, 1.5);
    }
    const raw = JSON.parse(window.localStorage.getItem(AUTO_SCROLL_SPEEDS_STORAGE_KEY) ?? '{}');
    expect(Object.keys(raw)).toHaveLength(AUTO_SCROLL_SPEEDS_MAX_ENTRIES);
    expect(readAutoScrollSpeed('song-60')).toBe(1.5);
    expect(readAutoScrollSpeed('song-11')).toBe(1.5);
    expect(readAutoScrollSpeed('song-10')).toBe(1.0);

    // Pruning removes purged song IDs cleanly
    expect(pruneAutoScrollSpeeds(['song-60', 'song-59'])).toBe(2);
    expect(readAutoScrollSpeed('song-60')).toBe(1.0);
    window.localStorage.clear();
  });

  it('accumulates sub-pixel increments across slow 60fps frames without truncating to 0px', () => {
    // 240px maxScroll over 100s = 2.4 px/s -> 0.04 px per 16.6667ms frame (25 frames = 1px)
    let acc = 0;
    let scrollTop = 0;
    const dtMs = 1000 / 60;

    for (let i = 0; i < 24; i += 1) {
      const res = stepAutoScrollFrame(acc, {
        dtMs,
        scrollHeight: 1240,
        clientHeight: 1000,
        currentScrollTop: scrollTop,
        durationSeconds: 100,
        multiplier: 1.0,
      });
      expect(res.appliedPx).toBe(0);
      expect(res.reachedBottom).toBe(false);
      acc = res.nextAccumulatorPx;
      scrollTop = res.nextScrollTop;
    }

    // 25th frame crosses 1.0px and advances exactly 1px
    const frame25 = stepAutoScrollFrame(acc, {
      dtMs,
      scrollHeight: 1240,
      clientHeight: 1000,
      currentScrollTop: scrollTop,
      durationSeconds: 100,
      multiplier: 1.0,
    });
    expect(frame25.appliedPx).toBe(1);
    expect(frame25.nextScrollTop).toBe(1);
    expect(frame25.nextAccumulatorPx).toBeLessThan(0.05);
    expect(frame25.reachedBottom).toBe(false);

    // Over 600 frames (10 seconds), total scroll matches ~24px
    acc = 0;
    scrollTop = 0;
    for (let i = 0; i < 600; i += 1) {
      const res = stepAutoScrollFrame(acc, {
        dtMs,
        scrollHeight: 1240,
        clientHeight: 1000,
        currentScrollTop: scrollTop,
        durationSeconds: 100,
        multiplier: 1.0,
      });
      acc = res.nextAccumulatorPx;
      scrollTop = res.nextScrollTop;
    }
    expect(scrollTop).toBe(24);
  });

  it('scales across 0.25x to 4.0x non-linear ladder and formats fixed-width labels', () => {
    expect(clampAutoScrollMultiplier(0.1)).toBe(0.25);
    expect(clampAutoScrollMultiplier(6.5)).toBe(4.0);
    expect(clampAutoScrollMultiplier(Number.NaN)).toBe(1.0);
    expect(stepAutoScrollMultiplier(1.0, 1)).toBe(1.1);
    expect(stepAutoScrollMultiplier(1.0, -1)).toBe(0.9);
    expect(stepAutoScrollMultiplier(1.5, 1)).toBe(1.75);
    expect(stepAutoScrollMultiplier(2.5, 1)).toBe(3.0);
    expect(stepAutoScrollMultiplier(0.25, -1)).toBe(0.25);
    expect(stepAutoScrollMultiplier(4.0, 1)).toBe(4.0);
    expect(formatAutoScrollMultiplier(0.25)).toBe('0.25x');
    expect(formatAutoScrollMultiplier(0.5)).toBe('0.5x');
    expect(formatAutoScrollMultiplier(1.0)).toBe('1.0x');
    expect(formatAutoScrollMultiplier(1.75)).toBe('1.75x');
    expect(formatAutoScrollMultiplier(4.0)).toBe('4.0x');

    // Base rate 100 px/s -> at 0.25x = 25 px/s (2px per 100ms), at 4.0x = 400 px/s (40px per 100ms)
    const quarter = stepAutoScrollFrame(0, {
      dtMs: 100,
      scrollHeight: 2000,
      clientHeight: 1000,
      currentScrollTop: 0,
      durationSeconds: 10,
      multiplier: 0.25,
    });
    const quad = stepAutoScrollFrame(0, {
      dtMs: 100,
      scrollHeight: 2000,
      clientHeight: 1000,
      currentScrollTop: 0,
      durationSeconds: 10,
      multiplier: 4.0,
    });
    expect(quarter.appliedPx).toBe(2);
    expect(quad.appliedPx).toBe(40);
  });

  it('clamps large dt spikes (tab switch / wake from sleep) and stops at bottom', () => {
    // Base rate 100 px/s. A 5000ms spike must be clamped to AUTO_SCROLL_MAX_DT_MS (100ms) -> 10px max.
    const spiked = stepAutoScrollFrame(0, {
      dtMs: 5000,
      scrollHeight: 2000,
      clientHeight: 1000,
      currentScrollTop: 50,
      durationSeconds: 10,
      multiplier: 1.0,
    });
    expect(AUTO_SCROLL_MAX_DT_MS).toBe(100);
    expect(spiked.appliedPx).toBe(10);
    expect(spiked.nextScrollTop).toBe(60);
    expect(spiked.reachedBottom).toBe(false);

    // Reaching bottom caps exactly at maxScroll and resets accumulator
    const atEnd = stepAutoScrollFrame(0.8, {
      dtMs: 100,
      scrollHeight: 2000,
      clientHeight: 1000,
      currentScrollTop: 996,
      durationSeconds: 10,
      multiplier: 1.0,
    });
    expect(atEnd.nextScrollTop).toBe(1000);
    expect(atEnd.appliedPx).toBe(4);
    expect(atEnd.reachedBottom).toBe(true);
    expect(atEnd.nextAccumulatorPx).toBe(0);
  });

  it('classifies keyboard, foot-pedal, scrollbar, and manual scroll drift accurately', () => {
    const baseKey = { metaKey: false, ctrlKey: false, altKey: false };
    for (const key of ['PageUp', 'PageDown', 'ArrowUp', 'ArrowDown', 'Home', 'End']) {
      expect(
        shouldYieldAutoScrollOnKey({ ...baseKey, key }, { stageModeActive: false, isTyping: false }),
      ).toBe(true);
    }

    // Left/Right arrows yield in Stage Mode (Bluetooth pedal Profile 2), not in normal typing
    expect(
      shouldYieldAutoScrollOnKey(
        { ...baseKey, key: 'ArrowRight' },
        { stageModeActive: true, isTyping: false },
      ),
    ).toBe(true);
    expect(
      shouldYieldAutoScrollOnKey(
        { ...baseKey, key: 'ArrowRight' },
        { stageModeActive: false, isTyping: false },
      ),
    ).toBe(false);
    expect(
      shouldYieldAutoScrollOnKey(
        { ...baseKey, key: 'ArrowDown' },
        { stageModeActive: true, isTyping: true },
      ),
    ).toBe(false);
    expect(
      shouldYieldAutoScrollOnKey(
        { ...baseKey, ctrlKey: true, key: 'Home' },
        { stageModeActive: false, isTyping: false },
      ),
    ).toBe(false);

    // Scrollbar gutter hit test
    expect(
      isPointerOnVerticalScrollbar({
        clientX: 396,
        rectLeft: 0,
        clientWidth: 388,
        offsetWidth: 400,
      }),
    ).toBe(true);
    expect(
      isPointerOnVerticalScrollbar({
        clientX: 200,
        rectLeft: 0,
        clientWidth: 388,
        offsetWidth: 400,
      }),
    ).toBe(false);

    // Programmatic write tolerance vs manual jump
    expect(isUnexpectedManualScroll({ currentScrollTop: 101, expectedScrollTop: 100 })).toBe(false);
    expect(isUnexpectedManualScroll({ currentScrollTop: 140, expectedScrollTop: 100 })).toBe(true);

    // Overflow threshold (scrollHeight > clientHeight + 1)
    expect(isAutoScrollOverflowing(500, 500)).toBe(false);
    expect(isAutoScrollOverflowing(501, 500)).toBe(false);
    expect(isAutoScrollOverflowing(502, 500)).toBe(true);
    expect(isAutoScrollOverflowing(400, 500)).toBe(false);
    expect(isAutoScrollOverflowing(500, 0)).toBe(false);
    expect(isAutoScrollOverflowing(Number.NaN, 500)).toBe(false);
  });
});

describe('useAutoScroll hook (rAF loop, zero false yield, manual yield & cleanup)', () => {
  let container: HTMLDivElement | null = null;
  let root: Root | null = null;
  let rafQueue: Map<number, FrameRequestCallback>;
  let nextRafId = 1;

  function flushRaf(timestampMs: number) {
    const entries = Array.from(rafQueue.entries());
    rafQueue.clear();
    for (const [, cb] of entries) {
      cb(timestampMs);
    }
  }

  afterEach(() => {
    if (root) {
      act(() => {
        root?.unmount();
      });
      root = null;
    }
    if (container) {
      container.remove();
      container = null;
    }
    vi.restoreAllMocks();
  });

  function setupHarness(options?: {
    duration?: string | null;
    scrollHeight?: number;
    clientHeight?: number;
    stageModeActive?: boolean;
  }) {
    rafQueue = new Map();
    nextRafId = 1;

    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      const id = nextRafId++;
      rafQueue.set(id, cb);
      return id;
    });
    const cancelSpy = vi.spyOn(window, 'cancelAnimationFrame').mockImplementation((id) => {
      rafQueue.delete(id);
    });

    const scrollEl = document.createElement('div');
    Object.defineProperty(scrollEl, 'scrollHeight', {
      configurable: true,
      value: options?.scrollHeight ?? 1500,
    });
    Object.defineProperty(scrollEl, 'clientHeight', {
      configurable: true,
      value: options?.clientHeight ?? 500,
    });
    scrollEl.scrollTop = 0;

    let latestCtrl: AutoScrollController | null = null;
    let setHarnessResetKey: ((key: string) => void) | null = null;
    let setHarnessEnabled: ((next: boolean) => void) | null = null;

    function Harness() {
      const [mult, setMult] = useState(1.0);
      const [resetKey, setResetKey] = useState('song-1:item-a');
      const [enabled, setEnabled] = useState(true);
      setHarnessResetKey = setResetKey;
      setHarnessEnabled = setEnabled;

      latestCtrl = useAutoScroll({
        enabled,
        duration: options?.duration === undefined ? '0:10' : options.duration,
        getScrollElement: () => scrollEl,
        multiplier: mult,
        onMultiplierChange: setMult,
        stageModeActive: options?.stageModeActive ?? true,
        resetKey,
      });

      return createElement('div', null, latestCtrl.isRunning ? 'running' : 'paused');
    }

    container = document.createElement('div');
    const reactHost = document.createElement('div');
    container.appendChild(scrollEl);
    container.appendChild(reactHost);
    document.body.appendChild(container);
    root = createRoot(reactHost);

    act(() => {
      root?.render(createElement(Harness));
    });

    return {
      scrollEl,
      cancelSpy,
      getCtrl: () => latestCtrl!,
      setResetKey: (key: string) => setHarnessResetKey?.(key),
      setEnabled: (next: boolean) => setHarnessEnabled?.(next),
    };
  }

  it('advances smoothly without false-yielding on programmatic scroll events and stops at bottom', () => {
    const { scrollEl, getCtrl } = setupHarness({
      duration: '0:10', // 1000px / 10s = 100 px/s
      scrollHeight: 1500,
      clientHeight: 500,
    });

    act(() => {
      getCtrl().start();
    });
    expect(getCtrl().isRunning).toBe(true);

    // Frame 1 establishes baseline timestamp, Frame 2 advances 50ms -> 5px
    act(() => {
      flushRaf(1000);
      flushRaf(1050);
    });
    expect(scrollEl.scrollTop).toBe(5);
    expect(getCtrl().isRunning).toBe(true);

    // Programmatic scroll event dispatched by browser must NOT false-trigger yield
    act(() => {
      scrollEl.dispatchEvent(new Event('scroll'));
    });
    expect(getCtrl().isRunning).toBe(true);
    expect(getCtrl().yieldedByUser).toBe(false);

    // Advance all the way to bottom (1000px) -> stops and resets
    act(() => {
      let t = 1050;
      for (let i = 0; i < 120 && getCtrl().isRunning; i += 1) {
        t += 100;
        flushRaf(t);
      }
    });
    expect(scrollEl.scrollTop).toBe(1000);
    expect(getCtrl().isRunning).toBe(false);
    expect(rafQueue.size).toBe(0);

    // Pressing Play while already at bottom restarts from top
    act(() => {
      getCtrl().start();
    });
    expect(scrollEl.scrollTop).toBe(0);
    expect(getCtrl().isRunning).toBe(true);
  });

  it('immediately yields on wheel, touchmove, manual scrollbar drag, and navigation keys', () => {
    const { scrollEl, getCtrl } = setupHarness();

    // 1. Mouse wheel yields immediately
    act(() => {
      getCtrl().start();
      flushRaf(1000);
      flushRaf(1050);
    });
    expect(getCtrl().isRunning).toBe(true);
    act(() => {
      scrollEl.dispatchEvent(new Event('wheel'));
    });
    expect(getCtrl().isRunning).toBe(false);
    expect(getCtrl().yieldedByUser).toBe(true);

    // 2. Touch drag yields immediately
    act(() => {
      getCtrl().start();
    });
    act(() => {
      scrollEl.dispatchEvent(new Event('touchmove'));
    });
    expect(getCtrl().isRunning).toBe(false);
    expect(getCtrl().yieldedByUser).toBe(true);

    // 3. Manual scrollbar drag (scroll jump far from programmatic target) yields immediately
    act(() => {
      getCtrl().start();
      flushRaf(2000);
      flushRaf(2050);
    });
    act(() => {
      scrollEl.scrollTop = 320;
      scrollEl.dispatchEvent(new Event('scroll'));
    });
    expect(getCtrl().isRunning).toBe(false);
    expect(getCtrl().yieldedByUser).toBe(true);

    // 4. All 3 Bluetooth foot-pedal profiles yield immediately while Space and Escape never collide
    for (const pedalKey of ['PageUp', 'PageDown', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown']) {
      act(() => {
        getCtrl().start();
      });
      expect(getCtrl().isRunning).toBe(true);
      act(() => {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: pedalKey, bubbles: true }));
      });
      expect(getCtrl().isRunning).toBe(false);
      expect(getCtrl().yieldedByUser).toBe(true);
    }

    // Space (Audio/Score Play) and Escape (7-layer Esc stack) do not pause or intercept auto-scroll
    act(() => {
      getCtrl().start();
    });
    expect(getCtrl().isRunning).toBe(true);
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }));
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(getCtrl().isRunning).toBe(true);
    expect(getCtrl().yieldedByUser).toBe(false);
  });

  it('resets on [songId, itemId] duplicate-setlist-item switch, enabled=false exit, and unmount with zero leaked listeners or frames', () => {
    const addSpy = vi.spyOn(window, 'addEventListener');
    const removeSpy = vi.spyOn(window, 'removeEventListener');
    const { getCtrl, setResetKey, setEnabled, cancelSpy } = setupHarness();

    // 1. Stepping between two occurrences of the SAME song in a setlist (&item=item-a -> &item=item-b)
    act(() => {
      getCtrl().start();
    });
    expect(getCtrl().isRunning).toBe(true);
    expect(rafQueue.size).toBe(1);

    act(() => {
      setResetKey('song-1:item-b');
    });
    expect(getCtrl().isRunning).toBe(false);
    expect(getCtrl().yieldedByUser).toBe(false);
    expect(rafQueue.size).toBe(0);
    expect(cancelSpy).toHaveBeenCalled();

    // 2. Navigating to a different songId resets running state and cancels rAF
    act(() => {
      getCtrl().start();
    });
    expect(getCtrl().isRunning).toBe(true);
    act(() => {
      setResetKey('song-2:item-c');
    });
    expect(getCtrl().isRunning).toBe(false);
    expect(rafQueue.size).toBe(0);

    // 3. Exiting Stage Mode (enabled -> false) stops rAF and clears stale yieldedByUser state
    act(() => {
      getCtrl().start();
    });
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'PageDown', bubbles: true }));
    });
    expect(getCtrl().yieldedByUser).toBe(true);
    act(() => {
      setEnabled(false);
    });
    expect(getCtrl().isRunning).toBe(false);
    expect(getCtrl().yieldedByUser).toBe(false);
    expect(rafQueue.size).toBe(0);

    // Re-enable, start, then disable while running -> cancels rAF with zero leaked keydown listeners
    act(() => {
      setEnabled(true);
    });
    act(() => {
      getCtrl().start();
    });
    expect(rafQueue.size).toBe(1);
    act(() => {
      setEnabled(false);
    });
    expect(getCtrl().isRunning).toBe(false);
    expect(rafQueue.size).toBe(0);

    // 4. Unmount cancels any active rAF and removes every registered window keydown listener
    act(() => {
      setEnabled(true);
    });
    act(() => {
      getCtrl().start();
    });
    expect(rafQueue.size).toBe(1);
    act(() => {
      root?.unmount();
      root = null;
    });
    expect(rafQueue.size).toBe(0);

    const addedKeydowns = addSpy.mock.calls.filter(([evt]) => evt === 'keydown').length;
    const removedKeydowns = removeSpy.mock.calls.filter(([evt]) => evt === 'keydown').length;
    expect(addedKeydowns).toBeGreaterThan(0);
    expect(removedKeydowns).toBe(addedKeydowns);
  });

  it('disables scroll on non-scrollable panes and stops active rAF loop when resize removes overflow', () => {
    const originalResizeObserver = globalThis.ResizeObserver;
    let resizeCallback: ResizeObserverCallback | null = null;
    const observed = new Set<Element>();

    class MockResizeObserver implements ResizeObserver {
      constructor(cb: ResizeObserverCallback) {
        resizeCallback = cb;
      }
      observe(target: Element) {
        observed.add(target);
      }
      unobserve(target: Element) {
        observed.delete(target);
      }
      disconnect() {
        observed.clear();
      }
    }

    globalThis.ResizeObserver = MockResizeObserver;
    try {
      // 1. Short pane that fits inside viewport -> canScroll=false, start() is a no-op
      const shortHarness = setupHarness({ scrollHeight: 500, clientHeight: 500 });
      expect(shortHarness.getCtrl().canScroll).toBe(false);
      act(() => {
        shortHarness.getCtrl().start();
      });
      expect(shortHarness.getCtrl().isRunning).toBe(false);
      expect(rafQueue.size).toBe(0);

      // Growing content makes pane scrollable reactively
      Object.defineProperty(shortHarness.scrollEl, 'scrollHeight', {
        configurable: true,
        value: 1200,
      });
      act(() => {
        resizeCallback?.([], {} as ResizeObserver);
      });
      expect(shortHarness.getCtrl().canScroll).toBe(true);

      // Start scrolling while overflowing
      act(() => {
        shortHarness.getCtrl().start();
        flushRaf(1000);
        flushRaf(1050);
      });
      expect(shortHarness.getCtrl().isRunning).toBe(true);
      expect(rafQueue.size).toBe(1);

      // Resize removes overflow -> canScroll flips false and cancels rAF loop
      Object.defineProperty(shortHarness.scrollEl, 'scrollHeight', {
        configurable: true,
        value: 500,
      });
      act(() => {
        resizeCallback?.([], {} as ResizeObserver);
      });
      expect(shortHarness.getCtrl().canScroll).toBe(false);
      expect(shortHarness.getCtrl().isRunning).toBe(false);
      expect(rafQueue.size).toBe(0);
    } finally {
      globalThis.ResizeObserver = originalResizeObserver;
    }
  });
});
