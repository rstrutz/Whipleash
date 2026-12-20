import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { extractStereoResampledSlice, STEM_SAMPLE_RATE } from '../audioSlice';
import {
  BS_ROFORMER_BASS_STEM_INDEX,
  BS_ROFORMER_GUITAR_STEM_INDEX,
  BS_ROFORMER_N_FRAMES,
  BS_ROFORMER_N_FREQS,
  BS_ROFORMER_NUM_STEMS,
  BS_ROFORMER_SEGMENT_SAMPLES,
  HTDEMUCS_BASS_STEM_INDEX,
  HTDEMUCS_GUITAR_STEM_INDEX,
  HTDEMUCS_N_FRAMES,
  HTDEMUCS_N_FREQS,
  HTDEMUCS_NUM_STEMS,
  HTDEMUCS_SEGMENT_SAMPLES,
  SCNET_BASS_STEM_INDEX,
  SCNET_N_FRAMES,
  SCNET_N_FREQS,
  SCNET_SEGMENT_SAMPLES,
  applyHtdemucsGuitarRescueBlend,
  buildHannChunkWindow,
  clampStereoPeakSafe,
  computeBsRoformerStereoStft,
  computeHtdemucsStereoStft,
  computeScnetChannelIstft,
  computeScnetChannelStft,
  computeStereoRms,
  denormalizeStereoTrack,
  downmixStereo44100ToMono22050,
  encodeStereoPcmToWavBytes,
  extractBsRoformerStereoStem,
  extractHtdemucsStereoStem,
  normalizeStereoTrack,
  overlapAddStereoChunks,
  planOverlapAddChunks,
} from './stemDsp';
import {
  BsRoformer6sSeparator,
  Htdemucs6sSeparator,
  ScnetBaseSeparator,
  WebGpuSeparatorFailedError,
  assertValidStemOutputs,
  createStemSeparator,
  withWebGpuErrorScopes,
  type GpuDeviceLike,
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

  it('round-trips BS-RoFormer-SW and Unblend HTDemucs-6s STFT/iSTFT with < 1e-4 error and applies guitar+other rescue blend cleanly', () => {
    // 1. BS-RoFormer-SW STFT/iSTFT (N=2048, hop=512, 176400 samples)
    const bsSig = new Float32Array(BS_ROFORMER_SEGMENT_SAMPLES);
    for (let i = 0; i < bsSig.length; i += 1) {
      bsSig[i] =
        0.3 * Math.sin((2 * Math.PI * 196 * i) / 44100) +
        0.2 * Math.sin((2 * Math.PI * 660 * i) / 44100);
    }
    const bsStft = computeBsRoformerStereoStft(bsSig, bsSig);
    const bsRec = extractBsRoformerStereoStem(bsStft.real, bsStft.imag, 0);
    expect(bsRec.left.length).toBe(BS_ROFORMER_SEGMENT_SAMPLES);
    let bsMaxErr = 0;
    for (let i = 0; i < bsSig.length; i += 97) {
      bsMaxErr = Math.max(bsMaxErr, Math.abs(bsRec.left[i] - bsSig[i]));
    }
    expect(bsMaxErr).toBeLessThan(1e-4);

    // 2. Unblend HTDemucs-6s STFT/iSTFT (N=4096, hop=1024, 343980 samples, dropped Nyquist)
    const hdSig = new Float32Array(HTDEMUCS_SEGMENT_SAMPLES);
    for (let i = 0; i < hdSig.length; i += 1) {
      hdSig[i] =
        0.35 * Math.sin((2 * Math.PI * 146.83 * i) / 44100) +
        0.18 * Math.sin((2 * Math.PI * 587.33 * i) / 44100);
    }
    const hdStft = computeHtdemucsStereoStft(hdSig, hdSig);
    const zeroWave = new Float32Array(2 * HTDEMUCS_SEGMENT_SAMPLES);
    const hdRec = extractHtdemucsStereoStem(hdStft.real, hdStft.imag, zeroWave, 0);
    expect(hdRec.left.length).toBe(HTDEMUCS_SEGMENT_SAMPLES);
    let hdMaxErr = 0;
    for (let i = 4096; i < hdSig.length - 4096; i += 137) {
      hdMaxErr = Math.max(hdMaxErr, Math.abs(hdRec.left[i] - hdSig[i]));
    }
    expect(hdMaxErr).toBeLessThan(1e-4);

    // 3. HTDemucs guitar + other rescue blend triggers ONLY when guitar collapses abnormally low
    const collapsedGuitar = { left: new Float32Array(1000).fill(0.002), right: new Float32Array(1000).fill(0.002) };
    const strongOther = { left: new Float32Array(1000).fill(0.15), right: new Float32Array(1000).fill(0.15) };
    const rescued = applyHtdemucsGuitarRescueBlend(collapsedGuitar, strongOther);
    expect(rescued.rescuedWithOther).toBe(true);
    expect(rescued.left[10]).toBeCloseTo(0.002 + 0.15 * 0.85, 5);

    const healthyGuitar = { left: new Float32Array(1000).fill(0.12), right: new Float32Array(1000).fill(0.12) };
    const untouched = applyHtdemucsGuitarRescueBlend(healthyGuitar, strongOther);
    expect(untouched.rescuedWithOther).toBe(false);
    expect(untouched.left[10]).toBeCloseTo(0.12, 5);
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

describe('StemSeparator adapters, single-pass dual extraction & WebGPU error-scope guard', () => {
  it('routes Htdemucs6sSeparator WebGPU -> WASM fallback, extracts guitar + bass in ONE forward pass, and releases session cleanly', async () => {
    const createdProviders: string[][] = [];
    const released: number[] = [];
    let sessionCount = 0;
    let runCalls = 0;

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
            inputNames: ['spec_real', 'spec_imag', 'audio'],
            outputNames: ['out_spec_real', 'out_spec_imag', 'out_wave'],
            run: async () => {
              runCalls += 1;
              const specPlane = 2 * HTDEMUCS_N_FREQS * HTDEMUCS_N_FRAMES;
              const outSpecRe = new Float32Array(HTDEMUCS_NUM_STEMS * specPlane);
              const outSpecIm = new Float32Array(HTDEMUCS_NUM_STEMS * specPlane);
              const outWave = new Float32Array(HTDEMUCS_NUM_STEMS * 2 * HTDEMUCS_SEGMENT_SAMPLES);

              const guitarBase = HTDEMUCS_GUITAR_STEM_INDEX * 2 * HTDEMUCS_SEGMENT_SAMPLES;
              outWave.fill(0.42, guitarBase, guitarBase + HTDEMUCS_SEGMENT_SAMPLES);
              outWave.fill(-0.21, guitarBase + HTDEMUCS_SEGMENT_SAMPLES, guitarBase + 2 * HTDEMUCS_SEGMENT_SAMPLES);

              const bassBase = HTDEMUCS_BASS_STEM_INDEX * 2 * HTDEMUCS_SEGMENT_SAMPLES;
              outWave.fill(0.31, bassBase, bassBase + HTDEMUCS_SEGMENT_SAMPLES);
              outWave.fill(0.31, bassBase + HTDEMUCS_SEGMENT_SAMPLES, bassBase + 2 * HTDEMUCS_SEGMENT_SAMPLES);

              return {
                out_spec_real: {
                  data: outSpecRe,
                  dims: [1, HTDEMUCS_NUM_STEMS, 2, HTDEMUCS_N_FREQS, HTDEMUCS_N_FRAMES],
                  dispose: vi.fn(),
                },
                out_spec_imag: {
                  data: outSpecIm,
                  dims: [1, HTDEMUCS_NUM_STEMS, 2, HTDEMUCS_N_FREQS, HTDEMUCS_N_FRAMES],
                  dispose: vi.fn(),
                },
                out_wave: {
                  data: outWave,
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
    // Use non-constant signal so track std > 0
    const srcL = new Float32Array(1000);
    const srcR = new Float32Array(1000);
    for (let i = 0; i < 1000; i += 1) {
      srcL[i] = 0.25 * Math.sin((2 * Math.PI * 110 * i) / 44100);
      srcR[i] = 0.25 * Math.sin((2 * Math.PI * 110 * i) / 44100);
    }

    const out = await sep.separate(srcL, srcR, {
      targets: ['guitar', 'bass'],
      onProgress: (f) => progressMarks.push(f),
    });
    expect(createdProviders).toEqual([['webgpu'], ['wasm']]);
    expect(runCalls).toBe(1); // Single-pass dual extraction!
    expect(out.backendUsed).toBe('wasm');
    expect(out.left.length).toBe(1000);
    expect(out.stems.guitar?.left.length).toBe(1000);
    expect(out.stems.bass?.left.length).toBe(1000);
    expect(Math.abs(out.stems.guitar!.left[10])).toBeGreaterThan(0.05);
    expect(Math.abs(out.stems.bass!.left[10])).toBeGreaterThan(0.03);
    expect(progressMarks).toEqual([1]);

    await sep.dispose();
    expect(released).toHaveLength(1);
  });

  it('extracts dual guitar + bass in ONE pass via BsRoformer6sSeparator and enforces WebGPU error-scope + energy guards', async () => {
    let runCalls = 0;
    const pushedScopes: string[] = [];
    let mockGpuError: { message: string } | null = null;

    const mockDevice: GpuDeviceLike = {
      pushErrorScope: (filter) => {
        pushedScopes.push(filter);
      },
      popErrorScope: async () => {
        const err = mockGpuError;
        mockGpuError = null;
        return err;
      },
    };

    const mockOrt: StemOrtModuleLike = {
      env: { webgpu: { device: mockDevice } },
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
          expect(opts?.executionProviders).toEqual(['webgpu']);
          expect(opts?.graphOptimizationLevel).toBe('disabled');
          return {
            inputNames: ['spec_real', 'spec_imag'],
            outputNames: ['out_spec_real', 'out_spec_imag'],
            run: async (feeds) => {
              runCalls += 1;
              const inRe = feeds.spec_real.data;
              const inIm = feeds.spec_imag.data;
              const plane = 2 * BS_ROFORMER_N_FREQS * BS_ROFORMER_N_FRAMES;
              const outRe = new Float32Array(BS_ROFORMER_NUM_STEMS * plane);
              const outIm = new Float32Array(BS_ROFORMER_NUM_STEMS * plane);
              // Copy input spectrogram into both guitar (4) and bass (0) stems
              outRe.set(inRe, BS_ROFORMER_GUITAR_STEM_INDEX * plane);
              outIm.set(inIm, BS_ROFORMER_GUITAR_STEM_INDEX * plane);
              outRe.set(inRe, BS_ROFORMER_BASS_STEM_INDEX * plane);
              outIm.set(inIm, BS_ROFORMER_BASS_STEM_INDEX * plane);
              return {
                out_spec_real: {
                  data: outRe,
                  dims: [1, BS_ROFORMER_NUM_STEMS, 2, BS_ROFORMER_N_FREQS, BS_ROFORMER_N_FRAMES],
                  dispose: vi.fn(),
                },
                out_spec_imag: {
                  data: outIm,
                  dims: [1, BS_ROFORMER_NUM_STEMS, 2, BS_ROFORMER_N_FREQS, BS_ROFORMER_N_FRAMES],
                  dispose: vi.fn(),
                },
              };
            },
            release: vi.fn(async () => undefined),
          };
        },
      },
    };

    const sep = createStemSeparator('stem_bs_roformer_6s', mockOrt, new ArrayBuffer(16), 'webgpu');
    expect(sep).toBeInstanceOf(BsRoformer6sSeparator);

    const src = new Float32Array(4096);
    for (let i = 0; i < src.length; i += 1) {
      src[i] = 0.25 * Math.sin((2 * Math.PI * 220 * i) / 44100);
    }

    const out = await sep.separate(src, src, { targets: ['guitar', 'bass'] });
    expect(runCalls).toBe(1);
    expect(out.backendUsed).toBe('webgpu');
    expect(pushedScopes).toEqual(['validation', 'out-of-memory', 'internal']);
    expect(Math.abs(out.stems.guitar!.left[1024] - src[1024])).toBeLessThan(1e-3);
    expect(Math.abs(out.stems.bass!.left[1024] - src[1024])).toBeLessThan(1e-3);

    // WebGPU validation/OOM error scope MUST throw WebGpuSeparatorFailedError
    mockGpuError = { message: 'Shader validation failed on Split node' };
    await expect(withWebGpuErrorScopes(mockOrt, async () => 'ok')).rejects.toBeInstanceOf(
      WebGpuSeparatorFailedError,
    );

    // Collapsed silent or NaN GPU output MUST throw WebGpuSeparatorFailedError
    expect(() =>
      assertValidStemOutputs(
        [{ left: new Float32Array(100), right: new Float32Array(100) }],
        0.15,
        'BS-RoFormer-6s',
      ),
    ).toThrow(WebGpuSeparatorFailedError);
    expect(() =>
      assertValidStemOutputs(
        [{ left: new Float32Array([Number.NaN]), right: new Float32Array([0]) }],
        0.15,
        'BS-RoFormer-6s',
      ),
    ).toThrow(WebGpuSeparatorFailedError);

    await sep.dispose();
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

  it('preserves unity gain on normal stems and safely peak-scales hot stems exceeding 0.99', () => {
    const normalL = new Float32Array([0.1, -0.2, 0.35, -0.4]);
    const normalR = new Float32Array([0.05, -0.15, 0.25, -0.3]);
    const resNormal = clampStereoPeakSafe(normalL, normalR, 0.99);
    expect(resNormal.scaled).toBe(false);
    expect(normalL[2]).toBeCloseTo(0.35, 6);

    const hotL = new Float32Array([0.5, -1.5, 0.75, 0.2]);
    const hotR = new Float32Array([0.4, -0.8, 0.6, 0.1]);
    const resHot = clampStereoPeakSafe(hotL, hotR, 0.99);
    expect(resHot.scaled).toBe(true);
    expect(resHot.peakBefore).toBeCloseTo(1.5, 5);
    expect(Math.abs(hotL[1])).toBeCloseTo(0.99, 5);
    expect(hotR[1]).toBeCloseTo(-0.8 * (0.99 / 1.5), 5);
  });
});

const LOCAL_HTDEMUCS_PATH = resolve(process.cwd(), '.cache/r2-models/htdemucs_6s_fp16.onnx');
const HAS_LOCAL_HTDEMUCS = existsSync(LOCAL_HTDEMUCS_PATH);

describe.skipIf(!HAS_LOCAL_HTDEMUCS)(
  'real Node ONNX Unblend htdemucs_6s Bass stem gain/peak sanity check',
  () => {
    it('denormalizes Bass stem cleanly to match true input mix bass RMS with zero over-amplification or clipping', async () => {
      const ort = await import('onnxruntime-web/wasm');
      ort.env.wasm.numThreads = 1;
      ort.env.logLevel = 'error';

      const modelBuf = readFileSync(LOCAL_HTDEMUCS_PATH);
      const arrayBuf = modelBuf.buffer.slice(
        modelBuf.byteOffset,
        modelBuf.byteOffset + modelBuf.byteLength,
      );
      const sep = new Htdemucs6sSeparator(
        ort as unknown as StemOrtModuleLike,
        arrayBuf,
        'wasm',
      );

      // 4.0s stereo clip containing G3 guitar harmonics + 0.16-peak (0.1131 RMS) 82.41 Hz E2 bass
      const sr = 44100;
      const len = sr * 4;
      const left = new Float32Array(len);
      const right = new Float32Array(len);
      for (let i = 0; i < len; i += 1) {
        const t = i / sr;
        const beatPos = t % 0.5;
        const env = Math.exp(-beatPos * 5.5);
        const f0 = 196;
        const gtr =
          env *
          (0.18 * Math.sin(2 * Math.PI * f0 * t) +
            0.12 * Math.sin(2 * Math.PI * f0 * 2 * t) +
            0.08 * Math.sin(2 * Math.PI * f0 * 3 * t));
        const bass = 0.16 * Math.sin(2 * Math.PI * 82.41 * t);
        left[i] = gtr * 0.9 + bass;
        right[i] = gtr * 0.55 + bass;
      }

      try {
        const out = await sep.separate(left, right, { targets: ['guitar', 'bass'] });
        const bassStem = out.stems.bass!;
        const bassRms = computeStereoRms(bassStem.left, bassStem.right);
        let bassPeak = 0;
        for (let i = 0; i < bassStem.left.length; i += 1) {
          bassPeak = Math.max(bassPeak, Math.abs(bassStem.left[i]), Math.abs(bassStem.right[i]));
        }

        // True bass sine RMS is 0.1131 (peak 0.16): denormalized Bass must match mix level cleanly (never ~0.90!)
        expect(bassRms).toBeGreaterThan(0.06);
        expect(bassRms).toBeLessThan(0.22);
        expect(bassPeak).toBeLessThan(0.35);
      } finally {
        await sep.dispose();
      }
    }, 60_000);
  },
);
