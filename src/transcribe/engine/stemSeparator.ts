import type { InferenceBackendTier, StemModelAssetId } from '../modelCache';
import type { OrtExternalDataBinding } from '../opfsWeightStore';
import {
  BS_ROFORMER_BASS_STEM_INDEX,
  BS_ROFORMER_DRUMS_STEM_INDEX,
  BS_ROFORMER_GUITAR_STEM_INDEX,
  BS_ROFORMER_N_FRAMES,
  BS_ROFORMER_N_FREQS,
  BS_ROFORMER_OTHER_STEM_INDEX,
  BS_ROFORMER_OVERLAP_SAMPLES,
  BS_ROFORMER_PIANO_STEM_INDEX,
  BS_ROFORMER_SEGMENT_SAMPLES,
  BS_ROFORMER_VOCALS_STEM_INDEX,
  HTDEMUCS_BASS_STEM_INDEX,
  HTDEMUCS_DRUMS_STEM_INDEX,
  HTDEMUCS_GUITAR_STEM_INDEX,
  HTDEMUCS_N_FRAMES,
  HTDEMUCS_N_FREQS,
  HTDEMUCS_NORM_EPSILON,
  HTDEMUCS_OTHER_STEM_INDEX,
  HTDEMUCS_OVERLAP_SAMPLES,
  HTDEMUCS_PIANO_STEM_INDEX,
  HTDEMUCS_SEGMENT_SAMPLES,
  HTDEMUCS_VOCALS_STEM_INDEX,
  SCNET_BASS_STEM_INDEX,
  SCNET_DRUMS_STEM_INDEX,
  SCNET_N_FRAMES,
  SCNET_N_FREQS,
  SCNET_OVERLAP_SAMPLES,
  SCNET_SEGMENT_SAMPLES,
  SCNET_VOCALS_STEM_INDEX,
  applyHtdemucsGuitarRescueBlend,
  buildScnetInputSpectrogram,
  clampStereoPeakSafe,
  computeBsRoformerStereoStft,
  computeHtdemucsStereoStft,
  computeStereoRms,
  denormalizeStereoTrack,
  extractBsRoformerStereoStem,
  extractHtdemucsStereoStem,
  extractScnetStereoStem,
  normalizeStereoTrack,
  overlapAddStereoChunks,
  planOverlapAddChunks,
} from './stemDsp';

export type StemTargetName = 'vocals' | 'guitar' | 'bass' | 'piano' | 'drums' | 'other';

export interface StereoStemTrack {
  left: Float32Array;
  right: Float32Array;
}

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

export interface GpuErrorLike {
  message?: string;
}

export interface GpuDeviceLike {
  pushErrorScope(filter: 'validation' | 'out-of-memory' | 'internal'): void;
  popErrorScope(): Promise<GpuErrorLike | null>;
}

export interface StemOrtModuleLike {
  env?: {
    webgpu?: {
      device?: Promise<GpuDeviceLike | null | undefined> | GpuDeviceLike | null;
    };
  };
  Tensor: new (type: string, data: Float32Array, dims: number[]) => StemOrtTensorLike;
  InferenceSession: {
    create(
      buffer: Uint8Array | ArrayBuffer,
      options?: {
        executionProviders?: string[];
        graphOptimizationLevel?: string;
        externalData?: readonly OrtExternalDataBinding[];
      },
    ): Promise<StemOrtSessionLike>;
  };
}

export interface StemSeparateOptions {
  /** Requested stem(s) to extract in a single forward pass (defaults to separator's primary stem). */
  targets?: readonly StemTargetName[];
  onProgress?: (fraction: number) => void;
  signal?: AbortSignal;
}

export interface StemSeparationResult {
  /** Primary target stem (backwards-compatible with single-stem callers). */
  left: Float32Array;
  right: Float32Array;
  /** Extracted stereo stem(s) keyed by stem name (`guitar`, `bass`, or both in one pass). */
  stems: Partial<Record<StemTargetName, StereoStemTrack>>;
  backendUsed: InferenceBackendTier;
  chunksProcessed: number;
  rescuedWithOther?: boolean;
}

/**
 * Thrown when a WebGPU-only separator (e.g. `BsRoformer6sSeparator`) fails WebGPU init,
 * hits a WebGPU validation/OOM error scope, or produces non-finite / collapsed silent output,
 * signaling the worker to fall back cleanly to the hardened `htdemucs_6s_fp16.onnx` separator.
 */
export class WebGpuSeparatorFailedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'WebGpuSeparatorFailedError';
  }
}

/**
 * Swappable StemSeparator adapter contract:
 * - Processes stereo 44.1 kHz audio in Hann-windowed overlapping chunks
 * - Extracts 1 or 2 target stems (`guitar`, `bass`, or both) from ONE forward pass per chunk
 * - Emits smooth `[0..1]` progress per chunk
 * - Releases the underlying InferenceSession and byte buffers cleanly on `dispose()`
 */
export interface StemSeparator {
  readonly id: StemModelAssetId;
  readonly targetStem: StemTargetName;
  readonly supportedStems: readonly StemTargetName[];
  separate(
    left: Float32Array,
    right: Float32Array,
    optionsOrProgress?: StemSeparateOptions | ((fraction: number) => void),
  ): Promise<StemSeparationResult>;
  dispose(): Promise<void>;
}

const WEBGPU_ERROR_FILTERS: readonly ('validation' | 'out-of-memory' | 'internal')[] = [
  'validation',
  'out-of-memory',
  'internal',
];

async function resolveOrtWebGpuDevice(ort: StemOrtModuleLike): Promise<GpuDeviceLike | null> {
  const raw = ort.env?.webgpu?.device;
  if (!raw) return null;
  try {
    const resolved = await raw;
    if (
      resolved &&
      typeof resolved.pushErrorScope === 'function' &&
      typeof resolved.popErrorScope === 'function'
    ) {
      return resolved;
    }
  } catch {
    // Ignore device probe errors
  }
  return null;
}

/**
 * Wraps a WebGPU `session.run()` call in `validation`, `out-of-memory`, and `internal`
 * error scopes (popped in reverse inside `finally`) so silent WebGPU shader/buffer errors
 * ALWAYS throw and trigger automatic fallback rather than emitting garbled or silent audio.
 */
export async function withWebGpuErrorScopes<T>(
  ort: StemOrtModuleLike,
  fn: () => Promise<T>,
): Promise<T> {
  const device = await resolveOrtWebGpuDevice(ort);
  if (!device) {
    return fn();
  }

  for (const filter of WEBGPU_ERROR_FILTERS) {
    device.pushErrorScope(filter);
  }

  let gpuError: string | undefined;
  let value: T;
  try {
    value = await fn();
  } finally {
    for (let i = WEBGPU_ERROR_FILTERS.length - 1; i >= 0; i -= 1) {
      const err = await device.popErrorScope().catch(() => null);
      if (err && gpuError === undefined) {
        gpuError = `WebGPU ${WEBGPU_ERROR_FILTERS[i]} error: ${err.message || 'unknown GPU failure'}`;
      }
    }
  }

  if (gpuError !== undefined) {
    throw new WebGpuSeparatorFailedError(gpuError);
  }
  return value;
}

async function readFloat32Tensor(tensor: StemOrtTensorLike): Promise<Float32Array> {
  if (typeof tensor.getData === 'function') {
    const data = await tensor.getData();
    return data instanceof Float32Array ? data : new Float32Array(data);
  }
  return tensor.data;
}

function isFiniteArray(arr: Float32Array, length = arr.length): boolean {
  const step = Math.max(1, Math.floor(length / 1024));
  const end = Math.min(arr.length, length);
  for (let i = 0; i < end; i += step) {
    if (!Number.isFinite(arr[i])) return false;
  }
  return true;
}

/**
 * Verifies finite samples and non-zero RMS energy on separated stems when the input mix
 * has real audio energy (`inputRms > 0.002`), catching silent GPU buffer failures.
 */
export function assertValidStemOutputs(
  stems: ReadonlyArray<StereoStemTrack>,
  inputRms: number,
  label: string,
): void {
  let maxStemRms = 0;
  for (const s of stems) {
    if (!isFiniteArray(s.left) || !isFiniteArray(s.right)) {
      throw new WebGpuSeparatorFailedError(`${label}: non-finite stem output detected`);
    }
    const r = computeStereoRms(s.left, s.right);
    if (!Number.isFinite(r)) {
      throw new WebGpuSeparatorFailedError(`${label}: non-finite stem RMS detected`);
    }
    if (r > maxStemRms) maxStemRms = r;
  }
  if (inputRms > 0.002 && maxStemRms < 1e-5) {
    throw new WebGpuSeparatorFailedError(
      `${label}: stem output collapsed to silence (inputRms=${inputRms.toFixed(4)}, outputRms=${maxStemRms.toExponential(2)})`,
    );
  }
}

function normalizeSeparateOptions(
  defaultTarget: StemTargetName,
  supported: readonly StemTargetName[],
  optionsOrProgress?: StemSeparateOptions | ((fraction: number) => void),
): { targets: StemTargetName[]; onProgress?: (fraction: number) => void; signal?: AbortSignal } {
  const opts: StemSeparateOptions =
    typeof optionsOrProgress === 'function'
      ? { onProgress: optionsOrProgress }
      : (optionsOrProgress ?? {});
  const requested = opts.targets && opts.targets.length > 0 ? opts.targets : [defaultTarget];
  const valid: StemTargetName[] = [];
  for (const t of requested) {
    if (supported.includes(t) && !valid.includes(t)) {
      valid.push(t);
    }
  }
  return {
    targets: valid.length > 0 ? valid : [defaultTarget],
    onProgress: opts.onProgress,
    signal: opts.signal,
  };
}

function throwIfAborted(signal?: AbortSignal): void {
  if (!signal?.aborted) return;
  if (typeof DOMException !== 'undefined') {
    throw new DOMException('Aborted', 'AbortError');
  }
  const err = new Error('Aborted');
  err.name = 'AbortError';
  throw err;
}

/**
 * Primary Desktop WebGPU 6-Stem separator backed by `elicwhite/bs-roformer-sw-6stem-onnx`
 * (`bs_roformer_sw_6stem_fp16.onnx`, MIT-tagged, 4 s chunks, positive axes & <= 7-way trees).
 *
 * - Runs strictly on WebGPU (`graphOptimizationLevel: 'disabled'`).
 * - Wraps every `session.run()` in WebGPU `validation`/`out-of-memory`/`internal` error scopes
 *   plus finite & non-zero RMS verification; throws `WebGpuSeparatorFailedError` on failure
 *   so the worker falls back cleanly to `Htdemucs6sSeparator` on multi-threaded WASM SIMD.
 * - Extracts both `guitar` (`stem[4]`) and `bass` (`stem[0]`) in ONE forward pass when requested.
 */
export class BsRoformer6sSeparator implements StemSeparator {
  readonly id: StemModelAssetId = 'stem_bs_roformer_6s';
  readonly targetStem: StemTargetName = 'guitar';
  readonly supportedStems: readonly StemTargetName[] = [
    'vocals',
    'guitar',
    'bass',
    'piano',
    'drums',
    'other',
  ];

  private readonly ort: StemOrtModuleLike;
  private modelBytes: ArrayBuffer | null;
  private session: StemOrtSessionLike | null = null;

  constructor(ort: StemOrtModuleLike, modelBytes: ArrayBuffer) {
    this.ort = ort;
    this.modelBytes = modelBytes;
  }

  private async ensureWebGpuSession(): Promise<StemOrtSessionLike> {
    if (this.session) return this.session;
    if (!this.modelBytes) {
      throw new WebGpuSeparatorFailedError('Stem separator has already been disposed');
    }
    try {
      this.session = await this.ort.InferenceSession.create(new Uint8Array(this.modelBytes), {
        executionProviders: ['webgpu'],
        graphOptimizationLevel: 'disabled',
      });
      return this.session;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new WebGpuSeparatorFailedError(`BS-RoFormer WebGPU init failed: ${msg}`);
    }
  }

  async separate(
    left: Float32Array,
    right: Float32Array,
    optionsOrProgress?: StemSeparateOptions | ((fraction: number) => void),
  ): Promise<StemSeparationResult> {
    const { targets, onProgress, signal } = normalizeSeparateOptions(
      this.targetStem,
      this.supportedStems,
      optionsOrProgress,
    );
    throwIfAborted(signal);
    const totalSamples = Math.min(left.length, right.length);
    if (totalSamples === 0) {
      const empty: StereoStemTrack = { left: new Float32Array(0), right: new Float32Array(0) };
      const stems: Partial<Record<StemTargetName, StereoStemTrack>> = {};
      for (const t of targets) stems[t] = empty;
      return {
        left: empty.left,
        right: empty.right,
        stems,
        backendUsed: 'webgpu',
        chunksProcessed: 0,
      };
    }

    const inputRms = computeStereoRms(left, right);
    const session = await this.ensureWebGpuSession();
    const plans = planOverlapAddChunks(
      totalSamples,
      BS_ROFORMER_SEGMENT_SAMPLES,
      BS_ROFORMER_OVERLAP_SAMPLES,
    );
    const segLen = BS_ROFORMER_SEGMENT_SAMPLES;
    const chunkL = new Float32Array(segLen);
    const chunkR = new Float32Array(segLen);

    const perTargetChunks: Record<StemTargetName, StereoStemTrack[]> = {
      vocals: [],
      guitar: [],
      bass: [],
      piano: [],
      drums: [],
      other: [],
    };
    const bsStemIndexMap: Record<StemTargetName, number> = {
      vocals: BS_ROFORMER_VOCALS_STEM_INDEX,
      guitar: BS_ROFORMER_GUITAR_STEM_INDEX,
      bass: BS_ROFORMER_BASS_STEM_INDEX,
      piano: BS_ROFORMER_PIANO_STEM_INDEX,
      drums: BS_ROFORMER_DRUMS_STEM_INDEX,
      other: BS_ROFORMER_OTHER_STEM_INDEX,
    };

    for (let idx = 0; idx < plans.length; idx += 1) {
      throwIfAborted(signal);
      const plan = plans[idx];
      chunkL.fill(0);
      chunkR.fill(0);
      chunkL.set(left.subarray(plan.start, plan.start + plan.copyLen));
      chunkR.set(right.subarray(plan.start, plan.start + plan.copyLen));

      const stft = computeBsRoformerStereoStft(chunkL, chunkR);
      const specRealIn = new this.ort.Tensor('float32', stft.real, [
        1,
        2,
        BS_ROFORMER_N_FREQS,
        BS_ROFORMER_N_FRAMES,
      ]);
      const specImagIn = new this.ort.Tensor('float32', stft.imag, [
        1,
        2,
        BS_ROFORMER_N_FREQS,
        BS_ROFORMER_N_FRAMES,
      ]);

      let outputs: Record<string, StemOrtTensorLike>;
      try {
        outputs = await withWebGpuErrorScopes(this.ort, () =>
          session.run({
            spec_real: specRealIn,
            spec_imag: specImagIn,
          }),
        );
      } catch (err) {
        if (err instanceof WebGpuSeparatorFailedError) throw err;
        throw new WebGpuSeparatorFailedError(
          `BS-RoFormer WebGPU run failed: ${err instanceof Error ? err.message : String(err)}`,
        );
      } finally {
        specRealIn.dispose?.();
        specImagIn.dispose?.();
      }

      try {
        const outRealTensor = outputs.out_spec_real ?? outputs[session.outputNames[0]];
        const outImagTensor = outputs.out_spec_imag ?? outputs[session.outputNames[1]];
        const outReal = await readFloat32Tensor(outRealTensor);
        const outImag = await readFloat32Tensor(outImagTensor);

        for (const t of targets) {
          const extracted = extractBsRoformerStereoStem(outReal, outImag, bsStemIndexMap[t]);
          perTargetChunks[t].push({
            left: extracted.left.slice(0, plan.copyLen),
            right: extracted.right.slice(0, plan.copyLen),
          });
        }
      } finally {
        for (const t of Object.values(outputs)) {
          t.dispose?.();
        }
      }

      onProgress?.((idx + 1) / plans.length);
    }

    const stems: Partial<Record<StemTargetName, StereoStemTrack>> = {};
    const producedList: StereoStemTrack[] = [];
    for (const t of targets) {
      const stitched = overlapAddStereoChunks(totalSamples, plans, perTargetChunks[t]);
      stems[t] = stitched;
      producedList.push(stitched);
    }

    assertValidStemOutputs(producedList, inputRms, 'BS-RoFormer-6s');

    const primary = stems[targets[0]] ?? producedList[0];
    return {
      left: primary.left,
      right: primary.right,
      stems,
      backendUsed: 'webgpu',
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
 * Universal Desktop 6-Stem separator backed by `Ryan5453/unblend`'s browser-hardened
 * `htdemucs_6s_fp16.onnx` (`~55.8 MB`, external JS STFT/iSTFT + `out_wave` branch).
 *
 * - Prefers WebGPU when requested (strictly guarded by WebGPU error scopes + energy check)
 *   and falls back automatically to multi-threaded WASM SIMD on the same in-memory weights.
 * - Supports single-pass dual `guitar` (`stem[4]`) + `bass` (`stem[1]`) extraction.
 * - Includes automatic `guitar + other` rescue blend when `stem[4]` energy collapses low
 *   relative to `stem[2]` (`other`).
 */
export class Htdemucs6sSeparator implements StemSeparator {
  readonly id: StemModelAssetId = 'stem_htdemucs_6s';
  readonly targetStem: StemTargetName = 'guitar';
  readonly supportedStems: readonly StemTargetName[] = [
    'vocals',
    'guitar',
    'bass',
    'piano',
    'drums',
    'other',
  ];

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
    optionsOrProgress?: StemSeparateOptions | ((fraction: number) => void),
  ): Promise<StemSeparationResult> {
    const { targets, onProgress, signal } = normalizeSeparateOptions(
      this.targetStem,
      this.supportedStems,
      optionsOrProgress,
    );
    throwIfAborted(signal);
    const totalSamples = Math.min(left.length, right.length);
    if (totalSamples === 0) {
      const empty: StereoStemTrack = { left: new Float32Array(0), right: new Float32Array(0) };
      const stems: Partial<Record<StemTargetName, StereoStemTrack>> = {};
      for (const t of targets) stems[t] = empty;
      return {
        left: empty.left,
        right: empty.right,
        stems,
        backendUsed: this.preferredTier,
        chunksProcessed: 0,
      };
    }

    const inputRms = computeStereoRms(left, right);
    const norm = normalizeStereoTrack(left, right, HTDEMUCS_NORM_EPSILON);
    const plans = planOverlapAddChunks(
      totalSamples,
      HTDEMUCS_SEGMENT_SAMPLES,
      HTDEMUCS_OVERLAP_SAMPLES,
    );
    const segLen = HTDEMUCS_SEGMENT_SAMPLES;
    const chunkL = new Float32Array(segLen);
    const chunkR = new Float32Array(segLen);
    const audioPlanar = new Float32Array(2 * segLen);
    const wantsGuitar = targets.includes('guitar');
    const wantsBass = targets.includes('bass');
    const wantsPiano = targets.includes('piano');
    const wantsDrums = targets.includes('drums');
    const wantsVocals = targets.includes('vocals');
    const wantsOther = targets.includes('other');

    const runPass = async (forceWasm: boolean): Promise<StemSeparationResult> => {
      const session = await this.ensureSession(forceWasm);
      const guitarChunks: StereoStemTrack[] = [];
      const otherChunks: StereoStemTrack[] = [];
      const bassChunks: StereoStemTrack[] = [];
      const pianoChunks: StereoStemTrack[] = [];
      const drumsChunks: StereoStemTrack[] = [];
      const vocalsChunks: StereoStemTrack[] = [];

      for (let idx = 0; idx < plans.length; idx += 1) {
        throwIfAborted(signal);
        const plan = plans[idx];
        chunkL.fill(0);
        chunkR.fill(0);
        chunkL.set(norm.left.subarray(plan.start, plan.start + plan.copyLen));
        chunkR.set(norm.right.subarray(plan.start, plan.start + plan.copyLen));
        audioPlanar.set(chunkL, 0);
        audioPlanar.set(chunkR, segLen);

        const stft = computeHtdemucsStereoStft(chunkL, chunkR);
        const specRealIn = new this.ort.Tensor('float32', stft.real, [
          1,
          2,
          HTDEMUCS_N_FREQS,
          HTDEMUCS_N_FRAMES,
        ]);
        const specImagIn = new this.ort.Tensor('float32', stft.imag, [
          1,
          2,
          HTDEMUCS_N_FREQS,
          HTDEMUCS_N_FRAMES,
        ]);
        const audioIn = new this.ort.Tensor('float32', audioPlanar, [1, 2, segLen]);

        let outputs: Record<string, StemOrtTensorLike>;
        try {
          const invoke = () =>
            session.run({
              spec_real: specRealIn,
              spec_imag: specImagIn,
              audio: audioIn,
            });
          outputs =
            this.activeProvider === 'webgpu'
              ? await withWebGpuErrorScopes(this.ort, invoke)
              : await invoke();
        } finally {
          specRealIn.dispose?.();
          specImagIn.dispose?.();
          audioIn.dispose?.();
        }

        try {
          const outReal = await readFloat32Tensor(
            outputs.out_spec_real ?? outputs[session.outputNames[0]],
          );
          const outImag = await readFloat32Tensor(
            outputs.out_spec_imag ?? outputs[session.outputNames[1]],
          );
          const outWave = await readFloat32Tensor(
            outputs.out_wave ?? outputs[session.outputNames[2]],
          );

          if (wantsGuitar) {
            const g = extractHtdemucsStereoStem(
              outReal,
              outImag,
              outWave,
              HTDEMUCS_GUITAR_STEM_INDEX,
            );
            guitarChunks.push({
              left: g.left.slice(0, plan.copyLen),
              right: g.right.slice(0, plan.copyLen),
            });
          }
          if (wantsGuitar || wantsOther) {
            const o = extractHtdemucsStereoStem(
              outReal,
              outImag,
              outWave,
              HTDEMUCS_OTHER_STEM_INDEX,
            );
            otherChunks.push({
              left: o.left.slice(0, plan.copyLen),
              right: o.right.slice(0, plan.copyLen),
            });
          }
          if (wantsBass) {
            const b = extractHtdemucsStereoStem(
              outReal,
              outImag,
              outWave,
              HTDEMUCS_BASS_STEM_INDEX,
            );
            bassChunks.push({
              left: b.left.slice(0, plan.copyLen),
              right: b.right.slice(0, plan.copyLen),
            });
          }
          if (wantsPiano) {
            const p = extractHtdemucsStereoStem(
              outReal,
              outImag,
              outWave,
              HTDEMUCS_PIANO_STEM_INDEX,
            );
            pianoChunks.push({
              left: p.left.slice(0, plan.copyLen),
              right: p.right.slice(0, plan.copyLen),
            });
          }
          if (wantsDrums) {
            const d = extractHtdemucsStereoStem(
              outReal,
              outImag,
              outWave,
              HTDEMUCS_DRUMS_STEM_INDEX,
            );
            drumsChunks.push({
              left: d.left.slice(0, plan.copyLen),
              right: d.right.slice(0, plan.copyLen),
            });
          }
          if (wantsVocals) {
            const v = extractHtdemucsStereoStem(
              outReal,
              outImag,
              outWave,
              HTDEMUCS_VOCALS_STEM_INDEX,
            );
            vocalsChunks.push({
              left: v.left.slice(0, plan.copyLen),
              right: v.right.slice(0, plan.copyLen),
            });
          }
        } finally {
          for (const t of Object.values(outputs)) {
            t.dispose?.();
          }
        }

        onProgress?.((idx + 1) / plans.length);
      }

      const stems: Partial<Record<StemTargetName, StereoStemTrack>> = {};
      const producedList: StereoStemTrack[] = [];
      let rescuedWithOther = false;

      if (wantsGuitar && !wantsOther) {
        const stitchedG = overlapAddStereoChunks(totalSamples, plans, guitarChunks);
        const stitchedO = overlapAddStereoChunks(totalSamples, plans, otherChunks);
        denormalizeStereoTrack(stitchedG.left, stitchedG.right, norm.mean, norm.std, HTDEMUCS_NORM_EPSILON);
        denormalizeStereoTrack(stitchedO.left, stitchedO.right, norm.mean, norm.std, HTDEMUCS_NORM_EPSILON);
        const blended = applyHtdemucsGuitarRescueBlend(stitchedG, stitchedO);
        clampStereoPeakSafe(blended.left, blended.right, 0.99);
        rescuedWithOther = blended.rescuedWithOther;
        stems.guitar = { left: blended.left, right: blended.right };
        producedList.push(stems.guitar);
      } else {
        if (wantsGuitar) {
          const stitchedG = overlapAddStereoChunks(totalSamples, plans, guitarChunks);
          denormalizeStereoTrack(stitchedG.left, stitchedG.right, norm.mean, norm.std, HTDEMUCS_NORM_EPSILON);
          clampStereoPeakSafe(stitchedG.left, stitchedG.right, 0.99);
          stems.guitar = stitchedG;
          producedList.push(stitchedG);
        }
        if (wantsOther) {
          const stitchedO = overlapAddStereoChunks(totalSamples, plans, otherChunks);
          denormalizeStereoTrack(stitchedO.left, stitchedO.right, norm.mean, norm.std, HTDEMUCS_NORM_EPSILON);
          clampStereoPeakSafe(stitchedO.left, stitchedO.right, 0.99);
          stems.other = stitchedO;
          producedList.push(stitchedO);
        }
      }

      const finalizeSimpleStem = (
        key: 'bass' | 'piano' | 'drums' | 'vocals',
        chunks: StereoStemTrack[],
      ) => {
        const stitched = overlapAddStereoChunks(totalSamples, plans, chunks);
        denormalizeStereoTrack(stitched.left, stitched.right, norm.mean, norm.std, HTDEMUCS_NORM_EPSILON);
        clampStereoPeakSafe(stitched.left, stitched.right, 0.99);
        stems[key] = stitched;
        producedList.push(stitched);
      };

      if (wantsBass) finalizeSimpleStem('bass', bassChunks);
      if (wantsPiano) finalizeSimpleStem('piano', pianoChunks);
      if (wantsDrums) finalizeSimpleStem('drums', drumsChunks);
      if (wantsVocals) finalizeSimpleStem('vocals', vocalsChunks);

      assertValidStemOutputs(producedList, inputRms, 'HTDemucs-6s');

      const primary = stems[targets[0]] ?? producedList[0];
      return {
        left: primary.left,
        right: primary.right,
        stems,
        backendUsed: this.activeProvider,
        chunksProcessed: plans.length,
        ...(rescuedWithOther ? { rescuedWithOther: true } : {}),
      };
    };

    try {
      return await runPass(false);
    } catch (err) {
      if (this.activeProvider === 'webgpu') {
        return runPass(true);
      }
      throw err;
    }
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
 * Desktop Bass-only fast separator backed by `scnet_base_fp16.onnx` (MIT, SCNet Base 4-stem).
 * - Routed strictly to multi-threaded WASM SIMD (bidirectional LSTMs run 3-4x faster on CPU SIMD
 *   than WebGPU in ONNX Runtime Web).
 * - Exact upstream `scnet.py` centered rectangular STFT/iSTFT + track mean/std normalization.
 */
export class ScnetBaseSeparator implements StemSeparator {
  readonly id: StemModelAssetId = 'stem_scnet_base';
  readonly targetStem: StemTargetName = 'bass';
  readonly supportedStems: readonly StemTargetName[] = ['bass', 'drums', 'vocals'];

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
    optionsOrProgress?: StemSeparateOptions | ((fraction: number) => void),
  ): Promise<StemSeparationResult> {
    const { targets, onProgress, signal } = normalizeSeparateOptions(
      this.targetStem,
      this.supportedStems,
      optionsOrProgress,
    );
    throwIfAborted(signal);
    const totalSamples = Math.min(left.length, right.length);
    if (totalSamples === 0) {
      const empty: StereoStemTrack = { left: new Float32Array(0), right: new Float32Array(0) };
      const stems: Partial<Record<StemTargetName, StereoStemTrack>> = {};
      for (const t of targets) stems[t] = empty;
      return {
        left: empty.left,
        right: empty.right,
        stems,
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
    const perTargetChunks: Partial<Record<StemTargetName, StereoStemTrack[]>> = {};
    for (const t of targets) {
      perTargetChunks[t] = [];
    }
    const scnetIndexMap: Record<'bass' | 'drums' | 'vocals', number> = {
      drums: SCNET_DRUMS_STEM_INDEX,
      bass: SCNET_BASS_STEM_INDEX,
      vocals: SCNET_VOCALS_STEM_INDEX,
    };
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
        for (const t of targets) {
          if (t === 'guitar' || t === 'piano' || t === 'other') continue;
          const stemOut = extractScnetStereoStem(sepData, scnetIndexMap[t]);
          perTargetChunks[t]!.push({
            left: stemOut.left.slice(0, plan.copyLen),
            right: stemOut.right.slice(0, plan.copyLen),
          });
        }
      } finally {
        for (const t of Object.values(outputs)) {
          t.dispose?.();
        }
      }

      onProgress?.((idx + 1) / plans.length);
    }

    const stems: Partial<Record<StemTargetName, StereoStemTrack>> = {};
    for (const t of targets) {
      const chunks = perTargetChunks[t];
      if (!chunks) continue;
      const stitched = overlapAddStereoChunks(totalSamples, plans, chunks);
      denormalizeStereoTrack(stitched.left, stitched.right, norm.mean, norm.std);
      clampStereoPeakSafe(stitched.left, stitched.right, 0.99);
      stems[t] = stitched;
    }

    const primary = stems[targets[0]] ?? Object.values(stems)[0]!;
    return {
      left: primary.left,
      right: primary.right,
      stems,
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

/**
 * Engine V4 Desktop WebGPU 4-stem separator backed by `SCNet-XL` (`scnet_xl_fp16.onnx`, MIT,
 * `<= 100 MB` OPFS external-data shards). Delivers transient-faithful drum separation on T2/T3.
 *
 * - Runs strictly on WebGPU (`graphOptimizationLevel: 'disabled'`) wrapped in WebGPU
 *   `validation` / `out-of-memory` / `internal` error scopes + finite & non-zero RMS checks.
 * - Throws `WebGpuSeparatorFailedError` on failure so the worker falls back seamlessly to
 *   `ScnetBaseSeparator` (`stem_scnet_base`) or the 6-stem drums stem and latches demotion.
 */
export class ScnetXlSeparator implements StemSeparator {
  readonly id: StemModelAssetId = 'stem_scnet_xl';
  readonly targetStem: StemTargetName = 'drums';
  readonly supportedStems: readonly StemTargetName[] = ['drums', 'bass', 'vocals'];

  private readonly ort: StemOrtModuleLike;
  private modelBytes: ArrayBuffer | null;
  private readonly externalData?: readonly OrtExternalDataBinding[];
  private session: StemOrtSessionLike | null = null;

  constructor(
    ort: StemOrtModuleLike,
    modelBytes: ArrayBuffer,
    externalData?: readonly OrtExternalDataBinding[],
  ) {
    this.ort = ort;
    this.modelBytes = modelBytes;
    this.externalData = externalData;
  }

  private async ensureWebGpuSession(): Promise<StemOrtSessionLike> {
    if (this.session) return this.session;
    if (!this.modelBytes) {
      throw new WebGpuSeparatorFailedError('SCNet-XL separator has already been disposed');
    }
    try {
      this.session = await this.ort.InferenceSession.create(new Uint8Array(this.modelBytes), {
        executionProviders: ['webgpu'],
        graphOptimizationLevel: 'disabled',
        ...(this.externalData && this.externalData.length > 0
          ? { externalData: this.externalData }
          : {}),
      });
      return this.session;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new WebGpuSeparatorFailedError(`SCNet-XL WebGPU init failed: ${msg}`);
    }
  }

  async separate(
    left: Float32Array,
    right: Float32Array,
    optionsOrProgress?: StemSeparateOptions | ((fraction: number) => void),
  ): Promise<StemSeparationResult> {
    const { targets, onProgress, signal } = normalizeSeparateOptions(
      this.targetStem,
      this.supportedStems,
      optionsOrProgress,
    );
    throwIfAborted(signal);
    const totalSamples = Math.min(left.length, right.length);
    if (totalSamples === 0) {
      const empty: StereoStemTrack = { left: new Float32Array(0), right: new Float32Array(0) };
      const stems: Partial<Record<StemTargetName, StereoStemTrack>> = {};
      for (const t of targets) stems[t] = empty;
      return {
        left: empty.left,
        right: empty.right,
        stems,
        backendUsed: 'webgpu',
        chunksProcessed: 0,
      };
    }

    const inputRms = computeStereoRms(left, right);
    const session = await this.ensureWebGpuSession();
    const norm = normalizeStereoTrack(left, right);
    const plans = planOverlapAddChunks(
      totalSamples,
      SCNET_SEGMENT_SAMPLES,
      SCNET_OVERLAP_SAMPLES,
    );
    const segLen = SCNET_SEGMENT_SAMPLES;
    const perTargetChunks: Partial<Record<StemTargetName, StereoStemTrack[]>> = {};
    for (const t of targets) {
      perTargetChunks[t] = [];
    }
    const scnetIndexMap: Record<'bass' | 'drums' | 'vocals', number> = {
      drums: SCNET_DRUMS_STEM_INDEX,
      bass: SCNET_BASS_STEM_INDEX,
      vocals: SCNET_VOCALS_STEM_INDEX,
    };
    const chunkL = new Float32Array(segLen);
    const chunkR = new Float32Array(segLen);

    for (let idx = 0; idx < plans.length; idx += 1) {
      throwIfAborted(signal);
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
        outputs = await withWebGpuErrorScopes(this.ort, () =>
          session.run({ [inputName]: inputTensor }),
        );
      } catch (err) {
        if (err instanceof WebGpuSeparatorFailedError) throw err;
        throw new WebGpuSeparatorFailedError(
          `SCNet-XL WebGPU run failed: ${err instanceof Error ? err.message : String(err)}`,
        );
      } finally {
        inputTensor.dispose?.();
      }

      try {
        const sepTensor = outputs.separated ?? outputs[session.outputNames[0]];
        const sepData = await readFloat32Tensor(sepTensor);
        for (const t of targets) {
          if (t === 'guitar' || t === 'piano' || t === 'other') continue;
          const stemOut = extractScnetStereoStem(sepData, scnetIndexMap[t]);
          perTargetChunks[t]!.push({
            left: stemOut.left.slice(0, plan.copyLen),
            right: stemOut.right.slice(0, plan.copyLen),
          });
        }
      } finally {
        for (const t of Object.values(outputs)) {
          t.dispose?.();
        }
      }

      onProgress?.((idx + 1) / plans.length);
    }

    const stems: Partial<Record<StemTargetName, StereoStemTrack>> = {};
    const producedList: StereoStemTrack[] = [];
    for (const t of targets) {
      const chunks = perTargetChunks[t];
      if (!chunks) continue;
      const stitched = overlapAddStereoChunks(totalSamples, plans, chunks);
      denormalizeStereoTrack(stitched.left, stitched.right, norm.mean, norm.std);
      clampStereoPeakSafe(stitched.left, stitched.right, 0.99);
      stems[t] = stitched;
      producedList.push(stitched);
    }

    assertValidStemOutputs(producedList, inputRms, 'SCNet-XL');

    const primary = stems[targets[0]] ?? producedList[0];
    return {
      left: primary.left,
      right: primary.right,
      stems,
      backendUsed: 'webgpu',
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
  externalData?: readonly OrtExternalDataBinding[],
): StemSeparator {
  if (modelId === 'stem_scnet_xl') {
    return new ScnetXlSeparator(ort, modelBytes, externalData);
  }
  if (modelId === 'stem_scnet_base') {
    return new ScnetBaseSeparator(ort, modelBytes);
  }
  if (modelId === 'stem_bs_roformer_6s') {
    return new BsRoformer6sSeparator(ort, modelBytes);
  }
  return new Htdemucs6sSeparator(ort, modelBytes, preferredTier);
}
