import { getTranscribeOfflineMessage } from './messages';

export const TRANSCRIBE_CACHE_NAME = 'whipleash-transcribe-v1';
export const TRANSCRIBE_CACHE_PREFIX = 'whipleash-transcribe-v';
export const TRANSCRIBE_MODEL_MANIFEST_VERSION = 1;

export const TRANSCRIBE_MODELS_BASE = '/transcribe-models';
export const TRANSCRIBE_MANIFEST_URL = `${TRANSCRIBE_MODELS_BASE}/manifest.json`;
export const BASIC_PITCH_MODEL_URL = `${TRANSCRIBE_MODELS_BASE}/basic-pitch-nmp.onnx`;
export const BEAT_THIS_MODEL_URL = `${TRANSCRIBE_MODELS_BASE}/beat-this-small0-int8.onnx`;

export const ORT_WASM_MJS_URL = `${TRANSCRIBE_MODELS_BASE}/ort/ort.wasm.min.mjs`;
export const ORT_WASM_GLUE_URL = `${TRANSCRIBE_MODELS_BASE}/ort/ort-wasm-simd-threaded.mjs`;
export const ORT_WASM_BIN_URL = `${TRANSCRIBE_MODELS_BASE}/ort/ort-wasm-simd-threaded.wasm`;

export const ORT_WEBGPU_MJS_URL = `${TRANSCRIBE_MODELS_BASE}/ort/ort.webgpu.min.mjs`;
export const ORT_WEBGPU_GLUE_URL = `${TRANSCRIBE_MODELS_BASE}/ort/ort-wasm-simd-threaded.jsep.mjs`;
export const ORT_WEBGPU_BIN_URL = `${TRANSCRIBE_MODELS_BASE}/ort/ort-wasm-simd-threaded.jsep.wasm`;

export type InferenceBackendTier = 'wasm' | 'webgpu';

export class TranscribeOfflineError extends Error {
  constructor(message = getTranscribeOfflineMessage()) {
    super(message);
    this.name = 'TranscribeOfflineError';
  }
}

export interface TranscribeManifestFileEntry {
  path: string;
  sizeBytes: number;
  sha256: string;
  tier: 'common' | 'wasm' | 'webgpu';
  license: string;
}

export interface TranscribeModelManifest {
  version: number;
  ortVersion: string;
  files: TranscribeManifestFileEntry[];
}

export interface CacheDownloadProgress {
  loadedBytes: number;
  totalBytes: number;
  percent: number;
}

/**
 * Returns the exact set of static model + ORT runtime URLs required for one device tier.
 * Guarantees each device downloads strictly ONE ORT WASM binary (never both).
 */
export function getRequiredAssetUrlsForTier(
  tier: InferenceBackendTier,
  extraRuntimeUrls: readonly string[] = [],
): string[] {
  const base =
    tier === 'webgpu'
      ? [
          TRANSCRIBE_MANIFEST_URL,
          BASIC_PITCH_MODEL_URL,
          BEAT_THIS_MODEL_URL,
          ORT_WEBGPU_MJS_URL,
          ORT_WEBGPU_GLUE_URL,
          ORT_WEBGPU_BIN_URL,
        ]
      : [
          TRANSCRIBE_MANIFEST_URL,
          BASIC_PITCH_MODEL_URL,
          BEAT_THIS_MODEL_URL,
          ORT_WASM_MJS_URL,
          ORT_WASM_GLUE_URL,
          ORT_WASM_BIN_URL,
        ];

  const out = [...base];
  for (const raw of extraRuntimeUrls) {
    try {
      const parsed = new URL(
        raw,
        typeof location !== 'undefined' ? location.origin : 'https://whipleash.app',
      );
      if (parsed.pathname.startsWith(`${TRANSCRIBE_MODELS_BASE}/`)) {
        const rel = parsed.pathname;
        if (!out.includes(rel)) {
          out.push(rel);
        }
      }
    } catch {
      // Ignore non-URL strings
    }
  }
  return out;
}

function getCacheStorage(): CacheStorage | null {
  if (typeof caches === 'undefined') return null;
  return caches;
}

/**
 * Evicts older `whipleash-transcribe-v*` CacheStorage buckets and clears stale entries
 * inside `whipleash-transcribe-v1` if the cached manifest version does not match.
 */
export async function evictStaleTranscribeCaches(
  cacheStorage: CacheStorage | null = getCacheStorage(),
): Promise<void> {
  if (!cacheStorage) return;

  try {
    const names = await cacheStorage.keys();
    for (const name of names) {
      if (name.startsWith(TRANSCRIBE_CACHE_PREFIX) && name !== TRANSCRIBE_CACHE_NAME) {
        await cacheStorage.delete(name);
      }
    }

    const cache = await cacheStorage.open(TRANSCRIBE_CACHE_NAME);
    const cachedManifestRes = await cache.match(TRANSCRIBE_MANIFEST_URL);
    if (cachedManifestRes && cachedManifestRes.ok) {
      try {
        const parsed = (await cachedManifestRes.clone().json()) as Partial<TranscribeModelManifest>;
        if (parsed.version !== TRANSCRIBE_MODEL_MANIFEST_VERSION) {
          await cacheStorage.delete(TRANSCRIBE_CACHE_NAME);
        }
      } catch {
        await cacheStorage.delete(TRANSCRIBE_CACHE_NAME);
      }
    }
  } catch {
    // Non-fatal in restricted storage environments
  }
}

export async function areTranscribeAssetsCached(
  tier: InferenceBackendTier,
  extraRuntimeUrls: readonly string[] = [],
  cacheStorage: CacheStorage | null = getCacheStorage(),
): Promise<boolean> {
  if (!cacheStorage) return false;

  try {
    const cache = await cacheStorage.open(TRANSCRIBE_CACHE_NAME);
    const urls = getRequiredAssetUrlsForTier(tier, extraRuntimeUrls);
    for (const url of urls) {
      const match = await cache.match(url);
      if (!match || !match.ok) return false;
    }
    const manifestMatch = await cache.match(TRANSCRIBE_MANIFEST_URL);
    if (!manifestMatch) return false;
    const manifest = (await manifestMatch.clone().json()) as Partial<TranscribeModelManifest>;
    return manifest.version === TRANSCRIBE_MODEL_MANIFEST_VERSION;
  } catch {
    return false;
  }
}

function isAbortError(err: unknown): boolean {
  return (
    (err instanceof DOMException && err.name === 'AbortError') ||
    (err instanceof Error && err.name === 'AbortError')
  );
}

function createAbortError(): Error {
  if (typeof DOMException !== 'undefined') {
    return new DOMException('Aborted', 'AbortError');
  }
  const err = new Error('Aborted');
  err.name = 'AbortError';
  return err;
}

function getContentTypeForUrl(url: string): string {
  if (url.endsWith('.wasm')) return 'application/wasm';
  if (url.endsWith('.mjs') || url.endsWith('.js')) return 'application/javascript; charset=utf-8';
  if (url.endsWith('.json')) return 'application/json; charset=utf-8';
  return 'application/octet-stream';
}

async function fetchWithProgress(
  url: string,
  signal: AbortSignal | undefined,
  onChunk: (deltaBytes: number, totalHint?: number) => void,
): Promise<Response> {
  const res = await fetch(url, { signal, cache: 'default' });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} while fetching ${url}`);
  }

  const contentLengthHeader = res.headers.get('content-length');
  const parsedLen = contentLengthHeader ? Number(contentLengthHeader) : 0;
  const totalHint = Number.isFinite(parsedLen) && parsedLen > 0 ? parsedLen : undefined;

  if (!res.body || typeof res.body.getReader !== 'function') {
    const buf = await res.arrayBuffer();
    onChunk(buf.byteLength, totalHint ?? buf.byteLength);
    return new Response(buf, {
      status: 200,
      headers: {
        'Content-Type': res.headers.get('content-type') || getContentTypeForUrl(url),
        'Content-Length': String(buf.byteLength),
      },
    });
  }

  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let received = 0;

  while (true) {
    if (signal?.aborted) {
      try {
        await reader.cancel();
      } catch {
        // Ignore reader cancel errors
      }
      throw createAbortError();
    }
    const { done, value } = await reader.read();
    if (done) break;
    if (value && value.byteLength > 0) {
      chunks.push(value);
      received += value.byteLength;
      onChunk(value.byteLength, totalHint);
    }
  }

  const merged = new Uint8Array(received);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }

  return new Response(merged.buffer, {
    status: 200,
    headers: {
      'Content-Type': res.headers.get('content-type') || getContentTypeForUrl(url),
      'Content-Length': String(received),
    },
  });
}

/**
 * Ensures all required transcription assets for the active device tier are stored
 * in `whipleash-transcribe-v1`.
 * - If already cached -> returns `{ downloaded: false }` immediately (0 network calls, works offline).
 * - If uncached & offline -> throws `TranscribeOfflineError` with the approved musician copy.
 * - If uncached & online -> streams assets with progress & AbortSignal and stores in CacheStorage.
 */
export async function ensureTranscribeAssetsCached(options: {
  tier: InferenceBackendTier;
  extraRuntimeUrls?: readonly string[];
  signal?: AbortSignal;
  onProgress?: (progress: CacheDownloadProgress) => void;
  cacheStorage?: CacheStorage | null;
}): Promise<{ downloaded: boolean }> {
  const { tier, extraRuntimeUrls = [], signal, onProgress } = options;
  const cacheStorage = options.cacheStorage !== undefined ? options.cacheStorage : getCacheStorage();

  if (signal?.aborted) {
    throw createAbortError();
  }

  await evictStaleTranscribeCaches(cacheStorage);

  const alreadyCached = await areTranscribeAssetsCached(tier, extraRuntimeUrls, cacheStorage);
  if (alreadyCached) {
    return { downloaded: false };
  }

  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    throw new TranscribeOfflineError(getTranscribeOfflineMessage(tier));
  }

  const requiredUrls = getRequiredAssetUrlsForTier(tier, extraRuntimeUrls);
  const cache = cacheStorage ? await cacheStorage.open(TRANSCRIBE_CACHE_NAME) : null;

  // Determine which URLs are still missing
  const missingUrls: string[] = [];
  if (cache) {
    for (const url of requiredUrls) {
      const hit = await cache.match(url);
      if (!hit || !hit.ok) {
        missingUrls.push(url);
      }
    }
  } else {
    missingUrls.push(...requiredUrls);
  }

  if (missingUrls.length === 0) {
    return { downloaded: false };
  }

  // Fetch manifest first (if missing) so we know accurate byte sizes for progress
  const expectedSizes = new Map<string, number>();
  let totalExpectedBytes = 0;

  try {
    let manifestData: TranscribeModelManifest | null = null;
    if (missingUrls.includes(TRANSCRIBE_MANIFEST_URL)) {
      const manifestRes = await fetch(TRANSCRIBE_MANIFEST_URL, { signal, cache: 'default' });
      if (!manifestRes.ok) {
        throw new Error(`Manifest HTTP ${manifestRes.status}`);
      }
      manifestData = (await manifestRes.clone().json()) as TranscribeModelManifest;
      if (cache) {
        await cache.put(TRANSCRIBE_MANIFEST_URL, manifestRes);
      }
    } else if (cache) {
      const hit = await cache.match(TRANSCRIBE_MANIFEST_URL);
      if (hit) {
        manifestData = (await hit.clone().json()) as TranscribeModelManifest;
      }
    }

    if (manifestData && Array.isArray(manifestData.files)) {
      for (const f of manifestData.files) {
        expectedSizes.set(`${TRANSCRIBE_MODELS_BASE}/${f.path}`, f.sizeBytes);
      }
    }

    const urlsToFetch = missingUrls.filter((u) => u !== TRANSCRIBE_MANIFEST_URL);
    for (const u of urlsToFetch) {
      totalExpectedBytes += expectedSizes.get(u) ?? 250_000;
    }

    let loadedBytes = 0;
    onProgress?.({ loadedBytes: 0, totalBytes: totalExpectedBytes, percent: 0 });

    for (const url of urlsToFetch) {
      if (signal?.aborted) {
        throw createAbortError();
      }
      const res = await fetchWithProgress(url, signal, (deltaBytes) => {
        loadedBytes += deltaBytes;
        const denom = Math.max(loadedBytes, totalExpectedBytes, 1);
        const percent = Math.min(99, Math.round((loadedBytes / denom) * 100));
        onProgress?.({ loadedBytes, totalBytes: denom, percent });
      });

      if (cache) {
        try {
          await cache.put(url, res);
        } catch {
          // Non-fatal if cache storage quota is tight
        }
      }
    }

    onProgress?.({
      loadedBytes: Math.max(loadedBytes, totalExpectedBytes),
      totalBytes: Math.max(loadedBytes, totalExpectedBytes),
      percent: 100,
    });
    return { downloaded: true };
  } catch (err) {
    if (isAbortError(err)) {
      throw err;
    }
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      throw new TranscribeOfflineError(getTranscribeOfflineMessage(tier));
    }
    // Network fetch failure while trying to populate cache -> surface offline download note
    throw new TranscribeOfflineError(getTranscribeOfflineMessage(tier));
  }
}

/**
 * Reads a cached binary asset from `whipleash-transcribe-v1` (falling back to network if uncached).
 * Works cleanly inside both Main Thread and Dedicated Web Workers.
 */
export async function loadCachedTranscribeBinary(
  url: string,
  cacheStorage: CacheStorage | null = getCacheStorage(),
): Promise<ArrayBuffer> {
  if (cacheStorage) {
    try {
      const cache = await cacheStorage.open(TRANSCRIBE_CACHE_NAME);
      const hit = await cache.match(url);
      if (hit && hit.ok) {
        const buf = await hit.arrayBuffer();
        if (buf.byteLength > 0) return buf;
      }
    } catch {
      // Fall back to direct fetch
    }
  }

  const res = await fetch(url, { cache: 'default' });
  if (!res.ok) {
    throw new Error(`Failed to load transcription asset ${url} (HTTP ${res.status})`);
  }
  return res.arrayBuffer();
}
