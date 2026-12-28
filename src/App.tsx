import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BrowserRouter, Link, Navigate, Route, Routes } from 'react-router-dom';
import { AlertTriangle, Database, RefreshCw } from 'lucide-react';
import { subscribeDbLifecycle, type DbLifecycleEvent } from './db';
import { useFolders, useSongs } from './db/hooks';
import { ensureSeeded, hydrateMissingDemoMedia } from './db/seed';
import { LibraryFilterProvider, useLibraryFilter } from './context/LibraryFilterContext';
import { MusicPrefsProvider, useMusicPrefs } from './context/MusicPrefsContext';
import {
  OverlayProvider,
  useOverlay,
  type FolderIntakeRequest,
} from './context/OverlayContext';
import { SyncProvider, useSync } from './context/SyncContext';
import { ThemeProvider } from './context/ThemeContext';
import { useShortcuts } from './hooks/useShortcuts';
import { formatUserError } from './utils/errors';
import { buildIntakePlan } from './utils/intake/filenameGrouping';
import { commitFolderIntake } from './utils/intake/batchCommit';
import { markLocalFolderFingerprintsSeen } from './utils/intake/localFolderWatch';
import { initPwaInstallListener } from './utils/pwaInstall';
import { lazyWithChunkRecovery } from './utils/chunkRecovery';
import { BinModal } from './components/BinModal';
import { ErrorBoundary } from './components/ErrorBoundary';
import { ImportPreviewModal } from './components/ImportPreviewModal';
import { AppShell } from './components/layout/AppShell';
import { PwaUpdateToast } from './components/PwaUpdateToast';
import { RestoreBackupModal } from './components/RestoreBackupModal';
import { BulkImportModal } from './components/library/BulkImportModal';
import { FolderIntakeReviewModal } from './components/library/FolderIntakeReviewModal';
import { FolderModal } from './components/library/FolderModal';
import { NewSongModal } from './components/library/NewSongModal';
import { QuickSearchModal } from './components/overlays/QuickSearchModal';
import { ShortcutsModal } from './components/overlays/ShortcutsModal';
import { WelcomeModal } from './components/overlays/WelcomeModal';
import { ChromaticTunerModal } from './components/tools/ChromaticTunerModal';
import { StandaloneMetronomeModal } from './components/tools/StandaloneMetronomeModal';

// Route-level code splitting so heavy views and dependencies never block initial paint
const HomePage = lazyWithChunkRecovery(() => import('./pages/HomePage'));
const LibraryPage = lazyWithChunkRecovery(() => import('./pages/LibraryPage'));
const SongPage = lazyWithChunkRecovery(() => import('./pages/SongPage'));
const SetlistsPage = lazyWithChunkRecovery(() => import('./pages/SetlistsPage'));
const SetlistDetailPage = lazyWithChunkRecovery(() => import('./pages/SetlistDetailPage'));
const SettingsPage = lazyWithChunkRecovery(() => import('./pages/SettingsPage'));
const ClipPage = lazyWithChunkRecovery(() => import('./pages/ClipPage'));
const ShareTargetPage = lazyWithChunkRecovery(() => import('./pages/ShareTargetPage'));
const PrivacyPage = lazyWithChunkRecovery(() => import('./pages/PrivacyPage'));
const TermsPage = lazyWithChunkRecovery(() => import('./pages/TermsPage'));
const AudioToTabPage = lazyWithChunkRecovery(() => import('./pages/AudioToTabPage'));

function PageFallback() {
  return (
    <div className="flex h-full w-full items-center justify-center bg-canvas text-xs text-ink-secondary">
      Loading…
    </div>
  );
}

function DefaultStartRoute() {
  const { defaultRoute } = useLibraryFilter();
  if (defaultRoute === 'library') {
    return <Navigate to="/library" replace />;
  }
  return <HomePage />;
}

function GlobalShortcutsBridge() {
  const { openQuickSearch, openShortcuts, openTuner, dismissTopLayer } = useOverlay();

  useShortcuts({
    QUICK_SEARCH: openQuickSearch,
    OPEN_SHORTCUTS: openShortcuts,
    OPEN_TUNER: openTuner,
    DISMISS_OVERLAY: dismissTopLayer,
  });

  return null;
}

/**
 * Conditionally mounted ONLY when files are dropped onto Home/Library folders.
 * Decides between single-file immediate create + 5s Undo toast vs FolderIntakeReviewModal.
 */
function FolderIntakeCoordinator({
  request,
  onClose,
}: {
  request: FolderIntakeRequest;
  onClose: () => void;
}) {
  const folders = useFolders();
  const songs = useSongs();
  const { defaultInstrument, chordNotation } = useMusicPrefs();
  const { isConnected, isOnline, syncNow } = useSync();
  const { showGlobalNotice, showSingleIntakeUndo } = useOverlay();

  const startedRequestRef = useRef<FolderIntakeRequest | null>(null);
  const syncStateRef = useRef({ isConnected, isOnline, syncNow });
  syncStateRef.current = { isConnected, isOnline, syncNow };

  const targetFolderId =
    request.defaultFolderId &&
    request.defaultFolderId !== 'all' &&
    request.defaultFolderId !== 'unfiled'
      ? request.defaultFolderId
      : null;

  const plan = useMemo(() => {
    if (songs === undefined) return null;
    return buildIntakePlan(request.files, targetFolderId, songs, folders);
  }, [request.files, targetFolderId, songs, folders]);

  useEffect(() => {
    if (!plan || !plan.isSingleUnmatchedFastPath) return;
    if (startedRequestRef.current === request) return;
    startedRequestRef.current = request;

    const group = plan.groups[0];
    if (!group) {
      onClose();
      return;
    }

    void commitFolderIntake(
      [
        {
          id: group.id,
          included: true,
          title: group.title,
          artist: group.artist,
          action: { mode: 'new' },
          files: group.files,
        },
      ],
      {
        targetFolderId,
        defaultInstrument,
        chordNotation,
      },
    )
      .then((res) => {
        if (request.scannedFingerprints && request.scannedFingerprints.length > 0) {
          void markLocalFolderFingerprintsSeen(request.scannedFingerprints);
        }
        onClose();
        if (res.singleCreateUndo) {
          showSingleIntakeUndo(res.singleCreateUndo, () => {
            const { isConnected: connected, isOnline: online, syncNow: sync } = syncStateRef.current;
            if (connected && online) {
              void sync('post-edit');
            }
          });
        } else {
          showGlobalNotice('success', `Imported “${group.title}”.`);
        }
      })
      .catch((err) => {
        onClose();
        showGlobalNotice('error', formatUserError(err, 'Failed to import file.'));
      });
  }, [
    plan,
    request,
    targetFolderId,
    defaultInstrument,
    chordNotation,
    onClose,
    showSingleIntakeUndo,
    showGlobalNotice,
  ]);

  if (!plan || plan.isSingleUnmatchedFastPath) {
    return null;
  }

  return (
    <FolderIntakeReviewModal
      open
      files={request.files}
      initialFolderId={targetFolderId}
      onClose={onClose}
      onCommitted={(res) => {
        if (request.scannedFingerprints && request.scannedFingerprints.length > 0) {
          void markLocalFolderFingerprintsSeen(request.scannedFingerprints);
        }
        const created = res.createdSongIds.length;
        const updated = res.updatedSongIds.length;
        if (created > 0 && updated > 0) {
          showGlobalNotice(
            'success',
            `Created ${created} ${created === 1 ? 'song' : 'songs'} and updated ${updated} existing ${updated === 1 ? 'song' : 'songs'}.`,
          );
        } else if (updated > 0) {
          showGlobalNotice(
            'success',
            `Added files to ${updated} ${updated === 1 ? 'song' : 'songs'}.`,
          );
        } else {
          showGlobalNotice(
            'success',
            `Imported ${created} ${created === 1 ? 'song' : 'songs'}.`,
          );
        }
      }}
    />
  );
}

/**
 * Conditionally mounts modals ONLY when open so closed modals hold ZERO Dexie live queries.
 */
function GlobalModals() {
  const { isNewSongOpen } = useLibraryFilter();
  const {
    quickSearchOpen,
    shortcutsOpen,
    welcomeOpen,
    tunerOpen,
    standaloneMetronomeOpen,
    binOpen,
    closeBin,
    newFolderOpen,
    closeNewFolder,
    importRequest,
    closeImportFile,
    openImportFile,
    folderIntakeRequest,
    closeFolderIntake,
    bulkImportRequest,
    closeBulkImport,
    restoreFile,
    closeRestoreFile,
    openRestoreFile,
    showGlobalNotice,
  } = useOverlay();

  return (
    <>
      {isNewSongOpen && <NewSongModal />}
      {quickSearchOpen && <QuickSearchModal />}
      {shortcutsOpen && <ShortcutsModal />}
      {welcomeOpen && <WelcomeModal />}
      {tunerOpen && <ChromaticTunerModal />}
      {standaloneMetronomeOpen && <StandaloneMetronomeModal />}
      {binOpen && <BinModal open onClose={closeBin} />}
      {newFolderOpen && <FolderModal open folder={null} onClose={closeNewFolder} />}
      {folderIntakeRequest && (
        <FolderIntakeCoordinator request={folderIntakeRequest} onClose={closeFolderIntake} />
      )}
      {bulkImportRequest && (
        <BulkImportModal
          open
          initialTab={bulkImportRequest.initialTab}
          initialFolderId={bulkImportRequest.defaultFolderId}
          onClose={closeBulkImport}
          onHandoffBundle={(bundleFile, folderId) => {
            openImportFile(bundleFile, folderId);
          }}
          onCommitted={(summary) => showGlobalNotice('success', summary)}
        />
      )}
      {importRequest && (
        <ImportPreviewModal
          open
          file={importRequest.file}
          initialFolderId={importRequest.defaultFolderId}
          onClose={closeImportFile}
          onHandoffToBackup={(backupFile) => {
            closeImportFile();
            openRestoreFile(backupFile);
          }}
          onImported={(res) => {
            showGlobalNotice(
              'success',
              `Imported ${res.importedSongIds.length} ${
                res.importedSongIds.length === 1 ? 'song' : 'songs'
              }${res.importedMediaCount > 0 ? ` and ${res.importedMediaCount} media files` : ''}.`,
            );
          }}
        />
      )}
      {restoreFile && (
        <RestoreBackupModal
          open
          file={restoreFile}
          onClose={closeRestoreFile}
          onHandoffToShareBundle={(shareFile) => {
            closeRestoreFile();
            openImportFile(shareFile);
          }}
          onRestored={(res) => {
            showGlobalNotice(
              'success',
              `Restored ${res.restoredSongs} songs (${res.mode} mode).`,
            );
          }}
        />
      )}
    </>
  );
}

function DbLifecycleBanner() {
  const [event, setEvent] = useState<DbLifecycleEvent | null>(null);

  useEffect(() => subscribeDbLifecycle(setEvent), []);

  if (!event) return null;

  return (
    <div
      role="alert"
      data-testid="db-lifecycle-banner"
      className="fixed inset-x-0 top-0 z-[60] flex flex-wrap items-center justify-between gap-2 border-b border-accent-border bg-surface-1 px-4 py-2.5 text-xs text-ink-primary shadow-lg"
      style={{ paddingTop: 'max(0.625rem, env(safe-area-inset-top))' }}
    >
      <div className="flex min-w-0 items-center gap-2">
        <AlertTriangle className="h-4 w-4 shrink-0 text-accent" />
        <span>
          {event === 'versionchange'
            ? 'Whipleash was updated in another tab. Reload this tab to continue safely.'
            : 'Another open Whipleash tab is blocking a database update. Close other tabs or reload.'}
        </span>
      </div>
      <button
        type="button"
        onClick={() => window.location.reload()}
        className="inline-flex shrink-0 items-center gap-1.5 rounded-md bg-accent-bg px-3 py-1 text-xs font-semibold text-accent-fg transition-colors hover:bg-accent-bg-hover"
      >
        <RefreshCw className="h-3.5 w-3.5" />
        <span>Reload</span>
      </button>
    </div>
  );
}

function DbBootRecoveryScreen({
  errorMessage,
  onRetry,
}: {
  errorMessage: string;
  onRetry: () => void;
}) {
  return (
    <div
      data-testid="db-boot-recovery"
      className="flex h-dvh w-full flex-col items-center justify-center overflow-y-auto bg-canvas px-6 py-12 text-center text-ink-primary"
    >
      <div className="w-full max-w-md rounded-xl border border-border-subtle bg-surface-1 p-6 shadow-2xl">
        <span className="mx-auto mb-3 flex h-11 w-11 items-center justify-center rounded-xl border border-accent-border bg-accent-soft text-accent">
          <Database className="h-5 w-5" />
        </span>
        <h1 className="text-base font-semibold text-ink-primary">
          Could not open local storage
        </h1>
        <p className="mt-2 text-xs leading-relaxed text-ink-secondary">
          Whipleash stores your songbook offline in your browser&apos;s local storage. This usually
          happens in Private / Incognito browsing (such as Firefox Private Browsing), when device
          storage is full, or when cookies and site data are blocked.
        </p>

        <ul className="mt-3 space-y-1.5 rounded-lg border border-border-subtle bg-canvas p-3 text-left text-xs text-ink-secondary">
          <li>• Switch to a normal (non-private) browser window.</li>
          <li>• Check that site storage / cookies are allowed for this site.</li>
          <li>• Free up disk space if your device storage is full, then retry.</li>
        </ul>

        <p className="mt-3 break-words font-mono text-[11px] text-ink-secondary">
          {errorMessage}
        </p>

        <div className="mt-5 flex flex-wrap items-center justify-center gap-2">
          <button
            type="button"
            onClick={onRetry}
            className="inline-flex items-center gap-1.5 rounded-md bg-accent-bg px-3.5 py-2 text-xs font-semibold text-accent-fg transition-colors hover:bg-accent-bg-hover"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            <span>Retry</span>
          </button>
          <Link
            to="/privacy"
            className="inline-flex items-center rounded-md bg-surface-2 px-3.5 py-2 text-xs font-medium text-ink-primary ring-1 ring-border-subtle transition-colors hover:bg-surface-hover"
          >
            Privacy Policy
          </Link>
        </div>
      </div>
    </div>
  );
}

function AuthenticatedAppWorkspace() {
  const [bootState, setBootState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [bootError, setBootError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let active = true;
    setBootState('loading');
    setBootError(null);

    ensureSeeded()
      .then(() => {
        if (!active) return;
        setBootState('ready');
        // Self-heal any unfetched zero-precache demo media in the background
        void hydrateMissingDemoMedia();
      })
      .catch((err) => {
        console.error('Failed to initialize Whipleash database:', err);
        if (!active) return;
        setBootError(
          formatUserError(
            err,
            'Local storage could not be opened in this browser session.',
          ),
        );
        setBootState('error');
      });

    return () => {
      active = false;
    };
  }, [attempt]);

  const handleRetry = useCallback(() => {
    setAttempt((n) => n + 1);
  }, []);

  useEffect(() => {
    if (bootState !== 'ready' || typeof window === 'undefined') return;
    initPwaInstallListener();
    const onOnline = () => {
      void hydrateMissingDemoMedia();
    };
    window.addEventListener('online', onOnline);
    return () => window.removeEventListener('online', onOnline);
  }, [bootState]);

  if (bootState === 'loading') {
    return (
      <div className="flex h-dvh w-full items-center justify-center bg-canvas text-xs text-ink-secondary">
        Initializing Whipleash…
      </div>
    );
  }

  if (bootState === 'error') {
    return (
      <DbBootRecoveryScreen
        errorMessage={bootError ?? 'Local storage is unavailable.'}
        onRetry={handleRetry}
      />
    );
  }

  return (
    <OverlayProvider>
      <SyncProvider>
        <LibraryFilterProvider>
          <GlobalShortcutsBridge />
          <DbLifecycleBanner />

          <AppShell>
            <Suspense fallback={<PageFallback />}>
              <Routes>
                <Route path="/" element={<DefaultStartRoute />} />
                <Route path="/home" element={<HomePage />} />
                <Route path="/library" element={<LibraryPage />} />
                <Route path="/songs/:id" element={<SongPage />} />
                <Route path="/song/:id" element={<SongPage />} />
                <Route path="/setlists" element={<SetlistsPage />} />
                <Route path="/setlists/:setlistId" element={<SetlistDetailPage />} />
                <Route path="/settings" element={<SettingsPage />} />
                <Route path="/clip" element={<ClipPage />} />
                <Route path="/share-target" element={<ShareTargetPage />} />
                <Route path="*" element={<Navigate to="/" replace />} />
              </Routes>
            </Suspense>
          </AppShell>

          <GlobalModals />
          <PwaUpdateToast />
        </LibraryFilterProvider>
      </SyncProvider>
    </OverlayProvider>
  );
}

export function App() {
  return (
    <ThemeProvider>
      <MusicPrefsProvider>
        <ErrorBoundary variant="app">
          <BrowserRouter>
            <Routes>
              {/* Standalone Zero-Dexie Routes — render above/outside the DB boot gate */}
              <Route
                path="/audio-to-tab"
                element={
                  <Suspense fallback={<PageFallback />}>
                    <AudioToTabPage />
                  </Suspense>
                }
              />
              <Route
                path="/privacy"
                element={
                  <Suspense fallback={<PageFallback />}>
                    <PrivacyPage />
                  </Suspense>
                }
              />
              <Route
                path="/terms"
                element={
                  <Suspense fallback={<PageFallback />}>
                    <TermsPage />
                  </Suspense>
                }
              />
              <Route path="*" element={<AuthenticatedAppWorkspace />} />
            </Routes>
          </BrowserRouter>
        </ErrorBoundary>
      </MusicPrefsProvider>
    </ThemeProvider>
  );
}

export default App;
