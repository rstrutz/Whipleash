import { useCallback, useEffect, useRef, useState } from 'react';
import { TapTempoTracker } from '../music/tapTempo';
import { patchSongMetadata } from '../db/mutations';
import { metronomeEngine } from '../utils/metronomeEngine';

export const TAP_TEMPO_DEBOUNCE_MS = 700;

interface UseTapTempoOptions {
  songId: string;
  /** When true (default), writes tapped BPM to Dexie after 700 ms debounce. */
  persistToSong?: boolean;
  /** Called immediately on tap 2+ with the clamped integer BPM (30–300). */
  onBpmSample?: (bpm: number) => void;
}

export interface UseTapTempoReturn {
  tapCount: number;
  lastBpm: number | null;
  handleTapPointerDown: () => void;
  resetTapTempo: () => void;
  flushPendingBpm: () => void;
}

/**
 * Tactile Tap Tempo hook (`onPointerDown` + `performance.now()`, never `onClick`):
 * - 6-tap rolling window, 2,000 ms reset, < 120 ms bounce guard, 30–300 clamp
 * - Immediately live-updates a running metronome on tap 2+
 * - Debounces Dexie `song.metadata.bpm` write by 700 ms and flushes cleanly on song switch/unmount
 */
export function useTapTempo({
  songId,
  persistToSong = true,
  onBpmSample,
}: UseTapTempoOptions): UseTapTempoReturn {
  const trackerRef = useRef<TapTempoTracker | null>(null);
  if (!trackerRef.current) {
    trackerRef.current = new TapTempoTracker();
  }

  const [tapCount, setTapCount] = useState(0);
  const [lastBpm, setLastBpm] = useState<number | null>(null);

  const pendingWriteRef = useRef<{ songId: string; bpm: number } | null>(null);
  const timerRef = useRef<number | null>(null);
  const onBpmSampleRef = useRef(onBpmSample);
  onBpmSampleRef.current = onBpmSample;

  const flushPendingBpm = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    const pending = pendingWriteRef.current;
    if (!pending) return;
    pendingWriteRef.current = null;
    void patchSongMetadata(pending.songId, { bpm: pending.bpm }).catch((err) => {
      console.error('Failed to persist tapped BPM:', err);
    });
  }, []);

  // Flush pending BPM & reset tap window whenever songId changes
  useEffect(() => {
    return () => {
      flushPendingBpm();
      trackerRef.current?.reset();
    };
  }, [songId, flushPendingBpm]);

  useEffect(() => {
    const onVis = () => {
      if (document.visibilityState === 'hidden') flushPendingBpm();
    };
    const onPageHide = () => flushPendingBpm();
    document.addEventListener('visibilitychange', onVis);
    window.addEventListener('pagehide', onPageHide);
    return () => {
      document.removeEventListener('visibilitychange', onVis);
      window.removeEventListener('pagehide', onPageHide);
      flushPendingBpm();
    };
  }, [flushPendingBpm]);

  const resetTapTempo = useCallback(() => {
    trackerRef.current?.reset();
    setTapCount(0);
    setLastBpm(null);
  }, []);

  const handleTapPointerDown = useCallback(() => {
    const tracker = trackerRef.current;
    if (!tracker) return;

    const result = tracker.tap(performance.now());
    if (result.ignored) return;

    setTapCount(result.tapCount);
    setLastBpm(result.bpm);

    if (result.bpm !== null) {
      // Immediately update live metronome tempo on tap 2+
      metronomeEngine.setLiveBpm(result.bpm);
      onBpmSampleRef.current?.(result.bpm);

      if (persistToSong && songId) {
        pendingWriteRef.current = { songId, bpm: result.bpm };
        if (timerRef.current !== null) {
          window.clearTimeout(timerRef.current);
        }
        timerRef.current = window.setTimeout(() => {
          flushPendingBpm();
        }, TAP_TEMPO_DEBOUNCE_MS);
      }
    }
  }, [persistToSong, songId, flushPendingBpm]);

  return {
    tapCount,
    lastBpm,
    handleTapPointerDown,
    resetTapTempo,
    flushPendingBpm,
  };
}
