import { describe, expect, it, vi } from 'vitest';
import {
  TRANSCRIBE_OFFLINE_MESSAGE,
  TRANSCRIBE_WORKER_FAILED_MESSAGE,
} from '../messages';
import {
  ORT_WASM_BIN_URL,
  ORT_WEBGPU_BIN_URL,
  TRANSCRIBE_CACHE_NAME,
  TRANSCRIBE_MANIFEST_URL,
  TranscribeOfflineError,
  areTranscribeAssetsCached,
  ensureTranscribeAssetsCached,
  evictStaleTranscribeCaches,
  getRequiredAssetUrlsForTier,
} from '../modelCache';
import type { WorkerRequestMessage, WorkerResponseMessage } from './transcribe.worker';
import {
  TranscribeWorkerError,
  resolveWorkerWasmThreadCount,
  selectInferenceBackend,
  type RawTranscriptionResult,
} from './types';
import {
  BasicPitchBeatThisWorkerEngine,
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
        const key = typeof req === 'string' ? req : req instanceof URL ? req.pathname : req.url;
        const hit = store.get(key);
        return hit ? hit.clone() : undefined;
      },
      put: async (req: RequestInfo | URL, res: Response) => {
        const key = typeof req === 'string' ? req : req instanceof URL ? req.pathname : req.url;
        store.set(key, res.clone());
      },
      delete: async (req: RequestInfo | URL) => {
        const key = typeof req === 'string' ? req : req instanceof URL ? req.pathname : req.url;
        return store.delete(key);
      },
      add: async () => undefined,
      addAll: async () => undefined,
      keys: async () => [],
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

describe('selectInferenceBackend hardware tiering', () => {
  it('unconditionally forces single-threaded WASM on Safari desktop and iOS WebKit even if WebGPU exists', () => {
    expect(
      selectInferenceBackend({
        userAgent:
          'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_5) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15',
        viewportWidth: 1440,
        coarsePointer: false,
        hasWebGpu: true,
      }),
    ).toBe('wasm');

    expect(
      selectInferenceBackend({
        userAgent:
          'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1',
        viewportWidth: 390,
        coarsePointer: true,
        hasWebGpu: true,
      }),
    ).toBe('wasm');

    // iPadOS desktop-class UA with touch points
    expect(
      selectInferenceBackend({
        userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15',
        platform: 'MacIntel',
        maxTouchPoints: 5,
        viewportWidth: 1024,
        hasWebGpu: true,
      }),
    ).toBe('wasm');
  });

  it('selects WebGPU on capable Desktop browsers with navigator.gpu and WASM otherwise', () => {
    const chromeDesktopUa =
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

    expect(
      selectInferenceBackend({
        userAgent: chromeDesktopUa,
        viewportWidth: 1440,
        coarsePointer: false,
        hasWebGpu: true,
      }),
    ).toBe('webgpu');

    expect(
      selectInferenceBackend({
        userAgent: chromeDesktopUa,
        viewportWidth: 1440,
        coarsePointer: false,
        hasWebGpu: false,
      }),
    ).toBe('wasm');
  });

  it('degrades worker WASM threading gracefully to 1 whenever crossOriginIsolated is false', () => {
    expect(
      resolveWorkerWasmThreadCount({
        crossOriginIsolated: false,
        hasSharedArrayBuffer: true,
        hardwareConcurrency: 8,
        maxThreads: 4,
      }),
    ).toBe(1);

    expect(
      resolveWorkerWasmThreadCount({
        crossOriginIsolated: true,
        hasSharedArrayBuffer: false,
        hardwareConcurrency: 8,
        maxThreads: 4,
      }),
    ).toBe(1);

    expect(
      resolveWorkerWasmThreadCount({
        crossOriginIsolated: true,
        hasSharedArrayBuffer: true,
        hardwareConcurrency: 8,
        maxThreads: 4,
      }),
    ).toBe(4);
  });
});

describe('whipleash-transcribe-v1 cache isolation and offline behavior', () => {
  it('requests strictly one WASM binary per device tier', () => {
    const wasmUrls = getRequiredAssetUrlsForTier('wasm');
    expect(wasmUrls).toContain(ORT_WASM_BIN_URL);
    expect(wasmUrls).not.toContain(ORT_WEBGPU_BIN_URL);

    const webgpuUrls = getRequiredAssetUrlsForTier('webgpu');
    expect(webgpuUrls).toContain(ORT_WEBGPU_BIN_URL);
    expect(webgpuUrls).not.toContain(ORT_WASM_BIN_URL);
  });

  it('evicts stale cache buckets and outdated manifest versions cleanly', async () => {
    const { storage, buckets } = createFakeCacheStorage();
    await storage.open('whipleash-transcribe-v0');
    const v1 = await storage.open(TRANSCRIBE_CACHE_NAME);
    await v1.put(TRANSCRIBE_MANIFEST_URL, new Response(JSON.stringify({ version: 999 })));

    await evictStaleTranscribeCaches(storage);
    expect(buckets.has('whipleash-transcribe-v0')).toBe(false);
    expect(buckets.has(TRANSCRIBE_CACHE_NAME)).toBe(false);
  });

  it('throws TranscribeOfflineError with exact copy when uncached and offline, and serves cached offline with 0 fetches', async () => {
    const { storage } = createFakeCacheStorage();
    const onlineSpy = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);

    await expect(
      ensureTranscribeAssetsCached({ tier: 'wasm', cacheStorage: storage }),
    ).rejects.toThrowError(new TranscribeOfflineError(TRANSCRIBE_OFFLINE_MESSAGE));

    // Pre-populate cache with valid v1 manifest and tier files
    const cache = await storage.open(TRANSCRIBE_CACHE_NAME);
    for (const url of getRequiredAssetUrlsForTier('wasm')) {
      const body =
        url === TRANSCRIBE_MANIFEST_URL
          ? JSON.stringify({ version: 1, ortVersion: '1.22.0', files: [] })
          : new Uint8Array([1, 2, 3, 4]);
      await cache.put(url, new Response(body, { status: 200 }));
    }

    expect(await areTranscribeAssetsCached('wasm', [], storage)).toBe(true);
    const res = await ensureTranscribeAssetsCached({ tier: 'wasm', cacheStorage: storage });
    expect(res).toEqual({ downloaded: false });

    onlineSpy.mockRestore();
  });
});

describe('BasicPitchBeatThisWorkerEngine chunking, AbortSignal, and crash recovery', () => {
  it('streams multi-chunk PCM, emits progress, and resolves raw result', async () => {
    const workers: MockWorker[] = [];
    const expectedResult: RawTranscriptionResult = {
      engineId: 'basic-pitch+beat-this-small0',
      backendUsed: 'wasm',
      durationSec: 25,
      notes: [{ startSec: 0, endSec: 0.5, midiPitch: 40, confidence: 0.9 }],
      beats: { beatsSec: [0, 0.5, 1.0, 1.5], downbeatsSec: [0], estimatedBpm: 120, confidence: 0.9 },
      elapsedMs: 120,
    };

    const factory: WorkerFactory = {
      create() {
        const w = new MockWorker((msg, selfWorker) => {
          queueMicrotask(() => {
            if (msg.type === 'init') {
              selfWorker.emit({ type: 'ready', runId: msg.runId, backendUsed: 'wasm' });
            } else if (msg.type === 'pcm-chunk') {
              selfWorker.emit({ type: 'progress', runId: msg.runId, percent: msg.isFinal ? 100 : 50 });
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

    const engine = new BasicPitchBeatThisWorkerEngine(factory);
    const pcm = new Float32Array(WORKER_PCM_CHUNK_SAMPLES + 1000);
    const progressValues: number[] = [];

    const result = await engine.transcribe(
      { pcm22050Mono: pcm, sampleRate: 22050, durationSec: pcm.length / 22050 },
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

  it('immediately terminates active worker on AbortSignal abort', async () => {
    let createdWorker: MockWorker | null = null;
    const factory: WorkerFactory = {
      create() {
        createdWorker = new MockWorker(() => {
          // Intentionally stall to simulate in-flight neural inference
        });
        return createdWorker as unknown as Worker;
      },
    };

    const engine = new BasicPitchBeatThisWorkerEngine(factory);
    const controller = new AbortController();

    const runPromise = engine.transcribe(
      { pcm22050Mono: new Float32Array(44100), sampleRate: 22050, durationSec: 2 },
      { signal: controller.signal, backendTier: 'wasm' },
    );

    controller.abort();

    await expect(runPromise).rejects.toMatchObject({ name: 'AbortError' });
    expect(createdWorker!.terminated).toBe(true);
  });

  it('resets worker cleanly after unexpected crash and recovers on the next run', async () => {
    const workers: MockWorker[] = [];
    const factory: WorkerFactory = {
      create() {
        const idx = workers.length;
        const w = new MockWorker((msg, selfWorker) => {
          queueMicrotask(() => {
            if (idx === 0) {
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
                    engineId: 'basic-pitch+beat-this-small0',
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

    const engine = new BasicPitchBeatThisWorkerEngine(factory);
    const input = { pcm22050Mono: new Float32Array(22050), sampleRate: 22050 as const, durationSec: 1 };

    await expect(engine.transcribe(input, { backendTier: 'wasm' })).rejects.toThrowError(
      new TranscribeWorkerError(TRANSCRIBE_WORKER_FAILED_MESSAGE),
    );
    expect(workers[0].terminated).toBe(true);

    // Second run spawns a clean replacement worker and succeeds
    const recovered = await engine.transcribe(input, { backendTier: 'wasm' });
    expect(workers).toHaveLength(2);
    expect(recovered.durationSec).toBe(1);
  });
});
