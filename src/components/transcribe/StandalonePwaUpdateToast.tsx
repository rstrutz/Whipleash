import { RefreshCw, X } from 'lucide-react';

export interface StandalonePwaUpdateToastProps {
  open: boolean;
  isTranscribing?: boolean;
  onReload: () => void;
  onDismiss: () => void;
}

/**
 * Calm, strictly zero-Dexie Service Worker update toast for standalone `/audio-to-tab`:
 * - Zero Dexie / SyncContext imports so cold visits stay at 0 `indexedDB.open` calls
 * - Renders at `z-40` strictly below `z-50` blocking modals
 * - Preserves `<= 1` solid amber CTA per viewport by using neutral high-contrast chrome
 * - Disables `Reload` while transcription is active so an update never wipes an in-flight run
 */
export function StandalonePwaUpdateToast({
  open,
  isTranscribing = false,
  onReload,
  onDismiss,
}: StandalonePwaUpdateToastProps) {
  if (!open) return null;

  return (
    <div
      className="pointer-events-none fixed right-4 z-40 flex max-w-[calc(100vw-2rem)] flex-col items-end"
      style={{ bottom: 'max(1rem, env(safe-area-inset-bottom))' }}
    >
      <div
        role="status"
        aria-live="polite"
        data-testid="pwa-update-toast"
        className="pointer-events-auto flex items-center gap-2.5 rounded-lg border border-border-strong bg-surface-1 px-3.5 py-2 text-xs text-ink-primary shadow-xl"
      >
        <RefreshCw className="h-4 w-4 shrink-0 text-accent" aria-hidden="true" />

        <div className="min-w-0">
          <span className="block font-medium text-ink-primary">Update available</span>
          {isTranscribing && (
            <span
              data-testid="pwa-update-busy-note"
              className="block text-[11px] text-ink-secondary"
            >
              Reload once transcription finishes.
            </span>
          )}
        </div>

        <button
          type="button"
          data-testid="pwa-update-reload-btn"
          disabled={isTranscribing}
          onClick={onReload}
          className="inline-flex min-h-[44px] min-w-[44px] shrink-0 select-none items-center justify-center rounded-md border border-border-strong bg-surface-2 px-3 text-xs font-semibold text-ink-primary transition-colors hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:cursor-not-allowed disabled:opacity-45 fine-md:min-h-[32px] fine-md:min-w-0 fine-md:px-2.5"
        >
          Reload
        </button>

        <button
          type="button"
          data-testid="pwa-update-dismiss-btn"
          onClick={onDismiss}
          aria-label="Dismiss update notification"
          className="inline-flex h-11 w-11 shrink-0 select-none items-center justify-center rounded-md text-ink-secondary transition-colors hover:bg-surface-2 hover:text-ink-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent fine-md:h-8 fine-md:w-8"
        >
          <X className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}
