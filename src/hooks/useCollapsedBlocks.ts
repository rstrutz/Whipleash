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

  return { isCollapsed, setCollapsed, toggleCollapsed };
}
