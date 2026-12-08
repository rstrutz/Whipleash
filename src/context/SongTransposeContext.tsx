import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import type { Song } from '../db/schema';
import {
  bakeSongTranspose,
  restoreSongTransposeSnapshot,
  type SongTransposeSnapshot,
} from '../db/mutations';
import {
  clampCapoFret,
  clampTransposeSemitones,
  formatKeyForDisplay,
  shouldPreferFlatsForKey,
  transposeKeyString,
} from '../music/pitch';
import { formatStartingNoteForDisplay } from '../music/startingNote';
import { formatUserError } from '../utils/errors';
import { useMusicPrefs } from './MusicPrefsContext';

const UNDO_BAKE_TIMEOUT_MS = 5000;

interface PendingBakeUndo {
  snapshot: SongTransposeSnapshot;
  bakedSemitones: number;
  label: string;
}

export interface SongTransposeContextValue {
  semitones: number;
  capoFret: number;
  /** Net shift applied to chord shapes in ChordsBlock & LyricsBlock (`semitones - capoFret`). */
  chordShift: number;
  hasActiveShift: boolean;
  soundedKeyDisplay: string | undefined;
  shapeKeyDisplay: string | undefined;
  startingNoteDisplay: string | undefined;
  endingNoteDisplay: string | undefined;
  soundPreferFlats: boolean | undefined;
  shapePreferFlats: boolean | undefined;
  baking: boolean;
  bakeError: string | null;
  pendingBakeUndo: PendingBakeUndo | null;
  setSemitones: (next: number) => void;
  stepSemitones: (delta: number) => void;
  setCapoFret: (fret: number) => void;
  resetAll: () => void;
  bakeTranspose: () => Promise<boolean>;
  undoBake: () => Promise<void>;
  dismissBakeUndo: () => void;
  clearBakeError: () => void;
  registerFlushBeforeBake: (cb: () => void) => () => void;
}

const SongTransposeContext = createContext<SongTransposeContextValue | null>(null);

interface SongTransposeProviderProps {
  song: Song;
  itemId?: string | null;
  children: ReactNode;
}

export function SongTransposeProvider({
  song,
  itemId = null,
  children,
}: SongTransposeProviderProps) {
  const { chordNotation } = useMusicPrefs();
  const scopeKey = `${song.id}:${itemId ?? ''}`;

  const [semitones, setSemitonesState] = useState(0);
  const [capoFret, setCapoFretState] = useState(0);
  const [baking, setBaking] = useState(false);
  const [bakeError, setBakeError] = useState<string | null>(null);
  const [pendingBakeUndo, setPendingBakeUndo] = useState<PendingBakeUndo | null>(null);

  const flushCallbacksRef = useRef<Set<() => void>>(new Set());
  const undoTimerRef = useRef<number | null>(null);
  const pendingUndoRef = useRef<PendingBakeUndo | null>(null);
  pendingUndoRef.current = pendingBakeUndo;

  const clearUndoTimer = useCallback(() => {
    if (undoTimerRef.current !== null) {
      window.clearTimeout(undoTimerRef.current);
      undoTimerRef.current = null;
    }
  }, []);

  // Reset ephemeral transpose/capo preview on [songId, itemId] switch
  useEffect(() => {
    setSemitonesState(0);
    setCapoFretState(0);
    setBakeError(null);
    clearUndoTimer();
    setPendingBakeUndo(null);
  }, [scopeKey, clearUndoTimer]);

  useEffect(() => {
    return () => {
      clearUndoTimer();
    };
  }, [clearUndoTimer]);

  const setSemitones = useCallback((next: number) => {
    setSemitonesState(clampTransposeSemitones(next));
  }, []);

  const stepSemitones = useCallback((delta: number) => {
    setSemitonesState((prev) => clampTransposeSemitones(prev + delta));
  }, []);

  const setCapoFret = useCallback((fret: number) => {
    setCapoFretState(clampCapoFret(fret));
  }, []);

  const resetAll = useCallback(() => {
    setSemitonesState(0);
    setCapoFretState(0);
    setBakeError(null);
  }, []);

  const registerFlushBeforeBake = useCallback((cb: () => void) => {
    flushCallbacksRef.current.add(cb);
    return () => {
      flushCallbacksRef.current.delete(cb);
    };
  }, []);

  const dismissBakeUndo = useCallback(() => {
    clearUndoTimer();
    setPendingBakeUndo(null);
  }, [clearUndoTimer]);

  const clearBakeError = useCallback(() => setBakeError(null), []);

  const bakeTranspose = useCallback(async (): Promise<boolean> => {
    if (baking || semitones === 0) return false;
    setBaking(true);
    setBakeError(null);
    clearUndoTimer();

    // Flush any active debounced Lyrics / Chords editors before atomic bake
    for (const cb of flushCallbacksRef.current) {
      try {
        cb();
      } catch {
        // Ignore individual flush errors
      }
    }

    const bakedSemitones = semitones;
    try {
      const snapshot = await bakeSongTranspose(song.id, bakedSemitones);
      if (snapshot) {
        setSemitonesState(0);
        const signed = bakedSemitones > 0 ? `+${bakedSemitones}` : `${bakedSemitones}`;
        setPendingBakeUndo({
          snapshot,
          bakedSemitones,
          label: `Baked transpose (${signed} st)`,
        });
        undoTimerRef.current = window.setTimeout(() => {
          undoTimerRef.current = null;
          setPendingBakeUndo(null);
        }, UNDO_BAKE_TIMEOUT_MS);
        return true;
      }
      return false;
    } catch (err) {
      setBakeError(formatUserError(err, 'Failed to bake transpose into song.'));
      return false;
    } finally {
      setBaking(false);
    }
  }, [baking, semitones, song.id, clearUndoTimer]);

  const undoBake = useCallback(async () => {
    const pending = pendingUndoRef.current;
    if (!pending) return;
    clearUndoTimer();
    setPendingBakeUndo(null);
    setBakeError(null);
    try {
      await restoreSongTransposeSnapshot(pending.snapshot);
      setSemitonesState(pending.bakedSemitones);
    } catch (err) {
      setBakeError(formatUserError(err, 'Failed to undo baked transpose.'));
    }
  }, [clearUndoTimer]);

  const chordShift = semitones - capoFret;
  const shiftedSoundedKey = useMemo(
    () => transposeKeyString(song.metadata.key, semitones),
    [song.metadata.key, semitones],
  );
  const shiftedShapeKey = useMemo(
    () => transposeKeyString(song.metadata.key, chordShift),
    [song.metadata.key, chordShift],
  );
  const soundPreferFlats = useMemo(
    () => shouldPreferFlatsForKey(shiftedSoundedKey),
    [shiftedSoundedKey],
  );
  const shapePreferFlats = useMemo(
    () => shouldPreferFlatsForKey(shiftedShapeKey),
    [shiftedShapeKey],
  );

  const soundedKeyDisplay = useMemo(
    () =>
      formatKeyForDisplay(song.metadata.key, semitones, chordNotation, soundPreferFlats),
    [song.metadata.key, semitones, chordNotation, soundPreferFlats],
  );

  const shapeKeyDisplay = useMemo(
    () =>
      formatKeyForDisplay(song.metadata.key, chordShift, chordNotation, shapePreferFlats),
    [song.metadata.key, chordShift, chordNotation, shapePreferFlats],
  );

  const startingNoteDisplay = useMemo(
    () =>
      formatStartingNoteForDisplay(
        song.metadata.startingNote,
        semitones,
        chordNotation,
        soundPreferFlats,
      ),
    [song.metadata.startingNote, semitones, chordNotation, soundPreferFlats],
  );

  const endingNoteDisplay = useMemo(
    () =>
      formatStartingNoteForDisplay(
        song.metadata.endingNote,
        semitones,
        chordNotation,
        soundPreferFlats,
      ),
    [song.metadata.endingNote, semitones, chordNotation, soundPreferFlats],
  );

  const value = useMemo<SongTransposeContextValue>(
    () => ({
      semitones,
      capoFret,
      chordShift,
      hasActiveShift: semitones !== 0 || capoFret > 0,
      soundedKeyDisplay,
      shapeKeyDisplay,
      startingNoteDisplay,
      endingNoteDisplay,
      soundPreferFlats,
      shapePreferFlats,
      baking,
      bakeError,
      pendingBakeUndo,
      setSemitones,
      stepSemitones,
      setCapoFret,
      resetAll,
      bakeTranspose,
      undoBake,
      dismissBakeUndo,
      clearBakeError,
      registerFlushBeforeBake,
    }),
    [
      semitones,
      capoFret,
      chordShift,
      soundedKeyDisplay,
      shapeKeyDisplay,
      startingNoteDisplay,
      endingNoteDisplay,
      soundPreferFlats,
      shapePreferFlats,
      baking,
      bakeError,
      pendingBakeUndo,
      setSemitones,
      stepSemitones,
      setCapoFret,
      resetAll,
      bakeTranspose,
      undoBake,
      dismissBakeUndo,
      clearBakeError,
      registerFlushBeforeBake,
    ],
  );

  return (
    <SongTransposeContext.Provider value={value}>
      {children}
    </SongTransposeContext.Provider>
  );
}

const FALLBACK_TRANSPOSE: SongTransposeContextValue = {
  semitones: 0,
  capoFret: 0,
  chordShift: 0,
  hasActiveShift: false,
  soundedKeyDisplay: undefined,
  shapeKeyDisplay: undefined,
  startingNoteDisplay: undefined,
  endingNoteDisplay: undefined,
  soundPreferFlats: undefined,
  shapePreferFlats: undefined,
  baking: false,
  bakeError: null,
  pendingBakeUndo: null,
  setSemitones: () => {},
  stepSemitones: () => {},
  setCapoFret: () => {},
  resetAll: () => {},
  bakeTranspose: async () => false,
  undoBake: async () => {},
  dismissBakeUndo: () => {},
  clearBakeError: () => {},
  registerFlushBeforeBake: () => () => {},
};

export function useSongTranspose(): SongTransposeContextValue {
  return useContext(SongTransposeContext) ?? FALLBACK_TRANSPOSE;
}
