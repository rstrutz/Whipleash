import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import {
  AlertCircle,
  ChevronDown,
  Download,
  Pause,
  Play,
  RotateCcw,
  RotateCw,
} from 'lucide-react';
import type { AudioBlock as AudioBlockType, SavedAudioLoop, Song } from '../../db/schema';
import { mutateSongBlockLoops } from '../../db/mutations';
import { extractLowerExtension, formatFileSize } from '../../db/media';
import { useOverlay, useRegisterDismissibleDropdown } from '../../context/OverlayContext';
import {
  AUDIO_SPEED_PRESETS,
  useSongAudioChannel,
  useSongAudioPool,
} from '../../context/SongAudioPoolContext';
import { formatUserError } from '../../utils/errors';
import { isDemoMediaId } from '../../db/demoPack';
import { AudioLoopTray } from './AudioLoopTray';
import { AudioSavedLoopsBar, RemoteAudioLoopsPreview } from './AudioSavedLoopsBar';
import { DemoMediaOfflineCard } from './DemoMediaOfflineCard';
import { LargeMediaDownloadCard } from './LargeMediaDownloadCard';

interface AudioBlockProps {
  song: Song;
  block: AudioBlockType;
  /** Stage Mode seam: hides loop Edit toggle and A-B editing tray while keeping playback & 1-tap loop chips active. */
  readOnly?: boolean;
}

function safeTime(val: number): number {
  return Number.isFinite(val) && val >= 0 ? val : 0;
}

function formatAudioTime(seconds: number): string {
  const s = safeTime(seconds);
  const mins = Math.floor(s / 60);
  const secs = Math.floor(s % 60);
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

function formatCompactSpeed(rate: number): string {
  const rounded = Math.round(rate * 100) / 100;
  return `${rounded}×`;
}

function isTextEditableTarget(target: EventTarget | null): boolean {
  if (!target || !(target instanceof HTMLElement)) return false;
  const tag = target.tagName.toLowerCase();
  if (tag === 'textarea' || tag === 'select') return true;
  if (tag === 'input') {
    const type = (target as HTMLInputElement).type.toLowerCase();
    return type !== 'range' && type !== 'button' && type !== 'submit';
  }
  return target.isContentEditable || Boolean(target.closest('[contenteditable="true"]'));
}

/**
 * Modular Practice Audio Studio Deck bound to SongAudioPoolContext:
 * - Zero duplicate useLiveQuery calls (Guardrail #7)
 * - Compact 375px 5-button transport: [↺5s] [▶] [5s↻] [1×▾] [A–B] (>= 44x44px mobile targets)
 * - Amber [A ━━━ B] scrubber + collapsible ±0.5s A-B nudge tray + 1-tap Saved Loops + 5s Undo
 * - Focus-scoped unmodified ← / → (±5s skip) inside this deck (never global)
 * - Real <audio onError> codec fallback card (never UA-banning .ogg)
 */
export function AudioBlock({ song, block, readOnly = false }: AudioBlockProps) {
  const { snapshot, controls } = useSongAudioChannel(block.id);
  const { recordDeletedLoopUndo } = useSongAudioPool();
  const { stageModeActive } = useOverlay();

  const [speedMenuOpen, setSpeedMenuOpen] = useState(false);
  const [abTrayOpen, setAbTrayOpen] = useState(false);
  const [loopError, setLoopError] = useState<string | null>(null);

  const speedContainerRef = useRef<HTMLDivElement>(null);
  const reactId = useId();
  const speedPopoverId = `audio-speed-popover-${reactId}`;

  useRegisterDismissibleDropdown(speedPopoverId, speedMenuOpen, () => setSpeedMenuOpen(false));

  useEffect(() => {
    if (!speedMenuOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (speedContainerRef.current && !speedContainerRef.current.contains(e.target as Node)) {
        setSpeedMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    return () => document.removeEventListener('mousedown', onPointerDown);
  }, [speedMenuOpen]);

  const { mediaMeta, blobExists } = snapshot;
  const fileName = mediaMeta?.name ?? block.fileName ?? 'Audio Track';
  const fileSize = mediaMeta?.size;
  const ext = extractLowerExtension(fileName) || 'audio';
  const savedLoops = block.loops ?? [];

  if (blobExists === false && isDemoMediaId(block.mediaId)) {
    return (
      <div>
        <DemoMediaOfflineCard fileName={fileName} />
        <RemoteAudioLoopsPreview loops={block.loops} />
      </div>
    );
  }

  if (
    blobExists === false &&
    mediaMeta &&
    (mediaMeta.syncStatus === 'remote-only' || mediaMeta.syncStatus === 'error')
  ) {
    return (
      <div>
        <LargeMediaDownloadCard mediaMeta={mediaMeta} />
        <RemoteAudioLoopsPreview loops={block.loops} />
      </div>
    );
  }

  if (snapshot.loading) {
    return (
      <div className="rounded-lg border border-border-subtle bg-canvas px-4 py-5 text-xs text-ink-secondary">
        Loading audio from local storage…
      </div>
    );
  }

  if (snapshot.error || !snapshot.url) {
    return (
      <div className="rounded-lg border border-border-subtle bg-canvas px-4 py-4 text-xs text-ink-secondary">
        {snapshot.error ?? 'Audio file was not found in local storage.'}
      </div>
    );
  }

  if (snapshot.codecError) {
    return (
      <div
        role="alert"
        data-testid="audio-codec-error-card"
        className="flex flex-col gap-3 rounded-lg border border-accent-border bg-canvas p-4 sm:flex-row sm:items-center sm:justify-between"
      >
        <div className="flex min-w-0 items-start gap-3">
          <span className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-accent-border bg-accent-soft text-accent">
            <AlertCircle className="h-4 w-4" />
          </span>
          <div className="min-w-0">
            <p className="text-sm font-medium text-ink-primary">
              Unsupported audio format on this device
            </p>
            <p className="mt-0.5 truncate text-xs text-ink-secondary">
              {fileName}
              {fileSize !== undefined ? ` · ${formatFileSize(fileSize)}` : ''}
            </p>
          </div>
        </div>

        <a
          href={snapshot.url}
          download={fileName}
          className="inline-flex min-h-[44px] shrink-0 items-center justify-center gap-1.5 rounded-md bg-surface-2 px-3 py-2 text-xs font-medium text-ink-primary ring-1 ring-border-subtle transition-colors hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent md:min-h-[36px]"
        >
          <Download className="h-3.5 w-3.5 text-success" />
          <span>Download Raw File</span>
        </a>
      </div>
    );
  }

  const {
    isPlaying,
    metadataLoaded,
    duration,
    currentTime,
    playbackRate,
    loopA,
    loopB,
    loopEnabled,
    activeLoopId,
  } = snapshot;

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

  const handleSaveLoop = async (label: string, start: number, end: number) => {
    setLoopError(null);
    const newLoop: SavedAudioLoop = {
      id: crypto.randomUUID(),
      label,
      start,
      end,
    };
    try {
      await mutateSongBlockLoops(song.id, block.id, (loops) => [...loops, newLoop]);
    } catch (err) {
      setLoopError(formatUserError(err, 'Failed to save loop preset.'));
    }
  };

  const handleRenameLoop = async (loopId: string, nextLabel: string) => {
    setLoopError(null);
    try {
      await mutateSongBlockLoops(song.id, block.id, (loops) =>
        loops.map((l) => (l.id === loopId ? { ...l, label: nextLabel } : l)),
      );
    } catch (err) {
      setLoopError(formatUserError(err, 'Failed to rename loop preset.'));
    }
  };

  const handleDeleteLoop = async (loop: SavedAudioLoop, index: number) => {
    setLoopError(null);
    if (activeLoopId === loop.id) {
      // Disarm active loop while keeping audio rolling uninterrupted
      controls.disarmLoopKeepPlaying();
    }
    try {
      await mutateSongBlockLoops(song.id, block.id, (loops) =>
        loops.filter((l) => l.id !== loop.id),
      );
      recordDeletedLoopUndo({
        songId: song.id,
        blockId: block.id,
        loop,
        index,
      });
    } catch (err) {
      setLoopError(formatUserError(err, 'Failed to delete loop preset.'));
    }
  };

  // Focus-scoped unmodified Left / Right (±5s skip) inside this AudioBlock.
  // Yields in Stage Mode so Bluetooth foot pedals are not intercepted.
  const handleDeckKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (stageModeActive || e.defaultPrevented) return;
    if (e.shiftKey || e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    if (isTextEditableTarget(e.target)) return;

    e.preventDefault();
    e.stopPropagation();
    controls.skipBy(e.key === 'ArrowLeft' ? -5 : 5);
  };

  const hasLoopState = loopEnabled || loopA !== null || loopB !== null;

  return (
    <>
      <p className="hidden py-1 text-xs text-black print:block">
        Attached Audio: {fileName}
        {savedLoops.length > 0
          ? ` (Loops: ${savedLoops.map((l) => l.label || 'Loop').join(', ')})`
          : ''}
      </p>
      <div
        tabIndex={-1}
        data-testid={`audio-player-${block.id}`}
        data-playing={String(isPlaying)}
        onKeyDown={handleDeckKeyDown}
        className="no-print space-y-2.5 rounded-lg border border-border-subtle bg-canvas p-3 focus:outline-none sm:p-3.5"
      >
      {/* Track Meta & Live Clock Row */}
      <div className="flex items-center justify-between gap-2">
        <div className="min-w-0">
          <p className="flex flex-wrap items-center gap-x-1.5 text-xs text-ink-secondary">
            <span className="tabular-nums">{formatCompactSpeed(playbackRate)} pitch-locked</span>
            <span aria-hidden="true" className="text-ink-muted">·</span>
            <span className="uppercase">{ext}</span>
            {fileSize !== undefined && (
              <>
                <span aria-hidden="true" className="text-ink-muted">·</span>
                <span className="tabular-nums">{formatFileSize(fileSize)}</span>
              </>
            )}
          </p>
          <p
            title={fileName}
            className="mt-0.5 truncate text-[11px] text-ink-muted"
          >
            {fileName}
          </p>
        </div>

        <span
          data-testid={`audio-clock-${block.id}`}
          className="shrink-0 font-mono text-xs font-medium text-ink-primary tabular-nums"
        >
          {formatAudioTime(currentTime)} / {formatAudioTime(safeDuration)}
        </span>
      </div>

      {/* Amber [A ━━━ B] Scrubbable Timeline */}
      <div
        data-testid={`audio-scrubber-${block.id}`}
        className="relative flex h-11 items-center md:h-8"
      >
        <div className="pointer-events-none relative h-2 w-full overflow-hidden rounded-full bg-surface-2">
          <div
            data-testid={`audio-progress-fill-${block.id}`}
            className="absolute inset-y-0 left-0 bg-ink-secondary/70"
            style={{ width: `${progressPct}%` }}
          />
          {loopRangeStyle && (
            <div
              data-testid="audio-ab-range-overlay"
              className={`absolute inset-y-0 border-x-2 border-accent ${
                loopEnabled ? 'bg-accent/45' : 'bg-accent/20'
              }`}
              style={loopRangeStyle}
            />
          )}
          {markerAPct !== null && (
            <div
              className="absolute inset-y-0 w-0.5 bg-accent"
              style={{ left: `${markerAPct}%` }}
            />
          )}
          {markerBPct !== null && (
            <div
              className="absolute inset-y-0 w-0.5 bg-accent"
              style={{ left: `${markerBPct}%` }}
            />
          )}
        </div>

        <input
          type="range"
          min={0}
          max={safeDuration > 0 ? safeDuration : 1}
          step={0.05}
          value={safeDuration > 0 ? Math.min(currentTime, safeDuration) : 0}
          disabled={!metadataLoaded}
          onChange={(e) => controls.scrub(Number(e.target.value))}
          aria-label="Audio timeline scrubber"
          className="peer absolute inset-0 h-full w-full cursor-pointer opacity-0 disabled:cursor-not-allowed max-md:text-base"
        />

        <div
          className="pointer-events-none absolute top-1/2 h-4 w-4 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-canvas bg-ink-primary shadow peer-focus-visible:ring-2 peer-focus-visible:ring-accent peer-focus-visible:ring-offset-1 peer-focus-visible:ring-offset-canvas"
          style={{ left: `${progressPct}%` }}
        />
      </div>

      {/* Compact 375px Single-Row 5-Button Transport: [↺5s] [▶] [5s↻] [1×▾] [A–B] */}
      <div
        data-testid={`audio-transport-row-${block.id}`}
        className="flex items-center justify-between gap-1.5"
      >
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            data-testid={`audio-skip-back-${block.id}`}
            disabled={!metadataLoaded}
            onClick={() => controls.skipBy(-5)}
            aria-label="Skip back 5 seconds"
            title="Skip back 5s (←)"
            className="inline-flex h-11 min-w-[44px] select-none items-center justify-center gap-0.5 rounded-lg border border-border-subtle bg-surface-2 px-2 text-xs font-semibold text-ink-primary tabular-nums transition-colors hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-40 md:h-9 md:min-w-[42px]"
          >
            <RotateCcw className="h-3.5 w-3.5 shrink-0" />
            <span>5s</span>
          </button>

          <button
            type="button"
            data-testid={`audio-play-toggle-${block.id}`}
            onClick={() => void controls.togglePlay()}
            aria-label={isPlaying ? 'Pause audio' : 'Play audio'}
            className="inline-flex h-11 w-12 shrink-0 select-none items-center justify-center rounded-full bg-ink-primary text-canvas transition-opacity hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-1 focus-visible:ring-offset-canvas md:h-10 md:w-10"
          >
            {isPlaying ? (
              <Pause className="h-4 w-4 fill-current" />
            ) : (
              <Play className="ml-0.5 h-4 w-4 fill-current" />
            )}
          </button>

          <button
            type="button"
            data-testid={`audio-skip-fwd-${block.id}`}
            disabled={!metadataLoaded}
            onClick={() => controls.skipBy(5)}
            aria-label="Skip forward 5 seconds"
            title="Skip forward 5s (→)"
            className="inline-flex h-11 min-w-[44px] select-none items-center justify-center gap-0.5 rounded-lg border border-border-subtle bg-surface-2 px-2 text-xs font-semibold text-ink-primary tabular-nums transition-colors hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-40 md:h-9 md:min-w-[42px]"
          >
            <span>5s</span>
            <RotateCw className="h-3.5 w-3.5 shrink-0" />
          </button>
        </div>

        <div className="flex items-center gap-1.5">
          {/* Speed Popover Trigger [1×▾] */}
          <div ref={speedContainerRef} className="relative">
            <button
              type="button"
              data-testid={`audio-speed-trigger-${block.id}`}
              aria-haspopup="menu"
              aria-expanded={speedMenuOpen}
              aria-controls={speedMenuOpen ? speedPopoverId : undefined}
              onClick={() => setSpeedMenuOpen((v) => !v)}
              className={`inline-flex h-11 min-w-[48px] select-none items-center justify-center gap-0.5 rounded-lg border px-2 text-xs font-semibold tabular-nums transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent md:h-9 md:px-2.5 ${
                playbackRate !== 1.0 || speedMenuOpen
                  ? 'border-border-strong bg-surface-1 text-accent hover:bg-surface-2'
                  : 'border-border-subtle bg-surface-2 text-ink-primary hover:bg-surface-hover'
              }`}
            >
              <span>{formatCompactSpeed(playbackRate)}</span>
              <ChevronDown className="h-3 w-3 shrink-0 opacity-80" />
            </button>

            {speedMenuOpen && (
              <div
                id={speedPopoverId}
                role="menu"
                aria-label="Audio playback speed"
                data-testid={`audio-speed-popover-${block.id}`}
                className="absolute right-0 top-full z-40 mt-1.5 w-48 rounded-xl border border-border-subtle bg-surface-1 p-2 shadow-2xl"
              >
                <p className="px-1.5 pb-1.5 text-[11px] font-medium text-ink-secondary">
                  Speed (pitch-locked)
                </p>
                <div className="grid grid-cols-3 gap-1">
                  {AUDIO_SPEED_PRESETS.map((rate) => {
                    const active = playbackRate === rate;
                    return (
                      <button
                        key={rate}
                        type="button"
                        role="menuitemradio"
                        aria-checked={active}
                        data-testid={`audio-speed-opt-${Math.round(rate * 100)}`}
                        onClick={() => {
                          controls.setSpeed(rate);
                          setSpeedMenuOpen(false);
                        }}
                        className={`min-h-[44px] rounded-md px-1.5 text-xs font-semibold tabular-nums transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent md:min-h-[30px] ${
                          active
                            ? 'bg-accent-soft text-accent ring-1 ring-accent-border'
                            : 'bg-canvas text-ink-secondary ring-1 ring-border-subtle hover:bg-surface-2 hover:text-ink-primary'
                        }`}
                      >
                        {rate}×
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>

          {/* A-B Loop Tray Toggle [A–B] (hidden in readOnly Stage Mode) */}
          {!readOnly && (
            <button
              type="button"
              data-testid={`audio-ab-toggle-${block.id}`}
              aria-expanded={abTrayOpen}
              aria-pressed={loopEnabled}
              onClick={() => setAbTrayOpen((v) => !v)}
              className={`inline-flex h-11 min-w-[48px] select-none items-center justify-center gap-1 rounded-lg px-2 text-xs font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent md:h-9 md:px-2.5 ${
                loopEnabled
                  ? 'bg-accent-bg text-accent-fg hover:bg-accent-bg-hover'
                  : abTrayOpen || hasLoopState
                    ? 'border border-border-strong bg-surface-1 text-accent hover:bg-surface-2'
                    : 'border border-border-subtle bg-surface-2 text-ink-primary hover:bg-surface-hover'
              }`}
            >
              <span>A–B</span>
            </button>
          )}
        </div>
      </div>

      {loopError && (
        <p role="alert" className="text-xs text-danger">
          {loopError}
        </p>
      )}

      {/* 1-Tap Saved Loops Chips */}
      <AudioSavedLoopsBar
        blockId={block.id}
        loops={savedLoops}
        activeLoopId={activeLoopId}
        loopEnabled={loopEnabled}
        readOnly={readOnly}
        onActivateLoop={(loop) => void controls.activateSavedLoop(loop)}
        onDisarmLoop={controls.disarmLoopKeepPlaying}
        onRenameLoop={handleRenameLoop}
        onDeleteLoop={handleDeleteLoop}
      />

      {/* Collapsible Inline A-B Nudge & Save Tray */}
      {!readOnly && abTrayOpen && (
        <AudioLoopTray
          blockId={block.id}
          snapshot={snapshot}
          controls={controls}
          savedLoops={savedLoops}
          readOnly={readOnly}
          onSaveLoop={handleSaveLoop}
        />
      )}
      </div>
    </>
  );
}
