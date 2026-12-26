import type { InferenceBackendTier, StemModelAssetId } from '../modelCache';
import {
  clampTuningOffsetCents,
  estimateTuningOffsetCents,
} from '../tuningCalibration';
import {
  getStemForInstrument,
  isBassInstrument,
  type TranscribeInstrument,
} from '../tunings';
import { BEAT_THIS_SAMPLE_RATE } from './dsp';
import { resample22050To16000 } from './okarinaDsp';
import {
  downmixStereo44100ToMono22050,
  downmixStereoToMono44100,
  encodeStereoPcmToWavBytes,
} from './stemDsp';
import type { StemTargetName, StereoStemTrack } from './stemSeparator';
import type { RawChordSpan, RawTranscriptionResult } from './types';

export interface MutableStereoInput {
  left: Float32Array | null;
  right: Float32Array | null;
}

export interface FullMixStemOutput {
  left: Float32Array;
  right: Float32Array;
  /** Optional multi-stem outputs from a single 6-stem pass (`guitar` and/or `bass`). */
  stems?: Partial<Record<StemTargetName, StereoStemTrack>>;
  stemModelId?: StemModelAssetId;
  backendUsed: InferenceBackendTier;
  fallbackUsed?: boolean;
  rescuedWithOther?: boolean;
}

export interface FullMixStage2Input {
  isolatedMono22050: Float32Array;
  /** Optional full-bandwidth 44.1 kHz mono buffer for single-stem Drums or Vocals runs. */
  isolatedMono44100?: Float32Array;
  /** Optional per-stem mono 22.05 kHz buffers for single-pass multi-stem runs. */
  isolatedStemsMono22050?: Partial<Record<StemTargetName, Float32Array>>;
  /** Optional per-stem full-bandwidth 44.1 kHz mono buffers for Drums & Vocals stems. */
  isolatedStemsMono44100?: Partial<Record<StemTargetName, Float32Array>>;
  originalMixMono22050: Float32Array;
  /** Optional 16 kHz mono original mixdown for MuScriptor full-mix hybrid fusion. */
  originalMixMono16000?: Float32Array;
  tuningOffsetCents: number;
  tuningOffsetCentsByStem?: Partial<Record<StemTargetName, number>>;
  stemMeta: {
    stemModelId: StemModelAssetId;
    stemBackendUsed: InferenceBackendTier;
    stemElapsedMs: number;
    stemFallbackUsed?: boolean;
    stemRescuedWithOther?: boolean;
  };
}

export interface FullMixPipelineDeps {
  stereoInput: MutableStereoInput;
  stemModelId: StemModelAssetId;
  instrument?: TranscribeInstrument;
  /** Optional multi-instrument targets so A440 calibration receives the exact stem instrument (e.g. `bass-5` 30 Hz floor). */
  targets?: readonly TranscribeInstrument[];
  /** When true, also computes a compact 16 kHz mono mixdown for MuScriptor full-mix fusion. */
  includeOriginalMix16k?: boolean;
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
  isolatedStemWavBuffers?: Partial<Record<StemTargetName, ArrayBuffer>>;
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
  const originalMixMono16000 = deps.includeOriginalMix16k
    ? resample22050To16000(originalMixMono22050)
    : undefined;
  mixLeft = null;
  mixRight = null;
  deps.stereoInput.left = null;
  deps.stereoInput.right = null;
  deps.onOriginalStereoReleased?.();

  // Encode compact 16-bit stereo WAV(s) for Stage 3 Isolated stem audition, then downmix the
  // isolated stem(s) to 22,050 Hz mono (and full-bandwidth 44.1 kHz mono for drums/vocals)
  // and drop the separated stereo Float32Arrays.
  const resolvePrimaryStem = (): StemTargetName => {
    const raw = deps.instrument ? getStemForInstrument(deps.instrument) : 'guitar';
    if (
      raw === 'bass' ||
      raw === 'piano' ||
      raw === 'drums' ||
      raw === 'vocals' ||
      raw === 'guitar'
    ) {
      return raw;
    }
    return isBassInstrument(deps.instrument) ? 'bass' : 'guitar';
  };
  const primaryStemName: StemTargetName = resolvePrimaryStem();
  const resolveInstrumentForStem = (stemKey: StemTargetName): TranscribeInstrument => {
    const matched = deps.targets?.find((inst) => getStemForInstrument(inst) === stemKey);
    if (matched) return matched;
    if (deps.instrument && getStemForInstrument(deps.instrument) === stemKey) {
      return deps.instrument;
    }
    if (stemKey === 'bass') return 'bass-4';
    if (stemKey === 'piano') return 'piano';
    if (stemKey === 'drums') return 'drums';
    if (stemKey === 'vocals') return 'vocals';
    return 'guitar-6';
  };
  const needsFullBandwidth44k = (stemKey: StemTargetName): boolean =>
    stemKey === 'piano' || stemKey === 'drums' || stemKey === 'vocals';
  const needsA440Calibration = (stemKey: StemTargetName): boolean =>
    stemKey === 'guitar' || stemKey === 'bass';

  const isolatedStemWav = encodeStereoPcmToWavBytes(sepResult.left, sepResult.right, 44100);
  const isolatedMono22050 = downmixStereo44100ToMono22050(sepResult.left, sepResult.right);
  const isolatedMono44100 = needsFullBandwidth44k(primaryStemName)
    ? downmixStereoToMono44100(sepResult.left, sepResult.right)
    : undefined;

  let isolatedStemWavBuffers: Partial<Record<StemTargetName, ArrayBuffer>> | undefined;
  let isolatedStemsMono22050: Partial<Record<StemTargetName, Float32Array>> | undefined;
  let isolatedStemsMono44100: Partial<Record<StemTargetName, Float32Array>> | undefined;
  let tuningOffsetCentsByStem: Partial<Record<StemTargetName, number>> | undefined;

  if (sepResult.stems && Object.keys(sepResult.stems).length > 1) {
    isolatedStemWavBuffers = {};
    isolatedStemsMono22050 = {};
    isolatedStemsMono44100 = {};
    tuningOffsetCentsByStem = {};
    for (const [stemKey, stereo] of Object.entries(sepResult.stems) as Array<
      [StemTargetName, StereoStemTrack | undefined]
    >) {
      if (!stereo) continue;
      isolatedStemWavBuffers[stemKey] =
        stemKey === primaryStemName
          ? isolatedStemWav
          : encodeStereoPcmToWavBytes(stereo.left, stereo.right, 44100);
      const mono22 =
        stemKey === primaryStemName
          ? isolatedMono22050
          : downmixStereo44100ToMono22050(stereo.left, stereo.right);
      isolatedStemsMono22050[stemKey] = mono22;
      if (needsFullBandwidth44k(stemKey)) {
        isolatedStemsMono44100[stemKey] =
          stemKey === primaryStemName && isolatedMono44100
            ? isolatedMono44100
            : downmixStereoToMono44100(stereo.left, stereo.right);
      }
      tuningOffsetCentsByStem[stemKey] = needsA440Calibration(stemKey)
        ? clampTuningOffsetCents(
            estimateTuningOffsetCents(mono22, BEAT_THIS_SAMPLE_RATE, {
              instrument: resolveInstrumentForStem(stemKey),
            }),
          )
        : 0;
    }
  }

  const effectiveStemModelId = sepResult.stemModelId ?? deps.stemModelId;
  const stemBackendUsed = sepResult.backendUsed;
  const stemFallbackUsed = sepResult.fallbackUsed;
  const stemRescuedWithOther = sepResult.rescuedWithOther;
  sepResult = null;

  // A440 calibration runs strictly on isolated fretted stems (skipped for drums & vocals)
  const tuningOffsetCents =
    tuningOffsetCentsByStem?.[primaryStemName] ??
    (needsA440Calibration(primaryStemName)
      ? clampTuningOffsetCents(
          estimateTuningOffsetCents(isolatedMono22050, BEAT_THIS_SAMPLE_RATE, {
            instrument: deps.instrument,
          }),
        )
      : 0);

  await deps.onStage2Start?.(tuningOffsetCents);

  const result = await deps.finalizeStage2({
    isolatedMono22050,
    ...(isolatedMono44100 ? { isolatedMono44100 } : {}),
    ...(isolatedStemsMono22050 ? { isolatedStemsMono22050 } : {}),
    ...(isolatedStemsMono44100 && Object.keys(isolatedStemsMono44100).length > 0
      ? { isolatedStemsMono44100 }
      : {}),
    originalMixMono22050,
    ...(originalMixMono16000 ? { originalMixMono16000 } : {}),
    tuningOffsetCents,
    ...(tuningOffsetCentsByStem ? { tuningOffsetCentsByStem } : {}),
    stemMeta: {
      stemModelId: effectiveStemModelId,
      stemBackendUsed,
      stemElapsedMs,
      ...(stemFallbackUsed ? { stemFallbackUsed: true } : {}),
      ...(stemRescuedWithOther ? { stemRescuedWithOther: true } : {}),
    },
  });

  return {
    result,
    isolatedStemWav,
    ...(isolatedStemWavBuffers ? { isolatedStemWavBuffers } : {}),
  };
}
