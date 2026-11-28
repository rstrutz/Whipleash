import { Link } from 'react-router-dom';
import { AlertTriangle, CloudDownload, RefreshCw, X } from 'lucide-react';
import { useSync } from '../../context/SyncContext';

export function SyncBanners() {
  const {
    reconnectNeeded,
    pausedMediaRemaining,
    conflicts,
    isSyncing,
    progress,
    syncError,
    connectGoogleDrive,
    dismissConflicts,
    dismissReconnectBanner,
    clearSyncError,
  } = useSync();

  const showCachingBar = isSyncing && progress?.phase === 'caching-media';

  if (!reconnectNeeded && conflicts.length === 0 && !showCachingBar && !syncError) {
    return null;
  }

  return (
    <div className="shrink-0 divide-y divide-zinc-800/80 border-b border-zinc-800/80">
      {/* Live Sequential Option A Media Caching Progress */}
      {showCachingBar && progress && (
        <div
          role="status"
          aria-live="polite"
          className="flex items-center justify-between gap-3 bg-[#111113] px-3 py-1.5 text-xs text-zinc-300 md:px-4"
        >
          <div className="flex min-w-0 items-center gap-2">
            <CloudDownload className="h-3.5 w-3.5 shrink-0 animate-pulse text-amber-400" />
            <span className="truncate font-medium">{progress.label}</span>
          </div>
          {progress.total && progress.total > 0 && (
            <div className="hidden h-1.5 w-28 overflow-hidden rounded-full bg-zinc-800 sm:block">
              <div
                className="h-full bg-amber-400 transition-all"
                style={{
                  width: `${Math.min(
                    100,
                    Math.round(((progress.completed ?? 0) / progress.total) * 100),
                  )}%`,
                }}
              />
            </div>
          )}
        </div>
      )}

      {/* One-Tap Reconnect Banner on Mid-Batch 401 / Token Expiry */}
      {reconnectNeeded && (
        <div
          role="alert"
          data-testid="sync-reconnect-banner"
          className="flex flex-wrap items-center justify-between gap-2 bg-amber-500/10 px-3 py-2 text-xs text-amber-200 md:px-4"
        >
          <div className="flex min-w-0 items-center gap-2">
            <RefreshCw className="h-3.5 w-3.5 shrink-0 text-amber-400" />
            <span>
              Google Drive session expired.
              {pausedMediaRemaining > 0
                ? ` Already downloaded files are saved — ${pausedMediaRemaining} remaining.`
                : ' Reconnect to resume syncing.'}
            </span>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              onClick={() => connectGoogleDrive()}
              className="rounded-md bg-amber-500 px-2.5 py-1 text-xs font-semibold text-zinc-950 transition-colors hover:bg-amber-400"
            >
              Reconnect Google Drive to Resume
            </button>
            <button
              type="button"
              onClick={dismissReconnectBanner}
              aria-label="Dismiss reconnect banner"
              className="rounded p-1 text-amber-300/70 hover:bg-amber-500/20 hover:text-amber-200"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      )}

      {/* Dismissible 3-Way Conflict Copy Banner */}
      {conflicts.length > 0 && (
        <div
          role="alert"
          data-testid="sync-conflict-banner"
          className="flex flex-wrap items-start justify-between gap-2 bg-rose-500/10 px-3 py-2 text-xs text-rose-200 md:px-4"
        >
          <div className="flex min-w-0 flex-1 items-start gap-2">
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-400" />
            <div className="min-w-0 space-y-1">
              <p className="font-medium text-rose-100">
                Sync conflict preserved without data loss ({conflicts.length}{' '}
                {conflicts.length === 1 ? 'copy' : 'copies'} created):
              </p>
              <div className="flex flex-wrap gap-1.5">
                {conflicts.map((c) => (
                  <Link
                    key={c.conflictId}
                    to={
                      c.kind === 'song'
                        ? `/songs/${c.conflictId}`
                        : `/setlists/${c.conflictId}`
                    }
                    className="inline-flex items-center rounded bg-rose-500/20 px-2 py-0.5 text-[11px] font-medium text-rose-100 ring-1 ring-rose-500/40 hover:bg-rose-500/30"
                  >
                    {c.conflictTitle}
                  </Link>
                ))}
              </div>
            </div>
          </div>

          <button
            type="button"
            onClick={dismissConflicts}
            aria-label="Dismiss conflict banner"
            className="rounded p-1 text-rose-300/70 hover:bg-rose-500/20 hover:text-rose-100"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Non-401 Sync Error Banner */}
      {syncError && !reconnectNeeded && (
        <div
          role="alert"
          className="flex items-center justify-between gap-2 bg-zinc-900 px-3 py-1.5 text-xs text-rose-300 md:px-4"
        >
          <span className="truncate">{syncError}</span>
          <button
            type="button"
            onClick={clearSyncError}
            aria-label="Dismiss sync error"
            className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}
    </div>
  );
}
