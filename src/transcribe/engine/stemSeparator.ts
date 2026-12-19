import type { InferenceBackendTier, StemModelAssetId } from '../modelCache';
import {
  HTDEMUCS_GUITAR_STEM_INDEX,
  HTDEMUCS_OVERLAP_SAMPLES,
  HTDEMUCS_SEGMENT_SAMPLES,
  SCNET_BASS_STEM_INDEX,
  SCNET_N_FRAMES,
  SCNET_N_FREQS,
  SCNET_OVERLAP_SAMPLES,
  SCNET_SEGMENT_SAMPLES,
  buildScnetInputSpectrogram,
  denormalizeStereoTrack,
  extractScnetStereoStem,
  normalizeStereoTrack,
  overlapAddStereoChunks,
  planOverlapAddChunks,
} from './stemDsp';

export interface StemOrtTensorLike {
  data: Float32Array;
  dims: readonly number[];
  getData?: () => Promise<Float32Array>;
  dispose?: () => void;
}

export interface StemOrtSessionLike {
  inputNames: readonly string[];
  outputNames: readonly string[];
  run(feeds: Record<string, StemOrtTensorLike>): Promise<Record<string, StemOrtTensorLike>>;
  release(): Promise<void>;
}

export interface StemOrtModuleLike {
  Tensor: new (type: string, data: Float32Array, dims: number[]) => StemOrtTensorLike;
  InferenceSession: {
    create(
      buffer: Uint8Array | ArrayBuffer,
      options?: { executionProviders?: string[]; graphOptimizationLevel?: string },
    ): Promise<StemOrtSessionLike>;
  };
}

export interface StemSeparationResult {
  left: Float32Array;
  right: Float32Array;
  backendUsed: InferenceBackendTier;
  chunksProcessed: number;
}

/**
 * Swappable StemSeparator adapter contract:
 * - Processes stereo 44.1 kHz audio in Hann-windowed overlapping chunks
 * - Emits smooth `[0..1]` progress per chunk
 * - Releases the underlying InferenceSession and byte buffers cleanly on `dispose()`
 */
export interface StemSeparator {
  readonly id: StemModelAssetId;
  readonly targetStem: 'guitar' | 'bass';
  separate(
    left: Float32Array,
    right: Float32Array,
    onProgress?: (fraction: number) => void,
  ): Promise<StemSeparationResult>;
  dispose(): Promise<void>;
}

async function readFloat32Tensor(tensor: StemOrtTensorLike): Promise<Float32Array> {
  if (typeof tensor.getData === 'function') {
    const data = await tensor.getData();
    return data instanceof Float32Array ? data : new Float32Array(data);
  }
  return tensor.data;
}

function isSampleFiniteWindow(arr: Float32Array, offset: number, length: number): boolean {
  const step = Math.max(1, Math.floor(length / 512));
  const end = Math.min(arr.length, offset + length);
  for (let i = offset; i < end; i += step) {
    if (!Number.isFinite(arr[i])) return false;
  }
  return true;
}

/**
 * Desktop Guitar separator backed by `htdemucs_6s_fp16weights.onnx` (MIT, 6-stem).
 * - Prefers WebGPU when available; automatically falls back to multi-threaded WASM SIMD on
 *   session init error, runtime error, or non-finite GPU output.
 * - Uses `graphOptimizationLevel: 'disabled'` on both WebGPU and WASM because both execution
 *   providers share the JSEP 32-bit WASM initialization heap, preventing ORT from constant-folding
 *   FP16 weights into FP32 during session creation (`std::bad_alloc` prevention).
 */
export class Htdemucs6sSeparator implements StemSeparator {
  readonly id: StemModelAssetId = 'stem_htdemucs_6s';
  readonly targetStem = 'guitar' as const;

  private readonly ort: StemOrtModuleLike;
  private modelBytes: ArrayBuffer | null;
  private readonly preferredTier: InferenceBackendTier;
  private session: StemOrtSessionLike | null = null;
  private activeProvider: InferenceBackendTier = 'wasm';

  constructor(
    ort: StemOrtModuleLike,
    modelBytes: ArrayBuffer,
    preferredTier: InferenceBackendTier,
  ) {
    this.ort = ort;
    this.modelBytes = modelBytes;
    this.preferredTier = preferredTier;
  }

  private async ensureSession(forceWasm = false): Promise<StemOrtSessionLike> {
    if (this.session && (!forceWasm || this.activeProvider === 'wasm')) {
      return this.session;
    }
    if (this.session) {
      await this.session.release().catch(() => {});
      this.session = null;
    }
    if (!this.modelBytes) {
      throw new Error('Stem separator has already been disposed');
    }

    if (!forceWasm && this.preferredTier === 'webgpu') {
      try {
        this.session = await this.ort.InferenceSession.create(new Uint8Array(this.modelBytes), {
          executionProviders: ['webgpu'],
          graphOptimizationLevel: 'disabled',
        });
        this.activeProvider = 'webgpu';
        return this.session;
      } catch {
        // Silent automatic fallback to multi-threaded WASM SIMD
      }
    }

    this.session = await this.ort.InferenceSession.create(new Uint8Array(this.modelBytes), {
      executionProviders: ['wasm'],
      graphOptimizationLevel: 'disabled',
    });
    this.activeProvider = 'wasm';
    return this.session;
  }

  async separate(
    left: Float32Array,
    right: Float32Array,
    onProgress?: (fraction: number) => void,
  ): Promise<StemSeparationResult> {
    const totalSamples = Math.min(left.length, right.length);
    if (totalSamples === 0) {
      return {
        left: new Float32Array(0),
        right: new Float32Array(0),
        backendUsed: this.preferredTier,
        chunksProcessed: 0,
      };
    }

    let session = await this.ensureSession(false);
    const plans = planOverlapAddChunks(
      totalSamples,
      HTDEMUCS_SEGMENT_SAMPLES,
      HTDEMUCS_OVERLAP_SAMPLES,
    );
    const segLen = HTDEMUCS_SEGMENT_SAMPLES;
    const chunkOutputs: Array<{ left: Float32Array; right: Float32Array }> = [];
    const mixBuf = new Float32Array(2 * segLen);

    for (let idx = 0; idx < plans.length; idx += 1) {
      const plan = plans[idx];
      mixBuf.fill(0);
      mixBuf.set(left.subarray(plan.start, plan.start + plan.copyLen), 0);
      mixBuf.set(right.subarray(plan.start, plan.start + plan.copyLen), segLen);

      const runChunk = async (
        sess: StemOrtSessionLike,
      ): Promise<{ left: Float32Array; right: Float32Array }> => {
        const inputName = sess.inputNames[0] ?? 'mix';
        const inputTensor = new this.ort.Tensor('float32', mixBuf, [1, 2, segLen]);
        let outputs: Record<string, StemOrtTensorLike>;
        try {
          outputs = await sess.run({ [inputName]: inputTensor });
        } finally {
          inputTensor.dispose?.();
        }
        try {
          const stemsTensor = outputs.stems ?? outputs[sess.outputNames[0]];
          const stemsData = await readFloat32Tensor(stemsTensor);
          const guitarBase = HTDEMUCS_GUITAR_STEM_INDEX * 2 * segLen;
          if (!isSampleFiniteWindow(stemsData, guitarBase, 2 * segLen)) {
            throw new Error('Non-finite stem output detected');
          }
          const outL = stemsData.slice(guitarBase, guitarBase + plan.copyLen);
          const outR = stemsData.slice(guitarBase + segLen, guitarBase + segLen + plan.copyLen);
          return { left: outL, right: outR };
        } finally {
          for (const t of Object.values(outputs)) {
            t.dispose?.();
          }
        }
      };

      let chunkResult: { left: Float32Array; right: Float32Array };
      try {
        chunkResult = await runChunk(session);
      } catch (err) {
        if (this.activeProvider === 'webgpu') {
          session = await this.ensureSession(true);
          chunkResult = await runChunk(session);
        } else {
          throw err;
        }
      }

      chunkOutputs.push(chunkResult);
      onProgress?.((idx + 1) / plans.length);
    }

    const stitched = overlapAddStereoChunks(totalSamples, plans, chunkOutputs);
    return {
      left: stitched.left,
      right: stitched.right,
      backendUsed: this.activeProvider,
      chunksProcessed: plans.length,
    };
  }

  async dispose(): Promise<void> {
    if (this.session) {
      try {
        await this.session.release();
      } catch {
        // Ignore release errors
      }
      this.session = null;
    }
    this.modelBytes = null;
  }
}

/**
 * Desktop Bass separator backed by `scnet_base_fp16.onnx` (MIT, SCNet Base 4-stem).
 * - Routed strictly to multi-threaded WASM SIMD (bidirectional LSTMs run 3-4x faster on CPU SIMD
 *   than WebGPU in ONNX Runtime Web).
 * - Exact upstream `scnet.py` centered rectangular STFT/iSTFT + track mean/std normalization.
 */
export class ScnetBaseSeparator implements StemSeparator {
  readonly id: StemModelAssetId = 'stem_scnet_base';
  readonly targetStem = 'bass' as const;

  private readonly ort: StemOrtModuleLike;
  private modelBytes: ArrayBuffer | null;
  private session: StemOrtSessionLike | null = null;

  constructor(ort: StemOrtModuleLike, modelBytes: ArrayBuffer) {
    this.ort = ort;
    this.modelBytes = modelBytes;
  }

  private async ensureSession(): Promise<StemOrtSessionLike> {
    if (this.session) return this.session;
    if (!this.modelBytes) {
      throw new Error('Stem separator has already been disposed');
    }
    // Strictly multi-threaded WASM SIMD for LSTM-heavy SCNet Base
    this.session = await this.ort.InferenceSession.create(new Uint8Array(this.modelBytes), {
      executionProviders: ['wasm'],
      graphOptimizationLevel: 'all',
    });
    return this.session;
  }

  async separate(
    left: Float32Array,
    right: Float32Array,
    onProgress?: (fraction: number) => void,
  ): Promise<StemSeparationResult> {
    const totalSamples = Math.min(left.length, right.length);
    if (totalSamples === 0) {
      return {
        left: new Float32Array(0),
        right: new Float32Array(0),
        backendUsed: 'wasm',
        chunksProcessed: 0,
      };
    }

    const session = await this.ensureSession();
    const norm = normalizeStereoTrack(left, right);
    const plans = planOverlapAddChunks(
      totalSamples,
      SCNET_SEGMENT_SAMPLES,
      SCNET_OVERLAP_SAMPLES,
    );
    const segLen = SCNET_SEGMENT_SAMPLES;
    const chunkOutputs: Array<{ left: Float32Array; right: Float32Array }> = [];
    const chunkL = new Float32Array(segLen);
    const chunkR = new Float32Array(segLen);

    for (let idx = 0; idx < plans.length; idx += 1) {
      const plan = plans[idx];
      chunkL.fill(0);
      chunkR.fill(0);
      chunkL.set(norm.left.subarray(plan.start, plan.start + plan.copyLen));
      chunkR.set(norm.right.subarray(plan.start, plan.start + plan.copyLen));

      const specData = buildScnetInputSpectrogram(chunkL, chunkR);
      const inputName = session.inputNames[0] ?? 'spectrogram';
      const inputTensor = new this.ort.Tensor('float32', specData, [
        1,
        4,
        SCNET_N_FREQS,
        SCNET_N_FRAMES,
      ]);

      let outputs: Record<string, StemOrtTensorLike>;
      try {
        outputs = await session.run({ [inputName]: inputTensor });
      } finally {
        inputTensor.dispose?.();
      }

      try {
        const sepTensor = outputs.separated ?? outputs[session.outputNames[0]];
        const sepData = await readFloat32Tensor(sepTensor);
        const bassStem = extractScnetStereoStem(sepData, SCNET_BASS_STEM_INDEX);
        chunkOutputs.push({
          left: bassStem.left.slice(0, plan.copyLen),
          right: bassStem.right.slice(0, plan.copyLen),
        });
      } finally {
        for (const t of Object.values(outputs)) {
          t.dispose?.();
        }
      }

      onProgress?.((idx + 1) / plans.length);
    }

    const stitched = overlapAddStereoChunks(totalSamples, plans, chunkOutputs);
    denormalizeStereoTrack(stitched.left, stitched.right, norm.mean, norm.std);

    return {
      left: stitched.left,
      right: stitched.right,
      backendUsed: 'wasm',
      chunksProcessed: plans.length,
    };
  }

  async dispose(): Promise<void> {
    if (this.session) {
      try {
        await this.session.release();
      } catch {
        // Ignore release errors
      }
      this.session = null;
    }
    this.modelBytes = null;
  }
}

export function createStemSeparator(
  modelId: StemModelAssetId,
  ort: StemOrtModuleLike,
  modelBytes: ArrayBuffer,
  preferredTier: InferenceBackendTier,
): StemSeparator {
  if (modelId === 'stem_scnet_base') {
    return new ScnetBaseSeparator(ort, modelBytes);
  }
  return new Htdemucs6sSeparator(ort, modelBytes, preferredTier);
}
