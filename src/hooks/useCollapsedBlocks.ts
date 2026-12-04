import { useCallback, useState } from 'react';

export const COLLAPSED_BLOCKS_KEY = 'whipleash:collapsedBlocks';

function readCollapsedMap(): Record<string, boolean> {
  try {
    const raw = window.localStorage.getItem(COLLAPSED_BLOCKS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, boolean>;
    }
    return {};
  } catch {
    return {};
  }
}

function writeCollapsedMap(map: Record<string, boolean>): void {
  try {
    window.localStorage.setItem(COLLAPSED_BLOCKS_KEY, JSON.stringify(map));
  } catch {
    // Ignore storage quota/private-mode errors
  }
}

/**
 * Removes collapsed block entries for permanently purged songs so
 * `localStorage['whipleash:collapsedBlocks']` never leaks unbounded stale keys.
 */
export function pruneCollapsedBlockIds(blockIds: Iterable<string>): number {
  if (typeof window === 'undefined') return 0;
  const idsToRemove = new Set(blockIds);
  if (idsToRemove.size === 0) return 0;

  const map = readCollapsedMap();
  let removed = 0;
  for (const id of idsToRemove) {
    if (id in map) {
      delete map[id];
      removed += 1;
    }
  }
  if (removed > 0) {
    writeCollapsedMap(map);
  }
  return removed;
}

/**
 * Persists block collapse state STRICTLY in localStorage (NEVER in Dexie)
 * so collapsing/expanding blocks mid-rehearsal never flips song.localDirty.
 */
export function useCollapsedBlocks() {
  const [map, setMap] = useState<Record<string, boolean>>(readCollapsedMap);

  const isCollapsed = useCallback(
    (blockId: string): boolean => Boolean(map[blockId]),
    [map],
  );

  const setCollapsed = useCallback((blockId: string, collapsed: boolean) => {
    setMap((prev) => {
      const next = { ...prev };
      if (collapsed) {
        next[blockId] = true;
      } else {
        delete next[blockId];
      }
      writeCollapsedMap(next);
      return next;
    });
  }, []);

  const toggleCollapsed = useCallback((blockId: string) => {
    setMap((prev) => {
      const next = { ...prev };
      if (next[blockId]) {
        delete next[blockId];
      } else {
        next[blockId] = true;
      }
      writeCollapsedMap(next);
      return next;
    });
  }, []);

  const collapseAll = useCallback((blockIds: string[]) => {
    if (blockIds.length === 0) return;
    setMap((prev) => {
      const next = { ...prev };
      for (const id of blockIds) {
        next[id] = true;
      }
      writeCollapsedMap(next);
      return next;
    });
  }, []);

  const expandAll = useCallback((blockIds: string[]) => {
    if (blockIds.length === 0) return;
    setMap((prev) => {
      const next = { ...prev };
      for (const id of blockIds) {
        delete next[id];
      }
      writeCollapsedMap(next);
      return next;
    });
  }, []);

  return { isCollapsed, setCollapsed, toggleCollapsed, collapseAll, expandAll };
}
