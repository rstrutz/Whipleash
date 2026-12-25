import {
  TRANSCRIBE_OPFS_DIR_NAME,
  TRANSCRIBE_OPFS_FALLBACK_CACHE_NAME,
  getDefaultOpfsRoot,
  type OpfsDirectoryHandleLike,
  type OpfsFileHandleLike,
  type TranscriptionStorageEnv,
} from './transcriptionStorage';

/** Strict Engine V4 shard ceiling (`<= 100 MB` per external-data shard). */
export const MAX_OPFS_SHARD_BYTES = 100 * 1024 * 1024;

export interface OpfsShardDescriptor {
  /** Logical filename or shard name (e.g. `model.onnx_data.part0`). */
  name: string;
  /** Relative R2 object path (e.g. `models/v4/model.onnx_data.part0`). */
  path: string;
  sizeBytes: number;
  sha256: string;
}

export interface OpfsExternalDataSpec {
  /** External data filename referenced by the `.onnx` ModelProto (e.g. `model.onnx_data`). */
  fileName: string;
  totalSizeBytes: number;
  /**
   * `'concat'` (default): combines ordered OPFS shard `File`s into one lazy disk-backed `Blob`
   * bound to `fileName`.
   * `'per-shard'`: binds each shard as its own `{ path: shard.name, data: file }` entry.
   */
  shardMode?: 'concat' | 'per-shard';
  shards: OpfsShardDescriptor[];
}

export interface OrtExternalDataBinding {
  path: string;
  data: Blob;
}

export class OpfsIntegrityError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'OpfsIntegrityError';
  }
}

export class OpfsShardSizeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'OpfsShardSizeError';
  }
}

// ============================================================================
// Pure-TS Incremental Streaming FIPS 180-4 SHA-256 (O(1) RAM overhead)
// ============================================================================

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

/**
 * Incremental FIPS 180-4 SHA-256 hasher enabling chunk-by-chunk streaming verification
 * directly into OPFS without buffering full multi-hundred-MB weight shards in JS RAM.
 */
export class StreamingSha256 {
  private readonly h = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
    0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ]);
  private readonly block = new Uint8Array(64);
  private readonly w = new Uint32Array(64);
  private blockLen = 0;
  private totalBytes = 0;

  private compress(src: Uint8Array, offset: number): void {
    const w = this.w;
    for (let i = 0; i < 16; i += 1) {
      const j = offset + i * 4;
      w[i] =
        ((src[j] << 24) | (src[j + 1] << 16) | (src[j + 2] << 8) | src[j + 3]) >>> 0;
    }
    for (let i = 16; i < 64; i += 1) {
      const s0 =
        ((w[i - 15] >>> 7) | (w[i - 15] << 25)) ^
        ((w[i - 15] >>> 18) | (w[i - 15] << 14)) ^
        (w[i - 15] >>> 3);
      const s1 =
        ((w[i - 2] >>> 17) | (w[i - 2] << 15)) ^
        ((w[i - 2] >>> 19) | (w[i - 2] << 13)) ^
        (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }

    let a = this.h[0];
    let b = this.h[1];
    let c = this.h[2];
    let d = this.h[3];
    let e = this.h[4];
    let f = this.h[5];
    let g = this.h[6];
    let hh = this.h[7];

    for (let i = 0; i < 64; i += 1) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const ch = (e & f) ^ (~e & g);
      const temp1 = (hh + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;

      hh = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    this.h[0] = (this.h[0] + a) >>> 0;
    this.h[1] = (this.h[1] + b) >>> 0;
    this.h[2] = (this.h[2] + c) >>> 0;
    this.h[3] = (this.h[3] + d) >>> 0;
    this.h[4] = (this.h[4] + e) >>> 0;
    this.h[5] = (this.h[5] + f) >>> 0;
    this.h[6] = (this.h[6] + g) >>> 0;
    this.h[7] = (this.h[7] + hh) >>> 0;
  }

  update(chunk: Uint8Array): void {
    const len = chunk.byteLength;
    if (len === 0) return;
    this.totalBytes += len;

    let offset = 0;
    if (this.blockLen > 0) {
      const need = 64 - this.blockLen;
      const take = Math.min(need, len);
      this.block.set(chunk.subarray(0, take), this.blockLen);
      this.blockLen += take;
      offset += take;
      if (this.blockLen === 64) {
        this.compress(this.block, 0);
        this.blockLen = 0;
      }
    }

    while (offset + 64 <= len) {
      this.compress(chunk, offset);
      offset += 64;
    }

    if (offset < len) {
      const rem = len - offset;
      this.block.set(chunk.subarray(offset), 0);
      this.blockLen = rem;
    }
  }

  digestHex(): string {
    const bitLen = BigInt(this.totalBytes) * 8n;
    const padBuf = new Uint8Array(this.blockLen < 56 ? 64 - this.blockLen : 128 - this.blockLen);
    padBuf[0] = 0x80;
    const view = new DataView(padBuf.buffer);
    view.setUint32(padBuf.length - 8, Number((bitLen >> 32n) & 0xffffffffn), false);
    view.setUint32(padBuf.length - 4, Number(bitLen & 0xffffffffn), false);
    this.update(padBuf);

    let hex = '';
    for (let i = 0; i < 8; i += 1) {
      hex += this.h[i].toString(16).padStart(8, '0');
    }
    return hex;
  }
}

// ============================================================================
// Sharded OPFS Bucket (`whipleash-transcribe-opfs-v4`) + Cache Storage Fallback
// ============================================================================

function toOpfsStorageFilename(remotePath: string): string {
  return remotePath
    .replace(/^\/+/, '')
    .replace(/[^a-zA-Z0-9._-]/g, '__');
}

function toMetaFilename(dataFilename: string): string {
  return `${dataFilename}.meta.json`;
}

function toFallbackCacheUrl(baseUrl: string, remotePath: string): string {
  const cleanBase = baseUrl.replace(/\/+$/, '');
  const cleanPath = remotePath.replace(/^\/+/, '');
  return `${cleanBase}/${cleanPath}`;
}

interface StoredShardMeta {
  sha256: string;
  sizeBytes: number;
}

function createAbortError(): Error {
  if (typeof DOMException !== 'undefined') {
    return new DOMException('Aborted', 'AbortError');
  }
  const err = new Error('Aborted');
  err.name = 'AbortError';
  return err;
}

async function openOpfsBucket(
  env?: TranscriptionStorageEnv,
  create = false,
): Promise<OpfsDirectoryHandleLike | null> {
  const getRoot = env?.getOpfsRoot ?? getDefaultOpfsRoot;
  try {
    const root = await getRoot();
    if (!root) return null;
    return await root.getDirectoryHandle(TRANSCRIBE_OPFS_DIR_NAME, { create });
  } catch {
    return null;
  }
}

function resolveFallbackCacheStorage(env?: TranscriptionStorageEnv): CacheStorage | null {
  if (env?.cacheStorage !== undefined) return env.cacheStorage;
  return typeof caches !== 'undefined' ? caches : null;
}

async function readOpfsShardMeta(
  dir: OpfsDirectoryHandleLike,
  dataFilename: string,
): Promise<StoredShardMeta | null> {
  try {
    const metaHandle = await dir.getFileHandle(toMetaFilename(dataFilename), { create: false });
    const file = await metaHandle.getFile();
    const parsed = JSON.parse(await file.text()) as Partial<StoredShardMeta>;
    if (
      typeof parsed.sha256 === 'string' &&
      typeof parsed.sizeBytes === 'number' &&
      Number.isFinite(parsed.sizeBytes) &&
      parsed.sizeBytes > 0
    ) {
      return { sha256: parsed.sha256.toLowerCase(), sizeBytes: parsed.sizeBytes };
    }
    return null;
  } catch {
    return null;
  }
}

async function writeOpfsSmallJson(
  dir: OpfsDirectoryHandleLike,
  filename: string,
  payload: unknown,
): Promise<void> {
  const encoded = new TextEncoder().encode(JSON.stringify(payload));
  const handle = await dir.getFileHandle(filename, { create: true });
  if (typeof handle.createWritable === 'function') {
    const writable = await handle.createWritable();
    try {
      await writable.write(encoded);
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
      sync.write(encoded, { at: 0 });
      sync.flush();
    } finally {
      sync.close();
    }
    return;
  }
  throw new Error('OPFS file handle does not support writable streams or sync access handles');
}

export async function isOpfsWeightEntryCached(options: {
  remotePath: string;
  expectedSha256: string;
  baseUrl: string;
  env?: TranscriptionStorageEnv;
}): Promise<boolean> {
  const expectedSha = options.expectedSha256.toLowerCase();
  const dataName = toOpfsStorageFilename(options.remotePath);

  const dir = await openOpfsBucket(options.env, false);
  if (dir) {
    try {
      const meta = await readOpfsShardMeta(dir, dataName);
      if (meta && meta.sha256 === expectedSha) {
        const handle = await dir.getFileHandle(dataName, { create: false });
        const file = await handle.getFile();
        if (file.size === meta.sizeBytes && file.size > 0) {
          return true;
        }
      }
    } catch {
      // Fall through to Cache Storage fallback check
    }
  }

  const cs = resolveFallbackCacheStorage(options.env);
  if (cs) {
    try {
      const hasFallback = await cs.has(TRANSCRIBE_OPFS_FALLBACK_CACHE_NAME);
      if (!hasFallback) return false;
      const cache = await cs.open(TRANSCRIBE_OPFS_FALLBACK_CACHE_NAME);
      const url = toFallbackCacheUrl(options.baseUrl, options.remotePath);
      const hit = await cache.match(url, { ignoreVary: true });
      if (hit && hit.ok) {
        const storedSha = (hit.headers.get('x-whipleash-sha256') || '').toLowerCase();
        if (!storedSha || storedSha === expectedSha) {
          return true;
        }
      }
    } catch {
      // Ignore fallback cache read errors
    }
  }

  return false;
}

/**
 * Streams a single weight file or `<= 100 MB` shard directly from network into OPFS
 * `whipleash-transcribe-opfs-v4` while computing incremental SHA-256 in `O(1)` JS heap.
 * Transparently falls back to Cache Storage `whipleash-transcribe-opfs-fallback-v4` if OPFS
 * access or file handle writers are restricted/unavailable.
 */
export async function streamVerifiedWeightToOpfsOrFallback(options: {
  remotePath: string;
  expectedSha256: string;
  expectedSizeBytes?: number;
  enforceShardCeiling?: boolean;
  baseUrl: string;
  signal?: AbortSignal;
  onChunk?: (deltaBytes: number) => void;
  fetchImpl?: typeof fetch;
  env?: TranscriptionStorageEnv;
}): Promise<{ backend: 'opfs' | 'cache-fallback'; byteLength: number; sha256: string }> {
  const {
    remotePath,
    expectedSha256,
    expectedSizeBytes,
    enforceShardCeiling = false,
    baseUrl,
    signal,
    onChunk,
    env,
  } = options;
  const expectedLower = expectedSha256.toLowerCase();

  if (
    enforceShardCeiling &&
    typeof expectedSizeBytes === 'number' &&
    expectedSizeBytes > MAX_OPFS_SHARD_BYTES
  ) {
    throw new OpfsShardSizeError(
      `Shard ${remotePath} (${expectedSizeBytes} bytes) exceeds 100 MB ceiling.`,
    );
  }

  if (signal?.aborted) {
    throw createAbortError();
  }

  const fetcher = options.fetchImpl ?? fetch;
  const remoteUrl = toFallbackCacheUrl(baseUrl, remotePath);
  const res = await fetcher(remoteUrl, {
    mode: 'cors',
    credentials: 'omit',
    signal,
    cache: 'default',
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} while fetching ${remoteUrl}`);
  }

  const dataName = toOpfsStorageFilename(remotePath);
  const dir = await openOpfsBucket(env, true);

  // Attempt streaming directly into OPFS first (0 full-payload duplication in JS RAM)
  if (dir) {
    let opfsHandle: OpfsFileHandleLike | null = null;
    try {
      opfsHandle = await dir.getFileHandle(dataName, { create: true });
    } catch {
      opfsHandle = null;
    }

    if (
      opfsHandle &&
      (typeof opfsHandle.createWritable === 'function' ||
        typeof opfsHandle.createSyncAccessHandle === 'function')
    ) {
      let writable:
        | Awaited<ReturnType<NonNullable<OpfsFileHandleLike['createWritable']>>>
        | null = null;
      let syncHandle:
        | Awaited<ReturnType<NonNullable<OpfsFileHandleLike['createSyncAccessHandle']>>>
        | null = null;
      let opfsWriterReady = false;

      try {
        if (typeof opfsHandle.createWritable === 'function') {
          writable = await opfsHandle.createWritable();
          opfsWriterReady = true;
        } else if (typeof opfsHandle.createSyncAccessHandle === 'function') {
          syncHandle = await opfsHandle.createSyncAccessHandle();
          syncHandle.truncate?.(0);
          opfsWriterReady = true;
        }
      } catch {
        // OPFS handle locked or denied (e.g. Safari private mode) -> fall back to Cache Storage
        opfsWriterReady = false;
      }

      if (opfsWriterReady) {
        const hasher = new StreamingSha256();
        let writtenBytes = 0;

        const writeChunk = async (chunk: Uint8Array) => {
          if (enforceShardCeiling && writtenBytes + chunk.byteLength > MAX_OPFS_SHARD_BYTES) {
            throw new OpfsShardSizeError(
              `Shard ${remotePath} exceeded 100 MB ceiling during stream.`,
            );
          }
          hasher.update(chunk);
          if (writable) {
            await writable.write(chunk);
          } else if (syncHandle) {
            syncHandle.write(chunk, { at: writtenBytes });
          }
          writtenBytes += chunk.byteLength;
          onChunk?.(chunk.byteLength);
        };

        try {
          if (res.body && typeof res.body.getReader === 'function') {
            const reader = res.body.getReader();
            while (true) {
              if (signal?.aborted) {
                await reader.cancel().catch(() => {});
                throw createAbortError();
              }
              const { done, value } = await reader.read();
              if (done) break;
              if (value && value.byteLength > 0) {
                await writeChunk(value);
              }
            }
          } else {
            const buf = new Uint8Array(await res.arrayBuffer());
            if (buf.byteLength > 0) {
              await writeChunk(buf);
            }
          }

          if (writable) {
            await writable.close();
            writable = null;
          } else if (syncHandle) {
            syncHandle.flush();
            syncHandle.close();
            syncHandle = null;
          }

          const actualSha = hasher.digestHex();
          if (actualSha !== expectedLower) {
            await dir.removeEntry(dataName).catch(() => {});
            await dir.removeEntry(toMetaFilename(dataName)).catch(() => {});
            throw new OpfsIntegrityError(
              `SHA-256 verification failed for ${remotePath}: expected ${expectedLower}, got ${actualSha}.`,
            );
          }

          await writeOpfsSmallJson(dir, toMetaFilename(dataName), {
            sha256: actualSha,
            sizeBytes: writtenBytes,
          } satisfies StoredShardMeta);

          return { backend: 'opfs', byteLength: writtenBytes, sha256: actualSha };
        } catch (err) {
          if (writable) {
            await writable.abort?.().catch(() => {});
            writable = null;
          }
          if (syncHandle) {
            try {
              syncHandle.close();
            } catch {
              // Ignore
            }
            syncHandle = null;
          }
          await dir.removeEntry(dataName).catch(() => {});
          await dir.removeEntry(toMetaFilename(dataName)).catch(() => {});
          throw err;
        }
      }
    }
  }

  // Transparent Cache Storage fallback when OPFS is unavailable/restricted
  const hasher = new StreamingSha256();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  if (res.body && typeof res.body.getReader === 'function') {
    const reader = res.body.getReader();
    while (true) {
      if (signal?.aborted) {
        await reader.cancel().catch(() => {});
        throw createAbortError();
      }
      const { done, value } = await reader.read();
      if (done) break;
      if (value && value.byteLength > 0) {
        if (enforceShardCeiling && totalBytes + value.byteLength > MAX_OPFS_SHARD_BYTES) {
          await reader.cancel().catch(() => {});
          throw new OpfsShardSizeError(
            `Shard ${remotePath} exceeded 100 MB ceiling during fallback stream.`,
          );
        }
        hasher.update(value);
        chunks.push(value);
        totalBytes += value.byteLength;
        onChunk?.(value.byteLength);
      }
    }
  } else {
    const buf = new Uint8Array(await res.arrayBuffer());
    if (enforceShardCeiling && buf.byteLength > MAX_OPFS_SHARD_BYTES) {
      throw new OpfsShardSizeError(`Shard ${remotePath} exceeded 100 MB ceiling.`);
    }
    hasher.update(buf);
    chunks.push(buf);
    totalBytes = buf.byteLength;
    onChunk?.(buf.byteLength);
  }

  const actualSha = hasher.digestHex();
  if (actualSha !== expectedLower) {
    throw new OpfsIntegrityError(
      `SHA-256 verification failed for ${remotePath}: expected ${expectedLower}, got ${actualSha}.`,
    );
  }

  const cs = resolveFallbackCacheStorage(env);
  if (cs) {
    const cache = await cs.open(TRANSCRIBE_OPFS_FALLBACK_CACHE_NAME);
    const merged = new Uint8Array(totalBytes);
    let offset = 0;
    for (const chunk of chunks) {
      merged.set(chunk, offset);
      offset += chunk.byteLength;
    }
    await cache.put(
      remoteUrl,
      new Response(merged.buffer, {
        status: 200,
        headers: {
          'Content-Type': 'application/octet-stream',
          'Content-Length': String(totalBytes),
          'X-Whipleash-Sha256': actualSha,
        },
      }),
    );
  }

  return { backend: 'cache-fallback', byteLength: totalBytes, sha256: actualSha };
}

/**
 * Reads a stored OPFS or Cache Storage fallback entry as a lazy disk-backed `Blob`
 * (avoiding unnecessary ArrayBuffer copies in JS RAM).
 */
export async function readStoredOpfsBlob(options: {
  remotePath: string;
  baseUrl: string;
  env?: TranscriptionStorageEnv;
}): Promise<Blob | null> {
  const dataName = toOpfsStorageFilename(options.remotePath);

  const dir = await openOpfsBucket(options.env, false);
  if (dir) {
    try {
      const handle = await dir.getFileHandle(dataName, { create: false });
      const file = await handle.getFile();
      if (file.size > 0) return file;
    } catch {
      // Fall through to Cache Storage fallback
    }
  }

  const cs = resolveFallbackCacheStorage(options.env);
  if (cs) {
    try {
      const hasFallback = await cs.has(TRANSCRIBE_OPFS_FALLBACK_CACHE_NAME);
      if (!hasFallback) return null;
      const cache = await cs.open(TRANSCRIBE_OPFS_FALLBACK_CACHE_NAME);
      const hit = await cache.match(toFallbackCacheUrl(options.baseUrl, options.remotePath), {
        ignoreVary: true,
      });
      if (hit && hit.ok) {
        const blob = await hit.blob();
        if (blob.size > 0) return blob;
      }
    } catch {
      // Ignore
    }
  }

  return null;
}

/**
 * Ensures all external-data shards (`<= 100 MB` each) for a sharded manifest entry
 * are verified via SHA-256 and stored in OPFS (or Cache Storage fallback).
 */
export async function ensureExternalDataShardsCached(options: {
  externalData: OpfsExternalDataSpec;
  baseUrl: string;
  signal?: AbortSignal;
  onChunk?: (deltaBytes: number) => void;
  fetchImpl?: typeof fetch;
  env?: TranscriptionStorageEnv;
}): Promise<{ downloadedShards: number; backendUsed: 'opfs' | 'cache-fallback' | 'cached' }> {
  const { externalData, baseUrl, signal, onChunk, fetchImpl, env } = options;
  let downloadedShards = 0;
  let backendUsed: 'opfs' | 'cache-fallback' | 'cached' = 'cached';

  for (const shard of externalData.shards) {
    if (shard.sizeBytes > MAX_OPFS_SHARD_BYTES) {
      throw new OpfsShardSizeError(
        `Shard ${shard.path} (${shard.sizeBytes} bytes) exceeds 100 MB ceiling.`,
      );
    }
    const alreadyCached = await isOpfsWeightEntryCached({
      remotePath: shard.path,
      expectedSha256: shard.sha256,
      baseUrl,
      env,
    });
    if (alreadyCached) continue;

    const result = await streamVerifiedWeightToOpfsOrFallback({
      remotePath: shard.path,
      expectedSha256: shard.sha256,
      expectedSizeBytes: shard.sizeBytes,
      enforceShardCeiling: true,
      baseUrl,
      signal,
      onChunk,
      fetchImpl,
      env,
    });
    downloadedShards += 1;
    backendUsed = result.backend;
  }

  return { downloadedShards, backendUsed };
}

/**
 * Resolves `onnxruntime-web` `InferenceSession.create(..., { externalData })` bindings
 * directly from OPFS `File` handles (or Cache Storage fallback `Blob`s) without duplicating
 * multi-hundred-MB weight shards in JS RAM.
 */
export async function loadOpfsExternalDataForSession(options: {
  externalData: OpfsExternalDataSpec;
  baseUrl: string;
  env?: TranscriptionStorageEnv;
}): Promise<OrtExternalDataBinding[]> {
  const { externalData, baseUrl, env } = options;
  if (!externalData.shards || externalData.shards.length === 0) {
    return [];
  }

  const shardBlobs: Array<{ name: string; blob: Blob }> = [];
  for (const shard of externalData.shards) {
    const blob = await readStoredOpfsBlob({
      remotePath: shard.path,
      baseUrl,
      env,
    });
    if (!blob) {
      throw new Error(`Missing cached external-data shard: ${shard.path}`);
    }
    shardBlobs.push({ name: shard.name, blob });
  }

  const mode = externalData.shardMode ?? 'concat';
  if (mode === 'per-shard') {
    return shardBlobs.map((item) => ({ path: item.name, data: item.blob }));
  }

  const combined =
    shardBlobs.length === 1
      ? shardBlobs[0].blob
      : new Blob(
          shardBlobs.map((s) => s.blob),
          { type: 'application/octet-stream' },
        );

  return [{ path: externalData.fileName, data: combined }];
}
