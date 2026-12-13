import { Link } from 'react-router-dom';
import { AlertTriangle, CloudDownload, RefreshCw, ShieldAlert, X } from 'lucide-react';
import { useSync } from '../../context/SyncContext';
import { getProviderLabel } from '../../sync/providers';

export function SyncBanners() {
  const {
    activeConnection,
    reconnectNeeded,
    pausedMediaRemaining,
    conflicts,
    isSyncing,
    progress,
    syncError,
    oauthError,
    schemaTooNewVersion,
    mediaErrors,
    reconnectActiveProvider,
    dismissConflicts,
    dismissReconnectBanner,
    clearSyncError,
    clearOAuthError,
    clearMediaErrors,
  } = useSync();

  const providerLabel = activeConnection
    ? getProviderLabel(activeConnection.provider)
    : 'Cloud Sync';

  const showTransferBar =
    isSyncing &&
    (progress?.phase === 'caching-media' ||
      progress?.phase === 'uploading-media' ||
      progress?.phase === 'ingesting-inbox');

  if (
    schemaTooNewVersion === null &&
    !oauthError &&
    !reconnectNeeded &&
    conflicts.length === 0 &&
    !showTransferBar &&
    !syncError &&
    mediaErrors.length === 0
  ) {
    return null;
  }

  return (
    <div
      data-testid="sync-banners"
      className="shrink-0 divide-y divide-border-subtle border-b border-border-subtle"
      style={{
        paddingLeft: 'env(safe-area-inset-left)',
        paddingRight: 'env(safe-area-inset-right)',
      }}
    >
      {/* Forward-Compat Refuse-Overwrite Banner */}
      {schemaTooNewVersion !== null && (
        <div
          role="alert"
          data-testid="sync-schema-too-new-banner"
          className="flex flex-wrap items-center justify-between gap-2 bg-danger-soft px-3 py-2 text-xs text-danger md:px-4"
        >
          <div className="flex min-w-0 items-center gap-2">
            <ShieldAlert className="h-4 w-4 shrink-0 text-danger" />
            <span>
              Cloud library uses a newer Whipleash format (v{schemaTooNewVersion}). Sync is paused
              to avoid overwriting newer cloud data. Reload or update Whipleash first.
            </span>
          </div>
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="shrink-0 rounded-md bg-danger-bg px-2.5 py-1 text-xs font-semibold text-danger-fg transition-colors hover:bg-danger-bg-hover"
          >
            Reload App
          </button>
        </div>
      )}

      {/* Sign-In Callback / Launch Failure Banner */}
      {oauthError && (
        <div
          role="alert"
          data-testid="sync-oauth-error-banner"
          className="flex items-center justify-between gap-2 bg-accent-soft px-3 py-2 text-xs text-ink-primary md:px-4"
        >
          <div className="flex min-w-0 items-center gap-2">
            <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-accent" />
            <span className="min-w-0 break-words">{oauthError}</span>
          </div>
          <button
            type="button"
            onClick={clearOAuthError}
            aria-label="Dismiss sign-in error"
            className="shrink-0 rounded-md p-1 text-ink-secondary hover:bg-surface-2 hover:text-ink-primary"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Live Sequential Media Transfer Progress */}
      {showTransferBar && progress && (
        <div
          role="status"
          aria-live="polite"
          className="flex items-center justify-between gap-3 bg-surface-1 px-3 py-1.5 text-xs text-ink-secondary md:px-4"
        >
          <div className="flex min-w-0 items-center gap-2">
            <CloudDownload className="h-3.5 w-3.5 shrink-0 animate-pulse text-accent" />
            <span className="truncate font-medium text-ink-primary">{progress.label}</span>
          </div>
          {progress.total && progress.total > 0 && (
            <div className="hidden h-1.5 w-28 overflow-hidden rounded-full bg-surface-2 sm:block">
              <div
                className="h-full bg-accent-bg transition-all"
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

      {/* One-Tap Provider-Aware Reconnect Banner on Mid-Batch 401 / Token Expiry */}
      {reconnectNeeded && (
        <div
          role="alert"
          data-testid="sync-reconnect-banner"
          className="flex flex-wrap items-center justify-between gap-2 bg-accent-soft px-3 py-2 text-xs text-ink-primary md:px-4"
        >
          <div className="flex min-w-0 items-center gap-2">
            <RefreshCw className="h-3.5 w-3.5 shrink-0 text-accent" />
            <span>
              {providerLabel} session expired.
              {pausedMediaRemaining > 0
                ? ` Already downloaded files are saved (${pausedMediaRemaining} remaining).`
                : ' Reconnect to resume syncing.'}
            </span>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              onClick={() => void reconnectActiveProvider()}
              className="rounded-md bg-accent-bg px-2.5 py-1 text-xs font-semibold text-accent-fg transition-colors hover:bg-accent-bg-hover"
            >
              Reconnect {providerLabel} to Resume
            </button>
            <button
              type="button"
              onClick={dismissReconnectBanner}
              aria-label="Dismiss reconnect banner"
              className="rounded-md p-1 text-ink-secondary hover:bg-surface-2 hover:text-ink-primary"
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
          className="flex flex-wrap items-start justify-between gap-2 bg-danger-soft px-3 py-2 text-xs text-ink-primary md:px-4"
        >
          <div className="flex min-w-0 flex-1 items-start gap-2">
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-danger" />
            <div className="min-w-0 space-y-1">
              <p className="font-medium text-danger">
                Sync conflict preserved without data loss ({conflicts.length}{' '}
                {conflicts.length === 1 ? 'copy' : 'copies'} created):
              </p>
              <div className="flex flex-wrap gap-1.5">
                {conflicts.map((c) =>
                  c.kind === 'folder' ? (
                    <span
                      key={c.conflictId}
                      className="inline-flex items-center rounded-md bg-danger-soft px-2 py-0.5 text-[11px] font-medium text-danger ring-1 ring-danger-border"
                    >
                      Folder: {c.conflictTitle}
                    </span>
                  ) : (
                    <Link
                      key={c.conflictId}
                      to={
                        c.kind === 'song'
                          ? `/songs/${c.conflictId}`
                          : `/setlists/${c.conflictId}`
                      }
                      className="inline-flex items-center rounded-md bg-danger-soft px-2 py-0.5 text-[11px] font-medium text-danger ring-1 ring-danger-border hover:opacity-85"
                    >
                      {c.conflictTitle}
                    </Link>
                  ),
                )}
              </div>
            </div>
          </div>

          <button
            type="button"
            onClick={dismissConflicts}
            aria-label="Dismiss conflict banner"
            className="rounded-md p-1 text-ink-secondary hover:bg-surface-2 hover:text-ink-primary"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Isolated Per-Media Non-401 Error Summary */}
      {mediaErrors.length > 0 && !reconnectNeeded && (
        <div
          role="alert"
          data-testid="sync-media-errors-banner"
          className="flex items-center justify-between gap-2 bg-surface-1 px-3 py-1.5 text-xs text-accent md:px-4"
        >
          <span className="truncate">
            Library synced, but {mediaErrors.length}{' '}
            {mediaErrors.length === 1 ? 'media file' : 'media files'} failed to transfer (
            {mediaErrors.map((m) => m.name).slice(0, 2).join(', ')}
            {mediaErrors.length > 2 ? '…' : ''}). Tap any file to retry.
          </span>
          <button
            type="button"
            onClick={clearMediaErrors}
            aria-label="Dismiss media transfer warning"
            className="shrink-0 rounded-md p-1 text-ink-secondary hover:bg-surface-2 hover:text-ink-primary"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Non-401 Sync Error Banner */}
      {syncError && !reconnectNeeded && schemaTooNewVersion === null && (
        <div
          role="alert"
          className="flex items-center justify-between gap-2 bg-surface-1 px-3 py-1.5 text-xs text-danger md:px-4"
        >
          <span className="truncate">{syncError}</span>
          <button
            type="button"
            onClick={clearSyncError}
            aria-label="Dismiss sync error"
            className="shrink-0 rounded-md p-1 text-ink-secondary hover:bg-surface-2 hover:text-ink-primary"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}
    </div>
  );
}
