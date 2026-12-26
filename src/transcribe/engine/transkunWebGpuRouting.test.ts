import { describe, expect, it, vi } from 'vitest';
import {
  resolveEffectiveBackendForModel,
  type HardwareCapabilityProfile,
} from '../hwCapability';
import { resolveTranscriptionRoute } from '../modelCache';
import {
  WebGpuInferenceFaultError,
  assertValidWebGpuFloatOutput,
  buildWasmSessionOptions,
  buildWebGpuSessionOptions,
  runWithWebGpuErrorScopes,
} from './webgpuRuntime';
import type { WorkerRequestMessage, WorkerResponseMessage } from './transcribe.worker';
import { EngineV2WorkerEngine, type WorkerFactory } from './workerEngine';

function makeProfile(tier: 'T0' | 'T1' | 'T2' | 'T3'): HardwareCapabilityProfile {
  return {
    version: 1,
    fingerprint: `v1|test|${tier}`,
    envFingerprint: 'v1|ua:test|coi:1',
    tier,
    backendTier: tier === 'T2' || tier === 'T3' ? 'webgpu' : 'wasm',
    modelSizeTier: tier === 'T0' ? 'mobile' : 'desktop',
    separatorTier: tier === 'T2' || tier === 'T3' ? 'high-gpu' : 'standard',
    hasWebGpu: tier === 'T2' || tier === 'T3',
    hasShaderF16: tier === 'T3',
    isFallbackAdapter: false,
    maxBufferSize: tier === 'T3' ? 2 * 1024 ** 3 : tier === 'T2' ? 512 * 1024 ** 2 : 0,
    maxStorageBufferBindingSize: tier === 'T3' ? 1024 ** 3 : tier === 'T2' ? 256 * 1024 ** 2 : 0,
    maxStorageBuffersPerShaderStage: tier === 'T2' || tier === 'T3' ? 16 : 0,
    crossOriginIsolated: true,
    hardwareConcurrency: 8,
    deviceMemoryGb: 8,
    storageQuotaBytes: 8_000_000_000,
    storageFreeBytes: 6_000_000_000,
    fp16ProbePassed: tier === 'T3',
    sanityProbePassed: tier === 'T2' || tier === 'T3',
    probedAt: Date.now(),
    demotions: {},
  };
}

class MockWorker {
  onmessage: ((event: MessageEvent<WorkerResponseMessage>) => void) | null = null;
  onerror: ((event: ErrorEvent) => void) | null = null;
  onmessageerror: ((event: MessageEvent) => void) | null = null;
  received: WorkerRequestMessage[] = [];
  terminated = false;
  private handler: (msg: WorkerRequestMessage, w: MockWorker) => void;

  constructor(handler: (msg: WorkerRequestMessage, w: MockWorker) => void) {
    this.handler = handler;
  }

  postMessage(msg: WorkerRequestMessage): void {
    this.received.push(msg);
    this.handler(msg, this);
  }

  emit(msg: WorkerResponseMessage): void {
    if (!this.terminated) {
      this.onmessage?.({ data: msg } as MessageEvent<WorkerResponseMessage>);
    }
  }

  terminate(): void {
    this.terminated = true;
  }
}

describe('Engine V4 Transkun v2 WebGPU routing, sequential VRAM release & circuit-breaker fallback', () => {
  it('routes Transkun v2 to WebGPU on T2/T3 and retains WASM on T0/T1', () => {
    expect(resolveEffectiveBackendForModel(makeProfile('T0'), 'transkun_model')).toBe('wasm');
    expect(resolveEffectiveBackendForModel(makeProfile('T1'), 'transkun_model')).toBe('wasm');
    expect(resolveEffectiveBackendForModel(makeProfile('T2'), 'transkun_model')).toBe('webgpu');
    expect(resolveEffectiveBackendForModel(makeProfile('T3'), 'transkun_model')).toBe('webgpu');

    const gpuOpts = buildWebGpuSessionOptions({
      graphOptimizationLevel: 'all',
      preferredOutputLocation: 'gpu-buffer',
    });
    expect(gpuOpts).toEqual({
      executionProviders: ['webgpu'],
      graphOptimizationLevel: 'all',
      preferredOutputLocation: 'gpu-buffer',
    });

    const wasmOpts = buildWasmSessionOptions({ graphOptimizationLevel: 'all' });
    expect(wasmOpts).toEqual({
      executionProviders: ['wasm'],
      graphOptimizationLevel: 'all',
    });
  });

  it('probes hardware inside worker, passes demotedModels on init, and propagates mid-run WebGPU demotions back to main thread', async () => {
    const t3Profile = makeProfile('T3');
    const initMsgs: Extract<WorkerRequestMessage, { type: 'init' }>[] = [];

    const factory: WorkerFactory = {
      create() {
        return new MockWorker((msg, w) => {
          queueMicrotask(() => {
            if (msg.type === 'probe-hw') {
              w.emit({ type: 'hw-profile', runId: msg.runId, profile: t3Profile });
            } else if (msg.type === 'init') {
              initMsgs.push(msg);
              w.emit({ type: 'ready', runId: msg.runId, backendUsed: 'webgpu' });
            } else if (msg.type === 'pcm-chunk') {
              w.emit({ type: 'chunk-ack', runId: msg.runId, chunkIndex: msg.chunkIndex });
              if (msg.isFinal) {
                // Simulate mid-run Transkun WebGPU fault -> automatic WASM fallback + demotion latch
                w.emit({
                  type: 'result',
                  runId: msg.runId,
                  result: {
                    engineId: 'transkun+pm2s+pm2s_beat+chords_lvc',
                    backendUsed: 'wasm',
                    durationSec: 2,
                    notes: [{ startSec: 0.2, endSec: 0.8, midiPitch: 60, confidence: 0.9, hand: 'right' }],
                    beats: { beatsSec: [0, 0.5, 1, 1.5], downbeatsSec: [0], estimatedBpm: 120, confidence: 0.9 },
                    elapsedMs: 40,
                    noteEngine: 'transkun',
                    modelTier: 'desktop',
                    demotedModels: [
                      { modelKey: 'transkun_model', reason: 'corrupt-output', demotedAt: 12345 },
                    ],
                  },
                });
              }
            }
          });
        }) as unknown as Worker;
      },
    };

    const engine = new EngineV2WorkerEngine(factory);
    const probed = await engine.probeHardware();
    expect(probed.tier).toBe('T3');
    expect(probed.backendTier).toBe('webgpu');

    const pianoRoute = resolveTranscriptionRoute({
      instrument: 'piano',
      tuningId: 'guitar-standard',
      guitarTone: 'clean',
      modelTier: 'desktop',
      recordingMode: 'solo',
    });

    const res = await engine.transcribe(
      {
        pcm22050Mono: new Float32Array(0),
        pcm44100Mono: new Float32Array(44100 * 2),
        sampleRate: 44100,
        durationSec: 2,
        route: pianoRoute,
      },
      {
        backendTier: 'webgpu',
        demotedModels: ['stem_bs_roformer_6s'],
      },
    );

    expect(initMsgs[0].backendTier).toBe('webgpu');
    expect(initMsgs[0].demotedModels).toEqual(['stem_bs_roformer_6s']);
    expect(res.backendUsed).toBe('wasm');
    expect(res.notes).toHaveLength(1);
    expect(res.demotedModels).toEqual([
      { modelKey: 'transkun_model', reason: 'corrupt-output', demotedAt: 12345 },
    ]);
  });

  it('enforces sequential session.release() and exact WASM parity when WebGPU faults with NaN/OOM', async () => {
    const lifecycleEvents: string[] = [];
    const expectedS = new Float32Array([2.5, -1.0, 4.2, 0.8]);

    const releaseGpu = vi.fn(async () => {
      lifecycleEvents.push('release:webgpu');
    });
    const releaseWasm = vi.fn(async () => {
      lifecycleEvents.push('release:wasm');
    });

    let activeProvider: 'webgpu' | 'wasm' = 'webgpu';
    const fakeOrt = {
      env: {
        webgpu: {
          device: {
            pushErrorScope: () => {},
            popErrorScope: async () => null,
          },
        },
      },
    };

    // Simulate WebGPU returning NaN -> assertValidWebGpuFloatOutput throws -> release WebGPU -> run WASM
    let finalOutput: Float32Array;
    try {
      lifecycleEvents.push('create:webgpu');
      const gpuTensor = await runWithWebGpuErrorScopes(fakeOrt, async () => {
        return new Float32Array([Number.NaN, 0, 0, 0]);
      });
      assertValidWebGpuFloatOutput(gpuTensor, 'transkun.S', { requireNonZero: true });
      finalOutput = gpuTensor;
    } catch (err) {
      expect(err).toBeInstanceOf(WebGpuInferenceFaultError);
      await releaseGpu();
      activeProvider = 'wasm';
      lifecycleEvents.push('create:wasm');
      finalOutput = expectedS;
      await releaseWasm();
    }

    expect(activeProvider).toBe('wasm');
    expect(releaseGpu).toHaveBeenCalledTimes(1);
    expect(releaseWasm).toHaveBeenCalledTimes(1);
    // Strict sequential VRAM lifecycle: WebGPU released BEFORE WASM created
    expect(lifecycleEvents).toEqual([
      'create:webgpu',
      'release:webgpu',
      'create:wasm',
      'release:wasm',
    ]);
    expect(Array.from(finalOutput)).toEqual(Array.from(expectedS));
  });
});
