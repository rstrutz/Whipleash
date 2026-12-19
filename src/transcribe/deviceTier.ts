export const MOBILE_SAFARI_MAX_SELECTION_SEC = 180; // 3:00 cap on Mobile / Safari / iOS WebKit
export const MIN_FULL_MIX_DEVICE_MEMORY_GB = 4;

export interface DeviceTierInfo {
  isIosDevice: boolean;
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

export interface FullMixCapabilityEnvironment extends DeviceTierEnvironment {
  crossOriginIsolated?: boolean;
  hasSharedArrayBuffer?: boolean;
  /** Chromium `navigator.deviceMemory` in GiB (undefined on Firefox/Safari). */
  deviceMemoryGb?: number | null;
}

export type FullMixUnsupportedReason =
  | 'supported'
  | 'mobile-or-webkit'
  | 'not-isolated'
  | 'low-memory';

export interface FullMixCapability {
  supported: boolean;
  reason: FullMixUnsupportedReason;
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
    isIosDevice,
    isSafariOrWebKit,
    isMobileOrTouch,
    maxSelectionSec: isSafariOrWebKit || isMobileOrTouch ? MOBILE_SAFARI_MAX_SELECTION_SEC : null,
  };
}

/**
 * Desktop-only guardrail for heavy full-mix stereo stem separation:
 * - Strictly disabled on mobile, touch-narrow viewports, and iOS WebKit (zero OOM risk).
 * - Requires cross-origin isolation + SharedArrayBuffer for multi-threaded WASM SIMD.
 * - Disabled on clearly low-RAM devices when `navigator.deviceMemory` reports < 4 GiB.
 */
export function detectFullMixCapability(
  env?: FullMixCapabilityEnvironment,
): FullMixCapability {
  const tier = detectDeviceTier(env);
  const maxTouchPoints =
    env?.maxTouchPoints ??
    (typeof navigator !== 'undefined' ? navigator.maxTouchPoints || 0 : 0);
  const viewportWidth =
    env?.viewportWidth ??
    (typeof window !== 'undefined' ? window.innerWidth : 1280);

  if (tier.isIosDevice || tier.isMobileOrTouch || (maxTouchPoints > 0 && viewportWidth < 768)) {
    return { supported: false, reason: 'mobile-or-webkit' };
  }

  const isolated =
    env?.crossOriginIsolated !== undefined
      ? env.crossOriginIsolated
      : typeof globalThis !== 'undefined' &&
        Boolean((globalThis as { crossOriginIsolated?: boolean }).crossOriginIsolated);

  const hasSab =
    env?.hasSharedArrayBuffer !== undefined
      ? env.hasSharedArrayBuffer
      : typeof SharedArrayBuffer !== 'undefined';

  if (!isolated || !hasSab) {
    return { supported: false, reason: 'not-isolated' };
  }

  const deviceMemoryGb =
    env?.deviceMemoryGb !== undefined
      ? env.deviceMemoryGb
      : typeof navigator !== 'undefined' &&
          'deviceMemory' in navigator &&
          typeof (navigator as Navigator & { deviceMemory?: unknown }).deviceMemory === 'number'
        ? (navigator as Navigator & { deviceMemory: number }).deviceMemory
        : null;

  if (
    typeof deviceMemoryGb === 'number' &&
    Number.isFinite(deviceMemoryGb) &&
    deviceMemoryGb > 0 &&
    deviceMemoryGb < MIN_FULL_MIX_DEVICE_MEMORY_GB
  ) {
    return { supported: false, reason: 'low-memory' };
  }

  return { supported: true, reason: 'supported' };
}
