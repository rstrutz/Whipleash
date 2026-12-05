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
import { db } from '../db';
import { audioCoordinator } from '../utils/audioCoordinator';

export const AUDIO_SPEED_PRESETS = [0.5, 0.6, 0.75, 0.85, 1.0, 1.1, 1.25] as const;
const MIN_LOOP_SPAN_SECONDS = 0.5;

function safeTime(val: number): number {
  return Number.isFinite(val) && val >= 0 ? val : 0;
}

function applyPitchPreservingRate(audio: HTMLAudioElement, rate: number): void {
  audio.playbackRate = rate;
  audio.preservesPitch = true;
  (
    audio as HTMLAudioElement & {
      webkitPreservesPitch?: boolean;
      mozPreservesPitch?: boolean;
    }
  ).webkitPreservesPitch = true;
  (
    audio as HTMLAudioElement & {
      mozPreservesPitch?: boolean;
    }
  ).mozPreservesPitch = true;
}

function normalizeLoopRange(
  rawA: number,
  rawB: number,
  maxDuration: number,
): [number, number] {
  const dur = safeTime(maxDuration);
  let lo = safeTime(Math.min(rawA, rawB));
  let hi = safeTime(Math.max(rawA, rawB));

  if (dur > 0) {
    lo = Math.min(lo, dur);
    hi = Math.min(hi, dur);
  }

  if (hi - lo < MIN_LOOP_SPAN_SECONDS) {
    if (dur <= 0) {
      hi = lo + MIN_LOOP_SPAN_SECONDS;
    } else if (dur <= MIN_LOOP_SPAN_SECONDS) {
      lo = 0;
      hi = dur;
    } else if (lo + MIN_LOOP_SPAN_SECONDS <= dur) {
      hi = lo + MIN_LOOP_SPAN_SECONDS;
    } else {
      hi = dur;
      lo = Math.max(0, dur - MIN_LOOP_SPAN_SECONDS);
    }
  }

  return [lo, hi];
}

export interface AudioChannelSnapshot {
  url: string | null;
  loading: boolean;
  error: string | null;
  isPlaying: boolean;
  metadataLoaded: boolean;
  duration: number;
  currentTime: number;
  playbackRate: number;
  codecError: boolean;
  loopA: number | null;
  loopB: number | null;
  loopEnabled: boolean;
}

export interface AudioChannelControls {
  togglePlay: () => Promise<void>;
  scrub: (seconds: number) => void;
  setSpeed: (rate: number) => void;
  setLoopA: () => void;
  setLoopB: () => void;
  toggleLoop: () => void;
  clearLoop: () => void;
}

interface InternalAudioChannel {
  blockId: string;
  mediaId: string;
  audio: HTMLAudioElement;
  snapshot: AudioChannelSnapshot;
  listeners: Set<() => void>;
  rafId: number | null;
  unregisterCoordinator: () => void;
  loadToken: number;
  disposed: boolean;
}

function createInitialSnapshot(): AudioChannelSnapshot {
  return {
    url: null,
    loading: true,
    error: null,
    isPlaying: false,
    metadataLoaded: false,
    duration: 0,
    currentTime: 0,
    playbackRate: 1.0,
    codecError: false,
    loopA: null,
    loopB: null,
    loopEnabled: false,
  };
}

interface SongAudioPoolContextValue {
  ensureChannel: (blockId: string, mediaId: string) => InternalAudioChannel;
  getSnapshot: (blockId: string) => AudioChannelSnapshot | null;
  disposeChannel: (blockId: string) => void;
  subscribe: (
    blockId: string,
    mediaId: string,
    listener: () => void,
  ) => { channel: InternalAudioChannel; unsubscribe: () => void };
  getControls: (blockId: string, mediaId: string) => AudioChannelControls;
}

const SongAudioPoolContext = createContext<SongAudioPoolContextValue | null>(null);

/**
 * Stable Song-scoped `<audio>` DOM pool.
 * Keeps each AudioBlock's `<audio>` element, Object URL, rAF A-B loop timer,
 * and playback state alive in a stable host inside SongPage so moving an Audio
 * block between Inline <-> Side Reader <-> Fullscreen <-> Dual Split <-> Swap
 * causes ZERO audio stutter or playback interruption.
 */
export function SongAudioPoolProvider({
  songId,
  children,
}: {
  songId: string;
  children: ReactNode;
}) {
  const hostRef = useRef<HTMLDivElement>(null);
  const channelsRef = useRef<Map<string, InternalAudioChannel>>(new Map());

  const notify = (ch: InternalAudioChannel) => {
    for (const fn of ch.listeners) {
      fn();
    }
  };

  const stopRaf = (ch: InternalAudioChannel) => {
    if (ch.rafId !== null) {
      window.cancelAnimationFrame(ch.rafId);
      ch.rafId = null;
    }
  };

  const syncRaf = useCallback((ch: InternalAudioChannel) => {
    stopRaf(ch);
    const s = ch.snapshot;
    if (!s.isPlaying || !s.loopEnabled || s.loopA === null || s.loopB === null) {
      return;
    }

    const tick = () => {
      if (ch.disposed || ch.audio.paused) {
        ch.rafId = null;
        return;
      }
      const { loopEnabled, loopA, loopB } = ch.snapshot;
      const now = safeTime(ch.audio.currentTime);
      if (loopEnabled && loopA !== null && loopB !== null && now >= loopB) {
        ch.audio.currentTime = loopA;
        ch.snapshot = { ...ch.snapshot, currentTime: loopA };
      } else {
        ch.snapshot = { ...ch.snapshot, currentTime: now };
      }
      notify(ch);
      ch.rafId = window.requestAnimationFrame(tick);
    };

    ch.rafId = window.requestAnimationFrame(tick);
  }, []);

  const disposeChannel = useCallback((blockId: string) => {
    const ch = channelsRef.current.get(blockId);
    if (!ch) return;
    ch.disposed = true;
    stopRaf(ch);
    ch.unregisterCoordinator();
    try {
      if (!ch.audio.paused) ch.audio.pause();
      ch.audio.removeAttribute('src');
      ch.audio.load();
      ch.audio.remove();
    } catch {
      // Ignore DOM cleanup errors
    }
    if (ch.snapshot.url) {
      URL.revokeObjectURL(ch.snapshot.url);
    }
    channelsRef.current.delete(blockId);
  }, []);

  // Clean up all pooled <audio> elements whenever songId changes or SongPage unmounts
  useEffect(() => {
    const map = channelsRef.current;
    return () => {
      for (const blockId of Array.from(map.keys())) {
        disposeChannel(blockId);
      }
    };
  }, [songId, disposeChannel]);

  const loadBlobIntoChannel = useCallback((ch: InternalAudioChannel, mediaId: string) => {
    const token = ++ch.loadToken;
    ch.snapshot = {
      ...createInitialSnapshot(),
      playbackRate: ch.snapshot.playbackRate,
    };
    notify(ch);

    void Promise.all([db.mediaBlobs.get(mediaId), db.mediaMeta.get(mediaId)])
      .then(([blobRec, meta]) => {
        if (ch.disposed || ch.loadToken !== token) return;
        if (!blobRec) {
          ch.snapshot = {
            ...ch.snapshot,
            loading: false,
            url: null,
            error: null,
          };
          notify(ch);
          return;
        }

        const mime = meta?.mimeType || 'audio/mpeg';
        const objectUrl = URL.createObjectURL(new Blob([blobRec.data], { type: mime }));
        if (ch.disposed || ch.loadToken !== token) {
          URL.revokeObjectURL(objectUrl);
          return;
        }

        if (ch.snapshot.url) {
          URL.revokeObjectURL(ch.snapshot.url);
        }
        ch.audio.src = objectUrl;
        ch.audio.preload = 'metadata';
        ch.snapshot = {
          ...ch.snapshot,
          url: objectUrl,
          loading: false,
          error: null,
        };
        notify(ch);
      })
      .catch(() => {
        if (ch.disposed || ch.loadToken !== token) return;
        ch.snapshot = {
          ...ch.snapshot,
          loading: false,
          url: null,
          error: 'Could not load audio from local IndexedDB storage.',
        };
        notify(ch);
      });
  }, []);

  const toggleChannelPlay = useCallback(
    async (ch: InternalAudioChannel) => {
      if (ch.disposed || !ch.snapshot.url) return;
      if (!ch.audio.paused) {
        ch.audio.pause();
        audioCoordinator.notifyPause(ch.blockId);
        ch.snapshot = { ...ch.snapshot, isPlaying: false };
        stopRaf(ch);
        notify(ch);
        return;
      }
      audioCoordinator.notifyPlay(ch.blockId);
      applyPitchPreservingRate(ch.audio, ch.snapshot.playbackRate);

      const { loopEnabled, loopA, loopB } = ch.snapshot;
      if (loopEnabled && loopA !== null && loopB !== null) {
        const t = safeTime(ch.audio.currentTime);
        if (t < loopA || t >= loopB) {
          ch.audio.currentTime = loopA;
          ch.snapshot = { ...ch.snapshot, currentTime: loopA };
          notify(ch);
        }
      }

      try {
        await ch.audio.play();
        const actuallyPlaying = !ch.audio.paused && !ch.audio.ended;
        ch.snapshot = { ...ch.snapshot, isPlaying: actuallyPlaying };
        if (actuallyPlaying) {
          syncRaf(ch);
        } else {
          stopRaf(ch);
        }
        notify(ch);
      } catch {
        audioCoordinator.notifyPause(ch.blockId);
        stopRaf(ch);
        ch.snapshot = { ...ch.snapshot, isPlaying: false };
        notify(ch);
      }
    },
    [syncRaf],
  );

  const ensureChannel = useCallback(
    (blockId: string, mediaId: string): InternalAudioChannel => {
      const existing = channelsRef.current.get(blockId);
      if (existing) {
        if (existing.mediaId !== mediaId) {
          existing.mediaId = mediaId;
          stopRaf(existing);
          if (!existing.audio.paused) existing.audio.pause();
          loadBlobIntoChannel(existing, mediaId);
        } else if (!existing.snapshot.url && !existing.snapshot.loading) {
          // Retry load in case a remote-only blob was just downloaded on demand
          loadBlobIntoChannel(existing, mediaId);
        }
        return existing;
      }

      const audio = document.createElement('audio');
      audio.preload = 'metadata';
      if (hostRef.current) {
        hostRef.current.appendChild(audio);
      }

      const ch: InternalAudioChannel = {
        blockId,
        mediaId,
        audio,
        snapshot: createInitialSnapshot(),
        listeners: new Set(),
        rafId: null,
        unregisterCoordinator: () => {},
        loadToken: 0,
        disposed: false,
      };

      ch.unregisterCoordinator = audioCoordinator.register(
        blockId,
        () => {
          if (!ch.audio.paused) {
            ch.audio.pause();
          }
          ch.snapshot = { ...ch.snapshot, isPlaying: false };
          stopRaf(ch);
          notify(ch);
        },
        'media',
        () => toggleChannelPlay(ch),
      );

      audio.addEventListener('loadedmetadata', () => {
        if (ch.disposed) return;
        const dur =
          Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : 0;
        applyPitchPreservingRate(audio, ch.snapshot.playbackRate);
        ch.snapshot = {
          ...ch.snapshot,
          duration: dur,
          metadataLoaded: dur > 0,
          codecError: false,
        };
        notify(ch);
      });

      audio.addEventListener('durationchange', () => {
        if (ch.disposed) return;
        if (Number.isFinite(audio.duration) && audio.duration > 0) {
          ch.snapshot = {
            ...ch.snapshot,
            duration: audio.duration,
            metadataLoaded: true,
          };
          notify(ch);
        }
      });

      const syncPlayingState = (playing: boolean) => {
        if (ch.disposed) return;
        if (playing) {
          audioCoordinator.notifyPlay(blockId);
          ch.snapshot = { ...ch.snapshot, isPlaying: true };
          syncRaf(ch);
        } else {
          audioCoordinator.notifyPause(blockId);
          ch.snapshot = { ...ch.snapshot, isPlaying: false };
          stopRaf(ch);
        }
        notify(ch);
      };

      audio.addEventListener('play', () => syncPlayingState(true));
      audio.addEventListener('playing', () => syncPlayingState(true));
      audio.addEventListener('pause', () => syncPlayingState(false));

      audio.addEventListener('error', () => {
        if (ch.disposed || !ch.snapshot.url) return;
        audioCoordinator.notifyPause(blockId);
        stopRaf(ch);
        ch.snapshot = { ...ch.snapshot, isPlaying: false, codecError: true };
        notify(ch);
      });

      audio.addEventListener('timeupdate', () => {
        if (ch.disposed) return;
        const t = safeTime(audio.currentTime);
        const actuallyPlaying = !audio.paused && !audio.ended;
        const { loopEnabled, loopA, loopB } = ch.snapshot;
        if (loopEnabled && loopA !== null && loopB !== null && t >= loopB) {
          audio.currentTime = loopA;
          ch.snapshot = { ...ch.snapshot, currentTime: loopA, isPlaying: actuallyPlaying };
          notify(ch);
          return;
        }
        ch.snapshot = { ...ch.snapshot, currentTime: t, isPlaying: actuallyPlaying };
        notify(ch);
      });

      audio.addEventListener('ended', () => {
        if (ch.disposed) return;
        const { loopEnabled, loopA, loopB, playbackRate } = ch.snapshot;
        if (loopEnabled && loopA !== null && loopB !== null) {
          audio.currentTime = loopA;
          ch.snapshot = { ...ch.snapshot, currentTime: loopA };
          applyPitchPreservingRate(audio, playbackRate);
          notify(ch);
          void audio.play().catch(() => {
            ch.snapshot = { ...ch.snapshot, isPlaying: false };
            notify(ch);
          });
          return;
        }
        audioCoordinator.notifyPause(blockId);
        stopRaf(ch);
        ch.snapshot = { ...ch.snapshot, isPlaying: false };
        notify(ch);
      });

      channelsRef.current.set(blockId, ch);
      loadBlobIntoChannel(ch, mediaId);
      return ch;
    },
    [loadBlobIntoChannel, syncRaf, toggleChannelPlay],
  );

  const getSnapshot = useCallback((blockId: string): AudioChannelSnapshot | null => {
    const ch = channelsRef.current.get(blockId);
    if (!ch) return null;
    const actuallyPlaying = !ch.audio.paused && !ch.audio.ended;
    if (ch.snapshot.isPlaying !== actuallyPlaying) {
      ch.snapshot = { ...ch.snapshot, isPlaying: actuallyPlaying };
    }
    return { ...ch.snapshot };
  }, []);

  const subscribe = useCallback(
    (blockId: string, mediaId: string, listener: () => void) => {
      const ch = ensureChannel(blockId, mediaId);
      const actuallyPlaying = !ch.audio.paused && !ch.audio.ended;
      if (ch.snapshot.isPlaying !== actuallyPlaying) {
        ch.snapshot = { ...ch.snapshot, isPlaying: actuallyPlaying };
      }
      ch.listeners.add(listener);
      return {
        channel: ch,
        unsubscribe: () => {
          ch.listeners.delete(listener);
        },
      };
    },
    [ensureChannel],
  );

  const getControls = useCallback(
    (blockId: string, mediaId: string): AudioChannelControls => ({
      togglePlay: async () => {
        const ch = ensureChannel(blockId, mediaId);
        await toggleChannelPlay(ch);
      },

      scrub: (nextVal: number) => {
        const ch = ensureChannel(blockId, mediaId);
        const clamped = Math.min(ch.snapshot.duration, safeTime(nextVal));
        ch.snapshot = { ...ch.snapshot, currentTime: clamped };
        if (ch.snapshot.metadataLoaded) {
          ch.audio.currentTime = clamped;
        }
        notify(ch);
      },

      setSpeed: (rate: number) => {
        const ch = ensureChannel(blockId, mediaId);
        ch.snapshot = { ...ch.snapshot, playbackRate: rate };
        applyPitchPreservingRate(ch.audio, rate);
        notify(ch);
      },

      setLoopA: () => {
        const ch = ensureChannel(blockId, mediaId);
        const t = safeTime(ch.audio.currentTime || ch.snapshot.currentTime);
        if (ch.snapshot.loopB !== null) {
          const [a, b] = normalizeLoopRange(t, ch.snapshot.loopB, ch.snapshot.duration);
          ch.snapshot = { ...ch.snapshot, loopA: a, loopB: b };
        } else {
          ch.snapshot = { ...ch.snapshot, loopA: t };
        }
        syncRaf(ch);
        notify(ch);
      },

      setLoopB: () => {
        const ch = ensureChannel(blockId, mediaId);
        const t = safeTime(ch.audio.currentTime || ch.snapshot.currentTime);
        if (ch.snapshot.loopA !== null) {
          const [a, b] = normalizeLoopRange(ch.snapshot.loopA, t, ch.snapshot.duration);
          ch.snapshot = { ...ch.snapshot, loopA: a, loopB: b };
        } else {
          ch.snapshot = { ...ch.snapshot, loopB: t };
        }
        syncRaf(ch);
        notify(ch);
      },

      toggleLoop: () => {
        const ch = ensureChannel(blockId, mediaId);
        const { loopA, loopB, loopEnabled } = ch.snapshot;
        if (loopA === null || loopB === null) return;
        const nextEnabled = !loopEnabled;
        let nextTime = ch.snapshot.currentTime;
        if (nextEnabled) {
          const t = safeTime(ch.audio.currentTime);
          if (t < loopA || t >= loopB) {
            ch.audio.currentTime = loopA;
            nextTime = loopA;
          }
        }
        ch.snapshot = { ...ch.snapshot, loopEnabled: nextEnabled, currentTime: nextTime };
        syncRaf(ch);
        notify(ch);
      },

      clearLoop: () => {
        const ch = ensureChannel(blockId, mediaId);
        ch.snapshot = { ...ch.snapshot, loopA: null, loopB: null, loopEnabled: false };
        stopRaf(ch);
        notify(ch);
      },
    }),
    [ensureChannel, syncRaf, toggleChannelPlay],
  );

  const value = useMemo<SongAudioPoolContextValue>(
    () => ({ ensureChannel, getSnapshot, disposeChannel, subscribe, getControls }),
    [ensureChannel, getSnapshot, disposeChannel, subscribe, getControls],
  );

  return (
    <SongAudioPoolContext.Provider value={value}>
      {/* Stable visually-hidden DOM host keeping active <audio> elements mounted across Pop-Out transitions */}
      <div
        ref={hostRef}
        aria-hidden="true"
        className="pointer-events-none fixed left-0 top-0 h-0 w-0 overflow-hidden opacity-0"
      />
      {children}
    </SongAudioPoolContext.Provider>
  );
}

export function useSongAudioPool() {
  const ctx = useContext(SongAudioPoolContext);
  if (!ctx) {
    throw new Error('useSongAudioPool must be used within SongAudioPoolProvider');
  }
  return ctx;
}

export function useSongAudioChannel(
  blockId: string,
  mediaId: string,
  blobAvailable = true,
): { snapshot: AudioChannelSnapshot; controls: AudioChannelControls } {
  const { getSnapshot, subscribe, getControls } = useSongAudioPool();
  const [snapshot, setSnapshot] = useState<AudioChannelSnapshot>(
    () => getSnapshot(blockId) ?? createInitialSnapshot(),
  );

  useEffect(() => {
    if (!blobAvailable) return;
    let mounted = true;
    const { channel, unsubscribe } = subscribe(blockId, mediaId, () => {
      if (mounted) {
        setSnapshot({ ...channel.snapshot });
      }
    });
    setSnapshot({ ...channel.snapshot });
    return () => {
      mounted = false;
      unsubscribe();
    };
  }, [blockId, mediaId, blobAvailable, subscribe]);

  const controls = useMemo(() => getControls(blockId, mediaId), [blockId, mediaId, getControls]);

  return { snapshot, controls };
}
