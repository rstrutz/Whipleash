import { useCallback, useEffect, useState } from 'react';
import {
  clampTabFontSize,
  DEFAULT_TAB_FONT_SIZE,
  getTabFontSize,
  MAX_TAB_FONT_SIZE,
  MIN_TAB_FONT_SIZE,
  saveTabFontSize,
} from '../utils/libraryState';

export { DEFAULT_TAB_FONT_SIZE, MAX_TAB_FONT_SIZE, MIN_TAB_FONT_SIZE };

export function useTabFontSize(songId: string) {
  const [fontSize, setFontSizeState] = useState<number>(() => getTabFontSize(songId));

  useEffect(() => {
    setFontSizeState(getTabFontSize(songId));
  }, [songId]);

  const setFontSize = useCallback(
    (next: number | ((prev: number) => number)) => {
      setFontSizeState((prev) => {
        const clamped = clampTabFontSize(typeof next === 'function' ? next(prev) : next);
        saveTabFontSize(songId, clamped);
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
