import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, X } from 'lucide-react';
import { useIsDesktop, useMediaQuery } from '../../hooks/useMediaQuery';
import { useShortcuts } from '../../hooks/useShortcuts';
import {
  buildAuditionTimeline,
  computeSyncCorrection,
  getAuditionMixLevels,
  resolveAuditionAudioWindow,
  type AuditionAudioSource,
  type AuditionMode,
  type AuditionSpeed,
} from '../../transcribe/auditionSync';
import {
  applyCommittedCleanupToDraft,
  type CommittedCleanupState,
} from '../../transcribe/cleanupEngine';
import { formatChordsForClipboard } from '../../transcribe/chordExport';
import { T3_DEMOTED_TO_STANDARD_NOTE } from '../../transcribe/messages';
import type { DraftTabDocument, MusicalTranscribeSettings } from '../../transcribe/draftDocument';
import {
  DESKTOP_ALPHATAB_MAX_TITLE_CHARS,
  MOBILE_ALPHATAB_MAX_TITLE_CHARS,
  emitAlphaTex,
} from '../../transcribe/emitAlphaTex';
import { emitAsciiTab } from '../../transcribe/emitAsciiTab';
import { buildDraftTabFromRaw } from '../../transcribe/pipeline';
import {
  readAudioToTabPrefs,
  writeAudioToTabPrefs,
  type GuitarToneMode,
  type RecordingMode,
} from '../../transcribe/prefs';
import type { RecentDraftTrackSnapshot } from '../../transcribe/recentDraftsCache';
import type { TranscribedTrackData } from '../../transcribe/runTranscription';
import type {
  SaveDraftToWhipleashResult,
  SaveTrackPayload,
} from '../../transcribe/saveToWhipleash';
import {
  formatShortDuration,
  type SelectionWindow,
} from '../../transcribe/trimmerLogic';
import type {
  BassFamilyVariant,
  FullMixStemId,
  GuitarFamilyVariant,
  TranscribeInstrument,
} from '../../transcribe/tunings';
import type { Stage3AudioSource } from '../../transcribe/types';
import {
  aggregateStage3CleanupStatus,
  commitActiveStage3TrackCleanup,
  createInitialStage3TrackState,
  extractPrefsFromSettings,
  formatAdjustTabSummary,
  formatCollapsedTrimSummary,
  markStage3TracksSaved,
  switchActiveStage3Track,
  updateActiveStage3TrackSettings,
  type Stage3MultiTrackState,
} from '../../transcribe/workbenchLogic';
import {
  audioCoordinator,
  ensurePlaybackAudioSession,
} from '../../utils/audioCoordinator';
import { Modal } from '../ui/Modal';
import { AddToWhipleashModal } from './AddToWhipleashModal';
import { AuditionTransportBar } from './AuditionTransportBar';
import { CleanUpNotesSheet } from './CleanUpNotesSheet';
import {
  LiveTabPreviewCard,
  type LiveTabPreviewHandle,
} from './LiveTabPreviewCard';
import { Stage3ControlsPanel } from './Stage3ControlsPanel';
import { Stage3ExportBar } from './Stage3ExportBar';

const AUDITION_PLAYER_ID = 'audio-to-tab-audition';
const RAF_UI_INTERVAL_MS = 50;
const BOTH_SYNC_MIN_INTERVAL_MS = 400;

interface AudioElementWithPitch extends HTMLAudioElement {
  mozPreservesPitch?: boolean;
  webkitPreservesPitch?: boolean;
}

function enablePitchPreservation(audio: HTMLAudioElement): void {
  const ext = audio as AudioElementWithPitch;
  try {
    if ('preservesPitch' in ext) ext.preservesPitch = true;
    if ('mozPreservesPitch' in ext) ext.mozPreservesPitch = true;
    if ('webkitPreservesPitch' in ext) ext.webkitPreservesPitch = true;
  } catch {
    // Ignore unsupported pitch-preservation flags
  }
}

export interface Stage3DraftSnapshotUpdate {
  activeTrack: TranscribeInstrument;
  tracks: RecentDraftTrackSnapshot[];
}

interface AudioToTabWorkbenchProps {
  source: Stage3AudioSource;
  sessionKey?: string;
  initialTrackState?: Stage3MultiTrackState;
  tracks: TranscribedTrackData[];
  guitarTone: GuitarToneMode;
  recordingMode: RecordingMode;
  fullMixStems?: FullMixStemId[];
  fullMixGuitarVariant?: GuitarFamilyVariant;
  fullMixBassVariant?: BassFamilyVariant;
  fullMixInstruments: TranscribeInstrument[];
  transcribedSelection: SelectionWindow;
  trimmerExpanded: boolean;
  fromSongId?: string | null;
  onExpandTrimmer: () => void;
  onRequestChangeAudio: () => void;
  onRequestLoadAudio?: () => void;
  onCleanupStatusChange?: (status: { editCount: number; hasUnsavedEdits: boolean }) => void;
  onDraftSnapshotChange?: (update: Stage3DraftSnapshotUpdate) => void;
}

interface DerivedTrackOutputs {
  track: TranscribedTrackData;
  settings: MusicalTranscribeSettings;
  committedCleanup: CommittedCleanupState | null;
  baselineDraft: DraftTabDocument;
  effectiveDraft: DraftTabDocument;
  effectiveScoreNotation: string;
  effectiveAsciiTab: string;
}

interface PendingSettingsConfirm {
  next: MusicalTranscribeSettings;
  options?: { persistPrefs?: boolean; nonDestructive?: boolean };
}

interface SavedDraftToastState {
  songId: string;
  songTitle: string;
}

/**
 * Stage 3 Adaptive Audio to Tab Workbench:
 * - Desktop (>= 1024px): Sticky 300px Left Rail (Source + Edit trim + instant controls) + Right Main Canvas (Transport + Live Preview)
 * - Tablet/Mobile (< 1024px): Single-column vertical stack (Source + Edit trim -> Transport -> collapsible `Adjust tab` tray -> Live Preview)
 * - Supports single-track passive header and multi-track (`Guitar (6)` / `Bass (4)`) Preview Header Track switcher with fully independent per-track state
 */
export function AudioToTabWorkbench({
  source,
  sessionKey,
  initialTrackState,
  tracks,
  guitarTone,
  recordingMode,
  fullMixStems,
  fullMixGuitarVariant,
  fullMixBassVariant,
  fullMixInstruments,
  transcribedSelection,
  trimmerExpanded,
  fromSongId = null,
  onExpandTrimmer,
  onRequestChangeAudio,
  onRequestLoadAudio,
  onCleanupStatusChange,
  onDraftSnapshotChange,
}: AudioToTabWorkbenchProps) {
  const isDesktopViewport = useIsDesktop();
  const isWideDesktop = useMediaQuery('(min-width: 1024px)');

  const [trackState, setTrackState] = useState<Stage3MultiTrackState>(
    () => initialTrackState ?? createInitialStage3TrackState(tracks),
  );
  const [cleanUpOpen, setCleanUpOpen] = useState(false);
  const [saveModalOpen, setSaveModalOpen] = useState(false);
  const [pendingSettingsConfirm, setPendingSettingsConfirm] =
    useState<PendingSettingsConfirm | null>(null);
  const [savedToast, setSavedToast] = useState<SavedDraftToastState | null>(null);
  const [auditionMode, setAuditionMode] = useState<AuditionMode>('tab');
  const [auditionAudioSource, setAuditionAudioSource] = useState<AuditionAudioSource>(() =>
    tracks.some((t) => Boolean(t.isolatedStem)) ? 'isolated-stem' : 'original-mix',
  );
  const [auditionSpeed, setAuditionSpeed] = useState<AuditionSpeed>(1);
  const [isPlaying, setIsPlaying] = useState(false);
  const [isLoadingAudio, setIsLoadingAudio] = useState(false);
  const [currentBar, setCurrentBar] = useState(1);
  const [currentTimeSec, setCurrentTimeSec] = useState(0);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);
  const [mobileAdjustOpen, setMobileAdjustOpen] = useState(false);
  const [objectUrl, setObjectUrl] = useState<string | null>(null);
  const [isolatedStemUrls, setIsolatedStemUrls] = useState<
    Partial<Record<TranscribeInstrument, string>>
  >({});
  const toastTimerRef = useRef<number | null>(null);
  const lastSessionKeyRef = useRef<string | undefined>(sessionKey);
  const snapshotDirtyRef = useRef(false);
  const snapshotTimerRef = useRef<number | null>(null);
  const onDraftSnapshotChangeRef = useRef(onDraftSnapshotChange);
  onDraftSnapshotChangeRef.current = onDraftSnapshotChange;

  // Sync per-track state & reset cleanup edits whenever a fresh transcription or different Recent draft loads
  useEffect(() => {
    if (sessionKey !== undefined && sessionKey === lastSessionKeyRef.current) {
      return;
    }
    lastSessionKeyRef.current = sessionKey;
    snapshotDirtyRef.current = false;
    setTrackState(initialTrackState ?? createInitialStage3TrackState(tracks));
    setCleanUpOpen(false);
    setPendingSettingsConfirm(null);
    setCurrentBar(1);
    setCurrentTimeSec(0);
    setStatusNotice(null);
    setAuditionMode('tab');
    setAuditionAudioSource(
      tracks.some((t) => Boolean(t.isolatedStem)) ? 'isolated-stem' : 'original-mix',
    );
  }, [tracks, sessionKey, initialTrackState]);

  const aggregateCleanup = useMemo(() => aggregateStage3CleanupStatus(trackState), [trackState]);

  useEffect(() => {
    onCleanupStatusChange?.(aggregateCleanup);
  }, [aggregateCleanup, onCleanupStatusChange]);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
      if (snapshotTimerRef.current !== null) {
        window.clearTimeout(snapshotTimerRef.current);
      }
    };
  }, []);

  // Scoped Object URL for Original slice audition (null when reopened from an audio-less Recent draft)
  useEffect(() => {
    if (!source.file) {
      setObjectUrl(null);
      return;
    }
    const url = URL.createObjectURL(source.file);
    setObjectUrl(url);
    return () => {
      URL.revokeObjectURL(url);
    };
  }, [source.file]);

  // Scoped Object URLs for every transcribed track's Isolated Stem WAV (revoked on change/unmount)
  useEffect(() => {
    const created: Partial<Record<TranscribeInstrument, string>> = {};
    const urlsToRevoke: string[] = [];
    for (const t of tracks) {
      if (t.isolatedStem) {
        const url = URL.createObjectURL(t.isolatedStem.wavBlob);
        created[t.instrument] = url;
        urlsToRevoke.push(url);
      }
    }
    setIsolatedStemUrls(created);
    return () => {
      for (const u of urlsToRevoke) {
        URL.revokeObjectURL(u);
      }
      setIsolatedStemUrls({});
    };
  }, [tracks]);

  // Synchronous pure-TS per-track re-solve (< 5 ms/track, strictly zero worker re-runs)
  const derivedTracks = useMemo(() => {
    const map: Partial<Record<TranscribeInstrument, DerivedTrackOutputs>> = {};
    for (const t of tracks) {
      const rt = trackState.byInstrument[t.instrument];
      const trSettings = rt?.settings ?? t.initialSettings;
      const trCleanup = rt?.committedCleanup ?? null;
      const out = buildDraftTabFromRaw(t.raw, trSettings);
      const effDraft = applyCommittedCleanupToDraft(out.draft, trCleanup);
      const effNotation = trCleanup ? emitAlphaTex(effDraft) : out.scoreNotation;
      const effAscii = trCleanup ? emitAsciiTab(effDraft) : out.asciiTab;
      map[t.instrument] = {
        track: t,
        settings: trSettings,
        committedCleanup: trCleanup,
        baselineDraft: out.draft,
        effectiveDraft: effDraft,
        effectiveScoreNotation: effNotation,
        effectiveAsciiTab: effAscii,
      };
    }
    return map;
  }, [tracks, trackState.byInstrument]);

  const activeTrack = trackState.activeTrack;
  const activeDerived =
    derivedTracks[activeTrack] ?? derivedTracks[tracks[0].instrument]!;
  const raw = activeDerived.track.raw;
  const settings = activeDerived.settings;
  const committedCleanup = activeDerived.committedCleanup;
  const committedEditCount = committedCleanup?.editCount ?? 0;
  const effectiveDraft = activeDerived.effectiveDraft;
  const effectiveScoreNotation = activeDerived.effectiveScoreNotation;
  const effectiveAsciiTab = activeDerived.effectiveAsciiTab;
  const activeChordsText = useMemo(
    () => formatChordsForClipboard(effectiveDraft),
    [effectiveDraft],
  );
  const isolatedStem = activeDerived.track.isolatedStem ?? null;
  const isolatedStemUrl = isolatedStemUrls[activeTrack] ?? null;
  const isMultiTrack = trackState.trackOrder.length > 1;
  const hasSourceAudio = Boolean(objectUrl || isolatedStemUrl);

  // Keep audition mode on 'tab' when viewing an audio-less reopened Recent draft
  useEffect(() => {
    if (!hasSourceAudio && auditionMode !== 'tab') {
      setAuditionMode('tab');
    }
  }, [hasSourceAudio, auditionMode]);

  // Debounce-persist Stage 3 settings & Clean up notes updates back into Recent drafts cache
  useEffect(() => {
    if (!snapshotDirtyRef.current) return;
    const cb = onDraftSnapshotChangeRef.current;
    if (!cb) return;

    if (snapshotTimerRef.current !== null) {
      window.clearTimeout(snapshotTimerRef.current);
    }
    snapshotTimerRef.current = window.setTimeout(() => {
      snapshotTimerRef.current = null;
      const trackSnapshots: RecentDraftTrackSnapshot[] = [];
      for (const inst of trackState.trackOrder) {
        const d = derivedTracks[inst];
        if (!d) continue;
        trackSnapshots.push({
          instrument: inst,
          raw: d.track.raw,
          settings: d.settings,
          committedCleanup: d.committedCleanup,
          scoreNotation: d.effectiveScoreNotation,
          asciiTab: d.effectiveAsciiTab,
          totalNoteCount: d.effectiveDraft.totalNoteCount,
          barCount: d.effectiveDraft.bars.length,
        });
      }
      if (trackSnapshots.length > 0) {
        cb({
          activeTrack: trackState.activeTrack,
          tracks: trackSnapshots,
        });
      }
    }, 350);

    return () => {
      if (snapshotTimerRef.current !== null) {
        window.clearTimeout(snapshotTimerRef.current);
        snapshotTimerRef.current = null;
      }
    };
  }, [derivedTracks, trackState.activeTrack, trackState.trackOrder]);

  const hasDetectedFingerings = useMemo(
    () => raw.notes.some((n) => n.detectedString !== undefined && n.detectedFret !== undefined),
    [raw.notes],
  );

  const previewScoreNotation = useMemo(
    () =>
      emitAlphaTex(effectiveDraft, {
        maxTitleLength: isDesktopViewport
          ? DESKTOP_ALPHATAB_MAX_TITLE_CHARS
          : MOBILE_ALPHATAB_MAX_TITLE_CHARS,
      }),
    [effectiveDraft, isDesktopViewport],
  );

  const multiTrackSavePayloads = useMemo<SaveTrackPayload[]>(() => {
    if (!isMultiTrack) return [];
    const list: SaveTrackPayload[] = [];
    for (const inst of trackState.trackOrder) {
      const d = derivedTracks[inst];
      if (!d) continue;
      list.push({
        instrument: inst,
        draft: d.effectiveDraft,
        scoreNotation: d.effectiveScoreNotation,
        asciiTab: d.effectiveAsciiTab,
      });
    }
    return list;
  }, [isMultiTrack, trackState.trackOrder, derivedTracks]);

  const hasAnyTrackWithNotes = useMemo(
    () =>
      trackState.trackOrder.some(
        (inst) => (derivedTracks[inst]?.effectiveDraft.totalNoteCount ?? 0) > 0,
      ),
    [trackState.trackOrder, derivedTracks],
  );

  const hasIsolatedStem = Boolean(isolatedStem && isolatedStemUrl);
  const effectiveAudioSource: AuditionAudioSource = hasIsolatedStem
    ? auditionAudioSource
    : 'original-mix';
  const activeAudioWindow = useMemo(
    () => resolveAuditionAudioWindow(transcribedSelection, effectiveAudioSource, hasIsolatedStem),
    [transcribedSelection, effectiveAudioSource, hasIsolatedStem],
  );
  const activeAudioUrl = effectiveAudioSource === 'isolated-stem' ? isolatedStemUrl : objectUrl;

  const timeline = useMemo(
    () =>
      buildAuditionTimeline({
        raw,
        settings,
        draft: effectiveDraft,
        selection: activeAudioWindow,
      }),
    [raw, settings, effectiveDraft, activeAudioWindow],
  );

  const previewRef = useRef<LiveTabPreviewHandle | null>(null);
  const originalAudioRef = useRef<HTMLAudioElement | null>(null);
  const isolatedStemAudioRef = useRef<HTMLAudioElement | null>(null);
  const rafRef = useRef<number | null>(null);
  const playGenRef = useRef(0);
  const lastSyncSnapTsRef = useRef(0);

  const auditionModeRef = useRef(auditionMode);
  auditionModeRef.current = auditionMode;
  const auditionAudioSourceRef = useRef(effectiveAudioSource);
  auditionAudioSourceRef.current = effectiveAudioSource;
  const auditionSpeedRef = useRef(auditionSpeed);
  auditionSpeedRef.current = auditionSpeed;
  const isPlayingRef = useRef(isPlaying);
  isPlayingRef.current = isPlaying;
  const currentTabSecRef = useRef(currentTimeSec);
  currentTabSecRef.current = currentTimeSec;
  const timelineRef = useRef(timeline);
  timelineRef.current = timeline;
  const activeAudioWindowRef = useRef(activeAudioWindow);
  activeAudioWindowRef.current = activeAudioWindow;
  const draftNoteCountRef = useRef(effectiveDraft.totalNoteCount);
  draftNoteCountRef.current = effectiveDraft.totalNoteCount;
  const trimmerExpandedRef = useRef(trimmerExpanded);
  trimmerExpandedRef.current = trimmerExpanded;

  const getActiveAudioElement = useCallback(
    (sourceChoice: AuditionAudioSource = auditionAudioSourceRef.current): HTMLAudioElement | null => {
      if (sourceChoice === 'isolated-stem' && isolatedStemAudioRef.current) {
        return isolatedStemAudioRef.current;
      }
      return originalAudioRef.current;
    },
    [],
  );

  const stopOriginalRaf = useCallback(() => {
    if (rafRef.current !== null && typeof window !== 'undefined') {
      window.cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
  }, []);

  const pauseOriginalElement = useCallback(() => {
    stopOriginalRaf();
    for (const audio of [originalAudioRef.current, isolatedStemAudioRef.current]) {
      if (audio && !audio.paused) {
        try {
          audio.pause();
        } catch {
          // Ignore teardown pause errors
        }
      }
    }
  }, [stopOriginalRaf]);

  const stopAudition = useCallback(
    (resetPosition = false) => {
      playGenRef.current += 1;
      pauseOriginalElement();
      previewRef.current?.stop();
      setIsPlaying(false);
      isPlayingRef.current = false;
      audioCoordinator.notifyPause(AUDITION_PLAYER_ID);

      if (resetPosition) {
        currentTabSecRef.current = 0;
        setCurrentBar(1);
        setCurrentTimeSec(0);
      }
    },
    [pauseOriginalElement],
  );

  const startOriginalRaf = useCallback(() => {
    stopOriginalRaf();
    if (typeof window === 'undefined') return;

    let lastEmit = 0;

    const tick = (ts: number) => {
      const audio = getActiveAudioElement();
      if (!audio || audio.paused || auditionModeRef.current !== 'original') {
        rafRef.current = null;
        return;
      }

      const tl = timelineRef.current;
      const now = Number.isFinite(audio.currentTime) ? audio.currentTime : tl.selectionStartSec;

      if (now >= tl.selectionEndSec - 0.02) {
        stopAudition(false);
        const endInfo = tl.fileSecToBarAndTime(tl.selectionEndSec);
        currentTabSecRef.current = endInfo.tabSec;
        setCurrentBar(endInfo.barNumber);
        setCurrentTimeSec(endInfo.sliceSec);
        return;
      }

      if (ts - lastEmit >= RAF_UI_INTERVAL_MS) {
        lastEmit = ts;
        const info = tl.fileSecToBarAndTime(now);
        currentTabSecRef.current = info.tabSec;
        setCurrentBar(info.barNumber);
        setCurrentTimeSec(info.sliceSec);
      }

      rafRef.current = window.requestAnimationFrame(tick);
    };

    rafRef.current = window.requestAnimationFrame(tick);
  }, [getActiveAudioElement, stopOriginalRaf, stopAudition]);

  const startAuditionFromTabSec = useCallback(
    async (rawTabSec: number, mode: AuditionMode) => {
      const tl = timelineRef.current;
      const speed = auditionSpeedRef.current;
      const targetTabSec = Math.max(0, Math.min(tl.totalTabDurationSec, rawTabSec));

      if (mode === 'tab' && draftNoteCountRef.current === 0) {
        return;
      }

      const gen = ++playGenRef.current;
      setStatusNotice(null);

      // Synchronously claim iOS playback audio session inside the user tap/click gesture
      ensurePlaybackAudioSession();
      audioCoordinator.notifyPlay(AUDITION_PLAYER_ID);

      // Mode: Original only (strictly ZERO soundfont fetch)
      if (mode === 'original') {
        previewRef.current?.stop();
        pauseOriginalElement();
        const audio = getActiveAudioElement();
        const activeSrc =
          auditionAudioSourceRef.current === 'isolated-stem' ? isolatedStemUrl : objectUrl;
        if (!audio || !activeSrc) {
          audioCoordinator.notifyPause(AUDITION_PLAYER_ID);
          return;
        }

        const targetFileSec = tl.tabSecToFileSec(targetTabSec);
        enablePitchPreservation(audio);
        audio.playbackRate = speed;
        audio.volume = getAuditionMixLevels('original').originalVolume;
        try {
          audio.currentTime = targetFileSec;
        } catch {
          // Seek retries once metadata is loaded
        }

        const startInfo = tl.fileSecToBarAndTime(targetFileSec);
        currentTabSecRef.current = startInfo.tabSec;
        setCurrentBar(startInfo.barNumber);
        setCurrentTimeSec(startInfo.sliceSec);

        try {
          await audio.play();
          if (gen !== playGenRef.current) {
            audio.pause();
            return;
          }
          setIsPlaying(true);
          isPlayingRef.current = true;
          startOriginalRaf();
        } catch {
          if (gen !== playGenRef.current) return;
          audioCoordinator.notifyPause(AUDITION_PLAYER_ID);
          setIsPlaying(false);
          isPlayingRef.current = false;
        }
        return;
      }

      // Modes requiring synthesized tab audio (`tab` or `both`)
      const preview = previewRef.current;
      if (!preview) {
        audioCoordinator.notifyPause(AUDITION_PLAYER_ID);
        return;
      }

      // Synchronously prime Web Audio / synthesizer inside gesture before async soundfont fetch
      preview.primeAudioInGesture();

      const ready = await preview.ensureSoundbankReady();
      if (gen !== playGenRef.current) return;
      if (!ready) {
        audioCoordinator.notifyPause(AUDITION_PLAYER_ID);
        setIsPlaying(false);
        isPlayingRef.current = false;
        return;
      }

      const mix = getAuditionMixLevels(mode);
      currentTabSecRef.current = targetTabSec;
      setCurrentBar(tl.tabSecToBarNumber(targetTabSec));
      setCurrentTimeSec(targetTabSec);

      if (mode === 'tab') {
        pauseOriginalElement();
        preview.playFromTabSec(targetTabSec, speed, mix.tabVolume);
        setIsPlaying(true);
        isPlayingRef.current = true;
        return;
      }

      // Mode: Both (synced Tab + Original/Isolated slice)
      pauseOriginalElement();
      const audio = getActiveAudioElement();
      const activeSrc =
        auditionAudioSourceRef.current === 'isolated-stem' ? isolatedStemUrl : objectUrl;
      if (audio && activeSrc) {
        const targetFileSec = tl.tabSecToFileSec(targetTabSec);
        enablePitchPreservation(audio);
        audio.playbackRate = speed;
        audio.volume = mix.originalVolume;
        try {
          audio.currentTime = targetFileSec;
        } catch {
          // Ignore seek before metadata ready
        }
        lastSyncSnapTsRef.current = performance.now();
        void audio.play().catch(() => {
          // Tab still plays if original audio play is blocked
        });
      }

      preview.playFromTabSec(targetTabSec, speed, mix.tabVolume);
      setIsPlaying(true);
      isPlayingRef.current = true;
    },
    [getActiveAudioElement, isolatedStemUrl, objectUrl, pauseOriginalElement, startOriginalRaf],
  );

  const handleTogglePlay = useCallback(() => {
    if (isPlayingRef.current) {
      stopAudition(false);
      return;
    }

    const tl = timelineRef.current;
    const mode = auditionModeRef.current;
    const atEnd =
      mode === 'original'
        ? currentTabSecRef.current >= Math.max(0, tl.selectionDurationSec - 0.15)
        : currentTabSecRef.current >= Math.max(0, tl.totalTabDurationSec - 0.15);
    const startSec = atEnd ? 0 : currentTabSecRef.current;
    void startAuditionFromTabSec(startSec, mode);
  }, [stopAudition, startAuditionFromTabSec]);

  const handleTogglePlayRef = useRef(handleTogglePlay);
  handleTogglePlayRef.current = handleTogglePlay;

  // Register on AudioCoordinator 'media' channel and release on unmount
  useEffect(() => {
    const unregister = audioCoordinator.register(
      AUDITION_PLAYER_ID,
      () => {
        playGenRef.current += 1;
        pauseOriginalElement();
        previewRef.current?.stop();
        setIsPlaying(false);
        isPlayingRef.current = false;
      },
      'media',
      () => handleTogglePlayRef.current(),
    );

    return () => {
      stopAudition(false);
      unregister();
    };
  }, [pauseOriginalElement, stopAudition]);

  // Spacebar toggles Stage 3 audition whenever the inline Trimmer is collapsed
  useShortcuts({
    TOGGLE_PLAYBACK: () => {
      if (trimmerExpandedRef.current) return false;
      handleTogglePlayRef.current();
      return true;
    },
  });

  // Pause audition if Trimmer expands and user begins re-trimming
  useEffect(() => {
    if (trimmerExpanded && isPlayingRef.current) {
      stopAudition(false);
    }
  }, [trimmerExpanded, stopAudition]);

  const handleSelectTrack = useCallback(
    (nextInstrument: TranscribeInstrument) => {
      if (nextInstrument === activeTrack) return;
      // Stop active playback via AudioCoordinator without fetching soundfonts
      stopAudition(true);
      setStatusNotice(null);
      setPendingSettingsConfirm(null);
      snapshotDirtyRef.current = true;
      setTrackState((prev) => switchActiveStage3Track(prev, nextInstrument));
    },
    [activeTrack, stopAudition],
  );

  const applySettingsImmediate = useCallback(
    (
      next: MusicalTranscribeSettings,
      options?: { persistPrefs?: boolean; nonDestructive?: boolean },
    ) => {
      if (!options?.nonDestructive) {
        if (isPlayingRef.current) {
          stopAudition(false);
        }
      }
      snapshotDirtyRef.current = true;
      setTrackState((prev) =>
        updateActiveStage3TrackSettings(prev, next, Boolean(options?.nonDestructive)),
      );
      if (options?.persistPrefs) {
        const existingPrefs = readAudioToTabPrefs();
        writeAudioToTabPrefs({
          ...extractPrefsFromSettings(next, guitarTone, recordingMode, fullMixInstruments, {
            fullMixStems,
            fullMixGuitarVariant,
            fullMixBassVariant,
          }),
          ...(existingPrefs.detailLevel ? { detailLevel: existingPrefs.detailLevel } : {}),
        });
      }
    },
    [
      stopAudition,
      guitarTone,
      recordingMode,
      fullMixInstruments,
      fullMixStems,
      fullMixGuitarVariant,
      fullMixBassVariant,
    ],
  );

  const handleChangeSettings = useCallback(
    (
      next: MusicalTranscribeSettings,
      options?: { persistPrefs?: boolean; nonDestructive?: boolean },
    ) => {
      if (!options?.nonDestructive && committedEditCount > 0) {
        setPendingSettingsConfirm({ next, options });
        return;
      }
      applySettingsImmediate(next, options);
    },
    [committedEditCount, applySettingsImmediate],
  );

  const handleOpenCleanUpSheet = useCallback(() => {
    if (isPlayingRef.current) {
      stopAudition(false);
    }
    setCleanUpOpen(true);
  }, [stopAudition]);

  const handleOpenSaveModal = useCallback(() => {
    if (isPlayingRef.current) {
      stopAudition(false);
    }
    setSaveModalOpen(true);
  }, [stopAudition]);

  const handleExportCompleted = useCallback(() => {
    setTrackState((prev) => markStage3TracksSaved(prev, [activeTrack]));
  }, [activeTrack]);

  const handleSavedToWhipleash = useCallback((result: SaveDraftToWhipleashResult) => {
    setSaveModalOpen(false);
    setTrackState((prev) => markStage3TracksSaved(prev, result.savedInstruments));
    setSavedToast({
      songId: result.songId,
      songTitle: result.songTitle,
    });
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      toastTimerRef.current = null;
      setSavedToast(null);
    }, 6500);
  }, []);

  // Clamp bar readout when re-tuning reduces bar count
  useEffect(() => {
    const maxBar = Math.max(1, effectiveDraft.bars.length);
    if (currentBar > maxBar) {
      setCurrentBar(1);
      setCurrentTimeSec(0);
      currentTabSecRef.current = 0;
    }
  }, [effectiveDraft.bars.length, currentBar]);

  const handleChangeMode = useCallback(
    (nextMode: AuditionMode) => {
      if (!hasSourceAudio && nextMode !== 'tab') return;
      if (nextMode === auditionModeRef.current) return;
      setAuditionMode(nextMode);
      auditionModeRef.current = nextMode;
      setStatusNotice(null);

      if (!isPlayingRef.current) return;

      const resumeSec = currentTabSecRef.current;
      void startAuditionFromTabSec(resumeSec, nextMode);
    },
    [hasSourceAudio, startAuditionFromTabSec],
  );

  const handlePrintActiveTrack = useCallback(() => {
    if (isPlayingRef.current) {
      stopAudition(false);
    }
    if (typeof window !== 'undefined' && typeof window.print === 'function') {
      window.setTimeout(() => window.print(), 60);
    }
  }, [stopAudition]);

  const handleChangeSpeed = useCallback((nextSpeed: AuditionSpeed) => {
    setAuditionSpeed(nextSpeed);
    auditionSpeedRef.current = nextSpeed;

    for (const audio of [originalAudioRef.current, isolatedStemAudioRef.current]) {
      if (audio) {
        enablePitchPreservation(audio);
        audio.playbackRate = nextSpeed;
      }
    }
    previewRef.current?.setPlaybackSpeed(nextSpeed);
  }, []);

  const handleChangeAudioSource = useCallback(
    (nextSource: AuditionAudioSource) => {
      if (!hasIsolatedStem || nextSource === auditionAudioSourceRef.current) return;
      setAuditionAudioSource(nextSource);
      auditionAudioSourceRef.current = nextSource;

      const nextWindow = resolveAuditionAudioWindow(transcribedSelection, nextSource, hasIsolatedStem);
      const nextTimeline = buildAuditionTimeline({
        raw,
        settings,
        draft: effectiveDraft,
        selection: nextWindow,
      });
      activeAudioWindowRef.current = nextWindow;
      timelineRef.current = nextTimeline;

      const mode = auditionModeRef.current;
      if (!isPlayingRef.current || mode === 'tab') return;

      const resumeTabSec = currentTabSecRef.current;
      pauseOriginalElement();

      const nextAudio = getActiveAudioElement(nextSource);
      if (!nextAudio) return;

      const targetSec = nextTimeline.tabSecToFileSec(resumeTabSec);
      const speed = auditionSpeedRef.current;
      const mix = getAuditionMixLevels(mode);
      enablePitchPreservation(nextAudio);
      nextAudio.playbackRate = speed;
      nextAudio.volume = mix.originalVolume;
      try {
        nextAudio.currentTime = targetSec;
      } catch {
        // Ignore seek before metadata ready
      }

      if (mode === 'original') {
        void nextAudio
          .play()
          .then(() => {
            startOriginalRaf();
          })
          .catch(() => {
            stopAudition(false);
          });
      } else {
        lastSyncSnapTsRef.current = performance.now();
        void nextAudio.play().catch(() => {});
      }
    },
    [
      effectiveDraft,
      getActiveAudioElement,
      hasIsolatedStem,
      pauseOriginalElement,
      raw,
      settings,
      startOriginalRaf,
      stopAudition,
      transcribedSelection,
    ],
  );

  const handleBarClick = useCallback(
    (barIndex: number) => {
      const tl = timelineRef.current;
      const targetTabSec = tl.barIndexToTabSec(barIndex);
      setCurrentBar(barIndex + 1);
      setCurrentTimeSec(targetTabSec);
      currentTabSecRef.current = targetTabSec;
      void startAuditionFromTabSec(targetTabSec, auditionModeRef.current);
    },
    [startAuditionFromTabSec],
  );

  const handleTabPositionChanged = useCallback((tabSec: number, barNumber: number) => {
    const mode = auditionModeRef.current;
    if (mode === 'original') return;

    currentTabSecRef.current = tabSec;
    setCurrentBar(barNumber);
    setCurrentTimeSec(tabSec);

    if (mode === 'both' && isPlayingRef.current) {
      const audio = getActiveAudioElement();
      if (!audio) return;
      const tl = timelineRef.current;
      const expectedFileSec = tl.selectionStartSec + tl.tabSecToSliceSec(tabSec);

      if (expectedFileSec >= tl.selectionEndSec - 0.02) {
        if (!audio.paused) {
          audio.pause();
        }
        return;
      }

      if (expectedFileSec < tl.selectionStartSec) {
        return;
      }

      const nowMs = performance.now();
      if (nowMs - lastSyncSnapTsRef.current >= BOTH_SYNC_MIN_INTERVAL_MS) {
        const correction = computeSyncCorrection(
          expectedFileSec,
          audio.currentTime,
          activeAudioWindowRef.current,
        );
        if (correction !== null) {
          lastSyncSnapTsRef.current = nowMs;
          try {
            audio.currentTime = correction;
          } catch {
            // Ignore transient seek errors
          }
        }
      }
    }
  }, [getActiveAudioElement]);

  const handleTabPlaybackStateChanged = useCallback(
    (playing: boolean) => {
      if (auditionModeRef.current === 'original') return;
      setIsPlaying(playing);
      isPlayingRef.current = playing;
      if (!playing) {
        pauseOriginalElement();
        audioCoordinator.notifyPause(AUDITION_PLAYER_ID);
      }
    },
    [pauseOriginalElement],
  );

  const handleTabPlaybackFinished = useCallback(() => {
    if (auditionModeRef.current === 'original') return;
    pauseOriginalElement();
    setIsPlaying(false);
    isPlayingRef.current = false;
    audioCoordinator.notifyPause(AUDITION_PLAYER_ID);
  }, [pauseOriginalElement]);

  const collapsedTrimLabel = formatCollapsedTrimSummary(
    transcribedSelection.startSec,
    transcribedSelection.endSec,
  );
  const adjustTabSummary = formatAdjustTabSummary(effectiveDraft);
  const isSongHandoff = Boolean(source.songContext || fromSongId);

  const sourceAndTrimHeader = (
    <div className="divide-y divide-border-subtle">
      {/* Slim Source Strip */}
      <div
        data-testid="stage3-source-strip"
        className="flex items-center justify-between gap-2 px-3.5 py-2"
      >
        <div className="flex min-w-0 items-center gap-1.5 text-xs">
          <span
            title={source.fileName}
            data-testid="stage3-filename"
            className="truncate font-medium text-ink-primary"
          >
            {source.fileName}
          </span>
          <span aria-hidden="true" className="shrink-0 text-ink-muted">
            ·
          </span>
          <span className="shrink-0 font-mono text-ink-secondary tabular-nums">
            {formatShortDuration(source.durationSec)}
          </span>
        </div>

        <button
          type="button"
          data-testid={source.file ? 'stage3-change-audio-btn' : 'stage3-load-audio-btn'}
          onClick={() => {
            stopAudition(false);
            if (!source.file && onRequestLoadAudio) {
              onRequestLoadAudio();
            } else {
              onRequestChangeAudio();
            }
          }}
          className="inline-flex min-h-[44px] shrink-0 select-none items-center rounded-md px-2 text-xs font-medium text-ink-secondary transition-colors hover:bg-surface-2 hover:text-ink-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent fine-md:min-h-[30px]"
        >
          {source.file ? 'Change audio' : 'Load audio'}
        </button>
      </div>

      {/* Collapsed Trimmer Strip (only when source audio is present) */}
      {source.file && !trimmerExpanded && (
        <div
          data-testid="stage3-collapsed-trim-strip"
          className="flex items-center justify-between gap-2 px-3.5 py-2"
        >
          <span
            data-testid="stage3-trim-summary"
            className="min-w-0 truncate text-[11px] text-ink-secondary tabular-nums"
          >
            {collapsedTrimLabel}
          </span>

          <button
            type="button"
            data-testid="stage3-edit-trim-btn"
            onClick={() => {
              stopAudition(false);
              onExpandTrimmer();
            }}
            className="inline-flex min-h-[44px] shrink-0 select-none items-center rounded-md px-2 text-xs font-medium text-ink-primary transition-colors hover:bg-surface-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent fine-md:min-h-[28px]"
          >
            Edit trim
          </button>
        </div>
      )}
    </div>
  );

  return (
    <div
      data-testid="audio-to-tab-workbench"
      className="print-flow-root flex flex-col gap-3 lg:grid lg:grid-cols-[300px_minmax(0,1fr)] lg:items-start lg:gap-4"
    >
      {/* Hidden Managed <audio> Elements for Original Mix & Isolated Stem Audition */}
      <audio
        ref={originalAudioRef}
        src={objectUrl ?? undefined}
        preload="metadata"
        onTimeUpdate={(e) => {
          if (
            auditionModeRef.current !== 'original' ||
            auditionAudioSourceRef.current !== 'original-mix'
          ) {
            return;
          }
          const audio = e.currentTarget;
          const tl = timelineRef.current;
          const now = Number.isFinite(audio.currentTime) ? audio.currentTime : tl.selectionStartSec;
          if (!audio.paused && now >= tl.selectionEndSec - 0.02) {
            stopAudition(false);
            const endInfo = tl.fileSecToBarAndTime(tl.selectionEndSec);
            currentTabSecRef.current = endInfo.tabSec;
            setCurrentBar(endInfo.barNumber);
            setCurrentTimeSec(endInfo.sliceSec);
          }
        }}
        onEnded={() => {
          if (
            auditionModeRef.current === 'original' &&
            auditionAudioSourceRef.current === 'original-mix'
          ) {
            stopAudition(false);
          }
        }}
      />

      {isolatedStemUrl && (
        <audio
          ref={isolatedStemAudioRef}
          src={isolatedStemUrl}
          preload="metadata"
          data-testid="isolated-stem-audio-el"
          data-stem-target={isolatedStem?.targetStem}
          onTimeUpdate={(e) => {
            if (
              auditionModeRef.current !== 'original' ||
              auditionAudioSourceRef.current !== 'isolated-stem'
            ) {
              return;
            }
            const audio = e.currentTarget;
            const tl = timelineRef.current;
            const now = Number.isFinite(audio.currentTime) ? audio.currentTime : 0;
            if (!audio.paused && now >= tl.selectionEndSec - 0.02) {
              stopAudition(false);
              const endInfo = tl.fileSecToBarAndTime(tl.selectionEndSec);
              currentTabSecRef.current = endInfo.tabSec;
              setCurrentBar(endInfo.barNumber);
              setCurrentTimeSec(endInfo.sliceSec);
            }
          }}
          onEnded={() => {
            if (
              auditionModeRef.current === 'original' &&
              auditionAudioSourceRef.current === 'isolated-stem'
            ) {
              stopAudition(false);
            }
          }}
        />
      )}

      {/* Desktop Left Rail (sticky 300px) / Mobile Top Source + Edit Trim Card */}
      <aside
        aria-label="Tab controls"
        className="no-print order-1 overflow-hidden rounded-xl border border-border-subtle bg-surface-1 lg:sticky lg:top-0 lg:order-none lg:max-h-[calc(100dvh-5.5rem)] lg:overflow-y-auto"
      >
        <div className="divide-y divide-border-subtle">
          {sourceAndTrimHeader}

          {isWideDesktop && (
            <Stage3ControlsPanel
              settings={settings}
              draft={effectiveDraft}
              detectedBpm={raw.beats.estimatedBpm}
              hasDetectedFingerings={hasDetectedFingerings}
              onChangeSettings={handleChangeSettings}
            />
          )}
        </div>
      </aside>

      {/* Desktop Right Main Canvas (single-instance Transport + Live Preview; contents on < 1024px) */}
      <div className="print-flow-root contents lg:block lg:min-w-0 lg:space-y-3">
        {/* Matte Audition Transport Bar */}
        <div className="no-print order-2 lg:order-none">
          <AuditionTransportBar
            mode={auditionMode}
            speed={auditionSpeed}
            isPlaying={isPlaying}
            isLoadingAudio={isLoadingAudio}
            currentBar={currentBar}
            currentTimeSec={currentTimeSec}
            canPlayTab={effectiveDraft.totalNoteCount > 0}
            hasSourceAudio={hasSourceAudio}
            hasIsolatedStem={hasIsolatedStem}
            audioSource={effectiveAudioSource}
            statusNotice={statusNotice}
            onTogglePlay={handleTogglePlay}
            onChangeMode={handleChangeMode}
            onChangeSpeed={handleChangeSpeed}
            onChangeAudioSource={handleChangeAudioSource}
            onOpenCleanUp={
              effectiveDraft.bars.length > 0 ? handleOpenCleanUpSheet : undefined
            }
            cleanUpEditCount={committedEditCount}
          />
        </div>

        {/* Mobile & Tablet (< 1024px) Collapsible 1-Row Adjust Tray */}
        {!isWideDesktop && (() => {
          const isScoreInstrument =
            activeTrack === 'piano' || activeTrack === 'vocals' || activeTrack === 'drums';
          return (
          <section
            aria-label={isScoreInstrument ? 'Adjust score controls' : 'Adjust tab controls'}
            data-testid="mobile-adjust-tab-tray"
            className="no-print order-3 overflow-hidden rounded-xl border border-border-subtle bg-surface-1"
          >
            <button
              type="button"
              data-testid="mobile-adjust-tab-toggle"
              aria-expanded={mobileAdjustOpen}
              aria-controls="mobile-adjust-tab-body"
              onClick={() => setMobileAdjustOpen((v) => !v)}
              className="flex min-h-[44px] w-full select-none items-center justify-between gap-2 px-3.5 py-2 text-left transition-colors hover:bg-surface-2/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent"
            >
              <span className="flex min-w-0 items-center gap-1.5 text-xs">
                <span className="shrink-0 font-medium text-ink-primary">
                  {isScoreInstrument ? 'Adjust score' : 'Adjust tab'}
                </span>
                <span aria-hidden="true" className="shrink-0 text-ink-muted">
                  ·
                </span>
                <span
                  data-testid="mobile-adjust-tab-summary"
                  className="truncate text-ink-secondary tabular-nums"
                >
                  {adjustTabSummary}
                </span>
              </span>

              <ChevronDown
                className={`h-4 w-4 shrink-0 text-ink-secondary transition-transform ${
                  mobileAdjustOpen ? 'rotate-180' : ''
                }`}
                aria-hidden="true"
              />
            </button>

            {mobileAdjustOpen && (
              <div
                id="mobile-adjust-tab-body"
                data-testid="mobile-adjust-tab-body"
                className="border-t border-border-subtle"
              >
                <Stage3ControlsPanel
                  settings={settings}
                  draft={effectiveDraft}
                  detectedBpm={raw.beats.estimatedBpm}
                  hasDetectedFingerings={hasDetectedFingerings}
                  onChangeSettings={handleChangeSettings}
                />
              </div>
            )}
          </section>
          );
        })()}

        {/* Calm Inline Detail Demotion Note (strictly neutral, zero amber banner) */}
        {raw.detailDemotedToStandard && (
          <p
            role="status"
            data-testid="stage3-detail-demoted-note"
            className="no-print order-2 px-1 text-xs text-ink-secondary lg:order-none"
          >
            {T3_DEMOTED_TO_STANDARD_NOTE}
          </p>
        )}

        {/* Single-Instance Live Preview Card (Tab | Tab + Staff | Staff | Text) */}
        <div className="print-flow-root order-4 lg:order-none">
          <LiveTabPreviewCard
            ref={previewRef}
            draft={effectiveDraft}
            scoreNotation={previewScoreNotation}
            asciiTab={effectiveAsciiTab}
            selectionDurationSec={timeline.selectionDurationSec}
            activeTrack={activeTrack}
            availableTracks={trackState.trackOrder}
            onSelectTrack={handleSelectTrack}
            onBarClick={handleBarClick}
            onTabPositionChanged={handleTabPositionChanged}
            onTabPlaybackStateChanged={handleTabPlaybackStateChanged}
            onTabPlaybackFinished={handleTabPlaybackFinished}
            onSoundbankLoadingChanged={setIsLoadingAudio}
            onAudioNotice={setStatusNotice}
          />
        </div>

        {/* Static Bottom Export Bar (below preview card; zero sticky bottom dock) */}
        <div className="no-print order-5 lg:order-none">
          <Stage3ExportBar
            disabled={effectiveDraft.totalNoteCount === 0}
            saveDisabled={!hasAnyTrackWithNotes}
            isSongHandoff={isSongHandoff}
            isMultiTrack={isMultiTrack}
            activeTrackInstrument={activeTrack}
            sourceFileName={source.fileName}
            scoreNotation={effectiveScoreNotation}
            asciiTab={effectiveAsciiTab}
            chordsText={activeChordsText}
            onPrint={handlePrintActiveTrack}
            onOpenSaveModal={handleOpenSaveModal}
            onExportCompleted={handleExportCompleted}
          />
        </div>
      </div>

      {/* Dedicated Fullscreen Instrument-Specific Clean Up Sheet (all 8 instruments; mounted only when open) */}
      {cleanUpOpen && (
        <CleanUpNotesSheet
          open
          baselineDraft={activeDerived.baselineDraft}
          committedCleanup={committedCleanup}
          raw={raw}
          settings={settings}
          timeline={timeline}
          selection={activeAudioWindow}
          audioObjectUrl={activeAudioUrl}
          initialBarIndex={Math.max(0, currentBar - 1)}
          onCancel={() => setCleanUpOpen(false)}
          onCommit={(nextCommitted) => {
            snapshotDirtyRef.current = true;
            setTrackState((prev) => commitActiveStage3TrackCleanup(prev, nextCommitted));
            setCleanUpOpen(false);
          }}
        />
      )}

      {/* Unified 2-Tab Lazy-Dexie Save Modal (mounted ONLY when open -> zero cold-boot DB open) */}
      {saveModalOpen && (
        <AddToWhipleashModal
          draft={effectiveDraft}
          scoreNotation={effectiveScoreNotation}
          asciiTab={effectiveAsciiTab}
          multiTracks={isMultiTrack ? multiTrackSavePayloads : undefined}
          sourceFileName={source.fileName}
          fromSongId={source.songContext?.songId ?? fromSongId}
          onClose={() => setSaveModalOpen(false)}
          onSaved={handleSavedToWhipleash}
        />
      )}

      {/* Destructive Global Setting Re-Run Guard */}
      {pendingSettingsConfirm && (
        <Modal
          open
          onClose={() => setPendingSettingsConfirm(null)}
          title="Reset manual note edits?"
          size="sm"
          modalId="stage3-reset-edits-confirm"
          testId="stage3-reset-edits-modal"
          footer={
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                data-testid="stage3-reset-edits-cancel"
                onClick={() => setPendingSettingsConfirm(null)}
                className="inline-flex min-h-[44px] select-none items-center justify-center rounded-lg border border-border-subtle bg-surface-2 px-3.5 text-xs font-medium text-ink-primary transition-colors hover:bg-surface-hover fine-md:min-h-[34px]"
              >
                Cancel
              </button>
              <button
                type="button"
                data-testid="stage3-reset-edits-continue"
                onClick={() => {
                  const pending = pendingSettingsConfirm;
                  setPendingSettingsConfirm(null);
                  applySettingsImmediate(pending.next, pending.options);
                }}
                className="inline-flex min-h-[44px] select-none items-center justify-center rounded-lg bg-accent-bg px-3.5 text-xs font-semibold text-accent-fg transition-colors hover:bg-accent-bg-hover fine-md:min-h-[34px]"
              >
                Continue
              </button>
            </div>
          }
        >
          <p className="text-xs leading-relaxed text-ink-secondary tabular-nums">
            Changing this will reset your {committedEditCount} manual note{' '}
            {committedEditCount === 1 ? 'edit' : 'edits'}. Continue?
          </p>
        </Modal>
      )}

      {/* Quiet Post-Save Stay-on-Draft Bottom Toast (z-40 strictly below z-50 modals) */}
      {savedToast && (
        <div
          role="status"
          data-testid="saved-to-whipleash-toast"
          className="fixed left-1/2 z-40 flex max-w-[calc(100vw-2rem)] -translate-x-1/2 items-center gap-2.5 rounded-lg border border-border-strong bg-surface-1 px-3.5 py-2 text-xs text-ink-primary shadow-xl"
          style={{
            bottom: 'max(1rem, env(safe-area-inset-bottom))',
          }}
        >
          <span data-testid="saved-toast-message" className="truncate font-medium">
            Saved to {savedToast.songTitle}
          </span>
          <a
            href={`/songs/${savedToast.songId}`}
            data-testid="saved-toast-open-song-link"
            onClick={() => setSavedToast(null)}
            className="inline-flex min-h-[44px] shrink-0 select-none items-center rounded-md bg-accent-soft px-2.5 py-1 text-xs font-semibold text-accent ring-1 ring-accent-border transition-opacity hover:opacity-90 fine-md:min-h-[28px]"
          >
            Open song
          </a>
          <button
            type="button"
            aria-label="Dismiss notification"
            onClick={() => setSavedToast(null)}
            className="inline-flex h-11 w-11 shrink-0 select-none items-center justify-center rounded-md text-ink-secondary hover:bg-surface-2 hover:text-ink-primary fine-md:h-6 fine-md:w-6"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}
    </div>
  );
}
