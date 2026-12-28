import { useCallback, useEffect, useRef, useState, type ChangeEvent } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  AlertTriangle,
  Check,
  FolderSync,
  Loader2,
  Moon,
  RefreshCw,
  Sun,
} from 'lucide-react';
import { db } from '../db';
import { useBinCount, useDemoContentSummary } from '../db/hooks';
import { cleanupUnusedLocalMedia, formatFileSize } from '../db/media';
import { isMediaBlock } from '../db/schema';
import {
  clearDemoContent,
  hasSyncedDemoContent,
  restoreDemoContent,
} from '../db/seed';
import type { MediaCacheMode } from '../db/syncKV';
import { useLibraryFilter } from '../context/LibraryFilterContext';
import { useMusicPrefs } from '../context/MusicPrefsContext';
import {
  DEFAULT_INSTRUMENT_OPTIONS,
  type DefaultInstrument,
} from '../utils/musicPreferences';
import { useOverlay } from '../context/OverlayContext';
import { useSync } from '../context/SyncContext';
import { useTheme } from '../context/ThemeContext';
import { useIsDesktop } from '../hooks/useMediaQuery';
import {
  getActiveProviderRootPath,
  getEnvOAuthDefaults,
  getProviderLabel,
  getProviderRootPath,
  getSyncProvider,
  loadOAuthOverrides,
  preloadGoogleGsiIfOnline,
  type SyncProviderId,
} from '../sync/providers';
import {
  buildBackupZipFileName,
  exportLocalBackupZip,
  preflightBackupZip,
  type BackupPreflightResult,
} from '../sync/backupZip';
import {
  isStreamingSaveSupported,
  requestStreamingSaveFileHandle,
} from '../sync/streamingZip';
import { formatUserError } from '../utils/errors';
import {
  getLinkedLocalFolderSummary,
  isLocalFolderWatchSupported,
  pickAndScanLocalFolder,
  rescanLinkedLocalFolder,
  unlinkLocalFolder,
  type LocalFolderWatchSummary,
} from '../utils/intake/localFolderWatch';
import { usePwaInstallPrompt } from '../utils/pwaInstall';
import {
  clearTranscriptionToolsStorage,
  getTranscriptionToolsStorageStats,
} from '../transcribe/transcriptionStorage';
import {
  clearAllCachedStems,
  getPracticeStemsStorageStats,
} from '../utils/stemStorage';
import {
  checkSoundfontCached,
  clearSoundfontCache,
  downloadSoundfontToCache,
  type SoundfontCacheStatus,
} from '../utils/soundfontCache';
import { BrowserClipperCard } from '../components/intake/BrowserClipperCard';
import {
  SelfHostedStoragePanel,
  type SelfHostedTab,
} from '../components/sync/SelfHostedStoragePanel';
import { Modal } from '../components/ui/Modal';

const APP_VERSION = typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : '2.4.0';
const REPO_URL = 'https://github.com/rstrutz/whipleash';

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
  const { theme, followSystem, setTheme, setFollowSystem } = useTheme();
  const { chordNotation, setChordNotation, defaultInstrument, setDefaultInstrument } =
    useMusicPrefs();
  const { defaultRoute, setDefaultRoute } = useLibraryFilter();
  const { openBin, openRestoreFile, openImportFile, openFolderIntake } = useOverlay();
  const [searchParams, setSearchParams] = useSearchParams();
  const {
    isOnline,
    activeConnection,
    isConnected,
    reconnectNeeded,
    isSyncing,
    progress,
    lastSyncAt,
    pendingDirtyCount,
    oauthError,
    mediaCacheMode,
    setMediaCacheMode,
    inboxAutoIngest,
    setInboxAutoIngest,
    persistentStorage,
    requestPersistentStorage,
    connectProvider,
    connectWebDav,
    connectS3,
    reconnectActiveProvider,
    disconnectAndKeepLocal,
    disconnectAndClearLocal,
    syncNow,
  } = useSync();

  const envDefaults = getEnvOAuthDefaults();
  const isDesktop = useIsDesktop();
  const canStreamToDisk = isStreamingSaveSupported(isDesktop);
  const binCount = useBinCount();
  const demoSummary = useDemoContentSummary();
  const { canInstall, isStandalone, promptInstall } = usePwaInstallPrompt();

  const restoreInputRef = useRef<HTMLInputElement>(null);
  const importShareInputRef = useRef<HTMLInputElement>(null);

  // Collapsed Self-hosted / Advanced storage disclosure (WebDAV, S3/R2, Custom App Keys)
  const [selfHostedOpen, setSelfHostedOpen] = useState(false);
  const [selfHostedTab, setSelfHostedTab] = useState<SelfHostedTab>('webdav');
  const [onedriveOverrideId, setOnedriveOverrideId] = useState('');
  const [resolvedRootPath, setResolvedRootPath] = useState<string | null>(null);

  const [connectingProvider, setConnectingProvider] = useState<SyncProviderId | null>(null);
  const [connectMessage, setConnectMessage] = useState<string | null>(null);
  const [switchSuccessNotice, setSwitchSuccessNotice] = useState<string | null>(null);

  const [switchModalOpen, setSwitchModalOpen] = useState(false);
  const [switchingAccount, setSwitchingAccount] = useState<'keep' | 'clear' | null>(null);
  const [switchError, setSwitchError] = useState<string | null>(null);

  const [quota, setQuota] = useState<StorageQuotaInfo>({
    usageBytes: 0,
    quotaBytes: 0,
    supported: false,
  });

  const [cleaningUp, setCleaningUp] = useState(false);
  const [cleanupNotice, setCleanupNotice] = useState<ActionNotice | null>(null);

  const [backupPreflight, setBackupPreflight] = useState<BackupPreflightResult | null>(null);
  const [exportingZip, setExportingZip] = useState(false);
  const [zipNotice, setZipNotice] = useState<ActionNotice | null>(null);

  // Quiet Stage 2 MIDI Soundbank cache state (whipleash-soundfont-v1)
  const [soundfontStatus, setSoundfontStatus] = useState<SoundfontCacheStatus>({
    supported: true,
    cached: false,
    sizeBytes: null,
  });
  const [soundfontBusy, setSoundfontBusy] = useState<'download' | 'clear' | null>(null);
  const [soundfontNotice, setSoundfontNotice] = useState<ActionNotice | null>(null);

  // Unified Audio-to-Tab downloaded transcription tools storage (auto-hidden at 0 MB)
  const [transcribeToolsBytes, setTranscribeToolsBytes] = useState(0);
  const [clearingTranscribeTools, setClearingTranscribeTools] = useState(false);

  // Device-local Practice Stems cache storage (auto-hidden at 0 MB)
  const [practiceStemsBytes, setPracticeStemsBytes] = useState(0);
  const [clearingPracticeStems, setClearingPracticeStems] = useState(false);

  const [demoBusy, setDemoBusy] = useState<'clear' | 'restore' | null>(null);
  const [confirmSyncedDemoClear, setConfirmSyncedDemoClear] = useState(false);
  const [demoNotice, setDemoNotice] = useState<ActionNotice | null>(null);

  const [installingPwa, setInstallingPwa] = useState(false);
  const [installNotice, setInstallNotice] = useState<string | null>(null);

  // Desktop Chromium local folder watch (strictly device-local, feature-detected)
  const localFolderSupported = isLocalFolderWatchSupported(isDesktop);
  const [linkedLocalFolder, setLinkedLocalFolder] = useState<LocalFolderWatchSummary | null>(null);
  const [localFolderBusy, setLocalFolderBusy] = useState(false);
  const [localFolderNotice, setLocalFolderNotice] = useState<ActionNotice | null>(null);

  useEffect(() => {
    if (!localFolderSupported) return;
    let active = true;
    void getLinkedLocalFolderSummary().then((summary) => {
      if (active) setLinkedLocalFolder(summary);
    });
    return () => {
      active = false;
    };
  }, [localFolderSupported]);

  const handleSettingsPickLocalFolder = async () => {
    if (localFolderBusy) return;
    setLocalFolderBusy(true);
    setLocalFolderNotice(null);
    try {
      const res = await pickAndScanLocalFolder();
      if (!res) return;
      setLinkedLocalFolder(await getLinkedLocalFolderSummary());
      if (res.unseenFiles.length > 0) {
        openFolderIntake(res.unseenFiles, null, res.unseenFingerprints);
      } else {
        setLocalFolderNotice({
          kind: 'success',
          message:
            res.totalSupportedFiles === 0
              ? `Linked “${res.folderName}”. No supported song files found yet.`
              : `Linked “${res.folderName}”. All ${res.totalSupportedFiles} supported files are already imported.`,
        });
      }
    } catch (err) {
      setLocalFolderNotice({
        kind: 'error',
        message: formatUserError(err, 'Could not link local folder.'),
      });
    } finally {
      setLocalFolderBusy(false);
    }
  };

  const handleSettingsRescanLocalFolder = async () => {
    if (localFolderBusy) return;
    setLocalFolderBusy(true);
    setLocalFolderNotice(null);
    try {
      const res = await rescanLinkedLocalFolder();
      setLinkedLocalFolder(await getLinkedLocalFolderSummary());
      if (res.unseenFiles.length > 0) {
        openFolderIntake(res.unseenFiles, null, res.unseenFingerprints);
      } else {
        setLocalFolderNotice({
          kind: 'success',
          message: `No new files found in “${res.folderName}”.`,
        });
      }
    } catch (err) {
      setLocalFolderNotice({
        kind: 'error',
        message: formatUserError(err, 'Could not scan linked local folder.'),
      });
    } finally {
      setLocalFolderBusy(false);
    }
  };

  const handleSettingsUnlinkLocalFolder = async () => {
    if (localFolderBusy) return;
    setLocalFolderBusy(true);
    try {
      await unlinkLocalFolder();
      setLinkedLocalFolder(null);
      setLocalFolderNotice({ kind: 'success', message: 'Unlinked local folder.' });
    } finally {
      setLocalFolderBusy(false);
    }
  };

  const closeSwitchModal = useCallback(() => {
    if (switchingAccount) return;
    setSwitchModalOpen(false);
    setSwitchError(null);
  }, [switchingAccount]);

  useEffect(() => {
    preloadGoogleGsiIfOnline();
  }, []);

  useEffect(() => {
    void loadOAuthOverrides(db).then((overrides) => {
      setOnedriveOverrideId(overrides.onedriveClientId ?? '');
    });
  }, []);

  // Honor ?reconnect=webdav|s3 when navigated from SyncBanners or Sync LED popover
  useEffect(() => {
    const reconnectTarget = searchParams.get('reconnect');
    if (reconnectTarget === 'webdav' || reconnectTarget === 's3') {
      setSelfHostedOpen(true);
      setSelfHostedTab(reconnectTarget);
      const next = new URLSearchParams(searchParams);
      next.delete('reconnect');
      setSearchParams(next, { replace: true });
    }
  }, [searchParams, setSearchParams]);

  // Resolve active provider root path (including custom WebDAV baseFolder or S3 bucket/prefix)
  useEffect(() => {
    if (!activeConnection) {
      setResolvedRootPath(null);
      return;
    }
    let active = true;
    void getActiveProviderRootPath(activeConnection.provider, db).then((p) => {
      if (active) setResolvedRootPath(p);
    });
    return () => {
      active = false;
    };
  }, [activeConnection]);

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
    let active = true;
    void refreshQuota();
    void checkSoundfontCached().then((status) => {
      if (active) setSoundfontStatus(status);
    });
    void getTranscriptionToolsStorageStats().then((stats) => {
      if (active) setTranscribeToolsBytes(stats.totalBytes);
    });
    void getPracticeStemsStorageStats().then((stats) => {
      if (active) setPracticeStemsBytes(stats.totalBytes);
    });
    return () => {
      active = false;
    };
  }, [refreshQuota]);

  const handleClearTranscribeTools = async () => {
    if (clearingTranscribeTools) return;
    setClearingTranscribeTools(true);
    try {
      await clearTranscriptionToolsStorage();
      setTranscribeToolsBytes(0);
      await refreshQuota();
    } finally {
      setClearingTranscribeTools(false);
    }
  };

  const handleClearPracticeStems = async () => {
    if (clearingPracticeStems) return;
    setClearingPracticeStems(true);
    try {
      await clearAllCachedStems();
      setPracticeStemsBytes(0);
      await refreshQuota();
    } finally {
      setClearingPracticeStems(false);
    }
  };

  const handleDownloadSoundfont = async () => {
    if (soundfontBusy) return;
    setSoundfontBusy('download');
    setSoundfontNotice(null);
    try {
      const sizeBytes = await downloadSoundfontToCache();
      setSoundfontStatus({ supported: true, cached: true, sizeBytes });
      await refreshQuota();
      setSoundfontNotice({
        kind: 'success',
        message: `Score Playback Soundbank cached offline (${formatFileSize(sizeBytes)}).`,
      });
    } catch (err) {
      setSoundfontNotice({
        kind: 'error',
        message: formatUserError(err, 'Failed to download Score Playback Soundbank.'),
      });
    } finally {
      setSoundfontBusy(null);
    }
  };

  const handleClearSoundfont = async () => {
    if (soundfontBusy) return;
    setSoundfontBusy('clear');
    setSoundfontNotice(null);
    try {
      await clearSoundfontCache();
      setSoundfontStatus({ supported: true, cached: false, sizeBytes: null });
      await refreshQuota();
      setSoundfontNotice({
        kind: 'success',
        message: 'Score Playback Soundbank cleared from local cache.',
      });
    } catch (err) {
      setSoundfontNotice({
        kind: 'error',
        message: formatUserError(err, 'Failed to clear Score Playback Soundbank.'),
      });
    } finally {
      setSoundfontBusy(null);
    }
  };

  const executeClearDemoContent = async () => {
    setDemoBusy('clear');
    setDemoNotice(null);
    setConfirmSyncedDemoClear(false);
    try {
      const res = await clearDemoContent();
      await refreshQuota();
      const total =
        res.hardDeletedSongs +
        res.hardDeletedFolders +
        res.hardDeletedSetlists +
        res.tombstonedSongs +
        res.tombstonedFolders +
        res.tombstonedSetlists;

      if (total === 0) {
        setDemoNotice({ kind: 'success', message: 'No sample songs left to clear.' });
      } else if (res.hadSyncedItems) {
        setDemoNotice({
          kind: 'success',
          message:
            'Cleared sample songs. They will also be removed on your other synced devices.',
        });
      } else {
        setDemoNotice({
          kind: 'success',
          message:
            'Cleared sample songs, folder, setlist, and sample media from local storage (Bin untouched).',
        });
      }
    } catch (err) {
      setDemoNotice({
        kind: 'error',
        message: formatUserError(err, 'Failed to clear sample songs.'),
      });
    } finally {
      setDemoBusy(null);
    }
  };

  const handleClearDemoClick = async () => {
    if (demoBusy) return;
    const synced = await hasSyncedDemoContent();
    if (synced && !confirmSyncedDemoClear) {
      setConfirmSyncedDemoClear(true);
      return;
    }
    await executeClearDemoContent();
  };

  const handleRestoreDemoClick = async () => {
    if (demoBusy) return;
    setDemoBusy('restore');
    setDemoNotice(null);
    setConfirmSyncedDemoClear(false);
    try {
      const res = await restoreDemoContent();
      await refreshQuota();
      setDemoNotice({
        kind: 'success',
        message:
          res.offlineMediaPending > 0
            ? 'Restored Sample Songs. Sample media will download automatically on your next online visit.'
            : 'Restored Sample Songs (2 songs, folder, setlist, and media).',
      });
    } catch (err) {
      setDemoNotice({
        kind: 'error',
        message: formatUserError(err, 'Failed to restore sample songs.'),
      });
    } finally {
      setDemoBusy(null);
    }
  };

  const handleInstallApp = async () => {
    if (installingPwa || !canInstall) return;
    setInstallingPwa(true);
    setInstallNotice(null);
    try {
      const outcome = await promptInstall();
      if (outcome === 'accepted') {
        setInstallNotice('Whipleash installation started.');
      }
    } finally {
      setInstallingPwa(false);
    }
  };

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

    const liveRefs = new Set<string>();
    for (const s of songs) {
      if (s.purgedAt != null) continue;
      if (s.coverMediaId) liveRefs.add(s.coverMediaId);
      for (const blk of s.blocks) {
        if (isMediaBlock(blk)) liveRefs.add(blk.mediaId);
      }
    }

    let unusedBlobCount = 0;
    for (const mediaId of blobKeys) {
      if (!liveRefs.has(mediaId)) {
        unusedBlobCount += 1;
      }
    }

    return {
      cachedCount: blobKeys.length,
      cachedBytes,
      pendingCloudCount,
      unusedBlobCount,
      activeSongCount: songs.filter((s) => s.deletedAt === null && s.purgedAt == null).length,
    };
  }, []);

  useEffect(() => {
    void refreshQuota();
    void preflightBackupZip(!isDesktop, db, { canStreamToDisk })
      .then(setBackupPreflight)
      .catch(() => setBackupPreflight(null));
  }, [mediaStats?.cachedCount, mediaStats?.activeSongCount, isDesktop, canStreamToDisk, refreshQuota]);

  const handleConnectProvider = async (
    providerId: SyncProviderId,
    promptAccountSelect = false,
  ) => {
    if (connectingProvider) return;
    setConnectingProvider(providerId);
    setConnectMessage(null);
    setSwitchSuccessNotice(null);
    try {
      const result = await connectProvider(providerId, { promptAccountSelect });
      if (
        result.status === 'missing-client-id' ||
        result.status === 'offline' ||
        result.status === 'popup-blocked' ||
        result.status === 'error'
      ) {
        setConnectMessage(result.message);
        if (result.status === 'missing-client-id') {
          setSelfHostedOpen(true);
          setSelfHostedTab('keys');
        }
      }
    } finally {
      setConnectingProvider(null);
    }
  };

  const handleReconnectActive = async () => {
    if (!activeConnection || connectingProvider) return;
    if (activeConnection.provider === 'webdav' || activeConnection.provider === 's3') {
      setSelfHostedOpen(true);
      setSelfHostedTab(activeConnection.provider);
      return;
    }
    setConnectingProvider(activeConnection.provider);
    setConnectMessage(null);
    try {
      const result = await reconnectActiveProvider();
      if (
        result.status === 'missing-client-id' ||
        result.status === 'offline' ||
        result.status === 'popup-blocked' ||
        result.status === 'error'
      ) {
        setConnectMessage(result.message);
      }
    } finally {
      setConnectingProvider(null);
    }
  };

  const handleSwitchKeepLocal = async () => {
    if (switchingAccount) return;
    setSwitchingAccount('keep');
    setSwitchError(null);
    try {
      await disconnectAndKeepLocal();
      setSwitchModalOpen(false);
      setSwitchSuccessNotice(
        'Disconnected. Your local library was kept and marked ready to sync to a new cloud account.',
      );
    } catch (err) {
      setSwitchError(formatUserError(err, 'Failed to disconnect and keep local library.'));
    } finally {
      setSwitchingAccount(null);
    }
  };

  const handleSwitchClearLocal = async () => {
    if (switchingAccount) return;
    setSwitchingAccount('clear');
    setSwitchError(null);
    try {
      await disconnectAndClearLocal();
      await refreshQuota();
      setSwitchModalOpen(false);
      setSwitchSuccessNotice(
        'Disconnected and cleared local data across all tabs. Choose a provider below to start fresh.',
      );
    } catch (err) {
      setSwitchError(formatUserError(err, 'Failed to clear local data.'));
    } finally {
      setSwitchingAccount(null);
    }
  };

  const handleMediaCacheModeChange = async (mode: MediaCacheMode) => {
    try {
      await setMediaCacheMode(mode);
    } catch (err) {
      setCleanupNotice({
        kind: 'error',
        message: formatUserError(err, 'Failed to save offline media cache preference.'),
      });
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
          message: 'All cached local media is in use. Nothing to remove.',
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

  const handleExportZip = (skipLargeAudio = false) => {
    if (exportingZip) return;
    const fileName = buildBackupZipFileName(skipLargeAudio);
    // CRITICAL: Request save handle synchronously on click gesture BEFORE any await
    const fileHandlePromise = requestStreamingSaveFileHandle(fileName, isDesktop);

    setExportingZip(true);
    setZipNotice(null);
    void exportLocalBackupZip({
      database: db,
      skipLargeAudio,
      fileName,
      fileHandlePromise,
    })
      .then((res) => {
        if (res.cancelled) return;
        setZipNotice({
          kind: 'success',
          message: `Exported ${res.fileName} (${formatFileSize(res.sizeBytes)} · ${res.songCount} ${res.songCount === 1 ? 'song' : 'songs'}, ${res.mediaCount} cached media ${res.mediaCount === 1 ? 'file' : 'files'}).`,
        });
      })
      .catch((err) => {
        setZipNotice({
          kind: 'error',
          message: `Export failed: ${formatUserError(err, 'Unable to build local backup archive.')}`,
        });
      })
      .finally(() => {
        setExportingZip(false);
      });
  };

  const handleRestoreFileChange = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setZipNotice(null);
    openRestoreFile(file);
  };

  const handleImportShareFileChange = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setZipNotice(null);
    openImportFile(file, null);
  };

  const itemizedStorageBytes =
    (mediaStats?.cachedBytes ?? 0) +
    (soundfontStatus.sizeBytes ?? 0) +
    transcribeToolsBytes +
    practiceStemsBytes;
  const effectiveUsageBytes = Math.max(quota.usageBytes, itemizedStorageBytes);
  const quotaPct =
    quota.supported && quota.quotaBytes > 0
      ? Math.min(100, Math.max(0.5, (effectiveUsageBytes / quota.quotaBytes) * 100))
      : 0;

  const showDriveFileCallout =
    !activeConnection || activeConnection.provider === 'google-drive';

  const showOneDriveCard = Boolean(envDefaults.onedriveClientId || onedriveOverrideId);

  const activeProviderLabel = activeConnection
    ? getProviderLabel(activeConnection.provider)
    : null;
  const activeRootPath = activeConnection
    ? resolvedRootPath || getProviderRootPath(activeConnection.provider)
    : null;
  const showInboxToggle =
    !activeConnection || getSyncProvider(activeConnection.provider).supportsManualDrops;

  return (
    <div className="flex h-full w-full flex-col overflow-hidden bg-canvas">
      {/* Page Header */}
      <div
        className="shrink-0 border-b border-border-subtle bg-surface-1 px-4 py-3 md:px-6"
        style={{
          paddingLeft: 'max(1rem, env(safe-area-inset-left))',
          paddingRight: 'max(1rem, env(safe-area-inset-right))',
        }}
      >
        <div className="mx-auto w-full max-w-3xl">
          <h1 className="text-balance text-sm font-semibold text-ink-primary sm:text-base">
            Settings &amp; Sync
          </h1>
          <p className="text-pretty text-xs text-ink-secondary">
            Theme, start page, cloud sync, offline storage, and backups.
          </p>
        </div>
      </div>

      {/* Scrollable Settings Racks */}
      <div
        className="min-h-0 flex-1 overflow-y-auto px-4 py-5 md:px-6"
        style={{
          paddingBottom: 'calc(2.5rem + env(safe-area-inset-bottom))',
          paddingLeft: 'max(1rem, env(safe-area-inset-left))',
          paddingRight: 'max(1rem, env(safe-area-inset-right))',
        }}
      >
        <div className="mx-auto w-full max-w-3xl space-y-5">
          {/* 0. Appearance & Navigation Rack */}
          <section
            aria-labelledby="settings-appearance-heading"
            className="overflow-hidden rounded-xl border border-border-subtle bg-surface-1"
          >
            <div className="border-b border-border-subtle px-4 py-3.5 sm:px-5">
              <h2
                id="settings-appearance-heading"
                className="text-balance text-sm font-semibold text-ink-primary"
              >
                Appearance &amp; Navigation
              </h2>
              <p className="mt-0.5 text-pretty text-xs text-ink-secondary">
                Dark Studio for practice rooms and stages, Outdoor Light for direct sunlight.
              </p>
            </div>

            <div className="divide-y divide-border-subtle">
              {/* Theme Palette Picker */}
              <div className="flex flex-col gap-2.5 px-4 py-3 sm:flex-row sm:items-center sm:justify-between sm:px-5">
                <div>
                  <p className="text-xs font-medium text-ink-primary">Color Theme</p>
                  <p className="mt-0.5 text-[11px] text-ink-secondary">
                    Also available in the top bar or Tools sheet.
                  </p>
                </div>
                <div
                  role="radiogroup"
                  aria-label="Color theme"
                  data-testid="settings-theme-group"
                  className="inline-flex shrink-0 rounded-lg border border-border-subtle bg-canvas p-0.5"
                >
                  <button
                    type="button"
                    role="radio"
                    aria-checked={theme === 'dark'}
                    data-testid="settings-theme-dark"
                    onClick={() => setTheme('dark')}
                    className={`inline-flex min-h-[44px] items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors fine-md:min-h-[32px] fine-md:px-2.5 ${
                      theme === 'dark'
                        ? 'bg-surface-2 text-ink-primary ring-1 ring-border-strong'
                        : 'text-ink-secondary hover:text-ink-primary'
                    }`}
                  >
                    <Moon className="h-3.5 w-3.5" />
                    <span>Dark Studio</span>
                  </button>
                  <button
                    type="button"
                    role="radio"
                    aria-checked={theme === 'light'}
                    data-testid="settings-theme-light"
                    onClick={() => setTheme('light')}
                    className={`inline-flex min-h-[44px] items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors fine-md:min-h-[32px] fine-md:px-2.5 ${
                      theme === 'light'
                        ? 'bg-surface-2 text-ink-primary ring-1 ring-border-strong'
                        : 'text-ink-secondary hover:text-ink-primary'
                    }`}
                  >
                    <Sun className="h-3.5 w-3.5" />
                    <span>Outdoor Light</span>
                  </button>
                </div>
              </div>

              {/* Follow OS Theme Toggle */}
              <label className="flex min-h-[44px] cursor-pointer items-center justify-between gap-3 px-4 py-3 sm:px-5">
                <span className="min-w-0">
                  <span className="block text-xs font-medium text-ink-primary">
                    Follow OS Theme
                  </span>
                  <span className="block text-[11px] text-ink-secondary">
                    Match your device light or dark appearance automatically.
                  </span>
                </span>
                <input
                  type="checkbox"
                  data-testid="settings-follow-os-theme"
                  checked={followSystem}
                  onChange={(e) => setFollowSystem(e.target.checked)}
                  className="h-4 w-4 shrink-0 accent-[var(--accent-bg)]"
                />
              </label>

              {/* Default Start Page Toggle */}
              <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 sm:px-5">
                <span className="text-xs font-medium text-ink-primary">Default Start Page</span>
                <div
                  role="radiogroup"
                  aria-label="Default Start Page"
                  data-testid="settings-default-route-toggle"
                  className="inline-flex shrink-0 rounded-lg border border-border-subtle bg-canvas p-0.5"
                >
                  <button
                    type="button"
                    role="radio"
                    aria-checked={defaultRoute === 'home'}
                    data-testid="settings-default-route-home"
                    onClick={() => setDefaultRoute('home')}
                    className={`inline-flex min-h-[44px] items-center rounded-md px-3 py-1 text-xs font-medium transition-colors fine-md:min-h-[32px] fine-md:px-2.5 ${
                      defaultRoute === 'home'
                        ? 'bg-surface-2 text-ink-primary ring-1 ring-border-strong'
                        : 'text-ink-secondary hover:text-ink-primary'
                    }`}
                  >
                    <span>Home</span>
                  </button>
                  <button
                    type="button"
                    role="radio"
                    aria-checked={defaultRoute === 'library'}
                    data-testid="settings-default-route-library"
                    onClick={() => setDefaultRoute('library')}
                    className={`inline-flex min-h-[44px] items-center rounded-md px-3 py-1 text-xs font-medium transition-colors fine-md:min-h-[32px] fine-md:px-2.5 ${
                      defaultRoute === 'library'
                        ? 'bg-surface-2 text-ink-primary ring-1 ring-border-strong'
                        : 'text-ink-secondary hover:text-ink-primary'
                    }`}
                  >
                    <span>Library</span>
                  </button>
                </div>
              </div>

              {/* Chord Notation Toggle */}
              <div className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center sm:justify-between sm:px-5">
                <div>
                  <p className="text-xs font-medium text-ink-primary">Chord Notation</p>
                  <p className="mt-0.5 text-[11px] text-ink-secondary">
                    Display and export spelling only. Your saved songs stay unchanged.
                  </p>
                </div>
                <div
                  role="radiogroup"
                  aria-label="Chord notation"
                  data-testid="settings-chord-notation-toggle"
                  className="inline-flex shrink-0 rounded-lg border border-border-subtle bg-canvas p-0.5"
                >
                  <button
                    type="button"
                    role="radio"
                    aria-checked={chordNotation === 'intl'}
                    data-testid="settings-notation-intl"
                    onClick={() => setChordNotation('intl')}
                    className={`inline-flex min-h-[44px] items-center gap-1 rounded-md px-3 py-1 text-xs font-medium transition-colors fine-md:min-h-[32px] fine-md:px-2.5 ${
                      chordNotation === 'intl'
                        ? 'bg-surface-2 text-ink-primary ring-1 ring-border-strong'
                        : 'text-ink-secondary hover:text-ink-primary'
                    }`}
                  >
                    <span>International (B / Bb)</span>
                  </button>
                  <button
                    type="button"
                    role="radio"
                    aria-checked={chordNotation === 'euro'}
                    data-testid="settings-notation-euro"
                    onClick={() => setChordNotation('euro')}
                    className={`inline-flex min-h-[44px] items-center gap-1 rounded-md px-3 py-1 text-xs font-medium transition-colors fine-md:min-h-[32px] fine-md:px-2.5 ${
                      chordNotation === 'euro'
                        ? 'bg-surface-2 text-ink-primary ring-1 ring-border-strong'
                        : 'text-ink-secondary hover:text-ink-primary'
                    }`}
                  >
                    <span>European (H / B)</span>
                  </button>
                </div>
              </div>

              {/* Default Instrument Select (whipleash:defaultInstrument) */}
              <div className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center sm:justify-between sm:px-5">
                <div>
                  <label
                    htmlFor="settings-default-instrument"
                    className="block text-xs font-medium text-ink-primary"
                  >
                    Default Instrument
                  </label>
                  <p className="mt-0.5 text-[11px] text-ink-secondary">
                    Picks your matching track automatically when opening multi-track scores.
                  </p>
                </div>
                <select
                  id="settings-default-instrument"
                  data-testid="settings-default-instrument"
                  value={defaultInstrument}
                  onChange={(e) => setDefaultInstrument(e.target.value as DefaultInstrument)}
                  className="min-h-[44px] w-full shrink-0 rounded-lg border border-border-subtle bg-canvas px-2.5 py-1.5 text-xs font-medium text-ink-primary focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent max-md:text-base sm:w-40 fine-md:min-h-[32px]"
                >
                  {DEFAULT_INSTRUMENT_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          </section>

          {/* 1. Cloud Sync Rack */}
          <section
            aria-labelledby="settings-cloud-sync-heading"
            className="overflow-hidden rounded-xl border border-border-subtle bg-surface-1"
          >
            <div className="flex flex-wrap items-baseline justify-between gap-3 border-b border-border-subtle px-4 py-3.5 sm:px-5">
              <div>
                <h2
                  id="settings-cloud-sync-heading"
                  className="text-balance text-sm font-semibold text-ink-primary"
                >
                  Cloud Sync
                </h2>
                <p className="mt-0.5 text-pretty text-xs text-ink-secondary">
                  Sync your library with your own cloud storage.
                </p>
              </div>

              <span
                data-testid="settings-sync-badge"
                className={`text-xs font-medium ${
                  !isOnline
                    ? 'text-ink-muted'
                    : isSyncing || reconnectNeeded
                      ? 'text-accent'
                      : isConnected
                        ? 'text-success'
                        : 'text-ink-muted'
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

            <div className="space-y-3.5 px-4 py-4 sm:px-5">
              {switchSuccessNotice && (
                <div
                  role="status"
                  className="rounded-lg border border-success-border bg-success-soft px-3 py-2 text-xs text-success"
                >
                  {switchSuccessNotice}
                </div>
              )}

              {(connectMessage || oauthError) && (
                <div
                  role="alert"
                  data-testid="settings-connect-error"
                  className="flex items-start gap-2 rounded-lg border border-danger-border bg-danger-soft px-3 py-2 text-xs text-danger"
                >
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <span className="break-words">{connectMessage || oauthError}</span>
                </div>
              )}

              {!activeConnection ? (
                <div
                  className={`grid grid-cols-1 gap-3 ${
                    showOneDriveCard ? 'md:grid-cols-3' : 'md:grid-cols-2'
                  }`}
                >
                  {/* Dropbox */}
                  <div
                    data-testid="provider-card-dropbox"
                    className="flex flex-col justify-between rounded-lg border border-border-subtle bg-canvas p-4"
                  >
                    <div>
                      <h3 className="text-sm font-semibold text-ink-primary">Dropbox</h3>
                      <p className="mt-1 text-xs leading-relaxed text-ink-secondary">
                        Stays signed in · Auto-imports files from /Inbox/
                      </p>
                      <p className="mt-2 text-[11px] text-ink-muted">
                        Folder: <code className="text-ink-primary">/Apps/Whipleash/</code>
                      </p>
                    </div>

                    <button
                      type="button"
                      onClick={() => void handleConnectProvider('dropbox', false)}
                      disabled={!isOnline || connectingProvider !== null}
                      className="mt-4 inline-flex min-h-[44px] w-full items-center justify-center gap-1.5 rounded-md bg-accent-bg px-3.5 py-2 text-xs font-semibold text-accent-fg transition-colors hover:bg-accent-bg-hover disabled:cursor-not-allowed disabled:opacity-45 fine-md:min-h-[36px]"
                    >
                      {connectingProvider === 'dropbox' ? (
                        <>
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          <span>Connecting Dropbox…</span>
                        </>
                      ) : (
                        <span>Connect Dropbox</span>
                      )}
                    </button>
                  </div>

                  {/* Google Drive */}
                  <div
                    data-testid="provider-card-google-drive"
                    className="flex flex-col justify-between rounded-lg border border-border-subtle bg-canvas p-4"
                  >
                    <div>
                      <h3 className="text-sm font-semibold text-ink-primary">Google Drive</h3>
                      <p className="mt-1 text-xs leading-relaxed text-ink-secondary">
                        Uses your Google account · Periodic reconnect required
                      </p>
                      <p className="mt-2 text-[11px] text-ink-muted">
                        Folder: <code className="text-ink-primary">/Whipleash/</code>
                      </p>
                    </div>

                    <button
                      type="button"
                      onClick={() => void handleConnectProvider('google-drive', true)}
                      disabled={!isOnline || connectingProvider !== null}
                      className="mt-4 inline-flex min-h-[44px] w-full items-center justify-center gap-1.5 rounded-md bg-surface-2 px-3.5 py-2 text-xs font-semibold text-ink-primary ring-1 ring-border-strong/70 transition-colors hover:bg-surface-hover disabled:cursor-not-allowed disabled:opacity-45 fine-md:min-h-[36px]"
                    >
                      {connectingProvider === 'google-drive' ? (
                        <>
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          <span>Connecting Google Drive…</span>
                        </>
                      ) : (
                        <span>Connect Google Drive</span>
                      )}
                    </button>
                  </div>

                  {/* OneDrive (gracefully hidden in dev when VITE_ONEDRIVE_CLIENT_ID & override are unset) */}
                  {showOneDriveCard && (
                    <div
                      data-testid="provider-card-onedrive"
                      className="flex flex-col justify-between rounded-lg border border-border-subtle bg-canvas p-4"
                    >
                      <div>
                        <h3 className="text-sm font-semibold text-ink-primary">OneDrive</h3>
                        <p className="mt-1 text-xs leading-relaxed text-ink-secondary">
                          Stays signed in · Auto-imports files from /Inbox/
                        </p>
                        <p className="mt-2 text-[11px] text-ink-muted">
                          Folder: <code className="text-ink-primary">/Apps/Whipleash/</code>
                        </p>
                      </div>

                      <button
                        type="button"
                        onClick={() => void handleConnectProvider('onedrive', false)}
                        disabled={!isOnline || connectingProvider !== null}
                        className="mt-4 inline-flex min-h-[44px] w-full items-center justify-center gap-1.5 rounded-md bg-surface-2 px-3.5 py-2 text-xs font-semibold text-ink-primary ring-1 ring-border-strong/70 transition-colors hover:bg-surface-hover disabled:cursor-not-allowed disabled:opacity-45 fine-md:min-h-[36px]"
                      >
                        {connectingProvider === 'onedrive' ? (
                          <>
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            <span>Connecting OneDrive…</span>
                          </>
                        ) : (
                          <span>Connect OneDrive</span>
                        )}
                      </button>
                    </div>
                  )}
                </div>
              ) : (
                <div
                  data-testid="connected-provider-card"
                  className="rounded-lg border border-border-subtle bg-canvas p-4"
                >
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-2 text-xs">
                        <span className="inline-flex items-center gap-1.5 font-semibold text-ink-primary">
                          <FolderSync className="h-3.5 w-3.5 text-accent" />
                          {activeProviderLabel}
                        </span>
                        <span className="text-ink-muted">·</span>
                        <span className="text-[11px] text-ink-secondary">
                          Folder: <code className="text-ink-primary">{activeRootPath}</code>
                        </span>
                      </div>

                      <div className="pt-0.5">
                        {activeConnection.displayName && (
                          <p
                            data-testid="connected-account-name"
                            className="truncate text-sm font-medium text-ink-primary"
                          >
                            {activeConnection.displayName}
                          </p>
                        )}
                        <p
                          data-testid="connected-account-email"
                          className="truncate text-xs text-ink-secondary"
                        >
                          {activeConnection.accountEmail || activeConnection.accountId || 'Connected account'}
                        </p>
                      </div>
                    </div>
                  </div>

                  <div className="mt-4 flex flex-wrap items-center gap-2">
                    {reconnectNeeded ? (
                      <button
                        type="button"
                        onClick={() => void handleReconnectActive()}
                        disabled={!isOnline || connectingProvider !== null}
                        className="inline-flex min-h-[44px] items-center gap-1.5 rounded-md bg-accent-bg px-3.5 py-1.5 text-xs font-semibold text-accent-fg transition-colors hover:bg-accent-bg-hover disabled:cursor-not-allowed disabled:opacity-45 fine-md:min-h-[36px]"
                      >
                        <RefreshCw
                          className={`h-3.5 w-3.5 ${connectingProvider ? 'animate-spin' : ''}`}
                        />
                        <span>Reconnect {activeProviderLabel}</span>
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => void syncNow('manual')}
                        disabled={!isOnline || isSyncing}
                        className="inline-flex min-h-[44px] items-center gap-1.5 rounded-md bg-accent-bg px-3.5 py-1.5 text-xs font-semibold text-accent-fg transition-colors hover:bg-accent-bg-hover disabled:cursor-not-allowed disabled:opacity-50 fine-md:min-h-[36px]"
                      >
                        <RefreshCw className={`h-3.5 w-3.5 ${isSyncing ? 'animate-spin' : ''}`} />
                        <span>{isSyncing ? 'Syncing…' : 'Sync Now'}</span>
                      </button>
                    )}

                    {activeConnection.provider === 'google-drive' && !reconnectNeeded && (
                      <button
                        type="button"
                        onClick={() => void handleReconnectActive()}
                        disabled={!isOnline || connectingProvider !== null}
                        className="inline-flex min-h-[44px] items-center gap-1.5 rounded-md bg-surface-2 px-3 py-1.5 text-xs font-medium text-ink-primary ring-1 ring-border-subtle transition-colors hover:bg-surface-hover disabled:opacity-45 fine-md:min-h-[36px]"
                      >
                        <span>Refresh Session</span>
                      </button>
                    )}

                    <button
                      type="button"
                      data-testid="open-account-switcher-btn"
                      onClick={() => {
                        setSwitchError(null);
                        setSwitchModalOpen(true);
                      }}
                      className="inline-flex min-h-[44px] items-center rounded-md bg-surface-2 px-3 py-1.5 text-xs font-medium text-ink-primary ring-1 ring-border-subtle transition-colors hover:bg-surface-hover hover:text-danger fine-md:min-h-[36px]"
                    >
                      <span>Disconnect / Switch Account</span>
                    </button>
                  </div>

                  <div className="mt-3.5 flex flex-wrap items-center justify-between gap-2 border-t border-border-subtle pt-3 text-xs text-ink-secondary">
                    <span>
                      Last synced:{' '}
                      <strong className="font-medium text-ink-primary">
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
                </div>
              )}

              {/* Quiet /Inbox/ Auto-Ingest Toggle (Dropbox, OneDrive, WebDAV) */}
              {showInboxToggle && (
                <label
                  data-testid="settings-inbox-auto-ingest-row"
                  className="flex min-h-[44px] cursor-pointer select-none items-center justify-between gap-3 rounded-lg border border-border-subtle bg-canvas px-3.5 py-2.5"
                >
                  <span className="min-w-0">
                    <span className="block text-xs font-medium text-ink-primary">
                      Auto-import from /Inbox/
                    </span>
                    <span className="mt-0.5 block text-[11px] leading-relaxed text-ink-secondary">
                      {activeRootPath
                        ? `Automatically adds new charts, scores, and audio from ${activeRootPath}Inbox/ when syncing, then moves originals to /Inbox/Processed/.`
                        : 'When using Dropbox, OneDrive, or WebDAV, automatically imports files dropped into /Inbox/ and moves originals to /Inbox/Processed/.'}
                    </span>
                  </span>
                  <input
                    type="checkbox"
                    data-testid="settings-inbox-auto-ingest-toggle"
                    checked={inboxAutoIngest}
                    onChange={(e) => setInboxAutoIngest(e.target.checked)}
                    className="h-4 w-4 shrink-0 accent-[var(--accent-bg)]"
                  />
                </label>
              )}

              {/* Collapsed Self-hosted / Advanced storage Disclosure (WebDAV, S3/R2, Custom App Keys) */}
              <SelfHostedStoragePanel
                open={selfHostedOpen}
                onToggleOpen={() => setSelfHostedOpen((prev) => !prev)}
                activeTab={selfHostedTab}
                onSelectTab={setSelfHostedTab}
                isOnline={isOnline}
                activeConnection={activeConnection}
                onConnectWebDav={connectWebDav}
                onConnectS3={connectS3}
                onOverridesChanged={(saved) => {
                  setOnedriveOverrideId(saved.onedriveClientId ?? '');
                  setConnectMessage(null);
                }}
              />
            </div>

            {showDriveFileCallout && (
              <p
                data-testid="gdrive-scope-callout"
                className="border-t border-border-subtle px-4 py-3 text-xs leading-relaxed text-ink-secondary sm:px-5"
              >
                <strong className="font-medium text-ink-primary">Google Drive note:</strong>{' '}
                Whipleash only sees files created inside the app. Add PDFs, audio, and attachments
                in Whipleash, or use Dropbox, OneDrive, or WebDAV to auto-import files from{' '}
                <code className="text-ink-primary">/Inbox/</code>.
              </p>
            )}
          </section>

          {/* 2. Storage & Offline Health Rack */}
          <section
            aria-labelledby="settings-storage-heading"
            className="overflow-hidden rounded-xl border border-border-subtle bg-surface-1"
          >
            <div className="flex flex-wrap items-baseline justify-between gap-3 border-b border-border-subtle px-4 py-3.5 sm:px-5">
              <div>
                <h2
                  id="settings-storage-heading"
                  className="text-balance text-sm font-semibold text-ink-primary"
                >
                  Device Storage
                </h2>
                <p className="mt-0.5 text-pretty text-xs text-ink-secondary">
                  Local offline storage on this device and cached sheet music and audio.
                </p>
              </div>

              <span
                className="text-xs font-medium text-ink-secondary"
              >
                {persistentStorage === 'granted'
                  ? 'Protected'
                  : persistentStorage === 'denied'
                    ? 'Standard Storage'
                    : 'Local Storage'}
              </span>
            </div>

            <div className="divide-y divide-border-subtle">
              {/* Offline Media Cache Mode */}
              <div className="flex flex-col gap-2.5 px-4 py-3 sm:flex-row sm:items-center sm:justify-between sm:px-5">
                <div className="min-w-0">
                  <p className="text-xs font-medium text-ink-primary">Offline Media Cache</p>
                  <p className="mt-0.5 text-[11px] text-ink-secondary">
                    Cover thumbnails always stay cached offline.
                  </p>
                </div>
                <div
                  role="radiogroup"
                  aria-label="Offline Media Cache mode"
                  data-testid="media-cache-mode-toggle"
                  className="inline-flex shrink-0 rounded-lg border border-border-subtle bg-canvas p-0.5"
                >
                  <button
                    type="button"
                    role="radio"
                    aria-checked={mediaCacheMode === 'auto'}
                    onClick={() => void handleMediaCacheModeChange('auto')}
                    className={`min-h-[44px] rounded-md px-3 py-1 text-xs font-medium tabular-nums transition-colors fine-md:min-h-[32px] fine-md:px-2.5 ${
                      mediaCacheMode === 'auto'
                        ? 'bg-surface-2 text-ink-primary ring-1 ring-border-strong'
                        : 'text-ink-secondary hover:text-ink-primary'
                    }`}
                  >
                    Auto-cache (≤ 25 MB)
                  </button>
                  <button
                    type="button"
                    role="radio"
                    aria-checked={mediaCacheMode === 'on-demand'}
                    onClick={() => void handleMediaCacheModeChange('on-demand')}
                    className={`min-h-[44px] rounded-md px-3 py-1 text-xs font-medium transition-colors fine-md:min-h-[32px] fine-md:px-2.5 ${
                      mediaCacheMode === 'on-demand'
                        ? 'bg-surface-2 text-ink-primary ring-1 ring-border-strong'
                        : 'text-ink-secondary hover:text-ink-primary'
                    }`}
                  >
                    On-Demand Only
                  </button>
                </div>
              </div>

              {/* Browser Storage Quota + 1-Line Inline Summary */}
              <div className="space-y-2 px-4 py-3.5 sm:px-5">
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="font-medium text-ink-primary">Used Storage</span>
                  <span
                    data-testid="settings-used-storage"
                    className="font-mono text-ink-secondary tabular-nums"
                  >
                    {quota.supported
                      ? `${formatMegabytes(effectiveUsageBytes)} / ${formatMegabytes(quota.quotaBytes)}`
                      : 'Unavailable in this browser'}
                  </span>
                </div>
                {quota.supported && (
                  <div className="h-1.5 w-full overflow-hidden rounded-full bg-surface-2">
                    <div
                      className="h-full rounded-full bg-success transition-all"
                      style={{ width: `${quotaPct}%` }}
                    />
                  </div>
                )}

                <p className="text-xs text-ink-secondary tabular-nums">
                  <span className="font-medium text-ink-primary">
                    {mediaStats?.cachedCount ?? 0}{' '}
                    {(mediaStats?.cachedCount ?? 0) === 1 ? 'file' : 'files'}
                  </span>
                  {' cached · '}
                  <span>{formatFileSize(mediaStats?.cachedBytes ?? 0)}</span>
                  {' · '}
                  <span>{mediaStats?.pendingCloudCount ?? 0} waiting to sync</span>
                  {' · '}
                  <span>{mediaStats?.unusedBlobCount ?? 0} unused</span>
                </p>

                <div className="flex flex-wrap items-center gap-2 pt-1.5">
                  {(mediaStats?.pendingCloudCount ?? 0) > 0 && (
                    <button
                      type="button"
                      onClick={() => void syncNow('manual')}
                      disabled={!isOnline || !isConnected || isSyncing}
                      className="inline-flex min-h-[44px] items-center rounded-md bg-surface-2 px-3 py-1.5 text-xs font-medium text-ink-primary ring-1 ring-border-subtle transition-colors hover:bg-surface-hover disabled:cursor-not-allowed disabled:opacity-65 fine-md:min-h-[32px]"
                    >
                      <span>Download Pending Media</span>
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() => void handleCleanupUnused()}
                    disabled={cleaningUp}
                    className="inline-flex min-h-[44px] items-center gap-1.5 rounded-md bg-surface-2 px-3 py-1.5 text-xs font-medium text-ink-primary ring-1 ring-border-subtle transition-colors hover:bg-surface-hover hover:text-danger disabled:opacity-50 fine-md:min-h-[32px]"
                  >
                    {cleaningUp && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                    <span>Clean Up Unused Media</span>
                  </button>

                  <button
                    type="button"
                    data-testid="settings-bin-btn"
                    onClick={openBin}
                    className="inline-flex min-h-[44px] items-center gap-1.5 rounded-md bg-surface-2 px-3 py-1.5 text-xs font-medium text-ink-primary ring-1 ring-border-subtle transition-colors hover:bg-surface-hover fine-md:min-h-[32px]"
                  >
                    <span>Open Bin</span>
                    {binCount > 0 && (
                      <span className="rounded-md bg-accent-soft px-1.5 py-0.5 text-[11px] font-semibold text-accent tabular-nums">
                        {binCount}
                      </span>
                    )}
                  </button>

                  {persistentStorage === 'denied' && (
                    <button
                      type="button"
                      onClick={() => void requestPersistentStorage()}
                      className="inline-flex min-h-[44px] items-center rounded-md bg-surface-2 px-3 py-1.5 text-xs font-medium text-ink-primary ring-1 ring-border-subtle transition-colors hover:bg-surface-hover fine-md:min-h-[32px]"
                    >
                      <span>Protect Offline Storage</span>
                    </button>
                  )}
                </div>

                {cleanupNotice && (
                  <p
                    data-testid="orphan-cleanup-result"
                    role={cleanupNotice.kind === 'error' ? 'alert' : 'status'}
                    className={`text-xs ${
                      cleanupNotice.kind === 'error' ? 'text-danger' : 'text-success'
                    }`}
                  >
                    {cleanupNotice.message}
                  </p>
                )}
              </div>

              {/* MIDI Soundbank Row */}
              <div
                data-testid="settings-soundfont-row"
                className="px-4 py-3 sm:px-5"
              >
                <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <p className="text-xs font-medium text-ink-primary">
                        Score Playback Soundbank
                      </p>
                      <span
                        data-testid="settings-soundfont-status"
                        className={`text-[11px] font-medium tabular-nums ${
                          soundfontStatus.cached ? 'text-ink-secondary' : 'text-ink-muted'
                        }`}
                      >
                        {soundfontStatus.cached
                          ? `Cached${soundfontStatus.sizeBytes ? ` · ${formatFileSize(soundfontStatus.sizeBytes)}` : ''}`
                          : 'Not downloaded'}
                      </span>
                    </div>
                    <p className="mt-0.5 text-[11px] text-ink-secondary">
                      Scores display offline without this. Download once (1.3 MB) to play Guitar Pro audio offline.
                    </p>
                  </div>

                  <div className="flex shrink-0 items-center gap-1.5">
                    {!soundfontStatus.cached ? (
                      <button
                        type="button"
                        data-testid="settings-soundfont-download-btn"
                        disabled={!isOnline || soundfontBusy !== null}
                        onClick={() => void handleDownloadSoundfont()}
                        className="inline-flex min-h-[44px] items-center gap-1.5 rounded-md bg-surface-2 px-3 py-1 text-xs font-medium text-ink-primary ring-1 ring-border-subtle transition-colors hover:bg-surface-hover disabled:cursor-not-allowed disabled:opacity-45 fine-md:min-h-[32px]"
                      >
                        {soundfontBusy === 'download' ? (
                          <>
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            <span>Downloading…</span>
                          </>
                        ) : (
                          <span>Download</span>
                        )}
                      </button>
                    ) : (
                      <button
                        type="button"
                        data-testid="settings-soundfont-clear-btn"
                        disabled={soundfontBusy !== null}
                        onClick={() => void handleClearSoundfont()}
                        className="inline-flex min-h-[44px] items-center rounded-md bg-surface-2 px-3 py-1 text-xs font-medium text-ink-secondary ring-1 ring-border-subtle transition-colors hover:bg-surface-hover hover:text-danger disabled:opacity-45 fine-md:min-h-[32px]"
                      >
                        <span>Clear</span>
                      </button>
                    )}
                  </div>
                </div>

                {soundfontNotice && (
                  <p
                    role={soundfontNotice.kind === 'error' ? 'alert' : 'status'}
                    className={`mt-2 text-xs ${
                      soundfontNotice.kind === 'error' ? 'text-danger' : 'text-success'
                    }`}
                  >
                    {soundfontNotice.message}
                  </p>
                )}
              </div>

              {/* Transcription Tools Storage Row (auto-hidden when 0 MB) */}
              {transcribeToolsBytes > 0 && (
                <div
                  data-testid="settings-transcription-tools-row"
                  className="px-4 py-3 sm:px-5"
                >
                  <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between">
                    <div className="min-w-0 text-xs text-ink-secondary tabular-nums">
                      <span className="font-medium text-ink-primary">Transcription tools</span>
                      {' · '}
                      <span data-testid="settings-transcription-tools-size">
                        {formatFileSize(transcribeToolsBytes)}
                      </span>
                    </div>

                    <button
                      type="button"
                      data-testid="settings-transcription-tools-clear-btn"
                      disabled={clearingTranscribeTools}
                      onClick={() => void handleClearTranscribeTools()}
                      className="inline-flex min-h-[44px] min-w-[44px] self-start shrink-0 select-none items-center justify-center rounded-md bg-surface-2 px-3 py-1 text-xs font-medium text-ink-secondary ring-1 ring-border-subtle transition-colors hover:bg-surface-hover hover:text-danger disabled:opacity-45 sm:self-auto fine-md:min-h-[32px] fine-md:min-w-0"
                    >
                      <span>{clearingTranscribeTools ? 'Clearing…' : 'Clear'}</span>
                    </button>
                  </div>
                </div>
              )}

              {/* Practice Stems Storage Row (auto-hidden when 0 MB) */}
              {practiceStemsBytes > 0 && (
                <div
                  data-testid="settings-practice-stems-row"
                  className="px-4 py-3 sm:px-5"
                >
                  <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between">
                    <div className="min-w-0 text-xs text-ink-secondary tabular-nums">
                      <span className="font-medium text-ink-primary">Practice stems</span>
                      {' · '}
                      <span data-testid="settings-practice-stems-size">
                        {formatFileSize(practiceStemsBytes)}
                      </span>
                    </div>

                    <button
                      type="button"
                      data-testid="settings-practice-stems-clear-btn"
                      disabled={clearingPracticeStems}
                      onClick={() => void handleClearPracticeStems()}
                      className="inline-flex min-h-[44px] min-w-[44px] self-start shrink-0 select-none items-center justify-center rounded-md bg-surface-2 px-3 py-1 text-xs font-medium text-ink-secondary ring-1 ring-border-subtle transition-colors hover:bg-surface-hover hover:text-danger disabled:opacity-45 sm:self-auto fine-md:min-h-[32px] fine-md:min-w-0"
                    >
                      <span>{clearingPracticeStems ? 'Clearing…' : 'Clear'}</span>
                    </button>
                  </div>
                </div>
              )}

              {/* Install App Row */}
              {(canInstall || isStandalone) && (
                <div
                  data-testid="settings-install-app-row"
                  className="px-4 py-3 sm:px-5"
                >
                  <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between">
                    <div className="min-w-0">
                      <p className="text-xs font-medium text-ink-primary">Install Whipleash App</p>
                      <p className="mt-0.5 text-[11px] text-ink-secondary">
                        {isStandalone
                          ? 'Running as an installed app on this device.'
                          : 'Install to your home screen or app drawer for full-screen offline access.'}
                      </p>
                    </div>
                    {isStandalone ? (
                      <span className="inline-flex shrink-0 items-center gap-1 text-xs font-medium text-success">
                        <Check className="h-3.5 w-3.5" />
                        Installed
                      </span>
                    ) : (
                      <button
                        type="button"
                        data-testid="settings-install-app-btn"
                        disabled={installingPwa}
                        onClick={() => void handleInstallApp()}
                        className="inline-flex min-h-[44px] shrink-0 items-center justify-center rounded-md bg-surface-2 px-3 py-1.5 text-xs font-semibold text-ink-primary ring-1 ring-border-strong transition-colors hover:bg-surface-hover disabled:opacity-50 fine-md:min-h-[32px]"
                      >
                        <span>{installingPwa ? 'Installing…' : 'Install App'}</span>
                      </button>
                    )}
                  </div>
                  {installNotice && (
                    <p role="status" className="mt-2 text-xs text-success">
                      {installNotice}
                    </p>
                  )}
                </div>
              )}

              {/* Sample Songs Cleanup & Restore */}
              <div
                data-testid="settings-demo-repertoire-row"
                className="px-4 py-3 sm:px-5"
              >
                <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between">
                  <div className="min-w-0">
                    <p className="text-xs font-medium text-ink-primary">Sample Songs</p>
                    <p className="mt-0.5 text-[11px] text-ink-secondary tabular-nums">
                      {demoSummary?.hasDemoContent
                        ? `${demoSummary.demoSongCount} sample ${demoSummary.demoSongCount === 1 ? 'song' : 'songs'} installed. Clearing removes only sample items and skips the Bin.`
                        : 'Sample songs cleared. Restore them anytime.'}
                    </p>
                  </div>

                  <div className="flex shrink-0 flex-wrap items-center gap-2">
                    {demoSummary?.hasDemoContent && (
                      <button
                        type="button"
                        data-testid="settings-clear-demo-btn"
                        disabled={demoBusy !== null}
                        onClick={() => void handleClearDemoClick()}
                        className="inline-flex min-h-[44px] items-center gap-1.5 rounded-md bg-surface-2 px-3 py-1.5 text-xs font-medium text-ink-primary ring-1 ring-border-subtle transition-colors hover:bg-surface-hover hover:text-danger disabled:opacity-50 fine-md:min-h-[32px]"
                      >
                        {demoBusy === 'clear' && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                        <span>Clear Sample Songs</span>
                      </button>
                    )}

                    {(!demoSummary || !demoSummary.hasAllDemoSongs) && (
                      <button
                        type="button"
                        data-testid="settings-restore-demo-btn"
                        disabled={demoBusy !== null}
                        onClick={() => void handleRestoreDemoClick()}
                        className="inline-flex min-h-[44px] items-center gap-1.5 rounded-md bg-surface-2 px-3 py-1.5 text-xs font-medium text-ink-primary ring-1 ring-border-strong transition-colors hover:bg-surface-hover disabled:opacity-50 fine-md:min-h-[32px]"
                      >
                        {demoBusy === 'restore' && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                        <span>Restore Sample Songs</span>
                      </button>
                    )}
                  </div>
                </div>

                {confirmSyncedDemoClear && (
                  <div
                    role="alert"
                    className="mt-2.5 flex flex-col gap-2 rounded-lg border border-border-strong bg-canvas p-2.5 text-xs text-ink-primary sm:flex-row sm:items-center sm:justify-between"
                  >
                    <span className="flex items-start gap-2">
                      <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-accent" />
                      <span>
                        Sample songs have been synced to your cloud. Clearing will also remove them
                        on your other synced devices.
                      </span>
                    </span>
                    <div className="flex shrink-0 items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => setConfirmSyncedDemoClear(false)}
                        className="min-h-[44px] rounded-md bg-surface-2 px-2.5 py-1 text-xs font-medium text-ink-secondary fine-md:min-h-[32px]"
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        data-testid="settings-confirm-clear-demo-btn"
                        onClick={() => void executeClearDemoContent()}
                        className="min-h-[44px] rounded-md bg-danger-bg px-2.5 py-1 text-xs font-semibold text-danger-fg hover:bg-danger-bg-hover fine-md:min-h-[32px]"
                      >
                        Confirm Clear
                      </button>
                    </div>
                  </div>
                )}

                {demoNotice && (
                  <p
                    data-testid="settings-demo-notice"
                    role={demoNotice.kind === 'error' ? 'alert' : 'status'}
                    className={`mt-2 text-xs ${
                      demoNotice.kind === 'error' ? 'text-danger' : 'text-success'
                    }`}
                  >
                    {demoNotice.message}
                  </p>
                )}
              </div>

              {/* iPhone & iPad Safari 7-Day Storage Footnote */}
              <p
                data-testid="settings-ios-storage-tip"
                className="px-4 py-3 text-xs leading-relaxed text-ink-secondary sm:px-5"
              >
                <strong className="font-medium text-ink-primary">
                  iPhone &amp; iPad Safari:
                </strong>{' '}
                Browser tabs left unopened for <strong className="text-ink-primary">7 days</strong>{' '}
                may clear local data. Tap{' '}
                <strong className="text-ink-primary">Share → Add to Home Screen</strong> for
                durable offline storage, and keep Cloud Sync or{' '}
                <code className="text-ink-primary">.zip</code> backups.
              </p>
            </div>
          </section>

          {/* 3. Local Backup & Restore (.zip) Rack */}
          <section
            aria-labelledby="settings-backup-heading"
            className="overflow-hidden rounded-xl border border-border-subtle bg-surface-1"
          >
            <input
              ref={restoreInputRef}
              type="file"
              accept=".zip,.whipleash,application/zip"
              onChange={handleRestoreFileChange}
              className="hidden"
              aria-hidden="true"
              tabIndex={-1}
            />
            <input
              ref={importShareInputRef}
              type="file"
              accept=".zip,.whipleash,application/zip"
              onChange={handleImportShareFileChange}
              className="hidden"
              aria-hidden="true"
              tabIndex={-1}
            />

            <div className="border-b border-border-subtle px-4 py-3.5 sm:px-5">
              <h2
                id="settings-backup-heading"
                className="text-balance text-sm font-semibold text-ink-primary"
              >
                Local Backup &amp; Restore
              </h2>
              <p className="mt-0.5 text-pretty text-xs text-ink-secondary">
                Export or restore your songbook and cached media as a portable{' '}
                <code className="text-ink-primary">.zip</code> archive.
              </p>
            </div>

            <div className="space-y-3 px-4 py-4 sm:px-5">
              {backupPreflight?.exceedsWarning && (
                <div
                  role="alert"
                  data-testid="backup-size-warning"
                  className="flex items-start gap-2 rounded-lg border border-border-strong bg-canvas p-3 text-xs leading-relaxed text-ink-primary"
                >
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-accent" />
                  <div>
                    <p className="font-semibold tabular-nums">
                      Large backup (~{formatFileSize(backupPreflight.totalBytes)})
                    </p>
                    <p className="mt-0.5 text-[11px] text-ink-secondary tabular-nums">
                      Exceeds the recommended {formatFileSize(backupPreflight.warnBytes)} browser ZIP
                      guideline. You can export the full archive or skip large audio files (~
                      {formatFileSize(backupPreflight.nonAudioBytes)} without audio).
                    </p>
                  </div>
                </div>
              )}

              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <button
                  type="button"
                  data-testid="export-full-backup-btn"
                  onClick={() => handleExportZip(false)}
                  disabled={exportingZip}
                  className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-md bg-surface-2 px-3.5 py-2 text-xs font-semibold text-ink-primary ring-1 ring-border-strong/70 transition-colors hover:bg-surface-hover disabled:opacity-50 fine-md:min-h-[36px]"
                >
                  {exportingZip ? (
                    <>
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      <span>Exporting ZIP…</span>
                    </>
                  ) : (
                    <span>Export Full Backup (.zip)</span>
                  )}
                </button>

                {backupPreflight && backupPreflight.audioMediaCount > 0 && (
                  <button
                    type="button"
                    data-testid="export-no-audio-backup-btn"
                    onClick={() => handleExportZip(true)}
                    disabled={exportingZip}
                    className="inline-flex min-h-[44px] items-center justify-center rounded-md bg-surface-2 px-3 py-2 text-xs font-medium text-ink-primary ring-1 ring-border-subtle transition-colors hover:bg-surface-hover disabled:opacity-50 fine-md:min-h-[36px]"
                  >
                    <span>Export Without Large Audio</span>
                  </button>
                )}

                <button
                  type="button"
                  data-testid="restore-backup-btn"
                  onClick={() => restoreInputRef.current?.click()}
                  className="inline-flex min-h-[44px] items-center justify-center rounded-md bg-surface-2 px-3.5 py-2 text-xs font-medium text-ink-primary ring-1 ring-border-subtle transition-colors hover:bg-surface-hover fine-md:min-h-[36px]"
                >
                  <span>Restore Backup (.zip)</span>
                </button>

                <button
                  type="button"
                  data-testid="settings-import-share-btn"
                  onClick={() => importShareInputRef.current?.click()}
                  className={`inline-flex min-h-[44px] items-center justify-center rounded-md bg-surface-2 px-3 py-2 text-xs font-medium text-ink-primary ring-1 ring-border-subtle transition-colors hover:bg-surface-hover fine-md:min-h-[36px] ${
                    !(backupPreflight && backupPreflight.audioMediaCount > 0) ? 'sm:col-span-2' : ''
                  }`}
                >
                  <span>Import Shared Bundle (.whipleash.zip)</span>
                </button>
              </div>

              <p className="text-[11px] text-ink-secondary">
                Includes all songs, folders, setlists, and cached media on this device.
                {canStreamToDisk && ' Streams straight to disk with no size limit.'}
              </p>

              {zipNotice && (
                <p
                  data-testid="zip-export-result"
                  role={zipNotice.kind === 'error' ? 'alert' : 'status'}
                  className={`text-xs ${
                    zipNotice.kind === 'error' ? 'text-danger' : 'text-success'
                  }`}
                >
                  {zipNotice.message}
                </p>
              )}
            </div>
          </section>

          {/* 3b. Desktop Quick Capture Rack (>= 768px only: Browser Clipper + Chromium Local Folder Scan) */}
          {isDesktop && (
            <section
              aria-labelledby="settings-capture-heading"
              data-testid="settings-desktop-capture-rack"
              className="overflow-hidden rounded-xl border border-border-subtle bg-surface-1"
            >
              <div className="border-b border-border-subtle px-4 py-3.5 sm:px-5">
                <h2
                  id="settings-capture-heading"
                  className="text-balance text-sm font-semibold text-ink-primary"
                >
                  Quick Capture
                </h2>
                <p className="mt-0.5 text-pretty text-xs text-ink-secondary">
                  Save charts from web pages or pull new files from a folder on this computer.
                </p>
              </div>

              <div className="divide-y divide-border-subtle">
                <BrowserClipperCard />

                {localFolderSupported && (
                  <div
                    data-testid="settings-local-folder-row"
                    className="px-4 py-3 sm:px-5"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div className="min-w-0 flex-1">
                        <p className="text-xs font-medium text-ink-primary">
                          Linked local folder
                        </p>
                        <p className="mt-0.5 text-[11px] text-ink-secondary">
                          {linkedLocalFolder
                            ? `${linkedLocalFolder.folderName} · stays on this device only`
                            : 'Link a folder once to scan for new charts, scores, and audio.'}
                        </p>
                      </div>

                      <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                        {linkedLocalFolder ? (
                          <>
                            <button
                              type="button"
                              data-testid="settings-rescan-folder-btn"
                              disabled={localFolderBusy}
                              onClick={() => void handleSettingsRescanLocalFolder()}
                              className="inline-flex min-h-[44px] items-center gap-1.5 rounded-md bg-surface-2 px-3 text-xs font-medium text-ink-primary ring-1 ring-border-subtle transition-colors hover:bg-surface-hover disabled:opacity-50 fine-md:min-h-[32px]"
                            >
                              {localFolderBusy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                              <span>Scan for new files</span>
                            </button>
                            <button
                              type="button"
                              disabled={localFolderBusy}
                              onClick={() => void handleSettingsPickLocalFolder()}
                              className="inline-flex min-h-[44px] items-center rounded-md bg-surface-2 px-2.5 text-xs font-medium text-ink-secondary ring-1 ring-border-subtle hover:bg-surface-hover hover:text-ink-primary fine-md:min-h-[32px]"
                            >
                              Change
                            </button>
                            <button
                              type="button"
                              disabled={localFolderBusy}
                              onClick={() => void handleSettingsUnlinkLocalFolder()}
                              className="inline-flex min-h-[44px] items-center rounded-md bg-surface-2 px-2.5 text-xs font-medium text-ink-secondary ring-1 ring-border-subtle hover:bg-surface-hover hover:text-danger fine-md:min-h-[32px]"
                            >
                              Unlink
                            </button>
                          </>
                        ) : (
                          <button
                            type="button"
                            data-testid="settings-link-folder-btn"
                            disabled={localFolderBusy}
                            onClick={() => void handleSettingsPickLocalFolder()}
                            className="inline-flex min-h-[44px] items-center gap-1.5 rounded-md bg-surface-2 px-3 text-xs font-medium text-ink-primary ring-1 ring-border-subtle transition-colors hover:bg-surface-hover disabled:opacity-50 fine-md:min-h-[32px]"
                          >
                            {localFolderBusy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                            <span>Scan a local folder</span>
                          </button>
                        )}
                      </div>
                    </div>

                    {localFolderNotice && (
                      <p
                        role={localFolderNotice.kind === 'error' ? 'alert' : 'status'}
                        className={`mt-2 text-xs ${
                          localFolderNotice.kind === 'error' ? 'text-danger' : 'text-success'
                        }`}
                      >
                        {localFolderNotice.message}
                      </p>
                    )}
                  </div>
                )}
              </div>
            </section>
          )}

          {/* 4. Quiet Left-Aligned 1-Line Legal Footer */}
          <footer
            aria-label="About and legal"
            data-testid="settings-legal-footer"
            className="flex flex-wrap items-center justify-start gap-x-2 gap-y-1.5 border-t border-border-subtle pt-4 text-left text-xs text-ink-secondary"
          >
            <span className="font-medium text-ink-primary">Whipleash v{APP_VERSION}</span>
            <span aria-hidden="true">·</span>
            <a
              href={`${REPO_URL}/blob/main/LICENSE`}
              target="_blank"
              rel="noopener noreferrer"
              className="transition-colors hover:text-accent"
            >
              AGPL-3.0
            </a>
            <span aria-hidden="true">·</span>
            <a
              href={REPO_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="transition-colors hover:text-accent"
            >
              Source
            </a>
            <span aria-hidden="true">·</span>
            <a
              href={`${REPO_URL}/blob/main/THIRD_PARTY_NOTICES.md`}
              target="_blank"
              rel="noopener noreferrer"
              className="transition-colors hover:text-accent"
            >
              Third-Party Notices
            </a>
            <span aria-hidden="true">·</span>
            <Link to="/privacy" className="transition-colors hover:text-accent">
              Privacy
            </Link>
            <span aria-hidden="true">·</span>
            <Link to="/terms" className="transition-colors hover:text-accent">
              Terms
            </Link>
          </footer>
        </div>
      </div>

      {/* 2-Option Account / Provider Switcher Dialog */}
      {switchModalOpen && (
        <Modal
          open
          onClose={closeSwitchModal}
          title="Disconnect or Switch Cloud Account"
          description={`Currently connected to ${activeProviderLabel ?? 'Cloud Sync'}${
            activeConnection?.accountEmail ? ` (${activeConnection.accountEmail})` : ''
          }. Choose how to handle your local songbook on this device:`}
          size="md"
          mobileSheet
          closeOnBackdrop={switchingAccount === null}
          modalId="account-switcher-modal"
          testId="account-switcher-dialog"
          footer={
            <div className="flex justify-end">
              <button
                type="button"
                onClick={closeSwitchModal}
                disabled={switchingAccount !== null}
                className="min-h-[44px] rounded-md px-3 py-1.5 text-xs font-medium text-ink-secondary transition-colors hover:bg-surface-2 hover:text-ink-primary disabled:opacity-40 fine-md:min-h-[32px]"
              >
                Cancel
              </button>
            </div>
          }
        >
          <div className="space-y-3">
            <div className="rounded-lg border border-border-subtle bg-canvas p-3.5">
              <h3 className="text-xs font-semibold text-ink-primary">
                Option 1: Keep local library &amp; sync to new account
              </h3>
              <p className="mt-1 text-xs leading-relaxed text-ink-secondary">
                Disconnects {activeProviderLabel} and clears cloud sync mappings while keeping all
                local songs, folders, setlists, and cached media on this device so they can upload
                to the next account you connect.
              </p>
              <button
                type="button"
                data-testid="switch-option-keep-btn"
                onClick={() => void handleSwitchKeepLocal()}
                disabled={switchingAccount !== null}
                className="mt-3 inline-flex min-h-[44px] w-full items-center justify-center gap-1.5 rounded-md bg-accent-bg px-3 py-1.5 text-xs font-semibold text-accent-fg transition-colors hover:bg-accent-bg-hover disabled:opacity-50 fine-md:min-h-[36px]"
              >
                {switchingAccount === 'keep' ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    <span>Disconnecting…</span>
                  </>
                ) : (
                  <span>Keep Local Library &amp; Disconnect</span>
                )}
              </button>
            </div>

            <div className="rounded-lg border border-danger-border bg-danger-soft p-3.5">
              <h3 className="text-xs font-semibold text-danger">
                Option 2: Clear local data &amp; start fresh on new account
              </h3>
              <p className="mt-1 text-xs leading-relaxed text-ink-secondary">
                Disconnects {activeProviderLabel} and permanently wipes all local songs, folders,
                setlists, and cached media from this browser across all open tabs.
              </p>

              <div className="mt-2.5 flex items-center justify-between gap-2 rounded-md border border-border-subtle bg-canvas px-2.5 py-2 text-[11px] text-ink-secondary">
                <span>Want a safety copy first?</span>
                <button
                  type="button"
                  onClick={() => handleExportZip(false)}
                  disabled={exportingZip || switchingAccount !== null}
                  className="inline-flex shrink-0 items-center font-semibold text-accent hover:opacity-85 disabled:opacity-50"
                >
                  <span>{exportingZip ? 'Exporting…' : 'Export .zip Backup'}</span>
                </button>
              </div>

              <button
                type="button"
                data-testid="switch-option-clear-btn"
                onClick={() => void handleSwitchClearLocal()}
                disabled={switchingAccount !== null}
                className="mt-3 inline-flex min-h-[44px] w-full items-center justify-center gap-1.5 rounded-md bg-danger-bg px-3 py-1.5 text-xs font-semibold text-danger-fg transition-colors hover:bg-danger-bg-hover disabled:opacity-50 fine-md:min-h-[36px]"
              >
                {switchingAccount === 'clear' ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    <span>Clearing Local Data…</span>
                  </>
                ) : (
                  <span>Clear Local Data &amp; Disconnect</span>
                )}
              </button>
            </div>

            {switchError && (
              <p role="alert" className="text-xs text-danger">
                {switchError}
              </p>
            )}
          </div>
        </Modal>
      )}
    </div>
  );
}

export default SettingsPage;
