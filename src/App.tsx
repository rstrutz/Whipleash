import { lazy, Suspense, useCallback, useEffect, useState } from 'react';
import { BrowserRouter, Link, Navigate, Route, Routes } from 'react-router-dom';
import { AlertTriangle, Database, RefreshCw } from 'lucide-react';
import { subscribeDbLifecycle, type DbLifecycleEvent } from './db';
import { ensureSeeded } from './db/seed';
import { LibraryFilterProvider, useLibraryFilter } from './context/LibraryFilterContext';
import { OverlayProvider, useOverlay } from './context/OverlayContext';
import { SyncProvider } from './context/SyncContext';
import { useShortcuts } from './hooks/useShortcuts';
import { formatUserError } from './utils/errors';
import { ErrorBoundary } from './components/ErrorBoundary';
import { AppShell } from './components/layout/AppShell';
import { PwaUpdateToast } from './components/PwaUpdateToast';
import { NewSongModal } from './components/library/NewSongModal';
import { QuickSearchModal } from './components/overlays/QuickSearchModal';
import { ShortcutsModal } from './components/overlays/ShortcutsModal';

// Route-level code splitting so heavy views and dependencies never block initial paint
const LibraryPage = lazy(() => import('./pages/LibraryPage'));
const SongPage = lazy(() => import('./pages/SongPage'));
const SetlistsPage = lazy(() => import('./pages/SetlistsPage'));
const SetlistDetailPage = lazy(() => import('./pages/SetlistDetailPage'));
const SettingsPage = lazy(() => import('./pages/SettingsPage'));
const PrivacyPage = lazy(() => import('./pages/PrivacyPage'));
const TermsPage = lazy(() => import('./pages/TermsPage'));

function PageFallback() {
  return (
    <div className="flex h-full w-full items-center justify-center bg-[#09090b] text-xs text-zinc-400">
      Loading…
    </div>
  );
}

function GlobalShortcutsBridge() {
  const { openQuickSearch, dismissTopLayer } = useOverlay();

  useShortcuts({
    QUICK_SEARCH: openQuickSearch,
    DISMISS_OVERLAY: dismissTopLayer,
  });

  return null;
}

/**
 * Conditionally mounts modals ONLY when open so closed modals hold ZERO Dexie live queries.
 */
function GlobalModals() {
  const { isNewSongOpen } = useLibraryFilter();
  const { quickSearchOpen, shortcutsOpen } = useOverlay();

  return (
    <>
      {isNewSongOpen && <NewSongModal />}
      {quickSearchOpen && <QuickSearchModal />}
      {shortcutsOpen && <ShortcutsModal />}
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
      className="fixed inset-x-0 top-0 z-[60] flex flex-wrap items-center justify-between gap-2 border-b border-amber-500/40 bg-[#18181b]/95 px-4 py-2.5 text-xs text-amber-200 shadow-lg backdrop-blur-md"
      style={{ paddingTop: 'max(0.625rem, env(safe-area-inset-top))' }}
    >
      <div className="flex min-w-0 items-center gap-2">
        <AlertTriangle className="h-4 w-4 shrink-0 text-amber-400" />
        <span>
          {event === 'versionchange'
            ? 'Whipleash was updated in another tab. Reload this tab to continue safely.'
            : 'Another open Whipleash tab is blocking a database update. Close other tabs or reload.'}
        </span>
      </div>
      <button
        type="button"
        onClick={() => window.location.reload()}
        className="inline-flex shrink-0 items-center gap-1.5 rounded-md bg-amber-500 px-3 py-1 text-xs font-semibold text-zinc-950 transition-colors hover:bg-amber-400"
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
      className="flex h-dvh w-full flex-col items-center justify-center overflow-y-auto bg-[#09090b] px-6 py-12 text-center text-zinc-100"
    >
      <div className="w-full max-w-md rounded-xl border border-zinc-800 bg-[#111113] p-6 shadow-2xl">
        <span className="mx-auto mb-3 flex h-11 w-11 items-center justify-center rounded-xl border border-amber-500/30 bg-amber-500/10 text-amber-400">
          <Database className="h-5 w-5" />
        </span>
        <h1 className="text-base font-semibold text-zinc-100">
          Could not open local storage
        </h1>
        <p className="mt-2 text-xs leading-relaxed text-zinc-400">
          Whipleash stores your songbook offline in your browser&apos;s IndexedDB database. This
          usually happens in Private / Incognito browsing (such as Firefox Private Browsing), when
          browser storage is completely full, or when cookies and site data are blocked.
        </p>

        <ul className="mt-3 space-y-1.5 rounded-lg border border-zinc-800/80 bg-[#09090b] p-3 text-left text-xs text-zinc-300">
          <li>• Switch to a normal (non-private) browser window.</li>
          <li>• Check that site storage / cookies are allowed for this site.</li>
          <li>• Free up disk space if your device storage is full, then retry.</li>
        </ul>

        <p className="mt-3 break-words font-mono text-[11px] text-zinc-400">
          {errorMessage}
        </p>

        <div className="mt-5 flex flex-wrap items-center justify-center gap-2">
          <button
            type="button"
            onClick={onRetry}
            className="inline-flex items-center gap-1.5 rounded-md bg-amber-500 px-3.5 py-2 text-xs font-semibold text-zinc-950 transition-colors hover:bg-amber-400"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            <span>Retry</span>
          </button>
          <Link
            to="/privacy"
            className="inline-flex items-center rounded-md bg-[#18181b] px-3.5 py-2 text-xs font-medium text-zinc-200 ring-1 ring-zinc-700 transition-colors hover:bg-zinc-800"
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
      })
      .catch((err) => {
        console.error('Failed to initialize Whipleash database:', err);
        if (!active) return;
        setBootError(
          formatUserError(
            err,
            'IndexedDB could not be opened in this browser session.',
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

  if (bootState === 'loading') {
    return (
      <div className="flex h-dvh w-full items-center justify-center bg-[#09090b] text-xs text-zinc-400">
        Initializing Whipleash…
      </div>
    );
  }

  if (bootState === 'error') {
    return (
      <DbBootRecoveryScreen
        errorMessage={bootError ?? 'IndexedDB unavailable.'}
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
                <Route path="/" element={<LibraryPage />} />
                <Route path="/songs/:id" element={<SongPage />} />
                <Route path="/setlists" element={<SetlistsPage />} />
                <Route path="/setlists/:setlistId" element={<SetlistDetailPage />} />
                <Route path="/settings" element={<SettingsPage />} />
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
    <ErrorBoundary variant="app">
      <BrowserRouter>
        <Routes>
          {/* Standalone Zero-Dexie Legal Routes — render above/outside the DB boot gate */}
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
  );
}

export default App;
