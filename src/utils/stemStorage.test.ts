// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { WhipleashDB } from '../db';
import { cleanupUnusedLocalMedia } from '../db/media';
import { emptyBin, enforceBinCap, purgeSongForever } from '../db/mutations/bin';
import type { AudioBlock, Song } from '../db/schema';
import {
  TRANSCRIBE_CACHE_NAME,
  TRANSCRIBE_OPFS_DIR_NAME,
  clearTranscriptionToolsStorage,
  type OpfsDirectoryHandleLike,
  type OpfsFileHandleLike,
} from '../transcribe/transcriptionStorage';
import { PRACTICE_STEM_IDS, type PracticeStemId } from './stemMixPrefs';
import {
  SONG_STEMS_FALLBACK_CACHE_NAME,
  SONG_STEMS_OPFS_DIR_NAME,
  clearAllCachedStems,
  deleteCachedStems,
  getPracticeStemsStorageStats,
  hasCachedStems,
  pruneCachedStems,
  readCachedStems,
  writeCachedStems,
  type StemStorageEnv,
} from './stemStorage';

// ---------------------------------------------------------------------------
// In-Memory OPFS & CacheStorage Mocks
// ---------------------------------------------------------------------------

class MemoryOpfsFile implements OpfsFileHandleLike {
  readonly kind = 'file' as const;
  readonly name: string;
  bytes: Uint8Array = new Uint8Array(0);

  constructor(name: string) {
    this.name = name;
  }

  async getFile(): Promise<Blob> {
    const copy = new Uint8Array(this.bytes.byteLength);
    copy.set(this.bytes);
    return new Blob([copy.buffer]);
  }

  async createWritable() {
    const chunks: Uint8Array[] = [];
    return {
      write: async (data: Uint8Array | ArrayBuffer | Blob | string) => {
        if (ArrayBuffer.isView(data)) {
          chunks.push(new Uint8Array(data.buffer, data.byteOffset, data.byteLength).slice());
        } else if (data instanceof ArrayBuffer) {
          chunks.push(new Uint8Array(data.slice(0)));
        } else if (typeof data === 'string') {
          chunks.push(new TextEncoder().encode(data));
        } else {
          chunks.push(new Uint8Array(await data.arrayBuffer()));
        }
      },
      close: async () => {
        const total = chunks.reduce((s, c) => s + c.byteLength, 0);
        const merged = new Uint8Array(total);
        let offset = 0;
        for (const c of chunks) {
          merged.set(c, offset);
          offset += c.byteLength;
        }
        this.bytes = merged;
      },
      abort: async () => {},
    };
  }
}

class MemoryOpfsDir implements OpfsDirectoryHandleLike {
  readonly kind = 'directory' as const;
  readonly name: string;
  private readonly children = new Map<string, MemoryOpfsDir | MemoryOpfsFile>();

  constructor(name = '') {
    this.name = name;
  }

  async getDirectoryHandle(name: string, options?: { create?: boolean }): Promise<MemoryOpfsDir> {
    const existing = this.children.get(name);
    if (existing instanceof MemoryOpfsDir) return existing;
    if (!options?.create) throw new DOMException('NotFoundError', 'NotFoundError');
    const dir = new MemoryOpfsDir(name);
    this.children.set(name, dir);
    return dir;
  }

  async getFileHandle(name: string, options?: { create?: boolean }): Promise<MemoryOpfsFile> {
    const existing = this.children.get(name);
    if (existing instanceof MemoryOpfsFile) return existing;
    if (!options?.create) throw new DOMException('NotFoundError', 'NotFoundError');
    const file = new MemoryOpfsFile(name);
    this.children.set(name, file);
    return file;
  }

  async removeEntry(name: string): Promise<void> {
    if (!this.children.has(name)) throw new DOMException('NotFoundError', 'NotFoundError');
    this.children.delete(name);
  }

  async *entries(): AsyncIterable<[string, OpfsFileHandleLike | OpfsDirectoryHandleLike]> {
    for (const [k, v] of this.children.entries()) {
      yield [k, v];
    }
  }
}

class MemoryCache implements Cache {
  readonly map = new Map<string, Response>();

  async match(request: RequestInfo | URL): Promise<Response | undefined> {
    const key = typeof request === 'string' ? request : request instanceof URL ? request.href : request.url;
    const hit = this.map.get(key);
    return hit ? hit.clone() : undefined;
  }

  async put(request: RequestInfo | URL, response: Response): Promise<void> {
    const key = typeof request === 'string' ? request : request instanceof URL ? request.href : request.url;
    this.map.set(key, response.clone());
  }

  async delete(request: RequestInfo | URL): Promise<boolean> {
    const key = typeof request === 'string' ? request : request instanceof URL ? request.href : request.url;
    return this.map.delete(key);
  }

  async keys(): Promise<readonly Request[]> {
    return Array.from(this.map.keys()).map((url) => ({ url }) as Request);
  }

  async add(): Promise<void> {}
  async addAll(): Promise<void> {}
  async matchAll(): Promise<readonly Response[]> {
    return [];
  }
}

class MemoryCacheStorage implements CacheStorage {
  readonly buckets = new Map<string, MemoryCache>();

  async has(cacheName: string): Promise<boolean> {
    return this.buckets.has(cacheName);
  }

  async open(cacheName: string): Promise<Cache> {
    let bucket = this.buckets.get(cacheName);
    if (!bucket) {
      bucket = new MemoryCache();
      this.buckets.set(cacheName, bucket);
    }
    return bucket;
  }

  async delete(cacheName: string): Promise<boolean> {
    return this.buckets.delete(cacheName);
  }

  async keys(): Promise<string[]> {
    return Array.from(this.buckets.keys());
  }

  async match(): Promise<Response | undefined> {
    return undefined;
  }
}

function makeStemsPayload(bytesPerStem = 1024, fill = 7) {
  const stems = {} as Record<PracticeStemId, Uint8Array>;
  for (let i = 0; i < PRACTICE_STEM_IDS.length; i += 1) {
    const arr = new Uint8Array(bytesPerStem);
    arr.fill((fill + i) & 0xff);
    stems[PRACTICE_STEM_IDS[i]] = arr;
  }
  return {
    codec: 'opus-ogg' as const,
    mimeType: 'audio/ogg; codecs=opus',
    sampleRate: 48000,
    durationSec: 120,
    stems,
  };
}

function makeAudioSong(id: string, mediaId: string, deletedAt: number | null = null): Song {
  const block: AudioBlock = {
    id: `blk-${id}`,
    type: 'audio',
    title: `Track ${id}`,
    mediaId,
    fileName: `${id}.mp3`,
    mimeType: 'audio/mpeg',
  };
  return {
    id,
    folderId: null,
    previousFolderId: null,
    title: `Song ${id}`,
    metadata: {},
    blocks: [block],
    tags: [],
    updatedAt: 1000,
    deletedAt,
    localDirty: 1,
  };
}

describe('whipleash-song-stems-v1 OPFS stem cache & fallback', () => {
  let root: MemoryOpfsDir;
  let cs: MemoryCacheStorage;
  let clock: number;
  let env: StemStorageEnv;

  beforeEach(() => {
    root = new MemoryOpfsDir('root');
    cs = new MemoryCacheStorage();
    clock = 1000;
    env = {
      getOpfsRoot: async () => root,
      cacheStorage: cs,
      nowMs: () => ++clock,
    };
  });

  it('writes, reads, accounts bytes, deletes, and clears stems cleanly in OPFS', async () => {
    expect(await hasCachedStems('m-1', env)).toBe(false);
    expect(await getPracticeStemsStorageStats(env)).toEqual({
      totalBytes: 0,
      songCount: 0,
      opfsBytes: 0,
      fallbackBytes: 0,
    });

    const written = await writeCachedStems('m-1', makeStemsPayload(2048), env);
    expect(written.backend).toBe('opfs');
    expect(written.meta.totalBytes).toBe(2048 * 6);
    expect(await hasCachedStems('m-1', env)).toBe(true);

    const stats = await getPracticeStemsStorageStats(env);
    expect(stats).toEqual({
      totalBytes: 2048 * 6,
      songCount: 1,
      opfsBytes: 2048 * 6,
      fallbackBytes: 0,
    });

    const loaded = await readCachedStems('m-1', env);
    expect(loaded).not.toBeNull();
    expect(loaded?.meta.codec).toBe('opus-ogg');
    for (const id of PRACTICE_STEM_IDS) {
      expect(loaded?.blobs[id].size).toBe(2048);
    }

    expect(await deleteCachedStems('m-1', env)).toBe(true);
    expect(await hasCachedStems('m-1', env)).toBe(false);
    expect((await getPracticeStemsStorageStats(env)).totalBytes).toBe(0);
  });

  it('enforces LRU eviction at 10 songs and respects LRU read refresh', async () => {
    for (let i = 1; i <= 10; i += 1) {
      await writeCachedStems(`song-${i}`, makeStemsPayload(512, i), env);
    }
    expect((await getPracticeStemsStorageStats(env)).songCount).toBe(10);

    // Touch song-1 so song-2 becomes the oldest LRU candidate
    expect(await readCachedStems('song-1', env)).not.toBeNull();

    // Writing an 11th song must evict song-2, preserving song-1 and song-11
    const res = await writeCachedStems('song-11', makeStemsPayload(512, 11), env);
    expect(res.evictedMediaIds).toEqual(['song-2']);
    expect(await hasCachedStems('song-1', env)).toBe(true);
    expect(await hasCachedStems('song-2', env)).toBe(false);
    expect(await hasCachedStems('song-11', env)).toBe(true);
    expect((await getPracticeStemsStorageStats(env)).songCount).toBe(10);
  });

  it('enforces LRU eviction at the 500 MB byte ceiling before 10 songs are reached', async () => {
    const tightEnv: StemStorageEnv = {
      ...env,
      maxSongs: 10,
      maxBytes: 15_000, // scaled ceiling for fast deterministic test (same eviction invariant as 500 MB)
    };

    // Each song = 6 * 1000 = 6000 bytes -> max 2 songs fit in 15,000 bytes
    await writeCachedStems('big-1', makeStemsPayload(1000), tightEnv);
    await writeCachedStems('big-2', makeStemsPayload(1000), tightEnv);
    expect((await getPracticeStemsStorageStats(tightEnv)).totalBytes).toBe(12_000);

    const third = await writeCachedStems('big-3', makeStemsPayload(1000), tightEnv);
    expect(third.evictedMediaIds).toEqual(['big-1']);
    expect(await hasCachedStems('big-1', tightEnv)).toBe(false);
    expect(await hasCachedStems('big-2', tightEnv)).toBe(true);
    expect(await hasCachedStems('big-3', tightEnv)).toBe(true);
    expect((await getPracticeStemsStorageStats(tightEnv)).totalBytes).toBe(12_000);
  });

  it('falls back cleanly to whipleash-song-stems-fallback-v1 when OPFS is unavailable', async () => {
    const fallbackEnv: StemStorageEnv = {
      getOpfsRoot: async () => null,
      cacheStorage: cs,
      nowMs: () => ++clock,
    };

    const res = await writeCachedStems('fb-1', makeStemsPayload(1024), fallbackEnv);
    expect(res.backend).toBe('fallback');
    expect(await cs.has(SONG_STEMS_FALLBACK_CACHE_NAME)).toBe(true);
    expect(await hasCachedStems('fb-1', fallbackEnv)).toBe(true);

    const stats = await getPracticeStemsStorageStats(fallbackEnv);
    expect(stats).toEqual({
      totalBytes: 1024 * 6,
      songCount: 1,
      opfsBytes: 0,
      fallbackBytes: 1024 * 6,
    });

    const loaded = await readCachedStems('fb-1', fallbackEnv);
    expect(loaded).not.toBeNull();
    expect(loaded?.blobs.guitar.size).toBe(1024);
    expect(loaded?.blobs.guitar.type).toBe('audio/ogg; codecs=opus');
    const guitarBytes = new Uint8Array(await loaded!.blobs.guitar.arrayBuffer());
    const guitarIdx = PRACTICE_STEM_IDS.indexOf('guitar');
    expect(guitarBytes.byteLength).toBe(1024);
    expect(guitarBytes[0]).toBe((7 + guitarIdx) & 0xff);
    expect(guitarBytes[1023]).toBe((7 + guitarIdx) & 0xff);

    expect(await clearAllCachedStems(fallbackEnv)).toBe(true);
    expect(await hasCachedStems('fb-1', fallbackEnv)).toBe(false);
    expect(await cs.has(SONG_STEMS_FALLBACK_CACHE_NAME)).toBe(false);
  });

  it('keeps whipleash-song-stems-v1 strictly isolated from transcription weights and recent drafts in both directions', async () => {
    // Seed stems, transcription Cache Storage + OPFS weights, and recent drafts
    await writeCachedStems('stem-keep', makeStemsPayload(2048), env);

    const transcribeCache = await cs.open(TRANSCRIBE_CACHE_NAME);
    await transcribeCache.put(
      'https://models.whipleash.app/models/v4/bs_roformer_sw_6stem_fp16.onnx',
      new Response(new Uint8Array(4096), {
        status: 200,
        headers: { 'Content-Length': '4096' },
      }),
    );
    const opfsWeightsDir = await root.getDirectoryHandle(TRANSCRIBE_OPFS_DIR_NAME, { create: true });
    const wFile = await opfsWeightsDir.getFileHandle('weight.part0', { create: true });
    const wr = await wFile.createWritable();
    await wr.write(new Uint8Array(4096));
    await wr.close();

    const draftsCache = await cs.open('whipleash-transcribe-drafts-v1');
    await draftsCache.put(
      'https://whipleash.app/_whipleash-recent-drafts/d1.json',
      new Response('{}', { status: 200 }),
    );

    // 1. Clearing Transcription tools leaves whipleash-song-stems-v1 intact
    await clearTranscriptionToolsStorage({ cacheStorage: cs, getOpfsRoot: async () => root });
    expect(await hasCachedStems('stem-keep', env)).toBe(true);
    expect(await cs.has('whipleash-transcribe-drafts-v1')).toBe(true);
    expect(await cs.has(TRANSCRIBE_CACHE_NAME)).toBe(false);

    // Re-seed transcription cache, then clear Practice stems -> transcription weights & drafts untouched
    const transcribeCache2 = await cs.open(TRANSCRIBE_CACHE_NAME);
    await transcribeCache2.put(
      'https://models.whipleash.app/models/v4/htdemucs_6s_fp16.onnx',
      new Response(new Uint8Array(2048), {
        status: 200,
        headers: { 'Content-Length': '2048' },
      }),
    );

    await clearAllCachedStems(env);
    expect(await hasCachedStems('stem-keep', env)).toBe(false);
    expect(await cs.has(TRANSCRIBE_CACHE_NAME)).toBe(true);
    expect(await cs.has('whipleash-transcribe-drafts-v1')).toBe(true);
  });

  it('prunes multiple mediaIds cleanly via pruneCachedStems', async () => {
    await writeCachedStems('m-a', makeStemsPayload(512), env);
    await writeCachedStems('m-b', makeStemsPayload(512), env);
    await writeCachedStems('m-c', makeStemsPayload(512), env);

    const removed = await pruneCachedStems(['m-a', 'm-c', 'm-missing'], env);
    expect(removed).toBe(2);
    expect(await hasCachedStems('m-a', env)).toBe(false);
    expect(await hasCachedStems('m-b', env)).toBe(true);
    expect(await hasCachedStems('m-c', env)).toBe(false);
  });
});

describe('Automatic stem cache & prefs pruning on song/media purge', () => {
  let testDb: WhipleashDB;
  let origGetDirectory: (() => Promise<FileSystemDirectoryHandle>) | undefined;
  let memRoot: MemoryOpfsDir;

  beforeEach(async () => {
    localStorage.clear();
    memRoot = new MemoryOpfsDir('root');
    origGetDirectory = navigator.storage?.getDirectory;
    Object.defineProperty(navigator, 'storage', {
      configurable: true,
      value: {
        ...(navigator.storage ?? {}),
        getDirectory: async () => memRoot as unknown as FileSystemDirectoryHandle,
      },
    });
    testDb = new WhipleashDB(`whipleash-stem-prune-${crypto.randomUUID()}`);
    await testDb.open();
  });

  afterEach(async () => {
    await testDb.delete();
    if (origGetDirectory) {
      Object.defineProperty(navigator, 'storage', {
        configurable: true,
        value: {
          ...(navigator.storage ?? {}),
          getDirectory: origGetDirectory,
        },
      });
    }
  });

  it('prunes stems on cleanupUnusedLocalMedia, purgeSongForever, emptyBin, and enforceBinCap', async () => {
    // 1. cleanupUnusedLocalMedia prunes orphan mediaId
    await testDb.mediaMeta.add({
      mediaId: 'orphan-audio',
      name: 'orphan.mp3',
      mimeType: 'audio/mpeg',
      size: 100,
      syncStatus: 'local-only',
    });
    await testDb.mediaBlobs.add({ mediaId: 'orphan-audio', data: new ArrayBuffer(100) });
    await writeCachedStems('orphan-audio', makeStemsPayload(256));
    expect(await hasCachedStems('orphan-audio')).toBe(true);

    await cleanupUnusedLocalMedia(testDb);
    expect(await hasCachedStems('orphan-audio')).toBe(false);

    // 2. purgeSongForever prunes song's audio mediaId
    await testDb.songs.add(makeAudioSong('s-purge', 'media-purge', 500));
    await writeCachedStems('media-purge', makeStemsPayload(256));
    await purgeSongForever('s-purge', testDb, 2000);
    expect(await hasCachedStems('media-purge')).toBe(false);

    // 3. emptyBin prunes binned song's audio mediaId
    await testDb.songs.add(makeAudioSong('s-bin', 'media-bin', 600));
    await writeCachedStems('media-bin', makeStemsPayload(256));
    await emptyBin(testDb, 3000);
    expect(await hasCachedStems('media-bin')).toBe(false);

    // 4. enforceBinCap prunes overflowed oldest binned song's stems
    for (let i = 0; i < 31; i += 1) {
      await testDb.songs.add(makeAudioSong(`s-cap-${i}`, `media-cap-${i}`, 1000 + i));
    }
    await writeCachedStems('media-cap-0', makeStemsPayload(256));
    await writeCachedStems('media-cap-30', makeStemsPayload(256));
    await enforceBinCap(testDb, 5000);
    expect(await hasCachedStems('media-cap-0')).toBe(false);
    expect(await hasCachedStems('media-cap-30')).toBe(true);
    expect(SONG_STEMS_OPFS_DIR_NAME).toBe('whipleash-song-stems-v1');
  });
});
