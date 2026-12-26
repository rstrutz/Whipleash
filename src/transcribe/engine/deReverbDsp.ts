import type { OrtExternalDataBinding } from '../opfsWeightStore';
import {
  clampStereoPeakSafe,
  computeStereoRms,
  overlapAddStereoChunks,
  planOverlapAddChunks,
  radix2FftInPlace,
} from './stemDsp';
import {
  assertValidWebGpuFloatOutput,
  buildWebGpuSessionOptions,
  runWithWebGpuErrorScopes,
  WebGpuInferenceFaultError,
  type WebGpuOrtEnvLike,
} from './webgpuRuntime';

/**
 * Pure-TS Mel-Band RoFormer De-Reverb DSP & WebGPU session runner (Lock `3D-1`).
 *
 * Matches clean-license stereo music De-Reverb checkpoints
 * (`anvuew/dereverb_mel_band_roformer` GPL-3.0 / `Sucial/Dereverb-Echo_Mel_Band_Roformer` CC BY-NC-SA 4.0):
 * - Sample rate: `44,100 Hz` stereo (mono inputs are duplicated to stereo and averaged back)
 * - `n_fft = 2048`, `hop_length = 441`, periodic Hann window, `center = True`, `normalized = False`
 * - `chunk_size = 352,800` samples (`8.0 s` -> `801` frames, `1025` frequency bins)
 * - External JS STFT/iSTFT: `spec_real: [1, 2, 1025, 801]` & `spec_imag: [1, 2, 1025, 801]`
 *   -> `out_spec_real: [1, 2, 1025, 801]` & `out_spec_imag: [1, 2, 1025, 801]`
 */

export const DEREVERB_SAMPLE_RATE = 44_100;
export const DEREVERB_SEGMENT_SAMPLES = 352_800; // 8.0 s @ 44.1 kHz
export const DEREVERB_OVERLAP_SAMPLES = 88_200; // 25% overlap (2.0 s)
export const DEREVERB_N_FFT = 2048;
export const DEREVERB_HOP = 441;
export const DEREVERB_N_FREQS = DEREVERB_N_FFT / 2 + 1; // 1025
export const DEREVERB_N_FRAMES = Math.floor(DEREVERB_SEGMENT_SAMPLES / DEREVERB_HOP) + 1; // 801

export interface DeReverbOrtTensorLike {
  data: Float32Array;
  dims: readonly number[];
  getData?: () => Promise<Float32Array>;
  dispose?: () => void;
}

export interface DeReverbOrtSessionLike {
  inputNames: readonly string[];
  outputNames: readonly string[];
  run(feeds: Record<string, DeReverbOrtTensorLike>): Promise<Record<string, DeReverbOrtTensorLike>>;
  release(): Promise<void>;
}

export interface DeReverbOrtModuleLike extends WebGpuOrtEnvLike {
  Tensor: new (type: string, data: Float32Array, dims: number[]) => DeReverbOrtTensorLike;
  InferenceSession: {
    create(
      buffer: Uint8Array | ArrayBuffer,
      options?: ReturnType<typeof buildWebGpuSessionOptions>,
    ): Promise<DeReverbOrtSessionLike>;
  };
}

function reflectIndex(i: number, len: number): number {
  if (len <= 1) return 0;
  const period = 2 * (len - 1);
  const m = ((i % period) + period) % period;
  return m >= len ? period - m : m;
}

const dereverbHannWindow = (() => {
  const w = new Float32Array(DEREVERB_N_FFT);
  for (let i = 0; i < DEREVERB_N_FFT; i += 1) {
    w[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / DEREVERB_N_FFT));
  }
  return w;
})();

let dereverbInvWinSum: Float32Array | null = null;

function getDeReverbInvWinSum(): Float32Array {
  if (dereverbInvWinSum) return dereverbInvWinSum;
  const paddedLen = (DEREVERB_N_FRAMES - 1) * DEREVERB_HOP + DEREVERB_N_FFT;
  const winSum = new Float32Array(paddedLen);
  for (let t = 0; t < DEREVERB_N_FRAMES; t += 1) {
    const off = t * DEREVERB_HOP;
    for (let i = 0; i < DEREVERB_N_FFT; i += 1) {
      winSum[off + i] += dereverbHannWindow[i] * dereverbHannWindow[i];
    }
  }
  const inv = new Float32Array(paddedLen);
  for (let i = 0; i < paddedLen; i += 1) {
    inv[i] = winSum[i] > 1e-8 ? 1 / winSum[i] : 0;
  }
  dereverbInvWinSum = inv;
  return inv;
}

/**
 * Exact centered periodic-Hann STFT (`n_fft=2048, hop=441, center=True, normalized=False`)
 * producing planar `[2, 1025, 801]` `real` and `imag` Float32Arrays for one 352,800-sample chunk.
 */
export function computeDeReverbStereoStft(
  left352800: Float32Array,
  right352800: Float32Array,
): { real: Float32Array; imag: Float32Array } {
  const nFft = DEREVERB_N_FFT;
  const hop = DEREVERB_HOP;
  const segLen = DEREVERB_SEGMENT_SAMPLES;
  const half = nFft >> 1;
  const nFreqs = DEREVERB_N_FREQS;
  const nFrames = DEREVERB_N_FRAMES;
  const win = dereverbHannWindow;

  const real = new Float32Array(2 * nFreqs * nFrames);
  const imag = new Float32Array(2 * nFreqs * nFrames);
  const re = new Float32Array(nFft);
  const im = new Float32Array(nFft);
  const channels = [left352800, right352800];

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
        real[idx] = re[k];
        imag[idx] = im[k];
      }
    }
  }

  return { real, imag };
}

/**
 * Exact centered periodic-Hann iSTFT (`n_fft=2048, hop=441`) reconstructing a stereo
 * `352,800`-sample dry waveform from `[1, 2, 1025, 801]` `out_spec_real` & `out_spec_imag`.
 */
export function synthDeReverbStereoIstft(
  outSpecReal: Float32Array,
  outSpecImag: Float32Array,
): { left: Float32Array; right: Float32Array } {
  const nFft = DEREVERB_N_FFT;
  const hop = DEREVERB_HOP;
  const segLen = DEREVERB_SEGMENT_SAMPLES;
  const half = nFft >> 1;
  const nFreqs = DEREVERB_N_FREQS;
  const nFrames = DEREVERB_N_FRAMES;
  const paddedLen = (nFrames - 1) * hop + nFft;
  const win = dereverbHannWindow;
  const invWinSum = getDeReverbInvWinSum();
  const invN = 1 / nFft;

  const re = new Float32Array(nFft);
  const im = new Float32Array(nFft);
  const padded = new Float32Array(paddedLen);
  const sliceStride = nFreqs * nFrames;

  const synthChannel = (chanIdx: number): Float32Array => {
    const inOff = chanIdx * sliceStride;
    padded.fill(0);

    for (let t = 0; t < nFrames; t += 1) {
      const off = t * hop;
      re[0] = outSpecReal[inOff + t];
      im[0] = -outSpecImag[inOff + t];
      re[nFreqs - 1] = outSpecReal[inOff + (nFreqs - 1) * nFrames + t];
      im[nFreqs - 1] = -outSpecImag[inOff + (nFreqs - 1) * nFrames + t];
      for (let k = 1; k < nFreqs - 1; k += 1) {
        const idx = inOff + k * nFrames + t;
        const rv = outSpecReal[idx];
        const iv = -outSpecImag[idx];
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

    const out = new Float32Array(segLen);
    for (let i = 0; i < segLen; i += 1) {
      out[i] = padded[half + i] * invWinSum[half + i];
    }
    return out;
  };

  return {
    left: synthChannel(0),
    right: synthChannel(1),
  };
}

async function readTensorFloat32(tensor: DeReverbOrtTensorLike): Promise<Float32Array> {
  if (typeof tensor.getData === 'function') {
    const data = await tensor.getData();
    return data instanceof Float32Array ? data : new Float32Array(data);
  }
  return tensor.data;
}

/**
 * Runs stereo 44.1 kHz WebGPU Mel-Band RoFormer De-Reverb with strict VRAM lifecycle:
 * - Creates the WebGPU session with OPFS external-data bindings.
 * - Guards every chunk with WebGPU error scopes + NaN/all-zero checks.
 * - Strictly calls `session.release()` in `finally` before returning.
 * - Throws `WebGpuInferenceFaultError` on any GPU/corrupt-output fault so the caller
 *   silently bypasses De-Reverb and continues with original untouched audio.
 */
export async function runWebGpuDeReverbStereo(options: {
  ort: DeReverbOrtModuleLike;
  modelBytes: ArrayBuffer;
  externalData?: readonly OrtExternalDataBinding[];
  left: Float32Array;
  right: Float32Array;
  onProgress?: (fraction: number) => void;
}): Promise<{ left: Float32Array; right: Float32Array; chunksProcessed: number }> {
  const { ort, modelBytes, externalData, left, right, onProgress } = options;
  const totalSamples = Math.min(left.length, right.length);
  if (totalSamples === 0) {
    return { left: new Float32Array(0), right: new Float32Array(0), chunksProcessed: 0 };
  }

  const inputRms = computeStereoRms(left, right);
  const session = await ort.InferenceSession.create(
    new Uint8Array(modelBytes),
    buildWebGpuSessionOptions({
      graphOptimizationLevel: 'disabled',
      preferredOutputLocation: 'cpu',
      externalData,
    }),
  );

  try {
    const plans = planOverlapAddChunks(
      totalSamples,
      DEREVERB_SEGMENT_SAMPLES,
      DEREVERB_OVERLAP_SAMPLES,
    );
    const chunkL = new Float32Array(DEREVERB_SEGMENT_SAMPLES);
    const chunkR = new Float32Array(DEREVERB_SEGMENT_SAMPLES);
    const outChunks: Array<{ left: Float32Array; right: Float32Array }> = [];

    for (let idx = 0; idx < plans.length; idx += 1) {
      const plan = plans[idx];
      chunkL.fill(0);
      chunkR.fill(0);
      chunkL.set(left.subarray(plan.start, plan.start + plan.copyLen));
      chunkR.set(right.subarray(plan.start, plan.start + plan.copyLen));

      const stft = computeDeReverbStereoStft(chunkL, chunkR);
      const inRealName = session.inputNames[0] ?? 'spec_real';
      const inImagName = session.inputNames[1] ?? 'spec_imag';
      const specRealIn = new ort.Tensor('float32', stft.real, [
        1,
        2,
        DEREVERB_N_FREQS,
        DEREVERB_N_FRAMES,
      ]);
      const specImagIn = new ort.Tensor('float32', stft.imag, [
        1,
        2,
        DEREVERB_N_FREQS,
        DEREVERB_N_FRAMES,
      ]);

      let outputs: Record<string, DeReverbOrtTensorLike>;
      try {
        outputs = await runWithWebGpuErrorScopes(ort, () =>
          session.run({
            [inRealName]: specRealIn,
            [inImagName]: specImagIn,
          }),
        );
      } finally {
        specRealIn.dispose?.();
        specImagIn.dispose?.();
      }

      try {
        const outRealT = outputs.out_spec_real ?? outputs[session.outputNames[0]];
        const outImagT = outputs.out_spec_imag ?? outputs[session.outputNames[1]];
        const outReal = await readTensorFloat32(outRealT);
        const outImag = await readTensorFloat32(outImagT);
        assertValidWebGpuFloatOutput(outReal, 'DeReverb.out_spec_real', {
          requireNonZero: inputRms > 0.002,
        });
        assertValidWebGpuFloatOutput(outImag, 'DeReverb.out_spec_imag');

        const dry = synthDeReverbStereoIstft(outReal, outImag);
        outChunks.push({
          left: dry.left.slice(0, plan.copyLen),
          right: dry.right.slice(0, plan.copyLen),
        });
      } finally {
        for (const t of Object.values(outputs)) {
          t.dispose?.();
        }
      }

      onProgress?.((idx + 1) / plans.length);
    }

    const stitched = overlapAddStereoChunks(totalSamples, plans, outChunks);
    assertValidWebGpuFloatOutput(stitched.left, 'DeReverb.left', {
      requireNonZero: inputRms > 0.002,
    });
    assertValidWebGpuFloatOutput(stitched.right, 'DeReverb.right', {
      requireNonZero: inputRms > 0.002,
    });
    const outRms = computeStereoRms(stitched.left, stitched.right);
    if (inputRms > 0.002 && (!Number.isFinite(outRms) || outRms < 1e-5)) {
      throw new WebGpuInferenceFaultError(
        'corrupt-output',
        'DeReverb output collapsed to silence on non-silent audio.',
      );
    }
    clampStereoPeakSafe(stitched.left, stitched.right, 0.99);
    return {
      left: stitched.left,
      right: stitched.right,
      chunksProcessed: plans.length,
    };
  } finally {
    await session.release().catch(() => {});
  }
}
