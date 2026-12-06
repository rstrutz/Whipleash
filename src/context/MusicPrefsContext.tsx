import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import type { ChordNotation } from '../music/pitch';
import { useIsDesktop } from '../hooks/useMediaQuery';
import {
  readChordNotation,
  readScoreScale,
  readScoreViewMode,
  readTextScale,
  writeChordNotation,
  writeScoreScale,
  writeScoreViewMode,
  writeTextScale,
  type ScoreViewMode,
  type TextScale,
} from '../utils/musicPreferences';

interface MusicPrefsContextValue {
  chordNotation: ChordNotation;
  setChordNotation: (next: ChordNotation) => void;
  textScale: TextScale;
  setTextScale: (next: TextScale) => void;
  scoreScale: number;
  setScoreScale: (next: number) => void;
  scoreViewMode: ScoreViewMode;
  setScoreViewMode: (next: ScoreViewMode) => void;
}

const MusicPrefsContext = createContext<MusicPrefsContextValue | null>(null);

export function MusicPrefsProvider({ children }: { children: ReactNode }) {
  const isDesktop = useIsDesktop();
  const [chordNotation, setChordNotationState] = useState<ChordNotation>(readChordNotation);
  const [textScale, setTextScaleState] = useState<TextScale>(readTextScale);
  const [scoreScale, setScoreScaleState] = useState<number>(() => readScoreScale(isDesktop));
  const [scoreViewMode, setScoreViewModeState] = useState<ScoreViewMode>(() =>
    readScoreViewMode(isDesktop),
  );

  const setChordNotation = useCallback((next: ChordNotation) => {
    writeChordNotation(next);
    setChordNotationState(next);
  }, []);

  const setTextScale = useCallback((next: TextScale) => {
    writeTextScale(next);
    setTextScaleState(next);
  }, []);

  const setScoreScale = useCallback((next: number) => {
    const saved = writeScoreScale(next);
    setScoreScaleState(saved);
  }, []);

  const setScoreViewMode = useCallback((next: ScoreViewMode) => {
    writeScoreViewMode(next);
    setScoreViewModeState(next);
  }, []);

  const value = useMemo<MusicPrefsContextValue>(
    () => ({
      chordNotation,
      setChordNotation,
      textScale,
      setTextScale,
      scoreScale,
      setScoreScale,
      scoreViewMode,
      setScoreViewMode,
    }),
    [
      chordNotation,
      setChordNotation,
      textScale,
      setTextScale,
      scoreScale,
      setScoreScale,
      scoreViewMode,
      setScoreViewMode,
    ],
  );

  return <MusicPrefsContext.Provider value={value}>{children}</MusicPrefsContext.Provider>;
}

export function useMusicPrefs(): MusicPrefsContextValue {
  const ctx = useContext(MusicPrefsContext);
  if (!ctx) {
    throw new Error('useMusicPrefs must be used within MusicPrefsProvider');
  }
  return ctx;
}
