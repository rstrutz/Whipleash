import { useCallback, useEffect, useRef, useState } from 'react';
import type { Song } from '../db/schema';
import { updateSongBlockContent } from '../db/mutations';
import { formatUserError } from '../utils/errors';

const DEBOUNCE_MS = 400;

/**
 * Unified WAL-backed auto-save hook shared by Lyrics, Notes, and Tab blocks.
 * Guarantees at most ONE Dexie write per edit across debounced saves, blur,
 * visibilitychange (hidden), pagehide, beforeunload, and unmount (no double-write race).
 */
export function useBlockContentAutoSave(
  song: Song,
  blockId: string,
  persistedContent: string,
) {
  const [draft, setDraft] = useState(persistedContent);
  const [saveState, setSaveState] = useState<'idle' | 'pending' | 'saved' | 'error'>('idle');
  const [saveError, setSaveError] = useState<string | null>(null);

  const songIdRef = useRef(song.id);
  const blockIdRef = useRef(blockId);
  const draftRef = useRef(persistedContent);
  const lastSavedRef = useRef(persistedContent);
  const timerRef = useRef<number | null>(null);

  const flush = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }

    const currentSongId = songIdRef.current;
    const currentBlockId = blockIdRef.current;
    const textToSave = draftRef.current;

    if (textToSave === lastSavedRef.current) {
      return;
    }

    // Advance lastSavedRef synchronously BEFORE starting the async write so
    // back-to-back visibilitychange -> pagehide -> beforeunload events never
    // fire a duplicate write for the same content.
    lastSavedRef.current = textToSave;
    setSaveError(null);
    setSaveState('saved');

    void updateSongBlockContent(currentSongId, currentBlockId, textToSave).catch((err) => {
      // Allow retry if the current draft still matches what failed
      if (draftRef.current === textToSave) {
        setSaveState('error');
        setSaveError(formatUserError(err, 'Failed to save changes.'));
      }
    });
  }, []);

  // Keep refs fresh and sync cleanly on song/block switches or external DB updates
  useEffect(() => {
    const switchedTarget =
      songIdRef.current !== song.id || blockIdRef.current !== blockId;

    if (switchedTarget) {
      flush();
      songIdRef.current = song.id;
      blockIdRef.current = blockId;
      draftRef.current = persistedContent;
      lastSavedRef.current = persistedContent;
      setDraft(persistedContent);
      setSaveState('idle');
      setSaveError(null);
    } else if (
      draftRef.current === lastSavedRef.current &&
      persistedContent !== lastSavedRef.current
    ) {
      draftRef.current = persistedContent;
      lastSavedRef.current = persistedContent;
      setDraft(persistedContent);
    }
  }, [song.id, blockId, persistedContent, flush]);

  // Single idempotent flush on visibilitychange (hidden), pagehide, beforeunload, and unmount
  useEffect(() => {
    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        flush();
      }
    };
    const onPageHide = () => flush();
    const onBeforeUnload = () => flush();

    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('pagehide', onPageHide);
    window.addEventListener('beforeunload', onBeforeUnload);

    return () => {
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('pagehide', onPageHide);
      window.removeEventListener('beforeunload', onBeforeUnload);
      flush();
    };
  }, [flush]);

  const handleChange = useCallback(
    (nextValue: string) => {
      draftRef.current = nextValue;
      setDraft(nextValue);
      setSaveState('pending');
      setSaveError(null);

      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }
      timerRef.current = window.setTimeout(() => {
        flush();
      }, DEBOUNCE_MS);
    },
    [flush],
  );

  return { draft, handleChange, flush, saveState, saveError };
}
