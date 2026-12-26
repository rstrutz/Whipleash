/**
 * Hardware capability prober, 7-day `localStorage` cache, and persistent model demotion registry.
 *
 * Classifies devices into `T0` (mobile/low-memory), `T1` (desktop WASM/CPU fallback), `T2`
 * (desktop hardware WebGPU), or `T3` (high-memory WebGPU with >= 1 GiB buffer and >= 3 GB free
 * storage for opt-in `High detail`). Runs real WebGPU FP16/compute sanity probes inside the worker
 * and persists per-model or global demotions on OOM/driver/corrupt-output failures so retries fall
 * back cleanly without re-hitting broken paths.
 */
import {
  MIN_HIGH_GPU_SEPARATOR_MEMORY_GB,
  detectDeviceTier,
  detectFullMixCapability,
  type DesktopSeparatorTier,
  type DeviceTierEnvironment,
} from './deviceTier';
import type { InferenceBackendTier, ModelSizeTier } from './modelCache';

export const HW_CAPABILITY_CACHE_KEY = 'whipleash:hwCapabilityCache';
export const HW_CAPABILITY_CACHE_VERSION = 1;
export const HW_CAPABILITY_CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
export const MAX_HW_CAPABILITY_CACHE_CHARS = 4096;
export const MAX_HW_DEMOTION_ENTRIES = 16;

export const MIN_T2_MAX_BUFFER_BYTES = 256 * 1024 * 1024; // 256 MiB
export const MIN_T2_MAX_STORAGE_BUFFER_BINDING_BYTES = 128 * 1024 * 1024; // 128 MiB
export const MIN_T2_MAX_STORAGE_BUFFERS = 8;
export const MIN_T2_FREE_STORAGE_BYTES = 512 * 1024 * 1024; // 512 MiB

export const MIN_T3_MAX_BUFFER_BYTES = 1024 * 1024 * 1024; // 1 GiB
export const MIN_T3_MAX_STORAGE_BUFFER_BINDING_BYTES = 256 * 1024 * 1024; // 256 MiB
export const MIN_T3_MAX_STORAGE_BUFFERS = 8;
export const MIN_T3_FREE_STORAGE_BYTES = 3_000_000_000; // 3 GB

export type HardwareCapabilityTier = 'T0' | 'T1' | 'T2' | 'T3';

export type HwDemotionReason = 'oom' | 'validation' | 'driver' | 'corrupt-output';

export interface HwDemotionEntry {
  modelKey: string;
  reason: HwDemotionReason;
  demotedAt: number;
}

export interface HardwareCapabilityProfile {
  version: 1;
  fingerprint: string;
  envFingerprint: string;
  tier: HardwareCapabilityTier;
  backendTier: InferenceBackendTier;
  modelSizeTier: ModelSizeTier;
  separatorTier: DesktopSeparatorTier;
  hasWebGpu: boolean;
  hasShaderF16: boolean;
  isFallbackAdapter: boolean;
  maxBufferSize: number;
  maxStorageBufferBindingSize: number;
  maxStorageBuffersPerShaderStage: number;
  crossOriginIsolated: boolean;
  hardwareConcurrency: number;
  deviceMemoryGb: number | null;
  storageQuotaBytes: number | null;
  storageFreeBytes: number | null;
  fp16ProbePassed: boolean;
  sanityProbePassed: boolean;
  probedAt: number;
  demotions: Record<string, HwDemotionEntry>;
}

export interface WebGpuAdapterInfoLike {
  vendor?: string;
  architecture?: string;
  device?: string;
  description?: string;
  isFallbackAdapter?: boolean;
}

export interface WebGpuBufferLike {
  getMappedRange?: () => ArrayBuffer;
  unmap?: () => void;
  mapAsync?: (mode: number) => Promise<void>;
  destroy?: () => void;
}

export interface WebGpuComputePassLike {
  setPipeline(pipeline: unknown): void;
  setBindGroup(index: number, bindGroup: unknown): void;
  dispatchWorkgroups(x: number): void;
  end(): void;
}

export interface WebGpuCommandEncoderLike {
  beginComputePass(): WebGpuComputePassLike;
  copyBufferToBuffer(
    src: WebGpuBufferLike,
    srcOffset: number,
    dst: WebGpuBufferLike,
    dstOffset: number,
    size: number,
  ): void;
  finish(): unknown;
}

export interface WebGpuDeviceLike {
  pushErrorScope(filter: 'validation' | 'out-of-memory' | 'internal'): void;
  popErrorScope(): Promise<{ message?: string } | null>;
  createShaderModule(desc: { code: string }): unknown;
  createComputePipelineAsync?: (desc: {
    layout: 'auto';
    compute: { module: unknown; entryPoint: string };
  }) => Promise<{ getBindGroupLayout(index: number): unknown }>;
  createComputePipeline?: (desc: {
    layout: 'auto';
    compute: { module: unknown; entryPoint: string };
  }) => { getBindGroupLayout(index: number): unknown };
  createBuffer(desc: { size: number; usage: number; mappedAtCreation?: boolean }): WebGpuBufferLike;
  createBindGroup(desc: {
    layout: unknown;
    entries: Array<{ binding: number; resource: { buffer: WebGpuBufferLike } }>;
  }): unknown;
  createCommandEncoder(): WebGpuCommandEncoderLike;
  queue: {
    submit(commandBuffers: unknown[]): void;
    onSubmittedWorkDone?: () => Promise<void>;
  };
  destroy?: () => void;
}

export interface WebGpuAdapterLike {
  info?: WebGpuAdapterInfoLike;
  isFallbackAdapter?: boolean;
  requestAdapterInfo?: () => Promise<WebGpuAdapterInfoLike>;
  features?: { has(name: string): boolean };
  limits?: {
    maxBufferSize?: number;
    maxStorageBufferBindingSize?: number;
    maxStorageBuffersPerShaderStage?: number;
  };
  requestDevice?: (desc?: { requiredFeatures?: string[] }) => Promise<WebGpuDeviceLike | null>;
}

export interface NavigatorGpuProbeLike {
  requestAdapter?: (options?: {
    powerPreference?: 'low-power' | 'high-performance';
  }) => Promise<WebGpuAdapterLike | null>;
}

export interface HwProbeEnvironment extends DeviceTierEnvironment {
  crossOriginIsolated?: boolean;
  hasSharedArrayBuffer?: boolean;
  hardwareConcurrency?: number;
  deviceMemoryGb?: number | null;
  gpu?: NavigatorGpuProbeLike | null;
  estimateStorage?: () => Promise<StorageEstimate>;
  /** Optional test hook overriding the low-level WGSL micro-probe execution. */
  runMicroProbe?: (adapter: WebGpuAdapterLike, useF16: boolean) => Promise<boolean>;
  nowMs?: number;
}

const GPU_BUFFER_USAGE_MAP_READ = 0x0001;
const GPU_BUFFER_USAGE_COPY_SRC = 0x0004;
const GPU_BUFFER_USAGE_COPY_DST = 0x0008;
const GPU_BUFFER_USAGE_STORAGE = 0x0080;
const GPU_MAP_MODE_READ = 0x0001;

const SOFTWARE_ADAPTER_REGEX =
  /swiftshader|llvmpipe|microsoft basic render|warp|software|lavapipe|angle.*swiftshader/i;

const VALID_TIERS = new Set<HardwareCapabilityTier>(['T0', 'T1', 'T2', 'T3']);
const VALID_DEMOTION_REASONS = new Set<HwDemotionReason>([
  'oom',
  'validation',
  'driver',
  'corrupt-output',
]);

/** Decodes an IEEE 754 binary16 bit pattern into a finite JS number (or NaN/Infinity). */
export function float16ToFloat32(bits: number): number {
  const sign = (bits & 0x8000) !== 0 ? -1 : 1;
  const exp = (bits >>> 10) & 0x1f;
  const frac = bits & 0x03ff;
  if (exp === 0) {
    return sign * Math.pow(2, -14) * (frac / 1024);
  }
  if (exp === 0x1f) {
    return frac === 0 ? sign * Infinity : Number.NaN;
  }
  return sign * Math.pow(2, exp - 15) * (1 + frac / 1024);
}

function cleanFingerprintPart(raw: string | undefined, maxLen = 48): string {
  if (!raw) return '';
  return raw
    .trim()
    .replace(/[\s|]+/g, ' ')
    .slice(0, maxLen);
}

export function buildEnvFingerprint(env?: {
  userAgent?: string;
  crossOriginIsolated?: boolean;
}): string {
  const ua =
    env?.userAgent ?? (typeof navigator !== 'undefined' ? navigator.userAgent || '' : '');
  const isolated =
    env?.crossOriginIsolated !== undefined
      ? env.crossOriginIsolated
      : typeof globalThis !== 'undefined' &&
        Boolean((globalThis as { crossOriginIsolated?: boolean }).crossOriginIsolated);
  return `v1|ua:${cleanFingerprintPart(ua, 110)}|coi:${isolated ? '1' : '0'}`;
}

export function buildBrowserDriverFingerprint(params: {
  userAgent?: string;
  crossOriginIsolated?: boolean;
  adapterInfo?: WebGpuAdapterInfoLike | null;
}): string {
  const envFp = buildEnvFingerprint({
    userAgent: params.userAgent,
    crossOriginIsolated: params.crossOriginIsolated,
  });
  const info = params.adapterInfo;
  if (!info) {
    return `${envFp}|gpu:none`;
  }
  const gpuTag = [
    cleanFingerprintPart(info.vendor, 24),
    cleanFingerprintPart(info.architecture, 24),
    cleanFingerprintPart(info.device, 24),
    cleanFingerprintPart(info.description, 32),
  ].join(':');
  return `${envFp}|gpu:${gpuTag}`;
}

async function resolveAdapterInfo(adapter: WebGpuAdapterLike): Promise<WebGpuAdapterInfoLike> {
  if (adapter.info && typeof adapter.info === 'object') {
    return adapter.info;
  }
  if (typeof adapter.requestAdapterInfo === 'function') {
    try {
      const info = await adapter.requestAdapterInfo();
      if (info && typeof info === 'object') return info;
    } catch {
      // Ignore info query errors
    }
  }
  return {};
}

function isSoftwareOrFallbackAdapter(
  adapter: WebGpuAdapterLike,
  info: WebGpuAdapterInfoLike,
): boolean {
  if (info.isFallbackAdapter === true || adapter.isFallbackAdapter === true) {
    return true;
  }
  const combined = `${info.vendor ?? ''} ${info.architecture ?? ''} ${info.device ?? ''} ${info.description ?? ''}`;
  return SOFTWARE_ADAPTER_REGEX.test(combined);
}

/**
 * Executes a ~30 ms WebGPU compute sanity micro-probe (FP16 when `useF16` is true, FP32 otherwise)
 * wrapped in `validation` and `out-of-memory` error scopes, verifying exact finite non-zero output.
 */
export async function runWebGpuSanityMicroProbe(
  adapter: WebGpuAdapterLike,
  useF16: boolean,
): Promise<boolean> {
  if (typeof adapter.requestDevice !== 'function') {
    return false;
  }

  let device: WebGpuDeviceLike | null = null;
  let inputBuf: WebGpuBufferLike | null = null;
  let outputBuf: WebGpuBufferLike | null = null;
  let readbackBuf: WebGpuBufferLike | null = null;

  try {
    device = await adapter.requestDevice(
      useF16 ? { requiredFeatures: ['shader-f16'] } : undefined,
    );
    if (
      !device ||
      typeof device.pushErrorScope !== 'function' ||
      typeof device.popErrorScope !== 'function' ||
      typeof device.createShaderModule !== 'function' ||
      typeof device.createBuffer !== 'function' ||
      typeof device.createBindGroup !== 'function' ||
      typeof device.createCommandEncoder !== 'function'
    ) {
      return false;
    }

    device.pushErrorScope('validation');
    device.pushErrorScope('out-of-memory');

    let passed = false;
    try {
      const wgsl = useF16
        ? `
enable f16;
@group(0) @binding(0) var<storage, read> inputBuf: array<f16>;
@group(0) @binding(1) var<storage, read_write> outputBuf: array<f16>;
@compute @workgroup_size(4)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let i = gid.x;
  if (i < 4u) {
    outputBuf[i] = inputBuf[i] * f16(2.0) + f16(1.0);
  }
}
`
        : `
@group(0) @binding(0) var<storage, read> inputBuf: array<f32>;
@group(0) @binding(1) var<storage, read_write> outputBuf: array<f32>;
@compute @workgroup_size(4)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let i = gid.x;
  if (i < 4u) {
    outputBuf[i] = inputBuf[i] * 2.0 + 1.0;
  }
}
`;

      const byteSize = useF16 ? 8 : 16; // 4 elements * (2 or 4 bytes)
      const module = device.createShaderModule({ code: wgsl });
      const pipeline =
        typeof device.createComputePipelineAsync === 'function'
          ? await device.createComputePipelineAsync({
              layout: 'auto',
              compute: { module, entryPoint: 'main' },
            })
          : typeof device.createComputePipeline === 'function'
            ? device.createComputePipeline({
                layout: 'auto',
                compute: { module, entryPoint: 'main' },
              })
            : null;
      if (!pipeline) return false;

      inputBuf = device.createBuffer({
        size: byteSize,
        usage: GPU_BUFFER_USAGE_STORAGE,
        mappedAtCreation: true,
      });
      const mapped = inputBuf.getMappedRange?.();
      if (!mapped) return false;
      if (useF16) {
        // Exact IEEE 754 binary16 representations of [1.0, 2.0, 3.0, 4.0]
        new Uint16Array(mapped).set([0x3c00, 0x4000, 0x4200, 0x4400]);
      } else {
        new Float32Array(mapped).set([1, 2, 3, 4]);
      }
      inputBuf.unmap?.();

      outputBuf = device.createBuffer({
        size: byteSize,
        usage: GPU_BUFFER_USAGE_STORAGE | GPU_BUFFER_USAGE_COPY_SRC,
      });
      readbackBuf = device.createBuffer({
        size: byteSize,
        usage: GPU_BUFFER_USAGE_COPY_DST | GPU_BUFFER_USAGE_MAP_READ,
      });

      const bindGroup = device.createBindGroup({
        layout: pipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: inputBuf } },
          { binding: 1, resource: { buffer: outputBuf } },
        ],
      });

      const encoder = device.createCommandEncoder();
      const pass = encoder.beginComputePass();
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, bindGroup);
      pass.dispatchWorkgroups(1);
      pass.end();
      encoder.copyBufferToBuffer(outputBuf, 0, readbackBuf, 0, byteSize);
      device.queue.submit([encoder.finish()]);
      if (typeof device.queue.onSubmittedWorkDone === 'function') {
        await device.queue.onSubmittedWorkDone();
      }

      if (typeof readbackBuf.mapAsync !== 'function') return false;
      await readbackBuf.mapAsync(GPU_MAP_MODE_READ);
      const outRange = readbackBuf.getMappedRange?.();
      if (!outRange) return false;

      const expected = [3, 5, 7, 9];
      const got = useF16
        ? Array.from(new Uint16Array(outRange.slice(0)), float16ToFloat32)
        : Array.from(new Float32Array(outRange.slice(0)));
      readbackBuf.unmap?.();

      if (got.length >= expected.length) {
        passed = expected.every(
          (exp, idx) =>
            Number.isFinite(got[idx]) &&
            got[idx] !== 0 &&
            Math.abs(got[idx] - exp) < 0.05,
        );
      }
    } finally {
      const oomErr = await device.popErrorScope().catch(() => ({ message: 'scope-error' }));
      const valErr = await device.popErrorScope().catch(() => ({ message: 'scope-error' }));
      if (oomErr || valErr) {
        passed = false;
      }
    }

    return passed;
  } catch {
    return false;
  } finally {
    try {
      inputBuf?.destroy?.();
    } catch {
      // Ignore cleanup errors
    }
    try {
      outputBuf?.destroy?.();
    } catch {
      // Ignore cleanup errors
    }
    try {
      readbackBuf?.destroy?.();
    } catch {
      // Ignore cleanup errors
    }
    try {
      device?.destroy?.();
    } catch {
      // Ignore cleanup errors
    }
  }
}

async function estimateFreeStorage(
  estimateFn?: () => Promise<StorageEstimate>,
): Promise<{ quotaBytes: number | null; freeBytes: number | null }> {
  const estimator =
    estimateFn ??
    (typeof navigator !== 'undefined' &&
    navigator.storage &&
    typeof navigator.storage.estimate === 'function'
      ? () => navigator.storage.estimate()
      : null);
  if (!estimator) {
    return { quotaBytes: null, freeBytes: null };
  }
  try {
    const est = await estimator();
    const quota =
      typeof est.quota === 'number' && Number.isFinite(est.quota) && est.quota > 0
        ? est.quota
        : null;
    const usage =
      typeof est.usage === 'number' && Number.isFinite(est.usage) && est.usage >= 0
        ? est.usage
        : 0;
    return {
      quotaBytes: quota,
      freeBytes: quota !== null ? Math.max(0, quota - usage) : null,
    };
  } catch {
    return { quotaBytes: null, freeBytes: null };
  }
}

/**
 * Best-effort persistent storage request called on first heavy model download (`>= 40 MB`).
 * Never throws or blocks download progress.
 */
export async function requestBestEffortPersistentStorage(): Promise<boolean> {
  try {
    if (
      typeof navigator !== 'undefined' &&
      navigator.storage &&
      typeof navigator.storage.persist === 'function'
    ) {
      return await navigator.storage.persist();
    }
  } catch {
    // Ignore permission or worker restrictions
  }
  return false;
}

/**
 * Silent 4-tier hardware capability profiler (`T0`–`T3`) safe for execution inside both
 * Dedicated Web Workers and Main Thread:
 * - `T0`: Mobile / iOS / Android phones & tight-quota mobile/tablet browsers -> WASM SIMD only
 * - `T1`: Desktop lacking verified non-fallback WebGPU adapter or failing limits/probe/quota -> WASM SIMD
 * - `T2`: Verified Desktop WebGPU adapter passing sanity compute probe + buffer/storage limits
 * - `T3`: Verified Desktop WebGPU Studio adapter with `shader-f16`, `maxBufferSize >= 1 GiB`,
 *         `maxStorageBufferBindingSize >= 256 MiB`, `maxStorageBuffersPerShaderStage >= 8`,
 *         `>= 3 GB` free storage, and passing FP16 compute micro-probe.
 */
export async function probeHardwareCapability(
  env?: HwProbeEnvironment,
): Promise<HardwareCapabilityProfile> {
  const nowMs = env?.nowMs ?? Date.now();
  const deviceTier = detectDeviceTier(env);
  const fullMix = detectFullMixCapability(env);
  const crossOriginIsolated =
    env?.crossOriginIsolated !== undefined
      ? env.crossOriginIsolated
      : typeof globalThis !== 'undefined' &&
        Boolean((globalThis as { crossOriginIsolated?: boolean }).crossOriginIsolated);

  const hardwareConcurrency =
    env?.hardwareConcurrency ??
    (typeof navigator !== 'undefined' && Number.isFinite(navigator.hardwareConcurrency)
      ? Math.max(1, Math.trunc(navigator.hardwareConcurrency))
      : 1);

  const deviceMemoryGb =
    env?.deviceMemoryGb !== undefined
      ? env.deviceMemoryGb
      : typeof navigator !== 'undefined' &&
          'deviceMemory' in navigator &&
          typeof (navigator as Navigator & { deviceMemory?: unknown }).deviceMemory === 'number'
        ? (navigator as Navigator & { deviceMemory: number }).deviceMemory
        : null;

  const { quotaBytes: storageQuotaBytes, freeBytes: storageFreeBytes } =
    await estimateFreeStorage(env?.estimateStorage);

  const envFingerprint = buildEnvFingerprint({
    userAgent: env?.userAgent,
    crossOriginIsolated,
  });

  const makeProfile = (
    overrides: Partial<HardwareCapabilityProfile> & {
      tier: HardwareCapabilityTier;
      backendTier: InferenceBackendTier;
      modelSizeTier: ModelSizeTier;
      separatorTier: DesktopSeparatorTier;
      fingerprint: string;
    },
  ): HardwareCapabilityProfile => ({
    version: HW_CAPABILITY_CACHE_VERSION,
    envFingerprint,
    hasWebGpu: false,
    hasShaderF16: false,
    isFallbackAdapter: false,
    maxBufferSize: 0,
    maxStorageBufferBindingSize: 0,
    maxStorageBuffersPerShaderStage: 0,
    crossOriginIsolated,
    hardwareConcurrency,
    deviceMemoryGb,
    storageQuotaBytes,
    storageFreeBytes,
    fp16ProbePassed: false,
    sanityProbePassed: false,
    probedAt: nowMs,
    demotions: {},
    ...overrides,
  });

  const maxTouchPoints =
    env?.maxTouchPoints ??
    (typeof navigator !== 'undefined' ? navigator.maxTouchPoints || 0 : 0);
  const viewportWidth =
    env?.viewportWidth ??
    (typeof window !== 'undefined' ? window.innerWidth : 1280);

  const isTightQuotaTablet =
    maxTouchPoints > 0 &&
    storageQuotaBytes !== null &&
    storageQuotaBytes < MIN_T2_FREE_STORAGE_BYTES;

  // T0: Strictly cap all iOS/Android phones & tight-quota mobile/tablet browsers at WASM SIMD
  // (protects against iOS WebKit jetsam OOMs even on Safari 26 with navigator.gpu).
  if (deviceTier.isIosDevice || deviceTier.isMobileOrTouch || isTightQuotaTablet) {
    return makeProfile({
      tier: 'T0',
      backendTier: 'wasm',
      modelSizeTier: 'mobile',
      separatorTier: 'standard',
      fingerprint: buildBrowserDriverFingerprint({
        userAgent: env?.userAgent,
        crossOriginIsolated,
        adapterInfo: null,
      }),
    });
  }

  // Desktop Safari stays on T1 WASM SIMD (avoids WebKit WebGPU ORT JSEP instabilities)
  if (deviceTier.isSafariOrWebKit) {
    return makeProfile({
      tier: 'T1',
      backendTier: 'wasm',
      modelSizeTier: 'desktop',
      separatorTier: 'standard',
      fingerprint: buildBrowserDriverFingerprint({
        userAgent: env?.userAgent,
        crossOriginIsolated,
        adapterInfo: null,
      }),
    });
  }

  const gpu =
    env?.gpu !== undefined
      ? env.gpu
      : typeof navigator !== 'undefined'
        ? ((navigator as Navigator & { gpu?: NavigatorGpuProbeLike }).gpu ?? null)
        : null;

  if (!gpu || typeof gpu.requestAdapter !== 'function') {
    return makeProfile({
      tier: 'T1',
      backendTier: 'wasm',
      modelSizeTier: 'desktop',
      separatorTier: 'standard',
      fingerprint: buildBrowserDriverFingerprint({
        userAgent: env?.userAgent,
        crossOriginIsolated,
        adapterInfo: null,
      }),
    });
  }

  let adapter: WebGpuAdapterLike | null = null;
  try {
    adapter = await gpu.requestAdapter({ powerPreference: 'high-performance' });
  } catch {
    adapter = null;
  }

  if (!adapter) {
    return makeProfile({
      tier: 'T1',
      backendTier: 'wasm',
      modelSizeTier: 'desktop',
      separatorTier: 'standard',
      fingerprint: buildBrowserDriverFingerprint({
        userAgent: env?.userAgent,
        crossOriginIsolated,
        adapterInfo: null,
      }),
    });
  }

  const adapterInfo = await resolveAdapterInfo(adapter);
  const fingerprint = buildBrowserDriverFingerprint({
    userAgent: env?.userAgent,
    crossOriginIsolated,
    adapterInfo,
  });

  const isFallback = isSoftwareOrFallbackAdapter(adapter, adapterInfo);
  const hasShaderF16 = Boolean(adapter.features && adapter.features.has('shader-f16'));
  const maxBufferSize = Number(adapter.limits?.maxBufferSize ?? 0);
  const maxStorageBufferBindingSize = Number(adapter.limits?.maxStorageBufferBindingSize ?? 0);
  const maxStorageBuffersPerShaderStage = Number(
    adapter.limits?.maxStorageBuffersPerShaderStage ?? 0,
  );

  // Reject software/fallback adapters (SwiftShader, WARP, llvmpipe) immediately -> T1
  if (isFallback) {
    return makeProfile({
      tier: 'T1',
      backendTier: 'wasm',
      modelSizeTier: 'desktop',
      separatorTier: 'standard',
      fingerprint,
      hasWebGpu: true,
      hasShaderF16,
      isFallbackAdapter: true,
      maxBufferSize,
      maxStorageBufferBindingSize,
      maxStorageBuffersPerShaderStage,
    });
  }

  const meetsT2Limits =
    maxBufferSize >= MIN_T2_MAX_BUFFER_BYTES &&
    maxStorageBufferBindingSize >= MIN_T2_MAX_STORAGE_BUFFER_BINDING_BYTES &&
    maxStorageBuffersPerShaderStage >= MIN_T2_MAX_STORAGE_BUFFERS &&
    (storageFreeBytes === null || storageFreeBytes >= MIN_T2_FREE_STORAGE_BYTES);

  if (!meetsT2Limits) {
    return makeProfile({
      tier: 'T1',
      backendTier: 'wasm',
      modelSizeTier: 'desktop',
      separatorTier: 'standard',
      fingerprint,
      hasWebGpu: true,
      hasShaderF16,
      isFallbackAdapter: false,
      maxBufferSize,
      maxStorageBufferBindingSize,
      maxStorageBuffersPerShaderStage,
    });
  }

  const probeRunner = env?.runMicroProbe ?? runWebGpuSanityMicroProbe;
  let fp16ProbePassed = false;
  let sanityProbePassed = false;

  if (hasShaderF16) {
    fp16ProbePassed = await probeRunner(adapter, true);
    sanityProbePassed = fp16ProbePassed || (await probeRunner(adapter, false));
  } else {
    sanityProbePassed = await probeRunner(adapter, false);
  }

  if (!sanityProbePassed) {
    return makeProfile({
      tier: 'T1',
      backendTier: 'wasm',
      modelSizeTier: 'desktop',
      separatorTier: 'standard',
      fingerprint,
      hasWebGpu: true,
      hasShaderF16,
      isFallbackAdapter: false,
      maxBufferSize,
      maxStorageBufferBindingSize,
      maxStorageBuffersPerShaderStage,
      fp16ProbePassed: false,
      sanityProbePassed: false,
    });
  }

  const hasEnoughRamForHighGpu =
    deviceMemoryGb === null ||
    !Number.isFinite(deviceMemoryGb) ||
    deviceMemoryGb <= 0 ||
    deviceMemoryGb >= MIN_HIGH_GPU_SEPARATOR_MEMORY_GB;

  const separatorTier: DesktopSeparatorTier =
    fullMix.supported && hasEnoughRamForHighGpu && viewportWidth >= 768 ? 'high-gpu' : 'standard';

  const meetsT3 =
    hasShaderF16 &&
    fp16ProbePassed &&
    maxBufferSize >= MIN_T3_MAX_BUFFER_BYTES &&
    maxStorageBufferBindingSize >= MIN_T3_MAX_STORAGE_BUFFER_BINDING_BYTES &&
    maxStorageBuffersPerShaderStage >= MIN_T3_MAX_STORAGE_BUFFERS &&
    storageFreeBytes !== null &&
    storageFreeBytes >= MIN_T3_FREE_STORAGE_BYTES;

  return makeProfile({
    tier: meetsT3 ? 'T3' : 'T2',
    backendTier: 'webgpu',
    modelSizeTier: 'desktop',
    separatorTier,
    fingerprint,
    hasWebGpu: true,
    hasShaderF16,
    isFallbackAdapter: false,
    maxBufferSize,
    maxStorageBufferBindingSize,
    maxStorageBuffersPerShaderStage,
    fp16ProbePassed,
    sanityProbePassed: true,
  });
}

function sanitizeDemotions(raw: unknown): Record<string, HwDemotionEntry> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const entries: HwDemotionEntry[] = [];
  for (const [key, val] of Object.entries(raw as Record<string, unknown>)) {
    if (!key || key.length > 64 || !val || typeof val !== 'object' || Array.isArray(val)) continue;
    const rec = val as Record<string, unknown>;
    const reason =
      typeof rec.reason === 'string' && VALID_DEMOTION_REASONS.has(rec.reason as HwDemotionReason)
        ? (rec.reason as HwDemotionReason)
        : 'driver';
    const demotedAt =
      typeof rec.demotedAt === 'number' && Number.isFinite(rec.demotedAt) ? rec.demotedAt : 0;
    entries.push({ modelKey: key, reason, demotedAt });
  }
  entries.sort((a, b) => b.demotedAt - a.demotedAt);
  const bounded: Record<string, HwDemotionEntry> = {};
  for (const item of entries.slice(0, MAX_HW_DEMOTION_ENTRIES)) {
    bounded[item.modelKey] = item;
  }
  return bounded;
}

export function sanitizeHardwareCapabilityProfile(
  raw: unknown,
): HardwareCapabilityProfile | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  if (r.version !== HW_CAPABILITY_CACHE_VERSION) return null;
  if (typeof r.fingerprint !== 'string' || !r.fingerprint.trim() || r.fingerprint.length > 260) {
    return null;
  }
  if (typeof r.tier !== 'string' || !VALID_TIERS.has(r.tier as HardwareCapabilityTier)) {
    return null;
  }
  const tier = r.tier as HardwareCapabilityTier;
  const demotions = sanitizeDemotions(r.demotions);
  const globallyDemoted = Boolean(demotions['*']);
  const backendTier: InferenceBackendTier =
    tier === 'T0' || tier === 'T1' || globallyDemoted ? 'wasm' : 'webgpu';
  const modelSizeTier: ModelSizeTier = tier === 'T0' ? 'mobile' : 'desktop';
  const separatorTier: DesktopSeparatorTier =
    backendTier === 'webgpu' && r.separatorTier === 'high-gpu' ? 'high-gpu' : 'standard';

  return {
    version: HW_CAPABILITY_CACHE_VERSION,
    fingerprint: r.fingerprint.trim(),
    envFingerprint:
      typeof r.envFingerprint === 'string' && r.envFingerprint.length <= 200
        ? r.envFingerprint
        : '',
    tier,
    backendTier,
    modelSizeTier,
    separatorTier,
    hasWebGpu: r.hasWebGpu === true,
    hasShaderF16: r.hasShaderF16 === true,
    isFallbackAdapter: r.isFallbackAdapter === true,
    maxBufferSize: typeof r.maxBufferSize === 'number' && Number.isFinite(r.maxBufferSize) ? Math.max(0, r.maxBufferSize) : 0,
    maxStorageBufferBindingSize:
      typeof r.maxStorageBufferBindingSize === 'number' &&
      Number.isFinite(r.maxStorageBufferBindingSize)
        ? Math.max(0, r.maxStorageBufferBindingSize)
        : 0,
    maxStorageBuffersPerShaderStage:
      typeof r.maxStorageBuffersPerShaderStage === 'number' &&
      Number.isFinite(r.maxStorageBuffersPerShaderStage)
        ? Math.max(0, r.maxStorageBuffersPerShaderStage)
        : 0,
    crossOriginIsolated: r.crossOriginIsolated === true,
    hardwareConcurrency:
      typeof r.hardwareConcurrency === 'number' && Number.isFinite(r.hardwareConcurrency)
        ? Math.max(1, Math.trunc(r.hardwareConcurrency))
        : 1,
    deviceMemoryGb:
      typeof r.deviceMemoryGb === 'number' && Number.isFinite(r.deviceMemoryGb)
        ? r.deviceMemoryGb
        : null,
    storageQuotaBytes:
      typeof r.storageQuotaBytes === 'number' && Number.isFinite(r.storageQuotaBytes)
        ? r.storageQuotaBytes
        : null,
    storageFreeBytes:
      typeof r.storageFreeBytes === 'number' && Number.isFinite(r.storageFreeBytes)
        ? r.storageFreeBytes
        : null,
    fp16ProbePassed: r.fp16ProbePassed === true,
    sanityProbePassed: r.sanityProbePassed === true,
    probedAt: typeof r.probedAt === 'number' && Number.isFinite(r.probedAt) ? r.probedAt : 0,
    demotions,
  };
}

function resolveStorage(storage?: Storage | null): Storage | null {
  if (storage !== undefined) return storage;
  if (typeof window !== 'undefined') {
    try {
      return window.localStorage;
    } catch {
      return null;
    }
  }
  return null;
}

export function readHardwareCapabilityCache(options?: {
  storage?: Storage | null;
  expectedEnvFingerprint?: string;
  expectedFingerprint?: string;
  nowMs?: number;
}): HardwareCapabilityProfile | null {
  const target = resolveStorage(options?.storage);
  if (!target) return null;

  try {
    const raw = target.getItem(HW_CAPABILITY_CACHE_KEY);
    if (!raw || raw.length > MAX_HW_CAPABILITY_CACHE_CHARS) return null;
    const parsed = sanitizeHardwareCapabilityProfile(JSON.parse(raw));
    if (!parsed) return null;

    const nowMs = options?.nowMs ?? Date.now();
    if (parsed.probedAt > 0 && nowMs - parsed.probedAt > HW_CAPABILITY_CACHE_TTL_MS) {
      return null;
    }
    if (
      options?.expectedEnvFingerprint &&
      parsed.envFingerprint !== options.expectedEnvFingerprint
    ) {
      return null;
    }
    if (options?.expectedFingerprint && parsed.fingerprint !== options.expectedFingerprint) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function writeHardwareCapabilityCache(
  profile: HardwareCapabilityProfile,
  storage?: Storage | null,
): HardwareCapabilityProfile {
  const clean = sanitizeHardwareCapabilityProfile(profile) ?? profile;
  const target = resolveStorage(storage);
  if (!target) return clean;
  try {
    const serialized = JSON.stringify(clean);
    if (serialized.length <= MAX_HW_CAPABILITY_CACHE_CHARS) {
      target.setItem(HW_CAPABILITY_CACHE_KEY, serialized);
    }
  } catch {
    // Ignore quota / private-mode storage failures cleanly
  }
  return clean;
}

export function isModelDemoted(
  profile: HardwareCapabilityProfile | null | undefined,
  modelKey: string,
): boolean {
  if (!profile) return false;
  return Boolean(profile.demotions['*'] || profile.demotions[modelKey]);
}

export function resolveEffectiveBackendForModel(
  profile: HardwareCapabilityProfile | null | undefined,
  modelKey: string,
): InferenceBackendTier {
  if (!profile || profile.backendTier !== 'webgpu') return 'wasm';
  return isModelDemoted(profile, modelKey) ? 'wasm' : 'webgpu';
}

export function getDemotedModelKeys(
  profile: HardwareCapabilityProfile | null | undefined,
): string[] {
  if (!profile) return [];
  return Object.keys(profile.demotions);
}

export function resolveEffectiveSeparatorTier(
  profile: HardwareCapabilityProfile | null | undefined,
  recordingMode: 'solo' | 'full-mix',
): DesktopSeparatorTier {
  if (recordingMode !== 'full-mix' || !profile) return 'standard';
  if (profile.separatorTier !== 'high-gpu') return 'standard';
  if (isModelDemoted(profile, 'stem_bs_roformer_6s')) return 'standard';
  return 'high-gpu';
}

/**
 * Records a persistent per-model/driver WebGPU demotion latch into `whipleash:hwCapabilityCache`
 * so subsequent runs on the same browser/driver immediately skip WebGPU for the faulted model.
 */
export function recordModelDemotion(options: {
  modelKey: string;
  reason: HwDemotionReason;
  profile?: HardwareCapabilityProfile | null;
  storage?: Storage | null;
  nowMs?: number;
}): HardwareCapabilityProfile | null {
  const { modelKey, reason } = options;
  const nowMs = options.nowMs ?? Date.now();
  const base =
    options.profile ??
    readHardwareCapabilityCache({ storage: options.storage, nowMs });
  if (!base) return null;

  const nextDemotions: Record<string, HwDemotionEntry> = {
    ...base.demotions,
    [modelKey]: {
      modelKey,
      reason,
      demotedAt: nowMs,
    },
  };

  const updated: HardwareCapabilityProfile = {
    ...base,
    demotions: sanitizeDemotions(nextDemotions),
    ...(modelKey === '*' ? { backendTier: 'wasm', separatorTier: 'standard' } : {}),
    ...(modelKey === 'stem_bs_roformer_6s' ? { separatorTier: 'standard' } : {}),
  };

  return writeHardwareCapabilityCache(updated, options.storage);
}
