import { lazy, type ComponentType, type LazyExoticComponent } from 'react';

export const CHUNK_RELOAD_STORAGE_KEY = 'whipleash_chunk_reload_at';
export const CHUNK_RELOAD_COOLDOWN_MS = 15_000;

const STALE_CHUNK_ERROR_REGEX =
  /Failed to fetch dynamically imported module|Importing a module script failed|Expected a JavaScript-or-Wasm module script|error loading dynamically imported module|Unable to preload CSS|ChunkLoadError|Loading chunk|MIME type of ["']text\/html["']/i;

export interface ChunkRecoveryDeps {
  storage?: Pick<Storage, 'getItem' | 'setItem'> | null;
  isOnline?: () => boolean;
  nowMs?: () => number;
  cooldownMs?: number;
  reload?: () => void;
  onBeforeReload?: () => void;
}

let reloadPending = false;

export function isChunkReloadPending(): boolean {
  return reloadPending;
}

export function resetChunkRecoveryStateForTests(): void {
  reloadPending = false;
}

function extractErrorText(error: unknown): string {
  if (typeof error === 'string') return error;
  if (error instanceof Error) {
    return `${error.name} ${error.message}`;
  }
  if (error && typeof error === 'object') {
    const record = error as { name?: unknown; message?: unknown; payload?: unknown };
    if (record.payload !== undefined) {
      return extractErrorText(record.payload);
    }
    const name = typeof record.name === 'string' ? record.name : '';
    const message = typeof record.message === 'string' ? record.message : '';
    return `${name} ${message}`.trim();
  }
  return '';
}

export function isStaleChunkError(error: unknown): boolean {
  const text = extractErrorText(error);
  return text.length > 0 && STALE_CHUNK_ERROR_REGEX.test(text);
}

function resolveSessionStorage(
  deps?: ChunkRecoveryDeps,
): Pick<Storage, 'getItem' | 'setItem'> | null {
  if (deps?.storage !== undefined) return deps.storage;
  if (typeof window === 'undefined') return null;
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

/**
 * Triggers a single guarded page reload to recover from a post-deploy stale chunk map.
 * - Never reloads while offline (`navigator.onLine === false`).
 * - Enforces a `sessionStorage`-backed cooldown window (~15s) so it can never infinite-loop.
 * - Fails safe (no reload) if `sessionStorage` cannot persist the cooldown marker.
 */
export function triggerStaleChunkReload(deps?: ChunkRecoveryDeps): boolean {
  const online = deps?.isOnline
    ? deps.isOnline()
    : typeof navigator === 'undefined' || navigator.onLine !== false;
  if (!online) return false;

  const storage = resolveSessionStorage(deps);
  if (!storage) return false;

  const now = (deps?.nowMs ?? Date.now)();
  const cooldownMs = deps?.cooldownMs ?? CHUNK_RELOAD_COOLDOWN_MS;

  try {
    const rawLast = storage.getItem(CHUNK_RELOAD_STORAGE_KEY);
    if (rawLast !== null) {
      const lastReloadAt = Number(rawLast);
      if (
        Number.isFinite(lastReloadAt) &&
        now >= lastReloadAt &&
        now - lastReloadAt < cooldownMs
      ) {
        return false;
      }
    }
    storage.setItem(CHUNK_RELOAD_STORAGE_KEY, String(now));
  } catch {
    return false;
  }

  reloadPending = true;
  deps?.onBeforeReload?.();
  if (deps?.reload) {
    deps.reload();
  } else if (typeof window !== 'undefined') {
    window.location.reload();
  }
  return true;
}

export function tryRecoverFromStaleChunk(
  error: unknown,
  deps?: ChunkRecoveryDeps,
): boolean {
  if (!isStaleChunkError(error)) return false;
  return triggerStaleChunkReload(deps);
}

export function installVitePreloadErrorRecovery(
  target?: Pick<Window, 'addEventListener' | 'removeEventListener'> | null,
  deps?: ChunkRecoveryDeps,
): () => void {
  const win = target !== undefined ? target : typeof window !== 'undefined' ? window : null;
  if (!win) return () => {};

  const handlePreloadError = (event: Event) => {
    triggerStaleChunkReload({
      ...deps,
      onBeforeReload: () => {
        event.preventDefault();
        deps?.onBeforeReload?.();
      },
    });
  };

  win.addEventListener('vite:preloadError', handlePreloadError);
  return () => {
    win.removeEventListener('vite:preloadError', handlePreloadError);
  };
}

export function lazyWithChunkRecovery<P = Record<string, never>>(
  importer: () => Promise<{ default: ComponentType<P> }>,
  deps?: ChunkRecoveryDeps,
): LazyExoticComponent<ComponentType<P>> {
  return lazy(async () => {
    try {
      const mod = await importer();
      if (!mod || !mod.default) {
        if (isChunkReloadPending()) {
          return new Promise<never>(() => {});
        }
        throw new Error('Failed to fetch dynamically imported module.');
      }
      return mod;
    } catch (err) {
      if (isChunkReloadPending() || tryRecoverFromStaleChunk(err, deps)) {
        return new Promise<never>(() => {});
      }
      throw err;
    }
  });
}
