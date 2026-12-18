import { TRANSCRIBE_WORKER_FAILED_MESSAGE } from '../messages';
import {
  detectDeviceTier,
  type DeviceTierEnvironment,
} from '../deviceTier';
import type { InferenceBackendTier } from '../modelCache';

export interface RawNoteCandidate {
  startSec: number;
  endSec: number;
  midiPitch: number;
  confidence: number;
  pitchBends?: number[];
}

export interface BeatEstimate {
  beatsSec: number[];
  downbeatsSec: number[];
  estimatedBpm: number | null;
  confidence: number;
}

export interface RawTranscriptionResult {
  engineId: string;
  backendUsed: InferenceBackendTier;
  durationSec: number;
  notes: RawNoteCandidate[];
  beats: BeatEstimate;
  elapsedMs: number;
  /** Estimated global tuning drift from A440 in cents (clamped within +/-45 cents, 0 when in tune). */
  tuningOffsetCents?: number;
}

export type TranscribeProgressPhase = 'downloading' | 'transcribing';

export interface TranscribeProgress {
  phase: TranscribeProgressPhase;
  percent: number;
  loadedBytes?: number;
  totalBytes?: number;
}

export interface TranscriptionEngineInput {
  pcm22050Mono: Float32Array;
  sampleRate: 22050;
  durationSec: number;
  /** Optional pre-estimated global A440 tuning offset in cents (clamped +/-45 cents). */
  tuningOffsetCents?: number;
}

export interface TranscriptionEngineOptions {
  signal?: AbortSignal;
  onProgress?: (progress: TranscribeProgress) => void;
  backendTier?: InferenceBackendTier;
}

export interface TranscriptionEngine {
  readonly id: string;
  transcribe(
    input: TranscriptionEngineInput,
    options?: TranscriptionEngineOptions,
  ): Promise<RawTranscriptionResult>;
  dispose(): void;
}

export class TranscribeWorkerError extends Error {
  constructor(message = TRANSCRIBE_WORKER_FAILED_MESSAGE) {
    super(message);
    this.name = 'TranscribeWorkerError';
  }
}

export interface BackendSelectionEnvironment extends DeviceTierEnvironment {
  hasWebGpu?: boolean;
}

/**
 * Hardware tiering rule (reusing the shared Safari/WebKit detector):
 * - Safari / iOS WebKit: unconditionally force plain single-threaded WASM (never Safari WebGPU).
 * - Mobile touch devices: force single-threaded WASM for flat predictable peak RAM.
 * - Capable Desktop with `navigator.gpu`: attempt WebGPU first (with silent automatic fallback
 *   to single-threaded WASM inside the worker on init error, unsupported op, or device loss).
 */
export function selectInferenceBackend(
  env?: BackendSelectionEnvironment,
): InferenceBackendTier {
  const tier = detectDeviceTier(env);
  if (tier.isSafariOrWebKit || tier.isMobileOrTouch) {
    return 'wasm';
  }

  const hasWebGpu =
    env?.hasWebGpu !== undefined
      ? env.hasWebGpu
      : typeof navigator !== 'undefined' && 'gpu' in navigator && Boolean((navigator as Navigator & { gpu?: unknown }).gpu);

  return hasWebGpu ? 'webgpu' : 'wasm';
}

export interface WorkerWasmThreadingEnv {
  crossOriginIsolated?: boolean;
  hasSharedArrayBuffer?: boolean;
  hardwareConcurrency?: number;
  /** Max thread cap for the active inference stage (defaults to 1 in Phase 2.2-6). */
  maxThreads?: number;
}

/**
 * Resolves safe ORT WASM thread count inside the transcription worker.
 * Always degrades gracefully to single-threaded WASM (`1`) whenever
 * `self.crossOriginIsolated` is `false` or `SharedArrayBuffer` is unavailable.
 */
export function resolveWorkerWasmThreadCount(env?: WorkerWasmThreadingEnv): number {
  const isolated =
    env?.crossOriginIsolated !== undefined
      ? env.crossOriginIsolated
      : typeof self !== 'undefined' && Boolean((self as { crossOriginIsolated?: boolean }).crossOriginIsolated);
  const hasSab =
    env?.hasSharedArrayBuffer !== undefined
      ? env.hasSharedArrayBuffer
      : typeof SharedArrayBuffer !== 'undefined';

  if (!isolated || !hasSab) {
    return 1;
  }

  const maxThreads = Math.max(1, Math.trunc(env?.maxThreads ?? 1));
  if (maxThreads <= 1) {
    return 1;
  }

  const cores =
    env?.hardwareConcurrency ??
    (typeof navigator !== 'undefined' && Number.isFinite(navigator.hardwareConcurrency)
      ? navigator.hardwareConcurrency
      : 1);

  return Math.max(1, Math.min(maxThreads, Math.trunc(cores)));
}
