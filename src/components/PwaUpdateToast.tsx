import { useEffect, useRef, useState } from 'react';
import { CheckCircle2, Loader2, RefreshCw, X } from 'lucide-react';
import { useRegisterSW } from 'virtual:pwa-register/react';
import { useSync } from '../context/SyncContext';
import { hasPendingWalFlushes, subscribePendingWal } from '../db/mutations';

export function PwaUpdateToast() {
  const { isSyncing } = useSync();
  const intervalRef = useRef<number | null>(null);
  const [hasPendingEdits, setHasPendingEdits] = useState<boolean>(() => hasPendingWalFlushes());
  const [reloadDeferred, setReloadDeferred] = useState(false);

  const {
    offlineReady: [offlineReady, setOfflineReady],
    needRefresh: [needRefresh, setNeedRefresh],
    updateServiceWorker,
  } = useRegisterSW({
    onRegisteredSW(_swUrl, registration) {
      if (registration) {
        if (intervalRef.current !== null) {
          window.clearInterval(intervalRef.current);
        }
        intervalRef.current = window.setInterval(() => {
          void registration.update();
        }, 60 * 60 * 1000);
      }
    },
  });

  useEffect(() => {
    return () => {
      if (intervalRef.current !== null) {
        window.clearInterval(intervalRef.current);
        intervalRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    setHasPendingEdits(hasPendingWalFlushes());
    return subscribePendingWal((pending) => {
      setHasPendingEdits(pending);
    });
  }, []);

  useEffect(() => {
    if (!offlineReady) return;
    const timer = window.setTimeout(() => {
      setOfflineReady(false);
    }, 5000);
    return () => window.clearTimeout(timer);
  }, [offlineReady, setOfflineReady]);

  useEffect(() => {
    if (!reloadDeferred) return;
    if (isSyncing || hasPendingEdits) return;
    setReloadDeferred(false);
    void updateServiceWorker(true);
  }, [reloadDeferred, isSyncing, hasPendingEdits, updateServiceWorker]);

  const handleReloadClick = () => {
    const busy = isSyncing || hasPendingWalFlushes();
    if (busy) {
      setReloadDeferred(true);
      return;
    }
    void updateServiceWorker(true);
  };

  if (!needRefresh && !offlineReady) return null;

  return (
    <div
      className="fixed right-4 z-50 flex flex-col items-end gap-2"
      style={{ bottom: 'calc(4rem + env(safe-area-inset-bottom))' }}
    >
      {offlineReady && !needRefresh && (
        <div
          role="status"
          aria-live="polite"
          data-testid="pwa-offline-ready-toast"
          className="flex items-center gap-2.5 rounded-lg border border-success-border bg-surface-1/95 px-3.5 py-2.5 text-sm text-ink-primary shadow-2xl backdrop-blur-md"
        >
          <CheckCircle2 className="h-4 w-4 shrink-0 text-success" />
          <span className="text-[13px] font-medium">Ready to work offline</span>
          <button
            type="button"
            onClick={() => setOfflineReady(false)}
            aria-label="Dismiss offline ready notification"
            className="rounded p-1 text-ink-secondary transition-colors hover:bg-surface-2 hover:text-ink-primary"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {needRefresh && (
        <div
          role="status"
          aria-live="polite"
          data-testid="pwa-update-toast"
          className="flex items-center gap-3 rounded-lg border border-border-strong bg-surface-1/95 px-3.5 py-2.5 text-sm text-ink-primary shadow-2xl backdrop-blur-md"
        >
          {reloadDeferred ? (
            <Loader2 className="h-4 w-4 shrink-0 animate-spin text-accent" />
          ) : (
            <RefreshCw className="h-4 w-4 shrink-0 text-accent" />
          )}

          <div className="min-w-0">
            <span className="block text-[13px] font-medium">
              {reloadDeferred ? 'Waiting to reload safely…' : 'Update available'}
            </span>
            {reloadDeferred && (
              <span className="block text-[11px] text-ink-secondary">
                Finishing active {isSyncing ? 'cloud sync' : 'local edits'} first.
              </span>
            )}
          </div>

          {!reloadDeferred && (
            <button
              type="button"
              onClick={handleReloadClick}
              className="rounded-md bg-accent-bg px-2.5 py-1 text-xs font-semibold text-accent-fg transition-colors hover:bg-accent-bg-hover focus:outline-none focus-visible:ring-2 focus-visible:ring-accent"
            >
              Reload
            </button>
          )}

          <button
            type="button"
            onClick={() => {
              setReloadDeferred(false);
              setNeedRefresh(false);
            }}
            aria-label="Dismiss update notification"
            className="rounded p-1 text-ink-secondary transition-colors hover:bg-surface-2 hover:text-ink-primary"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}
    </div>
  );
}
