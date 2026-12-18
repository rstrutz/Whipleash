import transcribeWorkerUrl from './transcribe.worker.ts?worker&url';
import { TRANSCRIBE_WORKER_FAILED_MESSAGE } from '../messages';
import {
  getTranscribeModelsBaseUrl,
  type InferenceBackendTier,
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

    return new Promise<RawTranscriptionResult>((resolve, reject) => {
      let settled = false;
      let nextChunkIndex = 0;
      const totalSamples = input.pcm22050Mono.length;
      const totalChunks = Math.max(1, Math.ceil(totalSamples / WORKER_PCM_CHUNK_SAMPLES));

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
        const start = chunkIdx * WORKER_PCM_CHUNK_SAMPLES;
        const end = Math.min(totalSamples, start + WORKER_PCM_CHUNK_SAMPLES);
        const slice = input.pcm22050Mono.slice(start, end);
        const isFinal = chunkIdx === totalChunks - 1;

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
          onProgress?.({ phase: 'transcribing', percent: msg.percent });
          return;
        }

        if (msg.type === 'result') {
          settled = true;
          cleanup();
          resolve(msg.result);
          return;
        }

        if (msg.type === 'error') {
          fail(new TranscribeWorkerError(TRANSCRIBE_WORKER_FAILED_MESSAGE), true);
        }
      };

      onProgress?.({ phase: 'transcribing', percent: 0 });
      const initMsg: WorkerRequestMessage = {
        type: 'init',
        runId,
        backendTier,
        totalSamples,
        durationSec: input.durationSec,
        tuningOffsetCents: input.tuningOffsetCents ?? 0,
        route: input.route,
        modelsBaseUrl: input.modelsBaseUrl ?? getTranscribeModelsBaseUrl(),
        manifest: input.manifest ?? { version: 2, ortVersion: '1.31.1', files: {} },
      };
      worker.postMessage(initMsg);
    });
  }
}
