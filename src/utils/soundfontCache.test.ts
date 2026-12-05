import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  SOUNDFONT_CACHE_NAME,
  SOUNDFONT_URL,
  SoundfontOfflineError,
  checkSoundfontCached,
  clearSoundfontCache,
  fetchSoundfontBuffer,
} from './soundfontCache';

describe('soundfontCache (Stage 2 whipleash-soundfont-v1)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    Object.defineProperty(navigator, 'onLine', {
      configurable: true,
      value: true,
    });
  });

  it('throws SoundfontOfflineError when offline and sonivox.sf2 is not cached', async () => {
    Object.defineProperty(navigator, 'onLine', {
      configurable: true,
      value: false,
    });
    const fakeCache = {
      match: vi.fn().mockResolvedValue(undefined),
      put: vi.fn().mockResolvedValue(undefined),
      delete: vi.fn().mockResolvedValue(true),
    };
    Object.defineProperty(window, 'caches', {
      configurable: true,
      value: { open: vi.fn().mockResolvedValue(fakeCache) },
    });

    await expect(fetchSoundfontBuffer()).rejects.toBeInstanceOf(SoundfontOfflineError);
    expect(fakeCache.match).toHaveBeenCalledWith(SOUNDFONT_URL);
  });

  it('serves cached sonivox.sf2 completely offline once present in whipleash-soundfont-v1', async () => {
    Object.defineProperty(navigator, 'onLine', {
      configurable: true,
      value: false,
    });
    const bytes = new Uint8Array([82, 73, 70, 70, 1, 2, 3, 4]);
    const fakeResp = {
      ok: true,
      headers: new Headers({ 'content-length': String(bytes.byteLength) }),
      arrayBuffer: vi.fn().mockResolvedValue(bytes.buffer),
      clone: () => ({ arrayBuffer: vi.fn().mockResolvedValue(bytes.buffer) }),
    };
    const fakeCache = {
      match: vi.fn().mockResolvedValue(fakeResp),
      put: vi.fn().mockResolvedValue(undefined),
      delete: vi.fn().mockResolvedValue(true),
    };
    const openSpy = vi.fn().mockResolvedValue(fakeCache);
    Object.defineProperty(window, 'caches', {
      configurable: true,
      value: { open: openSpy },
    });

    const status = await checkSoundfontCached();
    expect(status).toEqual({ supported: true, cached: true, sizeBytes: 8 });
    expect(openSpy).toHaveBeenCalledWith(SOUNDFONT_CACHE_NAME);

    const out = await fetchSoundfontBuffer();
    expect(Array.from(out)).toEqual(Array.from(bytes));

    await clearSoundfontCache();
    expect(fakeCache.delete).toHaveBeenCalledWith(SOUNDFONT_URL);
  });
});
