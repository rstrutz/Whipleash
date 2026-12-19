import type { InferenceBackendTier, StemModelAssetId } from '../modelCache';
import {
  clampTuningOffsetCents,
  estimateTuningOffsetCents,
} from '../tuningCalibration';
import { BEAT_THIS_SAMPLE_RATE } from './dsp';
import {
  downmixStereo44100ToMono22050,
  encodeStereoPcmToWavBytes,
} from './stemDsp';
import type { RawChordSpan, RawTranscriptionResult } from './types';

export interface MutableStereoInput {
  left: Float32Array | null;
  right: Float32Array | null;
}

export interface FullMixStemOutput {
  left: Float32Array;
  right: Float32Array;
  backendUsed: InferenceBackendTier;
}

export interface FullMixStage2Input {
  isolatedMono22050: Float32Array;
  originalMixMono22050: Float32Array;
  tuningOffsetCents: number;
  stemMeta: {
    stemModelId: StemModelAssetId;
    stemBackendUsed: InferenceBackendTier;
    stemElapsedMs: number;
  };
}

export interface FullMixPipelineDeps {
  stereoInput: MutableStereoInput;
  stemModelId: StemModelAssetId;
  separateStem: (
    mixLeft: Float32Array,
    mixRight: Float32Array,
    onProgress: (fraction: number) => void,
  ) => Promise<FullMixStemOutput>;
  disposeStem: () => Promise<void>;
  onOriginalStereoReleased?: () => void;
  onStemProgress?: (fraction: number) => void;
  onStage2Start?: (tuningOffsetCents: number) => Promise<void>;
  finalizeStage2: (input: FullMixStage2Input) => Promise<RawTranscriptionResult>;
  nowMs?: () => number;
}

/**
 * Executes chord inference gracefully: runtime/session failures degrade to `[]`
 * rather than failing note transcription, while genuine JS wiring errors
 * (`TypeError` / `ReferenceError`) still propagate so tests never mask bugs.
 */
export async function runSafeChordDetection(
  detect: () => Promise<RawChordSpan[]>,
): Promise<RawChordSpan[]> {
  try {
    return await detect();
  } catch (err) {
    if (err instanceof TypeError || err instanceof ReferenceError) {
      throw err;
    }
    return [];
  }
}

/**
 * Two-stage Full-mix orchestration with strict peak-memory hygiene:
 * 1. Runs stereo 44.1 kHz stem separation and disposes the stem session in `finally`.
 * 2. Downmixes the original stereo slice to 22,050 Hz mono (retaining drums/transients
 *    for Beat This! beat/downbeat tracking) and immediately releases the original 44.1 kHz
 *    stereo input buffers before instantiating Stage 2 sessions.
 * 3. Encodes the isolated stereo WAV and downmixes the isolated stem to 22,050 Hz mono
 *    for A440 pitch calibration and note detection, then releases separated stereo buffers.
 * 4. Instantiates Stage 2 sessions and runs note detection on `isolatedMono22050` while
 *    beat tracking runs on `originalMixMono22050`.
 */
export async function runFullMixTwoStagePipeline(
  deps: FullMixPipelineDeps,
): Promise<{
  result: RawTranscriptionResult;
  isolatedStemWav: ArrayBuffer;
}> {
  const nowMs = deps.nowMs ?? (() => performance.now());
  let mixLeft: Float32Array | null = deps.stereoInput.left;
  let mixRight: Float32Array | null = deps.stereoInput.right;
  if (!mixLeft || !mixRight) {
    throw new Error('Full-mix stereo input buffers are not available');
  }

  const sepT0 = nowMs();
  let sepResult: FullMixStemOutput | null = null;
  try {
    sepResult = await deps.separateStem(mixLeft, mixRight, (frac) => {
      deps.onStemProgress?.(frac);
    });
  } finally {
    // Strictly release stem InferenceSession & drop model bytes before Stage 2
    await deps.disposeStem();
  }
  const stemElapsedMs = Math.max(1, Math.round(nowMs() - sepT0));

  // Retain drums/transients from the original mix for Beat This! beat tracking, then release
  // the original 44.1 kHz stereo input buffers strictly before instantiating Stage 2 sessions.
  const originalMixMono22050 = downmixStereo44100ToMono22050(mixLeft, mixRight);
  mixLeft = null;
  mixRight = null;
  deps.stereoInput.left = null;
  deps.stereoInput.right = null;
  deps.onOriginalStereoReleased?.();

  // Encode compact 16-bit stereo WAV for Stage 3 Isolated stem audition, then downmix the
  // isolated stem to 22,050 Hz mono and drop the separated stereo Float32Arrays.
  const isolatedStemWav = encodeStereoPcmToWavBytes(sepResult.left, sepResult.right, 44100);
  const isolatedMono22050 = downmixStereo44100ToMono22050(sepResult.left, sepResult.right);
  const stemBackendUsed = sepResult.backendUsed;
  sepResult = null;

  // A440 calibration runs strictly on the isolated target instrument stem
  const tuningOffsetCents = clampTuningOffsetCents(
    estimateTuningOffsetCents(isolatedMono22050, BEAT_THIS_SAMPLE_RATE),
  );

  await deps.onStage2Start?.(tuningOffsetCents);

  const result = await deps.finalizeStage2({
    isolatedMono22050,
    originalMixMono22050,
    tuningOffsetCents,
    stemMeta: {
      stemModelId: deps.stemModelId,
      stemBackendUsed,
      stemElapsedMs,
    },
  });

  return { result, isolatedStemWav };
}
