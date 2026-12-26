import {
  ORT_WASM_GLUE_URL,
  ORT_WASM_MJS_URL,
  ORT_WEBGPU_GLUE_URL,
  ORT_WEBGPU_MJS_URL,
  loadCachedExternalDataBindings,
  loadCachedTranscribeBinary,
  loadCachedTranscribeJson,
  loadOrFetchVerifiedTranscribeAsset,
  resolveRemoteAssetUrl,
  resolveTranscriptionRoute,
  type InferenceBackendTier,
  type ModelAssetId,
  type ModelSizeTier,
  type StemModelAssetId,
  type TranscribeModelManifest,
  type TranscriptionRoute,
} from '../modelCache';
import {
  probeHardwareCapability,
  type HardwareCapabilityProfile,
  type HwDemotionEntry,
} from '../hwCapability';
import type { OrtExternalDataBinding } from '../opfsWeightStore';
import {
  assertValidWebGpuFloatOutput,
  buildWasmSessionOptions,
  buildWebGpuSessionOptions,
  classifyWebGpuFaultReason,
  runWithWebGpuErrorScopes,
  type WebGpuSessionCreateOptions,
} from './webgpuRuntime';
import {
  clampTuningOffsetCents,
  getPitchCalibrationRate,
  resamplePcmForPitchCalibration,
  scaleNoteTimestampsByRate,
} from '../tuningCalibration';
import {
  getDefaultTuningIdForInstrument,
  getLowestOpenMidiForTuning,
  getStemForInstrument,
  isBassInstrument,
  isHarmonicInstrument,
  type TranscribeInstrument,
} from '../tunings';
import {
  ADTOF_HOP_SAMPLES,
  decodeAdtofDrumHits,
  decodeLarsNetEnhancedDrumHits,
  planAdtofChunks,
  stitchAdtofActivations,
} from './adtofDsp';
import {
  runWebGpuDeReverbStereo,
  type DeReverbOrtModuleLike,
} from './deReverbDsp';
import {
  LARSNET_STEM_ORDER,
  runLarsNetSequentialStems,
  type LarsNetOrtModuleLike,
  type LarsNetStemName,
} from './larsNetDsp';
import {
  mapTranscribeInstrumentToMuscriptorFamily,
  runMuscriptorWebGpuTranscription,
  type MuscriptorOrtModuleLike,
  type MuscriptorRunResult,
  type MuscriptorVariant,
} from './muscriptorDsp';
import { fuseHybridSpecialistNotes } from './hybridFusion';
import { estimateRoomReverb } from './reverbEstimator';
import type { MeterId } from '../draftDocument';
import type { DetectedKeySignature } from '../keySignature';
import {
  PM2S_FEATURE_DIM,
  assignPianoHandsFallback,
  decodePm2sBeats,
  decodePm2sHandParts,
  decodePm2sKeySignature,
  decodePm2sTimeSignature,
  encodePm2sNoteSequence,
  planPm2sChunks,
  slicePm2sFeatures,
} from './pm2sDsp';
import {
  TRANSKUN_ATTR_DIM,
  TRANSKUN_N_MELS,
  TRANSKUN_N_SYMBOLS,
  TRANSKUN_N_WINDOWS,
  TRANSKUN_SEG_SAMPLES,
  TRANSKUN_SOFT_SKIP_BIAS,
  TRANSKUN_START_FRAME_IDX,
  buildTranskunNoteCandidates,
  buildTranskunSegmentEvents,
  computeTranskunMelFeatures,
  createTranskunBuffers,
  decodeSemiCrfViterbi,
  fillTranskunSegmentBuffer,
  finalizeTranskunEvents,
  gatherTranskunIntervalAttrs,
  mergeTranskunSegmentEvents,
  planTranskunSegments,
  type SemiCrfInterval,
  type TranskunBuffersData,
  type TranskunRawEvent,
} from './transkunDsp';
import { detectGuitarArticulations } from './articulationDetector';
import {
  CHORDS_LVC_N_BINS,
  CHORDS_LVC_WINDOW_FRAMES,
  computeChordsLvcCqt,
  decodeChordsLvcHeads,
  runChordsLvcWindowed,
  type ChordsLvcVocabConfig,
} from './chordsLvcDsp';
import {
  runFullMixTwoStagePipeline,
  runSafeChordDetection,
} from './fullMixPipeline';
import {
  downmixStereoToMono44100,
  decimateMono44100To22050,
} from './stemDsp';
import {
  Htdemucs6sSeparator,
  ScnetBaseSeparator,
  ScnetXlSeparator,
  WebGpuSeparatorFailedError,
  createStemSeparator,
  type GpuDeviceLike,
  type StemOrtModuleLike,
  type StemTargetName,
} from './stemSeparator';
import {
  GAME_D3PM_NSTEPS,
  GAME_EST_PROBE_THRESHOLDS,
  GAME_SEG_RADIUS,
  GAME_SEG_THRESHOLD,
  SWIFT_F0_FRAME_PERIOD,
  SWIFT_F0_VOCAL_FMAX,
  SWIFT_F0_VOCAL_FMIN,
  computeSwiftF0WindowStats,
  decodeGameChunkRegions,
  peakNormalizeVocalPcm16k,
  planGameChunks,
  planSwiftF0Windows,
  resample44100To16000,
  segmentSwiftF0Notes,
  stitchGameChunkNotes,
} from './vocalsDsp';
import {
  BEAT_THIS_CHUNK_FRAMES,
  BEAT_THIS_FPS,
  BEAT_THIS_N_MELS,
  decodeBeatThisLogits,
  padPcmForLogMelOnnx,
  runBeatThisChunkedLogits,
} from './dsp';
import {
  GUITAB_E24_ONSET_THRESHOLD,
  GUITAB_E25_ONSET_THRESHOLD,
  GUITAB_N_BINS,
  GUITAB_WINDOW_FRAMES,
  computeGuitabCqt,
  decodeGuitabPosteriors,
  predictGuitabWindows,
  suggestChordsFromNotes,
  type GuitabDspConstants,
} from './guitabDsp';
import {
  DEFAULT_OKARINA_THRESHOLDS,
  OKARINA_BASS5_MIN_MIDI,
  OKARINA_CHUNK,
  OKARINA_HOP,
  OKARINA_N_BINS,
  OKARINA_SOLO_BASS_MAX_MIDI,
  OKARINA_SOLO_BASS_MIN_MIDI,
  OKARINA_SOLO_BASS_TH_SUS,
  OKARINA_UKULELE_MAX_MIDI,
  OKARINA_UKULELE_MIN_MIDI,
  OKARINA_WINDOW_SAMPLES,
  OkarinaStreamingDecoder,
  convertOkarinaNotesToCandidates,
  fillOkarinaAudioWindow,
  fuseLowGuitarHeadCandidates,
  fuseSoloBassHeadCandidates,
  maskOkarinaCqtOutOfRange,
  normalizeOkarinaPcm16k,
  planOkarinaWindows,
  resample22050To16000,
  sliceOkarinaPartFrames,
  type DecodedOkarinaFrameNote,
  type OkarinaTargetPart,
} from './okarinaDsp';
import {
  resolveWorkerWasmThreadCount,
  type BeatEstimate,
  type NoteEngineId,
  type RawChordSpan,
  type RawNoteCandidate,
  type RawTrackTranscription,
  type RawTranscriptionResult,
} from './types';

type OrtTensorData = Float32Array | Float64Array | Uint8Array | BigInt64Array | Int32Array;

interface OrtTensorLike {
  data: OrtTensorData;
  dims: readonly number[];
  getData?: () => Promise<OrtTensorData>;
  dispose?: () => void;
}

interface OrtSessionLike {
  inputNames: readonly string[];
  outputNames: readonly string[];
  run(feeds: Record<string, OrtTensorLike>): Promise<Record<string, OrtTensorLike>>;
  release(): Promise<void>;
}

interface OrtModuleLike {
  env: {
    wasm: {
      numThreads?: number;
      proxy?: boolean;
      simd?: boolean;
      wasmPaths?: string | Record<string, string>;
      wasmBinary?: ArrayBuffer;
    };
    webgpu?: {
      device?: Promise<GpuDeviceLike | null | undefined> | GpuDeviceLike | null;
    };
    logLevel?: string;
  };
  Tensor: new (type: string, data: OrtTensorData, dims: number[]) => OrtTensorLike;
  InferenceSession: {
    create(
      buffer: Uint8Array | ArrayBuffer,
      options?: WebGpuSessionCreateOptions,
    ): Promise<OrtSessionLike>;
  };
}

export type WorkerRequestMessage =
  | {
      type: 'probe-hw';
      runId: number;
      viewportWidth?: number;
      coarsePointer?: boolean;
      maxTouchPoints?: number;
    }
  | {
      type: 'init';
      runId: number;
      backendTier: InferenceBackendTier;
      totalSamples: number;
      durationSec: number;
      tuningOffsetCents?: number;
      route: TranscriptionRoute;
      modelsBaseUrl: string;
      manifest: TranscribeModelManifest;
      hasStereoInput?: boolean;
      pcmSampleRate?: 22050 | 44100;
      demotedModels?: string[];
    }
  | {
      type: 'pcm-chunk';
      runId: number;
      chunkIndex: number;
      samples: Float32Array;
      isFinal: boolean;
    }
  | {
      type: 'init-stems';
      runId: number;
      backendTier: InferenceBackendTier;
      stemModelId: 'stem_bs_roformer_6s' | 'stem_htdemucs_6s';
      fallbackStemModelId?: 'stem_htdemucs_6s';
      totalSamples: number;
      durationSec: number;
      modelsBaseUrl: string;
      manifest: TranscribeModelManifest;
      demotedModels?: string[];
    }
  | {
      type: 'stereo-chunk';
      runId: number;
      chunkIndex: number;
      left: Float32Array;
      right: Float32Array;
      isFinal: boolean;
    };

export type WorkerResponseMessage =
  | {
      type: 'hw-profile';
      runId: number;
      profile: HardwareCapabilityProfile;
    }
  | {
      type: 'ready';
      runId: number;
      backendUsed: InferenceBackendTier;
      crossOriginIsolated?: boolean;
    }
  | { type: 'chunk-ack'; runId: number; chunkIndex: number }
  | {
      type: 'progress';
      runId: number;
      percent: number;
      phase?: 'separating' | 'transcribing';
    }
  | {
      type: 'result';
      runId: number;
      result: RawTranscriptionResult;
      isolatedStemWav?: ArrayBuffer;
      isolatedStemWavBuffers?: Partial<Record<StemTargetName, ArrayBuffer>>;
    }
  | {
      type: 'stems-result';
      runId: number;
      stems: Record<
        'vocals' | 'guitar' | 'bass' | 'piano' | 'drums' | 'other',
        { left: Float32Array; right: Float32Array }
      >;
      backendUsed: InferenceBackendTier;
      stemModelId: 'stem_bs_roformer_6s' | 'stem_htdemucs_6s';
      fallbackUsed?: boolean;
      demotedModels?: HwDemotionEntry[];
    }
  | { type: 'error'; runId: number; message: string };

interface TranscribeWorkerScope {
  readonly location: { readonly origin: string };
  readonly crossOriginIsolated?: boolean;
  onmessage: ((event: MessageEvent<WorkerRequestMessage>) => void) | null;
  postMessage(message: WorkerResponseMessage, transfer?: Transferable[]): void;
}

const ctx: TranscribeWorkerScope = self as unknown as TranscribeWorkerScope;

// Cached runtime & reusable sessions across runs in the same worker
let cachedOrt: OrtModuleLike | null = null;
let cachedOrtTier: InferenceBackendTier | null = null;
let cachedGuitabDsp: GuitabDspConstants | null = null;
let cachedChordsLvcVocab: ChordsLvcVocabConfig | null = null;
let cachedTranskunBuffers: TranskunBuffersData | null = null;
let logMelSession: OrtSessionLike | null = null;
let beatSession: OrtSessionLike | null = null;
let beatSessionModelId: ModelAssetId | null = null;
let chordSession: OrtSessionLike | null = null;

// Single active note-model family in RAM at once (evicts previous when switching Guitab <-> Okarina)
let noteSessionKey: string | null = null;
let noteSession: OrtSessionLike | null = null;
let noteSessionBytes: ArrayBuffer | null = null;
let noteSessionProvider: InferenceBackendTier = 'wasm';
let cqt156Session: OrtSessionLike | null = null;
let cqt156Bytes: ArrayBuffer | null = null;
let cqt156Provider: InferenceBackendTier = 'wasm';

// Per-run state
let activeRunId = -1;
let activeStartedAt = 0;
let activeTotalSamples = 0;
let activeDurationSec = 0;
let activeRequestedTier: InferenceBackendTier = 'wasm';
let activeBackendUsed: InferenceBackendTier = 'wasm';
let activeTuningOffsetCents = 0;
let activePcmSampleRate: 22050 | 44100 = 22050;
let activeRoute: TranscriptionRoute | null = null;
let activeManifest: TranscribeModelManifest | null = null;
let activeModelsBaseUrl = '';
let activeDemotedSet: Set<string> = new Set();
let activeRunDemotions: HwDemotionEntry[] = [];
let activeDetailDemotedToStandard = false;
let activeDeReverbApplied = false;
let activeStemsOnlyConfig: {
  stemModelId: 'stem_bs_roformer_6s' | 'stem_htdemucs_6s';
  fallbackStemModelId?: 'stem_htdemucs_6s';
} | null = null;
let pcmChunks: Float32Array[] = [];
let pcmTotalReceived = 0;
let stereoLeftChunks: Float32Array[] = [];
let stereoRightChunks: Float32Array[] = [];
let stereoTotalReceived = 0;

function recordActiveDemotion(modelKey: string, err: unknown): void {
  activeDemotedSet.add(modelKey);
  if (!activeRunDemotions.some((d) => d.modelKey === modelKey)) {
    activeRunDemotions.push({
      modelKey,
      reason: classifyWebGpuFaultReason(err),
      demotedAt: Date.now(),
    });
  }
}

function resolveModelPreferredTier(
  modelKey: string,
  requestedTier: InferenceBackendTier,
): InferenceBackendTier {
  if (requestedTier !== 'webgpu') return 'wasm';
  if (activeDemotedSet.has('*') || activeDemotedSet.has(modelKey)) return 'wasm';
  return 'webgpu';
}

function resetRunBuffers(): void {
  pcmChunks = [];
  pcmTotalReceived = 0;
  stereoLeftChunks = [];
  stereoRightChunks = [];
  stereoTotalReceived = 0;
}

function toAbsoluteLocalUrl(localPath: string): string {
  return new URL(localPath, ctx.location.origin).href;
}

function postProgress(percent: number, phase: 'separating' | 'transcribing' = 'transcribing'): void {
  ctx.postMessage({
    type: 'progress',
    runId: activeRunId,
    phase,
    percent: Math.max(0, Math.min(100, Math.round(percent))),
  } satisfies WorkerResponseMessage);
}

async function readTensorFloat32(tensor: OrtTensorLike): Promise<Float32Array> {
  if (typeof tensor.getData === 'function') {
    const data = await tensor.getData();
    return data instanceof Float32Array ? data : new Float32Array(data as ArrayLike<number>);
  }
  return tensor.data instanceof Float32Array
    ? tensor.data
    : new Float32Array(tensor.data as ArrayLike<number>);
}

async function readTensorRaw(tensor: OrtTensorLike): Promise<OrtTensorData> {
  if (typeof tensor.getData === 'function') {
    return tensor.getData();
  }
  return tensor.data;
}

async function loadOrtModule(
  tier: InferenceBackendTier,
  modelTier: ModelSizeTier,
  manifest: TranscribeModelManifest,
  baseUrl: string,
): Promise<OrtModuleLike> {
  if (cachedOrt && cachedOrtTier === tier) {
    return cachedOrt;
  }

  const mjsUrl = toAbsoluteLocalUrl(tier === 'webgpu' ? ORT_WEBGPU_MJS_URL : ORT_WASM_MJS_URL);
  const glueUrl = toAbsoluteLocalUrl(tier === 'webgpu' ? ORT_WEBGPU_GLUE_URL : ORT_WASM_GLUE_URL);
  const wasmAssetId: ModelAssetId = tier === 'webgpu' ? 'ort_webgpu_bin' : 'ort_wasm_bin';
  const wasmRemoteUrl = resolveRemoteAssetUrl(manifest, wasmAssetId, baseUrl);

  const ortMod = (await import(/* @vite-ignore */ mjsUrl)) as OrtModuleLike;
  const wasmBinary = await loadCachedTranscribeBinary(wasmRemoteUrl);

  ortMod.env.wasm.numThreads = resolveWorkerWasmThreadCount({
    crossOriginIsolated: Boolean(ctx.crossOriginIsolated),
    hasSharedArrayBuffer: typeof SharedArrayBuffer !== 'undefined',
    maxThreads: modelTier === 'mobile' ? 2 : 8,
  });
  ortMod.env.wasm.proxy = false;
  ortMod.env.wasm.simd = true;
  ortMod.env.wasm.wasmBinary = wasmBinary;
  ortMod.env.wasm.wasmPaths = {
    mjs: glueUrl,
  };
  ortMod.env.logLevel = 'error';

  cachedOrt = ortMod;
  cachedOrtTier = tier;
  return ortMod;
}

async function createSessionWithFallback(
  ort: OrtModuleLike,
  modelBytes: ArrayBuffer,
  preferredTier: InferenceBackendTier,
  options?: {
    modelKey?: string;
    graphOptimizationLevel?: 'disabled' | 'basic' | 'extended' | 'layout' | 'all';
    preferredOutputLocation?: 'cpu' | 'gpu-buffer';
    externalData?: readonly OrtExternalDataBinding[];
  },
): Promise<{ session: OrtSessionLike; provider: InferenceBackendTier }> {
  const effectivePreferred = options?.modelKey
    ? resolveModelPreferredTier(options.modelKey, preferredTier)
    : preferredTier;

  if (effectivePreferred === 'webgpu') {
    try {
      const session = await ort.InferenceSession.create(
        new Uint8Array(modelBytes),
        buildWebGpuSessionOptions({
          graphOptimizationLevel: options?.graphOptimizationLevel ?? 'all',
          preferredOutputLocation: options?.preferredOutputLocation ?? 'gpu-buffer',
          externalData: options?.externalData,
        }),
      );
      return { session, provider: 'webgpu' };
    } catch (err) {
      // Auto-demotion circuit breaker: latch this model and fall back cleanly to WASM SIMD
      if (options?.modelKey) {
        recordActiveDemotion(options.modelKey, err);
      }
    }
  }

  const session = await ort.InferenceSession.create(
    new Uint8Array(modelBytes),
    buildWasmSessionOptions({
      graphOptimizationLevel: options?.graphOptimizationLevel ?? 'all',
      externalData: options?.externalData,
    }),
  );
  return { session, provider: 'wasm' };
}

async function releaseNoteSessions(): Promise<void> {
  if (noteSession) {
    try {
      await noteSession.release();
    } catch {
      // Ignore release errors
    }
    noteSession = null;
  }
  noteSessionBytes = null;
  if (cqt156Session) {
    try {
      await cqt156Session.release();
    } catch {
      // Ignore release errors
    }
    cqt156Session = null;
  }
  cqt156Bytes = null;
  noteSessionKey = null;
}

/**
 * Releases every cached note/beat/chord ORT session before running heavy stem separation
 * so peak WASM heap and GPU VRAM stay strictly bounded across sequential stages.
 */
async function releaseAllTranscriptionSessions(): Promise<void> {
  await releaseNoteSessions();
  if (logMelSession) {
    try {
      await logMelSession.release();
    } catch {
      // Ignore
    }
    logMelSession = null;
  }
  if (beatSession) {
    try {
      await beatSession.release();
    } catch {
      // Ignore
    }
    beatSession = null;
    beatSessionModelId = null;
  }
  if (chordSession) {
    try {
      await chordSession.release();
    } catch {
      // Ignore
    }
    chordSession = null;
  }
}

async function ensureSessionsReady(
  requestedTier: InferenceBackendTier,
  route: TranscriptionRoute,
  manifest: TranscribeModelManifest,
  baseUrl: string,
): Promise<InferenceBackendTier> {
  let ort: OrtModuleLike;
  let effectiveTier: InferenceBackendTier = requestedTier;

  try {
    ort = await loadOrtModule(requestedTier, route.modelTier, manifest, baseUrl);
  } catch {
    if (requestedTier === 'webgpu') {
      effectiveTier = 'wasm';
      ort = await loadOrtModule('wasm', route.modelTier, manifest, baseUrl);
    } else {
      throw new Error('Failed to initialize transcription runtime');
    }
  }

  // 1. Guitab DSP & Chordonomicon bigram constants (tiny ~73 KB JSON; only required for Guitab)
  if (route.noteEngine === 'guitab' && !cachedGuitabDsp) {
    const dspUrl = resolveRemoteAssetUrl(manifest, 'guitab_dsp', baseUrl);
    cachedGuitabDsp = await loadCachedTranscribeJson<GuitabDspConstants>(dspUrl);
  }

  // 2. Primary note model session(s): keep strictly one model family in RAM.
  //    Route Okarina (`okarina_l`/`okarina_m` + `cqt156`) to multi-threaded WASM SIMD
  //    to avoid WebGPU CPU-partition overhead on its 3 LSTM layers.
  //    Ephemeral vocal (`game`/`swift_f0`) and drum (`adtof`) sessions instantiate and dispose
  //    strictly inside their own `try/finally` runners so peak RAM stays flat.
  if (route.noteEngine === 'guitab' || route.noteEngine === 'okarina') {
    const desiredKey = `${route.noteEngine}:${route.noteModelId}`;
    if (noteSessionKey !== desiredKey || !noteSession) {
      await releaseNoteSessions();
      const noteUrl = resolveRemoteAssetUrl(manifest, route.noteModelId, baseUrl);
      const noteEntry = manifest.files[route.noteModelId];
      noteSessionBytes = await loadCachedTranscribeBinary(noteUrl, undefined, {
        remotePath: noteEntry?.storage === 'opfs' ? noteEntry.path : undefined,
        baseUrl,
      });
      const noteExternalData = await loadCachedExternalDataBindings(
        manifest,
        route.noteModelId,
        { baseUrl },
      );
      const notePreferredTier: InferenceBackendTier =
        route.noteEngine === 'okarina' ? 'wasm' : effectiveTier;
      const created = await createSessionWithFallback(ort, noteSessionBytes, notePreferredTier, {
        modelKey: route.noteModelId,
        externalData: noteExternalData,
      });
      noteSession = created.session;
      noteSessionProvider = created.provider;

      if (route.noteEngine === 'okarina') {
        const cqtUrl = resolveRemoteAssetUrl(manifest, 'cqt156', baseUrl);
        cqt156Bytes = await loadCachedTranscribeBinary(cqtUrl);
        const cqtCreated = await createSessionWithFallback(ort, cqt156Bytes, 'wasm');
        cqt156Session = cqtCreated.session;
        cqt156Provider = cqtCreated.provider;
      }

      noteSessionKey = desiredKey;
    }
  } else {
    await releaseNoteSessions();
    noteSessionProvider = 'wasm';
  }

  // 3. Beat This! logmel + beat tracker (WASM SIMD for exact float parity & zero INT8 GPU quirks)
  //    Skipped on Solo Piano when PM2S symbolic beat tracking is active (saves ~26.5 MB download).
  const allTargets = route.targets && route.targets.length > 0 ? route.targets : [route.instrument];
  const usesSoloPm2sBeatOnly =
    route.recordingMode === 'solo' &&
    allTargets.length === 1 &&
    allTargets[0] === 'piano' &&
    !route.skipPm2s;

  if (!usesSoloPm2sBeatOnly) {
    if (!logMelSession) {
      const logMelUrl = resolveRemoteAssetUrl(manifest, 'logmel', baseUrl);
      const bytes = await loadCachedTranscribeBinary(logMelUrl);
      const created = await createSessionWithFallback(ort, bytes, 'wasm');
      logMelSession = created.session;
    }

    if (!beatSession || beatSessionModelId !== route.beatModelId) {
      if (beatSession) {
        try {
          await beatSession.release();
        } catch {
          // Ignore
        }
        beatSession = null;
      }
      const beatUrl = resolveRemoteAssetUrl(manifest, route.beatModelId, baseUrl);
      const bytes = await loadCachedTranscribeBinary(beatUrl);
      const created = await createSessionWithFallback(ort, bytes, 'wasm');
      beatSession = created.session;
      beatSessionModelId = route.beatModelId;
    }
  }

  return noteSessionProvider;
}

function concatPcmChunks(): Float32Array {
  const out = new Float32Array(pcmTotalReceived);
  let offset = 0;
  for (const chunk of pcmChunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

function concatStereoChunks(): { left: Float32Array; right: Float32Array } {
  const left = new Float32Array(stereoTotalReceived);
  const right = new Float32Array(stereoTotalReceived);
  let offset = 0;
  for (let i = 0; i < stereoLeftChunks.length; i += 1) {
    const lc = stereoLeftChunks[i];
    const rc = stereoRightChunks[i];
    left.set(lc, offset);
    right.set(rc, offset);
    offset += lc.length;
  }
  return { left, right };
}

async function runNoteSessionWithFallback(
  feeds: Record<string, OrtTensorLike>,
  fallbackFactory: () => Record<string, OrtTensorLike>,
): Promise<Record<string, OrtTensorLike>> {
  if (!cachedOrt || !noteSession) {
    throw new Error('Note transcription session not initialized');
  }

  try {
    if (noteSessionProvider === 'webgpu') {
      return await runWithWebGpuErrorScopes(cachedOrt, () => noteSession!.run(feeds));
    }
    return await noteSession.run(feeds);
  } catch (err) {
    if (noteSessionProvider === 'webgpu' && noteSessionBytes) {
      if (activeRoute?.noteModelId) {
        recordActiveDemotion(activeRoute.noteModelId, err);
      }
      try {
        await noteSession.release();
      } catch {
        // Ignore
      }
      const fb = await createSessionWithFallback(cachedOrt, noteSessionBytes, 'wasm');
      noteSession = fb.session;
      noteSessionProvider = 'wasm';
      activeBackendUsed = 'wasm';
      const retryFeeds = fallbackFactory();
      try {
        return await noteSession.run(retryFeeds);
      } finally {
        for (const t of Object.values(retryFeeds)) t.dispose?.();
      }
    }
    throw err;
  }
}

async function runGuitabTranscription(
  calibratedPcm22050: Float32Array,
  calibratedDurationSec: number,
  route: TranscriptionRoute,
  progressRange: readonly [number, number] = [5, 72],
): Promise<RawNoteCandidate[]> {
  if (!cachedOrt || !noteSession || !cachedGuitabDsp) {
    throw new Error('Guitab session or DSP constants not initialized');
  }

  const [pStart, pEnd] = progressRange;
  const pSpan = Math.max(1, pEnd - pStart);
  const cqtEnd = pStart + pSpan * 0.2;

  // First 20% of range: Browser CQT spectrogram (exact librosa parity)
  const cqt = computeGuitabCqt(calibratedPcm22050, cachedGuitabDsp, (frac) => {
    postProgress(pStart + frac * (cqtEnd - pStart));
  });
  if (cqt.frames <= 0) return [];

  const inputName = noteSession.inputNames[0] ?? 'x';
  // Remaining 80% of range: Overlapping 432-frame windows (strict batch_size = 1)
  const probs = await predictGuitabWindows(
    cqt.data,
    cqt.frames,
    GUITAB_N_BINS,
    async (windowFlat) => {
      const makeFeeds = () => ({
        [inputName]: new cachedOrt!.Tensor('float32', windowFlat, [
          1,
          GUITAB_WINDOW_FRAMES,
          GUITAB_N_BINS,
        ]),
      });
      const feeds = makeFeeds();
      let outputs: Record<string, OrtTensorLike>;
      try {
        outputs = await runNoteSessionWithFallback(feeds, makeFeeds);
      } finally {
        for (const t of Object.values(feeds)) t.dispose?.();
      }
      try {
        const tabTensor = outputs.tab ?? outputs[noteSession!.outputNames[0]];
        const onsetTensor = outputs.onset ?? outputs[noteSession!.outputNames[1]];
        const tabData = (await readTensorFloat32(tabTensor)).slice();
        const onsetData = (await readTensorFloat32(onsetTensor)).slice();
        return { tab: tabData, onset: onsetData };
      } finally {
        for (const t of Object.values(outputs)) t.dispose?.();
      }
    },
    (frac) => {
      postProgress(cqtEnd + frac * (pEnd - cqtEnd));
    },
  );

  const calibratedOnset =
    route.noteModelId === 'guitab_e24' ? GUITAB_E24_ONSET_THRESHOLD : GUITAB_E25_ONSET_THRESHOLD;

  return decodeGuitabPosteriors(probs, {
    calibratedOnsetThreshold: calibratedOnset,
    maxDurationSec: calibratedDurationSec,
    minConfidence: 0.15,
  });
}

async function runOkarinaTranscription(
  calibratedPcm22050: Float32Array,
  calibratedDurationSec: number,
  route: TranscriptionRoute,
  manifest: TranscribeModelManifest,
  progressRange: readonly [number, number] = [7, 72],
): Promise<RawNoteCandidate[]> {
  if (!cachedOrt || !noteSession || !cqt156Session) {
    throw new Error('Okarina sessions not initialized');
  }

  const [pStart, pEnd] = progressRange;
  const pSpan = Math.max(1, pEnd - pStart);
  const winStart = pStart + pSpan * 0.05;

  postProgress(pStart);
  const rawPcm16k = resample22050To16000(calibratedPcm22050);
  if (rawPcm16k.length === 0) return [];
  // Normalize RMS (~0.21, peak <= 0.95) before cqt156.onnx because okarina applies log10(cqt_mag + 1)
  const pcm16k = normalizeOkarinaPcm16k(rawPcm16k);

  const totalFrames = Math.ceil(pcm16k.length / OKARINA_HOP);
  const plans = planOkarinaWindows(totalFrames);
  if (plans.length === 0) return [];

  const targetPart: OkarinaTargetPart = route.okarinaPart ?? 'other';
  const modelKey = route.noteModelId === 'okarina_m' ? 'okarina_m' : 'okarina_l';
  const isBassTarget = isBassInstrument(route.instrument);
  const isSoloBassFusion = route.recordingMode === 'solo' && isBassTarget;
  const lowestOpenMidi = getLowestOpenMidiForTuning({
    instrument: route.instrument,
    tuningId: route.tuningId,
    customTuning: route.customTuning,
  });
  // Mandatory low-end `other + bass` head fusion (MIDI 33..52) for 7-String Guitar AND
  // drop-tuned/baritone 6-string guitars extending below E2 (MIDI 40), on BOTH Solo & Full-mix stems.
  const isLowGuitarFusion =
    route.instrument === 'guitar-7' ||
    (route.instrument === 'guitar-6' && lowestOpenMidi < 40);

  const metaThresholds = manifest.okarinaThresholds?.[modelKey]?.off?.[targetPart];
  const [calibratedThOn, rawCalibratedThSus] =
    metaThresholds && metaThresholds.length === 2
      ? metaThresholds
      : DEFAULT_OKARINA_THRESHOLDS[targetPart];
  // Relax solo bass sustain threshold so short plucked bass notes never drop out
  const calibratedThSus = isSoloBassFusion
    ? Math.min(rawCalibratedThSus, OKARINA_SOLO_BASS_TH_SUS)
    : rawCalibratedThSus;

  // Permissive onset floor for Stage 3 sensitivity slider while preserving calibrated sustain hysteresis
  const decodeOnsetFloor = Math.max(0.05, calibratedThOn * 0.45);
  const decoder = new OkarinaStreamingDecoder(decodeOnsetFloor, calibratedThSus);
  const decodedFrameNotes: DecodedOkarinaFrameNote[] = [];

  // Secondary head decoder running over the exact same Okarina forward pass:
  // - Solo Bass: fuses `bass` + `other` heads (Full-mix Bass stays strictly on `bass` head)
  // - 7-String / Drop-tuned Guitar: fuses `other` + `bass` heads in MIDI 33..52 (Solo & Full-mix)
  const secondaryPart: OkarinaTargetPart | null = isSoloBassFusion
    ? 'other'
    : isLowGuitarFusion
      ? 'bass'
      : null;
  const secMetaThresholds = secondaryPart
    ? manifest.okarinaThresholds?.[modelKey]?.off?.[secondaryPart]
    : undefined;
  const [secThOn, rawSecThSus] =
    secMetaThresholds && secMetaThresholds.length === 2
      ? secMetaThresholds
      : secondaryPart
        ? DEFAULT_OKARINA_THRESHOLDS[secondaryPart]
        : [0.15, 0.2];
  const secThSus =
    secondaryPart === 'bass' ? Math.min(rawSecThSus, OKARINA_SOLO_BASS_TH_SUS) : rawSecThSus;
  const secondaryDecoder = secondaryPart
    ? new OkarinaStreamingDecoder(Math.max(0.05, secThOn * 0.45), secThSus)
    : null;
  const decodedSecondaryFrameNotes: DecodedOkarinaFrameNote[] = [];

  const audioWindow = new Float32Array(OKARINA_WINDOW_SAMPLES);
  const cqtInputName = cqt156Session.inputNames[0] ?? 'audio';
  const netInputName = noteSession.inputNames[0] ?? 'cqt_mag';

  for (let wIdx = 0; wIdx < plans.length; wIdx += 1) {
    const plan = plans[wIdx];
    fillOkarinaAudioWindow(pcm16k, plan.windowStartFrame, audioWindow);

    // 1. Run cqt156.onnx (strict batch_size = 1)
    let cqtMagData: Float32Array;
    const cqtTensor = new cachedOrt.Tensor('float32', audioWindow, [1, OKARINA_WINDOW_SAMPLES]);
    let cqtOutputs: Record<string, OrtTensorLike>;
    try {
      try {
        cqtOutputs = await cqt156Session.run({ [cqtInputName]: cqtTensor });
      } catch (err) {
        if (cqt156Provider === 'webgpu' && cqt156Bytes) {
          try {
            await cqt156Session.release();
          } catch {
            // Ignore
          }
          const fb = await createSessionWithFallback(cachedOrt, cqt156Bytes, 'wasm');
          cqt156Session = fb.session;
          cqt156Provider = 'wasm';
          cqtOutputs = await cqt156Session.run({ [cqtInputName]: cqtTensor });
        } else {
          throw err;
        }
      }
      const cqtOutTensor = cqtOutputs.cqt_mag ?? cqtOutputs[cqt156Session.outputNames[0]];
      cqtMagData = (await readTensorFloat32(cqtOutTensor)).slice();
      for (const t of Object.values(cqtOutputs)) t.dispose?.();
    } finally {
      cqtTensor.dispose?.();
    }

    maskOkarinaCqtOutOfRange(cqtMagData, plan.windowStartFrame, totalFrames);

    // 2. Run okarina_l.onnx / okarina_m.onnx (strict batch_size = 1)
    const makeNetFeeds = () => ({
      [netInputName]: new cachedOrt!.Tensor('float32', cqtMagData, [
        1,
        OKARINA_CHUNK,
        OKARINA_N_BINS,
      ]),
    });
    const netFeeds = makeNetFeeds();
    let netOutputs: Record<string, OrtTensorLike>;
    try {
      netOutputs = await runNoteSessionWithFallback(netFeeds, makeNetFeeds);
    } finally {
      for (const t of Object.values(netFeeds)) t.dispose?.();
    }

    try {
      const onsetTensor = netOutputs.onset ?? netOutputs[noteSession.outputNames[0]];
      const sustainTensor = netOutputs.sustain ?? netOutputs[noteSession.outputNames[1]];
      const onsetAll = await readTensorFloat32(onsetTensor);
      const sustainAll = await readTensorFloat32(sustainTensor);
      const keepRows = plan.localKeepEnd - plan.localKeepStart;

      // Extract active head (`bass` or `other`; `vocal` head ignored)
      const onsetSlice = sliceOkarinaPartFrames(
        onsetAll,
        targetPart,
        plan.localKeepStart,
        plan.localKeepEnd,
      );
      const sustainSlice = sliceOkarinaPartFrames(
        sustainAll,
        targetPart,
        plan.localKeepStart,
        plan.localKeepEnd,
      );
      decodedFrameNotes.push(...decoder.push(onsetSlice, sustainSlice, keepRows));

      if (secondaryDecoder && secondaryPart) {
        const secOnsetSlice = sliceOkarinaPartFrames(
          onsetAll,
          secondaryPart,
          plan.localKeepStart,
          plan.localKeepEnd,
        );
        const secSustainSlice = sliceOkarinaPartFrames(
          sustainAll,
          secondaryPart,
          plan.localKeepStart,
          plan.localKeepEnd,
        );
        decodedSecondaryFrameNotes.push(
          ...secondaryDecoder.push(secOnsetSlice, secSustainSlice, keepRows),
        );
      }
    } finally {
      for (const t of Object.values(netOutputs)) t.dispose?.();
    }

    postProgress(winStart + ((wIdx + 1) / plans.length) * (pEnd - winStart));
  }

  decodedFrameNotes.push(...decoder.finish());
  const primaryCandidates = convertOkarinaNotesToCandidates(
    decodedFrameNotes,
    calibratedThOn,
    calibratedDurationSec,
    0.15,
  );

  if (isSoloBassFusion && secondaryDecoder) {
    decodedSecondaryFrameNotes.push(...secondaryDecoder.finish());
    const otherCandidates = convertOkarinaNotesToCandidates(
      decodedSecondaryFrameNotes,
      secThOn,
      calibratedDurationSec,
      0.15,
    );
    const minBassMidi =
      route.instrument === 'bass-5'
        ? Math.min(OKARINA_BASS5_MIN_MIDI, lowestOpenMidi)
        : OKARINA_SOLO_BASS_MIN_MIDI;
    return fuseSoloBassHeadCandidates(primaryCandidates, otherCandidates, {
      minMidi: minBassMidi,
      maxMidi: OKARINA_SOLO_BASS_MAX_MIDI,
    });
  }

  if (isBassTarget) {
    const minBassMidi =
      route.instrument === 'bass-5'
        ? Math.min(OKARINA_BASS5_MIN_MIDI, lowestOpenMidi)
        : OKARINA_SOLO_BASS_MIN_MIDI;
    return primaryCandidates.filter(
      (n) => n.midiPitch >= minBassMidi && n.midiPitch <= OKARINA_SOLO_BASS_MAX_MIDI,
    );
  }

  if (isLowGuitarFusion && secondaryDecoder) {
    decodedSecondaryFrameNotes.push(...secondaryDecoder.finish());
    const bassCandidates = convertOkarinaNotesToCandidates(
      decodedSecondaryFrameNotes,
      secThOn,
      calibratedDurationSec,
      0.15,
    );
    return fuseLowGuitarHeadCandidates(primaryCandidates, bassCandidates);
  }

  if (route.instrument === 'ukulele') {
    const minUkeMidi = Math.min(OKARINA_UKULELE_MIN_MIDI, lowestOpenMidi);
    return primaryCandidates.filter(
      (n) => n.midiPitch >= minUkeMidi && n.midiPitch <= OKARINA_UKULELE_MAX_MIDI,
    );
  }

  return primaryCandidates;
}

/**
 * Runs `SwiftF0` (`lars76/swift-f0` v0.3.0, 135 KB MIT) strictly on WASM SIMD CPU EP.
 * Peak-normalizes vocal PCM (`peak >= 0.5`, silence-gated) so quiet `-35 dBFS` singing
 * never drops out, then segments pitch contours with `pitch_hold_ms = 80 ms` + loudness-dip DP.
 */
async function runSwiftF0VocalTranscription(
  pcmSource: Float32Array,
  sourceSampleRate: 22050 | 44100,
  durationSec: number,
  manifest: TranscribeModelManifest,
  baseUrl: string,
  progressRange: readonly [number, number] = [5, 72],
  allowNetworkFallback = false,
): Promise<RawNoteCandidate[]> {
  if (!cachedOrt || pcmSource.length === 0) return [];

  const [pStart, pEnd] = progressRange;
  const pSpan = Math.max(1, pEnd - pStart);
  postProgress(pStart);

  await releaseNoteSessions();
  const raw16k =
    sourceSampleRate === 44100
      ? resample44100To16000(pcmSource)
      : resample22050To16000(pcmSource);
  if (raw16k.length === 0) return [];

  const { pcm: pcm16k } = peakNormalizeVocalPcm16k(raw16k);
  const plans = planSwiftF0Windows(pcm16k.length);
  if (plans.length === 0) return [];

  let swiftSession: OrtSessionLike | null = null;
  try {
    let bytes: ArrayBuffer;
    const swiftUrl = resolveRemoteAssetUrl(manifest, 'swift_f0', baseUrl);
    try {
      bytes = await loadCachedTranscribeBinary(swiftUrl);
    } catch {
      if (!allowNetworkFallback) throw new Error('SwiftF0 model not cached');
      bytes = await loadOrFetchVerifiedTranscribeAsset(manifest, 'swift_f0', { baseUrl });
    }
    const created = await createSessionWithFallback(cachedOrt, bytes, 'wasm');
    swiftSession = created.session;

    const totalFrames = plans[plans.length - 1].endFrame;
    const timestamps = new Float64Array(totalFrames);
    const pitchHz = new Float64Array(totalFrames);
    const confidence = new Float64Array(totalFrames);
    const loudnessDb = new Float64Array(totalFrames);

    const fminTensor = new cachedOrt.Tensor('float32', new Float32Array([SWIFT_F0_VOCAL_FMIN]), []);
    const fmaxTensor = new cachedOrt.Tensor('float32', new Float32Array([SWIFT_F0_VOCAL_FMAX]), []);

    try {
      for (let wIdx = 0; wIdx < plans.length; wIdx += 1) {
        const plan = plans[wIdx];
        const winSlice = pcm16k.slice(plan.sampleStart, plan.sampleEnd);
        const audioTensor = new cachedOrt.Tensor('float32', winSlice, [1, winSlice.length]);
        let outputs: Record<string, OrtTensorLike>;
        try {
          outputs = await swiftSession.run({
            audio: audioTensor,
            fmin: fminTensor,
            fmax: fmaxTensor,
          });
        } finally {
          audioTensor.dispose?.();
        }

        try {
          const pitchTensor = outputs.pitch ?? outputs[swiftSession.outputNames[0]];
          const confTensor = outputs.confidence ?? outputs[swiftSession.outputNames[1]];
          const pitchData = (await readTensorRaw(pitchTensor)) as ArrayLike<number>;
          const confData = (await readTensorRaw(confTensor)) as ArrayLike<number>;
          const stats = computeSwiftF0WindowStats(winSlice, pitchData, confData);

          for (let i = 0; i < plan.keepCount; i += 1) {
            const dst = plan.startFrame + i;
            const src = plan.keepOffset + i;
            if (dst < totalFrames && src < stats.pitchHz.length) {
              timestamps[dst] = dst * SWIFT_F0_FRAME_PERIOD;
              pitchHz[dst] = stats.pitchHz[src];
              confidence[dst] = stats.confidence[src];
              loudnessDb[dst] = stats.loudnessDb[src];
            }
          }
        } finally {
          for (const t of Object.values(outputs)) t.dispose?.();
        }

        postProgress(pStart + ((wIdx + 1) / plans.length) * pSpan * 0.92);
      }
    } finally {
      fminTensor.dispose?.();
      fmaxTensor.dispose?.();
    }

    const notes = segmentSwiftF0Notes(
      { timestamps, pitchHz, confidence, loudnessDb },
      { maxDurationSec: durationSec },
    );
    postProgress(pEnd);
    return notes;
  } finally {
    if (swiftSession) {
      await swiftSession.release().catch(() => {});
      swiftSession = null;
    }
  }
}

/**
 * Runs `openvpi/GAME 1.0 Small` (5 FP32 opset-17 graphs) chunked on WASM SIMD CPU EP,
 * disposing every session strictly sequentially in `finally`. Automatically falls back
 * cleanly to `SwiftF0` if GAME fails/OOMs on a low-memory desktop device.
 */
async function runGameVocalTranscription(
  pcm44100: Float32Array,
  durationSec: number,
  manifest: TranscribeModelManifest,
  baseUrl: string,
  progressRange: readonly [number, number] = [5, 72],
): Promise<{ notes: RawNoteCandidate[]; engineUsed: 'game' | 'swift_f0' }> {
  if (!cachedOrt || pcm44100.length === 0) {
    return { notes: [], engineUsed: 'game' };
  }

  const [pStart, pEnd] = progressRange;
  const pSpan = Math.max(1, pEnd - pStart);
  postProgress(pStart);

  await releaseNoteSessions();

  const plans = planGameChunks(pcm44100.length);
  if (plans.length === 0) return { notes: [], engineUsed: 'game' };

  let encSess: OrtSessionLike | null = null;
  let dur2bdSess: OrtSessionLike | null = null;
  let segSess: OrtSessionLike | null = null;
  let bd2durSess: OrtSessionLike | null = null;
  let estSess: OrtSessionLike | null = null;

  try {
    const loadWasmSession = async (assetId: ModelAssetId): Promise<OrtSessionLike> => {
      const url = resolveRemoteAssetUrl(manifest, assetId, baseUrl);
      const bytes = await loadCachedTranscribeBinary(url);
      const created = await createSessionWithFallback(cachedOrt!, bytes, 'wasm');
      return created.session;
    };

    encSess = await loadWasmSession('game_encoder');
    dur2bdSess = await loadWasmSession('game_dur2bd');
    segSess = await loadWasmSession('game_segmenter');
    bd2durSess = await loadWasmSession('game_bd2dur');
    estSess = await loadWasmSession('game_estimator');

    const langTensor = new cachedOrt.Tensor('int64', BigInt64Array.from([0n]), [1]);
    const segThTensor = new cachedOrt.Tensor('float32', new Float32Array([GAME_SEG_THRESHOLD]), []);
    const segRadTensor = new cachedOrt.Tensor(
      'int64',
      BigInt64Array.from([BigInt(GAME_SEG_RADIUS)]),
      [],
    );
    const estThTensors = GAME_EST_PROBE_THRESHOLDS.map(
      (th) => new cachedOrt!.Tensor('float32', new Float32Array([th]), []),
    );

    const chunkOutputs: Array<{ plan: (typeof plans)[number]; notes: RawNoteCandidate[] }> = [];

    try {
      for (let cIdx = 0; cIdx < plans.length; cIdx += 1) {
        const plan = plans[cIdx];
        const chunkPcm = pcm44100.slice(plan.startSample, plan.endSample);
        const waveTensor = new cachedOrt.Tensor('float32', chunkPcm, [1, chunkPcm.length]);
        const durTensor = new cachedOrt.Tensor('float32', new Float32Array([plan.durationSec]), [1]);
        const knownDurTensor = new cachedOrt.Tensor(
          'float32',
          new Float32Array([plan.durationSec]),
          [1, 1],
        );

        let encOut: Record<string, OrtTensorLike> | null = null;
        let durOut: Record<string, OrtTensorLike> | null = null;
        let bdOut: Record<string, OrtTensorLike> | null = null;
        let currentBoundaries: OrtTensorLike | null = null;

        try {
          encOut = await encSess.run({ waveform: waveTensor, duration: durTensor });
          const xSeg = encOut.x_seg;
          const xEst = encOut.x_est;
          const maskT = encOut.maskT;

          durOut = await dur2bdSess.run({ durations: knownDurTensor, maskT });
          const knownBoundaries = durOut.boundaries;
          currentBoundaries = knownBoundaries;

          for (let step = 0; step < GAME_D3PM_NSTEPS; step += 1) {
            const tTensor = new cachedOrt.Tensor(
              'float32',
              new Float32Array([step / GAME_D3PM_NSTEPS]),
              [1],
            );
            let segOut: Record<string, OrtTensorLike>;
            try {
              segOut = await segSess.run({
                x_seg: xSeg,
                language: langTensor,
                known_boundaries: knownBoundaries,
                prev_boundaries: currentBoundaries,
                t: tTensor,
                maskT,
                threshold: segThTensor,
                radius: segRadTensor,
              });
            } finally {
              tTensor.dispose?.();
            }
            if (currentBoundaries !== knownBoundaries) {
              currentBoundaries.dispose?.();
            }
            currentBoundaries = segOut.boundaries;
          }

          bdOut = await bd2durSess.run({ boundaries: currentBoundaries, maskT });
          const durationsArr = Array.from(await readTensorFloat32(bdOut.durations));
          const maskNArr = Array.from((await readTensorRaw(bdOut.maskN)) as ArrayLike<number>);

          const probePresences: Array<ArrayLike<number>> = [];
          let scoresArr: Float32Array = new Float32Array(durationsArr.length);

          for (let pIdx = 0; pIdx < estThTensors.length; pIdx += 1) {
            const estOut = await estSess.run({
              x_est: xEst,
              boundaries: currentBoundaries,
              maskT,
              maskN: bdOut.maskN,
              threshold: estThTensors[pIdx],
            });
            try {
              const presRaw = (await readTensorRaw(estOut.presence)) as ArrayLike<number>;
              probePresences.push(Array.from(presRaw));
              if (pIdx === 0) {
                scoresArr = (await readTensorFloat32(estOut.scores)).slice();
              }
            } finally {
              for (const t of Object.values(estOut)) t.dispose?.();
            }
          }

          const notes = decodeGameChunkRegions({
            durations: durationsArr,
            maskN: maskNArr,
            probePresences,
            scores: scoresArr,
            chunkStartSec: plan.startSec,
            chunkDurationSec: plan.durationSec,
          });
          chunkOutputs.push({ plan, notes });
        } finally {
          waveTensor.dispose?.();
          durTensor.dispose?.();
          knownDurTensor.dispose?.();
          if (currentBoundaries && durOut && currentBoundaries !== durOut.boundaries) {
            currentBoundaries.dispose?.();
          }
          if (bdOut) {
            for (const t of Object.values(bdOut)) t.dispose?.();
          }
          if (durOut) {
            for (const t of Object.values(durOut)) t.dispose?.();
          }
          if (encOut) {
            for (const t of Object.values(encOut)) t.dispose?.();
          }
        }

        postProgress(pStart + ((cIdx + 1) / plans.length) * pSpan);
      }
    } finally {
      langTensor.dispose?.();
      segThTensor.dispose?.();
      segRadTensor.dispose?.();
      for (const t of estThTensors) t.dispose?.();
    }

    return {
      notes: stitchGameChunkNotes(chunkOutputs, durationSec),
      engineUsed: 'game',
    };
  } catch (err) {
    if (err instanceof TypeError || err instanceof ReferenceError) {
      throw err;
    }
    // Cleanly dispose any partially initialized GAME sessions before falling back to SwiftF0
    for (const s of [encSess, dur2bdSess, segSess, bd2durSess, estSess]) {
      if (s) await s.release().catch(() => {});
    }
    encSess = null;
    dur2bdSess = null;
    segSess = null;
    bd2durSess = null;
    estSess = null;

    const fallbackNotes = await runSwiftF0VocalTranscription(
      pcm44100,
      44100,
      durationSec,
      manifest,
      baseUrl,
      progressRange,
      true,
    );
    return { notes: fallbackNotes, engineUsed: 'swift_f0' };
  } finally {
    for (const s of [encSess, dur2bdSess, segSess, bd2durSess, estSess]) {
      if (s) await s.release().catch(() => {});
    }
  }
}

/**
 * Invisible Auto-Gated Room Cleanup (`T2` / `T3` Desktop WebGPU ONLY):
 * Runs pure-TS `< 10 ms` room-reverb estimation first; on wet/reverberant audio,
 * silently runs Mel-Band RoFormer De-Reverb on WebGPU with strict `session.release()`
 * in `finally`. On any dry clip, T0/T1 device, quota/offline miss, or WebGPU fault,
 * silently returns the untouched input audio (zero crash, zero banner).
 */
async function maybeApplyAutoDeReverbStereo(options: {
  left: Float32Array;
  right: Float32Array;
  route: TranscriptionRoute;
  manifest: TranscribeModelManifest;
  baseUrl: string;
}): Promise<{ left: Float32Array; right: Float32Array; applied: boolean }> {
  const { left, right, route, manifest, baseUrl } = options;
  if (
    !route.allowAutoDeReverb ||
    activeRequestedTier !== 'webgpu' ||
    !cachedOrt ||
    activeDemotedSet.has('*') ||
    activeDemotedSet.has('dereverb_mbr') ||
    !manifest.files.dereverb_mbr
  ) {
    return { left, right, applied: false };
  }

  const probeMono = downmixStereoToMono44100(left, right);
  const est = estimateRoomReverb(probeMono, 44100);
  if (!est.isWet) {
    return { left, right, applied: false };
  }

  try {
    const modelBytes = await loadOrFetchVerifiedTranscribeAsset(manifest, 'dereverb_mbr', {
      baseUrl,
    });
    const externalData = await loadCachedExternalDataBindings(manifest, 'dereverb_mbr', {
      baseUrl,
    });
    const out = await runWebGpuDeReverbStereo({
      ort: cachedOrt as unknown as DeReverbOrtModuleLike,
      modelBytes,
      externalData,
      left,
      right,
    });
    activeDeReverbApplied = true;
    return { left: out.left, right: out.right, applied: true };
  } catch (err) {
    const reason = classifyWebGpuFaultReason(err);
    if (reason === 'oom' || reason === 'validation' || reason === 'corrupt-output') {
      recordActiveDemotion('dereverb_mbr', err);
    }
    return { left, right, applied: false };
  }
}

async function maybeApplyAutoDeReverbMono(options: {
  pcm: Float32Array;
  sampleRate: 22050 | 44100;
  route: TranscriptionRoute;
  manifest: TranscribeModelManifest;
  baseUrl: string;
}): Promise<{ pcm: Float32Array; applied: boolean }> {
  const { pcm, sampleRate, route, manifest, baseUrl } = options;
  if (
    pcm.length === 0 ||
    !route.allowAutoDeReverb ||
    activeRequestedTier !== 'webgpu' ||
    !cachedOrt ||
    activeDemotedSet.has('*') ||
    activeDemotedSet.has('dereverb_mbr') ||
    !manifest.files.dereverb_mbr
  ) {
    return { pcm, applied: false };
  }

  const est = estimateRoomReverb(pcm, sampleRate);
  if (!est.isWet) {
    return { pcm, applied: false };
  }

  // Upsample 22.05 kHz mono linearly to 44.1 kHz only when wet solo clip triggers De-Reverb
  let mono44 = pcm;
  if (sampleRate === 22050) {
    const up = new Float32Array(pcm.length * 2);
    for (let i = 0; i < pcm.length; i += 1) {
      const a = pcm[i];
      const b = i + 1 < pcm.length ? pcm[i + 1] : a;
      up[i * 2] = a;
      up[i * 2 + 1] = 0.5 * (a + b);
    }
    mono44 = up;
  }

  const res = await maybeApplyAutoDeReverbStereo({
    left: mono44,
    right: mono44,
    route,
    manifest,
    baseUrl,
  });
  if (!res.applied) {
    return { pcm, applied: false };
  }
  const cleanMono44 = downmixStereoToMono44100(res.left, res.right);
  return {
    pcm: sampleRate === 22050 ? decimateMono44100To22050(cleanMono44) : cleanMono44,
    applied: true,
  };
}

/**
 * Runs `ADTOF` (`adtof_drums.onnx`, 2.17 MB, 44.1 kHz mono with baked-in madmom 84-band spectrogram)
 * strictly on WASM SIMD, applies calibrated per-class peak picking + ~35 ms flam-safe double-trigger
 * guard + pure-TS closed/open hi-hat decay classification, and disposes its session in `finally`.
 *
 * On verified T3 Desktop `High detail` (`route.useLarsNetSubStems === true`), sequentially runs
 * `polimi-ispl/larsnet` 5-stem U-Nets on WebGPU (releasing each U-Net before loading the next)
 * to unlock velocity/ghost-notes, High/Mid/Floor Tom pitch discrimination, and Ride vs. Crash.
 * Any WebGPU fault immediately latches `t3_high_detail` demotion and completes seamlessly on Standard.
 */
async function runAdtofDrumTranscription(
  pcm44100: Float32Array,
  durationSec: number,
  manifest: TranscribeModelManifest,
  baseUrl: string,
  progressRange: readonly [number, number] = [5, 72],
  options?: {
    useLarsNetSubStems?: boolean;
  },
): Promise<RawNoteCandidate[]> {
  if (!cachedOrt || pcm44100.length === 0) return [];

  const [pStart, pEnd] = progressRange;
  const pSpan = Math.max(1, pEnd - pStart);
  postProgress(pStart);

  await releaseNoteSessions();

  const plans = planAdtofChunks(pcm44100.length);
  if (plans.length === 0) return [];

  const wantLarsNet = Boolean(
    options?.useLarsNetSubStems &&
      activeRequestedTier === 'webgpu' &&
      !activeDemotedSet.has('*') &&
      !activeDemotedSet.has('t3_high_detail') &&
      LARSNET_STEM_ORDER.every((stem) => Boolean(manifest.files[`larsnet_${stem}` as ModelAssetId])),
  );

  let adtofSession: OrtSessionLike | null = null;
  let stitched: Float32Array;
  const totalFrames = Math.ceil(pcm44100.length / ADTOF_HOP_SAMPLES);

  try {
    const adtofUrl = resolveRemoteAssetUrl(manifest, 'adtof_drums', baseUrl);
    const bytes = await loadCachedTranscribeBinary(adtofUrl);
    const created = await createSessionWithFallback(cachedOrt, bytes, 'wasm');
    adtofSession = created.session;

    const inputName = adtofSession.inputNames[0] ?? 'waveform';
    const chunkOutputs: Array<{
      plan: (typeof plans)[number];
      activations: Float32Array;
      frames: number;
    }> = [];

    const adtofWeight = wantLarsNet ? 0.35 : 0.92;
    for (let cIdx = 0; cIdx < plans.length; cIdx += 1) {
      const plan = plans[cIdx];
      const slice = pcm44100.slice(plan.startSample, plan.endSample);
      const waveTensor = new cachedOrt.Tensor('float32', slice, [1, slice.length]);
      let outputs: Record<string, OrtTensorLike>;
      try {
        outputs = await adtofSession.run({ [inputName]: waveTensor });
      } finally {
        waveTensor.dispose?.();
      }

      try {
        const actTensor = outputs.activations ?? outputs[adtofSession.outputNames[0]];
        const frames = Number(actTensor.dims[1] ?? Math.ceil(slice.length / ADTOF_HOP_SAMPLES));
        const actData = (await readTensorFloat32(actTensor)).slice();
        chunkOutputs.push({ plan, activations: actData, frames });
      } finally {
        for (const t of Object.values(outputs)) t.dispose?.();
      }

      postProgress(pStart + ((cIdx + 1) / plans.length) * pSpan * adtofWeight);
    }

    stitched = stitchAdtofActivations(chunkOutputs, totalFrames);
  } finally {
    if (adtofSession) {
      await adtofSession.release().catch(() => {});
      adtofSession = null;
    }
  }

  if (wantLarsNet) {
    try {
      const subStems = await runLarsNetSequentialStems({
        ort: cachedOrt as unknown as LarsNetOrtModuleLike,
        left44100: pcm44100,
        loadStemModelBytes: async (stem: LarsNetStemName) => {
          const assetId = `larsnet_${stem}` as ModelAssetId;
          const entry = manifest.files[assetId];
          const url = resolveRemoteAssetUrl(manifest, assetId, baseUrl);
          return loadCachedTranscribeBinary(url, undefined, {
            remotePath: entry?.storage === 'opfs' ? entry.path : undefined,
            baseUrl,
          });
        },
        onProgress: (frac) => {
          postProgress(pStart + pSpan * (0.35 + frac * 0.62));
        },
      });
      const richHits = decodeLarsNetEnhancedDrumHits(
        stitched,
        totalFrames,
        subStems,
        durationSec,
      );
      postProgress(pEnd);
      return richHits;
    } catch (err) {
      // T3 Auto-Demotion Circuit Breaker: latch demotion & seamlessly finish on Standard
      recordActiveDemotion('t3_high_detail', err);
      activeDetailDemotedToStandard = true;
    }
  }

  const hits = decodeAdtofDrumHits(stitched, totalFrames, pcm44100, durationSec);
  postProgress(pEnd);
  return hits;
}

/**
 * Runs `Transkun v2` (`transkun.onnx` + `transkun-heads.onnx` + frozen mel/window buffers)
 * over stitched `16 s / 8 s` segments with exact Semi-CRF Viterbi decoding, disposing the
 * transformer session strictly before instantiating the heads session so peak RAM stays bounded.
 */
async function runTranskunPianoTranscription(
  pcm44100: Float32Array,
  durationSec: number,
  preferredTier: InferenceBackendTier,
  manifest: TranscribeModelManifest,
  baseUrl: string,
  progressRange: readonly [number, number] = [5, 62],
): Promise<{ notes: RawNoteCandidate[]; backendUsed: InferenceBackendTier }> {
  if (!cachedOrt || pcm44100.length === 0) {
    return { notes: [], backendUsed: 'wasm' };
  }

  const [pStart, pEnd] = progressRange;
  const pSpan = Math.max(1, pEnd - pStart);
  postProgress(pStart);

  await releaseNoteSessions();

  if (!cachedTranskunBuffers) {
    const melUrl = resolveRemoteAssetUrl(manifest, 'transkun_freq2mels', baseUrl);
    const winUrl = resolveRemoteAssetUrl(manifest, 'transkun_windows', baseUrl);
    const [melBuf, winBuf] = await Promise.all([
      loadCachedTranscribeBinary(melUrl),
      loadCachedTranscribeBinary(winUrl),
    ]);
    cachedTranskunBuffers = createTranskunBuffers(melBuf, winBuf);
  }

  const plans = planTranskunSegments(pcm44100.length);
  if (plans.length === 0) {
    return { notes: [], backendUsed: 'wasm' };
  }

  interface GatheredSegment {
    beginTimeSec: number;
    primaryIntervals: SemiCrfInterval[][];
    primaryAttr: Float32Array;
    primaryCount: number;
    softIntervals: SemiCrfInterval[][];
    softAttr: Float32Array;
    softCount: number;
  }

  const gathered: GatheredSegment[] = [];
  let modelProvider: InferenceBackendTier = 'wasm';
  let mainSession: OrtSessionLike | null = null;
  let mainBytes: ArrayBuffer | null = null;

  // Stage A: Main Transformer + Semi-CRF Scorer (`transkun.onnx`) -> dispose in `finally`
  // Enforces strict sequential VRAM lifecycle: release all prior sessions first, run WebGPU
  // with `preferredOutputLocation: 'gpu-buffer'` (IO Binding) + error scopes + NaN/collapse
  // guard on verified T2/T3, and auto-demote to WASM SIMD on any GPU fault.
  let mainExternalData: OrtExternalDataBinding[] | undefined;
  try {
    const modelUrl = resolveRemoteAssetUrl(manifest, 'transkun_model', baseUrl);
    const modelEntry = manifest.files.transkun_model;
    mainBytes = await loadCachedTranscribeBinary(modelUrl, undefined, {
      remotePath: modelEntry?.storage === 'opfs' ? modelEntry.path : undefined,
      baseUrl,
    });
    mainExternalData = await loadCachedExternalDataBindings(manifest, 'transkun_model', {
      baseUrl,
    });
    const created = await createSessionWithFallback(cachedOrt, mainBytes, preferredTier, {
      modelKey: 'transkun_model',
      graphOptimizationLevel: 'all',
      preferredOutputLocation: 'gpu-buffer',
      externalData: mainExternalData,
    });
    mainSession = created.session;
    modelProvider = created.provider;
    if (modelProvider === 'wasm') {
      mainBytes = null;
    }

    const segmentBuf = new Float32Array(TRANSKUN_SEG_SAMPLES);
    const primaryStartPos = new Int32Array(TRANSKUN_N_SYMBOLS).fill(TRANSKUN_START_FRAME_IDX);
    const softStartPos = new Int32Array(TRANSKUN_N_SYMBOLS).fill(TRANSKUN_START_FRAME_IDX);
    const inputName = mainSession.inputNames[0] ?? 'featuresBatch';

    for (let sIdx = 0; sIdx < plans.length; sIdx += 1) {
      const plan = plans[sIdx];
      fillTranskunSegmentBuffer(pcm44100, plan, segmentBuf);
      const mel = computeTranskunMelFeatures(segmentBuf, cachedTranskunBuffers);

      const executeSegmentPass = async (): Promise<{
        tFrames: number;
        sData: Float32Array;
        ctxData: Float32Array;
      }> => {
        const feeds = {
          [inputName]: new cachedOrt!.Tensor('float32', mel.data, [
            1,
            mel.nFrames,
            TRANSKUN_N_MELS,
            TRANSKUN_N_WINDOWS,
          ]),
        };
        let outputs: Record<string, OrtTensorLike>;
        try {
          outputs =
            modelProvider === 'webgpu'
              ? await runWithWebGpuErrorScopes(cachedOrt!, () => mainSession!.run(feeds))
              : await mainSession!.run(feeds);
        } finally {
          for (const t of Object.values(feeds)) t.dispose?.();
        }

        try {
          const sTensor = outputs.S ?? outputs[mainSession!.outputNames[0]];
          const ctxTensor = outputs.ctx ?? outputs[mainSession!.outputNames[1]];
          const tFrames = Number(sTensor.dims[0] ?? mel.nFrames);
          const sData = (await readTensorFloat32(sTensor)).slice();
          const ctxData = (await readTensorFloat32(ctxTensor)).slice();

          if (modelProvider === 'webgpu') {
            assertValidWebGpuFloatOutput(sData, 'transkun.S', { requireNonZero: true });
            assertValidWebGpuFloatOutput(ctxData, 'transkun.ctx', { requireNonZero: true });
          }

          return { tFrames, sData, ctxData };
        } finally {
          for (const t of Object.values(outputs)) t.dispose?.();
        }
      };

      let segOut: { tFrames: number; sData: Float32Array; ctxData: Float32Array };
      try {
        segOut = await executeSegmentPass();
      } catch (err) {
        if (modelProvider === 'webgpu' && mainBytes) {
          recordActiveDemotion('transkun_model', err);
          await mainSession.release().catch(() => {});
          const fb = await createSessionWithFallback(cachedOrt, mainBytes, 'wasm', {
            graphOptimizationLevel: 'all',
            externalData: mainExternalData,
          });
          mainSession = fb.session;
          modelProvider = 'wasm';
          mainBytes = null;
          segOut = await executeSegmentPass();
        } else {
          throw err;
        }
      }

      const { tFrames, sData, ctxData } = segOut;

      const primaryIntervals = decodeSemiCrfViterbi(
        sData,
        tFrames,
        TRANSKUN_N_SYMBOLS,
        primaryStartPos,
        0,
      );
      const { attr: primaryAttr, count: primaryCount } = gatherTranskunIntervalAttrs(
        primaryIntervals,
        ctxData,
        tFrames,
      );

      // Permissive pass for soft borderline notes (strictly MIDI tracks 2..89, never altering primary carry)
      const softRaw = decodeSemiCrfViterbi(
        sData,
        tFrames,
        TRANSKUN_N_SYMBOLS,
        softStartPos,
        TRANSKUN_SOFT_SKIP_BIAS,
      );
      const softIntervals: SemiCrfInterval[][] = softRaw.map((list, trk) =>
        trk < 2 ? [] : list.filter((iv) => iv.score < 0),
      );
      const { attr: softAttr, count: softCount } = gatherTranskunIntervalAttrs(
        softIntervals,
        ctxData,
        tFrames,
      );

      // Advance `primaryStartPos` / `softStartPos` using frame-level carry before heads refinement
      // (exact `lastClosedEnd` refinement happens in Stage B; frame-level carry matches segment step)
      for (let track = 0; track < TRANSKUN_N_SYMBOLS; track += 1) {
        const pList = primaryIntervals[track];
        let lastEnd = 0;
        for (let i = 0; i < pList.length; i += 1) {
          if (pList[i].end < tFrames - 1) {
            lastEnd = pList[i].end;
          }
        }
        primaryStartPos[track] = Math.max(lastEnd - 345, 0);
        softStartPos[track] = primaryStartPos[track];
      }

      gathered.push({
        beginTimeSec: plan.beginTimeSec,
        primaryIntervals,
        primaryAttr,
        primaryCount,
        softIntervals,
        softAttr,
        softCount,
      });

      postProgress(pStart + ((sIdx + 1) / plans.length) * pSpan * 0.85);
    }
  } finally {
    mainBytes = null;
    mainExternalData = undefined;
    if (mainSession) {
      await mainSession.release().catch(() => {});
      mainSession = null;
    }
  }

  // Stage B: Velocity & Sub-Frame Onset/Offset Heads (`transkun-heads.onnx`, 3.4 MB WASM SIMD)
  let headsSession: OrtSessionLike | null = null;
  const primaryByPitch = new Map<number, TranskunRawEvent[]>();
  const softByPitch = new Map<number, TranskunRawEvent[]>();

  try {
    const hasAnyIntervals = gathered.some((g) => g.primaryCount > 0 || g.softCount > 0);
    if (hasAnyIntervals) {
      const headsUrl = resolveRemoteAssetUrl(manifest, 'transkun_heads', baseUrl);
      const headsBytes = await loadCachedTranscribeBinary(headsUrl);
      const created = await createSessionWithFallback(cachedOrt, headsBytes, 'wasm');
      headsSession = created.session;

      const headsInName = headsSession.inputNames[0] ?? 'attr';
      const runHeads = async (
        attr: Float32Array,
        count: number,
      ): Promise<{ velLogits: Float32Array; ofRaw: Float32Array }> => {
        if (count <= 0) {
          return { velLogits: new Float32Array(0), ofRaw: new Float32Array(0) };
        }
        const attrTensor = new cachedOrt!.Tensor('float32', attr, [count, TRANSKUN_ATTR_DIM]);
        let outputs: Record<string, OrtTensorLike>;
        try {
          outputs = await headsSession!.run({ [headsInName]: attrTensor });
        } finally {
          attrTensor.dispose?.();
        }
        try {
          const velT = outputs.velLogits ?? outputs[headsSession!.outputNames[0]];
          const ofT = outputs.ofRaw ?? outputs[headsSession!.outputNames[1]];
          return {
            velLogits: (await readTensorFloat32(velT)).slice(),
            ofRaw: (await readTensorFloat32(ofT)).slice(),
          };
        } finally {
          for (const t of Object.values(outputs)) t.dispose?.();
        }
      };

      for (const seg of gathered) {
        if (seg.primaryCount > 0) {
          const { velLogits, ofRaw } = await runHeads(seg.primaryAttr, seg.primaryCount);
          const evs = buildTranskunSegmentEvents({
            intervalsByTrack: seg.primaryIntervals,
            velLogits,
            ofRaw,
            beginTimeSec: seg.beginTimeSec,
            updateStartPos: false,
          });
          mergeTranskunSegmentEvents(evs, primaryByPitch);
        }
        if (seg.softCount > 0) {
          const { velLogits, ofRaw } = await runHeads(seg.softAttr, seg.softCount);
          const softEvs = buildTranskunSegmentEvents({
            intervalsByTrack: seg.softIntervals,
            velLogits,
            ofRaw,
            beginTimeSec: seg.beginTimeSec,
            updateStartPos: false,
          });
          mergeTranskunSegmentEvents(softEvs, softByPitch);
        }
      }
    }
  } finally {
    if (headsSession) {
      await headsSession.release().catch(() => {});
      headsSession = null;
    }
  }

  const primaryFinal = finalizeTranskunEvents(primaryByPitch, durationSec);
  const softFinal = finalizeTranskunEvents(softByPitch, durationSec);
  const { notes } = buildTranskunNoteCandidates(primaryFinal, durationSec, softFinal);
  postProgress(pEnd);
  return { notes, backendUsed: modelProvider };
}

/**
 * Runs one `PM2S` ONNX model sequentially on WASM SIMD across `<= 500`-note chunks,
 * releasing the session strictly inside `finally`.
 */
async function runPm2sChunkedModel(options: {
  assetId: 'pm2s_hand' | 'pm2s_timesig' | 'pm2s_key' | 'pm2s_beat';
  features: Float32Array;
  noteCount: number;
  manifest: TranscribeModelManifest;
  baseUrl: string;
}): Promise<Record<string, Float32Array>> {
  if (!cachedOrt || options.noteCount <= 0) return {};

  const chunks = planPm2sChunks(options.noteCount);
  let session: OrtSessionLike | null = null;
  try {
    const url = resolveRemoteAssetUrl(options.manifest, options.assetId, options.baseUrl);
    const bytes = await loadCachedTranscribeBinary(url);
    const created = await createSessionWithFallback(cachedOrt, bytes, 'wasm');
    session = created.session;

    const inputName = session.inputNames[0] ?? 'feat';
    const outWidths: Record<string, number> =
      options.assetId === 'pm2s_key'
        ? { key: 12 }
        : options.assetId === 'pm2s_beat'
          ? { beat: 1, downbeat: 1 }
          : options.assetId === 'pm2s_hand'
            ? { hand: 1 }
            : { timesig: 1 };

    const stitched: Record<string, Float32Array> = {};
    for (const [name, width] of Object.entries(outWidths)) {
      stitched[name] = new Float32Array(options.noteCount * width);
    }

    for (const chunk of chunks) {
      const len = chunk.end - chunk.start;
      const chunkFeat = slicePm2sFeatures(options.features, chunk.start, chunk.end);
      const featTensor = new cachedOrt.Tensor('float32', chunkFeat, [1, len, PM2S_FEATURE_DIM]);
      let outputs: Record<string, OrtTensorLike>;
      try {
        outputs = await session.run({ [inputName]: featTensor });
      } finally {
        featTensor.dispose?.();
      }

      try {
        const outKeys = Object.keys(outWidths);
        for (let kIdx = 0; kIdx < outKeys.length; kIdx += 1) {
          const outName = outKeys[kIdx];
          const width = outWidths[outName];
          const tensor = outputs[outName] ?? outputs[session.outputNames[kIdx]];
          const data = await readTensorFloat32(tensor);
          const dst = stitched[outName];
          for (let g = chunk.keepStart; g < chunk.keepEnd; g += 1) {
            const local = g - chunk.start;
            for (let w = 0; w < width; w += 1) {
              dst[g * width + w] = data[local * width + w];
            }
          }
        }
      } finally {
        for (const t of Object.values(outputs)) t.dispose?.();
      }
    }

    return stitched;
  } finally {
    if (session) {
      await session.release().catch(() => {});
      session = null;
    }
  }
}

/**
 * Runs the full `PM2S` symbolic engraving suite sequentially (`pm2s-hand`, `pm2s-timesig`,
 * `pm2s-key`, and `pm2s-beat` on Solo Piano ONLY) with strict per-model `finally` disposal
 * and deterministic pure-TS fallbacks under tight quota (`route.skipPm2s`) or inference errors.
 */
async function runPm2sSymbolicSuite(options: {
  notes: RawNoteCandidate[];
  recordingMode: 'solo' | 'full-mix';
  sharedBeats?: BeatEstimate;
  chords?: readonly RawChordSpan[];
  route: TranscriptionRoute;
  manifest: TranscribeModelManifest;
  baseUrl: string;
  progressRange: readonly [number, number];
}): Promise<{
  notes: RawNoteCandidate[];
  pm2sBeats: BeatEstimate | null;
  detectedMeter?: MeterId;
  detectedKeySignature?: DetectedKeySignature;
  usedPm2s: boolean;
}> {
  const { notes, recordingMode, sharedBeats, chords, route, manifest, baseUrl, progressRange } =
    options;
  const [pStart, pEnd] = progressRange;
  const pSpan = Math.max(1, pEnd - pStart);

  if (notes.length === 0) {
    postProgress(pEnd);
    return { notes, pm2sBeats: null, usedPm2s: false };
  }

  const applyFallbackHands = (): RawNoteCandidate[] => {
    const fbHands = assignPianoHandsFallback(notes);
    return notes.map((n, idx) => ({ ...n, hand: fbHands[idx] }));
  };

  if (route.skipPm2s || !cachedOrt) {
    postProgress(pEnd);
    return {
      notes: applyFallbackHands(),
      pm2sBeats: null,
      usedPm2s: false,
    };
  }

  await releaseNoteSessions();

  const encodedAll = encodePm2sNoteSequence(notes);
  const primaryOnly = notes.filter((n) => n.confidence >= 0.495);
  const primarySet = primaryOnly.length >= 2 ? primaryOnly : notes;
  const encodedPrimary = encodePm2sNoteSequence(primarySet);

  let usedPm2s = false;
  let notesWithHands: RawNoteCandidate[] = notes;
  let pm2sBeats: BeatEstimate | null = null;
  let detectedMeter: MeterId | undefined;
  let detectedKeySignature: DetectedKeySignature | undefined;

  // 1. pm2s-hand (LH / RH Grand Staff assignment)
  try {
    if (manifest.files.pm2s_hand) {
      const out = await runPm2sChunkedModel({
        assetId: 'pm2s_hand',
        features: encodedAll.features,
        noteCount: encodedAll.noteCount,
        manifest,
        baseUrl,
      });
      if (out.hand && out.hand.length === encodedAll.noteCount) {
        const hands = decodePm2sHandParts(out.hand, encodedAll.sortedToOriginal);
        notesWithHands = notes.map((n, idx) => ({ ...n, hand: hands[idx] }));
        usedPm2s = true;
      } else {
        notesWithHands = applyFallbackHands();
      }
    } else {
      notesWithHands = applyFallbackHands();
    }
  } catch (err) {
    if (err instanceof TypeError || err instanceof ReferenceError) throw err;
    notesWithHands = applyFallbackHands();
  }
  postProgress(pStart + pSpan * 0.3);

  // 2. pm2s-beat (STRICTLY Solo Piano only; Full-mix Piano stays bar-locked to original-mix Beat This!)
  if (recordingMode === 'solo' && manifest.files.pm2s_beat && encodedPrimary.noteCount >= 4) {
    try {
      const out = await runPm2sChunkedModel({
        assetId: 'pm2s_beat',
        features: encodedPrimary.features,
        noteCount: encodedPrimary.noteCount,
        manifest,
        baseUrl,
      });
      if (out.beat && out.downbeat) {
        const candidateBeats = decodePm2sBeats(
          out.beat,
          out.downbeat,
          encodedPrimary.sortedOnsetsSec,
        );
        if (candidateBeats.beatsSec.length >= 2) {
          pm2sBeats = candidateBeats;
          usedPm2s = true;
        }
      }
    } catch (err) {
      if (err instanceof TypeError || err instanceof ReferenceError) throw err;
      pm2sBeats = null;
    }
  }
  postProgress(pStart + pSpan * 0.65);

  // 3. pm2s-timesig (symbolic meter detection)
  if (manifest.files.pm2s_timesig && encodedPrimary.noteCount >= 4) {
    try {
      const out = await runPm2sChunkedModel({
        assetId: 'pm2s_timesig',
        features: encodedPrimary.features,
        noteCount: encodedPrimary.noteCount,
        manifest,
        baseUrl,
      });
      if (out.timesig && out.timesig.length === encodedPrimary.noteCount) {
        detectedMeter = decodePm2sTimeSignature(out.timesig, sharedBeats ?? pm2sBeats ?? undefined);
        usedPm2s = true;
      }
    } catch (err) {
      if (err instanceof TypeError || err instanceof ReferenceError) throw err;
    }
  }
  postProgress(pStart + pSpan * 0.8);

  // 4. pm2s-key (symbolic key-signature detection with relative Major/Minor disambiguation)
  if (manifest.files.pm2s_key && encodedPrimary.noteCount >= 3) {
    try {
      const out = await runPm2sChunkedModel({
        assetId: 'pm2s_key',
        features: encodedPrimary.features,
        noteCount: encodedPrimary.noteCount,
        manifest,
        baseUrl,
      });
      if (out.key && out.key.length === encodedPrimary.noteCount * 12) {
        const decodedKey = decodePm2sKeySignature(
          out.key,
          encodedPrimary.noteCount,
          primarySet,
          chords,
        );
        if (decodedKey) {
          detectedKeySignature = decodedKey;
          usedPm2s = true;
        }
      }
    } catch (err) {
      if (err instanceof TypeError || err instanceof ReferenceError) throw err;
    }
  }

  postProgress(pEnd);
  return {
    notes: notesWithHands,
    pm2sBeats,
    ...(detectedMeter ? { detectedMeter } : {}),
    ...(detectedKeySignature ? { detectedKeySignature } : {}),
    usedPm2s,
  };
}

async function runBeatThisWithLogMel(
  untouchedPcm22050: Float32Array,
  durationSec: number,
  progressRange: readonly [number, number] = [74, 92],
) {
  if (!cachedOrt || !logMelSession || !beatSession) {
    throw new Error('Beat tracker sessions not initialized');
  }
  if (untouchedPcm22050.length === 0) {
    return decodeBeatThisLogits(new Float32Array(0), new Float32Array(0), 0, BEAT_THIS_FPS);
  }

  const [pStart, pEnd] = progressRange;
  const pMid = pStart + (pEnd - pStart) * 0.22;

  // 1. Compute 128-bin Slaney log-mel via `logmel.onnx` on untouched real-time 22,050 Hz PCM
  const padded = padPcmForLogMelOnnx(untouchedPcm22050);
  const melInputName = logMelSession.inputNames[0] ?? 'audio';
  const melInput = new cachedOrt.Tensor('float32', padded, [padded.length]);
  let spectData: Float32Array;
  let totalMelFrames: number;
  try {
    const melOutputs = await logMelSession.run({ [melInputName]: melInput });
    try {
      const spectTensor = melOutputs.spect ?? melOutputs[logMelSession.outputNames[0]];
      totalMelFrames = Number(spectTensor.dims[0] ?? 0);
      spectData = (await readTensorFloat32(spectTensor)).slice();
    } finally {
      for (const t of Object.values(melOutputs)) t.dispose?.();
    }
  } finally {
    melInput.dispose?.();
  }

  postProgress(pMid);

  // 2. Run Beat This! final0 / small0 in [1, 1500, 128] chunks (strict batch_size = 1)
  const beatInputName = beatSession.inputNames[0] ?? 'x';
  const { beatLogits, downbeatLogits } = await runBeatThisChunkedLogits(
    spectData,
    totalMelFrames,
    async (chunkFlat) => {
      const tensor = new cachedOrt!.Tensor('float32', chunkFlat, [
        1,
        BEAT_THIS_CHUNK_FRAMES,
        BEAT_THIS_N_MELS,
      ]);
      try {
        const outputs = await beatSession!.run({ [beatInputName]: tensor });
        try {
          const bTensor = outputs.beat ?? outputs[beatSession!.outputNames[0]];
          const dTensor = outputs.downbeat ?? outputs[beatSession!.outputNames[1]];
          return {
            beat: (await readTensorFloat32(bTensor)).slice(),
            downbeat: (await readTensorFloat32(dTensor)).slice(),
          };
        } finally {
          for (const t of Object.values(outputs)) t.dispose?.();
        }
      } finally {
        tensor.dispose?.();
      }
    },
    (frac) => {
      postProgress(pMid + frac * (pEnd - pMid));
    },
  );

  const exactFrames = Math.min(totalMelFrames, Math.ceil(durationSec * BEAT_THIS_FPS));
  return decodeBeatThisLogits(beatLogits, downbeatLogits, exactFrames, BEAT_THIS_FPS);
}

async function runLegacyChordModelFallback(
  notes: readonly RawNoteCandidate[],
  beatsSec: readonly number[],
  downbeatsSec: readonly number[],
  estimatedBpm: number | null,
  manifest: TranscribeModelManifest,
  baseUrl: string,
  allowNetworkFetch: boolean,
): Promise<RawChordSpan[]> {
  if (!cachedOrt || notes.length === 0) return [];
  return runSafeChordDetection(async () => {
    if (!chordSession) {
      if (!manifest.files.chord_model) return [];
      const chordUrl = resolveRemoteAssetUrl(manifest, 'chord_model', baseUrl);
      let bytes: ArrayBuffer;
      try {
        bytes = await loadCachedTranscribeBinary(chordUrl);
      } catch {
        if (!allowNetworkFetch) return [];
        bytes = await loadOrFetchVerifiedTranscribeAsset(manifest, 'chord_model', { baseUrl });
      }
      const created = await createSessionWithFallback(cachedOrt!, bytes, 'wasm');
      chordSession = created.session;
    }

    if (!cachedGuitabDsp && manifest.files.guitab_dsp) {
      try {
        const dspUrl = resolveRemoteAssetUrl(manifest, 'guitab_dsp', baseUrl);
        cachedGuitabDsp = await loadCachedTranscribeJson<GuitabDspConstants>(dspUrl);
      } catch {
        // Optional bigram table; chord_model still works cleanly without it
      }
    }

    return suggestChordsFromNotes(
      notes,
      beatsSec,
      downbeatsSec,
      async ({ pcf, glob, n }) => {
        const pcfTensor = new cachedOrt!.Tensor('float32', pcf, [1, n, 6, 12]);
        const globTensor = new cachedOrt!.Tensor('float32', glob, [1, n, 6]);
        try {
          const outputs = await chordSession!.run({ pcf: pcfTensor, glob: globTensor });
          try {
            const logitsTensor = outputs.logits ?? outputs[chordSession!.outputNames[0]];
            if (!logitsTensor) {
              throw new Error('Chord session returned missing logits tensor');
            }
            return (await readTensorFloat32(logitsTensor)).slice();
          } finally {
            for (const t of Object.values(outputs)) t.dispose?.();
          }
        } finally {
          pcfTensor.dispose?.();
          globTensor.dispose?.();
        }
      },
      cachedGuitabDsp?.chord_bigram ?? null,
      { fallbackBpm: estimatedBpm, capo: 0 },
    );
  });
}

/**
 * Runs `chords_lvc.onnx` (~9.45 MB MIT) ONCE per pass on the original mix (Full-mix mode)
 * or solo harmonic clip (Solo mode) — never per stem.
 *
 * Peak-memory hygiene: releases active note sessions before creating the ephemeral WASM SIMD
 * `chords_lvc` session, and strictly disposes the `chords_lvc` session in `finally` so peak RAM
 * never holds stem + note + chord sessions together.
 *
 * Falls back cleanly to Guitab's 0.5 MB `chord_model` (or silent `[]`) if tight-quota or error.
 */
async function runUnifiedChordRecognition(options: {
  audio22050: Float32Array;
  durationSec: number;
  fallbackNotes: readonly RawNoteCandidate[];
  beatsSec: readonly number[];
  downbeatsSec: readonly number[];
  estimatedBpm: number | null;
  route: TranscriptionRoute;
  manifest: TranscribeModelManifest;
  baseUrl: string;
}): Promise<{ chords: RawChordSpan[]; engineTag: 'chords_lvc' | 'chord_model' | 'none' }> {
  const {
    audio22050,
    durationSec,
    fallbackNotes,
    beatsSec,
    downbeatsSec,
    estimatedBpm,
    route,
    manifest,
    baseUrl,
  } = options;

  const allTargets = route.targets && route.targets.length > 0 ? route.targets : [route.instrument];
  if (!allTargets.some((inst) => isHarmonicInstrument(inst))) {
    return { chords: [], engineTag: 'none' };
  }

  if (
    !route.skipChordsLvc &&
    cachedOrt &&
    audio22050.length > 0 &&
    manifest.files.chords_lvc &&
    manifest.files.chords_lvc_vocab
  ) {
    // Release active note sessions first so peak RAM stays strictly bounded
    await releaseNoteSessions();

    let lvcSucceeded = false;
    let lvcChords: RawChordSpan[] = [];
    let lvcSession: OrtSessionLike | null = null;
    let lvcBytes: ArrayBuffer | null = null;
    try {
      if (!cachedChordsLvcVocab) {
        const vocabUrl = resolveRemoteAssetUrl(manifest, 'chords_lvc_vocab', baseUrl);
        cachedChordsLvcVocab = await loadCachedTranscribeJson<ChordsLvcVocabConfig>(vocabUrl);
      }
      const lvcUrl = resolveRemoteAssetUrl(manifest, 'chords_lvc', baseUrl);
      lvcBytes = await loadCachedTranscribeBinary(lvcUrl);
      const created = await createSessionWithFallback(cachedOrt, lvcBytes, 'wasm');
      lvcSession = created.session;
      lvcBytes = null;

      const cqt = computeChordsLvcCqt(audio22050);
      if (cqt.frames > 0) {
        const inputName = lvcSession.inputNames[0] ?? 'cqt';
        const probs = await runChordsLvcWindowed(cqt.data, cqt.frames, async (windowFlat, frames) => {
          const tensor = new cachedOrt!.Tensor('float32', windowFlat, [
            1,
            Math.min(frames, CHORDS_LVC_WINDOW_FRAMES),
            CHORDS_LVC_N_BINS,
          ]);
          try {
            const outputs = await lvcSession!.run({ [inputName]: tensor });
            try {
              const outNames = lvcSession!.outputNames;
              const triadT = outputs.triad ?? outputs[outNames[0]];
              const bassT = outputs.bass ?? outputs[outNames[1]];
              const seventhT = outputs.seventh ?? outputs[outNames[2]];
              const ninthT = outputs.ninth ?? outputs[outNames[3]];
              const eleventhT = outputs.eleventh ?? outputs[outNames[4]];
              const thirteenthT = outputs.thirteenth ?? outputs[outNames[5]];
              return {
                triad: (await readTensorFloat32(triadT)).slice(),
                bass: (await readTensorFloat32(bassT)).slice(),
                seventh: (await readTensorFloat32(seventhT)).slice(),
                ninth: (await readTensorFloat32(ninthT)).slice(),
                eleventh: (await readTensorFloat32(eleventhT)).slice(),
                thirteenth: (await readTensorFloat32(thirteenthT)).slice(),
              };
            } finally {
              for (const t of Object.values(outputs)) t.dispose?.();
            }
          } finally {
            tensor.dispose?.();
          }
        });
        lvcChords = decodeChordsLvcHeads(probs, cqt.frames, cachedChordsLvcVocab, {
          maxDurationSec: durationSec,
        });
      }
      lvcSucceeded = true;
    } catch (err) {
      if (err instanceof TypeError || err instanceof ReferenceError) {
        throw err;
      }
      lvcSucceeded = false;
    } finally {
      lvcBytes = null;
      if (lvcSession) {
        try {
          await lvcSession.release();
        } catch {
          // Ignore release errors
        }
        lvcSession = null;
      }
    }

    if (lvcSucceeded) {
      return { chords: lvcChords, engineTag: 'chords_lvc' };
    }
  }

  // Graceful fallback to Guitab's 0.5 MB chord_model (or silent [] on tight-quota/offline)
  const fallbackChords = await runLegacyChordModelFallback(
    fallbackNotes,
    beatsSec,
    downbeatsSec,
    estimatedBpm,
    manifest,
    baseUrl,
    !route.skipChordsLvc,
  );
  return {
    chords: fallbackChords,
    engineTag: fallbackChords.length > 0 ? 'chord_model' : 'none',
  };
}

async function runNotesAndArticulationsForRoute(
  notePcm22050: Float32Array,
  tuningOffsetCents: number,
  route: TranscriptionRoute,
  manifest: TranscribeModelManifest,
  progressRange: readonly [number, number] = [5, 72],
  notePcm44100?: Float32Array,
): Promise<{ notes: RawNoteCandidate[]; engineUsed: NoteEngineId }> {
  if (route.noteEngine === 'transkun') {
    const pcm44 = notePcm44100 && notePcm44100.length > 0 ? notePcm44100 : notePcm22050;
    const { notes, backendUsed } = await runTranskunPianoTranscription(
      pcm44,
      activeDurationSec,
      activeRequestedTier,
      manifest,
      activeModelsBaseUrl,
      progressRange,
    );
    activeBackendUsed = backendUsed;
    return { notes, engineUsed: 'transkun' };
  }

  if (route.noteEngine === 'adtof') {
    const pcm44 = notePcm44100 && notePcm44100.length > 0 ? notePcm44100 : notePcm22050;
    const notes = await runAdtofDrumTranscription(
      pcm44,
      activeDurationSec,
      manifest,
      activeModelsBaseUrl,
      progressRange,
      { useLarsNetSubStems: route.useLarsNetSubStems },
    );
    return { notes, engineUsed: 'adtof' };
  }

  if (route.noteEngine === 'game') {
    const pcm44 = notePcm44100 && notePcm44100.length > 0 ? notePcm44100 : notePcm22050;
    return runGameVocalTranscription(
      pcm44,
      activeDurationSec,
      manifest,
      activeModelsBaseUrl,
      progressRange,
    );
  }

  if (route.noteEngine === 'swift_f0') {
    const use44 = Boolean(notePcm44100 && notePcm44100.length > 0);
    const notes = await runSwiftF0VocalTranscription(
      use44 ? notePcm44100! : notePcm22050,
      use44 ? 44100 : 22050,
      activeDurationSec,
      manifest,
      activeModelsBaseUrl,
      progressRange,
    );
    return { notes, engineUsed: 'swift_f0' };
  }

  const calibrationRate = getPitchCalibrationRate(tuningOffsetCents);
  const calibratedPcm =
    Math.abs(calibrationRate - 1) >= 1e-7
      ? resamplePcmForPitchCalibration(notePcm22050, tuningOffsetCents)
      : notePcm22050;
  const calibratedDurationSec =
    calibrationRate > 0 ? activeDurationSec / calibrationRate : activeDurationSec;

  // 1. Note transcription (Guitab for clean Standard guitar; Okarina for Bass/Distorted/Alt)
  const rawCalibratedNotes =
    route.noteEngine === 'guitab'
      ? await runGuitabTranscription(calibratedPcm, calibratedDurationSec, route, progressRange)
      : await runOkarinaTranscription(
          calibratedPcm,
          calibratedDurationSec,
          route,
          manifest,
          progressRange,
        );

  // 2. Conservative pure-TS fretted pitch-contour articulation pass (bends & legato slides)
  const articulatedNotes =
    route.instrument === 'guitar-6' ||
    route.instrument === 'guitar-7' ||
    route.instrument === 'ukulele'
      ? detectGuitarArticulations(calibratedPcm, rawCalibratedNotes)
      : rawCalibratedNotes;

  const finalNotes =
    Math.abs(calibrationRate - 1) >= 1e-7
      ? scaleNoteTimestampsByRate(articulatedNotes, calibrationRate, activeDurationSec)
      : articulatedNotes;

  return { notes: finalNotes, engineUsed: route.noteEngine };
}

/**
 * Runs `MuScriptor` FP16 (`muscriptor_small` on T2 / `muscriptor_medium` on T3 High detail)
 * ONCE on the untouched 16 kHz mono full mix with strict sequential VRAM lifecycle:
 * - Releases all prior specialist/beat/chord sessions before loading MuScriptor.
 * - Releases `cond` session strictly before loading the single WebGPU Transformer session.
 * - Wraps every step in WebGPU error scopes + NaN/all-zero + degenerate-loop guards.
 * - Circuit Breaker:
 *   - T3 (`muscriptor_medium`) fault -> latches `muscriptor_medium` + `t3_high_detail`,
 *     sets `activeDetailDemotedToStandard = true`, returns `null` (completes on Standard).
 *   - T2 (`muscriptor_small`) fault -> latches `muscriptor_small`, returns `null` silently.
 */
async function runMuscriptorFullMixFusionPass(options: {
  pcm16000: Float32Array | undefined;
  targets: readonly TranscribeInstrument[];
  route: TranscriptionRoute;
  manifest: TranscribeModelManifest;
  baseUrl: string;
  progressRange?: readonly [number, number];
}): Promise<MuscriptorRunResult | null> {
  const { pcm16000, targets, route, manifest, baseUrl, progressRange } = options;
  const modelId = route.muscriptorModelId;
  if (
    !modelId ||
    !pcm16000 ||
    pcm16000.length === 0 ||
    !cachedOrt ||
    activeRequestedTier !== 'webgpu' ||
    activeDemotedSet.has('*') ||
    activeDemotedSet.has(modelId) ||
    (modelId === 'muscriptor_medium' && activeDemotedSet.has('t3_high_detail'))
  ) {
    return null;
  }

  const variant: MuscriptorVariant = modelId === 'muscriptor_medium' ? 'medium' : 'small';
  const condAssetId: ModelAssetId =
    variant === 'medium' ? 'muscriptor_medium_cond' : 'muscriptor_small_cond';
  if (!manifest.files[modelId] || !manifest.files[condAssetId]) {
    return null;
  }

  // Strictly release all active specialist/beat/chord sessions BEFORE allocating MuScriptor VRAM
  await releaseAllTranscriptionSessions();

  try {
    const condEntry = manifest.files[condAssetId];
    const condUrl = resolveRemoteAssetUrl(manifest, condAssetId, baseUrl);
    const condModelBytes = await loadCachedTranscribeBinary(condUrl, undefined, {
      remotePath: condEntry?.storage === 'opfs' ? condEntry.path : undefined,
      baseUrl,
    });

    const decEntry = manifest.files[modelId];
    const decUrl = resolveRemoteAssetUrl(manifest, modelId, baseUrl);
    const decoderModelBytes = await loadCachedTranscribeBinary(decUrl, undefined, {
      remotePath: decEntry?.storage === 'opfs' ? decEntry.path : undefined,
      baseUrl,
    });
    const decoderExternalData = await loadCachedExternalDataBindings(manifest, modelId, {
      baseUrl,
    });

    const [pStart, pEnd] = progressRange ?? [72, 86];
    return await runMuscriptorWebGpuTranscription({
      ort: cachedOrt as unknown as MuscriptorOrtModuleLike,
      variant,
      condModelBytes,
      decoderModelBytes,
      decoderExternalData,
      pcm16000,
      durationSec: activeDurationSec,
      targets,
      onProgress: (frac) => {
        postProgress(pStart + frac * Math.max(1, pEnd - pStart), 'transcribing');
      },
    });
  } catch (err) {
    if (err instanceof TypeError || err instanceof ReferenceError) {
      throw err;
    }
    recordActiveDemotion(modelId, err);
    if (modelId === 'muscriptor_medium') {
      recordActiveDemotion('t3_high_detail', err);
      activeDetailDemotedToStandard = true;
    }
    return null;
  }
}

function fuseTrackNotesWithMuscriptor(
  instrument: TranscribeInstrument,
  specialistNotes: RawNoteCandidate[],
  muscriptorResult: MuscriptorRunResult | null,
  route: TranscriptionRoute,
): RawNoteCandidate[] {
  if (!muscriptorResult) return specialistNotes;
  const family = mapTranscribeInstrumentToMuscriptorFamily(instrument);
  if (!family) return specialistNotes;
  // T2 Standard does not run MuScriptor vocal verification (T3 High detail only)
  if (family === 'vocals' && muscriptorResult.variant !== 'medium') {
    return specialistNotes;
  }
  const muscNotes = muscriptorResult.notesByFamily[family];
  if (!muscNotes || muscNotes.length === 0) return specialistNotes;

  const lowestOpenMidi = getLowestOpenMidiForTuning({
    instrument,
    tuningId:
      instrument === route.instrument
        ? route.tuningId
        : getDefaultTuningIdForInstrument(instrument),
    customTuning: instrument === route.instrument ? route.customTuning : undefined,
  });

  const minMidi =
    instrument === 'bass-5'
      ? Math.min(OKARINA_BASS5_MIN_MIDI, lowestOpenMidi)
      : instrument === 'bass-4'
        ? Math.min(OKARINA_SOLO_BASS_MIN_MIDI, lowestOpenMidi)
        : instrument === 'ukulele'
          ? Math.min(OKARINA_UKULELE_MIN_MIDI, lowestOpenMidi)
          : instrument === 'piano'
            ? 21
            : instrument === 'vocals'
              ? 36
              : lowestOpenMidi;

  const maxMidi =
    instrument === 'bass-4' || instrument === 'bass-5'
      ? OKARINA_SOLO_BASS_MAX_MIDI
      : instrument === 'ukulele'
        ? OKARINA_UKULELE_MAX_MIDI
        : instrument === 'piano'
          ? 108
          : 88;

  return fuseHybridSpecialistNotes(specialistNotes, muscNotes, {
    instrument,
    variant: muscriptorResult.variant,
    durationSec: activeDurationSec,
    minMidi,
    maxMidi,
  });
}

async function finalizeFromMonoPcm(
  notePcm22050: Float32Array,
  options?: {
    notePcm44100?: Float32Array;
    beatPcm22050?: Float32Array;
    originalMixMono16000?: Float32Array;
    stemMeta?: {
      stemModelId: StemModelAssetId;
      stemBackendUsed: InferenceBackendTier;
      stemElapsedMs: number;
      stemFallbackUsed?: boolean;
      stemRescuedWithOther?: boolean;
    };
  },
): Promise<RawTranscriptionResult> {
  if (!activeRoute || !activeManifest) {
    throw new Error('Worker run state not initialized');
  }

  const route = activeRoute;
  const manifest = activeManifest;
  const beatPcm22050 = options?.beatPcm22050 ?? notePcm22050;
  const stemMeta = options?.stemMeta;

  const { notes: specialistNotes, engineUsed } = await runNotesAndArticulationsForRoute(
    notePcm22050,
    activeTuningOffsetCents,
    route,
    manifest,
    route.noteEngine === 'transkun' ? [5, 52] : [5, 62],
    options?.notePcm44100,
  );

  // Full-mix Hybrid Specialist Fusion (strictly skipped on Solo Piano and all Solo / T0 / T1 runs)
  let notes = specialistNotes;
  let muscriptorTag = '';
  if (stemMeta && route.muscriptorModelId && options?.originalMixMono16000) {
    const muscResult = await runMuscriptorFullMixFusionPass({
      pcm16000: options.originalMixMono16000,
      targets: [route.instrument],
      route,
      manifest,
      baseUrl: activeModelsBaseUrl,
      progressRange: route.noteEngine === 'transkun' ? [52, 62] : [62, 74],
    });
    if (muscResult) {
      notes = fuseTrackNotesWithMuscriptor(route.instrument, specialistNotes, muscResult, route);
      muscriptorTag = `+${route.muscriptorModelId}`;
    }
    // Re-instantiate ONLY lightweight WASM Beat This! sessions if MuScriptor released them
    if (cachedOrt && (!logMelSession || !beatSession)) {
      if (!logMelSession && manifest.files.logmel) {
        const logMelUrl = resolveRemoteAssetUrl(manifest, 'logmel', activeModelsBaseUrl);
        const bytes = await loadCachedTranscribeBinary(logMelUrl);
        logMelSession = (await createSessionWithFallback(cachedOrt, bytes, 'wasm')).session;
      }
      if ((!beatSession || beatSessionModelId !== route.beatModelId) && manifest.files[route.beatModelId]) {
        const beatUrl = resolveRemoteAssetUrl(manifest, route.beatModelId, activeModelsBaseUrl);
        const bytes = await loadCachedTranscribeBinary(beatUrl);
        beatSession = (await createSessionWithFallback(cachedOrt, bytes, 'wasm')).session;
        beatSessionModelId = route.beatModelId;
      }
    }
  }

  // Dedicated Piano path: `Transkun v2` + `chords_lvc` + full `PM2S` suite
  // - Solo Piano uses `pm2s-beat` (falling back to `Beat This!` under tight quota or if <4 beats).
  // - Full-mix Piano stays bar-locked to original-mix `Beat This!` (skipping `pm2s-beat`).
  if (engineUsed === 'transkun') {
    let beats: BeatEstimate | null = null;
    if (route.recordingMode === 'full-mix' || route.skipPm2s) {
      beats = await runBeatThisWithLogMel(beatPcm22050, activeDurationSec, [62, 76]);
    }

    const { chords, engineTag: chordTag } = await runUnifiedChordRecognition({
      audio22050: beatPcm22050,
      durationSec: activeDurationSec,
      fallbackNotes: notes,
      beatsSec: beats?.beatsSec ?? [],
      downbeatsSec: beats?.downbeatsSec ?? [],
      estimatedBpm: beats?.estimatedBpm ?? null,
      route,
      manifest,
      baseUrl: activeModelsBaseUrl,
    });

    const pm2s = await runPm2sSymbolicSuite({
      notes,
      recordingMode: route.recordingMode,
      sharedBeats: beats ?? undefined,
      chords,
      route,
      manifest,
      baseUrl: activeModelsBaseUrl,
      progressRange: [78, 96],
    });

    if (!beats) {
      if (pm2s.pm2sBeats && pm2s.pm2sBeats.beatsSec.length >= 2) {
        beats = pm2s.pm2sBeats;
      } else {
        // Fallback to Beat This! on Solo Piano if PM2S beat was skipped/empty
        try {
          if (cachedOrt && (!logMelSession || !beatSession)) {
            if (!logMelSession && manifest.files.logmel) {
              const b = await loadOrFetchVerifiedTranscribeAsset(manifest, 'logmel', {
                baseUrl: activeModelsBaseUrl,
              });
              logMelSession = (await createSessionWithFallback(cachedOrt, b, 'wasm')).session;
            }
            if (!beatSession && manifest.files[route.beatModelId]) {
              const b = await loadOrFetchVerifiedTranscribeAsset(manifest, route.beatModelId, {
                baseUrl: activeModelsBaseUrl,
              });
              beatSession = (await createSessionWithFallback(cachedOrt, b, 'wasm')).session;
              beatSessionModelId = route.beatModelId;
            }
          }
          if (logMelSession && beatSession) {
            beats = await runBeatThisWithLogMel(beatPcm22050, activeDurationSec, [96, 99]);
          }
        } catch {
          // Offline / unavailable fallback -> steady 120 BPM
        }
        if (!beats) {
          beats = { beatsSec: [], downbeatsSec: [], estimatedBpm: null, confidence: 0 };
        }
      }
    }

    postProgress(100, 'transcribing');

    const beatTag =
      route.recordingMode === 'solo' && pm2s.pm2sBeats ? 'pm2s_beat' : route.beatModelId;
    const pm2sTag = pm2s.usedPm2s ? '+pm2s' : '';
    return {
      engineId: stemMeta
        ? `${stemMeta.stemModelId}+transkun${muscriptorTag}${pm2sTag}+${beatTag}+${chordTag}`
        : `transkun${pm2sTag}+${beatTag}+${chordTag}`,
      backendUsed: activeBackendUsed,
      durationSec: activeDurationSec,
      notes: pm2s.notes,
      beats,
      ...(chords.length > 0 ? { chords } : {}),
      ...(pm2s.detectedKeySignature ? { detectedKeySignature: pm2s.detectedKeySignature } : {}),
      ...(pm2s.detectedMeter ? { detectedMeter: pm2s.detectedMeter } : {}),
      elapsedMs: Math.max(1, Math.round(performance.now() - activeStartedAt)),
      noteEngine: 'transkun',
      modelTier: route.modelTier,
      ...(stemMeta
        ? {
            stemModelId: stemMeta.stemModelId,
            stemBackendUsed: stemMeta.stemBackendUsed,
            stemElapsedMs: stemMeta.stemElapsedMs,
            ...(stemMeta.stemFallbackUsed ? { stemFallbackUsed: true } : {}),
            ...(stemMeta.stemRescuedWithOther ? { stemRescuedWithOther: true } : {}),
          }
        : {}),
    };
  }

  // 2. Beats & Downbeats on untouched real-time 22,050 Hz PCM via logmel.onnx + Beat This!
  //    In Full-mix mode this uses the drum-retaining original mix downmix.
  const beats = await runBeatThisWithLogMel(beatPcm22050, activeDurationSec);

  postProgress(94, 'transcribing');

  // 3. Large-vocabulary chord recognition ONCE per pass on the full mix / solo harmonic clip
  //    (strictly skipped when Drums-only).
  const { chords, engineTag: chordTag } = await runUnifiedChordRecognition({
    audio22050: beatPcm22050,
    durationSec: activeDurationSec,
    fallbackNotes: notes,
    beatsSec: beats.beatsSec,
    downbeatsSec: beats.downbeatsSec,
    estimatedBpm: beats.estimatedBpm,
    route,
    manifest,
    baseUrl: activeModelsBaseUrl,
  });

  postProgress(100, 'transcribing');

  const noteTag = engineUsed === 'swift_f0' && route.noteEngine === 'game' ? 'swift_f0' : route.noteModelId;

  return {
    engineId: stemMeta
      ? `${stemMeta.stemModelId}+${noteTag}${muscriptorTag}+${route.beatModelId}+${chordTag}`
      : `${noteTag}+${route.beatModelId}+${chordTag}`,
    backendUsed: activeBackendUsed,
    durationSec: activeDurationSec,
    notes,
    beats,
    ...(chords.length > 0 ? { chords } : {}),
    elapsedMs: Math.max(1, Math.round(performance.now() - activeStartedAt)),
    ...(activeTuningOffsetCents !== 0 ? { tuningOffsetCents: activeTuningOffsetCents } : {}),
    noteEngine: engineUsed,
    modelTier: route.modelTier,
    ...(stemMeta
      ? {
          stemModelId: stemMeta.stemModelId,
          stemBackendUsed: stemMeta.stemBackendUsed,
          stemElapsedMs: stemMeta.stemElapsedMs,
          ...(stemMeta.stemFallbackUsed ? { stemFallbackUsed: true } : {}),
          ...(stemMeta.stemRescuedWithOther ? { stemRescuedWithOther: true } : {}),
        }
      : {}),
  };
}

async function finalizeRun(): Promise<RawTranscriptionResult> {
  let untouchedPcm = concatPcmChunks();
  resetRunBuffers();
  if (activeRoute && activeManifest) {
    const cleaned = await maybeApplyAutoDeReverbMono({
      pcm: untouchedPcm,
      sampleRate: activePcmSampleRate,
      route: activeRoute,
      manifest: activeManifest,
      baseUrl: activeModelsBaseUrl,
    });
    untouchedPcm = cleaned.pcm;
  }
  if (activePcmSampleRate === 44100) {
    const downsampled22 = decimateMono44100To22050(untouchedPcm);
    return finalizeFromMonoPcm(downsampled22, {
      notePcm44100: untouchedPcm,
      beatPcm22050: downsampled22,
    });
  }
  return finalizeFromMonoPcm(untouchedPcm);
}

async function finalizeStereoFullMixRun(): Promise<{
  result: RawTranscriptionResult;
  isolatedStemWav: ArrayBuffer;
  isolatedStemWavBuffers?: Partial<Record<StemTargetName, ArrayBuffer>>;
}> {
  if (!activeRoute || !activeManifest || !activeRoute.stemModelId) {
    throw new Error('Full-mix stem separation route not initialized');
  }

  const route = activeRoute;
  const manifest = activeManifest;
  const stemModelId = activeRoute.stemModelId;
  const stemTargets: StemTargetName[] =
    route.stemTargets && route.stemTargets.length > 0
      ? [...route.stemTargets]
      : [route.stemTarget ?? (isBassInstrument(route.instrument) ? 'bass' : 'guitar')];
  const stereoInput: { left: Float32Array | null; right: Float32Array | null } =
    concatStereoChunks();
  resetRunBuffers();

  // Stage 1: Stereo 44.1 kHz stem separation (with all note/beat sessions released first)
  await releaseAllTranscriptionSessions();
  postProgress(2, 'separating');

  const ort = await loadOrtModule(
    activeRequestedTier,
    route.modelTier,
    manifest,
    activeModelsBaseUrl,
  );

  // Invisible auto-gated De-Reverb on wet T2/T3 Full-mix recordings (strictly released in finally before stem separation)
  if (stereoInput.left && stereoInput.right) {
    const cleaned = await maybeApplyAutoDeReverbStereo({
      left: stereoInput.left,
      right: stereoInput.right,
      route,
      manifest,
      baseUrl: activeModelsBaseUrl,
    });
    if (cleaned.applied) {
      stereoInput.left = cleaned.left;
      stereoInput.right = cleaned.right;
    }
  }

  const stemEntry = manifest.files[stemModelId];
  const stemUrl = resolveRemoteAssetUrl(manifest, stemModelId, activeModelsBaseUrl);
  let stemBytes: ArrayBuffer | null = await loadCachedTranscribeBinary(stemUrl, undefined, {
    remotePath: stemEntry?.storage === 'opfs' ? stemEntry.path : undefined,
    baseUrl: activeModelsBaseUrl,
  });
  const stemExternalData = await loadCachedExternalDataBindings(manifest, stemModelId, {
    baseUrl: activeModelsBaseUrl,
  });
  let activeSeparator = createStemSeparator(
    stemModelId,
    ort as unknown as StemOrtModuleLike,
    stemBytes,
    activeRequestedTier,
    stemExternalData,
  );

  return runFullMixTwoStagePipeline({
    stereoInput,
    stemModelId,
    instrument: route.instrument,
    targets: route.targets,
    includeOriginalMix16k: Boolean(route.muscriptorModelId),
    separateStem: async (mixLeft, mixRight, onProgress) => {
      const wantsSequentialScnetXlDrums = Boolean(
        route.drumStemModelId === 'stem_scnet_xl' &&
          stemModelId !== 'stem_scnet_xl' &&
          stemTargets.includes('drums') &&
          activeRequestedTier === 'webgpu' &&
          !activeDemotedSet.has('*') &&
          !activeDemotedSet.has('stem_scnet_xl') &&
          manifest.files.stem_scnet_xl,
      );

      let primaryOut;
      let effectivePrimaryId: StemModelAssetId = stemModelId;
      let primaryFallbackUsed = false;

      try {
        primaryOut = await activeSeparator.separate(mixLeft, mixRight, {
          targets: stemTargets,
          onProgress: (f) => onProgress(wantsSequentialScnetXlDrums ? f * 0.65 : f),
        });
      } catch (err) {
        if (err instanceof WebGpuSeparatorFailedError && stemModelId === 'stem_bs_roformer_6s') {
          recordActiveDemotion('stem_bs_roformer_6s', err);
          await activeSeparator.dispose();
          stemBytes = null;
          const fallbackId: StemModelAssetId = route.fallbackStemModelId ?? 'stem_htdemucs_6s';
          const fallbackBytes = await loadOrFetchVerifiedTranscribeAsset(manifest, fallbackId, {
            baseUrl: activeModelsBaseUrl,
          });
          activeSeparator = new Htdemucs6sSeparator(
            ort as unknown as StemOrtModuleLike,
            fallbackBytes,
            'wasm',
          );
          effectivePrimaryId = fallbackId;
          primaryFallbackUsed = true;
          primaryOut = await activeSeparator.separate(mixLeft, mixRight, {
            targets: stemTargets,
            onProgress: (f) => onProgress(wantsSequentialScnetXlDrums ? f * 0.65 : f),
          });
        } else if (err instanceof WebGpuSeparatorFailedError && stemModelId === 'stem_scnet_xl') {
          recordActiveDemotion('stem_scnet_xl', err);
          await activeSeparator.dispose();
          stemBytes = null;
          const fallbackId: StemModelAssetId = route.fallbackStemModelId ?? 'stem_scnet_base';
          const fallbackBytes = await loadOrFetchVerifiedTranscribeAsset(manifest, fallbackId, {
            baseUrl: activeModelsBaseUrl,
          });
          activeSeparator = new ScnetBaseSeparator(
            ort as unknown as StemOrtModuleLike,
            fallbackBytes,
          );
          effectivePrimaryId = fallbackId;
          primaryFallbackUsed = true;
          primaryOut = await activeSeparator.separate(mixLeft, mixRight, {
            targets: stemTargets,
            onProgress,
          });
        } else {
          throw err;
        }
      }

      // Strict sequential VRAM lifecycle: release 6-stem separator completely BEFORE loading SCNet-XL for drums
      if (wantsSequentialScnetXlDrums) {
        await activeSeparator.dispose();
        stemBytes = null;
        let scnetXlSep: ScnetXlSeparator | null = null;
        try {
          const xlEntry = manifest.files.stem_scnet_xl;
          const xlUrl = resolveRemoteAssetUrl(manifest, 'stem_scnet_xl', activeModelsBaseUrl);
          const xlBytes = await loadCachedTranscribeBinary(xlUrl, undefined, {
            remotePath: xlEntry?.storage === 'opfs' ? xlEntry.path : undefined,
            baseUrl: activeModelsBaseUrl,
          });
          const xlExternalData = await loadCachedExternalDataBindings(manifest, 'stem_scnet_xl', {
            baseUrl: activeModelsBaseUrl,
          });
          scnetXlSep = new ScnetXlSeparator(
            ort as unknown as StemOrtModuleLike,
            xlBytes,
            xlExternalData,
          );
          const drumsOut = await scnetXlSep.separate(mixLeft, mixRight, {
            targets: ['drums'],
            onProgress: (f) => onProgress(0.65 + f * 0.35),
          });
          if (drumsOut.stems.drums) {
            primaryOut = {
              ...primaryOut,
              stems: {
                ...primaryOut.stems,
                drums: drumsOut.stems.drums,
              },
              ...(stemTargets[0] === 'drums'
                ? { left: drumsOut.stems.drums.left, right: drumsOut.stems.drums.right }
                : {}),
            };
          }
        } catch (xlErr) {
          if (xlErr instanceof WebGpuSeparatorFailedError) {
            recordActiveDemotion('stem_scnet_xl', xlErr);
          }
          // Silently retain the already-extracted 6-stem drums track
        } finally {
          if (scnetXlSep) {
            await scnetXlSep.dispose();
            scnetXlSep = null;
          }
        }
      }

      return {
        ...primaryOut,
        stemModelId: effectivePrimaryId,
        ...(primaryFallbackUsed ? { fallbackUsed: true } : {}),
      };
    },
    disposeStem: async () => {
      await activeSeparator.dispose();
      stemBytes = null;
    },
    onStemProgress: (frac) => {
      postProgress(2 + frac * 98, 'separating');
    },
    onStage2Start: async (tuningOffsetCents) => {
      activeTuningOffsetCents = tuningOffsetCents;
      // Stage 2: Instantiate note + beat + chord sessions cleanly now that stem RAM & stereo buffers are freed
      postProgress(2, 'transcribing');
      activeBackendUsed = await ensureSessionsReady(
        activeRequestedTier,
        route,
        manifest,
        activeModelsBaseUrl,
      );
      postProgress(5, 'transcribing');
    },
    finalizeStage2: async ({
      isolatedMono22050,
      isolatedMono44100,
      isolatedStemsMono22050,
      isolatedStemsMono44100,
      originalMixMono22050,
      originalMixMono16000,
      tuningOffsetCentsByStem,
      stemMeta,
    }) => {
      // Multi-instrument single-pass seam: Beat This once on original mix + sequential per-stem note passes
      // + chords_lvc ONCE on original full mix (skipped if no harmonic stem; attached only to harmonic tracks)
      if (route.targets && route.targets.length > 1 && isolatedStemsMono22050) {
        const beats = await runBeatThisWithLogMel(originalMixMono22050, activeDurationSec, [5, 22]);
        const tracks: Partial<Record<TranscribeInstrument, RawTrackTranscription>> = {};
        const trackCount = route.targets.length;
        const perTrackSpan = Math.floor(68 / Math.max(1, trackCount));

        for (let tIdx = 0; tIdx < route.targets.length; tIdx += 1) {
          const targetInst = route.targets[tIdx];
          const rawStem = getStemForInstrument(targetInst);
          const stemKey: StemTargetName =
            rawStem === 'bass' ||
            rawStem === 'piano' ||
            rawStem === 'drums' ||
            rawStem === 'vocals' ||
            rawStem === 'guitar'
              ? rawStem
              : 'guitar';
          const stemMono22 = isolatedStemsMono22050[stemKey];
          const stemMono44 = isolatedStemsMono44100?.[stemKey];
          if (!stemMono22 && !stemMono44) continue;

          const pStart = 22 + tIdx * perTrackSpan;
          const pEnd = Math.min(86, pStart + perTrackSpan - 2);

          const subRoute =
            targetInst === route.instrument
              ? route
              : resolveTranscriptionRoute({
                  instrument: targetInst,
                  tuningId: getDefaultTuningIdForInstrument(targetInst),
                  guitarTone: route.guitarTone,
                  modelTier: route.modelTier,
                  recordingMode: 'full-mix',
                  forceSwiftF0: route.forceSwiftF0,
                  skipPm2s: route.skipPm2s,
                  hardwareTier: route.hardwareTier,
                  detailLevel: route.detailLevel,
                  demotedModels: Array.from(activeDemotedSet),
                });
          activeBackendUsed = await ensureSessionsReady(
            activeRequestedTier,
            subRoute,
            manifest,
            activeModelsBaseUrl,
          );
          const stemCents = tuningOffsetCentsByStem?.[stemKey] ?? 0;
          const { notes: trackNotes, engineUsed } = await runNotesAndArticulationsForRoute(
            stemMono22 ?? new Float32Array(0),
            stemCents,
            subRoute,
            manifest,
            [pStart, pEnd],
            stemMono44,
          );
          tracks[targetInst] = {
            instrument: targetInst,
            notes: trackNotes,
            noteEngine: engineUsed,
            ...(stemCents !== 0 ? { tuningOffsetCents: stemCents } : {}),
          };
          postProgress(Math.min(92, pEnd + 2), 'transcribing');
        }

        // Run MuScriptor FP16 ONCE across all harmonic/vocal targets after specialist sessions
        // are released, then fuse each eligible track before chords_lvc and PM2S engraving.
        let muscriptorTag = '';
        if (route.muscriptorModelId && originalMixMono16000) {
          const muscResult = await runMuscriptorFullMixFusionPass({
            pcm16000: originalMixMono16000,
            targets: route.targets,
            route,
            manifest,
            baseUrl: activeModelsBaseUrl,
            progressRange: [82, 91],
          });
          if (muscResult) {
            muscriptorTag = `+${route.muscriptorModelId}`;
            for (const instKey of Object.keys(tracks) as TranscribeInstrument[]) {
              const tr = tracks[instKey];
              if (!tr) continue;
              tr.notes = fuseTrackNotesWithMuscriptor(instKey, tr.notes, muscResult, route);
            }
          }
        }

        // Run chords_lvc ONCE on the original full mix and attach strictly to harmonic tracks (never Drums)
        const primaryHarmonicTrack =
          (isHarmonicInstrument(route.instrument) ? tracks[route.instrument] : undefined) ??
          (Object.values(tracks).find((tr) => tr && isHarmonicInstrument(tr.instrument)) ??
            Object.values(tracks)[0]);
        const { chords: sharedChords, engineTag: chordTag } = await runUnifiedChordRecognition({
          audio22050: originalMixMono22050,
          durationSec: activeDurationSec,
          fallbackNotes: primaryHarmonicTrack?.notes ?? [],
          beatsSec: beats.beatsSec,
          downbeatsSec: beats.downbeatsSec,
          estimatedBpm: beats.estimatedBpm,
          route,
          manifest,
          baseUrl: activeModelsBaseUrl,
        });

        if (sharedChords.length > 0) {
          for (const instKey of Object.keys(tracks) as TranscribeInstrument[]) {
            const tr = tracks[instKey];
            if (tr && isHarmonicInstrument(instKey)) {
              tr.chords = sharedChords;
            }
          }
        }

        // Run PM2S engraving (hand/timesig/key — strictly NO pm2s-beat in Full-mix so piano stays
        // bar-locked to the shared original-mix Beat This! grid) on the Piano track when present.
        const pianoTrack = tracks.piano;
        if (pianoTrack && pianoTrack.notes.length > 0) {
          const pm2s = await runPm2sSymbolicSuite({
            notes: pianoTrack.notes,
            recordingMode: 'full-mix',
            sharedBeats: beats,
            chords: sharedChords,
            route,
            manifest,
            baseUrl: activeModelsBaseUrl,
            progressRange: [92, 99],
          });
          pianoTrack.notes = pm2s.notes;
          if (pm2s.detectedKeySignature) {
            pianoTrack.detectedKeySignature = pm2s.detectedKeySignature;
          }
          if (pm2s.detectedMeter) {
            pianoTrack.detectedMeter = pm2s.detectedMeter;
          }
        }

        postProgress(100, 'transcribing');
        const primaryTrack = tracks[route.instrument] ?? Object.values(tracks)[0];
        return {
          engineId: `${stemMeta.stemModelId}+${route.noteModelId}${muscriptorTag}+${route.beatModelId}+${chordTag}`,
          backendUsed: activeBackendUsed,
          durationSec: activeDurationSec,
          notes: primaryTrack?.notes ?? [],
          beats,
          ...(primaryTrack?.chords && primaryTrack.chords.length > 0
            ? { chords: primaryTrack.chords }
            : {}),
          ...(primaryTrack?.detectedKeySignature
            ? { detectedKeySignature: primaryTrack.detectedKeySignature }
            : {}),
          ...(primaryTrack?.detectedMeter ? { detectedMeter: primaryTrack.detectedMeter } : {}),
          elapsedMs: Math.max(1, Math.round(performance.now() - activeStartedAt)),
          ...(activeTuningOffsetCents !== 0 ? { tuningOffsetCents: activeTuningOffsetCents } : {}),
          noteEngine: primaryTrack?.noteEngine ?? route.noteEngine,
          modelTier: route.modelTier,
          stemModelId: stemMeta.stemModelId,
          stemBackendUsed: stemMeta.stemBackendUsed,
          stemElapsedMs: stemMeta.stemElapsedMs,
          ...(stemMeta.stemFallbackUsed ? { stemFallbackUsed: true } : {}),
          ...(stemMeta.stemRescuedWithOther ? { stemRescuedWithOther: true } : {}),
          tracks,
        };
      }

      return finalizeFromMonoPcm(isolatedMono22050, {
        ...(isolatedMono44100 ? { notePcm44100: isolatedMono44100 } : {}),
        beatPcm22050: originalMixMono22050,
        ...(originalMixMono16000 ? { originalMixMono16000 } : {}),
        stemMeta,
      });
    },
  });
}

let messageChain: Promise<void> = Promise.resolve();

async function finalizePracticeSixStemsRun(): Promise<{
  stems: Record<
    'vocals' | 'guitar' | 'bass' | 'piano' | 'drums' | 'other',
    { left: Float32Array; right: Float32Array }
  >;
  backendUsed: InferenceBackendTier;
  stemModelId: 'stem_bs_roformer_6s' | 'stem_htdemucs_6s';
  fallbackUsed: boolean;
}> {
  if (!activeStemsOnlyConfig || !activeManifest) {
    throw new Error('Practice stem separation run not initialized');
  }

  const manifest = activeManifest;
  const stemModelId = activeStemsOnlyConfig.stemModelId;
  const fallbackStemModelId = activeStemsOnlyConfig.fallbackStemModelId;
  const stereoInput = concatStereoChunks();
  resetRunBuffers();

  await releaseAllTranscriptionSessions();
  postProgress(2, 'separating');

  const ort = await loadOrtModule(
    activeRequestedTier,
    'desktop',
    manifest,
    activeModelsBaseUrl,
  );

  const ALL_SIX_STEMS: readonly StemTargetName[] = [
    'vocals',
    'guitar',
    'bass',
    'piano',
    'drums',
    'other',
  ];

  const stemEntry = manifest.files[stemModelId];
  const stemUrl = resolveRemoteAssetUrl(manifest, stemModelId, activeModelsBaseUrl);
  let stemBytes: ArrayBuffer | null = await loadCachedTranscribeBinary(stemUrl, undefined, {
    remotePath: stemEntry?.path,
    baseUrl: activeModelsBaseUrl,
  });
  let activeSeparator = createStemSeparator(
    stemModelId,
    ort as unknown as StemOrtModuleLike,
    stemBytes,
    activeRequestedTier,
  );

  let effectiveModelId: 'stem_bs_roformer_6s' | 'stem_htdemucs_6s' = stemModelId;
  let fallbackUsed = false;

  try {
    let out;
    try {
      out = await activeSeparator.separate(stereoInput.left, stereoInput.right, {
        targets: ALL_SIX_STEMS,
        onProgress: (frac) => postProgress(2 + frac * 93, 'separating'),
      });
    } catch (err) {
      if (
        err instanceof WebGpuSeparatorFailedError &&
        stemModelId === 'stem_bs_roformer_6s'
      ) {
        recordActiveDemotion('stem_bs_roformer_6s', err);
        await activeSeparator.dispose();
        stemBytes = null;
        const fbId: 'stem_htdemucs_6s' = fallbackStemModelId ?? 'stem_htdemucs_6s';
        const fbBytes = await loadOrFetchVerifiedTranscribeAsset(manifest, fbId, {
          baseUrl: activeModelsBaseUrl,
        });
        activeSeparator = new Htdemucs6sSeparator(
          ort as unknown as StemOrtModuleLike,
          fbBytes,
          'wasm',
        );
        effectiveModelId = fbId;
        fallbackUsed = true;
        out = await activeSeparator.separate(stereoInput.left, stereoInput.right, {
          targets: ALL_SIX_STEMS,
          onProgress: (frac) => postProgress(2 + frac * 93, 'separating'),
        });
      } else {
        throw err;
      }
    }

    const empty = { left: new Float32Array(0), right: new Float32Array(0) };
    const stems = {
      vocals: out.stems.vocals ?? empty,
      guitar: out.stems.guitar ?? empty,
      bass: out.stems.bass ?? empty,
      piano: out.stems.piano ?? empty,
      drums: out.stems.drums ?? empty,
      other: out.stems.other ?? empty,
    };

    return {
      stems,
      backendUsed: out.backendUsed,
      stemModelId: effectiveModelId,
      fallbackUsed,
    };
  } finally {
    await activeSeparator.dispose();
    stemBytes = null;
    activeStemsOnlyConfig = null;
  }
}

ctx.onmessage = (event: MessageEvent<WorkerRequestMessage>) => {
  const msg = event.data;
  messageChain = messageChain
    .then(async () => {
      if (msg.type === 'probe-hw') {
        const profile = await probeHardwareCapability({
          crossOriginIsolated: Boolean(ctx.crossOriginIsolated),
          hasSharedArrayBuffer: typeof SharedArrayBuffer !== 'undefined',
          ...(typeof msg.viewportWidth === 'number' ? { viewportWidth: msg.viewportWidth } : {}),
          ...(typeof msg.coarsePointer === 'boolean' ? { coarsePointer: msg.coarsePointer } : {}),
          ...(typeof msg.maxTouchPoints === 'number' ? { maxTouchPoints: msg.maxTouchPoints } : {}),
        });
        ctx.postMessage({
          type: 'hw-profile',
          runId: msg.runId,
          profile,
        } satisfies WorkerResponseMessage);
        return;
      }

      if (msg.type === 'init') {
        activeStemsOnlyConfig = null;
        activeRunId = msg.runId;
        activeStartedAt = performance.now();
        activeTotalSamples = Math.max(0, msg.totalSamples);
        activePcmSampleRate = msg.pcmSampleRate === 44100 ? 44100 : 22050;
        activeDurationSec =
          msg.durationSec > 0 ? msg.durationSec : activeTotalSamples / activePcmSampleRate;
        activeRequestedTier = msg.backendTier;
        activeTuningOffsetCents = clampTuningOffsetCents(msg.tuningOffsetCents ?? 0);
        activeRoute = msg.route;
        activeManifest = msg.manifest;
        activeModelsBaseUrl = msg.modelsBaseUrl;
        activeDemotedSet = new Set(msg.demotedModels ?? []);
        activeRunDemotions = [];
        activeDetailDemotedToStandard = false;
        activeDeReverbApplied = false;
        resetRunBuffers();

        if (msg.hasStereoInput && msg.route.stemModelId) {
          postProgress(0, 'separating');
          await releaseAllTranscriptionSessions();
          try {
            await loadOrtModule(msg.backendTier, msg.route.modelTier, msg.manifest, msg.modelsBaseUrl);
            activeBackendUsed = msg.backendTier;
          } catch {
            if (msg.backendTier === 'webgpu') {
              await loadOrtModule('wasm', msg.route.modelTier, msg.manifest, msg.modelsBaseUrl);
              activeRequestedTier = 'wasm';
              activeBackendUsed = 'wasm';
            } else {
              throw new Error('Failed to initialize transcription runtime');
            }
          }

          ctx.postMessage({
            type: 'ready',
            runId: msg.runId,
            backendUsed: activeBackendUsed,
            crossOriginIsolated: Boolean(ctx.crossOriginIsolated),
          } satisfies WorkerResponseMessage);
          return;
        }

        postProgress(2, 'transcribing');

        activeBackendUsed = await ensureSessionsReady(
          msg.backendTier,
          msg.route,
          msg.manifest,
          msg.modelsBaseUrl,
        );

        postProgress(5, 'transcribing');

        ctx.postMessage({
          type: 'ready',
          runId: msg.runId,
          backendUsed: activeBackendUsed,
          crossOriginIsolated: Boolean(ctx.crossOriginIsolated),
        } satisfies WorkerResponseMessage);
        return;
      }

      if (msg.type === 'init-stems') {
        activeRunId = msg.runId;
        activeStartedAt = performance.now();
        activeTotalSamples = Math.max(0, msg.totalSamples);
        activePcmSampleRate = 44100;
        activeDurationSec =
          msg.durationSec > 0 ? msg.durationSec : activeTotalSamples / 44100;
        activeRequestedTier = msg.backendTier;
        activeRoute = null;
        activeManifest = msg.manifest;
        activeModelsBaseUrl = msg.modelsBaseUrl;
        activeDemotedSet = new Set(msg.demotedModels ?? []);
        activeRunDemotions = [];
        activeStemsOnlyConfig = {
          stemModelId: msg.stemModelId,
          fallbackStemModelId: msg.fallbackStemModelId,
        };
        resetRunBuffers();

        postProgress(0, 'separating');
        await releaseAllTranscriptionSessions();
        try {
          await loadOrtModule(msg.backendTier, 'desktop', msg.manifest, msg.modelsBaseUrl);
          activeBackendUsed = msg.backendTier;
        } catch {
          if (msg.backendTier === 'webgpu') {
            await loadOrtModule('wasm', 'desktop', msg.manifest, msg.modelsBaseUrl);
            activeRequestedTier = 'wasm';
            activeBackendUsed = 'wasm';
          } else {
            throw new Error('Failed to initialize stem separation runtime');
          }
        }

        ctx.postMessage({
          type: 'ready',
          runId: msg.runId,
          backendUsed: activeBackendUsed,
          crossOriginIsolated: Boolean(ctx.crossOriginIsolated),
        } satisfies WorkerResponseMessage);
        return;
      }

      if (msg.type === 'pcm-chunk') {
        if (msg.runId !== activeRunId) return;
        if (msg.samples.length > 0) {
          pcmChunks.push(msg.samples);
          pcmTotalReceived += msg.samples.length;
        }
        ctx.postMessage({
          type: 'chunk-ack',
          runId: msg.runId,
          chunkIndex: msg.chunkIndex,
        } satisfies WorkerResponseMessage);

        if (msg.isFinal) {
          const baseResult = await finalizeRun();
          const result: RawTranscriptionResult = {
            ...baseResult,
            ...(activeRunDemotions.length > 0 ? { demotedModels: [...activeRunDemotions] } : {}),
            ...(activeDetailDemotedToStandard ? { detailDemotedToStandard: true } : {}),
            ...(activeDeReverbApplied ? { deReverbApplied: true } : {}),
          };
          ctx.postMessage({
            type: 'result',
            runId: msg.runId,
            result,
          } satisfies WorkerResponseMessage);
        }
        return;
      }

      if (msg.type === 'stereo-chunk') {
        if (msg.runId !== activeRunId) return;
        if (msg.left.length > 0 && msg.right.length > 0) {
          const len = Math.min(msg.left.length, msg.right.length);
          stereoLeftChunks.push(msg.left.length === len ? msg.left : msg.left.subarray(0, len));
          stereoRightChunks.push(msg.right.length === len ? msg.right : msg.right.subarray(0, len));
          stereoTotalReceived += len;
        }
        ctx.postMessage({
          type: 'chunk-ack',
          runId: msg.runId,
          chunkIndex: msg.chunkIndex,
        } satisfies WorkerResponseMessage);

        if (msg.isFinal) {
          if (activeStemsOnlyConfig) {
            const out = await finalizePracticeSixStemsRun();
            const transferSet = new Set<ArrayBuffer>();
            for (const track of Object.values(out.stems)) {
              transferSet.add(track.left.buffer as ArrayBuffer);
              transferSet.add(track.right.buffer as ArrayBuffer);
            }
            ctx.postMessage(
              {
                type: 'stems-result',
                runId: msg.runId,
                stems: out.stems,
                backendUsed: out.backendUsed,
                stemModelId: out.stemModelId,
                ...(out.fallbackUsed ? { fallbackUsed: true } : {}),
                ...(activeRunDemotions.length > 0
                  ? { demotedModels: [...activeRunDemotions] }
                  : {}),
              } satisfies WorkerResponseMessage,
              Array.from(transferSet),
            );
            return;
          }

          const { result: baseResult, isolatedStemWav, isolatedStemWavBuffers } =
            await finalizeStereoFullMixRun();
          const result: RawTranscriptionResult = {
            ...baseResult,
            ...(activeRunDemotions.length > 0 ? { demotedModels: [...activeRunDemotions] } : {}),
            ...(activeDetailDemotedToStandard ? { detailDemotedToStandard: true } : {}),
            ...(activeDeReverbApplied ? { deReverbApplied: true } : {}),
          };
          const transferSet = new Set<ArrayBuffer>([isolatedStemWav]);
          if (isolatedStemWavBuffers) {
            for (const buf of Object.values(isolatedStemWavBuffers)) {
              if (buf) transferSet.add(buf);
            }
          }
          ctx.postMessage(
            {
              type: 'result',
              runId: msg.runId,
              result,
              isolatedStemWav,
              ...(isolatedStemWavBuffers ? { isolatedStemWavBuffers } : {}),
            } satisfies WorkerResponseMessage,
            Array.from(transferSet),
          );
        }
      }
    })
    .catch((err: unknown) => {
      resetRunBuffers();
      const message = err instanceof Error ? err.message : 'Worker execution failed';
      ctx.postMessage({
        type: 'error',
        runId: msg.runId,
        message,
      } satisfies WorkerResponseMessage);
    });
};
