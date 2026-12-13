import { describe, expect, it } from 'vitest';
import {
  consumeShareHandoff,
  parseShareQueryParams,
  SHARE_HANDOFF_TTL_MS,
  SHARE_TARGET_MAX_BYTES,
  SHARE_TARGET_MAX_FILES,
  storeShareHandoff,
  sweepStaleShareHandoffs,
} from './shareHandoff';

function createMemoryCacheStorage(): { storage: CacheStorage; store: Map<string, Response> } {
  const store = new Map<string, Response>();
  const cache: Partial<Cache> = {
    async put(request: RequestInfo | URL, response: Response) {
      const url = typeof request === 'string' ? request : request instanceof URL ? request.toString() : request.url;
      store.set(url, response.clone());
    },
    async match(request: RequestInfo | URL) {
      const url = typeof request === 'string' ? request : request instanceof URL ? request.toString() : request.url;
      const found = store.get(url);
      return found ? found.clone() : undefined;
    },
    async delete(request: RequestInfo | URL) {
      const url = typeof request === 'string' ? request : request instanceof URL ? request.toString() : request.url;
      return store.delete(url);
    },
    async keys() {
      return Array.from(store.keys()).map((u) => new Request(u));
    },
  };

  const storage = {
    async open() {
      return cache as Cache;
    },
  } as unknown as CacheStorage;

  return { storage, store };
}

describe('shareHandoff', () => {
  it('stores and consumes a POST handoff once and deletes all transient cache entries', async () => {
    const { storage, store } = createMemoryCacheStorage();
    const file = new File(['hello chord chart'], 'Červená řeka.cho', { type: 'text/plain' });

    const manifest = await storeShareHandoff(
      {
        title: 'Červená řeka',
        text: 'Key: Am',
        url: 'https://example.com/song',
        files: [file],
      },
      {
        cacheStorage: storage,
        origin: 'https://whipleash.app',
        id: 'handoff-1',
        now: 1000,
      },
    );

    expect(manifest.id).toBe('handoff-1');
    expect(manifest.files).toHaveLength(1);
    expect(store.size).toBe(2);

    const consumed = await consumeShareHandoff('handoff-1', {
      cacheStorage: storage,
      origin: 'https://whipleash.app',
      now: 2000,
    });

    expect(consumed).not.toBeNull();
    expect(consumed?.title).toBe('Červená řeka');
    expect(consumed?.url).toBe('https://example.com/song');
    expect(consumed?.files).toHaveLength(1);
    expect(consumed?.files[0].name).toBe('Červená řeka.cho');
    expect(await consumed?.files[0].text()).toBe('hello chord chart');
    expect(store.size).toBe(0);

    // Consuming a second time returns null
    const second = await consumeShareHandoff('handoff-1', {
      cacheStorage: storage,
      origin: 'https://whipleash.app',
      now: 3000,
    });
    expect(second).toBeNull();
  });

  it('enforces the 10-file cap and 50 MB total byte cap', async () => {
    const { storage } = createMemoryCacheStorage();
    const twelveFiles = Array.from({ length: 12 }, (_, i) =>
      new File([`track-${i}`], `song-${i}.txt`, { type: 'text/plain' }),
    );

    const countManifest = await storeShareHandoff(
      { files: twelveFiles },
      { cacheStorage: storage, origin: 'https://whipleash.app', id: 'cap-count' },
    );

    expect(countManifest.files).toHaveLength(SHARE_TARGET_MAX_FILES);
    expect(countManifest.skippedCount).toBe(2);
    expect(countManifest.skippedReason).toContain('first 10');

    // Oversized file over 50 MB
    const oversized = new File(['x'], 'huge.wav', { type: 'audio/wav' });
    Object.defineProperty(oversized, 'size', { value: SHARE_TARGET_MAX_BYTES + 1024 });
    const small = new File(['ok'], 'small.txt', { type: 'text/plain' });

    const sizeManifest = await storeShareHandoff(
      { files: [oversized, small] },
      { cacheStorage: storage, origin: 'https://whipleash.app', id: 'cap-size' },
    );
    expect(sizeManifest.files).toHaveLength(1);
    expect(sizeManifest.files[0].name).toBe('small.txt');
    expect(sizeManifest.skippedCount).toBe(1);
    expect(sizeManifest.skippedReason).toContain('50 MB');
  });

  it('sweeps stale handoff entries older than TTL', async () => {
    const { storage, store } = createMemoryCacheStorage();
    await storeShareHandoff(
      { title: 'Old share', files: [new File(['a'], 'a.txt')] },
      { cacheStorage: storage, origin: 'https://whipleash.app', id: 'stale-1', now: 1000 },
    );
    expect(store.size).toBe(2);

    await sweepStaleShareHandoffs(storage, 1000 + SHARE_HANDOFF_TTL_MS + 1);
    expect(store.size).toBe(0);
  });

  it('parses GET query params and extracts URLs embedded in Android share text', () => {
    const params = new URLSearchParams({
      title: 'Lesson Video',
      text: 'Check this out https://youtu.be/dQw4w9WgXcQ?t=45',
    });
    const parsed = parseShareQueryParams(params);
    expect(parsed).toMatchObject({
      source: 'query',
      title: 'Lesson Video',
      url: 'https://youtu.be/dQw4w9WgXcQ?t=45',
    });

    // Rejects javascript: protocol URLs
    const bad = parseShareQueryParams(new URLSearchParams({ url: 'javascript:alert(1)' }));
    expect(bad).toBeNull();
  });
});
