/**
 * Desktop-only 6-stem practice audio separator orchestrated via the lazy `transcribe.worker.ts` chunk.
 *
 * Lifecycle: enforces the 10-minute track cap, decodes audio from Dexie `mediaBlobs`, caches
 * SHA-256-verified separator weights (`stem_bs_roformer_6s` on T2+ WebGPU with >= 6 GB RAM or
 * `stem_htdemucs_6s` on T1/CPU fallback), streams stereo chunks to the worker, and encodes the
 * 6 separated stems (`vocals`, `guitar`, `bass`, `piano`, `drums`, `other`) into OPFS
 * `whipleash-song-stems-v1` (isolated from `mediaBlobs`, sync, and `.whipleash.zip`). On WebGPU
 * OOM/driver failure, records a hardware demotion and transparently retries once on T1 CPU.
 */
import transcribeWorkerUrl from './engine/transcribe.worker.ts?worker&url';
import type { WorkerRequestMessage, WorkerResponseMessage } from './engine/transcribe.worker';
import type { HardwareCapabilityProfile, HwDemotionEntry } from './hwCapability';
import type { InferenceBackendTier, ModelAssetId, TranscribeModelManifest } from './modelCache';
import { db } from '../db';
import {
  TRANSCRIBE_CACHE_NAME,
  TRANSCRIBE_LOCAL_BASE_PATH,
  computeSha256Hex,
  ensurePracticeStemWeightsCached,
} from './stemAssetLoader';
import { encodeStereoStemForLocalCache } from './stemAudioEncode';
import { PRACTICE_STEM_IDS, type PracticeStemId } from '../utils/stemMixPrefs';
import {
  deleteCachedStems,
  writeCachedStems,
  type StemStorageEnv,
  type StoredStemCodec,
  type StoredStemPackMeta,
} from '../utils/stemStorage';

export const PRACTICE_STEM_MAX_DURATION_SEC = 600; // 10:00 cap
const STEM_SAMPLE_RATE = 44_100;
const WORKER_STEREO_CHUNK_SAMPLES = 44_100 * 15;
const MIN_HIGH_GPU_SEPARATOR_MEMORY_GB = 6;
const HW_CAPABILITY_CACHE_KEY = 'whipleash:hwCapabilityCache';
const HW_CAPABILITY_CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const DEFAULT_MODELS_URL = 'https://models.whipleash.app';

export { TRANSCRIBE_CACHE_NAME, TRANSCRIBE_LOCAL_BASE_PATH, computeSha256Hex };

export interface PracticeStemSeparationProgress {
  phase: 'preparing' | 'separating';
  percent: number;
}

export interface PracticeStemSeparationResult {
  meta: StoredStemPackMeta;
  codec: StoredStemCodec;
  backendUsed: InferenceBackendTier;
  stemModelId: 'stem_bs_roformer_6s' | 'stem_htdemucs_6s';
}

function createAbortError(): Error {
  if (typeof DOMException !== 'undefined') {
    return new DOMException('Aborted', 'AbortError');
  }
  const err = new Error('Aborted');
  err.name = 'AbortError';
  return err;
}

function isAbortError(err: unknown): boolean {
  return (
    (err instanceof DOMException && err.name === 'AbortError') ||
    (err instanceof Error && err.name === 'AbortError')
  );
}

function getModelsBaseUrl(): string {
  const envUrl =
    typeof import.meta !== 'undefined' &&
    typeof import.meta.env === 'object' &&
    typeof import.meta.env.VITE_TRANSCRIBE_MODELS_URL === 'string'
      ? import.meta.env.VITE_TRANSCRIBE_MODELS_URL
      : '';
  const trimmed = envUrl.trim().replace(/\/+$/, '');
  return trimmed || DEFAULT_MODELS_URL;
}

function readCachedHwProfile(expectedEnvFp?: string): HardwareCapabilityProfile | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(HW_CAPABILITY_CACHE_KEY);
    if (!raw || raw.length > 4096) return null;
    const parsed = JSON.parse(raw) as HardwareCapabilityProfile;
    if (!parsed || parsed.version !== 1 || typeof parsed.tier !== 'string') return null;
    if (parsed.probedAt > 0 && Date.now() - parsed.probedAt > HW_CAPABILITY_CACHE_TTL_MS) {
      return null;
    }
    if (expectedEnvFp && parsed.envFingerprint !== expectedEnvFp) return null;
    return parsed;
  } catch {
    return null;
  }
}

function writeCachedHwProfile(profile: HardwareCapabilityProfile): HardwareCapabilityProfile {
  if (typeof window === 'undefined') return profile;
  try {
    const serialized = JSON.stringify(profile);
    if (serialized.length <= 4096) {
      window.localStorage.setItem(HW_CAPABILITY_CACHE_KEY, serialized);
    }
  } catch {
    // Ignore storage errors
  }
  return profile;
}

function recordDemotionLatch(
  profile: HardwareCapabilityProfile,
  entry: HwDemotionEntry,
): HardwareCapabilityProfile {
  const next: HardwareCapabilityProfile = {
    ...profile,
    demotions: {
      ...(profile.demotions ?? {}),
      [entry.modelKey]: entry,
    },
    ...(entry.modelKey === '*' ? { backendTier: 'wasm', separatorTier: 'standard' } : {}),
    ...(entry.modelKey === 'stem_bs_roformer_6s' ? { separatorTier: 'standard' } : {}),
  };
  return writeCachedHwProfile(next);
}

function buildLocalEnvFingerprint(): string {
  const ua = typeof navigator !== 'undefined' ? (navigator.userAgent || '').trim().replace(/[\s|]+/g, ' ').slice(0, 110) : '';
  const isolated =
    typeof globalThis !== 'undefined' &&
    Boolean((globalThis as { crossOriginIsolated?: boolean }).crossOriginIsolated);
  return `v1|ua:${ua}|coi:${isolated ? '1' : '0'}`;
}

export function selectPracticeStemPlan(profile: HardwareCapabilityProfile): {
  primaryModelId: 'stem_bs_roformer_6s' | 'stem_htdemucs_6s';
  fallbackModelId?: 'stem_htdemucs_6s';
  backendTier: InferenceBackendTier;
} {
  const hasHighRam =
    profile.deviceMemoryGb === null ||
    !Number.isFinite(profile.deviceMemoryGb) ||
    profile.deviceMemoryGb <= 0 ||
    profile.deviceMemoryGb >= MIN_HIGH_GPU_SEPARATOR_MEMORY_GB;

  const demotions = profile.demotions ?? {};
  const isRoformerDemoted = Boolean(demotions['*'] || demotions.stem_bs_roformer_6s);

  const canUseWebGpuRoformer =
    (profile.tier === 'T2' || profile.tier === 'T3') &&
    profile.backendTier === 'webgpu' &&
    hasHighRam &&
    !isRoformerDemoted;

  if (canUseWebGpuRoformer) {
    return {
      primaryModelId: 'stem_bs_roformer_6s',
      fallbackModelId: 'stem_htdemucs_6s',
      backendTier: 'webgpu',
    };
  }

  return {
    primaryModelId: 'stem_htdemucs_6s',
    backendTier: 'wasm',
  };
}

async function decodeBlobToStereo44100(
  blob: Blob,
  signal?: AbortSignal,
): Promise<{ left: Float32Array; right: Float32Array; durationSec: number }> {
  if (signal?.aborted) throw createAbortError();
  const arrayBuffer = await blob.arrayBuffer();
  if (signal?.aborted) throw createAbortError();

  const w = window as Window & {
    webkitOfflineAudioContext?: typeof OfflineAudioContext;
    webkitAudioContext?: typeof AudioContext;
  };
  const OfflineCtor = window.OfflineAudioContext ?? w.webkitOfflineAudioContext;
  const AudioCtor = window.AudioContext ?? w.webkitAudioContext;

  let decoded: AudioBuffer | null = null;
  if (OfflineCtor) {
    try {
      const decodeCtx = new OfflineCtor(2, 1, STEM_SAMPLE_RATE);
      decoded = await decodeCtx.decodeAudioData(arrayBuffer.slice(0));
    } catch {
      decoded = null;
    }
  }
  if (!decoded && AudioCtor) {
    const ctx = new AudioCtor();
    try {
      decoded = await ctx.decodeAudioData(arrayBuffer.slice(0));
    } finally {
      await ctx.close().catch(() => {});
    }
  }
  if (!decoded || !Number.isFinite(decoded.duration) || decoded.duration <= 0) {
    throw new Error('Could not read this audio file on this computer.');
  }
  if (signal?.aborted) throw createAbortError();
  if (decoded.duration > PRACTICE_STEM_MAX_DURATION_SEC + 0.5) {
    throw new Error('Stem mixing supports tracks up to 10 minutes.');
  }

  if (decoded.sampleRate === STEM_SAMPLE_RATE) {
    const left = new Float32Array(decoded.getChannelData(0));
    const right =
      decoded.numberOfChannels > 1
        ? new Float32Array(decoded.getChannelData(1))
        : new Float32Array(left);
    return { left, right, durationSec: left.length / STEM_SAMPLE_RATE };
  }

  if (OfflineCtor) {
    try {
      const targetFrames = Math.max(1, Math.ceil(decoded.duration * STEM_SAMPLE_RATE));
      const renderCtx = new OfflineCtor(2, targetFrames, STEM_SAMPLE_RATE);
      const src = renderCtx.createBufferSource();
      src.buffer = decoded;
      src.connect(renderCtx.destination);
      src.start(0);
      const rendered = await renderCtx.startRendering();
      const left = new Float32Array(rendered.getChannelData(0));
      const right =
        rendered.numberOfChannels > 1
          ? new Float32Array(rendered.getChannelData(1))
          : new Float32Array(left);
      return { left, right, durationSec: left.length / STEM_SAMPLE_RATE };
    } catch {
      // Fall through to linear resampler
    }
  }

  const srcL = decoded.getChannelData(0);
  const srcR = decoded.numberOfChannels > 1 ? decoded.getChannelData(1) : srcL;
  const ratio = decoded.sampleRate / STEM_SAMPLE_RATE;
  const outLen = Math.max(1, Math.round(srcL.length / ratio));
  const left = new Float32Array(outLen);
  const right = new Float32Array(outLen);
  for (let i = 0; i < outLen; i += 1) {
    const pos = i * ratio;
    const i0 = Math.min(srcL.length - 1, Math.floor(pos));
    const i1 = Math.min(srcL.length - 1, i0 + 1);
    const frac = pos - i0;
    left[i] = srcL[i0] * (1 - frac) + srcL[i1] * frac;
    right[i] = srcR[i0] * (1 - frac) + srcR[i1] * frac;
  }
  return { left, right, durationSec: outLen / STEM_SAMPLE_RATE };
}

class PracticeStemWorkerClient {
  private worker: Worker | null = null;
  private runCounter = 0;

  private ensureWorker(): Worker {
    if (!this.worker) {
      this.worker = new Worker(transcribeWorkerUrl, { type: 'module' });
    }
    return this.worker;
  }

  terminate(): void {
    if (this.worker) {
      try {
        this.worker.terminate();
      } catch {
        // Ignore
      }
      this.worker = null;
    }
  }

  async probeHardware(signal?: AbortSignal): Promise<HardwareCapabilityProfile> {
    if (signal?.aborted) throw createAbortError();
    const runId = ++this.runCounter;
    const worker = this.ensureWorker();
    const viewportWidth = typeof window !== 'undefined' ? window.innerWidth : 1280;
    const coarsePointer =
      typeof window !== 'undefined' && typeof window.matchMedia === 'function'
        ? window.matchMedia('(pointer: coarse)').matches
        : false;
    const maxTouchPoints = typeof navigator !== 'undefined' ? navigator.maxTouchPoints || 0 : 0;

    return new Promise<HardwareCapabilityProfile>((resolve, reject) => {
      let settled = false;
      const cleanup = () => {
        worker.onmessage = null;
        worker.onerror = null;
        worker.onmessageerror = null;
        signal?.removeEventListener('abort', onAbort);
      };
      const onAbort = () => {
        if (settled) return;
        settled = true;
        cleanup();
        this.terminate();
        reject(createAbortError());
      };
      const fallbackT1 = () => {
        if (settled) return;
        settled = true;
        cleanup();
        this.terminate();
        resolve({
          version: 1,
          fingerprint: `${buildLocalEnvFingerprint()}|gpu:none`,
          envFingerprint: buildLocalEnvFingerprint(),
          tier: 'T1',
          backendTier: 'wasm',
          modelSizeTier: 'desktop',
          separatorTier: 'standard',
          hasWebGpu: false,
          hasShaderF16: false,
          isFallbackAdapter: false,
          maxBufferSize: 0,
          maxStorageBufferBindingSize: 0,
          maxStorageBuffersPerShaderStage: 0,
          crossOriginIsolated: false,
          hardwareConcurrency: typeof navigator !== 'undefined' ? navigator.hardwareConcurrency || 1 : 1,
          deviceMemoryGb: null,
          storageQuotaBytes: null,
          storageFreeBytes: null,
          fp16ProbePassed: false,
          sanityProbePassed: false,
          probedAt: Date.now(),
          demotions: {},
        });
      };

      signal?.addEventListener('abort', onAbort, { once: true });
      worker.onerror = fallbackT1;
      worker.onmessageerror = fallbackT1;
      worker.onmessage = (event: MessageEvent<WorkerResponseMessage>) => {
        if (settled) return;
        const msg = event.data;
        if (!msg || msg.runId !== runId) return;
        if (msg.type === 'hw-profile') {
          settled = true;
          cleanup();
          resolve(msg.profile);
        } else if (msg.type === 'error') {
          fallbackT1();
        }
      };

      const req: WorkerRequestMessage = {
        type: 'probe-hw',
        runId,
        viewportWidth,
        coarsePointer,
        maxTouchPoints,
      };
      worker.postMessage(req);
    });
  }

  async separateSixStems(
    input: {
      left: Float32Array;
      right: Float32Array;
      durationSec: number;
      stemModelId: 'stem_bs_roformer_6s' | 'stem_htdemucs_6s';
      fallbackStemModelId?: 'stem_htdemucs_6s';
      backendTier: InferenceBackendTier;
      modelsBaseUrl: string;
      manifest: TranscribeModelManifest;
      demotedModels?: readonly string[];
    },
    options: {
      signal?: AbortSignal;
      onProgress?: (percent: number) => void;
    } = {},
  ): Promise<{
    stems: Record<PracticeStemId, { left: Float32Array; right: Float32Array }>;
    backendUsed: InferenceBackendTier;
    stemModelId: 'stem_bs_roformer_6s' | 'stem_htdemucs_6s';
    fallbackUsed?: boolean;
    demotedModels?: HwDemotionEntry[];
  }> {
    const { signal, onProgress } = options;
    if (signal?.aborted) throw createAbortError();

    const runId = ++this.runCounter;
    const worker = this.ensureWorker();
    const totalSamples = Math.min(input.left.length, input.right.length);
    const totalChunks = Math.max(1, Math.ceil(totalSamples / WORKER_STEREO_CHUNK_SAMPLES));

    return new Promise((resolve, reject) => {
      let settled = false;
      let nextChunkIndex = 0;

      const cleanup = () => {
        worker.onmessage = null;
        worker.onerror = null;
        worker.onmessageerror = null;
        signal?.removeEventListener('abort', onAbort);
      };

      const fail = (err: Error, kill: boolean) => {
        if (settled) return;
        settled = true;
        cleanup();
        if (kill) this.terminate();
        reject(err);
      };

      const onAbort = () => fail(createAbortError(), true);

      const sendNextChunk = () => {
        if (settled) return;
        if (signal?.aborted) {
          onAbort();
          return;
        }
        if (nextChunkIndex >= totalChunks) return;
        const idx = nextChunkIndex;
        nextChunkIndex += 1;
        const start = idx * WORKER_STEREO_CHUNK_SAMPLES;
        const end = Math.min(totalSamples, start + WORKER_STEREO_CHUNK_SAMPLES);
        const leftSlice = input.left.slice(start, end);
        const rightSlice = input.right.slice(start, end);
        const msg: WorkerRequestMessage = {
          type: 'stereo-chunk',
          runId,
          chunkIndex: idx,
          left: leftSlice,
          right: rightSlice,
          isFinal: idx === totalChunks - 1,
        };
        worker.postMessage(msg, [leftSlice.buffer, rightSlice.buffer]);
      };

      signal?.addEventListener('abort', onAbort, { once: true });
      worker.onerror = () =>
        fail(new Error('Could not separate stems on this computer.'), true);
      worker.onmessageerror = () =>
        fail(new Error('Could not separate stems on this computer.'), true);
      worker.onmessage = (event: MessageEvent<WorkerResponseMessage>) => {
        if (settled) return;
        const msg = event.data;
        if (!msg || msg.runId !== runId) return;

        if (msg.type === 'ready') {
          sendNextChunk();
          return;
        }
        if (msg.type === 'chunk-ack') {
          if (nextChunkIndex < totalChunks) sendNextChunk();
          return;
        }
        if (msg.type === 'progress') {
          onProgress?.(msg.percent);
          return;
        }
        if (msg.type === 'stems-result') {
          settled = true;
          cleanup();
          resolve({
            stems: msg.stems,
            backendUsed: msg.backendUsed,
            stemModelId: msg.stemModelId,
            ...(msg.fallbackUsed ? { fallbackUsed: true } : {}),
            ...(msg.demotedModels ? { demotedModels: msg.demotedModels } : {}),
          });
          return;
        }
        if (msg.type === 'error') {
          fail(new Error('Could not split stems on this computer. Please try again.'), true);
        }
      };

      const initMsg: WorkerRequestMessage = {
        type: 'init-stems',
        runId,
        backendTier: input.backendTier,
        stemModelId: input.stemModelId,
        ...(input.fallbackStemModelId ? { fallbackStemModelId: input.fallbackStemModelId } : {}),
        totalSamples,
        durationSec: input.durationSec,
        modelsBaseUrl: input.modelsBaseUrl,
        manifest: input.manifest,
        ...(input.demotedModels && input.demotedModels.length > 0
          ? { demotedModels: [...input.demotedModels] }
          : {}),
      };
      worker.postMessage(initMsg);
    });
  }
}

let sharedWorkerClient: PracticeStemWorkerClient | null = null;

function getSharedWorkerClient(): PracticeStemWorkerClient {
  if (!sharedWorkerClient) {
    sharedWorkerClient = new PracticeStemWorkerClient();
  }
  return sharedWorkerClient;
}

export function disposePracticeStemWorker(): void {
  if (sharedWorkerClient) {
    sharedWorkerClient.terminate();
    sharedWorkerClient = null;
  }
}

async function resolveWorkerHwProfile(
  client: PracticeStemWorkerClient,
  signal?: AbortSignal,
): Promise<HardwareCapabilityProfile> {
  const envFp = buildLocalEnvFingerprint();
  const cached = readCachedHwProfile(envFp);
  if (cached) return cached;

  const fresh = await client.probeHardware(signal);
  const prior = readCachedHwProfile();
  const merged: HardwareCapabilityProfile =
    prior && prior.fingerprint === fresh.fingerprint && Object.keys(prior.demotions ?? {}).length > 0
      ? {
          ...fresh,
          demotions: { ...prior.demotions, ...fresh.demotions },
          ...(prior.demotions['*'] ? { backendTier: 'wasm', separatorTier: 'standard' } : {}),
          ...(prior.demotions.stem_bs_roformer_6s ? { separatorTier: 'standard' } : {}),
        }
      : fresh;
  return writeCachedHwProfile(merged);
}

/**
 * Self-contained lazy Desktop 6-stem separation runner (bundled strictly into
 * `transcribe-models/stem-engine-[hash].js`, zero bytes on initial `/`, `/library`, `/songs/*`):
 * 1. Reads original audio via single-key `db.mediaBlobs.get(mediaId)` (Guardrail #2).
 * 2. Decodes stereo 44.1 kHz PCM & enforces the `<= 10:00` (`600s`) cap.
 * 3. Runs Phase 2.4-3 hardware probe inside `transcribe.worker.ts`.
 * 4. Downloads & SHA-256 verifies ONLY the 6-stem separator + single ORT runtime from `manifest-v4.json`.
 * 5. Runs 6-stem separation in `transcribe.worker.ts` with WebGPU error scopes, NaN/silence guards,
 *    auto-demotion circuit breaker, and strict `session.release()`.
 * 6. Locally compresses stems (WebCodecs Ogg Opus when supported, WAV fallback) and commits atomically
 *    into OPFS `whipleash-song-stems-v1` (LRU cap 10 songs / 500 MB).
 */
export async function runPracticeStemSeparation(options: {
  mediaId: string;
  mimeType?: string;
  signal?: AbortSignal;
  onProgress?: (progress: PracticeStemSeparationProgress) => void;
  storageEnv?: StemStorageEnv;
}): Promise<PracticeStemSeparationResult> {
  const { mediaId, mimeType, signal, onProgress, storageEnv } = options;
  if (signal?.aborted) throw createAbortError();

  onProgress?.({ phase: 'preparing', percent: 0 });

  const record = await db.mediaBlobs.get(mediaId);
  if (!record || record.data.byteLength === 0) {
    throw new Error('Audio file is not available on this device.');
  }
  if (signal?.aborted) throw createAbortError();

  const sourceBlob = new Blob([record.data], { type: mimeType || 'audio/mpeg' });
  const stereo = await decodeBlobToStereo44100(sourceBlob, signal);
  if (signal?.aborted) throw createAbortError();

  const client = getSharedWorkerClient();
  const hwProfile = await resolveWorkerHwProfile(client, signal);
  if (signal?.aborted) throw createAbortError();
  if (hwProfile.tier === 'T0') {
    throw new Error('Stem mixing is available on desktop computers.');
  }

  const plan = selectPracticeStemPlan(hwProfile);
  const modelsBaseUrl = getModelsBaseUrl();

  const cached = await ensurePracticeStemWeightsCached({
    primaryModelId: plan.primaryModelId,
    fallbackModelId: plan.fallbackModelId,
    tier: plan.backendTier,
    extraRuntimeUrls: [import.meta.url, transcribeWorkerUrl],
    baseUrl: modelsBaseUrl,
    signal,
    onProgress: (pct) => {
      onProgress?.({ phase: 'preparing', percent: Math.min(99, pct) });
    },
  });
  if (signal?.aborted) throw createAbortError();

  onProgress?.({ phase: 'separating', percent: 1 });

  let workerOut: Awaited<ReturnType<PracticeStemWorkerClient['separateSixStems']>>;
  try {
    workerOut = await client.separateSixStems(
      {
        left: stereo.left,
        right: stereo.right,
        durationSec: stereo.durationSec,
        stemModelId: cached.effectiveStemModelId,
        fallbackStemModelId:
          cached.effectiveStemModelId === 'stem_bs_roformer_6s' ? 'stem_htdemucs_6s' : undefined,
        backendTier: cached.effectiveTier,
        modelsBaseUrl,
        manifest: cached.manifest,
        demotedModels: Object.keys(hwProfile.demotions ?? {}) as ModelAssetId[],
      },
      {
        signal,
        onProgress: (pct) => {
          onProgress?.({
            phase: 'separating',
            percent: Math.max(1, Math.min(94, Math.round(pct))),
          });
        },
      },
    );
  } catch (err) {
    if (isAbortError(err)) {
      await deleteCachedStems(mediaId, storageEnv).catch(() => {});
    }
    throw err;
  }

  if (signal?.aborted) {
    await deleteCachedStems(mediaId, storageEnv).catch(() => {});
    throw createAbortError();
  }

  let latestProfile = hwProfile;
  if (workerOut.fallbackUsed) {
    latestProfile = recordDemotionLatch(latestProfile, {
      modelKey: 'stem_bs_roformer_6s',
      reason: 'driver',
      demotedAt: Date.now(),
    });
  }
  if (workerOut.demotedModels) {
    for (const d of workerOut.demotedModels) {
      latestProfile = recordDemotionLatch(latestProfile, d);
    }
  }

  const encodedBytes = {} as Record<PracticeStemId, Uint8Array>;
  let chosenCodec: StoredStemCodec = 'wav-pcm16';
  let chosenMimeType = 'audio/wav';
  let chosenSampleRate = STEM_SAMPLE_RATE;

  try {
    for (let i = 0; i < PRACTICE_STEM_IDS.length; i += 1) {
      if (signal?.aborted) throw createAbortError();
      const stemId = PRACTICE_STEM_IDS[i];
      const track = workerOut.stems[stemId];
      const encoded = await encodeStereoStemForLocalCache(
        track.left,
        track.right,
        STEM_SAMPLE_RATE,
      );
      encodedBytes[stemId] = encoded.bytes;
      chosenCodec = encoded.codec;
      chosenMimeType = encoded.mimeType;
      chosenSampleRate = encoded.sampleRate;
      (workerOut.stems as Record<string, unknown>)[stemId] = null;
      onProgress?.({
        phase: 'separating',
        percent: Math.min(99, 94 + Math.round(((i + 1) / PRACTICE_STEM_IDS.length) * 5)),
      });
    }

    if (signal?.aborted) throw createAbortError();

    const stored = await writeCachedStems(
      mediaId,
      {
        codec: chosenCodec,
        mimeType: chosenMimeType,
        sampleRate: chosenSampleRate,
        durationSec: stereo.durationSec,
        stems: encodedBytes,
      },
      storageEnv,
    );

    if (signal?.aborted) {
      await deleteCachedStems(mediaId, storageEnv).catch(() => {});
      throw createAbortError();
    }

    onProgress?.({ phase: 'separating', percent: 100 });
    return {
      meta: stored.meta,
      codec: chosenCodec,
      backendUsed: workerOut.backendUsed,
      stemModelId: workerOut.stemModelId,
    };
  } catch (err) {
    if (isAbortError(err)) {
      await deleteCachedStems(mediaId, storageEnv).catch(() => {});
    }
    throw err;
  }
}
