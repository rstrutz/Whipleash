import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { getBlurrableActiveElement } from '../config/shortcuts';
import type { SingleIntakeUndoSnapshot } from '../utils/intake/batchCommit';
import {
  hasSeenWelcomeGuide,
  markWelcomeGuideSeen,
} from '../utils/onboarding';
import { tunerSession } from '../utils/tunerSession';

export type DismissibleLayerKind = 'modal' | 'dropdown';

export interface ActiveSongContext {
  songId: string;
  title: string;
  tuning?: string;
  instrument?: string;
}

interface Layer1Entry {
  id: string;
  kind: DismissibleLayerKind;
  onClose: () => void;
}

export interface ImportRequest {
  file: File;
  defaultFolderId?: string | null;
}

export interface FolderIntakeRequest {
  files: File[];
  defaultFolderId?: string | null;
  scannedFingerprints?: string[];
}

export interface GlobalNoticeAction {
  label: string;
  onAction: () => void;
  testId?: string;
}

export interface GlobalNotice {
  kind: 'success' | 'error';
  text: string;
  action?: GlobalNoticeAction;
}

export interface ShowGlobalNoticeOptions {
  durationMs?: number;
  action?: GlobalNoticeAction;
}

export interface BulkImportRequest {
  initialTab?: 'list' | 'playlist' | 'files';
  defaultFolderId?: string | null;
}

interface OverlayContextValue {
  hasBlockingModal: boolean;
  /** True whenever ANY Layer 1 modal, bottom sheet, dropdown, or popover is open (suppresses Space). */
  hasOpenLayer1: boolean;
  /** True while in-place Stage Mode is active (hides AppShell top bar & yields ←/→ pedals). */
  stageModeActive: boolean;
  setStageModeActive: (active: boolean) => void;
  quickSearchOpen: boolean;
  openQuickSearch: () => void;
  closeQuickSearch: () => void;
  toggleQuickSearch: () => void;
  shortcutsOpen: boolean;
  openShortcuts: () => void;
  closeShortcuts: () => void;
  welcomeOpen: boolean;
  openWelcome: () => void;
  dismissWelcome: () => void;
  binOpen: boolean;
  openBin: () => void;
  closeBin: () => void;
  toolsSheetOpen: boolean;
  openToolsSheet: () => void;
  closeToolsSheet: () => void;
  tunerOpen: boolean;
  openTuner: () => void;
  closeTuner: () => void;
  standaloneMetronomeOpen: boolean;
  openStandaloneMetronome: () => void;
  closeStandaloneMetronome: () => void;
  openMetronomeTool: () => void;
  activeSongContext: ActiveSongContext | null;
  setActiveSongContext: (ctx: ActiveSongContext | null) => void;
  registerSongMetronomeTrigger: (trigger: () => void) => () => void;
  newFolderOpen: boolean;
  openNewFolder: () => void;
  closeNewFolder: () => void;
  importRequest: ImportRequest | null;
  openImportFile: (file: File, defaultFolderId?: string | null) => void;
  closeImportFile: () => void;
  folderIntakeRequest: FolderIntakeRequest | null;
  openFolderIntake: (
    files: File[],
    defaultFolderId?: string | null,
    scannedFingerprints?: string[],
  ) => void;
  closeFolderIntake: () => void;
  bulkImportRequest: BulkImportRequest | null;
  openBulkImport: (
    initialTab?: 'list' | 'playlist' | 'files',
    defaultFolderId?: string | null,
  ) => void;
  closeBulkImport: () => void;
  singleIntakeUndo: SingleIntakeUndoSnapshot | null;
  showSingleIntakeUndo: (snapshot: SingleIntakeUndoSnapshot, onCommit?: () => void) => void;
  dismissSingleIntakeUndo: (triggerCommit?: boolean) => void;
  registerImportPicker: (trigger: (defaultFolderId?: string | null) => void) => () => void;
  triggerImportPicker: (defaultFolderId?: string | null) => void;
  restoreFile: File | null;
  openRestoreFile: (file: File) => void;
  closeRestoreFile: () => void;
  globalNotice: GlobalNotice | null;
  showGlobalNotice: (
    kind: 'success' | 'error',
    text: string,
    options?: ShowGlobalNoticeOptions,
  ) => void;
  clearGlobalNotice: () => void;

  /** Layer 1 (LIFO): Modals, Bottom Sheets, Dropdowns, Popovers (including TagInput autocomplete). */
  registerBlockingModal: (id: string, onClose: () => void) => () => void;
  registerDismissibleDropdown: (id: string, onClose: () => void) => () => void;

  /** Layers 3–7: Pop-Out & Stage Mode seams (1 layer per Esc press). */
  registerPopOutFullscreen: (onExitFullscreen: () => void) => () => void;
  registerDualSplitPaneB: (onClosePaneB: () => void) => () => void;
  registerSideReader: (onDockSideReader: () => void) => () => void;
  registerStageHudRestore: (onRestoreHud: () => void) => () => void;
  registerStageModeExit: (onExitStage: () => void) => () => void;

  /**
   * Exact 7-Layer Esc Unwind Stack (1 layer per press — NEVER stops Metronome):
   * 1. Active Modal / Bottom Sheet / Dropdown / Popover (LIFO, incl. TagInput autocomplete)
   * 2. Blur Active Text Input
   * 3. Exit Pop-Out Fullscreen
   * 4. Close Dual Split Pane B
   * 5. Dock Side Reader
   * 6. Restore Hidden Stage HUD
   * 7. Exit Stage Mode
   */
  dismissTopLayer: () => boolean;
}

const OverlayContext = createContext<OverlayContextValue | null>(null);

export function OverlayProvider({ children }: { children: ReactNode }) {
  const [blockingModalIds, setBlockingModalIds] = useState<string[]>([]);
  const [layer1Count, setLayer1Count] = useState<number>(0);
  const [stageModeActive, setStageModeActive] = useState(false);
  const [quickSearchOpen, setQuickSearchOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [welcomeOpen, setWelcomeOpen] = useState<boolean>(() => !hasSeenWelcomeGuide());
  const [binOpen, setBinOpen] = useState(false);
  const [toolsSheetOpen, setToolsSheetOpen] = useState(false);
  const [tunerOpen, setTunerOpen] = useState(false);
  const [standaloneMetronomeOpen, setStandaloneMetronomeOpen] = useState(false);
  const [activeSongContext, setActiveSongContext] = useState<ActiveSongContext | null>(null);
  const [newFolderOpen, setNewFolderOpen] = useState(false);
  const [importRequest, setImportRequest] = useState<ImportRequest | null>(null);
  const [folderIntakeRequest, setFolderIntakeRequest] = useState<FolderIntakeRequest | null>(null);
  const [bulkImportRequest, setBulkImportRequest] = useState<BulkImportRequest | null>(null);
  const [singleIntakeUndo, setSingleIntakeUndo] = useState<SingleIntakeUndoSnapshot | null>(null);
  const [restoreFile, setRestoreFile] = useState<File | null>(null);
  const [globalNotice, setGlobalNotice] = useState<GlobalNotice | null>(null);

  const layer1StackRef = useRef<Layer1Entry[]>([]);
  const importPickerRef = useRef<((defaultFolderId?: string | null) => void) | null>(null);
  const songMetronomeTriggerRef = useRef<(() => void) | null>(null);
  const noticeTimerRef = useRef<number | null>(null);
  const intakeUndoTimerRef = useRef<number | null>(null);
  const intakeUndoCommitRef = useRef<(() => void) | null>(null);
  const quickSearchOpenRef = useRef(false);
  const popOutFullscreenRef = useRef<(() => void) | null>(null);
  const dualSplitPaneBRef = useRef<(() => void) | null>(null);
  const sideReaderRef = useRef<(() => void) | null>(null);
  const stageHudRestoreRef = useRef<(() => void) | null>(null);
  const stageModeExitRef = useRef<(() => void) | null>(null);

  quickSearchOpenRef.current = quickSearchOpen;

  const syncLayer1State = useCallback(() => {
    setLayer1Count(layer1StackRef.current.length);
    setBlockingModalIds(
      layer1StackRef.current.filter((entry) => entry.kind === 'modal').map((entry) => entry.id),
    );
  }, []);

  const registerLayer1 = useCallback(
    (id: string, kind: DismissibleLayerKind, onClose: () => void) => {
      layer1StackRef.current = [
        ...layer1StackRef.current.filter((entry) => entry.id !== id),
        { id, kind, onClose },
      ];
      syncLayer1State();

      return () => {
        layer1StackRef.current = layer1StackRef.current.filter((entry) => entry.id !== id);
        syncLayer1State();
      };
    },
    [syncLayer1State],
  );

  const registerBlockingModal = useCallback(
    (id: string, onClose: () => void) => registerLayer1(id, 'modal', onClose),
    [registerLayer1],
  );

  const registerDismissibleDropdown = useCallback(
    (id: string, onClose: () => void) => registerLayer1(id, 'dropdown', onClose),
    [registerLayer1],
  );

  const registerPopOutFullscreen = useCallback((onExitFullscreen: () => void) => {
    popOutFullscreenRef.current = onExitFullscreen;
    return () => {
      if (popOutFullscreenRef.current === onExitFullscreen) {
        popOutFullscreenRef.current = null;
      }
    };
  }, []);

  const registerDualSplitPaneB = useCallback((onClosePaneB: () => void) => {
    dualSplitPaneBRef.current = onClosePaneB;
    return () => {
      if (dualSplitPaneBRef.current === onClosePaneB) {
        dualSplitPaneBRef.current = null;
      }
    };
  }, []);

  const registerSideReader = useCallback((onDockSideReader: () => void) => {
    sideReaderRef.current = onDockSideReader;
    return () => {
      if (sideReaderRef.current === onDockSideReader) {
        sideReaderRef.current = null;
      }
    };
  }, []);

  const registerStageHudRestore = useCallback((onRestoreHud: () => void) => {
    stageHudRestoreRef.current = onRestoreHud;
    return () => {
      if (stageHudRestoreRef.current === onRestoreHud) {
        stageHudRestoreRef.current = null;
      }
    };
  }, []);

  const registerStageModeExit = useCallback((onExitStage: () => void) => {
    stageModeExitRef.current = onExitStage;
    return () => {
      if (stageModeExitRef.current === onExitStage) {
        stageModeExitRef.current = null;
      }
    };
  }, []);

  const openQuickSearch = useCallback(() => setQuickSearchOpen(true), []);
  const closeQuickSearch = useCallback(() => setQuickSearchOpen(false), []);
  const toggleQuickSearch = useCallback(() => setQuickSearchOpen((v) => !v), []);

  const openShortcuts = useCallback(() => setShortcutsOpen(true), []);
  const closeShortcuts = useCallback(() => setShortcutsOpen(false), []);

  const openWelcome = useCallback(() => setWelcomeOpen(true), []);
  const dismissWelcome = useCallback(() => {
    markWelcomeGuideSeen();
    setWelcomeOpen(false);
  }, []);

  const openBin = useCallback(() => setBinOpen(true), []);
  const closeBin = useCallback(() => setBinOpen(false), []);

  const openToolsSheet = useCallback(() => setToolsSheetOpen(true), []);
  const closeToolsSheet = useCallback(() => setToolsSheetOpen(false), []);

  const openTuner = useCallback(() => {
    setToolsSheetOpen(false);
    // Invoke mic claim synchronously inside the user gesture for iOS Safari compatibility
    tunerSession.start();
    setTunerOpen(true);
  }, []);

  const closeTuner = useCallback(() => {
    tunerSession.stop('idle');
    setTunerOpen(false);
  }, []);

  const openStandaloneMetronome = useCallback(() => {
    setToolsSheetOpen(false);
    setStandaloneMetronomeOpen(true);
  }, []);

  const closeStandaloneMetronome = useCallback(() => {
    setStandaloneMetronomeOpen(false);
  }, []);

  const registerSongMetronomeTrigger = useCallback((trigger: () => void) => {
    songMetronomeTriggerRef.current = trigger;
    return () => {
      if (songMetronomeTriggerRef.current === trigger) {
        songMetronomeTriggerRef.current = null;
      }
    };
  }, []);

  const openMetronomeTool = useCallback(() => {
    setToolsSheetOpen(false);
    if (songMetronomeTriggerRef.current) {
      songMetronomeTriggerRef.current();
      return;
    }
    setStandaloneMetronomeOpen(true);
  }, []);

  const openNewFolder = useCallback(() => setNewFolderOpen(true), []);
  const closeNewFolder = useCallback(() => setNewFolderOpen(false), []);

  const openImportFile = useCallback((file: File, defaultFolderId?: string | null) => {
    setImportRequest({ file, defaultFolderId });
  }, []);
  const closeImportFile = useCallback(() => setImportRequest(null), []);

  const openFolderIntake = useCallback(
    (files: File[], defaultFolderId?: string | null, scannedFingerprints?: string[]) => {
      if (files.length === 0) return;
      setFolderIntakeRequest({
        files,
        defaultFolderId: defaultFolderId ?? null,
        scannedFingerprints,
      });
    },
    [],
  );
  const closeFolderIntake = useCallback(() => setFolderIntakeRequest(null), []);

  const openBulkImport = useCallback(
    (initialTab: 'list' | 'playlist' | 'files' = 'list', defaultFolderId?: string | null) => {
      setBulkImportRequest({ initialTab, defaultFolderId: defaultFolderId ?? null });
    },
    [],
  );
  const closeBulkImport = useCallback(() => setBulkImportRequest(null), []);

  const dismissSingleIntakeUndo = useCallback((triggerCommit = false) => {
    if (intakeUndoTimerRef.current !== null) {
      window.clearTimeout(intakeUndoTimerRef.current);
      intakeUndoTimerRef.current = null;
    }
    const commitCb = intakeUndoCommitRef.current;
    intakeUndoCommitRef.current = null;
    setSingleIntakeUndo(null);
    if (triggerCommit && commitCb) {
      commitCb();
    }
  }, []);

  const showSingleIntakeUndo = useCallback(
    (snapshot: SingleIntakeUndoSnapshot, onCommit?: () => void) => {
      if (intakeUndoTimerRef.current !== null) {
        window.clearTimeout(intakeUndoTimerRef.current);
        // Commit any previous pending single-file intake before replacing the toast
        const prevCommit = intakeUndoCommitRef.current;
        intakeUndoCommitRef.current = null;
        prevCommit?.();
      }
      setSingleIntakeUndo(snapshot);
      intakeUndoCommitRef.current = onCommit ?? null;
      intakeUndoTimerRef.current = window.setTimeout(() => {
        intakeUndoTimerRef.current = null;
        const cb = intakeUndoCommitRef.current;
        intakeUndoCommitRef.current = null;
        setSingleIntakeUndo(null);
        cb?.();
      }, 5000);
    },
    [],
  );

  const registerImportPicker = useCallback(
    (trigger: (defaultFolderId?: string | null) => void) => {
      importPickerRef.current = trigger;
      return () => {
        if (importPickerRef.current === trigger) {
          importPickerRef.current = null;
        }
      };
    },
    [],
  );

  const triggerImportPicker = useCallback((defaultFolderId?: string | null) => {
    importPickerRef.current?.(defaultFolderId);
  }, []);

  const openRestoreFile = useCallback((file: File) => setRestoreFile(file), []);
  const closeRestoreFile = useCallback(() => setRestoreFile(null), []);

  const clearGlobalNotice = useCallback(() => {
    if (noticeTimerRef.current !== null) {
      window.clearTimeout(noticeTimerRef.current);
      noticeTimerRef.current = null;
    }
    setGlobalNotice(null);
  }, []);

  const showGlobalNotice = useCallback(
    (
      kind: 'success' | 'error',
      text: string,
      options?: ShowGlobalNoticeOptions,
    ) => {
      if (noticeTimerRef.current !== null) {
        window.clearTimeout(noticeTimerRef.current);
      }
      setGlobalNotice({
        kind,
        text,
        ...(options?.action ? { action: options.action } : {}),
      });
      const duration = options?.durationMs ?? 4500;
      noticeTimerRef.current = window.setTimeout(() => {
        noticeTimerRef.current = null;
        setGlobalNotice(null);
      }, duration);
    },
    [],
  );

  useEffect(() => {
    return () => {
      if (noticeTimerRef.current !== null) {
        window.clearTimeout(noticeTimerRef.current);
      }
      if (intakeUndoTimerRef.current !== null) {
        window.clearTimeout(intakeUndoTimerRef.current);
      }
    };
  }, []);

  const dismissTopLayer = useCallback((): boolean => {
    // Layer 1: Active Modal / Bottom Sheet / Dropdown / Popover (LIFO, incl. TagInput autocomplete)
    if (layer1StackRef.current.length > 0) {
      const top = layer1StackRef.current[layer1StackRef.current.length - 1];
      top.onClose();
      return true;
    }

    // Fallback safety if QuickSearch is open without having registered yet
    if (quickSearchOpenRef.current) {
      setQuickSearchOpen(false);
      return true;
    }

    // Layer 2: Blur Active Text Input
    const blurrable = getBlurrableActiveElement();
    if (blurrable) {
      blurrable.dataset.escapeBlur = 'true';
      try {
        blurrable.blur();
      } finally {
        delete blurrable.dataset.escapeBlur;
      }
      return true;
    }

    // Layer 3: Exit Pop-Out Fullscreen
    if (popOutFullscreenRef.current) {
      popOutFullscreenRef.current();
      return true;
    }

    // Layer 4: Close Dual Split Pane B
    if (dualSplitPaneBRef.current) {
      dualSplitPaneBRef.current();
      return true;
    }

    // Layer 5: Dock Side Reader
    if (sideReaderRef.current) {
      sideReaderRef.current();
      return true;
    }

    // Layer 6: Restore Hidden Stage HUD
    if (stageHudRestoreRef.current) {
      stageHudRestoreRef.current();
      return true;
    }

    // Layer 7: Exit Stage Mode
    if (stageModeExitRef.current) {
      stageModeExitRef.current();
      return true;
    }

    return false;
  }, []);

  const hasBlockingModal = blockingModalIds.length > 0;
  const hasOpenLayer1 = layer1Count > 0 || quickSearchOpen;

  const value = useMemo<OverlayContextValue>(
    () => ({
      hasBlockingModal,
      hasOpenLayer1,
      stageModeActive,
      setStageModeActive,
      quickSearchOpen,
      openQuickSearch,
      closeQuickSearch,
      toggleQuickSearch,
      shortcutsOpen,
      openShortcuts,
      closeShortcuts,
      welcomeOpen,
      openWelcome,
      dismissWelcome,
      binOpen,
      openBin,
      closeBin,
      toolsSheetOpen,
      openToolsSheet,
      closeToolsSheet,
      tunerOpen,
      openTuner,
      closeTuner,
      standaloneMetronomeOpen,
      openStandaloneMetronome,
      closeStandaloneMetronome,
      openMetronomeTool,
      activeSongContext,
      setActiveSongContext,
      registerSongMetronomeTrigger,
      newFolderOpen,
      openNewFolder,
      closeNewFolder,
      importRequest,
      openImportFile,
      closeImportFile,
      folderIntakeRequest,
      openFolderIntake,
      closeFolderIntake,
      bulkImportRequest,
      openBulkImport,
      closeBulkImport,
      singleIntakeUndo,
      showSingleIntakeUndo,
      dismissSingleIntakeUndo,
      registerImportPicker,
      triggerImportPicker,
      restoreFile,
      openRestoreFile,
      closeRestoreFile,
      globalNotice,
      showGlobalNotice,
      clearGlobalNotice,
      registerBlockingModal,
      registerDismissibleDropdown,
      registerPopOutFullscreen,
      registerDualSplitPaneB,
      registerSideReader,
      registerStageHudRestore,
      registerStageModeExit,
      dismissTopLayer,
    }),
    [
      hasBlockingModal,
      hasOpenLayer1,
      stageModeActive,
      quickSearchOpen,
      openQuickSearch,
      closeQuickSearch,
      toggleQuickSearch,
      shortcutsOpen,
      openShortcuts,
      closeShortcuts,
      welcomeOpen,
      openWelcome,
      dismissWelcome,
      binOpen,
      openBin,
      closeBin,
      toolsSheetOpen,
      openToolsSheet,
      closeToolsSheet,
      tunerOpen,
      openTuner,
      closeTuner,
      standaloneMetronomeOpen,
      openStandaloneMetronome,
      closeStandaloneMetronome,
      openMetronomeTool,
      activeSongContext,
      registerSongMetronomeTrigger,
      newFolderOpen,
      openNewFolder,
      closeNewFolder,
      importRequest,
      openImportFile,
      closeImportFile,
      folderIntakeRequest,
      openFolderIntake,
      closeFolderIntake,
      bulkImportRequest,
      openBulkImport,
      closeBulkImport,
      singleIntakeUndo,
      showSingleIntakeUndo,
      dismissSingleIntakeUndo,
      registerImportPicker,
      triggerImportPicker,
      restoreFile,
      openRestoreFile,
      closeRestoreFile,
      globalNotice,
      showGlobalNotice,
      clearGlobalNotice,
      registerBlockingModal,
      registerDismissibleDropdown,
      registerPopOutFullscreen,
      registerDualSplitPaneB,
      registerSideReader,
      registerStageHudRestore,
      registerStageModeExit,
      dismissTopLayer,
    ],
  );

  return <OverlayContext.Provider value={value}>{children}</OverlayContext.Provider>;
}

export function useOverlay(): OverlayContextValue {
  const ctx = useContext(OverlayContext);
  if (!ctx) {
    throw new Error('useOverlay must be used within OverlayProvider');
  }
  return ctx;
}

export function useRegisterBlockingModal(
  id: string,
  open: boolean,
  onClose: () => void,
): void {
  const { registerBlockingModal } = useOverlay();
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!open) return;
    return registerBlockingModal(id, () => onCloseRef.current());
  }, [id, open, registerBlockingModal]);
}

export function useRegisterDismissibleDropdown(
  id: string,
  open: boolean,
  onClose: () => void,
): void {
  const { registerDismissibleDropdown } = useOverlay();
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!open) return;
    return registerDismissibleDropdown(id, () => onCloseRef.current());
  }, [id, open, registerDismissibleDropdown]);
}

export function useRegisterPopOutFullscreen(active: boolean, onExitFullscreen: () => void): void {
  const { registerPopOutFullscreen } = useOverlay();
  const cbRef = useRef(onExitFullscreen);
  cbRef.current = onExitFullscreen;

  useEffect(() => {
    if (!active) return;
    return registerPopOutFullscreen(() => cbRef.current());
  }, [active, registerPopOutFullscreen]);
}

export function useRegisterDualSplitPaneB(active: boolean, onClosePaneB: () => void): void {
  const { registerDualSplitPaneB } = useOverlay();
  const cbRef = useRef(onClosePaneB);
  cbRef.current = onClosePaneB;

  useEffect(() => {
    if (!active) return;
    return registerDualSplitPaneB(() => cbRef.current());
  }, [active, registerDualSplitPaneB]);
}

export function useRegisterSideReader(active: boolean, onDockSideReader: () => void): void {
  const { registerSideReader } = useOverlay();
  const cbRef = useRef(onDockSideReader);
  cbRef.current = onDockSideReader;

  useEffect(() => {
    if (!active) return;
    return registerSideReader(() => cbRef.current());
  }, [active, registerSideReader]);
}

export function useRegisterStageHudRestore(active: boolean, onRestoreHud: () => void): void {
  const { registerStageHudRestore } = useOverlay();
  const cbRef = useRef(onRestoreHud);
  cbRef.current = onRestoreHud;

  useEffect(() => {
    if (!active) return;
    return registerStageHudRestore(() => cbRef.current());
  }, [active, registerStageHudRestore]);
}

export function useRegisterStageModeExit(active: boolean, onExitStage: () => void): void {
  const { registerStageModeExit } = useOverlay();
  const cbRef = useRef(onExitStage);
  cbRef.current = onExitStage;

  useEffect(() => {
    if (!active) return;
    return registerStageModeExit(() => cbRef.current());
  }, [active, registerStageModeExit]);
}
