import {
  calibrateOnsetConfidence,
  type DrumDynamics,
  type DrumPieceId,
  type RawNoteCandidate,
} from './types';
import type { LarsNetSubStemsMono44k } from './larsNetDsp';
import { radix2FftInPlace } from './stemDsp';

// ---------------------------------------------------------------------------
// ADTOF Frame_RNN (`thebluescreen/adtof-drums-onnx`) exact calibrated constants
// ---------------------------------------------------------------------------

export const ADTOF_SAMPLE_RATE = 44_100;
export const ADTOF_HOP_SAMPLES = 441; // 100 fps
export const ADTOF_FPS = ADTOF_SAMPLE_RATE / ADTOF_HOP_SAMPLES; // 100
export const ADTOF_NUM_CLASSES = 5;
export const ADTOF_CHUNK_SEC = 30.0;
export const ADTOF_OVERLAP_SEC = 2.0;

/**
 * Exact ADTOF output class channel order:
 * `0 = Kick (BD)`, `1 = Snare (SN)`, `2 = Toms (T1)`, `3 = Hi-Hat (HH)`, `4 = Cymbals / Ride (CC)`.
 */
export const ADTOF_CLASS_ORDER = ['kick', 'snare', 'tom', 'hihat', 'cymbal'] as const;
export type AdtofClassName = (typeof ADTOF_CLASS_ORDER)[number];

/** Exact authors' calibrated per-class thresholds (madmom `NotePeakPickingProcessor`). */
export const ADTOF_CLASS_THRESHOLDS: readonly [number, number, number, number, number] = [
  0.22, // Bass drum (Kick)
  0.24, // Snare
  0.32, // Toms
  0.22, // Hi-Hat
  0.30, // Cymbals / Ride
] as const;

/** Exact madmom `NotePeakPickingProcessor` windows at 100 fps (`0.01 s`/frame). */
export const ADTOF_PRE_MAX_FRAMES = 2; // 0.02 s
export const ADTOF_POST_MAX_FRAMES = 1; // 0.01 s
export const ADTOF_PRE_AVG_FRAMES = 10; // 0.10 s
export const ADTOF_POST_AVG_FRAMES = 1; // 0.01 s
export const ADTOF_COMBINE_FRAMES = 2; // 0.02 s

/** Same-piece double-trigger suppression (~35 ms) while preserving snare flams/rolls. */
export const ADTOF_DOUBLE_TRIGGER_SEC = 0.035;
export const ADTOF_SNARE_JITTER_SEC = 0.018;
export const ADTOF_SNARE_FLAM_MIN_SEC = 0.02;
export const ADTOF_SNARE_FLAM_MAX_SEC = 0.048;

/** Canonical GM Percussion MIDI pitches emitted per drum piece. */
export const DRUM_PIECE_MIDI: Readonly<Record<DrumPieceId, number>> = Object.freeze({
  kick: 36,
  snare: 38,
  'hihat-closed': 42,
  'hihat-open': 46,
  tom: 48,
  'tom-high': 48,
  'tom-mid': 47,
  'tom-floor': 41,
  cymbal: 49,
  crash: 49,
  ride: 51,
});

/** Pure-TS Hi-Hat Closed vs. Open decay-ratio classifier constants (5 kHz Butterworth HPF). */
export const HIHAT_HPF_CUTOFF_HZ = 5000;
export const HIHAT_OPEN_DECAY_RATIO_THRESHOLD = 0.32;
export const HIHAT_MIN_ATTACK_RMS = 1e-4;

export interface AdtofChunkPlan {
  readonly index: number;
  readonly startSample: number;
  readonly endSample: number;
  readonly globalStartFrame: number;
  readonly localKeepStartFrame: number;
  readonly localKeepEndFrame: number;
}

export interface AdtofRawHit {
  readonly timeSec: number;
  readonly classIndex: number;
  readonly className: AdtofClassName;
  readonly rawActivation: number;
  readonly confidence: number;
}

/**
 * Plans overlapping 30-second 44.1 kHz chunks for `ADTOF` so WASM memory stays flat
 * on long clips while preserving bidirectional RNN context across chunk boundaries.
 */
export function planAdtofChunks(
  totalSamples: number,
  chunkSec = ADTOF_CHUNK_SEC,
  overlapSec = ADTOF_OVERLAP_SEC,
  sampleRate = ADTOF_SAMPLE_RATE,
): AdtofChunkPlan[] {
  const safeTotal = Math.max(0, Math.trunc(totalSamples));
  if (safeTotal === 0) return [];

  const hopSamples = Math.max(1, Math.round(sampleRate / ADTOF_FPS));
  const totalFrames = Math.ceil(safeTotal / hopSamples);
  const chunkFrames = Math.max(ADTOF_FPS, Math.round(chunkSec * ADTOF_FPS));
  const overlapFrames = Math.max(0, Math.min(Math.floor(chunkFrames / 3), Math.round(overlapSec * ADTOF_FPS)));

  if (totalFrames <= chunkFrames || overlapFrames === 0) {
    return [
      {
        index: 0,
        startSample: 0,
        endSample: safeTotal,
        globalStartFrame: 0,
        localKeepStartFrame: 0,
        localKeepEndFrame: totalFrames,
      },
    ];
  }

  const strideFrames = chunkFrames - overlapFrames;
  const halfOverlap = Math.floor(overlapFrames / 2);
  const plans: AdtofChunkPlan[] = [];
  let startFrame = 0;

  while (startFrame < totalFrames) {
    const endFrame = Math.min(totalFrames, startFrame + chunkFrames);
    const localLen = endFrame - startFrame;
    const isFirst = plans.length === 0;
    const isLast = endFrame >= totalFrames;

    const startSample = startFrame * hopSamples;
    const endSample = Math.min(safeTotal, endFrame * hopSamples);

    plans.push({
      index: plans.length,
      startSample,
      endSample,
      globalStartFrame: startFrame,
      localKeepStartFrame: isFirst ? 0 : halfOverlap,
      localKeepEndFrame: isLast ? localLen : Math.max(halfOverlap + 1, localLen - halfOverlap),
    });

    if (isLast) break;
    startFrame += strideFrames;
  }

  return plans;
}

/**
 * Stitches `[1, localFrames, 5]` activation slices across chunks into one contiguous
 * `[totalFrames, 5]` Float32Array.
 */
export function stitchAdtofActivations(
  chunkResults: ReadonlyArray<{ plan: AdtofChunkPlan; activations: Float32Array; frames: number }>,
  totalFrames: number,
): Float32Array {
  const out = new Float32Array(totalFrames * ADTOF_NUM_CLASSES);
  for (const { plan, activations, frames } of chunkResults) {
    const keepStart = Math.max(0, plan.localKeepStartFrame);
    const keepEnd = Math.min(frames, plan.localKeepEndFrame);
    for (let lf = keepStart; lf < keepEnd; lf += 1) {
      const gf = plan.globalStartFrame + lf;
      if (gf < 0 || gf >= totalFrames) continue;
      const srcOff = lf * ADTOF_NUM_CLASSES;
      const dstOff = gf * ADTOF_NUM_CLASSES;
      for (let c = 0; c < ADTOF_NUM_CLASSES; c += 1) {
        out[dstOff + c] = activations[srcOff + c];
      }
    }
  }
  return out;
}

/**
 * Exact ADTOF / madmom `NotePeakPickingProcessor` peak picking per drum class:
 * - Local max over `[t - preMax .. t + postMax]` (`2` / `1` frames = 20 ms / 10 ms)
 * - Above local moving average `[t - preAvg .. t + postAvg]` (`10` / `1` frames) + permissive floor
 * - Calibrated confidence via `calibrateOnsetConfidence(rawPeak, baseline)` so Whipleash's
 *   `50%` Stage 3 `Hit sensitivity` slider aligns strictly to `[0.22, 0.24, 0.32, 0.22, 0.30]`
 * - ~35 ms same-piece double-trigger suppression while preserving authentic snare flams/rolls.
 */
export function pickAdtofPeaks(
  activations: Float32Array,
  numFrames: number,
  options?: {
    fps?: number;
    maxDurationSec?: number;
    floorMultiplier?: number;
  },
): AdtofRawHit[] {
  if (numFrames <= 0 || activations.length < numFrames * ADTOF_NUM_CLASSES) return [];

  const fps = options?.fps ?? ADTOF_FPS;
  const floorMult = options?.floorMultiplier ?? 0.45;
  const maxDur = options?.maxDurationSec ?? numFrames / fps;
  const allHits: AdtofRawHit[] = [];

  for (let c = 0; c < ADTOF_NUM_CLASSES; c += 1) {
    const baseline = ADTOF_CLASS_THRESHOLDS[c];
    const floorTh = Math.max(0.05, baseline * floorMult);
    const className = ADTOF_CLASS_ORDER[c];

    const rawPeaks: Array<{ frame: number; val: number }> = [];
    for (let t = 0; t < numFrames; t += 1) {
      const val = activations[t * ADTOF_NUM_CLASSES + c];
      if (!Number.isFinite(val) || val < floorTh) continue;

      // 1. Local maximum check over [t - preMax, t + postMax]
      const maxStart = Math.max(0, t - ADTOF_PRE_MAX_FRAMES);
      const maxEnd = Math.min(numFrames - 1, t + ADTOF_POST_MAX_FRAMES);
      let isLocalMax = true;
      for (let k = maxStart; k <= maxEnd; k += 1) {
        if (k === t) continue;
        const neighbor = activations[k * ADTOF_NUM_CLASSES + c];
        if (neighbor > val || (k < t && neighbor === val)) {
          isLocalMax = false;
          break;
        }
      }
      if (!isLocalMax) continue;

      // 2. Local moving average check over [t - preAvg, t + postAvg]
      const avgStart = Math.max(0, t - ADTOF_PRE_AVG_FRAMES);
      const avgEnd = Math.min(numFrames - 1, t + ADTOF_POST_AVG_FRAMES);
      let sum = 0;
      for (let k = avgStart; k <= avgEnd; k += 1) {
        sum += activations[k * ADTOF_NUM_CLASSES + c];
      }
      const avg = sum / (avgEnd - avgStart + 1);
      if (val < avg + floorTh * 0.5) continue;

      // 3. Madmom combine window (2 frames = 20 ms)
      const prev = rawPeaks[rawPeaks.length - 1];
      if (prev && t - prev.frame <= ADTOF_COMBINE_FRAMES) {
        if (val > prev.val) {
          prev.frame = t;
          prev.val = val;
        }
      } else {
        rawPeaks.push({ frame: t, val });
      }
    }

    // 4. Same-piece ~35 ms double-trigger suppression (preserving authentic snare flams/rolls)
    const filtered: Array<{ timeSec: number; val: number }> = [];
    for (const pk of rawPeaks) {
      const timeSec = pk.frame / fps;
      if (timeSec > maxDur) continue;

      const prev = filtered[filtered.length - 1];
      if (!prev) {
        filtered.push({ timeSec, val: pk.val });
        continue;
      }

      const dt = timeSec - prev.timeSec;
      if (className === 'snare') {
        if (dt <= ADTOF_SNARE_JITTER_SEC + 1e-6) {
          // Tiny <= 18 ms RNN frame jitter -> keep stronger peak
          if (pk.val > prev.val) {
            prev.timeSec = timeSec;
            prev.val = pk.val;
          }
          continue;
        }
        if (dt <= ADTOF_DOUBLE_TRIGGER_SEC + 1e-6) {
          // Preserve genuine snare flam (grace hit followed by a stronger or clearly articulated main stroke >= 20 ms later)
          const isGenuineFlam =
            dt >= ADTOF_SNARE_FLAM_MIN_SEC - 1e-6 &&
            (pk.val >= prev.val * 0.9 || (pk.val >= baseline && prev.val >= baseline * 0.7));
          if (!isGenuineFlam) {
            if (pk.val > prev.val) {
              prev.timeSec = timeSec;
              prev.val = pk.val;
            }
            continue;
          }
        }
        filtered.push({ timeSec, val: pk.val });
      } else {
        if (dt <= ADTOF_DOUBLE_TRIGGER_SEC + 1e-6) {
          if (pk.val > prev.val) {
            prev.timeSec = timeSec;
            prev.val = pk.val;
          }
          continue;
        }
        filtered.push({ timeSec, val: pk.val });
      }
    }

    for (const h of filtered) {
      allHits.push({
        timeSec: h.timeSec,
        classIndex: c,
        className,
        rawActivation: h.val,
        confidence: calibrateOnsetConfidence(h.val, baseline),
      });
    }
  }

  allHits.sort((a, b) => a.timeSec - b.timeSec || a.classIndex - b.classIndex);
  return allHits;
}

/**
 * Computes RBJ 2nd-order Butterworth high-pass biquad coefficients at `cutoffHz`.
 */
function makeHighPassBiquad(cutoffHz: number, sampleRate: number) {
  const w0 = (2 * Math.PI * cutoffHz) / sampleRate;
  const cosW0 = Math.cos(w0);
  const sinW0 = Math.sin(w0);
  const alpha = sinW0 / (2 * Math.SQRT1_2);
  const a0 = 1 + alpha;
  return {
    b0: ((1 + cosW0) * 0.5) / a0,
    b1: -(1 + cosW0) / a0,
    b2: ((1 + cosW0) * 0.5) / a0,
    a1: (-2 * cosW0) / a0,
    a2: (1 - alpha) / a0,
  };
}

/**
 * Pure-TS decay-ratio classifier distinguishing Closed (`'hihat-closed'` / `x`) vs.
 * Open (`'hihat-open'` / `o`) hi-hat hits on a 44.1 kHz mono drum signal (0 MB extra).
 *
 * Isolates > 5 kHz metallic hi-hat energy via a 2-pole Butterworth HPF, then compares
 * sustain tail RMS (`[70..190 ms]`, clipped cleanly before the next hi-hat hit) against
 * transient attack RMS (`[0..35 ms]`).
 */
export function classifyHiHatOpenClosed(
  pcm44100: Float32Array,
  hiHatTimesSec: readonly number[],
  options?: {
    sampleRate?: number;
    openDecayRatioThreshold?: number;
  },
): Array<'hihat-closed' | 'hihat-open'> {
  if (hiHatTimesSec.length === 0) return [];
  const sr = options?.sampleRate ?? ADTOF_SAMPLE_RATE;
  const ratioThreshold = options?.openDecayRatioThreshold ?? HIHAT_OPEN_DECAY_RATIO_THRESHOLD;

  if (pcm44100.length === 0) {
    return hiHatTimesSec.map(() => 'hihat-closed');
  }

  const { b0, b1, b2, a1, a2 } = makeHighPassBiquad(HIHAT_HPF_CUTOFF_HZ, sr);
  const preRollSamples = Math.round(0.005 * sr);
  const attackEndSamples = Math.round(0.035 * sr);
  const tailStartSamples = Math.round(0.07 * sr);
  const tailEndSamples = Math.round(0.19 * sr);
  const minTailSpanSamples = Math.round(0.04 * sr);
  const nextHitGuardSamples = Math.round(0.012 * sr);

  const labels: Array<'hihat-closed' | 'hihat-open'> = [];

  for (let i = 0; i < hiHatTimesSec.length; i += 1) {
    const hitSample = Math.round(hiHatTimesSec[i] * sr);
    if (hitSample < 0 || hitSample >= pcm44100.length) {
      labels.push('hihat-closed');
      continue;
    }

    const nextHitSample =
      i + 1 < hiHatTimesSec.length
        ? Math.round(hiHatTimesSec[i + 1] * sr) - nextHitGuardSamples
        : pcm44100.length;
    const effectiveEndSample = Math.min(
      pcm44100.length,
      hitSample + tailEndSamples,
      Math.max(hitSample + attackEndSamples, nextHitSample),
    );
    const availableTail = effectiveEndSample - (hitSample + tailStartSamples);
    if (availableTail < minTailSpanSamples) {
      // Another hi-hat strikes too soon (e.g. rapid 16th closed pattern) -> closed
      labels.push('hihat-closed');
      continue;
    }

    const winStart = Math.max(0, hitSample - preRollSamples);
    let x1 = 0;
    let x2 = 0;
    let y1 = 0;
    let y2 = 0;

    let attackSq = 0;
    let attackCount = 0;
    let tailSq = 0;
    let tailCount = 0;

    for (let s = winStart; s < effectiveEndSample; s += 1) {
      const x0 = pcm44100[s];
      const y0 = b0 * x0 + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
      x2 = x1;
      x1 = x0;
      y2 = y1;
      y1 = y0;

      const rel = s - hitSample;
      if (rel >= 0 && rel < attackEndSamples) {
        attackSq += y0 * y0;
        attackCount += 1;
      } else if (rel >= tailStartSamples && rel < tailEndSamples) {
        tailSq += y0 * y0;
        tailCount += 1;
      }
    }

    const attackRms = attackCount > 0 ? Math.sqrt(attackSq / attackCount) : 0;
    const tailRms = tailCount > 0 ? Math.sqrt(tailSq / tailCount) : 0;
    const isOpen =
      attackRms >= HIHAT_MIN_ATTACK_RMS && tailRms / attackRms >= ratioThreshold;

    labels.push(isOpen ? 'hihat-open' : 'hihat-closed');
  }

  return labels;
}

/**
 * Decodes ADTOF 5-class activations + 44.1 kHz drum PCM into canonical `RawNoteCandidate[]`
 * with calibrated confidences, ~35 ms double-trigger suppression (flam-safe), and
 * closed (`hihat-closed`, MIDI 42) vs. open (`hihat-open`, MIDI 46) hi-hat classification.
 */
export function decodeAdtofDrumHits(
  activations: Float32Array,
  numFrames: number,
  pcm44100: Float32Array,
  durationSec: number,
): RawNoteCandidate[] {
  const picked = pickAdtofPeaks(activations, numFrames, {
    maxDurationSec: durationSec,
  });
  if (picked.length === 0) return [];

  const hiHatIndices: number[] = [];
  const hiHatTimes: number[] = [];
  for (let i = 0; i < picked.length; i += 1) {
    if (picked[i].className === 'hihat') {
      hiHatIndices.push(i);
      hiHatTimes.push(picked[i].timeSec);
    }
  }

  const hiHatKinds = classifyHiHatOpenClosed(pcm44100, hiHatTimes);
  const hiHatKindByHitIdx = new Map<number, 'hihat-closed' | 'hihat-open'>();
  for (let i = 0; i < hiHatIndices.length; i += 1) {
    hiHatKindByHitIdx.set(hiHatIndices[i], hiHatKinds[i]);
  }

  const out: RawNoteCandidate[] = [];
  for (let i = 0; i < picked.length; i += 1) {
    const h = picked[i];
    const piece: DrumPieceId =
      h.className === 'hihat'
        ? (hiHatKindByHitIdx.get(i) ?? 'hihat-closed')
        : h.className;
    const startSec = Math.max(0, Math.min(durationSec, h.timeSec));
    const endSec = Math.min(Math.max(durationSec, startSec + 0.05), startSec + 0.05);
    out.push({
      startSec,
      endSec,
      midiPitch: DRUM_PIECE_MIDI[piece],
      confidence: h.confidence,
      drumPiece: piece,
    });
  }

  return out;
}

// ---------------------------------------------------------------------------
// Engine V4 Rich Drum Refinement (Multi-Tom, Ride vs. Crash, Velocity/Ghost Notes)
// ---------------------------------------------------------------------------

const TOM_FFT_SIZE = 2048;
const CYMBAL_FFT_SIZE = 1024;
const tomHannWindow = (() => {
  const w = new Float32Array(TOM_FFT_SIZE);
  for (let i = 0; i < TOM_FFT_SIZE; i += 1) {
    w[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / TOM_FFT_SIZE));
  }
  return w;
})();
const cymbalHannWindow = (() => {
  const w = new Float32Array(CYMBAL_FFT_SIZE);
  for (let i = 0; i < CYMBAL_FFT_SIZE; i += 1) {
    w[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / CYMBAL_FFT_SIZE));
  }
  return w;
})();

/**
 * Classifies a tom strike into High (`> 165 Hz`), Mid (`115..165 Hz`), or Floor (`< 115 Hz`)
 * tom by inspecting the dominant `[55..320 Hz]` spectral peak over `[0..80 ms]` of the tom stem.
 */
export function classifyTomPitchBand(
  tomPcm44100: Float32Array,
  hitTimeSec: number,
  sampleRate = ADTOF_SAMPLE_RATE,
): 'tom-high' | 'tom-mid' | 'tom-floor' {
  if (tomPcm44100.length < TOM_FFT_SIZE) return 'tom-high';
  const start = Math.max(
    0,
    Math.min(tomPcm44100.length - TOM_FFT_SIZE, Math.round(hitTimeSec * sampleRate)),
  );
  const re = new Float32Array(TOM_FFT_SIZE);
  const im = new Float32Array(TOM_FFT_SIZE);
  for (let i = 0; i < TOM_FFT_SIZE; i += 1) {
    re[i] = tomPcm44100[start + i] * tomHannWindow[i];
  }
  radix2FftInPlace(re, im);

  const binHz = sampleRate / TOM_FFT_SIZE;
  const kMin = Math.max(1, Math.floor(55 / binHz));
  const kMax = Math.min((TOM_FFT_SIZE >> 1) - 1, Math.ceil(320 / binHz));

  let peakBin = kMin;
  let peakPow = 0;
  let weightedFreqSum = 0;
  let powerSum = 0;
  for (let k = kMin; k <= kMax; k += 1) {
    const p = re[k] * re[k] + im[k] * im[k];
    if (p > peakPow) {
      peakPow = p;
      peakBin = k;
    }
    weightedFreqSum += p * (k * binHz);
    powerSum += p;
  }

  if (powerSum < 1e-9) return 'tom-high';
  const peakHz = peakBin * binHz;
  const centroidHz = weightedFreqSum / powerSum;
  // Blend fundamental peak (70%) with low-band centroid (30%) for robust tom pitch estimation
  const estHz = peakHz * 0.7 + centroidHz * 0.3;

  if (estHz < 115) return 'tom-floor';
  if (estHz <= 165) return 'tom-mid';
  return 'tom-high';
}

/**
 * Classifies a cymbal strike into `crash` (broadband sustained wash, high flatness / long tail)
 * vs. `ride` (pingy narrowband bell/bow resonance, concentrated spectral peak, tighter body decay).
 */
export function classifyCymbalRideVsCrash(
  cymbalPcm44100: Float32Array,
  hitTimeSec: number,
  sampleRate = ADTOF_SAMPLE_RATE,
): 'crash' | 'ride' {
  if (cymbalPcm44100.length < CYMBAL_FFT_SIZE) return 'crash';
  const hitSample = Math.max(0, Math.round(hitTimeSec * sampleRate));
  const attackLen = Math.round(0.045 * sampleRate);
  const tailStart = hitSample + Math.round(0.11 * sampleRate);
  const tailEnd = Math.min(cymbalPcm44100.length, hitSample + Math.round(0.32 * sampleRate));

  let attackSq = 0;
  let attackN = 0;
  const aEnd = Math.min(cymbalPcm44100.length, hitSample + attackLen);
  for (let i = hitSample; i < aEnd; i += 1) {
    attackSq += cymbalPcm44100[i] * cymbalPcm44100[i];
    attackN += 1;
  }
  let tailSq = 0;
  let tailN = 0;
  for (let i = tailStart; i < tailEnd; i += 1) {
    tailSq += cymbalPcm44100[i] * cymbalPcm44100[i];
    tailN += 1;
  }

  const attackRms = attackN > 0 ? Math.sqrt(attackSq / attackN) : 0;
  const tailRms = tailN > 0 ? Math.sqrt(tailSq / tailN) : 0;
  const sustainRatio = attackRms > 1e-5 ? tailRms / attackRms : 0;

  // Spectral peakiness in [1.5 kHz .. 12 kHz] over [10..33 ms] after strike
  const specStart = Math.max(
    0,
    Math.min(cymbalPcm44100.length - CYMBAL_FFT_SIZE, hitSample + Math.round(0.01 * sampleRate)),
  );
  const re = new Float32Array(CYMBAL_FFT_SIZE);
  const im = new Float32Array(CYMBAL_FFT_SIZE);
  for (let i = 0; i < CYMBAL_FFT_SIZE; i += 1) {
    re[i] = cymbalPcm44100[specStart + i] * cymbalHannWindow[i];
  }
  radix2FftInPlace(re, im);

  const binHz = sampleRate / CYMBAL_FFT_SIZE;
  const kMin = Math.max(1, Math.floor(1500 / binHz));
  const kMax = Math.min((CYMBAL_FFT_SIZE >> 1) - 1, Math.ceil(12000 / binHz));
  let maxPow = 0;
  let meanPow = 0;
  let count = 0;
  for (let k = kMin; k <= kMax; k += 1) {
    const p = re[k] * re[k] + im[k] * im[k];
    if (p > maxPow) maxPow = p;
    meanPow += p;
    count += 1;
  }
  const avg = count > 0 ? meanPow / count : 0;
  const spectralPeakiness = avg > 1e-12 ? maxPow / avg : 0;

  // Ride has strong tonal ping (high spectral peakiness >= 14) and/or tighter sustain (< 0.42);
  // Crash has broadband noise wash (low peakiness < 12) and strong sustained wash (>= 0.42).
  if (spectralPeakiness >= 14 && sustainRatio < 0.65) {
    return 'ride';
  }
  if (sustainRatio < 0.34 && spectralPeakiness >= 8) {
    return 'ride';
  }
  return 'crash';
}

function measureWindowPeakRms(
  pcm: Float32Array,
  timeSec: number,
  sampleRate = ADTOF_SAMPLE_RATE,
  windowSec = 0.04,
): number {
  if (pcm.length === 0) return 0;
  const start = Math.max(0, Math.round((timeSec - 0.004) * sampleRate));
  const end = Math.min(pcm.length, Math.round((timeSec + windowSec) * sampleRate));
  if (end <= start) return 0;
  let sq = 0;
  for (let i = start; i < end; i += 1) {
    sq += pcm[i] * pcm[i];
  }
  return Math.sqrt(sq / (end - start));
}

function percentileSorted(values: readonly number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.max(0, Math.min(sorted.length - 1, Math.floor(p * (sorted.length - 1))));
  return sorted[idx];
}

function getStemBucketForPiece(piece: DrumPieceId): keyof LarsNetSubStemsMono44k {
  switch (piece) {
    case 'kick':
      return 'kick';
    case 'snare':
      return 'snare';
    case 'tom':
    case 'tom-high':
    case 'tom-mid':
    case 'tom-floor':
      return 'toms';
    case 'hihat-closed':
    case 'hihat-open':
      return 'hihat';
    case 'cymbal':
    case 'crash':
    case 'ride':
      return 'cymbals';
  }
}

/**
 * Estimates per-hit relative MIDI velocity (`1..127`) and expressive dynamics
 * (`'ghost'` / `'normal'` / `'accent'`) using each drum piece's isolated sub-stem RMS.
 */
export function applyDrumHitVelocities(
  hits: readonly RawNoteCandidate[],
  subStems: LarsNetSubStemsMono44k,
  sampleRate = ADTOF_SAMPLE_RATE,
): RawNoteCandidate[] {
  if (hits.length === 0) return [];

  const rmsByHit: number[] = new Array(hits.length).fill(0);
  const byBucket: Record<keyof LarsNetSubStemsMono44k, number[]> = {
    kick: [],
    snare: [],
    toms: [],
    hihat: [],
    cymbals: [],
  };

  for (let i = 0; i < hits.length; i += 1) {
    const piece = hits[i].drumPiece ?? 'snare';
    const bucket = getStemBucketForPiece(piece);
    const rms = measureWindowPeakRms(subStems[bucket], hits[i].startSec, sampleRate);
    rmsByHit[i] = rms;
    if (rms > 1e-5) {
      byBucket[bucket].push(rms);
    }
  }

  const refP90: Record<keyof LarsNetSubStemsMono44k, number> = {
    kick: Math.max(1e-4, percentileSorted(byBucket.kick, 0.9)),
    snare: Math.max(1e-4, percentileSorted(byBucket.snare, 0.9)),
    toms: Math.max(1e-4, percentileSorted(byBucket.toms, 0.9)),
    hihat: Math.max(1e-4, percentileSorted(byBucket.hihat, 0.9)),
    cymbals: Math.max(1e-4, percentileSorted(byBucket.cymbals, 0.9)),
  };
  const refMed: Record<keyof LarsNetSubStemsMono44k, number> = {
    kick: Math.max(1e-4, percentileSorted(byBucket.kick, 0.5)),
    snare: Math.max(1e-4, percentileSorted(byBucket.snare, 0.5)),
    toms: Math.max(1e-4, percentileSorted(byBucket.toms, 0.5)),
    hihat: Math.max(1e-4, percentileSorted(byBucket.hihat, 0.5)),
    cymbals: Math.max(1e-4, percentileSorted(byBucket.cymbals, 0.5)),
  };

  return hits.map((hit, idx) => {
    const piece = hit.drumPiece ?? 'snare';
    const bucket = getStemBucketForPiece(piece);
    const rms = rmsByHit[idx];
    const p90 = refP90[bucket];
    const med = refMed[bucket];
    const norm = Math.max(0.15, Math.min(1.25, rms / p90));
    const velocity = Math.max(24, Math.min(127, Math.round(norm * 108)));

    let drumDynamics: DrumDynamics = 'normal';
    if ((piece === 'snare' || piece === 'kick') && byBucket[bucket].length >= 2) {
      const relMed = rms / med;
      if (relMed < 0.42 || velocity <= 46) {
        drumDynamics = 'ghost';
      } else if (relMed > 1.32 && velocity >= 106) {
        drumDynamics = 'accent';
      }
    } else if (velocity >= 114 && byBucket[bucket].length >= 3 && rms > med * 1.35) {
      drumDynamics = 'accent';
    }

    return {
      ...hit,
      velocity,
      ...(drumDynamics !== 'normal' ? { drumDynamics } : {}),
    };
  });
}

/**
 * Engine V4 T3 High-detail drum decoder combining calibrated ADTOF activations with
 * `LarsNet` 5-stem isolated sub-stems (`kick`, `snare`, `toms`, `hihat`, `cymbals`):
 * - Bleed-free closed (`x`) vs. open (`o`) hi-hat decay on the isolated `hihat` stem
 * - Multi-tom pitch discrimination (`tom-high`, `tom-mid`, `tom-floor`) on the isolated `toms` stem
 * - Ride vs. Crash discrimination (`ride` vs. `crash`) on the isolated `cymbals` stem
 * - Per-hit relative velocity (`1..127`) & ghost-note / accent classification (recovering soft
 *   snare ghost notes below ADTOF's standard floor when clearly present in the isolated `snare` stem)
 * - Strictly preserves 35 ms same-piece double-trigger suppression & snare flam preservation.
 */
export function decodeLarsNetEnhancedDrumHits(
  activations: Float32Array,
  numFrames: number,
  subStems: LarsNetSubStemsMono44k,
  durationSec: number,
  sampleRate = ADTOF_SAMPLE_RATE,
): RawNoteCandidate[] {
  // Use slightly more permissive floorMultiplier (0.34) so soft snare ghost notes can be
  // validated against the isolated LarsNet snare stem energy without admitting false positives.
  const picked = pickAdtofPeaks(activations, numFrames, {
    maxDurationSec: durationSec,
    floorMultiplier: 0.34,
  });
  if (picked.length === 0) return [];

  // Reference snare stem energy for ghost-note validation
  const strongSnareRms: number[] = [];
  for (const h of picked) {
    if (h.className === 'snare' && h.confidence >= 0.5) {
      const rms = measureWindowPeakRms(subStems.snare, h.timeSec, sampleRate);
      if (rms > 1e-4) strongSnareRms.push(rms);
    }
  }
  const snareP90 = Math.max(1e-4, percentileSorted(strongSnareRms, 0.9));

  const hiHatIndices: number[] = [];
  const hiHatTimes: number[] = [];
  for (let i = 0; i < picked.length; i += 1) {
    if (picked[i].className === 'hihat') {
      hiHatIndices.push(i);
      hiHatTimes.push(picked[i].timeSec);
    }
  }

  // Classify closed/open hi-hat directly on the isolated bleed-free LarsNet hi-hat stem
  const hiHatKinds = classifyHiHatOpenClosed(subStems.hihat, hiHatTimes, { sampleRate });
  const hiHatKindByIdx = new Map<number, 'hihat-closed' | 'hihat-open'>();
  for (let i = 0; i < hiHatIndices.length; i += 1) {
    hiHatKindByIdx.set(hiHatIndices[i], hiHatKinds[i]);
  }

  const rawHits: RawNoteCandidate[] = [];
  for (let i = 0; i < picked.length; i += 1) {
    const h = picked[i];
    let confidence = h.confidence;

    // For sub-threshold hits admitted by 0.34 floor, only promote soft snare ghost notes
    // corroborated by clear isolated snare stem energy (> 12% of main snare peak RMS).
    if (h.rawActivation < ADTOF_CLASS_THRESHOLDS[h.classIndex] * 0.45) {
      if (h.className !== 'snare') continue;
      const snareRms = measureWindowPeakRms(subStems.snare, h.timeSec, sampleRate);
      if (strongSnareRms.length === 0 || snareRms < snareP90 * 0.12) continue;
      confidence = Math.max(confidence, 0.52);
    }

    let piece: DrumPieceId;
    if (h.className === 'hihat') {
      piece = hiHatKindByIdx.get(i) ?? 'hihat-closed';
    } else if (h.className === 'tom') {
      piece = classifyTomPitchBand(subStems.toms, h.timeSec, sampleRate);
    } else if (h.className === 'cymbal') {
      piece = classifyCymbalRideVsCrash(subStems.cymbals, h.timeSec, sampleRate);
    } else {
      piece = h.className;
    }

    const startSec = Math.max(0, Math.min(durationSec, h.timeSec));
    const endSec = Math.min(Math.max(durationSec, startSec + 0.05), startSec + 0.05);
    rawHits.push({
      startSec,
      endSec,
      midiPitch: DRUM_PIECE_MIDI[piece],
      confidence,
      drumPiece: piece,
    });
  }

  return applyDrumHitVelocities(rawHits, subStems, sampleRate);
}
