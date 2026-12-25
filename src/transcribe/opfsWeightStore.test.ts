import { describe, expect, it } from 'vitest';
import {
  TRANSCRIBE_CACHE_NAME,
  TRANSCRIBE_OPFS_DIR_NAME,
  TRANSCRIBE_OPFS_FALLBACK_CACHE_NAME,
  clearDownloadedModelsCache,
  computeBufferSha256Hex,
  ensureTranscribeAssetsCached,
  getCachedModelsStorageStats,
  getTranscribeManifestUrl,
  getTranscribeManifestV3Url,
  loadCachedExternalDataBindings,
  resolveTranscriptionRoute,
  type ModelAssetId,
  type TranscribeModelManifest,
} from './modelCache';
import {
  MAX_OPFS_SHARD_BYTES,
  OpfsIntegrityError,
  OpfsShardSizeError,
  StreamingSha256,
  ensureExternalDataShardsCached,
  loadOpfsExternalDataForSession,
  streamVerifiedWeightToOpfsOrFallback,
  type OpfsExternalDataSpec,
} from './opfsWeightStore';
import { RECENT_DRAFTS_CACHE_NAME } from './recentDraftsCache';
import {
  clearTranscriptionToolsStorage,
  getTranscriptionToolsStorageStats,
  type OpfsDirectoryHandleLike,
  type OpfsFileHandleLike,
} from './transcriptionStorage';

function createFakeCacheStorage() {
  const buckets = new Map<string, Map<string, Response>>();

  const makeCache = (name: string): Cache => {
    if (!buckets.has(name)) buckets.set(name, new Map());
    const store = buckets.get(name)!;
    return {
      match: async (req: RequestInfo | URL) => {
        const key = typeof req === 'string' ? req : req instanceof URL ? req.href : req.url;
        const hit = store.get(key);
        return hit ? hit.clone() : undefined;
      },
      put: async (req: RequestInfo | URL, res: Response) => {
        const key = typeof req === 'string' ? req : req instanceof URL ? req.href : req.url;
        store.set(key, res.clone());
      },
      delete: async (req: RequestInfo | URL) => {
        const key = typeof req === 'string' ? req : req instanceof URL ? req.href : req.url;
        return store.delete(key);
      },
      add: async () => undefined,
      addAll: async () => undefined,
      keys: async () =>
        Array.from(store.keys()).map(
          (u) => new Request(u.startsWith('http') ? u : `https://whipleash.app${u}`),
        ),
      matchAll: async () => [],
    };
  };

  const storage: CacheStorage = {
    open: async (name: string) => makeCache(name),
    has: async (name: string) => buckets.has(name),
    delete: async (name: string) => buckets.delete(name),
    keys: async () => Array.from(buckets.keys()),
    match: async () => undefined,
  };

  return { storage, buckets };
}

function createFakeOpfsRoot(mode: 'writable' | 'sync' = 'writable') {
  const dirs = new Map<string, Map<string, Uint8Array>>();

  const makeFileHandle = (store: Map<string, Uint8Array>, name: string): OpfsFileHandleLike => {
    const base: OpfsFileHandleLike = {
      kind: 'file',
      name,
      async getFile() {
        const bytes = store.get(name) ?? new Uint8Array(0);
        return new Blob([bytes.slice().buffer as ArrayBuffer]);
      },
    };
    if (mode === 'writable') {
      base.createWritable = async () => {
        const parts: Uint8Array[] = [];
        return {
          async write(data) {
            if (ArrayBuffer.isView(data)) {
              parts.push(new Uint8Array(data.buffer, data.byteOffset, data.byteLength).slice());
            } else if (data instanceof ArrayBuffer) {
              parts.push(new Uint8Array(data.slice(0)));
            } else if (typeof data === 'string') {
              parts.push(new TextEncoder().encode(data));
            } else {
              parts.push(new Uint8Array(await data.arrayBuffer()));
            }
          },
          async close() {
            const total = parts.reduce((sum, p) => sum + p.byteLength, 0);
            const merged = new Uint8Array(total);
            let off = 0;
            for (const p of parts) {
              merged.set(p, off);
              off += p.byteLength;
            }
            store.set(name, merged);
          },
          async abort() {
            parts.length = 0;
          },
        };
      };
    } else {
      base.createSyncAccessHandle = async () => {
        let buf = new Uint8Array(0);
        return {
          truncate(sz) {
            buf = new Uint8Array(sz);
          },
          write(data, opts) {
            const view =
              data instanceof ArrayBuffer
                ? new Uint8Array(data)
                : new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
            const at = opts?.at ?? buf.byteLength;
            const needed = at + view.byteLength;
            if (needed > buf.byteLength) {
              const next = new Uint8Array(needed);
              next.set(buf, 0);
              buf = next;
            }
            buf.set(view, at);
            return view.byteLength;
          },
          flush() {
            store.set(name, buf.slice());
          },
          close() {},
        };
      };
    }
    return base;
  };

  const makeDirHandle = (dirName: string): OpfsDirectoryHandleLike => ({
    kind: 'directory',
    name: dirName,
    async getDirectoryHandle(name, opts) {
      if (!dirs.has(name)) {
        if (!opts?.create) throw new Error(`NotFoundError: ${name}`);
        dirs.set(name, new Map());
      }
      return makeDirHandle(name);
    },
    async getFileHandle(name, opts) {
      const store = dirs.get(dirName);
      if (!store) throw new Error(`Dir missing: ${dirName}`);
      if (!store.has(name)) {
        if (!opts?.create) throw new Error(`NotFoundError: ${name}`);
        store.set(name, new Uint8Array(0));
      }
      return makeFileHandle(store, name);
    },
    async removeEntry(name) {
      if (dirName === 'root') {
        dirs.delete(name);
      } else {
        dirs.get(dirName)?.delete(name);
      }
    },
    async *entries() {
      const store = dirs.get(dirName);
      if (!store) return;
      for (const name of store.keys()) {
        yield [name, makeFileHandle(store, name)];
      }
    },
  });

  return {
    root: makeDirHandle('root'),
    dirs,
  };
}

function createChunkedStreamResponse(bytes: Uint8Array, chunkSize: number): Response {
  let offset = 0;
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (offset >= bytes.byteLength) {
        controller.close();
        return;
      }
      const next = bytes.subarray(offset, Math.min(bytes.byteLength, offset + chunkSize));
      offset += next.byteLength;
      controller.enqueue(next);
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { 'Content-Type': 'application/octet-stream' },
  });
}

describe('Engine V4 Sharded OPFS Loader, manifest-v4 fallback & Unified Storage Cleanup', () => {
  const baseUrl = 'https://models.whipleash.app';

  it('computes StreamingSha256 bit-for-bit identical to Web Crypto across multi-chunk boundaries', async () => {
    for (const len of [0, 1, 55, 56, 63, 64, 65, 128, 4099]) {
      const payload = new Uint8Array(len);
      for (let i = 0; i < len; i += 1) payload[i] = (i * 37 + 11) & 0xff;
      const expected = await computeBufferSha256Hex(payload);

      const hasher = new StreamingSha256();
      for (let off = 0; off < payload.length; off += 17) {
        hasher.update(payload.subarray(off, Math.min(payload.length, off + 17)));
      }
      expect(hasher.digestHex()).toBe(expected);
    }
  });

  it('streams multi-shard <= 100 MB weights into OPFS, rejects SHA-256 tampering & > 100 MB shards, and binds lazy Blobs', async () => {
    const { root, dirs } = createFakeOpfsRoot('writable');
    const { storage: cacheStorage } = createFakeCacheStorage();
    const env = { cacheStorage, getOpfsRoot: async () => root };

    const part0 = new Uint8Array(1024).fill(0x11);
    const part1 = new Uint8Array(768).fill(0x22);
    const sha0 = await computeBufferSha256Hex(part0);
    const sha1 = await computeBufferSha256Hex(part1);

    const externalData: OpfsExternalDataSpec = {
      fileName: 'heavy.onnx_data',
      totalSizeBytes: part0.byteLength + part1.byteLength,
      shardMode: 'concat',
      shards: [
        {
          name: 'heavy.onnx_data.part00',
          path: 'models/v4/heavy.onnx_data.part00',
          sizeBytes: part0.byteLength,
          sha256: sha0,
        },
        {
          name: 'heavy.onnx_data.part01',
          path: 'models/v4/heavy.onnx_data.part01',
          sizeBytes: part1.byteLength,
          sha256: sha1,
        },
      ],
    };

    const mockFetch: typeof fetch = async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url.endsWith('part00')) return createChunkedStreamResponse(part0, 200);
      if (url.endsWith('part01')) return createChunkedStreamResponse(part1, 250);
      return new Response('not found', { status: 404 });
    };

    const res = await ensureExternalDataShardsCached({
      externalData,
      baseUrl,
      fetchImpl: mockFetch,
      env,
    });
    expect(res.downloadedShards).toBe(2);
    expect(res.backendUsed).toBe('opfs');

    // Second call is 100% cached (0 downloads)
    const res2 = await ensureExternalDataShardsCached({
      externalData,
      baseUrl,
      fetchImpl: async () => {
        throw new Error('should not fetch cached shards');
      },
      env,
    });
    expect(res2.downloadedShards).toBe(0);

    // Lazy Blob binding concatenates shards accurately for ORT externalData
    const bindings = await loadOpfsExternalDataForSession({ externalData, baseUrl, env });
    expect(bindings).toHaveLength(1);
    expect(bindings[0].path).toBe('heavy.onnx_data');
    expect(bindings[0].data.size).toBe(part0.byteLength + part1.byteLength);
    const combinedBytes = new Uint8Array(await bindings[0].data.arrayBuffer());
    expect(combinedBytes[0]).toBe(0x11);
    expect(combinedBytes[part0.byteLength]).toBe(0x22);

    // Tampered shard fails SHA-256 and deletes staging file cleanly
    await expect(
      streamVerifiedWeightToOpfsOrFallback({
        remotePath: 'models/v4/corrupt.part00',
        expectedSha256: sha0,
        expectedSizeBytes: part0.byteLength,
        enforceShardCeiling: true,
        baseUrl,
        env,
        fetchImpl: async () => createChunkedStreamResponse(new Uint8Array(64).fill(0x99), 32),
      }),
    ).rejects.toBeInstanceOf(OpfsIntegrityError);
    expect(dirs.get(TRANSCRIBE_OPFS_DIR_NAME)?.has('models__v4__corrupt.part00')).toBe(false);

    // Over-100 MB shard is rejected upfront
    await expect(
      streamVerifiedWeightToOpfsOrFallback({
        remotePath: 'models/v4/oversized.part00',
        expectedSha256: sha0,
        expectedSizeBytes: MAX_OPFS_SHARD_BYTES + 1,
        enforceShardCeiling: true,
        baseUrl,
        env,
      }),
    ).rejects.toBeInstanceOf(OpfsShardSizeError);
  });

  it('supports worker createSyncAccessHandle OPFS writer AND falls back cleanly to Cache Storage when OPFS is unavailable', async () => {
    const syncOpfs = createFakeOpfsRoot('sync');
    const data = new Uint8Array(512).fill(0x5a);
    const sha = await computeBufferSha256Hex(data);

    const syncRes = await streamVerifiedWeightToOpfsOrFallback({
      remotePath: 'models/v4/worker_shard.part00',
      expectedSha256: sha,
      expectedSizeBytes: data.byteLength,
      enforceShardCeiling: true,
      baseUrl,
      env: { cacheStorage: null, getOpfsRoot: async () => syncOpfs.root },
      fetchImpl: async () => createChunkedStreamResponse(data, 128),
    });
    expect(syncRes.backend).toBe('opfs');

    // When OPFS is unavailable (getOpfsRoot returns null), falls back transparently to Cache Storage
    const { storage: cacheStorage, buckets } = createFakeCacheStorage();
    const fbRes = await streamVerifiedWeightToOpfsOrFallback({
      remotePath: 'models/v4/fallback_shard.part00',
      expectedSha256: sha,
      expectedSizeBytes: data.byteLength,
      enforceShardCeiling: true,
      baseUrl,
      env: { cacheStorage, getOpfsRoot: async () => null },
      fetchImpl: async () => createChunkedStreamResponse(data, 128),
    });
    expect(fbRes.backend).toBe('cache-fallback');
    expect(buckets.has(TRANSCRIBE_OPFS_FALLBACK_CACHE_NAME)).toBe(true);

    const bindings = await loadOpfsExternalDataForSession({
      externalData: {
        fileName: 'fallback.onnx_data',
        totalSizeBytes: data.byteLength,
        shards: [
          {
            name: 'fallback_shard.part00',
            path: 'models/v4/fallback_shard.part00',
            sizeBytes: data.byteLength,
            sha256: sha,
          },
        ],
      },
      baseUrl,
      env: { cacheStorage, getOpfsRoot: async () => null },
    });
    expect(bindings).toHaveLength(1);
    expect(bindings[0].data.size).toBe(data.byteLength);
  });

  it('accounts combined Cache Storage + OPFS bytes and clears both without touching whipleash-transcribe-drafts-v1', async () => {
    const { storage: cacheStorage, buckets } = createFakeCacheStorage();
    const { root: opfsRoot } = createFakeOpfsRoot('writable');
    const env = { cacheStorage, getOpfsRoot: async () => opfsRoot };

    // Seed whipleash-transcribe-v2 (Cache Storage), whipleash-transcribe-opfs-v4 (OPFS), and recent drafts
    const v2Cache = await cacheStorage.open(TRANSCRIBE_CACHE_NAME);
    await v2Cache.put(
      `${baseUrl}/models/v2/guitab_e25.onnx`,
      new Response(new Uint8Array(2000), { status: 200, headers: { 'Content-Length': '2000' } }),
    );
    const draftsCache = await cacheStorage.open(RECENT_DRAFTS_CACHE_NAME);
    await draftsCache.put(
      'https://whipleash.app/_whipleash-recent-drafts/draft-1.json',
      new Response('{"id":"draft-1"}', { status: 200, headers: { 'Content-Length': '16' } }),
    );

    const shardBytes = new Uint8Array(3000).fill(7);
    const shardSha = await computeBufferSha256Hex(shardBytes);
    await streamVerifiedWeightToOpfsOrFallback({
      remotePath: 'models/v4/sharded.part00',
      expectedSha256: shardSha,
      expectedSizeBytes: shardBytes.byteLength,
      enforceShardCeiling: true,
      baseUrl,
      env,
      fetchImpl: async () => createChunkedStreamResponse(shardBytes, 1000),
    });

    const stats = await getTranscriptionToolsStorageStats(env);
    expect(stats.cacheBytes).toBe(2000);
    expect(stats.opfsBytes).toBe(3000);
    expect(stats.totalBytes).toBe(5000);

    const unifiedViaModelCache = await getCachedModelsStorageStats(cacheStorage, env);
    expect(unifiedViaModelCache.totalBytes).toBe(5000);

    // Unified clear wipes BOTH Cache Storage weights & OPFS while leaving whipleash-transcribe-drafts-v1 untouched
    const cleared = await clearTranscriptionToolsStorage(env);
    expect(cleared).toBe(true);
    expect((await getTranscriptionToolsStorageStats(env)).totalBytes).toBe(0);
    expect(buckets.has(TRANSCRIBE_CACHE_NAME)).toBe(false);
    expect(buckets.has(RECENT_DRAFTS_CACHE_NAME)).toBe(true);
    expect(await clearDownloadedModelsCache(cacheStorage, env)).toBe(false);
  });

  it('falls back cleanly from manifest-v4.json to manifest-v3.json when v4 is 404/unreachable, and loads sharded externalData via manifest-v4', async () => {
    const { storage: cacheStorage } = createFakeCacheStorage();
    const { root: opfsRoot } = createFakeOpfsRoot('writable');
    const storageEnv = { cacheStorage, getOpfsRoot: async () => opfsRoot };

    const route = resolveTranscriptionRoute({
      instrument: 'drums',
      tuningId: 'guitar-standard',
      guitarTone: 'clean',
      modelTier: 'mobile',
    });

    const ids: ModelAssetId[] = ['ort_wasm_bin', 'logmel', 'beat_this_small0', 'adtof_drums'];
    const payloads = new Map<string, Uint8Array>();
    const files: TranscribeModelManifest['files'] = {};
    for (let i = 0; i < ids.length; i += 1) {
      const id = ids[i];
      const bytes = new Uint8Array([i + 1, 9, 8, 7, 6]);
      const p = `models/v3/${id}.bin`;
      files[id] = {
        path: p,
        sizeBytes: bytes.byteLength,
        sha256: await computeBufferSha256Hex(bytes),
        license: 'MIT',
      };
      payloads.set(`${baseUrl}/${p}`, bytes);
    }

    const v3Manifest: TranscribeModelManifest = { version: 3, ortVersion: '1.31.1', files };
    const requestedUrls: string[] = [];

    const v3FallbackRes = await ensureTranscribeAssetsCached({
      route,
      tier: 'wasm',
      baseUrl,
      cacheStorage,
      storageEnv,
      estimateStorage: async () => ({ quota: 2_000_000_000, usage: 0 }),
      fetchImpl: async (input) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        requestedUrls.push(url);
        if (url === getTranscribeManifestUrl(baseUrl)) {
          return new Response('not found', { status: 404 });
        }
        if (url === getTranscribeManifestV3Url(baseUrl)) {
          return new Response(JSON.stringify(v3Manifest), { status: 200 });
        }
        const remote = payloads.get(url);
        if (remote) return new Response(remote.buffer as ArrayBuffer, { status: 200 });
        return new Response('export default {};', { status: 200 });
      },
    });
    expect(v3FallbackRes.manifest.version).toBe(3);
    expect(requestedUrls).toContain(getTranscribeManifestUrl(baseUrl));
    expect(requestedUrls).toContain(getTranscribeManifestV3Url(baseUrl));

    // Also verify manifest-v4 with sharded externalData binds cleanly via loadCachedExternalDataBindings
    const shardBytes = new Uint8Array([42, 43, 44, 45]);
    const shardSha = await computeBufferSha256Hex(shardBytes);
    const v4Manifest: TranscribeModelManifest = {
      version: 4,
      ortVersion: '1.31.1',
      files: {
        ...files,
        adtof_drums: {
          ...files.adtof_drums!,
          externalData: {
            fileName: 'adtof_drums.onnx_data',
            totalSizeBytes: shardBytes.byteLength,
            shards: [
              {
                name: 'adtof_drums.onnx_data.part00',
                path: 'models/v4/adtof_drums.onnx_data.part00',
                sizeBytes: shardBytes.byteLength,
                sha256: shardSha,
              },
            ],
          },
        },
      },
    };
    const { storage: v4Cache } = createFakeCacheStorage();
    const v4Env = { cacheStorage: v4Cache, getOpfsRoot: async () => opfsRoot };
    await ensureTranscribeAssetsCached({
      route,
      tier: 'wasm',
      baseUrl,
      cacheStorage: v4Cache,
      storageEnv: v4Env,
      estimateStorage: async () => ({ quota: 2_000_000_000, usage: 0 }),
      fetchImpl: async (input) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        if (url === getTranscribeManifestUrl(baseUrl)) {
          return new Response(JSON.stringify(v4Manifest), { status: 200 });
        }
        if (url.endsWith('adtof_drums.onnx_data.part00')) {
          return createChunkedStreamResponse(shardBytes, 2);
        }
        const remote = payloads.get(url);
        if (remote) return new Response(remote.buffer as ArrayBuffer, { status: 200 });
        return new Response('export default {};', { status: 200 });
      },
    });
    const bindings = await loadCachedExternalDataBindings(v4Manifest, 'adtof_drums', {
      baseUrl,
      storageEnv: v4Env,
    });
    expect(bindings).toHaveLength(1);
    expect(bindings![0].path).toBe('adtof_drums.onnx_data');
    expect(bindings![0].data.size).toBe(4);
  });
});
