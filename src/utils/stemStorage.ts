import {
  TRANSCRIBE_CACHE_NAME,
  TRANSCRIBE_OPFS_DIR_NAME,
  TRANSCRIBE_OPFS_FALLBACK_CACHE_NAME,
  getDefaultOpfsRoot,
  type OpfsDirectoryHandleLike,
  type OpfsFileHandleLike,
  type TranscriptionStorageEnv,
} from '../transcribe/transcriptionStorage';
import { PRACTICE_STEM_IDS, type PracticeStemId } from './stemMixPrefs';

/**
 * Strictly device-local Practice Stems cache (Lock 2C-2):
 * - Primary bucket: OPFS `whipleash-song-stems-v1`
 * - Bounded fallback when OPFS is restricted: Cache Storage `whipleash-song-stems-fallback-v1`
 * - NEVER stored in Dexie `mediaBlobs`, NEVER synced, NEVER included in `.whipleash.zip`
 * - Strictly isolated from `whipleash-transcribe-v2`, `whipleash-transcribe-opfs-v4`,
 *   and `whipleash-transcribe-drafts-v1`
 * - LRU capped at 10 songs OR 500 MB (whichever is hit first)
 */
export const SONG_STEMS_OPFS_DIR_NAME = 'whipleash-song-stems-v1';
export const SONG_STEMS_FALLBACK_CACHE_NAME = 'whipleash-song-stems-fallback-v1';
export const STEM_CACHE_MAX_SONGS = 10;
export const STEM_CACHE_MAX_BYTES = 500 * 1024 * 1024; // 500 MB

const FALLBACK_CACHE_ORIGIN = 'https://stems.whipleash.local';
const META_FILENAME = 'meta.json';

export type StoredStemCodec = 'opus-ogg' | 'wav-pcm16';

export interface StoredStemPackMeta {
  version: 1;
  mediaId: string;
  codec: StoredStemCodec;
  mimeType: string;
  sampleRate: number;
  durationSec: number;
  totalBytes: number;
  stemSizes: Record<PracticeStemId, number>;
  createdAt: number;
  lastAccessedAt: number;
}

export interface StoredStemPackData {
  meta: StoredStemPackMeta;
  blobs: Record<PracticeStemId, Blob>;
}

export interface WriteStemPackInput {
  codec: StoredStemCodec;
  mimeType: string;
  sampleRate: number;
  durationSec: number;
  stems: Record<PracticeStemId, Uint8Array>;
}

export interface PracticeStemsStorageStats {
  totalBytes: number;
  songCount: number;
  opfsBytes: number;
  fallbackBytes: number;
}

export interface StemStorageEnv extends TranscriptionStorageEnv {
  nowMs?: () => number;
  maxSongs?: number;
  maxBytes?: number;
}

function sanitizeMediaDirName(mediaId: string): string {
  return encodeURIComponent(mediaId).replace(/[^a-zA-Z0-9._-]/g, '_');
}

function toStemFilename(stemId: PracticeStemId): string {
  return `${stemId}.bin`;
}

function toFallbackMetaUrl(mediaId: string): string {
  return `${FALLBACK_CACHE_ORIGIN}/v1/${sanitizeMediaDirName(mediaId)}/${META_FILENAME}`;
}

function toFallbackStemUrl(mediaId: string, stemId: PracticeStemId): string {
  return `${FALLBACK_CACHE_ORIGIN}/v1/${sanitizeMediaDirName(mediaId)}/${toStemFilename(stemId)}`;
}

function resolveCacheStorage(env?: StemStorageEnv): CacheStorage | null {
  if (env?.cacheStorage !== undefined) return env.cacheStorage;
  return typeof caches !== 'undefined' ? caches : null;
}

async function openStemsOpfsBucket(
  env?: StemStorageEnv,
  create = false,
): Promise<OpfsDirectoryHandleLike | null> {
  const getRoot = env?.getOpfsRoot ?? getDefaultOpfsRoot;
  try {
    const root = await getRoot();
    if (!root) return null;
    return await root.getDirectoryHandle(SONG_STEMS_OPFS_DIR_NAME, { create });
  } catch {
    return null;
  }
}

function isValidStemPackMeta(raw: unknown): raw is StoredStemPackMeta {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  const r = raw as Partial<StoredStemPackMeta>;
  if (r.version !== 1) return false;
  if (typeof r.mediaId !== 'string' || !r.mediaId) return false;
  if (r.codec !== 'opus-ogg' && r.codec !== 'wav-pcm16') return false;
  if (typeof r.mimeType !== 'string' || !r.mimeType) return false;
  if (typeof r.sampleRate !== 'number' || !Number.isFinite(r.sampleRate) || r.sampleRate <= 0) {
    return false;
  }
  if (typeof r.durationSec !== 'number' || !Number.isFinite(r.durationSec) || r.durationSec < 0) {
    return false;
  }
  if (typeof r.totalBytes !== 'number' || !Number.isFinite(r.totalBytes) || r.totalBytes <= 0) {
    return false;
  }
  if (typeof r.lastAccessedAt !== 'number' || !Number.isFinite(r.lastAccessedAt)) {
    return false;
  }
  if (!r.stemSizes || typeof r.stemSizes !== 'object') return false;
  for (const id of PRACTICE_STEM_IDS) {
    const sz = (r.stemSizes as Record<string, unknown>)[id];
    if (typeof sz !== 'number' || !Number.isFinite(sz) || sz <= 0) return false;
  }
  return true;
}

async function writeOpfsBytes(
  dir: OpfsDirectoryHandleLike,
  filename: string,
  bytes: Uint8Array,
): Promise<void> {
  const handle = await dir.getFileHandle(filename, { create: true });
  if (typeof handle.createWritable === 'function') {
    const writable = await handle.createWritable();
    try {
      await writable.write(bytes);
      await writable.close();
    } catch (err) {
      await writable.abort?.().catch(() => {});
      throw err;
    }
    return;
  }
  if (typeof handle.createSyncAccessHandle === 'function') {
    const sync = await handle.createSyncAccessHandle();
    try {
      sync.truncate?.(0);
      sync.write(bytes, { at: 0 });
      sync.flush();
    } finally {
      sync.close();
    }
    return;
  }
  throw new Error('OPFS file handle is not writable');
}

async function listOpfsDirEntries(
  dir: OpfsDirectoryHandleLike,
): Promise<Array<{ name: string; handle: OpfsFileHandleLike | OpfsDirectoryHandleLike }>> {
  const out: Array<{ name: string; handle: OpfsFileHandleLike | OpfsDirectoryHandleLike }> = [];
  if (typeof dir.entries === 'function') {
    for await (const [name, handle] of dir.entries()) {
      out.push({ name, handle });
    }
  } else if (typeof dir.values === 'function') {
    for await (const handle of dir.values()) {
      out.push({ name: handle.name ?? '', handle });
    }
  }
  return out;
}

async function readOpfsMetaFromDir(
  songDir: OpfsDirectoryHandleLike,
): Promise<StoredStemPackMeta | null> {
  try {
    const handle = await songDir.getFileHandle(META_FILENAME, { create: false });
    const file = await handle.getFile();
    const parsed: unknown = JSON.parse(await file.text());
    return isValidStemPackMeta(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

async function verifyOpfsSongDirComplete(
  songDir: OpfsDirectoryHandleLike,
  meta: StoredStemPackMeta,
): Promise<boolean> {
  for (const id of PRACTICE_STEM_IDS) {
    try {
      const fh = await songDir.getFileHandle(toStemFilename(id), { create: false });
      const file = await fh.getFile();
      if (file.size !== meta.stemSizes[id] || file.size <= 0) {
        return false;
      }
    } catch {
      return false;
    }
  }
  return true;
}

interface CatalogEntry {
  backend: 'opfs' | 'fallback';
  dirName?: string;
  meta: StoredStemPackMeta;
}

async function listAllStoredStemEntries(env?: StemStorageEnv): Promise<CatalogEntry[]> {
  const entries: CatalogEntry[] = [];
  const seenMediaIds = new Set<string>();

  const opfsBucket = await openStemsOpfsBucket(env, false);
  if (opfsBucket) {
    try {
      const dirs = await listOpfsDirEntries(opfsBucket);
      for (const { name, handle } of dirs) {
        if (handle.kind !== 'directory' && !('getDirectoryHandle' in handle)) continue;
        const songDir = handle as OpfsDirectoryHandleLike;
        const meta = await readOpfsMetaFromDir(songDir);
        if (!meta) continue;
        entries.push({ backend: 'opfs', dirName: name, meta });
        seenMediaIds.add(meta.mediaId);
      }
    } catch {
      // Ignore OPFS enumeration errors
    }
  }

  const cs = resolveCacheStorage(env);
  if (cs) {
    try {
      const hasBucket = await cs.has(SONG_STEMS_FALLBACK_CACHE_NAME);
      if (hasBucket) {
        const cache = await cs.open(SONG_STEMS_FALLBACK_CACHE_NAME);
        const keys = await cache.keys();
        for (const req of keys) {
          const url = typeof req === 'string' ? req : req.url;
          if (!url.endsWith(`/${META_FILENAME}`)) continue;
          const res = await cache.match(req, { ignoreVary: true });
          if (!res || !res.ok) continue;
          try {
            const parsed: unknown = await res.json();
            if (isValidStemPackMeta(parsed) && !seenMediaIds.has(parsed.mediaId)) {
              entries.push({ backend: 'fallback', meta: parsed });
              seenMediaIds.add(parsed.mediaId);
            }
          } catch {
            // Ignore corrupt meta entry
          }
        }
      }
    } catch {
      // Ignore CacheStorage enumeration errors
    }
  }

  return entries;
}

async function removeSingleEntry(entry: CatalogEntry, env?: StemStorageEnv): Promise<void> {
  if (entry.backend === 'opfs') {
    const bucket = await openStemsOpfsBucket(env, false);
    if (bucket && entry.dirName) {
      await bucket.removeEntry(entry.dirName, { recursive: true }).catch(() => {});
    }
    return;
  }

  const cs = resolveCacheStorage(env);
  if (cs) {
    try {
      const hasBucket = await cs.has(SONG_STEMS_FALLBACK_CACHE_NAME);
      if (!hasBucket) return;
      const cache = await cs.open(SONG_STEMS_FALLBACK_CACHE_NAME);
      await cache.delete(toFallbackMetaUrl(entry.meta.mediaId), { ignoreVary: true });
      for (const id of PRACTICE_STEM_IDS) {
        await cache.delete(toFallbackStemUrl(entry.meta.mediaId, id), { ignoreVary: true });
      }
    } catch {
      // Ignore fallback deletion errors
    }
  }
}

async function enforceStemLruLimits(
  protectMediaId: string,
  env?: StemStorageEnv,
): Promise<string[]> {
  const maxSongs = env?.maxSongs ?? STEM_CACHE_MAX_SONGS;
  const maxBytes = env?.maxBytes ?? STEM_CACHE_MAX_BYTES;
  const entries = await listAllStoredStemEntries(env);

  entries.sort(
    (a, b) =>
      a.meta.lastAccessedAt - b.meta.lastAccessedAt ||
      (a.meta.mediaId < b.meta.mediaId ? -1 : a.meta.mediaId > b.meta.mediaId ? 1 : 0),
  );

  let totalBytes = entries.reduce((sum, e) => sum + e.meta.totalBytes, 0);
  let remainingCount = entries.length;
  const evicted: string[] = [];

  for (const entry of entries) {
    if (remainingCount <= maxSongs && totalBytes <= maxBytes) break;
    if (entry.meta.mediaId === protectMediaId && remainingCount > 1) {
      continue;
    }
    await removeSingleEntry(entry, env);
    evicted.push(entry.meta.mediaId);
    totalBytes -= entry.meta.totalBytes;
    remainingCount -= 1;
  }

  return evicted;
}

/**
 * Checks whether all 6 separated stems for `mediaId` are intact in `whipleash-song-stems-v1`
 * (or its Cache Storage fallback) without loading audio bytes into RAM.
 */
export async function hasCachedStems(
  mediaId: string,
  env?: StemStorageEnv,
): Promise<boolean> {
  if (!mediaId) return false;
  const dirName = sanitizeMediaDirName(mediaId);

  const opfsBucket = await openStemsOpfsBucket(env, false);
  if (opfsBucket) {
    try {
      const songDir = await opfsBucket.getDirectoryHandle(dirName, { create: false });
      const meta = await readOpfsMetaFromDir(songDir);
      if (meta && meta.mediaId === mediaId && (await verifyOpfsSongDirComplete(songDir, meta))) {
        return true;
      }
    } catch {
      // Fall through to Cache Storage fallback
    }
  }

  const cs = resolveCacheStorage(env);
  if (cs) {
    try {
      const hasBucket = await cs.has(SONG_STEMS_FALLBACK_CACHE_NAME);
      if (!hasBucket) return false;
      const cache = await cs.open(SONG_STEMS_FALLBACK_CACHE_NAME);
      const metaRes = await cache.match(toFallbackMetaUrl(mediaId), { ignoreVary: true });
      if (!metaRes || !metaRes.ok) return false;
      const parsed: unknown = await metaRes.json();
      if (!isValidStemPackMeta(parsed) || parsed.mediaId !== mediaId) return false;
      for (const id of PRACTICE_STEM_IDS) {
        const hit = await cache.match(toFallbackStemUrl(mediaId, id), { ignoreVary: true });
        if (!hit || !hit.ok) return false;
      }
      return true;
    } catch {
      return false;
    }
  }

  return false;
}

/**
 * Atomically writes all 6 separated stems for `mediaId` into OPFS `whipleash-song-stems-v1`
 * (falling back transparently to `whipleash-song-stems-fallback-v1` if OPFS is restricted),
 * then enforces the 10-song / 500 MB LRU ceiling.
 * On any error or abort, removes partial files cleanly so zero corrupt entries are left behind.
 */
export async function writeCachedStems(
  mediaId: string,
  input: WriteStemPackInput,
  env?: StemStorageEnv,
): Promise<{ backend: 'opfs' | 'fallback'; meta: StoredStemPackMeta; evictedMediaIds: string[] }> {
  const now = (env?.nowMs ?? Date.now)();
  const stemSizes = {} as Record<PracticeStemId, number>;
  let totalBytes = 0;

  for (const id of PRACTICE_STEM_IDS) {
    const bytes = input.stems[id];
    if (!bytes || bytes.byteLength === 0) {
      throw new Error(`Missing encoded audio for stem "${id}".`);
    }
    stemSizes[id] = bytes.byteLength;
    totalBytes += bytes.byteLength;
  }

  const meta: StoredStemPackMeta = {
    version: 1,
    mediaId,
    codec: input.codec,
    mimeType: input.mimeType,
    sampleRate: input.sampleRate,
    durationSec: input.durationSec,
    totalBytes,
    stemSizes,
    createdAt: now,
    lastAccessedAt: now,
  };

  const dirName = sanitizeMediaDirName(mediaId);
  const metaBytes = new TextEncoder().encode(JSON.stringify(meta));

  // 1. Prefer OPFS `whipleash-song-stems-v1`
  const opfsBucket = await openStemsOpfsBucket(env, true);
  if (opfsBucket) {
    let opfsWriteSucceeded = false;
    let songDir: OpfsDirectoryHandleLike | null = null;
    try {
      // Remove any stale directory first so partial remnants cannot survive
      await opfsBucket.removeEntry(dirName, { recursive: true }).catch(() => {});
      songDir = await opfsBucket.getDirectoryHandle(dirName, { create: true });
      for (const id of PRACTICE_STEM_IDS) {
        await writeOpfsBytes(songDir, toStemFilename(id), input.stems[id]);
      }
      // Atomic commit marker: write meta.json LAST
      await writeOpfsBytes(songDir, META_FILENAME, metaBytes);
      opfsWriteSucceeded = true;
    } catch {
      if (songDir) {
        await opfsBucket.removeEntry(dirName, { recursive: true }).catch(() => {});
      }
      opfsWriteSucceeded = false;
    }

    if (opfsWriteSucceeded) {
      // Ensure no duplicate fallback entry lingers for the same mediaId
      await deleteFallbackEntry(mediaId, env);
      const evictedMediaIds = await enforceStemLruLimits(mediaId, env);
      return { backend: 'opfs', meta, evictedMediaIds };
    }
  }

  // 2. Bounded Cache Storage fallback strictly outside Dexie `mediaBlobs`
  const cs = resolveCacheStorage(env);
  if (!cs) {
    throw new Error('Could not save separated stems on this browser.');
  }

  const cache = await cs.open(SONG_STEMS_FALLBACK_CACHE_NAME);
  try {
    await deleteFallbackEntry(mediaId, env);
    for (const id of PRACTICE_STEM_IDS) {
      const payload = input.stems[id];
      const buf = payload.buffer.slice(payload.byteOffset, payload.byteOffset + payload.byteLength);
      await cache.put(
        toFallbackStemUrl(mediaId, id),
        new Response(buf as ArrayBuffer, {
          status: 200,
          headers: {
            'Content-Type': input.mimeType,
            'Content-Length': String(payload.byteLength),
          },
        }),
      );
    }
    const metaBuf = metaBytes.buffer.slice(
      metaBytes.byteOffset,
      metaBytes.byteOffset + metaBytes.byteLength,
    );
    await cache.put(
      toFallbackMetaUrl(mediaId),
      new Response(metaBuf as ArrayBuffer, {
        status: 200,
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'Content-Length': String(metaBytes.byteLength),
        },
      }),
    );
  } catch (err) {
    await deleteFallbackEntry(mediaId, env);
    throw err;
  }

  const evictedMediaIds = await enforceStemLruLimits(mediaId, env);
  return { backend: 'fallback', meta, evictedMediaIds };
}

/**
 * Reads all 6 separated stem Blobs for `mediaId` and refreshes LRU `lastAccessedAt`.
 */
export async function readCachedStems(
  mediaId: string,
  env?: StemStorageEnv,
): Promise<StoredStemPackData | null> {
  if (!mediaId) return null;
  const now = (env?.nowMs ?? Date.now)();
  const dirName = sanitizeMediaDirName(mediaId);

  const opfsBucket = await openStemsOpfsBucket(env, false);
  if (opfsBucket) {
    try {
      const songDir = await opfsBucket.getDirectoryHandle(dirName, { create: false });
      const meta = await readOpfsMetaFromDir(songDir);
      if (meta && meta.mediaId === mediaId) {
        const blobs = {} as Record<PracticeStemId, Blob>;
        let complete = true;
        for (const id of PRACTICE_STEM_IDS) {
          try {
            const fh = await songDir.getFileHandle(toStemFilename(id), { create: false });
            const file = await fh.getFile();
            if (file.size <= 0 || file.size !== meta.stemSizes[id]) {
              complete = false;
              break;
            }
            blobs[id] =
              file.type === meta.mimeType
                ? file
                : new Blob([await file.arrayBuffer()], { type: meta.mimeType });
          } catch {
            complete = false;
            break;
          }
        }
        if (complete) {
          const updatedMeta: StoredStemPackMeta = { ...meta, lastAccessedAt: now };
          void writeOpfsBytes(
            songDir,
            META_FILENAME,
            new TextEncoder().encode(JSON.stringify(updatedMeta)),
          ).catch(() => {});
          return { meta: updatedMeta, blobs };
        }
      }
    } catch {
      // Fall through to Cache Storage fallback
    }
  }

  const cs = resolveCacheStorage(env);
  if (cs) {
    try {
      const hasBucket = await cs.has(SONG_STEMS_FALLBACK_CACHE_NAME);
      if (!hasBucket) return null;
      const cache = await cs.open(SONG_STEMS_FALLBACK_CACHE_NAME);
      const metaRes = await cache.match(toFallbackMetaUrl(mediaId), { ignoreVary: true });
      if (!metaRes || !metaRes.ok) return null;
      const parsed: unknown = await metaRes.json();
      if (!isValidStemPackMeta(parsed) || parsed.mediaId !== mediaId) return null;

      const blobs = {} as Record<PracticeStemId, Blob>;
      for (const id of PRACTICE_STEM_IDS) {
        const res = await cache.match(toFallbackStemUrl(mediaId, id), { ignoreVary: true });
        if (!res || !res.ok) return null;
        const rawBytes = await res.arrayBuffer();
        if (rawBytes.byteLength <= 0) return null;
        blobs[id] = new Blob([rawBytes], { type: parsed.mimeType });
      }

      const updatedMeta: StoredStemPackMeta = { ...parsed, lastAccessedAt: now };
      const encoded = new TextEncoder().encode(JSON.stringify(updatedMeta));
      const encodedBuf = encoded.buffer.slice(
        encoded.byteOffset,
        encoded.byteOffset + encoded.byteLength,
      );
      void cache
        .put(
          toFallbackMetaUrl(mediaId),
          new Response(encodedBuf as ArrayBuffer, {
            status: 200,
            headers: {
              'Content-Type': 'application/json; charset=utf-8',
              'Content-Length': String(encoded.byteLength),
            },
          }),
        )
        .catch(() => {});

      return { meta: updatedMeta, blobs };
    } catch {
      return null;
    }
  }

  return null;
}

async function deleteFallbackEntry(mediaId: string, env?: StemStorageEnv): Promise<boolean> {
  const cs = resolveCacheStorage(env);
  if (!cs) return false;
  try {
    const hasBucket = await cs.has(SONG_STEMS_FALLBACK_CACHE_NAME);
    if (!hasBucket) return false;
    const cache = await cs.open(SONG_STEMS_FALLBACK_CACHE_NAME);
    let deletedAny = await cache.delete(toFallbackMetaUrl(mediaId), { ignoreVary: true });
    for (const id of PRACTICE_STEM_IDS) {
      const d = await cache.delete(toFallbackStemUrl(mediaId, id), { ignoreVary: true });
      if (d) deletedAny = true;
    }
    return deletedAny;
  } catch {
    return false;
  }
}

export async function deleteCachedStems(
  mediaId: string,
  env?: StemStorageEnv,
): Promise<boolean> {
  if (!mediaId) return false;
  let removed = false;
  const dirName = sanitizeMediaDirName(mediaId);

  const opfsBucket = await openStemsOpfsBucket(env, false);
  if (opfsBucket) {
    try {
      await opfsBucket.getDirectoryHandle(dirName, { create: false });
      await opfsBucket.removeEntry(dirName, { recursive: true });
      removed = true;
    } catch {
      // Not present in OPFS
    }
  }

  const fbRemoved = await deleteFallbackEntry(mediaId, env);
  return removed || fbRemoved;
}

export async function pruneCachedStems(
  mediaIds: Iterable<string>,
  env?: StemStorageEnv,
): Promise<number> {
  const unique = new Set<string>();
  for (const id of mediaIds) {
    if (typeof id === 'string' && id.length > 0) unique.add(id);
  }
  if (unique.size === 0) return 0;

  let removed = 0;
  for (const id of unique) {
    const didRemove = await deleteCachedStems(id, env).catch(() => false);
    if (didRemove) removed += 1;
  }
  return removed;
}

/**
 * Clears all cached practice stems across OPFS `whipleash-song-stems-v1` and
 * `whipleash-song-stems-fallback-v1`, strictly leaving `whipleash-transcribe-v2`,
 * `whipleash-transcribe-opfs-v4`, and `whipleash-transcribe-drafts-v1` untouched.
 */
export async function clearAllCachedStems(env?: StemStorageEnv): Promise<boolean> {
  let cleared = false;

  const getRoot = env?.getOpfsRoot ?? getDefaultOpfsRoot;
  try {
    const root = await getRoot();
    if (root) {
      try {
        await root.getDirectoryHandle(SONG_STEMS_OPFS_DIR_NAME, { create: false });
        await root.removeEntry(SONG_STEMS_OPFS_DIR_NAME, { recursive: true });
        cleared = true;
      } catch {
        // Bucket absent
      }
    }
  } catch {
    // Ignore OPFS clear error
  }

  const cs = resolveCacheStorage(env);
  if (cs) {
    try {
      const hasFallback = await cs.has(SONG_STEMS_FALLBACK_CACHE_NAME);
      if (hasFallback) {
        const deleted = await cs.delete(SONG_STEMS_FALLBACK_CACHE_NAME);
        if (deleted) cleared = true;
      }
    } catch {
      // Ignore fallback cache delete error
    }
  }

  return cleared;
}

/**
 * Measures exact byte total of cached practice stems in `whipleash-song-stems-v1`
 * (and fallback bucket) for the `SettingsPage -> Device Storage -> Practice stems` row.
 */
export async function getPracticeStemsStorageStats(
  env?: StemStorageEnv,
): Promise<PracticeStemsStorageStats> {
  const entries = await listAllStoredStemEntries(env);
  let opfsBytes = 0;
  let fallbackBytes = 0;

  for (const entry of entries) {
    if (entry.backend === 'opfs') {
      opfsBytes += entry.meta.totalBytes;
    } else {
      fallbackBytes += entry.meta.totalBytes;
    }
  }

  return {
    totalBytes: opfsBytes + fallbackBytes,
    songCount: entries.length,
    opfsBytes,
    fallbackBytes,
  };
}

/**
 * Zero-network check whether 6-stem separator weights (`bs_roformer_sw_6stem_fp16.onnx`
 * or `htdemucs_6s_fp16.onnx`) are already cached on this computer across Cache Storage
 * (`whipleash-transcribe-v2` / `whipleash-transcribe-opfs-fallback-v4`) or OPFS
 * (`whipleash-transcribe-opfs-v4`), without importing `modelCache` or `onnxruntime-web`.
 */
export async function isPracticeStemWeightsCached(
  preferredModel: 'stem_bs_roformer_6s' | 'stem_htdemucs_6s',
  env?: TranscriptionStorageEnv,
): Promise<boolean> {
  const filename =
    preferredModel === 'stem_bs_roformer_6s'
      ? 'bs_roformer_sw_6stem_fp16.onnx'
      : 'htdemucs_6s_fp16.onnx';

  const cs = env?.cacheStorage !== undefined ? env.cacheStorage : typeof caches !== 'undefined' ? caches : null;
  if (cs) {
    for (const bucketName of [TRANSCRIBE_CACHE_NAME, TRANSCRIBE_OPFS_FALLBACK_CACHE_NAME]) {
      try {
        if (!(await cs.has(bucketName))) continue;
        const cache = await cs.open(bucketName);
        const keys = await cache.keys();
        for (const req of keys) {
          const url = typeof req === 'string' ? req : req.url;
          if (url.includes(filename)) {
            return true;
          }
        }
      } catch {
        // Ignore restricted CacheStorage
      }
    }
  }

  const getRoot = env?.getOpfsRoot ?? getDefaultOpfsRoot;
  try {
    const root = await getRoot();
    if (root) {
      const opfsDir = await root.getDirectoryHandle(TRANSCRIBE_OPFS_DIR_NAME, { create: false });
      const files = await listOpfsDirEntries(opfsDir);
      for (const { name } of files) {
        if (name.includes(filename) && !name.endsWith('.meta.json')) {
          return true;
        }
      }
    }
  } catch {
    // OPFS bucket absent
  }

  return false;
}
