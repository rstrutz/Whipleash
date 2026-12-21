import { describe, expect, it, vi } from 'vitest';
import { detectFullMixCapability } from '../deviceTier';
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
  resolveQuotaAwareRoute,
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
    expect(bassRoute.recordingMode).toBe('solo');
    expect(bassRoute.stemModelId).toBeUndefined();

    // Desktop Full-Mix routes Guitar -> BS-RoFormer-SW on high-gpu, HTDemucs-6s on standard, and Bass-only -> scnet_base
    const fullMixGuitarHighGpu = resolveTranscriptionRoute({
      instrument: 'guitar-6',
      tuningId: 'guitar-standard',
      guitarTone: 'clean',
      modelTier: 'desktop',
      recordingMode: 'full-mix',
      separatorTier: 'high-gpu',
    });
    expect(fullMixGuitarHighGpu.recordingMode).toBe('full-mix');
    expect(fullMixGuitarHighGpu.stemModelId).toBe('stem_bs_roformer_6s');
    expect(fullMixGuitarHighGpu.fallbackStemModelId).toBe('stem_htdemucs_6s');
    expect(fullMixGuitarHighGpu.stemTarget).toBe('guitar');
    expect(fullMixGuitarHighGpu.stemTargets).toEqual(['guitar']);
    expect(getRequiredModelAssetIds(fullMixGuitarHighGpu, 'webgpu')).toContain('stem_bs_roformer_6s');

    const fullMixGuitarStandard = resolveTranscriptionRoute({
      instrument: 'guitar-6',
      tuningId: 'guitar-standard',
      guitarTone: 'clean',
      modelTier: 'desktop',
      recordingMode: 'full-mix',
      separatorTier: 'standard',
    });
    expect(fullMixGuitarStandard.recordingMode).toBe('full-mix');
    expect(fullMixGuitarStandard.stemModelId).toBe('stem_htdemucs_6s');
    expect(fullMixGuitarStandard.stemTarget).toBe('guitar');
    expect(getRequiredModelAssetIds(fullMixGuitarStandard, 'webgpu')).toContain('stem_htdemucs_6s');
    expect(getRequiredModelAssetIds(fullMixGuitarStandard, 'webgpu')).not.toContain('ort_wasm_bin');

    // Dual-target Guitar + Bass route shares ONE 6-stem separator pass and requests both note models
    const fullMixDual = resolveTranscriptionRoute({
      instrument: 'guitar-6',
      tuningId: 'guitar-standard',
      guitarTone: 'clean',
      modelTier: 'desktop',
      recordingMode: 'full-mix',
      separatorTier: 'high-gpu',
      targets: ['guitar-6', 'bass-4'],
    });
    expect(fullMixDual.stemModelId).toBe('stem_bs_roformer_6s');
    expect(fullMixDual.stemTargets).toEqual(['guitar', 'bass']);
    const dualAssets = getRequiredModelAssetIds(fullMixDual, 'webgpu');
    expect(dualAssets).toContain('stem_bs_roformer_6s');
    expect(dualAssets).toContain('guitab_e25');
    expect(dualAssets).toContain('okarina_l');
    expect(dualAssets).toContain('cqt156');

    const fullMixBass = resolveTranscriptionRoute({
      instrument: 'bass-4',
      tuningId: 'bass-standard',
      guitarTone: 'clean',
      modelTier: 'desktop',
      recordingMode: 'full-mix',
    });
    expect(fullMixBass.recordingMode).toBe('full-mix');
    expect(fullMixBass.stemModelId).toBe('stem_scnet_base');
    expect(fullMixBass.stemTarget).toBe('bass');
    expect(getRequiredModelAssetIds(fullMixBass, 'wasm')).toContain('stem_scnet_base');
    expect(getRequiredModelAssetIds(fullMixBass, 'wasm')).toContain('chords_lvc');
    expect(getRequiredModelAssetIds(fullMixBass, 'wasm')).toContain('chords_lvc_vocab');

    // Engine V3A: 7-String Guitar, 5-String Bass, and Ukulele route to Okarina L/M + single-pass stem routing
    const guitar7FullMix = resolveTranscriptionRoute({
      instrument: 'guitar-7',
      tuningId: 'guitar7-drop-a',
      guitarTone: 'clean',
      modelTier: 'desktop',
      recordingMode: 'full-mix',
      separatorTier: 'standard',
      targets: ['guitar-7', 'bass-5'],
    });
    expect(guitar7FullMix.noteEngine).toBe('okarina');
    expect(guitar7FullMix.okarinaPart).toBe('other');
    expect(guitar7FullMix.stemModelId).toBe('stem_htdemucs_6s');
    expect(guitar7FullMix.stemTargets).toEqual(['guitar', 'bass']);
    expect(guitar7FullMix.targets).toEqual(['guitar-7', 'bass-5']);

    const bass5OnlyFullMix = resolveTranscriptionRoute({
      instrument: 'bass-5',
      tuningId: 'bass5-standard',
      guitarTone: 'clean',
      modelTier: 'desktop',
      recordingMode: 'full-mix',
      targets: ['bass-5'],
    });
    expect(bass5OnlyFullMix.stemModelId).toBe('stem_scnet_base');
    expect(bass5OnlyFullMix.stemTarget).toBe('bass');
    expect(bass5OnlyFullMix.okarinaPart).toBe('bass');

    const ukeFullMix = resolveTranscriptionRoute({
      instrument: 'ukulele',
      tuningId: 'ukulele-high-g',
      guitarTone: 'clean',
      modelTier: 'desktop',
      recordingMode: 'full-mix',
      separatorTier: 'standard',
      targets: ['ukulele'],
    });
    expect(ukeFullMix.noteEngine).toBe('okarina');
    expect(ukeFullMix.stemModelId).toBe('stem_htdemucs_6s');
    expect(ukeFullMix.stemTarget).toBe('guitar');

    const mobileFullMixCoerced = resolveTranscriptionRoute({
      instrument: 'guitar-6',
      tuningId: 'guitar-standard',
      guitarTone: 'clean',
      modelTier: 'mobile',
      recordingMode: 'full-mix',
    });
    expect(mobileFullMixCoerced.recordingMode).toBe('solo');
    expect(mobileFullMixCoerced.stemModelId).toBeUndefined();

    // Engine V3b: Vocals (Desktop GAME 1.0 Small / Mobile SwiftF0), Drums (ADTOF, skips chords_lvc),
    // and Smart Multi-Stem Routing ({Bass, Drums, Vocals} -> single-pass SCNet Base; Guitar inclusion -> 6-stem)
    const desktopVocalsSolo = resolveTranscriptionRoute({
      instrument: 'vocals',
      tuningId: 'guitar-standard',
      guitarTone: 'clean',
      modelTier: 'desktop',
    });
    expect(desktopVocalsSolo.noteEngine).toBe('game');
    expect(desktopVocalsSolo.noteModelId).toBe('game_encoder');
    expect(desktopVocalsSolo.skipChordsLvc).toBeFalsy();
    const desktopVocalAssets = getRequiredModelAssetIds(desktopVocalsSolo, 'wasm');
    expect(desktopVocalAssets).toContain('game_encoder');
    expect(desktopVocalAssets).toContain('game_segmenter');
    expect(desktopVocalAssets).toContain('game_estimator');
    expect(desktopVocalAssets).toContain('game_dur2bd');
    expect(desktopVocalAssets).toContain('game_bd2dur');
    expect(desktopVocalAssets).toContain('game_config');
    expect(desktopVocalAssets).toContain('chords_lvc');
    expect(desktopVocalAssets).not.toContain('swift_f0');

    const mobileVocalsSolo = resolveTranscriptionRoute({
      instrument: 'vocals',
      tuningId: 'guitar-standard',
      guitarTone: 'clean',
      modelTier: 'mobile',
    });
    expect(mobileVocalsSolo.noteEngine).toBe('swift_f0');
    expect(mobileVocalsSolo.noteModelId).toBe('swift_f0');
    const mobileVocalAssets = getRequiredModelAssetIds(mobileVocalsSolo, 'wasm');
    expect(mobileVocalAssets).toContain('swift_f0');
    expect(mobileVocalAssets).not.toContain('game_encoder');

    // Drums-only (Solo & Full-mix) skips chords_lvc completely
    const drumsSolo = resolveTranscriptionRoute({
      instrument: 'drums',
      tuningId: 'guitar-standard',
      guitarTone: 'clean',
      modelTier: 'desktop',
    });
    expect(drumsSolo.noteEngine).toBe('adtof');
    expect(drumsSolo.noteModelId).toBe('adtof_drums');
    expect(drumsSolo.skipChordsLvc).toBe(true);
    const drumsSoloAssets = getRequiredModelAssetIds(drumsSolo, 'wasm');
    expect(drumsSoloAssets).toContain('adtof_drums');
    expect(drumsSoloAssets).not.toContain('chords_lvc');
    expect(drumsSoloAssets).not.toContain('chords_lvc_vocab');
    expect(drumsSoloAssets).not.toContain('chord_model');

    // {Bass, Drums, Vocals} stays on fast single-pass 22.6 MB SCNet Base (zero 6-stem download)
    const fullMixBdv = resolveTranscriptionRoute({
      instrument: 'bass-4',
      tuningId: 'bass-standard',
      guitarTone: 'clean',
      modelTier: 'desktop',
      recordingMode: 'full-mix',
      separatorTier: 'high-gpu',
      targets: ['bass-4', 'drums', 'vocals'],
    });
    expect(fullMixBdv.stemModelId).toBe('stem_scnet_base');
    expect(fullMixBdv.stemTargets).toEqual(['bass', 'drums', 'vocals']);
    expect(fullMixBdv.skipChordsLvc).toBeFalsy();
    const bdvAssets = getRequiredModelAssetIds(fullMixBdv, 'wasm');
    expect(bdvAssets).toContain('stem_scnet_base');
    expect(bdvAssets).toContain('okarina_l');
    expect(bdvAssets).toContain('adtof_drums');
    expect(bdvAssets).toContain('game_encoder');
    expect(bdvAssets).toContain('chords_lvc');
    expect(bdvAssets).not.toContain('stem_bs_roformer_6s');
    expect(bdvAssets).not.toContain('stem_htdemucs_6s');

    // Drums-only Full-mix stays on SCNet Base and skips chords_lvc
    const fullMixDrumsOnly = resolveTranscriptionRoute({
      instrument: 'drums',
      tuningId: 'guitar-standard',
      guitarTone: 'clean',
      modelTier: 'desktop',
      recordingMode: 'full-mix',
      separatorTier: 'high-gpu',
      targets: ['drums'],
    });
    expect(fullMixDrumsOnly.stemModelId).toBe('stem_scnet_base');
    expect(fullMixDrumsOnly.stemTargets).toEqual(['drums']);
    expect(fullMixDrumsOnly.skipChordsLvc).toBe(true);
    expect(getRequiredModelAssetIds(fullMixDrumsOnly, 'wasm')).not.toContain('chords_lvc');

    // Any combination including Guitar runs single-pass 6-stem extractor across all selected stems
    const fullMixAll4 = resolveTranscriptionRoute({
      instrument: 'guitar-6',
      tuningId: 'guitar-standard',
      guitarTone: 'clean',
      modelTier: 'desktop',
      recordingMode: 'full-mix',
      separatorTier: 'high-gpu',
      targets: ['guitar-6', 'bass-4', 'drums', 'vocals'],
    });
    expect(fullMixAll4.stemModelId).toBe('stem_bs_roformer_6s');
    expect(fullMixAll4.fallbackStemModelId).toBe('stem_htdemucs_6s');
    expect(fullMixAll4.stemTargets).toEqual(['guitar', 'bass', 'drums', 'vocals']);
    expect(fullMixAll4.skipChordsLvc).toBeFalsy();
    const all4Assets = getRequiredModelAssetIds(fullMixAll4, 'webgpu');
    expect(all4Assets).toContain('stem_bs_roformer_6s');
    expect(all4Assets).toContain('guitab_e25');
    expect(all4Assets).toContain('okarina_l');
    expect(all4Assets).toContain('adtof_drums');
    expect(all4Assets).toContain('game_encoder');
    expect(all4Assets).toContain('chords_lvc');
  });

  it('gates Full mix strictly to capable isolated desktops (blocking mobile, iOS WebKit, non-isolated, and < 4 GB RAM)', () => {
    const desktopChrome = {
      userAgent:
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      viewportWidth: 1440,
      maxTouchPoints: 0,
      coarsePointer: false,
      crossOriginIsolated: true,
      hasSharedArrayBuffer: true,
      deviceMemoryGb: 8,
    };
    expect(detectFullMixCapability(desktopChrome)).toEqual({
      supported: true,
      reason: 'supported',
    });

    // macOS Desktop Safari with COOP/COEP isolation stays enabled
    expect(
      detectFullMixCapability({
        ...desktopChrome,
        userAgent:
          'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_5) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15',
        deviceMemoryGb: null,
      }),
    ).toEqual({ supported: true, reason: 'supported' });

    // iOS WebKit / iPhone / iPad
    expect(
      detectFullMixCapability({
        ...desktopChrome,
        userAgent:
          'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1',
        viewportWidth: 390,
        maxTouchPoints: 5,
        coarsePointer: true,
      }),
    ).toEqual({ supported: false, reason: 'mobile-or-webkit' });

    // Non-isolated browser
    expect(
      detectFullMixCapability({ ...desktopChrome, crossOriginIsolated: false }),
    ).toEqual({ supported: false, reason: 'not-isolated' });

    // Low-RAM desktop (< 4 GB)
    expect(
      detectFullMixCapability({ ...desktopChrome, deviceMemoryGb: 2 }),
    ).toEqual({ supported: false, reason: 'low-memory' });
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
      'chords_lvc',
      'chords_lvc_vocab',
      'guitab_dsp',
    ];
    for (let i = 0; i < ids.length; i += 1) {
      const id = ids[i];
      const bytes = new Uint8Array([i + 1, 2, 3, 4, 5, 6, 7, 8]);
      const sha256 = await computeBufferSha256Hex(bytes);
      const path = id.startsWith('chords_lvc') ? `models/v3/${id}.bin` : `models/v2/${id}.bin`;
      files[id] = { path, sizeBytes: bytes.byteLength, sha256, license: 'MIT' };
      const served = id === tamperId ? new Uint8Array([99, 99, 99, 99]) : bytes;
      payloads.set(`${baseUrl}/${path}`, served);
    }
    const manifest: TranscribeModelManifest = { version: 3, ortVersion: '1.31.1', files };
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

  it('refreshes a cached 12-asset manifest automatically when Full mix requires a newly added stem checkpoint', async () => {
    const { storage } = createFakeCacheStorage();
    const { manifest: oldManifest, payloads } = await buildTestManifestAndPayloads();

    // Seed old cached manifest lacking stem_scnet_base
    const cache = await storage.open(TRANSCRIBE_CACHE_NAME);
    await cache.put(
      getTranscribeManifestUrl(baseUrl),
      new Response(JSON.stringify(oldManifest), { status: 200 }),
    );

    const stemBytes = new Uint8Array([10, 20, 30, 40, 50, 60, 70, 80]);
    const stemSha = await computeBufferSha256Hex(stemBytes);
    const extraIds: ModelAssetId[] = ['okarina_l', 'cqt156', 'beat_this_final0'];
    const upgradedFiles: TranscribeModelManifest['files'] = {
      ...oldManifest.files,
      stem_scnet_base: {
        path: 'models/v2/scnet_base_fp16.onnx',
        sizeBytes: stemBytes.byteLength,
        sha256: stemSha,
        license: 'MIT',
      },
    };
    payloads.set(`${baseUrl}/models/v2/scnet_base_fp16.onnx`, stemBytes);
    for (const id of extraIds) {
      const b = new Uint8Array([1, 2, 3, id.length]);
      upgradedFiles[id] = {
        path: `models/v2/${id}.onnx`,
        sizeBytes: b.byteLength,
        sha256: await computeBufferSha256Hex(b),
        license: 'MIT',
      };
      payloads.set(`${baseUrl}/models/v2/${id}.onnx`, b);
    }
    const upgradedManifest: TranscribeModelManifest = {
      version: 3,
      ortVersion: '1.31.1',
      files: upgradedFiles,
    };

    const fullMixBassRoute = resolveTranscriptionRoute({
      instrument: 'bass-4',
      tuningId: 'bass-standard',
      guitarTone: 'clean',
      modelTier: 'desktop',
      recordingMode: 'full-mix',
    });

    const peekBefore = await inspectRouteCacheState({
      route: fullMixBassRoute,
      tier: 'wasm',
      baseUrl,
      cacheStorage: storage,
    });
    expect(peekBefore.allCached).toBe(false);
    expect(peekBefore.hasUncachedStem).toBe(true);

    let manifestFetches = 0;
    const res = await ensureTranscribeAssetsCached({
      route: fullMixBassRoute,
      tier: 'wasm',
      baseUrl,
      cacheStorage: storage,
      estimateStorage: async () => ({ quota: 2_000_000_000, usage: 0 }),
      fetchImpl: async (input) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        if (url === getTranscribeManifestUrl(baseUrl)) {
          manifestFetches += 1;
          return new Response(JSON.stringify(upgradedManifest), { status: 200 });
        }
        const remote = payloads.get(url);
        if (remote) return new Response(remote.buffer as ArrayBuffer, { status: 200 });
        return new Response('export default {};', { status: 200 });
      },
    });

    expect(manifestFetches).toBe(1);
    expect(res.downloaded).toBe(true);
    expect(res.manifest.files.stem_scnet_base?.sha256).toBe(stemSha);
  });

  it('evicts retired 136 MB htdemucs_6s_fp16weights.onnx from whipleash-transcribe-v2 without deleting healthy cached models', async () => {
    const { storage, buckets } = createFakeCacheStorage();
    const cache = await storage.open(TRANSCRIBE_CACHE_NAME);
    const retiredUrl = `${baseUrl}/models/v2/htdemucs_6s_fp16weights.onnx`;
    const healthyUrl = `${baseUrl}/models/v2/guitab_e25.onnx`;
    await cache.put(
      getTranscribeManifestUrl(baseUrl),
      new Response(JSON.stringify({ version: 3, ortVersion: '1.31.1', files: {} }), { status: 200 }),
    );
    await cache.put(retiredUrl, new Response(new Uint8Array([1, 2, 3, 4]), { status: 200 }));
    await cache.put(healthyUrl, new Response(new Uint8Array([5, 6, 7, 8]), { status: 200 }));

    await evictStaleTranscribeCaches(storage, baseUrl);
    expect(buckets.get(TRANSCRIBE_CACHE_NAME)?.has(retiredUrl)).toBe(false);
    expect(buckets.get(TRANSCRIBE_CACHE_NAME)?.has(healthyUrl)).toBe(true);
  });

  it('gracefully falls back from 352.8 MB bs_roformer_6s to 55.8 MB Unblend htdemucs_6s when browser storage quota is tight', async () => {
    const { storage } = createFakeCacheStorage();
    const payloads = new Map<string, Uint8Array>();
    const files: TranscribeModelManifest['files'] = {};
    const specs: Array<{ id: ModelAssetId; sizeBytes: number }> = [
      { id: 'stem_bs_roformer_6s', sizeBytes: 352_778_874 },
      { id: 'stem_htdemucs_6s', sizeBytes: 55_845_005 },
      { id: 'ort_webgpu_bin', sizeBytes: 29_520_971 },
      { id: 'logmel', sizeBytes: 4_467_499 },
      { id: 'beat_this_final0', sizeBytes: 22_065_540 },
      { id: 'guitab_e25', sizeBytes: 21_085_721 },
      { id: 'chord_model', sizeBytes: 552_555 },
      { id: 'chords_lvc', sizeBytes: 9_449_912 },
      { id: 'chords_lvc_vocab', sizeBytes: 9_659 },
      { id: 'guitab_dsp', sizeBytes: 73_699 },
      { id: 'cqt156', sizeBytes: 17_479_436 },
      { id: 'okarina_l', sizeBytes: 13_141_883 },
    ];
    for (let i = 0; i < specs.length; i += 1) {
      const { id, sizeBytes } = specs[i];
      const bytes = new Uint8Array([i + 10, 2, 3, 4, 5, 6, 7, 8]);
      const sha256 = await computeBufferSha256Hex(bytes);
      const p = id.startsWith('chords_lvc') ? `models/v3/${id}.onnx` : `models/v2/${id}.onnx`;
      files[id] = { path: p, sizeBytes, sha256, license: 'MIT' };
      payloads.set(`${baseUrl}/${p}`, bytes);
    }
    const manifest: TranscribeModelManifest = { version: 3, ortVersion: '1.31.1', files };

    const dualHighGpuRoute = resolveTranscriptionRoute({
      instrument: 'guitar-6',
      tuningId: 'guitar-standard',
      guitarTone: 'clean',
      modelTier: 'desktop',
      recordingMode: 'full-mix',
      separatorTier: 'high-gpu',
      targets: ['guitar-6', 'bass-4'],
    });
    expect(dualHighGpuRoute.stemModelId).toBe('stem_bs_roformer_6s');
    expect(dualHighGpuRoute.fallbackStemModelId).toBe('stem_htdemucs_6s');

    // 1. Pre-flight quota probe: 240 MB available cannot fit 352.8 MB bs_roformer, fits 55.8 MB htdemucs cleanly
    const tightQuotaEstimate = async () => ({ quota: 250_000_000, usage: 10_000_000 });
    const quotaCheck = await resolveQuotaAwareRoute({
      route: dualHighGpuRoute,
      tier: 'webgpu',
      baseUrl,
      cacheStorage: storage,
      estimateStorage: tightQuotaEstimate,
    });
    expect(quotaCheck.downgradedForQuota).toBe(true);
    expect(quotaCheck.route.stemModelId).toBe('stem_htdemucs_6s');

    // 2. ensureTranscribeAssetsCached automatically downloads 55.8 MB htdemucs_6s instead of throwing storage error
    const fetchedUrls: string[] = [];
    const mockFetch: typeof fetch = async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      fetchedUrls.push(url);
      if (url === getTranscribeManifestUrl(baseUrl)) {
        return new Response(JSON.stringify(manifest), { status: 200 });
      }
      const remote = payloads.get(url);
      if (remote) return new Response(remote.buffer as ArrayBuffer, { status: 200 });
      return new Response('export default {};', { status: 200 });
    };

    const res = await ensureTranscribeAssetsCached({
      route: dualHighGpuRoute,
      tier: 'webgpu',
      baseUrl,
      cacheStorage: storage,
      fetchImpl: mockFetch,
      estimateStorage: tightQuotaEstimate,
    });
    expect(res.downgradedForQuota).toBe(true);
    expect(res.effectiveRoute.stemModelId).toBe('stem_htdemucs_6s');
    expect(fetchedUrls.some((u) => u.includes('stem_htdemucs_6s'))).toBe(true);
    expect(fetchedUrls.some((u) => u.includes('stem_bs_roformer_6s'))).toBe(false);

    // 3. When quota is too tight for even the 55.8 MB fallback, throws friendly TranscribeStorageSpaceError
    const { storage: tinyStorage } = createFakeCacheStorage();
    await expect(
      ensureTranscribeAssetsCached({
        route: dualHighGpuRoute,
        tier: 'webgpu',
        baseUrl,
        cacheStorage: tinyStorage,
        fetchImpl: mockFetch,
        estimateStorage: async () => ({ quota: 30_000_000, usage: 10_000_000 }),
      }),
    ).rejects.toBeInstanceOf(TranscribeStorageSpaceError);

    // 4. Tight-quota Desktop Vocals downgrades cleanly from GAME 1.0 Small (~51 MB) to SwiftF0 (~135 KB)
    const desktopVocalsRoute = resolveTranscriptionRoute({
      instrument: 'vocals',
      tuningId: 'guitar-standard',
      guitarTone: 'clean',
      modelTier: 'desktop',
    });
    const { storage: vocalTightStorage } = createFakeCacheStorage();
    const vocalQuotaCheck = await resolveQuotaAwareRoute({
      route: desktopVocalsRoute,
      tier: 'wasm',
      baseUrl,
      cacheStorage: vocalTightStorage,
      // 75 MB free: cannot fit ~97 MB (GAME + Beat This! + chords_lvc + ORT), CAN fit ~46 MB (SwiftF0 + Beat This! + chords_lvc + ORT)
      estimateStorage: async () => ({ quota: 85_000_000, usage: 10_000_000 }),
    });
    expect(vocalQuotaCheck.downgradedForQuota).toBe(true);
    expect(vocalQuotaCheck.route.noteEngine).toBe('swift_f0');
    expect(vocalQuotaCheck.route.noteModelId).toBe('swift_f0');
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

  it('streams stereo 44.1 kHz chunks in Full mix mode, emits separating -> transcribing phases, and returns isolated WAV buffer', async () => {
    const workers: MockWorker[] = [];
    const wavBytes = new Uint8Array(64).fill(7).buffer;
    const fullMixRoute = resolveTranscriptionRoute({
      instrument: 'guitar-6',
      tuningId: 'guitar-standard',
      guitarTone: 'clean',
      modelTier: 'desktop',
      recordingMode: 'full-mix',
    });

    const factory: WorkerFactory = {
      create() {
        const w = new MockWorker((msg, selfWorker) => {
          queueMicrotask(() => {
            if (msg.type === 'init') {
              expect(msg.hasStereoInput).toBe(true);
              selfWorker.emit({ type: 'ready', runId: msg.runId, backendUsed: 'wasm' });
            } else if (msg.type === 'stereo-chunk') {
              selfWorker.emit({
                type: 'progress',
                runId: msg.runId,
                phase: 'separating',
                percent: 50,
              });
              selfWorker.emit({ type: 'chunk-ack', runId: msg.runId, chunkIndex: msg.chunkIndex });
              if (msg.isFinal) {
                selfWorker.emit({
                  type: 'progress',
                  runId: msg.runId,
                  phase: 'transcribing',
                  percent: 100,
                });
                selfWorker.emit({
                  type: 'result',
                  runId: msg.runId,
                  isolatedStemWav: wavBytes,
                  result: {
                    engineId: 'stem_htdemucs_6s+guitab_e25+beat_this_final0+chord_model',
                    backendUsed: 'wasm',
                    durationSec: 2,
                    notes: [],
                    beats: { beatsSec: [], downbeatsSec: [], estimatedBpm: 120, confidence: 0.9 },
                    elapsedMs: 42,
                    stemModelId: 'stem_htdemucs_6s',
                    stemBackendUsed: 'wasm',
                    stemElapsedMs: 25,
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
    const phases: string[] = [];
    const res = await engine.transcribe(
      {
        pcm22050Mono: new Float32Array(0),
        stereo44100: {
          left: new Float32Array(44100),
          right: new Float32Array(44100),
        },
        sampleRate: 22050,
        durationSec: 1,
        route: fullMixRoute,
      },
      {
        backendTier: 'wasm',
        onProgress: (p) => phases.push(p.phase),
      },
    );

    expect(phases).toContain('separating');
    expect(phases).toContain('transcribing');
    expect(res.stemModelId).toBe('stem_htdemucs_6s');
    expect(res.isolatedStemWavBuffer?.byteLength).toBe(64);
    expect(workers[0].received.some((m) => m.type === 'stereo-chunk')).toBe(true);
  });

  it('orchestrates single-pass dual guitar + bass worker runs returning both tracks and both isolated WAV buffers', async () => {
    const gtrWav = new Uint8Array(64).fill(1).buffer;
    const bassWav = new Uint8Array(64).fill(2).buffer;
    const dualRoute = resolveTranscriptionRoute({
      instrument: 'guitar-6',
      tuningId: 'guitar-standard',
      guitarTone: 'clean',
      modelTier: 'desktop',
      recordingMode: 'full-mix',
      separatorTier: 'standard',
      targets: ['guitar-6', 'bass-4'],
    });
    expect(dualRoute.stemTargets).toEqual(['guitar', 'bass']);
    expect(dualRoute.targets).toEqual(['guitar-6', 'bass-4']);

    const factory: WorkerFactory = {
      create() {
        return new MockWorker((msg, selfWorker) => {
          queueMicrotask(() => {
            if (msg.type === 'init') {
              expect(msg.route.targets).toEqual(['guitar-6', 'bass-4']);
              expect(msg.route.stemTargets).toEqual(['guitar', 'bass']);
              selfWorker.emit({ type: 'ready', runId: msg.runId, backendUsed: 'wasm' });
            } else if (msg.type === 'stereo-chunk') {
              selfWorker.emit({ type: 'chunk-ack', runId: msg.runId, chunkIndex: msg.chunkIndex });
              if (msg.isFinal) {
                selfWorker.emit({
                  type: 'result',
                  runId: msg.runId,
                  isolatedStemWav: gtrWav,
                  isolatedStemWavBuffers: { guitar: gtrWav, bass: bassWav },
                  result: {
                    engineId: 'stem_htdemucs_6s+guitab_e25+beat_this_final0+chord_model',
                    backendUsed: 'wasm',
                    durationSec: 2,
                    notes: [{ startSec: 0, endSec: 0.5, midiPitch: 55, confidence: 0.9 }],
                    beats: { beatsSec: [0, 0.5, 1.0, 1.5], downbeatsSec: [0], estimatedBpm: 120, confidence: 0.9 },
                    chords: [{ startSec: 0, endSec: 2, label: 'G' }],
                    elapsedMs: 55,
                    stemModelId: 'stem_htdemucs_6s',
                    tracks: {
                      'guitar-6': {
                        instrument: 'guitar-6',
                        noteEngine: 'guitab',
                        notes: [{ startSec: 0, endSec: 0.5, midiPitch: 55, confidence: 0.9 }],
                        chords: [{ startSec: 0, endSec: 2, label: 'G' }],
                      },
                      'bass-4': {
                        instrument: 'bass-4',
                        noteEngine: 'okarina',
                        notes: [{ startSec: 0, endSec: 0.5, midiPitch: 43, confidence: 0.88 }],
                        chords: [{ startSec: 0, endSec: 2, label: 'G' }],
                      },
                    },
                  },
                });
              }
            }
          });
        }) as unknown as Worker;
      },
    };

    const engine = new EngineV2WorkerEngine(factory);
    const res = await engine.transcribe(
      {
        pcm22050Mono: new Float32Array(0),
        stereo44100: { left: new Float32Array(44100), right: new Float32Array(44100) },
        sampleRate: 22050,
        durationSec: 1,
        route: dualRoute,
      },
      { backendTier: 'wasm' },
    );

    expect(res.tracks?.['guitar-6']?.notes).toHaveLength(1);
    expect(res.tracks?.['bass-4']?.notes).toHaveLength(1);
    expect(res.isolatedStemWavBuffers?.guitar?.byteLength).toBe(64);
    expect(res.isolatedStemWavBuffers?.bass?.byteLength).toBe(64);
  });
});
