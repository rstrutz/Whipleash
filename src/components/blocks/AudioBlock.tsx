import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import {
  AlertCircle,
  AudioWaveform,
  ChevronDown,
  Download,
  Gauge,
  Loader2,
  Pause,
  Play,
  RotateCcw,
  RotateCw,
  SlidersHorizontal,
  X,
} from 'lucide-react';
import { db } from '../../db';
import type { AudioBlock as AudioBlockType, SavedAudioLoop, Song } from '../../db/schema';
import type { BlockReaderState } from '../../types/readerState';
import { mutateSongBlockLoops, patchSongMetadata } from '../../db/mutations';
import { extractLowerExtension, formatFileSize } from '../../db/media';
import { useOverlay, useRegisterDismissibleDropdown } from '../../context/OverlayContext';
import {
  AUDIO_SPEED_PRESETS,
  useSongAudioChannel,
  useSongAudioPool,
} from '../../context/SongAudioPoolContext';
import { useIsDesktop } from '../../hooks/useMediaQuery';
import { formatUserError } from '../../utils/errors';
import {
  AUDIO_TO_TAB_MAX_BYTES,
  buildAudioToTabHandoffUrl,
  getAudioToTabButtonState,
} from '../../utils/audioToTabHandoff';
import {
  inspectPracticeStemDesktopTier,
  isMobileOrTouchStemExcluded,
  type PracticeStemDesktopTier,
} from '../../utils/stemCapability';
import { isPracticeStemWeightsCached } from '../../utils/stemStorage';
import { isDemoMediaId } from '../../db/demoPack';
import { AudioLoopTray } from './AudioLoopTray';
import { AudioSavedLoopsBar, RemoteAudioLoopsPreview } from './AudioSavedLoopsBar';
import { AudioWaveformScrubber } from './AudioWaveformScrubber';
import { DemoMediaOfflineCard } from './DemoMediaOfflineCard';
import { LargeMediaDownloadCard } from './LargeMediaDownloadCard';
import { StemMixPopover } from './StemMixPopover';

interface AudioBlockProps {
  song: Song;
  block: AudioBlockType;
  /** Stage Mode seam: hides loop Edit toggle, A-B tray, and Mix stems UI while keeping playback & active stem mix running read-only. */
  readOnly?: boolean;
  initialReaderState?: BlockReaderState;
  onReaderStateChange?: (patch: Partial<BlockReaderState>) => void;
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
export function AudioBlock({
  song,
  block,
  readOnly = false,
  onReaderStateChange,
}: AudioBlockProps) {
  const { snapshot, controls } = useSongAudioChannel(block.id);
  const { recordDeletedLoopUndo, reportStemPopoverOpen } = useSongAudioPool();
  const { stageModeActive } = useOverlay();
  const isDesktop = useIsDesktop();

  const [speedMenuOpen, setSpeedMenuOpen] = useState(false);
  const [stemPopoverOpen, setStemPopoverOpen] = useState(false);
  const [abTrayOpen, setAbTrayOpen] = useState(false);
  const [loopError, setLoopError] = useState<string | null>(null);
  const [desktopStemTier, setDesktopStemTier] = useState<PracticeStemDesktopTier | null>(null);
  const [preferredStemModel, setPreferredStemModel] = useState<
    'stem_bs_roformer_6s' | 'stem_htdemucs_6s'
  >('stem_bs_roformer_6s');
  const [stemWeightsCached, setStemWeightsCached] = useState(false);

  // Quiet 1-tap Detect BPM state (<= 25 MB iOS OOM guard, only when song BPM is empty)
  const [bpmState, setBpmState] = useState<
    | { status: 'idle' }
    | { status: 'detecting' }
    | { status: 'ready'; bpm: number }
    | { status: 'empty' }
    | { status: 'dismissed' }
  >({ status: 'idle' });

  const speedContainerRef = useRef<HTMLDivElement>(null);
  const stemContainerRef = useRef<HTMLDivElement>(null);
  const reactId = useId();
  const speedPopoverId = `audio-speed-popover-${reactId}`;
  const stemPopoverId = `audio-stem-popover-${reactId}`;

  const mobileExcluded = !isDesktop || isMobileOrTouchStemExcluded();
  const showMixStemsTrigger =
    !readOnly && !mobileExcluded && desktopStemTier !== 'T0';

  useRegisterDismissibleDropdown(speedPopoverId, speedMenuOpen, () => setSpeedMenuOpen(false));
  useRegisterDismissibleDropdown(
    stemPopoverId,
    stemPopoverOpen && showMixStemsTrigger,
    () => setStemPopoverOpen(false),
  );

  // Sync live stem mix into SongPage BlockReaderState for inline <-> Pop-Out continuity
  useEffect(() => {
    if (!onReaderStateChange) return;
    onReaderStateChange({ stemMix: snapshot.stemState.mix });
  }, [onReaderStateChange, snapshot.stemState.mix]);

  // Close Mix stems popover if entering Stage Mode or resizing below Desktop
  useEffect(() => {
    if (readOnly || mobileExcluded) {
      setStemPopoverOpen(false);
    }
  }, [readOnly, mobileExcluded]);

  // Notify SongPage while Mix stems popover is open so strictly <= 1 solid amber CTA stays on screen
  useEffect(() => {
    const activeOpen = stemPopoverOpen && showMixStemsTrigger;
    reportStemPopoverOpen(block.id, activeOpen);
    return () => {
      reportStemPopoverOpen(block.id, false);
    };
  }, [block.id, stemPopoverOpen, showMixStemsTrigger, reportStemPopoverOpen]);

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

  useEffect(() => {
    if (!stemPopoverOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (stemContainerRef.current && !stemContainerRef.current.contains(e.target as Node)) {
        setStemPopoverOpen(false);
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    return () => document.removeEventListener('mousedown', onPointerDown);
  }, [stemPopoverOpen]);

  // Inspect Desktop capability & cached separator weights lazily only when popover opens
  useEffect(() => {
    if (!stemPopoverOpen || !showMixStemsTrigger) return;
    let active = true;
    void inspectPracticeStemDesktopTier().then(async ({ tier, preferredModel }) => {
      if (!active) return;
      setDesktopStemTier(tier);
      setPreferredStemModel(preferredModel);
      if (tier === 'T0') {
        setStemPopoverOpen(false);
        return;
      }
      const cached = await isPracticeStemWeightsCached(preferredModel);
      if (active) setStemWeightsCached(cached);
    });
    if (snapshot.stemState.status === 'ready') {
      void controls.ensureStemPlaybackLoaded();
    }
    return () => {
      active = false;
    };
  }, [stemPopoverOpen, showMixStemsTrigger, snapshot.stemState.status, controls]);

  // Reset Detect BPM chip if block changes or song BPM gets populated externally
  useEffect(() => {
    setBpmState({ status: 'idle' });
  }, [block.id]);

  useEffect(() => {
    if (song.metadata.bpm !== undefined && bpmState.status !== 'idle') {
      setBpmState({ status: 'idle' });
    }
  }, [song.metadata.bpm, bpmState.status]);

  const { mediaMeta, blobExists } = snapshot;
  const fileName = mediaMeta?.name ?? block.fileName ?? 'Audio Track';
  const fileSize = mediaMeta?.size;
  const ext = extractLowerExtension(fileName) || 'audio';
  const savedLoops = block.loops ?? [];

  const canDetectBpm =
    !readOnly &&
    song.metadata.bpm === undefined &&
    fileSize !== undefined &&
    fileSize > 0 &&
    fileSize <= AUDIO_TO_TAB_MAX_BYTES &&
    blobExists !== false &&
    !snapshot.codecError &&
    bpmState.status !== 'dismissed';

  const audioToTabState = getAudioToTabButtonState({
    mediaMeta,
    blobExists,
    loading: snapshot.loading,
    codecError: snapshot.codecError,
  });

  const audioToTabUrl = buildAudioToTabHandoffUrl({
    songId: song.id,
    blockId: block.id,
    loopEnabled: snapshot.loopEnabled,
    loopA: snapshot.loopA,
    loopB: snapshot.loopB,
  });

  const renderAudioToTabAction = () => {
    if (readOnly) return null;
    const baseClass =
      'inline-flex min-h-[44px] max-w-full shrink-0 select-none items-center gap-1.5 rounded-md border border-border-subtle bg-surface-1 px-2.5 text-xs font-medium text-ink-secondary transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent fine-md:min-h-[28px] fine-md:text-[11px]';
    const content = (
      <>
        <AudioWaveform className="h-3.5 w-3.5 shrink-0 text-ink-muted" />
        <span className="truncate">Audio to Tab</span>
        <span className="shrink-0 rounded-md bg-surface-2 px-1.5 py-0.5 text-[11px] font-medium uppercase tracking-wider text-ink-muted">
          BETA
        </span>
      </>
    );

    if (audioToTabState.disabled) {
      return (
        <button
          type="button"
          disabled
          data-testid={`audio-to-tab-btn-${block.id}`}
          title={audioToTabState.disabledReason}
          aria-label={
            audioToTabState.disabledReason
              ? `Audio to Tab (Beta): ${audioToTabState.disabledReason}`
              : 'Audio to Tab (Beta)'
          }
          className={`${baseClass} cursor-not-allowed opacity-50`}
        >
          {content}
        </button>
      );
    }

    return (
      <a
        href={audioToTabUrl}
        data-testid={`audio-to-tab-btn-${block.id}`}
        title={
          snapshot.loopEnabled && snapshot.loopA !== null && snapshot.loopB !== null
            ? 'Open active A-B loop in Audio to Tab'
            : 'Draft tab from this audio track'
        }
        className={`${baseClass} hover:bg-surface-2 hover:text-ink-primary`}
      >
        {content}
      </a>
    );
  };

  const handleDetectBpm = async () => {
    if (bpmState.status === 'detecting') return;
    setBpmState({ status: 'detecting' });
    try {
      const [record, { detectBpmFromArrayBuffer }] = await Promise.all([
        db.mediaBlobs.get(block.mediaId),
        import('../../utils/intake/bpmDetector'),
      ]);
      if (!record || record.data.byteLength > AUDIO_TO_TAB_MAX_BYTES) {
        setBpmState({ status: 'empty' });
        return;
      }
      const detected = await detectBpmFromArrayBuffer(record.data);
      if (detected) {
        setBpmState({ status: 'ready', bpm: detected.bpm });
      } else {
        setBpmState({ status: 'empty' });
      }
    } catch {
      setBpmState({ status: 'empty' });
    }
  };

  const handleApplyDetectedBpm = async (bpm: number) => {
    try {
      await patchSongMetadata(song.id, { bpm });
      setBpmState({ status: 'dismissed' });
    } catch (err) {
      setLoopError(formatUserError(err, 'Failed to save tempo.'));
    }
  };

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
        {!readOnly && (
          <div className="no-print mt-2.5 flex flex-wrap items-center gap-1.5">
            {renderAudioToTabAction()}
            {showMixStemsTrigger && (
              <button
                type="button"
                disabled
                data-testid={`audio-mix-stems-trigger-${block.id}`}
                title="Download audio first to mix stems"
                aria-label="Mix stems: Download audio first"
                className="inline-flex min-h-[28px] shrink-0 cursor-not-allowed select-none items-center gap-1.5 rounded-md border border-border-subtle bg-surface-1 px-2.5 text-[11px] font-medium text-ink-secondary opacity-50"
              >
                <SlidersHorizontal className="h-3.5 w-3.5 shrink-0 text-ink-muted" />
                <span>Mix stems</span>
              </button>
            )}
          </div>
        )}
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
          className="inline-flex min-h-[44px] shrink-0 items-center justify-center gap-1.5 rounded-md bg-surface-2 px-3 py-2 text-xs font-medium text-ink-primary ring-1 ring-border-subtle transition-colors hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent fine-md:min-h-[36px]"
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

      {/* OOM-Guarded Canvas Waveform & Amber [A ━━━ B] Scrubbable Timeline */}
      <AudioWaveformScrubber
        blockId={block.id}
        mediaId={block.mediaId}
        fileSize={fileSize}
        blobExists={blobExists}
        codecError={snapshot.codecError}
        metadataLoaded={metadataLoaded}
        currentTime={currentTime}
        duration={safeDuration}
        loopA={loopA}
        loopB={loopB}
        loopEnabled={loopEnabled}
        onScrub={controls.scrub}
      />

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
            className="inline-flex h-11 min-w-[44px] select-none items-center justify-center gap-0.5 rounded-lg border border-border-subtle bg-surface-2 px-2 text-xs font-semibold text-ink-primary tabular-nums transition-colors hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-40 fine-md:h-9 fine-md:min-w-[42px]"
          >
            <RotateCcw className="h-3.5 w-3.5 shrink-0" />
            <span>5s</span>
          </button>

          <button
            type="button"
            data-testid={`audio-play-toggle-${block.id}`}
            onClick={() => void controls.togglePlay()}
            aria-label={isPlaying ? 'Pause audio' : 'Play audio'}
            className="inline-flex h-11 w-12 shrink-0 select-none items-center justify-center rounded-full bg-ink-primary text-canvas transition-opacity hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-1 focus-visible:ring-offset-canvas fine-md:h-10 fine-md:w-10"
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
            className="inline-flex h-11 min-w-[44px] select-none items-center justify-center gap-0.5 rounded-lg border border-border-subtle bg-surface-2 px-2 text-xs font-semibold text-ink-primary tabular-nums transition-colors hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-40 fine-md:h-9 fine-md:min-w-[42px]"
          >
            <span>5s</span>
            <RotateCw className="h-3.5 w-3.5 shrink-0" />
          </button>
        </div>

        <div className="flex items-center gap-1.5">
          {/* Desktop-only Mix stems Trigger & 3-State Inline Popover (hidden < 768px / touch / Stage Mode) */}
          {showMixStemsTrigger && (
            <div ref={stemContainerRef} className="relative">
              {(() => {
                const { stemState } = snapshot;
                const isRemoteOnly = mediaMeta?.syncStatus === 'remote-only';
                const isSplitting = stemState.status === 'splitting';
                const customActive = stemState.status === 'ready' && stemState.hasCustomMix;
                const triggerLabel = isSplitting
                  ? stemState.splitPhase === 'separating' && stemState.splitPercent > 0
                    ? `Splitting… ${Math.round(stemState.splitPercent)}%`
                    : 'Preparing…'
                  : 'Mix stems';

                return (
                  <>
                    <button
                      type="button"
                      disabled={isRemoteOnly}
                      data-testid={`audio-mix-stems-trigger-${block.id}`}
                      aria-haspopup="dialog"
                      aria-expanded={stemPopoverOpen}
                      aria-controls={stemPopoverOpen ? stemPopoverId : undefined}
                      title={
                        isRemoteOnly
                          ? 'Download audio first to mix stems'
                          : 'Mix individual practice stems'
                      }
                      onClick={() => {
                        setSpeedMenuOpen(false);
                        setStemPopoverOpen((v) => !v);
                      }}
                      className={`inline-flex h-11 shrink-0 select-none items-center justify-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium tabular-nums transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:cursor-not-allowed disabled:opacity-50 fine-md:h-9 ${
                        customActive || stemPopoverOpen || isSplitting
                          ? 'border-accent-border bg-accent-soft text-accent hover:opacity-90'
                          : 'border-border-subtle bg-surface-2 text-ink-primary hover:bg-surface-hover'
                      }`}
                    >
                      {isSplitting ? (
                        <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-accent" />
                      ) : (
                        <SlidersHorizontal className="h-3.5 w-3.5 shrink-0" />
                      )}
                      <span>{triggerLabel}</span>
                      {customActive && !isSplitting && (
                        <span
                          data-testid={`audio-mix-stems-active-dot-${block.id}`}
                          aria-hidden="true"
                          className="h-1.5 w-1.5 rounded-full bg-accent-bg"
                        />
                      )}
                    </button>

                    <StemMixPopover
                      open={stemPopoverOpen}
                      popoverId={stemPopoverId}
                      blockId={block.id}
                      durationSec={safeDuration}
                      stemState={stemState}
                      weightsCached={stemWeightsCached}
                      preferredModel={preferredStemModel}
                      isSlowCpuFallback={desktopStemTier === 'T1'}
                      onClose={() => setStemPopoverOpen(false)}
                      onStartSplit={() => void controls.startStemSeparation()}
                      onCancelSplit={() => controls.cancelStemSeparation()}
                      onStemLevelChange={(stemId, nextLevel) =>
                        controls.setStemLevel(stemId, nextLevel)
                      }
                      onToggleStemMute={(stemId) => controls.toggleStemMute(stemId)}
                      onToggleStemSolo={(stemId) => controls.toggleStemSolo(stemId)}
                      onResetMix={() => controls.resetStemMix()}
                      onClearStems={() => void controls.clearTrackStems()}
                    />
                  </>
                );
              })()}
            </div>
          )}

          {/* Speed Popover Trigger [1×▾] */}
          <div ref={speedContainerRef} className="relative">
            <button
              type="button"
              data-testid={`audio-speed-trigger-${block.id}`}
              aria-haspopup="menu"
              aria-expanded={speedMenuOpen}
              aria-controls={speedMenuOpen ? speedPopoverId : undefined}
              onClick={() => setSpeedMenuOpen((v) => !v)}
              className={`inline-flex h-11 min-w-[48px] select-none items-center justify-center gap-0.5 rounded-lg border px-2 text-xs font-semibold tabular-nums transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent fine-md:h-9 fine-md:px-2.5 ${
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
                        className={`min-h-[44px] rounded-md px-1.5 text-xs font-semibold tabular-nums transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent fine-md:min-h-[30px] ${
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
              className={`inline-flex h-11 min-w-[48px] select-none items-center justify-center gap-1 rounded-lg px-2 text-xs font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent fine-md:h-9 fine-md:px-2.5 ${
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

      {/* Utility Row: Inline Audio to Tab (BETA) + Optional 1-Tap Detect BPM (hidden in Stage Mode) */}
      {!readOnly && (
        <div
          data-testid={`audio-utility-row-${block.id}`}
          className="flex flex-wrap items-center gap-1.5 border-t border-border-subtle pt-2"
        >
          {renderAudioToTabAction()}

          {canDetectBpm && (
            <div
              data-testid={`audio-bpm-chip-row-${block.id}`}
              className="inline-flex flex-wrap items-center gap-1.5"
            >
              {bpmState.status === 'idle' && (
                <button
                  type="button"
                  data-testid={`audio-detect-bpm-btn-${block.id}`}
                  onClick={() => void handleDetectBpm()}
                  className="inline-flex min-h-[44px] select-none items-center gap-1.5 rounded-md border border-border-subtle bg-surface-1 px-2.5 text-xs font-medium text-ink-secondary transition-colors hover:bg-surface-2 hover:text-ink-primary fine-md:min-h-[28px] fine-md:text-[11px]"
                >
                  <Gauge className="h-3.5 w-3.5 text-ink-muted" />
                  <span>Detect BPM</span>
                </button>
              )}

              {bpmState.status === 'detecting' && (
                <span
                  data-testid={`audio-detect-bpm-loading-${block.id}`}
                  className="inline-flex min-h-[28px] items-center gap-1.5 text-xs text-ink-secondary"
                >
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-accent" />
                  <span>Detecting tempo…</span>
                </span>
              )}

              {bpmState.status === 'ready' && (
                <div
                  data-testid={`audio-detected-bpm-chip-${block.id}`}
                  className="inline-flex flex-wrap items-center gap-1 rounded-md border border-border-subtle bg-surface-1 px-2 py-1 text-xs"
                >
                  <span className="px-1 font-medium text-ink-primary tabular-nums">
                    ~{bpmState.bpm} BPM
                  </span>
                  <button
                    type="button"
                    data-testid={`audio-bpm-half-btn-${block.id}`}
                    disabled={Math.round(bpmState.bpm / 2) < 30}
                    onClick={() =>
                      setBpmState((prev) =>
                        prev.status === 'ready' && Math.round(prev.bpm / 2) >= 30
                          ? { status: 'ready', bpm: Math.round(prev.bpm / 2) }
                          : prev,
                      )
                    }
                    aria-label="Halve detected tempo"
                    className="inline-flex min-h-[44px] min-w-[44px] select-none items-center justify-center rounded-md bg-canvas px-2 text-xs font-medium text-ink-secondary tabular-nums ring-1 ring-border-subtle transition-colors hover:bg-surface-2 hover:text-ink-primary disabled:opacity-40 fine-md:min-h-[28px] fine-md:min-w-[28px] fine-md:px-1.5 fine-md:text-[11px]"
                  >
                    ÷2
                  </button>
                  <button
                    type="button"
                    data-testid={`audio-bpm-double-btn-${block.id}`}
                    disabled={Math.round(bpmState.bpm * 2) > 300}
                    onClick={() =>
                      setBpmState((prev) =>
                        prev.status === 'ready' && Math.round(prev.bpm * 2) <= 300
                          ? { status: 'ready', bpm: Math.round(prev.bpm * 2) }
                          : prev,
                      )
                    }
                    aria-label="Double detected tempo"
                    className="inline-flex min-h-[44px] min-w-[44px] select-none items-center justify-center rounded-md bg-canvas px-2 text-xs font-medium text-ink-secondary tabular-nums ring-1 ring-border-subtle transition-colors hover:bg-surface-2 hover:text-ink-primary disabled:opacity-40 fine-md:min-h-[28px] fine-md:min-w-[28px] fine-md:px-1.5 fine-md:text-[11px]"
                  >
                    ×2
                  </button>
                  <button
                    type="button"
                    data-testid={`audio-bpm-apply-btn-${block.id}`}
                    onClick={() => void handleApplyDetectedBpm(bpmState.bpm)}
                    className="inline-flex min-h-[44px] select-none items-center rounded-md bg-accent-soft px-2.5 text-xs font-semibold text-accent ring-1 ring-accent-border transition-colors hover:opacity-90 fine-md:min-h-[28px] fine-md:px-2 fine-md:text-[11px]"
                  >
                    Apply
                  </button>
                  <button
                    type="button"
                    onClick={() => setBpmState({ status: 'dismissed' })}
                    aria-label="Dismiss tempo suggestion"
                    className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-md text-ink-muted hover:bg-surface-2 hover:text-ink-primary fine-md:min-h-[28px] fine-md:min-w-[28px]"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
              )}

              {bpmState.status === 'empty' && (
                <div className="inline-flex items-center gap-1.5 text-xs text-ink-secondary">
                  <span>Couldn&apos;t find a steady beat.</span>
                  <button
                    type="button"
                    onClick={() => setBpmState({ status: 'dismissed' })}
                    aria-label="Dismiss tempo notice"
                    className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-md text-ink-muted hover:bg-surface-2 hover:text-ink-primary fine-md:min-h-[28px] fine-md:min-w-[28px]"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      )}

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
