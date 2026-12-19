/**
 * Pure-TS stereo 44.1 kHz stem separation DSP:
 * - Boundary-aware Hann overlap-add chunking (exact unity gain, exact output length)
 * - Precomputed-twiddle radix-2 FFT / IFFT (N = 4096)
 * - Exact upstream SCNet centered rectangular normalized STFT / single-stem iSTFT
 * - Anti-aliased 15-tap windowed-sinc 2x FIR stereo-to-mono decimation (44.1 kHz -> 22.05 kHz)
 * - Compact 16-bit stereo WAV encoder for pitch-preserving Stage 3 `<audio>` audition
 */

export const HTDEMUCS_SEGMENT_SAMPLES = 343_980; // 7.8s @ 44.1 kHz
export const HTDEMUCS_OVERLAP_SAMPLES = Math.floor(HTDEMUCS_SEGMENT_SAMPLES / 4); // 85,995 (25%)
export const HTDEMUCS_GUITAR_STEM_INDEX = 4; // [drums, bass, other, vocals, guitar, piano]
export const HTDEMUCS_NUM_STEMS = 6;

export const SCNET_SEGMENT_SAMPLES = 485_100; // 11.0s @ 44.1 kHz
export const SCNET_PADDING_SAMPLES = 1_300; // 485,100 + 1,300 = 486,400 -> 476 even frames
export const SCNET_PADDED_SAMPLES = SCNET_SEGMENT_SAMPLES + SCNET_PADDING_SAMPLES;
export const SCNET_N_FFT = 4096;
export const SCNET_HOP = 1024;
export const SCNET_N_FREQS = SCNET_N_FFT / 2 + 1; // 2049
export const SCNET_N_FRAMES = 476;
export const SCNET_OVERLAP_SAMPLES = Math.floor(SCNET_SEGMENT_SAMPLES / 4); // 121,275 (25%)
export const SCNET_BASS_STEM_INDEX = 1; // [drums, bass, other, vocals]

export interface OverlapAddChunkPlan {
  readonly index: number;
  readonly start: number;
  readonly copyLen: number;
  readonly fadeInSamples: number;
  readonly fadeOutSamples: number;
}

/**
 * Plans overlapping chunks covering `[0, totalSamples)` with exact complementary Hann
 * crossfade regions so adjacent tapers always overlap on identical sample indices.
 */
export function planOverlapAddChunks(
  totalSamples: number,
  segmentSamples: number,
  overlapSamples: number,
): OverlapAddChunkPlan[] {
  const safeTotal = Math.max(0, Math.trunc(totalSamples));
  const safeSeg = Math.max(1, Math.trunc(segmentSamples));
  const safeOverlap = Math.max(0, Math.min(Math.floor(safeSeg / 2), Math.trunc(overlapSamples)));

  if (safeTotal === 0) return [];
  if (safeTotal <= safeSeg || safeOverlap === 0) {
    if (safeTotal <= safeSeg) {
      return [
        {
          index: 0,
          start: 0,
          copyLen: safeTotal,
          fadeInSamples: 0,
          fadeOutSamples: 0,
        },
      ];
    }
    const chunks: OverlapAddChunkPlan[] = [];
    for (let start = 0; start < safeTotal; start += safeSeg) {
      chunks.push({
        index: chunks.length,
        start,
        copyLen: Math.min(safeSeg, safeTotal - start),
        fadeInSamples: 0,
        fadeOutSamples: 0,
      });
    }
    return chunks;
  }

  const stride = safeSeg - safeOverlap;
  const plans: OverlapAddChunkPlan[] = [];
  let start = 0;

  while (start < safeTotal) {
    const end = Math.min(safeTotal, start + safeSeg);
    const copyLen = end - start;
    const isFirst = plans.length === 0;
    const isLast = end >= safeTotal;

    plans.push({
      index: plans.length,
      start,
      copyLen,
      fadeInSamples: isFirst ? 0 : Math.min(safeOverlap, copyLen),
      fadeOutSamples: isLast ? 0 : Math.min(safeOverlap, copyLen),
    });

    if (isLast) break;
    start += stride;
  }

  return plans;
}

/**
 * Builds the raised-cosine (Hann) taper window for one overlap-add chunk:
 * - Rising half-Hann over `[0, fadeInSamples)`
 * - Flat `1.0` across the un-overlapped center
 * - Falling half-Hann over `[copyLen - fadeOutSamples, copyLen)`
 * Complementary halves satisfy `w_out(i) + w_in(i) === 1.0` identically.
 */
export function buildHannChunkWindow(
  copyLen: number,
  fadeInSamples: number,
  fadeOutSamples: number,
): Float32Array {
  const w = new Float32Array(copyLen);
  w.fill(1);

  if (fadeInSamples > 0) {
    const inv = Math.PI / fadeInSamples;
    for (let i = 0; i < fadeInSamples; i += 1) {
      w[i] = 0.5 * (1 - Math.cos(inv * (i + 0.5)));
    }
  }

  if (fadeOutSamples > 0) {
    const inv = Math.PI / fadeOutSamples;
    const offset = copyLen - fadeOutSamples;
    for (let i = 0; i < fadeOutSamples; i += 1) {
      w[offset + i] *= 0.5 * (1 + Math.cos(inv * (i + 0.5)));
    }
  }

  return w;
}

/**
 * Accumulates Hann-windowed stereo chunks and normalizes by the exact accumulated weight sum,
 * guaranteeing unity gain and exact `totalSamples` output length.
 */
export function overlapAddStereoChunks(
  totalSamples: number,
  plans: readonly OverlapAddChunkPlan[],
  chunks: readonly { left: Float32Array; right: Float32Array }[],
): { left: Float32Array; right: Float32Array } {
  const outLeft = new Float32Array(totalSamples);
  const outRight = new Float32Array(totalSamples);
  const weightSum = new Float32Array(totalSamples);

  const count = Math.min(plans.length, chunks.length);
  for (let c = 0; c < count; c += 1) {
    const plan = plans[c];
    const chunk = chunks[c];
    const copyLen = Math.min(plan.copyLen, chunk.left.length, chunk.right.length, totalSamples - plan.start);
    if (copyLen <= 0) continue;

    const win = buildHannChunkWindow(copyLen, plan.fadeInSamples, plan.fadeOutSamples);
    const base = plan.start;
    const srcL = chunk.left;
    const srcR = chunk.right;

    for (let i = 0; i < copyLen; i += 1) {
      const wi = win[i];
      const dst = base + i;
      outLeft[dst] += srcL[i] * wi;
      outRight[dst] += srcR[i] * wi;
      weightSum[dst] += wi;
    }
  }

  for (let i = 0; i < totalSamples; i += 1) {
    const w = weightSum[i];
    if (w > 1e-8) {
      const invW = 1 / w;
      outLeft[i] *= invW;
      outRight[i] *= invW;
    }
  }

  return { left: outLeft, right: outRight };
}

// ---------------------------------------------------------------------------
// Precomputed Radix-2 FFT (N = 4096) & Exact SCNet Centered Rectangular STFT
// ---------------------------------------------------------------------------

interface Radix2FftTables {
  readonly n: number;
  readonly bitRev: Uint32Array;
  readonly cosTable: Float64Array;
  readonly sinTable: Float64Array;
}

const fftTableCache = new Map<number, Radix2FftTables>();

function getFftTables(n: number): Radix2FftTables {
  const cached = fftTableCache.get(n);
  if (cached) return cached;

  const bitRev = new Uint32Array(n);
  let j = 0;
  for (let i = 0; i < n; i += 1) {
    bitRev[i] = j;
    let m = n >> 1;
    while (m >= 1 && j >= m) {
      j -= m;
      m >>= 1;
    }
    j += m;
  }

  const half = n >> 1;
  const cosTable = new Float64Array(half);
  const sinTable = new Float64Array(half);
  const factor = (-2 * Math.PI) / n;
  for (let k = 0; k < half; k += 1) {
    const angle = factor * k;
    cosTable[k] = Math.cos(angle);
    sinTable[k] = Math.sin(angle);
  }

  const tables: Radix2FftTables = { n, bitRev, cosTable, sinTable };
  fftTableCache.set(n, tables);
  return tables;
}

export function radix2FftInPlace(re: Float32Array, im: Float32Array): void {
  const n = re.length;
  const { bitRev, cosTable, sinTable } = getFftTables(n);

  for (let i = 0; i < n; i += 1) {
    const rev = bitRev[i];
    if (i < rev) {
      const tr = re[i];
      re[i] = re[rev];
      re[rev] = tr;
      const ti = im[i];
      im[i] = im[rev];
      im[rev] = ti;
    }
  }

  for (let size = 2; size <= n; size <<= 1) {
    const half = size >> 1;
    const stride = n / size;
    for (let i = 0; i < n; i += size) {
      let twIdx = 0;
      for (let k = 0; k < half; k += 1) {
        const wr = cosTable[twIdx];
        const wi = sinTable[twIdx];
        twIdx += stride;

        const i1 = i + k;
        const i2 = i1 + half;
        const tr = wr * re[i2] - wi * im[i2];
        const ti = wr * im[i2] + wi * re[i2];
        re[i2] = re[i1] - tr;
        im[i2] = im[i1] - ti;
        re[i1] += tr;
        im[i1] += ti;
      }
    }
  }
}

function reflectIndex(i: number, len: number): number {
  if (len <= 1) return 0;
  const period = 2 * (len - 1);
  const m = ((i % period) + period) % period;
  return m >= len ? period - m : m;
}

/**
 * Track-level mono reference mean/std normalization matching upstream `scnet-web-wasm/python/separate.py`.
 */
export function normalizeStereoTrack(
  left: Float32Array,
  right: Float32Array,
): { left: Float32Array; right: Float32Array; mean: number; std: number } {
  const len = Math.min(left.length, right.length);
  if (len === 0) {
    return { left: new Float32Array(0), right: new Float32Array(0), mean: 0, std: 1 };
  }

  let sum = 0;
  for (let i = 0; i < len; i += 1) {
    sum += 0.5 * (left[i] + right[i]);
  }
  const mean = sum / len;

  let varSum = 0;
  for (let i = 0; i < len; i += 1) {
    const d = 0.5 * (left[i] + right[i]) - mean;
    varSum += d * d;
  }
  const std = Math.sqrt(varSum / len);
  if (!Number.isFinite(std) || std < 1e-7) {
    return {
      left: left.slice(0, len),
      right: right.slice(0, len),
      mean: 0,
      std: 1,
    };
  }

  const invDenom = 1 / (std + 1e-8);
  const normL = new Float32Array(len);
  const normR = new Float32Array(len);
  for (let i = 0; i < len; i += 1) {
    normL[i] = (left[i] - mean) * invDenom;
    normR[i] = (right[i] - mean) * invDenom;
  }
  return { left: normL, right: normR, mean, std };
}

export function denormalizeStereoTrack(
  left: Float32Array,
  right: Float32Array,
  mean: number,
  std: number,
): void {
  const scale = std + 1e-8;
  const len = Math.min(left.length, right.length);
  for (let i = 0; i < len; i += 1) {
    left[i] = left[i] * scale + mean;
    right[i] = right[i] * scale + mean;
  }
}

/**
 * Exact upstream `scnet.py` centered rectangular normalized STFT for one 485,100-sample channel.
 * Pads 1,300 trailing zeros (486,400 samples), then reflect-pads 2,048 samples on each side -> 476 frames.
 */
export function computeScnetChannelStft(
  channel485100: Float32Array,
  outReal: Float32Array,
  outImag: Float32Array,
): void {
  const nFft = SCNET_N_FFT;
  const hop = SCNET_HOP;
  const paddedLen = SCNET_PADDED_SAMPLES;
  const centerPad = nFft >> 1;
  const totalLen = paddedLen + 2 * centerPad;
  const nFreqs = SCNET_N_FREQS;
  const nFrames = SCNET_N_FRAMES;
  const scale = 1 / Math.sqrt(nFft);

  const padded = new Float32Array(paddedLen);
  padded.set(channel485100.subarray(0, Math.min(channel485100.length, SCNET_SEGMENT_SAMPLES)));

  const centered = new Float32Array(totalLen);
  for (let i = 0; i < totalLen; i += 1) {
    centered[i] = padded[reflectIndex(i - centerPad, paddedLen)];
  }

  const re = new Float32Array(nFft);
  const im = new Float32Array(nFft);

  for (let t = 0; t < nFrames; t += 1) {
    const off = t * hop;
    re.set(centered.subarray(off, off + nFft));
    im.fill(0);
    radix2FftInPlace(re, im);
    for (let k = 0; k < nFreqs; k += 1) {
      const idx = k * nFrames + t;
      outReal[idx] = re[k] * scale;
      outImag[idx] = im[k] * scale;
    }
  }
}

/**
 * Builds the `[1, 4, 2049, 476]` float32 SCNet input tensor (`[L_re, L_im, R_re, R_im]`).
 */
export function buildScnetInputSpectrogram(
  left485100: Float32Array,
  right485100: Float32Array,
): Float32Array {
  const plane = SCNET_N_FREQS * SCNET_N_FRAMES;
  const spec = new Float32Array(4 * plane);
  computeScnetChannelStft(
    left485100,
    spec.subarray(0, plane),
    spec.subarray(plane, 2 * plane),
  );
  computeScnetChannelStft(
    right485100,
    spec.subarray(2 * plane, 3 * plane),
    spec.subarray(3 * plane, 4 * plane),
  );
  return spec;
}

/**
 * Exact upstream `scnet.py` centered rectangular normalized iSTFT for one channel,
 * returning strictly 485,100 samples with 0-sample phase shift and unity gain.
 */
export function computeScnetChannelIstft(
  real: Float32Array,
  imag: Float32Array,
): Float32Array {
  const nFft = SCNET_N_FFT;
  const hop = SCNET_HOP;
  const nFreqs = SCNET_N_FREQS;
  const nFrames = SCNET_N_FRAMES;
  const centerPad = nFft >> 1;
  const fullLen = (nFrames - 1) * hop + nFft;

  const out = new Float32Array(fullLen);
  const winSum = new Float32Array(fullLen);
  const re = new Float32Array(nFft);
  const im = new Float32Array(nFft);
  const scale = Math.sqrt(nFft) / nFft;

  for (let t = 0; t < nFrames; t += 1) {
    const off = t * hop;
    for (let k = 0; k < nFreqs; k += 1) {
      const idx = k * nFrames + t;
      re[k] = real[idx];
      im[k] = -imag[idx];
    }
    for (let k = 1; k < nFreqs - 1; k += 1) {
      re[nFft - k] = re[k];
      im[nFft - k] = -im[k];
    }
    radix2FftInPlace(re, im);
    for (let n = 0; n < nFft; n += 1) {
      out[off + n] += re[n] * scale;
      winSum[off + n] += 1;
    }
  }

  const trimmed = new Float32Array(SCNET_SEGMENT_SAMPLES);
  for (let i = 0; i < SCNET_SEGMENT_SAMPLES; i += 1) {
    const idx = centerPad + i;
    const w = winSum[idx];
    trimmed[i] = w > 0 ? out[idx] / w : 0;
  }
  return trimmed;
}

/**
 * Extracts a single stereo stem (`sourceIndex = 1` for Bass) from SCNet's `[1, 4, 4, 2049, 476]` output.
 */
export function extractScnetStereoStem(
  separatedData: Float32Array,
  sourceIndex: number,
): { left: Float32Array; right: Float32Array } {
  const plane = SCNET_N_FREQS * SCNET_N_FRAMES;
  const base = sourceIndex * 4 * plane;
  const left = computeScnetChannelIstft(
    separatedData.subarray(base, base + plane),
    separatedData.subarray(base + plane, base + 2 * plane),
  );
  const right = computeScnetChannelIstft(
    separatedData.subarray(base + 2 * plane, base + 3 * plane),
    separatedData.subarray(base + 3 * plane, base + 4 * plane),
  );
  return { left, right };
}

// ---------------------------------------------------------------------------
// Post-Separation 44.1 kHz Stereo -> 22.05 kHz Mono FIR Decimation
// ---------------------------------------------------------------------------

const DECIM_TAPS = (() => {
  // 15-tap Hamming-windowed sinc lowpass at fc = 0.22 (0.44 * Nyquist_22k)
  const order = 15;
  const half = (order - 1) / 2;
  const fc = 0.22;
  const taps = new Float32Array(order);
  let sum = 0;
  for (let i = 0; i < order; i += 1) {
    const n = i - half;
    const sinc = n === 0 ? 2 * fc : Math.sin(2 * Math.PI * fc * n) / (Math.PI * n);
    const hamming = 0.54 - 0.46 * Math.cos((2 * Math.PI * i) / (order - 1));
    taps[i] = sinc * hamming;
    sum += taps[i];
  }
  for (let i = 0; i < order; i += 1) {
    taps[i] /= sum;
  }
  return taps;
})();

/**
 * Downmixes a 44.1 kHz stereo isolated stem to 22,050 Hz mono using an anti-aliased
 * 15-tap windowed-sinc FIR lowpass filter strictly AFTER stem separation.
 */
export function downmixStereo44100ToMono22050(
  left: Float32Array,
  right: Float32Array,
): Float32Array {
  const len = Math.min(left.length, right.length);
  if (len === 0) return new Float32Array(0);

  const mono44 = new Float32Array(len);
  for (let i = 0; i < len; i += 1) {
    mono44[i] = 0.5 * (left[i] + right[i]);
  }

  const outLen = Math.ceil(len / 2);
  const out = new Float32Array(outLen);
  const half = (DECIM_TAPS.length - 1) >> 1;
  const lastIdx = len - 1;

  for (let o = 0; o < outLen; o += 1) {
    const center = o * 2;
    let acc = 0;
    for (let k = 0; k < DECIM_TAPS.length; k += 1) {
      let sIdx = center + k - half;
      if (sIdx < 0) sIdx = 0;
      else if (sIdx > lastIdx) sIdx = lastIdx;
      acc += mono44[sIdx] * DECIM_TAPS[k];
    }
    out[o] = acc;
  }

  return out;
}

// ---------------------------------------------------------------------------
// Compact 16-bit Stereo WAV Encoder (for Stage 3 `<audio>` Audition)
// ---------------------------------------------------------------------------

/**
 * Encodes a 44.1 kHz stereo Float32 pair into a standard 16-bit PCM RIFF/WAVE ArrayBuffer
 * (~176 KB/sec, natively playable with pitch-preserving `playbackRate` across all browsers).
 */
export function encodeStereoPcmToWavBytes(
  left: Float32Array,
  right: Float32Array,
  sampleRate = 44100,
): ArrayBuffer {
  const frames = Math.min(left.length, right.length);
  const numChannels = 2;
  const bytesPerSample = 2;
  const dataSize = frames * numChannels * bytesPerSample;
  const buf = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buf);

  const writeStr = (offset: number, s: string) => {
    for (let i = 0; i < s.length; i += 1) {
      view.setUint8(offset + i, s.charCodeAt(i));
    }
  };

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true); // PCM fmt chunk size
  view.setUint16(20, 1, true); // AudioFormat = 1 (PCM)
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * numChannels * bytesPerSample, true);
  view.setUint16(32, numChannels * bytesPerSample, true);
  view.setUint16(34, bytesPerSample * 8, true);
  writeStr(36, 'data');
  view.setUint32(40, dataSize, true);

  let pos = 44;
  for (let i = 0; i < frames; i += 1) {
    const l = Math.max(-1, Math.min(1, Number.isFinite(left[i]) ? left[i] : 0));
    const r = Math.max(-1, Math.min(1, Number.isFinite(right[i]) ? right[i] : 0));
    view.setInt16(pos, l < 0 ? Math.round(l * 0x8000) : Math.round(l * 0x7fff), true);
    pos += 2;
    view.setInt16(pos, r < 0 ? Math.round(r * 0x8000) : Math.round(r * 0x7fff), true);
    pos += 2;
  }

  return buf;
}
