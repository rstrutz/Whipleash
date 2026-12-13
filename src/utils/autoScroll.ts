import type { MinimalKeyEvent } from '../config/shortcuts';
import type { TextScale } from './musicPreferences';
import { parseDurationSeconds } from './setlistIntelligence';

export const AUTO_SCROLL_MULTIPLIER_STEPS = [
  0.25, 0.35, 0.5, 0.6, 0.7, 0.8, 0.9, 1.0, 1.1, 1.2, 1.3, 1.4, 1.5, 1.75, 2.0,
  2.25, 2.5, 3.0, 3.5, 4.0,
] as const;

export const AUTO_SCROLL_MIN_MULTIPLIER = AUTO_SCROLL_MULTIPLIER_STEPS[0];
export const AUTO_SCROLL_MAX_MULTIPLIER =
  AUTO_SCROLL_MULTIPLIER_STEPS[AUTO_SCROLL_MULTIPLIER_STEPS.length - 1];
export const AUTO_SCROLL_DEFAULT_MULTIPLIER = 1.0;

/**
 * Reference song length (3:00) used to calibrate scroll pace when a song has
 * no duration set, bounded by scale-aware floor/ceiling rates.
 */
export const AUTO_SCROLL_FALLBACK_DURATION_SEC = 180;
export const AUTO_SCROLL_FALLBACK_MIN_PX_PER_SEC = 4;
export const AUTO_SCROLL_FALLBACK_MAX_PX_PER_SEC = 48;
export const AUTO_SCROLL_MIN_CONTENT_SCALE = 0.5;
export const AUTO_SCROLL_MAX_CONTENT_SCALE = 2.5;

export const TEXT_SCALE_AUTO_SCROLL_FACTORS: Record<TextScale, number> = {
  sm: 0.85,
  md: 1.0,
  lg: 1.15,
  xl: 1.35,
};

export const AUTO_SCROLL_SPEEDS_STORAGE_KEY = 'whipleash:autoScrollSpeeds';
export const AUTO_SCROLL_SPEEDS_MAX_ENTRIES = 50;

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
  contentScale?: number;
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

function roundTwoDecimals(value: number): number {
  const rounded = Math.round(value * 100) / 100;
  return Object.is(rounded, -0) ? 0 : rounded;
}

export function clampAutoScrollContentScale(scale?: number): number {
  if (scale === undefined || !Number.isFinite(scale) || scale <= 0) return 1.0;
  return Math.min(AUTO_SCROLL_MAX_CONTENT_SCALE, Math.max(AUTO_SCROLL_MIN_CONTENT_SCALE, scale));
}

export function getTextScaleAutoScrollFactor(textScale: TextScale): number {
  return TEXT_SCALE_AUTO_SCROLL_FACTORS[textScale] ?? 1.0;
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
  return roundTwoDecimals(clamped);
}

/**
 * Steps along the non-linear speed ladder (0.1x near 1.0x, 0.25x mid, 0.5x high).
 */
export function stepAutoScrollMultiplier(current: number, direction: -1 | 1): number {
  const safe = clampAutoScrollMultiplier(current);
  const eps = 1e-6;
  if (direction > 0) {
    for (const step of AUTO_SCROLL_MULTIPLIER_STEPS) {
      if (step > safe + eps) return step;
    }
    return AUTO_SCROLL_MAX_MULTIPLIER;
  }
  for (let i = AUTO_SCROLL_MULTIPLIER_STEPS.length - 1; i >= 0; i -= 1) {
    const step = AUTO_SCROLL_MULTIPLIER_STEPS[i];
    if (step < safe - eps) return step;
  }
  return AUTO_SCROLL_MIN_MULTIPLIER;
}

export function formatAutoScrollMultiplier(multiplier: number): string {
  const safe = clampAutoScrollMultiplier(multiplier);
  const hundredths = Math.round(safe * 100) % 10;
  return `${hundredths === 0 ? safe.toFixed(1) : safe.toFixed(2)}x`;
}

/**
 * Parses song metadata duration (`m:ss` or `h:mm:ss`) via the shared defensive parser.
 */
export function resolveAutoScrollDurationSeconds(rawDuration?: string | null): number | null {
  return parseDurationSeconds(rawDuration);
}

/**
 * Formats parsed duration seconds into compact `m:ss` or `h:mm:ss` display text
 * for the pace readout.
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
 * Computes base scroll speed (`px/sec`) at 1.0x dynamically from live container metrics,
 * song duration, and active zoom/text scale.
 */
export function computeAutoScrollBaseRate(params: {
  scrollHeight: number;
  clientHeight: number;
  durationSeconds: number | null;
  contentScale?: number;
}): AutoScrollRateEstimate {
  const { scrollHeight, clientHeight, durationSeconds, contentScale } = params;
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

  const safeScale = clampAutoScrollContentScale(contentScale);
  const minRate = AUTO_SCROLL_FALLBACK_MIN_PX_PER_SEC * safeScale;
  const maxRate = AUTO_SCROLL_FALLBACK_MAX_PX_PER_SEC * safeScale;
  const calibrated = Math.min(
    maxRate,
    Math.max(minRate, maxScroll / AUTO_SCROLL_FALLBACK_DURATION_SEC),
  );

  return {
    maxScroll,
    basePxPerSec: calibrated,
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
    contentScale,
  } = input;

  const rate = computeAutoScrollBaseRate({
    scrollHeight,
    clientHeight,
    durationSeconds,
    contentScale,
  });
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

// ---------------------------------------------------------------------------
// Bounded Per-Song Auto-Scroll Speed Persistence (LRU 50, device-local)
// ---------------------------------------------------------------------------

function readAutoScrollSpeedMap(): Record<string, number> {
  if (typeof window === 'undefined') return {};
  try {
    const raw = window.localStorage.getItem(AUTO_SCROLL_SPEEDS_STORAGE_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};

    const clean: Record<string, number> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof k === 'string' && k.length > 0 && typeof v === 'number' && Number.isFinite(v)) {
        clean[k] = clampAutoScrollMultiplier(v);
      }
    }
    return clean;
  } catch {
    return {};
  }
}

function writeAutoScrollSpeedMap(map: Record<string, number>): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(AUTO_SCROLL_SPEEDS_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // Ignore storage quota/private-mode errors
  }
}

export function readAutoScrollSpeed(songId: string | undefined): number {
  if (!songId) return AUTO_SCROLL_DEFAULT_MULTIPLIER;
  const map = readAutoScrollSpeedMap();
  return songId in map ? map[songId] : AUTO_SCROLL_DEFAULT_MULTIPLIER;
}

export function writeAutoScrollSpeed(songId: string | undefined, multiplier: number): number {
  const clamped = clampAutoScrollMultiplier(multiplier);
  if (typeof window === 'undefined' || !songId) return clamped;

  const map = readAutoScrollSpeedMap();
  if (Object.prototype.hasOwnProperty.call(map, songId)) {
    delete map[songId];
  }

  if (Math.abs(clamped - AUTO_SCROLL_DEFAULT_MULTIPLIER) > 1e-6) {
    map[songId] = clamped;
    const keys = Object.keys(map);
    if (keys.length > AUTO_SCROLL_SPEEDS_MAX_ENTRIES) {
      const overflow = keys.length - AUTO_SCROLL_SPEEDS_MAX_ENTRIES;
      for (let i = 0; i < overflow; i += 1) {
        delete map[keys[i]];
      }
    }
  }

  writeAutoScrollSpeedMap(map);
  return clamped;
}

export function pruneAutoScrollSpeeds(songIds: Iterable<string>): number {
  if (typeof window === 'undefined') return 0;
  const ids = new Set(songIds);
  if (ids.size === 0) return 0;

  const map = readAutoScrollSpeedMap();
  let removed = 0;
  for (const id of ids) {
    if (Object.prototype.hasOwnProperty.call(map, id)) {
      delete map[id];
      removed += 1;
    }
  }
  if (removed > 0) {
    writeAutoScrollSpeedMap(map);
  }
  return removed;
}
