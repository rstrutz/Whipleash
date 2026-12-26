import transcribeWorkerUrl from './transcribe.worker.ts?worker&url';
import {
  probeHardwareCapability,
  type HardwareCapabilityProfile,
  type HwDemotionEntry,
} from '../hwCapability';
import { TRANSCRIBE_WORKER_FAILED_MESSAGE } from '../messages';
import {
  getTranscribeModelsBaseUrl,
  type InferenceBackendTier,
  type TranscribeModelManifest,
} from '../modelCache';
import {
  TranscribeWorkerError,
  selectInferenceBackend,
  type RawTranscriptionResult,
  type TranscriptionEngine,
  type TranscriptionEngineInput,
  type TranscriptionEngineOptions,
} from './types';
import type { WorkerRequestMessage, WorkerResponseMessage } from './transcribe.worker';

/** 20 seconds of 22,050 Hz mono Float32 PCM (~1.76 MB per chunk) transferred zero-copy. */
export const WORKER_PCM_CHUNK_SAMPLES = 22050 * 20;
/** 15 seconds of 44,100 Hz stereo Float32 PCM (~5.29 MB per chunk) transferred zero-copy. */
export const WORKER_STEREO_CHUNK_SAMPLES = 44100 * 15;

export interface WorkerFactory {
  create(): Worker;
}

export function getTranscribeWorkerScriptUrl(): string {
  return transcribeWorkerUrl;
}

const defaultWorkerFactory: WorkerFactory = {
  create() {
    return new Worker(transcribeWorkerUrl, {
      type: 'module',
    });
  },
};

function createAbortError(): Error {
  if (typeof DOMException !== 'undefined') {
    return new DOMException('Aborted', 'AbortError');
  }
  const err = new Error('Aborted');
  err.name = 'AbortError';
  return err;
}

/**
 * Isolated Dedicated Web Worker implementation of `TranscriptionEngine`
 * backed by Engine V2 (`Guitab E25/E24`, `Okarina L/M + cqt156`, `Beat This! final0/small0 + logmel`,
 * and `chord_model`).
 *
 * - Streams trimmed 22,050 Hz mono PCM chunks via zero-copy Transferables.
 * - Immediately terminates the active worker on `AbortSignal` abort so mobile
 *   CPU and RAM return to idle cleanly.
 * - Resets worker cleanly on unexpected crashes and throws `TranscribeWorkerError`.
 */
export class EngineV2WorkerEngine implements TranscriptionEngine {
  readonly id = 'whipleash-engine-v2';
  private worker: Worker | null = null;
  private runCounter = 0;
  private readonly factory: WorkerFactory;

  constructor(factory: WorkerFactory = defaultWorkerFactory) {
    this.factory = factory;
  }

  private terminateWorker(): void {
    if (this.worker) {
      try {
        this.worker.terminate();
      } catch {
        // Ignore terminate errors
      }
      this.worker = null;
    }
  }

  private ensureWorker(): Worker {
    if (!this.worker) {
      this.worker = this.factory.create();
    }
    return this.worker;
  }

  dispose(): void {
    this.terminateWorker();
  }

  /**
   * Executes the silent 4-tier hardware capability profiler (`T0`–`T3`) inside the
   * Dedicated Web Worker (passing main-thread viewport/pointer hints for mobile/tablet cap).
   */
  async probeHardware(signal?: AbortSignal): Promise<HardwareCapabilityProfile> {
    if (signal?.aborted) {
      throw createAbortError();
    }

    const viewportWidth = typeof window !== 'undefined' ? window.innerWidth : 1280;
    const coarsePointer =
      typeof window !== 'undefined' && typeof window.matchMedia === 'function'
        ? window.matchMedia('(pointer: coarse)').matches
        : false;
    const maxTouchPoints =
      typeof navigator !== 'undefined' ? navigator.maxTouchPoints || 0 : 0;

    const runId = ++this.runCounter;
    let worker: Worker;
    try {
      worker = this.ensureWorker();
    } catch {
      return probeHardwareCapability({ viewportWidth, coarsePointer, maxTouchPoints });
    }

    return new Promise<HardwareCapabilityProfile>((resolve, reject) => {
      let settled = false;

      const cleanup = () => {
        worker.onmessage = null;
        worker.onerror = null;
        worker.onmessageerror = null;
        if (signal) {
          signal.removeEventListener('abort', onAbort);
        }
      };

      const fallbackMainThread = () => {
        if (settled) return;
        settled = true;
        cleanup();
        this.terminateWorker();
        void probeHardwareCapability({ viewportWidth, coarsePointer, maxTouchPoints }).then(
          resolve,
          reject,
        );
      };

      const onAbort = () => {
        if (settled) return;
        settled = true;
        cleanup();
        this.terminateWorker();
        reject(createAbortError());
      };

      if (signal) {
        signal.addEventListener('abort', onAbort, { once: true });
      }

      worker.onerror = fallbackMainThread;
      worker.onmessageerror = fallbackMainThread;
      worker.onmessage = (event: MessageEvent<WorkerResponseMessage>) => {
        if (settled) return;
        const msg = event.data;
        if (!msg || msg.runId !== runId) return;
        if (msg.type === 'hw-profile') {
          settled = true;
          cleanup();
          resolve(msg.profile);
        } else if (msg.type === 'error') {
          fallbackMainThread();
        }
      };

      const probeMsg: WorkerRequestMessage = {
        type: 'probe-hw',
        runId,
        viewportWidth,
        coarsePointer,
        maxTouchPoints,
      };
      worker.postMessage(probeMsg);
    });
  }

  async transcribe(
    input: TranscriptionEngineInput,
    options: TranscriptionEngineOptions = {},
  ): Promise<RawTranscriptionResult> {
    const { signal, onProgress } = options;
    if (signal?.aborted) {
      throw createAbortError();
    }

    const backendTier: InferenceBackendTier = options.backendTier ?? selectInferenceBackend();
    const runId = ++this.runCounter;
    const worker = this.ensureWorker();

    const isStereo = Boolean(input.stereo44100 && input.route.stemModelId);
    const monoInputBuffer =
      !isStereo && input.sampleRate === 44100 && input.pcm44100Mono
        ? input.pcm44100Mono
        : input.pcm22050Mono;
    const monoSampleRate: 22050 | 44100 =
      !isStereo && input.sampleRate === 44100 && input.pcm44100Mono ? 44100 : 22050;

    return new Promise<RawTranscriptionResult>((resolve, reject) => {
      let settled = false;
      let nextChunkIndex = 0;
      const totalSamples = isStereo
        ? Math.min(input.stereo44100!.left.length, input.stereo44100!.right.length)
        : monoInputBuffer.length;
      const chunkSpan = isStereo
        ? WORKER_STEREO_CHUNK_SAMPLES
        : monoSampleRate === 44100
          ? WORKER_STEREO_CHUNK_SAMPLES
          : WORKER_PCM_CHUNK_SAMPLES;
      const totalChunks = Math.max(1, Math.ceil(totalSamples / chunkSpan));

      const cleanup = () => {
        worker.onmessage = null;
        worker.onerror = null;
        worker.onmessageerror = null;
        if (signal) {
          signal.removeEventListener('abort', onAbort);
        }
      };

      const fail = (err: Error, killWorker: boolean) => {
        if (settled) return;
        settled = true;
        cleanup();
        if (killWorker) {
          this.terminateWorker();
        }
        reject(err);
      };

      const onAbort = () => {
        fail(createAbortError(), true);
      };

      const sendNextChunk = () => {
        if (settled) return;
        if (signal?.aborted) {
          onAbort();
          return;
        }
        if (nextChunkIndex >= totalChunks) return;

        const chunkIdx = nextChunkIndex;
        nextChunkIndex += 1;
        const start = chunkIdx * chunkSpan;
        const end = Math.min(totalSamples, start + chunkSpan);
        const isFinal = chunkIdx === totalChunks - 1;

        if (isStereo && input.stereo44100) {
          const leftSlice = input.stereo44100.left.slice(start, end);
          const rightSlice = input.stereo44100.right.slice(start, end);
          const msg: WorkerRequestMessage = {
            type: 'stereo-chunk',
            runId,
            chunkIndex: chunkIdx,
            left: leftSlice,
            right: rightSlice,
            isFinal,
          };
          worker.postMessage(msg, [leftSlice.buffer, rightSlice.buffer]);
          return;
        }

        const slice = monoInputBuffer.slice(start, end);
        const msg: WorkerRequestMessage = {
          type: 'pcm-chunk',
          runId,
          chunkIndex: chunkIdx,
          samples: slice,
          isFinal,
        };
        worker.postMessage(msg, [slice.buffer]);
      };

      if (signal) {
        signal.addEventListener('abort', onAbort, { once: true });
      }

      worker.onerror = () => {
        fail(new TranscribeWorkerError(TRANSCRIBE_WORKER_FAILED_MESSAGE), true);
      };

      worker.onmessageerror = () => {
        fail(new TranscribeWorkerError(TRANSCRIBE_WORKER_FAILED_MESSAGE), true);
      };

      worker.onmessage = (event: MessageEvent<WorkerResponseMessage>) => {
        if (settled) return;
        const msg = event.data;
        if (!msg || msg.runId !== runId) return;

        if (msg.type === 'ready') {
          sendNextChunk();
          return;
        }

        if (msg.type === 'chunk-ack') {
          if (nextChunkIndex < totalChunks) {
            sendNextChunk();
          }
          return;
        }

        if (msg.type === 'progress') {
          onProgress?.({ phase: msg.phase ?? 'transcribing', percent: msg.percent });
          return;
        }

        if (msg.type === 'result') {
          settled = true;
          cleanup();
          const finalResult: RawTranscriptionResult = {
            ...msg.result,
            ...(msg.isolatedStemWav ? { isolatedStemWavBuffer: msg.isolatedStemWav } : {}),
            ...(msg.isolatedStemWavBuffers
              ? { isolatedStemWavBuffers: msg.isolatedStemWavBuffers }
              : {}),
          };
          resolve(finalResult);
          return;
        }

        if (msg.type === 'error') {
          fail(new TranscribeWorkerError(TRANSCRIBE_WORKER_FAILED_MESSAGE), true);
        }
      };

      onProgress?.({ phase: isStereo ? 'separating' : 'transcribing', percent: 0 });
      const initMsg: WorkerRequestMessage = {
        type: 'init',
        runId,
        backendTier,
        totalSamples,
        durationSec: input.durationSec,
        tuningOffsetCents: input.tuningOffsetCents ?? 0,
        route: input.route,
        modelsBaseUrl: input.modelsBaseUrl ?? getTranscribeModelsBaseUrl(),
        manifest: input.manifest ?? { version: 4, ortVersion: '1.31.1', files: {} },
        ...(isStereo ? { hasStereoInput: true } : { pcmSampleRate: monoSampleRate }),
        ...(options.demotedModels && options.demotedModels.length > 0
          ? { demotedModels: [...options.demotedModels] }
          : {}),
      };
      worker.postMessage(initMsg);
    });
  }

  /**
   * Separates a full stereo 44.1 kHz track into all 6 practice stems inside the Dedicated Web Worker.
   * Immediately terminates the worker on AbortSignal abort so ONNX sessions & GPU buffers release cleanly.
   */
  async separateSixStems(
    input: {
      left: Float32Array;
      right: Float32Array;
      durationSec: number;
      stemModelId: 'stem_bs_roformer_6s' | 'stem_htdemucs_6s';
      fallbackStemModelId?: 'stem_htdemucs_6s';
      backendTier: InferenceBackendTier;
      modelsBaseUrl: string;
      manifest: TranscribeModelManifest;
      demotedModels?: readonly string[];
    },
    options: {
      signal?: AbortSignal;
      onProgress?: (percent: number) => void;
    } = {},
  ): Promise<{
    stems: Record<
      'vocals' | 'guitar' | 'bass' | 'piano' | 'drums' | 'other',
      { left: Float32Array; right: Float32Array }
    >;
    backendUsed: InferenceBackendTier;
    stemModelId: 'stem_bs_roformer_6s' | 'stem_htdemucs_6s';
    fallbackUsed?: boolean;
    demotedModels?: HwDemotionEntry[];
  }> {
    const { signal, onProgress } = options;
    if (signal?.aborted) {
      throw createAbortError();
    }

    const runId = ++this.runCounter;
    const worker = this.ensureWorker();
    const totalSamples = Math.min(input.left.length, input.right.length);
    const chunkSpan = WORKER_STEREO_CHUNK_SAMPLES;
    const totalChunks = Math.max(1, Math.ceil(totalSamples / chunkSpan));

    return new Promise((resolve, reject) => {
      let settled = false;
      let nextChunkIndex = 0;

      const cleanup = () => {
        worker.onmessage = null;
        worker.onerror = null;
        worker.onmessageerror = null;
        if (signal) {
          signal.removeEventListener('abort', onAbort);
        }
      };

      const fail = (err: Error, killWorker: boolean) => {
        if (settled) return;
        settled = true;
        cleanup();
        if (killWorker) {
          this.terminateWorker();
        }
        reject(err);
      };

      const onAbort = () => {
        fail(createAbortError(), true);
      };

      const sendNextChunk = () => {
        if (settled) return;
        if (signal?.aborted) {
          onAbort();
          return;
        }
        if (nextChunkIndex >= totalChunks) return;

        const chunkIdx = nextChunkIndex;
        nextChunkIndex += 1;
        const start = chunkIdx * chunkSpan;
        const end = Math.min(totalSamples, start + chunkSpan);
        const isFinal = chunkIdx === totalChunks - 1;

        const leftSlice = input.left.slice(start, end);
        const rightSlice = input.right.slice(start, end);
        const msg: WorkerRequestMessage = {
          type: 'stereo-chunk',
          runId,
          chunkIndex: chunkIdx,
          left: leftSlice,
          right: rightSlice,
          isFinal,
        };
        worker.postMessage(msg, [leftSlice.buffer, rightSlice.buffer]);
      };

      if (signal) {
        signal.addEventListener('abort', onAbort, { once: true });
      }

      worker.onerror = () => {
        fail(new TranscribeWorkerError('Stem separation could not complete on this computer.'), true);
      };
      worker.onmessageerror = () => {
        fail(new TranscribeWorkerError('Stem separation could not complete on this computer.'), true);
      };

      worker.onmessage = (event: MessageEvent<WorkerResponseMessage>) => {
        if (settled) return;
        const msg = event.data;
        if (!msg || msg.runId !== runId) return;

        if (msg.type === 'ready') {
          sendNextChunk();
          return;
        }
        if (msg.type === 'chunk-ack') {
          if (nextChunkIndex < totalChunks) {
            sendNextChunk();
          }
          return;
        }
        if (msg.type === 'progress') {
          onProgress?.(msg.percent);
          return;
        }
        if (msg.type === 'stems-result') {
          settled = true;
          cleanup();
          resolve({
            stems: msg.stems,
            backendUsed: msg.backendUsed,
            stemModelId: msg.stemModelId,
            ...(msg.fallbackUsed ? { fallbackUsed: true } : {}),
            ...(msg.demotedModels ? { demotedModels: msg.demotedModels } : {}),
          });
          return;
        }
        if (msg.type === 'error') {
          fail(
            new TranscribeWorkerError(
              msg.message || 'Stem separation could not complete on this computer.',
            ),
            true,
          );
        }
      };

      const initMsg: WorkerRequestMessage = {
        type: 'init-stems',
        runId,
        backendTier: input.backendTier,
        stemModelId: input.stemModelId,
        ...(input.fallbackStemModelId ? { fallbackStemModelId: input.fallbackStemModelId } : {}),
        totalSamples,
        durationSec: input.durationSec,
        modelsBaseUrl: input.modelsBaseUrl,
        manifest: input.manifest,
        ...(input.demotedModels && input.demotedModels.length > 0
          ? { demotedModels: [...input.demotedModels] }
          : {}),
      };
      worker.postMessage(initMsg);
    });
  }
}
