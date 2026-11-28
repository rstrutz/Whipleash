import { useCallback, useEffect, useRef, useState } from 'react';
import type { Song } from '../db/schema';
import { flushSongBlockContentSync, updateSongBlockContent } from '../db/mutations';

const DEBOUNCE_MS = 400;

export function useBlockContentAutoSave(
  song: Song,
  blockId: string,
  persistedContent: string,
) {
  const [draft, setDraft] = useState(persistedContent);
  const [saveState, setSaveState] = useState<'idle' | 'pending' | 'saved'>('idle');

  const songRef = useRef(song);
  const blockIdRef = useRef(blockId);
  const draftRef = useRef(persistedContent);
  const lastSavedRef = useRef(persistedContent);
  const timerRef = useRef<number | null>(null);

  const flush = useCallback((mode: 'standard' | 'unload' = 'standard') => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }

    const currentSong = songRef.current;
    const currentBlockId = blockIdRef.current;
    const textToSave = draftRef.current;

    if (textToSave !== lastSavedRef.current) {
      lastSavedRef.current = textToSave;
      setSaveState('saved');

      if (mode === 'unload') {
        flushSongBlockContentSync(currentSong, currentBlockId, textToSave);
      } else {
        void updateSongBlockContent(currentSong.id, currentBlockId, textToSave);
      }
    }
  }, []);

  // Keep refs fresh and sync cleanly on song/block switches or external DB updates
  useEffect(() => {
    const switchedTarget =
      songRef.current.id !== song.id || blockIdRef.current !== blockId;

    if (switchedTarget) {
      flush('standard');
      songRef.current = song;
      blockIdRef.current = blockId;
      draftRef.current = persistedContent;
      lastSavedRef.current = persistedContent;
      setDraft(persistedContent);
      setSaveState('idle');
    } else {
      songRef.current = song;
      if (
        draftRef.current === lastSavedRef.current &&
        persistedContent !== lastSavedRef.current
      ) {
        draftRef.current = persistedContent;
        lastSavedRef.current = persistedContent;
        setDraft(persistedContent);
      }
    }
  }, [song, blockId, persistedContent, flush]);

  // Flush guard on visibilitychange (hidden), pagehide, beforeunload, and unmount
  useEffect(() => {
    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        const currentSong = songRef.current;
        const currentBlockId = blockIdRef.current;
        const textToSave = draftRef.current;
        if (textToSave !== lastSavedRef.current) {
          flush('unload');
          void updateSongBlockContent(currentSong.id, currentBlockId, textToSave);
        }
      }
    };
    const onPageHide = () => flush('unload');
    const onBeforeUnload = () => flush('unload');

    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('pagehide', onPageHide);
    window.addEventListener('beforeunload', onBeforeUnload);

    return () => {
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('pagehide', onPageHide);
      window.removeEventListener('beforeunload', onBeforeUnload);
      flush('standard');
    };
  }, [flush]);

  const handleChange = useCallback(
    (nextValue: string) => {
      draftRef.current = nextValue;
      setDraft(nextValue);
      setSaveState('pending');

      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }
      timerRef.current = window.setTimeout(() => {
        flush('standard');
      }, DEBOUNCE_MS);
    },
    [flush],
  );

  return { draft, handleChange, flush, saveState };
}
