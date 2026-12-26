/**
 * Lightweight SHA-256-verified weight & ORT runtime loader for the Desktop Practice Stem Mixer.
 *
 * Fetches `manifest-v4.json` (with `manifest-v3.json` fallback), verifies local quota headroom,
 * and caches `stem_bs_roformer_6s` / `stem_htdemucs_6s` plus ORT WASM/WebGPU binaries into the
 * shared transcription storage buckets (OPFS `whipleash-transcribe-opfs-v4` for heavy >40 MB files,
 * Cache Storage `whipleash-transcribe-v2` / fallback bucket otherwise), keeping `whipleash-song-stems-v1`
 * and `whipleash-transcribe-drafts-v1` strictly isolated and never importing `modelCache.ts` into `SongPage`.
 */
import type {
  InferenceBackendTier,
  ModelAssetId,
  TranscribeModelManifest,
} from './modelCache';
import {
  TRANSCRIBE_CACHE_NAME,
  TRANSCRIBE_OPFS_DIR_NAME,
  TRANSCRIBE_OPFS_FALLBACK_CACHE_NAME,
  getDefaultOpfsRoot,
  type TranscriptionStorageEnv,
} from './transcriptionStorage';

export { TRANSCRIBE_CACHE_NAME };
export const TRANSCRIBE_LOCAL_BASE_PATH = '/transcribe-models';

const ORT_WASM_GLUE = [
  `${TRANSCRIBE_LOCAL_BASE_PATH}/ort/ort.wasm.min.mjs`,
  `${TRANSCRIBE_LOCAL_BASE_PATH}/ort/ort-wasm-simd-threaded.mjs`,
];
const ORT_WEBGPU_GLUE = [
  `${TRANSCRIBE_LOCAL_BASE_PATH}/ort/ort.webgpu.min.mjs`,
  `${TRANSCRIBE_LOCAL_BASE_PATH}/ort/ort-wasm-simd-threaded.jsep.mjs`,
];
const QUOTA_HEADROOM_BYTES = 20 * 1024 * 1024;
const HEAVY_PERSIST_THRESHOLD_BYTES = 40 * 1024 * 1024;

function createAbortError(): Error {
  if (typeof DOMException !== 'undefined') {
    return new DOMException('Aborted', 'AbortError');
  }
  const err = new Error('Aborted');
  err.name = 'AbortError';
  return err;
}

function isAbortError(err: unknown): boolean {
  return (
    (err instanceof DOMException && err.name === 'AbortError') ||
    (err instanceof Error && err.name === 'AbortError')
  );
}

export async function computeSha256Hex(buffer: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new Uint8Array(buffer));
  const bytes = new Uint8Array(digest);
  let hex = '';
  for (let i = 0; i < bytes.length; i += 1) {
    hex += bytes[i].toString(16).padStart(2, '0');
  }
  return hex;
}

function getContentType(url: string): string {
  if (url.endsWith('.wasm')) return 'application/wasm';
  if (url.endsWith('.mjs') || url.endsWith('.js')) return 'application/javascript; charset=utf-8';
  if (url.endsWith('.json')) return 'application/json; charset=utf-8';
  return 'application/octet-stream';
}

function normalizeLocalUrls(urls: readonly string[]): string[] {
  const out: string[] = [];
  for (const raw of urls) {
    try {
      const parsed = new URL(
        raw,
        typeof location !== 'undefined' ? location.origin : 'https://whipleash.app',
      );
      if (
        parsed.pathname.startsWith(`${TRANSCRIBE_LOCAL_BASE_PATH}/`) &&
        !out.includes(parsed.pathname)
      ) {
        out.push(parsed.pathname);
      }
    } catch {
      // Ignore malformed URLs
    }
  }
  return out;
}

async function fetchWithProgress(
  url: string,
  options: {
    cors: boolean;
    signal?: AbortSignal;
    onChunk: (delta: number) => void;
    fetchImpl?: typeof fetch;
  },
): Promise<{ buffer: ArrayBuffer; contentType: string }> {
  const fetcher = options.fetchImpl ?? fetch;
  const res = await fetcher(url, {
    mode: options.cors ? 'cors' : 'same-origin',
    credentials: 'omit',
    signal: options.signal,
    cache: 'default',
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} while fetching ${url}`);
  }

  const contentType = res.headers.get('content-type') || getContentType(url);
  if (!res.body || typeof res.body.getReader !== 'function') {
    const buffer = await res.arrayBuffer();
    options.onChunk(buffer.byteLength);
    return { buffer, contentType };
  }

  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let received = 0;

  while (true) {
    if (options.signal?.aborted) {
      await reader.cancel().catch(() => {});
      throw createAbortError();
    }
    const { done, value } = await reader.read();
    if (done) break;
    if (value && value.byteLength > 0) {
      chunks.push(value);
      received += value.byteLength;
      options.onChunk(value.byteLength);
    }
  }

  const merged = new Uint8Array(received);
  let offset = 0;
  for (const c of chunks) {
    merged.set(c, offset);
    offset += c.byteLength;
  }
  return { buffer: merged.buffer, contentType };
}

async function hasEnoughQuota(requiredBytes: number): Promise<boolean> {
  if (!Number.isFinite(requiredBytes) || requiredBytes <= 0) return true;
  if (typeof navigator === 'undefined' || !navigator.storage?.estimate) return true;
  try {
    const est = await navigator.storage.estimate();
    if (typeof est.quota !== 'number' || !Number.isFinite(est.quota) || est.quota <= 0) {
      return true;
    }
    const usage = typeof est.usage === 'number' && Number.isFinite(est.usage) ? est.usage : 0;
    return Math.max(0, est.quota - usage) >= requiredBytes + QUOTA_HEADROOM_BYTES;
  } catch {
    return true;
  }
}

async function isOpfsFileCached(
  remotePath: string,
  expectedSha: string,
  baseUrl: string,
  env?: TranscriptionStorageEnv,
): Promise<boolean> {
  const filename = remotePath.replace(/^\/+/, '').replace(/[^a-zA-Z0-9._-]/g, '__');
  const getRoot = env?.getOpfsRoot ?? getDefaultOpfsRoot;
  try {
    const root = await getRoot();
    if (root) {
      const dir = await root.getDirectoryHandle(TRANSCRIBE_OPFS_DIR_NAME, { create: false });
      const metaHandle = await dir.getFileHandle(`${filename}.meta.json`, { create: false });
      const meta = JSON.parse(await (await metaHandle.getFile()).text()) as {
        sha256?: string;
        sizeBytes?: number;
      };
      if (meta.sha256?.toLowerCase() === expectedSha.toLowerCase()) {
        const fh = await dir.getFileHandle(filename, { create: false });
        const f = await fh.getFile();
        if (f.size > 0 && f.size === meta.sizeBytes) return true;
      }
    }
  } catch {
    // Fall through
  }

  const cs = env?.cacheStorage ?? (typeof caches !== 'undefined' ? caches : null);
  if (cs) {
    try {
      if (await cs.has(TRANSCRIBE_OPFS_FALLBACK_CACHE_NAME)) {
        const fb = await cs.open(TRANSCRIBE_OPFS_FALLBACK_CACHE_NAME);
        const hit = await fb.match(`${baseUrl.replace(/\/+$/, '')}/${remotePath.replace(/^\/+/, '')}`, {
          ignoreVary: true,
        });
        if (hit && hit.ok) return true;
      }
    } catch {
      // Ignore
    }
  }
  return false;
}

/**
 * Self-contained 6-stem weight & ORT runtime downloader for `runStemSeparation.ts`.
 * Reuses existing `manifest-v4.json`, `whipleash-transcribe-v2`, and `whipleash-transcribe-opfs-v4`
 * without importing `modelCache.ts` into the `SongPage` chunk graph.
 */
export async function ensurePracticeStemWeightsCached(options: {
  primaryModelId: 'stem_bs_roformer_6s' | 'stem_htdemucs_6s';
  fallbackModelId?: 'stem_htdemucs_6s';
  tier: InferenceBackendTier;
  extraRuntimeUrls?: readonly string[];
  baseUrl: string;
  signal?: AbortSignal;
  onProgress?: (percent: number) => void;
  fetchImpl?: typeof fetch;
  storageEnv?: TranscriptionStorageEnv;
}): Promise<{
  manifest: TranscribeModelManifest;
  effectiveStemModelId: 'stem_bs_roformer_6s' | 'stem_htdemucs_6s';
  effectiveTier: InferenceBackendTier;
}> {
  const { fallbackModelId, extraRuntimeUrls = [], baseUrl, signal, onProgress, fetchImpl, storageEnv } = options;
  const cleanBase = baseUrl.replace(/\/+$/, '');
  const fetcher = fetchImpl ?? fetch;
  const cs = storageEnv?.cacheStorage ?? (typeof caches !== 'undefined' ? caches : null);
  const cache = cs ? await cs.open(TRANSCRIBE_CACHE_NAME) : null;

  let effectiveStemModelId = options.primaryModelId;
  const effectiveTier = options.tier;

  if (signal?.aborted) throw createAbortError();

  const manifestUrls = [`${cleanBase}/manifest-v4.json`, `${cleanBase}/manifest-v3.json`];
  let manifest: TranscribeModelManifest | null = null;
  let fetchedManifestUrl: string | null = null;

  if (cache) {
    for (const url of manifestUrls) {
      const hit = await cache.match(url, { ignoreVary: true });
      if (hit && hit.ok) {
        try {
          const parsed = (await hit.clone().json()) as TranscribeModelManifest;
          if ((parsed.version === 4 || parsed.version === 3) && parsed.files) {
            manifest = parsed;
            break;
          }
        } catch {
          // Ignore corrupt manifest cache entry
        }
      }
    }
  }

  const requiredIdsFor = (modelId: 'stem_bs_roformer_6s' | 'stem_htdemucs_6s'): ModelAssetId[] => [
    modelId,
    effectiveTier === 'webgpu' ? 'ort_webgpu_bin' : 'ort_wasm_bin',
  ];

  const needManifestFetch =
    !manifest || !requiredIdsFor(effectiveStemModelId).every((id) => Boolean(manifest?.files[id]));

  if (needManifestFetch) {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      throw new Error('Connect to the internet once to download separation tools on this computer.');
    }
    for (const url of manifestUrls) {
      try {
        const res = await fetcher(url, { mode: 'cors', credentials: 'omit', signal, cache: 'default' });
        if (!res.ok) continue;
        const parsed = (await res.json()) as TranscribeModelManifest;
        if ((parsed.version === 4 || parsed.version === 3) && parsed.files) {
          manifest = parsed;
          fetchedManifestUrl = url;
          break;
        }
      } catch (err) {
        if (isAbortError(err)) throw err;
      }
    }
    if (!manifest) {
      throw new Error('Connect to the internet once to download separation tools on this computer.');
    }
  }
  if (!manifest) {
    throw new Error('Connect to the internet once to download separation tools on this computer.');
  }
  const resolvedManifest: TranscribeModelManifest = manifest;

  const requiredLocalUrls = [
    ...(effectiveTier === 'webgpu' ? ORT_WEBGPU_GLUE : ORT_WASM_GLUE),
    ...normalizeLocalUrls(extraRuntimeUrls),
  ];

  const inspectPlan = async (modelId: 'stem_bs_roformer_6s' | 'stem_htdemucs_6s') => {
    const reqIds = requiredIdsFor(modelId);
    const missingIds: ModelAssetId[] = [];
    let missingBytes = 0;

    for (const id of reqIds) {
      const entry = resolvedManifest.files[id];
      if (!entry) throw new Error('Separation tools could not be verified.');
      const url = `${cleanBase}/${entry.path.replace(/^\/+/, '')}`;
      let present = false;
      if (entry.storage === 'opfs') {
        present = await isOpfsFileCached(entry.path, entry.sha256, cleanBase, storageEnv);
      } else if (cache) {
        const hit = await cache.match(url, { ignoreVary: true });
        present = Boolean(hit && hit.ok);
      }
      if (!present) {
        missingIds.push(id);
        missingBytes += entry.sizeBytes || 0;
      }
    }

    const missingLocal: string[] = [];
    if (cache) {
      for (const localUrl of requiredLocalUrls) {
        const hit = await cache.match(localUrl, { ignoreVary: true });
        if (!hit || !hit.ok) missingLocal.push(localUrl);
      }
    }
    return { missingIds, missingLocal, missingBytes };
  };

  let plan = await inspectPlan(effectiveStemModelId);
  if (
    plan.missingBytes > 0 &&
    !(await hasEnoughQuota(plan.missingBytes)) &&
    effectiveStemModelId === 'stem_bs_roformer_6s' &&
    fallbackModelId === 'stem_htdemucs_6s'
  ) {
    effectiveStemModelId = 'stem_htdemucs_6s';
    plan = await inspectPlan(effectiveStemModelId);
  }

  if (plan.missingBytes > 0 && !(await hasEnoughQuota(plan.missingBytes))) {
    throw new Error('Not enough free storage space on this computer to download separation tools.');
  }

  if (plan.missingBytes >= HEAVY_PERSIST_THRESHOLD_BYTES) {
    void navigator.storage?.persist?.().catch(() => {});
  }

  const totalExpected = Math.max(plan.missingBytes, plan.missingLocal.length * 60_000, 1);
  let loaded = 0;
  const onChunk = (delta: number) => {
    loaded += delta;
    onProgress?.(Math.min(99, Math.round((loaded / Math.max(loaded, totalExpected)) * 100)));
  };

  for (let idx = 0; idx < plan.missingIds.length; idx += 1) {
    const id = plan.missingIds[idx];
    if (signal?.aborted) throw createAbortError();
    const entry = resolvedManifest.files[id]!;
    const remoteUrl = `${cleanBase}/${entry.path.replace(/^\/+/, '')}`;
    const { buffer, contentType } = await fetchWithProgress(remoteUrl, {
      cors: true,
      signal,
      fetchImpl: fetcher,
      onChunk,
    });
    if (signal?.aborted) throw createAbortError();

    const actualSha = await computeSha256Hex(buffer);
    if (actualSha !== entry.sha256.toLowerCase()) {
      throw new Error('Downloaded separation tools failed verification. Please try again.');
    }

    if (cache) {
      try {
        await cache.put(
          remoteUrl,
          new Response(buffer, {
            status: 200,
            headers: {
              'Content-Type': contentType,
              'Content-Length': String(buffer.byteLength),
              'X-Whipleash-Sha256': actualSha,
            },
          }),
        );
      } catch {
        if (id === 'stem_bs_roformer_6s' && fallbackModelId === 'stem_htdemucs_6s') {
          effectiveStemModelId = 'stem_htdemucs_6s';
          plan = await inspectPlan(effectiveStemModelId);
          loaded = 0;
          idx = -1;
          continue;
        }
        throw new Error('Not enough free storage space on this computer to save separation tools.');
      }
    }
  }

  for (const localUrl of plan.missingLocal) {
    if (signal?.aborted) throw createAbortError();
    const { buffer, contentType } = await fetchWithProgress(localUrl, {
      cors: false,
      signal,
      fetchImpl: fetcher,
      onChunk,
    });
    if (cache) {
      await cache
        .put(
          localUrl,
          new Response(buffer, {
            status: 200,
            headers: {
              'Content-Type': contentType,
              'Content-Length': String(buffer.byteLength),
              'Cross-Origin-Embedder-Policy': 'require-corp',
              'Cross-Origin-Resource-Policy': 'same-origin',
            },
          }),
        )
        .catch(() => {});
    }
  }

  if (cache && fetchedManifestUrl) {
    const manifestBytes = new TextEncoder().encode(JSON.stringify(resolvedManifest));
    await cache
      .put(
        fetchedManifestUrl,
        new Response(manifestBytes, {
          status: 200,
          headers: {
            'Content-Type': 'application/json; charset=utf-8',
            'Content-Length': String(manifestBytes.byteLength),
          },
        }),
      )
      .catch(() => {});
  }

  onProgress?.(100);
  return { manifest: resolvedManifest, effectiveStemModelId, effectiveTier };
}
