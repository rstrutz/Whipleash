import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type KeyboardEvent,
} from 'react';
import { Play, Repeat, Square } from 'lucide-react';
import { useIsDesktop } from '../../hooks/useMediaQuery';
import { useShortcuts } from '../../hooks/useShortcuts';
import {
  audioCoordinator,
  ensurePlaybackAudioSession,
} from '../../utils/audioCoordinator';
import {
  LONG_SELECTION_TIP_SEC,
  computeInitialSelection,
  detectDeviceTier,
  formatSelectionSummary,
  formatTrimmerTime,
  parseTrimmerTimeInput,
  resetSelectionWindow,
  roundToTenth,
  updateSelectionEnd,
  updateSelectionStart,
  type SelectionWindow,
} from '../../transcribe/trimmerLogic';
import {
  FULL_MIX_DESKTOP_ONLY_NOTE,
  T3_HIGH_DETAIL_DOWNLOAD_NOTE,
} from '../../transcribe/messages';
import type {
  GuitarToneMode,
  RecordingMode,
  TranscribeDetailLevel,
} from '../../transcribe/prefs';
import {
  ALL_FULL_MIX_STEMS,
  ALL_TRANSCRIBE_INSTRUMENTS,
  isFullMixStemImplemented,
  isInstrumentImplemented,
  type BassFamilyVariant,
  type FullMixStemId,
  type GuitarFamilyVariant,
  type TranscribeInstrument,
} from '../../transcribe/tunings';
import { getTrackDisplayLabel } from '../../transcribe/workbenchLogic';
import type { LoadedAudioSource, TranscribeSelectionPayload } from '../../transcribe/types';
import { AudioTrimmerWaveform } from './AudioTrimmerWaveform';

const TRIMMER_AUDIO_PLAYER_ID = 'audio-to-tab-trimmer';
const RAF_UI_EMIT_INTERVAL_MS = 50;

const FULL_MIX_STEM_LABELS: Readonly<Record<FullMixStemId, string>> = Object.freeze({
  guitar: 'Guitar',
  bass: 'Bass',
  piano: 'Piano',
  drums: 'Drums',
  vocals: 'Vocals',
});

const GUITAR_FAMILY_OPTIONS: ReadonlyArray<{ id: GuitarFamilyVariant; label: string }> = [
  { id: 'guitar-6', label: '6-string' },
  { id: 'guitar-7', label: '7-string' },
  { id: 'ukulele', label: 'Ukulele' },
];

const BASS_FAMILY_OPTIONS: ReadonlyArray<{ id: BassFamilyVariant; label: string }> = [
  { id: 'bass-4', label: '4-string' },
  { id: 'bass-5', label: '5-string' },
];

interface AudioTrimmerRackProps {
  source: LoadedAudioSource;
  initialStartSec?: number | null;
  initialEndSec?: number | null;
  instrument: TranscribeInstrument;
  fullMixStems: FullMixStemId[];
  fullMixGuitarVariant: GuitarFamilyVariant;
  fullMixBassVariant: BassFamilyVariant;
  fullMixInstruments: TranscribeInstrument[];
  guitarTone: GuitarToneMode;
  recordingMode: RecordingMode;
  fullMixSupported: boolean;
  /** Strictly true only on verified T3 Desktop hardware (>= 768px). */
  canUseHighDetail?: boolean;
  detailLevel?: TranscribeDetailLevel;
  highDetailCached?: boolean;
  isTranscribing?: boolean;
  hideSourceStrip?: boolean;
  enableSpaceShortcut?: boolean;
  onChangeInstrument: (instrument: TranscribeInstrument) => void;
  onToggleFullMixStem: (stem: FullMixStemId) => void;
  onChangeFullMixGuitarVariant: (variant: GuitarFamilyVariant) => void;
  onChangeFullMixBassVariant: (variant: BassFamilyVariant) => void;
  onChangeGuitarTone: (tone: GuitarToneMode) => void;
  onChangeRecordingMode: (mode: RecordingMode) => void;
  onChangeDetailLevel?: (level: TranscribeDetailLevel) => void;
  onClose?: () => void;
  onRequestChangeAudio: () => void;
  onDropNewFile: (file: File) => void;
  onTranscribe?: (payload: TranscribeSelectionPayload) => void;
}

/**
 * Full-Width Matte Studio Audio Trimmer Rack (Stage 2):
 * - 1-line collapsed source strip (filename · duration · Change audio)
 * - Numeric Start / End inputs (`font-mono tabular-nums`, `m:ss.d`, `max-md:text-base`) + readout + Reset
 * - DPR Canvas waveform with Desktop edge handles + Mobile bottom grip tabs (>= 44x44px)
 * - Quiet `Set start` / `Set end` buttons snapping to live playhead
 * - iOS-safe selection playback via AudioCoordinator + ensurePlaybackAudioSession()
 * - Viewport's single solid amber CTA: `Transcribe selection`
 */
export function AudioTrimmerRack({
  source,
  initialStartSec = null,
  initialEndSec = null,
  instrument,
  fullMixStems,
  fullMixGuitarVariant,
  fullMixBassVariant,
  fullMixInstruments,
  guitarTone,
  recordingMode,
  fullMixSupported,
  canUseHighDetail = false,
  detailLevel = 'standard',
  highDetailCached = false,
  isTranscribing = false,
  hideSourceStrip = false,
  enableSpaceShortcut = true,
  onChangeInstrument,
  onToggleFullMixStem,
  onChangeFullMixGuitarVariant,
  onChangeFullMixBassVariant,
  onChangeGuitarTone,
  onChangeRecordingMode,
  onChangeDetailLevel,
  onClose,
  onRequestChangeAudio,
  onDropNewFile,
  onTranscribe,
}: AudioTrimmerRackProps) {
  const isDesktop = useIsDesktop();
  const deviceTier = useMemo(
    () => detectDeviceTier({ viewportWidth: isDesktop ? 1280 : 375 }),
    [isDesktop],
  );
  const maxCapSec = deviceTier.maxSelectionSec;

  const presetKey =
    typeof initialStartSec === 'number' &&
    Number.isFinite(initialStartSec) &&
    typeof initialEndSec === 'number' &&
    Number.isFinite(initialEndSec) &&
    initialEndSec > initialStartSec
      ? `${roundToTenth(initialStartSec)}:${roundToTenth(initialEndSec)}`
      : '';

  const initialFrame = useMemo(
    () =>
      computeInitialSelection({
        durationSec: source.durationSec,
        maxCapSec,
        initialStartSec,
        initialEndSec,
      }),
    [source.durationSec, maxCapSec, initialStartSec, initialEndSec],
  );

  const [selection, setSelection] = useState<SelectionWindow>(() => ({
    startSec: initialFrame.startSec,
    endSec: initialFrame.endSec,
  }));
  const [startDraft, setStartDraft] = useState<string>(() =>
    formatTrimmerTime(initialFrame.startSec),
  );
  const [endDraft, setEndDraft] = useState<string>(() =>
    formatTrimmerTime(initialFrame.endSec),
  );

  const [objectUrl, setObjectUrl] = useState<string | null>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState<number>(() => initialFrame.startSec);
  const [loopEnabled, setLoopEnabled] = useState(false);
  const [isDragOver, setIsDragOver] = useState(false);

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const rafRef = useRef<number | null>(null);
  const selectionRef = useRef<SelectionWindow>(selection);
  const loopEnabledRef = useRef<boolean>(loopEnabled);
  const lastSourceFileRef = useRef<File>(source.file);
  const lastPresetKeyRef = useRef<string>(presetKey);
  selectionRef.current = selection;
  loopEnabledRef.current = loopEnabled;

  // Reset trim bounds strictly when a genuinely new audio source or explicit preset loads.
  // Changing Stage 2 controls (Recording, Instrument, stems, Guitar tone) never mutates selection.
  useEffect(() => {
    const fileChanged = source.file !== lastSourceFileRef.current;
    const presetChanged = presetKey !== lastPresetKeyRef.current;
    if (!fileChanged && !presetChanged) {
      return;
    }
    lastSourceFileRef.current = source.file;
    lastPresetKeyRef.current = presetKey;
    const nextFrame = computeInitialSelection({
      durationSec: source.durationSec,
      maxCapSec,
      initialStartSec,
      initialEndSec,
    });
    setSelection({ startSec: nextFrame.startSec, endSec: nextFrame.endSec });
    setStartDraft(formatTrimmerTime(nextFrame.startSec));
    setEndDraft(formatTrimmerTime(nextFrame.endSec));
    setCurrentTime(nextFrame.startSec);
    setIsPlaying(false);
  }, [source.file, source.durationSec, presetKey, maxCapSec, initialStartSec, initialEndSec]);

  // If viewport transitions to a capped tier, only clamp an oversized span without resetting valid bounds
  useEffect(() => {
    if (maxCapSec === null) return;
    setSelection((prev) => {
      if (prev.endSec - prev.startSec <= maxCapSec) return prev;
      return {
        startSec: prev.startSec,
        endSec: roundToTenth(Math.min(source.durationSec, prev.startSec + maxCapSec)),
      };
    });
  }, [maxCapSec, source.durationSec]);

  // Keep numeric drafts synchronized with selection state
  useEffect(() => {
    setStartDraft(formatTrimmerTime(selection.startSec));
    setEndDraft(formatTrimmerTime(selection.endSec));
  }, [selection.startSec, selection.endSec]);

  // Scoped Object URL for `<audio>` playback (revoked immediately on change or unmount)
  useEffect(() => {
    const url = URL.createObjectURL(source.file);
    setObjectUrl(url);
    return () => {
      URL.revokeObjectURL(url);
    };
  }, [source.file]);

  const stopRaf = useCallback(() => {
    if (rafRef.current !== null && typeof window !== 'undefined') {
      window.cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
  }, []);

  const stopPlayback = useCallback(
    (snapTime?: number) => {
      stopRaf();
      const audio = audioRef.current;
      if (audio && !audio.paused) {
        try {
          audio.pause();
        } catch {
          // Ignore pause errors during teardown
        }
      }
      if (audio && typeof snapTime === 'number' && Number.isFinite(snapTime)) {
        try {
          audio.currentTime = snapTime;
        } catch {
          // Ignore seek errors before metadata is loaded
        }
        setCurrentTime(snapTime);
      }
      audioCoordinator.notifyPause(TRIMMER_AUDIO_PLAYER_ID);
      setIsPlaying(false);
    },
    [stopRaf],
  );

  const startRaf = useCallback(() => {
    stopRaf();
    if (typeof window === 'undefined') return;
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;

    let lastEmit = 0;

    const tick = (ts: number) => {
      const audio = audioRef.current;
      if (!audio || audio.paused) {
        rafRef.current = null;
        return;
      }

      const { startSec, endSec } = selectionRef.current;
      const now = Number.isFinite(audio.currentTime) ? audio.currentTime : 0;

      if (now >= endSec) {
        if (loopEnabledRef.current) {
          audio.currentTime = startSec;
          setCurrentTime(startSec);
          lastEmit = ts;
          rafRef.current = window.requestAnimationFrame(tick);
          return;
        }
        stopPlayback(endSec);
        return;
      }

      if (ts - lastEmit >= RAF_UI_EMIT_INTERVAL_MS) {
        lastEmit = ts;
        setCurrentTime(now);
      }

      rafRef.current = window.requestAnimationFrame(tick);
    };

    rafRef.current = window.requestAnimationFrame(tick);
  }, [stopRaf, stopPlayback]);

  const startPlayback = useCallback(async () => {
    const audio = audioRef.current;
    if (!audio || !objectUrl) return;

    // Synchronously lock iOS 17+ AudioSession to 'playback' inside the tap gesture
    ensurePlaybackAudioSession();
    audioCoordinator.notifyPlay(TRIMMER_AUDIO_PLAYER_ID);

    const { startSec, endSec } = selectionRef.current;
    const now = Number.isFinite(audio.currentTime) ? audio.currentTime : 0;

    // Snap playhead to Start if outside [Start, End) or right at End
    if (now < startSec || now >= endSec - 0.05) {
      try {
        audio.currentTime = startSec;
      } catch {
        // Seek will retry once metadata loads
      }
      setCurrentTime(startSec);
    }

    try {
      await audio.play();
      const actuallyPlaying = !audio.paused && !audio.ended;
      setIsPlaying(actuallyPlaying);
      if (actuallyPlaying) {
        startRaf();
      } else {
        stopRaf();
      }
    } catch {
      audioCoordinator.notifyPause(TRIMMER_AUDIO_PLAYER_ID);
      stopRaf();
      setIsPlaying(false);
    }
  }, [objectUrl, startRaf, stopRaf]);

  const togglePlayback = useCallback(async () => {
    const audio = audioRef.current;
    if (!audio || !objectUrl) return;
    if (!audio.paused) {
      stopPlayback();
    } else {
      await startPlayback();
    }
  }, [objectUrl, stopPlayback, startPlayback]);

  // Register strictly on AudioCoordinator 'media' channel and release on unmount
  useEffect(() => {
    const unregister = audioCoordinator.register(
      TRIMMER_AUDIO_PLAYER_ID,
      () => {
        stopRaf();
        const audio = audioRef.current;
        if (audio && !audio.paused) {
          try {
            audio.pause();
          } catch {
            // Ignore pause errors
          }
        }
        setIsPlaying(false);
      },
      'media',
      () => togglePlayback(),
    );

    return () => {
      stopPlayback();
      unregister();
    };
  }, [stopRaf, stopPlayback, togglePlayback]);

  // Hybrid visibility handler so backgrounded tabs still stop/loop via timeupdate
  useEffect(() => {
    const onVisChange = () => {
      const audio = audioRef.current;
      if (!audio || audio.paused) return;
      if (document.visibilityState === 'hidden') {
        stopRaf();
      } else {
        startRaf();
      }
    };
    document.addEventListener('visibilitychange', onVisChange);
    return () => document.removeEventListener('visibilitychange', onVisChange);
  }, [startRaf, stopRaf]);

  // Spacebar toggles selection playback (yields inside inputs, buttons, and modals)
  useShortcuts({
    TOGGLE_PLAYBACK: () => {
      if (!enableSpaceShortcut) return false;
      void togglePlayback();
      return true;
    },
  });

  const handleSeek = useCallback(
    (seconds: number) => {
      const clamped = Math.max(0, Math.min(source.durationSec, seconds));
      const audio = audioRef.current;
      if (audio) {
        try {
          audio.currentTime = clamped;
        } catch {
          // Ignore seek before metadata ready
        }
      }
      setCurrentTime(clamped);
    },
    [source.durationSec],
  );

  const handleSelectionChange = useCallback((next: SelectionWindow) => {
    setSelection(next);
  }, []);

  const commitStartDraft = () => {
    const parsed = parseTrimmerTimeInput(startDraft);
    if (parsed === null) {
      setStartDraft(formatTrimmerTime(selection.startSec));
      return;
    }
    const next = updateSelectionStart(selection, parsed, source.durationSec, maxCapSec, 'commit');
    setSelection(next);
    setStartDraft(formatTrimmerTime(next.startSec));
    setEndDraft(formatTrimmerTime(next.endSec));
  };

  const commitEndDraft = () => {
    const parsed = parseTrimmerTimeInput(endDraft);
    if (parsed === null) {
      setEndDraft(formatTrimmerTime(selection.endSec));
      return;
    }
    const next = updateSelectionEnd(selection, parsed, source.durationSec, maxCapSec, 'commit');
    setSelection(next);
    setStartDraft(formatTrimmerTime(next.startSec));
    setEndDraft(formatTrimmerTime(next.endSec));
  };

  const handleInputKeyDown = (which: 'start' | 'end', e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      if (which === 'start') commitStartDraft();
      else commitEndDraft();
      e.currentTarget.blur();
    }
  };

  const handleSetStartFromPlayhead = () => {
    const next = updateSelectionStart(
      selection,
      currentTime,
      source.durationSec,
      maxCapSec,
      'commit',
    );
    setSelection(next);
  };

  const handleSetEndFromPlayhead = () => {
    const next = updateSelectionEnd(
      selection,
      currentTime,
      source.durationSec,
      maxCapSec,
      'commit',
    );
    setSelection(next);
  };

  const handleReset = () => {
    const next = resetSelectionWindow(source.durationSec, maxCapSec);
    setSelection(next);
    handleSeek(next.startSec);
  };

  const effectiveRecordingMode: RecordingMode = fullMixSupported ? recordingMode : 'solo';
  const isFullMixActive = effectiveRecordingMode === 'full-mix';
  const activeFullMixStems: FullMixStemId[] =
    fullMixStems.length > 0 ? fullMixStems : ['guitar'];
  const activeFullMixList: TranscribeInstrument[] =
    fullMixInstruments.length > 0 ? fullMixInstruments : ['guitar-6'];
  const guitarStemActive = isFullMixActive && activeFullMixStems.includes('guitar');
  const bassStemActive = isFullMixActive && activeFullMixStems.includes('bass');
  const showSoloGuitarTone = !isFullMixActive && instrument === 'guitar-6';
  const showFullMixGuitarTone = guitarStemActive && fullMixGuitarVariant === 'guitar-6';

  const showDetailToggle = Boolean(isDesktop && canUseHighDetail && onChangeDetailLevel);
  const effectiveDetailLevel: TranscribeDetailLevel = showDetailToggle ? detailLevel : 'standard';
  const showHighDetailDownloadNote =
    showDetailToggle && effectiveDetailLevel === 'high-detail' && !highDetailCached;

  const handleTranscribeClick = () => {
    if (isTranscribing || !onTranscribe) return;
    stopPlayback();

    const targets: TranscribeInstrument[] = isFullMixActive
      ? [...activeFullMixList]
      : [instrument];

    const payload: TranscribeSelectionPayload = {
      file: source.file,
      fileName: source.fileName,
      startSec: selection.startSec,
      endSec: selection.endSec,
      durationSec: roundToTenth(selection.endSec - selection.startSec),
      songContext: source.songContext,
      instrument: targets[0],
      targets,
      guitarTone,
      recordingMode: effectiveRecordingMode,
      detailLevel: effectiveDetailLevel,
    };

    onTranscribe(payload);
  };

  const handleRackDragOver = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    if (!isDragOver) setIsDragOver(true);
  };

  const handleRackDragLeave = (e: DragEvent<HTMLDivElement>) => {
    if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
      setIsDragOver(false);
    }
  };

  const handleRackDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragOver(false);
    const file = e.dataTransfer.files?.[0];
    if (file) {
      stopPlayback();
      onDropNewFile(file);
    }
  };

  const selectionSpanSec = Math.max(0, roundToTenth(selection.endSec - selection.startSec));
  const summaryLabel = formatSelectionSummary(selectionSpanSec, source.durationSec, maxCapSec);
  const showLongSelectionTip = selectionSpanSec > LONG_SELECTION_TIP_SEC;

  return (
    <section
      aria-label="Audio selection trimmer"
      data-testid="audio-trimmer-rack"
      onDragOver={handleRackDragOver}
      onDragLeave={handleRackDragLeave}
      onDrop={handleRackDrop}
      className={`overflow-hidden rounded-xl border bg-surface-1 transition-colors ${
        isDragOver ? 'border-accent-border' : 'border-border-subtle'
      }`}
    >
      {/* Hidden managed <audio> element */}
      <audio
        ref={audioRef}
        src={objectUrl ?? undefined}
        preload="metadata"
        onTimeUpdate={(e) => {
          const audio = e.currentTarget;
          const now = Number.isFinite(audio.currentTime) ? audio.currentTime : 0;
          const { startSec, endSec } = selectionRef.current;
          if (!audio.paused && now >= endSec) {
            if (loopEnabledRef.current) {
              audio.currentTime = startSec;
              setCurrentTime(startSec);
              return;
            }
            stopPlayback(endSec);
            return;
          }
          setCurrentTime(now);
        }}
        onEnded={() => {
          const { startSec, endSec } = selectionRef.current;
          const audio = audioRef.current;
          if (loopEnabledRef.current && audio) {
            audio.currentTime = startSec;
            setCurrentTime(startSec);
            void audio.play().catch(() => {
              stopPlayback(endSec);
            });
            return;
          }
          stopPlayback(endSec);
        }}
      />

      {/* Slim 1-Line Source Strip (filename · duration · Change audio) */}
      {!hideSourceStrip && (
        <div
          data-testid="audio-trimmer-source-strip"
          className="flex items-center justify-between gap-3 border-b border-border-subtle px-4 py-2.5"
        >
          <div className="flex min-w-0 items-center gap-1.5 text-xs">
            <span
              title={source.fileName}
              data-testid="audio-trimmer-filename"
              className="truncate font-medium text-ink-primary"
            >
              {source.fileName}
            </span>
            <span aria-hidden="true" className="shrink-0 text-ink-muted">
              ·
            </span>
            <span
              data-testid="audio-trimmer-duration"
              className="shrink-0 font-mono text-ink-secondary tabular-nums"
            >
              {formatTrimmerTime(source.durationSec)}
            </span>
          </div>

          <button
            type="button"
            data-testid="audio-trimmer-change-btn"
            onClick={() => {
              stopPlayback();
              onRequestChangeAudio();
            }}
            className="inline-flex min-h-[44px] shrink-0 select-none items-center rounded-md px-2 text-xs font-medium text-ink-secondary transition-colors hover:bg-surface-2 hover:text-ink-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent fine-md:min-h-[32px]"
          >
            Change audio
          </button>
        </div>
      )}

      {/* Trimmer Body: Numeric Start/End Row + Waveform + Set Start/End + Calm Footnotes */}
      <div className="space-y-4 px-4 py-4 sm:px-5">
        {/* Numeric Start / End Row */}
        <div className="flex flex-col gap-2.5 md:flex-row md:items-center md:justify-between md:gap-4">
          <div className="grid grid-cols-2 gap-3 md:flex md:items-center md:gap-4">
            <label className="flex flex-col gap-1 md:flex-row md:items-center md:gap-2">
              <span className="text-xs font-medium text-ink-secondary">Start</span>
              <input
                type="text"
                inputMode="decimal"
                aria-label="Selection start time"
                data-testid="trimmer-start-input"
                value={startDraft}
                onChange={(e) => setStartDraft(e.target.value)}
                onBlur={commitStartDraft}
                onKeyDown={(e) => handleInputKeyDown('start', e)}
                className="min-h-[44px] w-full rounded-lg border border-border-subtle bg-canvas px-2.5 py-1.5 font-mono text-xs text-ink-primary tabular-nums transition-colors focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent max-md:text-base fine-md:min-h-[32px] md:w-24"
              />
            </label>

            <label className="flex flex-col gap-1 md:flex-row md:items-center md:gap-2">
              <span className="text-xs font-medium text-ink-secondary">End</span>
              <input
                type="text"
                inputMode="decimal"
                aria-label="Selection end time"
                data-testid="trimmer-end-input"
                value={endDraft}
                onChange={(e) => setEndDraft(e.target.value)}
                onBlur={commitEndDraft}
                onKeyDown={(e) => handleInputKeyDown('end', e)}
                className="min-h-[44px] w-full rounded-lg border border-border-subtle bg-canvas px-2.5 py-1.5 font-mono text-xs text-ink-primary tabular-nums transition-colors focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent max-md:text-base fine-md:min-h-[32px] md:w-24"
              />
            </label>
          </div>

          <div className="flex items-center justify-between gap-3 md:justify-end">
            <span
              data-testid="trimmer-selection-summary"
              className="font-mono text-xs font-medium text-ink-secondary tabular-nums"
            >
              {summaryLabel}
            </span>

            <button
              type="button"
              data-testid="trimmer-reset-btn"
              onClick={handleReset}
              className="inline-flex min-h-[44px] min-w-[44px] select-none items-center justify-center rounded-md px-2.5 text-xs font-medium text-ink-secondary transition-colors hover:bg-surface-2 hover:text-ink-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent fine-md:min-h-[32px] fine-md:min-w-0"
            >
              Reset
            </button>
          </div>
        </div>

        {/* Matte Studio DPR Waveform */}
        <AudioTrimmerWaveform
          peaks={source.peaks}
          durationSec={source.durationSec}
          startSec={selection.startSec}
          endSec={selection.endSec}
          currentTime={currentTime}
          maxCapSec={maxCapSec}
          isDesktop={isDesktop}
          onChangeSelection={handleSelectionChange}
          onSeek={handleSeek}
        />

        {/* Quiet Set Start / Set End Snap Controls */}
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            data-testid="trimmer-set-start-btn"
            onClick={handleSetStartFromPlayhead}
            className="inline-flex min-h-[44px] flex-1 select-none items-center justify-center rounded-lg border border-border-subtle bg-surface-2 px-3 text-xs font-medium text-ink-primary transition-colors hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent sm:flex-none fine-md:min-h-[32px]"
          >
            Set start
          </button>

          <button
            type="button"
            data-testid="trimmer-set-end-btn"
            onClick={handleSetEndFromPlayhead}
            className="inline-flex min-h-[44px] flex-1 select-none items-center justify-center rounded-lg border border-border-subtle bg-surface-2 px-3 text-xs font-medium text-ink-primary transition-colors hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent sm:flex-none fine-md:min-h-[32px]"
          >
            Set end
          </button>
        </div>

        {/* Calm Neutral Footnote (zero amber callout boxes) */}
        {showLongSelectionTip && (
          <div className="space-y-1 text-xs leading-relaxed text-ink-secondary">
            <p data-testid="trimmer-long-selection-tip">
              Longer selections take more time and work best on steady solo recordings.
            </p>
          </div>
        )}
      </div>

      {/* Compact Hairline-Divided Stage 2 Source Controls Row */}
      <div
        data-testid="trimmer-source-controls"
        className="space-y-2 border-t border-border-subtle px-4 py-2.5 sm:px-5"
      >
        <div className="flex flex-col gap-2.5 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between sm:gap-x-4 sm:gap-y-2">
          <div
            data-testid="trimmer-recording-group"
            className="flex items-center justify-between gap-3 sm:justify-start"
          >
            <span className="w-20 shrink-0 text-xs font-medium text-ink-secondary sm:w-auto">Recording</span>
            <div
              role="radiogroup"
              aria-label="Recording type"
              className="grid flex-1 grid-cols-2 rounded-lg border border-border-subtle bg-canvas p-0.5 sm:inline-grid sm:flex-none"
            >
              {(
                [
                  { id: 'solo', label: 'Solo' },
                  { id: 'full-mix', label: 'Full mix' },
                ] as ReadonlyArray<{ id: RecordingMode; label: string }>
              ).map((opt) => {
                const active = effectiveRecordingMode === opt.id;
                const optionDisabled = isTranscribing || (opt.id === 'full-mix' && !fullMixSupported);
                return (
                  <button
                    key={opt.id}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    aria-disabled={optionDisabled || undefined}
                    disabled={optionDisabled}
                    data-testid={`trimmer-recording-${opt.id}`}
                    onClick={() => {
                      if (!optionDisabled) {
                        onChangeRecordingMode(opt.id);
                      }
                    }}
                    className={`inline-flex min-h-[44px] min-w-[44px] select-none items-center justify-center whitespace-nowrap rounded-md px-2.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:cursor-not-allowed disabled:opacity-45 fine-md:min-h-[30px] fine-md:min-w-0 md:px-3 ${
                      active
                        ? 'bg-surface-2 text-ink-primary ring-1 ring-border-strong'
                        : 'text-ink-secondary hover:text-ink-primary'
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>

          <div
            data-testid="trimmer-instrument-group"
            className={
              isFullMixActive
                ? 'flex flex-col gap-1.5 sm:flex-row sm:items-center sm:justify-start sm:gap-3'
                : 'flex items-center justify-between gap-3 sm:justify-start'
            }
          >
            <span className="w-20 shrink-0 text-xs font-medium text-ink-secondary sm:w-auto">
              {isFullMixActive ? 'Instruments' : 'Instrument'}
            </span>
            {isFullMixActive ? (
              <div
                role="group"
                aria-label="Full mix instruments"
                data-testid="trimmer-full-mix-stems"
                className="grid w-full grid-cols-3 gap-1.5 sm:inline-flex sm:w-auto sm:flex-none sm:flex-wrap sm:items-center sm:gap-0.5 sm:rounded-lg sm:border sm:border-border-subtle sm:bg-canvas sm:p-0.5"
              >
                {ALL_FULL_MIX_STEMS.map((stemId) => {
                  const implemented = isFullMixStemImplemented(stemId);
                  const active = implemented && activeFullMixStems.includes(stemId);
                  const isLastActive = active && activeFullMixStems.length <= 1;
                  const disabled = isTranscribing || !implemented;
                  return (
                    <button
                      key={stemId}
                      type="button"
                      aria-pressed={active}
                      aria-disabled={disabled || undefined}
                      disabled={disabled}
                      title={
                        !implemented
                          ? 'Coming soon'
                          : isLastActive
                            ? 'Keep at least one instrument selected'
                            : undefined
                      }
                      data-testid={`trimmer-stem-${stemId}`}
                      onClick={() => {
                        if (!disabled) {
                          onToggleFullMixStem(stemId);
                        }
                      }}
                      className={`inline-flex min-h-[44px] min-w-[44px] select-none items-center justify-center whitespace-nowrap rounded-md px-2.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:cursor-not-allowed disabled:opacity-45 fine-md:min-h-[30px] fine-md:min-w-0 ${
                        active
                          ? 'bg-surface-2 text-ink-primary ring-1 ring-border-strong'
                          : 'border border-border-subtle bg-canvas text-ink-secondary hover:text-ink-primary sm:border-0 sm:bg-transparent'
                      }`}
                    >
                      {FULL_MIX_STEM_LABELS[stemId]}
                    </button>
                  );
                })}
              </div>
            ) : (
              <select
                aria-label="Source instrument"
                data-testid="trimmer-instrument-select"
                disabled={isTranscribing}
                value={instrument}
                onChange={(e) => {
                  const next = e.target.value as TranscribeInstrument;
                  if (isInstrumentImplemented(next)) {
                    onChangeInstrument(next);
                  }
                }}
                className="min-h-[44px] flex-1 rounded-lg border border-border-subtle bg-canvas px-2.5 text-xs font-medium text-ink-primary transition-colors focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent disabled:opacity-50 max-md:text-base fine-md:min-h-[32px] sm:flex-none sm:min-w-[164px]"
              >
                {ALL_TRANSCRIBE_INSTRUMENTS.map((instId) => {
                  const implemented = isInstrumentImplemented(instId);
                  const label = getTrackDisplayLabel(instId);
                  return (
                    <option key={instId} value={instId} disabled={!implemented}>
                      {implemented ? label : `${label} (Coming soon)`}
                    </option>
                  );
                })}
              </select>
            )}
          </div>

          {showSoloGuitarTone && (
            <div
              data-testid="trimmer-tone-group"
              className="flex items-center justify-between gap-3 sm:justify-end"
            >
              <span className="w-20 shrink-0 text-xs font-medium text-ink-secondary sm:w-auto">
                Guitar tone
              </span>
              <div
                role="radiogroup"
                aria-label="Guitar tone"
                className="grid flex-1 grid-cols-2 rounded-lg border border-border-subtle bg-canvas p-0.5 sm:inline-grid sm:flex-none"
              >
                {(
                  [
                    { id: 'clean', label: 'Clean / Acoustic' },
                    { id: 'distorted', label: 'Distorted' },
                  ] as ReadonlyArray<{ id: GuitarToneMode; label: string }>
                ).map((opt) => {
                  const active = guitarTone === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      role="radio"
                      aria-checked={active}
                      disabled={isTranscribing}
                      data-testid={`trimmer-tone-${opt.id}`}
                      onClick={() => onChangeGuitarTone(opt.id)}
                      className={`inline-flex min-h-[44px] min-w-[44px] select-none items-center justify-center whitespace-nowrap rounded-md px-2.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-50 fine-md:min-h-[30px] fine-md:min-w-0 md:px-3 ${
                        active
                          ? 'bg-surface-2 text-ink-primary ring-1 ring-border-strong'
                          : 'text-ink-secondary hover:text-ink-primary'
                      }`}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {showDetailToggle && (
            <div
              data-testid="trimmer-detail-group"
              className="flex items-center justify-between gap-3 sm:justify-end"
            >
              <span className="w-20 shrink-0 text-xs font-medium text-ink-secondary sm:w-auto">
                Detail
              </span>
              <div
                role="radiogroup"
                aria-label="Transcription detail"
                className="grid flex-1 grid-cols-2 rounded-lg border border-border-subtle bg-canvas p-0.5 sm:inline-grid sm:flex-none"
              >
                {(
                  [
                    { id: 'standard', label: 'Standard' },
                    { id: 'high-detail', label: 'High detail' },
                  ] as ReadonlyArray<{ id: TranscribeDetailLevel; label: string }>
                ).map((opt) => {
                  const active = effectiveDetailLevel === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      role="radio"
                      aria-checked={active}
                      disabled={isTranscribing}
                      data-testid={`trimmer-detail-${opt.id}`}
                      onClick={() => onChangeDetailLevel?.(opt.id)}
                      className={`inline-flex min-h-[44px] min-w-[44px] select-none items-center justify-center whitespace-nowrap rounded-md px-2.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-50 fine-md:min-h-[30px] fine-md:min-w-0 md:px-3 ${
                        active
                          ? 'bg-surface-2 text-ink-primary ring-1 ring-border-strong'
                          : 'text-ink-secondary hover:text-ink-primary'
                      }`}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        {showHighDetailDownloadNote && (
          <p
            data-testid="trimmer-high-detail-note"
            className="text-xs leading-relaxed text-ink-secondary"
          >
            {T3_HIGH_DETAIL_DOWNLOAD_NOTE}
          </p>
        )}

        {/* Inline Full-Mix Fretted Sub-Rows (Desktop only when Guitar and/or Bass stem is active) */}
        {isFullMixActive && (guitarStemActive || bassStemActive) && (
          <div
            data-testid="trimmer-full-mix-subrows"
            className="flex flex-wrap items-center gap-x-5 gap-y-2 border-t border-border-subtle pt-2"
          >
            {guitarStemActive && (
              <div
                data-testid="trimmer-guitar-variant-row"
                className="flex flex-wrap items-center gap-x-4 gap-y-2"
              >
                <div className="flex items-center gap-2.5">
                  <span className="text-xs font-medium text-ink-secondary">Guitar</span>
                  <div
                    role="radiogroup"
                    aria-label="Guitar variant"
                    className="inline-flex items-center rounded-lg border border-border-subtle bg-canvas p-0.5"
                  >
                    {GUITAR_FAMILY_OPTIONS.map((opt) => {
                      const active = fullMixGuitarVariant === opt.id;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          role="radio"
                          aria-checked={active}
                          disabled={isTranscribing}
                          data-testid={`trimmer-guitar-variant-${opt.id}`}
                          onClick={() => onChangeFullMixGuitarVariant(opt.id)}
                          className={`inline-flex min-h-[44px] min-w-[44px] select-none items-center justify-center whitespace-nowrap rounded-md px-2.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-50 fine-md:min-h-[28px] fine-md:min-w-0 ${
                            active
                              ? 'bg-surface-2 text-ink-primary ring-1 ring-border-strong'
                              : 'text-ink-secondary hover:text-ink-primary'
                          }`}
                        >
                          {opt.label}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {showFullMixGuitarTone && (
                  <div
                    data-testid="trimmer-tone-group"
                    className="flex items-center gap-2.5"
                  >
                    <span className="text-xs font-medium text-ink-secondary">Tone</span>
                    <div
                      role="radiogroup"
                      aria-label="Guitar tone"
                      className="inline-grid grid-cols-2 rounded-lg border border-border-subtle bg-canvas p-0.5"
                    >
                      {(
                        [
                          { id: 'clean', label: 'Clean / Acoustic' },
                          { id: 'distorted', label: 'Distorted' },
                        ] as ReadonlyArray<{ id: GuitarToneMode; label: string }>
                      ).map((opt) => {
                        const active = guitarTone === opt.id;
                        return (
                          <button
                            key={opt.id}
                            type="button"
                            role="radio"
                            aria-checked={active}
                            disabled={isTranscribing}
                            data-testid={`trimmer-tone-${opt.id}`}
                            onClick={() => onChangeGuitarTone(opt.id)}
                            className={`inline-flex min-h-[44px] min-w-[44px] select-none items-center justify-center whitespace-nowrap rounded-md px-2.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-50 fine-md:min-h-[28px] fine-md:min-w-0 ${
                              active
                                ? 'bg-surface-2 text-ink-primary ring-1 ring-border-strong'
                                : 'text-ink-secondary hover:text-ink-primary'
                            }`}
                          >
                            {opt.label}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>
            )}

            {bassStemActive && (
              <div
                data-testid="trimmer-bass-variant-row"
                className="flex items-center gap-2.5"
              >
                <span className="text-xs font-medium text-ink-secondary">Bass</span>
                <div
                  role="radiogroup"
                  aria-label="Bass variant"
                  className="inline-flex items-center rounded-lg border border-border-subtle bg-canvas p-0.5"
                >
                  {BASS_FAMILY_OPTIONS.map((opt) => {
                    const active = fullMixBassVariant === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        role="radio"
                        aria-checked={active}
                        disabled={isTranscribing}
                        data-testid={`trimmer-bass-variant-${opt.id}`}
                        onClick={() => onChangeFullMixBassVariant(opt.id)}
                        className={`inline-flex min-h-[44px] min-w-[44px] select-none items-center justify-center whitespace-nowrap rounded-md px-2.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-50 fine-md:min-h-[28px] fine-md:min-w-0 ${
                          active
                            ? 'bg-surface-2 text-ink-primary ring-1 ring-border-strong'
                            : 'text-ink-secondary hover:text-ink-primary'
                        }`}
                      >
                        {opt.label}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        )}

        {!fullMixSupported && (
          <p
            data-testid="trimmer-full-mix-note"
            className="text-xs leading-relaxed text-ink-secondary"
          >
            {FULL_MIX_DESKTOP_ONLY_NOTE}
          </p>
        )}
      </div>

      {/* Minimal Action Footer */}
      <div className="flex flex-col gap-3 border-t border-border-subtle bg-inset px-4 py-3 sm:px-5 md:flex-row md:items-center md:justify-between">
        <div className="flex items-center justify-between gap-3 md:justify-start">
          <div className="flex items-center gap-3">
            <button
              type="button"
              data-testid="trimmer-play-toggle-btn"
              onClick={() => void togglePlayback()}
              aria-label={isPlaying ? 'Stop selection playback' : 'Play selection'}
              className="inline-flex h-11 w-11 shrink-0 select-none items-center justify-center rounded-full bg-ink-primary text-canvas transition-opacity hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-1 focus-visible:ring-offset-inset fine-md:h-10 fine-md:w-10"
            >
              {isPlaying ? (
                <Square className="h-3.5 w-3.5 fill-current" />
              ) : (
                <Play className="ml-0.5 h-4 w-4 fill-current" />
              )}
            </button>

            <span
              data-testid="trimmer-playhead-time"
              className="font-mono text-xs font-medium text-ink-primary tabular-nums"
            >
              {formatTrimmerTime(currentTime)}
            </span>
          </div>

          <button
            type="button"
            data-testid="trimmer-loop-toggle-btn"
            aria-pressed={loopEnabled}
            onClick={() => setLoopEnabled((v) => !v)}
            className={`inline-flex min-h-[44px] select-none items-center gap-1.5 rounded-lg border px-3 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent fine-md:min-h-[32px] md:px-2.5 ${
              loopEnabled
                ? 'border-accent-border bg-accent-soft text-accent'
                : 'border-border-subtle bg-surface-2 text-ink-secondary hover:bg-surface-hover hover:text-ink-primary'
            }`}
          >
            <Repeat className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>Loop</span>
          </button>
        </div>

        <div className="flex w-full items-center gap-2 md:w-auto">
          {onClose && (
            <button
              type="button"
              data-testid="trimmer-close-btn"
              disabled={isTranscribing}
              onClick={() => {
                stopPlayback();
                onClose();
              }}
              className="inline-flex min-h-[44px] select-none items-center justify-center rounded-lg border border-border-strong bg-surface-2 px-3.5 py-2 text-xs font-medium text-ink-primary transition-colors hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:cursor-not-allowed disabled:opacity-50 fine-md:min-h-[36px]"
            >
              Close
            </button>
          )}

          {/* Viewport's Single Solid Amber Primary CTA */}
          <button
            type="button"
            data-testid="trimmer-transcribe-cta"
            disabled={isTranscribing}
            onClick={handleTranscribeClick}
            className="inline-flex min-h-[44px] flex-1 select-none items-center justify-center rounded-lg bg-accent-bg px-4 py-2 text-xs font-semibold text-accent-fg transition-colors hover:bg-accent-bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-1 focus-visible:ring-offset-inset disabled:cursor-not-allowed disabled:opacity-50 fine-md:min-h-[36px] md:flex-none"
          >
            Transcribe selection
          </button>
        </div>
      </div>
    </section>
  );
}
