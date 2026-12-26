import { TRANSCRIBE_WORKER_FAILED_MESSAGE } from '../messages';
import type { MeterId, NoteArticulation } from '../draftDocument';
import type { DetectedKeySignature } from '../keySignature';
import { detectDeviceTier, type DeviceTierEnvironment } from '../deviceTier';
import type { HwDemotionEntry } from '../hwCapability';
import type {
  InferenceBackendTier,
  ModelSizeTier,
  StemModelAssetId,
  TranscribeModelManifest,
  TranscriptionRoute,
} from '../modelCache';
import type { TranscribeInstrument } from '../tunings';

export type NoteEngineId = 'guitab' | 'okarina' | 'transkun' | 'game' | 'swift_f0' | 'adtof';

export type DrumPieceId =
  | 'kick'
  | 'snare'
  | 'tom'
  | 'tom-high'
  | 'tom-mid'
  | 'tom-floor'
  | 'hihat-closed'
  | 'hihat-open'
  | 'cymbal'
  | 'crash'
  | 'ride';

export type DrumDynamics = 'ghost' | 'normal' | 'accent';

export interface RawNoteCandidate {
  startSec: number;
  endSec: number;
  midiPitch: number;
  confidence: number;
  pitchBends?: number[];
  /** Optional audio-matched 1-based guitar string (`1` = high E, `6` = low E) from Guitab. */
  detectedString?: number;
  /** Optional audio-matched fret (`0..19`) from Guitab (Standard tuning, capo 0). */
  detectedFret?: number;
  /** Optional pure-TS detected guitar bend / legato slide articulation. */
  articulation?: NoteArticulation;
  /** Optional canonical drum kit piece for Drums tracks (with closed/open hi-hat, 3 toms, ride/crash). */
  drumPiece?: DrumPieceId;
  /** Optional expressive drum hit dynamics (`'ghost'` soft snare/kick vs `'accent'`). */
  drumDynamics?: DrumDynamics;
  /** Optional MIDI velocity (`1..127`) predicted by `Transkun v2` (piano) or `LarsNet` (drums). */
  velocity?: number;
  /** Optional sustain-pedal (CC64) extended release timestamp in seconds for piano `Let notes ring`. */
  sustainedEndSec?: number;
  /** Optional hand-part assignment (`'right'` Treble G2 / `'left'` Bass F4) from `PM2S` or C4 fallback. */
  hand?: 'right' | 'left';
}

export interface RawTrackTranscription {
  instrument: TranscribeInstrument;
  noteEngine: NoteEngineId;
  notes: RawNoteCandidate[];
  chords?: RawChordSpan[];
  tuningOffsetCents?: number;
  /** Optional symbolic key signature predicted by `PM2S` for Piano tracks. */
  detectedKeySignature?: DetectedKeySignature;
  /** Optional symbolic meter predicted by `PM2S` for Piano tracks. */
  detectedMeter?: MeterId;
}

export interface RawChordSpan {
  startSec: number;
  endSec: number;
  label: string;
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
  /** Confident musical chord spans detected above the tab (optional). */
  chords?: RawChordSpan[];
  elapsedMs: number;
  /** Estimated global tuning drift from A440 in cents (clamped within +/-45 cents, 0 when in tune). */
  tuningOffsetCents?: number;
  noteEngine?: NoteEngineId;
  modelTier?: ModelSizeTier;
  stemModelId?: StemModelAssetId;
  stemBackendUsed?: InferenceBackendTier;
  stemElapsedMs?: number;
  /** True when primary WebGPU 6-stem separator fell back to hardened fallback separator. */
  stemFallbackUsed?: boolean;
  /** True when HTDemucs-6s rescued low-energy guitar stem using the `other` stem. */
  stemRescuedWithOther?: boolean;
  /** Optional symbolic key signature predicted by `PM2S` for Piano tracks. */
  detectedKeySignature?: DetectedKeySignature;
  /** Optional symbolic meter predicted by `PM2S` for Piano tracks. */
  detectedMeter?: MeterId;
  /** Multi-track transcription seam for single-pass multi-stem extraction. */
  tracks?: Partial<Record<TranscribeInstrument, RawTrackTranscription>>;
  /** Transient 16-bit stereo WAV buffer transferred from worker; stripped before storing `raw`. */
  isolatedStemWavBuffer?: ArrayBuffer;
  /** Transient per-stem 16-bit stereo WAV buffers transferred from worker for multi-stem runs. */
  isolatedStemWavBuffers?: Partial<Record<'guitar' | 'bass' | 'piano' | 'drums' | 'vocals', ArrayBuffer>>;
  /** Per-model WebGPU auto-demotion latches tripped during this run (persisted by main thread). */
  demotedModels?: HwDemotionEntry[];
  /** True when a T3 High-detail run hit a WebGPU fault and seamlessly completed on Standard. */
  detailDemotedToStandard?: boolean;
  /** True when invisible auto-gated room cleanup ran cleanly on wet audio. */
  deReverbApplied?: boolean;
}

export type TranscribeProgressPhase = 'downloading' | 'separating' | 'transcribing';

export interface TranscribeProgress {
  phase: TranscribeProgressPhase;
  percent: number;
  loadedBytes?: number;
  totalBytes?: number;
  missingBytes?: number;
  hasUncachedStem?: boolean;
}

export interface TranscriptionEngineInput {
  pcm22050Mono: Float32Array;
  /** Optional full-bandwidth 44.1 kHz mono slice supplied for Solo Drums and Desktop Vocals. */
  pcm44100Mono?: Float32Array;
  /** 44.1 kHz stereo slice supplied strictly for Desktop `Full mix` stem separation. */
  stereo44100?: {
    left: Float32Array;
    right: Float32Array;
  };
  sampleRate: 22050 | 44100;
  durationSec: number;
  route: TranscriptionRoute;
  /** Optional pre-estimated global A440 tuning offset in cents (clamped +/-45 cents). */
  tuningOffsetCents?: number;
  modelsBaseUrl?: string;
  manifest?: TranscribeModelManifest;
}

export interface TranscriptionEngineOptions {
  signal?: AbortSignal;
  onProgress?: (progress: TranscribeProgress) => void;
  backendTier?: InferenceBackendTier;
  /** Pre-existing per-model WebGPU demotion keys from `whipleash:hwCapabilityCache`. */
  demotedModels?: readonly string[];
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
 * Selects Desktop (`E25`, `Okarina L`, `Beat This! final0`) vs Mobile (`E24`, `Okarina M`, `small0`)
 * model sizes. Desktop Safari uses Desktop-quality models on WASM SIMD; touch/mobile devices use
 * lean Mobile checkpoints for fast downloads and predictable peak RAM.
 */
export function selectModelSizeTier(env?: DeviceTierEnvironment): ModelSizeTier {
  const tier = detectDeviceTier(env);
  return tier.isMobileOrTouch ? 'mobile' : 'desktop';
}

/**
 * Hardware tiering rule (reusing the shared Safari/WebKit detector):
 * - Safari / iOS WebKit: unconditionally force WASM SIMD (never Safari WebGPU).
 * - Mobile touch devices: force WASM SIMD for flat predictable peak RAM.
 * - Capable Desktop with `navigator.gpu`: attempt WebGPU first (with silent automatic fallback
 *   to WASM SIMD inside the worker on init error, unsupported op, or device loss).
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
      : typeof navigator !== 'undefined' &&
        'gpu' in navigator &&
        Boolean((navigator as Navigator & { gpu?: unknown }).gpu);

  return hasWebGpu ? 'webgpu' : 'wasm';
}

export interface WorkerWasmThreadingEnv {
  crossOriginIsolated?: boolean;
  hasSharedArrayBuffer?: boolean;
  hardwareConcurrency?: number;
  /** Max thread cap for multi-threaded WASM SIMD (defaults to 4 when isolated). */
  maxThreads?: number;
}

/**
 * Resolves safe ORT WASM thread count inside the transcription worker.
 * Uses multi-threaded WASM SIMD (up to `maxThreads`, default 4) when `self.crossOriginIsolated`
 * and `SharedArrayBuffer` are available; always degrades gracefully to single-threaded WASM (`1`)
 * otherwise.
 */
export function resolveWorkerWasmThreadCount(env?: WorkerWasmThreadingEnv): number {
  const isolated =
    env?.crossOriginIsolated !== undefined
      ? env.crossOriginIsolated
      : typeof self !== 'undefined' &&
        Boolean((self as { crossOriginIsolated?: boolean }).crossOriginIsolated);
  const hasSab =
    env?.hasSharedArrayBuffer !== undefined
      ? env.hasSharedArrayBuffer
      : typeof SharedArrayBuffer !== 'undefined';

  if (!isolated || !hasSab) {
    return 1;
  }

  const maxThreads = Math.max(1, Math.trunc(env?.maxThreads ?? 4));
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

/**
 * Monotonic piecewise-linear calibration mapping a model's validated onset threshold `thOn`
 * onto Whipleash's Stage 3 default sensitivity threshold (`0.50` = 50% slider).
 * - `rawProb === thOn` -> `0.50`
 * - `rawProb < thOn` -> smoothly spans `[0, 0.50)` (accessible when dragging sensitivity toward More)
 * - `rawProb > thOn` -> smoothly spans `(0.50, 1.00]` (filterable when dragging sensitivity toward Fewer)
 */
export function calibrateOnsetConfidence(rawProb: number, thOn: number): number {
  if (!Number.isFinite(rawProb) || rawProb <= 0) return 0;
  const safeTh = Math.max(0.05, Math.min(0.95, Number.isFinite(thOn) ? thOn : 0.5));
  const clamped = Math.max(0, Math.min(1, rawProb));
  let mapped: number;
  if (clamped <= safeTh) {
    mapped = 0.5 * (clamped / safeTh);
  } else {
    mapped = 0.5 + 0.5 * ((clamped - safeTh) / (1 - safeTh));
  }
  return Math.round(Math.max(0, Math.min(1, mapped)) * 1000) / 1000;
}
