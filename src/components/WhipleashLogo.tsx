import { useEffect, useId, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertTriangle,
  Cloud,
  CloudOff,
  RefreshCw,
  Settings,
} from 'lucide-react';
import { useRegisterDismissibleDropdown } from '../context/OverlayContext';
import { useSync } from '../context/SyncContext';
import { getProviderLabel } from '../sync/providers';

export type SyncLedState = 'synced' | 'syncing' | 'local' | 'error';

interface WhipleashMarkSvgProps {
  className?: string;
}

/**
 * Variant B ("Waveform / Snap W") vector mark.
 * Zero glow, zero blur, zero inner border, zero LED dot.
 */
export function WhipleashMarkSvg({ className = 'h-6 w-6' }: WhipleashMarkSvgProps) {
  return (
    <svg
      viewBox="0 0 64 64"
      fill="none"
      className={className}
      aria-hidden="true"
    >
      <path
        d="M7 14H16L22 38L31 14H37.5L25.5 50H16.5L7 14Z"
        fill="var(--brand-mark)"
      />
      <path
        d="M38.5 25L42.5 38L48 14H57L47.5 50H38.5L34.5 37L38.5 25Z"
        fill="var(--brand-mark)"
      />
    </svg>
  );
}

function formatLastSync(ms: number | null): string {
  if (!ms) return 'Never synced';
  try {
    return new Date(ms).toLocaleString(undefined, {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return 'Synced';
  }
}

interface WhipleashLogoProps {
  showStatusLed?: boolean;
  size?: 'sm' | 'md';
  showWordmark?: boolean;
}

/**
 * Variant B brand mark with optional live Hardware Status LED + interactive
 * Sync Status Popover (used exclusively inside live UI, never in static SVG files).
 */
export function WhipleashLogo({
  showStatusLed = false,
  size = 'md',
  showWordmark = false,
}: WhipleashLogoProps) {
  if (!showStatusLed) {
    return (
      <span className="inline-flex items-center gap-2">
        <span
          className={`flex shrink-0 items-center justify-center rounded-lg bg-surface-2 ${
            size === 'sm' ? 'h-8 w-8' : 'h-9 w-9'
          }`}
        >
          <WhipleashMarkSvg className={size === 'sm' ? 'h-5 w-5' : 'h-6 w-6'} />
        </span>
        {showWordmark && (
          <span className="text-sm font-semibold tracking-tight text-ink-primary">
            Whipleash
          </span>
        )}
      </span>
    );
  }

  return <WhipleashLogoWithLed size={size} showWordmark={showWordmark} />;
}

function WhipleashLogoWithLed({
  size,
  showWordmark,
}: {
  size: 'sm' | 'md';
  showWordmark: boolean;
}) {
  const {
    isOnline,
    isConnected,
    isSyncing,
    reconnectNeeded,
    activeConnection,
    lastSyncAt,
    pendingDirtyCount,
    syncError,
    oauthError,
    schemaTooNewVersion,
    progress,
    syncNow,
    reconnectActiveProvider,
  } = useSync();

  const [popoverOpen, setPopoverOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const popoverId = useId();

  useRegisterDismissibleDropdown(`sync-led-popover-${popoverId}`, popoverOpen, () =>
    setPopoverOpen(false),
  );

  useEffect(() => {
    if (!popoverOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setPopoverOpen(false);
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    return () => document.removeEventListener('mousedown', onPointerDown);
  }, [popoverOpen]);

  const hasError =
    schemaTooNewVersion !== null ||
    reconnectNeeded ||
    Boolean(syncError) ||
    Boolean(oauthError);

  const ledState: SyncLedState = isSyncing
    ? 'syncing'
    : hasError
      ? 'error'
      : isOnline && isConnected
        ? 'synced'
        : 'local';

  const providerLabel = activeConnection
    ? getProviderLabel(activeConnection.provider)
    : 'Local Only';

  const statusLabel =
    ledState === 'syncing'
      ? progress?.label || 'Syncing…'
      : schemaTooNewVersion !== null
        ? `Update required (v${schemaTooNewVersion})`
        : reconnectNeeded
          ? `Reconnect ${providerLabel}`
          : syncError || oauthError
            ? 'Sync attention needed'
            : !isOnline
              ? 'Offline (Local)'
              : isConnected
                ? `Synced · ${providerLabel}`
                : 'Local Only';

  const ledDotClass =
    ledState === 'synced'
      ? 'bg-emerald-400 light:bg-emerald-600 ring-2 ring-surface-1'
      : ledState === 'syncing'
        ? 'bg-amber-400 light:bg-amber-600 animate-pulse ring-2 ring-surface-1'
        : ledState === 'error'
          ? 'bg-rose-500 light:bg-rose-600 ring-2 ring-surface-1'
          : 'border-2 border-zinc-400 light:border-zinc-600 bg-surface-1';

  return (
    <div ref={containerRef} className="relative shrink-0">
      <button
        type="button"
        data-testid="logo-sync-led-btn"
        onClick={() => setPopoverOpen((v) => !v)}
        aria-expanded={popoverOpen}
        aria-haspopup="dialog"
        aria-controls={popoverOpen ? popoverId : undefined}
        aria-label={`Whipleash sync status: ${statusLabel}`}
        title={`Sync status: ${statusLabel}`}
        className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center gap-2 rounded-lg px-1.5 text-ink-primary transition-colors hover:bg-surface-2 focus:outline-none focus-visible:ring-2 focus-visible:ring-accent md:min-h-[36px] md:min-w-[36px] md:px-1.5"
      >
        <span className="relative flex shrink-0 items-center justify-center">
          <span
            className={`flex items-center justify-center rounded-lg bg-surface-2 ${
              size === 'sm' ? 'h-8 w-8' : 'h-8 w-8'
            }`}
          >
            <WhipleashMarkSvg className="h-5 w-5" />
          </span>
          <span
            data-testid="sync-status-led"
            data-led-state={ledState}
            aria-hidden="true"
            className={`absolute -right-1 -top-1 h-2.5 w-2.5 rounded-full ${ledDotClass}`}
          />
        </span>

        {showWordmark && (
          <span className="text-sm font-semibold tracking-tight text-ink-primary">
            Whipleash
          </span>
        )}
      </button>

      {popoverOpen && (
        <div
          id={popoverId}
          role="dialog"
          aria-label="Sync status"
          data-testid="sync-status-popover"
          className="absolute left-0 top-full z-50 mt-2 w-72 max-w-[calc(100vw-1.5rem)] rounded-xl border border-border-subtle bg-surface-1 p-3.5 text-left shadow-2xl"
        >
          <div className="flex items-start justify-between gap-2">
            <div className="flex min-w-0 items-center gap-2">
              <span
                className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-border-subtle bg-surface-2 ${
                  ledState === 'error'
                    ? 'text-danger'
                    : ledState === 'synced'
                      ? 'text-success'
                      : ledState === 'syncing'
                        ? 'text-accent'
                        : 'text-ink-secondary'
                }`}
              >
                {!isOnline ? (
                  <CloudOff className="h-3.5 w-3.5" />
                ) : ledState === 'error' ? (
                  <AlertTriangle className="h-3.5 w-3.5" />
                ) : (
                  <Cloud className="h-3.5 w-3.5" />
                )}
              </span>
              <div className="min-w-0">
                <p className="truncate text-xs font-semibold text-ink-primary">{statusLabel}</p>
                <p className="truncate text-[11px] text-ink-secondary">
                  {activeConnection?.accountEmail ||
                    activeConnection?.displayName ||
                    (isOnline ? 'No cloud account connected' : 'Working offline')}
                </p>
              </div>
            </div>
            <span
              className={`mt-1 h-2.5 w-2.5 shrink-0 rounded-full ${ledDotClass}`}
              aria-hidden="true"
            />
          </div>

          <div className="mt-3 space-y-1 rounded-lg border border-border-subtle bg-canvas px-2.5 py-2 text-[11px] text-ink-secondary">
            <div className="flex items-center justify-between gap-2">
              <span>Last sync</span>
              <span className="font-medium text-ink-primary">
                {activeConnection ? formatLastSync(lastSyncAt) : 'Local device'}
              </span>
            </div>
            {activeConnection && (
              <div className="flex items-center justify-between gap-2">
                <span>Local queue</span>
                <span className="font-medium text-ink-primary tabular-nums">
                  {pendingDirtyCount > 0 ? `${pendingDirtyCount} pending` : 'Up to date'}
                </span>
              </div>
            )}
          </div>

          {(syncError || oauthError) && (
            <p className="mt-2 break-words rounded-md border border-danger-border bg-danger-soft px-2.5 py-1.5 text-[11px] text-danger">
              {syncError || oauthError}
            </p>
          )}

          <div className="mt-3 flex flex-wrap items-center gap-2">
            {reconnectNeeded ? (
              <button
                type="button"
                disabled={!isOnline}
                onClick={() => {
                  setPopoverOpen(false);
                  void reconnectActiveProvider();
                }}
                className="inline-flex min-h-[44px] flex-1 items-center justify-center gap-1.5 rounded-md bg-accent-bg px-3 py-1.5 text-xs font-semibold text-accent-fg transition-colors hover:bg-accent-bg-hover disabled:opacity-45 md:min-h-[32px]"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                <span>Reconnect</span>
              </button>
            ) : isConnected && isOnline ? (
              <button
                type="button"
                disabled={isSyncing}
                onClick={() => void syncNow('manual')}
                className="inline-flex min-h-[44px] flex-1 items-center justify-center gap-1.5 rounded-md bg-accent-bg px-3 py-1.5 text-xs font-semibold text-accent-fg transition-colors hover:bg-accent-bg-hover disabled:opacity-45 md:min-h-[32px]"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${isSyncing ? 'animate-spin' : ''}`} />
                <span>{isSyncing ? 'Syncing…' : 'Sync Now'}</span>
              </button>
            ) : null}

            <Link
              to="/settings"
              onClick={() => setPopoverOpen(false)}
              className="inline-flex min-h-[44px] flex-1 items-center justify-center gap-1.5 rounded-md border border-border-subtle bg-surface-2 px-3 py-1.5 text-xs font-medium text-ink-primary transition-colors hover:bg-surface-hover md:min-h-[32px]"
            >
              <Settings className="h-3.5 w-3.5 text-ink-secondary" />
              <span>Sync Settings</span>
            </Link>
          </div>
        </div>
      )}
    </div>
  );
}
