import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { useNavigate } from 'react-router-dom';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '../db';
import { clearAllPendingFlushes } from '../db/mutations/wal';
import {
  getSyncKV,
  setSyncKV,
  type ActiveConnectionState,
  type MediaCacheMode,
} from '../db/syncKV';
import { useOnlineStatus } from '../hooks/useOnlineStatus';
import { audioCoordinator } from '../utils/audioCoordinator';
import { useOverlay } from './OverlayContext';
import { switchClearLocalData, switchKeepLocalData } from '../sync/accountSwitch';
import {
  formatInboxIngestNotice,
  readInboxAutoIngestEnabled,
  writeInboxAutoIngestEnabled,
} from '../sync/inboxIngest';
import { consumePendingOAuthCallback } from '../sync/oauthCallback';
import {
  dropboxProvider,
  getSyncProvider,
  googleDriveProvider,
  loadOAuthOverrides,
  oneDriveProvider,
  s3Provider,
  webDavProvider,
  type ConnectLaunchResult,
  type S3ConfigInput,
  type SyncProviderId,
  type WebDavConfigInput,
} from '../sync/providers';
import {
  downloadSingleMediaOnDemand,
  type DownloadMediaFailureReason,
  type MediaSyncErrorItem,
} from '../sync/syncMedia';
import {
  countPendingDirtyRecords,
  hasPendingDirtyRecords,
  removeSongFromCloudAndMarkLocalOnly,
  runSync,
  subscribeSyncChannel,
  type RemoveSongFromCloudResult,
  type SyncConflictItem,
  type SyncProgress,
  type SyncRunResult,
} from '../sync/syncRunner';

export type SyncTriggerReason =
  | 'manual'
  | 'focus'
  | 'online'
  | 'auto-pull'
  | 'connect'
  | 'post-edit';

export type SyncPillStatus =
  | 'offline'
  | 'syncing'
  | 'reconnect'
  | 'synced'
  | 'disconnected';

export type PersistentStorageState = 'granted' | 'denied' | 'unsupported';

export const AUTO_PULL_COOLDOWN_MS = 45_000;

interface SyncContextValue {
  isOnline: boolean;
  activeConnection: ActiveConnectionState | null;
  activeProviderId: SyncProviderId | null;
  isConnected: boolean;
  reconnectNeeded: boolean;
  isSyncing: boolean;
  statusPill: SyncPillStatus;
  progress: SyncProgress | null;
  lastSyncAt: number | null;
  pendingDirtyCount: number;
  conflicts: SyncConflictItem[];
  pausedMediaRemaining: number;
  syncError: string | null;
  oauthError: string | null;
  schemaTooNewVersion: number | null;
  mediaErrors: MediaSyncErrorItem[];
  mediaCacheMode: MediaCacheMode;
  setMediaCacheMode: (mode: MediaCacheMode) => Promise<void>;
  inboxAutoIngest: boolean;
  setInboxAutoIngest: (enabled: boolean) => void;
  persistentStorage: PersistentStorageState;
  requestPersistentStorage: () => Promise<PersistentStorageState>;
  connectProvider: (
    providerId: SyncProviderId,
    opts?: { promptAccountSelect?: boolean },
  ) => Promise<ConnectLaunchResult>;
  connectWebDav: (config: WebDavConfigInput) => Promise<ConnectLaunchResult>;
  connectS3: (config: S3ConfigInput) => Promise<ConnectLaunchResult>;
  reconnectActiveProvider: () => Promise<ConnectLaunchResult>;
  disconnectAndKeepLocal: () => Promise<void>;
  disconnectAndClearLocal: () => Promise<void>;
  syncNow: (reason?: SyncTriggerReason) => Promise<SyncRunResult>;
  hasRemoteSongCopy: (songId: string) => Promise<boolean>;
  removeSongFromCloudAndKeepLocal: (songId: string) => Promise<RemoveSongFromCloudResult>;
  downloadLargeMedia: (
    mediaId: string,
  ) => Promise<
    { ok: true; size: number } | { ok: false; reason: DownloadMediaFailureReason; message?: string }
  >;
  dismissConflicts: () => void;
  dismissReconnectBanner: () => void;
  clearSyncError: () => void;
  clearOAuthError: () => void;
  clearMediaErrors: () => void;
}

const SyncContext = createContext<SyncContextValue | null>(null);

function emptyBusyResult(): SyncRunResult {
  return {
    status: 'busy',
    conflicts: [],
    uploadedMedia: 0,
    downloadedMedia: 0,
    skippedLargeMedia: 0,
    pausedMediaRemaining: 0,
    mediaErrors: [],
    deletedRemoteOrphans: 0,
  };
}

export function SyncProvider({ children }: { children: ReactNode }) {
  const isOnline = useOnlineStatus();
  const navigate = useNavigate();
  const { showGlobalNotice } = useOverlay();

  const [isAuthenticated, setIsAuthenticated] = useState<boolean>(false);
  const [reconnectNeeded, setReconnectNeeded] = useState<boolean>(false);
  const [isSyncing, setIsSyncing] = useState<boolean>(false);
  const [progress, setProgress] = useState<SyncProgress | null>(null);
  const [conflicts, setConflicts] = useState<SyncConflictItem[]>([]);
  const [pausedMediaRemaining, setPausedMediaRemaining] = useState<number>(0);
  const [syncError, setSyncError] = useState<string | null>(null);
  const [oauthError, setOAuthError] = useState<string | null>(null);
  const [schemaTooNewVersion, setSchemaTooNewVersion] = useState<number | null>(null);
  const [mediaErrors, setMediaErrors] = useState<MediaSyncErrorItem[]>([]);
  const [inboxAutoIngest, setInboxAutoIngestState] = useState<boolean>(() =>
    readInboxAutoIngestEnabled(),
  );
  const [persistentStorage, setPersistentStorage] =
    useState<PersistentStorageState>('unsupported');

  const syncingRef = useRef(false);
  const pendingFollowUpPushRef = useRef(false);
  const lastAutoPullAtRef = useRef<number>(0);
  const bootAutoPullDoneRef = useRef(false);
  const oauthCallbackHandledRef = useRef(false);
  const prevDirtyCountRef = useRef<number>(0);

  const activeConnectionLive = useLiveQuery(async () => {
    const val = await getSyncKV('activeConnection', db);
    return val ?? null;
  }, []);
  const activeConnectionLoaded = activeConnectionLive !== undefined;
  const activeConnection = activeConnectionLive ?? null;
  const activeProviderId: SyncProviderId | null = activeConnection?.provider ?? null;

  const lastSyncRaw = useLiveQuery(async () => {
    const val = await getSyncKV('lastSyncAt', db);
    return typeof val === 'number' && Number.isFinite(val) ? val : null;
  }, []);
  const lastSyncAt = lastSyncRaw ?? null;

  const mediaCacheModeRaw = useLiveQuery(async () => {
    const val = await getSyncKV('mediaCacheMode', db);
    return val === 'on-demand' ? 'on-demand' : 'auto';
  }, []);
  const mediaCacheMode: MediaCacheMode = mediaCacheModeRaw ?? 'auto';

  const pendingDirtyCount =
    useLiveQuery(async () => countPendingDirtyRecords(db), []) ?? 0;

  // Keep refs synchronized for event handlers without churn
  const activeConnectionRef = useRef(activeConnection);
  activeConnectionRef.current = activeConnection;
  const isAuthenticatedRef = useRef(isAuthenticated);
  isAuthenticatedRef.current = isAuthenticated;
  const reconnectNeededRef = useRef(reconnectNeeded);
  reconnectNeededRef.current = reconnectNeeded;
  const schemaTooNewRef = useRef(schemaTooNewVersion);
  schemaTooNewRef.current = schemaTooNewVersion;

  // Prime OAuth overrides cache (zero network / zero GSI loading)
  useEffect(() => {
    void loadOAuthOverrides(db).catch(() => {});
  }, []);

  // If a local edit lands while an Auto-Pull is actively syncing, queue an immediate follow-up push
  useEffect(() => {
    if (syncingRef.current && pendingDirtyCount > prevDirtyCountRef.current) {
      pendingFollowUpPushRef.current = true;
    }
    prevDirtyCountRef.current = pendingDirtyCount;
  }, [pendingDirtyCount]);

  const syncNow = useCallback(async (reason: SyncTriggerReason = 'manual'): Promise<SyncRunResult> => {
    if (syncingRef.current) {
      if (reason === 'post-edit' || reason === 'manual') {
        pendingFollowUpPushRef.current = true;
      }
      return emptyBusyResult();
    }

    syncingRef.current = true;
    setIsSyncing(true);
    setSyncError(null);
    setProgress({ phase: 'listing', label: 'Syncing…' });

    let result: SyncRunResult = emptyBusyResult();
    try {
      result = await runSync({
        onProgress: (p) => setProgress(p),
        skipInboxIngest: reason === 'post-edit',
      });

      if (result.conflicts.length > 0) {
        setConflicts((prev) => {
          const existingIds = new Set(prev.map((c) => c.conflictId));
          const added = result.conflicts.filter((c) => !existingIds.has(c.conflictId));
          return [...prev, ...added];
        });
      }

      if (result.mediaErrors.length > 0) {
        setMediaErrors(result.mediaErrors);
      } else if (result.status === 'synced') {
        setMediaErrors([]);
      }

      if (result.status === 'schema-too-new') {
        setSchemaTooNewVersion(result.schemaTooNewVersion ?? 3);
        if (result.errorMessage) {
          setSyncError(result.errorMessage);
        }
      } else if (result.status === 'auth-required') {
        setIsAuthenticated(false);
        setReconnectNeeded(true);
        setPausedMediaRemaining(result.pausedMediaRemaining);
      } else if (result.status === 'synced') {
        setIsAuthenticated(true);
        setReconnectNeeded(false);
        setSchemaTooNewVersion(null);
        setPausedMediaRemaining(0);
        lastAutoPullAtRef.current = Date.now();
        if (result.inboxIngest) {
          const notice = formatInboxIngestNotice(result.inboxIngest);
          if (notice) {
            showGlobalNotice('success', notice, { durationMs: 6_000 });
          }
          if (result.inboxIngest.ingestedFiles > 0) {
            pendingFollowUpPushRef.current = true;
          }
        }
      } else if (result.status === 'error' && result.errorMessage) {
        setSyncError(result.errorMessage);
      }

      return result;
    } finally {
      syncingRef.current = false;
      setIsSyncing(false);
      setProgress(null);

      // If local edits or /Inbox/ imports landed during pull, run an immediate follow-up push (skipInboxIngest=true).
      const shouldFollowUp =
        result.status === 'synced' &&
        (pendingFollowUpPushRef.current ||
          (reason === 'auto-pull' && (await hasPendingDirtyRecords(db).catch(() => false))));

      pendingFollowUpPushRef.current = false;
      if (shouldFollowUp && (typeof navigator === 'undefined' || navigator.onLine)) {
        void syncNow('post-edit');
      }
    }
  }, [showGlobalNotice]);

  // 1. Consume pre-router OAuth callback ONCE on mount (StrictMode-safe)
  useEffect(() => {
    if (oauthCallbackHandledRef.current) return;
    oauthCallbackHandledRef.current = true;

    const captured = consumePendingOAuthCallback();
    if (!captured) return;

    void (async () => {
      const result =
        captured.provider === 'dropbox'
          ? await dropboxProvider.completeAuthCallback(captured)
          : captured.provider === 'onedrive'
            ? await oneDriveProvider.completeAuthCallback(captured)
            : await googleDriveProvider.completeAuthCallback(captured);

      if (result.status === 'connected') {
        setOAuthError(null);
        setSyncError(null);
        setIsAuthenticated(true);
        setReconnectNeeded(false);
        bootAutoPullDoneRef.current = true;
        void syncNow('connect');
      } else if (result.status === 'cancelled') {
        setOAuthError(null);
      } else if (
        result.status === 'error' ||
        result.status === 'missing-client-id' ||
        result.status === 'offline' ||
        result.status === 'popup-blocked'
      ) {
        setOAuthError(result.message);
      }
    })();
  }, [syncNow]);

  // 2. Evaluate provider authentication health when activeConnection loads or changes (plus 30s Google Drive expiry check)
  useEffect(() => {
    if (!activeConnectionLoaded) return;

    if (!activeConnection) {
      setIsAuthenticated(false);
      setReconnectNeeded(false);
      bootAutoPullDoneRef.current = false;
      return;
    }

    let cancelled = false;
    const checkAuth = async () => {
      const provider = getSyncProvider(activeConnection.provider);
      const authed = await provider.isAuthenticated();
      if (cancelled) return;
      setIsAuthenticated(authed);
      if (!authed) {
        setReconnectNeeded(true);
      } else {
        setReconnectNeeded(false);
      }
    };

    void checkAuth();

    const interval = window.setInterval(() => {
      void checkAuth();
    }, 30_000);

    return () => {
      cancelled = true;
      window.clearInterval(interval);
    };
  }, [activeConnectionLoaded, activeConnection]);

  // 3. Initial connected boot Auto-Pull (runs even when localDirty === 0)
  useEffect(() => {
    if (!activeConnectionLoaded || !activeConnection || !isAuthenticated || !isOnline) return;
    if (reconnectNeeded || schemaTooNewVersion !== null) return;
    if (bootAutoPullDoneRef.current) return;

    bootAutoPullDoneRef.current = true;
    lastAutoPullAtRef.current = Date.now();
    void syncNow('auto-pull');
  }, [
    activeConnectionLoaded,
    activeConnection,
    isAuthenticated,
    isOnline,
    reconnectNeeded,
    schemaTooNewVersion,
    syncNow,
  ]);

  // 4. 45s-Throttled Auto-Pull on visibilitychange, window.focus, and online (even when localDirty === 0)
  useEffect(() => {
    const attemptAutoPull = async (trigger: 'auto-pull' | 'focus' | 'online') => {
      if (typeof navigator !== 'undefined' && !navigator.onLine) return;
      if (!activeConnectionRef.current) return;
      if (!isAuthenticatedRef.current || reconnectNeededRef.current) return;
      if (schemaTooNewRef.current !== null) return;
      if (syncingRef.current) return;

      const dirty = await hasPendingDirtyRecords(db).catch(() => false);
      const now = Date.now();
      const elapsed = now - lastAutoPullAtRef.current;

      // Dirty edits returning online or focused can push immediately; clean auto-pulls honor the 45s cooldown.
      if (!dirty && elapsed < AUTO_PULL_COOLDOWN_MS) {
        return;
      }

      lastAutoPullAtRef.current = now;
      void syncNow(dirty ? (trigger === 'online' ? 'online' : 'focus') : 'auto-pull');
    };

    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        void attemptAutoPull('auto-pull');
      }
    };
    const onFocus = () => {
      void attemptAutoPull('focus');
    };
    const onOnline = () => {
      void attemptAutoPull('online');
    };

    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('focus', onFocus);
    window.addEventListener('online', onOnline);
    return () => {
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('online', onOnline);
    };
  }, [syncNow]);

  // 5. Cross-tab BroadcastChannel('whipleash-sync') listener (ACCOUNT_RESET & SYNC_COMPLETED)
  useEffect(() => {
    return subscribeSyncChannel((msg) => {
      if (msg.type === 'ACCOUNT_RESET') {
        clearAllPendingFlushes();
        audioCoordinator.stopAll();
        try {
          document.querySelectorAll('audio').forEach((el) => {
            if (!el.paused) el.pause();
          });
        } catch {
          // Ignore DOM pause errors
        }
        setIsAuthenticated(false);
        setReconnectNeeded(false);
        setConflicts([]);
        setPausedMediaRemaining(0);
        setSyncError(null);
        setOAuthError(null);
        setSchemaTooNewVersion(null);
        setMediaErrors([]);
        bootAutoPullDoneRef.current = false;
        navigate('/', { replace: true });
      } else if (msg.type === 'SYNC_COMPLETED') {
        if (msg.status === 'synced') {
          setReconnectNeeded(false);
          setSyncError(null);
          setPausedMediaRemaining(0);
          lastAutoPullAtRef.current = msg.completedAt;
        }
      }
    });
  }, [navigate]);

  // 6. Persistent Storage request
  const requestPersistentStorage = useCallback(async (): Promise<PersistentStorageState> => {
    if (typeof navigator === 'undefined' || !navigator.storage?.persist) {
      setPersistentStorage('unsupported');
      return 'unsupported';
    }
    try {
      const already = navigator.storage.persisted
        ? await navigator.storage.persisted()
        : false;
      if (already) {
        setPersistentStorage('granted');
        return 'granted';
      }
      const granted = await navigator.storage.persist();
      const next: PersistentStorageState = granted ? 'granted' : 'denied';
      setPersistentStorage(next);
      return next;
    } catch {
      setPersistentStorage('denied');
      return 'denied';
    }
  }, []);

  useEffect(() => {
    void requestPersistentStorage();

    const onFirstGesture = () => {
      void requestPersistentStorage();
      window.removeEventListener('pointerdown', onFirstGesture);
    };
    window.addEventListener('pointerdown', onFirstGesture, { once: true, passive: true });
    return () => window.removeEventListener('pointerdown', onFirstGesture);
  }, [requestPersistentStorage]);

  // 7. Provider Connect / Reconnect / 2-Option Account Switch
  const connectProvider = useCallback(
    async (
      providerId: SyncProviderId,
      opts?: { promptAccountSelect?: boolean },
    ): Promise<ConnectLaunchResult> => {
      setOAuthError(null);
      setSyncError(null);

      const provider = getSyncProvider(providerId);
      const result = await provider.startAuth(opts);

      if (result.status === 'connected') {
        setIsAuthenticated(true);
        setReconnectNeeded(false);
        bootAutoPullDoneRef.current = true;
        void syncNow('connect');
      } else if (
        result.status === 'missing-client-id' ||
        result.status === 'offline' ||
        result.status === 'popup-blocked' ||
        result.status === 'error'
      ) {
        setOAuthError(result.message);
      }

      return result;
    },
    [syncNow],
  );

  const connectWebDav = useCallback(
    async (config: WebDavConfigInput): Promise<ConnectLaunchResult> => {
      setOAuthError(null);
      setSyncError(null);
      const result = await webDavProvider.connectWithConfig(config);
      if (result.status === 'connected') {
        setIsAuthenticated(true);
        setReconnectNeeded(false);
        bootAutoPullDoneRef.current = true;
        void syncNow('connect');
      } else if (result.status === 'offline' || result.status === 'error') {
        setOAuthError(result.message);
      }
      return result;
    },
    [syncNow],
  );

  const connectS3 = useCallback(
    async (config: S3ConfigInput): Promise<ConnectLaunchResult> => {
      setOAuthError(null);
      setSyncError(null);
      const result = await s3Provider.connectWithConfig(config);
      if (result.status === 'connected') {
        setIsAuthenticated(true);
        setReconnectNeeded(false);
        bootAutoPullDoneRef.current = true;
        void syncNow('connect');
      } else if (result.status === 'offline' || result.status === 'error') {
        setOAuthError(result.message);
      }
      return result;
    },
    [syncNow],
  );

  const reconnectActiveProvider = useCallback(async (): Promise<ConnectLaunchResult> => {
    const conn = activeConnectionRef.current;
    if (!conn) {
      const res: ConnectLaunchResult = {
        status: 'error',
        message: 'No cloud storage connected. Open Settings to connect a provider.',
      };
      setOAuthError(res.message);
      return res;
    }
    if (conn.provider === 'webdav' || conn.provider === 's3') {
      navigate(`/settings?reconnect=${conn.provider}`);
      return { status: 'redirecting' };
    }
    return connectProvider(conn.provider, { promptAccountSelect: false });
  }, [connectProvider, navigate]);

  const disconnectAndKeepLocal = useCallback(async () => {
    await switchKeepLocalData();
    setIsAuthenticated(false);
    setReconnectNeeded(false);
    setConflicts([]);
    setPausedMediaRemaining(0);
    setSyncError(null);
    setOAuthError(null);
    setSchemaTooNewVersion(null);
    setMediaErrors([]);
    bootAutoPullDoneRef.current = false;
  }, []);

  const disconnectAndClearLocal = useCallback(async () => {
    await switchClearLocalData();
    setIsAuthenticated(false);
    setReconnectNeeded(false);
    setConflicts([]);
    setPausedMediaRemaining(0);
    setSyncError(null);
    setOAuthError(null);
    setSchemaTooNewVersion(null);
    setMediaErrors([]);
    bootAutoPullDoneRef.current = false;
  }, []);

  const setMediaCacheMode = useCallback(async (mode: MediaCacheMode) => {
    await setSyncKV('mediaCacheMode', mode, db);
  }, []);

  const setInboxAutoIngest = useCallback((enabled: boolean) => {
    setInboxAutoIngestState(writeInboxAutoIngestEnabled(enabled));
  }, []);

  const downloadLargeMedia = useCallback(async (mediaId: string) => {
    const res = await downloadSingleMediaOnDemand(mediaId);
    if (!res.ok && res.reason === 'auth-required') {
      setIsAuthenticated(false);
      setReconnectNeeded(true);
    }
    return res;
  }, []);

  const hasRemoteSongCopy = useCallback(async (songId: string): Promise<boolean> => {
    if (!activeConnectionRef.current) return false;
    const idx = await getSyncKV('syncRemoteIndex', db);
    return Boolean(idx?.songs?.[songId]);
  }, []);

  const removeSongFromCloudAndKeepLocal = useCallback(
    async (songId: string): Promise<RemoveSongFromCloudResult> => {
      const res = await removeSongFromCloudAndMarkLocalOnly(songId);
      if (res.status === 'auth-required') {
        setIsAuthenticated(false);
        setReconnectNeeded(true);
      } else if (res.status === 'removed' && (res.repointedSetlistCount ?? 0) > 0) {
        void syncNow('post-edit');
      }
      return res;
    },
    [syncNow],
  );

  const dismissConflicts = useCallback(() => setConflicts([]), []);
  const dismissReconnectBanner = useCallback(() => setReconnectNeeded(false), []);
  const clearSyncError = useCallback(() => setSyncError(null), []);
  const clearOAuthError = useCallback(() => setOAuthError(null), []);
  const clearMediaErrors = useCallback(() => setMediaErrors([]), []);

  const isConnected = Boolean(activeConnection && isAuthenticated && !reconnectNeeded);

  const statusPill: SyncPillStatus = !isOnline
    ? 'offline'
    : isSyncing
      ? 'syncing'
      : reconnectNeeded
        ? 'reconnect'
        : isConnected
          ? 'synced'
          : 'disconnected';

  const value = useMemo<SyncContextValue>(
    () => ({
      isOnline,
      activeConnection,
      activeProviderId,
      isConnected,
      reconnectNeeded,
      isSyncing,
      statusPill,
      progress,
      lastSyncAt,
      pendingDirtyCount,
      conflicts,
      pausedMediaRemaining,
      syncError,
      oauthError,
      schemaTooNewVersion,
      mediaErrors,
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
      hasRemoteSongCopy,
      removeSongFromCloudAndKeepLocal,
      downloadLargeMedia,
      dismissConflicts,
      dismissReconnectBanner,
      clearSyncError,
      clearOAuthError,
      clearMediaErrors,
    }),
    [
      isOnline,
      activeConnection,
      activeProviderId,
      isConnected,
      reconnectNeeded,
      isSyncing,
      statusPill,
      progress,
      lastSyncAt,
      pendingDirtyCount,
      conflicts,
      pausedMediaRemaining,
      syncError,
      oauthError,
      schemaTooNewVersion,
      mediaErrors,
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
      hasRemoteSongCopy,
      removeSongFromCloudAndKeepLocal,
      downloadLargeMedia,
      dismissConflicts,
      dismissReconnectBanner,
      clearSyncError,
      clearOAuthError,
      clearMediaErrors,
    ],
  );

  return <SyncContext.Provider value={value}>{children}</SyncContext.Provider>;
}

export function useSync(): SyncContextValue {
  const ctx = useContext(SyncContext);
  if (!ctx) {
    throw new Error('useSync must be used within SyncProvider');
  }
  return ctx;
}
