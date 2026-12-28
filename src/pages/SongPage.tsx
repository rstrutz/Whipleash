import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ChangeEvent,
  type DragEvent,
} from 'react';
import { Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowLeft,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  Cloud,
  CloudOff,
  FileAudio,
  FileCode2,
  FileMusic,
  FileSpreadsheet,
  FileText,
  Layers,
  ListMusic,
  Mic,
  MoreHorizontal,
  Music,
  PanelLeftClose,
  PanelLeftOpen,
  Paperclip,
  Plus,
  Printer,
  Radio,
  Share2,
  StickyNote,
  Trash2,
  Tv,
  Upload,
  Video,
} from 'lucide-react';
import {
  useAllTags,
  useFolders,
  useLocalOnlySongIds,
  useSetlist,
  useSong,
  useSongs,
} from '../db/hooks';
import {
  isUnknownSongBlock,
  type InstrumentRoleId,
  type Setlist,
  type Song,
  type SongBlock,
} from '../db/schema';
import {
  addSongBlock,
  deleteSong,
  findActiveSetlistsReferencingSong,
  patchSongMetadata,
  setSongCover,
  updateFolder,
  updateSongBlock,
  updateSongTitle,
} from '../db/mutations';
import { extractBlueprintFromSong } from '../utils/folderBlueprint';
import { formatFileSize, saveMediaFile } from '../db/media';
import { LARGE_MEDIA_THRESHOLD_BYTES } from '../sync/syncMedia';
import { useLibraryFilter } from '../context/LibraryFilterContext';
import { useMusicPrefs } from '../context/MusicPrefsContext';
import {
  useOverlay,
  useRegisterBlockingModal,
  useRegisterStageHudRestore,
  useRegisterStageModeExit,
} from '../context/OverlayContext';
import { SongAudioPoolProvider } from '../context/SongAudioPoolContext';
import { SongTransposeProvider, useSongTranspose } from '../context/SongTransposeContext';
import { useSync } from '../context/SyncContext';
import { setSongLocalOnlyLocalState } from '../sync/localOnlySongs';
import { isTypingTarget } from '../config/shortcuts';
import { useAutoScroll } from '../hooks/useAutoScroll';
import { useCollapsedBlocks } from '../hooks/useCollapsedBlocks';
import { useIsDesktop, useIsLandscape, useIsWideDesktop } from '../hooks/useMediaQuery';
import { useMediaObjectUrl } from '../hooks/useMediaObjectUrl';
import { useOnlineStatus } from '../hooks/useOnlineStatus';
import { useShortcuts } from '../hooks/useShortcuts';
import { useSidebarState } from '../hooks/useSidebarState';
import { useStagePedalEngine } from '../hooks/useStagePedalEngine';
import type { BlockReaderState } from '../types/readerState';
import {
  getTextScaleAutoScrollFactor,
  readAutoScrollSpeed,
  writeAutoScrollSpeed,
} from '../utils/autoScroll';
import {
  closeDualPaneB,
  dockPopOutBlock,
  enterPopOutFullscreen,
  exitPopOutFullscreen,
  getPopOutLeftPreviewReaderKey,
  getPopOutPaneReaderKey,
  INITIAL_POPOUT_STATE,
  isSameBlockDualSplit,
  openPopOutFullscreenDirect,
  openPopOutSide,
  reconcilePopOutBlocks,
  reconcilePopOutViewport,
  resolveLeftPreviewSplitTrackIndex,
  selectDualSecondary,
  type PopOutState,
} from '../utils/popOutState';
import {
  audioCoordinator,
  resolveSpacePlaybackAction,
} from '../utils/audioCoordinator';
import { metronomeEngine } from '../utils/metronomeEngine';
import { formatUserError } from '../utils/errors';
import {
  filterAndSortLibrarySongs,
  readPopOutSplitRatio,
  writePopOutSplitRatio,
} from '../utils/libraryState';
import { readStagePedalMode, writeStagePedalMode, type StagePedalMode } from '../utils/stagePrefs';
import type { StageScrollSurface } from '../utils/stagePedal';
import {
  filterSongBlocksByInstrument,
  readSongInstrumentFilter,
  resolveEffectiveSongInstrumentFilter,
  toggleSongInstrumentRole,
  writeSongInstrumentFilter,
  type StoredSongInstrumentFilter,
} from '../utils/songInstrumentFilter';
import { wakeLockController } from '../utils/wakeLock';
import {
  computeLibraryTraversal,
  computeSetlistTraversal,
  type TraversalNeighbor,
} from '../utils/traversal';
import { DeleteSongInSetlistModal } from '../components/DeleteSongInSetlistModal';
import { ShareModal } from '../components/ShareModal';
import { SyncBanners } from '../components/sync/SyncBanners';
import { DropdownMenu, type DropdownMenuItem } from '../components/ui/DropdownMenu';
import { Modal } from '../components/ui/Modal';
import { AudioLoopUndoToast } from '../components/blocks/AudioSavedLoopsBar';
import { BlockStack } from '../components/blocks/BlockStack';
import type { ScoreTrackSummary } from '../components/blocks/ScoreViewerCore';
import { AddSongToSetlistModal } from '../components/setlists/AddSongToSetlistModal';
import { AutoScrollControls } from '../components/song/AutoScrollControls';
import { MobileMetronomeOptionsSheet } from '../components/song/MetronomeOptionsPanel';
import {
  OnlineAutoFillModal,
  type OnlineAutoFillTab,
} from '../components/song/OnlineAutoFillModal';
import { ResizableSongSidebar } from '../components/song/ResizableSongSidebar';
import { SetSongTempoModal } from '../components/song/SetSongTempoModal';
import { formatCompactSongSummary } from '../config/elementMeta';
import {
  CompactTapTempoButton,
  SongMetadataEditorBody,
  SongMetadataStrip,
} from '../components/song/SongMetadataStrip';
import { SongMetronomeSlot } from '../components/song/SongMetronomeSlot';
import { StageHud } from '../components/song/StageHud';
import { BakeTransposeUndoToast, SongTransposeTrigger } from '../components/song/SongTransposeBar';
import {
  SongSuggestionStrip,
  type PendingMetadataSuggestion,
  type PendingScoreLyricsSuggestion,
} from '../components/song/SongSuggestionStrip';
import { SongInstrumentFilterBar } from '../components/song/SongInstrumentFilterBar';
import { TemplateTabLookupBar } from '../components/song/TemplateTabLookupBar';
import { UniversalPopOut } from '../components/song/UniversalPopOut';
import { VoiceMemoModal } from '../components/song/VoiceMemoModal';
import { inferMetadataFromSongBlocks } from '../music/intakeInference';
import { filterBlankMetadataPatch } from '../utils/intake/headerMetadata';
import { fetchYouTubeMetadata } from '../utils/intake/onlineAutoFill';
import { sanitizeAndClassifyWorkspacePaste } from '../utils/intake/pasteSanitizer';
import {
  dismissTemplateLookupPending,
  getTemplateLookupPendingSnapshot,
  isTemplateLookupPending,
  subscribeTemplateLookupPending,
} from '../utils/templateLookupPending';
import {
  classifyWorkspaceFile,
  isScoreFileName,
} from '../utils/workspaceRouting';

const MULTI_PANE_MIN_WIDTH = 1440;

interface SongLocationState {
  fromLibrary?: boolean;
  orderedSongIds?: string[];
  startStage?: boolean;
}

function SongPrintHeader({
  song,
  activeGigCue,
}: {
  song: Song;
  activeGigCue?: string;
}) {
  const {
    capoFret,
    soundedKeyDisplay,
    shapeKeyDisplay,
    startingNoteDisplay,
    endingNoteDisplay,
  } = useSongTranspose();
  const meta = song.metadata;
  const effectiveCapo = capoFret > 0 ? capoFret : meta.capo && meta.capo > 0 ? meta.capo : 0;

  const bits: string[] = [];
  if (meta.tuning) bits.push(meta.tuning);
  if (meta.key) bits.push(`Key ${soundedKeyDisplay ?? meta.key}`);
  if (effectiveCapo > 0) {
    bits.push(
      capoFret > 0 && shapeKeyDisplay
        ? `Capo ${effectiveCapo} (Play ${shapeKeyDisplay})`
        : `Capo ${effectiveCapo}`,
    );
  }
  if (meta.bpm !== undefined) bits.push(`${meta.bpm} BPM`);
  if (meta.timeSignature) bits.push(meta.timeSignature);
  if (meta.duration) bits.push(meta.duration);
  if (startingNoteDisplay) bits.push(`Start: ${startingNoteDisplay}`);
  if (endingNoteDisplay) bits.push(`End: ${endingNoteDisplay}`);

  return (
    <header
      data-testid="song-print-header"
      className="hidden border-b-2 border-black pb-3 mb-4 text-black print:block"
    >
      <div className="flex items-baseline justify-between gap-4">
        <h1 className="text-2xl font-semibold tracking-tight text-black">{song.title}</h1>
        {meta.artist && <span className="text-sm font-medium text-black">{meta.artist}</span>}
      </div>
      {bits.length > 0 && (
        <p className="mt-1 text-xs font-medium text-black">{bits.join(' · ')}</p>
      )}
      {activeGigCue && (
        <p className="mt-1.5 border border-black px-2 py-1 text-xs font-semibold text-black">
          Cue: {activeGigCue}
        </p>
      )}
    </header>
  );
}

function MobileCompactSummaryLabel({
  song,
  folder,
}: {
  song: Song;
  folder: { name: string } | null;
}) {
  const { chordNotation } = useMusicPrefs();
  const { semitones, capoFret } = useSongTranspose();
  return (
    <span className="truncate">
      {formatCompactSongSummary(song, folder as never, {
        semitones,
        capoFret,
        notation: chordNotation,
      })}
    </span>
  );
}

export function SongPage() {
  const { id } = useParams<{ id: string }>();
  const [searchParams] = useSearchParams();
  const location = useLocation();
  const navigate = useNavigate();
  const isDesktop = useIsDesktop();
  const isWideDesktop = useIsWideDesktop();
  const isLandscape = useIsLandscape();
  const isOnline = useOnlineStatus();
  const { textScale, chordNotation, defaultInstrument } = useMusicPrefs();
  const { userSidebarOpen, toggleSidebar, sidebarWidth, setSidebarWidth } = useSidebarState();
  const {
    stageModeActive,
    setStageModeActive,
    showGlobalNotice,
    openImportFile,
    openTuner,
    setActiveSongContext,
    registerSongMetronomeTrigger,
    hasOpenLayer1,
  } = useOverlay();

  const fromSetlistId = searchParams.get('fromSetlist');
  const activeItemId = searchParams.get('item') ?? searchParams.get('itemId');

  const song = useSong(id);
  const activeSetlist = useSetlist(fromSetlistId ?? undefined);
  const folders = useFolders();
  const songs = useSongs();
  const localOnlySongIds = useLocalOnlySongIds();
  const allTags = useAllTags(songs);
  const {
    activeConnection,
    isConnected: isCloudConnected,
    hasRemoteSongCopy,
    removeSongFromCloudAndKeepLocal,
  } = useSync();
  const hasCloudProvider = Boolean(activeConnection);
  const isLocalOnlySong = Boolean(song && localOnlySongIds.has(song.id));

  // Template-only bottom horizontal tab lookup bar state (strictly device-local)
  const templateLookupSnapshot = useSyncExternalStore(
    subscribeTemplateLookupPending,
    getTemplateLookupPendingSnapshot,
    getTemplateLookupPendingSnapshot,
  );
  const isTemplateLookupSong = useMemo(
    () => Boolean(song && templateLookupSnapshot && isTemplateLookupPending(song.id)),
    [song, templateLookupSnapshot],
  );

  // Stage Mode & song-scoped Auto-Scroll speed (persisted per song in localStorage)
  const [stageHudHidden, setStageHudHidden] = useState(false);
  const [pedalMode, setPedalMode] = useState<StagePedalMode>(readStagePedalMode);
  const [stageAutoScrollMultiplier, setStageAutoScrollMultiplier] = useState<number>(() =>
    readAutoScrollSpeed(id),
  );
  const [mobileStageScrollBarOpen, setMobileStageScrollBarOpen] = useState(false);
  const [pedalYieldToken, setPedalYieldToken] = useState(0);
  const [storedInstrumentFilter, setStoredInstrumentFilter] =
    useState<StoredSongInstrumentFilter>(readSongInstrumentFilter);

  const handleAutoScrollMultiplierChange = useCallback(
    (next: number) => {
      const saved = writeAutoScrollSpeed(id, next);
      setStageAutoScrollMultiplier(saved);
    },
    [id],
  );

  const {
    activeFolderId,
    searchQuery,
    selectedTags,
    statusFilter,
    sortBy,
    recentSongs,
    orderedSongIds,
    markSongOpened,
  } = useLibraryFilter();

  const { isCollapsed, setCollapsed, toggleCollapsed, collapseAll, expandAll } =
    useCollapsedBlocks();

  const { url: songCoverUrl } = useMediaObjectUrl(song?.coverMediaId ?? undefined);

  // Modals & mobile sheets (conditionally mounted when open)
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);
  const [deleteAffectedSetlists, setDeleteAffectedSetlists] = useState<Setlist[] | null>(null);
  const [shareOpen, setShareOpen] = useState(false);
  const [addToSetlistOpen, setAddToSetlistOpen] = useState(false);
  const [mobileInfoSheetOpen, setMobileInfoSheetOpen] = useState(false);
  const [mobileAddSheetOpen, setMobileAddSheetOpen] = useState(false);
  const [mobileMoreSheetOpen, setMobileMoreSheetOpen] = useState(false);
  const [setTempoModalOpen, setSetTempoModalOpen] = useState(false);
  const [metronomeOptionsOpen, setMetronomeOptionsOpen] = useState(false);
  const [voiceMemoOpen, setVoiceMemoOpen] = useState(false);
  const [autoFillTab, setAutoFillTab] = useState<OnlineAutoFillTab | null>(null);
  const [localOnlyConfirmOpen, setLocalOnlyConfirmOpen] = useState(false);
  const [localOnlyBusy, setLocalOnlyBusy] = useState(false);
  const [localOnlyError, setLocalOnlyError] = useState<string | null>(null);
  const [detachingToSongId, setDetachingToSongId] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const ytPasteAbortRef = useRef<AbortController | null>(null);
  const [titleDraft, setTitleDraft] = useState('');
  const [pageError, setPageError] = useState<string | null>(null);

  // Element insertion, upload, opt-in suggestions & workspace drop state
  const [newlyAddedBlockId, setNewlyAddedBlockId] = useState<string | null>(null);
  const [uploadingLabel, setUploadingLabel] = useState<string | null>(null);
  const [explicitMetaSuggestion, setExplicitMetaSuggestion] =
    useState<PendingMetadataSuggestion | null>(null);
  const [scoreLyricsSuggestion, setScoreLyricsSuggestion] =
    useState<PendingScoreLyricsSuggestion | null>(null);
  const [dismissedInferenceSig, setDismissedInferenceSig] = useState<string | null>(null);
  const pendingCoverFileRef = useRef<File | null>(null);
  const [isDraggingWorkspaceFile, setIsDraggingWorkspaceFile] = useState(false);
  const workspaceDragDepthRef = useRef(0);
  const pdfInputRef = useRef<HTMLInputElement>(null);
  const audioInputRef = useRef<HTMLInputElement>(null);
  const scoreInputRef = useRef<HTMLInputElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const mainScrollRef = useRef<HTMLDivElement>(null);
  const popOutRootRef = useRef<HTMLDivElement>(null);
  const lastInteractedSurfaceRef = useRef<StageScrollSurface>('main');

  // Universal Pop-Out state machine & Song-scoped reader continuity
  const [popOut, setPopOut] = useState<PopOutState>(INITIAL_POPOUT_STATE);
  const [autoCollapsedByPopOut, setAutoCollapsedByPopOut] = useState(false);
  const [tabletSidebarOpen, setTabletSidebarOpen] = useState(false);
  const [stemMixPopoverOpen, setStemMixPopoverOpen] = useState(false);
  const [splitRatio, setSplitRatio] = useState<number>(readPopOutSplitRatio);
  const [sideWidthRatio, setSideWidthRatio] = useState<number>(0.5);
  const [scoreTrackCountByBlockId, setScoreTrackCountByBlockId] = useState<Record<string, number>>(
    {},
  );
  const lastInteractedBlockIdRef = useRef<string | null>(null);
  const lastMediaTargetIdRef = useRef<string | null>(null);
  const readerStateMapRef = useRef<Map<string, BlockReaderState>>(new Map());

  // Title auto-save refs
  const titleSongIdRef = useRef<string | null>(null);
  const titleDraftRef = useRef('');
  const titleSavedRef = useRef('');
  const titleTimerRef = useRef<number | null>(null);

  const flushTitle = useCallback(() => {
    if (titleTimerRef.current !== null) {
      window.clearTimeout(titleTimerRef.current);
      titleTimerRef.current = null;
    }
    const targetId = titleSongIdRef.current;
    const trimmed = titleDraftRef.current.trim();
    if (targetId && trimmed && trimmed !== titleSavedRef.current) {
      titleSavedRef.current = trimmed;
      setPageError(null);
      void updateSongTitle(targetId, trimmed).catch((err) => {
        setPageError(formatUserError(err, 'Failed to save song title.'));
      });
    }
  }, []);

  // Record song opening for local Recently Opened dashboard & sort
  useEffect(() => {
    if (song?.id) {
      markSongOpened(song.id);
    }
  }, [song?.id, markSongOpened]);

  // Reset Pop-Out, reader state map, scroll position, and audio on song navigation
  useEffect(() => {
    setPopOut(INITIAL_POPOUT_STATE);
    setAutoCollapsedByPopOut(false);
    setTabletSidebarOpen(false);
    setStemMixPopoverOpen(false);
    setPageError(null);
    setNewlyAddedBlockId(null);
    setExplicitMetaSuggestion(null);
    setScoreLyricsSuggestion(null);
    setDismissedInferenceSig(null);
    pendingCoverFileRef.current = null;
    setMobileInfoSheetOpen(false);
    setMobileAddSheetOpen(false);
    setMobileMoreSheetOpen(false);
    setSetTempoModalOpen(false);
    setMetronomeOptionsOpen(false);
    setVoiceMemoOpen(false);
    setAutoFillTab(null);
    setLocalOnlyConfirmOpen(false);
    setLocalOnlyBusy(false);
    setLocalOnlyError(null);
    setDetachingToSongId(null);
    setScoreTrackCountByBlockId({});
    ytPasteAbortRef.current?.abort();
    setStageAutoScrollMultiplier(readAutoScrollSpeed(id));
    setMobileStageScrollBarOpen(false);
    lastInteractedBlockIdRef.current = null;
    lastMediaTargetIdRef.current = null;
    readerStateMapRef.current.clear();
    if (mainScrollRef.current) {
      mainScrollRef.current.scrollTop = 0;
    }
    audioCoordinator.pauseChannel('media');
  }, [id, activeItemId]);

  // Stop metronome & exit Stage Mode if the navigated song does not exist
  useEffect(() => {
    if (song === null && !localOnlyBusy && !detachingToSongId) {
      metronomeEngine.stop();
      wakeLockController.release();
      setStageHudHidden(false);
      setStageModeActive(false);
    }
  }, [song, localOnlyBusy, detachingToSongId, setStageModeActive]);

  // Keep Metronome tempo synced across song-to-song transitions even when Stage HUD is hidden
  const lastSyncedTempoRef = useRef<{
    songId: string;
    bpm: number | undefined;
    timeSignature: string | undefined;
  } | null>(null);
  useEffect(() => {
    if (!song) return;
    const prev = lastSyncedTempoRef.current;
    if (
      prev &&
      prev.songId === song.id &&
      prev.bpm === song.metadata.bpm &&
      prev.timeSignature === song.metadata.timeSignature
    ) {
      return;
    }
    lastSyncedTempoRef.current = {
      songId: song.id,
      bpm: song.metadata.bpm,
      timeSignature: song.metadata.timeSignature,
    };
    metronomeEngine.syncSongTempo(song.metadata.bpm, song.metadata.timeSignature);
  }, [song]);

  // Publish active song tuning/instrument context for Chromatic Tuner (zero extra DB queries)
  useEffect(() => {
    if (!song) {
      setActiveSongContext(null);
      return;
    }
    setActiveSongContext({
      songId: song.id,
      title: song.title,
      tuning: song.metadata.tuning,
      instrument: song.metadata.instrument,
    });
    return () => {
      setActiveSongContext(null);
    };
  }, [song, setActiveSongContext]);

  // Route Desktop Tools -> Metronome to song-bound Metronome Options / Set Tempo while on SongPage
  useEffect(() => {
    if (!song) return;
    return registerSongMetronomeTrigger(() => {
      if (song.metadata.bpm !== undefined) {
        setMetronomeOptionsOpen(true);
      } else {
        setSetTempoModalOpen(true);
      }
    });
  }, [song, registerSongMetronomeTrigger]);

  // Keep lastMediaTargetId synchronized whenever an AudioBlock or ScoreBlock plays on 'media'
  useEffect(() => {
    return audioCoordinator.subscribe((evt) => {
      if (evt.channel === 'media' && evt.type === 'play') {
        lastMediaTargetIdRef.current = evt.id;
      }
    });
  }, []);

  // Stop both media and click channels + release Wake Lock & exit Stage Mode when leaving SongPage
  useEffect(() => {
    return () => {
      ytPasteAbortRef.current?.abort();
      audioCoordinator.stopAll();
      wakeLockController.release();
      setStageModeActive(false);
    };
  }, [setStageModeActive]);

  // Stage Mode zero-remount entry & exit handlers
  const enterStageMode = useCallback(() => {
    // Acquire Screen Wake Lock synchronously inside the user gesture
    wakeLockController.acquire();
    flushTitle();
    if (typeof document !== 'undefined' && document.activeElement instanceof HTMLElement) {
      document.activeElement.blur();
    }
    setMobileInfoSheetOpen(false);
    setMobileAddSheetOpen(false);
    setMobileMoreSheetOpen(false);
    setAddToSetlistOpen(false);
    setShareOpen(false);
    setConfirmDeleteOpen(false);
    setSetTempoModalOpen(false);
    setMetronomeOptionsOpen(false);
    setLocalOnlyConfirmOpen(false);
    setTabletSidebarOpen(false);
    setStageHudHidden(false);
    setStageModeActive(true);
  }, [flushTitle, setStageModeActive]);

  const exitStageMode = useCallback(() => {
    wakeLockController.release();
    setStageHudHidden(false);
    setStageModeActive(false);
    setSetTempoModalOpen(false);
    setMetronomeOptionsOpen(false);
    setMobileStageScrollBarOpen(false);
    if (song) {
      metronomeEngine.syncSongTempo(song.metadata.bpm, song.metadata.timeSignature);
    }
  }, [setStageModeActive, song]);

  const handleToggleStageMode = useCallback(() => {
    if (!song) return;
    if (stageModeActive) {
      exitStageMode();
    } else {
      enterStageMode();
    }
  }, [song, stageModeActive, enterStageMode, exitStageMode]);

  const handleTogglePedalMode = useCallback(() => {
    setPedalMode((prev) => writeStagePedalMode(prev === 'scroll' ? 'song' : 'scroll'));
  }, []);

  // Auto-enter Stage Mode when navigated from SetlistDetailPage [Stage] (`location.state.startStage`)
  useEffect(() => {
    const locState = location.state as SongLocationState | null;
    if (!locState?.startStage) return;
    if (!wakeLockController.getSnapshot().wanted) {
      wakeLockController.acquire();
    }
    setStageHudHidden(false);
    setStageModeActive(true);
    const { startStage: _consumed, ...restState } = locState;
    void _consumed;
    navigate(`${location.pathname}${location.search}`, {
      replace: true,
      state: Object.keys(restState).length > 0 ? restState : null,
    });
  }, [location.state, location.pathname, location.search, navigate, setStageModeActive]);

  // Exact Esc Layers #6 & #7 wired into OverlayContext 7-layer unwind stack
  useRegisterStageHudRestore(stageModeActive && stageHudHidden, () => {
    setStageHudHidden(false);
  });
  useRegisterStageModeExit(stageModeActive, exitStageMode);

  // Reader continuity helpers
  const getReaderState = useCallback(
    (blockId: string): BlockReaderState | undefined => readerStateMapRef.current.get(blockId),
    [],
  );

  const updateReaderState = useCallback((blockId: string, patch: Partial<BlockReaderState>) => {
    const existing = readerStateMapRef.current.get(blockId) ?? {};
    readerStateMapRef.current.set(blockId, { ...existing, ...patch });
  }, []);

  const handleSplitRatioChange = useCallback((next: number) => {
    const saved = writePopOutSplitRatio(next);
    setSplitRatio(saved);
  }, []);

  // Reactive edge guard if a popped-out block vanishes (e.g. remote sync delete)
  useEffect(() => {
    if (!song || popOut.mode === 'closed') return;
    const blockIds = new Set(song.blocks.map((b) => b.id));
    setPopOut((prev) => {
      const next = reconcilePopOutBlocks(prev, blockIds, isDesktop);
      if (next.mode === 'closed' && prev.mode !== 'closed') {
        setAutoCollapsedByPopOut(false);
      }
      return next;
    });
  }, [song, popOut.mode, isDesktop]);

  const clearEphemeralPaneBReaderStates = useCallback(() => {
    for (const key of Array.from(readerStateMapRef.current.keys())) {
      if (key.endsWith('::paneB')) {
        readerStateMapRef.current.delete(key);
      }
    }
  }, []);

  const clearLeftPreviewReaderStates = useCallback(() => {
    for (const key of Array.from(readerStateMapRef.current.keys())) {
      if (key.endsWith('::leftPreview')) {
        readerStateMapRef.current.delete(key);
      }
    }
  }, []);

  const handleScoreTracksLoaded = useCallback((blockId: string, tracks: ScoreTrackSummary[]) => {
    setScoreTrackCountByBlockId((prev) =>
      prev[blockId] === tracks.length ? prev : { ...prev, [blockId]: tracks.length },
    );
  }, []);

  // Auto-close tablet overlay sidebar if viewport leaves 768-1023px
  useEffect(() => {
    if (!isDesktop || isWideDesktop) {
      setTabletSidebarOpen(false);
    }
  }, [isDesktop, isWideDesktop]);

  // Collapse side-by-side Dual Split & live left preview cleanly when viewport narrows below 1024px
  const isVerticalPopOutSplit = !isDesktop && !isLandscape;
  useEffect(() => {
    if (!isWideDesktop) {
      clearEphemeralPaneBReaderStates();
      clearLeftPreviewReaderStates();
      setPopOut((prev) =>
        reconcilePopOutViewport(prev, isDesktop, false, isVerticalPopOutSplit),
      );
    }
  }, [
    isDesktop,
    isWideDesktop,
    isVerticalPopOutSplit,
    clearEphemeralPaneBReaderStates,
    clearLeftPreviewReaderStates,
  ]);

  // Pop-Out state transitions
  const handlePopOutBlock = useCallback(
    (blockId: string) => {
      setTabletSidebarOpen(false);
      lastInteractedBlockIdRef.current = blockId;
      lastInteractedSurfaceRef.current = 'popout-primary';
      clearLeftPreviewReaderStates();
      const targetBlock = song?.blocks.find((b) => b.id === blockId);
      if (targetBlock && targetBlock.type === 'score') {
        const primaryState = readerStateMapRef.current.get(blockId);
        readerStateMapRef.current.set(getPopOutLeftPreviewReaderKey(blockId), {
          ...(typeof primaryState?.scoreTrackIndex === 'number'
            ? { scoreTrackIndex: primaryState.scoreTrackIndex }
            : {}),
          ...(primaryState?.scoreViewMode ? { scoreViewMode: primaryState.scoreViewMode } : {}),
          ...(typeof primaryState?.scoreScale === 'number'
            ? { scoreScale: primaryState.scoreScale }
            : {}),
          scrollTop: 0,
        });
      }
      setPopOut((prev) => openPopOutSide(prev, blockId, isDesktop));
      if (
        isDesktop &&
        typeof window !== 'undefined' &&
        window.innerWidth >= 768 &&
        window.innerWidth < MULTI_PANE_MIN_WIDTH
      ) {
        setAutoCollapsedByPopOut(true);
      }
    },
    [isDesktop, song?.blocks, clearLeftPreviewReaderStates],
  );

  const handleOpenFullscreenBlock = useCallback(
    (blockId: string) => {
      lastInteractedBlockIdRef.current = blockId;
      lastInteractedSurfaceRef.current = 'popout-primary';
      clearLeftPreviewReaderStates();
      setAutoCollapsedByPopOut(false);
      setPopOut(openPopOutFullscreenDirect(blockId));
    },
    [clearLeftPreviewReaderStates],
  );

  const handleDockAll = useCallback(() => {
    clearEphemeralPaneBReaderStates();
    clearLeftPreviewReaderStates();
    setPopOut(INITIAL_POPOUT_STATE);
    setAutoCollapsedByPopOut(false);
    lastInteractedSurfaceRef.current = 'main';
  }, [clearEphemeralPaneBReaderStates, clearLeftPreviewReaderStates]);

  const handleDockBlock = useCallback(
    (blockId: string) => {
      readerStateMapRef.current.delete(getPopOutPaneReaderKey(blockId, 'paneB', true));
      readerStateMapRef.current.delete(getPopOutLeftPreviewReaderKey(blockId));
      setPopOut((prev) => {
        const next = dockPopOutBlock(prev, blockId, isDesktop);
        if (next.mode === 'closed') {
          setAutoCollapsedByPopOut(false);
        }
        return next;
      });
    },
    [isDesktop],
  );

  const handleFocusPoppedOut = useCallback((blockId: string) => {
    const el = document.querySelector<HTMLElement>(`[data-popout-block-id="${blockId}"]`);
    el?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }, []);

  const handleEnterFullscreen = useCallback(() => {
    clearLeftPreviewReaderStates();
    setPopOut((prev) => enterPopOutFullscreen(prev));
  }, [clearLeftPreviewReaderStates]);

  const handleExitFullscreen = useCallback(() => {
    setPopOut((prev) => {
      const next = exitPopOutFullscreen(prev, isDesktop);
      if (next.mode === 'closed') {
        setAutoCollapsedByPopOut(false);
      }
      return next;
    });
  }, [isDesktop]);

  const handleSelectPrimary = useCallback(
    (blockId: string) => {
      lastInteractedBlockIdRef.current = blockId;
      clearLeftPreviewReaderStates();
      const targetBlock = song?.blocks.find((b) => b.id === blockId);
      if (targetBlock && targetBlock.type === 'score') {
        const primaryState = readerStateMapRef.current.get(blockId);
        readerStateMapRef.current.set(getPopOutLeftPreviewReaderKey(blockId), {
          ...(typeof primaryState?.scoreTrackIndex === 'number'
            ? { scoreTrackIndex: primaryState.scoreTrackIndex }
            : {}),
          ...(primaryState?.scoreViewMode ? { scoreViewMode: primaryState.scoreViewMode } : {}),
          ...(typeof primaryState?.scoreScale === 'number'
            ? { scoreScale: primaryState.scoreScale }
            : {}),
          scrollTop: 0,
        });
      }
      setPopOut((prev) => ({ ...prev, primaryId: blockId }));
    },
    [song?.blocks, clearLeftPreviewReaderStates],
  );

  const handleSelectSecondary = useCallback(
    (blockId: string) => {
      if (!isWideDesktop && !isVerticalPopOutSplit) return;
      clearEphemeralPaneBReaderStates();
      clearLeftPreviewReaderStates();
      setPopOut((prev) => selectDualSecondary(prev, blockId, isDesktop));
    },
    [
      isDesktop,
      isWideDesktop,
      isVerticalPopOutSplit,
      clearEphemeralPaneBReaderStates,
      clearLeftPreviewReaderStates,
    ],
  );

  const handleOpenDualSameScoreTrack = useCallback(
    (
      blockId: string,
      secondaryTrackIndex: number,
      overrideVisualState?: {
        scoreViewMode?: BlockReaderState['scoreViewMode'];
        scoreScale?: number;
      },
    ) => {
      if (!isWideDesktop) return;
      const primaryState = readerStateMapRef.current.get(blockId);
      const paneBKey = getPopOutPaneReaderKey(blockId, 'paneB', true);
      const nextViewMode = overrideVisualState?.scoreViewMode ?? primaryState?.scoreViewMode;
      const nextScale =
        typeof overrideVisualState?.scoreScale === 'number'
          ? overrideVisualState.scoreScale
          : primaryState?.scoreScale;
      readerStateMapRef.current.set(paneBKey, {
        scoreTrackIndex: secondaryTrackIndex,
        ...(nextViewMode ? { scoreViewMode: nextViewMode } : {}),
        ...(typeof nextScale === 'number' ? { scoreScale: nextScale } : {}),
        scrollTop: 0,
      });
      clearLeftPreviewReaderStates();
      setPopOut((prev) =>
        selectDualSecondary(prev, blockId, isDesktop, { allowSameBlock: isWideDesktop }),
      );
    },
    [isDesktop, isWideDesktop, clearLeftPreviewReaderStates],
  );

  const handleSplitFromLeftCard = useCallback(
    (blockId: string) => {
      if (!isWideDesktop || stageModeActive || popOut.mode !== 'side' || !popOut.primaryId) return;
      if (blockId !== popOut.primaryId) {
        handleSelectSecondary(blockId);
        return;
      }
      const targetBlock = song?.blocks.find((b) => b.id === blockId);
      if (!targetBlock || isUnknownSongBlock(targetBlock) || targetBlock.type !== 'score') return;
      const trackCount = scoreTrackCountByBlockId[blockId] ?? 0;
      const primaryState = readerStateMapRef.current.get(blockId);
      const previewState = readerStateMapRef.current.get(getPopOutLeftPreviewReaderKey(blockId));
      const paneATrack = primaryState?.scoreTrackIndex ?? targetBlock.defaultTrackIndex ?? 0;
      const resolvedTrack = resolveLeftPreviewSplitTrackIndex(
        trackCount,
        paneATrack,
        previewState?.scoreTrackIndex,
      );
      if (resolvedTrack === null) return;
      handleOpenDualSameScoreTrack(blockId, resolvedTrack, {
        scoreViewMode: previewState?.scoreViewMode,
        scoreScale: previewState?.scoreScale,
      });
    },
    [
      isWideDesktop,
      stageModeActive,
      popOut.mode,
      popOut.primaryId,
      song?.blocks,
      scoreTrackCountByBlockId,
      handleSelectSecondary,
      handleOpenDualSameScoreTrack,
    ],
  );

  const handleClosePaneB = useCallback(() => {
    clearEphemeralPaneBReaderStates();
    setPopOut((prev) => {
      const next = closeDualPaneB(prev, isDesktop);
      if (next.mode === 'side' && next.primaryId) {
        const primaryBlock = song?.blocks.find((b) => b.id === next.primaryId);
        if (primaryBlock && primaryBlock.type === 'score') {
          const primaryState = readerStateMapRef.current.get(next.primaryId);
          readerStateMapRef.current.set(getPopOutLeftPreviewReaderKey(next.primaryId), {
            ...(typeof primaryState?.scoreTrackIndex === 'number'
              ? { scoreTrackIndex: primaryState.scoreTrackIndex }
              : {}),
            ...(primaryState?.scoreViewMode ? { scoreViewMode: primaryState.scoreViewMode } : {}),
            ...(typeof primaryState?.scoreScale === 'number'
              ? { scoreScale: primaryState.scoreScale }
              : {}),
            scrollTop: 0,
          });
        }
      }
      return next;
    });
  }, [isDesktop, song?.blocks, clearEphemeralPaneBReaderStates]);

  const handleSwapPanes = useCallback(() => {
    setPopOut((prev) => (prev.mode === 'dual' ? { ...prev, swapped: !prev.swapped } : prev));
  }, []);

  const handleBlockDeleted = useCallback(
    (deleted: SongBlock) => {
      readerStateMapRef.current.delete(deleted.id);
      readerStateMapRef.current.delete(getPopOutPaneReaderKey(deleted.id, 'paneB', true));
      readerStateMapRef.current.delete(getPopOutLeftPreviewReaderKey(deleted.id));
      setScoreTrackCountByBlockId((prev) => {
        if (!(deleted.id in prev)) return prev;
        const next = { ...prev };
        delete next[deleted.id];
        return next;
      });
      if (lastInteractedBlockIdRef.current === deleted.id) {
        lastInteractedBlockIdRef.current = null;
      }
      if (
        lastMediaTargetIdRef.current === deleted.id ||
        lastMediaTargetIdRef.current === `${deleted.id}::paneB`
      ) {
        lastMediaTargetIdRef.current = null;
      }
      handleDockBlock(deleted.id);
    },
    [handleDockBlock],
  );

  const handleInteractBlock = useCallback(
    (blockId: string) => {
      lastInteractedBlockIdRef.current = blockId;
      const target = song?.blocks.find((b) => b.id === blockId);
      if (target && (target.type === 'audio' || target.type === 'score')) {
        lastMediaTargetIdRef.current = blockId;
      }
    },
    [song],
  );

  const handleSidebarToggleClick = useCallback(() => {
    if (!isWideDesktop) {
      setTabletSidebarOpen((prev) => !prev);
      return;
    }
    if (autoCollapsedByPopOut) {
      setAutoCollapsedByPopOut(false);
    } else {
      toggleSidebar();
    }
  }, [isWideDesktop, autoCollapsedByPopOut, toggleSidebar]);

  const effectiveInstrumentFilter = useMemo(
    () => resolveEffectiveSongInstrumentFilter(song?.blocks ?? [], storedInstrumentFilter),
    [song?.blocks, storedInstrumentFilter],
  );

  const visibleBlocks = useMemo(
    () => (song ? filterSongBlocksByInstrument(song.blocks, effectiveInstrumentFilter) : []),
    [song, effectiveInstrumentFilter],
  );

  const popOutAvailableBlocks = useMemo(() => {
    if (!song) return [];
    if (popOut.mode === 'closed') return visibleBlocks;
    const visibleIdSet = new Set(visibleBlocks.map((b) => b.id));
    const openIds = new Set<string>();
    if (popOut.primaryId) openIds.add(popOut.primaryId);
    if (popOut.mode === 'dual' && popOut.secondaryId) openIds.add(popOut.secondaryId);
    const hasHiddenOpen = Array.from(openIds).some((openId) => !visibleIdSet.has(openId));
    if (!hasHiddenOpen) return visibleBlocks;
    return song.blocks.filter((b) => visibleIdSet.has(b.id) || openIds.has(b.id));
  }, [song, visibleBlocks, popOut]);

  const handleSelectAllInstruments = useCallback(() => {
    setStoredInstrumentFilter((prev) =>
      writeSongInstrumentFilter({ roles: [], hideUntagged: prev.hideUntagged }),
    );
  }, []);

  const handleToggleInstrumentFilterRole = useCallback(
    (role: InstrumentRoleId) => {
      setStoredInstrumentFilter((prev) =>
        writeSongInstrumentFilter(
          toggleSongInstrumentRole(prev, effectiveInstrumentFilter.activeRoles, role),
        ),
      );
    },
    [effectiveInstrumentFilter.activeRoles],
  );

  const handleToggleHideUntagged = useCallback(() => {
    setStoredInstrumentFilter((prev) =>
      writeSongInstrumentFilter({
        roles: effectiveInstrumentFilter.activeRoles,
        hideUntagged: !prev.hideUntagged,
      }),
    );
  }, [effectiveInstrumentFilter.activeRoles]);

  // Shortcut `P`: Toggle Side Pop-Out (last-interacted visible -> top visible element)
  const handleTogglePopOutShortcut = useCallback(() => {
    if (!song || song.blocks.length === 0) return;
    if (popOut.mode !== 'closed') {
      handleDockAll();
      return;
    }
    const candidates = visibleBlocks.length > 0 ? visibleBlocks : song.blocks;
    const lastId = lastInteractedBlockIdRef.current;
    const preferred =
      (lastId ? candidates.find((b) => b.id === lastId) : undefined) ?? candidates[0];
    if (preferred) {
      handlePopOutBlock(preferred.id);
    }
  }, [song, visibleBlocks, popOut.mode, handleDockAll, handlePopOutBlock]);

  // Traversal honoring Setlist order or whipleash:libraryContext
  const activeSongMap = useMemo(() => {
    const map = new Map<string, Song>();
    for (const s of songs ?? []) map.set(s.id, s);
    return map;
  }, [songs]);

  const libraryOrderedSongs = useMemo(() => {
    const allActive = songs ?? [];
    const liveFiltered = filterAndSortLibrarySongs(allActive, {
      activeFolderId,
      searchQuery,
      selectedTags,
      status: statusFilter,
      sort: sortBy,
      recentSongs,
    });

    if (liveFiltered.length > 0 && id && liveFiltered.some((s) => s.id === id)) {
      return liveFiltered;
    }

    const state = location.state as SongLocationState | null;
    const candidateIds =
      state?.orderedSongIds && state.orderedSongIds.length > 0
        ? state.orderedSongIds
        : orderedSongIds;

    if (candidateIds.length > 0) {
      const resolved = candidateIds
        .map((songId) => activeSongMap.get(songId))
        .filter((s): s is Song => Boolean(s && s.deletedAt === null));
      if (resolved.length > 0) return resolved;
    }

    return liveFiltered;
  }, [
    songs,
    activeFolderId,
    searchQuery,
    selectedTags,
    statusFilter,
    sortBy,
    recentSongs,
    id,
    location.state,
    orderedSongIds,
    activeSongMap,
  ]);

  const traversal = useMemo(() => {
    if (!id) return null;
    if (activeSetlist) {
      return computeSetlistTraversal(activeSetlist, activeSongMap, id, activeItemId);
    }
    const activeFolder =
      activeFolderId !== 'all' && activeFolderId !== 'unfiled'
        ? folders.find((f) => f.id === activeFolderId)
        : null;
    const label =
      activeFolderId === 'unfiled' ? 'Unfiled' : activeFolder ? activeFolder.name : 'Library';
    return computeLibraryTraversal(libraryOrderedSongs, id, label, '/library');
  }, [
    id,
    activeSetlist,
    activeSongMap,
    activeItemId,
    activeFolderId,
    folders,
    libraryOrderedSongs,
  ]);

  // Resolve synced SetlistItem.note gig cue for active occurrence (duplicate-safe via itemId)
  const activeGigCue = useMemo(() => {
    if (!activeSetlist || !id) return undefined;
    if (activeItemId) {
      const exact = activeSetlist.items.find(
        (it) => it.type === 'song' && it.id === activeItemId,
      );
      if (exact && exact.type === 'song' && exact.note) {
        return exact.note;
      }
    }
    const first = activeSetlist.items.find((it) => it.type === 'song' && it.songId === id);
    return first && first.type === 'song' && first.note ? first.note : undefined;
  }, [activeSetlist, id, activeItemId]);

  const isDesktopNonFullscreenDual =
    isDesktop && popOut.mode === 'dual' && !popOut.isFullscreen;
  const isPopOutFullscreenOverlay =
    popOut.mode !== 'closed' && (popOut.isFullscreen || !isDesktop);
  const mainStageAutoScrollEnabled =
    stageModeActive && !isDesktopNonFullscreenDual && !isPopOutFullscreenOverlay;

  const getMainScrollElement = useCallback(() => mainScrollRef.current, []);

  const stageAutoScroll = useAutoScroll({
    enabled: mainStageAutoScrollEnabled,
    duration: song?.metadata.duration,
    getScrollElement: getMainScrollElement,
    multiplier: stageAutoScrollMultiplier,
    onMultiplierChange: handleAutoScrollMultiplierChange,
    contentScale: getTextScaleAutoScrollFactor(textScale),
    stageModeActive,
    resetKey: `${id ?? ''}:${activeItemId ?? ''}`,
  });

  const navigateBack = useCallback(() => {
    flushTitle();
    audioCoordinator.stopAll();
    wakeLockController.release();
    stageAutoScroll.pause();
    setMobileStageScrollBarOpen(false);
    setStageHudHidden(false);
    setStageModeActive(false);
    setPopOut(INITIAL_POPOUT_STATE);
    setAutoCollapsedByPopOut(false);
    navigate(traversal?.backTo ?? '/library');
  }, [flushTitle, navigate, traversal, setStageModeActive, stageAutoScroll]);

  const navigateToNeighbor = useCallback(
    (neighbor: TraversalNeighbor | null | undefined) => {
      if (!neighbor) return;
      flushTitle();
      audioCoordinator.pauseChannel('media');
      stageAutoScroll.pause();
      setMobileStageScrollBarOpen(false);
      setPopOut(INITIAL_POPOUT_STATE);
      setAutoCollapsedByPopOut(false);
      lastInteractedSurfaceRef.current = 'main';
      navigate(neighbor.to);
    },
    [flushTitle, navigate, stageAutoScroll],
  );

  const handleToggleMobileStageAutoScroll = useCallback(() => {
    setMobileStageScrollBarOpen(true);
    stageAutoScroll.toggle();
  }, [stageAutoScroll]);

  const handlePedalYieldAutoScroll = useCallback(() => {
    stageAutoScroll.yieldToManualInput();
    setPedalYieldToken((prev) => prev + 1);
  }, [stageAutoScroll]);

  // 3-Profile Bluetooth Pedal Engine (active inside Stage Mode)
  useStagePedalEngine({
    stageModeActive,
    pedalMode,
    popOut,
    isDesktop,
    lastInteractedSurfaceRef,
    mainScrollRef,
    popOutRootRef,
    onPrevSong: () => navigateToNeighbor(traversal?.prev),
    onNextSong: () => navigateToNeighbor(traversal?.next),
    onPedalAction: handlePedalYieldAutoScroll,
  });

  // Shortcut `M`: Toggle Song-Native Metronome (or open SetSongTempoModal if BPM unset)
  const handleToggleMetronomeShortcut = useCallback(() => {
    if (!song) return;
    const snap = metronomeEngine.getSnapshot();
    if (snap.isPlaying) {
      metronomeEngine.stop();
      return;
    }
    if (song.metadata.bpm !== undefined) {
      const startBpm = stageModeActive ? snap.bpm : song.metadata.bpm;
      const startSig = stageModeActive ? snap.timeSignature : song.metadata.timeSignature;
      void metronomeEngine.start(startBpm, startSig);
    } else {
      setSetTempoModalOpen(true);
    }
  }, [song, stageModeActive]);

  // Shortcut `Space`: Deterministic 5-Step Media Playback Resolver (returns false on Step 5 to preserve scroll)
  const handleTogglePlaybackShortcut = useCallback((): boolean => {
    if (!song) return false;
    const rawLastTarget = lastMediaTargetIdRef.current;
    const normalizedLastTarget = rawLastTarget?.endsWith('::paneB')
      ? rawLastTarget.slice(0, -'::paneB'.length)
      : rawLastTarget;
    const resolution = resolveSpacePlaybackAction({
      activeMediaId: audioCoordinator.getActiveId('media'),
      popOut,
      lastTargetId: normalizedLastTarget,
      blocks: popOutAvailableBlocks,
    });

    if (resolution.action === 'noop') {
      return false;
    }

    if (resolution.action === 'pause') {
      audioCoordinator.pause(resolution.targetId);
      return true;
    }

    // Step 2 / 3 / 4: toggle target AudioBlock or ScoreBlock (including Stage 2 lazy init)
    lastMediaTargetIdRef.current = resolution.targetId;
    const toggled = audioCoordinator.toggle(resolution.targetId);
    if (!toggled && isCollapsed(resolution.targetId)) {
      // If a ScoreBlock was collapsed and thus unmounted, expand it so the user sees it immediately
      setCollapsed(resolution.targetId, false);
    }
    return true;
  }, [song, popOut, popOutAvailableBlocks, isCollapsed, setCollapsed]);

  // Frozen V2 Song Workspace shortcuts (`N` and `S` retired!)
  useShortcuts({
    PREV_SONG: () => navigateToNeighbor(traversal?.prev),
    NEXT_SONG: () => navigateToNeighbor(traversal?.next),
    TOGGLE_SIDEBAR: () => {
      if (isDesktop && !stageModeActive) {
        handleSidebarToggleClick();
      }
    },
    COLLAPSE_ALL_BLOCKS: () => {
      if (song) collapseAll(visibleBlocks.map((b) => b.id));
    },
    EXPAND_ALL_BLOCKS: () => {
      if (song) expandAll(visibleBlocks.map((b) => b.id));
    },
    TOGGLE_POP_OUT: handleTogglePopOutShortcut,
    TOGGLE_METRONOME: handleToggleMetronomeShortcut,
    TOGGLE_STAGE_MODE: handleToggleStageMode,
    TOGGLE_PLAYBACK: handleTogglePlaybackShortcut,
  });

  // Title sync & unmount flush
  useEffect(() => {
    if (!song) return;
    if (titleSongIdRef.current !== song.id) {
      flushTitle();
      titleSongIdRef.current = song.id;
      titleDraftRef.current = song.title;
      titleSavedRef.current = song.title;
      setTitleDraft(song.title);
    } else if (
      titleDraftRef.current === titleSavedRef.current &&
      song.title !== titleSavedRef.current
    ) {
      titleDraftRef.current = song.title;
      titleSavedRef.current = song.title;
      setTitleDraft(song.title);
    }
  }, [song, flushTitle]);

  useEffect(() => {
    const onVis = () => {
      if (document.visibilityState === 'hidden') flushTitle();
    };
    const onPageHide = () => flushTitle();
    const onBeforeUnload = () => flushTitle();
    document.addEventListener('visibilitychange', onVis);
    window.addEventListener('pagehide', onPageHide);
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => {
      document.removeEventListener('visibilitychange', onVis);
      window.removeEventListener('pagehide', onPageHide);
      window.removeEventListener('beforeunload', onBeforeUnload);
      flushTitle();
    };
  }, [flushTitle]);

  const handleTitleChange = (next: string) => {
    titleDraftRef.current = next;
    setTitleDraft(next);
    if (titleTimerRef.current !== null) {
      window.clearTimeout(titleTimerRef.current);
    }
    titleTimerRef.current = window.setTimeout(() => {
      flushTitle();
    }, 400);
  };

  // Top-of-Stack Element Insertion (always index 0 + smooth scroll to top + auto-focus)
  const focusTopAfterInsert = useCallback(
    (blockId: string) => {
      // Keep newly added untagged elements immediately visible if Hide untagged was active
      if (effectiveInstrumentFilter.isFiltering && effectiveInstrumentFilter.hideUntagged) {
        setStoredInstrumentFilter(
          writeSongInstrumentFilter({
            roles: effectiveInstrumentFilter.activeRoles,
            hideUntagged: false,
          }),
        );
      }
      setCollapsed(blockId, false);
      setNewlyAddedBlockId(blockId);
      lastInteractedBlockIdRef.current = blockId;
      window.requestAnimationFrame(() => {
        mainScrollRef.current?.scrollTo({ top: 0, behavior: 'smooth' });
      });
    },
    [
      effectiveInstrumentFilter.isFiltering,
      effectiveInstrumentFilter.hideUntagged,
      effectiveInstrumentFilter.activeRoles,
      setCollapsed,
    ],
  );

  const handleAddInlineElement = async (
    type: 'lyrics' | 'chords' | 'tab' | 'notes' | 'youtube',
  ) => {
    if (!song) return;
    setPageError(null);
    setMobileAddSheetOpen(false);
    try {
      const created =
        type === 'youtube'
          ? await addSongBlock(song.id, { type: 'youtube', title: '', url: '' })
          : type === 'chords'
            ? await addSongBlock(song.id, { type: 'chords', title: '', sections: [] })
            : await addSongBlock(song.id, { type, title: '', content: '' });
      focusTopAfterInsert(created.id);
    } catch (err) {
      setPageError(formatUserError(err, 'Failed to add element.'));
    }
  };

  const attachFileAsBlock = useCallback(
    async (type: 'pdf' | 'audio' | 'score' | 'file', file: File) => {
      if (!song) return;
      if (type === 'score' && !isScoreFileName(file.name)) {
        setPageError(
          `“${file.name}” isn't a supported Guitar Pro (.gp/.gpx/.gp3–.gp5), PowerTab (.ptb), or score (.mxl/.musicxml) file.`,
        );
        return;
      }

      setPageError(null);
      setUploadingLabel(`Saving ${file.name}…`);
      try {
        const meta = await saveMediaFile(file);

        let defaultTrackIndex: number | undefined;
        let harvestedScoreMeta: Partial<Song['metadata']> | null = null;
        let harvestedScoreLyrics: string | undefined;

        if (type === 'score') {
          try {
            const [buf, { harvestScoreBytes }] = await Promise.all([
              file.arrayBuffer(),
              import('../utils/intake/scoreHarvest'),
            ]);
            const harvest = await harvestScoreBytes(
              new Uint8Array(buf),
              file.name,
              defaultInstrument,
            );
            defaultTrackIndex = harvest.defaultTrackIndex;
            harvestedScoreMeta = harvest.metadata;
            harvestedScoreLyrics = harvest.embeddedLyrics;
          } catch {
            // Harvest is strictly best-effort and never blocks attaching the score
          }
        }

        const created =
          type === 'pdf'
            ? await addSongBlock(song.id, {
                type: 'pdf',
                title: meta.name,
                mediaId: meta.mediaId,
                fileName: meta.name,
              })
            : type === 'score'
              ? await addSongBlock(song.id, {
                  type: 'score',
                  title: meta.name,
                  mediaId: meta.mediaId,
                  fileName: meta.name,
                  ...(defaultTrackIndex !== undefined ? { defaultTrackIndex } : {}),
                })
              : await addSongBlock(song.id, {
                  type,
                  title: meta.name,
                  mediaId: meta.mediaId,
                  fileName: meta.name,
                  mimeType: meta.mimeType,
                });
        focusTopAfterInsert(created.id);

        if (type === 'score') {
          if (harvestedScoreMeta && Object.keys(harvestedScoreMeta).length > 0) {
            pendingCoverFileRef.current = null;
            setExplicitMetaSuggestion({
              id: crypto.randomUUID(),
              sourceLabel: 'From score',
              patch: harvestedScoreMeta,
            });
          }
          if (harvestedScoreLyrics) {
            setScoreLyricsSuggestion({
              id: crypto.randomUUID(),
              sourceLabel: file.name,
              lyrics: harvestedScoreLyrics,
            });
          }
        } else if (type === 'audio') {
          if (file.size > LARGE_MEDIA_THRESHOLD_BYTES) {
            showGlobalNotice(
              'success',
              `Added ${file.name} (${formatFileSize(file.size)}). Tip: Converting large tracks to M4A or MP3 keeps offline storage and cloud sync fast.`,
            );
          }
          void Promise.all([file.arrayBuffer(), import('../utils/intake/audioTags')])
            .then(([buf, { readAudioTags }]) => {
              const tags = readAudioTags(buf);
              let coverFile: File | null = null;
              if (tags.embeddedCover && !song.coverMediaId) {
                const rawCopy = new Uint8Array(tags.embeddedCover.data.byteLength);
                rawCopy.set(tags.embeddedCover.data);
                coverFile = new File([rawCopy], 'cover.jpg', {
                  type: tags.embeddedCover.mimeType,
                });
              }
              if (Object.keys(tags.metadata).length > 0 || coverFile) {
                pendingCoverFileRef.current = coverFile;
                setExplicitMetaSuggestion({
                  id: crypto.randomUUID(),
                  sourceLabel: 'From audio',
                  patch: tags.metadata,
                  includeCover: Boolean(coverFile),
                });
              }
            })
            .catch(() => {});
        } else if (type === 'pdf') {
          void Promise.all([file.arrayBuffer(), import('../utils/intake/pdfHeaderScan')])
            .then(([buf, { scanPdfPageOneHeader }]) =>
              scanPdfPageOneHeader(new Uint8Array(buf), chordNotation),
            )
            .then((pdfMeta) => {
              if (Object.keys(pdfMeta).length > 0) {
                pendingCoverFileRef.current = null;
                setExplicitMetaSuggestion({
                  id: crypto.randomUUID(),
                  sourceLabel: 'From PDF',
                  patch: pdfMeta,
                });
              }
            })
            .catch(() => {});
        }
      } catch (err) {
        setPageError(formatUserError(err, 'Failed to save file to local storage.'));
      } finally {
        setUploadingLabel(null);
      }
    },
    [song, focusTopAfterInsert, showGlobalNotice, defaultInstrument, chordNotation],
  );

  const handleElementFileUpload = async (
    type: 'pdf' | 'audio' | 'score' | 'file',
    e: ChangeEvent<HTMLInputElement>,
  ) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !song) return;
    await attachFileAsBlock(type, file);
  };

  const routeWorkspaceFiles = useCallback(
    async (files: File[]) => {
      if (!song || files.length === 0) return;
      for (const file of files) {
        const kind = classifyWorkspaceFile(file);
        if (kind === 'bundle') {
          openImportFile(file, song.folderId);
          return;
        }
        await attachFileAsBlock(kind, file);
      }
    },
    [song, openImportFile, attachFileAsBlock],
  );

  const handleWorkspaceDragEnter = (e: DragEvent) => {
    if (stageModeActive) return;
    if (!Array.from(e.dataTransfer?.types ?? []).includes('Files')) return;
    e.preventDefault();
    workspaceDragDepthRef.current += 1;
    setIsDraggingWorkspaceFile(true);
  };

  const handleWorkspaceDragOver = (e: DragEvent) => {
    if (stageModeActive) return;
    if (!Array.from(e.dataTransfer?.types ?? []).includes('Files')) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
  };

  const handleWorkspaceDragLeave = (e: DragEvent) => {
    if (stageModeActive) return;
    if (!Array.from(e.dataTransfer?.types ?? []).includes('Files')) return;
    e.preventDefault();
    workspaceDragDepthRef.current = Math.max(0, workspaceDragDepthRef.current - 1);
    if (workspaceDragDepthRef.current === 0) {
      setIsDraggingWorkspaceFile(false);
    }
  };

  const handleWorkspaceDrop = (e: DragEvent) => {
    if (stageModeActive) return;
    if (!Array.from(e.dataTransfer?.types ?? []).includes('Files')) return;
    e.preventDefault();
    workspaceDragDepthRef.current = 0;
    setIsDraggingWorkspaceFile(false);
    const files = Array.from(e.dataTransfer.files ?? []);
    if (files.length > 0) {
      void routeWorkspaceFiles(files);
    }
  };

  // Guarded global Site-Aware Paste Sanitizer:
  // Strict no-op in Stage Mode, when ANY modal/popover is open, or inside any typing target.
  useEffect(() => {
    if (!song || stageModeActive) return;
    const onPaste = (e: ClipboardEvent) => {
      if (hasOpenLayer1) return;
      if (isTypingTarget(document.activeElement) || isTypingTarget(e.target)) return;

      const files = Array.from(e.clipboardData?.files ?? []);
      if (files.length > 0) {
        e.preventDefault();
        void routeWorkspaceFiles(files);
        return;
      }

      const text = e.clipboardData?.getData('text/plain') ?? '';
      const routed = sanitizeAndClassifyWorkspacePaste(text, chordNotation);
      if (!routed) return;

      e.preventDefault();
      setPageError(null);

      const createPromise =
        routed.kind === 'youtube'
          ? addSongBlock(song.id, {
              type: 'youtube',
              title: '',
              url: routed.url,
              ...(routed.startSeconds > 0 ? { startSeconds: routed.startSeconds } : {}),
            })
          : routed.kind === 'chords'
            ? addSongBlock(song.id, {
                type: 'chords',
                title: '',
                sections: routed.sections,
              })
            : addSongBlock(song.id, {
                type: routed.kind,
                title: '',
                content: routed.content,
              });

      const labelMap: Record<typeof routed.kind, string> = {
        youtube: 'YouTube',
        tab: 'ASCII Tab',
        chords: 'Chords',
        lyrics: 'Lyrics',
        notes: 'Notes',
      };

      void createPromise
        .then((created) => {
          focusTopAfterInsert(created.id);
          showGlobalNotice('success', `Pasted as ${labelMap[routed.kind]}.`);
          if (Object.keys(routed.peeledMetadata).length > 0) {
            pendingCoverFileRef.current = null;
            setExplicitMetaSuggestion({
              id: crypto.randomUUID(),
              sourceLabel: 'From pasted text',
              patch: routed.peeledMetadata,
            });
          }
          if (routed.kind === 'youtube' && isOnline) {
            ytPasteAbortRef.current?.abort();
            const controller = new AbortController();
            ytPasteAbortRef.current = controller;
            const targetSongId = song.id;
            const songHasArtist = Boolean(song.metadata.artist);
            void fetchYouTubeMetadata(routed.url, { signal: controller.signal })
              .then(async (meta) => {
                if (!meta || controller.signal.aborted) return;
                await updateSongBlock(targetSongId, created.id, { title: meta.title });
                if (!songHasArtist && meta.authorName && !controller.signal.aborted) {
                  pendingCoverFileRef.current = null;
                  setExplicitMetaSuggestion({
                    id: crypto.randomUUID(),
                    sourceLabel: 'From YouTube',
                    patch: { artist: meta.authorName },
                  });
                }
              })
              .catch(() => {});
          }
        })
        .catch((err) => {
          setPageError(formatUserError(err, 'Failed to paste element.'));
        });
    };

    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [
    song,
    stageModeActive,
    hasOpenLayer1,
    chordNotation,
    isOnline,
    routeWorkspaceFiles,
    focusTopAfterInsert,
    showGlobalNotice,
  ]);

  const handleRequestDeleteSong = async () => {
    if (!song) return;
    setPageError(null);
    try {
      const referencing = await findActiveSetlistsReferencingSong(song.id);
      if (referencing.length > 0) {
        setDeleteAffectedSetlists(referencing);
      } else {
        setConfirmDeleteOpen(true);
      }
    } catch (err) {
      setPageError(formatUserError(err, 'Failed to check setlist references.'));
    }
  };

  const handleDeleteSong = async () => {
    if (!song || deleting) return;
    setDeleting(true);
    setPageError(null);
    try {
      audioCoordinator.stopAll();
      setPopOut(INITIAL_POPOUT_STATE);
      setAutoCollapsedByPopOut(false);
      await deleteSong(song.id);
      setConfirmDeleteOpen(false);
      navigate(traversal?.backTo ?? '/library', { replace: true });
    } catch (err) {
      setPageError(formatUserError(err, 'Failed to move song to Bin.'));
      setConfirmDeleteOpen(false);
    } finally {
      setDeleting(false);
    }
  };

  const currentFolder =
    song?.folderId ? folders.find((f) => f.id === song.folderId) ?? null : null;

  // Quiet live opt-in inference from existing chords/tab blocks when no explicit paste/file suggestion is active
  const blockInferredSuggestion = useMemo<PendingMetadataSuggestion | null>(() => {
    if (!song || stageModeActive || explicitMetaSuggestion) return null;
    const inferred = inferMetadataFromSongBlocks(song.blocks);
    const blankOnly = filterBlankMetadataPatch(inferred, song.metadata);
    if (Object.keys(blankOnly).length === 0) return null;
    const sig = JSON.stringify(blankOnly);
    if (dismissedInferenceSig === sig) return null;
    return {
      id: `inferred:${sig}`,
      sourceLabel: 'Suggested',
      patch: blankOnly,
    };
  }, [song, stageModeActive, explicitMetaSuggestion, dismissedInferenceSig]);

  const activeMetadataSuggestion = explicitMetaSuggestion ?? blockInferredSuggestion;

  const handleApplyMetadataSuggestion = useCallback(
    async (suggestion: PendingMetadataSuggestion) => {
      if (!song) return;
      setPageError(null);
      try {
        if (Object.keys(suggestion.patch).length > 0) {
          await patchSongMetadata(song.id, suggestion.patch);
        }
        if (suggestion.includeCover && pendingCoverFileRef.current && !song.coverMediaId) {
          const coverFile = pendingCoverFileRef.current;
          pendingCoverFileRef.current = null;
          await setSongCover(song.id, coverFile);
        }
        setExplicitMetaSuggestion(null);
        showGlobalNotice('success', 'Applied to song info.');
      } catch (err) {
        setPageError(formatUserError(err, 'Failed to apply song info.'));
      }
    },
    [song, showGlobalNotice],
  );

  const handleDismissMetadataSuggestion = useCallback(() => {
    if (explicitMetaSuggestion) {
      pendingCoverFileRef.current = null;
      setExplicitMetaSuggestion(null);
    } else if (blockInferredSuggestion) {
      setDismissedInferenceSig(blockInferredSuggestion.id.replace(/^inferred:/, ''));
    }
  }, [explicitMetaSuggestion, blockInferredSuggestion]);

  const handleExtractScoreLyrics = useCallback(
    async (suggestion: PendingScoreLyricsSuggestion) => {
      if (!song) return;
      setPageError(null);
      try {
        const created = await addSongBlock(song.id, {
          type: 'lyrics',
          title: 'Lyrics',
          content: suggestion.lyrics,
        });
        setScoreLyricsSuggestion(null);
        focusTopAfterInsert(created.id);
        showGlobalNotice('success', 'Extracted lyrics from score.');
      } catch (err) {
        setPageError(formatUserError(err, 'Failed to extract lyrics from score.'));
      }
    },
    [song, focusTopAfterInsert, showGlobalNotice],
  );
  const allTagSuggestions = allTags.map((t) => t.label);
  const showDockedSidebar =
    isWideDesktop && userSidebarOpen && !autoCollapsedByPopOut && !stageModeActive;
  const showTabletSidebarOverlay =
    isDesktop && !isWideDesktop && tabletSidebarOpen && !stageModeActive;
  const isSidebarVisible = showDockedSidebar || showTabletSidebarOverlay;

  useRegisterBlockingModal(
    'tablet-song-sidebar-drawer',
    showTabletSidebarOverlay,
    () => setTabletSidebarOpen(false),
  );

  const poppedOutBlockIds = useMemo(() => {
    const set = new Set<string>();
    if (popOut.mode !== 'closed') {
      if (popOut.primaryId) set.add(popOut.primaryId);
      if (popOut.mode === 'dual' && popOut.secondaryId) set.add(popOut.secondaryId);
    }
    return set;
  }, [popOut]);

  const sideReaderOpen =
    isDesktop && !stageModeActive && popOut.mode === 'side' && !popOut.isFullscreen;

  const livePreviewBlockId = useMemo(() => {
    if (!sideReaderOpen || !isWideDesktop || !popOut.primaryId || !song) return null;
    const primary = song.blocks.find((b) => b.id === popOut.primaryId);
    if (!primary || primary.type !== 'score') return null;
    return (scoreTrackCountByBlockId[primary.id] ?? 0) >= 2 ? primary.id : null;
  }, [sideReaderOpen, isWideDesktop, popOut.primaryId, song, scoreTrackCountByBlockId]);

  const getPopOutPaneLabel = useCallback(
    (blockId: string): string | null => {
      if (popOut.mode === 'closed') return null;
      if (popOut.mode === 'dual') {
        if (isSameBlockDualSplit(popOut) && popOut.primaryId === blockId) {
          return 'Pane A & B';
        }
        if (popOut.primaryId === blockId) return 'Pane A';
        if (popOut.secondaryId === blockId) return 'Pane B';
      }
      if (popOut.primaryId === blockId) {
        return popOut.isFullscreen ? 'Full Screen' : 'Side Reader';
      }
      return null;
    },
    [popOut],
  );

  const positionLabel =
    traversal && traversal.currentIndex >= 0 && traversal.total > 0
      ? `${traversal.currentIndex + 1} / ${traversal.total}`
      : null;

  // Desktop + Add Element Dropdown Items (Primary + Secondary groups)
  const addElementDropdownItems: DropdownMenuItem[] = [
    {
      id: 'add-lyrics',
      sectionLabel: 'Primary',
      label: 'Lyrics',
      description: 'ChordPro verses, inline chords & cues',
      icon: <FileText className="h-3.5 w-3.5 text-ink-secondary" />,
      onSelect: () => void handleAddInlineElement('lyrics'),
      testId: 'add-element-lyrics',
    },
    {
      id: 'add-chords',
      label: 'Chords',
      description: 'Tactile 2×6 chromatic chord builder',
      icon: <Music className="h-3.5 w-3.5 text-ink-secondary" />,
      onSelect: () => void handleAddInlineElement('chords'),
      testId: 'add-element-chords',
    },
    {
      id: 'add-tab',
      label: 'ASCII Tab',
      description: 'Monospace guitar/bass tablature',
      icon: <FileCode2 className="h-3.5 w-3.5 text-ink-secondary" />,
      onSelect: () => void handleAddInlineElement('tab'),
      testId: 'add-element-tab',
    },
    {
      id: 'add-score',
      label: 'Score',
      description: 'Interactive Guitar Pro & PowerTab viewer',
      icon: <FileMusic className="h-3.5 w-3.5 text-ink-secondary" />,
      onSelect: () => scoreInputRef.current?.click(),
      testId: 'add-element-score',
    },
    {
      id: 'add-pdf',
      label: 'PDF Chart',
      description: 'Offline sheet music & chord charts',
      icon: <FileSpreadsheet className="h-3.5 w-3.5 text-ink-secondary" />,
      onSelect: () => pdfInputRef.current?.click(),
      testId: 'add-element-pdf',
    },
    {
      id: 'add-audio',
      label: 'Practice Audio',
      description: 'Pitch-locked speed & A–B loop track',
      icon: <FileAudio className="h-3.5 w-3.5 text-ink-secondary" />,
      onSelect: () => audioInputRef.current?.click(),
      testId: 'add-element-audio',
    },
    {
      id: 'add-record-audio',
      label: 'Record audio',
      description: 'Record a voice memo or rehearsal take',
      icon: <Mic className="h-3.5 w-3.5 text-ink-secondary" />,
      onSelect: () => setVoiceMemoOpen(true),
      testId: 'add-element-record-audio',
    },
    {
      id: 'add-notes',
      sectionLabel: 'Secondary',
      separatorBefore: true,
      label: 'Notes',
      description: 'Rehearsal cues, gear, & arrangement notes',
      icon: <StickyNote className="h-3.5 w-3.5 text-ink-secondary" />,
      onSelect: () => void handleAddInlineElement('notes'),
      testId: 'add-element-notes',
    },
    {
      id: 'add-youtube',
      label: 'YouTube',
      description: 'Reference video with optional start time',
      icon: <Video className="h-3.5 w-3.5 text-ink-secondary" />,
      onSelect: () => void handleAddInlineElement('youtube'),
      testId: 'add-element-youtube',
    },
    {
      id: 'add-file',
      label: 'Image / File',
      description: 'Photos, pedalboard shots, or attachments',
      icon: <Paperclip className="h-3.5 w-3.5 text-ink-secondary" />,
      onSelect: () => fileInputRef.current?.click(),
      testId: 'add-element-file',
    },
  ];

  const songBlueprint = useMemo(
    () => (song && song.folderId ? extractBlueprintFromSong(song) : null),
    [song],
  );
  const currentSongFolder = useMemo(
    () => (song?.folderId ? folders.find((f) => f.id === song.folderId) ?? null : null),
    [song?.folderId, folders],
  );

  const handleUseSongAsFolderDefault = async () => {
    if (!song || !currentSongFolder || !songBlueprint) return;
    try {
      await updateFolder(currentSongFolder.id, { defaultBlueprint: songBlueprint });
      showGlobalNotice('success', `Saved layout as default for “${currentSongFolder.name}”.`);
    } catch (err) {
      showGlobalNotice('error', formatUserError(err, 'Failed to save folder default.'));
    }
  };

  const handleToggleSongCloudSync = async () => {
    if (!song || !hasCloudProvider || localOnlyBusy) return;
    setPageError(null);
    if (isLocalOnlySong) {
      try {
        await setSongLocalOnlyLocalState(song.id, false);
        showGlobalNotice('success', 'Cloud sync turned on for this song.');
      } catch (err) {
        setPageError(formatUserError(err, 'Failed to update cloud sync setting.'));
      }
      return;
    }

    try {
      const existsInCloud = await hasRemoteSongCopy(song.id);
      if (existsInCloud) {
        setLocalOnlyError(null);
        setLocalOnlyConfirmOpen(true);
        return;
      }
      await setSongLocalOnlyLocalState(song.id, true);
      showGlobalNotice('success', 'Set to Local only for this device.');
    } catch (err) {
      setPageError(formatUserError(err, 'Failed to update cloud sync setting.'));
    }
  };

  const handleStopSyncingOnThisDevice = async () => {
    if (!song || localOnlyBusy) return;
    setLocalOnlyBusy(true);
    setLocalOnlyError(null);
    try {
      await setSongLocalOnlyLocalState(song.id, true);
      setLocalOnlyConfirmOpen(false);
      showGlobalNotice('success', 'Stopped syncing on this device. Cloud copy left alone.');
    } catch (err) {
      setLocalOnlyError(formatUserError(err, 'Could not update cloud sync setting.'));
    } finally {
      setLocalOnlyBusy(false);
    }
  };

  const handleRemoveCloudCopyAndKeepLocal = async () => {
    if (!song || localOnlyBusy) return;
    flushTitle();
    const oldSongId = song.id;
    setLocalOnlyBusy(true);
    setLocalOnlyError(null);
    try {
      const res = await removeSongFromCloudAndKeepLocal(oldSongId);
      if (res.status === 'removed' && res.newSongId) {
        setDetachingToSongId(res.newSongId);
        setLocalOnlyConfirmOpen(false);
        const locState = location.state as SongLocationState | null;
        const nextLocState: SongLocationState | null = locState
          ? {
              ...locState,
              ...(locState.orderedSongIds
                ? {
                    orderedSongIds: locState.orderedSongIds.map((sid) =>
                      sid === oldSongId ? res.newSongId! : sid,
                    ),
                  }
                : {}),
            }
          : null;
        navigate(`/songs/${res.newSongId}${location.search}`, {
          replace: true,
          state: nextLocState,
        });
        showGlobalNotice('success', 'Removed from cloud. Kept on this device only.');
      } else {
        setLocalOnlyError(res.errorMessage ?? 'Could not remove the cloud copy right now.');
      }
    } catch (err) {
      setLocalOnlyError(formatUserError(err, 'Could not remove the cloud copy right now.'));
    } finally {
      setLocalOnlyBusy(false);
    }
  };

  // Desktop [...] Song Overflow Dropdown Items
  const desktopMoreItems: DropdownMenuItem[] = song
    ? [
        {
          id: 'collapse-all',
          label: 'Collapse All Elements ([)',
          icon: <ChevronsDownUp className="h-3.5 w-3.5 text-ink-secondary" />,
          disabled: visibleBlocks.length === 0,
          onSelect: () => collapseAll(visibleBlocks.map((b) => b.id)),
        },
        {
          id: 'expand-all',
          label: 'Expand All Elements (])',
          icon: <ChevronsUpDown className="h-3.5 w-3.5 text-ink-secondary" />,
          disabled: visibleBlocks.length === 0,
          onSelect: () => expandAll(visibleBlocks.map((b) => b.id)),
        },
        {
          id: 'add-to-setlist',
          label: 'Add to Setlist',
          icon: <ListMusic className="h-3.5 w-3.5 text-ink-secondary" />,
          separatorBefore: true,
          onSelect: () => setAddToSetlistOpen(true),
        },
        ...(currentSongFolder && songBlueprint
          ? [
              {
                id: 'use-as-folder-default',
                label: 'Use layout as folder default',
                icon: <Layers className="h-3.5 w-3.5 text-ink-secondary" />,
                onSelect: () => void handleUseSongAsFolderDefault(),
                testId: 'song-use-folder-default-btn',
              },
            ]
          : []),
        ...(hasCloudProvider
          ? [
              {
                id: 'toggle-cloud-sync',
                label: 'Sync to cloud',
                description: isLocalOnlySong ? 'Off · Local only' : 'On · Syncing with cloud',
                icon: isLocalOnlySong ? (
                  <CloudOff className="h-3.5 w-3.5 text-ink-secondary" />
                ) : (
                  <Cloud className="h-3.5 w-3.5 text-ink-secondary" />
                ),
                onSelect: () => void handleToggleSongCloudSync(),
                testId: 'song-cloud-sync-toggle',
              },
            ]
          : []),
        {
          id: 'print-song',
          label: 'Print Song Sheet',
          icon: <Printer className="h-3.5 w-3.5 text-ink-secondary" />,
          onSelect: () => window.print(),
          testId: 'song-print-btn',
        },
        {
          id: 'delete-song',
          label: 'Move Song to Bin',
          icon: <Trash2 className="h-3.5 w-3.5" />,
          danger: true,
          separatorBefore: true,
          onSelect: () => void handleRequestDeleteSong(),
          testId: 'song-delete-btn',
        },
      ]
    : [];

  const stageTopOffsetPx =
    stageModeActive && !stageHudHidden ? (isDesktop ? 48 : 52) : 0;

  return (
    <div
      data-stage-mode={String(stageModeActive)}
      className="print-flow-root flex h-full w-full overflow-hidden bg-canvas text-ink-primary"
    >
      {showDockedSidebar && id && (
        <ResizableSongSidebar
          activeSongId={id}
          activeSetlist={activeSetlist ?? null}
          activeItemId={activeItemId}
          width={sidebarWidth}
          onResize={setSidebarWidth}
        />
      )}

      {showTabletSidebarOverlay && id && (
        <div
          data-testid="tablet-song-sidebar-backdrop"
          className="no-print fixed inset-0 z-50 flex bg-scrim"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) {
              setTabletSidebarOpen(false);
            }
          }}
        >
          <ResizableSongSidebar
            activeSongId={id}
            activeSetlist={activeSetlist ?? null}
            activeItemId={activeItemId}
            width={sidebarWidth}
            onResize={setSidebarWidth}
            variant="overlay"
            onClose={() => setTabletSidebarOpen(false)}
          />
        </div>
      )}

      <div
        onDragEnter={handleWorkspaceDragEnter}
        onDragOver={handleWorkspaceDragOver}
        onDragLeave={handleWorkspaceDragLeave}
        onDrop={handleWorkspaceDrop}
        className="print-flow-root relative flex min-w-0 flex-1 flex-col overflow-hidden bg-canvas"
      >
        {song === undefined || (song === null && (localOnlyBusy || detachingToSongId !== null)) ? (
          <div className="flex flex-1 items-center justify-center text-xs text-ink-secondary">
            Loading song…
          </div>
        ) : song === null ? (
          <div className="flex flex-1 flex-col items-center justify-center px-6 text-center">
            <p className="text-sm font-semibold text-ink-primary">Song not found</p>
            <p className="mt-1 text-xs text-ink-secondary">
              This song may have been deleted or moved.
            </p>
            <Link
              to={traversal?.backTo ?? '/library'}
              className="mt-4 inline-flex items-center gap-1.5 rounded-lg border border-border-subtle bg-surface-1 px-3 py-1.5 text-xs font-medium text-ink-primary hover:bg-surface-2"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              Back to {traversal?.backLabel ?? 'Library'}
            </Link>
          </div>
        ) : (
          <SongAudioPoolProvider
            key={song.id}
            song={song}
            itemId={activeItemId}
            songCoverUrl={songCoverUrl}
            onStemPopoverOpenChange={setStemMixPopoverOpen}
          >
            <SongTransposeProvider song={song} itemId={activeItemId}>
              {/* Hidden Element File Pickers (permissive score accept on mobile touch devices) */}
              <input
                ref={pdfInputRef}
                type="file"
                accept=".pdf,application/pdf"
                onChange={(e) => void handleElementFileUpload('pdf', e)}
                className="hidden"
                aria-hidden="true"
                tabIndex={-1}
              />
              <input
                ref={audioInputRef}
                type="file"
                accept=".m4a,.mp3,.wav,.ogg,.flac,.aac,audio/*"
                onChange={(e) => void handleElementFileUpload('audio', e)}
                className="hidden"
                aria-hidden="true"
                tabIndex={-1}
              />
              <input
                ref={scoreInputRef}
                type="file"
                accept={isDesktop ? '.gp,.gp3,.gp4,.gp5,.gpx,.ptb,.musicxml,.mxl,.xml' : undefined}
                onChange={(e) => void handleElementFileUpload('score', e)}
                className="hidden"
                aria-hidden="true"
                tabIndex={-1}
              />
              <input
                ref={fileInputRef}
                type="file"
                onChange={(e) => void handleElementFileUpload('file', e)}
                className="hidden"
                aria-hidden="true"
                tabIndex={-1}
              />

            {/* HEADER SLOT: Pinned Stage HUD OR Desktop/Mobile Song Header (Fixed JSX slot -> zero remount) */}
            {stageModeActive ? (
              <StageHud
                song={song}
                isDesktop={isDesktop}
                hudHidden={stageHudHidden}
                onHideHud={() => setStageHudHidden(true)}
                onShowHud={() => setStageHudHidden(false)}
                onExitStage={exitStageMode}
                traversal={traversal}
                onNavigateNeighbor={navigateToNeighbor}
                activeGigCue={activeGigCue}
                pedalMode={pedalMode}
                onTogglePedalMode={handleTogglePedalMode}
                metronomeOptionsOpen={metronomeOptionsOpen}
                onOpenMetronomeOptions={() => setMetronomeOptionsOpen(true)}
                onCloseMetronomeOptions={() => setMetronomeOptionsOpen(false)}
                onRequestSetTempo={() => setSetTempoModalOpen(true)}
                autoScroll={stageAutoScroll}
                mobileScrollBarOpen={mobileStageScrollBarOpen}
                onToggleMobileAutoScroll={handleToggleMobileStageAutoScroll}
              />
            ) : isDesktop ? (
              <header
                data-testid="desktop-song-header"
                className="no-print shrink-0 border-b border-border-subtle bg-surface-1"
              >
                <div className="flex min-h-[48px] items-center justify-between gap-2 px-3 md:px-4">
                  {/* Left: Sidebar Toggle (B) + Back + Optional Cover Thumb + Editable Title */}
                  <div className="flex min-w-0 flex-1 items-center gap-1.5">
                    <button
                      type="button"
                      data-testid="desktop-sidebar-toggle-btn"
                      onClick={handleSidebarToggleClick}
                      aria-expanded={isSidebarVisible}
                      title={
                        isSidebarVisible
                          ? 'Hide song list sidebar (B)'
                          : 'Show song list sidebar (B)'
                      }
                      aria-label={
                        isSidebarVisible
                          ? 'Hide song list sidebar'
                          : 'Show song list sidebar'
                      }
                      className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-md text-ink-secondary transition-colors hover:bg-surface-2 hover:text-ink-primary fine-md:h-8 fine-md:w-8"
                    >
                      {isSidebarVisible ? (
                        <PanelLeftClose className="h-4 w-4" />
                      ) : (
                        <PanelLeftOpen className="h-4 w-4" />
                      )}
                    </button>

                    <button
                      type="button"
                      onClick={navigateBack}
                      aria-label={`Back to ${traversal?.backLabel ?? 'Library'}`}
                      title={`Back to ${traversal?.backLabel ?? 'Library'}`}
                      className="inline-flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center gap-1 rounded-md px-2 py-1.5 text-xs font-medium text-ink-secondary transition-colors hover:bg-surface-2 hover:text-ink-primary fine-md:min-h-0 fine-md:min-w-0"
                    >
                      <ArrowLeft className="h-3.5 w-3.5" />
                      <span className="hidden lg:inline">Back</span>
                    </button>

                    {songCoverUrl && (
                      <span className="relative h-7 w-7 shrink-0 overflow-hidden rounded-md bg-surface-2">
                        <img
                          src={songCoverUrl}
                          alt=""
                          aria-hidden="true"
                          className="h-full w-full object-cover"
                        />
                        <span
                          aria-hidden="true"
                          className="pointer-events-none absolute inset-0 rounded-[inherit] ring-1 ring-inset ring-white/10 light:ring-black/10"
                        />
                      </span>
                    )}

                    <input
                      type="text"
                      value={titleDraft}
                      onChange={(e) => handleTitleChange(e.target.value)}
                      onBlur={() => {
                        if (!titleDraft.trim()) {
                          setTitleDraft(song.title);
                          titleDraftRef.current = song.title;
                        } else {
                          flushTitle();
                        }
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.currentTarget.blur();
                        }
                      }}
                      aria-label="Song title"
                      className="min-h-[44px] min-w-0 flex-1 truncate rounded-md bg-transparent px-1.5 py-1 text-sm font-semibold text-ink-primary transition-colors hover:bg-surface-2/60 focus:bg-canvas focus:outline-none focus:ring-1 focus:ring-accent fine-md:min-h-[28px]"
                    />
                  </div>

                  {/* Right: + Add Element + Metronome Slot + Share + Stage Slot + Prev/Next + ... */}
                  <div className="flex shrink-0 items-center gap-1.5">
                    <DropdownMenu
                      align="right"
                      menuLabel="Add element"
                      menuWidthClass="w-64"
                      menuTestId="desktop-add-element-menu"
                      items={addElementDropdownItems}
                      trigger={({ toggle, ariaProps }) => (
                        <button
                          type="button"
                          data-testid="desktop-add-element-btn"
                          onClick={toggle}
                          {...ariaProps}
                          className={`inline-flex h-11 items-center gap-1 rounded-md px-2.5 text-xs font-semibold transition-colors fine-md:h-8 ${
                            stemMixPopoverOpen
                              ? 'border border-border-subtle bg-surface-2 text-ink-primary hover:bg-surface-hover'
                              : 'bg-accent-bg text-accent-fg hover:bg-accent-bg-hover'
                          }`}
                        >
                          <Plus className="h-3.5 w-3.5 stroke-[2.5]" />
                          <span>
                            Add<span className="hidden lg:inline"> Element</span>
                          </span>
                        </button>
                      )}
                    />

                    {/* Song-Native Metronome Slot (M) */}
                    <SongMetronomeSlot
                      song={song}
                      isDesktop
                      optionsOpen={metronomeOptionsOpen}
                      onOpenOptions={() => setMetronomeOptionsOpen(true)}
                      onCloseOptions={() => setMetronomeOptionsOpen(false)}
                      onRequestSetTempo={() => setSetTempoModalOpen(true)}
                    />

                    <button
                      type="button"
                      data-testid="song-share-btn"
                      onClick={() => setShareOpen(true)}
                      title="Share song (.whipleash)"
                      aria-label="Share song"
                      className="inline-flex h-11 w-11 items-center justify-center rounded-md border border-border-subtle bg-surface-2 text-ink-secondary transition-colors hover:border-accent-border hover:text-accent fine-md:h-8 fine-md:w-8"
                    >
                      <Share2 className="h-3.5 w-3.5" />
                    </button>

                    {/* In-Place Stage Mode Trigger (G) */}
                    <button
                      type="button"
                      data-testid="song-stage-slot"
                      onClick={enterStageMode}
                      title="Enter Stage Mode (G)"
                      aria-label="Enter Stage Mode"
                      className="inline-flex h-11 w-11 items-center justify-center rounded-md border border-border-subtle bg-surface-2 text-ink-secondary transition-colors hover:border-accent-border hover:text-accent fine-md:h-8 fine-md:w-8"
                    >
                      <Tv className="h-4 w-4" />
                    </button>

                    {traversal && traversal.total > 0 && (
                      <div
                        role="group"
                        aria-label="Song traversal"
                        className="flex shrink-0 items-center gap-0.5 rounded-lg border border-border-subtle bg-canvas p-0.5"
                      >
                        <button
                          type="button"
                          disabled={!traversal.prev}
                          onClick={() => navigateToNeighbor(traversal.prev)}
                          title={
                            traversal.prev
                              ? `Previous: ${traversal.prev.title} (Shift+←)`
                              : 'No previous song'
                          }
                          aria-label="Previous song"
                          className="inline-flex h-11 min-w-[44px] select-none items-center justify-center gap-0.5 rounded-md px-1.5 text-xs font-medium text-ink-secondary transition-colors hover:bg-surface-2 hover:text-ink-primary disabled:cursor-not-allowed disabled:opacity-35 fine-md:h-7 fine-md:min-w-0"
                        >
                          <ChevronLeft className="h-3.5 w-3.5" />
                          <span className="hidden lg:inline">Prev</span>
                        </button>

                        {positionLabel && (
                          <span
                            data-testid="traversal-position"
                            className="hidden px-1 text-[11px] font-medium text-ink-secondary tabular-nums lg:inline"
                          >
                            {positionLabel}
                          </span>
                        )}

                        <button
                          type="button"
                          disabled={!traversal.next}
                          onClick={() => navigateToNeighbor(traversal.next)}
                          title={
                            traversal.next
                              ? `Next: ${traversal.next.title} (Shift+→)`
                              : 'No next song'
                          }
                          aria-label="Next song"
                          className="inline-flex h-11 min-w-[44px] select-none items-center justify-center gap-0.5 rounded-md px-1.5 text-xs font-medium text-ink-secondary transition-colors hover:bg-surface-2 hover:text-ink-primary disabled:cursor-not-allowed disabled:opacity-35 fine-md:h-7 fine-md:min-w-0"
                        >
                          <span className="hidden lg:inline">Next</span>
                          <ChevronRight className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    )}

                    <DropdownMenu
                      align="right"
                      menuLabel="More song actions"
                      menuTestId="desktop-song-more-menu"
                      items={desktopMoreItems}
                      trigger={({ toggle, ariaProps }) => (
                        <button
                          type="button"
                          data-testid="desktop-song-more-btn"
                          onClick={toggle}
                          aria-label="More song actions"
                          title="More song actions"
                          {...ariaProps}
                          className="inline-flex h-11 w-11 items-center justify-center rounded-md border border-border-subtle bg-surface-2 text-ink-secondary transition-colors hover:bg-surface-hover hover:text-ink-primary fine-md:h-8 fine-md:w-8"
                        >
                          <MoreHorizontal className="h-4 w-4" />
                        </button>
                      )}
                    />
                  </div>
                </div>

                {pageError && (
                  <div
                    role="alert"
                    className="border-t border-danger-border bg-danger-soft px-4 py-2 text-xs text-danger"
                  >
                    {pageError}
                  </div>
                )}
              </header>
            ) : (
              /* SLIM MOBILE SONG HEADER (< 768px, ~96px total + safe-area-inset-top) */
              <>
                <header
                  data-testid="mobile-song-header"
                  className="no-print shrink-0 border-b border-border-subtle bg-surface-1"
                  style={{
                    paddingTop: 'env(safe-area-inset-top)',
                    paddingLeft: 'env(safe-area-inset-left)',
                    paddingRight: 'env(safe-area-inset-right)',
                  }}
                >
                  {/* Row 1 (52px): [<- Back] [Title] [Metronome slot] [Share] [...] */}
                  <div className="flex h-[52px] items-center gap-0.5 px-1.5">
                    <button
                      type="button"
                      data-testid="mobile-song-back-btn"
                      onClick={navigateBack}
                      aria-label={`Back to ${traversal?.backLabel ?? 'Library'}`}
                      className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-ink-primary transition-colors hover:bg-surface-2"
                    >
                      <ArrowLeft className="h-5 w-5" />
                    </button>

                    <input
                      type="text"
                      value={titleDraft}
                      onChange={(e) => handleTitleChange(e.target.value)}
                      onBlur={() => {
                        if (!titleDraft.trim()) {
                          setTitleDraft(song.title);
                          titleDraftRef.current = song.title;
                        } else {
                          flushTitle();
                        }
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') e.currentTarget.blur();
                      }}
                      aria-label="Song title"
                      className="min-h-[44px] min-w-0 flex-1 truncate rounded-md bg-transparent px-1.5 py-1 text-base font-semibold text-ink-primary focus:bg-canvas focus:outline-none focus:ring-1 focus:ring-accent fine-md:min-h-[28px]"
                    />

                    <SongMetronomeSlot
                      song={song}
                      isDesktop={false}
                      optionsOpen={metronomeOptionsOpen}
                      onOpenOptions={() => setMetronomeOptionsOpen(true)}
                      onCloseOptions={() => setMetronomeOptionsOpen(false)}
                      onRequestSetTempo={() => setSetTempoModalOpen(true)}
                    />

                    <button
                      type="button"
                      data-testid="song-share-btn"
                      onClick={() => setShareOpen(true)}
                      aria-label="Share song"
                      className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-ink-secondary transition-colors hover:bg-surface-2 hover:text-accent"
                    >
                      <Share2 className="h-5 w-5" />
                    </button>

                    <button
                      type="button"
                      data-testid="mobile-song-more-btn"
                      onClick={() => setMobileMoreSheetOpen(true)}
                      aria-label="More song actions"
                      className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-ink-secondary transition-colors hover:bg-surface-2 hover:text-ink-primary"
                    >
                      <MoreHorizontal className="h-5 w-5" />
                    </button>
                  </div>

                  {/* Row 2 (44px, EVERY target >= 44x44px, zero horizontal overflow at 375px) */}
                  <div
                    data-testid="mobile-song-row2"
                    className="flex h-11 items-center gap-1 border-t border-border-subtle/70 bg-canvas/50 px-1.5"
                  >
                    <button
                      type="button"
                      data-testid="mobile-song-info-btn"
                      onClick={() => setMobileInfoSheetOpen(true)}
                      className="flex h-11 min-w-0 flex-1 items-center justify-between gap-1 rounded-lg px-2 text-left text-xs font-medium text-ink-secondary transition-colors hover:bg-surface-2 hover:text-ink-primary"
                    >
                      <MobileCompactSummaryLabel song={song} folder={currentFolder} />
                      <ChevronDown className="h-3.5 w-3.5 shrink-0 text-ink-muted" />
                    </button>

                    <button
                      type="button"
                      data-testid="mobile-add-element-btn"
                      onClick={() => setMobileAddSheetOpen(true)}
                      aria-label="Add element"
                      className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-lg bg-accent-bg text-accent-fg transition-colors hover:bg-accent-bg-hover"
                    >
                      <Plus className="h-5 w-5 stroke-[2.5]" />
                    </button>

                    <button
                      type="button"
                      data-testid="mobile-stage-slot"
                      onClick={enterStageMode}
                      aria-label="Enter Stage Mode"
                      className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-ink-secondary transition-colors hover:bg-surface-2 hover:text-accent"
                    >
                      <Tv className="h-5 w-5" />
                    </button>

                    {/* Flush 44x44 Prev/Next Traversal Pair (88px total) */}
                    <div
                      role="group"
                      aria-label="Song traversal"
                      className="flex shrink-0 items-center"
                    >
                      <button
                        type="button"
                        disabled={!traversal?.prev}
                        onClick={() => navigateToNeighbor(traversal?.prev)}
                        aria-label="Previous song"
                        className="inline-flex h-11 w-11 select-none items-center justify-center rounded-l-lg text-ink-primary transition-colors hover:bg-surface-2 disabled:opacity-30"
                      >
                        <ChevronLeft className="h-5 w-5" />
                      </button>
                      <button
                        type="button"
                        disabled={!traversal?.next}
                        onClick={() => navigateToNeighbor(traversal?.next)}
                        aria-label="Next song"
                        className="inline-flex h-11 w-11 select-none items-center justify-center rounded-r-lg text-ink-primary transition-colors hover:bg-surface-2 disabled:opacity-30"
                      >
                        <ChevronRight className="h-5 w-5" />
                      </button>
                    </div>
                  </div>

                  {pageError && (
                    <div
                      role="alert"
                      className="border-t border-danger-border bg-danger-soft px-3 py-2 text-xs text-danger"
                    >
                      {pageError}
                    </div>
                  )}
                </header>

                {/* Safe-Area SyncBanners directly below Slim Mobile Header */}
                <SyncBanners />
              </>
            )}

            {/* Main Song Workspace + Universal Pop-Out */}
            <div className="print-flow-root flex min-h-0 flex-1 overflow-hidden">
              {!isDesktopNonFullscreenDual && (
                <div
                  ref={mainScrollRef}
                  data-stage-scroll-surface="true"
                  onPointerDownCapture={() => {
                    lastInteractedSurfaceRef.current = 'main';
                  }}
                  onFocusCapture={() => {
                    lastInteractedSurfaceRef.current = 'main';
                  }}
                  className="print-flow-root min-h-0 min-w-0 flex-1 overflow-y-auto"
                  style={{
                    paddingBottom:
                      isTemplateLookupSong && !stageModeActive && popOut.mode === 'closed'
                        ? 'calc(5.5rem + env(safe-area-inset-bottom))'
                        : 'calc(2.5rem + env(safe-area-inset-bottom))',
                  }}
                >
                  <SongPrintHeader song={song} activeGigCue={activeGigCue} />

                  {!stageModeActive && (
                    <div className="no-print">
                      {isDesktop ? (
                        <SongMetadataStrip
                          song={song}
                          folders={folders}
                          allTagSuggestions={allTagSuggestions}
                          showCloudSyncToggle={hasCloudProvider}
                          isLocalOnly={isLocalOnlySong}
                          cloudSyncBusy={localOnlyBusy}
                          onToggleCloudSync={() => void handleToggleSongCloudSync()}
                          onOpenMetronomeOptions={() => setMetronomeOptionsOpen(true)}
                          onOpenAutoFill={(tab) => setAutoFillTab(tab)}
                        />
                      ) : (
                        <div className="flex items-center justify-between gap-2 border-b border-border-subtle bg-surface-1/50 px-3 py-1.5">
                          <div className="flex min-w-0 items-center gap-2">
                            <SongTransposeTrigger compact align="left" />
                            {hasCloudProvider && isLocalOnlySong && (
                              <span
                                data-testid="mobile-song-local-only-indicator"
                                title="Local only"
                                className="inline-flex min-w-0 items-center gap-1 truncate text-[11px] font-medium text-ink-muted"
                              >
                                <CloudOff className="h-3 w-3 shrink-0 text-ink-muted" aria-hidden="true" />
                                <span className="truncate">Local only</span>
                              </span>
                            )}
                          </div>
                          <CompactTapTempoButton
                            songId={song.id}
                            compact
                            testId="mobile-strip-tap-tempo-btn"
                          />
                        </div>
                      )}
                    </div>
                  )}

                  {(!stageModeActive || !stageHudHidden) && (
                    <SongInstrumentFilterBar
                      filter={effectiveInstrumentFilter}
                      onSelectAll={handleSelectAllInstruments}
                      onToggleRole={handleToggleInstrumentFilterRole}
                      onToggleHideUntagged={handleToggleHideUntagged}
                    />
                  )}

                  {!stageModeActive && (
                    <SongSuggestionStrip
                      songMetadata={song.metadata}
                      hasCover={Boolean(song.coverMediaId)}
                      notation={chordNotation}
                      metadataSuggestion={activeMetadataSuggestion}
                      scoreLyricsSuggestion={scoreLyricsSuggestion}
                      onApplyMetadata={(s) => void handleApplyMetadataSuggestion(s)}
                      onDismissMetadata={handleDismissMetadataSuggestion}
                      onExtractScoreLyrics={(s) => void handleExtractScoreLyrics(s)}
                      onDismissScoreLyrics={() => setScoreLyricsSuggestion(null)}
                    />
                  )}

                  <BlockStack
                    song={song}
                    visibleBlocks={visibleBlocks}
                    isDesktop={isDesktop}
                    readOnly={stageModeActive}
                    isCollapsed={isCollapsed}
                    toggleCollapsed={toggleCollapsed}
                    poppedOutBlockIds={poppedOutBlockIds}
                    livePreviewBlockId={livePreviewBlockId}
                    sideReaderOpen={sideReaderOpen}
                    getPopOutPaneLabel={getPopOutPaneLabel}
                    onPopOut={handlePopOutBlock}
                    onSplitBlock={isWideDesktop ? handleSplitFromLeftCard : undefined}
                    onOpenFullscreen={handleOpenFullscreenBlock}
                    onFocusPoppedOut={handleFocusPoppedOut}
                    onDockBlock={handleDockBlock}
                    onInteractBlock={handleInteractBlock}
                    onBlockDeleted={handleBlockDeleted}
                    onScoreTracksLoaded={handleScoreTracksLoaded}
                    getReaderState={getReaderState}
                    updateReaderState={updateReaderState}
                    newlyAddedBlockId={newlyAddedBlockId}
                    uploadingLabel={uploadingLabel}
                    actionError={pageError}
                    onClearActionError={() => setPageError(null)}
                    hideFindOnlineLinks={
                      isTemplateLookupSong && !stageModeActive && popOut.mode === 'closed'
                    }
                    onRequestAddElement={() => {
                      if (isDesktop) {
                        const btn = document.querySelector<HTMLButtonElement>(
                          '[data-testid="desktop-add-element-btn"]',
                        );
                        btn?.click();
                      } else {
                        setMobileAddSheetOpen(true);
                      }
                    }}
                  />
                </div>
              )}

              <UniversalPopOut
                song={song}
                availableBlocks={popOutAvailableBlocks}
                activeItemId={activeItemId}
                state={popOut}
                isDesktop={isDesktop}
                isWideDesktop={isWideDesktop}
                readOnly={stageModeActive}
                stageModeActive={stageModeActive}
                autoScrollMultiplier={stageAutoScrollMultiplier}
                onAutoScrollMultiplierChange={handleAutoScrollMultiplierChange}
                pedalYieldToken={pedalYieldToken}
                stageTopOffsetPx={stageTopOffsetPx}
                rootRef={popOutRootRef}
                splitRatio={splitRatio}
                onSplitRatioChange={handleSplitRatioChange}
                sideWidthRatio={sideWidthRatio}
                onSideWidthRatioChange={setSideWidthRatio}
                onEnterFullscreen={handleEnterFullscreen}
                onExitFullscreen={handleExitFullscreen}
                onSelectPrimary={handleSelectPrimary}
                onSelectSecondary={handleSelectSecondary}
                onOpenDualSameScoreTrack={handleOpenDualSameScoreTrack}
                onClosePaneB={handleClosePaneB}
                onSwap={handleSwapPanes}
                onDockAll={handleDockAll}
                onInteractBlock={handleInteractBlock}
                onInteractPane={(pane) => {
                  lastInteractedSurfaceRef.current = pane;
                }}
                onScoreTracksLoaded={handleScoreTracksLoaded}
                getReaderState={getReaderState}
                updateReaderState={updateReaderState}
              />
            </div>

            {isTemplateLookupSong && !stageModeActive && popOut.mode === 'closed' && (
              <TemplateTabLookupBar
                songTitle={song.title}
                songArtist={song.metadata.artist}
                onDismiss={() => dismissTemplateLookupPending(song.id)}
              />
            )}

            {stageModeActive &&
              !isDesktop &&
              !stageHudHidden &&
              mobileStageScrollBarOpen &&
              popOut.mode === 'closed' && (
                <AutoScrollControls
                  controller={stageAutoScroll}
                  variant="rail"
                  testIdPrefix="stage-mobile-autoscroll"
                  safeAreaBottom
                  onDismiss={() => {
                    stageAutoScroll.pause();
                    setMobileStageScrollBarOpen(false);
                  }}
                />
              )}

            {/* Conditionally Mounted Mobile Info Bottom Sheet */}
            {mobileInfoSheetOpen && (
              <Modal
                open
                onClose={() => setMobileInfoSheetOpen(false)}
                title="Song Info"
                description={song.title}
                size="md"
                mobileSheet
                modalId="mobile-song-info-sheet"
                testId="mobile-song-info-sheet"
              >
                <SongMetadataEditorBody
                  song={song}
                  folders={folders}
                  allTagSuggestions={allTagSuggestions}
                  showCloudSyncToggle={hasCloudProvider}
                  isLocalOnly={isLocalOnlySong}
                  cloudSyncBusy={localOnlyBusy}
                  onToggleCloudSync={() => {
                    setMobileInfoSheetOpen(false);
                    void handleToggleSongCloudSync();
                  }}
                  onOpenMetronomeOptions={() => {
                    setMobileInfoSheetOpen(false);
                    setMetronomeOptionsOpen(true);
                  }}
                  onOpenAutoFill={(tab) => {
                    setMobileInfoSheetOpen(false);
                    setAutoFillTab(tab);
                  }}
                />
              </Modal>
            )}

            {/* Conditionally Mounted Mobile Add Element Bottom Sheet */}
            {mobileAddSheetOpen && (
              <Modal
                open
                onClose={() => setMobileAddSheetOpen(false)}
                title="Add Element"
                description="Inserted at the top of this song."
                size="sm"
                mobileSheet
                modalId="mobile-add-element-sheet"
                testId="mobile-add-element-sheet"
              >
                <div className="space-y-3">
                  <div>
                    <p className="mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-ink-muted">
                      Primary
                    </p>
                    <div className="grid grid-cols-2 gap-2">
                      <button
                        type="button"
                        data-testid="mobile-add-lyrics"
                        onClick={() => void handleAddInlineElement('lyrics')}
                        className="flex min-h-[48px] items-center gap-2.5 rounded-lg border border-border-subtle bg-canvas px-3 py-2 text-left text-xs font-medium text-ink-primary hover:bg-surface-2"
                      >
                        <FileText className="h-4 w-4 text-ink-secondary" />
                        <span>Lyrics</span>
                      </button>
                      <button
                        type="button"
                        data-testid="mobile-add-chords"
                        onClick={() => void handleAddInlineElement('chords')}
                        className="flex min-h-[48px] items-center gap-2.5 rounded-lg border border-border-subtle bg-canvas px-3 py-2 text-left text-xs font-medium text-ink-primary hover:bg-surface-2"
                      >
                        <Music className="h-4 w-4 text-ink-secondary" />
                        <span>Chords</span>
                      </button>
                      <button
                        type="button"
                        data-testid="mobile-add-tab"
                        onClick={() => void handleAddInlineElement('tab')}
                        className="flex min-h-[48px] items-center gap-2.5 rounded-lg border border-border-subtle bg-canvas px-3 py-2 text-left text-xs font-medium text-ink-primary hover:bg-surface-2"
                      >
                        <FileCode2 className="h-4 w-4 text-ink-secondary" />
                        <span>ASCII Tab</span>
                      </button>
                      <button
                        type="button"
                        data-testid="mobile-add-score"
                        onClick={() => {
                          setMobileAddSheetOpen(false);
                          scoreInputRef.current?.click();
                        }}
                        className="flex min-h-[48px] items-center gap-2.5 rounded-lg border border-border-subtle bg-canvas px-3 py-2 text-left text-xs font-medium text-ink-primary hover:bg-surface-2"
                      >
                        <FileMusic className="h-4 w-4 text-ink-secondary" />
                        <span>Score</span>
                      </button>
                      <button
                        type="button"
                        data-testid="mobile-add-pdf"
                        onClick={() => {
                          setMobileAddSheetOpen(false);
                          pdfInputRef.current?.click();
                        }}
                        className="flex min-h-[48px] items-center gap-2.5 rounded-lg border border-border-subtle bg-canvas px-3 py-2 text-left text-xs font-medium text-ink-primary hover:bg-surface-2"
                      >
                        <FileSpreadsheet className="h-4 w-4 text-ink-secondary" />
                        <span>PDF Chart</span>
                      </button>
                      <button
                        type="button"
                        data-testid="mobile-add-audio"
                        onClick={() => {
                          setMobileAddSheetOpen(false);
                          audioInputRef.current?.click();
                        }}
                        className="flex min-h-[48px] items-center gap-2.5 rounded-lg border border-border-subtle bg-canvas px-3 py-2 text-left text-xs font-medium text-ink-primary hover:bg-surface-2"
                      >
                        <FileAudio className="h-4 w-4 text-ink-secondary" />
                        <span>Audio</span>
                      </button>
                      <button
                        type="button"
                        data-testid="mobile-add-record-audio"
                        onClick={() => {
                          setMobileAddSheetOpen(false);
                          setVoiceMemoOpen(true);
                        }}
                        className="col-span-2 flex min-h-[48px] items-center gap-2.5 rounded-lg border border-border-subtle bg-canvas px-3 py-2 text-left text-xs font-medium text-ink-primary hover:bg-surface-2"
                      >
                        <Mic className="h-4 w-4 text-ink-secondary" />
                        <span>Record audio</span>
                      </button>
                    </div>
                  </div>

                  <div>
                    <p className="mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-ink-muted">
                      Secondary
                    </p>
                    <div className="grid grid-cols-2 gap-2">
                      <button
                        type="button"
                        data-testid="mobile-add-notes"
                        onClick={() => void handleAddInlineElement('notes')}
                        className="flex min-h-[48px] items-center gap-2.5 rounded-lg border border-border-subtle bg-canvas px-3 py-2 text-left text-xs font-medium text-ink-primary hover:bg-surface-2"
                      >
                        <StickyNote className="h-4 w-4 text-ink-secondary" />
                        <span>Notes</span>
                      </button>
                      <button
                        type="button"
                        data-testid="mobile-add-youtube"
                        onClick={() => void handleAddInlineElement('youtube')}
                        className="flex min-h-[48px] items-center gap-2.5 rounded-lg border border-border-subtle bg-canvas px-3 py-2 text-left text-xs font-medium text-ink-primary hover:bg-surface-2"
                      >
                        <Video className="h-4 w-4 text-ink-secondary" />
                        <span>YouTube</span>
                      </button>
                      <button
                        type="button"
                        data-testid="mobile-add-file"
                        onClick={() => {
                          setMobileAddSheetOpen(false);
                          fileInputRef.current?.click();
                        }}
                        className="col-span-2 flex min-h-[48px] items-center gap-2.5 rounded-lg border border-border-subtle bg-canvas px-3 py-2 text-left text-xs font-medium text-ink-primary hover:bg-surface-2"
                      >
                        <Paperclip className="h-4 w-4 text-ink-secondary" />
                        <span>Image / File Attachment</span>
                      </button>
                    </div>
                  </div>
                </div>
              </Modal>
            )}

            {/* Conditionally Mounted Mobile Song Overflow Sheet */}
            {mobileMoreSheetOpen && (
              <Modal
                open
                onClose={() => setMobileMoreSheetOpen(false)}
                title={song.title}
                description={positionLabel ? `${traversal?.backLabel ?? 'Library'} · ${positionLabel}` : undefined}
                size="sm"
                mobileSheet
                modalId="mobile-song-more-sheet"
              >
                <div className="space-y-2">
                  <button
                    type="button"
                    data-testid="mobile-song-tuner-btn"
                    onClick={() => {
                      setMobileMoreSheetOpen(false);
                      openTuner();
                    }}
                    className="flex min-h-[46px] w-full items-center gap-2.5 rounded-lg border border-border-subtle bg-canvas px-3.5 py-2.5 text-left text-xs font-medium text-ink-primary hover:bg-surface-2"
                  >
                    <Radio className="h-4 w-4 text-ink-secondary" aria-hidden="true" />
                    <span>Chromatic Tuner</span>
                  </button>
                  <button
                    type="button"
                    disabled={visibleBlocks.length === 0}
                    onClick={() => {
                      collapseAll(visibleBlocks.map((b) => b.id));
                      setMobileMoreSheetOpen(false);
                    }}
                    className="flex min-h-[46px] w-full items-center rounded-lg border border-border-subtle bg-canvas px-3.5 py-2.5 text-left text-xs font-medium text-ink-primary hover:bg-surface-2 disabled:opacity-40"
                  >
                    <span>Collapse All Elements</span>
                  </button>
                  <button
                    type="button"
                    disabled={visibleBlocks.length === 0}
                    onClick={() => {
                      expandAll(visibleBlocks.map((b) => b.id));
                      setMobileMoreSheetOpen(false);
                    }}
                    className="flex min-h-[46px] w-full items-center rounded-lg border border-border-subtle bg-canvas px-3.5 py-2.5 text-left text-xs font-medium text-ink-primary hover:bg-surface-2 disabled:opacity-40"
                  >
                    <span>Expand All Elements</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setMobileMoreSheetOpen(false);
                      setAddToSetlistOpen(true);
                    }}
                    className="flex min-h-[46px] w-full items-center rounded-lg border border-border-subtle bg-canvas px-3.5 py-2.5 text-left text-xs font-medium text-ink-primary hover:bg-surface-2"
                  >
                    <span>Add to Setlist</span>
                  </button>
                  {currentSongFolder && songBlueprint && (
                    <button
                      type="button"
                      data-testid="mobile-song-use-folder-default-btn"
                      onClick={() => {
                        setMobileMoreSheetOpen(false);
                        void handleUseSongAsFolderDefault();
                      }}
                      className="flex min-h-[46px] w-full items-center rounded-lg border border-border-subtle bg-canvas px-3.5 py-2.5 text-left text-xs font-medium text-ink-primary hover:bg-surface-2"
                    >
                      <span>Use layout as folder default</span>
                    </button>
                  )}
                  {hasCloudProvider && (
                    <button
                      type="button"
                      data-testid="mobile-song-cloud-sync-toggle"
                      onClick={() => {
                        setMobileMoreSheetOpen(false);
                        void handleToggleSongCloudSync();
                      }}
                      className="flex min-h-[46px] w-full items-center gap-2.5 rounded-lg border border-border-subtle bg-canvas px-3.5 py-2.5 text-left text-xs font-medium text-ink-primary hover:bg-surface-2"
                    >
                      {isLocalOnlySong ? (
                        <CloudOff className="h-4 w-4 shrink-0 text-ink-secondary" aria-hidden="true" />
                      ) : (
                        <Cloud className="h-4 w-4 shrink-0 text-ink-secondary" aria-hidden="true" />
                      )}
                      <span className="min-w-0 flex-1">
                        <span className="block truncate">Sync to cloud</span>
                        <span className="block truncate text-[11px] font-normal text-ink-secondary">
                          {isLocalOnlySong ? 'Off · Local only' : 'On · Syncing with cloud'}
                        </span>
                      </span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      setMobileMoreSheetOpen(false);
                      window.setTimeout(() => window.print(), 60);
                    }}
                    className="flex min-h-[46px] w-full items-center rounded-lg border border-border-subtle bg-canvas px-3.5 py-2.5 text-left text-xs font-medium text-ink-primary hover:bg-surface-2"
                  >
                    <span>Print Song Sheet</span>
                  </button>
                  <div className="border-t border-border-subtle pt-2">
                    <button
                      type="button"
                      data-testid="mobile-song-delete-btn"
                      onClick={() => {
                        setMobileMoreSheetOpen(false);
                        void handleRequestDeleteSong();
                      }}
                      className="flex min-h-[46px] w-full items-center rounded-lg border border-danger-border bg-danger-soft px-3.5 py-2.5 text-left text-xs font-semibold text-danger hover:opacity-90"
                    >
                      <span>Move Song to Bin</span>
                    </button>
                  </div>
                </div>
              </Modal>
            )}

            {/* Conditionally Mounted Online Auto-Fill Modal (hidden offline, zero closed-modal queries) */}
            {autoFillTab !== null && (
              <OnlineAutoFillModal
                open
                song={song}
                initialTab={autoFillTab}
                onClose={() => setAutoFillTab(null)}
                onApplied={(msg, addedBlockId) => {
                  if (addedBlockId) {
                    focusTopAfterInsert(addedBlockId);
                  }
                  showGlobalNotice('success', msg);
                }}
              />
            )}

            {/* Conditionally Mounted Add-to-Setlist Picker Modal (zero closed-modal live queries) */}
            {addToSetlistOpen && (
              <AddSongToSetlistModal
                song={song}
                onClose={() => setAddToSetlistOpen(false)}
                onAdded={(setlistName) => {
                  showGlobalNotice('success', `Added “${song.title}” to ${setlistName}.`);
                }}
              />
            )}

            {localOnlyConfirmOpen && (
              <Modal
                open
                onClose={() => {
                  if (!localOnlyBusy) setLocalOnlyConfirmOpen(false);
                }}
                title="Stop syncing this song?"
                size="sm"
                mobileSheet
                modalId="song-local-only-modal"
                testId="song-local-only-modal"
                footer={
                  <div className="flex items-center justify-end">
                    <button
                      type="button"
                      disabled={localOnlyBusy}
                      onClick={() => setLocalOnlyConfirmOpen(false)}
                      className="min-h-[44px] rounded-md px-3 py-1.5 text-xs font-medium text-ink-secondary hover:bg-surface-2 hover:text-ink-primary disabled:opacity-50 fine-md:min-h-[32px]"
                    >
                      Cancel
                    </button>
                  </div>
                }
              >
                <div className="space-y-3">
                  {localOnlyError && (
                    <div
                      role="alert"
                      className="rounded-lg border border-danger-border bg-danger-soft px-3 py-2 text-xs text-danger"
                    >
                      {localOnlyError}
                    </div>
                  )}

                  <div className="divide-y divide-border-subtle overflow-hidden rounded-lg border border-border-subtle bg-canvas">
                    <button
                      type="button"
                      data-testid="local-only-stop-here-btn"
                      disabled={localOnlyBusy}
                      onClick={() => void handleStopSyncingOnThisDevice()}
                      className="flex min-h-[48px] w-full flex-col items-start gap-0.5 px-3.5 py-2.5 text-left transition-colors hover:bg-surface-2 disabled:opacity-50"
                    >
                      <span className="text-xs font-semibold text-ink-primary">
                        Stop syncing on this device
                      </span>
                      <span className="text-[11px] text-ink-secondary">
                        Leaves the cloud copy alone for your other devices.
                      </span>
                    </button>

                    <button
                      type="button"
                      data-testid="local-only-remove-cloud-btn"
                      disabled={localOnlyBusy || !isOnline || !isCloudConnected}
                      onClick={() => void handleRemoveCloudCopyAndKeepLocal()}
                      className="flex min-h-[48px] w-full flex-col items-start gap-0.5 px-3.5 py-2.5 text-left transition-colors hover:bg-danger-soft disabled:cursor-not-allowed disabled:opacity-45"
                    >
                      <span className="text-xs font-semibold text-danger">
                        {localOnlyBusy
                          ? 'Removing from cloud…'
                          : 'Remove from cloud, keep here only'}
                      </span>
                      <span className="text-[11px] text-ink-secondary">
                        {!isOnline
                          ? 'Go online to remove the cloud copy, or stop syncing on this device now.'
                          : !isCloudConnected
                            ? 'Reconnect cloud storage in Settings to remove the cloud copy.'
                            : 'Deletes the copy from cloud storage and keeps this song only on this device.'}
                      </span>
                    </button>
                  </div>
                </div>
              </Modal>
            )}

            {confirmDeleteOpen && (
              <Modal
                open
                onClose={() => setConfirmDeleteOpen(false)}
                title={`Move “${song.title}” to Bin?`}
                size="sm"
                mobileSheet
                modalId="delete-song-modal"
                footer={
                  <div className="flex items-center justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => setConfirmDeleteOpen(false)}
                      className="min-h-[44px] rounded-md px-3 py-1.5 text-xs font-medium text-ink-secondary hover:bg-surface-2 hover:text-ink-primary md:min-h-[32px]"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      disabled={deleting}
                      onClick={() => void handleDeleteSong()}
                      className="min-h-[44px] rounded-md bg-danger-bg px-3.5 py-1.5 text-xs font-semibold text-danger-fg hover:bg-danger-bg-hover disabled:opacity-50 md:min-h-[32px]"
                    >
                      {deleting ? 'Moving to Bin…' : 'Move to Bin'}
                    </button>
                  </div>
                }
              >
                <div className="flex items-start gap-3">
                  <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-danger-soft text-danger">
                    <AlertTriangle className="h-4 w-4" />
                  </span>
                  <p className="text-xs leading-relaxed text-ink-secondary">
                    This song will be moved to the Bin where it can be restored anytime (Bin holds
                    up to 30 deleted songs &amp; folders).
                  </p>
                </div>
              </Modal>
            )}

            {deleteAffectedSetlists && (
              <DeleteSongInSetlistModal
                open
                song={song}
                affectedSetlists={deleteAffectedSetlists}
                onClose={() => setDeleteAffectedSetlists(null)}
                onDeleted={() => {
                  audioCoordinator.stopAll();
                  setPopOut(INITIAL_POPOUT_STATE);
                  setAutoCollapsedByPopOut(false);
                  navigate(traversal?.backTo ?? '/library', { replace: true });
                }}
              />
            )}

            {shareOpen && (
              <ShareModal
                open
                target={{ kind: 'song', songId: song.id }}
                onClose={() => setShareOpen(false)}
              />
            )}

            {setTempoModalOpen && (
              <SetSongTempoModal
                song={song}
                readOnly={stageModeActive}
                onClose={() => setSetTempoModalOpen(false)}
              />
            )}

            {!isDesktop && metronomeOptionsOpen && (
              <MobileMetronomeOptionsSheet
                song={song}
                readOnly={stageModeActive}
                onClose={() => setMetronomeOptionsOpen(false)}
              />
            )}

            {voiceMemoOpen && (
              <VoiceMemoModal
                song={song}
                onClose={() => setVoiceMemoOpen(false)}
                onSaved={(blockId) => {
                  setVoiceMemoOpen(false);
                  focusTopAfterInsert(blockId);
                  showGlobalNotice('success', 'Saved recording to song.');
                }}
              />
            )}

            {!stageModeActive && <BakeTransposeUndoToast />}
            {!stageModeActive && <AudioLoopUndoToast />}
            </SongTransposeProvider>
          </SongAudioPoolProvider>
        )}

        {isDraggingWorkspaceFile && song && (
          <div
            data-testid="workspace-file-drop-overlay"
            className="pointer-events-none absolute inset-0 z-40 flex items-center justify-center bg-canvas/90 p-6"
          >
            <div className="flex max-w-sm flex-col items-center rounded-xl border-2 border-dashed border-accent bg-surface-1 px-8 py-8 text-center shadow-2xl">
              <span className="mb-3 flex h-12 w-12 items-center justify-center rounded-xl bg-accent-soft text-accent">
                <Upload className="h-6 w-6" />
              </span>
              <p className="text-sm font-semibold text-ink-primary">
                Drop to attach to “{song.title}”
              </p>
              <p className="mt-1 text-xs text-ink-secondary">
                Auto-routes Guitar Pro, PowerTab, PDFs, audio, images, or .whipleash bundles
                to the top of your stack.
              </p>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

export default SongPage;
