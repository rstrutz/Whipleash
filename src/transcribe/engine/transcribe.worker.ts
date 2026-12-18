import {
  BASIC_PITCH_MODEL_URL,
  BEAT_THIS_MODEL_URL,
  ORT_WASM_BIN_URL,
  ORT_WASM_GLUE_URL,
  ORT_WASM_MJS_URL,
  ORT_WEBGPU_BIN_URL,
  ORT_WEBGPU_GLUE_URL,
  ORT_WEBGPU_MJS_URL,
  loadCachedTranscribeBinary,
  type InferenceBackendTier,
} from '../modelCache';
import {
  BASIC_PITCH_ANNOTATIONS_FPS,
  BASIC_PITCH_FRAMES_PER_WINDOW,
  BASIC_PITCH_HOP_SAMPLES,
  BASIC_PITCH_NUM_CONTOURS,
  BASIC_PITCH_NUM_NOTES,
  BASIC_PITCH_OVERLAP_FRAMES,
  BASIC_PITCH_OVERLAP_SAMPLES,
  BASIC_PITCH_WINDOW_SAMPLES,
  BEAT_THIS_BORDER_FRAMES,
  BEAT_THIS_CHUNK_FRAMES,
  BEAT_THIS_FPS,
  BEAT_THIS_HOP_LENGTH,
  BEAT_THIS_N_FFT,
  BEAT_THIS_N_MELS,
  BEAT_THIS_SAMPLE_RATE,
  computeBeatThisLogMel,
  decodeBasicPitchPosteriorgrams,
  decodeBeatThisLogits,
} from './dsp';
import {
  clampTuningOffsetCents,
  createStreamingPcmResampler,
  getPitchCalibrationRate,
  scaleNoteTimestampsByRate,
  type StreamingPcmResampler,
} from '../tuningCalibration';
import {
  resolveWorkerWasmThreadCount,
  type RawTranscriptionResult,
} from './types';

interface OrtTensorLike {
  data: Float32Array;
  dims: readonly number[];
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

let cachedOrt: OrtModuleLike | null = null;
let cachedOrtTier: InferenceBackendTier | null = null;
let cachedBasicPitchBytes: ArrayBuffer | null = null;
let cachedBeatThisBytes: ArrayBuffer | null = null;
let basicPitchSession: OrtSessionLike | null = null;
let basicPitchProvider: InferenceBackendTier = 'wasm';
let beatThisSession: OrtSessionLike | null = null;

// Streaming per-run state (flat memory footprint across long selections)
let activeRunId = -1;
let activeStartedAt = 0;
let activeTotalSamples = 0;
let activeDurationSec = 0;
let activeProcessedSamples = 0;
let activeBackendUsed: InferenceBackendTier = 'wasm';
let activeTuningOffsetCents = 0;
let activeCalibrationRate = 1;
let bpResampler: StreamingPcmResampler | null = null;

// Basic Pitch window carry-over & compact stitched posteriorgram chunks
let bpPending = new Float32Array(0);
let bpWindowIndex = 0;
let bpNoteSegments: Float32Array[] = [];
let bpOnsetSegments: Float32Array[] = [];
let bpContourSegments: Float32Array[] = [];
let bpTotalFrames = 0;

// Beat This compact 128-bin mel segments + seamless STFT carry-over (zero chunk drift)
let melSegments: Float32Array[] = [];
let melFrameCounts: number[] = [];
let melCarry = new Float32Array(0);
let melBufferStartSample = 0;
let melNextGlobalFrame = 0;
let melReceivedSamples = 0;
let melSeenFirstChunk = false;

function resetRunBuffers(): void {
  bpPending = new Float32Array(0);
  bpWindowIndex = 0;
  bpNoteSegments = [];
  bpOnsetSegments = [];
  bpContourSegments = [];
  bpTotalFrames = 0;
  melSegments = [];
  melFrameCounts = [];
  melCarry = new Float32Array(0);
  melBufferStartSample = 0;
  melNextGlobalFrame = 0;
  melReceivedSamples = 0;
  melSeenFirstChunk = false;
  activeProcessedSamples = 0;
  bpResampler = null;
}

function toAbsoluteUrl(path: string): string {
  return new URL(path, ctx.location.origin).href;
}

async function loadOrtModule(tier: InferenceBackendTier): Promise<OrtModuleLike> {
  if (cachedOrt && cachedOrtTier === tier) {
    return cachedOrt;
  }

  const mjsUrl = toAbsoluteUrl(tier === 'webgpu' ? ORT_WEBGPU_MJS_URL : ORT_WASM_MJS_URL);
  const glueUrl = toAbsoluteUrl(tier === 'webgpu' ? ORT_WEBGPU_GLUE_URL : ORT_WASM_GLUE_URL);
  const wasmUrl = tier === 'webgpu' ? ORT_WEBGPU_BIN_URL : ORT_WASM_BIN_URL;

  const ortMod = (await import(/* @vite-ignore */ mjsUrl)) as OrtModuleLike;
  const wasmBinary = await loadCachedTranscribeBinary(wasmUrl);

  // Degrade gracefully to single-threaded WASM when self.crossOriginIsolated is false
  // (keeps Basic Pitch + Beat This single-threaded in Phase 2.2-6 while ready for COOP/COEP threads)
  ortMod.env.wasm.numThreads = resolveWorkerWasmThreadCount({
    crossOriginIsolated: Boolean(ctx.crossOriginIsolated),
    hasSharedArrayBuffer: typeof SharedArrayBuffer !== 'undefined',
    maxThreads: 1,
  });
  ortMod.env.wasm.proxy = false;
  ortMod.env.wasm.simd = true;
  ortMod.env.wasm.wasmBinary = wasmBinary;
  ortMod.env.wasm.wasmPaths = {
    mjs: glueUrl,
    wasm: toAbsoluteUrl(wasmUrl),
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
      // Silent automatic fallback to single-threaded WASM (e.g. INT8 op or WebGPU init error)
    }
  }

  const session = await ort.InferenceSession.create(new Uint8Array(modelBytes), {
    executionProviders: ['wasm'],
    graphOptimizationLevel: 'all',
  });
  return { session, provider: 'wasm' };
}

async function ensureSessionsReady(requestedTier: InferenceBackendTier): Promise<InferenceBackendTier> {
  if (!cachedBasicPitchBytes) {
    cachedBasicPitchBytes = await loadCachedTranscribeBinary(BASIC_PITCH_MODEL_URL);
  }
  if (!cachedBeatThisBytes) {
    cachedBeatThisBytes = await loadCachedTranscribeBinary(BEAT_THIS_MODEL_URL);
  }

  let ort: OrtModuleLike;
  let effectiveTier: InferenceBackendTier = requestedTier;

  try {
    ort = await loadOrtModule(requestedTier);
  } catch {
    if (requestedTier === 'webgpu') {
      effectiveTier = 'wasm';
      ort = await loadOrtModule('wasm');
    } else {
      throw new Error('Failed to initialize transcription runtime');
    }
  }

  if (!basicPitchSession) {
    const bp = await createSessionWithFallback(ort, cachedBasicPitchBytes, effectiveTier);
    basicPitchSession = bp.session;
    basicPitchProvider = bp.provider;
  }

  if (!beatThisSession) {
    // Beat This small0 is INT8 dynamically quantized; try preferred tier with silent WASM fallback
    const bt = await createSessionWithFallback(ort, cachedBeatThisBytes, effectiveTier);
    beatThisSession = bt.session;
  }

  return basicPitchProvider;
}

function resolveBasicPitchOutputNames(session: OrtSessionLike): {
  noteName: string;
  onsetName: string;
  contourName: string;
} {
  // Verified against Spotify basic-pitch `icassp_2022/nmp.onnx`:
  // StatefulPartitionedCall:0 -> [1, 172, 264] (contour)
  // StatefulPartitionedCall:1 -> [1, 172, 88]  (note)
  // StatefulPartitionedCall:2 -> [1, 172, 88]  (onset)
  const names = session.outputNames;
  const contourName =
    names.find((n) => n === 'StatefulPartitionedCall:0' || /contour/i.test(n)) ?? names[2] ?? names[0];
  const noteName =
    names.find((n) => n === 'StatefulPartitionedCall:1' || /note/i.test(n)) ?? names[1] ?? names[0];
  const onsetName =
    names.find((n) => n === 'StatefulPartitionedCall:2' || /onset/i.test(n)) ?? names[0];
  return { noteName, onsetName, contourName };
}

async function runBasicPitchWindow(
  windowSamples: Float32Array,
  isFirstWindow: boolean,
  isLastWindow: boolean,
): Promise<void> {
  if (!cachedOrt || !basicPitchSession) {
    throw new Error('Basic Pitch session not initialized');
  }

  const inputName = basicPitchSession.inputNames[0];
  const inputTensor = new cachedOrt.Tensor('float32', windowSamples, [
    1,
    BASIC_PITCH_WINDOW_SAMPLES,
    1,
  ]);

  let outputs: Record<string, OrtTensorLike>;
  try {
    outputs = await basicPitchSession.run({ [inputName]: inputTensor });
  } catch (err) {
    // Silent automatic fallback to WASM if WebGPU device was lost mid-run
    if (basicPitchProvider === 'webgpu' && cachedBasicPitchBytes) {
      try {
        await basicPitchSession.release();
      } catch {
        // Ignore release errors
      }
      const fallback = await createSessionWithFallback(cachedOrt, cachedBasicPitchBytes, 'wasm');
      basicPitchSession = fallback.session;
      basicPitchProvider = 'wasm';
      activeBackendUsed = 'wasm';
      outputs = await basicPitchSession.run({ [inputName]: inputTensor });
    } else {
      throw err;
    }
  } finally {
    inputTensor.dispose?.();
  }

  const { noteName, onsetName, contourName } = resolveBasicPitchOutputNames(basicPitchSession);
  const noteData = outputs[noteName].data;
  const onsetData = outputs[onsetName].data;
  const contourData = outputs[contourName].data;

  // Trim half-overlap on interior window boundaries (15 frames = 174 ms) matching Basic Pitch
  const halfOverlap = BASIC_PITCH_OVERLAP_FRAMES >> 1; // 15
  const startFrame = isFirstWindow ? 0 : halfOverlap;
  const endFrame = isLastWindow
    ? BASIC_PITCH_FRAMES_PER_WINDOW
    : BASIC_PITCH_FRAMES_PER_WINDOW - halfOverlap;
  const keepFrames = Math.max(0, endFrame - startFrame);

  if (keepFrames > 0) {
    bpNoteSegments.push(
      noteData.slice(startFrame * BASIC_PITCH_NUM_NOTES, endFrame * BASIC_PITCH_NUM_NOTES),
    );
    bpOnsetSegments.push(
      onsetData.slice(startFrame * BASIC_PITCH_NUM_NOTES, endFrame * BASIC_PITCH_NUM_NOTES),
    );
    bpContourSegments.push(
      contourData.slice(startFrame * BASIC_PITCH_NUM_CONTOURS, endFrame * BASIC_PITCH_NUM_CONTOURS),
    );
    bpTotalFrames += keepFrames;
  }

  for (const t of Object.values(outputs)) {
    t.dispose?.();
  }
}

function concatSegments(segments: Float32Array[], totalLength: number): Float32Array {
  const out = new Float32Array(totalLength);
  let offset = 0;
  for (const seg of segments) {
    out.set(seg, offset);
    offset += seg.length;
  }
  return out;
}

async function processPcmChunk(samples: Float32Array, isFinal: boolean): Promise<void> {
  // 1. Compute Beat This 128-bin log-mel frames seamlessly across chunks (zero boundary drift)
  if (samples.length > 0 || (isFinal && melCarry.length > 0)) {
    const melBuf = new Float32Array(melCarry.length + samples.length);
    melBuf.set(melCarry, 0);
    melBuf.set(samples, melCarry.length);
    melReceivedSamples += samples.length;

    const mel = computeBeatThisLogMel(melBuf, {
      bufferStartSample: melBufferStartSample,
      startFrame: melNextGlobalFrame,
      isFirst: !melSeenFirstChunk,
      isLast: isFinal,
      totalSamples: melReceivedSamples,
    });
    melSeenFirstChunk = true;
    if (mel.numFrames > 0) {
      melSegments.push(mel.features);
      melFrameCounts.push(mel.numFrames);
      melNextGlobalFrame = mel.nextFrame;
    }

    if (isFinal) {
      melCarry = new Float32Array(0);
    } else {
      const nextNeededGlobalSample = Math.max(
        melBufferStartSample,
        melNextGlobalFrame * BEAT_THIS_HOP_LENGTH - (BEAT_THIS_N_FFT >> 1),
      );
      const dropLocal = Math.max(
        0,
        Math.min(melBuf.length, nextNeededGlobalSample - melBufferStartSample),
      );
      melCarry = melBuf.slice(dropLocal);
      melBufferStartSample += dropLocal;
    }
  }

  // 2. Apply streaming A440 pitch calibration (if offset >= 6 cents) strictly to Basic Pitch stream
  //    while Beat This above remains on untouched real-time PCM
  const bpSamples = bpResampler ? bpResampler.process(samples, isFinal) : samples;

  // 3. Append to Basic Pitch pending window buffer and execute complete 43,844-sample windows
  const merged = new Float32Array(bpPending.length + bpSamples.length);
  merged.set(bpPending, 0);
  merged.set(bpSamples, bpPending.length);

  let offset = 0;
  while (offset + BASIC_PITCH_WINDOW_SAMPLES <= merged.length) {
    const win = merged.slice(offset, offset + BASIC_PITCH_WINDOW_SAMPLES);
    const willBeLast = isFinal && offset + BASIC_PITCH_HOP_SAMPLES >= merged.length;
    await runBasicPitchWindow(win, bpWindowIndex === 0, willBeLast);
    bpWindowIndex += 1;
    offset += BASIC_PITCH_HOP_SAMPLES;
    activeProcessedSamples = Math.min(activeTotalSamples, activeProcessedSamples + BASIC_PITCH_HOP_SAMPLES);

    // Reserve 0..80% for streaming Basic Pitch windows, 80..96% for Beat This, 96..100% decode
    const frac = activeTotalSamples > 0 ? activeProcessedSamples / activeTotalSamples : 1;
    ctx.postMessage({
      type: 'progress',
      runId: activeRunId,
      percent: Math.min(80, Math.max(5, Math.round(5 + frac * 75))),
    } satisfies WorkerResponseMessage);
  }

  bpPending = merged.slice(offset);

  // Flush final zero-padded window on final chunk
  if (isFinal && (bpPending.length > 0 || bpWindowIndex === 0)) {
    const padded = new Float32Array(BASIC_PITCH_WINDOW_SAMPLES);
    padded.set(bpPending.subarray(0, Math.min(bpPending.length, BASIC_PITCH_WINDOW_SAMPLES)), 0);
    await runBasicPitchWindow(padded, bpWindowIndex === 0, true);
    bpWindowIndex += 1;
    bpPending = new Float32Array(0);
  }
}

async function runBeatThisInference(): Promise<{
  beatLogits: Float32Array;
  downbeatLogits: Float32Array;
  validFrames: number;
}> {
  if (!cachedOrt || !beatThisSession) {
    throw new Error('Beat This session not initialized');
  }

  const totalMelFrames = melFrameCounts.reduce((a, b) => a + b, 0);
  if (totalMelFrames <= 0) {
    return {
      beatLogits: new Float32Array(0),
      downbeatLogits: new Float32Array(0),
      validFrames: 0,
    };
  }

  const fullMel = concatSegments(melSegments, totalMelFrames * BEAT_THIS_N_MELS);
  const beatOut = new Float32Array(totalMelFrames);
  const downbeatOut = new Float32Array(totalMelFrames);

  const usableChunk = BEAT_THIS_CHUNK_FRAMES - 2 * BEAT_THIS_BORDER_FRAMES; // 1488 frames (~29.76s)
  const totalChunks = Math.max(1, Math.ceil(totalMelFrames / usableChunk));
  const inputName = beatThisSession.inputNames[0];
  const chunkBuffer = new Float32Array(BEAT_THIS_CHUNK_FRAMES * BEAT_THIS_N_MELS);

  for (let c = 0; c < totalChunks; c += 1) {
    const startF = c * usableChunk;
    const endF = Math.min(totalMelFrames, startF + usableChunk);
    const keepF = endF - startF;

    chunkBuffer.fill(0);

    // Copy with border context frames where available inside [0, totalMelFrames)
    const srcStart = Math.max(0, startF - BEAT_THIS_BORDER_FRAMES);
    const srcEnd = Math.min(totalMelFrames, endF + BEAT_THIS_BORDER_FRAMES);
    const dstStart = BEAT_THIS_BORDER_FRAMES - (startF - srcStart);

    const copyFrames = srcEnd - srcStart;
    if (copyFrames > 0) {
      chunkBuffer.set(
        fullMel.subarray(srcStart * BEAT_THIS_N_MELS, srcEnd * BEAT_THIS_N_MELS),
        dstStart * BEAT_THIS_N_MELS,
      );
    }

    const inputTensor = new cachedOrt.Tensor('float32', chunkBuffer, [
      1,
      BEAT_THIS_CHUNK_FRAMES,
      BEAT_THIS_N_MELS,
    ]);
    const outputs = await beatThisSession.run({ [inputName]: inputTensor });
    inputTensor.dispose?.();

    const beatData = (outputs.beat ?? outputs[beatThisSession.outputNames[0]]).data;
    const downbeatData = (outputs.downbeat ?? outputs[beatThisSession.outputNames[1]]).data;

    beatOut.set(
      beatData.subarray(BEAT_THIS_BORDER_FRAMES, BEAT_THIS_BORDER_FRAMES + keepF),
      startF,
    );
    downbeatOut.set(
      downbeatData.subarray(BEAT_THIS_BORDER_FRAMES, BEAT_THIS_BORDER_FRAMES + keepF),
      startF,
    );

    for (const t of Object.values(outputs)) {
      t.dispose?.();
    }

    const btPercent = 80 + Math.round(((c + 1) / totalChunks) * 16);
    ctx.postMessage({
      type: 'progress',
      runId: activeRunId,
      percent: Math.min(96, btPercent),
    } satisfies WorkerResponseMessage);
  }

  return { beatLogits: beatOut, downbeatLogits: downbeatOut, validFrames: totalMelFrames };
}

async function finalizeRun(): Promise<RawTranscriptionResult> {
  // Trim Basic Pitch trailing zero-padded frames to exact calibrated selection duration
  const calibratedDurationSec =
    activeCalibrationRate > 0 ? activeDurationSec / activeCalibrationRate : activeDurationSec;
  const exactBpFrames = Math.min(
    bpTotalFrames,
    Math.ceil(calibratedDurationSec * BASIC_PITCH_ANNOTATIONS_FPS),
  );

  const notesFlat = concatSegments(bpNoteSegments, bpTotalFrames * BASIC_PITCH_NUM_NOTES);
  const onsetsFlat = concatSegments(bpOnsetSegments, bpTotalFrames * BASIC_PITCH_NUM_NOTES);
  const contoursFlat = concatSegments(bpContourSegments, bpTotalFrames * BASIC_PITCH_NUM_CONTOURS);

  // Release intermediate segment arrays promptly
  bpNoteSegments = [];
  bpOnsetSegments = [];
  bpContourSegments = [];

  const { beatLogits, downbeatLogits, validFrames } = await runBeatThisInference();
  melSegments = [];
  melFrameCounts = [];

  const exactBtFrames = Math.min(validFrames, Math.ceil(activeDurationSec * BEAT_THIS_FPS));
  const beats = decodeBeatThisLogits(beatLogits, downbeatLogits, exactBtFrames, BEAT_THIS_FPS);

  const decodedNotes = decodeBasicPitchPosteriorgrams(
    notesFlat,
    onsetsFlat,
    contoursFlat,
    exactBpFrames,
    {
      maxDurationSec: calibratedDurationSec,
      minConfidence: 0.15,
      includePitchBends: true,
    },
  );
  const notes =
    Math.abs(activeCalibrationRate - 1) >= 1e-7
      ? scaleNoteTimestampsByRate(decodedNotes, activeCalibrationRate, activeDurationSec)
      : decodedNotes;

  ctx.postMessage({
    type: 'progress',
    runId: activeRunId,
    percent: 100,
  } satisfies WorkerResponseMessage);

  return {
    engineId: 'basic-pitch+beat-this-small0',
    backendUsed: activeBackendUsed,
    durationSec: activeDurationSec,
    notes,
    beats,
    elapsedMs: Math.max(1, Math.round(performance.now() - activeStartedAt)),
    ...(activeTuningOffsetCents !== 0 ? { tuningOffsetCents: activeTuningOffsetCents } : {}),
  };
}

// Keep serialization sequential so incoming chunks never race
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
        resetRunBuffers();
        activeTuningOffsetCents = clampTuningOffsetCents(msg.tuningOffsetCents ?? 0);
        activeCalibrationRate = getPitchCalibrationRate(activeTuningOffsetCents);
        bpResampler =
          Math.abs(activeCalibrationRate - 1) >= 1e-7
            ? createStreamingPcmResampler(activeCalibrationRate)
            : null;

        ctx.postMessage({
          type: 'progress',
          runId: msg.runId,
          percent: 3,
        } satisfies WorkerResponseMessage);

        activeBackendUsed = await ensureSessionsReady(msg.backendTier);

        // Pre-seed initial half-overlap silence matching Spotify Basic Pitch window framing
        bpPending = new Float32Array(BASIC_PITCH_OVERLAP_SAMPLES >> 1);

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
        await processPcmChunk(msg.samples, msg.isFinal);
        ctx.postMessage({
          type: 'chunk-ack',
          runId: msg.runId,
          chunkIndex: msg.chunkIndex,
        } satisfies WorkerResponseMessage);

        if (msg.isFinal) {
          const result = await finalizeRun();
          resetRunBuffers();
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
