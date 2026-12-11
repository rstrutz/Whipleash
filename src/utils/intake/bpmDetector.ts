export const BPM_DETECT_MAX_BYTES = 25 * 1024 * 1024; // 25 MB iOS OOM guard
export const BPM_MIN = 30;
export const BPM_MAX = 300;

export interface BpmDetectionResult {
  bpm: number;
  confidence: number;
}

/**
 * Adjusts a detected BPM by half-time (`÷2`) or double-time (`×2`), returning
 * null if the adjusted value would fall outside V2's 30–300 BPM contract.
 */
export function adjustBpmOctave(bpm: number, factor: 0.5 | 2): number | null {
  if (!Number.isFinite(bpm)) return null;
  const next = Math.round(bpm * factor);
  if (next < BPM_MIN || next > BPM_MAX) return null;
  return next;
}

/**
 * Fast, deterministic pure-TS local onset-detection BPM estimator over mono PCM samples.
 * Analyzes up to a 60s centered segment via low-band + broadband energy-flux onset envelope
 * and unbiased autocorrelation with a gentle perceptual tempo prior.
 */
export function detectBpmFromPcm(
  samples: Float32Array,
  sampleRate: number,
): BpmDetectionResult | null {
  if (!samples.length || !Number.isFinite(sampleRate) || sampleRate < 8000) {
    return null;
  }

  const totalSec = samples.length / sampleRate;
  if (totalSec < 2.5) return null;

  // Analyze at most 60 seconds, skipping quiet intros on longer tracks
  const maxWindowSamples = Math.floor(sampleRate * 60);
  let startSample = 0;
  let endSample = samples.length;
  if (samples.length > maxWindowSamples) {
    startSample = Math.floor(samples.length * 0.15);
    endSample = Math.min(samples.length, startSample + maxWindowSamples);
  }

  const segmentLen = endSample - startSample;
  const hopSize = Math.max(128, Math.round(sampleRate / 86)); // ~86.1 frames/sec
  const frameCount = Math.floor(segmentLen / hopSize);
  if (frameCount < 160) return null;

  // Compute combined low-pass (~200 Hz kick/bass) + broadband energy per frame
  const energies = new Float32Array(frameCount);
  const rc = 1 / (2 * Math.PI * 200);
  const dt = 1 / sampleRate;
  const alpha = dt / (rc + dt);
  let lpState = 0;
  let maxEnergy = 0;

  for (let f = 0; f < frameCount; f += 1) {
    const base = startSample + f * hopSize;
    let sumLow = 0;
    let sumFull = 0;
    for (let i = 0; i < hopSize; i += 1) {
      const s = samples[base + i];
      lpState += alpha * (s - lpState);
      sumLow += lpState * lpState;
      sumFull += s * s;
    }
    const e = Math.sqrt(sumLow / hopSize) * 0.7 + Math.sqrt(sumFull / hopSize) * 0.3;
    energies[f] = e;
    if (e > maxEnergy) maxEnergy = e;
  }

  // Silence guard
  if (maxEnergy < 1e-4) return null;

  // Half-wave rectified onset flux minus local moving average (adaptive threshold)
  const flux = new Float32Array(frameCount);
  for (let f = 1; f < frameCount; f += 1) {
    const diff = energies[f] - energies[f - 1];
    flux[f] = diff > 0 ? diff : 0;
  }

  const avgRadius = 8;
  const onset = new Float32Array(frameCount);
  let onsetEnergy = 0;
  for (let f = 0; f < frameCount; f += 1) {
    const lo = Math.max(0, f - avgRadius);
    const hi = Math.min(frameCount - 1, f + avgRadius);
    let mean = 0;
    for (let j = lo; j <= hi; j += 1) mean += flux[j];
    mean /= hi - lo + 1;
    const val = flux[f] - mean;
    onset[f] = val > 0 ? val : 0;
    onsetEnergy += onset[f] * onset[f];
  }

  if (onsetEnergy < 1e-8) return null;

  const framesPerSec = sampleRate / hopSize;
  const minBpmSearch = 55;
  const maxBpmSearch = 200;
  const minLag = Math.max(4, Math.floor((60 * framesPerSec) / maxBpmSearch));
  const maxLag = Math.min(frameCount - 1, Math.ceil((60 * framesPerSec) / minBpmSearch));
  if (maxLag <= minLag) return null;

  const scores = new Float32Array(maxLag + 1);
  let bestLag = minLag;
  let bestWeightedScore = -Infinity;
  let rawMean = 0;
  let lagCount = 0;

  for (let lag = minLag; lag <= maxLag; lag += 1) {
    let sum = 0;
    const n = frameCount - lag;
    for (let i = 0; i < n; i += 1) {
      sum += onset[i] * onset[i + lag];
    }
    const corr = sum / n;
    scores[lag] = corr;
    rawMean += corr;
    lagCount += 1;

    // Gentle log-normal perceptual prior centered around 118 BPM to reduce 2x/0.5x ambiguity
    const candBpm = (60 * framesPerSec) / lag;
    const logDist = Math.log2(candBpm / 118);
    const prior = Math.exp(-0.5 * (logDist / 0.65) * (logDist / 0.65));
    // Mild harmonic reinforcement at 2*lag (half-time bar pulse)
    const harmonicBoost = lag * 2 < frameCount ? 1 : 0.95;
    const weighted = corr * (0.7 + 0.3 * prior) * harmonicBoost;

    if (weighted > bestWeightedScore) {
      bestWeightedScore = weighted;
      bestLag = lag;
    }
  }

  const avgCorr = lagCount > 0 ? rawMean / lagCount : 0;
  const peakCorr = scores[bestLag];
  if (peakCorr <= 0 || avgCorr <= 0) return null;

  const ratio = peakCorr / avgCorr;
  if (ratio < 1.35) return null;

  // Parabolic interpolation around peak lag for sub-frame BPM accuracy
  let refinedLag = bestLag;
  if (bestLag > minLag && bestLag < maxLag) {
    const y0 = scores[bestLag - 1];
    const y1 = scores[bestLag];
    const y2 = scores[bestLag + 1];
    const denom = y0 - 2 * y1 + y2;
    if (Math.abs(denom) > 1e-9) {
      const shift = 0.5 * ((y0 - y2) / denom);
      if (Number.isFinite(shift) && Math.abs(shift) <= 0.6) {
        refinedLag = bestLag + shift;
      }
    }
  }

  let bpm = Math.round((60 * framesPerSec) / refinedLag);
  while (bpm < 60 && bpm * 2 <= 180) bpm *= 2;
  while (bpm > 190 && Math.round(bpm / 2) >= 60) bpm = Math.round(bpm / 2);

  if (bpm < BPM_MIN || bpm > BPM_MAX) return null;

  return {
    bpm,
    confidence: Math.min(1, (ratio - 1) / 3),
  };
}

/**
 * Decodes an ArrayBuffer (`<= 25 MB` iOS OOM guard) via Web Audio and runs local
 * onset-detection BPM estimation. Always closes the AudioContext in `finally`.
 */
export async function detectBpmFromArrayBuffer(
  buffer: ArrayBuffer,
): Promise<BpmDetectionResult | null> {
  if (buffer.byteLength === 0 || buffer.byteLength > BPM_DETECT_MAX_BYTES) {
    return null;
  }

  const AudioCtxCtor =
    typeof window !== 'undefined'
      ? window.AudioContext ||
        (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
      : undefined;

  if (!AudioCtxCtor) return null;

  const ctx = new AudioCtxCtor();
  try {
    // Copy buffer so decodeAudioData detaching the ArrayBuffer never mutates caller storage
    const decoded = await ctx.decodeAudioData(buffer.slice(0));
    const len = decoded.length;
    if (len === 0) return null;

    let mono: Float32Array;
    if (decoded.numberOfChannels === 1) {
      mono = decoded.getChannelData(0);
    } else {
      const ch0 = decoded.getChannelData(0);
      const ch1 = decoded.getChannelData(1);
      mono = new Float32Array(len);
      for (let i = 0; i < len; i += 1) {
        mono[i] = (ch0[i] + ch1[i]) * 0.5;
      }
    }

    return detectBpmFromPcm(mono, decoded.sampleRate);
  } catch {
    return null;
  } finally {
    try {
      await ctx.close();
    } catch {
      // Ignore close errors
    }
  }
}
