import {
  downmixStereoToMono44100,
  overlapAddStereoChunks,
  planOverlapAddChunks,
  radix2FftInPlace,
} from './stemDsp';
import {
  assertValidWebGpuFloatOutput,
  buildWebGpuSessionOptions,
  runWithWebGpuErrorScopes,
  type WebGpuOrtEnvLike,
} from './webgpuRuntime';

/**
 * Pure-TS `polimi-ispl/larsnet` (CC BY-NC 4.0) 5-stem drum separation DSP & sequential
 * WebGPU U-Net runner (Lock `3C-1`).
 *
 * - Sample rate: `44,100 Hz` stereo (mono inputs duplicate cleanly to stereo)
 * - `n_fft = 4096`, `hop_length = 1024`, Hann window, `center = True`
 * - Frequency bins: `F = 2048` (Nyquist bin dropped, matching official LarsNet U-Net)
 * - Time frames: `T = 512` (`segmentSamples = 523,264` ~11.86 s)
 * - Runs 5 dedicated `< 25 MB` FP16 U-Nets (`kick`, `snare`, `toms`, `hihat`, `cymbals`)
 *   **sequentially with strict `session.release()` between each U-Net** while sharing
 *   one precomputed STFT magnitude + phase per chunk so peak WebGPU VRAM stays minimal.
 */

export const LARSNET_SAMPLE_RATE = 44_100;
export const LARSNET_N_FFT = 4096;
export const LARSNET_HOP = 1024;
export const LARSNET_N_FREQS = 2048; // Nyquist bin 2048 dropped
export const LARSNET_N_FRAMES = 512;
export const LARSNET_SEGMENT_SAMPLES = (LARSNET_N_FRAMES - 1) * LARSNET_HOP; // 523,264
export const LARSNET_OVERLAP_SAMPLES = Math.floor(LARSNET_SEGMENT_SAMPLES / 4); // 130,816

export const LARSNET_STEM_ORDER = ['kick', 'snare', 'toms', 'hihat', 'cymbals'] as const;
export type LarsNetStemName = (typeof LARSNET_STEM_ORDER)[number];

export interface LarsNetSubStemsMono44k {
  readonly kick: Float32Array;
  readonly snare: Float32Array;
  readonly toms: Float32Array;
  readonly hihat: Float32Array;
  readonly cymbals: Float32Array;
}

export interface LarsNetOrtTensorLike {
  data: Float32Array;
  dims: readonly number[];
  getData?: () => Promise<Float32Array>;
  dispose?: () => void;
}

export interface LarsNetOrtSessionLike {
  inputNames: readonly string[];
  outputNames: readonly string[];
  run(feeds: Record<string, LarsNetOrtTensorLike>): Promise<Record<string, LarsNetOrtTensorLike>>;
  release(): Promise<void>;
}

export interface LarsNetOrtModuleLike extends WebGpuOrtEnvLike {
  Tensor: new (type: string, data: Float32Array, dims: number[]) => LarsNetOrtTensorLike;
  InferenceSession: {
    create(
      buffer: Uint8Array | ArrayBuffer,
      options?: ReturnType<typeof buildWebGpuSessionOptions>,
    ): Promise<LarsNetOrtSessionLike>;
  };
}

function reflectIndex(i: number, len: number): number {
  if (len <= 1) return 0;
  const period = 2 * (len - 1);
  const m = ((i % period) + period) % period;
  return m >= len ? period - m : m;
}

const larsNetHann = (() => {
  const w = new Float32Array(LARSNET_N_FFT);
  for (let i = 0; i < LARSNET_N_FFT; i += 1) {
    w[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / LARSNET_N_FFT));
  }
  return w;
})();

let larsNetInvWinSum: Float32Array | null = null;

function getLarsNetInvWinSum(): Float32Array {
  if (larsNetInvWinSum) return larsNetInvWinSum;
  const paddedLen = (LARSNET_N_FRAMES - 1) * LARSNET_HOP + LARSNET_N_FFT;
  const winSum = new Float32Array(paddedLen);
  for (let t = 0; t < LARSNET_N_FRAMES; t += 1) {
    const off = t * LARSNET_HOP;
    for (let i = 0; i < LARSNET_N_FFT; i += 1) {
      winSum[off + i] += larsNetHann[i] * larsNetHann[i];
    }
  }
  const inv = new Float32Array(paddedLen);
  for (let i = 0; i < paddedLen; i += 1) {
    inv[i] = winSum[i] > 1e-8 ? 1 / winSum[i] : 0;
  }
  larsNetInvWinSum = inv;
  return inv;
}

export interface LarsNetChunkStft {
  /** Magnitude spectrogram `[2 * 2048 * 512]` fed directly into each LarsNet U-Net. */
  readonly mag: Float32Array;
  /** Real part `[2 * 2048 * 512]` used to preserve mixture phase during masking. */
  readonly real: Float32Array;
  /** Imag part `[2 * 2048 * 512]` used to preserve mixture phase during masking. */
  readonly imag: Float32Array;
  readonly copyLen: number;
}

/**
 * Computes centered Hann STFT (`n_fft=4096, hop=1024, F=2048, T=512`) ONCE per stereo chunk,
 * returning magnitude + real/imag complex components shared across all 5 LarsNet U-Nets.
 */
export function computeLarsNetChunkStft(
  leftSeg: Float32Array,
  rightSeg: Float32Array,
  copyLen: number,
): LarsNetChunkStft {
  const nFft = LARSNET_N_FFT;
  const hop = LARSNET_HOP;
  const segLen = LARSNET_SEGMENT_SAMPLES;
  const half = nFft >> 1;
  const nFreqs = LARSNET_N_FREQS;
  const nFrames = LARSNET_N_FRAMES;
  const win = larsNetHann;
  const total = 2 * nFreqs * nFrames;

  const mag = new Float32Array(total);
  const real = new Float32Array(total);
  const imag = new Float32Array(total);
  const re = new Float32Array(nFft);
  const im = new Float32Array(nFft);
  const channels = [leftSeg, rightSeg];

  for (let c = 0; c < 2; c += 1) {
    const src = channels[c];
    const srcLen = Math.min(src.length, segLen);
    const chan =
      srcLen === segLen
        ? src
        : (() => {
            const padded = new Float32Array(segLen);
            padded.set(src.subarray(0, srcLen));
            return padded;
          })();
    const cBase = c * nFreqs * nFrames;

    for (let t = 0; t < nFrames; t += 1) {
      const frameStart = t * hop - half;
      for (let i = 0; i < nFft; i += 1) {
        re[i] = chan[reflectIndex(frameStart + i, segLen)] * win[i];
        im[i] = 0;
      }
      radix2FftInPlace(re, im);
      for (let k = 0; k < nFreqs; k += 1) {
        const idx = cBase + k * nFrames + t;
        const rv = re[k];
        const iv = im[k];
        real[idx] = rv;
        imag[idx] = iv;
        mag[idx] = Math.hypot(rv, iv);
      }
    }
  }

  return { mag, real, imag, copyLen };
}

/**
 * Applies a predicted `[0, 1]` soft mask `[2 * 2048 * 512]` to the precomputed complex STFT
 * and synthesizes the masked stereo waveform via exact centered Hann iSTFT.
 */
export function synthLarsNetMaskedStereo(
  stft: LarsNetChunkStft,
  mask: Float32Array,
): { left: Float32Array; right: Float32Array } {
  const nFft = LARSNET_N_FFT;
  const hop = LARSNET_HOP;
  const half = nFft >> 1;
  const nFreqs = LARSNET_N_FREQS;
  const nFrames = LARSNET_N_FRAMES;
  const paddedLen = (nFrames - 1) * hop + nFft;
  const win = larsNetHann;
  const invWinSum = getLarsNetInvWinSum();
  const invN = 1 / nFft;
  const sliceStride = nFreqs * nFrames;

  const re = new Float32Array(nFft);
  const im = new Float32Array(nFft);
  const padded = new Float32Array(paddedLen);

  const synthChannel = (chanIdx: number): Float32Array => {
    const cBase = chanIdx * sliceStride;
    padded.fill(0);

    for (let t = 0; t < nFrames; t += 1) {
      const off = t * hop;
      re.fill(0);
      im.fill(0);

      const m0 = Math.max(0, Math.min(1.5, mask[cBase + t]));
      re[0] = stft.real[cBase + t] * m0;
      im[0] = -stft.imag[cBase + t] * m0;

      for (let k = 1; k < nFreqs; k += 1) {
        const idx = cBase + k * nFrames + t;
        const m = Math.max(0, Math.min(1.5, mask[idx]));
        const rv = stft.real[idx] * m;
        const iv = -stft.imag[idx] * m;
        re[k] = rv;
        im[k] = iv;
        re[nFft - k] = rv;
        im[nFft - k] = -iv;
      }

      radix2FftInPlace(re, im);
      for (let i = 0; i < nFft; i += 1) {
        padded[off + i] += re[i] * invN * win[i];
      }
    }

    const out = new Float32Array(stft.copyLen);
    for (let i = 0; i < stft.copyLen; i += 1) {
      out[i] = padded[half + i] * invWinSum[half + i];
    }
    return out;
  };

  return {
    left: synthChannel(0),
    right: synthChannel(1),
  };
}

async function readTensorFloat32(tensor: LarsNetOrtTensorLike): Promise<Float32Array> {
  if (typeof tensor.getData === 'function') {
    const data = await tensor.getData();
    return data instanceof Float32Array ? data : new Float32Array(data);
  }
  return tensor.data;
}

/**
 * Runs all 5 `polimi-ispl/larsnet` U-Nets (`kick`, `snare`, `toms`, `hihat`, `cymbals`)
 * sequentially on WebGPU:
 * - Precomputes STFT chunks ONCE for the entire drum clip.
 * - Loads one U-Net at a time, runs across all chunks inside WebGPU error scopes + NaN checks,
 *   and **strictly calls `session.release()` in `finally`** before loading the next U-Net.
 * - Throws `WebGpuInferenceFaultError` on any GPU fault/OOM/corrupt output so the worker
 *   can immediately latch T3 demotion and finish cleanly on Standard ADTOF.
 */
export async function runLarsNetSequentialStems(options: {
  ort: LarsNetOrtModuleLike;
  left44100: Float32Array;
  right44100?: Float32Array;
  loadStemModelBytes: (stem: LarsNetStemName) => Promise<ArrayBuffer>;
  onProgress?: (fraction: number) => void;
}): Promise<LarsNetSubStemsMono44k> {
  const { ort, left44100, loadStemModelBytes, onProgress } = options;
  const right44100 = options.right44100 ?? left44100;
  const totalSamples = Math.min(left44100.length, right44100.length);

  if (totalSamples === 0) {
    const empty = new Float32Array(0);
    return { kick: empty, snare: empty, toms: empty, hihat: empty, cymbals: empty };
  }

  const plans = planOverlapAddChunks(
    totalSamples,
    LARSNET_SEGMENT_SAMPLES,
    LARSNET_OVERLAP_SAMPLES,
  );
  const chunkL = new Float32Array(LARSNET_SEGMENT_SAMPLES);
  const chunkR = new Float32Array(LARSNET_SEGMENT_SAMPLES);
  const chunkStfts: LarsNetChunkStft[] = [];

  for (const plan of plans) {
    chunkL.fill(0);
    chunkR.fill(0);
    chunkL.set(left44100.subarray(plan.start, plan.start + plan.copyLen));
    chunkR.set(right44100.subarray(plan.start, plan.start + plan.copyLen));
    chunkStfts.push(computeLarsNetChunkStft(chunkL, chunkR, plan.copyLen));
  }

  const monoStems: Partial<Record<LarsNetStemName, Float32Array>> = {};
  const totalSteps = LARSNET_STEM_ORDER.length * Math.max(1, chunkStfts.length);
  let completedSteps = 0;

  for (const stem of LARSNET_STEM_ORDER) {
    let modelBytes: ArrayBuffer | null = await loadStemModelBytes(stem);
    const session = await ort.InferenceSession.create(
      new Uint8Array(modelBytes),
      buildWebGpuSessionOptions({
        graphOptimizationLevel: 'disabled',
        preferredOutputLocation: 'cpu',
      }),
    );
    modelBytes = null;

    try {
      const stemChunks: Array<{ left: Float32Array; right: Float32Array }> = [];
      const inName = session.inputNames[0] ?? 'mag';

      for (let cIdx = 0; cIdx < chunkStfts.length; cIdx += 1) {
        const stft = chunkStfts[cIdx];
        const magIn = new ort.Tensor('float32', stft.mag, [
          1,
          2,
          LARSNET_N_FREQS,
          LARSNET_N_FRAMES,
        ]);

        let outputs: Record<string, LarsNetOrtTensorLike>;
        try {
          outputs = await runWithWebGpuErrorScopes(ort, () =>
            session.run({ [inName]: magIn }),
          );
        } finally {
          magIn.dispose?.();
        }

        try {
          const maskT = outputs.mask ?? outputs[session.outputNames[0]];
          const maskData = await readTensorFloat32(maskT);
          assertValidWebGpuFloatOutput(maskData, `LarsNet.${stem}.mask`);
          stemChunks.push(synthLarsNetMaskedStereo(stft, maskData));
        } finally {
          for (const t of Object.values(outputs)) {
            t.dispose?.();
          }
        }

        completedSteps += 1;
        onProgress?.(completedSteps / totalSteps);
      }

      const stitched = overlapAddStereoChunks(totalSamples, plans, stemChunks);
      monoStems[stem] = downmixStereoToMono44100(stitched.left, stitched.right);
    } finally {
      await session.release().catch(() => {});
    }
  }

  return {
    kick: monoStems.kick ?? new Float32Array(totalSamples),
    snare: monoStems.snare ?? new Float32Array(totalSamples),
    toms: monoStems.toms ?? new Float32Array(totalSamples),
    hihat: monoStems.hihat ?? new Float32Array(totalSamples),
    cymbals: monoStems.cymbals ?? new Float32Array(totalSamples),
  };
}
