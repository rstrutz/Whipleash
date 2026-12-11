import { describe, expect, it, vi } from 'vitest';
import {
  BULK_AUTOFILL_MAX_SONGS,
  detectBpmFromPreviewUrl,
  fetchAndDownscaleRemoteCover,
  fetchYouTubeMetadata,
  runBulkItunesLookup,
  searchItunesTracks,
  searchLrclibLyrics,
} from './onlineAutoFill';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('onlineAutoFill', () => {
  it('sanitizes up to 5 iTunes Search candidates and upgrades artwork URLs', async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse({
        results: Array.from({ length: 7 }, (_, i) => ({
          trackId: 100 + i,
          trackName: `Song ${i}\u0007`,
          artistName: 'Metallica',
          collectionName: 'Black Album',
          trackTimeMillis: 225000,
          artworkUrl100: 'https://is1-ssl.mzstatic.com/art/100x100bb.jpg',
          previewUrl: 'https://audio-ssl.itunes.apple.com/preview.m4a',
        })),
      }),
    ) as unknown as typeof fetch;

    const candidates = await searchItunesTracks('Nothing Else Matters', { fetchImpl });
    expect(candidates).toHaveLength(5);
    expect(candidates[0]).toMatchObject({
      id: '100',
      trackName: 'Song 0',
      artistName: 'Metallica',
      duration: '3:45',
      artworkUrl: 'https://is1-ssl.mzstatic.com/art/300x300bb.jpg',
      previewUrl: 'https://audio-ssl.itunes.apple.com/preview.m4a',
    });
  });

  it('aborts cleanly on timeout', async () => {
    const fetchImpl = vi.fn(
      (_url: RequestInfo | URL, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(new DOMException('Aborted', 'AbortError'));
          });
        }),
    ) as unknown as typeof fetch;

    await expect(
      searchItunesTracks('Slow query', { fetchImpl, timeoutMs: 25 }),
    ).rejects.toThrow();
  });

  it('silently skips remote cover art on CORS/network failure without failing match', async () => {
    const fetchImpl = vi.fn(async () => {
      throw new TypeError('Failed to fetch (CORS)');
    }) as unknown as typeof fetch;

    const cover = await fetchAndDownscaleRemoteCover(
      'https://is1-ssl.mzstatic.com/art/300x300bb.jpg',
      { fetchImpl },
    );
    expect(cover).toBeNull();
  });

  it('enforces the 25-song batch cap and honors AbortSignal cancel mid-batch', async () => {
    const controller = new AbortController();
    let callCount = 0;

    const fetchImpl = vi.fn(async (url: RequestInfo | URL) => {
      const s = String(url);
      if (s.includes('itunes.apple.com/search')) {
        callCount += 1;
        const term = new URL(s).searchParams.get('term') ?? '';
        return jsonResponse({
          results: [
            {
              trackId: callCount,
              trackName: term,
              artistName: 'Band',
              trackTimeMillis: 180000,
              artworkUrl100: 'https://is1-ssl.mzstatic.com/art/100x100bb.jpg',
            },
          ],
        });
      }
      // Simulate CORS failure on artwork so duration still succeeds
      throw new TypeError('CORS blocked');
    }) as unknown as typeof fetch;

    const thirtyItems = Array.from({ length: 30 }, (_, i) => ({
      id: `id-${i}`,
      title: `Track ${i}`,
      needsDuration: true,
      needsCover: true,
    }));

    const fullRes = await runBulkItunesLookup(thirtyItems, {
      fetchImpl,
      throttleMs: 0,
    });
    expect(fullRes.processedCount).toBe(BULK_AUTOFILL_MAX_SONGS);
    expect(fullRes.cappedCount).toBe(5);
    expect(fullRes.results.size).toBe(BULK_AUTOFILL_MAX_SONGS);
    expect(fullRes.results.get('id-0')?.duration).toBe('3:00');
    expect(fullRes.results.get('id-0')?.preparedCover).toBeUndefined();

    // Test AbortSignal cancel after item 2
    const cancelRes = await runBulkItunesLookup(thirtyItems.slice(0, 10), {
      fetchImpl,
      throttleMs: 0,
      signal: controller.signal,
      onProgress: (completed) => {
        if (completed >= 2) controller.abort();
      },
    });
    expect(cancelRes.aborted).toBe(true);
    expect(cancelRes.processedCount).toBeLessThanOrEqual(2);
  });

  it('runs transient preview BPM detection in memory without failing on CORS', async () => {
    const okFetch = vi.fn(
      async () => new Response(new Uint8Array([1, 2, 3, 4]), { status: 200 }),
    ) as unknown as typeof fetch;
    const detected = await detectBpmFromPreviewUrl('https://audio-ssl.itunes.apple.com/p.m4a', {
      fetchImpl: okFetch,
      detectBpmImpl: async () => ({ bpm: 124, confidence: 0.9 }),
    });
    expect(detected).toEqual({ bpm: 124, confidence: 0.9 });

    const corsFetch = vi.fn(async () => {
      throw new TypeError('CORS');
    }) as unknown as typeof fetch;
    expect(
      await detectBpmFromPreviewUrl('https://audio-ssl.itunes.apple.com/p.m4a', {
        fetchImpl: corsFetch,
      }),
    ).toBeNull();
  });

  it('parses LRCLIB plainLyrics and strips timestamps from syncedLyrics fallback', async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse([
        {
          id: 1,
          trackName: 'Wonderwall',
          artistName: 'Oasis',
          duration: 258,
          plainLyrics: 'Today is gonna be the day',
        },
        {
          id: 2,
          trackName: 'Wonderwall (Live)',
          artistName: 'Oasis',
          duration: 260,
          plainLyrics: '',
          syncedLyrics: '[00:12.34] Today is gonna be the day\n[00:16.00] That they throw it back to you',
        },
      ]),
    ) as unknown as typeof fetch;

    const res = await searchLrclibLyrics({ title: 'Wonderwall', artist: 'Oasis' }, { fetchImpl });
    expect(res).toHaveLength(2);
    expect(res[0]).toMatchObject({ duration: '4:18', plainLyrics: 'Today is gonna be the day' });
    expect(res[1].plainLyrics).toBe('Today is gonna be the day\nThat they throw it back to you');
  });

  it('fetches YouTube title & channel with noembed fallback', async () => {
    const fetchImpl = vi.fn(async (url: RequestInfo | URL) => {
      if (String(url).includes('youtube.com/oembed')) {
        return new Response('forbidden', { status: 403 });
      }
      return jsonResponse({
        title: 'Acoustic Fingerstyle Lesson',
        author_name: 'Guitar Channel',
      });
    }) as unknown as typeof fetch;

    const meta = await fetchYouTubeMetadata('https://youtu.be/dQw4w9WgXcQ?t=30', { fetchImpl });
    expect(meta).toEqual({
      title: 'Acoustic Fingerstyle Lesson',
      authorName: 'Guitar Channel',
    });
  });
});
