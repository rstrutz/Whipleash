import { useCallback, useEffect, useState } from 'react';

export const MIN_TAB_FONT_SIZE = 11;
export const MAX_TAB_FONT_SIZE = 18;
export const DEFAULT_TAB_FONT_SIZE = 13;

function tabFontKey(songId: string): string {
  return `whipleash:tabFontSize:${songId}`;
}

function clampFontSize(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_TAB_FONT_SIZE;
  return Math.round(Math.min(MAX_TAB_FONT_SIZE, Math.max(MIN_TAB_FONT_SIZE, value)));
}

function readTabFontSize(songId: string): number {
  try {
    const raw = window.localStorage.getItem(tabFontKey(songId));
    if (raw === null) return DEFAULT_TAB_FONT_SIZE;
    return clampFontSize(Number(raw));
  } catch {
    return DEFAULT_TAB_FONT_SIZE;
  }
}

export function useTabFontSize(songId: string) {
  const [fontSize, setFontSizeState] = useState<number>(() => readTabFontSize(songId));

  useEffect(() => {
    setFontSizeState(readTabFontSize(songId));
  }, [songId]);

  const setFontSize = useCallback(
    (next: number | ((prev: number) => number)) => {
      setFontSizeState((prev) => {
        const clamped = clampFontSize(typeof next === 'function' ? next(prev) : next);
        try {
          window.localStorage.setItem(tabFontKey(songId), String(clamped));
        } catch {
          // Ignore storage errors
        }
        return clamped;
      });
    },
    [songId],
  );

  const decrease = useCallback(() => setFontSize((n) => n - 1), [setFontSize]);
  const increase = useCallback(() => setFontSize((n) => n + 1), [setFontSize]);

  return {
    fontSize,
    decrease,
    increase,
    canDecrease: fontSize > MIN_TAB_FONT_SIZE,
    canIncrease: fontSize < MAX_TAB_FONT_SIZE,
  };
}
