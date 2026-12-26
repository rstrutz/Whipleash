export const MOBILE_SAFARI_MAX_SELECTION_SEC = 180; // 3:00 cap on Mobile / Safari / iOS WebKit
export const MIN_FULL_MIX_DEVICE_MEMORY_GB = 4;
export const MIN_HIGH_GPU_SEPARATOR_MEMORY_GB = 6;
export const MIN_HIGH_GPU_MAX_BUFFER_BYTES = 256 * 1024 * 1024;
export const MIN_HIGH_GPU_STORAGE_BUFFERS = 8;

export type DesktopSeparatorTier = 'high-gpu' | 'standard';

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

interface GpuAdapterLike {
  info?: {
    isFallbackAdapter?: boolean;
  };
  isFallbackAdapter?: boolean;
  limits?: {
    maxBufferSize?: number;
    maxStorageBuffersPerShaderStage?: number;
  };
}

interface NavigatorGpuLike {
  requestAdapter?: (options?: {
    powerPreference?: 'low-power' | 'high-performance';
  }) => Promise<GpuAdapterLike | null>;
}

let cachedDesktopSeparatorTier: Promise<DesktopSeparatorTier> | null = null;
let runtimeHighGpuUnavailable = false;

/**
 * Records a session-local runtime GPU separator fallback so subsequent runs
 * in this tab route directly to the universal desktop fallback separator.
 */
export function markDesktopHighGpuSeparatorUnavailable(): void {
  runtimeHighGpuUnavailable = true;
  cachedDesktopSeparatorTier = Promise.resolve('standard');
}

/** Test-only helper to reset cached desktop separator tier probe state. */
export function resetDesktopSeparatorTierProbeForTests(): void {
  runtimeHighGpuUnavailable = false;
  cachedDesktopSeparatorTier = null;
}

export interface DesktopSeparatorTierEnv extends FullMixCapabilityEnvironment {
  gpu?: NavigatorGpuLike | null;
}

/**
 * Probes whether this desktop browser can safely execute the large GPU-accelerated
 * 6-stem separator (`>= 6 GiB` RAM when reported, non-Safari/mobile, real adapter with
 * `maxBufferSize >= 256 MiB` & `maxStorageBuffersPerShaderStage >= 8`).
 * Non-GPU desktops, Safari, headless browsers, and lower-RAM laptops return `'standard'`.
 */
export async function detectDesktopSeparatorTier(
  env?: DesktopSeparatorTierEnv,
): Promise<DesktopSeparatorTier> {
  if (!env && runtimeHighGpuUnavailable) {
    return 'standard';
  }
  if (!env && cachedDesktopSeparatorTier) {
    return cachedDesktopSeparatorTier;
  }

  const probe = async (): Promise<DesktopSeparatorTier> => {
    const tier = detectDeviceTier(env);
    if (tier.isSafariOrWebKit || tier.isMobileOrTouch) {
      return 'standard';
    }

    const fullMix = detectFullMixCapability(env);
    if (!fullMix.supported) {
      return 'standard';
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
      deviceMemoryGb < MIN_HIGH_GPU_SEPARATOR_MEMORY_GB
    ) {
      return 'standard';
    }

    const gpu =
      env?.gpu !== undefined
        ? env.gpu
        : typeof navigator !== 'undefined'
          ? ((navigator as Navigator & { gpu?: NavigatorGpuLike }).gpu ?? null)
          : null;
    if (!gpu || typeof gpu.requestAdapter !== 'function') {
      return 'standard';
    }

    try {
      const adapter = await gpu.requestAdapter({ powerPreference: 'high-performance' });
      if (!adapter) return 'standard';
      if (adapter.info?.isFallbackAdapter === true || adapter.isFallbackAdapter === true) {
        return 'standard';
      }
      const maxBuf = adapter.limits?.maxBufferSize ?? 0;
      const maxStorage = adapter.limits?.maxStorageBuffersPerShaderStage ?? 0;
      if (maxBuf >= MIN_HIGH_GPU_MAX_BUFFER_BYTES && maxStorage >= MIN_HIGH_GPU_STORAGE_BUFFERS) {
        return 'high-gpu';
      }
      return 'standard';
    } catch {
      return 'standard';
    }
  };

  if (env) {
    return probe();
  }
  cachedDesktopSeparatorTier = probe();
  return cachedDesktopSeparatorTier;
}
