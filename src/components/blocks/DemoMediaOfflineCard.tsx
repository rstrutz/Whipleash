import { useState } from 'react';
import { CloudDownload, Loader2, WifiOff } from 'lucide-react';
import { hydrateMissingDemoMedia } from '../../db/seed';
import { useOnlineStatus } from '../../hooks/useOnlineStatus';

interface DemoMediaOfflineCardProps {
  fileName: string;
}

/**
 * Calm zero-crash fallback shown when a zero-precache Demo Pack media asset
 * (`public/demo-assets/*`) has not yet been fetched into IndexedDB.
 */
export function DemoMediaOfflineCard({ fileName }: DemoMediaOfflineCardProps) {
  const isOnline = useOnlineStatus();
  const [downloading, setDownloading] = useState(false);

  const handleRetry = async () => {
    if (downloading || !isOnline) return;
    setDownloading(true);
    try {
      await hydrateMissingDemoMedia();
    } finally {
      setDownloading(false);
    }
  };

  return (
    <div
      data-testid="demo-media-offline-card"
      className="flex flex-col gap-3 rounded-lg border border-border-subtle bg-canvas p-4 sm:flex-row sm:items-center sm:justify-between"
    >
      <div className="flex min-w-0 items-center gap-3">
        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-border-subtle bg-surface-2 text-accent">
          {isOnline ? <CloudDownload className="h-5 w-5" /> : <WifiOff className="h-5 w-5" />}
        </span>
        <div className="min-w-0">
          <p className="text-sm font-medium text-ink-primary">
            Demo media downloads on next online visit
          </p>
          <p className="mt-0.5 truncate text-xs text-ink-secondary">
            {fileName} · Kept out of offline precache to keep initial loads fast.
          </p>
        </div>
      </div>

      {isOnline && (
        <button
          type="button"
          onClick={() => void handleRetry()}
          disabled={downloading}
          className="inline-flex min-h-[44px] shrink-0 items-center justify-center gap-1.5 rounded-md bg-surface-2 px-3 py-1.5 text-xs font-medium text-ink-primary ring-1 ring-border-subtle transition-colors hover:bg-surface-hover disabled:opacity-50 md:min-h-[34px]"
        >
          {downloading ? (
            <>
              <Loader2 className="h-3.5 w-3.5 animate-spin text-accent" />
              <span>Downloading…</span>
            </>
          ) : (
            <>
              <CloudDownload className="h-3.5 w-3.5 text-accent" />
              <span>Download Now</span>
            </>
          )}
        </button>
      )}
    </div>
  );
}
