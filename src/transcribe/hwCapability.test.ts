import { describe, expect, it, vi } from 'vitest';
import {
  HW_CAPABILITY_CACHE_KEY,
  HW_CAPABILITY_CACHE_TTL_MS,
  MIN_T3_FREE_STORAGE_BYTES,
  MIN_T3_MAX_BUFFER_BYTES,
  buildEnvFingerprint,
  float16ToFloat32,
  getDemotedModelKeys,
  isModelDemoted,
  probeHardwareCapability,
  readHardwareCapabilityCache,
  recordModelDemotion,
  resolveEffectiveBackendForModel,
  resolveEffectiveSeparatorTier,
  runWebGpuSanityMicroProbe,
  writeHardwareCapabilityCache,
  type WebGpuAdapterLike,
  type WebGpuDeviceLike,
} from './hwCapability';
import {
  WebGpuInferenceFaultError,
  assertValidWebGpuFloatOutput,
  buildWebGpuSessionOptions,
  classifyWebGpuFaultReason,
  runWithWebGpuErrorScopes,
} from './engine/webgpuRuntime';

function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key: string) {
      return map.has(key) ? map.get(key)! : null;
    },
    key(index: number) {
      return Array.from(map.keys())[index] ?? null;
    },
    removeItem(key: string) {
      map.delete(key);
    },
    setItem(key: string, value: string) {
      map.set(key, value);
    },
  };
}

function createMockGpuDevice(options: {
  useF16: boolean;
  outputBits?: number[];
  outputFloats?: number[];
  validationError?: string;
  oomError?: string;
}): { device: WebGpuDeviceLike; destroyedBuffers: number; deviceDestroyed: boolean } {
  const scopes: string[] = [];
  const state = { destroyedBuffers: 0, deviceDestroyed: false };
  const buffers: Array<{ buf: ArrayBuffer; usage: number }> = [];

  const device: WebGpuDeviceLike = {
    pushErrorScope(filter) {
      scopes.push(filter);
    },
    async popErrorScope() {
      const top = scopes.pop();
      if (top === 'validation' && options.validationError) {
        return { message: options.validationError };
      }
      if (top === 'out-of-memory' && options.oomError) {
        return { message: options.oomError };
      }
      return null;
    },
    createShaderModule() {
      return {};
    },
    async createComputePipelineAsync() {
      return { getBindGroupLayout: () => ({}) };
    },
    createBuffer(desc) {
      const raw = new ArrayBuffer(desc.size);
      const entry = { buf: raw, usage: desc.usage };
      buffers.push(entry);
      return {
        getMappedRange() {
          // If this is the readback buffer (MAP_READ = 0x1), populate expected or faulted values
          if ((desc.usage & 0x0001) !== 0) {
            if (options.useF16) {
              // Exact f16 [3.0, 5.0, 7.0, 9.0] = [0x4200, 0x4500, 0x4700, 0x4880]
              new Uint16Array(raw).set(options.outputBits ?? [0x4200, 0x4500, 0x4700, 0x4880]);
            } else {
              new Float32Array(raw).set(options.outputFloats ?? [3, 5, 7, 9]);
            }
          }
          return raw;
        },
        unmap() {},
        async mapAsync() {},
        destroy() {
          state.destroyedBuffers += 1;
        },
      };
    },
    createBindGroup() {
      return {};
    },
    createCommandEncoder() {
      return {
        beginComputePass() {
          return {
            setPipeline() {},
            setBindGroup() {},
            dispatchWorkgroups() {},
            end() {},
          };
        },
        copyBufferToBuffer() {},
        finish() {
          return {};
        },
      };
    },
    queue: {
      submit() {},
      async onSubmittedWorkDone() {},
    },
    destroy() {
      state.deviceDestroyed = true;
    },
  };

  return {
    device,
    get destroyedBuffers() {
      return state.destroyedBuffers;
    },
    get deviceDestroyed() {
      return state.deviceDestroyed;
    },
  };
}

const DESKTOP_CHROME_BASE = {
  userAgent:
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36',
  platform: 'Win32',
  maxTouchPoints: 0,
  viewportWidth: 1440,
  coarsePointer: false,
  crossOriginIsolated: true,
  hasSharedArrayBuffer: true,
  hardwareConcurrency: 8,
  deviceMemoryGb: 8,
};

describe('Engine V4 4-Tier Hardware Capability Profiler (T0-T3)', () => {
  it('T0: caps iOS/Safari 26 and Android mobile strictly at WASM SIMD even when navigator.gpu exists', async () => {
    const requestAdapter = vi.fn();
    const iosProfile = await probeHardwareCapability({
      userAgent:
        'Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1',
      platform: 'iPhone',
      maxTouchPoints: 5,
      viewportWidth: 390,
      coarsePointer: true,
      crossOriginIsolated: true,
      hasSharedArrayBuffer: true,
      gpu: { requestAdapter },
      estimateStorage: async () => ({ quota: 10_000_000_000, usage: 0 }),
    });

    expect(iosProfile.tier).toBe('T0');
    expect(iosProfile.backendTier).toBe('wasm');
    expect(iosProfile.modelSizeTier).toBe('mobile');
    expect(iosProfile.separatorTier).toBe('standard');
    expect(requestAdapter).not.toHaveBeenCalled();

    const androidProfile = await probeHardwareCapability({
      userAgent:
        'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Mobile Safari/537.36',
      platform: 'Linux armv8l',
      maxTouchPoints: 5,
      viewportWidth: 412,
      coarsePointer: true,
      gpu: { requestAdapter },
    });
    expect(androidProfile.tier).toBe('T0');
    expect(androidProfile.backendTier).toBe('wasm');
    expect(requestAdapter).not.toHaveBeenCalled();
  });

  it('T1: rejects software/fallback WebGPU adapters (SwiftShader) and classifies no-WebGPU desktop as T1 WASM', async () => {
    const noGpuProfile = await probeHardwareCapability({
      ...DESKTOP_CHROME_BASE,
      gpu: null,
      estimateStorage: async () => ({ quota: 8_000_000_000, usage: 0 }),
    });
    expect(noGpuProfile.tier).toBe('T1');
    expect(noGpuProfile.backendTier).toBe('wasm');
    expect(noGpuProfile.modelSizeTier).toBe('desktop');
    expect(noGpuProfile.separatorTier).toBe('standard');

    const fallbackAdapter: WebGpuAdapterLike = {
      info: { vendor: 'google', architecture: 'swiftshader', isFallbackAdapter: true },
      features: { has: () => true },
      limits: {
        maxBufferSize: 2 * MIN_T3_MAX_BUFFER_BYTES,
        maxStorageBufferBindingSize: MIN_T3_MAX_BUFFER_BYTES,
        maxStorageBuffersPerShaderStage: 16,
      },
    };
    const fallbackProfile = await probeHardwareCapability({
      ...DESKTOP_CHROME_BASE,
      gpu: { requestAdapter: async () => fallbackAdapter },
      estimateStorage: async () => ({ quota: 8_000_000_000, usage: 0 }),
    });
    expect(fallbackProfile.tier).toBe('T1');
    expect(fallbackProfile.isFallbackAdapter).toBe(true);
    expect(fallbackProfile.backendTier).toBe('wasm');
    expect(fallbackProfile.separatorTier).toBe('standard');
  });

  it('T2: classifies verified desktop WebGPU adapter lacking shader-f16 or >= 3 GB quota as T2 WebGPU Standard', async () => {
    const adapterNoF16: WebGpuAdapterLike = {
      info: { vendor: 'intel', architecture: 'gen-12lp', isFallbackAdapter: false },
      features: { has: (f) => f !== 'shader-f16' },
      limits: {
        maxBufferSize: 512 * 1024 * 1024,
        maxStorageBufferBindingSize: 256 * 1024 * 1024,
        maxStorageBuffersPerShaderStage: 8,
      },
      requestDevice: async () => createMockGpuDevice({ useF16: false }).device,
    };

    const t2Profile = await probeHardwareCapability({
      ...DESKTOP_CHROME_BASE,
      gpu: { requestAdapter: async () => adapterNoF16 },
      estimateStorage: async () => ({ quota: 4_000_000_000, usage: 0 }),
    });
    expect(t2Profile.tier).toBe('T2');
    expect(t2Profile.backendTier).toBe('webgpu');
    expect(t2Profile.hasShaderF16).toBe(false);
    expect(t2Profile.sanityProbePassed).toBe(true);
    expect(t2Profile.separatorTier).toBe('high-gpu');

    // Adapter WITH shader-f16 + 2 GB buffer but < 3 GB free storage stays at T2 (not T3)
    const adapterTightDisk: WebGpuAdapterLike = {
      info: { vendor: 'amd', architecture: 'rdna-2', isFallbackAdapter: false },
      features: { has: (f) => f === 'shader-f16' },
      limits: {
        maxBufferSize: 2 * MIN_T3_MAX_BUFFER_BYTES,
        maxStorageBufferBindingSize: MIN_T3_MAX_BUFFER_BYTES,
        maxStorageBuffersPerShaderStage: 16,
      },
      requestDevice: async () => createMockGpuDevice({ useF16: true }).device,
    };
    const t2LowDisk = await probeHardwareCapability({
      ...DESKTOP_CHROME_BASE,
      gpu: { requestAdapter: async () => adapterTightDisk },
      estimateStorage: async () => ({ quota: 2_000_000_000, usage: 500_000_000 }),
    });
    expect(t2LowDisk.tier).toBe('T2');
    expect(t2LowDisk.backendTier).toBe('webgpu');
    expect(t2LowDisk.fp16ProbePassed).toBe(true);
  });

  it('T3: classifies verified Desktop WebGPU Studio adapter with shader-f16, >= 1 GiB buffer, >= 3 GB free storage, and passing FP16 compute micro-probe', async () => {
    const mockGpu = createMockGpuDevice({ useF16: true });
    const studioAdapter: WebGpuAdapterLike = {
      info: { vendor: 'amd', architecture: 'rdna-1', isFallbackAdapter: false },
      features: { has: (f) => f === 'shader-f16' },
      limits: {
        maxBufferSize: 2 * MIN_T3_MAX_BUFFER_BYTES,
        maxStorageBufferBindingSize: MIN_T3_MAX_BUFFER_BYTES,
        maxStorageBuffersPerShaderStage: 16,
      },
      requestDevice: async () => mockGpu.device,
    };

    const t3Profile = await probeHardwareCapability({
      ...DESKTOP_CHROME_BASE,
      gpu: { requestAdapter: async () => studioAdapter },
      estimateStorage: async () => ({ quota: MIN_T3_FREE_STORAGE_BYTES + 1_000_000_000, usage: 100_000_000 }),
    });

    expect(t3Profile.tier).toBe('T3');
    expect(t3Profile.backendTier).toBe('webgpu');
    expect(t3Profile.hasShaderF16).toBe(true);
    expect(t3Profile.fp16ProbePassed).toBe(true);
    expect(t3Profile.sanityProbePassed).toBe(true);
    expect(t3Profile.separatorTier).toBe('high-gpu');
    expect(mockGpu.destroyedBuffers).toBe(3);
    expect(mockGpu.deviceDestroyed).toBe(true);
  });

  it('demotes to T1 when WebGPU micro-probe fails validation, out-of-memory, or outputs NaN/zeros', async () => {
    expect(float16ToFloat32(0x3c00)).toBe(1);
    expect(float16ToFloat32(0x4200)).toBe(3);
    expect(Number.isNaN(float16ToFloat32(0x7e00))).toBe(true);

    const oomAdapter: WebGpuAdapterLike = {
      info: { vendor: 'nvidia', architecture: 'ampere', isFallbackAdapter: false },
      features: { has: () => true },
      limits: {
        maxBufferSize: MIN_T3_MAX_BUFFER_BYTES,
        maxStorageBufferBindingSize: MIN_T3_MAX_BUFFER_BYTES,
        maxStorageBuffersPerShaderStage: 16,
      },
      requestDevice: async () => createMockGpuDevice({ useF16: true, oomError: 'OOM' }).device,
    };
    expect(await runWebGpuSanityMicroProbe(oomAdapter, true)).toBe(false);

    const nanAdapter: WebGpuAdapterLike = {
      info: { vendor: 'nvidia', architecture: 'ampere', isFallbackAdapter: false },
      features: { has: () => true },
      limits: {
        maxBufferSize: MIN_T3_MAX_BUFFER_BYTES,
        maxStorageBufferBindingSize: MIN_T3_MAX_BUFFER_BYTES,
        maxStorageBuffersPerShaderStage: 16,
      },
      requestDevice: async () =>
        createMockGpuDevice({ useF16: true, outputBits: [0x7e00, 0x0000, 0x0000, 0x0000] }).device,
    };
    const demoted = await probeHardwareCapability({
      ...DESKTOP_CHROME_BASE,
      gpu: { requestAdapter: async () => nanAdapter },
      estimateStorage: async () => ({ quota: 6_000_000_000, usage: 0 }),
    });
    expect(demoted.tier).toBe('T1');
    expect(demoted.backendTier).toBe('wasm');
    expect(demoted.fp16ProbePassed).toBe(false);
  });

  it('persists bounded whipleash:hwCapabilityCache, invalidates on fingerprint/TTL change, and latches per-model auto-demotions', async () => {
    const storage = createMemoryStorage();
    const now = 1_700_000_000_000;
    const t3 = await probeHardwareCapability({
      ...DESKTOP_CHROME_BASE,
      nowMs: now,
      gpu: {
        requestAdapter: async () => ({
          info: { vendor: 'amd', architecture: 'rdna-1', isFallbackAdapter: false },
          features: { has: () => true },
          limits: {
            maxBufferSize: 2 * MIN_T3_MAX_BUFFER_BYTES,
            maxStorageBufferBindingSize: MIN_T3_MAX_BUFFER_BYTES,
            maxStorageBuffersPerShaderStage: 16,
          },
          requestDevice: async () => createMockGpuDevice({ useF16: true }).device,
        }),
      },
      estimateStorage: async () => ({ quota: 6_000_000_000, usage: 0 }),
    });

    writeHardwareCapabilityCache(t3, storage);
    expect(storage.getItem(HW_CAPABILITY_CACHE_KEY)).not.toBeNull();

    const envFp = buildEnvFingerprint({
      userAgent: DESKTOP_CHROME_BASE.userAgent,
      crossOriginIsolated: true,
    });
    const hit = readHardwareCapabilityCache({ storage, expectedEnvFingerprint: envFp, nowMs: now + 1000 });
    expect(hit?.tier).toBe('T3');

    // Invalidates on browser/env fingerprint mismatch or TTL expiration
    expect(
      readHardwareCapabilityCache({
        storage,
        expectedEnvFingerprint: 'v1|ua:Firefox/140|coi:1',
        nowMs: now + 1000,
      }),
    ).toBeNull();
    expect(
      readHardwareCapabilityCache({
        storage,
        expectedEnvFingerprint: envFp,
        nowMs: now + HW_CAPABILITY_CACHE_TTL_MS + 1,
      }),
    ).toBeNull();

    // Auto-demotion latch persists per-model and flips effective backend to WASM
    expect(resolveEffectiveBackendForModel(hit, 'transkun_model')).toBe('webgpu');
    const demoted = recordModelDemotion({
      modelKey: 'transkun_model',
      reason: 'oom',
      profile: hit,
      storage,
      nowMs: now + 2000,
    });
    expect(isModelDemoted(demoted, 'transkun_model')).toBe(true);
    expect(resolveEffectiveBackendForModel(demoted, 'transkun_model')).toBe('wasm');
    expect(resolveEffectiveBackendForModel(demoted, 'guitab_e25')).toBe('webgpu');
    expect(getDemotedModelKeys(demoted)).toEqual(['transkun_model']);

    // Demoting BS-RoFormer switches separatorTier to standard cleanly
    expect(resolveEffectiveSeparatorTier(demoted, 'full-mix')).toBe('high-gpu');
    const sepDemoted = recordModelDemotion({
      modelKey: 'stem_bs_roformer_6s',
      reason: 'validation',
      profile: demoted,
      storage,
      nowMs: now + 3000,
    });
    expect(resolveEffectiveSeparatorTier(sepDemoted, 'full-mix')).toBe('standard');
  });

  it('catches WebGPU validation/OOM scopes and NaN/all-zero tensor corruption in webgpuRuntime', async () => {
    const gpuOpts = buildWebGpuSessionOptions({
      enableGraphCapture: true,
      hasExternalGpuIoBuffers: false,
    });
    expect(gpuOpts.preferredOutputLocation).toBe('gpu-buffer');
    expect(gpuOpts.enableGraphCapture).toBeUndefined();

    const gcOpts = buildWebGpuSessionOptions({
      enableGraphCapture: true,
      hasExternalGpuIoBuffers: true,
    });
    expect(gcOpts.enableGraphCapture).toBe(true);

    const scopes: string[] = [];
    const fakeOrt = {
      env: {
        webgpu: {
          device: {
            pushErrorScope: (f: string) => scopes.push(f),
            popErrorScope: async () => {
              const f = scopes.pop();
              return f === 'out-of-memory' ? { message: 'GPU out of memory' } : null;
            },
          },
        },
      },
    };

    await expect(runWithWebGpuErrorScopes(fakeOrt, async () => 42)).rejects.toSatisfy(
      (err: unknown) => err instanceof WebGpuInferenceFaultError && err.reason === 'oom',
    );

    expect(() =>
      assertValidWebGpuFloatOutput(new Float32Array([1, Number.NaN, 2]), 'test'),
    ).toThrow(WebGpuInferenceFaultError);
    expect(() =>
      assertValidWebGpuFloatOutput(new Float32Array(256), 'test', { requireNonZero: true }),
    ).toThrow(WebGpuInferenceFaultError);
    expect(() =>
      assertValidWebGpuFloatOutput(new Float32Array([0.1, -0.5, 2.3]), 'test', {
        requireNonZero: true,
      }),
    ).not.toThrow();

    expect(classifyWebGpuFaultReason(new Error('Validation error in WGSL'))).toBe('validation');
    expect(classifyWebGpuFaultReason(new Error('Device lost'))).toBe('driver');
  });
});
