import { useEffect, useState } from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { ensureSeeded } from './db/seed';
import { LibraryFilterProvider } from './context/LibraryFilterContext';
import { OverlayProvider, useOverlay } from './context/OverlayContext';
import { SyncProvider } from './context/SyncContext';
import { useShortcuts } from './hooks/useShortcuts';
import { AppShell } from './components/layout/AppShell';
import { PwaUpdateToast } from './components/PwaUpdateToast';
import { NewSongModal } from './components/library/NewSongModal';
import { QuickSearchModal } from './components/overlays/QuickSearchModal';
import { ShortcutsModal } from './components/overlays/ShortcutsModal';
import { LibraryPage } from './pages/LibraryPage';
import { SongPage } from './pages/SongPage';
import { SetlistsPage } from './pages/SetlistsPage';
import { SetlistDetailPage } from './pages/SetlistDetailPage';
import { SettingsPage } from './pages/SettingsPage';

function GlobalShortcutsBridge() {
  const { openQuickSearch, dismissTopLayer } = useOverlay();

  useShortcuts({
    QUICK_SEARCH: openQuickSearch,
    DISMISS_OVERLAY: dismissTopLayer,
  });

  return null;
}

export function App() {
  const [ready, setReady] = useState(false);

  useEffect(() => {
    let active = true;
    ensureSeeded()
      .catch((err) => {
        console.error('Failed to initialize Whipleash database:', err);
      })
      .finally(() => {
        if (active) setReady(true);
      });
    return () => {
      active = false;
    };
  }, []);

  if (!ready) {
    return (
      <div className="flex h-dvh w-full items-center justify-center bg-[#09090b] text-xs text-zinc-500">
        Initializing Whipleash…
      </div>
    );
  }

  return (
    <BrowserRouter>
      <OverlayProvider>
        <SyncProvider>
          <LibraryFilterProvider>
            <GlobalShortcutsBridge />

            <AppShell>
              <Routes>
                <Route path="/" element={<LibraryPage />} />
                <Route path="/songs/:id" element={<SongPage />} />
                <Route path="/setlists" element={<SetlistsPage />} />
                <Route path="/setlists/:setlistId" element={<SetlistDetailPage />} />
                <Route path="/settings" element={<SettingsPage />} />
                <Route path="*" element={<Navigate to="/" replace />} />
              </Routes>
            </AppShell>

            <NewSongModal />
            <QuickSearchModal />
            <ShortcutsModal />
            <PwaUpdateToast />
          </LibraryFilterProvider>
        </SyncProvider>
      </OverlayProvider>
    </BrowserRouter>
  );
}

export default App;
