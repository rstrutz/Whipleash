/**
 * Unified Transcription Storage Accounting & Cleanup (zero ORT / zero worker / zero Dexie imports).
 *
 * Measures and clears ALL downloaded transcription weight caches:
 * - Cache Storage `whipleash-transcribe-v2` (and any legacy `whipleash-transcribe-v*` weight buckets)
 * - Cache Storage OPFS fallback bucket `whipleash-transcribe-opfs-fallback-v4`
 * - OPFS bucket `whipleash-transcribe-opfs-v4`
 *
 * Strictly NEVER touches `whipleash-transcribe-drafts-v1` (recent drafts) or IndexedDB/Dexie.
 */

export const TRANSCRIBE_CACHE_NAME = 'whipleash-transcribe-v2';
export const TRANSCRIBE_CACHE_PREFIX = 'whipleash-transcribe-v';
export const TRANSCRIBE_OPFS_DIR_NAME = 'whipleash-transcribe-opfs-v4';
export const TRANSCRIBE_OPFS_FALLBACK_CACHE_NAME = 'whipleash-transcribe-opfs-fallback-v4';
const RECENT_DRAFTS_CACHE_NAME = 'whipleash-transcribe-drafts-v1';

export function formatRoundedDownloadMb(bytes: number): number {
  if (!Number.isFinite(bytes) || bytes <= 0) return 1;
  return Math.max(1, Math.round(bytes / 1_000_000));
}

export interface OpfsFileHandleLike {
  readonly kind?: 'file';
  readonly name?: string;
  getFile(): Promise<File | Blob>;
  createWritable?: () => Promise<{
    write(data: Uint8Array | ArrayBuffer | Blob | string): Promise<void>;
    close(): Promise<void>;
    abort?: () => Promise<void>;
  }>;
  createSyncAccessHandle?: () => Promise<{
    write(buffer: ArrayBufferView | ArrayBuffer, options?: { at?: number }): number;
    truncate?: (newSize: number) => void;
    flush(): void;
    close(): void;
  }>;
}

export interface OpfsDirectoryHandleLike {
  readonly kind?: 'directory';
  readonly name?: string;
  getDirectoryHandle(
    name: string,
    options?: { create?: boolean },
  ): Promise<OpfsDirectoryHandleLike>;
  getFileHandle(name: string, options?: { create?: boolean }): Promise<OpfsFileHandleLike>;
  removeEntry(name: string, options?: { recursive?: boolean }): Promise<void>;
  values?: () => AsyncIterable<OpfsFileHandleLike | OpfsDirectoryHandleLike>;
  entries?: () => AsyncIterable<[string, OpfsFileHandleLike | OpfsDirectoryHandleLike]>;
}

export interface TranscriptionStorageStats {
  totalBytes: number;
  fileCount: number;
  cacheBytes: number;
  opfsBytes: number;
}

export interface TranscriptionStorageEnv {
  cacheStorage?: CacheStorage | null;
  getOpfsRoot?: () => Promise<OpfsDirectoryHandleLike | null>;
}

function getDefaultCacheStorage(): CacheStorage | null {
  if (typeof caches === 'undefined') return null;
  return caches;
}

export async function getDefaultOpfsRoot(): Promise<OpfsDirectoryHandleLike | null> {
  if (
    typeof navigator === 'undefined' ||
    !navigator.storage ||
    typeof navigator.storage.getDirectory !== 'function'
  ) {
    return null;
  }
  try {
    const root = await navigator.storage.getDirectory();
    return (root as unknown as OpfsDirectoryHandleLike) ?? null;
  } catch {
    return null;
  }
}

function isTranscriptionWeightCacheBucket(name: string): boolean {
  if (name === RECENT_DRAFTS_CACHE_NAME) return false;
  return (
    name === TRANSCRIBE_CACHE_NAME ||
    name === TRANSCRIBE_OPFS_FALLBACK_CACHE_NAME ||
    name.startsWith(TRANSCRIBE_CACHE_PREFIX)
  );
}

async function measureCacheBucketBytes(
  cacheStorage: CacheStorage,
  bucketName: string,
): Promise<{ totalBytes: number; fileCount: number }> {
  const hasBucket = await cacheStorage.has(bucketName);
  if (!hasBucket) return { totalBytes: 0, fileCount: 0 };

  const cache = await cacheStorage.open(bucketName);
  const keys = await cache.keys();
  let totalBytes = 0;
  let fileCount = 0;

  for (const req of keys) {
    const res = await cache.match(req, { ignoreVary: true });
    if (!res || !res.ok) continue;
    fileCount += 1;
    const cl = Number(res.headers.get('content-length') || 0);
    if (Number.isFinite(cl) && cl > 0) {
      totalBytes += cl;
    } else {
      try {
        const blob = await res.clone().blob();
        totalBytes += blob.size;
      } catch {
        // Ignore unreadable entry
      }
    }
  }

  return { totalBytes, fileCount };
}

async function measureOpfsDirectoryRecursive(
  dir: OpfsDirectoryHandleLike,
): Promise<{ totalBytes: number; fileCount: number }> {
  let totalBytes = 0;
  let fileCount = 0;

  const handles: Array<{ name: string; handle: OpfsFileHandleLike | OpfsDirectoryHandleLike }> = [];
  if (typeof dir.entries === 'function') {
    for await (const [name, handle] of dir.entries()) {
      handles.push({ name, handle });
    }
  } else if (typeof dir.values === 'function') {
    for await (const handle of dir.values()) {
      handles.push({ name: handle.name ?? '', handle });
    }
  }

  for (const { name, handle } of handles) {
    if (handle.kind === 'directory' || 'getDirectoryHandle' in handle) {
      const sub = await measureOpfsDirectoryRecursive(handle as OpfsDirectoryHandleLike);
      totalBytes += sub.totalBytes;
      fileCount += sub.fileCount;
    } else if ('getFile' in handle) {
      if (name.endsWith('.meta.json') || name.endsWith('.tmp')) continue;
      try {
        const file = await (handle as OpfsFileHandleLike).getFile();
        totalBytes += file.size;
        fileCount += 1;
      } catch {
        // Ignore unreadable handle
      }
    }
  }

  return { totalBytes, fileCount };
}

export async function getOpfsWeightsStorageStats(
  env?: TranscriptionStorageEnv,
): Promise<{ totalBytes: number; fileCount: number }> {
  const getRoot = env?.getOpfsRoot ?? getDefaultOpfsRoot;
  try {
    const root = await getRoot();
    if (!root) return { totalBytes: 0, fileCount: 0 };
    const bucket = await root.getDirectoryHandle(TRANSCRIBE_OPFS_DIR_NAME, { create: false });
    return await measureOpfsDirectoryRecursive(bucket);
  } catch {
    return { totalBytes: 0, fileCount: 0 };
  }
}

export async function clearOpfsWeightsBucket(env?: TranscriptionStorageEnv): Promise<boolean> {
  const getRoot = env?.getOpfsRoot ?? getDefaultOpfsRoot;
  try {
    const root = await getRoot();
    if (!root) return false;
    // Check existence first so we report `true` only if the bucket actually existed
    try {
      await root.getDirectoryHandle(TRANSCRIBE_OPFS_DIR_NAME, { create: false });
    } catch {
      return false;
    }
    await root.removeEntry(TRANSCRIBE_OPFS_DIR_NAME, { recursive: true });
    return true;
  } catch {
    return false;
  }
}

/**
 * Returns combined cached transcription weight size across Cache Storage
 * (`whipleash-transcribe-v2`, `whipleash-transcribe-opfs-fallback-v4`) and OPFS
 * (`whipleash-transcribe-opfs-v4`), strictly excluding `whipleash-transcribe-drafts-v1`.
 */
export async function getTranscriptionToolsStorageStats(
  env?: TranscriptionStorageEnv,
): Promise<TranscriptionStorageStats> {
  const cacheStorage = env?.cacheStorage !== undefined ? env.cacheStorage : getDefaultCacheStorage();

  let cacheBytes = 0;
  let cacheFiles = 0;

  if (cacheStorage) {
    try {
      const names = await cacheStorage.keys();
      for (const name of names) {
        if (!isTranscriptionWeightCacheBucket(name)) continue;
        const bucketStats = await measureCacheBucketBytes(cacheStorage, name);
        cacheBytes += bucketStats.totalBytes;
        cacheFiles += bucketStats.fileCount;
      }
    } catch {
      // Ignore restricted CacheStorage errors
    }
  }

  const opfsStats = await getOpfsWeightsStorageStats(env);

  return {
    totalBytes: cacheBytes + opfsStats.totalBytes,
    fileCount: cacheFiles + opfsStats.fileCount,
    cacheBytes,
    opfsBytes: opfsStats.totalBytes,
  };
}

/**
 * Clears all cached transcription weights across Cache Storage (`whipleash-transcribe-v2`,
 * any legacy `v*` buckets, `whipleash-transcribe-opfs-fallback-v4`) and OPFS
 * (`whipleash-transcribe-opfs-v4`), strictly leaving `whipleash-transcribe-drafts-v1` intact.
 */
export async function clearTranscriptionToolsStorage(
  env?: TranscriptionStorageEnv,
): Promise<boolean> {
  const cacheStorage = env?.cacheStorage !== undefined ? env.cacheStorage : getDefaultCacheStorage();
  let cleared = false;

  if (cacheStorage) {
    try {
      const names = await cacheStorage.keys();
      for (const name of names) {
        if (isTranscriptionWeightCacheBucket(name)) {
          const ok = await cacheStorage.delete(name);
          if (ok) cleared = true;
        }
      }
    } catch {
      // Ignore CacheStorage deletion errors
    }
  }

  const opfsCleared = await clearOpfsWeightsBucket(env);
  return cleared || opfsCleared;
}
