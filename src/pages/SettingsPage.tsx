import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  Archive,
  Check,
  Cloud,
  CloudDownload,
  CloudOff,
  HardDrive,
  Info,
  Loader2,
  LogOut,
  RefreshCw,
  Scale,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import { db } from '../db';
import { formatFileSize } from '../db/media';
import { isMediaBlock } from '../db/schema';
import { useSync } from '../context/SyncContext';
import {
  getCachedOAuthClientId,
  getEnvDefaultClientId,
  loadOAuthClientId,
  saveOAuthClientId,
} from '../sync/auth';
import { cleanupUnusedLocalMedia } from '../sync/syncEngine';
import { exportLocalBackupZip } from '../sync/backupZip';
import { formatUserError } from '../utils/errors';

interface StorageQuotaInfo {
  usageBytes: number;
  quotaBytes: number;
  supported: boolean;
}

interface ActionNotice {
  kind: 'success' | 'error';
  message: string;
}

function formatMegabytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0.0 MB';
  const mb = bytes / (1024 * 1024);
  if (mb >= 1024) {
    return `${(mb / 1024).toFixed(2)} GB`;
  }
  return `${mb < 10 ? mb.toFixed(2) : mb.toFixed(1)} MB`;
}

function formatTimestamp(ms: number | null): string {
  if (!ms) return 'Never';
  try {
    return new Date(ms).toLocaleString(undefined, {
      dateStyle: 'medium',
      timeStyle: 'short',
    });
  } catch {
    return new Date(ms).toISOString();
  }
}

export function SettingsPage() {
  const {
    isOnline,
    isConnected,
    reconnectNeeded,
    isSyncing,
    progress,
    lastSyncAt,
    pendingDirtyCount,
    persistentStorage,
    requestPersistentStorage,
    connectGoogleDrive,
    disconnectGoogleDrive,
    syncNow,
  } = useSync();

  const [clientIdInput, setClientIdInput] = useState<string>(() => getCachedOAuthClientId());
  const [clientIdSavedNotice, setClientIdSavedNotice] = useState(false);
  const [connectMessage, setConnectMessage] = useState<string | null>(null);

  const [quota, setQuota] = useState<StorageQuotaInfo>({
    usageBytes: 0,
    quotaBytes: 0,
    supported: false,
  });

  const [cleaningUp, setCleaningUp] = useState(false);
  const [cleanupNotice, setCleanupNotice] = useState<ActionNotice | null>(null);

  const [exportingZip, setExportingZip] = useState(false);
  const [zipNotice, setZipNotice] = useState<ActionNotice | null>(null);

  const envDefaultClientId = getEnvDefaultClientId();

  useEffect(() => {
    void loadOAuthClientId().then((resolved) => {
      setClientIdInput(resolved);
    });
  }, []);

  const refreshQuota = useCallback(async () => {
    if (typeof navigator === 'undefined' || !navigator.storage?.estimate) {
      setQuota({ usageBytes: 0, quotaBytes: 0, supported: false });
      return;
    }
    try {
      const est = await navigator.storage.estimate();
      setQuota({
        usageBytes: est.usage ?? 0,
        quotaBytes: est.quota ?? 0,
        supported: true,
      });
    } catch {
      setQuota({ usageBytes: 0, quotaBytes: 0, supported: false });
    }
  }, []);

  useEffect(() => {
    void refreshQuota();
  }, [refreshQuota]);

  // Zero-OOM live storage telemetry: uses primaryKeys() + mediaMeta.size (NEVER mediaBlobs.toArray())
  const mediaStats = useLiveQuery(async () => {
    const [metas, blobKeys, songs] = await Promise.all([
      db.mediaMeta.toArray(),
      db.mediaBlobs.toCollection().primaryKeys() as Promise<string[]>,
      db.songs.toArray(),
    ]);

    const cachedKeySet = new Set(blobKeys);
    let cachedBytes = 0;
    let pendingCloudCount = 0;

    for (const m of metas) {
      if (cachedKeySet.has(m.mediaId)) {
        cachedBytes += m.size;
      }
      if (m.syncStatus === 'remote-only' || m.syncStatus === 'error') {
        pendingCloudCount += 1;
      }
    }

    const activeRefs = new Set<string>();
    for (const s of songs) {
      if (s.deletedAt !== null) continue;
      if (s.coverMediaId) activeRefs.add(s.coverMediaId);
      for (const blk of s.blocks) {
        if (isMediaBlock(blk)) activeRefs.add(blk.mediaId);
      }
    }

    let unusedBlobCount = 0;
    for (const mediaId of blobKeys) {
      if (!activeRefs.has(mediaId)) {
        unusedBlobCount += 1;
      }
    }

    return {
      cachedCount: blobKeys.length,
      cachedBytes,
      pendingCloudCount,
      unusedBlobCount,
      activeSongCount: songs.filter((s) => s.deletedAt === null).length,
    };
  }, []);

  useEffect(() => {
    void refreshQuota();
  }, [mediaStats?.cachedCount, refreshQuota]);

  const handleSaveClientId = async () => {
    try {
      const resolved = await saveOAuthClientId(clientIdInput);
      setClientIdInput(resolved);
      setConnectMessage(null);
      setClientIdSavedNotice(true);
      window.setTimeout(() => setClientIdSavedNotice(false), 1800);
    } catch (err) {
      setConnectMessage(formatUserError(err, 'Failed to save OAuth Client ID.'));
    }
  };

  const handleConnectClick = () => {
    setConnectMessage(null);
    const trimmed = clientIdInput.trim();
    if (trimmed) {
      void saveOAuthClientId(trimmed).catch(() => {});
    }
    const result = connectGoogleDrive(trimmed || undefined);
    if (!result.ok) {
      if (result.reason === 'missing-client-id') {
        setConnectMessage('Enter your Google OAuth Web Client ID before connecting.');
      } else if (result.reason === 'offline') {
        setConnectMessage('You are offline. Reconnect to the internet to sign in.');
      }
    }
  };

  const handleCleanupUnused = async () => {
    if (cleaningUp) return;
    setCleaningUp(true);
    setCleanupNotice(null);
    try {
      const res = await cleanupUnusedLocalMedia(db);
      await refreshQuota();
      if (res.removedCount === 0) {
        setCleanupNotice({
          kind: 'success',
          message: 'All cached local media is actively referenced — nothing to remove.',
        });
      } else {
        setCleanupNotice({
          kind: 'success',
          message: `Removed ${res.removedCount} unused ${res.removedCount === 1 ? 'file' : 'files'} (${formatFileSize(res.reclaimedBytes)} reclaimed).`,
        });
      }
    } catch (err) {
      setCleanupNotice({
        kind: 'error',
        message: formatUserError(err, 'Failed to clean up unused local media.'),
      });
    } finally {
      setCleaningUp(false);
    }
  };

  const handleExportZip = async () => {
    if (exportingZip) return;
    setExportingZip(true);
    setZipNotice(null);
    try {
      const res = await exportLocalBackupZip(db);
      setZipNotice({
        kind: 'success',
        message: `Exported ${res.fileName} (${formatFileSize(res.sizeBytes)} · ${res.songCount} ${res.songCount === 1 ? 'song' : 'songs'}, ${res.mediaCount} cached media ${res.mediaCount === 1 ? 'file' : 'files'}).`,
      });
    } catch (err) {
      setZipNotice({
        kind: 'error',
        message: `Export failed: ${formatUserError(err, 'Unable to build local backup archive.')}`,
      });
    } finally {
      setExportingZip(false);
    }
  };

  const quotaPct =
    quota.supported && quota.quotaBytes > 0
      ? Math.min(100, Math.max(0.5, (quota.usageBytes / quota.quotaBytes) * 100))
      : 0;

  return (
    <div className="flex h-full w-full flex-col overflow-hidden bg-[#09090b]">
      {/* Page Header */}
      <div
        className="shrink-0 border-b border-zinc-800/80 bg-[#111113]/85 px-4 py-3 md:px-6"
        style={{
          paddingLeft: 'max(1rem, env(safe-area-inset-left))',
          paddingRight: 'max(1rem, env(safe-area-inset-right))',
        }}
      >
        <div className="mx-auto w-full max-w-3xl">
          <h1 className="text-sm font-semibold text-zinc-100 sm:text-base">
            Settings &amp; Sync
          </h1>
          <p className="text-xs text-zinc-400">
            Cloud sync, offline storage health, and local backups.
          </p>
        </div>
      </div>

      {/* Scrollable Settings Cards */}
      <div
        className="min-h-0 flex-1 overflow-y-auto px-4 py-5 md:px-6"
        style={{
          paddingBottom: 'calc(2.5rem + env(safe-area-inset-bottom))',
          paddingLeft: 'max(1rem, env(safe-area-inset-left))',
          paddingRight: 'max(1rem, env(safe-area-inset-right))',
        }}
      >
        <div className="mx-auto w-full max-w-3xl space-y-5">
          {/* 1. Google Drive Sync Card */}
          <section
            aria-labelledby="settings-drive-heading"
            className="rounded-xl border border-zinc-800/90 bg-[#111113] p-4 sm:p-5"
          >
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-zinc-800 bg-[#18181b] text-amber-400">
                  {isOnline ? (
                    <Cloud className="h-4.5 w-4.5" />
                  ) : (
                    <CloudOff className="h-4.5 w-4.5 text-zinc-400" />
                  )}
                </span>
                <div>
                  <h2 id="settings-drive-heading" className="text-sm font-semibold text-zinc-100">
                    Google Drive Sync
                  </h2>
                  <p className="text-xs text-zinc-400">
                    Syncs directly from your browser to <code className="text-zinc-300">/Whipleash/</code>
                  </p>
                </div>
              </div>

              <span
                className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11px] font-medium ring-1 ${
                  !isOnline
                    ? 'bg-zinc-800 text-zinc-400 ring-zinc-700'
                    : isSyncing
                      ? 'bg-amber-500/15 text-amber-300 ring-amber-500/40'
                      : reconnectNeeded
                        ? 'bg-amber-500/15 text-amber-300 ring-amber-500/40'
                        : isConnected
                          ? 'bg-emerald-500/15 text-emerald-400 ring-emerald-500/30'
                          : 'bg-zinc-800/80 text-zinc-400 ring-zinc-700/80'
                }`}
              >
                {!isOnline
                  ? 'Offline'
                  : isSyncing
                    ? 'Syncing…'
                    : reconnectNeeded
                      ? 'Reconnect Needed'
                      : isConnected
                        ? 'Connected'
                        : 'Not Connected'}
              </span>
            </div>

            <div className="mt-4 space-y-1.5">
              <label
                htmlFor="oauth-client-id"
                className="block text-xs font-medium text-zinc-300"
              >
                Google OAuth Web Client ID
                {envDefaultClientId && (
                  <span className="ml-1.5 text-[11px] font-normal text-zinc-400">
                    (pre-configured)
                  </span>
                )}
              </label>
              <div className="flex flex-col gap-2 sm:flex-row">
                <input
                  id="oauth-client-id"
                  type="text"
                  value={clientIdInput}
                  onChange={(e) => setClientIdInput(e.target.value)}
                  placeholder="1234567890-xxxx.apps.googleusercontent.com"
                  autoComplete="off"
                  spellCheck={false}
                  className="min-w-0 flex-1 rounded-md border border-zinc-800 bg-[#09090b] px-3 py-1.5 font-mono text-xs text-zinc-100 placeholder:text-zinc-600 focus:border-amber-500/70 focus:outline-none focus:ring-1 focus:ring-amber-500/30 max-md:text-base"
                />
                <button
                  type="button"
                  onClick={() => void handleSaveClientId()}
                  className="inline-flex shrink-0 items-center justify-center gap-1.5 rounded-md bg-[#18181b] px-3 py-1.5 text-xs font-medium text-zinc-200 ring-1 ring-zinc-800 transition-colors hover:bg-zinc-800"
                >
                  {clientIdSavedNotice ? (
                    <>
                      <Check className="h-3.5 w-3.5 text-emerald-400" />
                      <span>Saved</span>
                    </>
                  ) : (
                    <span>Save ID</span>
                  )}
                </button>
              </div>
              {connectMessage && (
                <p role="alert" className="text-xs text-amber-300">
                  {connectMessage}
                </p>
              )}
            </div>

            <div className="mt-4 flex flex-wrap items-center gap-2">
              {!isConnected || reconnectNeeded ? (
                <button
                  type="button"
                  onClick={handleConnectClick}
                  disabled={!isOnline}
                  className="inline-flex items-center gap-1.5 rounded-md bg-amber-500 px-3.5 py-1.5 text-xs font-semibold text-zinc-950 transition-colors hover:bg-amber-400 disabled:cursor-not-allowed disabled:opacity-45"
                >
                  <Cloud className="h-3.5 w-3.5" />
                  <span>
                    {reconnectNeeded ? 'Reconnect Google Drive' : 'Connect Google Drive'}
                  </span>
                </button>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={() => void syncNow('manual')}
                    disabled={!isOnline || isSyncing}
                    className="inline-flex items-center gap-1.5 rounded-md bg-amber-500 px-3.5 py-1.5 text-xs font-semibold text-zinc-950 transition-colors hover:bg-amber-400 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    <RefreshCw className={`h-3.5 w-3.5 ${isSyncing ? 'animate-spin' : ''}`} />
                    <span>{isSyncing ? 'Syncing…' : 'Sync Now'}</span>
                  </button>

                  <button
                    type="button"
                    onClick={handleConnectClick}
                    disabled={!isOnline}
                    className="inline-flex items-center gap-1.5 rounded-md bg-[#18181b] px-3 py-1.5 text-xs font-medium text-zinc-300 ring-1 ring-zinc-800 transition-colors hover:bg-zinc-800 hover:text-zinc-100 disabled:opacity-45"
                  >
                    <span>Reconnect</span>
                  </button>

                  <button
                    type="button"
                    onClick={disconnectGoogleDrive}
                    className="inline-flex items-center gap-1.5 rounded-md bg-[#18181b] px-3 py-1.5 text-xs font-medium text-zinc-400 ring-1 ring-zinc-800 transition-colors hover:bg-zinc-800 hover:text-rose-300"
                  >
                    <LogOut className="h-3.5 w-3.5" />
                    <span>Disconnect</span>
                  </button>
                </>
              )}
            </div>

            <div className="mt-4 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-zinc-800/80 bg-[#09090b] px-3 py-2 text-xs text-zinc-400">
              <span>
                Last synced:{' '}
                <strong className="font-medium text-zinc-200">
                  {formatTimestamp(lastSyncAt)}
                </strong>
              </span>
              <span className="tabular-nums">
                {isSyncing && progress
                  ? progress.label
                  : pendingDirtyCount > 0
                    ? `${pendingDirtyCount} local ${pendingDirtyCount === 1 ? 'change' : 'changes'} pending`
                    : 'All local changes synced'}
              </span>
            </div>

            <div className="mt-3.5 flex items-start gap-2 rounded-lg border border-zinc-800/70 bg-[#18181b]/50 p-3 text-xs leading-relaxed text-zinc-400">
              <Info className="mt-0.5 h-4 w-4 shrink-0 text-amber-400/90" />
              <p>
                Whipleash requests only Google&apos;s privacy-restricted{' '}
                <code className="text-zinc-200">drive.file</code> scope (it can never read
                unrelated Drive files). Because of this restriction, files manually dropped into{' '}
                <code className="text-zinc-200">/Whipleash/</code> via Google Drive&apos;s web UI
                are invisible to the app—always add PDFs, audio, and attachments inside Whipleash.
              </p>
            </div>
          </section>

          {/* 2. Storage & Offline Health Card */}
          <section
            aria-labelledby="settings-storage-heading"
            className="rounded-xl border border-zinc-800/90 bg-[#111113] p-4 sm:p-5"
          >
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-zinc-800 bg-[#18181b] text-emerald-400">
                  <HardDrive className="h-4.5 w-4.5" />
                </span>
                <div>
                  <h2 id="settings-storage-heading" className="text-sm font-semibold text-zinc-100">
                    Storage &amp; Offline Health
                  </h2>
                  <p className="text-xs text-zinc-400">
                    Local offline storage on this device and cached sheet music &amp; audio
                  </p>
                </div>
              </div>

              <span
                className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-medium ring-1 ${
                  persistentStorage === 'granted'
                    ? 'bg-emerald-500/15 text-emerald-400 ring-emerald-500/30'
                    : 'bg-zinc-800/90 text-zinc-400 ring-zinc-700/80'
                }`}
              >
                <ShieldCheck className="h-3 w-3" />
                {persistentStorage === 'granted'
                  ? 'Persistent Storage'
                  : persistentStorage === 'denied'
                    ? 'Standard Storage'
                    : 'Local Storage'}
              </span>
            </div>

            <div className="mt-4 space-y-1.5 rounded-lg border border-zinc-800/80 bg-[#09090b] p-3">
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="text-zinc-400">Browser Storage Quota</span>
                <span className="font-mono text-zinc-200 tabular-nums">
                  {quota.supported
                    ? `${formatMegabytes(quota.usageBytes)} / ${formatMegabytes(quota.quotaBytes)}`
                    : 'Unavailable in this browser'}
                </span>
              </div>
              {quota.supported && (
                <div className="h-1.5 w-full overflow-hidden rounded-full bg-zinc-800">
                  <div
                    className="h-full rounded-full bg-emerald-500 transition-all"
                    style={{ width: `${quotaPct}%` }}
                  />
                </div>
              )}

              <div className="grid grid-cols-2 gap-2 pt-2 text-xs sm:grid-cols-4">
                <div className="rounded border border-zinc-800/70 bg-[#111113] px-2.5 py-1.5">
                  <p className="text-[10.5px] text-zinc-400">Cached Media</p>
                  <p className="mt-0.5 font-medium text-zinc-100 tabular-nums">
                    {mediaStats?.cachedCount ?? 0} files
                  </p>
                </div>
                <div className="rounded border border-zinc-800/70 bg-[#111113] px-2.5 py-1.5">
                  <p className="text-[10.5px] text-zinc-400">Cache Size</p>
                  <p className="mt-0.5 font-medium text-zinc-100 tabular-nums">
                    {formatFileSize(mediaStats?.cachedBytes ?? 0)}
                  </p>
                </div>
                <div className="rounded border border-zinc-800/70 bg-[#111113] px-2.5 py-1.5">
                  <p className="text-[10.5px] text-zinc-400">Pending Cloud</p>
                  <p className="mt-0.5 font-medium text-zinc-100 tabular-nums">
                    {mediaStats?.pendingCloudCount ?? 0}
                  </p>
                </div>
                <div className="rounded border border-zinc-800/70 bg-[#111113] px-2.5 py-1.5">
                  <p className="text-[10.5px] text-zinc-400">Unused Media</p>
                  <p className="mt-0.5 font-medium text-zinc-100 tabular-nums">
                    {mediaStats?.unusedBlobCount ?? 0}
                  </p>
                </div>
              </div>
            </div>

            <div className="mt-4 flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => void syncNow('manual')}
                disabled={!isOnline || !isConnected || isSyncing}
                className="inline-flex items-center gap-1.5 rounded-md bg-[#18181b] px-3 py-1.5 text-xs font-medium text-zinc-200 ring-1 ring-zinc-800 transition-colors hover:bg-zinc-800 disabled:cursor-not-allowed disabled:opacity-45"
              >
                <CloudDownload className="h-3.5 w-3.5 text-amber-400" />
                <span>Re-check &amp; Download Pending Media</span>
              </button>

              <button
                type="button"
                onClick={() => void handleCleanupUnused()}
                disabled={cleaningUp}
                className="inline-flex items-center gap-1.5 rounded-md bg-[#18181b] px-3 py-1.5 text-xs font-medium text-zinc-200 ring-1 ring-zinc-800 transition-colors hover:bg-zinc-800 hover:text-rose-300 disabled:opacity-50"
              >
                {cleaningUp ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Trash2 className="h-3.5 w-3.5 text-zinc-400" />
                )}
                <span>Clean Up Unused Local Media</span>
              </button>

              {persistentStorage === 'denied' && (
                <button
                  type="button"
                  onClick={() => void requestPersistentStorage()}
                  className="inline-flex items-center gap-1.5 rounded-md bg-[#18181b] px-3 py-1.5 text-xs font-medium text-zinc-400 ring-1 ring-zinc-800 hover:bg-zinc-800 hover:text-zinc-200"
                >
                  <ShieldCheck className="h-3.5 w-3.5" />
                  <span>Request Persistence</span>
                </button>
              )}
            </div>

            {cleanupNotice && (
              <p
                data-testid="orphan-cleanup-result"
                role={cleanupNotice.kind === 'error' ? 'alert' : 'status'}
                className={`mt-2.5 text-xs ${
                  cleanupNotice.kind === 'error' ? 'text-rose-400' : 'text-emerald-400'
                }`}
              >
                {cleanupNotice.message}
              </p>
            )}
          </section>

          {/* 3. Local Backup (.zip) Card */}
          <section
            aria-labelledby="settings-backup-heading"
            className="rounded-xl border border-zinc-800/90 bg-[#111113] p-4 sm:p-5"
          >
            <div className="flex items-center gap-2.5">
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-zinc-800 bg-[#18181b] text-sky-400">
                <Archive className="h-4.5 w-4.5" />
              </span>
              <div>
                <h2 id="settings-backup-heading" className="text-sm font-semibold text-zinc-100">
                  Local Backup
                </h2>
                <p className="text-xs text-zinc-400">
                  Export your entire songbook and cached media as a portable{' '}
                  <code className="text-zinc-300">.zip</code> archive.
                </p>
              </div>
            </div>

            <div className="mt-4 flex flex-wrap items-center gap-3">
              <button
                type="button"
                onClick={() => void handleExportZip()}
                disabled={exportingZip}
                className="inline-flex items-center gap-1.5 rounded-md bg-[#18181b] px-3.5 py-2 text-xs font-semibold text-zinc-100 ring-1 ring-zinc-700/90 transition-colors hover:bg-zinc-800 disabled:opacity-50"
              >
                {exportingZip ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin text-amber-400" />
                    <span>Building ZIP…</span>
                  </>
                ) : (
                  <>
                    <Archive className="h-3.5 w-3.5 text-amber-400" />
                    <span>Export Local Backup (.zip)</span>
                  </>
                )}
              </button>

              <span className="text-[11px] text-zinc-400">
                Includes <code className="text-zinc-300">meta/</code>,{' '}
                <code className="text-zinc-300">songs/</code>, and{' '}
                <code className="text-zinc-300">media/</code>
              </span>
            </div>

            {zipNotice && (
              <p
                data-testid="zip-export-result"
                role={zipNotice.kind === 'error' ? 'alert' : 'status'}
                className={`mt-2.5 text-xs ${
                  zipNotice.kind === 'error' ? 'text-rose-400' : 'text-emerald-400'
                }`}
              >
                {zipNotice.message}
              </p>
            )}
          </section>

          {/* 4. Privacy & Legal Card */}
          <section
            aria-labelledby="settings-legal-heading"
            className="rounded-xl border border-zinc-800/90 bg-[#111113] p-4 sm:p-5"
          >
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-zinc-800 bg-[#18181b] text-zinc-300">
                  <Scale className="h-4.5 w-4.5" />
                </span>
                <div>
                  <h2 id="settings-legal-heading" className="text-sm font-semibold text-zinc-100">
                    Privacy &amp; Terms
                  </h2>
                  <p className="text-xs text-zinc-400">
                    Zero-backend local storage disclosure and AGPLv3 open-source terms.
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-2">
                <Link
                  to="/privacy"
                  className="rounded-md bg-[#18181b] px-3 py-1.5 text-xs font-medium text-zinc-200 ring-1 ring-zinc-800 transition-colors hover:bg-zinc-800"
                >
                  Privacy Policy
                </Link>
                <Link
                  to="/terms"
                  className="rounded-md bg-[#18181b] px-3 py-1.5 text-xs font-medium text-zinc-200 ring-1 ring-zinc-800 transition-colors hover:bg-zinc-800"
                >
                  Terms of Use
                </Link>
              </div>
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}

export default SettingsPage;
