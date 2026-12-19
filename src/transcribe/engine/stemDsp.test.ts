import { describe, expect, it, vi } from 'vitest';
import { extractStereoResampledSlice, STEM_SAMPLE_RATE } from '../audioSlice';
import {
  HTDEMUCS_GUITAR_STEM_INDEX,
  HTDEMUCS_NUM_STEMS,
  HTDEMUCS_SEGMENT_SAMPLES,
  SCNET_BASS_STEM_INDEX,
  SCNET_N_FRAMES,
  SCNET_N_FREQS,
  SCNET_SEGMENT_SAMPLES,
  buildHannChunkWindow,
  computeScnetChannelIstft,
  computeScnetChannelStft,
  denormalizeStereoTrack,
  downmixStereo44100ToMono22050,
  encodeStereoPcmToWavBytes,
  normalizeStereoTrack,
  overlapAddStereoChunks,
  planOverlapAddChunks,
} from './stemDsp';
import {
  Htdemucs6sSeparator,
  ScnetBaseSeparator,
  createStemSeparator,
  type StemOrtModuleLike,
  type StemOrtSessionLike,
  type StemOrtTensorLike,
} from './stemSeparator';

describe('stereo 44.1 kHz slicing & Hann overlap-add stitching', () => {
  it('preserves stereo L/R panning cues before stem separation and duplicates mono cleanly', () => {
    const n = 44100;
    const left = new Float32Array(n).fill(0.75);
    const right = new Float32Array(n).fill(-0.25);

    const sliced = extractStereoResampledSlice([left, right], 44100, 0.25, 0.75, STEM_SAMPLE_RATE);
    expect(sliced.left.length).toBe(22050);
    expect(sliced.right.length).toBe(22050);
    expect(sliced.left[100]).toBeCloseTo(0.75, 5);
    expect(sliced.right[100]).toBeCloseTo(-0.25, 5);

    // Mono source duplicates cleanly into L and R
    const monoSrc = new Float32Array(48000);
    for (let i = 0; i < monoSrc.length; i += 1) monoSrc[i] = 0.4;
    const upmixed = extractStereoResampledSlice([monoSrc], 48000, 0, 0.5, STEM_SAMPLE_RATE);
    expect(upmixed.left.length).toBe(22050);
    expect(upmixed.right.length).toBe(22050);
    expect(upmixed.left[500]).toBeCloseTo(0.4, 4);
    expect(upmixed.right[500]).toBeCloseTo(0.4, 4);
  });

  it('maintains exact unity gain and exact output length across 1-chunk, multi-chunk, and short-tail audio', () => {
    const segLen = 1000;
    const overlap = 250;

    for (const totalLen of [1, 450, 1000, 1005, 2100, 3650]) {
      const srcL = new Float32Array(totalLen);
      const srcR = new Float32Array(totalLen);
      for (let i = 0; i < totalLen; i += 1) {
        srcL[i] = Math.sin(i * 0.031) * 0.7 + 0.15;
        srcR[i] = Math.cos(i * 0.019) * 0.6 - 0.1;
      }

      const plans = planOverlapAddChunks(totalLen, segLen, overlap);
      const chunks = plans.map((p) => ({
        left: srcL.slice(p.start, p.start + p.copyLen),
        right: srcR.slice(p.start, p.start + p.copyLen),
      }));

      const stitched = overlapAddStereoChunks(totalLen, plans, chunks);
      expect(stitched.left.length).toBe(totalLen);
      expect(stitched.right.length).toBe(totalLen);

      let maxErr = 0;
      for (let i = 0; i < totalLen; i += 1) {
        maxErr = Math.max(
          maxErr,
          Math.abs(stitched.left[i] - srcL[i]),
          Math.abs(stitched.right[i] - srcR[i]),
        );
      }
      expect(maxErr).toBeLessThan(1e-5);
    }

    // Complementary Hann crossfade halves sum strictly to 1.0
    const wOut = buildHannChunkWindow(1000, 0, 250);
    const wIn = buildHannChunkWindow(1000, 250, 0);
    for (let i = 0; i < 250; i += 1) {
      expect(wOut[750 + i] + wIn[i]).toBeCloseTo(1.0, 6);
    }
  });
});

describe('SCNet centered rectangular STFT/iSTFT, FIR downmix & WAV encoding', () => {
  it('round-trips SCNet centered STFT -> iSTFT with < 1e-4 error and 0-sample timing shift', () => {
    const signal = new Float32Array(SCNET_SEGMENT_SAMPLES);
    for (let i = 0; i < signal.length; i += 1) {
      signal[i] =
        0.35 * Math.sin((2 * Math.PI * 110 * i) / 44100) +
        0.2 * Math.sin((2 * Math.PI * 440 * i) / 44100);
    }
    // Inject a sharp transient impulse at sample 100,000 to verify 0-sample shift
    signal[100_000] += 0.4;

    const plane = SCNET_N_FREQS * SCNET_N_FRAMES;
    const real = new Float32Array(plane);
    const imag = new Float32Array(plane);
    computeScnetChannelStft(signal, real, imag);
    const reconstructed = computeScnetChannelIstft(real, imag);

    expect(reconstructed.length).toBe(SCNET_SEGMENT_SAMPLES);
    expect(Math.abs(reconstructed[100_000] - signal[100_000])).toBeLessThan(1e-4);

    let maxErr = 0;
    for (let i = 0; i < signal.length; i += 97) {
      maxErr = Math.max(maxErr, Math.abs(reconstructed[i] - signal[i]));
    }
    expect(maxErr).toBeLessThan(1e-4);

    // Track-level mean/std normalization round-trip
    const norm = normalizeStereoTrack(signal, signal);
    const copyL = norm.left.slice();
    const copyR = norm.right.slice();
    denormalizeStereoTrack(copyL, copyR, norm.mean, norm.std);
    expect(Math.abs(copyL[100_000] - signal[100_000])).toBeLessThan(1e-5);
  });

  it('FIR-downmixes 44.1 kHz stereo to 22.05 kHz mono preserving passband and attenuating aliases', () => {
    const n = 4410; // 0.1s
    const lowL = new Float32Array(n);
    const lowR = new Float32Array(n);
    const highL = new Float32Array(n);
    const highR = new Float32Array(n);
    for (let i = 0; i < n; i += 1) {
      const low = Math.sin((2 * Math.PI * 220 * i) / 44100);
      const high = Math.sin((2 * Math.PI * 16500 * i) / 44100);
      lowL[i] = low;
      lowR[i] = low;
      highL[i] = high;
      highR[i] = high;
    }

    const lowOut = downmixStereo44100ToMono22050(lowL, lowR);
    const highOut = downmixStereo44100ToMono22050(highL, highR);
    expect(lowOut.length).toBe(2205);

    const rms = (arr: Float32Array) => {
      let s = 0;
      for (let i = 50; i < arr.length - 50; i += 1) s += arr[i] * arr[i];
      return Math.sqrt(s / (arr.length - 100));
    };

    expect(rms(lowOut)).toBeGreaterThan(0.68); // ~0.707 for unit sine
    expect(rms(highOut)).toBeLessThan(0.05); // strongly attenuated above 11 kHz
  });

  it('encodes compact 16-bit stereo RIFF/WAVE bytes with clamping', () => {
    const left = new Float32Array([0, 0.5, -0.5, 2.0, Number.NaN]);
    const right = new Float32Array([0, -0.5, 0.5, -2.0, 0]);
    const wav = encodeStereoPcmToWavBytes(left, right, 44100);
    expect(wav.byteLength).toBe(44 + 5 * 4);
    const view = new DataView(wav);
    const riff = String.fromCharCode(
      view.getUint8(0),
      view.getUint8(1),
      view.getUint8(2),
      view.getUint8(3),
    );
    expect(riff).toBe('RIFF');
    expect(view.getUint16(22, true)).toBe(2); // stereo
    expect(view.getUint32(24, true)).toBe(44100);
    expect(view.getUint16(34, true)).toBe(16); // 16-bit PCM
    expect(view.getInt16(44 + 3 * 4, true)).toBe(32767); // clamped +2.0
    expect(view.getInt16(44 + 3 * 4 + 2, true)).toBe(-32768); // clamped -2.0
  });
});

describe('StemSeparator adapters, WebGPU->WASM fallback & session disposal', () => {
  it('routes Htdemucs6sSeparator WebGPU -> WASM fallback, extracts guitar stem, and releases session cleanly', async () => {
    const createdProviders: string[][] = [];
    const released: number[] = [];
    let sessionCount = 0;

    const mockOrt: StemOrtModuleLike = {
      Tensor: class MockTensor implements StemOrtTensorLike {
        data: Float32Array;
        dims: readonly number[];
        constructor(_type: string, data: Float32Array, dims: number[]) {
          this.data = data;
          this.dims = dims;
        }
        dispose = vi.fn();
      },
      InferenceSession: {
        create: async (_buf, opts) => {
          const ep = opts?.executionProviders ?? ['wasm'];
          createdProviders.push(ep);
          const id = ++sessionCount;
          if (ep[0] === 'webgpu') {
            throw new Error('Mock WebGPU init failure');
          }
          const sess: StemOrtSessionLike = {
            inputNames: ['mix'],
            outputNames: ['stems'],
            run: async () => {
              const out = new Float32Array(HTDEMUCS_NUM_STEMS * 2 * HTDEMUCS_SEGMENT_SAMPLES);
              const guitarBase = HTDEMUCS_GUITAR_STEM_INDEX * 2 * HTDEMUCS_SEGMENT_SAMPLES;
              out.fill(0.42, guitarBase, guitarBase + HTDEMUCS_SEGMENT_SAMPLES);
              out.fill(-0.21, guitarBase + HTDEMUCS_SEGMENT_SAMPLES, guitarBase + 2 * HTDEMUCS_SEGMENT_SAMPLES);
              return {
                stems: {
                  data: out,
                  dims: [1, HTDEMUCS_NUM_STEMS, 2, HTDEMUCS_SEGMENT_SAMPLES],
                  dispose: vi.fn(),
                },
              };
            },
            release: async () => {
              released.push(id);
            },
          };
          return sess;
        },
      },
    };

    const sep = createStemSeparator('stem_htdemucs_6s', mockOrt, new ArrayBuffer(16), 'webgpu');
    expect(sep).toBeInstanceOf(Htdemucs6sSeparator);

    const progressMarks: number[] = [];
    const out = await sep.separate(
      new Float32Array(1000).fill(0.1),
      new Float32Array(1000).fill(0.1),
      (f) => progressMarks.push(f),
    );
    expect(createdProviders).toEqual([['webgpu'], ['wasm']]);
    expect(out.backendUsed).toBe('wasm');
    expect(out.left.length).toBe(1000);
    expect(out.left[10]).toBeCloseTo(0.42, 5);
    expect(out.right[10]).toBeCloseTo(-0.21, 5);
    expect(progressMarks).toEqual([1]);

    await sep.dispose();
    expect(released).toHaveLength(1);
  });

  it('routes ScnetBaseSeparator strictly to WASM SIMD even when WebGPU is preferred', async () => {
    const createdProviders: string[][] = [];
    const releaseSpy = vi.fn(async () => undefined);

    const mockOrt: StemOrtModuleLike = {
      Tensor: class MockTensor implements StemOrtTensorLike {
        data: Float32Array;
        dims: readonly number[];
        constructor(_type: string, data: Float32Array, dims: number[]) {
          this.data = data;
          this.dims = dims;
        }
        dispose = vi.fn();
      },
      InferenceSession: {
        create: async (_buf, opts) => {
          createdProviders.push(opts?.executionProviders ?? []);
          return {
            inputNames: ['spectrogram'],
            outputNames: ['separated'],
            run: async (feeds) => {
              // Copy input spectrogram directly into bass stem slot (index 1)
              const spec = feeds.spectrogram.data;
              const plane4 = 4 * SCNET_N_FREQS * SCNET_N_FRAMES;
              const out = new Float32Array(4 * plane4);
              out.set(spec, SCNET_BASS_STEM_INDEX * plane4);
              return {
                separated: {
                  data: out,
                  dims: [1, 4, 4, SCNET_N_FREQS, SCNET_N_FRAMES],
                  dispose: vi.fn(),
                },
              };
            },
            release: releaseSpy,
          };
        },
      },
    };

    const sep = createStemSeparator('stem_scnet_base', mockOrt, new ArrayBuffer(16), 'webgpu');
    expect(sep).toBeInstanceOf(ScnetBaseSeparator);

    const src = new Float32Array(2048);
    for (let i = 0; i < src.length; i += 1) {
      src[i] = 0.25 * Math.sin((2 * Math.PI * 100 * i) / 44100);
    }

    const out = await sep.separate(src, src);
    expect(createdProviders).toEqual([['wasm']]);
    expect(out.backendUsed).toBe('wasm');
    expect(out.left.length).toBe(2048);
    expect(Math.abs(out.left[512] - src[512])).toBeLessThan(1e-3);

    await sep.dispose();
    expect(releaseSpy).toHaveBeenCalledTimes(1);
  });
});
