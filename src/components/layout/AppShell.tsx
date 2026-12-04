import type { ReactNode } from 'react';
import { Link, useLocation } from 'react-router-dom';
import {
  Cloud,
  CloudOff,
  HelpCircle,
  Library,
  ListMusic,
  Plus,
  RefreshCw,
  Search,
  Settings,
} from 'lucide-react';
import { useIsDesktop } from '../../hooks/useMediaQuery';
import { useLibraryFilter } from '../../context/LibraryFilterContext';
import { useOverlay } from '../../context/OverlayContext';
import { useSync } from '../../context/SyncContext';
import { getProviderLabel } from '../../sync/providers';
import { SyncBanners } from '../sync/SyncBanners';

interface AppShellProps {
  children: ReactNode;
}

export function AppShell({ children }: AppShellProps) {
  const location = useLocation();
  const isDesktop = useIsDesktop();
  const { openNewSongModal } = useLibraryFilter();
  const { openQuickSearch, openShortcuts } = useOverlay();
  const {
    statusPill,
    activeConnection,
    isSyncing,
    isOnline,
    isConnected,
    progress,
    syncNow,
    reconnectActiveProvider,
  } = useSync();

  const providerLabel = activeConnection ? getProviderLabel(activeConnection.provider) : 'Cloud Sync';

  const isSongRoute = location.pathname.startsWith('/songs/');
  const hasFromSetlist = new URLSearchParams(location.search).has('fromSetlist');
  const isSetlistsActive =
    location.pathname.startsWith('/setlists') || (isSongRoute && hasFromSetlist);
  const isLibraryActive =
    location.pathname === '/' || (isSongRoute && !hasFromSetlist);
  const isSettingsActive = location.pathname.startsWith('/settings');

  // On mobile (< 768px), opening a song takes over the full screen with its own back/traversal header
  const hideTopNav = !isDesktop && isSongRoute;

  const pillConfig =
    statusPill === 'offline'
      ? {
          label: 'Offline',
          dotClass: 'bg-zinc-500',
          pillClass: 'border-zinc-800 bg-[#18181b] text-zinc-400',
        }
      : statusPill === 'syncing'
        ? {
            label:
              progress?.phase === 'caching-media' && progress.total
                ? `Caching ${progress.completed ?? 0}/${progress.total}`
                : 'Syncing…',
            dotClass: 'bg-amber-400 animate-pulse',
            pillClass: 'border-amber-500/40 bg-amber-500/10 text-amber-300',
          }
        : statusPill === 'reconnect'
          ? {
              label: 'Reconnect Needed',
              dotClass: 'bg-amber-400',
              pillClass: 'border-amber-500/40 bg-amber-500/10 text-amber-300',
            }
          : statusPill === 'synced'
            ? {
                label: 'Synced',
                dotClass: 'bg-emerald-400',
                pillClass: 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300',
              }
            : {
                label: 'Local',
                dotClass: 'bg-zinc-500',
                pillClass: 'border-zinc-800 bg-[#18181b] text-zinc-400',
              };

  return (
    <div className="flex h-dvh w-full flex-col overflow-hidden bg-[#09090b] text-zinc-100">
      {!hideTopNav && (
        <header
          className="shrink-0 border-b border-zinc-800/80 bg-[#111113]"
          style={{
            paddingTop: 'env(safe-area-inset-top)',
            paddingLeft: 'env(safe-area-inset-left)',
            paddingRight: 'env(safe-area-inset-right)',
          }}
        >
          <div className="flex h-12 items-center justify-between gap-1.5 px-2.5 sm:gap-2 sm:px-3 md:px-4">
            {/* Brand + Navigation Tabs */}
            <div className="flex min-w-0 items-center gap-1.5 sm:gap-3 md:gap-5">
              <Link
                to="/"
                className="flex shrink-0 items-center gap-2 rounded-md py-1 pr-0.5 text-zinc-100 transition-opacity hover:opacity-90 sm:pr-1"
              >
                <span className="flex h-7 w-7 items-center justify-center rounded-md border border-zinc-800 bg-[#09090b] shadow-inner">
                  <svg
                    viewBox="0 0 32 32"
                    className="h-4.5 w-4.5"
                    fill="none"
                    aria-hidden="true"
                  >
                    <path
                      d="M5 10 L10 23 L16 13 L22 23 L27 10"
                      stroke="#f59e0b"
                      strokeWidth="2.8"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                    <circle cx="16" cy="7" r="1.75" fill="#10b981" />
                  </svg>
                </span>
                <span className="hidden text-sm font-semibold tracking-tight text-zinc-100 sm:inline">
                  Whipleash
                </span>
              </Link>

              <nav aria-label="Main navigation" className="flex items-center gap-0.5 sm:gap-1">
                <Link
                  to="/"
                  className={`flex items-center gap-1 rounded-md px-2 py-1.5 text-xs font-medium transition-colors sm:gap-1.5 sm:px-2.5 sm:text-[13px] ${
                    isLibraryActive
                      ? 'bg-[#18181b] text-zinc-100 ring-1 ring-zinc-700/70'
                      : 'text-zinc-400 hover:bg-zinc-800/60 hover:text-zinc-200'
                  }`}
                >
                  <Library className={`h-3.5 w-3.5 shrink-0 ${isLibraryActive ? 'text-amber-400' : ''}`} />
                  <span>Library</span>
                </Link>

                <Link
                  to="/setlists"
                  className={`flex items-center gap-1 rounded-md px-2 py-1.5 text-xs font-medium transition-colors sm:gap-1.5 sm:px-2.5 sm:text-[13px] ${
                    isSetlistsActive
                      ? 'bg-[#18181b] text-zinc-100 ring-1 ring-zinc-700/70'
                      : 'text-zinc-400 hover:bg-zinc-800/60 hover:text-zinc-200'
                  }`}
                >
                  <ListMusic className={`h-3.5 w-3.5 shrink-0 ${isSetlistsActive ? 'text-amber-400' : ''}`} />
                  <span>Setlists</span>
                </Link>

                <Link
                  to="/settings"
                  className={`flex items-center gap-1 rounded-md px-2 py-1.5 text-xs font-medium transition-colors sm:gap-1.5 sm:px-2.5 sm:text-[13px] ${
                    isSettingsActive
                      ? 'bg-[#18181b] text-zinc-100 ring-1 ring-zinc-700/70'
                      : 'text-zinc-400 hover:bg-zinc-800/60 hover:text-zinc-200'
                  }`}
                >
                  <Settings className={`h-3.5 w-3.5 shrink-0 ${isSettingsActive ? 'text-amber-400' : ''}`} />
                  <span>Settings</span>
                </Link>
              </nav>
            </div>

            {/* Right Quick Actions: Sync Status Pill + Sync Now + Search + Shortcuts + New Song */}
            <div className="flex shrink-0 items-center gap-1 sm:gap-1.5">
              {/* Top Bar Sync Status Pill */}
              {statusPill === 'reconnect' ? (
                <button
                  type="button"
                  onClick={() => void reconnectActiveProvider()}
                  data-testid="sync-status-pill"
                  title={`Reconnect ${providerLabel}`}
                  className={`hidden items-center gap-1.5 rounded-full border px-2 py-1 text-[11px] font-medium transition-colors hover:bg-amber-500/20 lg:inline-flex ${pillConfig.pillClass}`}
                >
                  <span className={`h-1.5 w-1.5 rounded-full ${pillConfig.dotClass}`} />
                  <span>{pillConfig.label}</span>
                </button>
              ) : (
                <Link
                  to="/settings"
                  data-testid="sync-status-pill"
                  title={`Sync status: ${pillConfig.label}`}
                  className={`hidden items-center gap-1.5 rounded-full border px-2 py-1 text-[11px] font-medium transition-colors hover:opacity-90 lg:inline-flex ${pillConfig.pillClass}`}
                >
                  {statusPill === 'offline' ? (
                    <CloudOff className="h-3 w-3" />
                  ) : (
                    <span className={`h-1.5 w-1.5 rounded-full ${pillConfig.dotClass}`} />
                  )}
                  <span>{pillConfig.label}</span>
                </Link>
              )}

              {/* Manual Sync Now Button (shown when connected & online) */}
              {isConnected && isOnline && (
                <button
                  type="button"
                  onClick={() => void syncNow()}
                  disabled={isSyncing}
                  title="Sync Now"
                  aria-label="Sync Now"
                  className="inline-flex h-7 items-center gap-1 rounded-md border border-zinc-800 bg-[#18181b] px-2 text-xs text-zinc-300 transition-colors hover:border-zinc-700 hover:text-zinc-100 disabled:opacity-50"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${isSyncing ? 'animate-spin text-amber-400' : ''}`} />
                  <span className="hidden xl:inline">Sync Now</span>
                </button>
              )}

              {/* Compact Mobile/Tablet Sync Status Icon */}
              {!isConnected && (
                <Link
                  to="/settings"
                  title={`Cloud Sync: ${pillConfig.label}`}
                  aria-label={`Sync status: ${pillConfig.label}`}
                  className="hidden h-7 w-7 items-center justify-center rounded-md border border-zinc-800 bg-[#18181b] text-zinc-400 transition-colors hover:border-zinc-700 hover:text-zinc-100 sm:inline-flex lg:hidden"
                >
                  {statusPill === 'offline' ? (
                    <CloudOff className="h-3.5 w-3.5" />
                  ) : (
                    <Cloud className="h-3.5 w-3.5" />
                  )}
                </Link>
              )}

              <button
                type="button"
                onClick={openQuickSearch}
                title="Quick Search (Ctrl/⌘ + K)"
                aria-label="Open Quick Search"
                className="inline-flex h-7 items-center gap-1.5 rounded-md border border-zinc-800 bg-[#18181b] px-2 text-xs text-zinc-400 transition-colors hover:border-zinc-700 hover:text-zinc-100"
              >
                <Search className="h-3.5 w-3.5" />
                <kbd className="hidden font-mono text-[10px] text-zinc-500 md:inline">
                  Ctrl+K
                </kbd>
              </button>

              <button
                type="button"
                onClick={openShortcuts}
                title="Keyboard Shortcuts"
                aria-label="Keyboard Shortcuts"
                className="hidden h-7 w-7 items-center justify-center rounded-md border border-zinc-800 bg-[#18181b] text-zinc-400 transition-colors hover:border-zinc-700 hover:text-amber-300 md:inline-flex"
              >
                <HelpCircle className="h-3.5 w-3.5" />
              </button>

              {isLibraryActive && (
                <button
                  type="button"
                  onClick={openNewSongModal}
                  aria-label="New Song"
                  className="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md bg-amber-500 px-2 text-xs font-semibold text-zinc-950 transition-colors hover:bg-amber-400 active:bg-amber-500 sm:px-2.5"
                >
                  <Plus className="h-3.5 w-3.5 stroke-[2.5]" />
                  <span className="hidden sm:inline">New Song</span>
                </button>
              )}
            </div>
          </div>
        </header>
      )}

      <SyncBanners />

      <main className="flex min-h-0 flex-1 overflow-hidden">{children}</main>
    </div>
  );
}
