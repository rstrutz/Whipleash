export const SOUNDFONT_CACHE_NAME = 'whipleash-soundfont-v1';
export const SOUNDFONT_URL = '/alphatab/soundfont/sonivox.sf2';

export interface SoundfontCacheStatus {
  supported: boolean;
  cached: boolean;
  sizeBytes: number | null;
}

export class SoundfontOfflineError extends Error {
  constructor(
    message = 'MIDI Soundbank is not cached on this device yet. Connect online once (or pre-download in Settings) to enable score audio playback.',
  ) {
    super(message);
    this.name = 'SoundfontOfflineError';
  }
}

function hasCacheStorage(): boolean {
  return typeof window !== 'undefined' && 'caches' in window;
}

export async function checkSoundfontCached(): Promise<SoundfontCacheStatus> {
  if (!hasCacheStorage()) {
    return { supported: false, cached: false, sizeBytes: null };
  }

  try {
    const cache = await window.caches.open(SOUNDFONT_CACHE_NAME);
    const match = await cache.match(SOUNDFONT_URL);
    if (!match) {
      return { supported: true, cached: false, sizeBytes: null };
    }
    const headerLen = match.headers.get('content-length');
    let sizeBytes: number | null = headerLen ? Number(headerLen) : null;
    if (!sizeBytes || !Number.isFinite(sizeBytes)) {
      const buf = await match.clone().arrayBuffer();
      sizeBytes = buf.byteLength;
    }
    return { supported: true, cached: true, sizeBytes };
  } catch {
    return { supported: true, cached: false, sizeBytes: null };
  }
}

export async function clearSoundfontCache(): Promise<void> {
  if (!hasCacheStorage()) return;
  try {
    const cache = await window.caches.open(SOUNDFONT_CACHE_NAME);
    await cache.delete(SOUNDFONT_URL);
  } catch {
    // Ignore cache clear failures
  }
}

/**
 * Fetches `sonivox.sf2` strictly on demand (first Play tap or Settings Download button):
 * 1. Checks `whipleash-soundfont-v1` Cache Storage first (works completely offline once cached).
 * 2. If uncached and offline, throws `SoundfontOfflineError` cleanly without failing visual scores.
 * 3. If uncached and online, fetches `/alphatab/soundfont/sonivox.sf2`, stores in
 *    `whipleash-soundfont-v1`, and returns the `Uint8Array`.
 */
export async function fetchSoundfontBuffer(): Promise<Uint8Array> {
  if (hasCacheStorage()) {
    try {
      const cache = await window.caches.open(SOUNDFONT_CACHE_NAME);
      const cached = await cache.match(SOUNDFONT_URL);
      if (cached && cached.ok) {
        const buf = await cached.arrayBuffer();
        if (buf.byteLength > 0) {
          return new Uint8Array(buf);
        }
      }
    } catch {
      // Continue to network fetch attempt
    }
  }

  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    throw new SoundfontOfflineError();
  }

  let response: Response;
  try {
    response = await fetch(SOUNDFONT_URL, { cache: 'default' });
  } catch {
    throw new SoundfontOfflineError();
  }

  if (!response.ok) {
    throw new Error(`Failed to download MIDI Soundbank (HTTP ${response.status}).`);
  }

  if (hasCacheStorage()) {
    try {
      const cache = await window.caches.open(SOUNDFONT_CACHE_NAME);
      await cache.put(SOUNDFONT_URL, response.clone());
    } catch {
      // Non-fatal if cache storage quota is tight; playback still proceeds
    }
  }

  const buffer = await response.arrayBuffer();
  if (buffer.byteLength === 0) {
    throw new Error('Downloaded MIDI Soundbank was empty.');
  }

  return new Uint8Array(buffer);
}

export async function downloadSoundfontToCache(): Promise<number> {
  const bytes = await fetchSoundfontBuffer();
  return bytes.byteLength;
}
