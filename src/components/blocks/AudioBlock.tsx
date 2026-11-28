import { useCallback, useEffect, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { Pause, Play, Repeat, RotateCcw } from 'lucide-react';
import { db } from '../../db';
import type { SongBlock } from '../../db/schema';
import {
  formatFileSize,
  getMediaObjectUrl,
  type MediaObjectUrlHandle,
} from '../../db/media';
import { audioCoordinator } from '../../utils/audioCoordinator';
import { LargeMediaDownloadCard } from './LargeMediaDownloadCard';

interface AudioBlockProps {
  block: SongBlock;
}

const SPEED_PRESETS = [0.5, 0.6, 0.75, 0.85, 1.0, 1.1, 1.25] as const;
const MIN_LOOP_SPAN_SECONDS = 0.5;

function safeTime(val: number): number {
  return Number.isFinite(val) && val >= 0 ? val : 0;
}

function formatAudioTime(seconds: number): string {
  const s = safeTime(seconds);
  const mins = Math.floor(s / 60);
  const secs = Math.floor(s % 60);
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

function formatPreciseTime(seconds: number): string {
  const s = safeTime(seconds);
  const mins = Math.floor(s / 60);
  const secs = s % 60;
  return `${mins}:${secs < 10 ? '0' : ''}${secs.toFixed(1)}`;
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

/**
 * Normalizes A-B loop bounds:
 * - Auto-swaps if B < A
 * - Enforces >= 0.5s minimum span whenever track duration permits
 */
export function normalizeLoopRange(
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

export function AudioBlock({ block }: AudioBlockProps) {
  const mediaMeta = useLiveQuery(
    () => (block.mediaId ? db.mediaMeta.get(block.mediaId) : undefined),
    [block.mediaId],
  );
  const isRemoteOnly = Boolean(
    mediaMeta &&
      (mediaMeta.syncStatus === 'skipped-large' || mediaMeta.syncStatus === 'remote-only'),
  );

  const [mediaHandle, setMediaHandle] = useState<MediaObjectUrlHandle | null>(null);
  const [loading, setLoading] = useState(Boolean(block.mediaId));
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [isPlaying, setIsPlaying] = useState(false);
  const [metadataLoaded, setMetadataLoaded] = useState(false);
  const [duration, setDuration] = useState(0);
  const [currentTime, setCurrentTime] = useState(0);
  const [playbackRate, setPlaybackRate] = useState<number>(1.0);

  const [loopA, setLoopA] = useState<number | null>(null);
  const [loopB, setLoopB] = useState<number | null>(null);
  const [loopEnabled, setLoopEnabled] = useState(false);

  const audioRef = useRef<HTMLAudioElement>(null);
  const rafIdRef = useRef<number | null>(null);
  const playbackRateRef = useRef<number>(1.0);
  const loopARef = useRef<number | null>(null);
  const loopBRef = useRef<number | null>(null);
  const loopEnabledRef = useRef<boolean>(false);

  playbackRateRef.current = playbackRate;
  loopARef.current = loopA;
  loopBRef.current = loopB;
  loopEnabledRef.current = loopEnabled;

  // Load media Object URL from Dexie and revoke strictly on unmount / mediaId change
  useEffect(() => {
    let active = true;
    let currentHandle: MediaObjectUrlHandle | null = null;

    setLoading(true);
    setErrorMsg(null);
    setIsPlaying(false);
    setMetadataLoaded(false);
    setDuration(0);
    setCurrentTime(0);
    setLoopA(null);
    setLoopB(null);
    setLoopEnabled(false);

    if (!block.mediaId || isRemoteOnly) {
      setMediaHandle(null);
      setLoading(false);
      setErrorMsg(block.mediaId ? null : 'No audio file attached.');
      return;
    }

    void getMediaObjectUrl(block.mediaId).then((handle) => {
      if (!active) {
        handle?.revoke();
        return;
      }
      if (!handle) {
        setMediaHandle(null);
        setErrorMsg('Audio data not found in local IndexedDB storage.');
        setLoading(false);
        return;
      }
      currentHandle = handle;
      setMediaHandle(handle);
      setLoading(false);
    });

    return () => {
      active = false;
      currentHandle?.revoke();
    };
  }, [block.mediaId, isRemoteOnly, mediaMeta?.syncStatus]);

  // Register with app-wide AudioCoordinator so only one track plays at a time
  useEffect(() => {
    const unregister = audioCoordinator.register(block.id, () => {
      const audio = audioRef.current;
      if (audio && !audio.paused) {
        audio.pause();
      }
      setIsPlaying(false);
    });

    return () => {
      const audio = audioRef.current;
      if (audio && !audio.paused) {
        audio.pause();
      }
      unregister();
    };
  }, [block.id]);

  // MANDATORY rAF tight polling loop for accurate A-B looping (no 250ms timeupdate overshoot)
  useEffect(() => {
    if (rafIdRef.current !== null) {
      window.cancelAnimationFrame(rafIdRef.current);
      rafIdRef.current = null;
    }

    if (!isPlaying || !loopEnabled || loopA === null || loopB === null) {
      return;
    }

    const tick = () => {
      const audio = audioRef.current;
      if (!audio || audio.paused) {
        rafIdRef.current = null;
        return;
      }
      const a = loopARef.current;
      const b = loopBRef.current;
      const now = safeTime(audio.currentTime);

      if (loopEnabledRef.current && a !== null && b !== null && now >= b) {
        audio.currentTime = a;
        setCurrentTime(a);
      } else {
        setCurrentTime(now);
      }

      rafIdRef.current = window.requestAnimationFrame(tick);
    };

    rafIdRef.current = window.requestAnimationFrame(tick);

    return () => {
      if (rafIdRef.current !== null) {
        window.cancelAnimationFrame(rafIdRef.current);
        rafIdRef.current = null;
      }
    };
  }, [isPlaying, loopEnabled, loopA, loopB]);

  const togglePlay = useCallback(async () => {
    const audio = audioRef.current;
    if (!audio || !mediaHandle) return;

    if (!audio.paused) {
      audio.pause();
      return;
    }

    audioCoordinator.notifyPlay(block.id);
    applyPitchPreservingRate(audio, playbackRateRef.current);

    if (
      loopEnabledRef.current &&
      loopARef.current !== null &&
      loopBRef.current !== null
    ) {
      const t = safeTime(audio.currentTime);
      if (t < loopARef.current || t >= loopBRef.current) {
        audio.currentTime = loopARef.current;
        setCurrentTime(loopARef.current);
      }
    }

    try {
      await audio.play();
    } catch {
      setIsPlaying(false);
    }
  }, [block.id, mediaHandle]);

  const handleSpeedSelect = (rate: number) => {
    setPlaybackRate(rate);
    const audio = audioRef.current;
    if (audio) {
      applyPitchPreservingRate(audio, rate);
    }
  };

  const handleScrub = (nextVal: number) => {
    const audio = audioRef.current;
    const clamped = Math.min(duration, safeTime(nextVal));
    setCurrentTime(clamped);
    if (audio && metadataLoaded) {
      audio.currentTime = clamped;
    }
  };

  const handleSetA = () => {
    const audio = audioRef.current;
    const t = safeTime(audio ? audio.currentTime : currentTime);
    if (loopB !== null) {
      const [a, b] = normalizeLoopRange(t, loopB, duration);
      setLoopA(a);
      setLoopB(b);
    } else {
      setLoopA(t);
    }
  };

  const handleSetB = () => {
    const audio = audioRef.current;
    const t = safeTime(audio ? audio.currentTime : currentTime);
    if (loopA !== null) {
      const [a, b] = normalizeLoopRange(loopA, t, duration);
      setLoopA(a);
      setLoopB(b);
    } else {
      setLoopB(t);
    }
  };

  const handleToggleLoop = () => {
    if (loopA === null || loopB === null) return;
    const nextEnabled = !loopEnabled;
    setLoopEnabled(nextEnabled);

    if (nextEnabled && audioRef.current) {
      const t = safeTime(audioRef.current.currentTime);
      if (t < loopA || t >= loopB) {
        audioRef.current.currentTime = loopA;
        setCurrentTime(loopA);
      }
    }
  };

  const handleClearLoop = () => {
    setLoopA(null);
    setLoopB(null);
    setLoopEnabled(false);
  };

  const fileName = mediaHandle?.meta.fileName ?? block.fileName ?? 'Audio Track';
  const fileSize = mediaHandle?.meta.size ?? block.fileSize;
  const safeDuration = duration > 0 && Number.isFinite(duration) ? duration : 0;
  const progressPct =
    safeDuration > 0 ? Math.min(100, Math.max(0, (currentTime / safeDuration) * 100)) : 0;

  const loopRangeStyle =
    safeDuration > 0 && loopA !== null && loopB !== null
      ? {
          left: `${Math.min(100, Math.max(0, (loopA / safeDuration) * 100))}%`,
          width: `${Math.min(100, Math.max(0.5, ((loopB - loopA) / safeDuration) * 100))}%`,
        }
      : null;

  const markerAPct =
    safeDuration > 0 && loopA !== null
      ? Math.min(100, Math.max(0, (loopA / safeDuration) * 100))
      : null;
  const markerBPct =
    safeDuration > 0 && loopB !== null
      ? Math.min(100, Math.max(0, (loopB / safeDuration) * 100))
      : null;

  if (isRemoteOnly && mediaMeta) {
    return <LargeMediaDownloadCard mediaMeta={mediaMeta} />;
  }

  if (loading) {
    return (
      <div className="rounded-lg border border-zinc-800 bg-[#09090b] px-4 py-5 text-xs text-zinc-500">
        Loading audio from IndexedDB…
      </div>
    );
  }

  if (errorMsg || !mediaHandle) {
    return (
      <div className="rounded-lg border border-zinc-800 bg-[#09090b] px-4 py-4 text-xs text-zinc-400">
        {errorMsg ?? 'Unable to load audio track.'}
      </div>
    );
  }

  return (
    <div className="space-y-3 rounded-lg border border-zinc-800/90 bg-[#09090b] p-3.5">
      {/* Hidden native audio element wired strictly to MediaBlob ObjectURL */}
      <audio
        ref={audioRef}
        src={mediaHandle.url}
        preload="metadata"
        onLoadedMetadata={(e) => {
          const audio = e.currentTarget;
          const dur = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : 0;
          setDuration(dur);
          setMetadataLoaded(dur > 0);
          applyPitchPreservingRate(audio, playbackRateRef.current);
        }}
        onDurationChange={(e) => {
          const audio = e.currentTarget;
          if (Number.isFinite(audio.duration) && audio.duration > 0) {
            setDuration(audio.duration);
            setMetadataLoaded(true);
          }
        }}
        onPlay={() => {
          audioCoordinator.notifyPlay(block.id);
          setIsPlaying(true);
        }}
        onPause={() => {
          audioCoordinator.notifyPause(block.id);
          setIsPlaying(false);
        }}
        onTimeUpdate={(e) => {
          // Background-tab fallback for A-B loop & standard playback time readout
          const audio = e.currentTarget;
          const t = safeTime(audio.currentTime);
          if (
            loopEnabledRef.current &&
            loopARef.current !== null &&
            loopBRef.current !== null &&
            t >= loopBRef.current
          ) {
            audio.currentTime = loopARef.current;
            setCurrentTime(loopARef.current);
            return;
          }
          setCurrentTime(t);
        }}
        onEnded={(e) => {
          const audio = e.currentTarget;
          if (
            loopEnabledRef.current &&
            loopARef.current !== null &&
            loopBRef.current !== null
          ) {
            audio.currentTime = loopARef.current;
            setCurrentTime(loopARef.current);
            applyPitchPreservingRate(audio, playbackRateRef.current);
            void audio.play().catch(() => setIsPlaying(false));
            return;
          }
          audioCoordinator.notifyPause(block.id);
          setIsPlaying(false);
        }}
      />

      {/* Top Transport Row: Play/Pause + Track Name + Time Readout */}
      <div className="flex items-center gap-3">
        <button
          type="button"
          onClick={() => void togglePlay()}
          aria-label={isPlaying ? 'Pause audio' : 'Play audio'}
          className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-full transition-colors ${
            isPlaying
              ? 'bg-amber-500 text-zinc-950 hover:bg-amber-400'
              : 'bg-emerald-500 text-zinc-950 hover:bg-emerald-400'
          }`}
        >
          {isPlaying ? (
            <Pause className="h-4 w-4 fill-current" />
          ) : (
            <Play className="ml-0.5 h-4 w-4 fill-current" />
          )}
        </button>

        <div className="min-w-0 flex-1">
          <div className="flex items-center justify-between gap-2">
            <span className="truncate text-xs font-medium text-zinc-200">{fileName}</span>
            <span className="shrink-0 font-mono text-xs text-zinc-300 tabular-nums">
              {formatAudioTime(currentTime)} / {formatAudioTime(safeDuration)}
            </span>
          </div>
          <div className="mt-0.5 flex items-center gap-2 text-[10.5px] text-zinc-500">
            <span className="uppercase">{mediaHandle.meta.ext || 'audio'}</span>
            {fileSize !== undefined && (
              <span className="tabular-nums">{formatFileSize(fileSize)}</span>
            )}
            <span className="text-zinc-600">·</span>
            <span className="tabular-nums">{playbackRate}x pitch-locked</span>
          </div>
        </div>
      </div>

      {/* Scrubbable Timeline Slider with Highlighted [A–B] Range Overlay */}
      <div className="relative flex h-7 items-center">
        {/* Track Background */}
        <div className="pointer-events-none relative h-2 w-full overflow-hidden rounded-full bg-zinc-800">
          {/* Played Fill */}
          <div
            className="absolute inset-y-0 left-0 bg-emerald-500/70"
            style={{ width: `${progressPct}%` }}
          />
          {/* Highlighted [A–B] Loop Range Overlay */}
          {loopRangeStyle && (
            <div
              data-testid="audio-ab-range-overlay"
              className={`absolute inset-y-0 border-x border-amber-400 ${
                loopEnabled ? 'bg-amber-400/45' : 'bg-amber-400/20'
              }`}
              style={loopRangeStyle}
            />
          )}
          {/* Single A or B Marker Ticks */}
          {markerAPct !== null && (
            <div
              className="absolute inset-y-0 w-0.5 bg-amber-300"
              style={{ left: `${markerAPct}%` }}
            />
          )}
          {markerBPct !== null && (
            <div
              className="absolute inset-y-0 w-0.5 bg-amber-300"
              style={{ left: `${markerBPct}%` }}
            />
          )}
        </div>

        <input
          type="range"
          min={0}
          max={safeDuration > 0 ? safeDuration : 1}
          step={0.01}
          value={safeDuration > 0 ? Math.min(currentTime, safeDuration) : 0}
          disabled={!metadataLoaded}
          onChange={(e) => handleScrub(Number(e.target.value))}
          aria-label="Audio timeline scrubber"
          className="absolute inset-0 h-full w-full cursor-pointer opacity-0 disabled:cursor-not-allowed max-md:text-base"
        />

        {/* Visual Thumb */}
        <div
          className="pointer-events-none absolute top-1/2 h-3.5 w-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-zinc-950 bg-zinc-100 shadow"
          style={{ left: `${progressPct}%` }}
        />
      </div>

      {/* Speed Control Presets */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-zinc-800/70 pt-2.5">
        <div className="flex flex-wrap items-center gap-1">
          <span className="mr-1 text-[10.5px] font-medium uppercase tracking-wider text-zinc-500">
            Speed
          </span>
          {SPEED_PRESETS.map((rate) => {
            const active = playbackRate === rate;
            return (
              <button
                key={rate}
                type="button"
                onClick={() => handleSpeedSelect(rate)}
                aria-pressed={active}
                className={`rounded px-2 py-1 text-[11px] font-medium tabular-nums transition-colors ${
                  active
                    ? 'bg-amber-500/20 text-amber-300 ring-1 ring-amber-500/50'
                    : 'bg-[#18181b] text-zinc-400 ring-1 ring-zinc-800 hover:bg-zinc-800 hover:text-zinc-200'
                }`}
              >
                {rate}x
              </button>
            );
          })}
        </div>
      </div>

      {/* A-B Looping Controls */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-zinc-800/70 pt-2.5">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="mr-0.5 text-[10.5px] font-medium uppercase tracking-wider text-zinc-500">
            A-B Loop
          </span>

          <button
            type="button"
            onClick={handleSetA}
            disabled={!metadataLoaded}
            className="rounded-md bg-[#18181b] px-2.5 py-1 text-xs font-medium text-zinc-200 ring-1 ring-zinc-800 transition-colors hover:bg-zinc-800 disabled:opacity-40"
          >
            Set A{loopA !== null ? ` (${formatPreciseTime(loopA)})` : ''}
          </button>

          <button
            type="button"
            onClick={handleSetB}
            disabled={!metadataLoaded}
            className="rounded-md bg-[#18181b] px-2.5 py-1 text-xs font-medium text-zinc-200 ring-1 ring-zinc-800 transition-colors hover:bg-zinc-800 disabled:opacity-40"
          >
            Set B{loopB !== null ? ` (${formatPreciseTime(loopB)})` : ''}
          </button>

          <button
            type="button"
            onClick={handleToggleLoop}
            disabled={loopA === null || loopB === null}
            aria-pressed={loopEnabled}
            className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${
              loopEnabled
                ? 'bg-amber-500 text-zinc-950 hover:bg-amber-400'
                : 'bg-[#18181b] text-zinc-300 ring-1 ring-zinc-800 hover:bg-zinc-800'
            }`}
          >
            <Repeat className="h-3.5 w-3.5" />
            <span>{loopEnabled ? 'Loop ON' : 'Loop OFF'}</span>
          </button>

          {(loopA !== null || loopB !== null) && (
            <button
              type="button"
              onClick={handleClearLoop}
              className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs text-zinc-400 transition-colors hover:bg-zinc-800 hover:text-zinc-200"
            >
              <RotateCcw className="h-3 w-3" />
              <span>Clear</span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
