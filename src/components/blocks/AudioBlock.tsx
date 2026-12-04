import { useLiveQuery } from 'dexie-react-hooks';
import { AlertCircle, Download, Pause, Play, Repeat, RotateCcw } from 'lucide-react';
import { db } from '../../db';
import type { AudioBlock as AudioBlockType } from '../../db/schema';
import { extractLowerExtension, formatFileSize } from '../../db/media';
import {
  AUDIO_SPEED_PRESETS,
  useSongAudioChannel,
} from '../../context/SongAudioPoolContext';
import { LargeMediaDownloadCard } from './LargeMediaDownloadCard';

interface AudioBlockProps {
  block: AudioBlockType;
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

function formatPreciseTime(seconds: number): string {
  const s = safeTime(seconds);
  const mins = Math.floor(s / 60);
  const secs = s % 60;
  return `${mins}:${secs < 10 ? '0' : ''}${secs.toFixed(1)}`;
}

/**
 * Practice Audio Element bound directly to SongAudioPoolContext's stable
 * song-scoped `<audio>` DOM element so Pop-Out / Fullscreen / Dual Split / Swap
 * transitions cause ZERO playback stutter or A-B loop interruption.
 */
export function AudioBlock({ block }: AudioBlockProps) {
  const mediaMeta = useLiveQuery(
    () => (block.mediaId ? db.mediaMeta.get(block.mediaId) : undefined),
    [block.mediaId],
  );
  const blobExists = useLiveQuery(async () => {
    if (!block.mediaId) return false;
    const keys = await db.mediaBlobs.where('mediaId').equals(block.mediaId).primaryKeys();
    return keys.length > 0;
  }, [block.mediaId]);

  const { snapshot, controls } = useSongAudioChannel(
    block.id,
    block.mediaId,
    blobExists !== false,
  );

  const fileName = mediaMeta?.name ?? block.fileName ?? 'Audio Track';
  const fileSize = mediaMeta?.size;
  const ext = extractLowerExtension(fileName) || 'audio';

  if (
    blobExists === false &&
    mediaMeta &&
    (mediaMeta.syncStatus === 'remote-only' || mediaMeta.syncStatus === 'error')
  ) {
    return <LargeMediaDownloadCard mediaMeta={mediaMeta} />;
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
        {snapshot.error ?? 'Audio data not found in local IndexedDB storage.'}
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
            <AlertCircle className="h-4.5 w-4.5" />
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
          className="inline-flex min-h-[44px] shrink-0 items-center justify-center gap-1.5 rounded-md bg-surface-2 px-3 py-2 text-xs font-medium text-ink-primary ring-1 ring-border-subtle transition-colors hover:bg-surface-hover md:min-h-[36px]"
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

  return (
    <div
      data-testid={`audio-player-${block.id}`}
      data-playing={String(isPlaying)}
      className="space-y-3 rounded-lg border border-border-subtle bg-canvas p-3.5"
    >
      {/* Top Transport Row */}
      <div className="flex items-center gap-3">
        <button
          type="button"
          data-testid={`audio-play-toggle-${block.id}`}
          onClick={() => void controls.togglePlay()}
          aria-label={isPlaying ? 'Pause audio' : 'Play audio'}
          className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-full transition-colors ${
            isPlaying
              ? 'bg-accent-bg text-accent-fg hover:bg-accent-bg-hover'
              : 'bg-emerald-600 text-white hover:bg-emerald-500'
          }`}
        >
          {isPlaying ? (
            <Pause className="h-4.5 w-4.5 fill-current" />
          ) : (
            <Play className="ml-0.5 h-4.5 w-4.5 fill-current" />
          )}
        </button>

        <div className="min-w-0 flex-1">
          <div className="flex items-center justify-between gap-2">
            <span className="truncate text-xs font-medium text-ink-primary">{fileName}</span>
            <span className="shrink-0 font-mono text-xs text-ink-primary tabular-nums">
              {formatAudioTime(currentTime)} / {formatAudioTime(safeDuration)}
            </span>
          </div>
          <div className="mt-0.5 flex items-center gap-2 text-[11px] text-ink-secondary">
            <span className="uppercase">{ext}</span>
            {fileSize !== undefined && (
              <span className="tabular-nums">{formatFileSize(fileSize)}</span>
            )}
            <span aria-hidden="true">·</span>
            <span className="tabular-nums">{playbackRate}x pitch-locked</span>
          </div>
        </div>
      </div>

      {/* Scrubbable Timeline Slider */}
      <div className="relative flex h-8 items-center">
        <div className="pointer-events-none relative h-2 w-full overflow-hidden rounded-full bg-surface-2">
          <div
            className="absolute inset-y-0 left-0 bg-emerald-500/80"
            style={{ width: `${progressPct}%` }}
          />
          {loopRangeStyle && (
            <div
              data-testid="audio-ab-range-overlay"
              className={`absolute inset-y-0 border-x border-accent ${
                loopEnabled ? 'bg-accent/40' : 'bg-accent/20'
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
          step={0.01}
          value={safeDuration > 0 ? Math.min(currentTime, safeDuration) : 0}
          disabled={!metadataLoaded}
          onChange={(e) => controls.scrub(Number(e.target.value))}
          aria-label="Audio timeline scrubber"
          className="peer absolute inset-0 h-full w-full cursor-pointer opacity-0 disabled:cursor-not-allowed max-md:text-base"
        />

        <div
          className="pointer-events-none absolute top-1/2 h-4 w-4 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-canvas bg-ink-primary shadow peer-focus-visible:ring-2 peer-focus-visible:ring-accent"
          style={{ left: `${progressPct}%` }}
        />
      </div>

      {/* Speed Control Presets */}
      <div className="flex flex-wrap items-center gap-1.5 border-t border-border-subtle pt-2.5">
        <span className="mr-1 text-[10.5px] font-medium uppercase tracking-wider text-ink-muted">
          Speed
        </span>
        {AUDIO_SPEED_PRESETS.map((rate) => {
          const active = playbackRate === rate;
          return (
            <button
              key={rate}
              type="button"
              onClick={() => controls.setSpeed(rate)}
              aria-pressed={active}
              className={`min-h-[44px] min-w-[44px] rounded px-2.5 py-1 text-[11px] font-medium tabular-nums transition-colors md:min-h-[30px] md:min-w-0 md:px-2 ${
                active
                  ? 'bg-accent-soft text-accent ring-1 ring-accent-border'
                  : 'bg-surface-2 text-ink-secondary ring-1 ring-border-subtle hover:bg-surface-hover hover:text-ink-primary'
              }`}
            >
              {rate}x
            </button>
          );
        })}
      </div>

      {/* A-B Looping Controls */}
      <div className="flex flex-wrap items-center gap-1.5 border-t border-border-subtle pt-2.5">
        <span className="mr-0.5 text-[10.5px] font-medium uppercase tracking-wider text-ink-muted">
          A-B Loop
        </span>

        <button
          type="button"
          onClick={controls.setLoopA}
          disabled={!metadataLoaded}
          className="min-h-[44px] rounded-md bg-surface-2 px-3 py-1 text-xs font-medium text-ink-primary ring-1 ring-border-subtle transition-colors hover:bg-surface-hover disabled:opacity-40 md:min-h-[30px] md:px-2.5"
        >
          Set A{loopA !== null ? ` (${formatPreciseTime(loopA)})` : ''}
        </button>

        <button
          type="button"
          onClick={controls.setLoopB}
          disabled={!metadataLoaded}
          className="min-h-[44px] rounded-md bg-surface-2 px-3 py-1 text-xs font-medium text-ink-primary ring-1 ring-border-subtle transition-colors hover:bg-surface-hover disabled:opacity-40 md:min-h-[30px] md:px-2.5"
        >
          Set B{loopB !== null ? ` (${formatPreciseTime(loopB)})` : ''}
        </button>

        <button
          type="button"
          onClick={controls.toggleLoop}
          disabled={loopA === null || loopB === null}
          aria-pressed={loopEnabled}
          className={`inline-flex min-h-[44px] items-center gap-1 rounded-md px-3 py-1 text-xs font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-40 md:min-h-[30px] md:px-2.5 ${
            loopEnabled
              ? 'bg-accent-bg text-accent-fg hover:bg-accent-bg-hover'
              : 'bg-surface-2 text-ink-primary ring-1 ring-border-subtle hover:bg-surface-hover'
          }`}
        >
          <Repeat className="h-3.5 w-3.5" />
          <span>{loopEnabled ? 'Loop ON' : 'Loop OFF'}</span>
        </button>

        {(loopA !== null || loopB !== null) && (
          <button
            type="button"
            onClick={controls.clearLoop}
            className="inline-flex min-h-[44px] items-center gap-1 rounded-md px-2.5 py-1 text-xs text-ink-secondary transition-colors hover:bg-surface-2 hover:text-ink-primary md:min-h-[30px] md:px-2"
          >
            <RotateCcw className="h-3 w-3" />
            <span>Clear</span>
          </button>
        )}
      </div>
    </div>
  );
}
