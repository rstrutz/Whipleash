import {
  ORT_WASM_GLUE_URL,
  ORT_WASM_MJS_URL,
  ORT_WEBGPU_GLUE_URL,
  ORT_WEBGPU_MJS_URL,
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
  planAdtofChunks,
  stitchAdtofActivations,
} from './adtofDsp';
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
import { decimateMono44100To22050 } from './stemDsp';
import {
  Htdemucs6sSeparator,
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
      options?: { executionProviders?: string[]; graphOptimizationLevel?: string },
    ): Promise<OrtSessionLike>;
  };
}

export type WorkerRequestMessage =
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
    }
  | {
      type: 'pcm-chunk';
      runId: number;
      chunkIndex: number;
      samples: Float32Array;
      isFinal: boolean;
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
let pcmChunks: Float32Array[] = [];
let pcmTotalReceived = 0;
let stereoLeftChunks: Float32Array[] = [];
let stereoRightChunks: Float32Array[] = [];
let stereoTotalReceived = 0;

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
): Promise<{ session: OrtSessionLike; provider: InferenceBackendTier }> {
  if (preferredTier === 'webgpu') {
    try {
      const session = await ort.InferenceSession.create(new Uint8Array(modelBytes), {
        executionProviders: ['webgpu'],
        graphOptimizationLevel: 'all',
      });
      return { session, provider: 'webgpu' };
    } catch {
      // Silent automatic fallback to WASM SIMD
    }
  }

  const session = await ort.InferenceSession.create(new Uint8Array(modelBytes), {
    executionProviders: ['wasm'],
    graphOptimizationLevel: 'all',
  });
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
      noteSessionBytes = await loadCachedTranscribeBinary(noteUrl);
      const notePreferredTier: InferenceBackendTier =
        route.noteEngine === 'okarina' ? 'wasm' : effectiveTier;
      const created = await createSessionWithFallback(ort, noteSessionBytes, notePreferredTier);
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
    return await noteSession.run(feeds);
  } catch (err) {
    if (noteSessionProvider === 'webgpu' && noteSessionBytes) {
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
 * Runs `ADTOF` (`adtof_drums.onnx`, 2.17 MB, 44.1 kHz mono with baked-in madmom 84-band spectrogram)
 * strictly on WASM SIMD, applies calibrated per-class peak picking + ~35 ms flam-safe double-trigger
 * guard + pure-TS closed/open hi-hat decay classification, and disposes its session in `finally`.
 */
async function runAdtofDrumTranscription(
  pcm44100: Float32Array,
  durationSec: number,
  manifest: TranscribeModelManifest,
  baseUrl: string,
  progressRange: readonly [number, number] = [5, 72],
): Promise<RawNoteCandidate[]> {
  if (!cachedOrt || pcm44100.length === 0) return [];

  const [pStart, pEnd] = progressRange;
  const pSpan = Math.max(1, pEnd - pStart);
  postProgress(pStart);

  await releaseNoteSessions();

  const plans = planAdtofChunks(pcm44100.length);
  if (plans.length === 0) return [];

  let adtofSession: OrtSessionLike | null = null;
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

      postProgress(pStart + ((cIdx + 1) / plans.length) * pSpan * 0.92);
    }

    const totalFrames = Math.ceil(pcm44100.length / ADTOF_HOP_SAMPLES);
    const stitched = stitchAdtofActivations(chunkOutputs, totalFrames);
    const hits = decodeAdtofDrumHits(stitched, totalFrames, pcm44100, durationSec);
    postProgress(pEnd);
    return hits;
  } finally {
    if (adtofSession) {
      await adtofSession.release().catch(() => {});
      adtofSession = null;
    }
  }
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
  if (route.noteEngine === 'adtof') {
    const pcm44 = notePcm44100 && notePcm44100.length > 0 ? notePcm44100 : notePcm22050;
    const notes = await runAdtofDrumTranscription(
      pcm44,
      activeDurationSec,
      manifest,
      activeModelsBaseUrl,
      progressRange,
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

async function finalizeFromMonoPcm(
  notePcm22050: Float32Array,
  options?: {
    notePcm44100?: Float32Array;
    beatPcm22050?: Float32Array;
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

  const { notes, engineUsed } = await runNotesAndArticulationsForRoute(
    notePcm22050,
    activeTuningOffsetCents,
    route,
    manifest,
    [5, 72],
    options?.notePcm44100,
  );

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
      ? `${stemMeta.stemModelId}+${noteTag}+${route.beatModelId}+${chordTag}`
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
  const untouchedPcm = concatPcmChunks();
  resetRunBuffers();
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
  const stemUrl = resolveRemoteAssetUrl(manifest, stemModelId, activeModelsBaseUrl);
  let stemBytes: ArrayBuffer | null = await loadCachedTranscribeBinary(stemUrl);
  let activeSeparator = createStemSeparator(
    stemModelId,
    ort as unknown as StemOrtModuleLike,
    stemBytes,
    activeRequestedTier,
  );

  return runFullMixTwoStagePipeline({
    stereoInput,
    stemModelId,
    instrument: route.instrument,
    targets: route.targets,
    separateStem: async (mixLeft, mixRight, onProgress) => {
      try {
        const primaryOut = await activeSeparator.separate(mixLeft, mixRight, {
          targets: stemTargets,
          onProgress,
        });
        return {
          ...primaryOut,
          stemModelId,
        };
      } catch (err) {
        if (err instanceof WebGpuSeparatorFailedError && stemModelId === 'stem_bs_roformer_6s') {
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
          const fbOut = await activeSeparator.separate(mixLeft, mixRight, {
            targets: stemTargets,
            onProgress,
          });
          return {
            ...fbOut,
            stemModelId: fallbackId,
            fallbackUsed: true,
          };
        }
        throw err;
      }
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
            rawStem === 'bass' || rawStem === 'drums' || rawStem === 'vocals' || rawStem === 'guitar'
              ? rawStem
              : 'guitar';
          const stemMono22 = isolatedStemsMono22050[stemKey];
          const stemMono44 = isolatedStemsMono44100?.[stemKey];
          if (!stemMono22 && !stemMono44) continue;

          const pStart = 22 + tIdx * perTrackSpan;
          const pEnd = Math.min(90, pStart + perTrackSpan - 2);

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

        postProgress(100, 'transcribing');
        const primaryTrack = tracks[route.instrument] ?? Object.values(tracks)[0];
        return {
          engineId: `${stemMeta.stemModelId}+${route.noteModelId}+${route.beatModelId}+${chordTag}`,
          backendUsed: activeBackendUsed,
          durationSec: activeDurationSec,
          notes: primaryTrack?.notes ?? [],
          beats,
          ...(primaryTrack?.chords && primaryTrack.chords.length > 0
            ? { chords: primaryTrack.chords }
            : {}),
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
        stemMeta,
      });
    },
  });
}

let messageChain: Promise<void> = Promise.resolve();

ctx.onmessage = (event: MessageEvent<WorkerRequestMessage>) => {
  const msg = event.data;
  messageChain = messageChain
    .then(async () => {
      if (msg.type === 'init') {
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
          const result = await finalizeRun();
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
          const { result, isolatedStemWav, isolatedStemWavBuffers } =
            await finalizeStereoFullMixRun();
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
