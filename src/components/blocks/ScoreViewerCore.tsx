import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  ChevronDown,
  Download,
  FileWarning,
  Loader2,
  Pause,
  Play,
  Repeat,
  RotateCcw,
  SlidersHorizontal,
  Star,
  Timer,
  Volume2,
  VolumeX,
  WifiOff,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import type * as AlphaTabTypes from '@coderline/alphatab/core';
import type { ScoreBlock as ScoreBlockType } from '../../db/schema';
import { updateSongBlock } from '../../db/mutations';
import { useMusicPrefs } from '../../context/MusicPrefsContext';
import { useRegisterDismissibleDropdown } from '../../context/OverlayContext';
import { useTheme } from '../../context/ThemeContext';
import { useIsDesktop } from '../../hooks/useMediaQuery';
import { useMediaObjectUrl } from '../../hooks/useMediaObjectUrl';
import type { BlockReaderState } from '../../types/readerState';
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
import { formatUserError } from '../../utils/errors';
import {
  DEFAULT_SCORE_MASTER_VOLUME,
  createScoreTrackMix,
  formatVolumePercent,
  getTrackVolume,
  hasActiveMixIndicator,
  hasCustomTrackMix,
  isTrackMuted,
  isTrackSolo,
  readScoreMasterVolume,
  resetTrackMix,
  setTrackMute,
  setTrackSolo,
  setTrackVolume,
  writeScoreMasterVolume,
  type ScoreTrackMixState,
} from '../../music/scoreMix';
import {
  SCORE_SCALE_STEPS,
  clampScoreScale,
  type ScoreViewMode,
} from '../../utils/musicPreferences';
import {
  SoundfontOfflineError,
  fetchSoundfontBuffer,
} from '../../utils/soundfontCache';
import {
  canApplyPlaybackSpeedNow,
  createInitialScoreCountInState,
  onPlayRequested,
  onPlayerPositionChanged,
  onPlayerStateChanged,
  shouldFreezeBeatCursor,
  type ScoreCountInState,
} from '../../utils/scoreCountIn';
import {
  clampMultiBarRestBeatX,
  installMultiBarRestBoundsHook,
  isSyntheticMultiBarRestBeatBounds,
  normalizeEmptyRestBarsForMultiBarRest,
  resolveMultiBarRestClosingBar,
  resolveMultiBarRestCursorRange,
} from '../../utils/scoreMultiBarRest';
import type { ScoreLockstepBridge, ScoreLockstepRange } from '../../utils/scoreLockstep';
import { isDemoMediaId } from '../../db/demoPack';
import { DemoMediaOfflineCard } from './DemoMediaOfflineCard';
import { LargeMediaDownloadCard } from './LargeMediaDownloadCard';
import { ScoreMixPanel } from './ScoreMixPanel';

const SPEED_OPTIONS = [0.5, 0.65, 0.75, 0.85, 1.0, 1.1, 1.25] as const;
const RESIZE_DEBOUNCE_MS = 180;

export type ScoreViewerRole =
  | 'standalone'
  | 'preview'
  | 'lockstep-master'
  | 'lockstep-follower';

export interface ScoreTrackSummary {
  index: number;
  name: string;
  hasTab: boolean;
  hasStd: boolean;
}

function getAlphaTabAudioContext(api: AlphaTabTypes.AlphaTabApi | null): AudioContext | null {
  const output = api?.player?.output as
    | (AlphaTabTypes.synth.ISynthOutput & { context?: AudioContext | null })
    | undefined;
  return output?.context ?? null;
}

function resolveBeatStartTick(beat: AlphaTabTypes.model.Beat | null | undefined): number | null {
  if (!beat) return null;
  const abs = beat.absolutePlaybackStart;
  if (typeof abs === 'number' && Number.isFinite(abs)) {
    return Math.max(0, abs);
  }
  const mbStart = beat.voice?.bar?.masterBar?.start;
  const rel = beat.playbackStart ?? 0;
  if (typeof mbStart === 'number' && Number.isFinite(mbStart)) {
    return Math.max(0, mbStart + rel);
  }
  return null;
}

function resolveMasterBarNumberForTick(
  score: AlphaTabTypes.model.Score | null,
  tick: number,
): number {
  if (!score || score.masterBars.length === 0) return 1;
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
  return lo + 1;
}

interface ScoreViewerCoreProps {
  songId: string;
  block: ScoreBlockType;
  mode: 'inline' | 'popout';
  readOnly?: boolean;
  customHeightActive?: boolean;
  headerSlotEl?: HTMLElement | null;
  initialReaderState?: BlockReaderState;
  onReaderStateChange?: (patch: Partial<BlockReaderState>) => void;
  audioRegistrationId?: string;
  isolatedPane?: boolean;
  scoreRole?: ScoreViewerRole;
  lockstepBridge?: ScoreLockstepBridge | null;
  onScoreTracksLoaded?: (tracks: ScoreTrackSummary[]) => void;
}

function mapViewModeToStaveProfile(
  alphaTab: AlphaTabModule,
  mode: ScoreViewMode,
  trackHasTab: boolean,
  trackHasStd = true,
): AlphaTabTypes.StaveProfile {
  if (!trackHasTab && trackHasStd) {
    return alphaTab.StaveProfile.Score;
  }
  if (trackHasTab && !trackHasStd) {
    return alphaTab.StaveProfile.Tab;
  }
  switch (mode) {
    case 'tab':
      return alphaTab.StaveProfile.Tab;
    case 'standard':
      return alphaTab.StaveProfile.Score;
    case 'tab-and-standard':
    default:
      return alphaTab.StaveProfile.ScoreTab;
  }
}

function applyThemeResources(
  alphaTab: AlphaTabModule,
  settings: AlphaTabTypes.Settings,
  theme: 'dark' | 'light',
): void {
  const Color = alphaTab.model.Color;
  const res = settings.display.resources;
  if (theme === 'dark') {
    res.mainGlyphColor = Color.fromJson('#F4F4F5') ?? res.mainGlyphColor;
    res.secondaryGlyphColor = Color.fromJson('#A1A1AA') ?? res.secondaryGlyphColor;
    res.staffLineColor = Color.fromJson('#52525B') ?? res.staffLineColor;
    res.barSeparatorColor = Color.fromJson('#71717A') ?? res.barSeparatorColor;
    res.scoreInfoColor = Color.fromJson('#F4F4F5') ?? res.scoreInfoColor;
    res.barNumberColor = Color.fromJson('#F59E0B') ?? res.barNumberColor;
  } else {
    res.mainGlyphColor = Color.fromJson('#09090B') ?? res.mainGlyphColor;
    res.secondaryGlyphColor = Color.fromJson('#3F3F46') ?? res.secondaryGlyphColor;
    res.staffLineColor = Color.fromJson('#A1A1AA') ?? res.staffLineColor;
    res.barSeparatorColor = Color.fromJson('#52525B') ?? res.barSeparatorColor;
    res.scoreInfoColor = Color.fromJson('#09090B') ?? res.scoreInfoColor;
    res.barNumberColor = Color.fromJson('#92400E') ?? res.barNumberColor;
  }
}

export function ScoreViewerCore({
  songId,
  block,
  mode,
  readOnly = false,
  customHeightActive = false,
  headerSlotEl,
  initialReaderState,
  onReaderStateChange,
  audioRegistrationId,
  isolatedPane = false,
  scoreRole = 'standalone',
  lockstepBridge = null,
  onScoreTracksLoaded,
}: ScoreViewerCoreProps) {
  const { theme } = useTheme();
  const isDesktop = useIsDesktop();
  const { scoreScale, setScoreScale, scoreViewMode, setScoreViewMode } = useMusicPrefs();
  const audioId = audioRegistrationId ?? block.id;
  const isPreviewRole = scoreRole === 'preview';
  const isFollowerRole = scoreRole === 'lockstep-follower';
  const isMasterRole = scoreRole === 'lockstep-master';
  const isVisualOnlyRole = isPreviewRole || isFollowerRole;
  const effectiveIsolatedPane = isolatedPane || isVisualOnlyRole;

  // Single Dexie media query (Guardrail #7)
  const {
    url,
    mediaMeta,
    blobExists,
    loading: loadingBlob,
    error: blobError,
  } = useMediaObjectUrl(block.mediaId);

  const [engineLoading, setEngineLoading] = useState(true);
  const [engineOfflineError, setEngineOfflineError] = useState(false);
  const [renderError, setRenderError] = useState<string | null>(null);
  const [ptbError, setPtbError] = useState<string | null>(null);

  // Score metadata & practice state (restored across Inline <-> Pop-Out via BlockReaderState)
  const [tracks, setTracks] = useState<ScoreTrackSummary[]>([]);
  const [activeTrackIndex, setActiveTrackIndex] = useState<number>(
    initialReaderState?.scoreTrackIndex ?? block.defaultTrackIndex ?? 0,
  );
  const [viewMode, setViewMode] = useState<ScoreViewMode>(
    initialReaderState?.scoreViewMode ?? scoreViewMode,
  );
  const [scale, setScale] = useState<number>(
    clampScoreScale(initialReaderState?.scoreScale ?? scoreScale, isDesktop ? 1.0 : 0.85),
  );
  const [speed, setSpeed] = useState<number>(initialReaderState?.scoreSpeed ?? 1.0);
  const [countIn, setCountIn] = useState<boolean>(initialReaderState?.scoreCountIn ?? false);
  const [totalBars, setTotalBars] = useState<number>(0);
  const [currentBar, setCurrentBar] = useState<number>(
    initialReaderState?.scoreCurrentBar ?? 1,
  );
  const [loopStartBar, setLoopStartBar] = useState<number | null>(
    initialReaderState?.scoreLoopStartBar ?? null,
  );
  const [loopEndBar, setLoopEndBar] = useState<number | null>(
    initialReaderState?.scoreLoopEndBar ?? null,
  );
  const [loopEnabled, setLoopEnabled] = useState<boolean>(
    initialReaderState?.scoreLoopEnabled ?? false,
  );
  const [masterVolume, setMasterVolume] = useState<number>(readScoreMasterVolume);
  const [trackMix, setTrackMix] = useState<ScoreTrackMixState>(() =>
    createScoreTrackMix(initialReaderState),
  );

  // Stage 2 audio playback state
  const [isPlaying, setIsPlaying] = useState(false);
  const [loadingSoundfont, setLoadingSoundfont] = useState(false);
  const [soundfontOfflineNotice, setSoundfontOfflineNotice] = useState<string | null>(null);
  const [audioError, setAudioError] = useState<string | null>(null);

  // Popovers & sheets (Esc Layer 1)
  const [trackMenuOpen, setTrackMenuOpen] = useState(false);
  const [practiceMenuOpen, setPracticeMenuOpen] = useState(false);
  const [mixMenuOpen, setMixMenuOpen] = useState(false);
  const [savingDefaultTrack, setSavingDefaultTrack] = useState(false);

  const reactId = useId();
  const controlsRowRef = useRef<HTMLDivElement>(null);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const mountNodeRef = useRef<HTMLDivElement | null>(null);
  const apiRef = useRef<AlphaTabTypes.AlphaTabApi | null>(null);
  const alphaTabModRef = useRef<AlphaTabModule | null>(null);
  const scoreRef = useRef<AlphaTabTypes.model.Score | null>(null);
  const soundfontReadyRef = useRef(false);
  const stage2ActivatingRef = useRef<Promise<boolean> | null>(null);
  const audioCtxCleanupRef = useRef<(() => void) | null>(null);
  const countInStateRef = useRef<ScoreCountInState>(createInitialScoreCountInState());
  const countInStartTickRef = useRef<number>(0);
  const pendingSpeedRef = useRef<number | null>(null);
  const resizeTimerRef = useRef<number | null>(null);
  const lastWidthRef = useRef<number>(0);
  const userManualScaleRef = useRef<boolean>(false);
  const autoFitKeyRef = useRef<string | null>(null);
  const restoredScrollRef = useRef(false);
  const isPlayingRef = useRef(isPlaying);
  isPlayingRef.current = isPlaying;
  const tracksRef = useRef(tracks);
  tracksRef.current = tracks;
  const masterVolumeRef = useRef(masterVolume);
  masterVolumeRef.current = masterVolume;
  const lastNonZeroMasterVolumeRef = useRef<number>(
    masterVolume > 0 ? masterVolume : DEFAULT_SCORE_MASTER_VOLUME,
  );
  const trackMixRef = useRef(trackMix);
  trackMixRef.current = trackMix;
  const loopStartBarRef = useRef(loopStartBar);
  loopStartBarRef.current = loopStartBar;
  const loopEndBarRef = useRef(loopEndBar);
  loopEndBarRef.current = loopEndBar;
  const loopEnabledRef = useRef(loopEnabled);
  loopEnabledRef.current = loopEnabled;
  const themeRef = useRef(theme);
  themeRef.current = theme;
  const viewModeRef = useRef(viewMode);
  viewModeRef.current = viewMode;
  const scaleRef = useRef(scale);
  scaleRef.current = scale;
  const speedRef = useRef(speed);
  speedRef.current = speed;
  const countInRef = useRef(countIn);
  countInRef.current = countIn;
  const activeTrackIndexRef = useRef(activeTrackIndex);
  activeTrackIndexRef.current = activeTrackIndex;
  const initialStateRef = useRef(initialReaderState);
  const onReaderStateChangeRef = useRef(onReaderStateChange);
  onReaderStateChangeRef.current = onReaderStateChange;
  const onScoreTracksLoadedRef = useRef(onScoreTracksLoaded);
  onScoreTracksLoadedRef.current = onScoreTracksLoaded;
  const scoreRoleRef = useRef<ScoreViewerRole>(scoreRole);
  scoreRoleRef.current = scoreRole;
  const lockstepBridgeRef = useRef<ScoreLockstepBridge | null>(lockstepBridge);
  lockstepBridgeRef.current = lockstepBridge;
  const externalCountInFrozenRef = useRef<boolean>(false);
  const applyingFromMasterRef = useRef<boolean>(false);
  const lastMasterTimeMsRef = useRef<number>(-1);
  const pendingSeekTickRef = useRef<number | null>(null);
  const handlePlayPauseRef = useRef<() => Promise<void>>(async () => {});
  const masterCommandsRef = useRef<{
    togglePlayPause: () => void | Promise<void>;
    seekTick: (tick: number, barNumber?: number) => void;
    setSpeed: (nextSpeed: number) => void;
    toggleCountIn: () => void;
    setLoopA: () => void;
    setLoopB: (endBar?: number) => void;
    toggleLoop: () => void;
    clearLoop: () => void;
    setMasterVolume: (nextVolume: number) => void;
    toggleMasterMute: () => void;
    setTrackVolume: (trackIdx: number, nextVolume: number) => void;
    toggleTrackMute: (trackIdx: number) => void;
    toggleTrackSolo: (trackIdx: number) => void;
    resetTrackMix: () => void;
  } | null>(null);

  useRegisterDismissibleDropdown(
    `score-track-menu-${reactId}`,
    trackMenuOpen,
    () => setTrackMenuOpen(false),
  );

  useRegisterDismissibleDropdown(
    `score-practice-menu-${reactId}`,
    practiceMenuOpen,
    () => setPracticeMenuOpen(false),
  );

  // Desktop Score Mix popover registers on Esc Layer 1; mobile Modal sheet registers itself
  useRegisterDismissibleDropdown(
    `score-mix-menu-${reactId}`,
    isDesktop && mixMenuOpen,
    () => setMixMenuOpen(false),
  );

  // Close mobile Practice popover if viewport transitions to desktop
  useEffect(() => {
    if (isDesktop) {
      setPracticeMenuOpen(false);
    }
  }, [isDesktop]);

  // Close inline Track / Practice / Desktop Mix popovers on outside pointer click
  useEffect(() => {
    const hasDesktopMixPopover = isDesktop && mixMenuOpen;
    if (!trackMenuOpen && !practiceMenuOpen && !hasDesktopMixPopover) return;
    const onPointerDown = (e: MouseEvent) => {
      if (controlsRowRef.current && !controlsRowRef.current.contains(e.target as Node)) {
        setTrackMenuOpen(false);
        setPracticeMenuOpen(false);
        if (isDesktop) {
          setMixMenuOpen(false);
        }
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    return () => document.removeEventListener('mousedown', onPointerDown);
  }, [trackMenuOpen, practiceMenuOpen, mixMenuOpen, isDesktop]);

  // Persist reader state continuity for Single-Instance Pop-Out & inline re-docking
  useEffect(() => {
    onReaderStateChangeRef.current?.({
      scoreTrackIndex: activeTrackIndex,
      scoreViewMode: viewMode,
      scoreScale: scale,
      scoreSpeed: speed,
      scoreCurrentBar: currentBar,
      scoreLoopStartBar: loopStartBar,
      scoreLoopEndBar: loopEndBar,
      scoreLoopEnabled: loopEnabled,
      scoreCountIn: countIn,
      trackVolumes: trackMix.trackVolumes,
      trackMutes: trackMix.trackMutes,
      trackSolos: trackMix.trackSolos,
    });
  }, [
    activeTrackIndex,
    viewMode,
    scale,
    speed,
    currentBar,
    loopStartBar,
    loopEndBar,
    loopEnabled,
    countIn,
    trackMix,
  ]);

  // In alphaTab@1.9.0, AlphaSynth.pause() mid-count-in leaves _notPlayedSamples > 0
  // while output.play() clears the ring buffer on resume, deadlocking checkForFinish().
  // Calling api.stop() resets _notPlayedSamples = 0; restore saved beat tick if needed.
  const pauseOrStopScore = useCallback((api: AlphaTabTypes.AlphaTabApi | null) => {
    if (!api) return;
    if (shouldFreezeBeatCursor(countInStateRef.current)) {
      const savedTick = countInStartTickRef.current;
      const hasLoopRange = api.playbackRange !== null;
      api.stop();
      if (!hasLoopRange && savedTick > 0) {
        api.tickPosition = savedTick;
      }
    } else {
      api.pause();
    }
  }, []);

  // Register on AudioCoordinator 'media' channel ONLY for audio-capable instances (Guardrail #15).
  // Live left previews and lockstep Pane B followers are strictly visual-only (0 audio registration).
  useEffect(() => {
    if (isVisualOnlyRole) return;
    return audioCoordinator.register(
      audioId,
      () => {
        try {
          pauseOrStopScore(apiRef.current);
        } catch {
          // Ignore pause errors on unmounting score
        }
      },
      'media',
      () => handlePlayPauseRef.current(),
    );
  }, [audioId, isVisualOnlyRole, pauseOrStopScore]);

  const computeLoopPlaybackRange = useCallback(
    (startBar: number | null, endBar: number | null, enabled: boolean): ScoreLockstepRange | null => {
      const score = scoreRef.current;
      if (
        !enabled ||
        startBar === null ||
        endBar === null ||
        !score ||
        score.masterBars.length === 0
      ) {
        return null;
      }
      const sIdx = Math.max(0, Math.min(score.masterBars.length - 1, startBar - 1));
      const eIdx = Math.max(sIdx, Math.min(score.masterBars.length - 1, endBar - 1));
      const startTick = score.masterBars[sIdx].start;
      const endMaster = score.masterBars[eIdx];
      const endTick = endMaster.start + endMaster.calculateDuration();
      return { startTick, endTick };
    },
    [],
  );

  // Helper to apply A-B bar playback range onto alphaTab player (skips redundant seeks)
  const syncLoopRangeToApi = useCallback(
    (startBar: number | null, endBar: number | null, enabled: boolean) => {
      const api = apiRef.current;
      const range = computeLoopPlaybackRange(startBar, endBar, enabled);
      if (scoreRoleRef.current === 'lockstep-master') {
        lockstepBridgeRef.current?.publishState({
          loopStartBar: startBar,
          loopEndBar: endBar,
          loopEnabled: enabled,
          playbackRange: range,
        });
      }
      if (!api || !soundfontReadyRef.current) return;

      if (range) {
        const currentRange = api.playbackRange;
        if (
          !currentRange ||
          currentRange.startTick !== range.startTick ||
          currentRange.endTick !== range.endTick
        ) {
          api.playbackRange = range;
        }
        if (!api.isLooping) {
          api.isLooping = true;
        }
      } else {
        if (api.playbackRange !== null) {
          api.playbackRange = null;
        }
        if (api.isLooping) {
          api.isLooping = false;
        }
      }
    },
    [computeLoopPlaybackRange],
  );

  // Flush any speed change deferred while worker was in count-in
  const flushPendingSpeedToApi = useCallback(() => {
    const api = apiRef.current;
    if (!api || !soundfontReadyRef.current) return;
    if (!canApplyPlaybackSpeedNow(countInStateRef.current)) return;
    const nextSpeed = pendingSpeedRef.current;
    if (nextSpeed === null) return;
    pendingSpeedRef.current = null;
    if (Math.abs(api.playbackSpeed - nextSpeed) > 1e-6) {
      api.playbackSpeed = nextSpeed;
    }
  }, []);

  // Apply Master Volume & Per-Track Volume / Mute / Solo overrides onto alphaTab player
  const applyScoreMixToApi = useCallback(
    (api: AlphaTabTypes.AlphaTabApi | null, forceResetAll = false) => {
      if (!api) return;
      api.masterVolume = masterVolumeRef.current;

      const score = scoreRef.current;
      if (!score || !soundfontReadyRef.current) return;

      const mix = trackMixRef.current;
      for (const modelTrack of score.tracks) {
        const idx = modelTrack.index;
        const vol = getTrackVolume(mix, idx);
        const muted = isTrackMuted(mix, idx);
        const solo = isTrackSolo(mix, idx);

        if (forceResetAll || idx in mix.trackVolumes) {
          api.changeTrackVolume([modelTrack], vol);
        }
        if (forceResetAll || muted) {
          api.changeTrackMute([modelTrack], muted);
        }
        if (forceResetAll || solo) {
          api.changeTrackSolo([modelTrack], solo);
        }
      }
    },
    [],
  );

  // Pause score playback if iOS AudioContext enters 'interrupted'
  const attachAudioContextInterruptListener = useCallback(
    (api: AlphaTabTypes.AlphaTabApi | null) => {
      audioCtxCleanupRef.current?.();
      audioCtxCleanupRef.current = null;

      const ctx = getAlphaTabAudioContext(api);
      if (!ctx || typeof ctx.addEventListener !== 'function') return;

      const onStateChange = () => {
        const state = ctx.state as AudioContextState | 'interrupted';
        if (state === 'interrupted' && isPlayingRef.current) {
          try {
            pauseOrStopScore(apiRef.current);
          } catch {
            // Ignore pause error on interrupted iOS audio session
          }
        }
      };

      ctx.addEventListener('statechange', onStateChange);
      audioCtxCleanupRef.current = () => {
        ctx.removeEventListener('statechange', onStateChange);
      };
    },
    [pauseOrStopScore],
  );

  // Apply master transport snapshot onto visual-only lockstep follower without echo loops
  const applySnapshotToFollowerApi = useCallback(
    (
      api: AlphaTabTypes.AlphaTabApi | null,
      alphaTab: AlphaTabModule | null,
      snap: ReturnType<ScoreLockstepBridge['getSnapshot']>,
      syncTick: boolean,
    ) => {
      if (!api || !alphaTab) return;
      applyingFromMasterRef.current = true;
      try {
        externalCountInFrozenRef.current = snap.countInFrozen;
        if (api.countInVolume !== 0) {
          api.countInVolume = 0;
        }
        if (Math.abs(api.playbackSpeed - snap.speed) > 1e-6) {
          api.playbackSpeed = snap.speed;
        }

        const currentRange = api.playbackRange;
        if (snap.playbackRange) {
          if (
            !currentRange ||
            currentRange.startTick !== snap.playbackRange.startTick ||
            currentRange.endTick !== snap.playbackRange.endTick
          ) {
            api.playbackRange = {
              startTick: snap.playbackRange.startTick,
              endTick: snap.playbackRange.endTick,
            };
          }
          if (!api.isLooping) {
            api.isLooping = true;
          }
        } else {
          if (currentRange !== null) {
            api.playbackRange = null;
          }
          if (api.isLooping) {
            api.isLooping = false;
          }
        }

        if (syncTick) {
          lastMasterTimeMsRef.current = snap.currentTimeMs;
          api.tickPosition = snap.currentTick;
        }

        const playingState = alphaTab.synth.PlayerState.Playing;
        if (snap.isPlaying && api.playerState !== playingState) {
          api.play();
        } else if (!snap.isPlaying && api.playerState === playingState) {
          api.pause();
        }
      } catch {
        // Ignore transient follower sync errors during teardown/load
      } finally {
        applyingFromMasterRef.current = false;
      }
    },
    [],
  );

  // Stage 1: Visual-First alphaTab initialization (ZERO SoundFont fetch!)
  useEffect(() => {
    if (!url || !mountNodeRef.current) return;

    let cancelled = false;
    setEngineLoading(true);
    setEngineOfflineError(false);
    setRenderError(null);
    setPtbError(null);
    setSoundfontOfflineNotice(null);
    setAudioError(null);
    setIsPlaying(false);
    soundfontReadyRef.current = false;
    stage2ActivatingRef.current = null;
    countInStateRef.current = createInitialScoreCountInState();
    externalCountInFrozenRef.current = false;
    lastMasterTimeMsRef.current = -1;
    pendingSeekTickRef.current = null;
    pendingSpeedRef.current = null;
    userManualScaleRef.current = false;
    autoFitKeyRef.current = null;
    restoredScrollRef.current = false;

    const mountEl = mountNodeRef.current;
    mountEl.innerHTML = '';

    void (async () => {
      try {
        const [alphaTab, response] = await Promise.all([
          loadAlphaTab(),
          fetch(url),
        ]);
        if (cancelled) return;

        const arrayBuf = await response.arrayBuffer();
        if (cancelled) return;
        const rawBytes = new Uint8Array(arrayBuf);
        const isPtb =
          block.fileName.trim().toLowerCase().endsWith('.ptb') ||
          (rawBytes.byteLength >= 4 &&
            rawBytes[0] === 0x70 &&
            rawBytes[1] === 0x74 &&
            rawBytes[2] === 0x61 &&
            rawBytes[3] === 0x62);

        let scoreBytes: Uint8Array = rawBytes;
        if (isPtb) {
          const { convertPowerTabToMusicXml } = await import('../../music/powertab');
          if (cancelled) return;
          const converted = convertPowerTabToMusicXml(rawBytes);
          if (!converted.ok) {
            setPtbError(converted.message);
            setEngineLoading(false);
            return;
          }
          scoreBytes = converted.musicXmlBytes;
        }
        alphaTabModRef.current = alphaTab;

        const settings = new alphaTab.Settings();
        settings.core.useWorkers = true;
        settings.core.fontDirectory = ALPHATAB_FONT_DIR;
        settings.core.includeNoteBounds = true;
        const compactPhoneWidth =
          (scrollContainerRef.current?.clientWidth ||
            (typeof window !== 'undefined' ? window.innerWidth : 1024)) < 640;
        settings.display.scale = scaleRef.current;
        if (compactPhoneWidth) {
          settings.display.padding = [8, 8, 8, 8];
          const compactFonts: Array<[AlphaTabTypes.NotationElement, number]> = [
            [alphaTab.NotationElement.ScoreTitle, 15],
            [alphaTab.NotationElement.ScoreSubTitle, 12],
            [alphaTab.NotationElement.ScoreArtist, 12],
          ];
          for (const [el, px] of compactFonts) {
            const existing = settings.display.resources.elementFonts.get(el);
            if (existing) {
              settings.display.resources.elementFonts.set(el, existing.withSize(px));
            }
          }
        }
        settings.display.staveProfile = mapViewModeToStaveProfile(
          alphaTab,
          viewModeRef.current,
          true,
        );
        // Follower mounts strictly visual-only via EnabledExternalMedia (0 AudioContext, 0 SoundFont fetch).
        // Standalone/Master/Preview mount in Stage 1 Disabled (0 SoundFont fetch until explicit Play tap).
        if (isFollowerRole) {
          settings.player.playerMode = alphaTab.PlayerMode.EnabledExternalMedia;
          settings.player.enableCursor = true;
        } else {
          settings.player.playerMode = alphaTab.PlayerMode.Disabled;
        }
        settings.player.soundFont = null;
        settings.player.scrollMode = alphaTab.ScrollMode.OffScreen;
        if (scrollContainerRef.current) {
          settings.player.scrollElement = scrollContainerRef.current;
        }
        applyThemeResources(alphaTab, settings, themeRef.current);

        const api = new alphaTab.AlphaTabApi(mountEl, settings);
        apiRef.current = api;
        if (!isVisualOnlyRole) {
          api.masterVolume = masterVolumeRef.current;
        }

        // Restore BeatBounds for collapsed multi-bar rests before alphaTab refreshes
        // cursor visibility & selection highlights on postRenderFinished.
        installMultiBarRestBoundsHook(api, alphaTab);

        // Pin .at-cursor-beat stationary during 1-bar MIDI count-in so racing seek/reflow
        // frames never animate the playhead forward and snap it back when notes start,
        // and keep collapsed multi-bar rest sweeps bounded inside the rest bar.
        const defaultCursorHandler = new alphaTab.ToNextBeatAnimatingCursorHandler();
        api.customCursorHandler = {
          onAttach(cursors) {
            defaultCursorHandler.onAttach(cursors);
          },
          onDetach(cursors) {
            defaultCursorHandler.onDetach(cursors);
          },
          placeBarCursor(barCursor, beatBounds) {
            defaultCursorHandler.placeBarCursor(barCursor, beatBounds);
          },
          placeBeatCursor(beatCursor, beatBounds, startBeatX) {
            const targetX = isSyntheticMultiBarRestBeatBounds(beatBounds)
              ? clampMultiBarRestBeatX(beatBounds, startBeatX)
              : startBeatX;
            defaultCursorHandler.placeBeatCursor(beatCursor, beatBounds, targetX);
          },
          transitionBeatCursor(
            beatCursor,
            beatBounds,
            startBeatX,
            nextBeatX,
            duration,
            cursorMode,
          ) {
            const isMultiBarRest = isSyntheticMultiBarRestBeatBounds(beatBounds);
            if (
              shouldFreezeBeatCursor(countInStateRef.current) ||
              externalCountInFrozenRef.current
            ) {
              const frozenX = isMultiBarRest
                ? resolveMultiBarRestCursorRange(beatBounds, startBeatX, nextBeatX).startX
                : startBeatX;
              defaultCursorHandler.placeBeatCursor(beatCursor, beatBounds, frozenX);
              return;
            }
            if (isMultiBarRest) {
              const { startX, endX } = resolveMultiBarRestCursorRange(
                beatBounds,
                startBeatX,
                nextBeatX,
              );
              const cursorWithDom = beatCursor as {
                element?: HTMLElement;
                lastBounds?: { x?: number };
              };
              const lastX = cursorWithDom.lastBounds?.x;
              const needsSnap =
                Math.abs(startX - startBeatX) > 0.5 ||
                (typeof lastX === 'number' && Math.abs(lastX - startX) > 1.5);
              if (needsSnap) {
                defaultCursorHandler.placeBeatCursor(beatCursor, beatBounds, startX);
                // Flush layout before starting the linear sweep so CSS commits startX first
                void cursorWithDom.element?.offsetWidth;
              }
              defaultCursorHandler.transitionBeatCursor(
                beatCursor,
                beatBounds,
                startX,
                endX,
                duration,
                alphaTab.midi.MidiTickLookupFindBeatResultCursorMode.ToEndOfBeat,
              );
              return;
            }
            defaultCursorHandler.transitionBeatCursor(
              beatCursor,
              beatBounds,
              startBeatX,
              nextBeatX,
              duration,
              cursorMode,
            );
          },
        };

        api.error.on((err: unknown) => {
          if (cancelled) return;
          const msg = err instanceof Error ? err.message : String(err);
          if (typeof navigator !== 'undefined' && !navigator.onLine && /worker|fetch|network|import/i.test(msg)) {
            setEngineOfflineError(true);
          } else {
            setRenderError(msg || 'Unable to render this score file.');
          }
          setEngineLoading(false);
        });

        api.scoreLoaded.on((loadedScore) => {
          if (cancelled) return;
          normalizeEmptyRestBarsForMultiBarRest(loadedScore, alphaTab);
          // Prevent colliding secondary-voice rest glyphs on TAB-only staves for multi-voice scores
          for (const track of loadedScore.tracks) {
            for (const staff of track.staves) {
              if (
                staff.showTablature &&
                staff.bars.some((bar) => bar.isMultiVoice) &&
                staff.tabConfig?.rests === undefined
              ) {
                staff.tabConfig = {
                  ...staff.tabConfig,
                  rests: { isVisible: false },
                };
              }
            }
          }
          scoreRef.current = loadedScore;
          setTotalBars(loadedScore.masterBars.length);

          const summary: ScoreTrackSummary[] = loadedScore.tracks.map((t, idx) => ({
            index: idx,
            name: t.name?.trim() || `Track ${idx + 1}`,
            hasTab: t.staves.some((st) => st.showTablature),
            hasStd: t.staves.some((st) => st.showStandardNotation),
          }));
          setTracks(summary);
          onScoreTracksLoadedRef.current?.(summary);

          const desiredIdx = Math.max(
            0,
            Math.min(
              summary.length - 1,
              activeTrackIndexRef.current,
            ),
          );
          activeTrackIndexRef.current = desiredIdx;
          setActiveTrackIndex(desiredIdx);

          const targetTrack = summary[desiredIdx];
          if (targetTrack) {
            const profile = mapViewModeToStaveProfile(
              alphaTab,
              viewModeRef.current,
              targetTrack.hasTab,
              targetTrack.hasStd,
            );
            if (api.settings.display.staveProfile !== profile) {
              api.settings.display.staveProfile = profile;
              api.updateSettings();
            }
            if (loadedScore.tracks[desiredIdx]) {
              api.renderTracks([loadedScore.tracks[desiredIdx]]);
            }
          }
        });

        if (isFollowerRole) {
          api.midiLoaded.on(() => {
            if (cancelled) return;
            try {
              api.player?.updateSyncPoints([]);
            } catch {
              // Ignore sync point reset errors
            }
            const output = api.player?.output as
              | AlphaTabTypes.synth.IExternalMediaSynthOutput
              | undefined;
            if (output && 'handler' in output) {
              output.handler = {
                get backingTrackDuration() {
                  return api.endTime || 0;
                },
                get playbackRate() {
                  return speedRef.current;
                },
                set playbackRate(_v: number) {},
                get masterVolume() {
                  return masterVolumeRef.current;
                },
                set masterVolume(_v: number) {},
                seekTo(_timeMs: number) {
                  // Beat clicks forward exact ticks directly via beatMouseDown -> requestSeekTick
                },
                play() {
                  if (!applyingFromMasterRef.current) {
                    lockstepBridgeRef.current?.requestPlayPause();
                  }
                },
                pause() {
                  if (!applyingFromMasterRef.current) {
                    lockstepBridgeRef.current?.requestPlayPause();
                  }
                },
              };
            }
            const snap = lockstepBridgeRef.current?.getSnapshot();
            if (snap) {
              applySnapshotToFollowerApi(api, alphaTab, snap, true);
            }
          });
        }

        api.renderFinished.on(() => {
          if (cancelled) return;
          setEngineLoading(false);
          if (!restoredScrollRef.current && scrollContainerRef.current) {
            restoredScrollRef.current = true;
            const savedScroll = initialStateRef.current?.scrollTop;
            if (typeof savedScroll === 'number' && savedScroll > 0) {
              scrollContainerRef.current.scrollTop = savedScroll;
            }
          }
          // Enforce fit-width engraving on compact phones (< 640px) so bars never clip off the right edge
          const scrollEl = scrollContainerRef.current;
          if (scrollEl && !userManualScaleRef.current) {
            const containerW = scrollEl.clientWidth;
            const availableW = Math.max(120, mountEl.clientWidth || containerW - 16);
            if (containerW > 0 && containerW < 640) {
              let renderedW = mountEl.scrollWidth;
              const svgs = mountEl.querySelectorAll('svg');
              for (const svg of svgs) {
                const attrW = Number(svg.getAttribute('width') || 0);
                const rectW = svg.getBoundingClientRect().width;
                renderedW = Math.max(renderedW, attrW, rectW);
              }
              const fitKey = `${activeTrackIndexRef.current}:${viewModeRef.current}:${availableW}`;
              if (renderedW > availableW + 2 && autoFitKeyRef.current !== fitKey) {
                autoFitKeyRef.current = fitKey;
                const currentScale = api.settings.display.scale || scaleRef.current;
                const nextFitScale = Math.max(
                  0.45,
                  Math.floor(currentScale * (availableW / renderedW) * 0.96 * 100) / 100,
                );
                if (nextFitScale < currentScale - 0.01) {
                  api.settings.display.scale = nextFitScale;
                  api.updateSettings();
                  api.render();
                  return;
                }
              }
            }
          }
          if (isFollowerRole) {
            const snap = lockstepBridgeRef.current?.getSnapshot();
            if (snap) {
              applySnapshotToFollowerApi(api, alphaTab, snap, true);
            }
          }
        });

        api.beatMouseDown.on((beat) => {
          if (cancelled) return;
          const barIdx = beat?.voice?.bar?.index;
          const barNumber =
            typeof barIdx === 'number' && Number.isFinite(barIdx) ? barIdx + 1 : undefined;
          if (barNumber !== undefined) {
            setCurrentBar(barNumber);
          }
          const beatTick = resolveBeatStartTick(beat);
          if (beatTick === null) return;

          if (isFollowerRole) {
            lockstepBridgeRef.current?.requestSeekTick(beatTick, barNumber);
          } else if (!isVisualOnlyRole && !soundfontReadyRef.current) {
            pendingSeekTickRef.current = beatTick;
            if (scoreRoleRef.current === 'lockstep-master') {
              lockstepBridgeRef.current?.publishPosition({
                currentTimeMs: 0,
                currentTick: beatTick,
                isSeek: true,
                currentBar: barNumber ?? resolveMasterBarNumberForTick(scoreRef.current, beatTick),
              });
            }
          }
        });

        if (!isVisualOnlyRole) {
          api.playerReady.on(() => {
            if (cancelled || !soundfontReadyRef.current) return;
            applyScoreMixToApi(api);
          });

          api.playerStateChanged.on((args) => {
            if (cancelled) return;
            const playing = args.state === alphaTab.synth.PlayerState.Playing;
            const prevCountInState = countInStateRef.current;
            const nextCountInState = onPlayerStateChanged(
              prevCountInState,
              playing,
              Boolean(args.stopped),
            );
            countInStateRef.current = nextCountInState;
            if (prevCountInState.phase !== 'playing' && nextCountInState.phase === 'playing') {
              flushPendingSpeedToApi();
            }
            setIsPlaying(playing);
            if (scoreRoleRef.current === 'lockstep-master') {
              lockstepBridgeRef.current?.publishState({
                isPlaying: playing,
                countInFrozen: shouldFreezeBeatCursor(nextCountInState),
              });
            }
            if (playing) {
              audioCoordinator.notifyPlay(audioId);
            } else {
              audioCoordinator.notifyPause(audioId);
            }
          });

          api.playerPositionChanged.on((args) => {
            if (cancelled) return;
            if (!args.isSeek) {
              const prevCountInState = countInStateRef.current;
              const nextCountInState = onPlayerPositionChanged(prevCountInState, false);
              countInStateRef.current = nextCountInState;
              if (prevCountInState.phase !== 'playing' && nextCountInState.phase === 'playing') {
                flushPendingSpeedToApi();
                if (scoreRoleRef.current === 'lockstep-master') {
                  lockstepBridgeRef.current?.publishState({
                    countInFrozen: shouldFreezeBeatCursor(nextCountInState),
                  });
                }
              }
            }
            const score = scoreRef.current;
            if (!score || score.masterBars.length === 0) return;
            const tick = args.currentTick;
            const barNumber = resolveMasterBarNumberForTick(score, tick);
            setCurrentBar(barNumber);
            if (scoreRoleRef.current === 'lockstep-master') {
              lockstepBridgeRef.current?.publishPosition({
                currentTimeMs: args.currentTime,
                currentTick: tick,
                isSeek: Boolean(args.isSeek),
                currentBar: barNumber,
              });
            }
          });
        }

        const preferredTrack =
          typeof activeTrackIndexRef.current === 'number'
            ? [activeTrackIndexRef.current]
            : [0];
        const loadedOk = api.load(scoreBytes, preferredTrack);
        if (!loadedOk && !cancelled) {
          if (isPtb) {
            setPtbError('This file appears damaged or incomplete.');
          } else {
            setRenderError('Unsupported or corrupted score file.');
          }
          setEngineLoading(false);
        }
      } catch (err) {
        if (cancelled) return;
        const msg = err instanceof Error ? err.message : String(err);
        const isOffline =
          (typeof navigator !== 'undefined' && !navigator.onLine) ||
          /Failed to fetch|ChunkLoadError|Importing a module script failed|network/i.test(msg);
        if (isOffline && typeof navigator !== 'undefined' && !navigator.onLine) {
          setEngineOfflineError(true);
        } else {
          setRenderError(formatUserError(err, 'Failed to load interactive score viewer.'));
        }
        setEngineLoading(false);
      }
    })();

    return () => {
      cancelled = true;
      audioCtxCleanupRef.current?.();
      audioCtxCleanupRef.current = null;
      if (!isVisualOnlyRole) {
        audioCoordinator.notifyPause(audioId);
      }
      const api = apiRef.current;
      apiRef.current = null;
      scoreRef.current = null;
      soundfontReadyRef.current = false;
      stage2ActivatingRef.current = null;
      countInStateRef.current = createInitialScoreCountInState();
      externalCountInFrozenRef.current = false;
      lastMasterTimeMsRef.current = -1;
      pendingSeekTickRef.current = null;
      pendingSpeedRef.current = null;
      if (api) {
        try {
          api.destroy();
        } catch {
          // Ignore destroy errors during teardown
        }
      }
    };
  }, [
    url,
    block.id,
    block.fileName,
    audioId,
    isFollowerRole,
    isVisualOnlyRole,
    flushPendingSpeedToApi,
    applyScoreMixToApi,
    applySnapshotToFollowerApi,
  ]);

  // Re-apply theme engraving ink live on Dark Studio <-> Outdoor Light switch
  useEffect(() => {
    const api = apiRef.current;
    const alphaTab = alphaTabModRef.current;
    if (!api || !alphaTab) return;
    applyThemeResources(alphaTab, api.settings, theme);
    api.updateSettings();
    api.render();
  }, [theme]);

  // 180ms debounced ResizeObserver for crisp container reflow (including Pop-Out / Split resize)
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
        autoFitKeyRef.current = null;
        try {
          const api = apiRef.current;
          if (api) {
            api.settings.display.padding = nextWidth < 640 ? [8, 8, 8, 8] : [35, 35, 35, 35];
            if (!userManualScaleRef.current) {
              api.settings.display.scale = scaleRef.current;
            }
            api.updateSettings();
            api.render();
          }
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
  }, [url]);

  // Apply zoom scale changes
  const handleScaleChange = useCallback(
    (nextScale: number) => {
      userManualScaleRef.current = true;
      autoFitKeyRef.current = null;
      const clamped = clampScoreScale(nextScale, isDesktop ? 1.0 : 0.85);
      setScale(clamped);
      if (!effectiveIsolatedPane) {
        setScoreScale(clamped);
      }
      const api = apiRef.current;
      if (api) {
        api.settings.display.scale = clamped;
        api.updateSettings();
        api.render();
      }
    },
    [isDesktop, effectiveIsolatedPane, setScoreScale],
  );

  // Apply Tab | Tab+Std | Std view filter
  const handleViewModeChange = useCallback(
    (nextMode: ScoreViewMode) => {
      autoFitKeyRef.current = null;
      setViewMode(nextMode);
      if (!effectiveIsolatedPane) {
        setScoreViewMode(nextMode);
      }
      const api = apiRef.current;
      const alphaTab = alphaTabModRef.current;
      if (!api || !alphaTab) return;
      const trackInfo = tracks[activeTrackIndex];
      const profile = mapViewModeToStaveProfile(
        alphaTab,
        nextMode,
        trackInfo?.hasTab ?? true,
        trackInfo?.hasStd ?? true,
      );
      api.settings.display.staveProfile = profile;
      api.updateSettings();
      api.render();
    },
    [tracks, activeTrackIndex, effectiveIsolatedPane, setScoreViewMode],
  );

  // Switch active visible track
  const handleSelectTrack = useCallback(
    (trackIdx: number) => {
      autoFitKeyRef.current = null;
      setActiveTrackIndex(trackIdx);
      setTrackMenuOpen(false);
      const api = apiRef.current;
      const alphaTab = alphaTabModRef.current;
      const score = scoreRef.current;
      if (!api || !alphaTab || !score || !score.tracks[trackIdx]) return;

      const trackInfo = tracks[trackIdx];
      const profile = mapViewModeToStaveProfile(
        alphaTab,
        viewMode,
        trackInfo?.hasTab ?? true,
        trackInfo?.hasStd ?? true,
      );
      if (api.settings.display.staveProfile !== profile) {
        api.settings.display.staveProfile = profile;
        api.updateSettings();
      }
      api.renderTracks([score.tracks[trackIdx]]);
    },
    [tracks, viewMode],
  );

  // Master Volume & Per-Track Volume / Mute / Solo (single source of truth across Track Picker & Score Mix)
  const handleMasterVolumeChange = useCallback(
    (nextVolume: number) => {
      if (isFollowerRole) {
        lockstepBridgeRef.current?.requestMasterVolume(nextVolume);
        return;
      }
      const saved = effectiveIsolatedPane
        ? Math.max(0, Math.min(1, Math.round(nextVolume * 100) / 100))
        : writeScoreMasterVolume(nextVolume);
      if (saved > 0) {
        lastNonZeroMasterVolumeRef.current = saved;
      }
      masterVolumeRef.current = saved;
      setMasterVolume(saved);
      if (apiRef.current) {
        apiRef.current.masterVolume = saved;
      }
    },
    [effectiveIsolatedPane, isFollowerRole],
  );

  const handleToggleMasterMute = useCallback(() => {
    if (isFollowerRole) {
      lockstepBridgeRef.current?.requestToggleMasterMute();
      return;
    }
    if (masterVolumeRef.current > 0) {
      lastNonZeroMasterVolumeRef.current = masterVolumeRef.current;
      handleMasterVolumeChange(0);
    } else {
      const restored =
        lastNonZeroMasterVolumeRef.current > 0
          ? lastNonZeroMasterVolumeRef.current
          : DEFAULT_SCORE_MASTER_VOLUME;
      handleMasterVolumeChange(restored);
    }
  }, [handleMasterVolumeChange, isFollowerRole]);

  const handleTrackVolumeChange = useCallback(
    (trackIdx: number, nextVolume: number) => {
      if (isFollowerRole) {
        lockstepBridgeRef.current?.requestTrackVolume(trackIdx, nextVolume);
        return;
      }
      const nextMix = setTrackVolume(trackMixRef.current, trackIdx, nextVolume);
      trackMixRef.current = nextMix;
      setTrackMix(nextMix);

      const score = scoreRef.current;
      const api = apiRef.current;
      if (api && score?.tracks[trackIdx] && soundfontReadyRef.current) {
        api.changeTrackVolume([score.tracks[trackIdx]], getTrackVolume(nextMix, trackIdx));
      }
    },
    [isFollowerRole],
  );

  const handleToggleTrackMute = useCallback(
    (trackIdx: number) => {
      if (isFollowerRole) {
        lockstepBridgeRef.current?.requestToggleTrackMute(trackIdx);
        return;
      }
      const nextMuted = !isTrackMuted(trackMixRef.current, trackIdx);
      const nextMix = setTrackMute(trackMixRef.current, trackIdx, nextMuted);
      trackMixRef.current = nextMix;
      setTrackMix(nextMix);

      const score = scoreRef.current;
      const api = apiRef.current;
      if (api && score?.tracks[trackIdx] && soundfontReadyRef.current) {
        api.changeTrackMute([score.tracks[trackIdx]], nextMuted);
      }
    },
    [isFollowerRole],
  );

  const handleToggleTrackSolo = useCallback(
    (trackIdx: number) => {
      if (isFollowerRole) {
        lockstepBridgeRef.current?.requestToggleTrackSolo(trackIdx);
        return;
      }
      const nextSolo = !isTrackSolo(trackMixRef.current, trackIdx);
      const nextMix = setTrackSolo(trackMixRef.current, trackIdx, nextSolo);
      trackMixRef.current = nextMix;
      setTrackMix(nextMix);

      const score = scoreRef.current;
      const api = apiRef.current;
      if (api && score?.tracks[trackIdx] && soundfontReadyRef.current) {
        api.changeTrackSolo([score.tracks[trackIdx]], nextSolo);
      }
    },
    [isFollowerRole],
  );

  const handleResetTrackMix = useCallback(() => {
    if (isFollowerRole) {
      lockstepBridgeRef.current?.requestResetTrackMix();
      return;
    }
    const nextMix = resetTrackMix();
    trackMixRef.current = nextMix;
    setTrackMix(nextMix);
    if (apiRef.current && soundfontReadyRef.current) {
      applyScoreMixToApi(apiRef.current, true);
    }
  }, [applyScoreMixToApi, isFollowerRole]);

  // Persist optional defaultTrackIndex onto ScoreBlock in Dexie
  const handleSaveDefaultTrack = async (trackIdx: number) => {
    if (savingDefaultTrack) return;
    setSavingDefaultTrack(true);
    try {
      await updateSongBlock(songId, block.id, { defaultTrackIndex: trackIdx });
    } catch (err) {
      setAudioError(formatUserError(err, 'Failed to save default track.'));
    } finally {
      setSavingDefaultTrack(false);
    }
  };

  // Speed & Count-In controls
  const handleSpeedChange = (nextSpeed: number) => {
    if (isFollowerRole) {
      lockstepBridgeRef.current?.requestSpeed(nextSpeed);
      return;
    }
    setSpeed(nextSpeed);
    const api = apiRef.current;
    if (!api || !soundfontReadyRef.current) return;
    if (!canApplyPlaybackSpeedNow(countInStateRef.current)) {
      pendingSpeedRef.current = nextSpeed;
      return;
    }
    pendingSpeedRef.current = null;
    if (Math.abs(api.playbackSpeed - nextSpeed) > 1e-6) {
      api.playbackSpeed = nextSpeed;
    }
  };

  const handleToggleCountIn = () => {
    if (isFollowerRole) {
      lockstepBridgeRef.current?.requestToggleCountIn();
      return;
    }
    const next = !countInRef.current;
    setCountIn(next);
    const api = apiRef.current;
    if (api && soundfontReadyRef.current) {
      const nextVolume = next ? 1 : 0;
      if (api.countInVolume !== nextVolume) {
        api.countInVolume = nextVolume;
      }
    }
  };

  // Set A / Set B bar loop controls
  const handleSetLoopA = () => {
    if (isFollowerRole) {
      lockstepBridgeRef.current?.requestSetLoopA();
      return;
    }
    const bar = Math.max(1, Math.min(totalBars || 1, currentBar));
    let nextB = loopEndBar;
    if (nextB !== null && nextB < bar) {
      nextB = bar;
      setLoopEndBar(nextB);
    }
    setLoopStartBar(bar);
    if (nextB !== null) {
      setLoopEnabled(true);
      syncLoopRangeToApi(bar, nextB, true);
    }
  };

  const handleSetLoopB = (explicitEndBar?: number) => {
    const resolvedPausedBar =
      typeof explicitEndBar === 'number' && Number.isFinite(explicitEndBar)
        ? explicitEndBar
        : !isPlayingRef.current
          ? resolveMultiBarRestClosingBar(apiRef.current?.boundsLookup, totalBars || 1, currentBar)
          : currentBar;
    if (isFollowerRole) {
      lockstepBridgeRef.current?.requestSetLoopB(resolvedPausedBar);
      return;
    }
    const bar = Math.max(1, Math.min(totalBars || 1, resolvedPausedBar));
    let nextA = loopStartBar ?? 1;
    if (bar < nextA) {
      nextA = bar;
      setLoopStartBar(nextA);
    }
    setLoopEndBar(bar);
    setLoopEnabled(true);
    syncLoopRangeToApi(nextA, bar, true);
  };

  const handleToggleLoop = () => {
    if (isFollowerRole) {
      lockstepBridgeRef.current?.requestToggleLoop();
      return;
    }
    if (loopStartBar === null || loopEndBar === null) return;
    const next = !loopEnabled;
    setLoopEnabled(next);
    syncLoopRangeToApi(loopStartBar, loopEndBar, next);
  };

  const handleClearLoop = () => {
    if (isFollowerRole) {
      lockstepBridgeRef.current?.requestClearLoop();
      return;
    }
    setLoopStartBar(null);
    setLoopEndBar(null);
    setLoopEnabled(false);
    syncLoopRangeToApi(null, null, false);
  };

  // Synchronously configure iOS playback AudioSession and unlock alphaTab's AudioContext
  // inside the Play tap gesture BEFORE any async SoundFont fetch so WebKit never revokes audio.
  const primeAlphaTabAudioInGesture = useCallback(
    (api: AlphaTabTypes.AlphaTabApi, alphaTab: AlphaTabModule | null) => {
      ensurePlaybackAudioSession();

      if (
        alphaTab &&
        !soundfontReadyRef.current &&
        api.settings.player.playerMode !== alphaTab.PlayerMode.EnabledSynthesizer
      ) {
        api.settings.player.playerMode = alphaTab.PlayerMode.EnabledSynthesizer;
        api.settings.player.soundFont = null;
        api.settings.player.enableCursor = true;
        api.settings.player.scrollMode = alphaTab.ScrollMode.OffScreen;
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
      unlockWebAudioContextSync(getAlphaTabAudioContext(api));
    },
    [],
  );

  // Stage 2: on-demand SoundFont download + synthesizer activation on first Play tap
  const ensureStage2PlayerReady = useCallback(async (): Promise<boolean> => {
    if (soundfontReadyRef.current) return true;
    if (stage2ActivatingRef.current) return stage2ActivatingRef.current;

    const api = apiRef.current;
    const alphaTab = alphaTabModRef.current;
    if (!api || !alphaTab) return false;

    const promise = (async (): Promise<boolean> => {
      setLoadingSoundfont(true);
      setSoundfontOfflineNotice(null);
      setAudioError(null);

      try {
        // Fetch sonivox.sf2 from whipleash-soundfont-v1 cache or network
        const sfBytes = await fetchSoundfontBuffer();
        if (!apiRef.current) return false;

        // Ensure synthesizer & cursors are enabled (normally already primed synchronously in gesture)
        if (api.settings.player.playerMode !== alphaTab.PlayerMode.EnabledSynthesizer) {
          api.settings.player.playerMode = alphaTab.PlayerMode.EnabledSynthesizer;
          api.settings.player.soundFont = null;
          api.settings.player.enableCursor = true;
          api.settings.player.scrollMode = alphaTab.ScrollMode.OffScreen;
          if (scrollContainerRef.current) {
            api.settings.player.scrollElement = scrollContainerRef.current;
          }
          api.updateSettings();
        }

        // Wait for soundFontLoaded + playerReady (with safe timeout)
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
          const timeoutId = window.setTimeout(() => {
            if (settled) return;
            settled = true;
            offSf();
            offReady();
            resolve();
          }, 6000);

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
            reject(new Error('Synthesizer rejected SoundFont payload.'));
            return;
          }
          if (api.isReadyForPlayback) {
            finish();
          }
        });

        soundfontReadyRef.current = true;
        attachAudioContextInterruptListener(api);

        // Apply active practice parameters (speed, count-in, master & per-track mix, bar loop)
        if (Math.abs(api.playbackSpeed - speedRef.current) > 1e-6) {
          api.playbackSpeed = speedRef.current;
        }
        const initialCountInVolume = countInRef.current ? 1 : 0;
        if (api.countInVolume !== initialCountInVolume) {
          api.countInVolume = initialCountInVolume;
        }
        applyScoreMixToApi(api);
        syncLoopRangeToApi(
          loopStartBarRef.current,
          loopEndBarRef.current,
          loopEnabledRef.current,
        );

        return true;
      } catch (err) {
        // Tear down uninitialized player on offline/fetch failure so no idle worker or AudioContext leaks
        if (!soundfontReadyRef.current && apiRef.current && alphaTabModRef.current) {
          try {
            apiRef.current.settings.player.playerMode = alphaTabModRef.current.PlayerMode.Disabled;
            apiRef.current.updateSettings();
          } catch {
            // Ignore cleanup errors
          }
        }
        if (err instanceof SoundfontOfflineError) {
          setSoundfontOfflineNotice(err.message);
        } else {
          setAudioError(formatUserError(err, 'Failed to initialize score audio playback.'));
        }
        return false;
      } finally {
        setLoadingSoundfont(false);
        stage2ActivatingRef.current = null;
      }
    })();

    stage2ActivatingRef.current = promise;
    return promise;
  }, [applyScoreMixToApi, attachAudioContextInterruptListener, syncLoopRangeToApi]);

  const handlePlayPause = async () => {
    if (isPreviewRole) return;
    if (isFollowerRole) {
      lockstepBridgeRef.current?.requestPlayPause();
      return;
    }

    const api = apiRef.current;
    if (!api || engineLoading || loadingSoundfont) return;

    if (isPlaying) {
      pauseOrStopScore(api);
      return;
    }

    // Synchronous iOS Silent-Mode bypass & WebKit AudioContext unlock BEFORE any await
    primeAlphaTabAudioInGesture(api, alphaTabModRef.current);

    const ready = await ensureStage2PlayerReady();
    if (!ready || !apiRef.current) return;

    try {
      const activeApi = apiRef.current;
      // Re-assert playback audio session and recover suspended/interrupted iOS AudioContext
      ensurePlaybackAudioSession();
      try {
        activeApi.player?.output?.activate();
      } catch {
        // Ignore transient activation errors
      }
      const audioCtx = getAlphaTabAudioContext(activeApi);
      if (audioCtx) {
        const ctxState = audioCtx.state as AudioContextState | 'interrupted';
        if (ctxState === 'suspended' || ctxState === 'interrupted') {
          unlockWebAudioContextSync(audioCtx);
          if (ctxState === 'interrupted' && typeof audioCtx.resume === 'function') {
            await Promise.race([
              Promise.resolve(audioCtx.resume()).catch(() => {}),
              new Promise<void>((resolve) => window.setTimeout(resolve, 120)),
            ]);
          }
        }
      }

      // Apply any bar click seek captured before Stage 2 initialized (unless loop range owns start)
      if (pendingSeekTickRef.current !== null) {
        const queuedTick = pendingSeekTickRef.current;
        pendingSeekTickRef.current = null;
        if (!loopEnabledRef.current || loopStartBarRef.current === null || loopEndBarRef.current === null) {
          activeApi.tickPosition = queuedTick;
        }
      }

      // Arm count-in cursor gating BEFORE any pre-play sync or play() call so racing
      // seek RAFs cannot animate .at-cursor-beat forward during count-in.
      const countInEnabled = countInRef.current;
      if (countInEnabled || countInStateRef.current.workerHasUnfinishedCountIn) {
        countInStartTickRef.current = activeApi.tickPosition;
      }
      countInStateRef.current = onPlayRequested(countInStateRef.current, countInEnabled);
      if (scoreRoleRef.current === 'lockstep-master') {
        lockstepBridgeRef.current?.publishState({
          countInFrozen: shouldFreezeBeatCursor(countInStateRef.current),
        });
      }

      const targetCountInVolume = countInEnabled ? 1 : 0;
      if (activeApi.countInVolume !== targetCountInVolume) {
        activeApi.countInVolume = targetCountInVolume;
      }
      if (Math.abs(activeApi.masterVolume - masterVolumeRef.current) > 1e-6) {
        activeApi.masterVolume = masterVolumeRef.current;
      }
      if (
        canApplyPlaybackSpeedNow(countInStateRef.current) &&
        Math.abs(activeApi.playbackSpeed - speedRef.current) > 1e-6
      ) {
        activeApi.playbackSpeed = speedRef.current;
      }
      syncLoopRangeToApi(
        loopStartBarRef.current,
        loopEndBarRef.current,
        loopEnabledRef.current,
      );
      audioCoordinator.notifyPlay(audioId);
      activeApi.play();
    } catch (err) {
      countInStateRef.current = createInitialScoreCountInState();
      if (scoreRoleRef.current === 'lockstep-master') {
        lockstepBridgeRef.current?.publishState({ countInFrozen: false });
      }
      setAudioError(formatUserError(err, 'Unable to start score playback.'));
    }
  };
  handlePlayPauseRef.current = handlePlayPause;

  const handleMasterSeekTick = (tick: number, barNumber?: number) => {
    const safeTick = Math.max(0, tick);
    const resolvedBar =
      typeof barNumber === 'number' && Number.isFinite(barNumber)
        ? barNumber
        : resolveMasterBarNumberForTick(scoreRef.current, safeTick);
    setCurrentBar(resolvedBar);
    const api = apiRef.current;
    if (api && soundfontReadyRef.current) {
      pendingSeekTickRef.current = null;
      api.tickPosition = safeTick;
    } else {
      pendingSeekTickRef.current = safeTick;
      if (scoreRoleRef.current === 'lockstep-master') {
        lockstepBridgeRef.current?.publishPosition({
          currentTimeMs: 0,
          currentTick: safeTick,
          isSeek: true,
          currentBar: resolvedBar,
        });
      }
    }
  };

  masterCommandsRef.current = {
    togglePlayPause: handlePlayPause,
    seekTick: handleMasterSeekTick,
    setSpeed: handleSpeedChange,
    toggleCountIn: handleToggleCountIn,
    setLoopA: handleSetLoopA,
    setLoopB: handleSetLoopB,
    toggleLoop: handleToggleLoop,
    clearLoop: handleClearLoop,
    setMasterVolume: handleMasterVolumeChange,
    toggleMasterMute: handleToggleMasterMute,
    setTrackVolume: handleTrackVolumeChange,
    toggleTrackMute: handleToggleTrackMute,
    toggleTrackSolo: handleToggleTrackSolo,
    resetTrackMix: handleResetTrackMix,
  };

  // Master: register delegated transport & mix commands on ScoreLockstepBridge
  useEffect(() => {
    if (!isMasterRole || !lockstepBridge) return;
    return lockstepBridge.registerMasterCommands({
      togglePlayPause: () => masterCommandsRef.current?.togglePlayPause(),
      seekTick: (tick, barNumber) => masterCommandsRef.current?.seekTick(tick, barNumber),
      setSpeed: (nextSpeed) => masterCommandsRef.current?.setSpeed(nextSpeed),
      toggleCountIn: () => masterCommandsRef.current?.toggleCountIn(),
      setLoopA: () => masterCommandsRef.current?.setLoopA(),
      setLoopB: (endBar) => masterCommandsRef.current?.setLoopB(endBar),
      toggleLoop: () => masterCommandsRef.current?.toggleLoop(),
      clearLoop: () => masterCommandsRef.current?.clearLoop(),
      setMasterVolume: (v) => masterCommandsRef.current?.setMasterVolume(v),
      toggleMasterMute: () => masterCommandsRef.current?.toggleMasterMute(),
      setTrackVolume: (idx, v) => masterCommandsRef.current?.setTrackVolume(idx, v),
      toggleTrackMute: (idx) => masterCommandsRef.current?.toggleTrackMute(idx),
      toggleTrackSolo: (idx) => masterCommandsRef.current?.toggleTrackSolo(idx),
      resetTrackMix: () => masterCommandsRef.current?.resetTrackMix(),
    });
  }, [isMasterRole, lockstepBridge]);

  // Master: keep lockstep bridge snapshot in sync for reactive UI & late-mounting Pane B catch-up
  useEffect(() => {
    if (!isMasterRole || !lockstepBridge) return;
    lockstepBridge.publishState({
      isPlaying,
      loadingSoundfont,
      countInFrozen: shouldFreezeBeatCursor(countInStateRef.current),
      speed,
      countIn,
      currentBar,
      totalBars,
      loopStartBar,
      loopEndBar,
      loopEnabled,
      playbackRange: computeLoopPlaybackRange(loopStartBar, loopEndBar, loopEnabled),
      masterVolume,
      trackMix,
    });
  }, [
    isMasterRole,
    lockstepBridge,
    isPlaying,
    loadingSoundfont,
    speed,
    countIn,
    currentBar,
    totalBars,
    loopStartBar,
    loopEndBar,
    loopEnabled,
    masterVolume,
    trackMix,
    computeLoopPlaybackRange,
  ]);

  // Follower: subscribe to master state & high-frequency playhead ticks (zero second synth)
  useEffect(() => {
    if (!isFollowerRole || !lockstepBridge) return;

    const applyState = (snap: ReturnType<ScoreLockstepBridge['getSnapshot']>, syncTick: boolean) => {
      setIsPlaying(snap.isPlaying);
      setLoadingSoundfont(snap.loadingSoundfont);
      setSpeed(snap.speed);
      setCountIn(snap.countIn);
      setLoopStartBar(snap.loopStartBar);
      setLoopEndBar(snap.loopEndBar);
      setLoopEnabled(snap.loopEnabled);
      setMasterVolume(snap.masterVolume);
      setTrackMix(snap.trackMix);
      if (snap.currentBar > 0) {
        setCurrentBar(snap.currentBar);
      }
      applySnapshotToFollowerApi(apiRef.current, alphaTabModRef.current, snap, syncTick);
    };

    applyState(lockstepBridge.getSnapshot(), true);

    const offState = lockstepBridge.subscribeState((snap) => {
      applyState(snap, false);
    });

    const offPosition = lockstepBridge.subscribePosition((pos) => {
      setCurrentBar(pos.currentBar);
      const api = apiRef.current;
      const alphaTab = alphaTabModRef.current;
      if (!api || !alphaTab) return;

      applyingFromMasterRef.current = true;
      try {
        const output = api.player?.output as
          | AlphaTabTypes.synth.IExternalMediaSynthOutput
          | undefined;
        const playingState = alphaTab.synth.PlayerState.Playing;
        if (
          !pos.isSeek &&
          api.playerState === playingState &&
          output &&
          typeof output.updatePosition === 'function' &&
          pos.currentTimeMs >= lastMasterTimeMsRef.current
        ) {
          lastMasterTimeMsRef.current = pos.currentTimeMs;
          output.updatePosition(pos.currentTimeMs);
        } else {
          lastMasterTimeMsRef.current = pos.currentTimeMs;
          api.tickPosition = pos.currentTick;
        }
      } catch {
        // Ignore transient position sync errors during track swap or unmount
      } finally {
        applyingFromMasterRef.current = false;
      }
    });

    return () => {
      offState();
      offPosition();
    };
  }, [isFollowerRole, lockstepBridge, applySnapshotToFollowerApi]);

  const activeTrack = tracks[activeTrackIndex];
  const activeTrackHasTab = activeTrack?.hasTab ?? true;
  const activeTrackHasStd = activeTrack?.hasStd ?? true;

  const zoomIdx = useMemo(() => {
    let best = 0;
    let bestDist = Infinity;
    SCORE_SCALE_STEPS.forEach((step, idx) => {
      const dist = Math.abs(step - scale);
      if (dist < bestDist) {
        bestDist = dist;
        best = idx;
      }
    });
    return best;
  }, [scale]);

  const hasActivePracticeTweaks = speed !== 1 || countIn || loopEnabled;
  const masterMuted = masterVolume <= 0;
  const customTrackMixActive = hasCustomTrackMix(trackMix, tracks.length);
  const masterAdjusted = !masterMuted && Math.abs(masterVolume - DEFAULT_SCORE_MASTER_VOLUME) > 1e-6;
  const mixIndicatorActive = hasActiveMixIndicator(masterVolume, trackMix, tracks.length);
  const mixTriggerTitle = masterMuted
    ? 'Score muted (open mix)'
    : masterAdjusted && customTrackMixActive
      ? `Score mix (Master ${formatVolumePercent(masterVolume)}, custom tracks)`
      : masterAdjusted
        ? `Score mix (Master ${formatVolumePercent(masterVolume)})`
        : customTrackMixActive
          ? 'Score mix (custom instrument mix)'
          : 'Score mix and volume';

  const zoomControlsGroup = (
    <div
      role="group"
      aria-label="Score zoom controls"
      className="inline-flex items-center rounded-md border border-border-subtle bg-canvas"
    >
      <button
        type="button"
        data-testid="score-zoom-out"
        onClick={() =>
          handleScaleChange(SCORE_SCALE_STEPS[Math.max(0, zoomIdx - 1)])
        }
        disabled={zoomIdx === 0}
        aria-label="Zoom out score"
        className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center p-1 text-ink-secondary transition-colors hover:bg-surface-2 hover:text-ink-primary disabled:opacity-40 fine-md:min-h-[28px] fine-md:min-w-[28px]"
      >
        <ZoomOut className="h-3.5 w-3.5" />
      </button>
      <button
        type="button"
        data-testid="score-zoom-reset"
        onClick={() => handleScaleChange(isDesktop ? 1.0 : 0.85)}
        title="Reset score zoom"
        className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center border-x border-border-subtle px-2.5 py-0.5 text-[11px] font-medium text-ink-primary tabular-nums hover:bg-surface-2 fine-md:min-h-[28px] fine-md:min-w-0 fine-md:px-1.5"
      >
        {Math.round(scale * 100)}%
      </button>
      <button
        type="button"
        data-testid="score-zoom-in"
        onClick={() =>
          handleScaleChange(
            SCORE_SCALE_STEPS[Math.min(SCORE_SCALE_STEPS.length - 1, zoomIdx + 1)],
          )
        }
        disabled={zoomIdx === SCORE_SCALE_STEPS.length - 1}
        aria-label="Zoom in score"
        className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center p-1 text-ink-secondary transition-colors hover:bg-surface-2 hover:text-ink-primary disabled:opacity-40 fine-md:min-h-[28px] fine-md:min-w-[28px]"
      >
        <ZoomIn className="h-3.5 w-3.5" />
      </button>
    </div>
  );

  const headerControls = (
    <div className="flex shrink-0 items-center gap-1">
      {totalBars > 0 && (
        <span
          data-testid="score-bar-counter"
          className="shrink-0 whitespace-nowrap rounded-md bg-surface-2 px-1.5 py-0.5 text-[11px] font-medium text-ink-secondary tabular-nums ring-1 ring-border-subtle"
        >
          Bar {currentBar}/{totalBars}
        </span>
      )}

      {(isDesktop || mode === 'popout') && zoomControlsGroup}
    </div>
  );

  const renderViewModeFilter = (fullWidth = false) => (
    <div
      role="radiogroup"
      aria-label="Score notation view"
      data-testid="score-view-mode-group"
      className={`inline-flex shrink-0 rounded-lg border border-border-subtle bg-canvas p-0.5 ${
        fullWidth ? 'w-full' : ''
      }`}
    >
      {(
        [
          { id: 'tab', label: 'Tab' },
          { id: 'tab-and-standard', label: 'Tab+Std' },
          { id: 'standard', label: 'Std' },
        ] as const
      ).map((opt) => {
        const disabled =
          (!activeTrackHasTab && opt.id !== 'standard') ||
          (!activeTrackHasStd && opt.id !== 'tab');
        const active =
          (!activeTrackHasTab && opt.id === 'standard') ||
          (!activeTrackHasStd && opt.id === 'tab') ||
          (activeTrackHasTab && activeTrackHasStd && viewMode === opt.id);
        return (
          <button
            key={opt.id}
            type="button"
            role="radio"
            aria-checked={active}
            disabled={disabled}
            data-testid={`score-view-${opt.id}`}
            onClick={() => handleViewModeChange(opt.id)}
            className={`inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-md px-2 text-xs font-medium transition-colors disabled:opacity-35 fine-md:min-h-[30px] fine-md:min-w-0 fine-md:px-2 fine-md:text-[11px] ${
              fullWidth ? 'flex-1' : ''
            } ${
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
  );

  const renderTrackPopover = () =>
    trackMenuOpen &&
    tracks.length > 0 && (
      <div
        role="menu"
        aria-label="Score tracks"
        data-testid="score-track-popover"
        className="absolute inset-x-0 top-full z-50 mt-1.5 rounded-xl border border-border-subtle bg-surface-1 p-2 shadow-2xl sm:left-0 sm:right-auto sm:w-[320px]"
      >
        <p className="px-2 pb-1.5 text-[11px] font-semibold uppercase tracking-wider text-ink-muted">
          Tracks ({tracks.length})
        </p>
        <div className="max-h-60 space-y-1 overflow-y-auto">
          {tracks.map((t) => {
            const isCurrent = t.index === activeTrackIndex;
            const isDefault = block.defaultTrackIndex === t.index;
            const muted = isTrackMuted(trackMix, t.index);
            const solo = isTrackSolo(trackMix, t.index);
            return (
              <div
                key={t.index}
                className={`flex items-center gap-1 rounded-lg p-1 ${
                  isCurrent ? 'bg-accent-soft ring-1 ring-accent-border' : 'hover:bg-surface-2'
                }`}
              >
                <button
                  type="button"
                  role="menuitemradio"
                  aria-checked={isCurrent}
                  data-testid={`score-track-option-${t.index}`}
                  onClick={() => handleSelectTrack(t.index)}
                  className="min-h-[44px] min-w-0 flex-1 truncate rounded-md px-2 text-left text-xs font-medium text-ink-primary fine-md:min-h-[32px]"
                >
                  {t.name}
                </button>

                {!isPreviewRole && (
                  <>
                    <button
                      type="button"
                      data-testid={`score-track-mute-${t.index}`}
                      aria-pressed={muted}
                      title={muted ? 'Unmute track' : 'Mute track'}
                      onClick={() => handleToggleTrackMute(t.index)}
                      className={`inline-flex h-11 w-11 shrink-0 select-none items-center justify-center rounded-md text-xs font-semibold transition-colors fine-md:h-8 fine-md:w-8 fine-md:text-[11px] ${
                        muted
                          ? 'bg-danger-soft text-danger ring-1 ring-danger-border'
                          : 'bg-canvas text-ink-secondary ring-1 ring-border-subtle hover:text-ink-primary'
                      }`}
                    >
                      {muted ? <VolumeX className="h-3.5 w-3.5" /> : 'M'}
                    </button>

                    <button
                      type="button"
                      data-testid={`score-track-solo-${t.index}`}
                      aria-pressed={solo}
                      title={solo ? 'Unsolo track' : 'Solo track'}
                      onClick={() => handleToggleTrackSolo(t.index)}
                      className={`inline-flex h-11 w-11 shrink-0 select-none items-center justify-center rounded-md text-xs font-semibold transition-colors fine-md:h-8 fine-md:w-8 fine-md:text-[11px] ${
                        solo
                          ? 'bg-accent-soft text-accent ring-1 ring-accent-border'
                          : 'bg-canvas text-ink-secondary ring-1 ring-border-subtle hover:text-ink-primary'
                      }`}
                    >
                      {solo ? <Volume2 className="h-3.5 w-3.5" /> : 'S'}
                    </button>
                  </>
                )}

                {!readOnly && !effectiveIsolatedPane && (
                  <button
                    type="button"
                    data-testid={`score-track-default-${t.index}`}
                    disabled={savingDefaultTrack}
                    title={isDefault ? 'Saved default track' : 'Save as default track'}
                    aria-label={isDefault ? 'Saved default track' : `Set ${t.name} as default track`}
                    onClick={() => void handleSaveDefaultTrack(t.index)}
                    className={`inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-md transition-colors fine-md:h-8 fine-md:w-8 ${
                      isDefault
                        ? 'text-accent'
                        : 'text-ink-muted hover:bg-canvas hover:text-ink-primary'
                    }`}
                  >
                    <Star className={`h-4 w-4 md:h-3.5 md:w-3.5 ${isDefault ? 'fill-current' : ''}`} />
                  </button>
                )}
              </div>
            );
          })}
        </div>
      </div>
    );

  if (blobExists === false && isDemoMediaId(block.mediaId)) {
    return <DemoMediaOfflineCard fileName={mediaMeta?.name || block.fileName || 'Demo Score'} />;
  }

  if (
    blobExists === false &&
    mediaMeta &&
    (mediaMeta.syncStatus === 'remote-only' || mediaMeta.syncStatus === 'error')
  ) {
    return <LargeMediaDownloadCard mediaMeta={mediaMeta} />;
  }

  const stageExpanded = mode === 'inline' && readOnly;

  return (
    <div
      data-testid={`score-viewer-${block.id}`}
      data-playing={String(isPlaying)}
      data-score-track-index={activeTrackIndex}
      data-score-role={scoreRole}
      className={
        mode === 'inline'
          ? customHeightActive
            ? 'flex h-full min-h-0 min-w-0 flex-1 flex-col rounded-lg border border-border-subtle bg-canvas print:block print:h-auto print:overflow-visible print:border-0 print:bg-white'
            : 'flex min-w-0 flex-col rounded-lg border border-border-subtle bg-canvas print:block print:h-auto print:overflow-visible print:border-0 print:bg-white'
          : 'flex h-full min-h-0 min-w-0 flex-col bg-canvas print:block print:h-auto print:overflow-visible print:border-0 print:bg-white'
      }
    >
      {headerSlotEl ? createPortal(headerControls, headerSlotEl) : null}

      {/* Compact Practice Controls Bar */}
      <div
        className={`no-print shrink-0 space-y-2 border-b border-border-subtle bg-surface-1/80 px-2.5 py-2 ${
          mode === 'inline' ? 'rounded-t-lg' : ''
        }`}
      >
        {/* Row 1: Play + Track Picker + (Desktop: Mix & View Filter | Mobile: Mix & Practice Popover) */}
        <div
          ref={controlsRowRef}
          className="relative flex min-w-0 items-center gap-1.5 md:gap-2"
        >
          {!isPreviewRole && (
            <button
              type="button"
              data-testid={`score-play-btn-${block.id}`}
              disabled={engineLoading || loadingSoundfont || Boolean(renderError) || engineOfflineError}
              onClick={() => void handlePlayPause()}
              aria-label={isPlaying ? 'Pause score playback' : 'Play score audio'}
              title={isPlaying ? 'Pause score playback' : 'Play score audio'}
              className="inline-flex h-11 w-11 shrink-0 select-none items-center justify-center rounded-full bg-ink-primary text-canvas transition-opacity hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-1 focus-visible:ring-offset-canvas disabled:cursor-not-allowed disabled:opacity-45 fine-md:h-9 fine-md:w-9"
            >
              {loadingSoundfont ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : isPlaying ? (
                <Pause className="h-4 w-4 fill-current" />
              ) : (
                <Play className="ml-0.5 h-4 w-4 fill-current" />
              )}
            </button>
          )}

          {/* Track Picker Trigger (anchored to full-width controlsRowRef so popover never clips at 375px) */}
          <button
            type="button"
            data-testid={`score-track-picker-btn-${block.id}`}
            disabled={tracks.length === 0}
            onClick={() => {
              setPracticeMenuOpen(false);
              setMixMenuOpen(false);
              setTrackMenuOpen((v) => !v);
            }}
            aria-haspopup="menu"
            aria-expanded={trackMenuOpen}
            className="flex min-h-[44px] min-w-0 flex-1 items-center justify-between gap-1.5 rounded-lg border border-border-subtle bg-canvas px-2.5 text-left text-xs font-medium text-ink-primary transition-colors hover:bg-surface-2 disabled:opacity-45 fine-md:min-h-[32px] md:max-w-sm"
          >
            <span className="min-w-0 flex-1 truncate">
              {activeTrack ? activeTrack.name : block.fileName || 'Loading tracks…'}
            </span>
            <ChevronDown className="h-3.5 w-3.5 shrink-0 text-ink-muted" />
          </button>

          {isDesktop ? (
            <div className="ml-auto flex shrink-0 items-center gap-1.5">
              {!isPreviewRole && (
                <button
                  type="button"
                  data-testid={`score-mix-trigger-${block.id}`}
                  aria-haspopup="dialog"
                  aria-expanded={mixMenuOpen}
                  aria-label="Score mix and volume"
                  title={mixTriggerTitle}
                  onClick={() => {
                    setTrackMenuOpen(false);
                    setPracticeMenuOpen(false);
                    setMixMenuOpen((v) => !v);
                  }}
                  className={`relative inline-flex min-h-[44px] min-w-[44px] shrink-0 select-none items-center justify-center gap-1.5 rounded-lg px-2.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent fine-md:h-8 fine-md:min-h-0 fine-md:min-w-0 ${
                    masterMuted
                      ? 'bg-danger-soft text-danger ring-1 ring-danger-border'
                      : mixMenuOpen
                        ? 'bg-surface-2 text-ink-primary ring-1 ring-border-strong'
                        : 'border border-border-subtle bg-canvas text-ink-primary hover:bg-surface-2'
                  }`}
                >
                  {masterMuted ? (
                    <VolumeX className="h-3.5 w-3.5 shrink-0" />
                  ) : (
                    <Volume2 className="h-3.5 w-3.5 shrink-0 text-ink-secondary" />
                  )}
                  <span>Mix</span>
                  {mixIndicatorActive && !masterMuted && (
                    <span
                      data-testid={`score-mix-active-dot-${block.id}`}
                      aria-hidden="true"
                      className="h-1.5 w-1.5 rounded-full bg-accent-bg"
                    />
                  )}
                </button>
              )}

              {renderViewModeFilter(false)}
            </div>
          ) : !isPreviewRole ? (
            <div className="flex shrink-0 items-center gap-1.5">
              <button
                type="button"
                data-testid={`score-mix-trigger-${block.id}`}
                aria-haspopup="dialog"
                aria-expanded={mixMenuOpen}
                aria-label="Score mix and volume"
                title={mixTriggerTitle}
                onClick={() => {
                  setTrackMenuOpen(false);
                  setPracticeMenuOpen(false);
                  setMixMenuOpen((v) => !v);
                }}
                className={`relative inline-flex h-11 w-11 shrink-0 select-none items-center justify-center rounded-lg transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent ${
                  masterMuted
                    ? 'bg-danger-soft text-danger ring-1 ring-danger-border'
                    : mixMenuOpen
                      ? 'bg-surface-2 text-ink-primary ring-1 ring-border-strong'
                      : 'border border-border-subtle bg-canvas text-ink-primary hover:bg-surface-2'
                }`}
              >
                {masterMuted ? (
                  <VolumeX className="h-4 w-4 shrink-0" />
                ) : (
                  <Volume2 className="h-4 w-4 shrink-0" />
                )}
                {mixIndicatorActive && !masterMuted && (
                  <span
                    data-testid={`score-mix-active-dot-${block.id}`}
                    aria-hidden="true"
                    className="absolute right-2 top-2 h-1.5 w-1.5 rounded-full bg-accent-bg"
                  />
                )}
              </button>

              <button
                type="button"
                data-testid={`score-practice-trigger-${block.id}`}
                aria-haspopup="dialog"
                aria-expanded={practiceMenuOpen}
                aria-label="Score practice controls"
                onClick={() => {
                  setTrackMenuOpen(false);
                  setMixMenuOpen(false);
                  setPracticeMenuOpen((v) => !v);
                }}
                className={`inline-flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center gap-1 rounded-lg px-2.5 text-xs font-medium tabular-nums transition-colors ${
                  practiceMenuOpen || hasActivePracticeTweaks
                    ? 'bg-accent-soft text-accent ring-1 ring-accent-border'
                    : 'border border-border-subtle bg-canvas text-ink-primary hover:bg-surface-2'
                }`}
              >
                <SlidersHorizontal className="h-3.5 w-3.5 shrink-0" />
                <span>{Math.round(speed * 100)}%</span>
                <ChevronDown className="h-3 w-3 shrink-0 opacity-75" />
              </button>
            </div>
          ) : null}

          {renderTrackPopover()}

          {!isPreviewRole && (
            <ScoreMixPanel
              open={mixMenuOpen}
              isDesktop={isDesktop}
              tracks={tracks}
              masterVolume={masterVolume}
              trackMix={trackMix}
              modalId={`score-mix-sheet-${reactId}`}
              onClose={() => setMixMenuOpen(false)}
              onMasterVolumeChange={handleMasterVolumeChange}
              onToggleMasterMute={handleToggleMasterMute}
              onTrackVolumeChange={handleTrackVolumeChange}
              onToggleTrackMute={handleToggleTrackMute}
              onToggleTrackSolo={handleToggleTrackSolo}
              onResetTrackMix={handleResetTrackMix}
            />
          )}

          {/* Mobile Layer-1 Practice Controls Popover (< md) */}
          {!isDesktop && !isPreviewRole && practiceMenuOpen && (
            <div
              role="dialog"
              aria-label="Score practice controls"
              data-testid="score-practice-popover"
              className="absolute inset-x-0 top-full z-50 mt-1.5 space-y-3 rounded-xl border border-border-subtle bg-surface-1 p-3 shadow-2xl"
            >
              <div className="flex items-center justify-between gap-2 border-b border-border-subtle pb-2">
                <span className="text-xs font-semibold text-ink-primary">Practice &amp; View</span>
                <button
                  type="button"
                  onClick={() => setPracticeMenuOpen(false)}
                  aria-label="Close practice controls"
                  className="inline-flex h-11 w-11 items-center justify-center rounded-md text-ink-secondary hover:bg-surface-2 hover:text-ink-primary"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              {/* Notation View Filter */}
              <div className="space-y-1.5">
                <p className="text-[11px] font-semibold uppercase tracking-wider text-ink-muted">
                  Notation
                </p>
                {renderViewModeFilter(true)}
              </div>

              {/* Speed Grid (Zero Horizontal Clipping at 375px) */}
              <div className="space-y-1.5">
                <p className="text-[11px] font-semibold uppercase tracking-wider text-ink-muted">
                  Speed ({Math.round(speed * 100)}%)
                </p>
                <div className="grid grid-cols-4 gap-1.5">
                  {SPEED_OPTIONS.map((rate) => {
                    const active = speed === rate;
                    return (
                      <button
                        key={rate}
                        type="button"
                        data-testid={`score-speed-${Math.round(rate * 100)}`}
                        aria-pressed={active}
                        onClick={() => handleSpeedChange(rate)}
                        className={`min-h-[44px] select-none rounded-lg px-2 text-xs font-medium tabular-nums transition-colors ${
                          active
                            ? 'bg-surface-2 text-ink-primary ring-1 ring-border-strong'
                            : 'bg-canvas text-ink-secondary ring-1 ring-border-subtle hover:bg-surface-2 hover:text-ink-primary'
                        }`}
                      >
                        {Math.round(rate * 100)}%
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Count-In & Bar A-B Loop */}
              <div className="space-y-1.5">
                <p className="text-[11px] font-semibold uppercase tracking-wider text-ink-muted">
                  Count-In &amp; Bar Loop
                </p>
                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    data-testid={`score-countin-btn-${block.id}`}
                    aria-pressed={countIn}
                    onClick={handleToggleCountIn}
                    title="1-bar count-in before playback"
                    className={`inline-flex min-h-[44px] shrink-0 items-center gap-1 rounded-lg px-3 text-xs font-medium ring-1 transition-colors ${
                      countIn
                        ? 'bg-surface-2 text-ink-primary ring-border-strong'
                        : 'bg-canvas text-ink-secondary ring-border-subtle hover:bg-surface-2 hover:text-ink-primary'
                    }`}
                  >
                    <Timer className="h-3.5 w-3.5" />
                    <span>Count-In</span>
                  </button>
                  <button
                    type="button"
                    data-testid={`score-loop-a-btn-${block.id}`}
                    disabled={totalBars === 0}
                    onClick={handleSetLoopA}
                    className="min-h-[44px] rounded-lg bg-canvas px-3 text-xs font-medium text-ink-primary ring-1 ring-border-subtle hover:bg-surface-2 disabled:opacity-40"
                  >
                    Set A{loopStartBar !== null ? ` (B${loopStartBar})` : ''}
                  </button>
                  <button
                    type="button"
                    data-testid={`score-loop-b-btn-${block.id}`}
                    disabled={totalBars === 0}
                    onClick={() => handleSetLoopB()}
                    className="min-h-[44px] rounded-lg bg-canvas px-3 text-xs font-medium text-ink-primary ring-1 ring-border-subtle hover:bg-surface-2 disabled:opacity-40"
                  >
                    Set B{loopEndBar !== null ? ` (B${loopEndBar})` : ''}
                  </button>
                  <button
                    type="button"
                    data-testid={`score-loop-toggle-btn-${block.id}`}
                    disabled={loopStartBar === null || loopEndBar === null}
                    aria-pressed={loopEnabled}
                    onClick={handleToggleLoop}
                    className={`inline-flex min-h-[44px] items-center gap-1 rounded-lg px-3 text-xs font-semibold transition-colors disabled:opacity-40 ${
                      loopEnabled
                        ? 'bg-surface-2 text-ink-primary ring-1 ring-border-strong'
                        : 'bg-canvas text-ink-primary ring-1 ring-border-subtle hover:bg-surface-2'
                    }`}
                  >
                    <Repeat className="h-3.5 w-3.5" />
                    <span>{loopEnabled ? 'Loop ON' : 'Loop'}</span>
                  </button>
                  {(loopStartBar !== null || loopEndBar !== null) && (
                    <button
                      type="button"
                      data-testid={`score-loop-clear-btn-${block.id}`}
                      onClick={handleClearLoop}
                      aria-label="Clear bar loop"
                      className="inline-flex h-11 w-11 items-center justify-center rounded-lg text-ink-secondary hover:bg-surface-2 hover:text-ink-primary"
                    >
                      <RotateCcw className="h-4 w-4" />
                    </button>
                  )}
                </div>
              </div>

              {/* Mobile Inline Zoom */}
              {mode === 'inline' && (
                <div className="flex items-center justify-between gap-2 border-t border-border-subtle pt-2.5">
                  <span className="text-[11px] font-semibold uppercase tracking-wider text-ink-muted">
                    Score Zoom
                  </span>
                  {zoomControlsGroup}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Desktop Row 2: Speed (50%–125%), Count-In, and Bar A-B Loop */}
        {isDesktop && !isPreviewRole && (
          <div className="flex flex-wrap items-center gap-1.5">
            <div className="flex items-center gap-1 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
              {SPEED_OPTIONS.map((rate) => {
                const active = speed === rate;
                return (
                  <button
                    key={rate}
                    type="button"
                    data-testid={`score-speed-${Math.round(rate * 100)}`}
                    aria-pressed={active}
                    onClick={() => handleSpeedChange(rate)}
                    className={`min-h-[44px] min-w-[44px] shrink-0 select-none rounded-md px-2 text-[11px] font-medium tabular-nums transition-colors fine-md:min-h-[28px] fine-md:min-w-0 ${
                      active
                        ? 'bg-surface-2 text-ink-primary ring-1 ring-border-strong'
                        : 'bg-canvas text-ink-secondary ring-1 ring-border-subtle hover:bg-surface-2 hover:text-ink-primary'
                    }`}
                  >
                    {Math.round(rate * 100)}%
                  </button>
                );
              })}
            </div>

            <button
              type="button"
              data-testid={`score-countin-btn-${block.id}`}
              aria-pressed={countIn}
              onClick={handleToggleCountIn}
              title="1-bar count-in before playback"
              className={`inline-flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center gap-1 rounded-md px-2.5 text-[11px] font-medium ring-1 transition-colors fine-md:min-h-[28px] fine-md:min-w-0 ${
                countIn
                  ? 'bg-surface-2 text-ink-primary ring-border-strong'
                  : 'bg-canvas text-ink-secondary ring-border-subtle hover:bg-surface-2 hover:text-ink-primary'
              }`}
            >
              <Timer className="h-3.5 w-3.5" />
              <span>Count-In</span>
            </button>

            <div className="flex flex-wrap items-center gap-1">
              <button
                type="button"
                data-testid={`score-loop-a-btn-${block.id}`}
                disabled={totalBars === 0}
                onClick={handleSetLoopA}
                className="min-h-[44px] min-w-[44px] rounded-md bg-canvas px-2.5 text-[11px] font-medium text-ink-primary ring-1 ring-border-subtle hover:bg-surface-2 disabled:opacity-40 fine-md:min-h-[28px] fine-md:min-w-0"
              >
                Set A{loopStartBar !== null ? ` (B${loopStartBar})` : ''}
              </button>
              <button
                type="button"
                data-testid={`score-loop-b-btn-${block.id}`}
                disabled={totalBars === 0}
                onClick={() => handleSetLoopB()}
                className="min-h-[44px] min-w-[44px] rounded-md bg-canvas px-2.5 text-[11px] font-medium text-ink-primary ring-1 ring-border-subtle hover:bg-surface-2 disabled:opacity-40 fine-md:min-h-[28px] fine-md:min-w-0"
              >
                Set B{loopEndBar !== null ? ` (B${loopEndBar})` : ''}
              </button>
              <button
                type="button"
                data-testid={`score-loop-toggle-btn-${block.id}`}
                disabled={loopStartBar === null || loopEndBar === null}
                aria-pressed={loopEnabled}
                onClick={handleToggleLoop}
                className={`inline-flex min-h-[44px] min-w-[44px] items-center justify-center gap-1 rounded-md px-2.5 text-[11px] font-semibold transition-colors disabled:opacity-40 fine-md:min-h-[28px] fine-md:min-w-0 ${
                  loopEnabled
                    ? 'bg-surface-2 text-ink-primary ring-1 ring-border-strong'
                    : 'bg-canvas text-ink-primary ring-1 ring-border-subtle hover:bg-surface-2'
                }`}
              >
                <Repeat className="h-3 w-3" />
                <span>{loopEnabled ? 'Loop ON' : 'Loop'}</span>
              </button>
              {(loopStartBar !== null || loopEndBar !== null) && (
                <button
                  type="button"
                  data-testid={`score-loop-clear-btn-${block.id}`}
                  onClick={handleClearLoop}
                  aria-label="Clear bar loop"
                  className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-md text-ink-secondary hover:bg-surface-2 hover:text-ink-primary fine-md:min-h-[28px] fine-md:min-w-[28px]"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          </div>
        )}

        {/* Offline SoundFont fallback notice (visual score remains readable) */}
        {soundfontOfflineNotice && (
          <div
            role="alert"
            data-testid="score-soundfont-offline-card"
            className="flex items-start gap-2 rounded-lg border border-accent-border bg-accent-soft px-3 py-2 text-xs text-ink-primary"
          >
            <WifiOff className="mt-0.5 h-4 w-4 shrink-0 text-accent" />
            <div>
              <p className="font-semibold">Audio playback needs a quick online load once</p>
              <p className="mt-0.5 text-[11px] text-ink-secondary">
                {soundfontOfflineNotice} Your visual score remains fully readable offline.
              </p>
            </div>
          </div>
        )}

        {audioError && (
          <div
            role="alert"
            className="rounded-lg border border-danger-border bg-danger-soft px-3 py-2 text-xs text-danger"
          >
            {audioError}
          </div>
        )}
      </div>

      {/* Engraved Score Surface */}
      <div
        ref={scrollContainerRef}
        data-stage-scroll-surface={stageExpanded ? undefined : 'true'}
        onScroll={(e) => {
          onReaderStateChangeRef.current?.({ scrollTop: e.currentTarget.scrollTop });
        }}
        className={`alphatab-surface relative isolate z-0 min-w-0 print:block print:h-auto print:max-h-none print:overflow-visible print:bg-white print:p-0 ${
          mode === 'inline'
            ? stageExpanded
              ? 'w-full overflow-x-auto overflow-y-visible rounded-b-lg bg-canvas p-2'
              : customHeightActive
                ? 'min-h-0 w-full flex-1 overflow-auto rounded-b-lg bg-canvas p-2'
                : 'max-h-[70dvh] min-h-[240px] w-full overflow-auto rounded-b-lg bg-canvas p-2'
            : 'min-h-0 flex-1 overflow-auto bg-canvas p-2'
        }`}
      >
        {loadingBlob ? (
          <div className="flex h-48 items-center justify-center text-xs text-ink-secondary">
            Loading score from local storage…
          </div>
        ) : engineOfflineError ? (
          <div
            data-testid="score-engine-offline-card"
            className="flex flex-col items-center justify-center gap-2 py-12 text-center"
          >
            <WifiOff className="h-6 w-6 text-accent" />
            <p className="text-sm font-medium text-ink-primary">
              Needs a quick online load once to cache the score viewer offline
            </p>
            <p className="max-w-xs text-xs text-ink-secondary">
              Open a score once while online so Whipleash can save the score viewer and music
              symbols for offline use.
            </p>
          </div>
        ) : ptbError && url ? (
          <div
            role="alert"
            data-testid="score-ptb-error-card"
            className="flex flex-col gap-3 rounded-lg border border-border-subtle bg-surface-1 p-4 sm:flex-row sm:items-center sm:justify-between"
          >
            <div className="flex min-w-0 items-start gap-3">
              <FileWarning className="mt-0.5 h-5 w-5 shrink-0 text-accent" />
              <div className="min-w-0">
                <p className="text-sm font-medium text-ink-primary">
                  Could not open PowerTab file
                </p>
                <p className="mt-0.5 text-xs text-ink-secondary">
                  {ptbError}
                </p>
                <p className="mt-1 truncate text-[11px] text-ink-muted">
                  {mediaMeta?.name ?? block.fileName}
                </p>
              </div>
            </div>

            <a
              href={url}
              download={mediaMeta?.name ?? block.fileName}
              data-testid="score-ptb-download-btn"
              className="inline-flex min-h-[44px] shrink-0 items-center justify-center gap-1.5 rounded-md bg-surface-2 px-3 py-2 text-xs font-medium text-ink-primary ring-1 ring-border-subtle transition-colors hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent fine-md:min-h-[36px]"
            >
              <Download className="h-3.5 w-3.5 text-accent" />
              <span>Download Raw File</span>
            </a>
          </div>
        ) : blobError || renderError || !url ? (
          <div className="flex flex-col items-center justify-center gap-2 py-12 text-center">
            <FileWarning className="h-6 w-6 text-danger" />
            <p className="text-xs text-ink-secondary">
              {blobError ?? renderError ?? 'Score file was not found in local storage.'}
            </p>
          </div>
        ) : (
          <>
            {engineLoading && (
              <div className="flex items-center justify-center gap-2 py-6 text-xs text-ink-secondary">
                <Loader2 className="h-4 w-4 animate-spin text-accent" />
                <span>Engraving score…</span>
              </div>
            )}
            <div
              ref={mountNodeRef}
              data-testid="score-alphatab-mount"
              className="min-w-0 w-full"
            />
          </>
        )}
      </div>
    </div>
  );
}

export default ScoreViewerCore;
