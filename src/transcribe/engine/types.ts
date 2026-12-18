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
 * Hardware tiering rule (reusing Phase 2.2-1's Safari/WebKit detector):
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
