import { useState } from 'react';
import { Link } from 'react-router-dom';
import { CloudDownload, Loader2, RefreshCw, Settings, WifiOff } from 'lucide-react';
import type { MediaMeta } from '../../db/schema';
import { formatFileSize } from '../../db/media';
import { LARGE_MEDIA_THRESHOLD_BYTES } from '../../sync/syncMedia';
import { getProviderLabel } from '../../sync/providers';
import { useSync } from '../../context/SyncContext';

interface LargeMediaDownloadCardProps {
  mediaMeta: MediaMeta;
}

export function LargeMediaDownloadCard({ mediaMeta }: LargeMediaDownloadCardProps) {
  const {
    isOnline,
    isConnected,
    activeConnection,
    reconnectActiveProvider,
    downloadLargeMedia,
  } = useSync();
  const [downloading, setDownloading] = useState(false);
  const [reconnecting, setReconnecting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [needsAuth, setNeedsAuth] = useState(false);

  const isLargeFile = mediaMeta.size > LARGE_MEDIA_THRESHOLD_BYTES;
  const isErrorStatus = mediaMeta.syncStatus === 'error';
  const sizeLabel = formatFileSize(mediaMeta.size);
  const providerLabel = activeConnection
    ? getProviderLabel(activeConnection.provider)
    : 'Cloud Sync';

  const handleDownload = async () => {
    if (downloading) return;
    setDownloading(true);
    setErrorMsg(null);
    setNeedsAuth(false);
    try {
      const res = await downloadLargeMedia(mediaMeta.mediaId);
      if (!res.ok) {
        if (res.reason === 'auth-required') {
          setNeedsAuth(true);
        } else {
          setErrorMsg(res.message || 'Could not download file from cloud storage.');
        }
      }
    } finally {
      setDownloading(false);
    }
  };

  const handleReconnect = async () => {
    if (reconnecting) return;
    setReconnecting(true);
    setErrorMsg(null);
    try {
      const result = await reconnectActiveProvider();
      if (
        result.status === 'missing-client-id' ||
        result.status === 'offline' ||
        result.status === 'popup-blocked' ||
        result.status === 'error'
      ) {
        setErrorMsg(result.message);
      } else if (result.status === 'connected') {
        setNeedsAuth(false);
      }
    } finally {
      setReconnecting(false);
    }
  };

  return (
    <div
      data-testid="large-media-download-card"
      className="flex flex-col gap-3 rounded-lg border border-amber-500/30 bg-[#09090b] p-4 sm:flex-row sm:items-center sm:justify-between"
    >
      <div className="flex min-w-0 items-center gap-3">
        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-amber-500/30 bg-amber-500/10 text-amber-400">
          {!isOnline ? (
            <WifiOff className="h-5 w-5" />
          ) : (
            <CloudDownload className="h-5 w-5" />
          )}
        </span>
        <div className="min-w-0">
          <p className="truncate text-sm font-medium text-zinc-100">
            {mediaMeta.name}
          </p>
          <p className="mt-0.5 text-xs text-zinc-400">
            {isErrorStatus
              ? `Download interrupted (${sizeLabel}) — tap to retry`
              : isLargeFile
                ? `Large file (${sizeLabel}) — skipped automatic download to save storage`
                : `Cloud file (${sizeLabel}) — not yet cached on this device`}
          </p>
          {errorMsg && (
            <p role="alert" className="mt-1 text-xs text-rose-400">
              {errorMsg}
            </p>
          )}
        </div>
      </div>

      <div className="flex shrink-0 items-center gap-2">
        {!isOnline ? (
          <span className="rounded-md border border-zinc-800 bg-[#18181b] px-3 py-1.5 text-xs text-zinc-400">
            Connect to internet to download
          </span>
        ) : !activeConnection ? (
          <Link
            to="/settings"
            className="inline-flex items-center gap-1.5 rounded-md bg-amber-500 px-3 py-1.5 text-xs font-semibold text-zinc-950 transition-colors hover:bg-amber-400"
          >
            <Settings className="h-3.5 w-3.5" />
            <span>Connect Cloud Sync</span>
          </Link>
        ) : needsAuth || !isConnected ? (
          <button
            type="button"
            onClick={() => void handleReconnect()}
            disabled={reconnecting}
            className="inline-flex items-center gap-1.5 rounded-md bg-amber-500 px-3 py-1.5 text-xs font-semibold text-zinc-950 transition-colors hover:bg-amber-400 disabled:opacity-60"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${reconnecting ? 'animate-spin' : ''}`} />
            <span>Reconnect {providerLabel}</span>
          </button>
        ) : (
          <button
            type="button"
            onClick={() => void handleDownload()}
            disabled={downloading}
            className="inline-flex items-center gap-1.5 rounded-md bg-amber-500 px-3 py-1.5 text-xs font-semibold text-zinc-950 transition-colors hover:bg-amber-400 disabled:opacity-60"
          >
            {downloading ? (
              <>
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                <span>Downloading…</span>
              </>
            ) : (
              <>
                <CloudDownload className="h-3.5 w-3.5" />
                <span>
                  {isLargeFile
                    ? `Large file (${sizeLabel}) — Tap to Download Offline`
                    : 'Tap to Download Offline'}
                </span>
              </>
            )}
          </button>
        )}
      </div>
    </div>
  );
}
