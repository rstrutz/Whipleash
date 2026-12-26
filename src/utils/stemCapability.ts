/**
 * Lightweight Desktop eligibility & hardware tier hint helper for `AudioBlock`
 * (zero ORT / zero worker / zero `src/transcribe/*` imports so `SongPage` stays lean).
 */

export type PracticeStemDesktopTier = 'T0' | 'T1' | 'T2';

const HW_CAPABILITY_CACHE_KEY = 'whipleash:hwCapabilityCache';
const HW_CAPABILITY_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const MIN_T2_MAX_BUFFER_BYTES = 256 * 1024 * 1024;
const MIN_T2_MAX_STORAGE_BUFFERS = 8;
const SOFTWARE_ADAPTER_REGEX =
  /swiftshader|llvmpipe|microsoft basic render|warp|software|lavapipe|angle.*swiftshader/i;

export interface PracticeStemCapabilityEnv {
  userAgent?: string;
  platform?: string;
  maxTouchPoints?: number;
  viewportWidth?: number;
  coarsePointer?: boolean;
  deviceMemoryGb?: number | null;
  gpu?: {
    requestAdapter?: (options?: {
      powerPreference?: 'low-power' | 'high-performance';
    }) => Promise<{
      info?: {
        vendor?: string;
        architecture?: string;
        device?: string;
        description?: string;
        isFallbackAdapter?: boolean;
      };
      isFallbackAdapter?: boolean;
      limits?: {
        maxBufferSize?: number;
        maxStorageBuffersPerShaderStage?: number;
      };
    } | null>;
  } | null;
  storage?: Storage | null;
  nowMs?: number;
}

export function isMobileOrTouchStemExcluded(env?: PracticeStemCapabilityEnv): boolean {
  const ua =
    env?.userAgent ?? (typeof navigator !== 'undefined' ? navigator.userAgent || '' : '');
  const platform =
    env?.platform ?? (typeof navigator !== 'undefined' ? navigator.platform || '' : '');
  const maxTouchPoints =
    env?.maxTouchPoints ?? (typeof navigator !== 'undefined' ? navigator.maxTouchPoints || 0 : 0);
  const viewportWidth =
    env?.viewportWidth ?? (typeof window !== 'undefined' ? window.innerWidth : 1280);
  const coarsePointer =
    env?.coarsePointer ??
    (typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(pointer: coarse)').matches
      : false);

  if (viewportWidth < 768) return true;

  const isIosDevice =
    /iPhone|iPad|iPod/i.test(ua) ||
    (/Macintosh/i.test(ua) && maxTouchPoints > 1) ||
    (/MacIntel/i.test(platform) && maxTouchPoints > 1);
  if (isIosDevice) return true;

  if (/Android|Mobile|Mobi|Tablet|Silk/i.test(ua)) return true;
  if (coarsePointer && maxTouchPoints > 0) return true;

  return false;
}

function isDesktopSafari(ua: string): boolean {
  return (
    /Safari/i.test(ua) &&
    !/Chrome|Chromium|CriOS|Edg|EdgiOS|OPR|Opera|Firefox|FxiOS|Android/i.test(ua)
  );
}

function readCachedHwTierHint(
  storage?: Storage | null,
  nowMs = Date.now(),
): { tier: PracticeStemDesktopTier; bsRoformerDemoted: boolean } | null {
  const target =
    storage !== undefined
      ? storage
      : typeof window !== 'undefined'
        ? (() => {
            try {
              return window.localStorage;
            } catch {
              return null;
            }
          })()
        : null;
  if (!target) return null;

  try {
    const raw = target.getItem(HW_CAPABILITY_CACHE_KEY);
    if (!raw || raw.length > 4096) return null;
    const parsed = JSON.parse(raw) as {
      version?: unknown;
      tier?: unknown;
      probedAt?: unknown;
      demotions?: Record<string, unknown>;
    };
    if (parsed.version !== 1) return null;
    if (
      typeof parsed.probedAt === 'number' &&
      parsed.probedAt > 0 &&
      nowMs - parsed.probedAt > HW_CAPABILITY_TTL_MS
    ) {
      return null;
    }
    const demotions =
      parsed.demotions && typeof parsed.demotions === 'object' ? parsed.demotions : {};
    const globallyDemoted = Boolean(demotions['*']);
    const bsRoformerDemoted = globallyDemoted || Boolean(demotions.stem_bs_roformer_6s);

    if (parsed.tier === 'T0') {
      return { tier: 'T0', bsRoformerDemoted: true };
    }
    if (parsed.tier === 'T1' || globallyDemoted) {
      return { tier: 'T1', bsRoformerDemoted: true };
    }
    if (parsed.tier === 'T2' || parsed.tier === 'T3') {
      return { tier: 'T2', bsRoformerDemoted };
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Resolves the Desktop practice stem mixer tier for UI display before clicking `Split stems`:
 * - `'T0'`: Mobile / touch phone or tablet / `< 768px` (hide trigger completely)
 * - `'T1'`: Desktop non-WebGPU CPU / Safari / software GPU / low-RAM (opt-in with slow-processing note)
 * - `'T2'`: Desktop hardware WebGPU (fast path)
 */
export async function inspectPracticeStemDesktopTier(
  env?: PracticeStemCapabilityEnv,
): Promise<{ tier: PracticeStemDesktopTier; preferredModel: 'stem_bs_roformer_6s' | 'stem_htdemucs_6s' }> {
  if (isMobileOrTouchStemExcluded(env)) {
    return { tier: 'T0', preferredModel: 'stem_htdemucs_6s' };
  }

  const ua =
    env?.userAgent ?? (typeof navigator !== 'undefined' ? navigator.userAgent || '' : '');
  const deviceMemoryGb =
    env?.deviceMemoryGb !== undefined
      ? env.deviceMemoryGb
      : typeof navigator !== 'undefined' &&
          'deviceMemory' in navigator &&
          typeof (navigator as Navigator & { deviceMemory?: unknown }).deviceMemory === 'number'
        ? (navigator as Navigator & { deviceMemory: number }).deviceMemory
        : null;
  const hasHighRam =
    deviceMemoryGb === null ||
    !Number.isFinite(deviceMemoryGb) ||
    deviceMemoryGb <= 0 ||
    deviceMemoryGb >= 6;

  const cached = readCachedHwTierHint(env?.storage, env?.nowMs);
  if (cached) {
    if (cached.tier === 'T0') {
      return { tier: 'T0', preferredModel: 'stem_htdemucs_6s' };
    }
    if (cached.tier === 'T1') {
      return { tier: 'T1', preferredModel: 'stem_htdemucs_6s' };
    }
    return {
      tier: 'T2',
      preferredModel:
        !cached.bsRoformerDemoted && hasHighRam ? 'stem_bs_roformer_6s' : 'stem_htdemucs_6s',
    };
  }

  if (isDesktopSafari(ua)) {
    return { tier: 'T1', preferredModel: 'stem_htdemucs_6s' };
  }

  const gpu =
    env?.gpu !== undefined
      ? env.gpu
      : typeof navigator !== 'undefined'
        ? ((navigator as Navigator & { gpu?: PracticeStemCapabilityEnv['gpu'] }).gpu ?? null)
        : null;

  if (!gpu || typeof gpu.requestAdapter !== 'function') {
    return { tier: 'T1', preferredModel: 'stem_htdemucs_6s' };
  }

  try {
    const adapter = await gpu.requestAdapter({ powerPreference: 'high-performance' });
    if (!adapter) return { tier: 'T1', preferredModel: 'stem_htdemucs_6s' };

    const info = adapter.info ?? {};
    const combinedInfo = `${info.vendor ?? ''} ${info.architecture ?? ''} ${info.device ?? ''} ${info.description ?? ''}`;
    if (
      adapter.isFallbackAdapter === true ||
      info.isFallbackAdapter === true ||
      SOFTWARE_ADAPTER_REGEX.test(combinedInfo)
    ) {
      return { tier: 'T1', preferredModel: 'stem_htdemucs_6s' };
    }

    const maxBuf = Number(adapter.limits?.maxBufferSize ?? 0);
    const maxStorage = Number(adapter.limits?.maxStorageBuffersPerShaderStage ?? 0);
    if (maxBuf < MIN_T2_MAX_BUFFER_BYTES || maxStorage < MIN_T2_MAX_STORAGE_BUFFERS) {
      return { tier: 'T1', preferredModel: 'stem_htdemucs_6s' };
    }

    return {
      tier: 'T2',
      preferredModel: hasHighRam ? 'stem_bs_roformer_6s' : 'stem_htdemucs_6s',
    };
  } catch {
    return { tier: 'T1', preferredModel: 'stem_htdemucs_6s' };
  }
}
