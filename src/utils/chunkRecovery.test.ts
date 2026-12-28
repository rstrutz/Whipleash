// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CHUNK_RELOAD_COOLDOWN_MS,
  CHUNK_RELOAD_STORAGE_KEY,
  installVitePreloadErrorRecovery,
  isChunkReloadPending,
  isStaleChunkError,
  resetChunkRecoveryStateForTests,
  tryRecoverFromStaleChunk,
} from './chunkRecovery';

describe('chunkRecovery', () => {
  beforeEach(() => {
    sessionStorage.clear();
    resetChunkRecoveryStateForTests();
  });

  it('recognizes stale-chunk and HTML-MIME module errors and ignores unrelated runtime errors', () => {
    expect(
      isStaleChunkError(new TypeError('Failed to fetch dynamically imported module: /assets/SongPage-abc.js')),
    ).toBe(true);
    expect(isStaleChunkError(new Error('Importing a module script failed.'))).toBe(true);
    expect(
      isStaleChunkError(
        new Error(
          'Failed to load module script: Expected a JavaScript-or-Wasm module script but the server responded with a MIME type of "text/html".',
        ),
      ),
    ).toBe(true);
    expect(isStaleChunkError(new Error('error loading dynamically imported module'))).toBe(true);
    expect(isStaleChunkError(new Error('Unable to preload CSS for /assets/SongPage-abc.css'))).toBe(
      true,
    );
    expect(isStaleChunkError(new TypeError('Cannot read properties of undefined'))).toBe(false);
    expect(isStaleChunkError(null)).toBe(false);
  });

  it('reloads once when online, refuses to loop within the cooldown window, and recovers again after cooldown', () => {
    let now = 10_000;
    const reload = vi.fn();
    const err = new TypeError('Failed to fetch dynamically imported module: /assets/SongPage-old.js');

    const first = tryRecoverFromStaleChunk(err, {
      storage: sessionStorage,
      isOnline: () => true,
      nowMs: () => now,
      reload,
    });
    expect(first).toBe(true);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(isChunkReloadPending()).toBe(true);
    expect(sessionStorage.getItem(CHUNK_RELOAD_STORAGE_KEY)).toBe('10000');

    // Second failure inside cooldown must NOT reload again
    now += CHUNK_RELOAD_COOLDOWN_MS - 1;
    const second = tryRecoverFromStaleChunk(err, {
      storage: sessionStorage,
      isOnline: () => true,
      nowMs: () => now,
      reload,
    });
    expect(second).toBe(false);
    expect(reload).toHaveBeenCalledTimes(1);

    // After cooldown expires, recovery is permitted again
    now += 1;
    const third = tryRecoverFromStaleChunk(err, {
      storage: sessionStorage,
      isOnline: () => true,
      nowMs: () => now,
      reload,
    });
    expect(third).toBe(true);
    expect(reload).toHaveBeenCalledTimes(2);
  });

  it('never reloads when offline or when sessionStorage is unavailable', () => {
    const reload = vi.fn();
    const err = new Error('Importing a module script failed.');

    const offlineResult = tryRecoverFromStaleChunk(err, {
      storage: sessionStorage,
      isOnline: () => false,
      nowMs: () => 50_000,
      reload,
    });
    expect(offlineResult).toBe(false);
    expect(reload).not.toHaveBeenCalled();
    expect(sessionStorage.getItem(CHUNK_RELOAD_STORAGE_KEY)).toBeNull();

    const blockedStorage = {
      getItem: () => {
        throw new Error('SecurityError');
      },
      setItem: () => {
        throw new Error('SecurityError');
      },
    };
    const blockedResult = tryRecoverFromStaleChunk(err, {
      storage: blockedStorage,
      isOnline: () => true,
      nowMs: () => 50_000,
      reload,
    });
    expect(blockedResult).toBe(false);
    expect(reload).not.toHaveBeenCalled();
  });

  it('wires vite:preloadError to preventDefault strictly before reloading once when online', () => {
    const order: string[] = [];
    let now = 20_000;
    const reload = vi.fn(() => {
      order.push('reload');
    });

    const cleanup = installVitePreloadErrorRecovery(window, {
      storage: sessionStorage,
      isOnline: () => true,
      nowMs: () => now,
      reload,
      onBeforeReload: () => {
        order.push('beforeReload');
      },
    });

    try {
      const ev1 = new Event('vite:preloadError', { cancelable: true });
      window.dispatchEvent(ev1);
      expect(ev1.defaultPrevented).toBe(true);
      expect(reload).toHaveBeenCalledTimes(1);
      expect(order).toEqual(['beforeReload', 'reload']);

      // Repeated event within cooldown must NOT preventDefault or reload
      now += 2_000;
      const ev2 = new Event('vite:preloadError', { cancelable: true });
      window.dispatchEvent(ev2);
      expect(ev2.defaultPrevented).toBe(false);
      expect(reload).toHaveBeenCalledTimes(1);
    } finally {
      cleanup();
    }
  });

  it('does not preventDefault or reload on vite:preloadError when offline', () => {
    const reload = vi.fn();
    const cleanup = installVitePreloadErrorRecovery(window, {
      storage: sessionStorage,
      isOnline: () => false,
      nowMs: () => 30_000,
      reload,
    });

    try {
      const ev = new Event('vite:preloadError', { cancelable: true });
      window.dispatchEvent(ev);
      expect(ev.defaultPrevented).toBe(false);
      expect(reload).not.toHaveBeenCalled();
    } finally {
      cleanup();
    }
  });
});
