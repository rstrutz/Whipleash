import { radix2FftInPlace } from './stemDsp';

/**
 * Pure-TS `< 10 ms` room-reverb estimator (Lock `3D-1`).
 *
 * Inspects onset-triggered early-to-late energy ratios (`[0..45 ms]` vs `[90..280 ms]`)
 * in the `500–5500 Hz` reflection band alongside a late-tail spectral-flatness & decay
 * guard so live-room / reverberant recordings reliably trigger De-Reverb on `T2`/`T3`
 * WebGPU while dry studio tracks and clean sustained piano/synth chords stay `isWet: false`.
 */

export interface RoomReverbEstimate {
  readonly isWet: boolean;
  /** Normalized wetness confidence score in `[0..1]`. */
  readonly score: number;
  /** Median Early-to-Late ratio in dB (lower/negative = wetter room tail). */
  readonly earlyToLateDb: number;
  /** Median spectral flatness of the late tail (`0` = pure tonal chord, `1` = diffuse noise/reverb). */
  readonly tailFlatness: number;
  readonly transientCount: number;
  readonly elapsedMs: number;
}

export interface RoomReverbEstimatorOptions {
  /** Max seconds analyzed from the highest-energy active window (default `8.0 s` for `< 10 ms`). */
  maxAnalysisSec?: number;
  /** Score threshold above which audio is classified as wet/reverberant (default `0.55`). */
  wetScoreThreshold?: number;
}

const BANDPASS_LOW_HZ = 500;
const BANDPASS_HIGH_HZ = 5500;
const FRAME_SEC = 0.01; // 10 ms frames
const FLATNESS_FFT_SIZE = 256;

function makeHighPassBiquad(cutoffHz: number, sr: number) {
  const w0 = (2 * Math.PI * Math.min(cutoffHz, sr * 0.45)) / sr;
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

function makeLowPassBiquad(cutoffHz: number, sr: number) {
  const w0 = (2 * Math.PI * Math.min(cutoffHz, sr * 0.45)) / sr;
  const cosW0 = Math.cos(w0);
  const sinW0 = Math.sin(w0);
  const alpha = sinW0 / (2 * Math.SQRT1_2);
  const a0 = 1 + alpha;
  return {
    b0: ((1 - cosW0) * 0.5) / a0,
    b1: (1 - cosW0) / a0,
    b2: ((1 - cosW0) * 0.5) / a0,
    a1: (-2 * cosW0) / a0,
    a2: (1 - alpha) / a0,
  };
}

const hann256 = (() => {
  const w = new Float32Array(FLATNESS_FFT_SIZE);
  for (let i = 0; i < FLATNESS_FFT_SIZE; i += 1) {
    w[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / FLATNESS_FFT_SIZE));
  }
  return w;
})();

function medianOf(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 === 1 ? sorted[mid] : 0.5 * (sorted[mid - 1] + sorted[mid]);
}

/**
 * Measures spectral flatness (Wiener entropy: geometric mean / arithmetic mean of power spectrum)
 * over `500..5500 Hz` on a 256-sample window inside the late decay tail.
 * Pure sustained harmonic chords (piano/synth pads) score `< 0.12`; diffuse room reverb scores higher.
 */
function computeTailSpectralFlatness(
  signal: Float32Array,
  centerSample: number,
  effectiveSr: number,
  reBuf: Float32Array,
  imBuf: Float32Array,
): number {
  const half = FLATNESS_FFT_SIZE >> 1;
  const start = Math.max(0, Math.min(signal.length - FLATNESS_FFT_SIZE, centerSample - half));
  if (start < 0 || start + FLATNESS_FFT_SIZE > signal.length) return 0;

  for (let i = 0; i < FLATNESS_FFT_SIZE; i += 1) {
    reBuf[i] = signal[start + i] * hann256[i];
    imBuf[i] = 0;
  }
  radix2FftInPlace(reBuf, imBuf);

  const binHz = effectiveSr / FLATNESS_FFT_SIZE;
  const kMin = Math.max(1, Math.floor(BANDPASS_LOW_HZ / binHz));
  const kMax = Math.min(half - 1, Math.ceil(BANDPASS_HIGH_HZ / binHz));
  if (kMax <= kMin) return 0;

  let logSum = 0;
  let linSum = 0;
  let count = 0;
  const eps = 1e-12;

  for (let k = kMin; k <= kMax; k += 1) {
    const magSq = reBuf[k] * reBuf[k] + imBuf[k] * imBuf[k] + eps;
    logSum += Math.log(magSq);
    linSum += magSq;
    count += 1;
  }

  if (count === 0 || linSum <= eps * count * 10) return 0;
  const geomMean = Math.exp(logSum / count);
  const arithMean = linSum / count;
  return Math.max(0, Math.min(1, geomMean / Math.max(eps, arithMean)));
}

/**
 * Estimates whether an audio clip contains audible room reverberation in `< 10 ms`.
 */
export function estimateRoomReverb(
  pcm: Float32Array,
  sampleRate: number,
  options?: RoomReverbEstimatorOptions,
): RoomReverbEstimate {
  const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const safeSr = Number.isFinite(sampleRate) && sampleRate >= 8000 ? sampleRate : 22050;
  const maxSec = options?.maxAnalysisSec ?? 8.0;
  const wetThreshold = options?.wetScoreThreshold ?? 0.55;

  const done = (
    isWet: boolean,
    score: number,
    earlyToLateDb: number,
    tailFlatness: number,
    transientCount: number,
  ): RoomReverbEstimate => {
    const t1 = typeof performance !== 'undefined' ? performance.now() : Date.now();
    return {
      isWet,
      score: Math.round(Math.max(0, Math.min(1, score)) * 1000) / 1000,
      earlyToLateDb: Math.round(earlyToLateDb * 100) / 100,
      tailFlatness: Math.round(tailFlatness * 1000) / 1000,
      transientCount,
      elapsedMs: Math.max(0, Math.round((t1 - t0) * 100) / 100),
    };
  };

  if (pcm.length < Math.round(safeSr * 0.45)) {
    return done(false, 0, 30, 0, 0);
  }

  // Decimate 44.1/48 kHz inputs by 2x (stride 2) to stay well under < 5 ms while keeping up to ~11 kHz
  const stride = safeSr >= 40000 ? 2 : 1;
  const effSr = safeSr / stride;
  const totalEffSamples = Math.floor(pcm.length / stride);
  const maxEffSamples = Math.min(totalEffSamples, Math.round(maxSec * effSr));

  // Choose highest-energy contiguous window of length `maxEffSamples` if clip is longer than maxSec
  let startEff = 0;
  if (totalEffSamples > maxEffSamples) {
    const stepBlock = Math.max(1, Math.round(effSr * 0.5));
    let bestEnergy = -1;
    for (let pos = 0; pos + maxEffSamples <= totalEffSamples; pos += stepBlock) {
      let e = 0;
      const probeStep = Math.max(1, Math.floor(maxEffSamples / 512));
      for (let i = 0; i < maxEffSamples; i += probeStep) {
        const s = pcm[(pos + i) * stride];
        e += s * s;
      }
      if (e > bestEnergy) {
        bestEnergy = e;
        startEff = pos;
      }
    }
  }

  // Bandpass filter (500 Hz HPF -> 5500 Hz LPF) into compact working buffer
  const hp = makeHighPassBiquad(BANDPASS_LOW_HZ, effSr);
  const lp = makeLowPassBiquad(BANDPASS_HIGH_HZ, effSr);
  const filtered = new Float32Array(maxEffSamples);

  let hx1 = 0;
  let hx2 = 0;
  let hy1 = 0;
  let hy2 = 0;
  let lx1 = 0;
  let lx2 = 0;
  let ly1 = 0;
  let ly2 = 0;

  let globalSqSum = 0;
  for (let i = 0; i < maxEffSamples; i += 1) {
    const raw = pcm[(startEff + i) * stride];
    const x0 = Number.isFinite(raw) ? raw : 0;
    const h0 = hp.b0 * x0 + hp.b1 * hx1 + hp.b2 * hx2 - hp.a1 * hy1 - hp.a2 * hy2;
    hx2 = hx1;
    hx1 = x0;
    hy2 = hy1;
    hy1 = h0;

    const l0 = lp.b0 * h0 + lp.b1 * lx1 + lp.b2 * lx2 - lp.a1 * ly1 - lp.a2 * ly2;
    lx2 = lx1;
    lx1 = h0;
    ly2 = ly1;
    ly1 = l0;

    filtered[i] = l0;
    globalSqSum += l0 * l0;
  }

  const globalRms = Math.sqrt(globalSqSum / Math.max(1, maxEffSamples));
  if (globalRms < 1e-4) {
    return done(false, 0, 30, 0, 0);
  }

  // Compute 10 ms frame RMS envelope
  const frameSamples = Math.max(32, Math.round(FRAME_SEC * effSr));
  const numFrames = Math.floor(maxEffSamples / frameSamples);
  if (numFrames < 35) {
    return done(false, 0, 30, 0, 0);
  }

  const frameRms = new Float32Array(numFrames);
  let peakRms = 0;
  for (let f = 0; f < numFrames; f += 1) {
    const off = f * frameSamples;
    let sq = 0;
    for (let i = 0; i < frameSamples; i += 1) {
      const v = filtered[off + i];
      sq += v * v;
    }
    const r = Math.sqrt(sq / frameSamples);
    frameRms[f] = r;
    if (r > peakRms) peakRms = r;
  }

  if (peakRms < 1e-4) {
    return done(false, 0, 30, 0, 0);
  }

  // Detect sharp transient attacks (local max over +/-20 ms, >= 20% peak, >= 6 dB jump over pre-onset)
  const peaks: number[] = [];
  const minPeakRms = peakRms * 0.2;
  const minGapFrames = 14; // >= 140 ms between analyzed transients

  for (let f = 3; f < numFrames - 18; f += 1) {
    const val = frameRms[f];
    if (val < minPeakRms) continue;

    if (
      val < frameRms[f - 1] ||
      val < frameRms[f - 2] ||
      val <= frameRms[f + 1] ||
      val < frameRms[f + 2]
    ) {
      continue;
    }

    const preMin = Math.min(frameRms[f - 1], frameRms[f - 2], frameRms[f - 3]);
    if (val < preMin * 2.0) continue; // Requires >= 6 dB sharp attack jump

    const prev = peaks[peaks.length - 1];
    if (prev !== undefined && f - prev < minGapFrames) {
      if (val > frameRms[prev]) {
        peaks[peaks.length - 1] = f;
      }
      continue;
    }

    peaks.push(f);
    if (peaks.length >= 40) break;
  }

  // Non-transient sustained pads / bowed strings have < 2 sharp transients -> dry
  if (peaks.length < 2) {
    return done(false, 0, 24, 0, peaks.length);
  }

  const reBuf = new Float32Array(FLATNESS_FFT_SIZE);
  const imBuf = new Float32Array(FLATNESS_FFT_SIZE);
  const earlyToLateDbs: number[] = [];
  const flatnesses: number[] = [];
  const decaySlopes: number[] = [];

  for (let i = 0; i < peaks.length; i += 1) {
    const p = peaks[i];
    const nextP = i + 1 < peaks.length ? peaks[i + 1] : numFrames;
    const tailLimit = Math.min(numFrames, p + 28, nextP - 2);
    const tailStart = p + 9; // +90 ms after attack
    if (tailLimit - tailStart < 6) continue; // Need at least 60 ms unobstructed tail

    let earlySq = 0;
    let earlyN = 0;
    const earlyEnd = Math.min(numFrames, p + 4); // [0..40 ms]
    for (let f = p; f < earlyEnd; f += 1) {
      earlySq += frameRms[f] * frameRms[f];
      earlyN += 1;
    }

    let lateSq = 0;
    let lateN = 0;
    let midLateSq = 0;
    let midLateN = 0;
    let farLateSq = 0;
    let farLateN = 0;
    const midSplit = tailStart + Math.floor((tailLimit - tailStart) / 2);

    for (let f = tailStart; f < tailLimit; f += 1) {
      const e = frameRms[f] * frameRms[f];
      lateSq += e;
      lateN += 1;
      if (f < midSplit) {
        midLateSq += e;
        midLateN += 1;
      } else {
        farLateSq += e;
        farLateN += 1;
      }
    }

    const earlyMean = earlyN > 0 ? earlySq / earlyN : 0;
    const lateMean = lateN > 0 ? lateSq / lateN : 0;
    if (earlyMean <= 1e-10) continue;

    const ratioDb = 10 * Math.log10((earlyMean + 1e-12) / (lateMean + 1e-12));
    earlyToLateDbs.push(ratioDb);

    // Measure diffuse spectral flatness at ~130 ms into the tail
    const flatnessFrame = Math.min(tailLimit - 1, p + 13);
    const flatnessCenter = flatnessFrame * frameSamples + (frameSamples >> 1);
    const flat = computeTailSpectralFlatness(filtered, flatnessCenter, effSr, reBuf, imBuf);
    flatnesses.push(flat);

    // Real room reverb decays monotonically (midLate > farLate), whereas steady pads stay flat
    const midMean = midLateN > 0 ? midLateSq / midLateN : 0;
    const farMean = farLateN > 0 ? farLateSq / farLateN : 0;
    const decayDb = 10 * Math.log10((midMean + 1e-12) / (farMean + 1e-12));
    decaySlopes.push(decayDb);
  }

  if (earlyToLateDbs.length < 2) {
    return done(false, 0, 24, 0, peaks.length);
  }

  const medEarlyToLateDb = medianOf(earlyToLateDbs);
  const medFlatness = medianOf(flatnesses);
  const medDecayDb = medianOf(decaySlopes);

  // Scoring:
  // 1. Dry clicks/drums have earlyToLateDb >= 18..40 dB -> energyScore ~ 0.
  //    Wet live-room recordings have substantial late tail (earlyToLateDb ~ 1..15 dB).
  const energyScore =
    medEarlyToLateDb >= 17
      ? 0
      : medEarlyToLateDb <= 3
        ? 1
        : (17 - medEarlyToLateDb) / 14;

  // 2. Clean sustained piano/synth chords have spiky harmonic spectra (flatness < 0.08).
  //    Room reflections are spectrally diffuse (flatness >= 0.14).
  const flatnessScore =
    medFlatness <= 0.07
      ? 0
      : medFlatness >= 0.24
        ? 1
        : (medFlatness - 0.07) / 0.17;

  // 3. Reverberant tails decay naturally (> 0.4 dB drop across [90..280 ms]);
  //    flat constant-amplitude synth drones/pads show ~0 dB or negative decay.
  const decayScore =
    medDecayDb < 0.25
      ? 0.2
      : medDecayDb >= 1.5
        ? 1
        : 0.2 + 0.8 * ((medDecayDb - 0.25) / 1.25);

  const combinedScore = energyScore * (0.35 + 0.65 * flatnessScore) * decayScore;
  const isWet =
    medEarlyToLateDb < 16.5 &&
    medFlatness >= 0.095 &&
    combinedScore >= wetThreshold;

  return done(isWet, combinedScore, medEarlyToLateDb, medFlatness, earlyToLateDbs.length);
}
