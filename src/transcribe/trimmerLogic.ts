import { WAVEFORM_DECODE_MAX_BYTES } from '../utils/waveformMath';

export const AUDIO_TO_TAB_INTRO_SEEN_KEY = 'whipleash:audioToTabIntroSeen';
export const MAX_AUDIO_FILE_BYTES = WAVEFORM_DECODE_MAX_BYTES; // 25 MB hard decode ceiling
export const MOBILE_SAFARI_MAX_SELECTION_SEC = 180; // 3:00 cap on Mobile / Safari / iOS WebKit
export const AUTO_FRAME_TRIGGER_SEC = 45;
export const AUTO_FRAME_WINDOW_SEC = 30;
export const LONG_SELECTION_TIP_SEC = 120; // 2:00 calm tip threshold
export const MIN_SELECTION_SPAN_SEC = 1.0;

export const SAMPLE_RIFF_URL = '/demo-assets/sample-guitar-riff.m4a';
export const SAMPLE_RIFF_FILENAME = 'sample-guitar-riff.m4a';

export const ACCEPTED_AUDIO_EXTENSIONS = ['.mp3', '.wav', '.m4a', '.ogg', '.flac'] as const;
export const ACCEPTED_AUDIO_INPUT_ACCEPT =
  '.mp3,.wav,.m4a,.ogg,.flac,audio/mpeg,audio/wav,audio/x-wav,audio/mp4,audio/x-m4a,audio/ogg,audio/flac,audio/*';

export interface DeviceTierInfo {
  isSafariOrWebKit: boolean;
  isMobileOrTouch: boolean;
  maxSelectionSec: number | null;
}

export interface DeviceTierEnvironment {
  userAgent?: string;
  platform?: string;
  maxTouchPoints?: number;
  viewportWidth?: number;
  coarsePointer?: boolean;
}

/**
 * Detects Safari/iOS WebKit and mobile touch devices cleanly (reused by Phase 2.2-2).
 * - Mobile / Safari / iOS WebKit -> 3:00 (180s) max selection cap.
 * - Capable Desktop browsers -> no artificial selection cap (null).
 */
export function detectDeviceTier(env?: DeviceTierEnvironment): DeviceTierInfo {
  const ua =
    env?.userAgent ??
    (typeof navigator !== 'undefined' ? navigator.userAgent || '' : '');
  const platform =
    env?.platform ??
    (typeof navigator !== 'undefined' ? navigator.platform || '' : '');
  const maxTouchPoints =
    env?.maxTouchPoints ??
    (typeof navigator !== 'undefined' ? navigator.maxTouchPoints || 0 : 0);
  const viewportWidth =
    env?.viewportWidth ??
    (typeof window !== 'undefined' ? window.innerWidth : 1280);
  const coarsePointer =
    env?.coarsePointer ??
    (typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(pointer: coarse)').matches
      : false);

  const isIosDevice =
    /iPhone|iPad|iPod/i.test(ua) ||
    (/Macintosh/i.test(ua) && maxTouchPoints > 1) ||
    (/MacIntel/i.test(platform) && maxTouchPoints > 1);

  const isDesktopSafari =
    /Safari/i.test(ua) &&
    !/Chrome|Chromium|CriOS|Edg|EdgiOS|OPR|Opera|Firefox|FxiOS|Android/i.test(ua);

  const isSafariOrWebKit = isIosDevice || isDesktopSafari;
  const isMobileOrTouch =
    isIosDevice ||
    /Android|Mobile|Mobi/i.test(ua) ||
    (coarsePointer && viewportWidth < 768);

  return {
    isSafariOrWebKit,
    isMobileOrTouch,
    maxSelectionSec: isSafariOrWebKit || isMobileOrTouch ? MOBILE_SAFARI_MAX_SELECTION_SEC : null,
  };
}

export function hasSeenAudioToTabIntro(): boolean {
  if (typeof window === 'undefined') return true;
  try {
    return window.localStorage.getItem(AUDIO_TO_TAB_INTRO_SEEN_KEY) === '1';
  } catch {
    return false;
  }
}

export function markAudioToTabIntroSeen(): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(AUDIO_TO_TAB_INTRO_SEEN_KEY, '1');
  } catch {
    // Ignore restricted storage environments
  }
}

export function roundToTenth(sec: number): number {
  if (!Number.isFinite(sec) || sec <= 0) return 0;
  return Math.round(sec * 10) / 10;
}

/**
 * Formats seconds as `m:ss.d` (e.g. `0:00.0`, `1:05.5`).
 */
export function formatTrimmerTime(seconds: number): string {
  const safe = roundToTenth(seconds);
  const totalTenths = Math.round(safe * 10);
  const mins = Math.floor(totalTenths / 600);
  const remTenths = totalTenths % 600;
  const secs = Math.floor(remTenths / 10);
  const tenths = remTenths % 10;
  return `${mins}:${String(secs).padStart(2, '0')}.${tenths}`;
}

/**
 * Formats duration as compact `m:ss` (e.g. `4:12`, `0:09`).
 */
export function formatShortDuration(seconds: number): string {
  const safe = Number.isFinite(seconds) && seconds > 0 ? Math.round(seconds) : 0;
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

/**
 * Formats selection span readout:
 * - Capped (Mobile/Safari): `30.0s / 3:00 max` (or `2:05.5 / 3:00 max` when >= 60s)
 * - Uncapped (Capable Desktop): `30.0s of 4:12` (or `2:05.5 of 4:12` when >= 60s)
 */
export function formatSelectionSummary(
  selectionSec: number,
  durationSec: number,
  maxCapSec: number | null,
): string {
  const safeSpan = roundToTenth(selectionSec);
  const spanLabel =
    safeSpan < 60 ? `${safeSpan.toFixed(1)}s` : formatTrimmerTime(safeSpan);

  if (maxCapSec !== null && maxCapSec > 0) {
    return `${spanLabel} / ${formatShortDuration(maxCapSec)} max`;
  }
  return `${spanLabel} of ${formatShortDuration(durationSec)}`;
}

/**
 * Forgiving time parser for Start/End numeric inputs:
 * Accepts `12`, `12.5`, `0:12`, `1:05.5`, `75`, `75.2`, `1:02:03.5`.
 * Returns null for empty, negative, malformed, or out-of-range strings.
 */
export function parseTrimmerTimeInput(raw: string): number | null {
  const trimmed = raw.trim().replace(/,/g, '.');
  if (!trimmed) return null;

  // Bare seconds: e.g. "12", "75", "12.5", ".5"
  if (/^\d*(?:\.\d+)?$/.test(trimmed)) {
    const val = Number(trimmed);
    if (!Number.isFinite(val) || val < 0) return null;
    return roundToTenth(val);
  }

  // Colon-separated mm:ss(.d) or hh:mm:ss(.d)
  const parts = trimmed.split(':');
  if (parts.length !== 2 && parts.length !== 3) {
    return null;
  }

  if (parts.length === 2) {
    const [mRaw, sRaw] = parts;
    if (!/^\d+$/.test(mRaw) || !/^\d+(?:\.\d+)?$/.test(sRaw)) return null;
    const mins = Number(mRaw);
    const secs = Number(sRaw);
    if (!Number.isFinite(mins) || !Number.isFinite(secs) || secs >= 60) return null;
    return roundToTenth(mins * 60 + secs);
  }

  const [hRaw, mRaw, sRaw] = parts;
  if (!/^\d+$/.test(hRaw) || !/^\d+$/.test(mRaw) || !/^\d+(?:\.\d+)?$/.test(sRaw)) {
    return null;
  }
  const hours = Number(hRaw);
  const mins = Number(mRaw);
  const secs = Number(sRaw);
  if (
    !Number.isFinite(hours) ||
    !Number.isFinite(mins) ||
    !Number.isFinite(secs) ||
    mins >= 60 ||
    secs >= 60
  ) {
    return null;
  }
  return roundToTenth(hours * 3600 + mins * 60 + secs);
}

export interface SelectionWindow {
  startSec: number;
  endSec: number;
}

export interface InitialSelectionResult extends SelectionWindow {
  wasAutoFramed: boolean;
  usedPresetLoop: boolean;
}

export function getEffectiveMinSpan(durationSec: number): number {
  const safeDur = roundToTenth(durationSec);
  if (safeDur <= 0) return 0;
  return Math.min(MIN_SELECTION_SPAN_SEC, safeDur);
}

/**
 * Computes initial `[startSec, endSec]` window on audio load:
 * 1. Active A-B loop (`initialStartSec` & `initialEndSec`) takes precedence (clamped to bounds + cap).
 * 2. Files > 45s auto-frame `0:00.0` to `0:30.0` (`wasAutoFramed: true`).
 * 3. Shorter files frame `0:00.0` to full duration (clamped to cap if any).
 */
export function computeInitialSelection(options: {
  durationSec: number;
  maxCapSec: number | null;
  initialStartSec?: number | null;
  initialEndSec?: number | null;
}): InitialSelectionResult {
  const dur = roundToTenth(options.durationSec);
  if (dur <= 0) {
    return { startSec: 0, endSec: 0, wasAutoFramed: false, usedPresetLoop: false };
  }

  const minSpan = getEffectiveMinSpan(dur);
  const cap = options.maxCapSec !== null && options.maxCapSec > 0 ? options.maxCapSec : null;

  const hasPreset =
    typeof options.initialStartSec === 'number' &&
    Number.isFinite(options.initialStartSec) &&
    typeof options.initialEndSec === 'number' &&
    Number.isFinite(options.initialEndSec) &&
    options.initialEndSec > options.initialStartSec;

  if (hasPreset) {
    let start = Math.max(0, Math.min(dur, roundToTenth(options.initialStartSec!)));
    let end = Math.max(0, Math.min(dur, roundToTenth(options.initialEndSec!)));

    if (end - start < minSpan) {
      if (start + minSpan <= dur) {
        end = roundToTenth(start + minSpan);
      } else {
        end = dur;
        start = roundToTenth(Math.max(0, dur - minSpan));
      }
    }

    if (cap !== null && end - start > cap) {
      end = roundToTenth(Math.min(dur, start + cap));
    }

    return {
      startSec: start,
      endSec: end,
      wasAutoFramed: false,
      usedPresetLoop: true,
    };
  }

  if (dur > AUTO_FRAME_TRIGGER_SEC) {
    const windowLen = cap !== null ? Math.min(AUTO_FRAME_WINDOW_SEC, cap) : AUTO_FRAME_WINDOW_SEC;
    return {
      startSec: 0,
      endSec: roundToTenth(Math.min(dur, windowLen)),
      wasAutoFramed: true,
      usedPresetLoop: false,
    };
  }

  return {
    startSec: 0,
    endSec: roundToTenth(cap !== null ? Math.min(dur, cap) : dur),
    wasAutoFramed: false,
    usedPresetLoop: false,
  };
}

/**
 * Updates `startSec` respecting bounds, minimum span, and device cap.
 * - `mode: 'drag'`: stops hard at `end - minSpan` and `end - cap` so handles never jump unexpectedly.
 * - `mode: 'commit'`: for numeric input / `Set start`, shifts `end` cleanly if `nextStart >= end` or exceeds cap.
 */
export function updateSelectionStart(
  current: SelectionWindow,
  rawStartSec: number,
  durationSec: number,
  maxCapSec: number | null,
  mode: 'drag' | 'commit' = 'commit',
): SelectionWindow {
  const dur = roundToTenth(durationSec);
  if (dur <= 0) return { startSec: 0, endSec: 0 };

  const minSpan = getEffectiveMinSpan(dur);
  const cap = maxCapSec !== null && maxCapSec > 0 ? maxCapSec : null;
  let end = Math.max(minSpan, Math.min(dur, roundToTenth(current.endSec)));
  let start = Math.max(0, Math.min(dur, roundToTenth(rawStartSec)));

  if (mode === 'drag') {
    const maxStart = roundToTenth(Math.max(0, end - minSpan));
    const minStart = cap !== null ? roundToTenth(Math.max(0, end - cap)) : 0;
    start = Math.max(minStart, Math.min(maxStart, start));
    return { startSec: start, endSec: end };
  }

  // Commit mode (numeric input or Set start button)
  const prevSpan = Math.max(minSpan, roundToTenth(current.endSec - current.startSec));
  if (start > dur - minSpan) {
    start = roundToTenth(Math.max(0, dur - minSpan));
  }
  if (start > end - minSpan) {
    end = roundToTenth(Math.min(dur, start + prevSpan));
    if (end - start < minSpan) {
      end = dur;
      start = roundToTenth(Math.max(0, end - minSpan));
    }
  }
  if (cap !== null && end - start > cap) {
    end = roundToTenth(Math.min(dur, start + cap));
  }

  return { startSec: start, endSec: end };
}

/**
 * Updates `endSec` respecting bounds, minimum span, and device cap.
 * - `mode: 'drag'`: stops hard at `start + minSpan` and `start + cap`.
 * - `mode: 'commit'`: for numeric input / `Set end`, shifts `start` cleanly if `nextEnd <= start` or exceeds cap.
 */
export function updateSelectionEnd(
  current: SelectionWindow,
  rawEndSec: number,
  durationSec: number,
  maxCapSec: number | null,
  mode: 'drag' | 'commit' = 'commit',
): SelectionWindow {
  const dur = roundToTenth(durationSec);
  if (dur <= 0) return { startSec: 0, endSec: 0 };

  const minSpan = getEffectiveMinSpan(dur);
  const cap = maxCapSec !== null && maxCapSec > 0 ? maxCapSec : null;
  let start = Math.max(0, Math.min(dur - minSpan, roundToTenth(current.startSec)));
  let end = Math.max(0, Math.min(dur, roundToTenth(rawEndSec)));

  if (mode === 'drag') {
    const minEnd = roundToTenth(Math.min(dur, start + minSpan));
    const maxEnd = cap !== null ? roundToTenth(Math.min(dur, start + cap)) : dur;
    end = Math.max(minEnd, Math.min(maxEnd, end));
    return { startSec: start, endSec: end };
  }

  // Commit mode (numeric input or Set end button)
  const prevSpan = Math.max(minSpan, roundToTenth(current.endSec - current.startSec));
  if (end < minSpan) {
    end = minSpan;
  }
  if (end < start + minSpan) {
    start = roundToTenth(Math.max(0, end - prevSpan));
    if (end - start < minSpan) {
      start = 0;
      end = roundToTenth(Math.min(dur, minSpan));
    }
  }
  if (cap !== null && end - start > cap) {
    start = roundToTenth(Math.max(0, end - cap));
  }

  return { startSec: start, endSec: end };
}

/**
 * Slides the selected window horizontally by `deltaSec` while keeping its exact length.
 */
export function slideSelectionWindow(
  current: SelectionWindow,
  deltaSec: number,
  durationSec: number,
): SelectionWindow {
  const dur = roundToTenth(durationSec);
  if (dur <= 0) return { startSec: 0, endSec: 0 };

  const span = Math.max(0, Math.min(dur, roundToTenth(current.endSec - current.startSec)));
  const maxStart = roundToTenth(Math.max(0, dur - span));
  const nextStart = roundToTenth(Math.max(0, Math.min(maxStart, current.startSec + deltaSec)));
  const nextEnd = roundToTenth(Math.min(dur, nextStart + span));
  return { startSec: nextStart, endSec: nextEnd };
}

/**
 * Resets selection to full track (clamped to device cap on Mobile/Safari).
 */
export function resetSelectionWindow(
  durationSec: number,
  maxCapSec: number | null,
): SelectionWindow {
  const dur = roundToTenth(durationSec);
  if (dur <= 0) return { startSec: 0, endSec: 0 };
  const cap = maxCapSec !== null && maxCapSec > 0 ? maxCapSec : null;
  return {
    startSec: 0,
    endSec: roundToTenth(cap !== null ? Math.min(dur, cap) : dur),
  };
}

export interface AudioToTabQueryParams {
  fromSongId: string | null;
  blockId: string | null;
  startSec: number | null;
  endSec: number | null;
}

function parseQuerySeconds(raw: string | null): number | null {
  if (!raw) return null;
  const n = Number(raw.trim());
  if (!Number.isFinite(n) || n < 0) return null;
  return roundToTenth(n);
}

/**
 * Parses `/audio-to-tab?fromSong=<songId>&block=<blockId>[&start=<sec>&end=<sec>]`.
 */
export function parseAudioToTabQuery(search: string): AudioToTabQueryParams {
  const params = new URLSearchParams(search);
  const rawSong = params.get('fromSong')?.trim() || '';
  const rawBlock = params.get('block')?.trim() || '';
  const startSec = parseQuerySeconds(params.get('start'));
  const endSec = parseQuerySeconds(params.get('end'));

  const validLoop =
    startSec !== null && endSec !== null && endSec > startSec
      ? { startSec, endSec }
      : { startSec: null, endSec: null };

  return {
    fromSongId: rawSong.length > 0 ? rawSong : null,
    blockId: rawBlock.length > 0 ? rawBlock : null,
    startSec: validLoop.startSec,
    endSec: validLoop.endSec,
  };
}

export function buildAudioToTabSongUrl(options: {
  songId: string;
  blockId: string;
  startSec?: number | null;
  endSec?: number | null;
}): string {
  const params = new URLSearchParams();
  params.set('fromSong', options.songId);
  params.set('block', options.blockId);
  if (
    typeof options.startSec === 'number' &&
    Number.isFinite(options.startSec) &&
    typeof options.endSec === 'number' &&
    Number.isFinite(options.endSec) &&
    options.endSec > options.startSec
  ) {
    params.set('start', String(roundToTenth(options.startSec)));
    params.set('end', String(roundToTenth(options.endSec)));
  }
  return `/audio-to-tab?${params.toString()}`;
}
