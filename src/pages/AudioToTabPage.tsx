import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type DragEvent,
} from 'react';
import { useLocation } from 'react-router-dom';
import { ArrowLeft, HelpCircle, Loader2, Moon, Sun } from 'lucide-react';
import { useRegisterSW } from 'virtual:pwa-register/react';
import { OverlayProvider, useOverlay } from '../context/OverlayContext';
import { useTheme } from '../context/ThemeContext';
import { useIsDesktop } from '../hooks/useMediaQuery';
import { useShortcuts } from '../hooks/useShortcuts';
import { WhipleashMarkSvg } from '../components/WhipleashMarkSvg';
import { AudioToTabIntroModal } from '../components/transcribe/AudioToTabIntroModal';
import {
  AudioToTabWorkbench,
  type Stage3DraftSnapshotUpdate,
} from '../components/transcribe/AudioToTabWorkbench';
import { AudioTrimmerRack } from '../components/transcribe/AudioTrimmerRack';
import { RecentDraftsDrawer } from '../components/transcribe/RecentDraftsDrawer';
import { Stage1RiffRecorder } from '../components/transcribe/Stage1RiffRecorder';
import { StandalonePwaUpdateToast } from '../components/transcribe/StandalonePwaUpdateToast';
import { Modal } from '../components/ui/Modal';
import {
  AUDIO_DECODE_ERROR_MESSAGE,
  AudioLoadError,
  decodeAudioForTrimmer,
  fetchSampleRiffFile,
} from '../transcribe/audioDecode';
import { detectFullMixCapability } from '../transcribe/deviceTier';
import {
  buildEnvFingerprint,
  getDemotedModelKeys,
  readHardwareCapabilityCache,
  resolveEffectiveSeparatorTier,
  type HardwareCapabilityProfile,
} from '../transcribe/hwCapability';
import { cleanSongTitleFromFileName } from '../transcribe/exportDraft';
import { loadSongAudioHandoff } from '../transcribe/songHandoff';
import {
  TRANSCRIBE_RUNNING_MESSAGE,
  TRANSCRIBE_WORKER_FAILED_MESSAGE,
  getStemSeparatingMessage,
  getTranscribeDownloadingMessage,
  getTranscribeOfflineMessage,
} from '../transcribe/messages';
import {
  areT3HighDetailAssetsCached,
  resolveQuotaAwareRoute,
  resolveTranscriptionRoute,
} from '../transcribe/modelCache';
import { buildDraftTabFromRaw } from '../transcribe/pipeline';
import {
  readAudioToTabPrefs,
  resolveFullMixTargets,
  toggleFullMixStem,
  writeAudioToTabPrefs,
  type GuitarToneMode,
  type RecordingMode,
  type TranscribeDetailLevel,
} from '../transcribe/prefs';
import {
  deleteRecentDraft,
  listRecentDrafts,
  upsertRecentDraft,
  type RecentDraftTrackSnapshot,
  type RecentTranscribeDraftRecord,
} from '../transcribe/recentDraftsCache';
import {
  getDefaultTuningIdForInstrument,
  resolveTuningFromSongMetadata,
  type BassFamilyVariant,
  type FullMixStemId,
  type GuitarFamilyVariant,
  type TranscribeInstrument,
  type TuningSelectionId,
} from '../transcribe/tunings';
import {
  ACCEPTED_AUDIO_INPUT_ACCEPT,
  hasSeenAudioToTabIntro,
  markAudioToTabIntroSeen,
  parseAudioToTabQuery,
  type SelectionWindow,
} from '../transcribe/trimmerLogic';
import type { TranscribeProgress } from '../transcribe/engine/types';
import type {
  RunSelectionTranscriptionResult,
  TranscribedTrackData,
} from '../transcribe/runTranscription';
import type {
  LoadedAudioSource,
  SongHandoffContext,
  Stage3AudioSource,
  TranscribeSelectionPayload,
} from '../transcribe/types';
import type { Stage3MultiTrackState } from '../transcribe/workbenchLogic';
import {
  audioCoordinator,
  ensurePlayAndRecordAudioSession,
} from '../utils/audioCoordinator';

interface Stage3Session {
  draftId: string;
  createdAt: number;
  result: RunSelectionTranscriptionResult;
  selection: SelectionWindow;
  initialTrackState?: Stage3MultiTrackState;
}

function AudioToTabWorkspace() {
  const location = useLocation();
  const isDesktop = useIsDesktop();
  const { theme, toggleTheme } = useTheme();
  const { dismissTopLayer } = useOverlay();

  const query = useMemo(() => parseAudioToTabQuery(location.search), [location.search]);
  const isSongHandoff = Boolean(query.fromSongId && query.blockId);

  const [introOpen, setIntroOpen] = useState<boolean>(() => !hasSeenAudioToTabIntro());
  const [loadedSource, setLoadedSource] = useState<Stage3AudioSource | null>(null);
  const [songHeaderTitle, setSongHeaderTitle] = useState<string | null>(null);
  const [busyLabel, setBusyLabel] = useState<string | null>(() =>
    isSongHandoff ? 'Loading song audio...' : null,
  );
  const [loadError, setLoadError] = useState<string | null>(null);
  const [isDragOver, setIsDragOver] = useState(false);
  const [isRecordingRiff, setIsRecordingRiff] = useState(false);
  const [recentDrafts, setRecentDrafts] = useState<RecentTranscribeDraftRecord[]>([]);
  const [recentDrawerOpen, setRecentDrawerOpen] = useState(false);

  // Shared Stage 2 / Stage 3 source controls (bidirectionally synced & persisted in prefs)
  const fullMixCapability = useMemo(
    () => detectFullMixCapability({ viewportWidth: isDesktop ? 1280 : 375 }),
    [isDesktop],
  );
  const fullMixSupported = fullMixCapability.supported;

  const initialPrefs = useMemo(
    () => readAudioToTabPrefs(undefined, { allowFullMix: fullMixSupported }),
    [fullMixSupported],
  );
  const [sourceInstrument, setSourceInstrument] = useState<TranscribeInstrument>(
    initialPrefs.instrument,
  );
  const [sourceTuningId, setSourceTuningId] = useState<TuningSelectionId>(initialPrefs.tuningId);
  const [sourceCustomTuning, setSourceCustomTuning] = useState<string[] | undefined>(
    initialPrefs.customTuning,
  );
  const [guitarTone, setGuitarTone] = useState<GuitarToneMode>(initialPrefs.guitarTone);
  const [recordingMode, setRecordingMode] = useState<RecordingMode>(initialPrefs.recordingMode);
  const [fullMixStems, setFullMixStems] = useState<FullMixStemId[]>(initialPrefs.fullMixStems);
  const [fullMixGuitarVariant, setFullMixGuitarVariant] = useState<GuitarFamilyVariant>(
    initialPrefs.fullMixGuitarVariant,
  );
  const [fullMixBassVariant, setFullMixBassVariant] = useState<BassFamilyVariant>(
    initialPrefs.fullMixBassVariant,
  );
  const [detailLevel, setDetailLevel] = useState<TranscribeDetailLevel>(
    initialPrefs.detailLevel ?? 'standard',
  );
  const [hwProfile, setHwProfile] = useState<HardwareCapabilityProfile | null>(() =>
    readHardwareCapabilityCache({ expectedEnvFingerprint: buildEnvFingerprint() }),
  );
  const [highDetailCached, setHighDetailCached] = useState<boolean>(false);
  const fullMixInstruments = useMemo(
    () => resolveFullMixTargets(fullMixStems, fullMixGuitarVariant, fullMixBassVariant),
    [fullMixStems, fullMixGuitarVariant, fullMixBassVariant],
  );
  const canUseHighDetail = Boolean(isDesktop && hwProfile?.tier === 'T3');

  useEffect(() => {
    if (!fullMixSupported && recordingMode !== 'solo') {
      setRecordingMode('solo');
    }
  }, [fullMixSupported, recordingMode]);

  // Silently resolve Desktop hardware capability once audio enters Stage 2 if not yet cached
  useEffect(() => {
    if (!isDesktop || !loadedSource || hwProfile) return;
    let active = true;
    void import('../transcribe/runTranscription')
      .then((mod) => mod.resolveHardwareCapabilityProfile())
      .then((profile) => {
        if (active) setHwProfile(profile);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [isDesktop, loadedSource, hwProfile]);

  // Stage 2 / Stage 3 transcription state (retained for instant re-tuning and note cleanup)
  const [transcribeProgress, setTranscribeProgress] = useState<TranscribeProgress | null>(null);
  const [transcribeInstrumentInFlight, setTranscribeInstrumentInFlight] =
    useState<TranscribeInstrument>(initialPrefs.instrument);
  const [transcribeTargetsInFlight, setTranscribeTargetsInFlight] = useState<
    TranscribeInstrument[]
  >([initialPrefs.instrument]);
  const [transcribeNotice, setTranscribeNotice] = useState<{
    kind: 'offline' | 'error';
    message: string;
  } | null>(null);
  const [stage3Session, setStage3Session] = useState<Stage3Session | null>(null);

  // Zero-network check whether high-detail tools are already stored locally
  useEffect(() => {
    if (!canUseHighDetail) {
      setHighDetailCached(false);
      return;
    }
    let active = true;
    void areT3HighDetailAssetsCached().then((cached) => {
      if (active) setHighDetailCached(cached);
    });
    return () => {
      active = false;
    };
  }, [canUseHighDetail, detailLevel, stage3Session?.draftId]);
  const [trimmerExpanded, setTrimmerExpanded] = useState<boolean>(true);
  const [cleanupStatus, setCleanupStatus] = useState<{
    editCount: number;
    hasUnsavedEdits: boolean;
  }>({ editCount: 0, hasUnsavedEdits: false });
  const [pendingLeaveAction, setPendingLeaveAction] = useState<(() => void) | null>(null);
  const [pendingRetranscribePayload, setPendingRetranscribePayload] =
    useState<TranscribeSelectionPayload | null>(null);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const attachAudioModeRef = useRef(false);
  const swIntervalRef = useRef<number | null>(null);
  const loadGenRef = useRef(0);
  const transcribeGenRef = useRef(0);
  const transcribeAbortRef = useRef<AbortController | null>(null);

  // Zero-Dexie mount read of `whipleash-transcribe-drafts-v1` (Cache Storage only)
  useEffect(() => {
    let active = true;
    void listRecentDrafts().then((list) => {
      if (active) {
        setRecentDrafts(list);
      }
    });
    return () => {
      active = false;
    };
  }, []);

  const cancelActiveTranscription = useCallback(() => {
    transcribeGenRef.current += 1;
    if (transcribeAbortRef.current) {
      transcribeAbortRef.current.abort();
      transcribeAbortRef.current = null;
    }
    setTranscribeProgress(null);
  }, []);

  // Register Service Worker on standalone cold visits so /audio-to-tab works 100% offline on reload
  // (zero Dexie open, zero model precache, prompt-based reload toast without auto-reloading mid-run).
  const {
    needRefresh: [needRefresh, setNeedRefresh],
    updateServiceWorker,
  } = useRegisterSW({
    onRegisteredSW(_swUrl, registration) {
      if (registration) {
        if (swIntervalRef.current !== null) {
          window.clearInterval(swIntervalRef.current);
        }
        swIntervalRef.current = window.setInterval(() => {
          void registration.update();
        }, 60 * 60 * 1000);
      }
    },
  });

  // Route Esc strictly through OverlayContext (Layer 1 Modal/Dropdown -> Layer 2 Blur Input -> dismiss SW toast)
  useShortcuts({
    DISMISS_OVERLAY: () => {
      if (dismissTopLayer()) return true;
      if (needRefresh) {
        setNeedRefresh(false);
        return true;
      }
      return false;
    },
  });

  useEffect(() => {
    return () => {
      if (swIntervalRef.current !== null) {
        window.clearInterval(swIntervalRef.current);
        swIntervalRef.current = null;
      }
      if (transcribeAbortRef.current) {
        transcribeAbortRef.current.abort();
        transcribeAbortRef.current = null;
      }
      audioCoordinator.stopAll();
    };
  }, []);

  const handleChangeStage2Instrument = useCallback(
    (nextInstrument: TranscribeInstrument) => {
      setSourceInstrument(nextInstrument);
      const nextTuning =
        nextInstrument === 'bass-4' && sourceTuningId === 'guitar-drop-d'
          ? 'bass-drop-d'
          : nextInstrument === 'guitar-6' && sourceTuningId === 'bass-drop-d'
            ? 'guitar-drop-d'
            : nextInstrument === 'bass-4' && sourceTuningId === 'guitar-eb-standard'
              ? 'bass-eb-standard'
              : nextInstrument === 'guitar-6' && sourceTuningId === 'bass-eb-standard'
                ? 'guitar-eb-standard'
                : nextInstrument === 'bass-5' && sourceTuningId === 'guitar7-drop-a'
                  ? 'bass5-drop-a'
                  : nextInstrument === 'guitar-7' && sourceTuningId === 'bass5-drop-a'
                    ? 'guitar7-drop-a'
                    : getDefaultTuningIdForInstrument(nextInstrument);
      setSourceTuningId(nextTuning);
      setSourceCustomTuning(undefined);
      const currentPrefs = readAudioToTabPrefs();
      writeAudioToTabPrefs({
        ...currentPrefs,
        instrument: nextInstrument,
        tuningId: nextTuning,
        customTuning: undefined,
      });
    },
    [sourceTuningId],
  );

  const handleChangeGuitarTone = useCallback((nextTone: GuitarToneMode) => {
    setGuitarTone(nextTone);
    const currentPrefs = readAudioToTabPrefs();
    writeAudioToTabPrefs({
      ...currentPrefs,
      guitarTone: nextTone,
    });
  }, []);

  const handleChangeRecordingMode = useCallback(
    (nextMode: RecordingMode) => {
      const safeMode: RecordingMode = fullMixSupported ? nextMode : 'solo';
      setRecordingMode(safeMode);
      const currentPrefs = readAudioToTabPrefs();
      writeAudioToTabPrefs({
        ...currentPrefs,
        recordingMode: safeMode,
      });
    },
    [fullMixSupported],
  );

  const handleToggleFullMixStem = useCallback(
    (stem: FullMixStemId) => {
      setFullMixStems((prev) => {
        const nextStems = toggleFullMixStem(prev, stem);
        if (nextStems.length === prev.length && nextStems.every((v, i) => v === prev[i])) {
          return prev;
        }
        const currentPrefs = readAudioToTabPrefs();
        const nextTargets = resolveFullMixTargets(
          nextStems,
          fullMixGuitarVariant,
          fullMixBassVariant,
        );
        writeAudioToTabPrefs({
          ...currentPrefs,
          fullMixStems: nextStems,
          fullMixGuitarVariant,
          fullMixBassVariant,
          fullMixInstruments: nextTargets,
        });
        return nextStems;
      });
    },
    [fullMixGuitarVariant, fullMixBassVariant],
  );

  const handleChangeFullMixGuitarVariant = useCallback(
    (variant: GuitarFamilyVariant) => {
      setFullMixGuitarVariant(variant);
      const currentPrefs = readAudioToTabPrefs();
      const nextTargets = resolveFullMixTargets(fullMixStems, variant, fullMixBassVariant);
      writeAudioToTabPrefs({
        ...currentPrefs,
        fullMixStems,
        fullMixGuitarVariant: variant,
        fullMixBassVariant,
        fullMixInstruments: nextTargets,
      });
    },
    [fullMixStems, fullMixBassVariant],
  );

  const handleChangeFullMixBassVariant = useCallback(
    (variant: BassFamilyVariant) => {
      setFullMixBassVariant(variant);
      const currentPrefs = readAudioToTabPrefs();
      const nextTargets = resolveFullMixTargets(fullMixStems, fullMixGuitarVariant, variant);
      writeAudioToTabPrefs({
        ...currentPrefs,
        fullMixStems,
        fullMixGuitarVariant,
        fullMixBassVariant: variant,
        fullMixInstruments: nextTargets,
      });
    },
    [fullMixStems, fullMixGuitarVariant],
  );

  const handleChangeDetailLevel = useCallback((nextLevel: TranscribeDetailLevel) => {
    setDetailLevel(nextLevel);
    const currentPrefs = readAudioToTabPrefs();
    writeAudioToTabPrefs({
      ...currentPrefs,
      detailLevel: nextLevel,
    });
  }, []);

  const handleClearedModels = useCallback(() => {
    setHighDetailCached(false);
    void import('../transcribe/runTranscription')
      .then((mod) => mod.disposeTranscriptionEngine())
      .catch(() => {});
  }, []);

  const handleCloseIntro = useCallback(() => {
    markAudioToTabIntroSeen();
    setIntroOpen(false);
  }, []);

  const decodeAndSetFile = useCallback(
    async (
      file: File,
      options?: {
        fileName?: string;
        isSampleRiff?: boolean;
        songContext?: SongHandoffContext;
      },
    ) => {
      const gen = ++loadGenRef.current;
      cancelActiveTranscription();
      audioCoordinator.stopAll();
      setTranscribeNotice(null);
      setStage3Session(null);
      setIsRecordingRiff(false);
      setCleanupStatus({ editCount: 0, hasUnsavedEdits: false });
      setTrimmerExpanded(true);
      setLoadError(null);
      setBusyLabel('Reading audio...');

      try {
        const decoded = await decodeAudioForTrimmer(file);
        if (gen !== loadGenRef.current) return;

        setLoadedSource({
          file,
          fileName: options?.fileName || file.name || 'Audio Track',
          sizeBytes: file.size,
          durationSec: decoded.durationSec,
          peaks: decoded.peaks,
          isSampleRiff: options?.isSampleRiff,
          songContext: options?.songContext,
        });
        if (options?.songContext) {
          const prefs = readAudioToTabPrefs();
          const songMeta = resolveTuningFromSongMetadata({
            tuning: options.songContext.tuning,
            instrument: options.songContext.instrument,
            capo: options.songContext.capo,
            fallbackInstrument: prefs.instrument,
          });
          if (songMeta) {
            setSourceInstrument(songMeta.instrument);
            setSourceTuningId(songMeta.tuningId);
            setSourceCustomTuning(songMeta.customTuning);
          }
        }
        setBusyLabel(null);
      } catch (err) {
        if (gen !== loadGenRef.current) return;
        setBusyLabel(null);
        if (err instanceof AudioLoadError) {
          setLoadError(err.message);
        } else {
          setLoadError(AUDIO_DECODE_ERROR_MESSAGE);
        }
      }
    },
    [cancelActiveTranscription],
  );

  const handleTranscribeSelection = useCallback(
    async (payload: TranscribeSelectionPayload) => {
      cancelActiveTranscription();
      const runGen = ++transcribeGenRef.current;
      const controller = new AbortController();
      transcribeAbortRef.current = controller;

      const effectiveRecordingMode: RecordingMode = fullMixSupported
        ? (payload.recordingMode ?? recordingMode)
        : 'solo';
      const effectiveTargets: TranscribeInstrument[] =
        effectiveRecordingMode === 'full-mix'
          ? payload.targets && payload.targets.length > 0
            ? payload.targets
            : fullMixInstruments
          : [payload.instrument ?? sourceInstrument];
      const effectiveInstrument = effectiveTargets[0] ?? payload.instrument ?? sourceInstrument;
      const effectiveTuningId =
        payload.tuningId ??
        (effectiveInstrument === sourceInstrument
          ? sourceTuningId
          : getDefaultTuningIdForInstrument(effectiveInstrument));
      const effectiveCustomTuning =
        effectiveTuningId === 'custom' ? (payload.customTuning ?? sourceCustomTuning) : undefined;
      const effectiveGuitarTone = payload.guitarTone ?? guitarTone;
      const effectiveDetailLevel: TranscribeDetailLevel = canUseHighDetail
        ? (payload.detailLevel ?? detailLevel)
        : 'standard';

      const enrichedPayload: TranscribeSelectionPayload = {
        ...payload,
        instrument: effectiveInstrument,
        targets: effectiveTargets,
        tuningId: effectiveTuningId,
        customTuning: effectiveCustomTuning,
        guitarTone: effectiveGuitarTone,
        recordingMode: effectiveRecordingMode,
        detailLevel: effectiveDetailLevel,
      };

      setTranscribeInstrumentInFlight(effectiveInstrument);
      setTranscribeTargetsInFlight(effectiveTargets);
      setTranscribeNotice(null);

      let lastMissingBytes = 0;
      let lastHasUncachedStem = effectiveRecordingMode === 'full-mix';

      try {
        const { resolveHardwareCapabilityProfile, runSelectionTranscription } = await import(
          '../transcribe/runTranscription'
        );
        if (runGen !== transcribeGenRef.current || controller.signal.aborted) return;

        const resolvedHwProfile = await resolveHardwareCapabilityProfile({
          signal: controller.signal,
        });
        if (runGen !== transcribeGenRef.current || controller.signal.aborted) return;
        setHwProfile(resolvedHwProfile);

        const separatorTier = resolveEffectiveSeparatorTier(
          resolvedHwProfile,
          effectiveRecordingMode,
        );

        const initialRoute = resolveTranscriptionRoute({
          instrument: effectiveInstrument,
          tuningId: effectiveTuningId,
          ...(effectiveCustomTuning ? { customTuning: effectiveCustomTuning } : {}),
          guitarTone: effectiveGuitarTone,
          modelTier: resolvedHwProfile.modelSizeTier,
          recordingMode: effectiveRecordingMode,
          separatorTier,
          hardwareTier: resolvedHwProfile.tier,
          detailLevel:
            resolvedHwProfile.tier === 'T3' && isDesktop ? effectiveDetailLevel : 'standard',
          demotedModels: getDemotedModelKeys(resolvedHwProfile),
          ...(effectiveRecordingMode === 'full-mix' ? { targets: effectiveTargets } : {}),
        });
        const backendTier = resolvedHwProfile.backendTier;
        const { route, cacheState: cachePeek } = await resolveQuotaAwareRoute({
          route: initialRoute,
          tier: backendTier,
        });
        if (runGen !== transcribeGenRef.current || controller.signal.aborted) return;

        lastMissingBytes = cachePeek.missingBytes;
        lastHasUncachedStem = cachePeek.hasUncachedStem;

        setTranscribeProgress({
          phase: cachePeek.allCached
            ? route.recordingMode === 'full-mix'
              ? 'separating'
              : 'transcribing'
            : 'downloading',
          percent: 0,
          missingBytes: cachePeek.allCached ? 0 : cachePeek.missingBytes,
          hasUncachedStem: cachePeek.allCached ? false : cachePeek.hasUncachedStem,
        });

        const output = await runSelectionTranscription(enrichedPayload, {
          signal: controller.signal,
          hwProfile: resolvedHwProfile,
          onProgress: (p) => {
            if (runGen !== transcribeGenRef.current || controller.signal.aborted) return;
            setTranscribeProgress(p);
          },
        });

        if (runGen !== transcribeGenRef.current || controller.signal.aborted) return;

        transcribeAbortRef.current = null;
        setTranscribeProgress(null);

        // Transition into Stage 3 even when 0 notes were found at default sensitivity so
        // the musician can adjust sensitivity or expand Edit trim immediately.
        const draftId = crypto.randomUUID();
        const nowTs = Date.now();
        const selectionWindow: SelectionWindow = {
          startSec: payload.startSec,
          endSec: payload.endSec,
        };
        setStage3Session({
          draftId,
          createdAt: nowTs,
          result: output,
          selection: selectionWindow,
        });
        setTrimmerExpanded(false);

        // Auto-save lightweight zero-audio draft snapshot into `whipleash-transcribe-drafts-v1`
        const trackSnapshots: RecentDraftTrackSnapshot[] = output.tracks.map((tr) => {
          const built = buildDraftTabFromRaw(tr.raw, tr.initialSettings);
          return {
            instrument: tr.instrument,
            raw: tr.raw,
            settings: tr.initialSettings,
            committedCleanup: null,
            scoreNotation: built.scoreNotation,
            asciiTab: built.asciiTab,
            totalNoteCount: built.draft.totalNoteCount,
            barCount: built.draft.bars.length,
          };
        });
        const draftRecord: RecentTranscribeDraftRecord = {
          version: 1,
          id: draftId,
          title:
            output.tracks[0]?.initialSettings.title?.trim() ||
            cleanSongTitleFromFileName(payload.fileName),
          sourceFileName: payload.fileName,
          sourceDurationSec: payload.durationSec,
          selection: selectionWindow,
          guitarTone: effectiveGuitarTone,
          recordingMode: effectiveRecordingMode,
          activeTrack: output.tracks[0]?.instrument ?? effectiveInstrument,
          tracks: trackSnapshots,
          createdAt: nowTs,
          updatedAt: nowTs,
        };
        void upsertRecentDraft(draftRecord).then((nextList) => {
          setRecentDrafts(nextList);
        });
      } catch (err) {
        if (runGen !== transcribeGenRef.current || controller.signal.aborted) return;
        if (
          (err instanceof DOMException && err.name === 'AbortError') ||
          (err instanceof Error && err.name === 'AbortError')
        ) {
          transcribeAbortRef.current = null;
          setTranscribeProgress(null);
          return;
        }

        transcribeAbortRef.current = null;
        setTranscribeProgress(null);

        if (err instanceof Error && err.name === 'TranscribeStorageSpaceError' && err.message) {
          setTranscribeNotice({
            kind: 'error',
            message: err.message,
          });
          return;
        }

        const isOfflineErr =
          (err instanceof Error && err.name === 'TranscribeOfflineError') ||
          (typeof navigator !== 'undefined' && navigator.onLine === false);

        if (isOfflineErr) {
          const offlineMessage =
            err instanceof Error && err.name === 'TranscribeOfflineError' && err.message
              ? err.message
              : getTranscribeOfflineMessage({
                  instrument: effectiveInstrument,
                  targets: effectiveTargets,
                  missingBytes: lastMissingBytes,
                  hasUncachedStem: lastHasUncachedStem,
                });
          setTranscribeNotice({
            kind: 'offline',
            message: offlineMessage,
          });
        } else {
          setTranscribeNotice({
            kind: 'error',
            message: TRANSCRIBE_WORKER_FAILED_MESSAGE,
          });
        }
      }
    },
    [
      cancelActiveTranscription,
      fullMixSupported,
      fullMixInstruments,
      sourceInstrument,
      sourceTuningId,
      sourceCustomTuning,
      guitarTone,
      recordingMode,
      canUseHighDetail,
      detailLevel,
      isDesktop,
    ],
  );

  // Lazy song handoff loader: ONLY opens WhipleashDB when ?fromSong=<songId>&block=<blockId> is present
  useEffect(() => {
    if (!query.fromSongId || !query.blockId) return;

    const gen = ++loadGenRef.current;
    let cancelled = false;
    setLoadError(null);
    setBusyLabel('Loading song audio...');

    void loadSongAudioHandoff(query.fromSongId, query.blockId)
      .then(async (result) => {
        if (cancelled || gen !== loadGenRef.current) return;

        if (result.status === 'ready') {
          setSongHeaderTitle(result.songContext.songTitle);
          await decodeAndSetFile(result.file, {
            fileName: result.fileName,
            songContext: result.songContext,
          });
          return;
        }

        if (result.songTitle) {
          setSongHeaderTitle(result.songTitle);
        }
        setBusyLabel(null);
        if (result.status === 'remote-only') {
          setLoadError(
            'Download this audio file in your song first, or choose an audio file below.',
          );
        } else {
          setLoadError(
            'Could not load audio from that song. Choose an audio file below to continue.',
          );
        }
      })
      .catch(() => {
        if (cancelled || gen !== loadGenRef.current) return;
        setBusyLabel(null);
        setLoadError(
          'Could not load audio from that song. Choose an audio file below to continue.',
        );
      });

    return () => {
      cancelled = true;
    };
  }, [query.fromSongId, query.blockId, decodeAndSetFile]);

  const guardUnsavedLeave = useCallback(
    (action: () => void) => {
      if (cleanupStatus.hasUnsavedEdits) {
        setPendingLeaveAction(() => action);
        return;
      }
      action();
    },
    [cleanupStatus.hasUnsavedEdits],
  );

  const handleOpenFilePicker = useCallback(() => {
    attachAudioModeRef.current = false;
    fileInputRef.current?.click();
  }, []);

  const handleRequestChangeAudioGuarded = useCallback(() => {
    guardUnsavedLeave(handleOpenFilePicker);
  }, [guardUnsavedLeave, handleOpenFilePicker]);

  const handleRequestLoadAudioForRestoredDraft = useCallback(() => {
    attachAudioModeRef.current = true;
    fileInputRef.current?.click();
  }, []);

  const attachAudioToRestoredSession = useCallback(async (file: File) => {
    const gen = ++loadGenRef.current;
    setLoadError(null);
    setBusyLabel('Reading audio...');
    try {
      const decoded = await decodeAudioForTrimmer(file);
      if (gen !== loadGenRef.current) return;
      setLoadedSource((prev) =>
        prev
          ? {
              ...prev,
              file,
              fileName: file.name || prev.fileName,
              sizeBytes: file.size,
              durationSec: decoded.durationSec,
              peaks: decoded.peaks,
            }
          : {
              file,
              fileName: file.name || 'Audio Track',
              sizeBytes: file.size,
              durationSec: decoded.durationSec,
              peaks: decoded.peaks,
            },
      );
      setStage3Session((prev) => {
        if (!prev) return prev;
        const clampedStart = Math.max(0, Math.min(decoded.durationSec, prev.selection.startSec));
        const rawEnd = Math.max(clampedStart, Math.min(decoded.durationSec, prev.selection.endSec));
        const clampedEnd = rawEnd > clampedStart ? rawEnd : decoded.durationSec;
        return {
          ...prev,
          selection: { startSec: clampedStart, endSec: clampedEnd },
        };
      });
      setBusyLabel(null);
    } catch (err) {
      if (gen !== loadGenRef.current) return;
      setBusyLabel(null);
      if (err instanceof AudioLoadError) {
        setLoadError(err.message);
      } else {
        setLoadError(AUDIO_DECODE_ERROR_MESSAGE);
      }
    }
  }, []);

  const handleDropNewFileGuarded = useCallback(
    (file: File) => {
      guardUnsavedLeave(() => {
        void decodeAndSetFile(file);
      });
    },
    [guardUnsavedLeave, decodeAndSetFile],
  );

  const handleTranscribeFromTrimmer = useCallback(
    (payload: TranscribeSelectionPayload) => {
      if (stage3Session && cleanupStatus.editCount > 0) {
        setPendingRetranscribePayload(payload);
        return;
      }
      void handleTranscribeSelection(payload);
    },
    [stage3Session, cleanupStatus.editCount, handleTranscribeSelection],
  );

  const handleFileInputChange = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    const attachMode = attachAudioModeRef.current;
    attachAudioModeRef.current = false;
    if (!file) return;
    if (attachMode && stage3Session && loadedSource && !loadedSource.file) {
      void attachAudioToRestoredSession(file);
      return;
    }
    void decodeAndSetFile(file);
  };

  const handleDraftSnapshotChange = useCallback(
    (update: Stage3DraftSnapshotUpdate) => {
      if (!stage3Session || !loadedSource) return;
      const nowTs = Date.now();
      const primarySnap =
        update.tracks.find((t) => t.instrument === update.activeTrack) ?? update.tracks[0];
      const record: RecentTranscribeDraftRecord = {
        version: 1,
        id: stage3Session.draftId,
        title:
          primarySnap?.settings.title?.trim() ||
          cleanSongTitleFromFileName(loadedSource.fileName),
        sourceFileName: loadedSource.fileName,
        sourceDurationSec: loadedSource.durationSec,
        selection: stage3Session.selection,
        guitarTone,
        recordingMode,
        activeTrack: update.activeTrack,
        tracks: update.tracks,
        createdAt: stage3Session.createdAt,
        updatedAt: nowTs,
      };
      void upsertRecentDraft(record).then((nextList) => {
        setRecentDrafts(nextList);
      });
    },
    [stage3Session, loadedSource, guitarTone, recordingMode],
  );

  const handleOpenRecentDraft = useCallback(
    (draft: RecentTranscribeDraftRecord) => {
      const openNow = () => {
        loadGenRef.current += 1;
        cancelActiveTranscription();
        audioCoordinator.stopAll();
        setRecentDrawerOpen(false);
        setIsRecordingRiff(false);
        setTranscribeNotice(null);
        setLoadError(null);
        setBusyLabel(null);

        const reconstructedTracks: TranscribedTrackData[] = draft.tracks.map((tr) => ({
          instrument: tr.instrument,
          raw: tr.raw,
          initialSettings: tr.settings,
        }));
        const primary =
          draft.tracks.find((t) => t.instrument === draft.activeTrack) ?? draft.tracks[0];
        const primaryBuilt = buildDraftTabFromRaw(primary.raw, primary.settings);

        const byInstrument: Stage3MultiTrackState['byInstrument'] = {};
        for (const tr of draft.tracks) {
          byInstrument[tr.instrument] = {
            settings: tr.settings,
            committedCleanup: tr.committedCleanup,
            lastSavedRevision: tr.committedCleanup?.revision ?? 0,
          };
        }
        const restoredTrackState: Stage3MultiTrackState = {
          trackOrder: draft.tracks.map((t) => t.instrument),
          activeTrack: draft.activeTrack,
          byInstrument,
        };

        setGuitarTone(draft.guitarTone);
        setRecordingMode(fullMixSupported ? draft.recordingMode : 'solo');
        setSourceInstrument(draft.activeTrack);
        setLoadedSource({
          file: null,
          fileName: draft.sourceFileName,
          sizeBytes: 0,
          durationSec: draft.sourceDurationSec,
          peaks: new Uint8Array(0),
        });
        setStage3Session({
          draftId: draft.id,
          createdAt: draft.createdAt,
          selection: draft.selection,
          initialTrackState: restoredTrackState,
          result: {
            raw: primary.raw,
            settings: primary.settings,
            tracks: reconstructedTracks,
            ...primaryBuilt,
          },
        });
        setTrimmerExpanded(false);
      };

      guardUnsavedLeave(openNow);
    },
    [cancelActiveTranscription, fullMixSupported, guardUnsavedLeave],
  );

  const handleDeleteRecentDraft = useCallback((id: string) => {
    void deleteRecentDraft(id).then((nextList) => {
      setRecentDrafts(nextList);
      if (nextList.length === 0) {
        setRecentDrawerOpen(false);
      }
    });
  }, []);

  const handleStartRecordRiff = useCallback(() => {
    setLoadError(null);
    ensurePlayAndRecordAudioSession();
    setIsRecordingRiff(true);
  }, []);

  const handleRecordedRiffFile = useCallback(
    (file: File) => {
      setIsRecordingRiff(false);
      void decodeAndSetFile(file, { fileName: file.name });
    },
    [decodeAndSetFile],
  );

  const handleLoadSampleRiff = async () => {
    if (busyLabel) return;
    const gen = ++loadGenRef.current;
    setLoadError(null);
    setBusyLabel('Loading sample riff...');

    try {
      const sampleFile = await fetchSampleRiffFile();
      if (gen !== loadGenRef.current) return;
      await decodeAndSetFile(sampleFile, {
        fileName: sampleFile.name,
        isSampleRiff: true,
      });
    } catch (err) {
      if (gen !== loadGenRef.current) return;
      setBusyLabel(null);
      if (err instanceof AudioLoadError) {
        setLoadError(err.message);
      } else {
        setLoadError(AUDIO_DECODE_ERROR_MESSAGE);
      }
    }
  };

  const handleDropzoneDragOver = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    if (!isDragOver) setIsDragOver(true);
  };

  const handleDropzoneDragLeave = (e: DragEvent<HTMLDivElement>) => {
    if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
      setIsDragOver(false);
    }
  };

  const handleDropzoneDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragOver(false);
    const file = e.dataTransfer.files?.[0];
    if (file) {
      void decodeAndSetFile(file);
    }
  };

  const resetToStage1Upload = useCallback(() => {
    loadGenRef.current += 1;
    cancelActiveTranscription();
    audioCoordinator.stopAll();
    setLoadedSource(null);
    setStage3Session(null);
    setIsRecordingRiff(false);
    setTranscribeNotice(null);
    setLoadError(null);
    setBusyLabel(null);
    setTrimmerExpanded(true);
    setCleanupStatus({ editCount: 0, hasUnsavedEdits: false });
  }, [cancelActiveTranscription]);

  const handleBackToStage1 = useCallback(() => {
    guardUnsavedLeave(resetToStage1Upload);
  }, [guardUnsavedLeave, resetToStage1Upload]);

  const handleReloadForSwUpdate = useCallback(() => {
    if (transcribeProgress) return;
    guardUnsavedLeave(() => {
      void updateServiceWorker(true);
    });
  }, [transcribeProgress, guardUnsavedLeave, updateServiceWorker]);

  const showEmptyIntro = !loadedSource && !isSongHandoff;
  const resolvedSongTitle = loadedSource?.songContext?.songTitle || songHeaderTitle;
  const isStage3Active = Boolean(loadedSource && stage3Session);
  const workspaceMaxWidthClass = isStage3Active ? 'max-w-6xl' : 'max-w-5xl';

  const trimmerSource = useMemo<LoadedAudioSource | null>(
    () => (loadedSource && loadedSource.file ? { ...loadedSource, file: loadedSource.file } : null),
    [loadedSource],
  );

  return (
    <div
      data-testid="audio-to-tab-page"
      className="print-shell-root flex h-dvh w-full flex-col overflow-hidden bg-canvas text-ink-primary"
    >
      {/* Shared Hidden Audio File Picker */}
      <input
        ref={fileInputRef}
        type="file"
        accept={ACCEPTED_AUDIO_INPUT_ACCEPT}
        onChange={handleFileInputChange}
        data-testid="audio-to-tab-file-input"
        className="hidden"
        aria-hidden="true"
        tabIndex={-1}
      />

      {/* Minimal Quiet Top Nav Bar (Desktop 56px, Mobile 52px; zero Settings, Setlists, or Sync LED) */}
      <header
        data-testid="audio-to-tab-nav"
        className="no-print shrink-0 border-b border-border-subtle bg-surface-1"
        style={{
          paddingTop: 'env(safe-area-inset-top)',
          paddingLeft: 'env(safe-area-inset-left)',
          paddingRight: 'env(safe-area-inset-right)',
        }}
      >
        <div
          className={`mx-auto flex h-[52px] w-full items-center justify-between gap-2 px-3 md:h-14 sm:px-5 ${workspaceMaxWidthClass}`}
        >
          {/* Left Navigation */}
          <div className="flex min-w-0 items-center gap-2">
            {isSongHandoff && query.fromSongId ? (
              <a
                href={`/songs/${query.fromSongId}`}
                data-testid="audio-to-tab-back-to-song"
                onClick={(e) => {
                  if (cleanupStatus.hasUnsavedEdits) {
                    e.preventDefault();
                    const songId = query.fromSongId!;
                    setPendingLeaveAction(() => () => {
                      window.location.assign(`/songs/${songId}`);
                    });
                  }
                }}
                className="inline-flex min-h-[44px] min-w-0 items-center gap-1.5 rounded-lg px-2 text-xs font-medium text-ink-secondary transition-colors hover:bg-surface-2 hover:text-ink-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent fine-md:min-h-[36px]"
              >
                <ArrowLeft className="h-4 w-4 shrink-0" aria-hidden="true" />
                {isDesktop && resolvedSongTitle ? (
                  <span className="max-w-[260px] truncate">Back to {resolvedSongTitle}</span>
                ) : (
                  <span className="whitespace-nowrap">Back to song</span>
                )}
              </a>
            ) : (
              <>
                <a
                  href="/"
                  aria-label="Whipleash"
                  onClick={(e) => {
                    if (cleanupStatus.hasUnsavedEdits) {
                      e.preventDefault();
                      setPendingLeaveAction(() => () => {
                        window.location.assign('/');
                      });
                    }
                  }}
                  className="inline-flex h-11 w-11 shrink-0 select-none items-center justify-center rounded-xl p-1.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent fine-md:h-9 fine-md:w-9 fine-md:rounded-lg fine-md:p-0.5"
                >
                  <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-surface-2">
                    <WhipleashMarkSvg className="h-5 w-5" />
                  </span>
                </a>

                {loadedSource ? (
                  <button
                    type="button"
                    data-testid="audio-to-tab-back-btn"
                    onClick={handleBackToStage1}
                    className="inline-flex min-h-[44px] min-w-[44px] select-none items-center justify-center gap-1.5 rounded-lg px-2.5 text-xs font-medium text-ink-secondary transition-colors hover:bg-surface-2 hover:text-ink-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent fine-md:min-h-[36px] fine-md:min-w-0"
                  >
                    <ArrowLeft className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    <span>Back</span>
                  </button>
                ) : (
                  <a
                    href="/library"
                    data-testid="audio-to-tab-library-link"
                    onClick={(e) => {
                      if (cleanupStatus.hasUnsavedEdits) {
                        e.preventDefault();
                        setPendingLeaveAction(() => () => {
                          window.location.assign('/library');
                        });
                      }
                    }}
                    className="inline-flex min-h-[44px] min-w-[44px] select-none items-center justify-center rounded-lg px-2.5 text-xs font-medium text-ink-secondary transition-colors hover:bg-surface-2 hover:text-ink-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent fine-md:min-h-[36px] fine-md:min-w-0"
                  >
                    Library
                  </a>
                )}
              </>
            )}
          </div>

          {/* Right Utilities: Recent (hidden when 0 drafts) + ? (Intro Modal) + 1-Frame Theme Toggle */}
          <div className="flex shrink-0 items-center gap-1.5">
            {recentDrafts.length > 0 && (
              <button
                type="button"
                data-testid="audio-to-tab-recent-btn"
                aria-expanded={recentDrawerOpen}
                onClick={() => setRecentDrawerOpen((v) => !v)}
                className="inline-flex h-11 select-none items-center justify-center gap-1.5 rounded-lg border border-border-subtle bg-surface-2 px-3 text-xs font-medium text-ink-primary transition-colors hover:border-border-strong hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent fine-md:h-9"
              >
                <span>Recent</span>
                <span
                  data-testid="audio-to-tab-recent-count"
                  className="text-ink-secondary tabular-nums"
                >
                  {recentDrafts.length}
                </span>
              </button>
            )}

            <button
              type="button"
              data-testid="audio-to-tab-help-btn"
              onClick={() => setIntroOpen(true)}
              aria-label="About Audio to Tab"
              title="About Audio to Tab"
              className="inline-flex h-11 w-11 select-none items-center justify-center rounded-lg border border-border-subtle bg-surface-2 text-ink-secondary transition-colors hover:border-border-strong hover:text-ink-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent fine-md:h-9 fine-md:w-9"
            >
              <HelpCircle className="h-4 w-4" />
            </button>

            <button
              type="button"
              data-testid="audio-to-tab-theme-btn"
              onClick={toggleTheme}
              title={
                theme === 'dark' ? 'Switch to Outdoor Light theme' : 'Switch to Dark Studio theme'
              }
              aria-label={
                theme === 'dark' ? 'Switch to Outdoor Light theme' : 'Switch to Dark Studio theme'
              }
              className="inline-flex h-11 w-11 select-none items-center justify-center rounded-lg border border-border-subtle bg-surface-2 text-ink-secondary transition-colors hover:border-border-strong hover:text-ink-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent fine-md:h-9 fine-md:w-9"
            >
              {theme === 'dark' ? (
                <Sun className="h-4 w-4 text-ink-primary" />
              ) : (
                <Moon className="h-4 w-4 text-ink-primary" />
              )}
            </button>
          </div>
        </div>
      </header>

      {/* Main Scrollable Workspace */}
      <main
        className="print-flow-root min-h-0 flex-1 overflow-y-auto"
        style={{
          paddingBottom: 'max(2.5rem, env(safe-area-inset-bottom))',
          paddingLeft: 'env(safe-area-inset-left)',
          paddingRight: 'env(safe-area-inset-right)',
        }}
      >
        <div
          className={`print-flow-root mx-auto w-full px-3 py-4 sm:px-5 sm:py-6 print:max-w-none print:p-0 ${workspaceMaxWidthClass}`}
        >
          {/* Empty-State Intro Title + 1-Line Subtitle (hidden once audio loads or on song handoff) */}
          {showEmptyIntro && (
            <div data-testid="audio-to-tab-empty-intro" className="mx-auto mb-6 max-w-3xl">
              <h1 className="text-balance text-xl font-semibold tracking-tight text-ink-primary">
                Audio to Tab
              </h1>
              <p className="mt-1 text-pretty text-sm text-ink-secondary">
                Turn a recording into a draft tab or score.
              </p>
            </div>
          )}

          {/* Inline Error Recovery Banner */}
          {loadError && (
            <div
              role="alert"
              data-testid="audio-to-tab-error"
              className={`mx-auto mb-4 rounded-lg border border-danger-border bg-danger-soft px-3.5 py-2.5 text-xs leading-relaxed text-danger ${
                loadedSource ? 'max-w-5xl' : 'max-w-3xl'
              }`}
            >
              {loadError}
            </div>
          )}

          {/* Stage 2 (Trimmer Rack) & Stage 3 (Adaptive Workbench + Expandable Inline Trimmer) */}
          {loadedSource ? (
            <div className="print-flow-root space-y-4">
              {trimmerSource && (!stage3Session || trimmerExpanded) && (
                <div className="no-print">
                  <AudioTrimmerRack
                    source={trimmerSource}
                    initialStartSec={
                      stage3Session
                        ? stage3Session.selection.startSec
                        : loadedSource.songContext
                          ? query.startSec
                          : null
                    }
                    initialEndSec={
                      stage3Session
                        ? stage3Session.selection.endSec
                        : loadedSource.songContext
                          ? query.endSec
                          : null
                    }
                    instrument={sourceInstrument}
                    fullMixStems={fullMixStems}
                    fullMixGuitarVariant={fullMixGuitarVariant}
                    fullMixBassVariant={fullMixBassVariant}
                    fullMixInstruments={fullMixInstruments}
                    guitarTone={guitarTone}
                    recordingMode={recordingMode}
                    fullMixSupported={fullMixSupported}
                    canUseHighDetail={canUseHighDetail}
                    detailLevel={detailLevel}
                    highDetailCached={highDetailCached}
                    isTranscribing={Boolean(transcribeProgress)}
                    hideSourceStrip={Boolean(stage3Session)}
                    enableSpaceShortcut={!stage3Session || trimmerExpanded}
                    onChangeInstrument={handleChangeStage2Instrument}
                    onToggleFullMixStem={handleToggleFullMixStem}
                    onChangeFullMixGuitarVariant={handleChangeFullMixGuitarVariant}
                    onChangeFullMixBassVariant={handleChangeFullMixBassVariant}
                    onChangeGuitarTone={handleChangeGuitarTone}
                    onChangeRecordingMode={handleChangeRecordingMode}
                    onChangeDetailLevel={handleChangeDetailLevel}
                    onClose={stage3Session ? () => setTrimmerExpanded(false) : undefined}
                    onRequestChangeAudio={handleRequestChangeAudioGuarded}
                    onDropNewFile={handleDropNewFileGuarded}
                    onTranscribe={handleTranscribeFromTrimmer}
                  />
                </div>
              )}

              {/* Calm Matte Progress Rack with tabular-nums percentage and >= 44px mobile Cancel */}
              {transcribeProgress && (
                <section
                  aria-label="Transcription progress"
                  aria-live="polite"
                  data-testid="transcribe-progress-rack"
                  className="rounded-xl border border-border-subtle bg-surface-1 px-4 py-3.5 sm:px-5"
                >
                  <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                    <div className="min-w-0 flex-1 space-y-2">
                      <div className="flex items-center justify-between gap-3 text-xs">
                        <span
                          data-testid="transcribe-progress-label"
                          className="font-medium text-ink-primary"
                        >
                          {transcribeProgress.phase === 'downloading'
                            ? getTranscribeDownloadingMessage({
                                instrument: transcribeInstrumentInFlight,
                                targets: transcribeTargetsInFlight,
                                missingBytes: transcribeProgress.missingBytes,
                                hasUncachedStem: transcribeProgress.hasUncachedStem,
                              })
                            : transcribeProgress.phase === 'separating'
                              ? getStemSeparatingMessage(
                                  transcribeInstrumentInFlight,
                                  transcribeTargetsInFlight,
                                )
                              : TRANSCRIBE_RUNNING_MESSAGE}
                        </span>
                        <span
                          data-testid="transcribe-progress-percent"
                          className="shrink-0 font-mono font-medium text-ink-secondary tabular-nums"
                        >
                          {Math.max(0, Math.min(100, Math.round(transcribeProgress.percent)))}%
                        </span>
                      </div>

                      <div
                        role="progressbar"
                        aria-valuemin={0}
                        aria-valuemax={100}
                        aria-valuenow={Math.max(
                          0,
                          Math.min(100, Math.round(transcribeProgress.percent)),
                        )}
                        className="h-1.5 w-full overflow-hidden rounded-full bg-surface-2"
                      >
                        <div
                          className="h-full rounded-full bg-accent-bg transition-[width] duration-150"
                          style={{
                            width: `${Math.max(
                              2,
                              Math.min(100, Math.round(transcribeProgress.percent)),
                            )}%`,
                          }}
                        />
                      </div>
                    </div>

                    <button
                      type="button"
                      data-testid="transcribe-cancel-btn"
                      onClick={cancelActiveTranscription}
                      className="inline-flex min-h-[44px] w-full shrink-0 select-none items-center justify-center rounded-lg border border-border-strong bg-surface-2 px-4 text-xs font-medium text-ink-primary transition-colors hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent sm:w-auto fine-md:min-h-[36px]"
                    >
                      Cancel
                    </button>
                  </div>
                </section>
              )}

              {/* Inline Offline / Worker-Failure Recovery Note (zero amber callout boxes) */}
              {transcribeNotice && !transcribeProgress && (
                <div
                  role={transcribeNotice.kind === 'error' ? 'alert' : 'status'}
                  data-testid={`transcribe-notice-${transcribeNotice.kind}`}
                  className={`rounded-xl border px-4 py-3 text-xs leading-relaxed ${
                    transcribeNotice.kind === 'error'
                      ? 'border-danger-border bg-danger-soft text-danger'
                      : 'border-border-subtle bg-surface-1 text-ink-secondary'
                  }`}
                >
                  {transcribeNotice.message}
                </div>
              )}

              {/* Stage 3 Adaptive Audio to Tab Workbench */}
              {stage3Session && (
                <AudioToTabWorkbench
                  source={loadedSource}
                  sessionKey={stage3Session.draftId}
                  initialTrackState={stage3Session.initialTrackState}
                  tracks={stage3Session.result.tracks}
                  guitarTone={guitarTone}
                  recordingMode={recordingMode}
                  fullMixStems={fullMixStems}
                  fullMixGuitarVariant={fullMixGuitarVariant}
                  fullMixBassVariant={fullMixBassVariant}
                  fullMixInstruments={fullMixInstruments}
                  transcribedSelection={stage3Session.selection}
                  trimmerExpanded={trimmerExpanded}
                  fromSongId={query.fromSongId}
                  onExpandTrimmer={() => setTrimmerExpanded(true)}
                  onRequestChangeAudio={handleRequestChangeAudioGuarded}
                  onRequestLoadAudio={handleRequestLoadAudioForRestoredDraft}
                  onCleanupStatusChange={setCleanupStatus}
                  onDraftSnapshotChange={handleDraftSnapshotChange}
                />
              )}
            </div>
          ) : busyLabel && isSongHandoff ? (
            <div
              data-testid="audio-to-tab-handoff-loading"
              className="mx-auto flex max-w-3xl items-center justify-center gap-2 rounded-xl border border-border-subtle bg-surface-1 px-6 py-12 text-xs text-ink-secondary"
            >
              <Loader2 className="h-4 w-4 animate-spin text-accent" />
              <span>{busyLabel}</span>
            </div>
          ) : (
            /* Stage 1: Centered max-w-3xl Empty Dropzone or In-Place Record Riff Hardware Recorder */
            <div className="mx-auto max-w-3xl">
              {isRecordingRiff ? (
                <Stage1RiffRecorder
                  onRecordedFile={handleRecordedRiffFile}
                  onCancel={() => setIsRecordingRiff(false)}
                />
              ) : (
                <div
                  data-testid="audio-to-tab-dropzone"
                  onDragOver={handleDropzoneDragOver}
                  onDragLeave={handleDropzoneDragLeave}
                  onDrop={handleDropzoneDrop}
                  className={`rounded-xl border border-dashed px-6 py-10 text-center transition-colors sm:py-12 ${
                    isDragOver
                      ? 'border-accent bg-accent-soft/40'
                      : 'border-border-strong bg-surface-1'
                  }`}
                >
                  <p className="text-balance text-sm font-semibold text-ink-primary">
                    Start with audio
                  </p>
                  <p
                    data-testid="audio-to-tab-dropzone-subline"
                    className="mx-auto mt-1.5 max-w-md text-pretty text-xs leading-relaxed text-ink-secondary"
                  >
                    Drop an audio file, choose a file, or record a riff. Supports MP3, WAV, M4A, OGG, or FLAC up to 25 MB.
                  </p>

                  <div className="mt-5 flex flex-wrap items-center justify-center gap-2">
                    <button
                      type="button"
                      data-testid="audio-to-tab-choose-file-btn"
                      disabled={Boolean(busyLabel)}
                      onClick={handleOpenFilePicker}
                      className="inline-flex min-h-[44px] select-none items-center justify-center gap-2 rounded-lg border border-border-strong bg-surface-2 px-4 py-2 text-xs font-semibold text-ink-primary transition-colors hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-50 fine-md:min-h-[36px]"
                    >
                      {busyLabel && !busyLabel.includes('sample') ? (
                        <>
                          <Loader2 className="h-3.5 w-3.5 animate-spin text-accent" />
                          <span>{busyLabel}</span>
                        </>
                      ) : (
                        <span>Choose file</span>
                      )}
                    </button>

                    <button
                      type="button"
                      data-testid="audio-to-tab-record-riff-btn"
                      disabled={Boolean(busyLabel)}
                      onClick={handleStartRecordRiff}
                      className="inline-flex min-h-[44px] select-none items-center justify-center gap-2 rounded-lg border border-border-strong bg-surface-2 px-4 py-2 text-xs font-semibold text-ink-primary transition-colors hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-50 fine-md:min-h-[36px]"
                    >
                      <span>Record riff</span>
                    </button>
                  </div>
                </div>
              )}

              {!isRecordingRiff && (
                <div className="mt-3 flex justify-center">
                  <button
                    type="button"
                    data-testid="audio-to-tab-sample-riff-btn"
                    disabled={Boolean(busyLabel)}
                    onClick={() => void handleLoadSampleRiff()}
                    className="inline-flex min-h-[44px] select-none items-center gap-1.5 rounded-md px-3 text-xs font-medium text-accent underline-offset-2 transition-opacity hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-50 fine-md:min-h-[32px]"
                  >
                    {busyLabel && busyLabel.includes('sample') ? (
                      <>
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        <span>Loading sample riff...</span>
                      </>
                    ) : (
                      <span>Or try a sample riff</span>
                    )}
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      </main>

      {/* Collapsible Recent Drafts Drawer (Desktop 300px slide-over / Mobile bottom sheet, zero Dexie) */}
      {recentDrawerOpen && (
        <RecentDraftsDrawer
          open
          drafts={recentDrafts}
          activeDraftId={stage3Session?.draftId ?? null}
          onSelectDraft={handleOpenRecentDraft}
          onDeleteDraft={handleDeleteRecentDraft}
          onClose={() => setRecentDrawerOpen(false)}
        />
      )}

      {/* First-Visit Intro Modal (reopenable anytime via ?) */}
      <AudioToTabIntroModal
        open={introOpen}
        onClose={handleCloseIntro}
        onClearedModels={handleClearedModels}
        recentDraftsCount={recentDrafts.length}
        onClearedDrafts={() => {
          setRecentDrafts([]);
          setRecentDrawerOpen(false);
        }}
      />

      {/* Unsaved Cleanup Leave Guard */}
      {pendingLeaveAction && (
        <Modal
          open
          onClose={() => setPendingLeaveAction(null)}
          title="Leave without saving?"
          size="sm"
          modalId="audio-to-tab-leave-guard"
          testId="audio-to-tab-leave-guard-modal"
          footer={
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                data-testid="leave-guard-stay-btn"
                onClick={() => setPendingLeaveAction(null)}
                className="inline-flex min-h-[44px] select-none items-center justify-center rounded-lg border border-border-subtle bg-surface-2 px-3.5 text-xs font-medium text-ink-primary transition-colors hover:bg-surface-hover fine-md:min-h-[34px]"
              >
                Stay
              </button>
              <button
                type="button"
                data-testid="leave-guard-leave-btn"
                onClick={() => {
                  const action = pendingLeaveAction;
                  setPendingLeaveAction(null);
                  action();
                }}
                className="inline-flex min-h-[44px] select-none items-center justify-center rounded-lg border border-danger-border bg-danger-soft px-3.5 text-xs font-semibold text-danger transition-colors hover:opacity-90 fine-md:min-h-[34px]"
              >
                Leave
              </button>
            </div>
          }
        >
          <p className="text-xs leading-relaxed text-ink-secondary">
            Leave without saving your draft tab?
          </p>
        </Modal>
      )}

      {/* Re-Transcribe Selection Guard when Manual Cleanup Edits Exist */}
      {pendingRetranscribePayload && (
        <Modal
          open
          onClose={() => setPendingRetranscribePayload(null)}
          title="Reset manual note edits?"
          size="sm"
          modalId="audio-to-tab-retranscribe-guard"
          testId="audio-to-tab-retranscribe-guard-modal"
          footer={
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                data-testid="retranscribe-guard-cancel-btn"
                onClick={() => setPendingRetranscribePayload(null)}
                className="inline-flex min-h-[44px] select-none items-center justify-center rounded-lg border border-border-subtle bg-surface-2 px-3.5 text-xs font-medium text-ink-primary transition-colors hover:bg-surface-hover fine-md:min-h-[34px]"
              >
                Cancel
              </button>
              <button
                type="button"
                data-testid="retranscribe-guard-continue-btn"
                onClick={() => {
                  const payload = pendingRetranscribePayload;
                  setPendingRetranscribePayload(null);
                  void handleTranscribeSelection(payload);
                }}
                className="inline-flex min-h-[44px] select-none items-center justify-center rounded-lg bg-accent-bg px-3.5 text-xs font-semibold text-accent-fg transition-colors hover:bg-accent-bg-hover fine-md:min-h-[34px]"
              >
                Continue
              </button>
            </div>
          }
        >
          <p className="text-xs leading-relaxed text-ink-secondary tabular-nums">
            Changing this will reset your {cleanupStatus.editCount} manual note{' '}
            {cleanupStatus.editCount === 1 ? 'edit' : 'edits'}. Continue?
          </p>
        </Modal>
      )}

      {/* Calm Zero-Dexie Standalone SW Update Toast (z-40 strictly below z-50 modals) */}
      <StandalonePwaUpdateToast
        open={needRefresh}
        isTranscribing={Boolean(transcribeProgress)}
        onReload={handleReloadForSwUpdate}
        onDismiss={() => setNeedRefresh(false)}
      />
    </div>
  );
}

export function AudioToTabPage() {
  return (
    <OverlayProvider>
      <AudioToTabWorkspace />
    </OverlayProvider>
  );
}

export default AudioToTabPage;
