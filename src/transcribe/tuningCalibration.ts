import type { RawNoteCandidate } from './engine/types';
import { isBassInstrument, type TranscribeInstrument } from './tunings';

export const MAX_TUNING_CALIBRATION_CENTS = 45;
export const MIN_TUNING_CALIBRATION_DEADBAND_CENTS = 6;
export const MIN_TUNING_COHERENCE = 0.25;

const CALIBRATION_FFT_SIZE = 4096;
const CALIBRATION_LOW_BASS_FFT_SIZE = 8192; // 2.69 Hz bin spacing at 22,050 Hz resolves low B0 (30.87 Hz) cleanly
const CALIBRATION_MAX_WINDOWS = 24;
const CALIBRATION_MIN_FREQ_HZ = 110; // A2 (guitar)
const CALIBRATION_MAX_FREQ_HZ = 1800; // ~A6
export const CALIBRATION_BASS_MIN_FREQ_HZ = 40; // ~E1 (41.2 Hz) & Drop D1
export const CALIBRATION_BASS5_MIN_FREQ_HZ = 30; // ~B0 (30.87 Hz) 5-string bass floor
export const CALIBRATION_BASS_MAX_FREQ_HZ = 880; // A5
const CALIBRATION_MIN_RMS = 0.002;
const CALIBRATION_PEAK_REL_FLOOR = 0.12;
const CALIBRATION_MAX_PEAKS_PER_WINDOW = 8;

export interface TuningCalibrationOptions {
  instrument?: TranscribeInstrument;
  minFreqHz?: number;
  maxFreqHz?: number;
}

interface CalibrationFftWorkspace {
  n: number;
  bitRev: Uint16Array;
  cosTable: Float32Array;
  sinTable: Float32Array;
  hann: Float32Array;
  re: Float32Array;
  im: Float32Array;
  mag: Float32Array;
}

const cachedWorkspaces = new Map<number, CalibrationFftWorkspace>();

function getCalibrationWorkspace(n: number = CALIBRATION_FFT_SIZE): CalibrationFftWorkspace {
  const existing = cachedWorkspaces.get(n);
  if (existing) return existing;

  const bits = Math.round(Math.log2(n));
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

  const hann = new Float32Array(n);
  for (let i = 0; i < n; i += 1) {
    hann[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / n));
  }

  const ws: CalibrationFftWorkspace = {
    n,
    bitRev,
    cosTable,
    sinTable,
    hann,
    re: new Float32Array(n),
    im: new Float32Array(n),
    mag: new Float32Array(half + 1),
  };
  cachedWorkspaces.set(n, ws);
  return ws;
}

function fftInPlace(ws: CalibrationFftWorkspace): void {
  const n = ws.n;
  const { bitRev, cosTable, sinTable, re, im } = ws;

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

export function clampTuningOffsetCents(rawCents: number): number {
  if (!Number.isFinite(rawCents)) return 0;
  if (Math.abs(rawCents) < MIN_TUNING_CALIBRATION_DEADBAND_CENTS) {
    return 0;
  }
  const clamped = Math.max(
    -MAX_TUNING_CALIBRATION_CENTS,
    Math.min(MAX_TUNING_CALIBRATION_CENTS, rawCents),
  );
  return Math.round(clamped * 10) / 10;
}

/**
 * Fast pure-TS pre-pass (~3 ms) that estimates global pitch offset from A440
 * (clamped strictly within `±45 cents`, with a `±6 cent` in-tune deadband)
 * using 4096-point Hann-windowed FFT parabolic peak interpolation and a
 * power-weighted circular mean across active audio windows.
 *
 * Returns negative cents when the recording is flat (e.g. `-35` means 35 cents flat)
 * and positive cents when sharp (`+30` means 30 cents sharp).
 */
export function estimateTuningOffsetCents(
  pcm: Float32Array,
  sampleRate = 22050,
  options?: TuningCalibrationOptions,
): number {
  if (pcm.length < 512 || !Number.isFinite(sampleRate) || sampleRate <= 0) {
    return 0;
  }

  const minFreqHz =
    options?.minFreqHz ??
    (options?.instrument === 'bass-5'
      ? CALIBRATION_BASS5_MIN_FREQ_HZ
      : options?.instrument === 'bass-4'
        ? CALIBRATION_BASS_MIN_FREQ_HZ
        : CALIBRATION_MIN_FREQ_HZ);
  const maxFreqHz =
    options?.maxFreqHz ??
    (options?.instrument && isBassInstrument(options.instrument)
      ? CALIBRATION_BASS_MAX_FREQ_HZ
      : CALIBRATION_MAX_FREQ_HZ);
  const fftSize =
    minFreqHz < CALIBRATION_BASS_MIN_FREQ_HZ && pcm.length >= CALIBRATION_LOW_BASS_FFT_SIZE
      ? CALIBRATION_LOW_BASS_FFT_SIZE
      : CALIBRATION_FFT_SIZE;
  const ws = getCalibrationWorkspace(fftSize);
  const n = ws.n;
  const half = n >> 1;
  const binHz = sampleRate / n;
  const kMin = Math.max(2, Math.floor(minFreqHz / binHz));
  const kMax = Math.min(half - 2, Math.floor(maxFreqHz / binHz));
  if (kMax <= kMin) return 0;

  const starts: number[] = [];
  if (pcm.length <= n) {
    starts.push(0);
  } else {
    const maxStart = pcm.length - n;
    const count = Math.min(CALIBRATION_MAX_WINDOWS, Math.max(1, Math.floor(pcm.length / n)));
    if (count === 1) {
      starts.push(Math.floor(maxStart / 2));
    } else {
      for (let i = 0; i < count; i += 1) {
        starts.push(Math.floor((i * maxStart) / (count - 1)));
      }
    }
  }

  let sumCos = 0;
  let sumSin = 0;
  let sumWeight = 0;
  let peakCount = 0;

  const { hann, re, im, mag } = ws;

  for (const start of starts) {
    let sumSq = 0;
    const available = Math.min(n, pcm.length - start);
    for (let i = 0; i < available; i += 1) {
      const s = pcm[start + i];
      sumSq += s * s;
      re[i] = s * hann[i];
      im[i] = 0;
    }
    for (let i = available; i < n; i += 1) {
      re[i] = 0;
      im[i] = 0;
    }

    const rms = Math.sqrt(sumSq / Math.max(1, available));
    if (rms < CALIBRATION_MIN_RMS) continue;

    fftInPlace(ws);

    let maxMag = 0;
    for (let k = kMin - 1; k <= kMax + 1; k += 1) {
      const m = Math.hypot(re[k], im[k]);
      mag[k] = m;
      if (k >= kMin && k <= kMax && m > maxMag) {
        maxMag = m;
      }
    }
    if (maxMag <= 1e-6) continue;

    const minPeakMag = maxMag * CALIBRATION_PEAK_REL_FLOOR;
    const framePeaks: Array<{ k: number; m: number }> = [];
    for (let k = kMin; k <= kMax; k += 1) {
      const m = mag[k];
      if (m >= minPeakMag && m > mag[k - 1] && m >= mag[k + 1]) {
        framePeaks.push({ k, m });
      }
    }

    if (framePeaks.length === 0) continue;
    framePeaks.sort((a, b) => b.m - a.m);
    const keep = Math.min(CALIBRATION_MAX_PEAKS_PER_WINDOW, framePeaks.length);

    for (let p = 0; p < keep; p += 1) {
      const { k, m } = framePeaks[p];
      const a = Math.log(Math.max(1e-12, mag[k - 1]));
      const b = Math.log(Math.max(1e-12, m));
      const c = Math.log(Math.max(1e-12, mag[k + 1]));
      const denom = a - 2 * b + c;
      const delta =
        Math.abs(denom) > 1e-12 ? Math.max(-0.5, Math.min(0.5, (0.5 * (a - c)) / denom)) : 0;

      const freqHz = (k + delta) * binHz;
      if (freqHz <= 0) continue;

      const midi = 69 + 12 * Math.log2(freqHz / 440);
      const fracSemitone = midi - Math.round(midi); // in [-0.5, +0.5]
      const angle = 2 * Math.PI * fracSemitone;
      const weight = m * m;

      sumCos += weight * Math.cos(angle);
      sumSin += weight * Math.sin(angle);
      sumWeight += weight;
      peakCount += 1;
    }
  }

  if (sumWeight <= 0 || peakCount < 2) {
    return 0;
  }

  const coherence = Math.hypot(sumCos, sumSin) / sumWeight;
  if (coherence < MIN_TUNING_COHERENCE) {
    return 0;
  }

  const meanAngle = Math.atan2(sumSin, sumCos);
  const rawCents = (meanAngle / (2 * Math.PI)) * 100;
  return clampTuningOffsetCents(rawCents);
}

/**
 * Returns the linear resampling speed factor `r = 2^(-offsetCents / 1200)` that shifts
 * a recording detuned by `offsetCents` cleanly back onto A440.
 *
 * Example: a guitar `-35 cents` flat returns `r ≈ 1.02042` (plays 2.04% faster -> +35 cents).
 */
export function getPitchCalibrationRate(offsetCents: number): number {
  const safe = clampTuningOffsetCents(offsetCents);
  if (safe === 0) return 1;
  return Math.pow(2, -safe / 1200);
}

export interface StreamingPcmResampler {
  process(chunk: Float32Array, isFinal: boolean): Float32Array;
}

/**
 * Stateful streaming linear-interpolation resampler with flat memory footprint
 * (zero full-track PCM copy inside the transcription worker).
 * Produces exact sample-for-sample parity with single-buffer resampling.
 */
export function createStreamingPcmResampler(rate: number): StreamingPcmResampler {
  const safeRate = Number.isFinite(rate) && rate > 0 ? rate : 1;
  let hasPrev = false;
  let prevSample = 0;
  let totalReceived = 0;
  let nextGlobalPos = 0;

  return {
    process(chunk: Float32Array, isFinal: boolean): Float32Array {
      if (Math.abs(safeRate - 1) < 1e-7) {
        totalReceived += chunk.length;
        return chunk;
      }

      const chunkStart = totalReceived;
      const chunkLen = chunk.length;
      const chunkEnd = chunkStart + chunkLen;

      if (chunkLen === 0) {
        if (isFinal && hasPrev && nextGlobalPos <= chunkEnd - 1 + 1e-9) {
          const out = new Float32Array(1);
          out[0] = prevSample;
          nextGlobalPos += safeRate;
          return out;
        }
        return new Float32Array(0);
      }

      const maxPos = isFinal ? chunkEnd - 1 : chunkEnd - 1 - 1e-9;
      if (nextGlobalPos > maxPos) {
        prevSample = chunk[chunkLen - 1];
        hasPrev = true;
        totalReceived = chunkEnd;
        return new Float32Array(0);
      }

      const count = Math.floor((maxPos - nextGlobalPos) / safeRate) + 1;
      const out = new Float32Array(Math.max(0, count));
      let outIdx = 0;

      while (nextGlobalPos <= maxPos && outIdx < out.length) {
        const i0 = Math.floor(nextGlobalPos);
        const frac = nextGlobalPos - i0;
        const i1 = Math.min(chunkEnd - 1, i0 + 1);

        const s0 =
          i0 < chunkStart
            ? prevSample
            : chunk[Math.min(chunkLen - 1, i0 - chunkStart)];
        const s1 =
          i1 < chunkStart
            ? prevSample
            : chunk[Math.min(chunkLen - 1, i1 - chunkStart)];

        out[outIdx] = s0 + (s1 - s0) * frac;
        outIdx += 1;
        nextGlobalPos += safeRate;
      }

      prevSample = chunk[chunkLen - 1];
      hasPrev = true;
      totalReceived = chunkEnd;

      return outIdx === out.length ? out : out.subarray(0, outIdx);
    },
  };
}

/**
 * Convenience single-buffer wrapper for pitch-calibrating mono PCM by `offsetCents`.
 */
export function resamplePcmForPitchCalibration(
  pcm: Float32Array,
  offsetCents: number,
): Float32Array {
  const rate = getPitchCalibrationRate(offsetCents);
  if (rate === 1 || pcm.length === 0) {
    return pcm;
  }
  const resampler = createStreamingPcmResampler(rate);
  return resampler.process(pcm, true);
}

/**
 * Restores note timestamps back to untouched original-audio wall-clock seconds
 * after running pitch-calibrated inference at speed factor `rate`.
 */
export function scaleNoteTimestampsByRate(
  notes: readonly RawNoteCandidate[],
  rate: number,
  maxDurationSec: number,
): RawNoteCandidate[] {
  if (Math.abs(rate - 1) < 1e-7 || notes.length === 0) {
    return [...notes];
  }
  const ceiling = Number.isFinite(maxDurationSec) && maxDurationSec > 0 ? maxDurationSec : Infinity;

  return notes.map((n) => {
    const startSec = Math.max(0, Math.min(ceiling, n.startSec * rate));
    const endSec = Math.max(startSec + 0.01, Math.min(ceiling, n.endSec * rate));
    return {
      ...n,
      startSec: Math.round(startSec * 10000) / 10000,
      endSec: Math.round(endSec * 10000) / 10000,
    };
  });
}

/**
 * Pure-TS fallback pre-pass on raw detections when fractional `midiPitch` or systematic
 * `pitchBends` drift is present without raw PCM calibration. Estimates global tuning bias
 * (clamped within `±45 cents`, `±6 cent` deadband) and snaps pitches cleanly onto semitones.
 */
export function compensateRawNoteTuningDrift(
  notes: readonly RawNoteCandidate[],
): { notes: RawNoteCandidate[]; estimatedOffsetCents: number } {
  if (notes.length === 0) {
    return { notes: [], estimatedOffsetCents: 0 };
  }

  let sumCos = 0;
  let sumSin = 0;
  let sumW = 0;
  let sampleCount = 0;

  for (const n of notes) {
    if (!Number.isFinite(n.midiPitch)) continue;
    let frac = n.midiPitch - Math.round(n.midiPitch);
    if (Math.abs(frac) < 1e-4 && n.pitchBends && n.pitchBends.length > 0) {
      const sorted = [...n.pitchBends].sort((a, b) => a - b);
      const med = sorted[sorted.length >> 1];
      if (Number.isFinite(med) && Math.abs(med) <= 0.5) {
        frac = med;
      }
    }
    if (Math.abs(frac) < 1e-4) continue;
    const w = Math.max(0.1, Number.isFinite(n.confidence) ? n.confidence : 0.5);
    const angle = 2 * Math.PI * frac;
    sumCos += w * Math.cos(angle);
    sumSin += w * Math.sin(angle);
    sumW += w;
    sampleCount += 1;
  }

  if (sumW <= 0 || sampleCount < 2) {
    return { notes: [...notes], estimatedOffsetCents: 0 };
  }

  const coherence = Math.hypot(sumCos, sumSin) / sumW;
  if (coherence < MIN_TUNING_COHERENCE) {
    return { notes: [...notes], estimatedOffsetCents: 0 };
  }

  const rawCents = (Math.atan2(sumSin, sumCos) / (2 * Math.PI)) * 100;
  const offsetCents = clampTuningOffsetCents(rawCents);
  if (offsetCents === 0) {
    return { notes: [...notes], estimatedOffsetCents: 0 };
  }

  const shiftSemitones = offsetCents / 100;
  const adjusted = notes.map((n) => {
    let basePitch = n.midiPitch;
    if (Math.abs(basePitch - Math.round(basePitch)) < 1e-4 && n.pitchBends && n.pitchBends.length > 0) {
      const sorted = [...n.pitchBends].sort((a, b) => a - b);
      const med = sorted[sorted.length >> 1];
      if (Number.isFinite(med) && Math.abs(med) <= 0.5) {
        basePitch += med;
      }
    }
    return {
      ...n,
      midiPitch: Math.round(basePitch - shiftSemitones),
    };
  });

  return { notes: adjusted, estimatedOffsetCents: offsetCents };
}
