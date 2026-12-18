import { describe, expect, it, vi } from 'vitest';
import { TRANSCRIBE_WORKER_FAILED_MESSAGE } from '../messages';
import {
  TRANSCRIBE_CACHE_NAME,
  TranscribeIntegrityError,
  TranscribeOfflineError,
  TranscribeStorageSpaceError,
  clearDownloadedModelsCache,
  computeBufferSha256Hex,
  ensureTranscribeAssetsCached,
  evictStaleTranscribeCaches,
  getCachedModelsStorageStats,
  getRequiredModelAssetIds,
  getTranscribeManifestUrl,
  inspectRouteCacheState,
  resolveTranscriptionRoute,
  type ModelAssetId,
  type TranscribeModelManifest,
} from '../modelCache';
import type { WorkerRequestMessage, WorkerResponseMessage } from './transcribe.worker';
import {
  TranscribeWorkerError,
  resolveWorkerWasmThreadCount,
  selectInferenceBackend,
  selectModelSizeTier,
  type RawTranscriptionResult,
} from './types';
import {
  EngineV2WorkerEngine,
  WORKER_PCM_CHUNK_SAMPLES,
  type WorkerFactory,
} from './workerEngine';

function createFakeCacheStorage() {
  const buckets = new Map<string, Map<string, Response>>();

  const makeCache = (name: string): Cache => {
    if (!buckets.has(name)) buckets.set(name, new Map());
    const store = buckets.get(name)!;
    return {
      match: async (req: RequestInfo | URL) => {
        const key = typeof req === 'string' ? req : req instanceof URL ? req.href : req.url;
        const hit = store.get(key);
        return hit ? hit.clone() : undefined;
      },
      put: async (req: RequestInfo | URL, res: Response) => {
        const key = typeof req === 'string' ? req : req instanceof URL ? req.href : req.url;
        store.set(key, res.clone());
      },
      delete: async (req: RequestInfo | URL) => {
        const key = typeof req === 'string' ? req : req instanceof URL ? req.href : req.url;
        return store.delete(key);
      },
      add: async () => undefined,
      addAll: async () => undefined,
      keys: async () => Array.from(store.keys()).map((u) => new Request(u.startsWith('http') ? u : `https://whipleash.app${u}`)),
      matchAll: async () => [],
    };
  };

  const storage: CacheStorage = {
    open: async (name: string) => makeCache(name),
    has: async (name: string) => buckets.has(name),
    delete: async (name: string) => buckets.delete(name),
    keys: async () => Array.from(buckets.keys()),
    match: async () => undefined,
  };

  return { storage, buckets };
}

class MockWorker {
  onmessage: ((event: MessageEvent<WorkerResponseMessage>) => void) | null = null;
  onerror: ((event: ErrorEvent) => void) | null = null;
  onmessageerror: ((event: MessageEvent) => void) | null = null;
  terminated = false;
  received: WorkerRequestMessage[] = [];
  private handler: (msg: WorkerRequestMessage, worker: MockWorker) => void;

  constructor(handler: (msg: WorkerRequestMessage, worker: MockWorker) => void) {
    this.handler = handler;
  }

  postMessage(msg: WorkerRequestMessage): void {
    this.received.push(msg);
    this.handler(msg, this);
  }

  emit(msg: WorkerResponseMessage): void {
    if (this.terminated) return;
    this.onmessage?.({ data: msg } as MessageEvent<WorkerResponseMessage>);
  }

  emitCrash(): void {
    if (this.terminated) return;
    this.onerror?.(new Event('error') as ErrorEvent);
  }

  terminate(): void {
    this.terminated = true;
  }
}

describe('Engine V2 hardware tiering & model routing matrix', () => {
  it('unconditionally forces WASM SIMD on Safari/iOS WebKit & selects Desktop vs Mobile model tiers cleanly', () => {
    const safariDesktop = {
      userAgent:
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_5) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15',
      viewportWidth: 1440,
      coarsePointer: false,
      hasWebGpu: true,
    };
    expect(selectInferenceBackend(safariDesktop)).toBe('wasm');
    expect(selectModelSizeTier(safariDesktop)).toBe('desktop');

    const iosSafari = {
      userAgent:
        'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1',
      viewportWidth: 390,
      coarsePointer: true,
      hasWebGpu: true,
    };
    expect(selectInferenceBackend(iosSafari)).toBe('wasm');
    expect(selectModelSizeTier(iosSafari)).toBe('mobile');

    const chromeDesktop = {
      userAgent:
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      viewportWidth: 1440,
      coarsePointer: false,
      hasWebGpu: true,
    };
    expect(selectInferenceBackend(chromeDesktop)).toBe('webgpu');
    expect(selectModelSizeTier(chromeDesktop)).toBe('desktop');
    expect(selectInferenceBackend({ ...chromeDesktop, hasWebGpu: false })).toBe('wasm');
  });

  it('uses multi-threaded WASM SIMD when crossOriginIsolated and degrades to 1 thread otherwise', () => {
    expect(
      resolveWorkerWasmThreadCount({
        crossOriginIsolated: false,
        hasSharedArrayBuffer: true,
        hardwareConcurrency: 8,
      }),
    ).toBe(1);
    expect(
      resolveWorkerWasmThreadCount({
        crossOriginIsolated: true,
        hasSharedArrayBuffer: false,
        hardwareConcurrency: 8,
      }),
    ).toBe(1);
    expect(
      resolveWorkerWasmThreadCount({
        crossOriginIsolated: true,
        hasSharedArrayBuffer: true,
        hardwareConcurrency: 8,
      }),
    ).toBe(4);
  });

  it('routes Clean Standard Guitar to Guitab E25/E24 and Bass/Distorted/Alt Tuning to Okarina L/M', () => {
    const cleanStdDesktop = resolveTranscriptionRoute({
      instrument: 'guitar-6',
      tuningId: 'guitar-standard',
      guitarTone: 'clean',
      modelTier: 'desktop',
    });
    expect(cleanStdDesktop.noteEngine).toBe('guitab');
    expect(cleanStdDesktop.noteModelId).toBe('guitab_e25');
    expect(cleanStdDesktop.beatModelId).toBe('beat_this_final0');
    expect(getRequiredModelAssetIds(cleanStdDesktop, 'webgpu')).toContain('ort_webgpu_bin');
    expect(getRequiredModelAssetIds(cleanStdDesktop, 'webgpu')).not.toContain('ort_wasm_bin');
    expect(getRequiredModelAssetIds(cleanStdDesktop, 'webgpu')).not.toContain('cqt156');

    const cleanStdMobile = resolveTranscriptionRoute({
      instrument: 'guitar-6',
      tuningId: 'guitar-standard',
      guitarTone: 'clean',
      modelTier: 'mobile',
    });
    expect(cleanStdMobile.noteEngine).toBe('guitab');
    expect(cleanStdMobile.noteModelId).toBe('guitab_e24');
    expect(cleanStdMobile.beatModelId).toBe('beat_this_small0');

    const distortedGuitar = resolveTranscriptionRoute({
      instrument: 'guitar-6',
      tuningId: 'guitar-standard',
      guitarTone: 'distorted',
      modelTier: 'desktop',
    });
    expect(distortedGuitar.noteEngine).toBe('okarina');
    expect(distortedGuitar.noteModelId).toBe('okarina_l');
    expect(distortedGuitar.okarinaPart).toBe('other');
    expect(getRequiredModelAssetIds(distortedGuitar, 'wasm')).toContain('cqt156');

    const dropDGuitar = resolveTranscriptionRoute({
      instrument: 'guitar-6',
      tuningId: 'guitar-drop-d',
      guitarTone: 'clean',
      modelTier: 'mobile',
    });
    expect(dropDGuitar.noteEngine).toBe('okarina');
    expect(dropDGuitar.noteModelId).toBe('okarina_m');
    expect(dropDGuitar.okarinaPart).toBe('other');

    const bassRoute = resolveTranscriptionRoute({
      instrument: 'bass-4',
      tuningId: 'bass-standard',
      guitarTone: 'clean',
      modelTier: 'desktop',
    });
    expect(bassRoute.noteEngine).toBe('okarina');
    expect(bassRoute.noteModelId).toBe('okarina_l');
    expect(bassRoute.okarinaPart).toBe('bass');
  });
});

describe('whipleash-transcribe-v2 R2 cache, SHA-256 verification, v1 eviction & quota guard', () => {
  const baseUrl = 'https://models.whipleash.app';
  const cleanRoute = resolveTranscriptionRoute({
    instrument: 'guitar-6',
    tuningId: 'guitar-standard',
    guitarTone: 'clean',
    modelTier: 'mobile',
  });

  async function buildTestManifestAndPayloads(tamperId?: ModelAssetId) {
    const payloads = new Map<string, Uint8Array>();
    const files: TranscribeModelManifest['files'] = {};
    const ids: ModelAssetId[] = [
      'ort_wasm_bin',
      'logmel',
      'beat_this_small0',
      'guitab_e24',
      'chord_model',
      'guitab_dsp',
    ];
    for (let i = 0; i < ids.length; i += 1) {
      const id = ids[i];
      const bytes = new Uint8Array([i + 1, 2, 3, 4, 5, 6, 7, 8]);
      const sha256 = await computeBufferSha256Hex(bytes);
      const path = `models/v2/${id}.bin`;
      files[id] = { path, sizeBytes: bytes.byteLength, sha256, license: 'MIT' };
      const served = id === tamperId ? new Uint8Array([99, 99, 99, 99]) : bytes;
      payloads.set(`${baseUrl}/${path}`, served);
    }
    const manifest: TranscribeModelManifest = { version: 2, ortVersion: '1.31.1', files };
    return { manifest, payloads };
  }

  it('evicts legacy whipleash-transcribe-v1 automatically and verifies SHA-256 over mode:cors fetches', async () => {
    const { storage, buckets } = createFakeCacheStorage();
    await storage.open('whipleash-transcribe-v1');
    expect(buckets.has('whipleash-transcribe-v1')).toBe(true);

    const { manifest, payloads } = await buildTestManifestAndPayloads();
    const fetchModes: Array<RequestMode | undefined> = [];

    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      fetchModes.push(init?.mode);
      if (url === getTranscribeManifestUrl(baseUrl)) {
        return new Response(JSON.stringify(manifest), { status: 200 });
      }
      const remote = payloads.get(url);
      if (remote) {
        return new Response(remote.buffer as ArrayBuffer, { status: 200 });
      }
      // Same-origin local ORT JS glue
      return new Response('export default {};', {
        status: 200,
        headers: { 'Content-Type': 'application/javascript' },
      });
    };

    const res = await ensureTranscribeAssetsCached({
      route: cleanRoute,
      tier: 'wasm',
      baseUrl,
      cacheStorage: storage,
      fetchImpl: mockFetch,
      estimateStorage: async () => ({ quota: 2_000_000_000, usage: 1_000_000 }),
    });

    expect(res.downloaded).toBe(true);
    expect(buckets.has('whipleash-transcribe-v1')).toBe(false);
    expect(buckets.has(TRANSCRIBE_CACHE_NAME)).toBe(true);
    expect(fetchModes).toContain('cors');

    // Second call serves 100% offline with 0 network calls
    const onlineSpy = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    const offlineState = await inspectRouteCacheState({
      route: cleanRoute,
      tier: 'wasm',
      baseUrl,
      cacheStorage: storage,
    });
    expect(offlineState.allCached).toBe(true);

    const secondRes = await ensureTranscribeAssetsCached({
      route: cleanRoute,
      tier: 'wasm',
      baseUrl,
      cacheStorage: storage,
      fetchImpl: async () => {
        throw new Error('should not fetch when cached');
      },
    });
    expect(secondRes.downloaded).toBe(false);

    // Storage stats + clear cache
    const stats = await getCachedModelsStorageStats(storage);
    expect(stats.totalBytes).toBeGreaterThan(0);
    expect(await clearDownloadedModelsCache(storage)).toBe(true);
    expect((await getCachedModelsStorageStats(storage)).totalBytes).toBe(0);

    // Uncached + offline throws TranscribeOfflineError
    await expect(
      ensureTranscribeAssetsCached({
        route: cleanRoute,
        tier: 'wasm',
        baseUrl,
        cacheStorage: storage,
      }),
    ).rejects.toBeInstanceOf(TranscribeOfflineError);

    onlineSpy.mockRestore();
  });

  it('rejects tampered SHA-256 payloads without caching them and blocks downloads when storage quota is insufficient', async () => {
    const { storage, buckets } = createFakeCacheStorage();
    const { manifest, payloads } = await buildTestManifestAndPayloads('guitab_e24');

    const mockFetch: typeof fetch = async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url === getTranscribeManifestUrl(baseUrl)) {
        return new Response(JSON.stringify(manifest), { status: 200 });
      }
      const remote = payloads.get(url);
      if (remote) return new Response(remote.buffer as ArrayBuffer, { status: 200 });
      return new Response('export default {};', { status: 200 });
    };

    // 1. Storage quota guard triggers before downloading
    await expect(
      ensureTranscribeAssetsCached({
        route: cleanRoute,
        tier: 'wasm',
        baseUrl,
        cacheStorage: storage,
        fetchImpl: mockFetch,
        estimateStorage: async () => ({ quota: 10_000_000, usage: 9_900_000 }),
      }),
    ).rejects.toBeInstanceOf(TranscribeStorageSpaceError);

    // 2. Tampered SHA-256 rejects with TranscribeIntegrityError and never stores the poisoned file
    await expect(
      ensureTranscribeAssetsCached({
        route: cleanRoute,
        tier: 'wasm',
        baseUrl,
        cacheStorage: storage,
        fetchImpl: mockFetch,
        estimateStorage: async () => ({ quota: 2_000_000_000, usage: 0 }),
      }),
    ).rejects.toBeInstanceOf(TranscribeIntegrityError);

    const poisonedUrl = `${baseUrl}/models/v2/guitab_e24.bin`;
    expect(buckets.get(TRANSCRIBE_CACHE_NAME)?.has(poisonedUrl)).toBe(false);

    // 3. Evicts v2 cache if manifest version is invalid
    const cache = await storage.open(TRANSCRIBE_CACHE_NAME);
    await cache.put(getTranscribeManifestUrl(baseUrl), new Response(JSON.stringify({ version: 99 })));
    await evictStaleTranscribeCaches(storage, baseUrl);
    expect(buckets.has(TRANSCRIBE_CACHE_NAME)).toBe(false);
  });
});

describe('EngineV2WorkerEngine chunking, AbortSignal, and crash recovery', () => {
  const defaultRoute = resolveTranscriptionRoute({
    instrument: 'guitar-6',
    tuningId: 'guitar-standard',
    guitarTone: 'clean',
    modelTier: 'desktop',
  });

  it('streams multi-chunk PCM, emits progress, and resolves raw Engine V2 result', async () => {
    const workers: MockWorker[] = [];
    const expectedResult: RawTranscriptionResult = {
      engineId: 'guitab_e25+beat_this_final0+chord_model',
      backendUsed: 'wasm',
      durationSec: 25,
      notes: [
        {
          startSec: 0,
          endSec: 0.5,
          midiPitch: 40,
          confidence: 0.9,
          detectedString: 6,
          detectedFret: 0,
        },
      ],
      beats: { beatsSec: [0, 0.5, 1.0, 1.5], downbeatsSec: [0], estimatedBpm: 120, confidence: 0.9 },
      chords: [{ startSec: 0, endSec: 2.0, label: 'Em' }],
      elapsedMs: 120,
      noteEngine: 'guitab',
      modelTier: 'desktop',
    };

    const factory: WorkerFactory = {
      create() {
        const w = new MockWorker((msg, selfWorker) => {
          queueMicrotask(() => {
            if (msg.type === 'init') {
              selfWorker.emit({ type: 'ready', runId: msg.runId, backendUsed: 'wasm' });
            } else if (msg.type === 'pcm-chunk') {
              selfWorker.emit({
                type: 'progress',
                runId: msg.runId,
                percent: msg.isFinal ? 100 : 50,
              });
              selfWorker.emit({ type: 'chunk-ack', runId: msg.runId, chunkIndex: msg.chunkIndex });
              if (msg.isFinal) {
                selfWorker.emit({ type: 'result', runId: msg.runId, result: expectedResult });
              }
            }
          });
        });
        workers.push(w);
        return w as unknown as Worker;
      },
    };

    const engine = new EngineV2WorkerEngine(factory);
    const pcm = new Float32Array(WORKER_PCM_CHUNK_SAMPLES + 1000);
    const progressValues: number[] = [];

    const result = await engine.transcribe(
      {
        pcm22050Mono: pcm,
        sampleRate: 22050,
        durationSec: pcm.length / 22050,
        route: defaultRoute,
      },
      {
        backendTier: 'wasm',
        onProgress: (p) => progressValues.push(p.percent),
      },
    );

    expect(result).toEqual(expectedResult);
    expect(workers).toHaveLength(1);
    expect(workers[0].received.filter((m) => m.type === 'pcm-chunk')).toHaveLength(2);
    expect(progressValues).toContain(100);
  });

  it('immediately terminates active worker on AbortSignal abort and recovers after crash', async () => {
    const workers: MockWorker[] = [];
    const factory: WorkerFactory = {
      create() {
        const idx = workers.length;
        const w = new MockWorker((msg, selfWorker) => {
          queueMicrotask(() => {
            if (idx === 0) return; // stall for AbortSignal test
            if (idx === 1) {
              selfWorker.emitCrash();
              return;
            }
            if (msg.type === 'init') {
              selfWorker.emit({ type: 'ready', runId: msg.runId, backendUsed: 'wasm' });
            } else if (msg.type === 'pcm-chunk') {
              selfWorker.emit({ type: 'chunk-ack', runId: msg.runId, chunkIndex: msg.chunkIndex });
              if (msg.isFinal) {
                selfWorker.emit({
                  type: 'result',
                  runId: msg.runId,
                  result: {
                    engineId: 'guitab_e25+beat_this_final0+chord_model',
                    backendUsed: 'wasm',
                    durationSec: 1,
                    notes: [],
                    beats: { beatsSec: [], downbeatsSec: [], estimatedBpm: null, confidence: 0 },
                    elapsedMs: 10,
                  },
                });
              }
            }
          });
        });
        workers.push(w);
        return w as unknown as Worker;
      },
    };

    const engine = new EngineV2WorkerEngine(factory);
    const input = {
      pcm22050Mono: new Float32Array(22050),
      sampleRate: 22050 as const,
      durationSec: 1,
      route: defaultRoute,
    };

    const controller = new AbortController();
    const abortedRun = engine.transcribe(input, { signal: controller.signal, backendTier: 'wasm' });
    controller.abort();
    await expect(abortedRun).rejects.toMatchObject({ name: 'AbortError' });
    expect(workers[0].terminated).toBe(true);

    await expect(engine.transcribe(input, { backendTier: 'wasm' })).rejects.toThrowError(
      new TranscribeWorkerError(TRANSCRIBE_WORKER_FAILED_MESSAGE),
    );
    expect(workers[1].terminated).toBe(true);

    const recovered = await engine.transcribe(input, { backendTier: 'wasm' });
    expect(workers).toHaveLength(3);
    expect(recovered.durationSec).toBe(1);
  });
});
