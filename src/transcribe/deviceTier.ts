export const MOBILE_SAFARI_MAX_SELECTION_SEC = 180; // 3:00 cap on Mobile / Safari / iOS WebKit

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
 * Detects Safari/iOS WebKit and mobile touch devices cleanly (shared by Trimmer & Transcription Engine).
 * - Mobile / Safari / iOS WebKit -> 3:00 (180s) max selection cap & single-threaded WASM.
 * - Capable Desktop browsers -> uncapped selection & WebGPU-first with silent WASM fallback.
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
