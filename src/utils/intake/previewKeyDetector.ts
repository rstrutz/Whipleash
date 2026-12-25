// Krumhansl-Kessler (1990) major and minor pitch-class key profiles
const MAJOR_PROFILE = [
  6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88,
] as const;
const MINOR_PROFILE = [
  6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17,
] as const;

const MAJOR_KEY_LABELS = [
  'C',
  'Db',
  'D',
  'Eb',
  'E',
  'F',
  'F#',
  'G',
  'Ab',
  'A',
  'Bb',
  'B',
] as const;

const MINOR_KEY_LABELS = [
  'Cm',
  'C#m',
  'Dm',
  'Ebm',
  'Em',
  'Fm',
  'F#m',
  'Gm',
  'G#m',
  'Am',
  'Bbm',
  'Bm',
] as const;

export interface PreviewKeyDetectionResult {
  key: string;
  confidence: number;
}

function pearsonCorrelation(
  chroma: readonly number[],
  profile: readonly number[],
  tonicPc: number,
): number {
  let meanC = 0;
  let meanP = 0;
  for (let i = 0; i < 12; i += 1) {
    meanC += chroma[i];
    meanP += profile[i];
  }
  meanC /= 12;
  meanP /= 12;

  let num = 0;
  let denC = 0;
  let denP = 0;
  for (let i = 0; i < 12; i += 1) {
    const dc = chroma[(i + tonicPc) % 12] - meanC;
    const dp = profile[i] - meanP;
    num += dc * dp;
    denC += dc * dc;
    denP += dp * dp;
  }

  const denom = Math.sqrt(denC * denP);
  return denom > 1e-12 ? num / denom : 0;
}

/**
 * Lightweight, deterministic pure-TS local musical key estimator over mono PCM.
 * Downsamples to ~8 kHz, extracts Hann-windowed Goertzel chroma across MIDI 48..83 (C3..B5),
 * and correlates against Krumhansl-Kessler major/minor profiles. Returns `null` cleanly on
 * silence, short audio, or low-confidence/ambiguous signals.
 */
export function detectKeyFromPcm(
  samples: Float32Array,
  sampleRate: number,
): PreviewKeyDetectionResult | null {
  if (!samples.length || !Number.isFinite(sampleRate) || sampleRate < 8000) {
    return null;
  }

  const totalSec = samples.length / sampleRate;
  if (totalSec < 1.5) return null;

  // Analyze up to 24 seconds (skipping quiet intros on longer clips)
  const maxSamples = Math.floor(sampleRate * 24);
  let startSample = 0;
  let endSample = samples.length;
  if (samples.length > maxSamples) {
    startSample = Math.floor(samples.length * 0.1);
    endSample = Math.min(samples.length, startSample + maxSamples);
  }

  const segmentLen = endSample - startSample;
  const decimate = Math.max(1, Math.floor(sampleRate / 8000));
  const decimatedRate = sampleRate / decimate;
  const decimatedLen = Math.floor(segmentLen / decimate);
  if (decimatedLen < 1024) return null;

  const decimated = new Float32Array(decimatedLen);
  let sumSq = 0;
  for (let i = 0; i < decimatedLen; i += 1) {
    const base = startSample + i * decimate;
    let acc = 0;
    for (let k = 0; k < decimate; k += 1) {
      acc += samples[base + k];
    }
    const v = acc / decimate;
    decimated[i] = v;
    sumSq += v * v;
  }

  const rms = Math.sqrt(sumSq / decimatedLen);
  if (rms < 1e-4) return null;

  // ~250ms analysis window (~4 Hz bin width, cleanly separates semitones from C3 up)
  const windowSize = Math.min(decimatedLen, Math.max(1024, Math.round(decimatedRate * 0.25)));
  const maxFrames = 32;
  const maxStart = Math.max(0, decimatedLen - windowSize);
  const frameCount = maxStart === 0 ? 1 : Math.min(maxFrames, Math.max(1, Math.floor(decimatedLen / (windowSize * 0.5))));
  const frameStride = frameCount > 1 ? maxStart / (frameCount - 1) : 0;

  // Precompute Hann window
  const hann = new Float32Array(windowSize);
  const invNMinus1 = windowSize > 1 ? 1 / (windowSize - 1) : 0;
  for (let n = 0; n < windowSize; n += 1) {
    hann[n] = 0.5 * (1 - Math.cos(2 * Math.PI * n * invNMinus1));
  }

  // Precompute Goertzel coefficients for MIDI 48 (C3) .. MIDI 83 (B5)
  const minMidi = 48;
  const maxMidi = 83;
  const binCount = maxMidi - minMidi + 1;
  const binCos2 = new Float64Array(binCount);
  const binPc = new Uint8Array(binCount);
  for (let b = 0; b < binCount; b += 1) {
    const midi = minMidi + b;
    const freq = 440 * Math.pow(2, (midi - 69) / 12);
    const omega = (2 * Math.PI * freq) / decimatedRate;
    binCos2[b] = 2 * Math.cos(omega);
    binPc[b] = midi % 12;
  }

  const chroma = new Array<number>(12).fill(0);
  const windowed = new Float32Array(windowSize);

  for (let f = 0; f < frameCount; f += 1) {
    const offset = Math.floor(f * frameStride);
    let frameEnergy = 0;
    for (let n = 0; n < windowSize; n += 1) {
      const s = decimated[offset + n] * hann[n];
      windowed[n] = s;
      frameEnergy += s * s;
    }
    if (frameEnergy < 1e-7) continue;

    for (let b = 0; b < binCount; b += 1) {
      const coeff = binCos2[b];
      let s1 = 0;
      let s2 = 0;
      for (let n = 0; n < windowSize; n += 1) {
        const s0 = windowed[n] + coeff * s1 - s2;
        s2 = s1;
        s1 = s0;
      }
      const power = s1 * s1 + s2 * s2 - coeff * s1 * s2;
      if (power > 0) {
        chroma[binPc[b]] += Math.sqrt(power);
      }
    }
  }

  const chromaSum = chroma.reduce((a, b) => a + b, 0);
  if (chromaSum < 1e-6) return null;

  let bestKey = '';
  let bestR = -Infinity;
  let secondR = -Infinity;

  for (let pc = 0; pc < 12; pc += 1) {
    const majorR = pearsonCorrelation(chroma, MAJOR_PROFILE, pc);
    if (majorR > bestR) {
      secondR = bestR;
      bestR = majorR;
      bestKey = MAJOR_KEY_LABELS[pc];
    } else if (majorR > secondR) {
      secondR = majorR;
    }

    const minorR = pearsonCorrelation(chroma, MINOR_PROFILE, pc);
    if (minorR > bestR) {
      secondR = bestR;
      bestR = minorR;
      bestKey = MINOR_KEY_LABELS[pc];
    } else if (minorR > secondR) {
      secondR = minorR;
    }
  }

  // Conservative confidence gate to avoid noisy false guesses on percussive/atonal previews
  if (!bestKey || bestR < 0.52 || bestR - secondR < 0.03) {
    return null;
  }

  return {
    key: bestKey,
    confidence: Math.max(0, Math.min(1, bestR)),
  };
}
