import type { BeatEstimate, RawNoteCandidate } from './types';

// ---------------------------------------------------------------------------
// Basic Pitch Constants (Spotify ICASSP 2022 `nmp.onnx`)
// ---------------------------------------------------------------------------

export const BASIC_PITCH_SAMPLE_RATE = 22050;
export const BASIC_PITCH_WINDOW_SAMPLES = 43844; // 22050 * 2 - 256
export const BASIC_PITCH_FFT_HOP = 256;
export const BASIC_PITCH_FRAMES_PER_WINDOW = 172;
export const BASIC_PITCH_OVERLAP_FRAMES = 30;
export const BASIC_PITCH_OVERLAP_SAMPLES = BASIC_PITCH_OVERLAP_FRAMES * BASIC_PITCH_FFT_HOP; // 7680
export const BASIC_PITCH_HOP_SAMPLES =
  BASIC_PITCH_WINDOW_SAMPLES - BASIC_PITCH_OVERLAP_SAMPLES; // 36164
export const BASIC_PITCH_ANNOTATIONS_FPS = BASIC_PITCH_SAMPLE_RATE / BASIC_PITCH_FFT_HOP; // ~86.1328
export const BASIC_PITCH_MIDI_OFFSET = 21; // A0
export const BASIC_PITCH_NUM_NOTES = 88;
export const BASIC_PITCH_CONTOUR_BINS_PER_SEMITONE = 3;
export const BASIC_PITCH_NUM_CONTOURS =
  BASIC_PITCH_NUM_NOTES * BASIC_PITCH_CONTOUR_BINS_PER_SEMITONE; // 264

// ---------------------------------------------------------------------------
// Beat This Constants (`CPJKU/beat_this` `small0`, 50 fps, fixed 1500 frames)
// ---------------------------------------------------------------------------

export const BEAT_THIS_SAMPLE_RATE = 22050;
export const BEAT_THIS_N_FFT = 1024;
export const BEAT_THIS_HOP_LENGTH = 441; // 22050 / 441 = 50 fps exact
export const BEAT_THIS_FPS = 50;
export const BEAT_THIS_N_MELS = 128;
export const BEAT_THIS_F_MIN = 30;
export const BEAT_THIS_F_MAX = 11000;
export const BEAT_THIS_LOG_MULTIPLIER = 1000;
export const BEAT_THIS_CHUNK_FRAMES = 1500; // Static ONNX input shape [1, 1500, 128]
export const BEAT_THIS_BORDER_FRAMES = 6;

// ---------------------------------------------------------------------------
// Radix-2 FFT (size 1024) + Precomputed Hann Window & Slaney Mel Filterbank
// ---------------------------------------------------------------------------

interface Stft1024Workspace {
  bitRev: Uint16Array;
  cosTable: Float32Array;
  sinTable: Float32Array;
  hann: Float32Array;
  re: Float32Array;
  im: Float32Array;
  mag: Float32Array;
  /** Sparse triangular Slaney mel filterbank for fast O(N_FFT) projection. */
  melStartBin: Uint16Array;
  melEndBin: Uint16Array;
  melWeights: Float32Array[];
}

let cachedStftWorkspace: Stft1024Workspace | null = null;

function hzToMelSlaney(freqHz: number): number {
  const fSp = 200.0 / 3.0;
  const minLogHz = 1000.0;
  const minLogMel = minLogHz / fSp;
  const logStep = Math.log(6.4) / 27.0;
  if (freqHz >= minLogHz) {
    return minLogMel + Math.log(freqHz / minLogHz) / logStep;
  }
  return freqHz / fSp;
}

function melToHzSlaney(mel: number): number {
  const fSp = 200.0 / 3.0;
  const minLogHz = 1000.0;
  const minLogMel = minLogHz / fSp;
  const logStep = Math.log(6.4) / 27.0;
  if (mel >= minLogMel) {
    return minLogHz * Math.exp(logStep * (mel - minLogMel));
  }
  return fSp * mel;
}

function getStft1024Workspace(): Stft1024Workspace {
  if (cachedStftWorkspace) return cachedStftWorkspace;

  const n = BEAT_THIS_N_FFT; // 1024
  const bits = 10;
  const bitRev = new Uint16Array(n);
  for (let i = 0; i < n; i += 1) {
    let x = i;
    let rev = 0;
    for (let b = 0; b < bits; b += 1) {
      rev = (rev << 1) | (x & 1);
      x >>= 1;
    }
    bitRev[i] = rev;
  }

  const half = n >> 1;
  const cosTable = new Float32Array(half);
  const sinTable = new Float32Array(half);
  for (let i = 0; i < half; i += 1) {
    const angle = (-2 * Math.PI * i) / n;
    cosTable[i] = Math.cos(angle);
    sinTable[i] = Math.sin(angle);
  }

  // Periodic Hann window matching torch.hann_window(1024, periodic=True)
  const hann = new Float32Array(n);
  for (let i = 0; i < n; i += 1) {
    hann[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / n));
  }

  // Slaney mel filterbank matching torchaudio MelSpectrogram(mel_scale="slaney", norm=None)
  const nFreqs = half + 1; // 513
  const allFreqs = new Float64Array(nFreqs);
  for (let k = 0; k < nFreqs; k += 1) {
    allFreqs[k] = (k * BEAT_THIS_SAMPLE_RATE) / n;
  }

  const mMin = hzToMelSlaney(BEAT_THIS_F_MIN);
  const mMax = hzToMelSlaney(BEAT_THIS_F_MAX);
  const melPoints = new Float64Array(BEAT_THIS_N_MELS + 2);
  for (let m = 0; m < BEAT_THIS_N_MELS + 2; m += 1) {
    const mel = mMin + ((mMax - mMin) * m) / (BEAT_THIS_N_MELS + 1);
    melPoints[m] = melToHzSlaney(mel);
  }

  const melStartBin = new Uint16Array(BEAT_THIS_N_MELS);
  const melEndBin = new Uint16Array(BEAT_THIS_N_MELS);
  const melWeights: Float32Array[] = [];

  for (let m = 0; m < BEAT_THIS_N_MELS; m += 1) {
    const fLeft = melPoints[m];
    const fCenter = melPoints[m + 1];
    const fRight = melPoints[m + 2];
    const dLeft = Math.max(1e-9, fCenter - fLeft);
    const dRight = Math.max(1e-9, fRight - fCenter);

    let start = nFreqs;
    let end = 0;
    const temp = new Float32Array(nFreqs);
    for (let k = 0; k < nFreqs; k += 1) {
      const f = allFreqs[k];
      const up = (f - fLeft) / dLeft;
      const down = (fRight - f) / dRight;
      const w = Math.max(0, Math.min(up, down));
      if (w > 0) {
        temp[k] = w;
        if (k < start) start = k;
        if (k + 1 > end) end = k + 1;
      }
    }

    if (end > start) {
      melStartBin[m] = start;
      melEndBin[m] = end;
      melWeights.push(temp.slice(start, end));
    } else {
      melStartBin[m] = 0;
      melEndBin[m] = 0;
      melWeights.push(new Float32Array(0));
    }
  }

  cachedStftWorkspace = {
    bitRev,
    cosTable,
    sinTable,
    hann,
    re: new Float32Array(n),
    im: new Float32Array(n),
    mag: new Float32Array(nFreqs),
    melStartBin,
    melEndBin,
    melWeights,
  };
  return cachedStftWorkspace;
}

function fft1024InPlace(re: Float32Array, im: Float32Array, ws: Stft1024Workspace): void {
  const n = BEAT_THIS_N_FFT;
  const { bitRev, cosTable, sinTable } = ws;

  for (let i = 0; i < n; i += 1) {
    const j = bitRev[i];
    if (j > i) {
      const tr = re[i];
      re[i] = re[j];
      re[j] = tr;
      const ti = im[i];
      im[i] = im[j];
      im[j] = ti;
    }
  }

  for (let len = 2; len <= n; len <<= 1) {
    const halfLen = len >> 1;
    const step = n / len;
    for (let i = 0; i < n; i += len) {
      let tableIdx = 0;
      for (let j = 0; j < halfLen; j += 1) {
        const wRe = cosTable[tableIdx];
        const wIm = sinTable[tableIdx];
        tableIdx += step;

        const u = i + j;
        const v = u + halfLen;
        const tRe = re[v] * wRe - im[v] * wIm;
        const tIm = re[v] * wIm + im[v] * wRe;
        re[v] = re[u] - tRe;
        im[v] = im[u] - tIm;
        re[u] += tRe;
        im[u] += tIm;
      }
    }
  }
}

function sampleReflect(pcm: Float32Array, idx: number): number {
  const len = pcm.length;
  if (len <= 1) return len === 1 ? pcm[0] : 0;
  let i = idx;
  if (i < 0) i = -i;
  if (i >= len) {
    const period = 2 * (len - 1);
    i %= period;
    if (i >= len) i = period - i;
  }
  return pcm[i];
}

export interface StreamingLogMelOptions {
  /** Global sample index of `pcm[0]` in the full selection stream (default 0). */
  bufferStartSample?: number;
  /** First global frame index to emit (default 0). */
  startFrame?: number;
  /** True when `pcm` contains the beginning of the selection (allows left reflect-pad). */
  isFirst?: boolean;
  /** True when `pcm` contains the end of the selection (allows right reflect-pad). */
  isLast?: boolean;
  /** Total selection sample length (used when `isLast` is true). */
  totalSamples?: number;
}

/**
 * Computes Beat This's exact 128-band Slaney log-mel spectrogram at 50 fps:
 * - sampleRate = 22050, n_fft = 1024, hop_length = 441
 * - center = True (reflect pad n_fft / 2 = 512 on both ends of the selection)
 * - power = 1, normalized = "frame_length" (1 / sqrt(n_fft))
 * - output: Float32Array of shape `[numFrames, 128]`, values = `log1p(1000 * mel)`
 *
 * Supports seamless zero-drift chunked streaming via `StreamingLogMelOptions`.
 */
export function computeBeatThisLogMel(
  pcm: Float32Array,
  options: StreamingLogMelOptions = {},
): {
  features: Float32Array;
  numFrames: number;
  nextFrame: number;
} {
  if (pcm.length === 0) {
    return { features: new Float32Array(0), numFrames: 0, nextFrame: options.startFrame ?? 0 };
  }

  const ws = getStft1024Workspace();
  const nFft = BEAT_THIS_N_FFT;
  const halfFft = nFft >> 1; // 512
  const hop = BEAT_THIS_HOP_LENGTH; // 441
  const invSqrtN = 1 / Math.sqrt(nFft);
  const nFreqs = halfFft + 1;

  const bufferStart = options.bufferStartSample ?? 0;
  const bufferEnd = bufferStart + pcm.length;
  const startFrame = options.startFrame ?? 0;
  const isFirst = options.isFirst ?? true;
  const isLast = options.isLast ?? true;
  const totalSamples = options.totalSamples ?? bufferEnd;

  // Match torch.stft(..., center=True): floor(totalSamples / hop) + 1 total frames
  let endFrameExclusive: number;
  if (isLast) {
    endFrameExclusive = Math.floor(totalSamples / hop) + 1;
  } else {
    // Only emit frames whose entire [center - 512, center + 512) window lies inside `pcm`
    const maxSafeCenter = bufferEnd - halfFft;
    endFrameExclusive = maxSafeCenter >= 0 ? Math.floor(maxSafeCenter / hop) + 1 : startFrame;
  }

  const numFrames = Math.max(0, endFrameExclusive - startFrame);
  if (numFrames === 0) {
    return { features: new Float32Array(0), numFrames: 0, nextFrame: startFrame };
  }

  const features = new Float32Array(numFrames * BEAT_THIS_N_MELS);
  const { re, im, hann, mag, melStartBin, melEndBin, melWeights } = ws;

  for (let fLocal = 0; fLocal < numFrames; fLocal += 1) {
    const globalFrame = startFrame + fLocal;
    const centerLocal = globalFrame * hop - bufferStart;
    const frameStartLocal = centerLocal - halfFft;

    for (let i = 0; i < nFft; i += 1) {
      const idx = frameStartLocal + i;
      let sample: number;
      if (idx >= 0 && idx < pcm.length) {
        sample = pcm[idx];
      } else if (isFirst || isLast) {
        sample = sampleReflect(pcm, idx);
      } else {
        sample = 0;
      }
      re[i] = sample * hann[i];
      im[i] = 0;
    }

    fft1024InPlace(re, im, ws);

    for (let k = 0; k < nFreqs; k += 1) {
      mag[k] = Math.hypot(re[k], im[k]) * invSqrtN;
    }

    const rowOffset = fLocal * BEAT_THIS_N_MELS;
    for (let m = 0; m < BEAT_THIS_N_MELS; m += 1) {
      const start = melStartBin[m];
      const end = melEndBin[m];
      const weights = melWeights[m];
      let sum = 0;
      for (let k = start; k < end; k += 1) {
        sum += mag[k] * weights[k - start];
      }
      features[rowOffset + m] = Math.log1p(BEAT_THIS_LOG_MULTIPLIER * sum);
    }
  }

  return { features, numFrames, nextFrame: startFrame + numFrames };
}

// ---------------------------------------------------------------------------
// Basic Pitch Posteriorgram-to-Notes Decoder (Apache-2.0 algorithm port)
// ---------------------------------------------------------------------------

export interface DecodeBasicPitchOptions {
  onsetThreshold?: number;
  frameThreshold?: number;
  minNoteLengthFrames?: number;
  energyToleranceFrames?: number;
  minConfidence?: number;
  includePitchBends?: boolean;
  maxDurationSec?: number;
}

/**
 * Decodes stitched Basic Pitch posteriorgrams (`notes`, `onsets`, `contours`) into
 * raw `RawNoteCandidate[]` events. Retains candidates down to `minConfidence` (default `0.15`)
 * so UI sensitivity controls re-filter in milliseconds without re-running neural inference.
 */
export function decodeBasicPitchPosteriorgrams(
  notesFlat: Float32Array,
  onsetsFlat: Float32Array,
  contoursFlat: Float32Array | null,
  numFrames: number,
  options: DecodeBasicPitchOptions = {},
): RawNoteCandidate[] {
  if (numFrames <= 1) return [];

  const onsetThresh = options.onsetThreshold ?? 0.3;
  const frameThresh = options.frameThreshold ?? 0.18;
  const minNoteFrames = options.minNoteLengthFrames ?? 5; // ~58 ms
  const energyTolerance = options.energyToleranceFrames ?? 11;
  const minConfidence = options.minConfidence ?? 0.15;
  const includePitchBends = options.includePitchBends ?? true;
  const maxDurationSec = options.maxDurationSec ?? numFrames / BASIC_PITCH_ANNOTATIONS_FPS;

  // Work on a mutable copy of `notes` so Melodia pass can zero out claimed frames
  const remainingEnergy = new Float32Array(notesFlat);
  const candidates: RawNoteCandidate[] = [];

  const frameToSec = (f: number) =>
    Math.max(0, Math.min(maxDurationSec, f / BASIC_PITCH_ANNOTATIONS_FPS));

  const extractPitchBends = (startF: number, endF: number, pitchBin: number): number[] | undefined => {
    if (!includePitchBends || !contoursFlat) return undefined;
    const centerContourBin = pitchBin * BASIC_PITCH_CONTOUR_BINS_PER_SEMITONE + 1;
    const radius = 3; // +/- 1 semitone window around note center
    const bends: number[] = [];
    let hasSignificantBend = false;

    for (let f = startF; f < endF; f += 1) {
      const rowStart = f * BASIC_PITCH_NUM_CONTOURS;
      let bestOffset = 0;
      let bestVal = -1;
      for (let d = -radius; d <= radius; d += 1) {
        const cBin = centerContourBin + d;
        if (cBin < 0 || cBin >= BASIC_PITCH_NUM_CONTOURS) continue;
        const val = contoursFlat[rowStart + cBin];
        if (val > bestVal) {
          bestVal = val;
          bestOffset = d;
        }
      }
      const semitones = bestOffset / BASIC_PITCH_CONTOUR_BINS_PER_SEMITONE;
      if (Math.abs(semitones) >= 0.3) {
        hasSignificantBend = true;
      }
      bends.push(Math.round(semitones * 100) / 100);
    }

    return hasSignificantBend ? bends : undefined;
  };

  // Pass 1: Onset-seeded peaks (walk backwards through time as in Basic Pitch reference)
  const onsetPeaks: Array<{ frame: number; bin: number; onsetVal: number }> = [];
  for (let f = 1; f < numFrames - 1; f += 1) {
    const prevRow = (f - 1) * BASIC_PITCH_NUM_NOTES;
    const currRow = f * BASIC_PITCH_NUM_NOTES;
    const nextRow = (f + 1) * BASIC_PITCH_NUM_NOTES;
    for (let b = 0; b < BASIC_PITCH_NUM_NOTES; b += 1) {
      const v = onsetsFlat[currRow + b];
      if (v >= onsetThresh && v >= onsetsFlat[prevRow + b] && v > onsetsFlat[nextRow + b]) {
        onsetPeaks.push({ frame: f, bin: b, onsetVal: v });
      }
    }
  }

  // Sort reverse-chronological so later onsets claim frames cleanly before earlier notes overwrite
  onsetPeaks.sort((a, b) => b.frame - a.frame || b.onsetVal - a.onsetVal);

  const lastEndByBin = new Int32Array(BASIC_PITCH_NUM_NOTES).fill(numFrames);

  for (const peak of onsetPeaks) {
    const { frame: startF, bin, onsetVal } = peak;
    const limitEnd = lastEndByBin[bin];
    if (startF >= limitEnd) continue;

    let f = startF;
    let belowCount = 0;
    let peakEnergy = 0;
    let sumEnergy = 0;
    let activeCount = 0;

    while (f < limitEnd) {
      const e = remainingEnergy[f * BASIC_PITCH_NUM_NOTES + bin];
      f += 1;
      if (e < frameThresh) {
        belowCount += 1;
        if (belowCount >= energyTolerance) break;
      } else {
        belowCount = 0;
        if (e > peakEnergy) peakEnergy = e;
        sumEnergy += e;
        activeCount += 1;
      }
    }

    const endF = Math.max(startF + 1, f - belowCount);
    const lenFrames = endF - startF;
    if (lenFrames < minNoteFrames || activeCount === 0) continue;

    // Zero out claimed energy on this pitch bin
    for (let k = startF; k < endF; k += 1) {
      remainingEnergy[k * BASIC_PITCH_NUM_NOTES + bin] = 0;
    }
    lastEndByBin[bin] = startF;

    const meanEnergy = sumEnergy / activeCount;
    const confidence = Math.max(
      0,
      Math.min(1, 0.45 * onsetVal + 0.35 * peakEnergy + 0.2 * meanEnergy),
    );
    if (confidence < minConfidence) continue;

    const pitchBends = extractPitchBends(startF, endF, bin);
    candidates.push({
      startSec: frameToSec(startF),
      endSec: frameToSec(endF),
      midiPitch: bin + BASIC_PITCH_MIDI_OFFSET,
      confidence: Math.round(confidence * 1000) / 1000,
      ...(pitchBends ? { pitchBends } : {}),
    });
  }

  // Pass 2: Sustained notes without strong percussive onset (Melodia trick)
  const melodiaMinPeak = Math.max(frameThresh + 0.14, 0.36);
  for (let bin = 0; bin < BASIC_PITCH_NUM_NOTES; bin += 1) {
    let f = 0;
    while (f < numFrames) {
      const e = remainingEnergy[f * BASIC_PITCH_NUM_NOTES + bin];
      if (e < melodiaMinPeak) {
        f += 1;
        continue;
      }

      // Expand backward and forward while energy stays above frameThresh
      let startF = f;
      let backBelow = 0;
      while (startF > 0) {
        const prev = remainingEnergy[(startF - 1) * BASIC_PITCH_NUM_NOTES + bin];
        if (prev < frameThresh) {
          backBelow += 1;
          if (backBelow >= 3) break;
        } else {
          backBelow = 0;
        }
        startF -= 1;
      }
      startF += backBelow;

      let endF = f + 1;
      let fwdBelow = 0;
      let peakEnergy = e;
      let sumEnergy = e;
      let activeCount = 1;
      while (endF < numFrames) {
        const cur = remainingEnergy[endF * BASIC_PITCH_NUM_NOTES + bin];
        endF += 1;
        if (cur < frameThresh) {
          fwdBelow += 1;
          if (fwdBelow >= energyTolerance) break;
        } else {
          fwdBelow = 0;
          if (cur > peakEnergy) peakEnergy = cur;
          sumEnergy += cur;
          activeCount += 1;
        }
      }
      endF = Math.max(startF + 1, endF - fwdBelow);

      for (let k = startF; k < endF; k += 1) {
        remainingEnergy[k * BASIC_PITCH_NUM_NOTES + bin] = 0;
      }

      if (endF - startF >= minNoteFrames) {
        const meanEnergy = sumEnergy / activeCount;
        const confidence = Math.max(0, Math.min(1, 0.55 * peakEnergy + 0.45 * meanEnergy));
        if (confidence >= minConfidence) {
          const pitchBends = extractPitchBends(startF, endF, bin);
          candidates.push({
            startSec: frameToSec(startF),
            endSec: frameToSec(endF),
            midiPitch: bin + BASIC_PITCH_MIDI_OFFSET,
            confidence: Math.round(confidence * 1000) / 1000,
            ...(pitchBends ? { pitchBends } : {}),
          });
        }
      }

      f = endF;
    }
  }

  candidates.sort((a, b) => a.startSec - b.startSec || a.midiPitch - b.midiPitch);
  return candidates;
}

// ---------------------------------------------------------------------------
// Beat This Minimal Postprocessor (`postp_minimal` port + BPM / confidence)
// ---------------------------------------------------------------------------

function sigmoid(x: number): number {
  if (x >= 0) {
    const z = Math.exp(-x);
    return 1 / (1 + z);
  }
  const z = Math.exp(x);
  return z / (1 + z);
}

export const NATURAL_TEMPO_MIN_BPM = 70;
export const NATURAL_TEMPO_MAX_BPM = 145;
export const DOUBLE_TIME_THRESHOLD_BPM = 150;
export const HALF_TIME_THRESHOLD_BPM = 65;
export const AMBIGUOUS_BEAT_CONFIDENCE_CEILING = 0.9;

function estimateMedianBeatsPerBar(
  beatsSec: readonly number[],
  downbeatsSec: readonly number[],
): number | null {
  if (beatsSec.length < 4 || downbeatsSec.length < 2) return null;
  const counts: number[] = [];
  for (let i = 0; i < downbeatsSec.length - 1; i += 1) {
    const startDb = downbeatsSec[i];
    const endDb = downbeatsSec[i + 1];
    if (!Number.isFinite(startDb) || !Number.isFinite(endDb) || endDb <= startDb) continue;
    let count = 0;
    for (const b of beatsSec) {
      if (b >= startDb - 0.04 && b < endDb - 0.04) {
        count += 1;
      }
    }
    if (count >= 1 && count <= 12) {
      counts.push(count);
    }
  }
  if (counts.length === 0) return null;
  counts.sort((a, b) => a - b);
  return counts[counts.length >> 1];
}

function decimateBeatsHalf(
  beatsSec: readonly number[],
  downbeatsSec: readonly number[],
): { beatsSec: number[]; downbeatsSec: number[] } {
  if (beatsSec.length < 2) {
    return { beatsSec: [...beatsSec], downbeatsSec: [...downbeatsSec] };
  }
  let anchorIdx = 0;
  if (downbeatsSec.length > 0) {
    const firstDb = downbeatsSec[0];
    let bestDist = Infinity;
    for (let i = 0; i < beatsSec.length; i += 1) {
      const d = Math.abs(beatsSec[i] - firstDb);
      if (d < bestDist) {
        bestDist = d;
        anchorIdx = i;
      }
    }
  }
  const parity = anchorIdx & 1;
  const nextBeats: number[] = [];
  for (let i = 0; i < beatsSec.length; i += 1) {
    if ((i & 1) === parity) {
      nextBeats.push(beatsSec[i]);
    }
  }

  const nextDownbeatsSet = new Set<number>();
  for (const db of downbeatsSec) {
    let bestBeat = nextBeats[0];
    let bestDist = Math.abs(db - bestBeat);
    for (let i = 1; i < nextBeats.length; i += 1) {
      const d = Math.abs(db - nextBeats[i]);
      if (d < bestDist) {
        bestDist = d;
        bestBeat = nextBeats[i];
      }
    }
    if (bestDist <= 0.14) {
      nextDownbeatsSet.add(bestBeat);
    }
  }

  return {
    beatsSec: nextBeats,
    downbeatsSec: Array.from(nextDownbeatsSet).sort((a, b) => a - b),
  };
}

function interpolateBeatsDouble(beatsSec: readonly number[]): number[] {
  if (beatsSec.length < 2) return [...beatsSec];
  const out: number[] = [];
  for (let i = 0; i < beatsSec.length - 1; i += 1) {
    out.push(beatsSec[i]);
    out.push(Math.round(0.5 * (beatsSec[i] + beatsSec[i + 1]) * 1000) / 1000);
  }
  out.push(beatsSec[beatsSec.length - 1]);
  return out;
}

/**
 * Applies a natural musical tempo octave prior (`70-145 BPM`) to raw beat detections:
 * folds ambiguous double-time (`> 150 BPM`, e.g. `167 BPM` eighth-note arpeggios -> `84 BPM`)
 * or half-time (`< 65 BPM`) into `70-145 BPM` while keeping `beatsSec` / `downbeatsSec`
 * phase-aligned for tempo-drift warping and meter inference.
 *
 * Idempotent and preserves unambiguous high-confidence tempos (and never overrides manual
 * BPM or `÷2`/`×2` adjustments).
 */
export function applyNaturalTempoPrior(beats: BeatEstimate): BeatEstimate {
  if (
    beats.estimatedBpm === null ||
    !Number.isFinite(beats.estimatedBpm) ||
    beats.estimatedBpm <= 0
  ) {
    return beats;
  }

  let bpm = beats.estimatedBpm;
  let beatsSec = [...beats.beatsSec];
  let downbeatsSec = [...beats.downbeatsSec];
  let changed = false;

  const medianBpb = estimateMedianBeatsPerBar(beatsSec, downbeatsSec);
  const hasCleanDownbeatGrouping =
    downbeatsSec.length >= 2 && medianBpb !== null && medianBpb >= 3 && medianBpb <= 6;
  const isUnambiguous =
    beats.confidence >= AMBIGUOUS_BEAT_CONFIDENCE_CEILING && hasCleanDownbeatGrouping;

  if (bpm > DOUBLE_TIME_THRESHOLD_BPM) {
    const looksDoubleTimeGrouping = medianBpb !== null && medianBpb >= 7;
    if (!isUnambiguous || looksDoubleTimeGrouping || bpm > 220) {
      while (bpm > DOUBLE_TIME_THRESHOLD_BPM && bpm * 0.5 >= NATURAL_TEMPO_MIN_BPM) {
        const half = bpm * 0.5;
        if (half <= NATURAL_TEMPO_MAX_BPM || bpm > 220) {
          bpm = half;
          const folded = decimateBeatsHalf(beatsSec, downbeatsSec);
          beatsSec = folded.beatsSec;
          downbeatsSec = folded.downbeatsSec;
          changed = true;
        } else {
          break;
        }
      }
    }
  } else if (bpm < HALF_TIME_THRESHOLD_BPM) {
    const looksHalfTimeGrouping = medianBpb !== null && medianBpb <= 2;
    if (!isUnambiguous || looksHalfTimeGrouping || bpm < 50) {
      while (bpm < HALF_TIME_THRESHOLD_BPM && bpm * 2 <= NATURAL_TEMPO_MAX_BPM) {
        const dbl = bpm * 2;
        if (dbl >= NATURAL_TEMPO_MIN_BPM || bpm < 50) {
          bpm = dbl;
          beatsSec = interpolateBeatsDouble(beatsSec);
          changed = true;
        } else {
          break;
        }
      }
    }
  }

  if (!changed) {
    return beats;
  }

  return {
    beatsSec,
    downbeatsSec,
    estimatedBpm: Math.round(bpm),
    confidence: beats.confidence,
  };
}

/**
 * Decodes Beat This framewise beat & downbeat logits (50 fps) into monotonically increasing
 * beat/downbeat timestamps, median-IBI BPM (with natural 70-145 BPM octave prior), and a
 * 0..1 beat-tracking confidence score.
 */
export function decodeBeatThisLogits(
  beatLogits: Float32Array,
  downbeatLogits: Float32Array,
  validFrames: number,
  fps = BEAT_THIS_FPS,
): BeatEstimate {
  const n = Math.min(validFrames, beatLogits.length, downbeatLogits.length);
  if (n <= 0) {
    return { beatsSec: [], downbeatsSec: [], estimatedBpm: null, confidence: 0 };
  }

  const pickPeaks = (logits: Float32Array): Array<{ timeSec: number; prob: number }> => {
    const halfWin = 3; // kernel size 7 (+/- 60ms at 50 fps)
    const rawPeaks: Array<{ frame: number; prob: number }> = [];

    for (let i = 0; i < n; i += 1) {
      const v = logits[i];
      if (v <= 0) continue; // sigmoid(0) = 0.5 threshold
      let isMax = true;
      const lo = Math.max(0, i - halfWin);
      const hi = Math.min(n - 1, i + halfWin);
      for (let j = lo; j <= hi; j += 1) {
        if (logits[j] > v) {
          isMax = false;
          break;
        }
      }
      if (isMax) {
        rawPeaks.push({ frame: i, prob: sigmoid(v) });
      }
    }

    // Deduplicate adjacent equal-height peaks within +/- 3 frames
    const merged: Array<{ timeSec: number; prob: number }> = [];
    for (const p of rawPeaks) {
      const prev = merged[merged.length - 1];
      const timeSec = p.frame / fps;
      if (prev && timeSec - prev.timeSec <= halfWin / fps + 1e-6) {
        if (p.prob > prev.prob) {
          prev.timeSec = timeSec;
          prev.prob = p.prob;
        }
      } else {
        merged.push({ timeSec, prob: p.prob });
      }
    }
    return merged;
  };

  const beatPeaks = pickPeaks(beatLogits);
  const downbeatPeaks = pickPeaks(downbeatLogits);

  const beatsSec = beatPeaks.map((p) => Math.round(p.timeSec * 1000) / 1000);

  // Snap each downbeat to the nearest detected beat (matching Beat This minimal postprocessor)
  const downbeatSet = new Set<number>();
  if (beatsSec.length > 0) {
    for (const db of downbeatPeaks) {
      let bestBeat = beatsSec[0];
      let bestDist = Math.abs(db.timeSec - bestBeat);
      for (let i = 1; i < beatsSec.length; i += 1) {
        const d = Math.abs(db.timeSec - beatsSec[i]);
        if (d < bestDist) {
          bestDist = d;
          bestBeat = beatsSec[i];
        }
      }
      if (bestDist <= 0.14) {
        downbeatSet.add(bestBeat);
      }
    }
  }
  const downbeatsSec = Array.from(downbeatSet).sort((a, b) => a - b);

  if (beatsSec.length < 2) {
    return {
      beatsSec,
      downbeatsSec,
      estimatedBpm: null,
      confidence: 0,
    };
  }

  // Median inter-beat interval -> BPM
  const ibis: number[] = [];
  for (let i = 1; i < beatsSec.length; i += 1) {
    const dt = beatsSec[i] - beatsSec[i - 1];
    if (dt >= 0.2 && dt <= 2.0) {
      ibis.push(dt);
    }
  }

  if (ibis.length === 0) {
    return {
      beatsSec,
      downbeatsSec,
      estimatedBpm: null,
      confidence: 0,
    };
  }

  const sortedIbis = [...ibis].sort((a, b) => a - b);
  const mid = sortedIbis.length >> 1;
  const medianIbi =
    sortedIbis.length % 2 === 1
      ? sortedIbis[mid]
      : 0.5 * (sortedIbis[mid - 1] + sortedIbis[mid]);

  const rawBpm = 60 / medianIbi;
  const estimatedBpm = Math.round(rawBpm);

  // Beat confidence combines mean peak probability, regularity (MAD/median), and beat count
  const meanProb =
    beatPeaks.reduce((sum, p) => sum + p.prob, 0) / Math.max(1, beatPeaks.length);

  const absDevs = ibis.map((d) => Math.abs(d - medianIbi)).sort((a, b) => a - b);
  const mad = absDevs[absDevs.length >> 1];
  const relSpread = medianIbi > 0 ? mad / medianIbi : 1;
  const regularity = Math.max(0, Math.min(1, 1 - relSpread * 4));
  const countFactor = Math.min(1, beatsSec.length / 4);
  const confidence = Math.round(meanProb * regularity * countFactor * 1000) / 1000;

  return applyNaturalTempoPrior({
    beatsSec,
    downbeatsSec,
    estimatedBpm,
    confidence,
  });
}
