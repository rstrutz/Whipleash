import {
  ORT_WASM_GLUE_URL,
  ORT_WASM_MJS_URL,
  ORT_WEBGPU_GLUE_URL,
  ORT_WEBGPU_MJS_URL,
  loadCachedTranscribeBinary,
  loadCachedTranscribeJson,
  resolveRemoteAssetUrl,
  type InferenceBackendTier,
  type ModelAssetId,
  type ModelSizeTier,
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
  BEAT_THIS_CHUNK_FRAMES,
  BEAT_THIS_FPS,
  BEAT_THIS_N_MELS,
  BEAT_THIS_SAMPLE_RATE,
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
  OKARINA_CHUNK,
  OKARINA_HOP,
  OKARINA_N_BINS,
  OKARINA_WINDOW_SAMPLES,
  OkarinaStreamingDecoder,
  convertOkarinaNotesToCandidates,
  fillOkarinaAudioWindow,
  maskOkarinaCqtOutOfRange,
  planOkarinaWindows,
  resample22050To16000,
  sliceOkarinaPartFrames,
  type DecodedOkarinaFrameNote,
  type OkarinaTargetPart,
} from './okarinaDsp';
import {
  resolveWorkerWasmThreadCount,
  type RawChordSpan,
  type RawNoteCandidate,
  type RawTranscriptionResult,
} from './types';

interface OrtTensorLike {
  data: Float32Array;
  dims: readonly number[];
  getData?: () => Promise<Float32Array>;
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
    logLevel?: string;
  };
  Tensor: new (type: string, data: Float32Array, dims: number[]) => OrtTensorLike;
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
    }
  | {
      type: 'pcm-chunk';
      runId: number;
      chunkIndex: number;
      samples: Float32Array;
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
  | { type: 'progress'; runId: number; percent: number }
  | { type: 'result'; runId: number; result: RawTranscriptionResult }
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
let activeBackendUsed: InferenceBackendTier = 'wasm';
let activeTuningOffsetCents = 0;
let activeRoute: TranscriptionRoute | null = null;
let activeManifest: TranscribeModelManifest | null = null;
let pcmChunks: Float32Array[] = [];
let pcmTotalReceived = 0;

function resetRunBuffers(): void {
  pcmChunks = [];
  pcmTotalReceived = 0;
}

function toAbsoluteLocalUrl(localPath: string): string {
  return new URL(localPath, ctx.location.origin).href;
}

function postProgress(percent: number): void {
  ctx.postMessage({
    type: 'progress',
    runId: activeRunId,
    percent: Math.max(0, Math.min(100, Math.round(percent))),
  } satisfies WorkerResponseMessage);
}

async function readTensorFloat32(tensor: OrtTensorLike): Promise<Float32Array> {
  if (typeof tensor.getData === 'function') {
    const data = await tensor.getData();
    return data instanceof Float32Array ? data : new Float32Array(data);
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
    maxThreads: modelTier === 'mobile' ? 2 : 4,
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

  // 1. Guitab DSP & Chordonomicon bigram constants (tiny ~73 KB JSON)
  if (!cachedGuitabDsp) {
    const dspUrl = resolveRemoteAssetUrl(manifest, 'guitab_dsp', baseUrl);
    cachedGuitabDsp = await loadCachedTranscribeJson<GuitabDspConstants>(dspUrl);
  }

  // 2. Primary note model session(s) — keep strictly one model family in RAM
  const desiredKey = `${route.noteEngine}:${route.noteModelId}`;
  if (noteSessionKey !== desiredKey || !noteSession) {
    await releaseNoteSessions();
    const noteUrl = resolveRemoteAssetUrl(manifest, route.noteModelId, baseUrl);
    noteSessionBytes = await loadCachedTranscribeBinary(noteUrl);
    const created = await createSessionWithFallback(ort, noteSessionBytes, effectiveTier);
    noteSession = created.session;
    noteSessionProvider = created.provider;

    if (route.noteEngine === 'okarina') {
      const cqtUrl = resolveRemoteAssetUrl(manifest, 'cqt156', baseUrl);
      cqt156Bytes = await loadCachedTranscribeBinary(cqtUrl);
      const cqtCreated = await createSessionWithFallback(ort, cqt156Bytes, effectiveTier);
      cqt156Session = cqtCreated.session;
      cqt156Provider = cqtCreated.provider;
    }

    noteSessionKey = desiredKey;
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

  // 4. Chord model (0.53 MB, WASM SIMD for exact Python/browser parity)
  if (!chordSession) {
    const chordUrl = resolveRemoteAssetUrl(manifest, 'chord_model', baseUrl);
    const bytes = await loadCachedTranscribeBinary(chordUrl);
    const created = await createSessionWithFallback(ort, bytes, 'wasm');
    chordSession = created.session;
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
): Promise<RawNoteCandidate[]> {
  if (!cachedOrt || !noteSession || !cachedGuitabDsp) {
    throw new Error('Guitab session or DSP constants not initialized');
  }

  // 5% -> 18%: Browser CQT spectrogram (exact librosa parity)
  const cqt = computeGuitabCqt(calibratedPcm22050, cachedGuitabDsp, (frac) => {
    postProgress(5 + frac * 13);
  });
  if (cqt.frames <= 0) return [];

  const inputName = noteSession.inputNames[0] ?? 'x';
  // 18% -> 72%: Overlapping 432-frame windows (strict batch_size = 1)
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
      postProgress(18 + frac * 54);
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
): Promise<RawNoteCandidate[]> {
  if (!cachedOrt || !noteSession || !cqt156Session) {
    throw new Error('Okarina sessions not initialized');
  }

  postProgress(7);
  const pcm16k = resample22050To16000(calibratedPcm22050);
  if (pcm16k.length === 0) return [];

  const totalFrames = Math.ceil(pcm16k.length / OKARINA_HOP);
  const plans = planOkarinaWindows(totalFrames);
  if (plans.length === 0) return [];

  const targetPart: OkarinaTargetPart = route.okarinaPart ?? 'other';
  const modelKey = route.noteModelId === 'okarina_m' ? 'okarina_m' : 'okarina_l';
  const metaThresholds = manifest.okarinaThresholds?.[modelKey]?.off?.[targetPart];
  const [calibratedThOn, calibratedThSus] =
    metaThresholds && metaThresholds.length === 2
      ? metaThresholds
      : DEFAULT_OKARINA_THRESHOLDS[targetPart];

  // Permissive onset floor for Stage 3 sensitivity slider while preserving calibrated sustain hysteresis
  const decodeOnsetFloor = Math.max(0.05, calibratedThOn * 0.45);
  const decoder = new OkarinaStreamingDecoder(decodeOnsetFloor, calibratedThSus);
  const decodedFrameNotes: DecodedOkarinaFrameNote[] = [];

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

      // Extract strictly the active head (`bass` or `other`; `vocal` head ignored)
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
      const keepRows = plan.localKeepEnd - plan.localKeepStart;
      decodedFrameNotes.push(...decoder.push(onsetSlice, sustainSlice, keepRows));
    } finally {
      for (const t of Object.values(netOutputs)) t.dispose?.();
    }

    postProgress(10 + ((wIdx + 1) / plans.length) * 62);
  }

  decodedFrameNotes.push(...decoder.finish());
  return convertOkarinaNotesToCandidates(
    decodedFrameNotes,
    calibratedThOn,
    calibratedDurationSec,
    0.15,
  );
}

async function runBeatThisWithLogMel(untouchedPcm22050: Float32Array, durationSec: number) {
  if (!cachedOrt || !logMelSession || !beatSession) {
    throw new Error('Beat tracker sessions not initialized');
  }
  if (untouchedPcm22050.length === 0) {
    return decodeBeatThisLogits(new Float32Array(0), new Float32Array(0), 0, BEAT_THIS_FPS);
  }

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

  postProgress(78);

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
      postProgress(78 + frac * 14);
    },
  );

  const exactFrames = Math.min(totalMelFrames, Math.ceil(durationSec * BEAT_THIS_FPS));
  return decodeBeatThisLogits(beatLogits, downbeatLogits, exactFrames, BEAT_THIS_FPS);
}

async function runChordDetection(
  notes: readonly RawNoteCandidate[],
  beatsSec: readonly number[],
  downbeatsSec: readonly number[],
  estimatedBpm: number | null,
): Promise<RawChordSpan[]> {
  if (!cachedOrt || !chordSession || notes.length === 0) return [];
  try {
    return await suggestChordsFromNotes(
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
  } catch {
    // Non-fatal: return empty chords rather than failing note transcription
    return [];
  }
}

async function finalizeRun(): Promise<RawTranscriptionResult> {
  if (!activeRoute || !activeManifest) {
    throw new Error('Worker run state not initialized');
  }

  const route = activeRoute;
  const manifest = activeManifest;
  const untouchedPcm = concatPcmChunks();
  resetRunBuffers();

  const calibrationRate = getPitchCalibrationRate(activeTuningOffsetCents);
  const calibratedPcm =
    Math.abs(calibrationRate - 1) >= 1e-7
      ? resamplePcmForPitchCalibration(untouchedPcm, activeTuningOffsetCents)
      : untouchedPcm;
  const calibratedDurationSec =
    calibrationRate > 0 ? activeDurationSec / calibrationRate : activeDurationSec;

  // 1. Note transcription (Guitab for clean Standard guitar; Okarina for Bass/Distorted/Alt)
  const rawCalibratedNotes =
    route.noteEngine === 'guitab'
      ? await runGuitabTranscription(calibratedPcm, calibratedDurationSec, route)
      : await runOkarinaTranscription(calibratedPcm, calibratedDurationSec, route, manifest);

  const notes =
    Math.abs(calibrationRate - 1) >= 1e-7
      ? scaleNoteTimestampsByRate(rawCalibratedNotes, calibrationRate, activeDurationSec)
      : rawCalibratedNotes;

  // 2. Beats & Downbeats on untouched real-time 22,050 Hz PCM via logmel.onnx + Beat This!
  const beats = await runBeatThisWithLogMel(untouchedPcm, activeDurationSec);

  postProgress(94);

  // 3. Chord recognition via chord_model.onnx + Chordonomicon bigram Viterbi
  const chords = await runChordDetection(
    notes,
    beats.beatsSec,
    beats.downbeatsSec,
    beats.estimatedBpm,
  );

  postProgress(100);

  return {
    engineId: `${route.noteModelId}+${route.beatModelId}+chord_model`,
    backendUsed: activeBackendUsed,
    durationSec: activeDurationSec,
    notes,
    beats,
    ...(chords.length > 0 ? { chords } : {}),
    elapsedMs: Math.max(1, Math.round(performance.now() - activeStartedAt)),
    ...(activeTuningOffsetCents !== 0 ? { tuningOffsetCents: activeTuningOffsetCents } : {}),
    noteEngine: route.noteEngine,
    modelTier: route.modelTier,
  };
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
        activeDurationSec =
          msg.durationSec > 0 ? msg.durationSec : activeTotalSamples / BEAT_THIS_SAMPLE_RATE;
        activeTuningOffsetCents = clampTuningOffsetCents(msg.tuningOffsetCents ?? 0);
        activeRoute = msg.route;
        activeManifest = msg.manifest;
        resetRunBuffers();

        postProgress(2);

        activeBackendUsed = await ensureSessionsReady(
          msg.backendTier,
          msg.route,
          msg.manifest,
          msg.modelsBaseUrl,
        );

        postProgress(5);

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
