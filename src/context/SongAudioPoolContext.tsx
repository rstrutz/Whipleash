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
import {
  isAudioBlock,
  type AudioBlock,
  type MediaMeta,
  type SavedAudioLoop,
  type Song,
} from '../db/schema';
import { mutateSongBlockLoops } from '../db/mutations';
import { useMediaObjectUrl } from '../hooks/useMediaObjectUrl';
import {
  useAudioMediaSession,
  type ActiveAudioMediaSessionState,
} from '../hooks/useAudioMediaSession';
import { audioCoordinator } from '../utils/audioCoordinator';
import {
  clampAudioSpeed,
  readAudioSpeed,
  writeAudioSpeed,
} from '../utils/audioSpeedPrefs';

export const AUDIO_SPEED_PRESETS = [0.5, 0.6, 0.75, 0.85, 1.0, 1.1, 1.25] as const;
export const MIN_LOOP_SPAN_SECONDS = 0.3;
const LOOP_UNDO_TIMEOUT_MS = 5000;
/** Throttle rAF UI currentTime snapshot emissions to ~15 Hz (loop wrap checks still run every frame). */
const RAF_UI_EMIT_INTERVAL_MS = 66;

function safeTime(val: number): number {
  return Number.isFinite(val) && val >= 0 ? val : 0;
}

function roundToTenth(val: number): number {
  return Math.round(safeTime(val) * 10) / 10;
}

function applyPitchPreservingRate(audio: HTMLAudioElement, rate: number): void {
  const clamped = clampAudioSpeed(rate);
  audio.playbackRate = clamped;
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
  let lo = roundToTenth(Math.min(rawA, rawB));
  let hi = roundToTenth(Math.max(rawA, rawB));

  if (dur > 0) {
    lo = Math.min(lo, dur);
    hi = Math.min(hi, dur);
  }

  if (hi - lo < MIN_LOOP_SPAN_SECONDS) {
    if (dur <= 0) {
      hi = roundToTenth(lo + MIN_LOOP_SPAN_SECONDS);
    } else if (dur <= MIN_LOOP_SPAN_SECONDS) {
      lo = 0;
      hi = dur;
    } else if (lo + MIN_LOOP_SPAN_SECONDS <= dur) {
      hi = roundToTenth(Math.min(dur, lo + MIN_LOOP_SPAN_SECONDS));
    } else {
      hi = dur;
      lo = roundToTenth(Math.max(0, dur - MIN_LOOP_SPAN_SECONDS));
    }
  }

  return [lo, hi];
}

/**
 * VBR-safe loop bounds clamping against live decoded `audio.duration`.
 */
function resolveEffectiveLoopBounds(
  loopA: number,
  loopB: number,
  duration: number,
): { a: number; b: number } {
  const dur = safeTime(duration);
  if (dur <= 0) {
    return { a: safeTime(loopA), b: safeTime(loopB) };
  }
  const b = Math.min(safeTime(loopB), dur);
  const a = Math.min(safeTime(loopA), Math.max(0, b - 0.1));
  return { a, b };
}

export interface AudioChannelSnapshot {
  url: string | null;
  mediaMeta: MediaMeta | undefined;
  blobExists: boolean | undefined;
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
  activeLoopId: string | null;
}

export interface AudioChannelControls {
  togglePlay: () => Promise<void>;
  play: () => Promise<void>;
  pause: () => void;
  scrub: (seconds: number) => void;
  skipBy: (deltaSeconds: number) => void;
  setSpeed: (rate: number) => void;
  setLoopA: () => void;
  setLoopB: () => void;
  nudgeLoopA: (deltaSeconds: number) => void;
  nudgeLoopB: (deltaSeconds: number) => void;
  toggleLoop: () => void;
  clearLoop: () => void;
  activateSavedLoop: (loop: SavedAudioLoop) => Promise<void>;
  disarmLoopKeepPlaying: () => void;
}

export interface PendingLoopUndoSnapshot {
  songId: string;
  blockId: string;
  loop: SavedAudioLoop;
  index: number;
}

interface ChannelRegistryEntry {
  blockId: string;
  blockTitle: string;
  fileName: string;
  audioEl: HTMLAudioElement | null;
  snapshot: AudioChannelSnapshot;
  listeners: Set<() => void>;
  controls: AudioChannelControls;
}

function createInitialSnapshot(blockId?: string): AudioChannelSnapshot {
  return {
    url: null,
    mediaMeta: undefined,
    blobExists: undefined,
    loading: true,
    error: null,
    isPlaying: false,
    metadataLoaded: false,
    duration: 0,
    currentTime: 0,
    playbackRate: blockId ? readAudioSpeed(blockId) : 1.0,
    codecError: false,
    loopA: null,
    loopB: null,
    loopEnabled: false,
    activeLoopId: null,
  };
}

const NOOP_CONTROLS: AudioChannelControls = {
  togglePlay: async () => {},
  play: async () => {},
  pause: () => {},
  scrub: () => {},
  skipBy: () => {},
  setSpeed: () => {},
  setLoopA: () => {},
  setLoopB: () => {},
  nudgeLoopA: () => {},
  nudgeLoopB: () => {},
  toggleLoop: () => {},
  clearLoop: () => {},
  activateSavedLoop: async () => {},
  disarmLoopKeepPlaying: () => {},
};

interface SongAudioPoolContextValue {
  getSnapshot: (blockId: string) => AudioChannelSnapshot | null;
  subscribe: (blockId: string, listener: () => void) => () => void;
  getControls: (blockId: string) => AudioChannelControls;
  disposeChannel: (blockId: string) => void;
  pendingLoopUndo: PendingLoopUndoSnapshot | null;
  recordDeletedLoopUndo: (snapshot: PendingLoopUndoSnapshot) => void;
  undoDeletedLoop: () => Promise<void>;
  dismissLoopUndo: () => void;
}

const SongAudioPoolContext = createContext<SongAudioPoolContextValue | null>(null);

interface AudioPoolChannelHostProps {
  block: AudioBlock;
  registryRef: React.MutableRefObject<Map<string, ChannelRegistryEntry>>;
  onSessionSync: (blockId: string) => void;
}

/**
 * Single stable Song-scoped channel host per AudioBlock:
 * - Calls `useMediaObjectUrl(block.mediaId)` ONCE (Guardrail #7; never keyed on syncStatus)
 * - Mounts a real `<audio>` DOM element at SongPage level (zero stutter across Pop-Out / Dual / Swap)
 * - Runs hybrid rAF (when visible) + `timeupdate`/`ended` (when backgrounded/screen-locked) A-B looping
 * - Re-applies `preservesPitch` / `webkitPreservesPitch` on `loadedmetadata`
 */
function AudioPoolChannelHost({
  block,
  registryRef,
  onSessionSync,
}: AudioPoolChannelHostProps) {
  const { url, mediaMeta, blobExists, loading, error } = useMediaObjectUrl(block.mediaId);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const rafIdRef = useRef<number | null>(null);
  const onSessionSyncRef = useRef(onSessionSync);
  onSessionSyncRef.current = onSessionSync;
  const blockMetaRef = useRef({ title: block.title, fileName: block.fileName });
  blockMetaRef.current = { title: block.title, fileName: block.fileName };

  const ensureEntry = useCallback((): ChannelRegistryEntry => {
    let entry = registryRef.current.get(block.id);
    if (!entry) {
      entry = {
        blockId: block.id,
        blockTitle: blockMetaRef.current.title,
        fileName: blockMetaRef.current.fileName,
        audioEl: null,
        snapshot: createInitialSnapshot(block.id),
        listeners: new Set(),
        controls: NOOP_CONTROLS,
      };
      registryRef.current.set(block.id, entry);
    }
    entry.blockTitle = blockMetaRef.current.title;
    entry.fileName = blockMetaRef.current.fileName;
    return entry;
  }, [block.id, registryRef]);

  // Keep MediaSession track label fresh when a playing AudioBlock is renamed without re-registering
  useEffect(() => {
    const entry = registryRef.current.get(block.id);
    if (!entry) return;
    entry.blockTitle = block.title;
    entry.fileName = block.fileName;
    if (entry.snapshot.isPlaying) {
      onSessionSyncRef.current(block.id);
    }
  }, [block.id, block.title, block.fileName, registryRef]);

  const emit = useCallback(
    (entry: ChannelRegistryEntry, syncMediaSession = false) => {
      for (const fn of entry.listeners) {
        fn();
      }
      if (syncMediaSession) {
        onSessionSyncRef.current(entry.blockId);
      }
    },
    [],
  );

  const stopRaf = useCallback(() => {
    if (rafIdRef.current !== null) {
      window.cancelAnimationFrame(rafIdRef.current);
      rafIdRef.current = null;
    }
  }, []);

  const syncRaf = useCallback(
    (entry: ChannelRegistryEntry) => {
      stopRaf();
      const s = entry.snapshot;
      if (
        !s.isPlaying ||
        !s.loopEnabled ||
        s.loopA === null ||
        s.loopB === null ||
        (typeof document !== 'undefined' && document.visibilityState === 'hidden')
      ) {
        return;
      }

      let lastUiEmitMs = 0;

      const tick = (frameTs: number) => {
        const audio = entry.audioEl;
        if (!audio || audio.paused) {
          rafIdRef.current = null;
          return;
        }
        const { loopEnabled, loopA, loopB, duration } = entry.snapshot;
        const now = safeTime(audio.currentTime);
        if (loopEnabled && loopA !== null && loopB !== null) {
          const { a, b } = resolveEffectiveLoopBounds(loopA, loopB, duration || audio.duration);
          if (now >= b) {
            audio.currentTime = a;
            entry.snapshot = { ...entry.snapshot, currentTime: a };
            lastUiEmitMs = frameTs;
            emit(entry, true);
            rafIdRef.current = window.requestAnimationFrame(tick);
            return;
          }
        }
        if (frameTs - lastUiEmitMs >= RAF_UI_EMIT_INTERVAL_MS) {
          lastUiEmitMs = frameTs;
          entry.snapshot = { ...entry.snapshot, currentTime: now };
          emit(entry, false);
        }
        rafIdRef.current = window.requestAnimationFrame(tick);
      };

      rafIdRef.current = window.requestAnimationFrame(tick);
    },
    [stopRaf, emit],
  );

  const startPlayback = useCallback(async () => {
    const entry = ensureEntry();
    const audio = entry.audioEl;
    if (!audio || !entry.snapshot.url) return;

    audioCoordinator.notifyPlay(block.id);
    applyPitchPreservingRate(audio, entry.snapshot.playbackRate);

    const { loopEnabled, loopA, loopB, duration } = entry.snapshot;
    if (loopEnabled && loopA !== null && loopB !== null) {
      const { a, b } = resolveEffectiveLoopBounds(loopA, loopB, duration || audio.duration);
      const t = safeTime(audio.currentTime);
      if (t < a || t >= b) {
        audio.currentTime = a;
        entry.snapshot = { ...entry.snapshot, currentTime: a };
      }
    }

    try {
      await audio.play();
      const actuallyPlaying = !audio.paused && !audio.ended;
      entry.snapshot = { ...entry.snapshot, isPlaying: actuallyPlaying };
      if (actuallyPlaying) {
        syncRaf(entry);
      } else {
        stopRaf();
      }
      emit(entry, true);
    } catch {
      audioCoordinator.notifyPause(block.id);
      stopRaf();
      entry.snapshot = { ...entry.snapshot, isPlaying: false };
      emit(entry, true);
    }
  }, [block.id, ensureEntry, syncRaf, stopRaf, emit]);

  const pausePlayback = useCallback(() => {
    const entry = ensureEntry();
    const audio = entry.audioEl;
    if (audio && !audio.paused) {
      audio.pause();
    }
    audioCoordinator.notifyPause(block.id);
    stopRaf();
    entry.snapshot = { ...entry.snapshot, isPlaying: false };
    emit(entry, true);
  }, [block.id, ensureEntry, stopRaf, emit]);

  const togglePlayback = useCallback(async () => {
    const entry = ensureEntry();
    const audio = entry.audioEl;
    if (!audio || !entry.snapshot.url) return;
    if (!audio.paused) {
      pausePlayback();
    } else {
      await startPlayback();
    }
  }, [ensureEntry, pausePlayback, startPlayback]);

  // Attach live controls onto registry entry
  const controls = useMemo<AudioChannelControls>(
    () => ({
      togglePlay: togglePlayback,
      play: startPlayback,
      pause: pausePlayback,

      scrub: (nextVal: number) => {
        const entry = ensureEntry();
        const audio = entry.audioEl;
        const dur = safeTime(entry.snapshot.duration || audio?.duration || 0);
        const clamped = dur > 0 ? Math.min(dur, safeTime(nextVal)) : safeTime(nextVal);
        entry.snapshot = { ...entry.snapshot, currentTime: clamped };
        if (audio && entry.snapshot.metadataLoaded) {
          audio.currentTime = clamped;
        }
        emit(entry, true);
      },

      skipBy: (deltaSeconds: number) => {
        const entry = ensureEntry();
        const audio = entry.audioEl;
        const base = safeTime(audio?.currentTime ?? entry.snapshot.currentTime);
        const dur = safeTime(entry.snapshot.duration || audio?.duration || 0);
        const target = dur > 0 ? Math.min(dur, Math.max(0, base + deltaSeconds)) : Math.max(0, base + deltaSeconds);
        entry.snapshot = { ...entry.snapshot, currentTime: target };
        if (audio && entry.snapshot.metadataLoaded) {
          audio.currentTime = target;
        }
        emit(entry, true);
      },

      setSpeed: (rate: number) => {
        const entry = ensureEntry();
        const persisted = writeAudioSpeed(block.id, rate);
        entry.snapshot = { ...entry.snapshot, playbackRate: persisted };
        if (entry.audioEl) {
          applyPitchPreservingRate(entry.audioEl, persisted);
        }
        emit(entry, true);
      },

      setLoopA: () => {
        const entry = ensureEntry();
        const t = roundToTenth(entry.audioEl?.currentTime ?? entry.snapshot.currentTime);
        if (entry.snapshot.loopB !== null) {
          const [a, b] = normalizeLoopRange(t, entry.snapshot.loopB, entry.snapshot.duration);
          entry.snapshot = { ...entry.snapshot, loopA: a, loopB: b, activeLoopId: null };
        } else {
          entry.snapshot = { ...entry.snapshot, loopA: t, activeLoopId: null };
        }
        syncRaf(entry);
        emit(entry, false);
      },

      setLoopB: () => {
        const entry = ensureEntry();
        const t = roundToTenth(entry.audioEl?.currentTime ?? entry.snapshot.currentTime);
        if (entry.snapshot.loopA !== null) {
          const [a, b] = normalizeLoopRange(entry.snapshot.loopA, t, entry.snapshot.duration);
          entry.snapshot = { ...entry.snapshot, loopA: a, loopB: b, activeLoopId: null };
        } else {
          entry.snapshot = { ...entry.snapshot, loopB: t, activeLoopId: null };
        }
        syncRaf(entry);
        emit(entry, false);
      },

      nudgeLoopA: (deltaSeconds: number) => {
        const entry = ensureEntry();
        const dur = safeTime(entry.snapshot.duration);
        const curA = entry.snapshot.loopA ?? roundToTenth(entry.snapshot.currentTime);
        const nextA = roundToTenth(Math.max(0, dur > 0 ? Math.min(dur, curA + deltaSeconds) : curA + deltaSeconds));
        if (entry.snapshot.loopB !== null) {
          const [a, b] = normalizeLoopRange(nextA, entry.snapshot.loopB, dur);
          entry.snapshot = { ...entry.snapshot, loopA: a, loopB: b, activeLoopId: null };
        } else {
          entry.snapshot = { ...entry.snapshot, loopA: nextA, activeLoopId: null };
        }
        syncRaf(entry);
        emit(entry, false);
      },

      nudgeLoopB: (deltaSeconds: number) => {
        const entry = ensureEntry();
        const dur = safeTime(entry.snapshot.duration);
        const curB = entry.snapshot.loopB ?? roundToTenth(entry.snapshot.currentTime);
        const nextB = roundToTenth(Math.max(0, dur > 0 ? Math.min(dur, curB + deltaSeconds) : curB + deltaSeconds));
        if (entry.snapshot.loopA !== null) {
          const [a, b] = normalizeLoopRange(entry.snapshot.loopA, nextB, dur);
          entry.snapshot = { ...entry.snapshot, loopA: a, loopB: b, activeLoopId: null };
        } else {
          entry.snapshot = { ...entry.snapshot, loopB: nextB, activeLoopId: null };
        }
        syncRaf(entry);
        emit(entry, false);
      },

      toggleLoop: () => {
        const entry = ensureEntry();
        const { loopA, loopB, loopEnabled, duration } = entry.snapshot;
        if (loopA === null || loopB === null) return;
        const nextEnabled = !loopEnabled;
        let nextTime = entry.snapshot.currentTime;
        if (nextEnabled && entry.audioEl) {
          const { a, b } = resolveEffectiveLoopBounds(loopA, loopB, duration || entry.audioEl.duration);
          const t = safeTime(entry.audioEl.currentTime);
          if (t < a || t >= b) {
            entry.audioEl.currentTime = a;
            nextTime = a;
          }
        }
        entry.snapshot = {
          ...entry.snapshot,
          loopEnabled: nextEnabled,
          activeLoopId: nextEnabled ? entry.snapshot.activeLoopId : null,
          currentTime: nextTime,
        };
        syncRaf(entry);
        emit(entry, true);
      },

      clearLoop: () => {
        const entry = ensureEntry();
        entry.snapshot = {
          ...entry.snapshot,
          loopA: null,
          loopB: null,
          loopEnabled: false,
          activeLoopId: null,
        };
        stopRaf();
        emit(entry, false);
      },

      activateSavedLoop: async (loop: SavedAudioLoop) => {
        const entry = ensureEntry();
        const dur = safeTime(entry.snapshot.duration || entry.audioEl?.duration || 0);
        const { a, b } = resolveEffectiveLoopBounds(loop.start, loop.end, dur);
        entry.snapshot = {
          ...entry.snapshot,
          loopA: loop.start,
          loopB: loop.end,
          loopEnabled: true,
          activeLoopId: loop.id,
          currentTime: a,
        };
        if (entry.audioEl && (entry.snapshot.metadataLoaded || dur > 0)) {
          entry.audioEl.currentTime = a;
        }
        // Keep markers accurate even if dur wasn't loaded yet
        if (b <= a && entry.audioEl && dur > 0) {
          entry.audioEl.currentTime = 0;
        }
        emit(entry, true);
        await startPlayback();
      },

      disarmLoopKeepPlaying: () => {
        const entry = ensureEntry();
        entry.snapshot = {
          ...entry.snapshot,
          loopEnabled: false,
          activeLoopId: null,
        };
        stopRaf();
        emit(entry, false);
      },
    }),
    [block.id, ensureEntry, emit, startPlayback, pausePlayback, togglePlayback, syncRaf, stopRaf],
  );

  // Sync controls + media hook state into entry (NEVER resets playback on syncStatus change!)
  const entry = ensureEntry();
  entry.controls = controls;

  useEffect(() => {
    const ch = ensureEntry();
    const urlChanged = ch.snapshot.url !== url;
    ch.snapshot = {
      ...ch.snapshot,
      url,
      mediaMeta,
      blobExists,
      loading,
      error,
      ...(urlChanged
        ? {
            codecError: false,
            metadataLoaded: false,
            duration: 0,
            currentTime: 0,
            isPlaying: false,
          }
        : {}),
    };
    emit(ch, false);
  }, [url, mediaMeta, blobExists, loading, error, ensureEntry, emit]);

  // Register on AudioCoordinator 'media' channel by raw block.id
  useEffect(() => {
    const ch = ensureEntry();
    return audioCoordinator.register(
      block.id,
      () => {
        if (ch.audioEl && !ch.audioEl.paused) {
          ch.audioEl.pause();
        }
        stopRaf();
        ch.snapshot = { ...ch.snapshot, isPlaying: false };
        emit(ch, true);
      },
      'media',
      () => togglePlayback(),
    );
  }, [block.id, ensureEntry, stopRaf, emit, togglePlayback]);

  // Hybrid rAF visibility handler: pause rAF in background (timeupdate takes over), resume on visible
  useEffect(() => {
    const onVisChange = () => {
      const ch = registryRef.current.get(block.id);
      if (!ch) return;
      if (document.visibilityState === 'hidden') {
        stopRaf();
      } else {
        syncRaf(ch);
      }
    };
    document.addEventListener('visibilitychange', onVisChange);
    return () => document.removeEventListener('visibilitychange', onVisChange);
  }, [block.id, registryRef, stopRaf, syncRaf]);

  // Cleanup on block removal or song switch
  useEffect(() => {
    const registry = registryRef.current;
    return () => {
      stopRaf();
      const ch = registry.get(block.id);
      if (ch?.audioEl && !ch.audioEl.paused) {
        try {
          ch.audioEl.pause();
        } catch {
          // Ignore pause error on teardown
        }
      }
      registry.delete(block.id);
    };
  }, [block.id, registryRef, stopRaf]);

  const setAudioNode = useCallback(
    (node: HTMLAudioElement | null) => {
      audioRef.current = node;
      const ch = ensureEntry();
      ch.audioEl = node;
    },
    [ensureEntry],
  );

  return (
    <audio
      ref={setAudioNode}
      src={url ?? undefined}
      preload="metadata"
      data-pooled-audio-block={block.id}
      onLoadedMetadata={(e) => {
        const audio = e.currentTarget;
        const ch = ensureEntry();
        const dur =
          Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : 0;
        applyPitchPreservingRate(audio, ch.snapshot.playbackRate);
        ch.snapshot = {
          ...ch.snapshot,
          duration: dur,
          metadataLoaded: dur > 0,
          codecError: false,
        };
        emit(ch, true);
      }}
      onDurationChange={(e) => {
        const audio = e.currentTarget;
        const ch = ensureEntry();
        if (Number.isFinite(audio.duration) && audio.duration > 0) {
          ch.snapshot = {
            ...ch.snapshot,
            duration: audio.duration,
            metadataLoaded: true,
          };
          emit(ch, true);
        }
      }}
      onPlay={() => {
        const ch = ensureEntry();
        audioCoordinator.notifyPlay(block.id);
        ch.snapshot = { ...ch.snapshot, isPlaying: true };
        syncRaf(ch);
        emit(ch, true);
      }}
      onPlaying={() => {
        const ch = ensureEntry();
        audioCoordinator.notifyPlay(block.id);
        ch.snapshot = { ...ch.snapshot, isPlaying: true };
        syncRaf(ch);
        emit(ch, true);
      }}
      onPause={() => {
        const ch = ensureEntry();
        audioCoordinator.notifyPause(block.id);
        stopRaf();
        ch.snapshot = { ...ch.snapshot, isPlaying: false };
        emit(ch, true);
      }}
      onTimeUpdate={(e) => {
        const audio = e.currentTarget;
        const ch = ensureEntry();
        const t = safeTime(audio.currentTime);
        const actuallyPlaying = !audio.paused && !audio.ended;
        const { loopEnabled, loopA, loopB, duration } = ch.snapshot;
        if (loopEnabled && loopA !== null && loopB !== null) {
          const { a, b } = resolveEffectiveLoopBounds(loopA, loopB, duration || audio.duration);
          if (t >= b) {
            audio.currentTime = a;
            ch.snapshot = { ...ch.snapshot, currentTime: a, isPlaying: actuallyPlaying };
            emit(ch, true);
            return;
          }
        }
        ch.snapshot = { ...ch.snapshot, currentTime: t, isPlaying: actuallyPlaying };
        emit(ch, false);
      }}
      onEnded={(e) => {
        const audio = e.currentTarget;
        const ch = ensureEntry();
        const { loopEnabled, loopA, loopB, playbackRate, duration } = ch.snapshot;
        if (loopEnabled && loopA !== null && loopB !== null) {
          const { a } = resolveEffectiveLoopBounds(loopA, loopB, duration || audio.duration);
          audio.currentTime = a;
          ch.snapshot = { ...ch.snapshot, currentTime: a };
          applyPitchPreservingRate(audio, playbackRate);
          emit(ch, true);
          void audio.play().catch(() => {
            ch.snapshot = { ...ch.snapshot, isPlaying: false };
            emit(ch, true);
          });
          return;
        }
        audioCoordinator.notifyPause(block.id);
        stopRaf();
        ch.snapshot = { ...ch.snapshot, isPlaying: false };
        emit(ch, true);
      }}
      onError={() => {
        if (!url) return;
        const ch = ensureEntry();
        audioCoordinator.notifyPause(block.id);
        stopRaf();
        ch.snapshot = { ...ch.snapshot, isPlaying: false, codecError: true };
        emit(ch, true);
      }}
    />
  );
}

/**
 * Stable Song-scoped `<audio>` DOM pool.
 * Keeps each AudioBlock's `<audio>` element, single `useMediaObjectUrl` handle,
 * hybrid rAF + timeupdate A-B loop timer, persisted speed, and MediaSession alive
 * in a stable host inside SongPage so moving an AudioBlock between
 * Inline <-> Side Reader <-> Fullscreen <-> Dual Split <-> Swap causes ZERO stutter.
 */
export function SongAudioPoolProvider({
  song,
  itemId = null,
  songCoverUrl = null,
  children,
}: {
  song: Song;
  itemId?: string | null;
  songCoverUrl?: string | null;
  children: ReactNode;
}) {
  const registryRef = useRef<Map<string, ChannelRegistryEntry>>(new Map());
  const [activeMediaSessionBlockId, setActiveMediaSessionBlockId] = useState<string | null>(null);
  const [sessionTick, setSessionTick] = useState(0);

  // Song-scoped 5-second Undo state for deleted SavedAudioLoop items (survives Inline <-> Pop-Out)
  const [pendingLoopUndo, setPendingLoopUndo] = useState<PendingLoopUndoSnapshot | null>(null);
  const loopUndoTimerRef = useRef<number | null>(null);
  const pendingLoopUndoRef = useRef<PendingLoopUndoSnapshot | null>(null);
  pendingLoopUndoRef.current = pendingLoopUndo;

  const clearLoopUndoTimer = useCallback(() => {
    if (loopUndoTimerRef.current !== null) {
      window.clearTimeout(loopUndoTimerRef.current);
      loopUndoTimerRef.current = null;
    }
  }, []);

  const dismissLoopUndo = useCallback(() => {
    clearLoopUndoTimer();
    setPendingLoopUndo(null);
  }, [clearLoopUndoTimer]);

  const recordDeletedLoopUndo = useCallback(
    (snap: PendingLoopUndoSnapshot) => {
      clearLoopUndoTimer();
      setPendingLoopUndo(snap);
      loopUndoTimerRef.current = window.setTimeout(() => {
        loopUndoTimerRef.current = null;
        setPendingLoopUndo(null);
      }, LOOP_UNDO_TIMEOUT_MS);
    },
    [clearLoopUndoTimer],
  );

  const undoDeletedLoop = useCallback(async () => {
    const snap = pendingLoopUndoRef.current;
    if (!snap) return;
    clearLoopUndoTimer();
    setPendingLoopUndo(null);

    await mutateSongBlockLoops(snap.songId, snap.blockId, (existing) => {
      if (existing.some((l) => l.id === snap.loop.id)) return existing;
      const clampedIdx = Math.max(0, Math.min(snap.index, existing.length));
      const nextLoops = existing.slice();
      nextLoops.splice(clampedIdx, 0, snap.loop);
      return nextLoops;
    });
  }, [clearLoopUndoTimer]);

  useEffect(() => {
    return () => {
      clearLoopUndoTimer();
    };
  }, [song.id, clearLoopUndoTimer]);

  // Reset active audio loop state, pause channels, dismiss undo, and clear MediaSession
  // cleanly on [song.id, itemId] changes (including duplicate song items in a setlist)
  // while leaving the Metronome ('click') channel running uninterrupted.
  const prevScopeRef = useRef<{ songId: string; itemId: string | null }>({
    songId: song.id,
    itemId,
  });
  useEffect(() => {
    const prev = prevScopeRef.current;
    if (prev.songId === song.id && prev.itemId === itemId) return;
    prevScopeRef.current = { songId: song.id, itemId };

    for (const ch of registryRef.current.values()) {
      ch.controls.pause();
      ch.controls.clearLoop();
    }
    dismissLoopUndo();
    setActiveMediaSessionBlockId(null);
  }, [song.id, itemId, dismissLoopUndo]);

  const audioBlocks = useMemo(
    () => song.blocks.filter((b): b is AudioBlock => isAudioBlock(b)),
    [song.blocks],
  );

  // Track which AudioBlock owns MediaSession; release if a non-audio source (e.g. ScoreBlock) claims 'media'
  useEffect(() => {
    return audioCoordinator.subscribe((evt) => {
      if (evt.channel !== 'media') return;
      if (evt.type === 'play') {
        if (registryRef.current.has(evt.id)) {
          setActiveMediaSessionBlockId(evt.id);
          setSessionTick((n) => n + 1);
        } else {
          setActiveMediaSessionBlockId(null);
        }
      } else if (evt.type === 'pause') {
        setSessionTick((n) => n + 1);
      }
    });
  }, []);

  const handleSessionSync = useCallback((blockId: string) => {
    setActiveMediaSessionBlockId((prev) => {
      const ch = registryRef.current.get(blockId);
      if (ch?.snapshot.isPlaying) return blockId;
      return prev === blockId ? blockId : prev;
    });
    setSessionTick((n) => n + 1);
  }, []);

  // Build MediaSession snapshot for active AudioBlock
  const activeSessionState = useMemo<ActiveAudioMediaSessionState | null>(() => {
    void sessionTick;
    if (!activeMediaSessionBlockId) return null;
    const ch = registryRef.current.get(activeMediaSessionBlockId);
    if (!ch || !ch.snapshot.url) return null;
    return {
      songId: song.id,
      songTitle: song.title,
      artist: song.metadata.artist,
      trackLabel: ch.blockTitle.trim() || ch.fileName || 'Practice Audio',
      coverUrl: songCoverUrl,
      isPlaying: ch.snapshot.isPlaying,
      duration: ch.snapshot.duration,
      currentTime: ch.snapshot.currentTime,
      playbackRate: ch.snapshot.playbackRate,
    };
  }, [activeMediaSessionBlockId, sessionTick, song.id, song.title, song.metadata.artist, songCoverUrl]);

  const mediaSessionHandlers = useMemo(
    () => ({
      onPlay: () => {
        if (!activeMediaSessionBlockId) return;
        const ch = registryRef.current.get(activeMediaSessionBlockId);
        void ch?.controls.play();
      },
      onPause: () => {
        if (!activeMediaSessionBlockId) return;
        const ch = registryRef.current.get(activeMediaSessionBlockId);
        ch?.controls.pause();
      },
      onSeekBackward: (offset: number) => {
        if (!activeMediaSessionBlockId) return;
        const ch = registryRef.current.get(activeMediaSessionBlockId);
        ch?.controls.skipBy(-offset);
      },
      onSeekForward: (offset: number) => {
        if (!activeMediaSessionBlockId) return;
        const ch = registryRef.current.get(activeMediaSessionBlockId);
        ch?.controls.skipBy(offset);
      },
      onSeekTo: (seconds: number) => {
        if (!activeMediaSessionBlockId) return;
        const ch = registryRef.current.get(activeMediaSessionBlockId);
        ch?.controls.scrub(seconds);
      },
    }),
    [activeMediaSessionBlockId],
  );

  useAudioMediaSession(activeSessionState, mediaSessionHandlers);

  const getSnapshot = useCallback((blockId: string): AudioChannelSnapshot | null => {
    const ch = registryRef.current.get(blockId);
    if (!ch) return null;
    if (ch.audioEl) {
      const actuallyPlaying = !ch.audioEl.paused && !ch.audioEl.ended;
      if (ch.snapshot.isPlaying !== actuallyPlaying) {
        ch.snapshot = { ...ch.snapshot, isPlaying: actuallyPlaying };
      }
    }
    return { ...ch.snapshot };
  }, []);

  const subscribe = useCallback((blockId: string, listener: () => void) => {
    let ch = registryRef.current.get(blockId);
    if (!ch) {
      ch = {
        blockId,
        blockTitle: '',
        fileName: '',
        audioEl: null,
        snapshot: createInitialSnapshot(blockId),
        listeners: new Set(),
        controls: NOOP_CONTROLS,
      };
      registryRef.current.set(blockId, ch);
    }
    ch.listeners.add(listener);
    return () => {
      ch?.listeners.delete(listener);
    };
  }, []);

  const getControls = useCallback((blockId: string): AudioChannelControls => {
    return {
      togglePlay: () =>
        registryRef.current.get(blockId)?.controls.togglePlay() ?? Promise.resolve(),
      play: () => registryRef.current.get(blockId)?.controls.play() ?? Promise.resolve(),
      pause: () => registryRef.current.get(blockId)?.controls.pause(),
      scrub: (s) => registryRef.current.get(blockId)?.controls.scrub(s),
      skipBy: (d) => registryRef.current.get(blockId)?.controls.skipBy(d),
      setSpeed: (r) => registryRef.current.get(blockId)?.controls.setSpeed(r),
      setLoopA: () => registryRef.current.get(blockId)?.controls.setLoopA(),
      setLoopB: () => registryRef.current.get(blockId)?.controls.setLoopB(),
      nudgeLoopA: (d) => registryRef.current.get(blockId)?.controls.nudgeLoopA(d),
      nudgeLoopB: (d) => registryRef.current.get(blockId)?.controls.nudgeLoopB(d),
      toggleLoop: () => registryRef.current.get(blockId)?.controls.toggleLoop(),
      clearLoop: () => registryRef.current.get(blockId)?.controls.clearLoop(),
      activateSavedLoop: (loop) =>
        registryRef.current.get(blockId)?.controls.activateSavedLoop(loop) ?? Promise.resolve(),
      disarmLoopKeepPlaying: () =>
        registryRef.current.get(blockId)?.controls.disarmLoopKeepPlaying(),
    };
  }, []);

  const disposeChannel = useCallback((blockId: string) => {
    const ch = registryRef.current.get(blockId);
    if (!ch) return;
    ch.controls.pause();
  }, []);

  const value = useMemo<SongAudioPoolContextValue>(
    () => ({
      getSnapshot,
      subscribe,
      getControls,
      disposeChannel,
      pendingLoopUndo,
      recordDeletedLoopUndo,
      undoDeletedLoop,
      dismissLoopUndo,
    }),
    [
      getSnapshot,
      subscribe,
      getControls,
      disposeChannel,
      pendingLoopUndo,
      recordDeletedLoopUndo,
      undoDeletedLoop,
      dismissLoopUndo,
    ],
  );

  return (
    <SongAudioPoolContext.Provider value={value}>
      {/* Stable visually-hidden DOM host keeping active <audio> elements mounted across Pop-Out transitions */}
      <div
        aria-hidden="true"
        className="pointer-events-none fixed left-0 top-0 h-0 w-0 overflow-hidden opacity-0"
      >
        {audioBlocks.map((block) => (
          <AudioPoolChannelHost
            key={block.id}
            block={block}
            registryRef={registryRef}
            onSessionSync={handleSessionSync}
          />
        ))}
      </div>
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

export function useSongAudioChannel(blockId: string): {
  snapshot: AudioChannelSnapshot;
  controls: AudioChannelControls;
} {
  const { getSnapshot, subscribe, getControls } = useSongAudioPool();
  const [snapshot, setSnapshot] = useState<AudioChannelSnapshot>(
    () => getSnapshot(blockId) ?? createInitialSnapshot(blockId),
  );

  useEffect(() => {
    let mounted = true;
    const sync = () => {
      if (!mounted) return;
      const next = getSnapshot(blockId);
      if (next) setSnapshot(next);
    };
    const unsubscribe = subscribe(blockId, sync);
    sync();
    return () => {
      mounted = false;
      unsubscribe();
    };
  }, [blockId, getSnapshot, subscribe]);

  const controls = useMemo(() => getControls(blockId), [blockId, getControls]);

  return { snapshot, controls };
}
