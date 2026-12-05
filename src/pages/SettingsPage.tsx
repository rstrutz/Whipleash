import { useCallback, useEffect, useRef, useState, type ChangeEvent } from 'react';
import { Link } from 'react-router-dom';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  AlertTriangle,
  Archive,
  Check,
  ChevronDown,
  ChevronRight,
  Cloud,
  CloudDownload,
  CloudOff,
  Download,
  FolderSync,
  HardDrive,
  Home,
  Info,
  Library,
  Loader2,
  LogOut,
  Moon,
  Music,
  Palette,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Smartphone,
  Sparkles,
  Sun,
  Trash2,
  Upload,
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
import { useOverlay } from '../context/OverlayContext';
import { useSync } from '../context/SyncContext';
import { useTheme } from '../context/ThemeContext';
import { useIsDesktop } from '../hooks/useMediaQuery';
import {
  clearOAuthOverrides,
  getEnvOAuthDefaults,
  getProviderLabel,
  getProviderRootPath,
  loadOAuthOverrides,
  preloadGoogleGsiIfOnline,
  saveOAuthOverrides,
  type SyncProviderId,
} from '../sync/providers';
import {
  exportLocalBackupZip,
  preflightBackupZip,
  type BackupPreflightResult,
} from '../sync/backupZip';
import { formatUserError } from '../utils/errors';
import { usePwaInstallPrompt } from '../utils/pwaInstall';
import {
  checkSoundfontCached,
  clearSoundfontCache,
  downloadSoundfontToCache,
  type SoundfontCacheStatus,
} from '../utils/soundfontCache';
import { Modal } from '../components/ui/Modal';

const APP_VERSION = typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : '2.0.0';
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
  const { chordNotation, setChordNotation } = useMusicPrefs();
  const { defaultRoute, setDefaultRoute } = useLibraryFilter();
  const { openBin, openRestoreFile, openImportFile } = useOverlay();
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
    persistentStorage,
    requestPersistentStorage,
    connectProvider,
    reconnectActiveProvider,
    disconnectAndKeepLocal,
    disconnectAndClearLocal,
    syncNow,
  } = useSync();

  const envDefaults = getEnvOAuthDefaults();
  const isDesktop = useIsDesktop();
  const binCount = useBinCount();
  const demoSummary = useDemoContentSummary();
  const { canInstall, isStandalone, promptInstall } = usePwaInstallPrompt();

  const restoreInputRef = useRef<HTMLInputElement>(null);
  const importShareInputRef = useRef<HTMLInputElement>(null);

  // Collapsed by default — explicit Save Override / Clear Override ONLY (ZERO onBlur writes)
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [dropboxAppKeyInput, setDropboxAppKeyInput] = useState('');
  const [googleClientIdInput, setGoogleClientIdInput] = useState('');
  const [overrideNotice, setOverrideNotice] = useState<ActionNotice | null>(null);
  const [savingOverrides, setSavingOverrides] = useState(false);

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

  const [demoBusy, setDemoBusy] = useState<'clear' | 'restore' | null>(null);
  const [confirmSyncedDemoClear, setConfirmSyncedDemoClear] = useState(false);
  const [demoNotice, setDemoNotice] = useState<ActionNotice | null>(null);

  const [installingPwa, setInstallingPwa] = useState(false);
  const [installNotice, setInstallNotice] = useState<string | null>(null);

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
      setDropboxAppKeyInput(overrides.dropboxAppKey ?? '');
      setGoogleClientIdInput(overrides.googleClientId ?? '');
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
    void checkSoundfontCached().then(setSoundfontStatus);
  }, [refreshQuota]);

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
        message: `MIDI Soundbank cached offline (${formatFileSize(sizeBytes)}).`,
      });
    } catch (err) {
      setSoundfontNotice({
        kind: 'error',
        message: formatUserError(err, 'Failed to download MIDI Soundbank.'),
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
        message: 'MIDI Soundbank cleared from local cache.',
      });
    } catch (err) {
      setSoundfontNotice({
        kind: 'error',
        message: formatUserError(err, 'Failed to clear MIDI Soundbank.'),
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
        setDemoNotice({ kind: 'success', message: 'No demo items left to clear.' });
      } else if (res.hadSyncedItems) {
        setDemoNotice({
          kind: 'success',
          message:
            'Cleared demo content and queued cloud-sync removal tombstones (Songs/Folders purged, Setlist tombstoned).',
        });
      } else {
        setDemoNotice({
          kind: 'success',
          message:
            'Cleared demo songs, folder, setlist, and demo media straight from local storage (Bin untouched).',
        });
      }
    } catch (err) {
      setDemoNotice({
        kind: 'error',
        message: formatUserError(err, 'Failed to clear demo content.'),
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
            ? 'Restored Demo Repertoire. Demo media will download automatically on your next online visit.'
            : 'Restored Demo Repertoire (2 demo songs, folder, setlist, and media).',
      });
    } catch (err) {
      setDemoNotice({
        kind: 'error',
        message: formatUserError(err, 'Failed to restore demo songs.'),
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
    void preflightBackupZip(!isDesktop, db)
      .then(setBackupPreflight)
      .catch(() => setBackupPreflight(null));
  }, [mediaStats?.cachedCount, mediaStats?.activeSongCount, isDesktop, refreshQuota]);

  const handleSaveOverrides = async () => {
    if (savingOverrides) return;
    setSavingOverrides(true);
    setOverrideNotice(null);
    try {
      const saved = await saveOAuthOverrides(
        {
          dropboxAppKey: dropboxAppKeyInput,
          googleClientId: googleClientIdInput,
        },
        db,
      );
      setDropboxAppKeyInput(saved.dropboxAppKey ?? '');
      setGoogleClientIdInput(saved.googleClientId ?? '');
      setConnectMessage(null);
      setOverrideNotice({
        kind: 'success',
        message: 'Custom OAuth overrides saved.',
      });
    } catch (err) {
      setOverrideNotice({
        kind: 'error',
        message: formatUserError(err, 'Failed to save OAuth overrides.'),
      });
    } finally {
      setSavingOverrides(false);
    }
  };

  const handleClearOverrides = async () => {
    if (savingOverrides) return;
    setSavingOverrides(true);
    setOverrideNotice(null);
    try {
      await clearOAuthOverrides(db);
      setDropboxAppKeyInput('');
      setGoogleClientIdInput('');
      setConnectMessage(null);
      setOverrideNotice({
        kind: 'success',
        message: 'Custom OAuth overrides cleared — using app defaults.',
      });
    } catch (err) {
      setOverrideNotice({
        kind: 'error',
        message: formatUserError(err, 'Failed to clear OAuth overrides.'),
      });
    } finally {
      setSavingOverrides(false);
    }
  };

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
          setAdvancedOpen(true);
        }
      }
    } finally {
      setConnectingProvider(null);
    }
  };

  const handleReconnectActive = async () => {
    if (!activeConnection || connectingProvider) return;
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

  const handleExportZip = async (skipLargeAudio = false) => {
    if (exportingZip) return;
    setExportingZip(true);
    setZipNotice(null);
    try {
      const res = await exportLocalBackupZip({ database: db, skipLargeAudio });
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

  const quotaPct =
    quota.supported && quota.quotaBytes > 0
      ? Math.min(100, Math.max(0.5, (quota.usageBytes / quota.quotaBytes) * 100))
      : 0;

  const showDriveFileCallout =
    !activeConnection || activeConnection.provider === 'google-drive';

  const activeProviderLabel = activeConnection
    ? getProviderLabel(activeConnection.provider)
    : null;
  const activeRootPath = activeConnection
    ? getProviderRootPath(activeConnection.provider)
    : null;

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
          <h1 className="text-sm font-semibold text-ink-primary sm:text-base">
            Settings &amp; Sync
          </h1>
          <p className="text-xs text-ink-secondary">
            Theme, start page, bring-your-own-cloud sync, offline media caching, and local backups.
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
          {/* 0. Appearance & Start Page Card */}
          <section
            aria-labelledby="settings-appearance-heading"
            className="rounded-xl border border-border-subtle bg-surface-1 p-4 sm:p-5"
          >
            <div className="flex items-center gap-2.5">
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-border-subtle bg-surface-2 text-accent">
                <Palette className="h-4.5 w-4.5" />
              </span>
              <div>
                <h2
                  id="settings-appearance-heading"
                  className="text-sm font-semibold text-ink-primary"
                >
                  Appearance &amp; Navigation
                </h2>
                <p className="text-xs text-ink-secondary">
                  Dark Studio for stages &amp; practice rooms, Outdoor High-Contrast Light for direct
                  sunlight.
                </p>
              </div>
            </div>

            <div className="mt-4 space-y-2.5">
              {/* Theme Palette Picker */}
              <div className="flex flex-col gap-2.5 rounded-lg border border-border-subtle bg-canvas p-3 sm:flex-row sm:items-center sm:justify-between">
                <div>
                  <p className="text-xs font-medium text-ink-primary">Color Theme</p>
                  <p className="mt-0.5 text-[11px] text-ink-secondary">
                    1-tap switch also available in the top bar (Desktop) or Tools sheet (Mobile).
                  </p>
                </div>
                <div
                  role="radiogroup"
                  aria-label="Color theme"
                  data-testid="settings-theme-group"
                  className="inline-flex shrink-0 rounded-md border border-border-subtle bg-surface-1 p-0.5"
                >
                  <button
                    type="button"
                    role="radio"
                    aria-checked={theme === 'dark'}
                    data-testid="settings-theme-dark"
                    onClick={() => setTheme('dark')}
                    className={`inline-flex min-h-[44px] items-center gap-1.5 rounded px-3 py-1.5 text-xs font-medium transition-colors md:min-h-[32px] md:px-2.5 ${
                      theme === 'dark'
                        ? 'bg-accent-bg text-accent-fg'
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
                    className={`inline-flex min-h-[44px] items-center gap-1.5 rounded px-3 py-1.5 text-xs font-medium transition-colors md:min-h-[32px] md:px-2.5 ${
                      theme === 'light'
                        ? 'bg-accent-bg text-accent-fg'
                        : 'text-ink-secondary hover:text-ink-primary'
                    }`}
                  >
                    <Sun className="h-3.5 w-3.5" />
                    <span>Outdoor Light</span>
                  </button>
                </div>
              </div>

              {/* Quiet "Follow OS Theme" Toggle */}
              <label className="flex min-h-[44px] cursor-pointer items-center justify-between gap-3 rounded-lg border border-border-subtle bg-canvas px-3 py-2.5">
                <span className="min-w-0">
                  <span className="block text-xs font-medium text-ink-primary">
                    Follow OS Theme
                  </span>
                  <span className="block text-[11px] text-ink-secondary">
                    Automatically match your device light or dark setting.
                  </span>
                </span>
                <input
                  type="checkbox"
                  data-testid="settings-follow-os-theme"
                  checked={followSystem}
                  onChange={(e) => setFollowSystem(e.target.checked)}
                  className="h-4 w-4 shrink-0 accent-amber-600"
                />
              </label>

              {/* 1-Line Default Start Page Toggle */}
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border-subtle bg-canvas px-3 py-2.5">
                <span className="text-xs font-medium text-ink-primary">Default Start Page</span>
                <div
                  role="radiogroup"
                  aria-label="Default Start Page"
                  data-testid="settings-default-route-toggle"
                  className="inline-flex shrink-0 rounded-md border border-border-subtle bg-surface-1 p-0.5"
                >
                  <button
                    type="button"
                    role="radio"
                    aria-checked={defaultRoute === 'home'}
                    data-testid="settings-default-route-home"
                    onClick={() => setDefaultRoute('home')}
                    className={`inline-flex min-h-[44px] items-center gap-1 rounded px-3 py-1 text-xs font-medium transition-colors md:min-h-[32px] md:px-2.5 ${
                      defaultRoute === 'home'
                        ? 'bg-accent-bg text-accent-fg'
                        : 'text-ink-secondary hover:text-ink-primary'
                    }`}
                  >
                    <Home className="h-3.5 w-3.5" />
                    <span>Home</span>
                  </button>
                  <button
                    type="button"
                    role="radio"
                    aria-checked={defaultRoute === 'library'}
                    data-testid="settings-default-route-library"
                    onClick={() => setDefaultRoute('library')}
                    className={`inline-flex min-h-[44px] items-center gap-1 rounded px-3 py-1 text-xs font-medium transition-colors md:min-h-[32px] md:px-2.5 ${
                      defaultRoute === 'library'
                        ? 'bg-accent-bg text-accent-fg'
                        : 'text-ink-secondary hover:text-ink-primary'
                    }`}
                  >
                    <Library className="h-3.5 w-3.5" />
                    <span>Library</span>
                  </button>
                </div>
              </div>

              {/* Chord Notation Toggle (International B/Bb vs European H/B) */}
              <div className="flex flex-col gap-2 rounded-lg border border-border-subtle bg-canvas p-3 sm:flex-row sm:items-center sm:justify-between">
                <div>
                  <p className="text-xs font-medium text-ink-primary">Chord Notation</p>
                  <p className="mt-0.5 text-[11px] text-ink-secondary">
                    Display &amp; export spelling only. Songs always sync canonically (B / Bb).
                  </p>
                </div>
                <div
                  role="radiogroup"
                  aria-label="Chord notation"
                  data-testid="settings-chord-notation-toggle"
                  className="inline-flex shrink-0 rounded-md border border-border-subtle bg-surface-1 p-0.5"
                >
                  <button
                    type="button"
                    role="radio"
                    aria-checked={chordNotation === 'intl'}
                    data-testid="settings-notation-intl"
                    onClick={() => setChordNotation('intl')}
                    className={`inline-flex min-h-[44px] items-center gap-1 rounded px-3 py-1 text-xs font-medium transition-colors md:min-h-[32px] md:px-2.5 ${
                      chordNotation === 'intl'
                        ? 'bg-accent-bg text-accent-fg'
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
                    className={`inline-flex min-h-[44px] items-center gap-1 rounded px-3 py-1 text-xs font-medium transition-colors md:min-h-[32px] md:px-2.5 ${
                      chordNotation === 'euro'
                        ? 'bg-accent-bg text-accent-fg'
                        : 'text-ink-secondary hover:text-ink-primary'
                    }`}
                  >
                    <span>European (H / B)</span>
                  </button>
                </div>
              </div>
            </div>
          </section>

          {/* 1. Cloud Sync Card (BYOC: Dropbox PKCE Recommended + Google Drive Hardened) */}
          <section
            aria-labelledby="settings-cloud-sync-heading"
            className="rounded-xl border border-border-subtle bg-surface-1 p-4 sm:p-5"
          >
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-border-subtle bg-surface-2 text-accent">
                  {isOnline ? (
                    <Cloud className="h-4.5 w-4.5" />
                  ) : (
                    <CloudOff className="h-4.5 w-4.5 text-ink-secondary" />
                  )}
                </span>
                <div>
                  <h2
                    id="settings-cloud-sync-heading"
                    className="text-sm font-semibold text-ink-primary"
                  >
                    Cloud Sync (Zero-Server BYOC)
                  </h2>
                  <p className="text-xs text-ink-secondary">
                    Sync directly from your browser to your own Dropbox or Google Drive.
                  </p>
                </div>
              </div>

              <span
                data-testid="settings-sync-badge"
                className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11px] font-medium ring-1 ${
                  !isOnline
                    ? 'bg-surface-2 text-ink-secondary ring-border-subtle'
                    : isSyncing
                      ? 'bg-accent-soft text-accent ring-accent-border'
                      : reconnectNeeded
                        ? 'bg-accent-soft text-accent ring-accent-border'
                        : isConnected
                          ? 'bg-success-soft text-success ring-success-border'
                          : 'bg-surface-2 text-ink-secondary ring-border-subtle'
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

            {switchSuccessNotice && (
              <div
                role="status"
                className="mt-3.5 rounded-lg border border-success-border bg-success-soft px-3 py-2 text-xs text-success"
              >
                {switchSuccessNotice}
              </div>
            )}

            {(connectMessage || oauthError) && (
              <div
                role="alert"
                data-testid="settings-connect-error"
                className="mt-3.5 flex items-start gap-2 rounded-lg border border-accent-border bg-accent-soft px-3 py-2 text-xs text-ink-primary"
              >
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-accent" />
                <span className="break-words">{connectMessage || oauthError}</span>
              </div>
            )}

            {!activeConnection ? (
              <div className="mt-4 grid grid-cols-1 gap-3 md:grid-cols-2">
                {/* Dropbox PKCE — Default Recommended */}
                <div
                  data-testid="provider-card-dropbox"
                  className="flex flex-col justify-between rounded-lg border border-accent-border bg-canvas p-4"
                >
                  <div>
                    <div className="flex items-center justify-between gap-2">
                      <h3 className="text-sm font-semibold text-ink-primary">Dropbox</h3>
                      <span className="inline-flex items-center gap-1 rounded-full bg-accent-soft px-2 py-0.5 text-[10.5px] font-semibold text-accent ring-1 ring-accent-border">
                        <Sparkles className="h-3 w-3" />
                        Recommended
                      </span>
                    </div>
                    <p className="mt-1.5 text-xs leading-relaxed text-ink-secondary">
                      Stays signed in · Manual folder files supported
                    </p>
                    <p className="mt-2 text-[11px] text-ink-secondary">
                      Folder: <code className="text-ink-primary">/Apps/Whipleash/</code>
                    </p>
                  </div>

                  <button
                    type="button"
                    onClick={() => void handleConnectProvider('dropbox', false)}
                    disabled={!isOnline || connectingProvider !== null}
                    className="mt-4 inline-flex min-h-[44px] w-full items-center justify-center gap-1.5 rounded-md bg-accent-bg px-3.5 py-2 text-xs font-semibold text-accent-fg transition-colors hover:bg-accent-bg-hover disabled:cursor-not-allowed disabled:opacity-45 md:min-h-[36px]"
                  >
                    {connectingProvider === 'dropbox' ? (
                      <>
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        <span>Connecting Dropbox…</span>
                      </>
                    ) : (
                      <>
                        <Cloud className="h-3.5 w-3.5" />
                        <span>Connect Dropbox</span>
                      </>
                    )}
                  </button>
                </div>

                {/* Google Drive — Secondary Hardened */}
                <div
                  data-testid="provider-card-google-drive"
                  className="flex flex-col justify-between rounded-lg border border-border-subtle bg-canvas p-4"
                >
                  <div>
                    <div className="flex items-center justify-between gap-2">
                      <h3 className="text-sm font-semibold text-ink-primary">Google Drive</h3>
                      <span className="rounded-full bg-surface-2 px-2 py-0.5 text-[10.5px] font-medium text-ink-secondary ring-1 ring-border-subtle">
                        Secondary
                      </span>
                    </div>
                    <p className="mt-1.5 text-xs leading-relaxed text-ink-secondary">
                      Uses Google account · Periodic reconnect required
                    </p>
                    <p className="mt-2 text-[11px] text-ink-secondary">
                      Folder: <code className="text-ink-primary">/Whipleash/</code>
                    </p>
                  </div>

                  <button
                    type="button"
                    onClick={() => void handleConnectProvider('google-drive', true)}
                    disabled={!isOnline || connectingProvider !== null}
                    className="mt-4 inline-flex min-h-[44px] w-full items-center justify-center gap-1.5 rounded-md bg-surface-2 px-3.5 py-2 text-xs font-semibold text-ink-primary ring-1 ring-border-strong/70 transition-colors hover:bg-surface-hover disabled:cursor-not-allowed disabled:opacity-45 md:min-h-[36px]"
                  >
                    {connectingProvider === 'google-drive' ? (
                      <>
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        <span>Connecting Google Drive…</span>
                      </>
                    ) : (
                      <>
                        <Cloud className="h-3.5 w-3.5 text-ink-secondary" />
                        <span>Connect Google Drive</span>
                      </>
                    )}
                  </button>
                </div>
              </div>
            ) : (
              <div
                data-testid="connected-provider-card"
                className="mt-4 rounded-lg border border-border-subtle bg-canvas p-4"
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="inline-flex items-center gap-1.5 rounded-md bg-accent-soft px-2 py-0.5 text-xs font-semibold text-accent ring-1 ring-accent-border">
                        <FolderSync className="h-3.5 w-3.5" />
                        {activeProviderLabel}
                      </span>
                      <span className="text-[11px] text-ink-secondary">
                        Root: <code className="text-ink-primary">{activeRootPath}</code>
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
                      className="inline-flex min-h-[44px] items-center gap-1.5 rounded-md bg-accent-bg px-3.5 py-1.5 text-xs font-semibold text-accent-fg transition-colors hover:bg-accent-bg-hover disabled:cursor-not-allowed disabled:opacity-45 md:min-h-[34px]"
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
                      className="inline-flex min-h-[44px] items-center gap-1.5 rounded-md bg-accent-bg px-3.5 py-1.5 text-xs font-semibold text-accent-fg transition-colors hover:bg-accent-bg-hover disabled:cursor-not-allowed disabled:opacity-50 md:min-h-[34px]"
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
                      className="inline-flex min-h-[44px] items-center gap-1.5 rounded-md bg-surface-2 px-3 py-1.5 text-xs font-medium text-ink-primary ring-1 ring-border-subtle transition-colors hover:bg-surface-hover disabled:opacity-45 md:min-h-[34px]"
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
                    className="inline-flex min-h-[44px] items-center gap-1.5 rounded-md bg-surface-2 px-3 py-1.5 text-xs font-medium text-ink-primary ring-1 ring-border-subtle transition-colors hover:bg-surface-hover hover:text-danger md:min-h-[34px]"
                  >
                    <LogOut className="h-3.5 w-3.5" />
                    <span>Disconnect / Switch Account</span>
                  </button>
                </div>

                <div className="mt-4 flex flex-wrap items-center justify-between gap-2 rounded-md border border-border-subtle bg-surface-1 px-3 py-2 text-xs text-ink-secondary">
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

            {showDriveFileCallout && (
              <div
                data-testid="gdrive-scope-callout"
                className="mt-4 flex items-start gap-2.5 rounded-lg border border-accent-border bg-accent-soft p-3 text-xs leading-relaxed text-ink-secondary"
              >
                <Info className="mt-0.5 h-4 w-4 shrink-0 text-accent" />
                <p>
                  <strong className="font-semibold text-ink-primary">Google Drive note:</strong>{' '}
                  Whipleash requests only Google&apos;s privacy-restricted{' '}
                  <code className="font-medium text-accent">drive.file</code> scope (it can never
                  read unrelated Drive files). Because of this restriction, files manually dropped
                  into <code className="text-ink-primary">/Whipleash/</code> via Google Drive&apos;s
                  web UI are invisible to Whipleash — always add PDFs, audio, and attachments inside
                  the app, or choose <strong className="text-ink-primary">Dropbox</strong> if you
                  want to drop files directly into your cloud folder.
                </p>
              </div>
            )}

            {/* Collapsed Advanced / Self-Hosting Accordion */}
            <div className="mt-4 rounded-lg border border-border-subtle bg-canvas">
              <button
                type="button"
                data-testid="advanced-oauth-toggle"
                aria-expanded={advancedOpen}
                onClick={() => setAdvancedOpen((prev) => !prev)}
                className="flex min-h-[44px] w-full items-center justify-between gap-2 px-3.5 py-2.5 text-left text-xs font-medium text-ink-secondary transition-colors hover:text-ink-primary md:min-h-[38px]"
              >
                <span>Advanced / Self-Hosting (Custom OAuth Keys)</span>
                {advancedOpen ? (
                  <ChevronDown className="h-4 w-4 shrink-0 text-ink-muted" />
                ) : (
                  <ChevronRight className="h-4 w-4 shrink-0 text-ink-muted" />
                )}
              </button>

              {advancedOpen && (
                <div className="space-y-3 border-t border-border-subtle px-3.5 py-3.5">
                  <p className="text-[11.5px] leading-relaxed text-ink-secondary">
                    Optional overrides for self-hosted builds. Keys are saved locally only when you
                    click <strong className="text-ink-primary">Save Override</strong>.
                  </p>

                  <div className="space-y-1">
                    <label
                      htmlFor="override-dropbox-app-key"
                      className="block text-xs font-medium text-ink-primary"
                    >
                      Dropbox App Key
                      {envDefaults.dropboxAppKey && (
                        <span className="ml-1.5 text-[11px] font-normal text-ink-secondary">
                          (env default pre-configured)
                        </span>
                      )}
                    </label>
                    <input
                      id="override-dropbox-app-key"
                      type="text"
                      value={dropboxAppKeyInput}
                      onChange={(e) => setDropboxAppKeyInput(e.target.value)}
                      placeholder="e.g. a1b2c3d4e5f6g7h"
                      autoComplete="off"
                      spellCheck={false}
                      className="w-full rounded-md border border-border-subtle bg-surface-1 px-3 py-1.5 font-mono text-xs text-ink-primary placeholder:text-ink-muted focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent/30 max-md:text-base"
                    />
                  </div>

                  <div className="space-y-1">
                    <label
                      htmlFor="override-google-client-id"
                      className="block text-xs font-medium text-ink-primary"
                    >
                      Google OAuth Web Client ID
                      {envDefaults.googleClientId && (
                        <span className="ml-1.5 text-[11px] font-normal text-ink-secondary">
                          (env default pre-configured)
                        </span>
                      )}
                    </label>
                    <input
                      id="override-google-client-id"
                      type="text"
                      value={googleClientIdInput}
                      onChange={(e) => setGoogleClientIdInput(e.target.value)}
                      placeholder="1234567890-xxxx.apps.googleusercontent.com"
                      autoComplete="off"
                      spellCheck={false}
                      className="w-full rounded-md border border-border-subtle bg-surface-1 px-3 py-1.5 font-mono text-xs text-ink-primary placeholder:text-ink-muted focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent/30 max-md:text-base"
                    />
                  </div>

                  <div className="flex flex-wrap items-center gap-2 pt-1">
                    <button
                      type="button"
                      data-testid="save-oauth-override-btn"
                      onClick={() => void handleSaveOverrides()}
                      disabled={savingOverrides}
                      className="inline-flex min-h-[44px] items-center gap-1.5 rounded-md bg-accent-bg px-3 py-1.5 text-xs font-semibold text-accent-fg transition-colors hover:bg-accent-bg-hover disabled:opacity-50 md:min-h-[34px]"
                    >
                      <Check className="h-3.5 w-3.5" />
                      <span>Save Override</span>
                    </button>

                    <button
                      type="button"
                      data-testid="clear-oauth-override-btn"
                      onClick={() => void handleClearOverrides()}
                      disabled={savingOverrides}
                      className="inline-flex min-h-[44px] items-center gap-1.5 rounded-md bg-surface-2 px-3 py-1.5 text-xs font-medium text-ink-primary ring-1 ring-border-subtle transition-colors hover:bg-surface-hover disabled:opacity-50 md:min-h-[34px]"
                    >
                      <span>Clear Override</span>
                    </button>
                  </div>

                  {overrideNotice && (
                    <p
                      role={overrideNotice.kind === 'error' ? 'alert' : 'status'}
                      className={`text-xs ${
                        overrideNotice.kind === 'error' ? 'text-danger' : 'text-success'
                      }`}
                    >
                      {overrideNotice.message}
                    </p>
                  )}
                </div>
              )}
            </div>
          </section>

          {/* 2. Storage & Offline Health Card */}
          <section
            aria-labelledby="settings-storage-heading"
            className="rounded-xl border border-border-subtle bg-surface-1 p-4 sm:p-5"
          >
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-border-subtle bg-surface-2 text-success">
                  <HardDrive className="h-4.5 w-4.5" />
                </span>
                <div>
                  <h2
                    id="settings-storage-heading"
                    className="text-sm font-semibold text-ink-primary"
                  >
                    Storage &amp; Offline Health
                  </h2>
                  <p className="text-xs text-ink-secondary">
                    Local offline storage on this device and cached sheet music &amp; audio
                  </p>
                </div>
              </div>

              <span
                className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-medium ring-1 ${
                  persistentStorage === 'granted'
                    ? 'bg-success-soft text-success ring-success-border'
                    : 'bg-surface-2 text-ink-secondary ring-border-subtle'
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

            <div className="mt-4 flex flex-col gap-2.5 rounded-lg border border-border-subtle bg-canvas p-3 sm:flex-row sm:items-center sm:justify-between">
              <div className="min-w-0">
                <p className="text-xs font-medium text-ink-primary">Offline Media Cache</p>
                <p className="mt-0.5 text-[11px] text-ink-secondary">
                  Cover thumbnails (≤ 30 KB) always auto-cache in both modes.
                </p>
              </div>
              <div
                role="radiogroup"
                aria-label="Offline Media Cache mode"
                data-testid="media-cache-mode-toggle"
                className="inline-flex shrink-0 rounded-md border border-border-subtle bg-surface-1 p-0.5"
              >
                <button
                  type="button"
                  role="radio"
                  aria-checked={mediaCacheMode === 'auto'}
                  onClick={() => void handleMediaCacheModeChange('auto')}
                  className={`min-h-[44px] rounded px-3 py-1 text-xs font-medium transition-colors md:min-h-[32px] md:px-2.5 ${
                    mediaCacheMode === 'auto'
                      ? 'bg-accent-bg text-accent-fg'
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
                  className={`min-h-[44px] rounded px-3 py-1 text-xs font-medium transition-colors md:min-h-[32px] md:px-2.5 ${
                    mediaCacheMode === 'on-demand'
                      ? 'bg-accent-bg text-accent-fg'
                      : 'text-ink-secondary hover:text-ink-primary'
                  }`}
                >
                  On-Demand Only
                </button>
              </div>
            </div>

            <div className="mt-3 space-y-1.5 rounded-lg border border-border-subtle bg-canvas p-3">
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="text-ink-secondary">Browser Storage Quota</span>
                <span className="font-mono text-ink-primary tabular-nums">
                  {quota.supported
                    ? `${formatMegabytes(quota.usageBytes)} / ${formatMegabytes(quota.quotaBytes)}`
                    : 'Unavailable in this browser'}
                </span>
              </div>
              {quota.supported && (
                <div className="h-1.5 w-full overflow-hidden rounded-full bg-surface-2">
                  <div
                    className="h-full rounded-full bg-emerald-500 transition-all"
                    style={{ width: `${quotaPct}%` }}
                  />
                </div>
              )}

              <div className="grid grid-cols-2 gap-2 pt-2 text-xs sm:grid-cols-4">
                <div className="rounded border border-border-subtle bg-surface-1 px-2.5 py-1.5">
                  <p className="text-[10.5px] text-ink-secondary">Cached Media</p>
                  <p className="mt-0.5 font-medium text-ink-primary tabular-nums">
                    {mediaStats?.cachedCount ?? 0} files
                  </p>
                </div>
                <div className="rounded border border-border-subtle bg-surface-1 px-2.5 py-1.5">
                  <p className="text-[10.5px] text-ink-secondary">Cache Size</p>
                  <p className="mt-0.5 font-medium text-ink-primary tabular-nums">
                    {formatFileSize(mediaStats?.cachedBytes ?? 0)}
                  </p>
                </div>
                <div className="rounded border border-border-subtle bg-surface-1 px-2.5 py-1.5">
                  <p className="text-[10.5px] text-ink-secondary">Pending Cloud</p>
                  <p className="mt-0.5 font-medium text-ink-primary tabular-nums">
                    {mediaStats?.pendingCloudCount ?? 0}
                  </p>
                </div>
                <div className="rounded border border-border-subtle bg-surface-1 px-2.5 py-1.5">
                  <p className="text-[10.5px] text-ink-secondary">Unused Media</p>
                  <p className="mt-0.5 font-medium text-ink-primary tabular-nums">
                    {mediaStats?.unusedBlobCount ?? 0}
                  </p>
                </div>
              </div>
            </div>

            {/* Quiet MIDI Soundbank Row (Stage 2 alphaTab sonivox.sf2 in whipleash-soundfont-v1) */}
            <div
              data-testid="settings-soundfont-row"
              className="mt-3 flex flex-col gap-2.5 rounded-lg border border-border-subtle bg-canvas p-3 sm:flex-row sm:items-center sm:justify-between"
            >
              <div className="flex min-w-0 items-start gap-2.5">
                <Music className="mt-0.5 h-4 w-4 shrink-0 text-indigo-500 dark:text-indigo-400" />
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <p className="text-xs font-medium text-ink-primary">
                      MIDI Soundbank (Guitar Pro / MusicXML Audio)
                    </p>
                    <span
                      data-testid="settings-soundfont-status"
                      className={`rounded-full px-2 py-0.5 text-[10.5px] font-medium ring-1 ${
                        soundfontStatus.cached
                          ? 'bg-success-soft text-success ring-success-border'
                          : 'bg-surface-2 text-ink-secondary ring-border-subtle'
                      }`}
                    >
                      {soundfontStatus.cached
                        ? `Cached${soundfontStatus.sizeBytes ? ` · ${formatFileSize(soundfontStatus.sizeBytes)}` : ''}`
                        : 'Not Downloaded'}
                    </span>
                  </div>
                  <p className="mt-0.5 text-[11px] text-ink-secondary">
                    Visual scores work offline without this. Pre-download (~1.3 MB) for offline score
                    audio synthesis.
                  </p>
                </div>
              </div>

              <div className="flex shrink-0 items-center gap-1.5">
                {!soundfontStatus.cached ? (
                  <button
                    type="button"
                    data-testid="settings-soundfont-download-btn"
                    disabled={!isOnline || soundfontBusy !== null}
                    onClick={() => void handleDownloadSoundfont()}
                    className="inline-flex min-h-[44px] items-center gap-1.5 rounded-md bg-surface-2 px-3 py-1 text-xs font-medium text-ink-primary ring-1 ring-border-subtle transition-colors hover:bg-surface-hover disabled:cursor-not-allowed disabled:opacity-45 md:min-h-[32px]"
                  >
                    {soundfontBusy === 'download' ? (
                      <>
                        <Loader2 className="h-3.5 w-3.5 animate-spin text-accent" />
                        <span>Downloading…</span>
                      </>
                    ) : (
                      <>
                        <CloudDownload className="h-3.5 w-3.5 text-accent" />
                        <span>Download</span>
                      </>
                    )}
                  </button>
                ) : (
                  <button
                    type="button"
                    data-testid="settings-soundfont-clear-btn"
                    disabled={soundfontBusy !== null}
                    onClick={() => void handleClearSoundfont()}
                    className="inline-flex min-h-[44px] items-center gap-1.5 rounded-md bg-surface-2 px-3 py-1 text-xs font-medium text-ink-secondary ring-1 ring-border-subtle transition-colors hover:bg-surface-hover hover:text-danger disabled:opacity-45 md:min-h-[32px]"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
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

            <div className="mt-4 flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => void syncNow('manual')}
                disabled={!isOnline || !isConnected || isSyncing}
                className="inline-flex min-h-[44px] items-center gap-1.5 rounded-md bg-surface-2 px-3 py-1.5 text-xs font-medium text-ink-primary ring-1 ring-border-subtle transition-colors hover:bg-surface-hover disabled:cursor-not-allowed disabled:opacity-45 md:min-h-[34px]"
              >
                <CloudDownload className="h-3.5 w-3.5 text-accent" />
                <span>Re-check &amp; Download Pending Media</span>
              </button>

              <button
                type="button"
                onClick={() => void handleCleanupUnused()}
                disabled={cleaningUp}
                className="inline-flex min-h-[44px] items-center gap-1.5 rounded-md bg-surface-2 px-3 py-1.5 text-xs font-medium text-ink-primary ring-1 ring-border-subtle transition-colors hover:bg-surface-hover hover:text-danger disabled:opacity-50 md:min-h-[34px]"
              >
                {cleaningUp ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Trash2 className="h-3.5 w-3.5 text-ink-secondary" />
                )}
                <span>Clean Up Unused Local Media</span>
              </button>

              <button
                type="button"
                data-testid="settings-bin-btn"
                onClick={openBin}
                className="inline-flex min-h-[44px] items-center gap-1.5 rounded-md bg-surface-2 px-3 py-1.5 text-xs font-medium text-ink-primary ring-1 ring-border-subtle transition-colors hover:bg-surface-hover md:min-h-[34px]"
              >
                <Trash2 className="h-3.5 w-3.5 text-accent" />
                <span>Open Bin</span>
                {binCount > 0 && (
                  <span className="rounded bg-accent-soft px-1.5 py-0.5 text-[10px] font-semibold text-accent tabular-nums">
                    {binCount}
                  </span>
                )}
              </button>

              {persistentStorage === 'denied' && (
                <button
                  type="button"
                  onClick={() => void requestPersistentStorage()}
                  className="inline-flex min-h-[44px] items-center gap-1.5 rounded-md bg-surface-2 px-3 py-1.5 text-xs font-medium text-ink-secondary ring-1 ring-border-subtle hover:bg-surface-hover hover:text-ink-primary md:min-h-[34px]"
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
                  cleanupNotice.kind === 'error' ? 'text-danger' : 'text-success'
                }`}
              >
                {cleanupNotice.message}
              </p>
            )}

            {/* Honest iOS / iPadOS Safari 7-Day Storage Eviction Guidance */}
            <div
              data-testid="settings-ios-storage-tip"
              className="mt-4 flex items-start gap-2.5 rounded-lg border border-accent-border bg-accent-soft p-3 text-xs leading-relaxed text-ink-secondary"
            >
              <Smartphone className="mt-0.5 h-4 w-4 shrink-0 text-accent" aria-hidden="true" />
              <p>
                <strong className="font-semibold text-ink-primary">
                  iPhone &amp; iPad Safari note:
                </strong>{' '}
                Safari may evict local IndexedDB data for browser tabs left unopened for{' '}
                <strong className="text-ink-primary">7 days</strong>. Tap{' '}
                <strong className="text-ink-primary">Share → Add to Home Screen</strong> on iOS /
                iPadOS for durable standalone storage, and pair with Cloud Sync or periodic{' '}
                <code className="text-ink-primary">.zip</code> backups.
              </p>
            </div>

            {/* Optional Settings-Only Android / Desktop PWA Install Row (never a first-visit nag banner) */}
            {(canInstall || isStandalone) && (
              <div
                data-testid="settings-install-app-row"
                className="mt-3 flex flex-col gap-2.5 rounded-lg border border-border-subtle bg-canvas p-3 sm:flex-row sm:items-center sm:justify-between"
              >
                <div className="min-w-0">
                  <p className="text-xs font-medium text-ink-primary">Install Whipleash App</p>
                  <p className="mt-0.5 text-[11px] text-ink-secondary">
                    {isStandalone
                      ? 'Running as an installed standalone PWA on this device.'
                      : 'Install to your home screen or app drawer for full-screen offline access.'}
                  </p>
                </div>
                {isStandalone ? (
                  <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-success-soft px-2.5 py-0.5 text-[11px] font-medium text-success ring-1 ring-success-border">
                    <Check className="h-3 w-3" />
                    Installed
                  </span>
                ) : (
                  <button
                    type="button"
                    data-testid="settings-install-app-btn"
                    disabled={installingPwa}
                    onClick={() => void handleInstallApp()}
                    className="inline-flex min-h-[44px] shrink-0 items-center justify-center gap-1.5 rounded-md bg-accent-bg px-3 py-1.5 text-xs font-semibold text-accent-fg transition-colors hover:bg-accent-bg-hover disabled:opacity-50 md:min-h-[34px]"
                  >
                    <Download className="h-3.5 w-3.5" />
                    <span>{installingPwa ? 'Installing…' : 'Install App'}</span>
                  </button>
                )}
              </div>
            )}
            {installNotice && (
              <p role="status" className="mt-2 text-xs text-success">
                {installNotice}
              </p>
            )}

            {/* Demo Repertoire Cleanup & Restore */}
            <div
              data-testid="settings-demo-repertoire-row"
              className="mt-3 rounded-lg border border-border-subtle bg-canvas p-3"
            >
              <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between">
                <div className="min-w-0">
                  <p className="text-xs font-medium text-ink-primary">Demo Repertoire</p>
                  <p className="mt-0.5 text-[11px] text-ink-secondary">
                    {demoSummary?.hasDemoContent
                      ? `${demoSummary.demoSongCount} demo ${demoSummary.demoSongCount === 1 ? 'song' : 'songs'} installed. Clearing removes only sample items & media (skips Bin).`
                      : 'Demo content cleared. Restore the sample songs and setlist anytime.'}
                  </p>
                </div>

                <div className="flex shrink-0 flex-wrap items-center gap-2">
                  {demoSummary?.hasDemoContent && (
                    <button
                      type="button"
                      data-testid="settings-clear-demo-btn"
                      disabled={demoBusy !== null}
                      onClick={() => void handleClearDemoClick()}
                      className="inline-flex min-h-[44px] items-center gap-1.5 rounded-md bg-surface-2 px-3 py-1.5 text-xs font-medium text-ink-primary ring-1 ring-border-subtle transition-colors hover:bg-surface-hover hover:text-danger disabled:opacity-50 md:min-h-[34px]"
                    >
                      {demoBusy === 'clear' ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Trash2 className="h-3.5 w-3.5" />
                      )}
                      <span>Clear Demo Content</span>
                    </button>
                  )}

                  {(!demoSummary || !demoSummary.hasAllDemoSongs) && (
                    <button
                      type="button"
                      data-testid="settings-restore-demo-btn"
                      disabled={demoBusy !== null}
                      onClick={() => void handleRestoreDemoClick()}
                      className="inline-flex min-h-[44px] items-center gap-1.5 rounded-md bg-accent-soft px-3 py-1.5 text-xs font-semibold text-accent ring-1 ring-accent-border transition-colors hover:opacity-90 disabled:opacity-50 md:min-h-[34px]"
                    >
                      {demoBusy === 'restore' ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <RotateCcw className="h-3.5 w-3.5" />
                      )}
                      <span>Restore Demo Songs</span>
                    </button>
                  )}
                </div>
              </div>

              {confirmSyncedDemoClear && (
                <div
                  role="alert"
                  className="mt-2.5 flex flex-col gap-2 rounded-lg border border-accent-border bg-accent-soft p-2.5 text-xs text-ink-primary sm:flex-row sm:items-center sm:justify-between"
                >
                  <span className="flex items-start gap-2">
                    <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-accent" />
                    <span>
                      Demo items have been synced to your cloud. Clearing will emit removal
                      tombstones so they are also removed on your other synced devices.
                    </span>
                  </span>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => setConfirmSyncedDemoClear(false)}
                      className="min-h-[44px] rounded-md bg-surface-2 px-2.5 py-1 text-xs font-medium text-ink-secondary md:min-h-[30px]"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      data-testid="settings-confirm-clear-demo-btn"
                      onClick={() => void executeClearDemoContent()}
                      className="min-h-[44px] rounded-md bg-rose-600 px-2.5 py-1 text-xs font-semibold text-white hover:bg-rose-500 md:min-h-[30px]"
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
          </section>

          {/* 3. Local Backup & Dual-Mode Restore (.zip) Card */}
          <section
            aria-labelledby="settings-backup-heading"
            className="rounded-xl border border-border-subtle bg-surface-1 p-4 sm:p-5"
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

            <div className="flex items-center gap-2.5">
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-border-subtle bg-surface-2 text-sky-400 light:text-sky-700">
                <Archive className="h-4.5 w-4.5" />
              </span>
              <div>
                <h2
                  id="settings-backup-heading"
                  className="text-sm font-semibold text-ink-primary"
                >
                  Local Backup &amp; Restore
                </h2>
                <p className="text-xs text-ink-secondary">
                  Export or restore your entire V2 songbook and cached media as a portable{' '}
                  <code className="text-ink-primary">.zip</code> archive.
                </p>
              </div>
            </div>

            {backupPreflight?.exceedsWarning && (
              <div
                role="alert"
                data-testid="backup-size-warning"
                className="mt-3.5 flex items-start gap-2 rounded-lg border border-accent-border bg-accent-soft p-3 text-xs leading-relaxed text-ink-primary"
              >
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-accent" />
                <div>
                  <p className="font-semibold">
                    Large backup (~{formatFileSize(backupPreflight.totalBytes)})
                  </p>
                  <p className="mt-0.5 text-[11.5px] text-ink-secondary">
                    Exceeds the recommended {formatFileSize(backupPreflight.warnBytes)} browser ZIP
                    guideline. You can export the full archive or skip large audio files (~
                    {formatFileSize(backupPreflight.nonAudioBytes)} without audio).
                  </p>
                </div>
              </div>
            )}

            <div className="mt-4 flex flex-wrap items-center gap-2">
              <button
                type="button"
                data-testid="export-full-backup-btn"
                onClick={() => void handleExportZip(false)}
                disabled={exportingZip}
                className="inline-flex min-h-[44px] items-center gap-1.5 rounded-md bg-surface-2 px-3.5 py-2 text-xs font-semibold text-ink-primary ring-1 ring-border-strong/70 transition-colors hover:bg-surface-hover disabled:opacity-50 md:min-h-[36px]"
              >
                {exportingZip ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin text-accent" />
                    <span>Building ZIP…</span>
                  </>
                ) : (
                  <>
                    <Archive className="h-3.5 w-3.5 text-accent" />
                    <span>Export Full Backup (.zip)</span>
                  </>
                )}
              </button>

              {backupPreflight && backupPreflight.audioMediaCount > 0 && (
                <button
                  type="button"
                  data-testid="export-no-audio-backup-btn"
                  onClick={() => void handleExportZip(true)}
                  disabled={exportingZip}
                  className="inline-flex min-h-[44px] items-center gap-1.5 rounded-md bg-surface-2 px-3 py-2 text-xs font-medium text-ink-primary ring-1 ring-border-subtle transition-colors hover:bg-surface-hover disabled:opacity-50 md:min-h-[36px]"
                >
                  <span>Export Library, PDFs &amp; Tabs Only (Skip Large Audio)</span>
                </button>
              )}

              <button
                type="button"
                data-testid="restore-backup-btn"
                onClick={() => restoreInputRef.current?.click()}
                className="inline-flex min-h-[44px] items-center gap-1.5 rounded-md bg-accent-soft px-3.5 py-2 text-xs font-semibold text-accent ring-1 ring-accent-border transition-colors hover:opacity-90 md:min-h-[36px]"
              >
                <Upload className="h-3.5 w-3.5" />
                <span>Restore Backup (.zip)</span>
              </button>

              <button
                type="button"
                data-testid="settings-import-share-btn"
                onClick={() => importShareInputRef.current?.click()}
                className="inline-flex min-h-[44px] items-center gap-1.5 rounded-md bg-surface-2 px-3 py-2 text-xs font-medium text-ink-primary ring-1 ring-border-subtle transition-colors hover:bg-surface-hover md:min-h-[36px]"
              >
                <Upload className="h-3.5 w-3.5 text-ink-secondary" />
                <span>Import Shared Bundle (.whipleash.zip)</span>
              </button>
            </div>

            <p className="mt-2.5 text-[11px] text-ink-secondary">
              Includes <code className="text-ink-primary">manifest.json</code>,{' '}
              <code className="text-ink-primary">meta/</code> (with{' '}
              <code className="text-ink-primary">mediaMeta.json</code>),{' '}
              <code className="text-ink-primary">songs/</code>, and{' '}
              <code className="text-ink-primary">media/</code>. Excludes purged stubs &amp; orphan
              files.
            </p>

            {zipNotice && (
              <p
                data-testid="zip-export-result"
                role={zipNotice.kind === 'error' ? 'alert' : 'status'}
                className={`mt-2.5 text-xs ${
                  zipNotice.kind === 'error' ? 'text-danger' : 'text-success'
                }`}
              >
                {zipNotice.message}
              </p>
            )}
          </section>

          {/* 4. Quiet 1-Line About & Legal Footer */}
          <footer
            aria-label="About and legal"
            data-testid="settings-legal-footer"
            className="flex flex-wrap items-center justify-center gap-x-2 gap-y-1.5 border-t border-border-subtle pt-4 text-center text-xs text-ink-secondary"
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
                className="min-h-[44px] rounded-md px-3 py-1.5 text-xs font-medium text-ink-secondary transition-colors hover:bg-surface-2 hover:text-ink-primary disabled:opacity-40 md:min-h-[34px]"
              >
                Cancel
              </button>
            </div>
          }
        >
          <div className="space-y-3">
            <div className="rounded-lg border border-border-subtle bg-canvas p-3.5">
              <h3 className="text-xs font-semibold text-ink-primary">
                Option 1 — Keep local library &amp; sync to new account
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
                className="mt-3 inline-flex min-h-[44px] w-full items-center justify-center gap-1.5 rounded-md bg-accent-bg px-3 py-1.5 text-xs font-semibold text-accent-fg transition-colors hover:bg-accent-bg-hover disabled:opacity-50 md:min-h-[36px]"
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
                Option 2 — Clear local data &amp; start fresh on new account
              </h3>
              <p className="mt-1 text-xs leading-relaxed text-ink-secondary">
                Disconnects {activeProviderLabel} and permanently wipes all local songs, folders,
                setlists, and cached media from this browser across all open tabs.
              </p>

              <div className="mt-2.5 flex items-center justify-between gap-2 rounded-md border border-border-subtle bg-canvas px-2.5 py-2 text-[11px] text-ink-secondary">
                <span>Want a safety copy first?</span>
                <button
                  type="button"
                  onClick={() => void handleExportZip(false)}
                  disabled={exportingZip || switchingAccount !== null}
                  className="inline-flex shrink-0 items-center gap-1 font-semibold text-accent hover:opacity-85 disabled:opacity-50"
                >
                  <Archive className="h-3 w-3" />
                  <span>{exportingZip ? 'Exporting…' : 'Export .zip Backup'}</span>
                </button>
              </div>

              <button
                type="button"
                data-testid="switch-option-clear-btn"
                onClick={() => void handleSwitchClearLocal()}
                disabled={switchingAccount !== null}
                className="mt-3 inline-flex min-h-[44px] w-full items-center justify-center gap-1.5 rounded-md bg-rose-600 px-3 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-rose-500 disabled:opacity-50 md:min-h-[36px]"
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
