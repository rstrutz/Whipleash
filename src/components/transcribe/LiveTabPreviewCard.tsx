import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from 'react';
import { Loader2, WifiOff } from 'lucide-react';
import type * as AlphaTabTypes from '@coderline/alphatab/core';
import { useTheme } from '../../context/ThemeContext';
import { useIsDesktop } from '../../hooks/useMediaQuery';
import type { AuditionSpeed } from '../../transcribe/auditionSync';
import type { DraftTabDocument } from '../../transcribe/draftDocument';
import { applyTranscribeEngraverTheme } from '../../transcribe/engraverTheme';
import { TRANSCRIBE_NO_NOTES_MESSAGE } from '../../transcribe/messages';
import type { TranscribeInstrument } from '../../transcribe/tunings';
import {
  createDebouncedTask,
  getNotationUpdateDebounceMs,
  getTrackDisplayLabel,
  type DebouncedTask,
} from '../../transcribe/workbenchLogic';
import {
  ALPHATAB_FONT_DIR,
  loadAlphaTab,
  type AlphaTabModule,
} from '../../utils/alphaTabLoader';
import {
  ensurePlaybackAudioSession,
  unlockWebAudioContextSync,
} from '../../utils/audioCoordinator';
import {
  SoundfontOfflineError,
  fetchSoundfontBuffer,
} from '../../utils/soundfontCache';
import { ErrorBoundary } from '../ErrorBoundary';

export type PreviewDisplayMode = 'tab' | 'tab-staff' | 'staff' | 'text';

const FRETTED_PREVIEW_MODES: ReadonlyArray<{ id: PreviewDisplayMode; label: string }> = [
  { id: 'tab', label: 'Tab' },
  { id: 'tab-staff', label: 'Tab + Staff' },
  { id: 'text', label: 'Text' },
];

const DRUM_PREVIEW_MODES: ReadonlyArray<{ id: PreviewDisplayMode; label: string }> = [
  { id: 'staff', label: 'Staff' },
  { id: 'text', label: 'Text' },
];

function getAllowedPreviewModes(
  instrument: TranscribeInstrument,
): ReadonlyArray<{ id: PreviewDisplayMode; label: string }> {
  if (instrument === 'vocals' || instrument === 'piano') return [];
  if (instrument === 'drums') return DRUM_PREVIEW_MODES;
  return FRETTED_PREVIEW_MODES;
}

function getDefaultPreviewMode(instrument: TranscribeInstrument): PreviewDisplayMode {
  return instrument === 'vocals' || instrument === 'piano' || instrument === 'drums'
    ? 'staff'
    : 'tab';
}

function normalizePreviewModeForInstrument(
  current: PreviewDisplayMode,
  instrument: TranscribeInstrument,
): PreviewDisplayMode {
  if (instrument === 'vocals' || instrument === 'piano') return 'staff';
  if (instrument === 'drums') return current === 'text' ? 'text' : 'staff';
  return current === 'staff' ? 'tab' : current;
}

const RESIZE_DEBOUNCE_MS = 180;
const MONOSPACE_STACK =
  'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace';

const OFFLINE_ENGINE_MESSAGE =
  'Connect online once to load the tab view on this device. You can still view the Text tab now.';
const OFFLINE_VOCAL_ENGINE_MESSAGE =
  'Connect online once to load the score view on this device.';
const OFFLINE_SOUNDBANK_MESSAGE =
  'Connect online once to download instrument audio for tab playback. Original audio still works offline.';

function getEngraverAudioContext(api: AlphaTabTypes.AlphaTabApi | null): AudioContext | null {
  const output = api?.player?.output as
    | (AlphaTabTypes.synth.ISynthOutput & { context?: AudioContext | null })
    | undefined;
  return output?.context ?? null;
}

function getStaveProfile(
  engine: AlphaTabModule,
  mode: PreviewDisplayMode,
): AlphaTabTypes.StaveProfile {
  if (mode === 'staff') return engine.StaveProfile.Score;
  if (mode === 'tab-staff') return engine.StaveProfile.ScoreTab;
  return engine.StaveProfile.Tab;
}

export interface LiveTabPreviewHandle {
  primeAudioInGesture: () => void;
  ensureSoundbankReady: () => Promise<boolean>;
  playFromTabSec: (tabSec: number, speed: AuditionSpeed, volume: number) => void;
  seekToTabSec: (tabSec: number) => void;
  setPlaybackSpeed: (speed: AuditionSpeed) => void;
  setVolume: (volume: number) => void;
  stop: () => void;
  isSoundbankReady: () => boolean;
}

interface LiveTabPreviewCardProps {
  draft: DraftTabDocument;
  scoreNotation: string;
  asciiTab: string;
  selectionDurationSec: number;
  activeTrack: TranscribeInstrument;
  availableTracks: readonly TranscribeInstrument[];
  onSelectTrack?: (instrument: TranscribeInstrument) => void;
  onBarClick: (barIndex: number) => void;
  onTabPositionChanged: (tabSec: number, barNumber: number) => void;
  onTabPlaybackStateChanged: (playing: boolean) => void;
  onTabPlaybackFinished: () => void;
  onSoundbankLoadingChanged: (loading: boolean) => void;
  onAudioNotice: (message: string | null) => void;
}

const LiveTabPreviewCore = forwardRef<LiveTabPreviewHandle, LiveTabPreviewCardProps>(
  function LiveTabPreviewCore(
    {
      draft,
      scoreNotation,
      asciiTab,
      selectionDurationSec,
      activeTrack,
      availableTracks,
      onSelectTrack,
      onBarClick,
      onTabPositionChanged,
      onTabPlaybackStateChanged,
      onTabPlaybackFinished,
      onSoundbankLoadingChanged,
      onAudioNotice,
    },
    ref,
  ) {
    const { theme } = useTheme();
    const isDesktop = useIsDesktop();

    const [displayMode, setDisplayMode] = useState<PreviewDisplayMode>(() =>
      getDefaultPreviewMode(activeTrack),
    );
    const [engineLoading, setEngineLoading] = useState(true);
    const [engineOffline, setEngineOffline] = useState(false);
    const [renderError, setRenderError] = useState<string | null>(null);

    const scrollContainerRef = useRef<HTMLDivElement | null>(null);
    const mountNodeRef = useRef<HTMLDivElement | null>(null);
    const apiRef = useRef<AlphaTabTypes.AlphaTabApi | null>(null);
    const engineRef = useRef<AlphaTabModule | null>(null);
    const scoreRef = useRef<AlphaTabTypes.model.Score | null>(null);
    const soundbankReadyRef = useRef(false);
    const activatingRef = useRef<Promise<boolean> | null>(null);
    const audioCtxCleanupRef = useRef<(() => void) | null>(null);
    const resizeTimerRef = useRef<number | null>(null);
    const lastWidthRef = useRef<number>(0);
    const lastPushedNotationRef = useRef<string>('');
    const debouncedPushRef = useRef<DebouncedTask<string> | null>(null);
    const desiredSpeedRef = useRef<AuditionSpeed>(1);
    const desiredVolumeRef = useRef<number>(1);
    const themeRef = useRef(theme);
    themeRef.current = theme;
    const isDesktopRef = useRef(isDesktop);
    isDesktopRef.current = isDesktop;
    const displayModeRef = useRef(displayMode);
    displayModeRef.current = displayMode;
    const activeTrackRef = useRef(activeTrack);
    activeTrackRef.current = activeTrack;
    const scoreNotationRef = useRef(scoreNotation);
    scoreNotationRef.current = scoreNotation;

    const onBarClickRef = useRef(onBarClick);
    onBarClickRef.current = onBarClick;
    const onTabPositionChangedRef = useRef(onTabPositionChanged);
    onTabPositionChangedRef.current = onTabPositionChanged;
    const onTabPlaybackStateChangedRef = useRef(onTabPlaybackStateChanged);
    onTabPlaybackStateChangedRef.current = onTabPlaybackStateChanged;
    const onTabPlaybackFinishedRef = useRef(onTabPlaybackFinished);
    onTabPlaybackFinishedRef.current = onTabPlaybackFinished;
    const onSoundbankLoadingChangedRef = useRef(onSoundbankLoadingChanged);
    onSoundbankLoadingChangedRef.current = onSoundbankLoadingChanged;
    const onAudioNoticeRef = useRef(onAudioNotice);
    onAudioNoticeRef.current = onAudioNotice;

    const attachAudioContextInterruptListener = useCallback(
      (api: AlphaTabTypes.AlphaTabApi | null) => {
        audioCtxCleanupRef.current?.();
        audioCtxCleanupRef.current = null;
        const ctx = getEngraverAudioContext(api);
        if (!ctx || typeof ctx.addEventListener !== 'function') return;

        const onStateChange = () => {
          const state = ctx.state as AudioContextState | 'interrupted';
          if (state === 'interrupted') {
            try {
              apiRef.current?.pause();
            } catch {
              // Ignore pause errors on interrupted audio session
            }
          }
        };

        ctx.addEventListener('statechange', onStateChange);
        audioCtxCleanupRef.current = () => {
          ctx.removeEventListener('statechange', onStateChange);
        };
      },
      [],
    );

    const primeAudioInGesture = useCallback(() => {
      ensurePlaybackAudioSession();
      const api = apiRef.current;
      const engine = engineRef.current;
      if (!api || !engine) {
        unlockWebAudioContextSync(null);
        return;
      }

      if (
        !soundbankReadyRef.current &&
        api.settings.player.playerMode !== engine.PlayerMode.EnabledSynthesizer
      ) {
        api.settings.player.playerMode = engine.PlayerMode.EnabledSynthesizer;
        api.settings.player.soundFont = null;
        api.settings.player.enableCursor = true;
        api.settings.player.scrollMode = engine.ScrollMode.OffScreen;
        api.settings.player.enableSeekToClick = false;
        api.settings.player.enablePlaybackRangeSelection = false;
        if (scrollContainerRef.current) {
          api.settings.player.scrollElement = scrollContainerRef.current;
        }
        api.updateSettings();
      }

      try {
        api.player?.output?.activate();
      } catch {
        // Ignore transient output activation errors
      }
      unlockWebAudioContextSync(getEngraverAudioContext(api));
    }, []);

    const ensureSoundbankReady = useCallback(async (): Promise<boolean> => {
      if (soundbankReadyRef.current) return true;
      if (activatingRef.current) return activatingRef.current;

      const api = apiRef.current;
      const engine = engineRef.current;
      if (!api || !engine) return false;

      const promise = (async (): Promise<boolean> => {
        onSoundbankLoadingChangedRef.current(true);
        onAudioNoticeRef.current(null);

        try {
          const sfBytes = await fetchSoundfontBuffer();
          if (!apiRef.current) return false;

          if (api.settings.player.playerMode !== engine.PlayerMode.EnabledSynthesizer) {
            api.settings.player.playerMode = engine.PlayerMode.EnabledSynthesizer;
            api.settings.player.soundFont = null;
            api.settings.player.enableCursor = true;
            api.settings.player.scrollMode = engine.ScrollMode.OffScreen;
            api.settings.player.enableSeekToClick = false;
            api.settings.player.enablePlaybackRangeSelection = false;
            if (scrollContainerRef.current) {
              api.settings.player.scrollElement = scrollContainerRef.current;
            }
            api.updateSettings();
          }

          await new Promise<void>((resolve, reject) => {
            let settled = false;
            const finish = () => {
              if (settled) return;
              settled = true;
              window.clearTimeout(timeoutId);
              offSf();
              offReady();
              resolve();
            };
            const timeoutId = window.setTimeout(finish, 6000);

            const offSf = api.soundFontLoaded.on(() => {
              if (api.isReadyForPlayback) finish();
            });
            const offReady = api.playerReady.on(() => {
              if (api.isReadyForPlayback) finish();
            });

            const ok = api.loadSoundFont(sfBytes, false);
            if (!ok) {
              window.clearTimeout(timeoutId);
              offSf();
              offReady();
              settled = true;
              reject(new Error('Could not load instrument audio.'));
              return;
            }
            if (api.isReadyForPlayback) {
              finish();
            }
          });

          soundbankReadyRef.current = true;
          attachAudioContextInterruptListener(api);
          api.playbackSpeed = desiredSpeedRef.current;
          api.masterVolume = desiredVolumeRef.current;
          return true;
        } catch (err) {
          if (!soundbankReadyRef.current && apiRef.current && engineRef.current) {
            try {
              apiRef.current.settings.player.playerMode = engineRef.current.PlayerMode.Disabled;
              apiRef.current.updateSettings();
            } catch {
              // Ignore teardown errors
            }
          }
          if (err instanceof SoundfontOfflineError) {
            onAudioNoticeRef.current(OFFLINE_SOUNDBANK_MESSAGE);
          } else {
            onAudioNoticeRef.current(
              'Could not start tab playback on this device. Try Original audio mode instead.',
            );
          }
          return false;
        } finally {
          onSoundbankLoadingChangedRef.current(false);
          activatingRef.current = null;
        }
      })();

      activatingRef.current = promise;
      return promise;
    }, [attachAudioContextInterruptListener]);

    useImperativeHandle(
      ref,
      () => ({
        primeAudioInGesture,
        ensureSoundbankReady,
        playFromTabSec: (tabSec: number, speed: AuditionSpeed, volume: number) => {
          const api = apiRef.current;
          if (!api || !soundbankReadyRef.current) return;
          desiredSpeedRef.current = speed;
          desiredVolumeRef.current = volume;
          try {
            api.playbackSpeed = speed;
            api.masterVolume = volume;
            api.timePosition = Math.max(0, Math.round(tabSec * 1000));
            api.play();
          } catch {
            // Ignore transient playback start errors
          }
        },
        seekToTabSec: (tabSec: number) => {
          const api = apiRef.current;
          if (!api || !soundbankReadyRef.current) return;
          try {
            api.timePosition = Math.max(0, Math.round(tabSec * 1000));
          } catch {
            // Ignore seek errors
          }
        },
        setPlaybackSpeed: (speed: AuditionSpeed) => {
          desiredSpeedRef.current = speed;
          const api = apiRef.current;
          if (!api || !soundbankReadyRef.current) return;
          if (Math.abs(api.playbackSpeed - speed) > 1e-6) {
            api.playbackSpeed = speed;
          }
        },
        setVolume: (volume: number) => {
          desiredVolumeRef.current = volume;
          const api = apiRef.current;
          if (!api || !soundbankReadyRef.current) return;
          api.masterVolume = volume;
        },
        stop: () => {
          const api = apiRef.current;
          if (!api || !soundbankReadyRef.current) return;
          try {
            api.pause();
          } catch {
            // Ignore pause errors
          }
        },
        isSoundbankReady: () => soundbankReadyRef.current,
      }),
      [primeAudioInGesture, ensureSoundbankReady],
    );

    // Stage 1: Visual-First lazy score engraving (ZERO SoundFont fetch on mount)
    useEffect(() => {
      const mountEl = mountNodeRef.current;
      if (!mountEl) return;

      let cancelled = false;
      setEngineLoading(true);
      setEngineOffline(false);
      setRenderError(null);
      soundbankReadyRef.current = false;
      activatingRef.current = null;
      mountEl.innerHTML = '';

      void (async () => {
        try {
          const engine = await loadAlphaTab();
          if (cancelled) return;
          engineRef.current = engine;

          const settings = new engine.Settings();
          settings.core.useWorkers = true;
          settings.core.fontDirectory = ALPHATAB_FONT_DIR;
          settings.core.includeNoteBounds = true;
          settings.display.scale = isDesktopRef.current ? 0.95 : 0.85;
          settings.display.staveProfile = getStaveProfile(engine, displayModeRef.current);
          // Strictly visual-first: player disabled and soundFont null until first Play tap in Tab/Both
          settings.player.playerMode = engine.PlayerMode.Disabled;
          settings.player.soundFont = null;
          settings.player.scrollMode = engine.ScrollMode.OffScreen;
          settings.player.enableSeekToClick = false;
          settings.player.enablePlaybackRangeSelection = false;
          if (scrollContainerRef.current) {
            settings.player.scrollElement = scrollContainerRef.current;
          }
          applyTranscribeEngraverTheme(engine, settings, themeRef.current);

          const api = new engine.AlphaTabApi(mountEl, settings);
          apiRef.current = api;

          api.error.on((err: unknown) => {
            if (cancelled) return;
            const msg = err instanceof Error ? err.message : String(err);
            if (
              typeof navigator !== 'undefined' &&
              !navigator.onLine &&
              /worker|fetch|network|import/i.test(msg)
            ) {
              setEngineOffline(true);
            } else {
              const scoreOnly =
                activeTrackRef.current === 'vocals' || activeTrackRef.current === 'piano';
              setRenderError(
                scoreOnly
                  ? 'Could not render score preview. Please try again.'
                  : 'Could not render tab preview. Switch to Text view to inspect the tab.',
              );
            }
            setEngineLoading(false);
          });

          api.scoreLoaded.on((loadedScore) => {
            if (cancelled) return;
            scoreRef.current = loadedScore;
            setRenderError(null);
          });

          api.renderFinished.on(() => {
            if (cancelled) return;
            setRenderError(null);
            setEngineLoading(false);
          });

          api.beatMouseDown.on((beat) => {
            if (cancelled) return;
            const barIdx = beat?.voice?.bar?.index;
            if (typeof barIdx === 'number' && Number.isFinite(barIdx)) {
              onBarClickRef.current(barIdx);
            }
          });

          api.playerReady.on(() => {
            if (cancelled || !soundbankReadyRef.current) return;
            api.playbackSpeed = desiredSpeedRef.current;
            api.masterVolume = desiredVolumeRef.current;
          });

          api.playerStateChanged.on((args) => {
            if (cancelled) return;
            const playing = args.state === engine.synth.PlayerState.Playing;
            onTabPlaybackStateChangedRef.current(playing);
          });

          api.playerPositionChanged.on((args) => {
            if (cancelled) return;
            const score = scoreRef.current;
            let barNumber = 1;
            if (score && score.masterBars.length > 0) {
              const tick = args.currentTick;
              let lo = 0;
              let hi = score.masterBars.length - 1;
              while (lo < hi) {
                const mid = (lo + hi + 1) >> 1;
                if (score.masterBars[mid].start <= tick) {
                  lo = mid;
                } else {
                  hi = mid - 1;
                }
              }
              barNumber = lo + 1;
            }
            onTabPositionChangedRef.current(Math.max(0, args.currentTime / 1000), barNumber);
          });

          api.playerFinished.on(() => {
            if (cancelled) return;
            onTabPlaybackFinishedRef.current();
          });

          const initialNotation = scoreNotationRef.current;
          lastPushedNotationRef.current = initialNotation;
          setRenderError(null);
          api.tex(initialNotation);
        } catch (err) {
          if (cancelled) return;
          const msg = err instanceof Error ? err.message : String(err);
          const isOffline =
            (typeof navigator !== 'undefined' && !navigator.onLine) ||
            /Failed to fetch|ChunkLoadError|Importing a module script failed|network/i.test(msg);
          if (isOffline && typeof navigator !== 'undefined' && !navigator.onLine) {
            setEngineOffline(true);
          } else {
            const scoreOnly =
              activeTrackRef.current === 'vocals' || activeTrackRef.current === 'piano';
            setRenderError(
              scoreOnly
                ? 'Could not load score preview. Please try again.'
                : 'Could not load tab preview. Switch to Text view to inspect the tab.',
            );
          }
          setEngineLoading(false);
        }
      })();

      return () => {
        cancelled = true;
        debouncedPushRef.current?.cancel();
        debouncedPushRef.current = null;
        audioCtxCleanupRef.current?.();
        audioCtxCleanupRef.current = null;
        const api = apiRef.current;
        apiRef.current = null;
        scoreRef.current = null;
        soundbankReadyRef.current = false;
        activatingRef.current = null;
        if (api) {
          try {
            api.destroy();
          } catch {
            // Ignore teardown errors
          }
        }
      };
    }, []);

    // Push updated notation live (immediate <= 2:00, 150ms debounced > 2:00)
    useEffect(() => {
      const debounceMs = getNotationUpdateDebounceMs(selectionDurationSec);
      const task = createDebouncedTask<string>((nextNotation) => {
        const api = apiRef.current;
        const engine = engineRef.current;
        if (!api) return;
        if (nextNotation === lastPushedNotationRef.current) return;
        lastPushedNotationRef.current = nextNotation;
        setRenderError(null);
        try {
          if (engine && displayModeRef.current !== 'text') {
            const targetProfile = getStaveProfile(engine, displayModeRef.current);
            if (api.settings.display.staveProfile !== targetProfile) {
              api.settings.display.staveProfile = targetProfile;
              api.updateSettings();
            }
          }
          api.tex(nextNotation);
        } catch {
          // Ignore transient notation update errors
        }
      }, debounceMs);
      debouncedPushRef.current = task;
      return () => {
        task.cancel();
        if (debouncedPushRef.current === task) {
          debouncedPushRef.current = null;
        }
      };
    }, [selectionDurationSec]);

    // Normalize displayMode & sync alphaTab StaveProfile when switching active tracks.
    // Skip premature updateSettings()/render() while new track notation is pending so
    // api.tex() updates staveProfile and parses atomically without rendering stale tracks.
    useEffect(() => {
      const nextMode = normalizePreviewModeForInstrument(displayModeRef.current, activeTrack);
      displayModeRef.current = nextMode;
      setDisplayMode(nextMode);
      if (nextMode === 'text') return;

      const api = apiRef.current;
      const engine = engineRef.current;
      if (!api || !engine) return;
      if (scoreNotationRef.current !== lastPushedNotationRef.current) return;

      const nextProfile = getStaveProfile(engine, nextMode);
      if (api.settings.display.staveProfile !== nextProfile) {
        api.settings.display.staveProfile = nextProfile;
        api.updateSettings();
        try {
          api.render();
        } catch {
          // Ignore transient reflow errors
        }
      }
    }, [activeTrack]);

    useEffect(() => {
      if (!apiRef.current) return;
      if (scoreNotation === lastPushedNotationRef.current) return;
      debouncedPushRef.current?.schedule(scoreNotation);
    }, [scoreNotation]);

    // Re-apply Dark Studio <-> Outdoor Light ink live
    useEffect(() => {
      const api = apiRef.current;
      const engine = engineRef.current;
      if (!api || !engine) return;
      applyTranscribeEngraverTheme(engine, api.settings, theme);
      api.updateSettings();
      api.render();
    }, [theme]);

    // Update scale on Desktop <-> Mobile breakpoint change
    useEffect(() => {
      const api = apiRef.current;
      if (!api) return;
      const targetScale = isDesktop ? 0.95 : 0.85;
      if (Math.abs(api.settings.display.scale - targetScale) > 1e-4) {
        api.settings.display.scale = targetScale;
        api.updateSettings();
        api.render();
      }
    }, [isDesktop]);

    // 180ms debounced ResizeObserver for crisp responsive reflow
    useEffect(() => {
      const el = scrollContainerRef.current;
      if (!el) return;
      lastWidthRef.current = el.clientWidth;

      const observer = new ResizeObserver((entries) => {
        const nextWidth = Math.round(entries[0]?.contentRect.width ?? el.clientWidth);
        if (nextWidth <= 0 || Math.abs(nextWidth - lastWidthRef.current) < 4) return;
        if (resizeTimerRef.current !== null) {
          window.clearTimeout(resizeTimerRef.current);
        }
        resizeTimerRef.current = window.setTimeout(() => {
          resizeTimerRef.current = null;
          lastWidthRef.current = nextWidth;
          try {
            apiRef.current?.render();
          } catch {
            // Ignore transient resize render error
          }
        }, RESIZE_DEBOUNCE_MS);
      });

      observer.observe(el);
      return () => {
        observer.disconnect();
        if (resizeTimerRef.current !== null) {
          window.clearTimeout(resizeTimerRef.current);
          resizeTimerRef.current = null;
        }
      };
    }, []);

    const handleChangeDisplayMode = (nextMode: PreviewDisplayMode) => {
      displayModeRef.current = nextMode;
      setDisplayMode(nextMode);
      if (nextMode === 'text') return;

      const api = apiRef.current;
      const engine = engineRef.current;
      if (!api || !engine) return;

      const nextProfile = getStaveProfile(engine, nextMode);
      if (api.settings.display.staveProfile !== nextProfile) {
        api.settings.display.staveProfile = nextProfile;
        api.updateSettings();
      }

      window.requestAnimationFrame(() => {
        try {
          apiRef.current?.render();
        } catch {
          // Ignore transient reflow error
        }
      });
    };

    const isEmpty = draft.totalNoteCount === 0;
    const isMultiTrack = availableTracks.length > 1;
    const isDrums = activeTrack === 'drums';
    const isScoreOnly = activeTrack === 'vocals' || activeTrack === 'piano';
    const isScoreInstrument = isScoreOnly || isDrums;
    const allowedModes = getAllowedPreviewModes(activeTrack);
    const activeTrackLabel = getTrackDisplayLabel(activeTrack);
    const showVisualEngraver = !isEmpty && displayMode !== 'text' && !engineOffline && !renderError;

    const printHeaderMetaParts: string[] = [activeTrackLabel];
    if (draft.tuningLabel) {
      printHeaderMetaParts.push(draft.tuningLabel);
    }
    if (draft.capo > 0) {
      printHeaderMetaParts.push(`Capo ${draft.capo}`);
    }
    printHeaderMetaParts.push(`${Math.round(draft.bpm)} BPM`);
    const printHeaderLine = `${draft.title || 'Transcribed Draft'} · ${printHeaderMetaParts.join(' · ')}`;

    return (
      <section
        aria-label={isScoreInstrument ? 'Live score preview' : 'Live tab preview'}
        data-testid="live-tab-preview-card"
        data-display-mode={displayMode}
        data-active-track={activeTrack}
        data-note-count={draft.totalNoteCount}
        className="print-flow-root overflow-hidden rounded-xl border border-border-subtle bg-surface-1"
      >
        {/* Print-Only Compact Monochrome Sheet Header (`Title · Instrument · Tuning/Capo · BPM`) */}
        <div
          data-testid="preview-print-header"
          className="hidden border-b border-border-strong pb-2 mb-3 text-xs font-semibold text-ink-primary tabular-nums print:block"
        >
          {printHeaderLine}
        </div>

        {/* Header: Passive Track Label (single) + Meta Summary | Track Dropdown (multi) + Neutral 3-Way View Switch */}
        <div className="no-print flex flex-wrap items-center justify-between gap-2 border-b border-border-subtle px-3.5 py-2">
          <div
            data-testid="preview-meta-summary"
            className="min-w-0 truncate text-xs text-ink-secondary tabular-nums"
          >
            {!isMultiTrack && (
              <>
                <span data-testid="preview-track-label" className="font-medium text-ink-primary">
                  {activeTrackLabel}
                </span>
                <span className="mx-1.5 text-ink-muted">·</span>
              </>
            )}
            {isEmpty ? (
              <span className={isMultiTrack ? 'font-medium text-ink-primary' : undefined}>
                {isScoreInstrument ? 'Draft score' : 'Draft tab'}
              </span>
            ) : (
              <>
                <span className="font-medium text-ink-primary">{draft.bpm} BPM</span>
                <span className="mx-1.5 text-ink-muted">·</span>
                <span>
                  {draft.bars.length} {draft.bars.length === 1 ? 'bar' : 'bars'}
                </span>
                <span className="mx-1.5 text-ink-muted">·</span>
                <span>
                  {draft.totalNoteCount}{' '}
                  {isDrums
                    ? draft.totalNoteCount === 1
                      ? 'hit'
                      : 'hits'
                    : draft.totalNoteCount === 1
                      ? 'note'
                      : 'notes'}
                </span>
                {draft.keySignature && (
                  <>
                    <span className="mx-1.5 text-ink-muted">·</span>
                    <span data-testid="preview-key-signature">Key {draft.keySignature}</span>
                  </>
                )}
                {draft.capo > 0 && (
                  <>
                    <span className="mx-1.5 text-ink-muted">·</span>
                    <span>Capo {draft.capo}</span>
                  </>
                )}
              </>
            )}
          </div>

          <div className="flex shrink-0 flex-wrap items-center gap-2">
            {isMultiTrack && onSelectTrack && (
              <select
                aria-label="Track"
                data-testid="preview-track-select"
                value={activeTrack}
                onChange={(e) => onSelectTrack(e.target.value as TranscribeInstrument)}
                className="min-h-[44px] cursor-pointer rounded-lg border border-border-subtle bg-surface-2 px-2.5 py-1 text-xs font-medium text-ink-primary transition-colors hover:bg-surface-hover focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent max-md:text-base fine-md:min-h-[30px]"
              >
                {availableTracks.map((inst) => (
                  <option key={inst} value={inst}>
                    {getTrackDisplayLabel(inst)}
                  </option>
                ))}
              </select>
            )}

            {allowedModes.length > 0 && (
              <div
                role="radiogroup"
                aria-label="Preview view mode"
                className="inline-flex shrink-0 items-center rounded-lg border border-border-subtle bg-canvas p-0.5"
              >
                {allowedModes.map((opt) => {
                  const active = displayMode === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      role="radio"
                      aria-checked={active}
                      data-testid={`preview-mode-${opt.id}`}
                      onClick={() => handleChangeDisplayMode(opt.id)}
                      className={`inline-flex min-h-[44px] min-w-[44px] select-none items-center justify-center rounded-md px-2.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent fine-md:min-h-[28px] fine-md:min-w-0 md:px-2 ${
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
            )}
          </div>
        </div>

        {/* Preview Body */}
        <div className="print-flow-root bg-canvas">
          {/* Empty-Detection Inline State */}
          {isEmpty && (
            <div
              role="status"
              data-testid="preview-empty-notes"
              className="px-5 py-12 text-center text-xs leading-relaxed text-ink-secondary"
            >
              {TRANSCRIBE_NO_NOTES_MESSAGE}
            </div>
          )}

          {/* Offline Engine Notice (when viewing Tab or Tab + Staff without cached engine) */}
          {!isEmpty && displayMode !== 'text' && engineOffline && (
            <div
              role="status"
              data-testid="preview-engine-offline"
              className="flex flex-col items-center justify-center gap-2 px-5 py-10 text-center"
            >
              <WifiOff className="h-5 w-5 text-ink-muted" aria-hidden="true" />
              <p className="max-w-md text-xs leading-relaxed text-ink-secondary">
                {isScoreOnly ? OFFLINE_VOCAL_ENGINE_MESSAGE : OFFLINE_ENGINE_MESSAGE}
              </p>
              {!isScoreOnly && (
                <button
                  type="button"
                  onClick={() => setDisplayMode('text')}
                  className="mt-1 inline-flex min-h-[44px] select-none items-center rounded-lg border border-border-strong bg-surface-2 px-3 text-xs font-medium text-ink-primary transition-colors hover:bg-surface-hover fine-md:min-h-[32px]"
                >
                  Switch to Text
                </button>
              )}
            </div>
          )}

          {/* Render Error Fallback */}
          {!isEmpty && displayMode !== 'text' && !engineOffline && renderError && (
            <div
              role="alert"
              data-testid="preview-render-error"
              className="px-5 py-10 text-center text-xs leading-relaxed text-ink-secondary"
            >
              {renderError}
            </div>
          )}

          {/* Persistent Live Tab / Tab + Staff Engraving Container (kept mounted for instant view switching) */}
          <div
            ref={scrollContainerRef}
            data-testid="preview-engraver-container"
            className={`alphatab-surface relative min-h-[220px] select-none overflow-x-hidden px-2 py-3 sm:px-4 md:max-h-[68vh] md:overflow-y-auto print:px-0 print:py-0 ${
              showVisualEngraver ? 'block' : 'hidden print:hidden'
            }`}
          >
            {engineLoading && (
              <div
                data-testid="preview-engraver-loading"
                className="no-print flex items-center justify-center gap-2 py-12 text-xs text-ink-secondary"
              >
                <Loader2 className="h-4 w-4 animate-spin text-accent" />
                <span>
                  {isScoreInstrument ? 'Preparing score preview...' : 'Preparing tab preview...'}
                </span>
              </div>
            )}
            <div ref={mountNodeRef} className="w-full cursor-pointer" />
          </div>

          {/* Non-Wrapping Monospace Text Tab View */}
          {!isEmpty && displayMode === 'text' && (
            <div
              data-testid="preview-text-container"
              className="min-w-0 max-w-full overflow-x-auto px-4 py-4 sm:px-5 print:px-0 print:py-0"
            >
              <pre
                data-testid="preview-ascii-tab"
                style={{
                  fontFamily: MONOSPACE_STACK,
                  lineHeight: 1.45,
                  whiteSpace: 'pre',
                  overflowWrap: 'normal',
                  wordBreak: 'normal',
                  margin: 0,
                }}
                className="text-xs text-ink-primary"
              >
                {asciiTab}
              </pre>
            </div>
          )}
        </div>
      </section>
    );
  },
);

export const LiveTabPreviewCard = forwardRef<LiveTabPreviewHandle, LiveTabPreviewCardProps>(
  function LiveTabPreviewCard(props, ref) {
    return (
      <ErrorBoundary variant="block" blockLabel="tab preview">
        <LiveTabPreviewCore {...props} ref={ref} />
      </ErrorBoundary>
    );
  },
);
