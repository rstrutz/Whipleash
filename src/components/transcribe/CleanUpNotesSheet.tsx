import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import {
  ChevronLeft,
  ChevronRight,
  Loader2,
  Play,
  Redo2,
  Square,
  Trash2,
  Undo2,
} from 'lucide-react';
import type * as AlphaTabTypes from '@coderline/alphatab/core';
import { isSpaceInteractiveTarget, isTypingTarget } from '../../config/shortcuts';
import { useRegisterBlockingModal } from '../../context/OverlayContext';
import { useTheme } from '../../context/ThemeContext';
import { useMediaQuery } from '../../hooks/useMediaQuery';
import {
  computeSyncCorrection,
  getAuditionMixLevels,
  type AuditionMode,
  type AuditionTimeline,
} from '../../transcribe/auditionSync';
import {
  applyBarEditToSession,
  applyPerBarGridToSession,
  areBarsEqual,
  barHasManualNoteEdits,
  buildCommittedCleanupState,
  canRedoCleanup,
  canUndoCleanup,
  countDocumentNotes,
  createCleanupSession,
  deleteNoteInBar,
  extractBarNoteSpans,
  formatDurationLabel,
  getCurrentCleanupSnapshot,
  getEditedBarIndices,
  getNoteActionAvailability,
  getTuningContextFromDraft,
  hasVisitEdits,
  moveNoteStringInBar,
  nudgeNoteBeatInBar,
  redoCleanupSession,
  resetBarInSession,
  shiftNotePitchInBar,
  stepNoteLengthInBar,
  undoCleanupSession,
  type BarNoteSpan,
  type CleanupSessionState,
  type CommittedCleanupState,
} from '../../transcribe/cleanupEngine';
import type {
  DraftTabDocument,
  MeterId,
  MusicalTranscribeSettings,
} from '../../transcribe/draftDocument';
import { emitAlphaTex } from '../../transcribe/emitAlphaTex';
import { applyTranscribeEngraverTheme } from '../../transcribe/engraverTheme';
import type { RawTranscriptionResult } from '../../transcribe/engine/types';
import { NotePluckSynth } from '../../transcribe/notePluckSynth';
import type { TimingGrid } from '../../transcribe/prefs';
import type { SelectionWindow } from '../../transcribe/trimmerLogic';
import { isBassInstrument, midiToNoteName } from '../../transcribe/tunings';
import {
  ALPHATAB_FONT_DIR,
  loadAlphaTab,
  type AlphaTabModule,
} from '../../utils/alphaTabLoader';
import {
  audioCoordinator,
  ensurePlaybackAudioSession,
  unlockWebAudioContextSync,
} from '../../utils/audioCoordinator';
import {
  SoundfontOfflineError,
  fetchSoundfontBuffer,
} from '../../utils/soundfontCache';
import { Modal } from '../ui/Modal';

const CLEANUP_PLAYER_ID = 'audio-to-tab-cleanup-bar';
const BOTH_SYNC_MIN_INTERVAL_MS = 350;

const AUDITION_MODES: ReadonlyArray<{ id: AuditionMode; label: string }> = [
  { id: 'tab', label: 'Tab' },
  { id: 'original', label: 'Original' },
  { id: 'both', label: 'Both' },
];

const BAR_GRID_OPTIONS: ReadonlyArray<{ id: TimingGrid; label: string }> = [
  { id: '1/8', label: '1/8' },
  { id: '1/16', label: '1/16' },
  { id: 'triplets', label: 'Triplets' },
];

const ACTIVE_SEG = 'bg-surface-2 text-ink-primary';
const IDLE_SEG = 'text-ink-secondary hover:text-ink-primary';

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'textarea:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(', ');

function getFocusableElements(container: HTMLElement): HTMLElement[] {
  const nodes = Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR));
  return nodes.filter((el) => {
    if (el.hidden || el.getAttribute('aria-hidden') === 'true') return false;
    if (typeof window !== 'undefined' && typeof window.getComputedStyle === 'function') {
      const style = window.getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden') return false;
    }
    return true;
  });
}

function PluckSpeakerIcon({ muted }: { muted: boolean }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      className="h-4 w-4"
      aria-hidden="true"
    >
      <path d="M11 5L6 9H2v6h4l5 4V5z" />
      {muted ? (
        <>
          <line x1="22" y1="9" x2="16" y2="15" />
          <line x1="16" y1="9" x2="22" y2="15" />
        </>
      ) : (
        <>
          <path d="M15.54 8.46a5 5 0 0 1 0 7.07" />
          <path d="M19.07 4.93a10 10 0 0 1 0 14.14" />
        </>
      )}
    </svg>
  );
}

function getEngraverAudioContext(api: AlphaTabTypes.AlphaTabApi | null): AudioContext | null {
  const output = api?.player?.output as
    | (AlphaTabTypes.synth.ISynthOutput & { context?: AudioContext | null })
    | undefined;
  return output?.context ?? null;
}

function getBeatRulerLabels(meter: MeterId, grid: TimingGrid, stepsPerBar: number): {
  labels: string[];
  beatBoundaries: Set<number>;
} {
  const labels: string[] = [];
  const beatBoundaries = new Set<number>();

  if (meter === '6/8') {
    if (grid === '1/8') {
      for (let i = 0; i < stepsPerBar; i += 1) {
        if (i % 3 === 0) beatBoundaries.add(i);
        labels.push(String(i + 1));
      }
      return { labels, beatBoundaries };
    }
    if (grid === '1/16') {
      for (let i = 0; i < stepsPerBar; i += 1) {
        if (i % 6 === 0) beatBoundaries.add(i);
        labels.push(i % 2 === 0 ? String(i / 2 + 1) : '&');
      }
      return { labels, beatBoundaries };
    }
    for (let i = 0; i < stepsPerBar; i += 1) {
      if (i % 3 === 0) beatBoundaries.add(i);
      labels.push(i % 3 === 0 ? String(i / 3 + 1) : '·');
    }
    return { labels, beatBoundaries };
  }

  // 4/4 and 3/4
  if (grid === '1/8') {
    for (let i = 0; i < stepsPerBar; i += 1) {
      if (i % 2 === 0) beatBoundaries.add(i);
      labels.push(i % 2 === 0 ? String(i / 2 + 1) : '&');
    }
    return { labels, beatBoundaries };
  }
  if (grid === '1/16') {
    const sub = ['e', '&', 'a'];
    for (let i = 0; i < stepsPerBar; i += 1) {
      if (i % 4 === 0) beatBoundaries.add(i);
      labels.push(i % 4 === 0 ? String(i / 4 + 1) : sub[(i % 4) - 1]);
    }
    return { labels, beatBoundaries };
  }

  // Triplets (3 steps per quarter beat)
  for (let i = 0; i < stepsPerBar; i += 1) {
    if (i % 3 === 0) beatBoundaries.add(i);
    labels.push(i % 3 === 0 ? String(i / 3 + 1) : '·');
  }
  return { labels, beatBoundaries };
}

interface CleanUpNotesSheetProps {
  open: boolean;
  baselineDraft: DraftTabDocument;
  committedCleanup: CommittedCleanupState | null;
  raw: RawTranscriptionResult;
  settings: MusicalTranscribeSettings;
  timeline: AuditionTimeline;
  selection: SelectionWindow;
  audioObjectUrl: string | null;
  initialBarIndex?: number;
  onCancel: () => void;
  onCommit: (nextCommitted: CommittedCleanupState | null) => void;
}

/**
 * Dedicated Fullscreen `Clean up notes` Sheet (`h-dvh`, Hard Anti-DAW Boundary):
 * - Strictly 4 surgical actions (Delete, String ↑/↓, Pitch ±1/±8va, Rhythm Beat ‹/› + Length −/+)
 * - Per-bar raw re-quantize (`1/8 | 1/16 | Triplets`) + undoable `Reset bar` + `Undo` / `Redo`
 * - Desktop (`>= 1024px`) live 3-bar notation preview strip above interactive fret grid
 * - Tap-pluck Web Audio preview (zero premature `sonivox.sf2` fetch) + active-bar loop audition
 */
export function CleanUpNotesSheet({
  open,
  baselineDraft,
  committedCleanup,
  raw,
  settings,
  timeline,
  selection,
  audioObjectUrl,
  initialBarIndex = 0,
  onCancel,
  onCommit,
}: CleanUpNotesSheetProps) {
  const { theme } = useTheme();
  const isWideDesktop = useMediaQuery('(min-width: 1024px)');

  const [session, setSession] = useState<CleanupSessionState>(() =>
    createCleanupSession(baselineDraft, committedCleanup),
  );
  const [activeBarIndex, setActiveBarIndex] = useState<number>(() =>
    Math.max(0, Math.min(Math.max(0, baselineDraft.bars.length - 1), initialBarIndex)),
  );
  const [selectedNoteId, setSelectedNoteId] = useState<string | null>(null);
  const [pluckMuted, setPluckMuted] = useState(false);

  // Active-bar audition state
  const [barAuditionMode, setBarAuditionMode] = useState<AuditionMode>('tab');
  const [isPlayingBar, setIsPlayingBar] = useState(false);
  const [isLoadingBarAudio, setIsLoadingBarAudio] = useState(false);
  const [barAudioNotice, setBarAudioNotice] = useState<string | null>(null);

  // Sub-confirm modals (registered LIFO above this sheet on OverlayContext Layer 1)
  const [confirmDiscardOpen, setConfirmDiscardOpen] = useState(false);
  const [pendingGridChange, setPendingGridChange] = useState<TimingGrid | null>(null);

  const panelRef = useRef<HTMLDivElement | null>(null);
  const prevActiveElRef = useRef<HTMLElement | null>(null);
  const barStripRef = useRef<HTMLDivElement | null>(null);
  const pluckSynthRef = useRef<NotePluckSynth | null>(null);
  const barAudioRef = useRef<HTMLAudioElement | null>(null);
  const rafRef = useRef<number | null>(null);
  const playGenRef = useRef(0);
  const lastSyncSnapTsRef = useRef(0);
  const lastBarTickRef = useRef<number | null>(null);

  // AlphaTab refs (visual strip on Desktop; lazy headless synth on Mobile Tab/Both Play)
  const previewMountRef = useRef<HTMLDivElement | null>(null);
  const headlessMountRef = useRef<HTMLDivElement | null>(null);
  const apiRef = useRef<AlphaTabTypes.AlphaTabApi | null>(null);
  const engineRef = useRef<AlphaTabModule | null>(null);
  const scoreRef = useRef<AlphaTabTypes.model.Score | null>(null);
  const soundbankReadyRef = useRef(false);
  const activatingRef = useRef<Promise<boolean> | null>(null);
  const lastPushedNotationRef = useRef('');

  const snapshot = getCurrentCleanupSnapshot(session);
  const totalBars = snapshot.bars.length;
  const clampedBarIndex = Math.max(0, Math.min(Math.max(0, totalBars - 1), activeBarIndex));
  const activeBar = snapshot.bars[clampedBarIndex];
  const editedBars = useMemo(() => getEditedBarIndices(session), [session]);
  const activeBarSpans = useMemo(
    () => (activeBar ? extractBarNoteSpans(activeBar) : []),
    [activeBar],
  );
  const selectedSpan: BarNoteSpan | null = useMemo(
    () => (selectedNoteId ? activeBarSpans.find((s) => s.id === selectedNoteId) ?? null : null),
    [activeBarSpans, selectedNoteId],
  );

  const workingDraft = useMemo<DraftTabDocument>(() => {
    return {
      ...baselineDraft,
      bars: snapshot.bars,
      totalNoteCount: countDocumentNotes(snapshot.bars),
    };
  }, [baselineDraft, snapshot.bars]);

  const workingNotation = useMemo(() => emitAlphaTex(workingDraft), [workingDraft]);
  const tuningCtx = useMemo(() => getTuningContextFromDraft(workingDraft), [workingDraft]);

  const availability = useMemo(
    () => getNoteActionAvailability(activeBar, selectedSpan?.id ?? null, workingDraft.meter, tuningCtx),
    [activeBar, selectedSpan, workingDraft.meter, tuningCtx],
  );

  const isActiveBarAtBaseline = useMemo(
    () =>
      activeBar ? areBarsEqual(activeBar, session.baselineBars[clampedBarIndex]) : true,
    [activeBar, session.baselineBars, clampedBarIndex],
  );

  const [barStripMask, setBarStripMask] = useState<{ left: boolean; right: boolean }>({
    left: false,
    right: false,
  });

  const handleBarStripScroll = useCallback(() => {
    const el = barStripRef.current;
    if (!el) return;
    const left = el.scrollLeft > 4;
    const right = el.scrollLeft + el.clientWidth < el.scrollWidth - 4;
    setBarStripMask((prev) =>
      prev.left === left && prev.right === right ? prev : { left, right },
    );
  }, []);

  useEffect(() => {
    handleBarStripScroll();
    window.addEventListener('resize', handleBarStripScroll);
    return () => window.removeEventListener('resize', handleBarStripScroll);
  }, [totalBars, handleBarStripScroll]);

  const barStripMaskStyle = useMemo<CSSProperties | undefined>(() => {
    if (!barStripMask.left && !barStripMask.right) return undefined;
    const leftStop = barStripMask.left ? 'transparent 0%, black 20px' : 'black 0%';
    const rightStop = barStripMask.right
      ? 'black calc(100% - 20px), transparent 100%'
      : 'black 100%';
    const grad = `linear-gradient(to right, ${leftStop}, ${rightStop})`;
    return { WebkitMaskImage: grad, maskImage: grad };
  }, [barStripMask]);

  const isPlayingRef = useRef(isPlayingBar);
  isPlayingRef.current = isPlayingBar;
  const modeRef = useRef(barAuditionMode);
  modeRef.current = barAuditionMode;
  const activeBarIndexRef = useRef(clampedBarIndex);
  activeBarIndexRef.current = clampedBarIndex;
  const timelineRef = useRef(timeline);
  timelineRef.current = timeline;
  const workingNotationRef = useRef(workingNotation);
  workingNotationRef.current = workingNotation;
  const themeRef = useRef(theme);
  themeRef.current = theme;
  const isWideDesktopRef = useRef(isWideDesktop);
  isWideDesktopRef.current = isWideDesktop;
  const totalBarsRef = useRef(totalBars);
  totalBarsRef.current = totalBars;

  // Capture & focus panelRef on mount; restore trigger focus on unmount
  useEffect(() => {
    if (!open || typeof document === 'undefined') return;
    prevActiveElRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const raf = window.requestAnimationFrame(() => {
      try {
        panelRef.current?.focus({ preventScroll: true });
      } catch {
        panelRef.current?.focus();
      }
    });
    return () => {
      window.cancelAnimationFrame(raf);
      const prev = prevActiveElRef.current;
      prevActiveElRef.current = null;
      if (prev && prev.isConnected) {
        try {
          prev.focus({ preventScroll: true });
        } catch {
          prev.focus();
        }
      }
    };
  }, [open]);

  // Dispose lightweight Web Audio pluck synth on unmount
  useEffect(() => {
    return () => {
      pluckSynthRef.current?.dispose();
      pluckSynthRef.current = null;
    };
  }, []);

  const triggerPluck = useCallback(
    (midiPitch: number) => {
      if (pluckMuted) return;
      if (!pluckSynthRef.current) {
        pluckSynthRef.current = new NotePluckSynth();
      }
      pluckSynthRef.current.playMidi(midiPitch, isBassInstrument(workingDraft.instrument));
    },
    [pluckMuted, workingDraft.instrument],
  );

  // Scroll active bar pill into view smoothly inside the top bar selector strip
  useEffect(() => {
    const strip = barStripRef.current;
    if (!strip) return;
    const pill = strip.querySelector<HTMLElement>(`[data-bar-pill="${clampedBarIndex}"]`);
    if (pill && typeof pill.scrollIntoView === 'function') {
      pill.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'center' });
    }
  }, [clampedBarIndex]);

  // ---------------------------------------------------------------------------
  // Active-Bar Audition & Compact Desktop AlphaTab Preview
  // ---------------------------------------------------------------------------

  const stopBarRaf = useCallback(() => {
    if (rafRef.current !== null && typeof window !== 'undefined') {
      window.cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
  }, []);

  const pauseOriginalBarAudio = useCallback(() => {
    stopBarRaf();
    const audio = barAudioRef.current;
    if (audio && !audio.paused) {
      try {
        audio.pause();
      } catch {
        // Ignore pause error
      }
    }
  }, [stopBarRaf]);

  const stopBarPlayback = useCallback(() => {
    playGenRef.current += 1;
    lastBarTickRef.current = null;
    pauseOriginalBarAudio();
    const api = apiRef.current;
    if (api && soundbankReadyRef.current) {
      try {
        api.pause();
      } catch {
        // Ignore pause error
      }
    }
    setIsPlayingBar(false);
    isPlayingRef.current = false;
    audioCoordinator.notifyPause(CLEANUP_PLAYER_ID);
  }, [pauseOriginalBarAudio]);

  const getBarWindowParams = useCallback((barIdx: number, count: number) => {
    const safeCount = Math.max(1, count);
    const windowSize = Math.min(3, safeCount);
    let startBar1Based = barIdx + 1 - 1; // try centering active bar
    if (startBar1Based < 1) startBar1Based = 1;
    if (startBar1Based + windowSize - 1 > safeCount) {
      startBar1Based = Math.max(1, safeCount - windowSize + 1);
    }
    return { startBar1Based, barCount: windowSize };
  }, []);

  const destroyAlphaTabInstance = useCallback(() => {
    const api = apiRef.current;
    apiRef.current = null;
    scoreRef.current = null;
    soundbankReadyRef.current = false;
    activatingRef.current = null;
    lastPushedNotationRef.current = '';
    if (api) {
      try {
        api.destroy();
      } catch {
        // Ignore teardown errors
      }
    }
  }, []);

  const mountAlphaTabEngine = useCallback(
    async (visualMode: boolean): Promise<AlphaTabTypes.AlphaTabApi | null> => {
      if (apiRef.current) return apiRef.current;
      const mountEl = visualMode ? previewMountRef.current : headlessMountRef.current;
      if (!mountEl) return null;

      mountEl.innerHTML = '';
      const engine = await loadAlphaTab();
      engineRef.current = engine;

      const atSettings = new engine.Settings();
      atSettings.core.useWorkers = true;
      atSettings.core.fontDirectory = ALPHATAB_FONT_DIR;
      atSettings.core.includeNoteBounds = false;
      atSettings.display.scale = 0.82;
      atSettings.display.staveProfile = engine.StaveProfile.Tab;
      atSettings.display.barsPerRow = 3;
      const win = getBarWindowParams(activeBarIndexRef.current, totalBarsRef.current);
      atSettings.display.startBar = win.startBar1Based;
      atSettings.display.barCount = win.barCount;
      // Visual-first: player disabled and ZERO soundfont fetch on mount
      atSettings.player.playerMode = engine.PlayerMode.Disabled;
      atSettings.player.soundFont = null;
      atSettings.player.enableCursor = visualMode;
      atSettings.player.scrollMode = engine.ScrollMode.Off;
      atSettings.player.enableSeekToClick = false;
      atSettings.player.enablePlaybackRangeSelection = false;
      applyTranscribeEngraverTheme(engine, atSettings, themeRef.current);

      const api = new engine.AlphaTabApi(mountEl, atSettings);
      apiRef.current = api;

      api.scoreLoaded.on((loadedScore) => {
        scoreRef.current = loadedScore;
      });

      api.playerStateChanged.on((args) => {
        if (modeRef.current === 'original') return;
        const playing = args.state === engine.synth.PlayerState.Playing;
        setIsPlayingBar(playing);
        isPlayingRef.current = playing;
        if (!playing) {
          pauseOriginalBarAudio();
          audioCoordinator.notifyPause(CLEANUP_PLAYER_ID);
        }
      });

      api.playerPositionChanged.on((args) => {
        if (modeRef.current !== 'both' || !isPlayingRef.current) return;
        const audio = barAudioRef.current;
        const score = scoreRef.current;
        if (!audio || !score) return;

        const barIdx = activeBarIndexRef.current;
        const mb = score.masterBars[barIdx];
        if (!mb) return;

        const barStartTick = mb.start;
        const barDurTicks = Math.max(1, mb.calculateDuration());
        const tl = timelineRef.current;
        const barStartTabSec = tl.barIndexToTabSec(barIdx);
        const barStartFileSec = tl.tabSecToFileSec(barStartTabSec);
        const barEndFileSec = tl.tabSecToFileSec(barStartTabSec + tl.barDurationSec);

        // Detect loop wrap cleanly when currentTick jumps backwards
        const prevTick = lastBarTickRef.current;
        lastBarTickRef.current = args.currentTick;
        if (prevTick !== null && args.currentTick + 120 < prevTick) {
          try {
            audio.currentTime = barStartFileSec;
            if (audio.paused) {
              void audio.play().catch(() => {});
            }
          } catch {
            // Ignore seek errors on loop wrap
          }
          lastSyncSnapTsRef.current = performance.now();
          return;
        }

        const frac = Math.max(0, Math.min(1, (args.currentTick - barStartTick) / barDurTicks));
        const expectedTabSec = barStartTabSec + frac * tl.barDurationSec;
        const expectedFileSec = tl.tabSecToFileSec(expectedTabSec);

        if (expectedFileSec >= barEndFileSec - 0.02) {
          if (!audio.paused) audio.pause();
          return;
        }

        const nowMs = performance.now();
        if (nowMs - lastSyncSnapTsRef.current >= BOTH_SYNC_MIN_INTERVAL_MS) {
          const correction = computeSyncCorrection(expectedFileSec, audio.currentTime, selection);
          if (correction !== null) {
            lastSyncSnapTsRef.current = nowMs;
            try {
              audio.currentTime = correction;
            } catch {
              // Ignore seek errors
            }
          }
        }
      });

      const initialTex = workingNotationRef.current;
      lastPushedNotationRef.current = initialTex;
      api.tex(initialTex);
      return api;
    },
    [getBarWindowParams, pauseOriginalBarAudio, selection],
  );

  // Mount visual-first Desktop compact preview strip (>= 1024px ONLY; zero soundfont fetch)
  useEffect(() => {
    if (!open || !isWideDesktop) return;
    let cancelled = false;
    void mountAlphaTabEngine(true).catch(() => {
      if (!cancelled) {
        // Preview degrades quietly; fret grid remains 100% interactive
      }
    });
    return () => {
      cancelled = true;
      destroyAlphaTabInstance();
    };
  }, [open, isWideDesktop, mountAlphaTabEngine, destroyAlphaTabInstance]);

  // Teardown any lazy Mobile headless instance on unmount
  useEffect(() => {
    return () => {
      stopBarPlayback();
      destroyAlphaTabInstance();
    };
  }, [stopBarPlayback, destroyAlphaTabInstance]);

  // Push updated notation live into compact Desktop strip (or active headless synth)
  useEffect(() => {
    const api = apiRef.current;
    if (!api) return;
    if (workingNotation === lastPushedNotationRef.current) return;
    lastPushedNotationRef.current = workingNotation;
    try {
      api.tex(workingNotation);
    } catch {
      // Ignore transient notation update errors
    }
  }, [workingNotation]);

  // Keep Desktop 3-bar window synchronized with active bar index
  useEffect(() => {
    const api = apiRef.current;
    if (!api || !isWideDesktop) return;
    const win = getBarWindowParams(clampedBarIndex, totalBars);
    if (
      api.settings.display.startBar !== win.startBar1Based ||
      api.settings.display.barCount !== win.barCount
    ) {
      api.settings.display.startBar = win.startBar1Based;
      api.settings.display.barCount = win.barCount;
      api.updateSettings();
      api.render();
    }
  }, [clampedBarIndex, totalBars, isWideDesktop, getBarWindowParams]);

  // Update Desktop preview strip theme ink live
  useEffect(() => {
    const api = apiRef.current;
    const engine = engineRef.current;
    if (!api || !engine || !isWideDesktop) return;
    applyTranscribeEngraverTheme(engine, api.settings, theme);
    api.updateSettings();
    api.render();
  }, [theme, isWideDesktop]);

  const ensureBarSoundbankReady = useCallback(async (): Promise<boolean> => {
    if (soundbankReadyRef.current && apiRef.current) return true;
    if (activatingRef.current) return activatingRef.current;

    const promise = (async (): Promise<boolean> => {
      setIsLoadingBarAudio(true);
      setBarAudioNotice(null);
      try {
        const api = apiRef.current ?? (await mountAlphaTabEngine(isWideDesktopRef.current));
        const engine = engineRef.current;
        if (!api || !engine) return false;

        // Wait briefly for scoreLoaded if freshly mounted
        if (!scoreRef.current) {
          await new Promise<void>((resolve) => {
            let done = false;
            const finish = () => {
              if (done) return;
              done = true;
              window.clearTimeout(tid);
              off();
              resolve();
            };
            const tid = window.setTimeout(finish, 2500);
            const off = api.scoreLoaded.on(() => finish());
            if (scoreRef.current) finish();
          });
        }

        const sfBytes = await fetchSoundfontBuffer();
        if (!apiRef.current) return false;

        if (api.settings.player.playerMode !== engine.PlayerMode.EnabledSynthesizer) {
          api.settings.player.playerMode = engine.PlayerMode.EnabledSynthesizer;
          api.settings.player.soundFont = null;
          api.settings.player.enableCursor = isWideDesktopRef.current;
          api.settings.player.scrollMode = engine.ScrollMode.Off;
          api.settings.player.enableSeekToClick = false;
          api.settings.player.enablePlaybackRangeSelection = false;
          api.updateSettings();
        }

        try {
          api.player?.output?.activate();
        } catch {
          // Ignore output activation error
        }
        unlockWebAudioContextSync(getEngraverAudioContext(api));

        await new Promise<void>((resolve, reject) => {
          let settled = false;
          const finish = () => {
            if (settled) return;
            settled = true;
            window.clearTimeout(tid);
            offSf();
            offReady();
            resolve();
          };
          const tid = window.setTimeout(finish, 6000);
          const offSf = api.soundFontLoaded.on(() => {
            if (api.isReadyForPlayback) finish();
          });
          const offReady = api.playerReady.on(() => {
            if (api.isReadyForPlayback) finish();
          });
          const ok = api.loadSoundFont(sfBytes, false);
          if (!ok) {
            window.clearTimeout(tid);
            offSf();
            offReady();
            settled = true;
            reject(new Error('Could not load instrument audio.'));
            return;
          }
          if (api.isReadyForPlayback) finish();
        });

        soundbankReadyRef.current = true;
        return true;
      } catch (err) {
        if (err instanceof SoundfontOfflineError) {
          setBarAudioNotice(
            'Connect online once to download instrument audio. Original mode still works offline.',
          );
        } else {
          setBarAudioNotice('Could not start bar playback. Try Original mode instead.');
        }
        return false;
      } finally {
        setIsLoadingBarAudio(false);
        activatingRef.current = null;
      }
    })();

    activatingRef.current = promise;
    return promise;
  }, [mountAlphaTabEngine]);

  const startOriginalBarLoopRaf = useCallback(
    (barStartFileSec: number, barEndFileSec: number) => {
      stopBarRaf();
      if (typeof window === 'undefined') return;

      const tick = () => {
        const audio = barAudioRef.current;
        if (!audio || audio.paused || modeRef.current !== 'original') {
          rafRef.current = null;
          return;
        }
        if (audio.currentTime >= barEndFileSec - 0.025) {
          try {
            audio.currentTime = barStartFileSec;
          } catch {
            // Ignore seek error
          }
        }
        rafRef.current = window.requestAnimationFrame(tick);
      };

      rafRef.current = window.requestAnimationFrame(tick);
    },
    [stopBarRaf],
  );

  const startBarPlayback = useCallback(
    async (mode: AuditionMode) => {
      const barIdx = activeBarIndexRef.current;
      const tl = timelineRef.current;
      const barStartTabSec = tl.barIndexToTabSec(barIdx);
      const barEndTabSec = barStartTabSec + tl.barDurationSec;
      const barStartFileSec = tl.tabSecToFileSec(barStartTabSec);
      const barEndFileSec = tl.tabSecToFileSec(barEndTabSec);

      const gen = ++playGenRef.current;
      setBarAudioNotice(null);

      // Synchronously claim iOS playback audio session inside gesture
      ensurePlaybackAudioSession();
      audioCoordinator.notifyPlay(CLEANUP_PLAYER_ID);

      // Original-only loop: strictly ZERO soundfont fetch
      if (mode === 'original') {
        if (apiRef.current && soundbankReadyRef.current) {
          try {
            apiRef.current.pause();
          } catch {
            // Ignore
          }
        }
        const audio = barAudioRef.current;
        if (!audio || !audioObjectUrl || barEndFileSec <= barStartFileSec + 0.04) {
          audioCoordinator.notifyPause(CLEANUP_PLAYER_ID);
          setBarAudioNotice('Original audio ends before this bar.');
          return;
        }
        audio.playbackRate = 1;
        audio.volume = getAuditionMixLevels('original').originalVolume;
        try {
          audio.currentTime = barStartFileSec;
        } catch {
          // Ignore seek before metadata loaded
        }
        try {
          await audio.play();
          if (gen !== playGenRef.current) {
            audio.pause();
            return;
          }
          setIsPlayingBar(true);
          isPlayingRef.current = true;
          startOriginalBarLoopRaf(barStartFileSec, barEndFileSec);
        } catch {
          if (gen !== playGenRef.current) return;
          audioCoordinator.notifyPause(CLEANUP_PLAYER_ID);
          setIsPlayingBar(false);
          isPlayingRef.current = false;
        }
        return;
      }

      // Modes needing synthesized tab audio (`tab` or `both`)
      if (apiRef.current) {
        try {
          apiRef.current.player?.output?.activate();
        } catch {
          // Ignore
        }
        unlockWebAudioContextSync(getEngraverAudioContext(apiRef.current));
      } else {
        unlockWebAudioContextSync(null);
      }

      const ready = await ensureBarSoundbankReady();
      if (gen !== playGenRef.current) return;
      if (!ready || !apiRef.current || !scoreRef.current) {
        audioCoordinator.notifyPause(CLEANUP_PLAYER_ID);
        setIsPlayingBar(false);
        isPlayingRef.current = false;
        return;
      }

      const api = apiRef.current;
      const score = scoreRef.current;
      const mb = score.masterBars[barIdx];
      if (!mb) {
        audioCoordinator.notifyPause(CLEANUP_PLAYER_ID);
        return;
      }

      const startTick = mb.start;
      const endTick = mb.start + Math.max(1, mb.calculateDuration());
      const mix = getAuditionMixLevels(mode);

      lastBarTickRef.current = startTick;
      api.playbackSpeed = 1;
      api.masterVolume = mix.tabVolume;
      api.isLooping = true;
      api.playbackRange = { startTick, endTick };
      api.tickPosition = startTick;

      if (mode === 'both' && barAudioRef.current && audioObjectUrl) {
        const audio = barAudioRef.current;
        if (barEndFileSec > barStartFileSec + 0.04) {
          audio.playbackRate = 1;
          audio.volume = mix.originalVolume;
          try {
            audio.currentTime = barStartFileSec;
          } catch {
            // Ignore seek before metadata ready
          }
          lastSyncSnapTsRef.current = performance.now();
          void audio.play().catch(() => {});
        }
      } else {
        pauseOriginalBarAudio();
      }

      api.play();
      setIsPlayingBar(true);
      isPlayingRef.current = true;
    },
    [audioObjectUrl, ensureBarSoundbankReady, pauseOriginalBarAudio, startOriginalBarLoopRaf],
  );

  const handleTogglePlayBar = useCallback(() => {
    if (isPlayingRef.current) {
      stopBarPlayback();
      return;
    }
    void startBarPlayback(modeRef.current);
  }, [stopBarPlayback, startBarPlayback]);

  const handleTogglePlayBarRef = useRef(handleTogglePlayBar);
  handleTogglePlayBarRef.current = handleTogglePlayBar;

  // Register on AudioCoordinator 'media' channel
  useEffect(() => {
    if (!open) return;
    const unregister = audioCoordinator.register(
      CLEANUP_PLAYER_ID,
      () => {
        stopBarPlayback();
      },
      'media',
      () => handleTogglePlayBarRef.current(),
    );
    return () => {
      stopBarPlayback();
      unregister();
    };
  }, [open, stopBarPlayback]);

  // ---------------------------------------------------------------------------
  // Navigation, Undo/Redo, Reset Bar, Per-Bar Grid & 4 Surgical Note Actions
  // ---------------------------------------------------------------------------

  const switchToBar = useCallback(
    (nextIndex: number) => {
      const target = Math.max(0, Math.min(Math.max(0, totalBars - 1), nextIndex));
      if (target === clampedBarIndex) return;
      if (isPlayingRef.current) stopBarPlayback();
      setActiveBarIndex(target);
      setSelectedNoteId(null);
      setBarAudioNotice(null);
    },
    [clampedBarIndex, totalBars, stopBarPlayback],
  );

  const handleSelectNote = useCallback(
    (span: BarNoteSpan) => {
      setSelectedNoteId(span.id);
      triggerPluck(span.midiPitch);
    },
    [triggerPluck],
  );

  const handleDeleteSelected = useCallback(() => {
    if (!activeBar || !selectedSpan) return;
    const nextBar = deleteNoteInBar(activeBar, selectedSpan.id);
    if (!nextBar) return;
    if (isPlayingRef.current) stopBarPlayback();
    setSession((prev) => applyBarEditToSession(prev, clampedBarIndex, nextBar, null));
    setSelectedNoteId(null);
  }, [activeBar, selectedSpan, clampedBarIndex, stopBarPlayback]);

  const handleMoveString = useCallback(
    (direction: 'up' | 'down') => {
      if (!activeBar || !selectedSpan) return;
      const nextBar = moveNoteStringInBar(activeBar, selectedSpan.id, direction, tuningCtx);
      if (!nextBar) return;
      if (isPlayingRef.current) stopBarPlayback();
      setSession((prev) => applyBarEditToSession(prev, clampedBarIndex, nextBar, selectedSpan.id));
      triggerPluck(selectedSpan.midiPitch);
    },
    [activeBar, selectedSpan, tuningCtx, clampedBarIndex, stopBarPlayback, triggerPluck],
  );

  const handleShiftPitch = useCallback(
    (deltaSemitones: -1 | 1 | -12 | 12) => {
      if (!activeBar || !selectedSpan) return;
      const res = shiftNotePitchInBar(activeBar, selectedSpan.id, deltaSemitones, tuningCtx);
      if (!res) return;
      if (isPlayingRef.current) stopBarPlayback();
      setSession((prev) => applyBarEditToSession(prev, clampedBarIndex, res.bar, selectedSpan.id));
      triggerPluck(res.nextMidiPitch);
    },
    [activeBar, selectedSpan, tuningCtx, clampedBarIndex, stopBarPlayback, triggerPluck],
  );

  const handleNudgeBeat = useCallback(
    (deltaStep: -1 | 1) => {
      if (!activeBar || !selectedSpan) return;
      const nextBar = nudgeNoteBeatInBar(activeBar, selectedSpan.id, deltaStep);
      if (!nextBar) return;
      if (isPlayingRef.current) stopBarPlayback();
      setSession((prev) => applyBarEditToSession(prev, clampedBarIndex, nextBar, selectedSpan.id));
    },
    [activeBar, selectedSpan, clampedBarIndex, stopBarPlayback],
  );

  const handleStepLength = useCallback(
    (direction: 'shorter' | 'longer') => {
      if (!activeBar || !selectedSpan) return;
      const nextBar = stepNoteLengthInBar(activeBar, selectedSpan.id, direction, workingDraft.meter);
      if (!nextBar) return;
      if (isPlayingRef.current) stopBarPlayback();
      setSession((prev) => applyBarEditToSession(prev, clampedBarIndex, nextBar, selectedSpan.id));
    },
    [activeBar, selectedSpan, workingDraft.meter, clampedBarIndex, stopBarPlayback],
  );

  const handleUndo = useCallback(() => {
    if (!canUndoCleanup(session)) return;
    if (isPlayingRef.current) stopBarPlayback();
    setSession((prev) => {
      const next = undoCleanupSession(prev);
      setSelectedNoteId(getCurrentCleanupSnapshot(next).selectedNoteId);
      return next;
    });
  }, [session, stopBarPlayback]);

  const handleRedo = useCallback(() => {
    if (!canRedoCleanup(session)) return;
    if (isPlayingRef.current) stopBarPlayback();
    setSession((prev) => {
      const next = redoCleanupSession(prev);
      setSelectedNoteId(getCurrentCleanupSnapshot(next).selectedNoteId);
      return next;
    });
  }, [session, stopBarPlayback]);

  const handleResetBar = useCallback(() => {
    if (isActiveBarAtBaseline) return;
    if (isPlayingRef.current) stopBarPlayback();
    setSession((prev) => resetBarInSession(prev, clampedBarIndex));
    setSelectedNoteId(null);
  }, [isActiveBarAtBaseline, clampedBarIndex, stopBarPlayback]);

  const commitPerBarGridChange = useCallback(
    (nextGrid: TimingGrid) => {
      if (isPlayingRef.current) stopBarPlayback();
      setSession((prev) =>
        applyPerBarGridToSession(prev, raw, settings, clampedBarIndex, nextGrid),
      );
      setSelectedNoteId(null);
      setPendingGridChange(null);
    },
    [raw, settings, clampedBarIndex, stopBarPlayback],
  );

  const handleRequestPerBarGrid = useCallback(
    (nextGrid: TimingGrid) => {
      if (!activeBar || activeBar.grid === nextGrid) return;
      if (barHasManualNoteEdits(session, clampedBarIndex)) {
        setPendingGridChange(nextGrid);
        return;
      }
      commitPerBarGridChange(nextGrid);
    },
    [activeBar, session, clampedBarIndex, commitPerBarGridChange],
  );

  const handleChangeBarAuditionMode = useCallback(
    (nextMode: AuditionMode) => {
      if (nextMode === modeRef.current) return;
      setBarAuditionMode(nextMode);
      modeRef.current = nextMode;
      setBarAudioNotice(null);
      if (isPlayingRef.current) {
        void startBarPlayback(nextMode);
      }
    },
    [startBarPlayback],
  );

  const handleRequestCancel = useCallback(() => {
    stopBarPlayback();
    if (hasVisitEdits(session)) {
      setConfirmDiscardOpen(true);
      return;
    }
    onCancel();
  }, [session, onCancel, stopBarPlayback]);

  const handleDone = useCallback(() => {
    stopBarPlayback();
    const nextCommitted = buildCommittedCleanupState(session, committedCleanup?.revision ?? 0);
    onCommit(nextCommitted);
  }, [session, committedCleanup, onCommit, stopBarPlayback]);

  // Register fullscreen sheet on OverlayContext Layer 1 (zero standalone Escape listeners)
  useRegisterBlockingModal('audio-to-tab-cleanup-sheet', open, handleRequestCancel);

  // Scoped keyboard focus trap (Tab / Shift+Tab) and Desktop shortcuts inside the sheet
  const handleSheetKeyDown = useCallback(
    (e: ReactKeyboardEvent<HTMLDivElement>) => {
      if (confirmDiscardOpen || pendingGridChange !== null) return;

      if (e.key === 'Tab') {
        const panel = panelRef.current;
        if (!panel) return;
        const focusables = getFocusableElements(panel);
        if (focusables.length === 0) {
          e.preventDefault();
          panel.focus();
          return;
        }
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        const active = document.activeElement as HTMLElement | null;

        if (e.shiftKey) {
          if (!active || active === first || active === panel || !panel.contains(active)) {
            e.preventDefault();
            last.focus();
          }
        } else if (!active || active === last || active === panel || !panel.contains(active)) {
          e.preventDefault();
          first.focus();
        }
        return;
      }

      if (isTypingTarget(e.target) || isTypingTarget(document.activeElement)) return;

      const mod = e.metaKey || e.ctrlKey;
      const lower = e.key.toLowerCase();

      if (mod && !e.altKey && lower === 'z') {
        e.preventDefault();
        if (e.shiftKey) {
          handleRedo();
        } else {
          handleUndo();
        }
        return;
      }

      if (mod && !e.altKey && !e.shiftKey && lower === 'y') {
        e.preventDefault();
        handleRedo();
        return;
      }

      if (!mod && !e.altKey && !e.shiftKey) {
        if (e.key === ' ') {
          if (isSpaceInteractiveTarget(e.target)) return;
          e.preventDefault();
          handleTogglePlayBar();
          return;
        }
        if (e.key === 'Backspace' || e.key === 'Delete') {
          if (availability.canDelete) {
            e.preventDefault();
            handleDeleteSelected();
          }
          return;
        }
        if (e.key === 'ArrowUp') {
          if (availability.canMoveStringUp) {
            e.preventDefault();
            handleMoveString('up');
          }
          return;
        }
        if (e.key === 'ArrowDown') {
          if (availability.canMoveStringDown) {
            e.preventDefault();
            handleMoveString('down');
          }
          return;
        }
        if (e.key === 'ArrowLeft') {
          if (availability.canNudgeLeft) {
            e.preventDefault();
            handleNudgeBeat(-1);
          }
          return;
        }
        if (e.key === 'ArrowRight') {
          if (availability.canNudgeRight) {
            e.preventDefault();
            handleNudgeBeat(1);
          }
        }
      }
    },
    [
      confirmDiscardOpen,
      pendingGridChange,
      availability,
      handleUndo,
      handleRedo,
      handleTogglePlayBar,
      handleDeleteSelected,
      handleMoveString,
      handleNudgeBeat,
    ],
  );

  const ruler = useMemo(() => {
    if (!activeBar) return { labels: [], beatBoundaries: new Set<number>() };
    return getBeatRulerLabels(workingDraft.meter, activeBar.grid, activeBar.stepsPerBar);
  }, [workingDraft.meter, activeBar]);

  // Lookup notes by (stringNumber -> startStep -> span) and sustain coverage for crisp grid rendering
  const gridMaps = useMemo(() => {
    const startMap = new Map<string, BarNoteSpan>();
    const sustainSet = new Set<string>();
    for (const span of activeBarSpans) {
      startMap.set(`${span.string}:${span.startStep}`, span);
      for (let s = span.startStep + 1; s < span.startStep + span.durationSteps; s += 1) {
        sustainSet.add(`${span.string}:${s}`);
      }
    }
    return { startMap, sustainSet };
  }, [activeBarSpans]);

  if (!open) return null;

  const undoEnabled = canUndoCleanup(session);
  const redoEnabled = canRedoCleanup(session);
  const barNumber = clampedBarIndex + 1;

  const selectedReadout = selectedSpan
    ? `String ${selectedSpan.string} · Fret ${selectedSpan.fret} · ${midiToNoteName(selectedSpan.midiPitch)} · ${formatDurationLabel(selectedSpan.durationSteps, workingDraft.meter, activeBar?.grid ?? workingDraft.timingGrid)}`
    : null;

  const dockButtonBase =
    'inline-flex select-none items-center justify-center rounded-lg border border-border-subtle bg-surface-2 text-xs font-medium text-ink-primary transition-colors hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:cursor-not-allowed disabled:opacity-35 disabled:hover:bg-surface-2';

  return (
    <div
      ref={panelRef}
      role="dialog"
      aria-modal="true"
      aria-label="Clean up notes"
      data-testid="cleanup-notes-sheet"
      tabIndex={-1}
      onKeyDown={handleSheetKeyDown}
      className="fixed inset-0 z-50 flex h-dvh w-full flex-col overflow-hidden bg-canvas text-ink-primary focus:outline-none"
    >
      {/* Hidden <audio> element for active-bar Original / Both looping */}
      <audio
        ref={barAudioRef}
        src={audioObjectUrl ?? undefined}
        preload="metadata"
        onTimeUpdate={(e) => {
          if (modeRef.current !== 'original' || !isPlayingRef.current) return;
          const audio = e.currentTarget;
          const tl = timelineRef.current;
          const startTab = tl.barIndexToTabSec(activeBarIndexRef.current);
          const startFile = tl.tabSecToFileSec(startTab);
          const endFile = tl.tabSecToFileSec(startTab + tl.barDurationSec);
          if (audio.currentTime >= endFile - 0.025) {
            try {
              audio.currentTime = startFile;
            } catch {
              // Ignore seek errors
            }
          }
        }}
      />

      {/* Hidden headless mount for Mobile Tab/Both bar looping (only populated on Play) */}
      <div
        ref={headlessMountRef}
        aria-hidden="true"
        className="pointer-events-none fixed -left-[9999px] top-0 h-1 w-1 overflow-hidden opacity-0"
      />

      {/* Sheet Header (52px Mobile / 56px Desktop) */}
      <header
        data-testid="cleanup-sheet-header"
        className="shrink-0 border-b border-border-subtle bg-surface-1"
        style={{
          paddingTop: 'env(safe-area-inset-top)',
          paddingLeft: 'env(safe-area-inset-left)',
          paddingRight: 'env(safe-area-inset-right)',
        }}
      >
        <div className="flex h-[52px] w-full items-center justify-between gap-1 px-2 sm:gap-3 sm:px-4 md:h-14">
          {/* Left: Cancel + Bar X of Y (‹ / ›) */}
          <div className="flex min-w-0 items-center gap-1 sm:gap-2.5">
            <button
              type="button"
              data-testid="cleanup-cancel-btn"
              onClick={handleRequestCancel}
              className="inline-flex min-h-[44px] shrink-0 select-none items-center justify-center rounded-lg px-2 text-xs font-medium text-ink-secondary transition-colors hover:bg-surface-2 hover:text-ink-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent sm:px-2.5 fine-md:min-h-[36px]"
            >
              Cancel
            </button>

            <div className="flex items-center gap-0.5 sm:gap-1">
              <button
                type="button"
                data-testid="cleanup-prev-bar-btn"
                aria-label="Previous bar"
                disabled={clampedBarIndex <= 0}
                onClick={() => switchToBar(clampedBarIndex - 1)}
                className="inline-flex h-11 w-11 shrink-0 select-none items-center justify-center rounded-lg text-ink-secondary transition-colors hover:bg-surface-2 hover:text-ink-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-35 fine-md:h-8 fine-md:w-8"
              >
                <ChevronLeft className="h-4 w-4" />
              </button>

              <span
                data-testid="cleanup-bar-counter"
                aria-label={`Bar ${barNumber} of ${Math.max(1, totalBars)}`}
                className="whitespace-nowrap px-1 font-mono text-xs font-medium text-ink-primary tabular-nums"
              >
                <span className="sm:hidden">
                  {barNumber}/{Math.max(1, totalBars)}
                </span>
                <span className="hidden sm:inline">
                  Bar {barNumber} of {Math.max(1, totalBars)}
                </span>
              </span>

              <button
                type="button"
                data-testid="cleanup-next-bar-btn"
                aria-label="Next bar"
                disabled={clampedBarIndex >= totalBars - 1}
                onClick={() => switchToBar(clampedBarIndex + 1)}
                className="inline-flex h-11 w-11 shrink-0 select-none items-center justify-center rounded-lg text-ink-secondary transition-colors hover:bg-surface-2 hover:text-ink-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-35 fine-md:h-8 fine-md:w-8"
              >
                <ChevronRight className="h-4 w-4" />
              </button>
            </div>
          </div>

          {/* Right: Undo, Redo, Single Solid Amber CTA Done */}
          <div className="flex shrink-0 items-center gap-1 sm:gap-1.5">
            <button
              type="button"
              data-testid="cleanup-undo-btn"
              aria-label="Undo"
              title="Undo"
              disabled={!undoEnabled}
              onClick={handleUndo}
              className="inline-flex h-11 w-11 shrink-0 select-none items-center justify-center gap-1.5 rounded-lg border border-border-subtle bg-surface-2 text-xs font-medium text-ink-primary transition-colors hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-35 sm:w-auto sm:px-2.5 fine-md:h-9"
            >
              <Undo2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span className="hidden sm:inline">Undo</span>
            </button>

            <button
              type="button"
              data-testid="cleanup-redo-btn"
              aria-label="Redo"
              title="Redo"
              disabled={!redoEnabled}
              onClick={handleRedo}
              className="inline-flex h-11 w-11 shrink-0 select-none items-center justify-center gap-1.5 rounded-lg border border-border-subtle bg-surface-2 text-xs font-medium text-ink-primary transition-colors hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-35 sm:w-auto sm:px-2.5 fine-md:h-9"
            >
              <Redo2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span className="hidden sm:inline">Redo</span>
            </button>

            <button
              type="button"
              data-testid="cleanup-done-btn"
              onClick={handleDone}
              className="inline-flex min-h-[44px] shrink-0 select-none items-center justify-center rounded-lg bg-accent-bg px-3.5 text-xs font-semibold text-accent-fg transition-colors hover:bg-accent-bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-1 focus-visible:ring-offset-surface-1 sm:px-4 fine-md:min-h-[36px]"
            >
              Done
            </button>
          </div>
        </div>
      </header>

      {/* Top Bar Selector Strip (horizontally scrollable bar pills with edited dot markers) */}
      <div
        data-testid="cleanup-bar-selector-strip"
        className="relative shrink-0 border-b border-border-subtle bg-surface-1"
      >
        <div
          ref={barStripRef}
          role="tablist"
          aria-label="Select bar"
          onScroll={handleBarStripScroll}
          style={barStripMaskStyle}
          className="[scrollbar-width:none] [&::-webkit-scrollbar]:hidden flex items-center gap-1 overflow-x-auto px-3 py-1.5 sm:px-4"
        >
          {snapshot.bars.map((bar, idx) => {
            const active = idx === clampedBarIndex;
            const edited = editedBars.has(idx);
            return (
              <button
                key={bar.barIndex}
                type="button"
                role="tab"
                aria-selected={active}
                data-bar-pill={idx}
                data-edited={edited ? 'true' : 'false'}
                data-testid={`cleanup-bar-pill-${idx + 1}`}
                onClick={() => switchToBar(idx)}
                className={`inline-flex min-h-[44px] shrink-0 select-none items-center gap-1.5 rounded-lg px-3 text-xs font-medium tabular-nums transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent fine-md:min-h-[30px] md:px-2.5 ${
                  active
                    ? 'bg-surface-2 text-ink-primary ring-1 ring-border-strong'
                    : 'text-ink-secondary hover:bg-surface-2/60 hover:text-ink-primary'
                }`}
              >
                <span>Bar {idx + 1}</span>
                {edited && (
                  <span
                    aria-label="Edited"
                    data-testid={`cleanup-bar-edited-dot-${idx + 1}`}
                    className="h-1.5 w-1.5 rounded-full bg-accent-bg"
                  />
                )}
              </button>
            );
          })}
        </div>
      </div>

      {/* Bar Utility Strip (Play bar + Tab|Original|Both + Pluck mute | Per-bar grid + Reset bar) */}
      <div
        data-testid="cleanup-bar-utility-strip"
        className="shrink-0 border-b border-border-subtle bg-surface-1"
      >
        <div className="flex flex-col divide-y divide-border-subtle md:flex-row md:items-center md:justify-between md:divide-y-0 md:px-4 md:py-2">
          {/* Left Group: Play bar + Tab | Original | Both + Tap pluck mute */}
          <div className="flex items-center justify-between gap-2 px-3 py-1.5 md:justify-start md:px-0 md:py-0">
            <div className="flex items-center gap-2">
              <button
                type="button"
                data-testid="cleanup-play-bar-btn"
                disabled={isLoadingBarAudio}
                onClick={handleTogglePlayBar}
                aria-label={isPlayingBar ? `Stop Bar ${barNumber}` : `Play Bar ${barNumber}`}
                className="inline-flex h-11 w-11 shrink-0 select-none items-center justify-center rounded-full bg-ink-primary text-canvas transition-opacity hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-45 fine-md:h-9 fine-md:w-9"
              >
                {isLoadingBarAudio ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : isPlayingBar ? (
                  <Square className="h-3.5 w-3.5 fill-current" />
                ) : (
                  <Play className="ml-0.5 h-4 w-4 fill-current" />
                )}
              </button>

              <div
                role="radiogroup"
                aria-label="Bar playback audio"
                className="inline-flex shrink-0 items-center rounded-lg border border-border-subtle bg-canvas p-0.5"
              >
                {AUDITION_MODES.map((opt) => {
                  const active = barAuditionMode === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      role="radio"
                      aria-checked={active}
                      data-testid={`cleanup-audio-mode-${opt.id}`}
                      onClick={() => handleChangeBarAuditionMode(opt.id)}
                      className={`inline-flex min-h-[44px] min-w-[44px] select-none items-center justify-center rounded-md px-2.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent fine-md:min-h-[28px] fine-md:min-w-0 ${
                        active ? ACTIVE_SEG : IDLE_SEG
                      }`}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            </div>

            <button
              type="button"
              data-testid="cleanup-pluck-mute-btn"
              aria-pressed={pluckMuted}
              aria-label={pluckMuted ? 'Unmute note tap preview' : 'Mute note tap preview'}
              title={pluckMuted ? 'Unmute note tap preview' : 'Mute note tap preview'}
              onClick={() => setPluckMuted((m) => !m)}
              className={`inline-flex h-11 w-11 shrink-0 select-none items-center justify-center rounded-lg border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent fine-md:h-8 fine-md:w-8 ${
                pluckMuted
                  ? 'border-border-strong bg-surface-2 text-ink-muted'
                  : 'border-border-subtle bg-canvas text-ink-secondary hover:text-ink-primary'
              }`}
            >
              <PluckSpeakerIcon muted={pluckMuted} />
            </button>
          </div>

          {/* Right Group: Per-bar Timing Grid + Reset bar */}
          <div className="flex items-center justify-between gap-2 px-3 py-1.5 md:justify-end md:px-0 md:py-0">
            <div
              role="radiogroup"
              aria-label={`Bar ${barNumber} timing grid`}
              className="inline-flex shrink-0 items-center rounded-lg border border-border-subtle bg-canvas p-0.5"
            >
              {BAR_GRID_OPTIONS.map((opt) => {
                const active = activeBar?.grid === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    data-testid={`cleanup-bar-grid-${opt.id}`}
                    onClick={() => handleRequestPerBarGrid(opt.id)}
                    className={`inline-flex min-h-[44px] min-w-[44px] select-none items-center justify-center rounded-md px-2.5 text-xs font-medium tabular-nums transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent fine-md:min-h-[28px] fine-md:min-w-0 ${
                      active ? ACTIVE_SEG : IDLE_SEG
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>

            <button
              type="button"
              data-testid="cleanup-reset-bar-btn"
              disabled={isActiveBarAtBaseline}
              onClick={handleResetBar}
              className="inline-flex min-h-[44px] shrink-0 select-none items-center justify-center rounded-lg border border-border-subtle bg-surface-2 px-3 text-xs font-medium text-ink-secondary transition-colors hover:bg-surface-hover hover:text-ink-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:cursor-not-allowed disabled:opacity-40 fine-md:min-h-[30px]"
            >
              Reset bar
            </button>
          </div>
        </div>

        {barAudioNotice && (
          <div
            role="status"
            data-testid="cleanup-audio-notice"
            className="border-t border-border-subtle bg-canvas px-4 py-1.5 text-xs text-ink-secondary"
          >
            {barAudioNotice}
          </div>
        )}
      </div>

      {/* Main Middle Canvas: Desktop Compact Live Notation Strip + Focused Interactive Fret Grid */}
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto bg-canvas">
        {/* Desktop (>= 1024px) Compact Live Tab Preview Strip of Active Bar & Neighbors */}
        {isWideDesktop && (
          <div
            data-testid="cleanup-desktop-preview-strip"
            className="shrink-0 border-b border-border-subtle bg-surface-1/40 px-4 py-2"
          >
            <div className="alphatab-surface mx-auto max-h-[176px] w-full max-w-5xl overflow-y-auto overflow-x-hidden">
              <div ref={previewMountRef} className="w-full" />
            </div>
          </div>
        )}

        {/* Focused Interactive 6-String / 4-String Beat Grid */}
        <div
          data-testid="cleanup-bar-grid-canvas"
          onClick={() => setSelectedNoteId(null)}
          className="flex min-h-0 flex-1 flex-col justify-center px-2 py-4 sm:px-4"
        >
          {activeBar ? (
            <div
              onClick={(e) => e.stopPropagation()}
              className="mx-auto w-full max-w-5xl overflow-hidden rounded-xl border border-border-subtle bg-surface-1"
            >
              <div className="overflow-x-auto">
                <div
                  className="grid w-max min-w-full"
                  style={{
                    gridTemplateColumns: `44px repeat(${activeBar.stepsPerBar}, minmax(45px, 1fr))`,
                  }}
                >
                  {/* Top Beat Ruler Header */}
                  <div className="sticky left-0 z-10 flex h-8 items-center justify-center border-b border-r border-border-subtle bg-surface-1 text-[11px] font-medium text-ink-muted tabular-nums">
                    B{barNumber}
                  </div>
                  {ruler.labels.map((lbl, stepIdx) => {
                    const isBeat = ruler.beatBoundaries.has(stepIdx);
                    return (
                      <div
                        key={`ruler-${stepIdx}`}
                        className={`flex h-8 items-center justify-center border-b border-border-subtle font-mono text-[11px] tabular-nums ${
                          isBeat
                            ? 'border-l border-l-border-strong font-semibold text-ink-primary'
                            : 'border-l border-l-border-subtle/50 text-ink-muted'
                        }`}
                      >
                        {lbl}
                      </div>
                    );
                  })}

                  {/* String Rows (String 1 highest at top -> String N lowest at bottom) */}
                  {workingDraft.asciiLabelsHighToLow.map((stringLabel, sIdx) => {
                    const stringNum = sIdx + 1;
                    return (
                      <div key={`row-${stringNum}`} className="contents">
                        {/* Sticky Left String Tuning Label */}
                        <div
                          data-testid={`cleanup-string-label-${stringNum}`}
                          className="sticky left-0 z-10 flex h-11 items-center justify-center border-b border-r border-border-subtle bg-surface-1 font-mono text-xs font-semibold text-ink-secondary last:border-b-0 fine-md:h-10"
                        >
                          {stringLabel}
                        </div>

                        {/* Beat Slots across the Bar */}
                        {Array.from({ length: activeBar.stepsPerBar }, (_, stepIdx) => {
                          const cellKey = `${stringNum}:${stepIdx}`;
                          const span = gridMaps.startMap.get(cellKey);
                          const isSustain = gridMaps.sustainSet.has(cellKey);
                          const isBeat = ruler.beatBoundaries.has(stepIdx);
                          const isSelected = Boolean(span && selectedSpan?.id === span.id);

                          return (
                            <div
                              key={cellKey}
                              onClick={() => {
                                if (!span) setSelectedNoteId(null);
                              }}
                              className={`relative flex h-11 items-center justify-center border-b border-border-subtle/60 bg-canvas fine-md:h-10 ${
                                isBeat
                                  ? 'border-l border-l-border-strong'
                                  : 'border-l border-l-border-subtle/40'
                              }`}
                            >
                              {/* Horizontal String Hairline */}
                              <div
                                aria-hidden="true"
                                className="pointer-events-none absolute inset-x-0 top-1/2 h-px -translate-y-1/2 bg-border-subtle"
                              />

                              {/* Sustain Continuation Bar */}
                              {isSustain && (
                                <div
                                  aria-hidden="true"
                                  data-testid={`cleanup-sustain-s${stringNum}-t${stepIdx}`}
                                  className="pointer-events-none absolute inset-x-0 top-1/2 h-1.5 -translate-y-1/2 bg-surface-2 ring-1 ring-border-strong/50"
                                />
                              )}

                              {/* Tactile Note Fret Button (>= 44x44px hit target on Mobile) */}
                              {span && (
                                <button
                                  type="button"
                                  data-testid={`cleanup-note-${span.id}`}
                                  data-note-id={span.id}
                                  data-string={span.string}
                                  data-fret={span.fret}
                                  data-step={span.startStep}
                                  data-duration={span.durationSteps}
                                  aria-pressed={isSelected}
                                  aria-label={`String ${span.string}, fret ${span.fret}, beat slot ${span.startStep + 1}`}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    handleSelectNote(span);
                                  }}
                                  className={`relative z-[1] inline-flex h-11 w-full select-none items-center justify-center focus-visible:outline-none fine-md:h-10`}
                                >
                                  <span
                                    className={`inline-flex h-8 min-w-[30px] items-center justify-center rounded-md px-1.5 font-mono text-xs font-semibold tabular-nums transition-colors ${
                                      isSelected
                                        ? 'bg-accent-soft text-accent ring-2 ring-accent'
                                        : 'bg-surface-2 text-ink-primary ring-1 ring-border-strong hover:bg-surface-hover'
                                    }`}
                                  >
                                    {span.fret}
                                  </span>
                                </button>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    );
                  })}
                </div>
              </div>

              {activeBarSpans.length === 0 && (
                <div
                  data-testid="cleanup-bar-empty"
                  className="border-t border-border-subtle bg-canvas px-4 py-3 text-center text-xs text-ink-secondary"
                >
                  No notes in Bar {barNumber}. Switch bars or use Undo / Reset bar.
                </div>
              )}
            </div>
          ) : (
            <div className="mx-auto max-w-md text-center text-xs text-ink-secondary">
              No bars available to clean up.
            </div>
          )}
        </div>
      </div>

      {/* Fixed Bottom 4-Action Note Dock (STRICTLY 4 ACTIONS ONLY, zero layout jump) */}
      <footer
        data-testid="cleanup-note-dock"
        className="shrink-0 border-t border-border-subtle bg-surface-1"
        style={{
          paddingBottom: 'max(0.5rem, env(safe-area-inset-bottom))',
          paddingLeft: 'env(safe-area-inset-left)',
          paddingRight: 'env(safe-area-inset-right)',
        }}
      >
        {/* Fixed-Height Selection Readout / Empty Hint Strip (zero layout jump) */}
        <div className="flex h-8 items-center justify-between gap-2 border-b border-border-subtle px-3 sm:px-4">
          <span
            data-testid="cleanup-selection-hint"
            className={`truncate text-xs tabular-nums ${
              selectedReadout
                ? 'font-mono font-medium text-ink-primary'
                : 'text-ink-secondary'
            }`}
          >
            {selectedReadout ?? 'Select a note to edit'}
          </span>

          <span className="hidden shrink-0 text-[11px] text-ink-muted lg:inline">
            ↑↓ String · ←→ Beat · Del Remove · Space Play
          </span>
        </div>

        {/* Desktop (>= 768px): Single Hairline-Divided 4-Action Bottom Bar */}
        <div className="hidden items-center justify-between gap-2 px-4 py-2 md:flex">
          <div className="flex flex-wrap items-center divide-x divide-border-subtle">
            {/* Action 1: String ↑ / ↓ */}
            <div className="flex items-center gap-1.5 pr-3">
              <span className="text-[11px] font-medium text-ink-secondary">String</span>
              <button
                type="button"
                data-testid="cleanup-action-string-up"
                disabled={!availability.canMoveStringUp}
                onClick={() => handleMoveString('up')}
                aria-label="Move note up one string"
                className={`${dockButtonBase} h-9 px-2.5`}
              >
                ↑
              </button>
              <button
                type="button"
                data-testid="cleanup-action-string-down"
                disabled={!availability.canMoveStringDown}
                onClick={() => handleMoveString('down')}
                aria-label="Move note down one string"
                className={`${dockButtonBase} h-9 px-2.5`}
              >
                ↓
              </button>
            </div>

            {/* Action 2: Pitch -1 / +1 and -8va / +8va */}
            <div className="flex items-center gap-1.5 px-3">
              <span className="text-[11px] font-medium text-ink-secondary">Pitch</span>
              <button
                type="button"
                data-testid="cleanup-action-pitch-down1"
                disabled={!availability.canPitchDown1}
                onClick={() => handleShiftPitch(-1)}
                className={`${dockButtonBase} h-9 px-2.5 tabular-nums`}
              >
                −1
              </button>
              <button
                type="button"
                data-testid="cleanup-action-pitch-up1"
                disabled={!availability.canPitchUp1}
                onClick={() => handleShiftPitch(1)}
                className={`${dockButtonBase} h-9 px-2.5 tabular-nums`}
              >
                +1
              </button>
              <button
                type="button"
                data-testid="cleanup-action-pitch-down8va"
                disabled={!availability.canPitchDownOctave}
                onClick={() => handleShiftPitch(-12)}
                className={`${dockButtonBase} h-9 px-2.5 tabular-nums`}
              >
                −8va
              </button>
              <button
                type="button"
                data-testid="cleanup-action-pitch-up8va"
                disabled={!availability.canPitchUpOctave}
                onClick={() => handleShiftPitch(12)}
                className={`${dockButtonBase} h-9 px-2.5 tabular-nums`}
              >
                +8va
              </button>
            </div>

            {/* Action 3: Rhythm (Beat ‹ / › and Length − / +) */}
            <div className="flex items-center gap-1.5 px-3">
              <span className="text-[11px] font-medium text-ink-secondary">Beat</span>
              <button
                type="button"
                data-testid="cleanup-action-beat-left"
                disabled={!availability.canNudgeLeft}
                onClick={() => handleNudgeBeat(-1)}
                aria-label="Move note one slot earlier"
                className={`${dockButtonBase} h-9 px-2.5`}
              >
                ‹
              </button>
              <button
                type="button"
                data-testid="cleanup-action-beat-right"
                disabled={!availability.canNudgeRight}
                onClick={() => handleNudgeBeat(1)}
                aria-label="Move note one slot later"
                className={`${dockButtonBase} h-9 px-2.5`}
              >
                ›
              </button>

              <span className="ml-2 text-[11px] font-medium text-ink-secondary">Length</span>
              <button
                type="button"
                data-testid="cleanup-action-length-shorter"
                disabled={!availability.canLengthShorter}
                onClick={() => handleStepLength('shorter')}
                aria-label="Shorten note length"
                className={`${dockButtonBase} h-9 px-2.5`}
              >
                −
              </button>
              <button
                type="button"
                data-testid="cleanup-action-length-longer"
                disabled={!availability.canLengthLonger}
                onClick={() => handleStepLength('longer')}
                aria-label="Lengthen note length"
                className={`${dockButtonBase} h-9 px-2.5`}
              >
                +
              </button>
            </div>
          </div>

          {/* Action 4: Delete */}
          <button
            type="button"
            data-testid="cleanup-action-delete"
            disabled={!availability.canDelete}
            onClick={handleDeleteSelected}
            className="inline-flex h-9 shrink-0 select-none items-center justify-center gap-1.5 rounded-lg border border-danger-border bg-danger-soft px-3 text-xs font-medium text-danger transition-colors hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:cursor-not-allowed disabled:opacity-35"
          >
            <Trash2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>Delete</span>
          </button>
        </div>

        {/* Mobile (< 768px): Safe-Area 2-Row 44px Even-Grid Dock (each cell >= 56x44px at 375px) */}
        <div className="space-y-1.5 px-2 pt-2 md:hidden">
          {/* Row 1: String ↑ / ↓ + Pitch −1 / +1 + −8va / +8va */}
          <div className="grid grid-cols-6 gap-1">
            <button
              type="button"
              data-testid="cleanup-mobile-string-up"
              disabled={!availability.canMoveStringUp}
              onClick={() => handleMoveString('up')}
              aria-label="Move note up one string"
              className={`${dockButtonBase} h-11`}
            >
              Str ↑
            </button>
            <button
              type="button"
              data-testid="cleanup-mobile-string-down"
              disabled={!availability.canMoveStringDown}
              onClick={() => handleMoveString('down')}
              aria-label="Move note down one string"
              className={`${dockButtonBase} h-11`}
            >
              Str ↓
            </button>
            <button
              type="button"
              data-testid="cleanup-mobile-pitch-down1"
              disabled={!availability.canPitchDown1}
              onClick={() => handleShiftPitch(-1)}
              className={`${dockButtonBase} h-11 tabular-nums`}
            >
              −1
            </button>
            <button
              type="button"
              data-testid="cleanup-mobile-pitch-up1"
              disabled={!availability.canPitchUp1}
              onClick={() => handleShiftPitch(1)}
              className={`${dockButtonBase} h-11 tabular-nums`}
            >
              +1
            </button>
            <button
              type="button"
              data-testid="cleanup-mobile-pitch-down8va"
              disabled={!availability.canPitchDownOctave}
              onClick={() => handleShiftPitch(-12)}
              className={`${dockButtonBase} h-11 tabular-nums`}
            >
              −8va
            </button>
            <button
              type="button"
              data-testid="cleanup-mobile-pitch-up8va"
              disabled={!availability.canPitchUpOctave}
              onClick={() => handleShiftPitch(12)}
              className={`${dockButtonBase} h-11 tabular-nums`}
            >
              +8va
            </button>
          </div>

          {/* Row 2: Beat ‹ / › + Length − / + + Delete */}
          <div className="grid grid-cols-5 gap-1">
            <button
              type="button"
              data-testid="cleanup-mobile-beat-left"
              disabled={!availability.canNudgeLeft}
              onClick={() => handleNudgeBeat(-1)}
              aria-label="Move note one slot earlier"
              className={`${dockButtonBase} h-11`}
            >
              Beat ‹
            </button>
            <button
              type="button"
              data-testid="cleanup-mobile-beat-right"
              disabled={!availability.canNudgeRight}
              onClick={() => handleNudgeBeat(1)}
              aria-label="Move note one slot later"
              className={`${dockButtonBase} h-11`}
            >
              Beat ›
            </button>
            <button
              type="button"
              data-testid="cleanup-mobile-length-shorter"
              disabled={!availability.canLengthShorter}
              onClick={() => handleStepLength('shorter')}
              aria-label="Shorten note length"
              className={`${dockButtonBase} h-11`}
            >
              Len −
            </button>
            <button
              type="button"
              data-testid="cleanup-mobile-length-longer"
              disabled={!availability.canLengthLonger}
              onClick={() => handleStepLength('longer')}
              aria-label="Lengthen note length"
              className={`${dockButtonBase} h-11`}
            >
              Len +
            </button>
            <button
              type="button"
              data-testid="cleanup-mobile-delete"
              disabled={!availability.canDelete}
              onClick={handleDeleteSelected}
              className="inline-flex h-11 select-none items-center justify-center rounded-lg border border-danger-border bg-danger-soft text-xs font-medium text-danger transition-colors hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:cursor-not-allowed disabled:opacity-35"
            >
              Delete
            </button>
          </div>
        </div>
      </footer>

      {/* Confirm Discard Visit Edits Modal (only shown when Cancel clicked with edits in this visit) */}
      {confirmDiscardOpen && (
        <Modal
          open
          onClose={() => setConfirmDiscardOpen(false)}
          title="Discard note edits?"
          size="sm"
          modalId="cleanup-discard-confirm"
          testId="cleanup-discard-modal"
          footer={
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                data-testid="cleanup-discard-stay-btn"
                onClick={() => setConfirmDiscardOpen(false)}
                className="inline-flex min-h-[44px] select-none items-center justify-center rounded-lg border border-border-subtle bg-surface-2 px-3.5 text-xs font-medium text-ink-primary transition-colors hover:bg-surface-hover fine-md:min-h-[34px]"
              >
                Keep editing
              </button>
              <button
                type="button"
                data-testid="cleanup-discard-leave-btn"
                onClick={() => {
                  setConfirmDiscardOpen(false);
                  onCancel();
                }}
                className="inline-flex min-h-[44px] select-none items-center justify-center rounded-lg border border-danger-border bg-danger-soft px-3.5 text-xs font-semibold text-danger transition-colors hover:opacity-90 fine-md:min-h-[34px]"
              >
                Discard
              </button>
            </div>
          }
        >
          <p className="text-xs leading-relaxed text-ink-secondary">
            You made note edits in this session. Discarding will return to your previous draft.
          </p>
        </Modal>
      )}

      {/* Confirm Per-Bar Grid Change when Active Bar Has Manual Edits */}
      {pendingGridChange !== null && (
        <Modal
          open
          onClose={() => setPendingGridChange(null)}
          title={`Change Bar ${barNumber} grid?`}
          size="sm"
          modalId="cleanup-bar-grid-confirm"
          testId="cleanup-bar-grid-confirm-modal"
          footer={
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                data-testid="cleanup-grid-confirm-cancel"
                onClick={() => setPendingGridChange(null)}
                className="inline-flex min-h-[44px] select-none items-center justify-center rounded-lg border border-border-subtle bg-surface-2 px-3.5 text-xs font-medium text-ink-primary transition-colors hover:bg-surface-hover fine-md:min-h-[34px]"
              >
                Cancel
              </button>
              <button
                type="button"
                data-testid="cleanup-grid-confirm-continue"
                onClick={() => commitPerBarGridChange(pendingGridChange)}
                className="inline-flex min-h-[44px] select-none items-center justify-center rounded-lg bg-accent-bg px-3.5 text-xs font-semibold text-accent-fg transition-colors hover:bg-accent-bg-hover fine-md:min-h-[34px]"
              >
                Change grid
              </button>
            </div>
          }
        >
          <p className="text-xs leading-relaxed text-ink-secondary">
            Change Bar {barNumber} grid? This will reset your manual edits in Bar {barNumber}.
          </p>
        </Modal>
      )}
    </div>
  );
}
