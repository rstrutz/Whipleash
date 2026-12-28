import { useEffect, useMemo, useRef, useSyncExternalStore, type ChangeEvent, type ReactNode } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import {
  AudioWaveform,
  ChevronDown,
  FolderPlus,
  Gauge,
  HelpCircle,
  Home,
  Library,
  ListMusic,
  ListPlus,
  Moon,
  Music2,
  Plus,
  Radio,
  Search,
  Settings,
  Sun,
  Trash2,
  Upload,
  Wrench,
  X,
} from 'lucide-react';
import { formatQuickSearchShortcut } from '../../config/shortcuts';
import { useLibraryFilter } from '../../context/LibraryFilterContext';
import { useOverlay } from '../../context/OverlayContext';
import { useTheme } from '../../context/ThemeContext';
import { useBinCount } from '../../db/hooks';
import { useIsDesktop } from '../../hooks/useMediaQuery';
import { formatUserError } from '../../utils/errors';
import { undoSingleIntakeDrop } from '../../utils/intake/batchCommit';
import { metronomeEngine } from '../../utils/metronomeEngine';
import { readStandaloneMetronomeBpm } from '../../utils/metronomePrefs';
import { SyncBanners } from '../sync/SyncBanners';
import { DropdownMenu, type DropdownMenuItem } from '../ui/DropdownMenu';
import { Modal } from '../ui/Modal';
import { WhipleashLogo } from '../WhipleashLogo';

interface AppShellProps {
  children: ReactNode;
}

export function AppShell({ children }: AppShellProps) {
  const location = useLocation();
  const navigate = useNavigate();
  const isDesktop = useIsDesktop();
  const { theme, toggleTheme } = useTheme();
  const { defaultRoute, activeFolderId, openNewSongModal } = useLibraryFilter();
  const {
    stageModeActive,
    openQuickSearch,
    openShortcuts,
    openBin,
    toolsSheetOpen,
    openToolsSheet,
    closeToolsSheet,
    openTuner,
    openMetronomeTool,
    openNewFolder,
    openBulkImport,
    openImportFile,
    registerImportPicker,
    triggerImportPicker,
    globalNotice,
    showGlobalNotice,
    clearGlobalNotice,
    singleIntakeUndo,
    dismissSingleIntakeUndo,
  } = useOverlay();

  const handleUndoSingleIntake = async () => {
    if (!singleIntakeUndo) return;
    const snapshot = singleIntakeUndo;
    dismissSingleIntakeUndo(false);
    try {
      await undoSingleIntakeDrop(snapshot);
      showGlobalNotice('success', `Removed “${snapshot.title}”.`);
    } catch (err) {
      showGlobalNotice('error', formatUserError(err, 'Could not undo song import.'));
    }
  };

  const importInputRef = useRef<HTMLInputElement>(null);
  const pendingImportFolderRef = useRef<string | null | undefined>(undefined);

  useEffect(() => {
    return registerImportPicker((defaultFolderId) => {
      pendingImportFolderRef.current = defaultFolderId;
      importInputRef.current?.click();
    });
  }, [registerImportPicker]);

  const handleGlobalImportFileChange = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    const folderId = pendingImportFolderRef.current;
    pendingImportFolderRef.current = undefined;
    if (!file) return;
    openImportFile(file, folderId);
  };

  const quickSearchLabel = useMemo(() => formatQuickSearchShortcut(), []);

  const isSongRoute = /^\/songs?\//.test(location.pathname);
  const hasFromSetlist = new URLSearchParams(location.search).has('fromSetlist');
  const isHomeRoute =
    location.pathname === '/home' || (location.pathname === '/' && defaultRoute === 'home');
  const isLibraryExactRoute =
    location.pathname === '/library' || (location.pathname === '/' && defaultRoute === 'library');
  const isLibraryActive = isLibraryExactRoute || (isSongRoute && !hasFromSetlist);
  const isSetlistsActive =
    location.pathname.startsWith('/setlists') || (isSongRoute && hasFromSetlist);
  const isSettingsActive = location.pathname.startsWith('/settings');
  const isPrimaryCreateRoute = isHomeRoute || isLibraryExactRoute;

  // Home tab always reaches HomePage (uses / when defaultRoute is home, /home when defaultRoute is library)
  const homeHref = defaultRoute === 'home' ? '/' : '/home';

  // On mobile (< 768px), SongPage renders its own slim ~96px header & hides AppShell top + bottom bars.
  // In Stage Mode, AppShell suppresses global chrome & SyncBanners in-place with ZERO remount of <main>.
  const hideMobileShellBars = (!isDesktop && isSongRoute) || stageModeActive;
  const showDesktopBinPill = !stageModeActive && isDesktop && (isHomeRoute || isLibraryExactRoute);
  const needsBinCount =
    !stageModeActive &&
    (showDesktopBinPill || (!isDesktop && !hideMobileShellBars) || toolsSheetOpen);
  const binCount = useBinCount(needsBinCount);
  const metronomeSnap = useSyncExternalStore(
    metronomeEngine.subscribe,
    metronomeEngine.getSnapshot,
    metronomeEngine.getSnapshot,
  );
  const standaloneMetronomePlaying = metronomeSnap.isPlaying && !isSongRoute;
  const displayMetronomeBpm = metronomeSnap.isPlaying
    ? metronomeSnap.bpm
    : readStandaloneMetronomeBpm();

  const toolsDropdownItems: DropdownMenuItem[] = [
    {
      id: 'tools-tuner',
      label: 'Chromatic Tuner',
      description: 'Tune guitar, bass, or vocals · T',
      icon: <Radio className="h-3.5 w-3.5 text-ink-secondary" />,
      onSelect: openTuner,
      testId: 'desktop-tools-tuner-btn',
    },
    {
      id: 'tools-metronome',
      label: 'Metronome',
      description: metronomeSnap.isPlaying
        ? `${metronomeSnap.bpm} BPM · Playing`
        : isSongRoute
          ? 'Song tempo & options'
          : `${displayMetronomeBpm} BPM`,
      icon: (
        <Gauge
          className={`h-3.5 w-3.5 ${metronomeSnap.isPlaying ? 'text-accent' : 'text-ink-secondary'}`}
        />
      ),
      onSelect: openMetronomeTool,
      testId: 'desktop-tools-metronome-btn',
    },
    {
      id: 'tools-audio-to-tab',
      label: 'Audio to Tab',
      description: 'Draft a tab from audio',
      icon: <AudioWaveform className="h-3.5 w-3.5 text-ink-secondary" />,
      onSelect: () => {
        window.location.assign('/audio-to-tab');
      },
      testId: 'desktop-tools-audio-to-tab-btn',
    },
  ];

  const plusDropdownItems: DropdownMenuItem[] = [
    {
      id: 'new-song',
      label: 'New Song',
      icon: <Music2 className="h-3.5 w-3.5 text-accent" />,
      onSelect: () => openNewSongModal('blank'),
      testId: 'global-plus-new-song',
    },
    {
      id: 'search-song-template',
      label: 'Search song info template',
      icon: <Search className="h-3.5 w-3.5 text-ink-secondary" />,
      onSelect: () => openNewSongModal('template'),
      testId: 'global-plus-search-template',
    },
    {
      id: 'new-folder',
      label: 'New Folder',
      icon: <FolderPlus className="h-3.5 w-3.5 text-accent" />,
      onSelect: openNewFolder,
      testId: 'global-plus-new-folder',
    },
    {
      id: 'bulk-import',
      label: 'Add multiple / Import files',
      icon: <ListPlus className="h-3.5 w-3.5 text-ink-secondary" />,
      onSelect: () =>
        openBulkImport(
          'list',
          activeFolderId === 'all' || activeFolderId === 'unfiled' ? null : activeFolderId,
        ),
      separatorBefore: true,
      testId: 'global-plus-bulk-import',
    },
    {
      id: 'import-bundle',
      label: 'Import .whipleash',
      icon: <Upload className="h-3.5 w-3.5 text-ink-secondary" />,
      onSelect: () => triggerImportPicker(null),
      testId: 'global-plus-import',
    },
  ];

  return (
    <div className="print-shell-root flex h-dvh w-full flex-col overflow-hidden bg-canvas text-ink-primary">
      {/* Single Shared Hidden .whipleash / .zip Import Picker */}
      <input
        ref={importInputRef}
        type="file"
        accept=".whipleash,.zip,application/zip"
        onChange={handleGlobalImportFileChange}
        className="hidden"
        aria-hidden="true"
        tabIndex={-1}
      />

      {/* Desktop 56px Top Bar (>= 768px, hidden in Stage Mode & print) */}
      {isDesktop && !stageModeActive && (
        <header
          data-testid="desktop-top-bar"
          className="no-print shrink-0 border-b border-border-subtle bg-surface-1"
          style={{
            paddingTop: 'env(safe-area-inset-top)',
            paddingLeft: 'env(safe-area-inset-left)',
            paddingRight: 'env(safe-area-inset-right)',
          }}
        >
          <div className="flex min-h-[56px] items-center justify-between gap-2 px-3 py-1 fine-md:h-14 fine-md:min-h-0 fine-md:py-0 lg:gap-3 lg:px-4">
            {/* Left: Brand Logo+LED + Wordmark + Primary Nav */}
            <div className="flex min-w-0 items-center gap-2 lg:gap-4">
              <div className="flex shrink-0 items-center gap-1">
                <WhipleashLogo showStatusLed />
                <Link
                  to={homeHref}
                  className="inline-flex min-h-[44px] items-center whitespace-nowrap rounded-md px-1.5 py-1 text-sm font-semibold tracking-tight text-ink-primary transition-colors hover:text-accent fine-md:min-h-0"
                >
                  Whipleash
                </Link>
              </div>

              <nav aria-label="Main navigation" className="flex items-center gap-0.5 lg:gap-1">
                <Link
                  to={homeHref}
                  aria-current={isHomeRoute ? 'page' : undefined}
                  className={`inline-flex min-h-[44px] items-center gap-1.5 whitespace-nowrap rounded-md px-2 py-2 text-sm font-medium transition-colors fine-md:min-h-0 fine-md:py-1.5 lg:px-2.5 ${
                    isHomeRoute
                      ? 'bg-surface-2 text-ink-primary ring-1 ring-border-strong/70'
                      : 'text-ink-secondary hover:bg-surface-2/70 hover:text-ink-primary'
                  }`}
                >
                  <Home className={`h-3.5 w-3.5 shrink-0 ${isHomeRoute ? 'text-accent' : ''}`} />
                  <span>Home</span>
                </Link>

                <Link
                  to="/library"
                  aria-current={isLibraryActive ? 'page' : undefined}
                  className={`inline-flex min-h-[44px] items-center gap-1.5 whitespace-nowrap rounded-md px-2 py-2 text-sm font-medium transition-colors fine-md:min-h-0 fine-md:py-1.5 lg:px-2.5 ${
                    isLibraryActive
                      ? 'bg-surface-2 text-ink-primary ring-1 ring-border-strong/70'
                      : 'text-ink-secondary hover:bg-surface-2/70 hover:text-ink-primary'
                  }`}
                >
                  <Library
                    className={`h-3.5 w-3.5 shrink-0 ${isLibraryActive ? 'text-accent' : ''}`}
                  />
                  <span>Library</span>
                </Link>

                <Link
                  to="/setlists"
                  aria-current={isSetlistsActive ? 'page' : undefined}
                  className={`inline-flex min-h-[44px] items-center gap-1.5 whitespace-nowrap rounded-md px-2 py-2 text-sm font-medium transition-colors fine-md:min-h-0 fine-md:py-1.5 lg:px-2.5 ${
                    isSetlistsActive
                      ? 'bg-surface-2 text-ink-primary ring-1 ring-border-strong/70'
                      : 'text-ink-secondary hover:bg-surface-2/70 hover:text-ink-primary'
                  }`}
                >
                  <ListMusic
                    className={`h-3.5 w-3.5 shrink-0 ${isSetlistsActive ? 'text-accent' : ''}`}
                  />
                  <span>Setlists</span>
                </Link>
              </nav>
            </div>

            {/* Right: Search (OS-aware) + Tools Dropdown + Unified Plus Dropdown + Theme Toggle + ? + Settings Gear */}
            <div className="flex shrink-0 items-center gap-1 lg:gap-1.5">
              <button
                type="button"
                data-testid="desktop-search-btn"
                onClick={openQuickSearch}
                title={`Quick Search (${quickSearchLabel})`}
                aria-label="Open Quick Search"
                className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center gap-1.5 whitespace-nowrap rounded-lg border border-border-subtle bg-canvas px-2 text-xs text-ink-secondary transition-colors hover:border-border-strong hover:text-ink-primary fine-md:h-9 fine-md:min-h-0 fine-md:min-w-0 lg:gap-2 lg:px-2.5"
              >
                <Search className="h-3.5 w-3.5 shrink-0" />
                <span className="hidden xl:inline">Search</span>
                <kbd
                  data-testid="quick-search-kbd"
                  className="hidden rounded-md border border-border-subtle bg-surface-1 px-1.5 py-0.5 font-mono text-[11px] text-ink-secondary lg:inline"
                >
                  {quickSearchLabel}
                </kbd>
              </button>

              <DropdownMenu
                align="right"
                menuLabel="Practice tools"
                menuWidthClass="w-60"
                menuTestId="desktop-tools-menu"
                items={toolsDropdownItems}
                trigger={({ open, toggle, ariaProps }) => (
                  <button
                    type="button"
                    data-testid="desktop-tools-btn"
                    onClick={toggle}
                    aria-label="Practice tools"
                    title="Practice Tools (Tuner, Metronome & Audio to Tab)"
                    {...ariaProps}
                    className={`inline-flex min-h-[44px] min-w-[44px] select-none items-center justify-center gap-1.5 whitespace-nowrap rounded-lg border px-2 text-xs font-medium transition-colors fine-md:h-9 fine-md:min-h-0 fine-md:min-w-0 lg:px-2.5 ${
                      standaloneMetronomePlaying || open
                        ? 'border-accent-border bg-accent-soft text-accent'
                        : 'border-border-subtle bg-surface-2 text-ink-primary hover:border-border-strong hover:bg-surface-hover'
                    }`}
                  >
                    <Wrench className="h-3.5 w-3.5 shrink-0" />
                    <span>Tools</span>
                    {standaloneMetronomePlaying && (
                      <span
                        data-testid="desktop-tools-active-bpm"
                        className="hidden font-mono text-[11px] font-semibold tabular-nums lg:inline"
                      >
                        {metronomeSnap.bpm}
                      </span>
                    )}
                    <ChevronDown className="h-3 w-3 shrink-0 opacity-75" />
                  </button>
                )}
              />

              <DropdownMenu
                align="right"
                menuLabel="Create or import"
                menuWidthClass="w-60"
                menuTestId="global-plus-menu"
                items={plusDropdownItems}
                trigger={({ toggle, ariaProps }) => (
                  <button
                    type="button"
                    data-testid="global-plus-btn"
                    onClick={toggle}
                    aria-label="Create or import"
                    title="New Song, New Folder, or Import .whipleash"
                    {...ariaProps}
                    className={`inline-flex min-h-[44px] min-w-[44px] items-center justify-center gap-1 rounded-lg px-2.5 text-xs font-semibold transition-colors fine-md:h-9 fine-md:min-h-0 fine-md:min-w-0 ${
                      isPrimaryCreateRoute
                        ? 'bg-accent-bg text-accent-fg hover:bg-accent-bg-hover'
                        : 'border border-border-subtle bg-surface-2 text-ink-primary hover:border-border-strong hover:bg-surface-hover'
                    }`}
                  >
                    <Plus className="h-4 w-4 stroke-[2.5]" />
                    <span className="hidden lg:inline">New</span>
                  </button>
                )}
              />

              <button
                type="button"
                data-testid="desktop-theme-toggle-btn"
                onClick={toggleTheme}
                title={theme === 'dark' ? 'Switch to Outdoor Light theme' : 'Switch to Dark Studio theme'}
                aria-label={
                  theme === 'dark' ? 'Switch to Outdoor Light theme' : 'Switch to Dark Studio theme'
                }
                className="inline-flex h-11 w-11 items-center justify-center rounded-lg border border-border-subtle bg-surface-2 text-ink-secondary transition-colors hover:border-border-strong hover:text-ink-primary fine-md:h-9 fine-md:w-9"
              >
                {theme === 'dark' ? (
                  <Sun className="h-4 w-4 text-accent" />
                ) : (
                  <Moon className="h-4 w-4 text-ink-primary" />
                )}
              </button>

              <button
                type="button"
                data-testid="desktop-shortcuts-btn"
                onClick={openShortcuts}
                title="Guide & Shortcuts (?)"
                aria-label="Guide & Shortcuts"
                className="inline-flex h-11 w-11 items-center justify-center rounded-lg border border-border-subtle bg-surface-2 text-ink-secondary transition-colors hover:border-border-strong hover:text-accent fine-md:h-9 fine-md:w-9"
              >
                <HelpCircle className="h-4 w-4" />
              </button>

              <Link
                to="/settings"
                data-testid="desktop-settings-btn"
                title="Settings & Sync"
                aria-label="Settings & Sync"
                aria-current={isSettingsActive ? 'page' : undefined}
                className={`inline-flex h-11 w-11 items-center justify-center rounded-lg border transition-colors fine-md:h-9 fine-md:w-9 ${
                  isSettingsActive
                    ? 'border-accent-border bg-accent-soft text-accent'
                    : 'border-border-subtle bg-surface-2 text-ink-secondary hover:border-border-strong hover:text-ink-primary'
                }`}
              >
                <Settings className="h-4 w-4" />
              </Link>
            </div>
          </div>
        </header>
      )}

      {/* Mobile Top Bar (< 768px): 4 >=44x44px Targets (hidden on SongPage) */}
      {!isDesktop && !hideMobileShellBars && (
        <header
          data-testid="mobile-top-bar"
          className="shrink-0 border-b border-border-subtle bg-surface-1"
          style={{
            paddingTop: 'env(safe-area-inset-top)',
            paddingLeft: 'env(safe-area-inset-left)',
            paddingRight: 'env(safe-area-inset-right)',
          }}
        >
          <div className="flex h-[52px] items-center justify-between gap-2 px-2">
            {/* Target 1: Brand Logo + Live Sync LED Popover */}
            <WhipleashLogo showStatusLed size="sm" />

            {/* Targets 2, 3, 4: Search · + Dropdown · Settings Gear */}
            <div className="flex items-center gap-1">
              <button
                type="button"
                data-testid="mobile-search-btn"
                onClick={openQuickSearch}
                aria-label="Search songs"
                className="inline-flex h-11 w-11 items-center justify-center rounded-lg text-ink-secondary transition-colors hover:bg-surface-2 hover:text-ink-primary"
              >
                <Search className="h-5 w-5" />
              </button>

              <DropdownMenu
                align="right"
                menuLabel="Create or import"
                menuWidthClass="w-60"
                menuTestId="mobile-plus-menu"
                items={plusDropdownItems}
                trigger={({ toggle, ariaProps }) => (
                  <button
                    type="button"
                    data-testid="mobile-plus-btn"
                    onClick={toggle}
                    aria-label="Create or import"
                    {...ariaProps}
                    className={`inline-flex h-11 w-11 items-center justify-center rounded-lg transition-colors ${
                      isPrimaryCreateRoute
                        ? 'bg-accent-bg text-accent-fg hover:bg-accent-bg-hover'
                        : 'border border-border-subtle bg-surface-2 text-ink-primary hover:border-border-strong hover:bg-surface-hover'
                    }`}
                  >
                    <Plus className="h-5 w-5 stroke-[2.5]" />
                  </button>
                )}
              />

              <Link
                to="/settings"
                data-testid="mobile-settings-btn"
                aria-label="Settings"
                aria-current={isSettingsActive ? 'page' : undefined}
                className={`inline-flex h-11 w-11 items-center justify-center rounded-lg transition-colors ${
                  isSettingsActive
                    ? 'bg-accent-soft text-accent'
                    : 'text-ink-secondary hover:bg-surface-2 hover:text-ink-primary'
                }`}
              >
                <Settings className="h-5 w-5" />
              </Link>
            </div>
          </div>
        </header>
      )}

      {/* Safe-Area SyncBanners (Suppressed in Stage Mode; on Mobile SongPage rendered below slim header) */}
      {!hideMobileShellBars && !stageModeActive && <SyncBanners />}

      {/* Main Content (Fixed JSX slot — zero remount on Stage Mode toggle) */}
      <main className="print-shell-root relative flex min-h-0 flex-1 overflow-hidden">
        {children}

        {/* Desktop Bottom-Right Bin Pill (Home & Library only, docked left on 768-1023px clear of Folders rack) */}
        {showDesktopBinPill && (
          <button
            type="button"
            data-testid="desktop-bin-pill"
            onClick={openBin}
            title="Open Bin (deleted songs & folders)"
            className="fixed bottom-4 left-4 z-30 inline-flex min-h-[44px] items-center gap-1.5 rounded-full border border-border-subtle bg-surface-1 px-3.5 py-1.5 text-xs font-medium text-ink-secondary shadow-lg transition-colors hover:border-border-strong hover:bg-surface-2 hover:text-ink-primary fine-md:min-h-[32px] fine-md:px-3 lg:left-auto lg:right-4"
          >
            <Trash2 className="h-3.5 w-3.5" />
            <span>Bin</span>
            {binCount > 0 && (
              <span
                data-testid="desktop-bin-badge"
                className="rounded-full bg-accent-soft px-1.5 py-0.5 text-[11px] font-semibold text-accent tabular-nums ring-1 ring-accent-border"
              >
                {binCount}
              </span>
            )}
          </button>
        )}

        {/* Single-File Fast Intake 5s Undo Toast (z-40, below z-50 modals) */}
        {singleIntakeUndo && (
          <div
            role="status"
            data-testid="single-intake-undo-toast"
            className="fixed left-1/2 z-40 flex max-w-[calc(100vw-2rem)] -translate-x-1/2 items-center gap-2 rounded-lg border border-border-strong bg-surface-1 px-3 py-2 text-xs text-ink-primary shadow-xl"
            style={{
              bottom: !isDesktop && !hideMobileShellBars
                ? 'calc(4.25rem + env(safe-area-inset-bottom))'
                : 'calc(1rem + env(safe-area-inset-bottom))',
            }}
          >
            <span className="truncate font-medium">
              Added &ldquo;{singleIntakeUndo.title}&rdquo;
            </span>
            <button
              type="button"
              data-testid="single-intake-open-btn"
              onClick={() => {
                const targetId = singleIntakeUndo.songId;
                dismissSingleIntakeUndo(true);
                navigate(`/songs/${targetId}`);
              }}
              className="min-h-[44px] shrink-0 select-none rounded-md border border-border-subtle bg-surface-2 px-2.5 py-1 text-xs font-medium text-ink-primary transition-colors hover:bg-surface-hover fine-md:min-h-[28px]"
            >
              Open
            </button>
            <button
              type="button"
              data-testid="single-intake-undo-btn"
              onClick={() => void handleUndoSingleIntake()}
              className="min-h-[44px] shrink-0 select-none rounded-md bg-accent-soft px-2.5 py-1 text-xs font-semibold text-accent ring-1 ring-accent-border transition-colors hover:bg-accent-soft/80 fine-md:min-h-[28px]"
            >
              Undo
            </button>
            <button
              type="button"
              onClick={() => dismissSingleIntakeUndo(true)}
              aria-label="Dismiss notification"
              className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-md text-ink-secondary hover:bg-surface-2 hover:text-ink-primary fine-md:h-6 fine-md:w-6"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        {/* Global Action Notice Toast */}
        {globalNotice && !singleIntakeUndo && (
          <div
            role={globalNotice.kind === 'error' ? 'alert' : 'status'}
            data-testid="global-notice-toast"
            className={`fixed left-1/2 z-40 flex w-max max-w-[calc(100vw-2rem)] -translate-x-1/2 items-center gap-2 rounded-lg border px-3.5 py-2 text-xs font-medium shadow-xl ${
              globalNotice.kind === 'error'
                ? 'border-danger-border bg-surface-1 text-danger'
                : 'border-success-border bg-surface-1 text-success'
            }`}
            style={{
              bottom: !isDesktop && !hideMobileShellBars
                ? 'calc(4.25rem + env(safe-area-inset-bottom))'
                : 'calc(1rem + env(safe-area-inset-bottom))',
            }}
          >
            <span className="min-w-0 flex-1 line-clamp-2 leading-snug">{globalNotice.text}</span>
            {globalNotice.action && (
              <button
                type="button"
                data-testid={globalNotice.action.testId}
                onClick={() => {
                  const action = globalNotice.action;
                  clearGlobalNotice();
                  action?.onAction();
                }}
                className="min-h-[44px] shrink-0 select-none rounded-md bg-accent-soft px-2.5 py-1 text-xs font-semibold text-accent ring-1 ring-accent-border transition-colors hover:opacity-90 fine-md:min-h-[28px]"
              >
                {globalNotice.action.label}
              </button>
            )}
            <button
              type="button"
              onClick={clearGlobalNotice}
              aria-label="Dismiss notification"
              className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-md text-ink-secondary hover:bg-surface-2 hover:text-ink-primary fine-md:h-6 fine-md:w-6"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}
      </main>

      {/* Mobile 4-Tab Bottom Bar (< 768px, auto-hidden on SongPage) */}
      {!isDesktop && !hideMobileShellBars && (
        <nav
          aria-label="Mobile navigation"
          data-testid="mobile-bottom-nav"
          className="shrink-0 border-t border-border-subtle bg-surface-1"
          style={{
            paddingBottom: 'env(safe-area-inset-bottom)',
            paddingLeft: 'env(safe-area-inset-left)',
            paddingRight: 'env(safe-area-inset-right)',
          }}
        >
          <div className="grid h-14 grid-cols-4">
            <Link
              to={homeHref}
              aria-current={isHomeRoute ? 'page' : undefined}
              className={`flex flex-col items-center justify-center gap-0.5 text-[11px] font-medium transition-colors ${
                isHomeRoute ? 'text-accent' : 'text-ink-secondary hover:text-ink-primary'
              }`}
            >
              <Home className="h-5 w-5" />
              <span>Home</span>
            </Link>

            <Link
              to="/library"
              aria-current={isLibraryActive ? 'page' : undefined}
              className={`flex flex-col items-center justify-center gap-0.5 text-[11px] font-medium transition-colors ${
                isLibraryActive ? 'text-accent' : 'text-ink-secondary hover:text-ink-primary'
              }`}
            >
              <Library className="h-5 w-5" />
              <span>Library</span>
            </Link>

            <Link
              to="/setlists"
              aria-current={isSetlistsActive ? 'page' : undefined}
              className={`flex flex-col items-center justify-center gap-0.5 text-[11px] font-medium transition-colors ${
                isSetlistsActive ? 'text-accent' : 'text-ink-secondary hover:text-ink-primary'
              }`}
            >
              <ListMusic className="h-5 w-5" />
              <span>Setlists</span>
            </Link>

            <button
              type="button"
              data-testid="mobile-tools-tab-btn"
              onClick={openToolsSheet}
              aria-expanded={toolsSheetOpen}
              className={`relative flex flex-col items-center justify-center gap-0.5 text-[11px] font-medium transition-colors ${
                toolsSheetOpen ? 'text-accent' : 'text-ink-secondary hover:text-ink-primary'
              }`}
            >
              <span className="relative">
                <Wrench className="h-5 w-5" />
                {(binCount > 0 || standaloneMetronomePlaying) && (
                  <span
                    aria-hidden="true"
                    className="absolute -right-1.5 -top-0.5 h-2 w-2 rounded-full bg-accent-bg"
                  />
                )}
              </span>
              <span>Tools</span>
            </button>
          </div>
        </nav>
      )}

      {/* Conditionally Mounted Mobile Tools Bottom Sheet */}
      {toolsSheetOpen && (
        <Modal
          open
          onClose={closeToolsSheet}
          title="Tools"
          size="sm"
          mobileSheet
          modalId="mobile-tools-sheet"
          testId="mobile-tools-sheet"
        >
          <div className="space-y-4">
            {/* Practice Tools Section */}
            <div data-testid="mobile-practice-tools-section" className="space-y-1.5">
              <p
                data-testid="mobile-tools-practice-heading"
                className="px-1 text-xs font-medium text-ink-secondary"
              >
                Practice tools
              </p>
              <div className="divide-y divide-border-subtle overflow-hidden rounded-xl border border-border-subtle bg-canvas">
                <button
                  type="button"
                  data-testid="mobile-tools-tuner-btn"
                  onClick={openTuner}
                  className="flex min-h-[48px] w-full select-none items-center gap-3 px-3.5 py-2.5 text-left transition-colors hover:bg-surface-2"
                >
                  <Radio className="h-4 w-4 shrink-0 text-ink-secondary" aria-hidden="true" />
                  <div className="min-w-0 flex-1">
                    <p className="text-xs font-semibold text-ink-primary">Chromatic Tuner</p>
                    <p className="text-[11px] text-ink-secondary">Tune guitar, bass, or vocals</p>
                  </div>
                </button>

                <button
                  type="button"
                  data-testid="mobile-tools-metronome-btn"
                  onClick={openMetronomeTool}
                  className="flex min-h-[48px] w-full select-none items-center justify-between gap-3 px-3.5 py-2.5 text-left transition-colors hover:bg-surface-2"
                >
                  <div className="flex min-w-0 items-center gap-3">
                    <Gauge
                      className={`h-4 w-4 shrink-0 ${
                        metronomeSnap.isPlaying ? 'text-accent' : 'text-ink-secondary'
                      }`}
                      aria-hidden="true"
                    />
                    <div className="min-w-0">
                      <p className="text-xs font-semibold text-ink-primary">Metronome</p>
                      <p className="text-[11px] text-ink-secondary tabular-nums">
                        {metronomeSnap.isPlaying
                          ? `${metronomeSnap.bpm} BPM · Playing`
                          : `${displayMetronomeBpm} BPM`}
                      </p>
                    </div>
                  </div>
                  {metronomeSnap.isPlaying && (
                    <span className="shrink-0 rounded-md bg-accent-soft px-2 py-0.5 text-[11px] font-semibold text-accent ring-1 ring-accent-border">
                      Active
                    </span>
                  )}
                </button>

                <a
                  href="/audio-to-tab"
                  data-testid="mobile-tools-audio-to-tab-btn"
                  onClick={() => {
                    closeToolsSheet();
                  }}
                  className="flex min-h-[48px] w-full select-none items-center gap-3 px-3.5 py-2.5 text-left transition-colors hover:bg-surface-2"
                >
                  <AudioWaveform className="h-4 w-4 shrink-0 text-ink-secondary" aria-hidden="true" />
                  <div className="min-w-0 flex-1">
                    <p className="text-xs font-semibold text-ink-primary">Audio to Tab</p>
                    <p className="text-[11px] text-ink-secondary">Draft a tab from audio</p>
                  </div>
                </a>
              </div>
            </div>

            {/* Workspace Utilities (Theme, Guide & Bin) */}
            <div className="space-y-1.5">
              <p
                data-testid="mobile-tools-workspace-heading"
                className="px-1 text-xs font-medium text-ink-secondary"
              >
                Workspace
              </p>
              <div className="divide-y divide-border-subtle overflow-hidden rounded-xl border border-border-subtle bg-canvas">
                <button
                  type="button"
                  data-testid="mobile-theme-toggle-btn"
                  onClick={() => {
                    toggleTheme();
                  }}
                  className="flex min-h-[48px] w-full select-none items-center justify-between gap-3 px-3.5 py-2.5 text-left transition-colors hover:bg-surface-2"
                >
                  <div className="flex min-w-0 items-center gap-3">
                    {theme === 'dark' ? (
                      <Sun className="h-4 w-4 shrink-0 text-accent" aria-hidden="true" />
                    ) : (
                      <Moon className="h-4 w-4 shrink-0 text-ink-secondary" aria-hidden="true" />
                    )}
                    <div className="min-w-0">
                      <p className="text-xs font-semibold text-ink-primary">
                        {theme === 'dark' ? 'Switch to Outdoor Light' : 'Switch to Dark Studio'}
                      </p>
                      <p className="text-[11px] text-ink-secondary">
                        Current: {theme === 'dark' ? 'Dark Studio' : 'Outdoor High-Contrast Light'}
                      </p>
                    </div>
                  </div>
                  <span className="shrink-0 text-xs font-medium text-ink-secondary">Flip</span>
                </button>

                <button
                  type="button"
                  data-testid="mobile-shortcuts-btn"
                  onClick={() => {
                    closeToolsSheet();
                    openShortcuts();
                  }}
                  className="flex min-h-[48px] w-full select-none items-center gap-3 px-3.5 py-2.5 text-left transition-colors hover:bg-surface-2"
                >
                  <HelpCircle className="h-4 w-4 shrink-0 text-ink-secondary" aria-hidden="true" />
                  <div className="min-w-0">
                    <p className="text-xs font-semibold text-ink-primary">Guide &amp; Shortcuts</p>
                    <p className="text-[11px] text-ink-secondary">
                      Keyboard shortcuts and pedal controls
                    </p>
                  </div>
                </button>

                <button
                  type="button"
                  data-testid="mobile-tools-bin-btn"
                  onClick={() => {
                    closeToolsSheet();
                    openBin();
                  }}
                  className="flex min-h-[48px] w-full select-none items-center justify-between gap-3 px-3.5 py-2.5 text-left transition-colors hover:bg-surface-2"
                >
                  <div className="flex min-w-0 items-center gap-3">
                    <Trash2 className="h-4 w-4 shrink-0 text-ink-secondary" aria-hidden="true" />
                    <div className="min-w-0">
                      <p className="text-xs font-semibold text-ink-primary">Bin</p>
                      <p className="text-[11px] text-ink-secondary">
                        Recover deleted songs and folders
                      </p>
                    </div>
                  </div>
                  {binCount > 0 && (
                    <span
                      data-testid="mobile-tools-bin-badge"
                      className="shrink-0 rounded-full bg-accent-soft px-2 py-0.5 text-xs font-semibold text-accent tabular-nums ring-1 ring-accent-border"
                    >
                      {binCount}
                    </span>
                  )}
                </button>
              </div>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}
