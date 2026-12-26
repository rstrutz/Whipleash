/**
 * Strictly device-local (never synced) bounded LRU queue of template-created `songId`s
 * whose SongPage bottom horizontal tab lookup bar has not yet been manually dismissed.
 */
export const TEMPLATE_LOOKUP_PENDING_KEY = 'whipleash:templateLookupPending';
export const TEMPLATE_LOOKUP_PENDING_MAX = 50;

const listeners = new Set<() => void>();
let storageBridgeAttached = false;

function notifyListeners(): void {
  for (const listener of listeners) {
    listener();
  }
}

function ensureStorageBridge(): void {
  if (storageBridgeAttached || typeof window === 'undefined') return;
  storageBridgeAttached = true;
  window.addEventListener('storage', (e) => {
    if (e.key === null || e.key === TEMPLATE_LOOKUP_PENDING_KEY) {
      notifyListeners();
    }
  });
}

function normalizeIdList(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const deduped: string[] = [];
  for (const entry of raw) {
    if (typeof entry !== 'string') continue;
    const trimmed = entry.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    deduped.push(trimmed);
  }
  if (deduped.length > TEMPLATE_LOOKUP_PENDING_MAX) {
    return deduped.slice(deduped.length - TEMPLATE_LOOKUP_PENDING_MAX);
  }
  return deduped;
}

function writeList(ids: string[]): void {
  if (typeof window === 'undefined') return;
  try {
    if (ids.length === 0) {
      window.localStorage.removeItem(TEMPLATE_LOOKUP_PENDING_KEY);
    } else {
      window.localStorage.setItem(TEMPLATE_LOOKUP_PENDING_KEY, JSON.stringify(ids));
    }
  } catch {
    // Ignore storage quota / private-mode errors
  }
}

/**
 * Reads the bounded LRU list of pending template song IDs (oldest first, newest last).
 */
export function readTemplateLookupPending(): string[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(TEMPLATE_LOOKUP_PENDING_KEY);
    if (!raw) return [];
    return normalizeIdList(JSON.parse(raw));
  } catch {
    return [];
  }
}

export function isTemplateLookupPending(songId: string | undefined): boolean {
  if (!songId) return false;
  return readTemplateLookupPending().includes(songId);
}

/**
 * Marks a song as created from Song Info Template Search (moves to newest slot if
 * already present, evicting the oldest entry if the 50-item LRU cap is exceeded).
 */
export function markTemplateLookupPending(songId: string): string[] {
  const trimmed = songId.trim();
  if (!trimmed) return readTemplateLookupPending();

  const current = readTemplateLookupPending().filter((id) => id !== trimmed);
  current.push(trimmed);
  const next =
    current.length > TEMPLATE_LOOKUP_PENDING_MAX
      ? current.slice(current.length - TEMPLATE_LOOKUP_PENDING_MAX)
      : current;

  writeList(next);
  notifyListeners();
  return next;
}

/**
 * Manually dismisses the template tab lookup bar for a song on this device.
 */
export function dismissTemplateLookupPending(songId: string): string[] {
  const trimmed = songId.trim();
  if (!trimmed) return readTemplateLookupPending();

  const current = readTemplateLookupPending();
  if (!current.includes(trimmed)) return current;

  const next = current.filter((id) => id !== trimmed);
  writeList(next);
  notifyListeners();
  return next;
}

/**
 * Removes deleted or purged song IDs from `whipleash:templateLookupPending`.
 */
export function pruneTemplateLookupPending(songIds: Iterable<string>): number {
  const targets = new Set<string>();
  for (const id of songIds) {
    if (typeof id === 'string' && id.trim()) {
      targets.add(id.trim());
    }
  }
  if (targets.size === 0) return 0;

  const current = readTemplateLookupPending();
  const next = current.filter((id) => !targets.has(id));
  const removed = current.length - next.length;
  if (removed > 0) {
    writeList(next);
    notifyListeners();
  }
  return removed;
}

/**
 * Subscription hook helpers for `useSyncExternalStore`.
 */
export function subscribeTemplateLookupPending(listener: () => void): () => void {
  ensureStorageBridge();
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getTemplateLookupPendingSnapshot(): string {
  if (typeof window === 'undefined') return '';
  try {
    return window.localStorage.getItem(TEMPLATE_LOOKUP_PENDING_KEY) ?? '';
  } catch {
    return '';
  }
}
