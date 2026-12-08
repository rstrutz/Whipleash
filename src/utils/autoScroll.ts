import type { MinimalKeyEvent } from '../config/shortcuts';
import { parseDurationSeconds } from './setlistIntelligence';

export const AUTO_SCROLL_MIN_MULTIPLIER = 0.5;
export const AUTO_SCROLL_MAX_MULTIPLIER = 2.0;
export const AUTO_SCROLL_DEFAULT_MULTIPLIER = 1.0;
export const AUTO_SCROLL_MULTIPLIER_STEP = 0.1;

/**
 * Calm default reading speed (~1.5 lyric lines/sec) used when a song has
 * no duration or an unparseable duration string.
 */
export const AUTO_SCROLL_FALLBACK_PX_PER_SEC = 24;

/**
 * Caps frame delta spikes (tab switch, wake from sleep) so scroll position
 * never teleports across bars.
 */
export const AUTO_SCROLL_MAX_DT_MS = 100;

/**
 * Sub-pixel threshold for considering a scroll container at the bottom or unscrollable.
 */
export const AUTO_SCROLL_BOTTOM_EPSILON_PX = 0.5;

/**
 * Minimum vertical overflow (`scrollHeight - clientHeight`) required before
 * a pane is considered scrollable for auto-scroll UI gating.
 */
export const AUTO_SCROLL_OVERFLOW_THRESHOLD_PX = 1;

/**
 * Returns true when a scroll container has meaningful vertical overflow
 * (`scrollHeight > clientHeight + 1`).
 */
export function isAutoScrollOverflowing(
  scrollHeight: number,
  clientHeight: number,
): boolean {
  if (!Number.isFinite(scrollHeight) || !Number.isFinite(clientHeight)) return false;
  if (clientHeight <= 0) return false;
  return scrollHeight > clientHeight + AUTO_SCROLL_OVERFLOW_THRESHOLD_PX;
}

/**
 * Drift tolerance between our last programmatic `scrollTop` write and a subsequent
 * `scroll` event before classifying the change as manual scrollbar/external input.
 */
export const AUTO_SCROLL_DRIFT_TOLERANCE_PX = 2.5;

export type AutoScrollRateSource = 'duration' | 'fallback' | 'unscrollable';

export interface AutoScrollRateEstimate {
  maxScroll: number;
  basePxPerSec: number;
  source: AutoScrollRateSource;
  durationSeconds: number | null;
}

export interface AutoScrollStepInput {
  dtMs: number;
  scrollHeight: number;
  clientHeight: number;
  currentScrollTop: number;
  durationSeconds: number | null;
  multiplier: number;
}

export interface AutoScrollStepResult {
  nextScrollTop: number;
  appliedPx: number;
  nextAccumulatorPx: number;
  reachedBottom: boolean;
  effectivePxPerSec: number;
  source: AutoScrollRateSource;
}

const AUTO_SCROLL_MANUAL_KEYS = new Set([
  'PageUp',
  'PageDown',
  'ArrowUp',
  'ArrowDown',
  'Home',
  'End',
]);

const AUTO_SCROLL_STAGE_PEDAL_KEYS = new Set([
  'PageUp',
  'PageDown',
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
  'Home',
  'End',
]);

function roundOneDecimal(value: number): number {
  const rounded = Math.round(value * 10) / 10;
  return Object.is(rounded, -0) ? 0 : rounded;
}

export function clampAutoScrollMultiplier(
  value: number,
  fallback = AUTO_SCROLL_DEFAULT_MULTIPLIER,
): number {
  if (!Number.isFinite(value)) return fallback;
  const clamped = Math.min(
    AUTO_SCROLL_MAX_MULTIPLIER,
    Math.max(AUTO_SCROLL_MIN_MULTIPLIER, value),
  );
  return roundOneDecimal(clamped);
}

export function stepAutoScrollMultiplier(current: number, direction: -1 | 1): number {
  const base = clampAutoScrollMultiplier(current);
  return clampAutoScrollMultiplier(base + direction * AUTO_SCROLL_MULTIPLIER_STEP);
}

export function formatAutoScrollMultiplier(multiplier: number): string {
  const safe = clampAutoScrollMultiplier(multiplier);
  return `${safe.toFixed(1)}x`;
}

/**
 * Parses song metadata duration (`m:ss` or `h:mm:ss`) via the shared defensive parser.
 */
export function resolveAutoScrollDurationSeconds(rawDuration?: string | null): number | null {
  return parseDurationSeconds(rawDuration);
}

/**
 * Formats parsed duration seconds into compact `m:ss` or `h:mm:ss` display text
 * for the quiet pace readout.
 */
export function formatAutoScrollDuration(durationSeconds: number | null): string | null {
  if (durationSeconds === null || !Number.isFinite(durationSeconds) || durationSeconds <= 0) {
    return null;
  }
  const total = Math.round(durationSeconds);
  const hours = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  const ss = String(secs).padStart(2, '0');
  if (hours > 0) {
    return `${hours}:${String(mins).padStart(2, '0')}:${ss}`;
  }
  return `${mins}:${ss}`;
}

/**
 * Computes base scroll speed (`px/sec`) at 1.0x dynamically from current container metrics
 * and song duration, falling back cleanly when duration is missing or unparseable.
 */
export function computeAutoScrollBaseRate(params: {
  scrollHeight: number;
  clientHeight: number;
  durationSeconds: number | null;
}): AutoScrollRateEstimate {
  const { scrollHeight, clientHeight, durationSeconds } = params;
  const safeScrollHeight = Number.isFinite(scrollHeight) ? scrollHeight : 0;
  const safeClientHeight = Number.isFinite(clientHeight) ? clientHeight : 0;
  const maxScroll = Math.max(0, safeScrollHeight - safeClientHeight);

  if (maxScroll <= AUTO_SCROLL_BOTTOM_EPSILON_PX) {
    return {
      maxScroll: 0,
      basePxPerSec: 0,
      source: 'unscrollable',
      durationSeconds,
    };
  }

  if (durationSeconds !== null && Number.isFinite(durationSeconds) && durationSeconds > 0) {
    return {
      maxScroll,
      basePxPerSec: maxScroll / durationSeconds,
      source: 'duration',
      durationSeconds,
    };
  }

  return {
    maxScroll,
    basePxPerSec: AUTO_SCROLL_FALLBACK_PX_PER_SEC,
    source: 'fallback',
    durationSeconds: null,
  };
}

/**
 * Advances one rAF tick using a fractional pixel accumulator so slow songs and
 * long charts never truncate sub-pixel increments to 0px.
 */
export function stepAutoScrollFrame(
  accumulatorPx: number,
  input: AutoScrollStepInput,
): AutoScrollStepResult {
  const {
    dtMs,
    scrollHeight,
    clientHeight,
    currentScrollTop,
    durationSeconds,
    multiplier,
  } = input;

  const rate = computeAutoScrollBaseRate({ scrollHeight, clientHeight, durationSeconds });
  const safeCurrent = Number.isFinite(currentScrollTop) ? Math.max(0, currentScrollTop) : 0;

  if (rate.source === 'unscrollable' || safeCurrent >= rate.maxScroll - AUTO_SCROLL_BOTTOM_EPSILON_PX) {
    return {
      nextScrollTop: Math.min(safeCurrent, rate.maxScroll),
      appliedPx: 0,
      nextAccumulatorPx: 0,
      reachedBottom: true,
      effectivePxPerSec: 0,
      source: rate.source,
    };
  }

  const clampedDtMs = Number.isFinite(dtMs)
    ? Math.min(Math.max(0, dtMs), AUTO_SCROLL_MAX_DT_MS)
    : 0;
  const safeMultiplier = clampAutoScrollMultiplier(multiplier);
  const effectivePxPerSec = rate.basePxPerSec * safeMultiplier;
  const deltaPx = effectivePxPerSec * (clampedDtMs / 1000);
  const safeAcc = Number.isFinite(accumulatorPx) && accumulatorPx > 0 ? accumulatorPx : 0;
  const totalPending = safeAcc + deltaPx;
  const wholePx = Math.floor(totalPending);

  if (wholePx < 1) {
    return {
      nextScrollTop: safeCurrent,
      appliedPx: 0,
      nextAccumulatorPx: totalPending,
      reachedBottom: false,
      effectivePxPerSec,
      source: rate.source,
    };
  }

  const targetScrollTop = Math.min(rate.maxScroll, safeCurrent + wholePx);
  const appliedPx = Math.max(0, targetScrollTop - safeCurrent);
  const reachedBottom = targetScrollTop >= rate.maxScroll - AUTO_SCROLL_BOTTOM_EPSILON_PX;
  const nextAccumulatorPx = reachedBottom ? 0 : totalPending - wholePx;

  return {
    nextScrollTop: targetScrollTop,
    appliedPx,
    nextAccumulatorPx,
    reachedBottom,
    effectivePxPerSec,
    source: rate.source,
  };
}

/**
 * Classifies keyboard navigation & Stage Mode foot-pedal keys that must immediately
 * yield/pause auto-scroll. Never inspects Escape (Guardrail #14).
 */
export function shouldYieldAutoScrollOnKey(
  e: Pick<MinimalKeyEvent, 'key' | 'metaKey' | 'ctrlKey' | 'altKey' | 'isComposing' | 'keyCode'>,
  options: { stageModeActive: boolean; isTyping: boolean },
): boolean {
  if (options.isTyping) return false;
  if (e.isComposing === true || e.keyCode === 229) return false;
  if (e.metaKey || e.ctrlKey || e.altKey) return false;

  if (options.stageModeActive) {
    return AUTO_SCROLL_STAGE_PEDAL_KEYS.has(e.key);
  }
  return AUTO_SCROLL_MANUAL_KEYS.has(e.key);
}

/**
 * Detects genuine manual scroll changes (scrollbar thumb drag, track click, external jump)
 * while ignoring our own programmatic `scrollTop` writes and minor HiDPI rounding.
 */
export function isUnexpectedManualScroll(params: {
  currentScrollTop: number;
  expectedScrollTop: number | null;
  tolerancePx?: number;
}): boolean {
  const { currentScrollTop, expectedScrollTop, tolerancePx = AUTO_SCROLL_DRIFT_TOLERANCE_PX } =
    params;
  if (expectedScrollTop === null) return true;
  if (!Number.isFinite(currentScrollTop) || !Number.isFinite(expectedScrollTop)) return false;
  return Math.abs(currentScrollTop - expectedScrollTop) > tolerancePx;
}

/**
 * Hit-tests whether a pointerdown landed on the vertical scrollbar gutter of a scroll container.
 */
export function isPointerOnVerticalScrollbar(params: {
  clientX: number;
  rectLeft: number;
  clientWidth: number;
  offsetWidth: number;
}): boolean {
  const { clientX, rectLeft, clientWidth, offsetWidth } = params;
  if (offsetWidth <= clientWidth) return false;
  return clientX >= rectLeft + clientWidth;
}
