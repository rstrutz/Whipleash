import { useCallback, useState } from 'react';
import {
  clampCardHeight,
  deleteCardHeight,
  readCardHeights,
  writeCardHeight,
} from '../utils/cardHeights';

/**
 * Device-local custom inline card heights (`whipleash:cardHeights`, never synced).
 * Supports live 60fps drag preview in React state with single localStorage commit on release.
 */
export function useCardHeights() {
  const [heights, setHeights] = useState<Record<string, number>>(readCardHeights);

  const getHeight = useCallback(
    (blockId: string): number | undefined =>
      Object.prototype.hasOwnProperty.call(heights, blockId) ? heights[blockId] : undefined,
    [heights],
  );

  const previewHeight = useCallback((blockId: string, heightPx: number) => {
    const clamped = clampCardHeight(heightPx);
    setHeights((prev) => {
      if (prev[blockId] === clamped) return prev;
      return { ...prev, [blockId]: clamped };
    });
  }, []);

  const commitHeight = useCallback((blockId: string, heightPx: number) => {
    const saved = writeCardHeight(blockId, heightPx);
    setHeights((prev) => {
      if (prev[blockId] === saved) return prev;
      return { ...prev, [blockId]: saved };
    });
  }, []);

  const resetHeight = useCallback((blockId: string) => {
    deleteCardHeight(blockId);
    setHeights((prev) => {
      if (!Object.prototype.hasOwnProperty.call(prev, blockId)) return prev;
      const next = { ...prev };
      delete next[blockId];
      return next;
    });
  }, []);

  return {
    getHeight,
    previewHeight,
    commitHeight,
    resetHeight,
  };
}
