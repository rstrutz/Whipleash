import { db } from '../db';

export const WAVEFORM_PEAKS_STORAGE_KEY = 'whipleash:waveformPeaks';
export const WAVEFORM_PEAKS_MAX_ENTRIES = 100;
export const WAVEFORM_BAR_COUNT = 96;
export const WAVEFORM_DECODE_MAX_BYTES = 25 * 1024 * 1024; // 25 MB hard iOS OOM ceiling

/**
 * Pure-TS peak downsampler: reduces multi-channel PCM float samples into a fixed
 * number of normalized uint8 bars (0..255) so raw PCM buffers can be released immediately.
 */
export function computeQuantizedWaveformPeaks(
  channels: readonly Float32Array[],
  barCount = WAVEFORM_BAR_COUNT,
): Uint8Array {
  const safeBars = Math.max(1, Math.min(256, Math.trunc(barCount)));
  const out = new Uint8Array(safeBars);
  if (channels.length === 0) return out;

  let length = 0;
  for (const ch of channels) {
    if (ch.length > length) length = ch.length;
  }
  if (length === 0) return out;

  const rawPeaks = new Float32Array(safeBars);
  let globalMax = 0;

  for (let b = 0; b < safeBars; b += 1) {
    const start = Math.floor((b * length) / safeBars);
    const end = Math.max(start + 1, Math.floor(((b + 1) * length) / safeBars));
    let bucketPeak = 0;

    // Stride large buckets (> 2048 samples) lightly to stay < 2ms on long tracks without losing peaks
    const span = end - start;
    const step = span > 4096 ? Math.floor(span / 2048) : 1;

    for (let c = 0; c < channels.length; c += 1) {
      const ch = channels[c];
      const chEnd = Math.min(end, ch.length);
      for (let i = start; i < chEnd; i += step) {
        const abs = Math.abs(ch[i]);
        if (abs > bucketPeak) bucketPeak = abs;
      }
    }

    rawPeaks[b] = bucketPeak;
    if (bucketPeak > globalMax) globalMax = bucketPeak;
  }

  if (globalMax <= 1e-5) {
    return out;
  }

  const invMax = 1 / globalMax;
  for (let b = 0; b < safeBars; b += 1) {
    const norm = Math.min(1, Math.max(0, rawPeaks[b] * invMax));
    out[b] = Math.round(norm * 255);
  }

  return out;
}

// ---------------------------------------------------------------------------
// Bounded Device-Local LRU-100 Peak Cache (`whipleash:waveformPeaks`)
// ---------------------------------------------------------------------------

function encodePeaksBase64(peaks: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < peaks.length; i += 1) {
    binary += String.fromCharCode(peaks[i]);
  }
  return btoa(binary);
}

function decodePeaksBase64(raw: string, expectedLength = WAVEFORM_BAR_COUNT): Uint8Array | null {
  try {
    const binary = atob(raw);
    if (binary.length !== expectedLength) return null;
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      out[i] = binary.charCodeAt(i) & 0xff;
    }
    return out;
  } catch {
    return null;
  }
}

function readPeakStorageMap(): Record<string, string> {
  if (typeof window === 'undefined') return {};
  try {
    const raw = window.localStorage.getItem(WAVEFORM_PEAKS_STORAGE_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};

    const clean: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof k === 'string' && k.length > 0 && typeof v === 'string' && v.length > 0) {
        clean[k] = v;
      }
    }
    return clean;
  } catch {
    return {};
  }
}

function writePeakStorageMap(map: Record<string, string>): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(WAVEFORM_PEAKS_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // Ignore storage quota/private-mode errors
  }
}

export function readWaveformPeaks(mediaId: string): Uint8Array | null {
  if (!mediaId || typeof window === 'undefined') return null;
  const map = readPeakStorageMap();
  const encoded = map[mediaId];
  if (!encoded) return null;

  const decoded = decodePeaksBase64(encoded);
  if (!decoded) {
    delete map[mediaId];
    writePeakStorageMap(map);
    return null;
  }

  // Refresh LRU recency when entry is not already at the tail
  const keys = Object.keys(map);
  if (keys.length > 1 && keys[keys.length - 1] !== mediaId) {
    delete map[mediaId];
    map[mediaId] = encoded;
    writePeakStorageMap(map);
  }

  return decoded;
}

export function writeWaveformPeaks(mediaId: string, peaks: Uint8Array): void {
  if (!mediaId || peaks.length !== WAVEFORM_BAR_COUNT || typeof window === 'undefined') return;
  const map = readPeakStorageMap();
  if (Object.prototype.hasOwnProperty.call(map, mediaId)) {
    delete map[mediaId];
  }
  map[mediaId] = encodePeaksBase64(peaks);

  const keys = Object.keys(map);
  if (keys.length > WAVEFORM_PEAKS_MAX_ENTRIES) {
    const overflow = keys.length - WAVEFORM_PEAKS_MAX_ENTRIES;
    for (let i = 0; i < overflow; i += 1) {
      delete map[keys[i]];
    }
  }

  writePeakStorageMap(map);
}

export function pruneWaveformPeaks(mediaIds: Iterable<string>): number {
  if (typeof window === 'undefined') return 0;
  const toRemove = new Set(mediaIds);
  if (toRemove.size === 0) return 0;

  const map = readPeakStorageMap();
  let removed = 0;
  for (const id of toRemove) {
    if (Object.prototype.hasOwnProperty.call(map, id)) {
      delete map[id];
      removed += 1;
    }
  }

  if (removed > 0) {
    writePeakStorageMap(map);
  }
  return removed;
}

export function clearWaveformPeaks(): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(WAVEFORM_PEAKS_STORAGE_KEY);
  } catch {
    // Ignore storage errors
  }
}

// ---------------------------------------------------------------------------
// Serial 1-at-a-Time FIFO Decode Queue (iOS OOM Guardrail)
// ---------------------------------------------------------------------------

type BlobLoader = (mediaId: string) => Promise<ArrayBuffer | null>;
type BufferDecoder = (buffer: ArrayBuffer) => Promise<Uint8Array | null>;

async function defaultBlobLoader(mediaId: string): Promise<ArrayBuffer | null> {
  // Single-record lookup only (Guardrail #2: NEVER mediaBlobs.toArray())
  const record = await db.mediaBlobs.get(mediaId);
  return record?.data ?? null;
}

async function defaultBufferDecoder(buffer: ArrayBuffer): Promise<Uint8Array | null> {
  if (buffer.byteLength === 0 || buffer.byteLength > WAVEFORM_DECODE_MAX_BYTES) {
    return null;
  }
  if (typeof window === 'undefined') return null;

  const w = window as Window & {
    webkitOfflineAudioContext?: typeof OfflineAudioContext;
    webkitAudioContext?: typeof AudioContext;
  };
  const OfflineCtor = window.OfflineAudioContext ?? w.webkitOfflineAudioContext;

  if (OfflineCtor) {
    try {
      // OfflineAudioContext decodes cleanly without touching hardware audioSession
      const offline = new OfflineCtor(1, 1, 44100);
      const decoded = await offline.decodeAudioData(buffer.slice(0));
      const channels: Float32Array[] = [];
      for (let c = 0; c < decoded.numberOfChannels; c += 1) {
        channels.push(decoded.getChannelData(c));
      }
      return computeQuantizedWaveformPeaks(channels, WAVEFORM_BAR_COUNT);
    } catch {
      // Fall through to standard AudioContext fallback if OfflineAudioContext rejects
    }
  }

  const AudioCtor = window.AudioContext ?? w.webkitAudioContext;
  if (!AudioCtor) return null;

  const ctx = new AudioCtor();
  try {
    const decoded = await ctx.decodeAudioData(buffer.slice(0));
    const channels: Float32Array[] = [];
    for (let c = 0; c < decoded.numberOfChannels; c += 1) {
      channels.push(decoded.getChannelData(c));
    }
    return computeQuantizedWaveformPeaks(channels, WAVEFORM_BAR_COUNT);
  } catch {
    return null;
  } finally {
    try {
      await ctx.close();
    } catch {
      // Ignore close errors
    }
  }
}

interface PendingDecodeJob {
  mediaId: string;
  sizeBytes?: number;
  resolvers: Array<(peaks: Uint8Array | null) => void>;
}

/**
 * Serial 1-at-a-time FIFO decode queue:
 * - Enforces `<= 25 MB` hard iOS OOM ceiling (silently returns null for larger files)
 * - Deduplicates concurrent requests for the same `mediaId`
 * - Immediately downsamples decoded PCM to 96 quantized uint8 bars and caches in `whipleash:waveformPeaks`
 */
export class WaveformDecodeQueue {
  private readonly loadBlob: BlobLoader;
  private readonly decodeBuffer: BufferDecoder;
  private readonly queue: PendingDecodeJob[] = [];
  private readonly jobsById = new Map<string, PendingDecodeJob>();
  private running = false;

  constructor(options?: { loadBlob?: BlobLoader; decodeBuffer?: BufferDecoder }) {
    this.loadBlob = options?.loadBlob ?? defaultBlobLoader;
    this.decodeBuffer = options?.decodeBuffer ?? defaultBufferDecoder;
  }

  enqueue(
    mediaId: string,
    sizeBytes?: number,
    signal?: AbortSignal,
  ): Promise<Uint8Array | null> {
    if (!mediaId || signal?.aborted) {
      return Promise.resolve(null);
    }

    if (sizeBytes !== undefined && sizeBytes > WAVEFORM_DECODE_MAX_BYTES) {
      return Promise.resolve(null);
    }

    const cached = readWaveformPeaks(mediaId);
    if (cached) {
      return Promise.resolve(cached);
    }

    return new Promise<Uint8Array | null>((resolve) => {
      let settled = false;
      const finish = (val: Uint8Array | null) => {
        if (settled) return;
        settled = true;
        resolve(val);
      };

      const existing = this.jobsById.get(mediaId);
      if (existing) {
        existing.resolvers.push(finish);
      } else {
        const job: PendingDecodeJob = {
          mediaId,
          sizeBytes,
          resolvers: [finish],
        };
        this.jobsById.set(mediaId, job);
        this.queue.push(job);
      }

      if (signal) {
        const onAbort = () => {
          finish(null);
          const job = this.jobsById.get(mediaId);
          if (job) {
            job.resolvers = job.resolvers.filter((r) => r !== finish);
            // If nobody awaits this queued (not yet running) job, drop it from the FIFO queue
            const idx = this.queue.indexOf(job);
            if (idx !== -1 && job.resolvers.length === 0) {
              this.queue.splice(idx, 1);
              this.jobsById.delete(mediaId);
            }
          }
        };
        signal.addEventListener('abort', onAbort, { once: true });
      }

      if (!this.running) {
        void this.drain();
      }
    });
  }

  private async drain(): Promise<void> {
    if (this.running) return;
    this.running = true;

    try {
      while (this.queue.length > 0) {
        const job = this.queue.shift()!;
        if (job.resolvers.length === 0) {
          this.jobsById.delete(job.mediaId);
          continue;
        }

        let result: Uint8Array | null = null;
        try {
          const cached = readWaveformPeaks(job.mediaId);
          if (cached) {
            result = cached;
          } else {
            const buffer = await this.loadBlob(job.mediaId);
            if (buffer && buffer.byteLength > 0 && buffer.byteLength <= WAVEFORM_DECODE_MAX_BYTES) {
              result = await this.decodeBuffer(buffer);
              if (result) {
                writeWaveformPeaks(job.mediaId, result);
              }
            }
          }
        } catch {
          result = null;
        } finally {
          this.jobsById.delete(job.mediaId);
          for (const resolve of job.resolvers) {
            resolve(result);
          }
        }
      }
    } finally {
      this.running = false;
    }
  }
}

export const waveformDecodeQueue = new WaveformDecodeQueue();
