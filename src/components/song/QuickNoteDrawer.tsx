import { useCallback, useEffect, useRef, useState } from 'react';
import { Check, StickyNote, X } from 'lucide-react';
import type { Song } from '../../db/schema';
import { flushSongQuickNoteSync, updateSongQuickNote } from '../../db/mutations';
import { useRegisterQuickNote } from '../../context/OverlayContext';

interface QuickNoteDrawerProps {
  open: boolean;
  song: Song;
  onClose: () => void;
}

const DEBOUNCE_MS = 400;

export function QuickNoteDrawer({ open, song, onClose }: QuickNoteDrawerProps) {
  const [draft, setDraft] = useState(song.quickNote);
  const [saveState, setSaveState] = useState<'idle' | 'pending' | 'saved'>('idle');

  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const songRef = useRef<Song>(song);
  const draftRef = useRef(song.quickNote);
  const lastSavedRef = useRef(song.quickNote);
  const timerRef = useRef<number | null>(null);

  const flush = useCallback((mode: 'standard' | 'unload' = 'standard') => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }

    const currentSong = songRef.current;
    const textToSave = draftRef.current;

    if (textToSave !== lastSavedRef.current) {
      lastSavedRef.current = textToSave;
      setSaveState('saved');

      if (mode === 'unload') {
        flushSongQuickNoteSync(currentSong, textToSave);
      } else {
        void updateSongQuickNote(currentSong.id, textToSave);
      }
    }
  }, []);

  // Keep songRef current and handle song switches cleanly
  useEffect(() => {
    if (songRef.current.id !== song.id) {
      flush('standard');
      songRef.current = song;
      draftRef.current = song.quickNote;
      lastSavedRef.current = song.quickNote;
      setDraft(song.quickNote);
      setSaveState('idle');
    } else {
      songRef.current = song;
      if (
        draftRef.current === lastSavedRef.current &&
        song.quickNote !== lastSavedRef.current
      ) {
        draftRef.current = song.quickNote;
        lastSavedRef.current = song.quickNote;
        setDraft(song.quickNote);
      }
    }
  }, [song, flush]);

  // Flush on drawer close; focus textarea cleanly on open without jumping an active caret
  useEffect(() => {
    if (!open) {
      flush('standard');
      return;
    }

    const rafId = window.requestAnimationFrame(() => {
      const el = textareaRef.current;
      if (el && document.activeElement !== el) {
        el.focus();
        el.setSelectionRange(el.value.length, el.value.length);
      }
    });

    return () => window.cancelAnimationFrame(rafId);
  }, [open, flush]);

  // CRITICAL FLUSH GUARD: visibilitychange (hidden), pagehide, beforeunload, and unmount
  useEffect(() => {
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        // Dispatch synchronous IDB put + WAL first, then notify Dexie live queries if tab stays open
        const currentSong = songRef.current;
        const textToSave = draftRef.current;
        if (textToSave !== lastSavedRef.current) {
          flush('unload');
          void updateSongQuickNote(currentSong.id, textToSave);
        }
      }
    };

    const handlePageHide = () => {
      flush('unload');
    };

    const handleBeforeUnload = () => {
      flush('unload');
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('pagehide', handlePageHide);
    window.addEventListener('beforeunload', handleBeforeUnload);

    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('pagehide', handlePageHide);
      window.removeEventListener('beforeunload', handleBeforeUnload);
      flush('standard');
    };
  }, [flush]);

  const handleClose = useCallback(() => {
    flush('standard');
    onClose();
  }, [flush, onClose]);

  // Register Quick-Note drawer as Layer 4 in centralized OverlayContext Esc stack
  useRegisterQuickNote(open, handleClose);

  const handleChange = (nextValue: string) => {
    draftRef.current = nextValue;
    setDraft(nextValue);
    setSaveState('pending');

    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
    }
    timerRef.current = window.setTimeout(() => {
      flush('standard');
    }, DEBOUNCE_MS);
  };

  if (!open) return null;

  return (
    <>
      {/* Backdrop overlay — overlays workspace without squishing */}
      <div
        aria-hidden="true"
        onClick={handleClose}
        className="fixed inset-0 z-30 bg-black/45 backdrop-blur-[1px]"
      />

      {/* Slim right-side slide-over drawer */}
      <aside
        role="dialog"
        aria-modal="true"
        aria-label="Quick Note drawer"
        className="fixed inset-y-0 right-0 z-40 flex h-dvh w-full max-w-sm flex-col border-l border-zinc-800 bg-[#111113] shadow-2xl"
        style={{
          paddingTop: 'env(safe-area-inset-top)',
          paddingBottom: 'env(safe-area-inset-bottom)',
          paddingRight: 'env(safe-area-inset-right)',
        }}
      >
        {/* Drawer Header */}
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-zinc-800/80 px-4 py-3">
          <div className="flex min-w-0 items-center gap-2">
            <StickyNote className="h-4 w-4 shrink-0 text-amber-400" />
            <div className="min-w-0">
              <h2 className="text-sm font-semibold text-zinc-100">Quick Note</h2>
              <p className="truncate text-[11px] text-zinc-500">{song.title}</p>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            {saveState === 'pending' && (
              <span className="text-[11px] text-zinc-500">Saving…</span>
            )}
            {saveState === 'saved' && (
              <span className="inline-flex items-center gap-1 text-[11px] text-emerald-400">
                <Check className="h-3 w-3" />
                Saved
              </span>
            )}
            <button
              type="button"
              onClick={handleClose}
              aria-label="Close Quick Note drawer"
              className="rounded-md p-1.5 text-zinc-400 transition-colors hover:bg-zinc-800 hover:text-zinc-100"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Plain-text Note Textarea */}
        <div className="flex min-h-0 flex-1 flex-col p-4">
          <textarea
            ref={textareaRef}
            value={draft}
            onChange={(e) => handleChange(e.target.value)}
            placeholder="Amp settings, pedal cues, capo reminders, stage notes…"
            aria-label="Quick note text"
            className="min-h-0 w-full flex-1 resize-none rounded-lg border border-zinc-800 bg-[#09090b] p-3 text-sm leading-relaxed text-zinc-100 placeholder:text-zinc-600 focus:border-amber-500/60 focus:outline-none focus:ring-1 focus:ring-amber-500/25 max-md:text-base"
          />
          <p className="mt-2 text-[11px] text-zinc-500">
            Auto-saves locally to IndexedDB. Not indexed by Library search.
          </p>
        </div>
      </aside>
    </>
  );
}
