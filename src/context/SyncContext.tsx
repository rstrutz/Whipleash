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
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '../db';
import { getSyncKV } from '../db/syncKV';
import { useOnlineStatus } from '../hooks/useOnlineStatus';
import {
  connectGoogleDriveSync,
  consumeOAuthJustReturnedFlag,
  disconnectGoogleDrive as authDisconnect,
  getTokenState,
  getValidAccessToken,
  subscribeAuth,
  type ConnectLaunchResult,
} from '../sync/auth';
import {
  countPendingDirtyRecords,
  downloadSingleMediaOnDemand,
  hasPendingDirtyRecords,
  runSync,
  type DownloadMediaFailureReason,
  type SyncConflictItem,
  type SyncProgress,
  type SyncRunResult,
} from '../sync/syncEngine';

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

interface SyncContextValue {
  isOnline: boolean;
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
  persistentStorage: PersistentStorageState;
  requestPersistentStorage: () => Promise<PersistentStorageState>;
  connectGoogleDrive: (clientIdOverride?: string) => ConnectLaunchResult;
  disconnectGoogleDrive: () => void;
  syncNow: (reason?: SyncTriggerReason) => Promise<SyncRunResult>;
  downloadLargeMedia: (
    mediaId: string,
  ) => Promise<
    { ok: true; size: number } | { ok: false; reason: DownloadMediaFailureReason; message?: string }
  >;
  dismissConflicts: () => void;
  dismissReconnectBanner: () => void;
  clearSyncError: () => void;
}

const SyncContext = createContext<SyncContextValue | null>(null);

export function SyncProvider({ children }: { children: ReactNode }) {
  const isOnline = useOnlineStatus();

  const [hasValidToken, setHasValidToken] = useState<boolean>(() =>
    Boolean(getValidAccessToken(0)),
  );
  const [reconnectNeeded, setReconnectNeeded] = useState<boolean>(false);
  const [isSyncing, setIsSyncing] = useState<boolean>(false);
  const [progress, setProgress] = useState<SyncProgress | null>(null);
  const [conflicts, setConflicts] = useState<SyncConflictItem[]>([]);
  const [pausedMediaRemaining, setPausedMediaRemaining] = useState<number>(0);
  const [syncError, setSyncError] = useState<string | null>(null);
  const [persistentStorage, setPersistentStorage] =
    useState<PersistentStorageState>('unsupported');

  const syncingRef = useRef(false);

  const lastSyncRaw = useLiveQuery(async () => {
    const val = await getSyncKV('lastSyncAt', db);
    return typeof val === 'number' && Number.isFinite(val) ? val : null;
  }, []);
  const lastSyncAt = lastSyncRaw ?? null;

  const pendingDirtyCount =
    useLiveQuery(async () => countPendingDirtyRecords(db), []) ?? 0;

  const syncNow = useCallback(async (_reason: SyncTriggerReason = 'manual'): Promise<SyncRunResult> => {
    if (syncingRef.current) {
      return {
        status: 'busy',
        conflicts: [],
        uploadedMedia: 0,
        downloadedMedia: 0,
        skippedLargeMedia: 0,
        pausedMediaRemaining: 0,
      };
    }

    syncingRef.current = true;
    setIsSyncing(true);
    setSyncError(null);
    setProgress({ phase: 'resolving-folders', label: 'Syncing…' });

    try {
      const result = await runSync({
        onProgress: (p) => setProgress(p),
      });

      if (result.conflicts.length > 0) {
        setConflicts((prev) => {
          const existingIds = new Set(prev.map((c) => c.conflictId));
          const added = result.conflicts.filter((c) => !existingIds.has(c.conflictId));
          return [...prev, ...added];
        });
      }

      if (result.status === 'auth-required') {
        setHasValidToken(false);
        setReconnectNeeded(true);
        setPausedMediaRemaining(result.pausedMediaRemaining);
      } else if (result.status === 'synced') {
        setReconnectNeeded(false);
        setPausedMediaRemaining(0);
      } else if (result.status === 'error' && result.errorMessage) {
        setSyncError(result.errorMessage);
      }

      return result;
    } finally {
      syncingRef.current = false;
      setIsSyncing(false);
      setProgress(null);
    }
  }, []);

  useEffect(() => {
    return subscribeAuth((token, authErr) => {
      if (authErr) {
        setSyncError(authErr);
        return;
      }
      const valid = Boolean(token && Date.now() < token.expiresAt);
      setHasValidToken(valid);
      if (valid) {
        setReconnectNeeded(false);
        setSyncError(null);
        void syncNow('connect');
      }
    });
  }, [syncNow]);

  useEffect(() => {
    if (consumeOAuthJustReturnedFlag() && getValidAccessToken()) {
      setHasValidToken(true);
      setReconnectNeeded(false);
      void syncNow('connect');
    }
  }, [syncNow]);

  useEffect(() => {
    const checkExpiry = () => {
      const token = getTokenState();
      if (!token) {
        setHasValidToken(false);
        return;
      }
      if (Date.now() >= token.expiresAt) {
        setHasValidToken(false);
        setReconnectNeeded(true);
      } else {
        setHasValidToken(true);
      }
    };

    checkExpiry();
    const interval = window.setInterval(checkExpiry, 30_000);
    return () => window.clearInterval(interval);
  }, []);

  useEffect(() => {
    const tryGentleAutoSync = async (reason: 'focus' | 'online') => {
      if (!navigator.onLine) return;
      if (!getValidAccessToken()) return;
      if (syncingRef.current) return;
      const dirty = await hasPendingDirtyRecords(db);
      if (dirty) {
        void syncNow(reason);
      }
    };

    const onFocus = () => void tryGentleAutoSync('focus');
    const onOnline = () => void tryGentleAutoSync('online');

    window.addEventListener('focus', onFocus);
    window.addEventListener('online', onOnline);
    return () => {
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('online', onOnline);
    };
  }, [syncNow]);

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

  const connectGoogleDrive = useCallback(
    (clientIdOverride?: string): ConnectLaunchResult => {
      setSyncError(null);
      return connectGoogleDriveSync({ clientIdOverride });
    },
    [],
  );

  const disconnectGoogleDrive = useCallback(() => {
    authDisconnect();
    setHasValidToken(false);
    setReconnectNeeded(false);
    setPausedMediaRemaining(0);
    setSyncError(null);
  }, []);

  const downloadLargeMedia = useCallback(async (mediaId: string) => {
    const res = await downloadSingleMediaOnDemand(mediaId);
    if (!res.ok && res.reason === 'auth-required') {
      setHasValidToken(false);
      setReconnectNeeded(true);
    }
    return res;
  }, []);

  const dismissConflicts = useCallback(() => setConflicts([]), []);
  const dismissReconnectBanner = useCallback(() => setReconnectNeeded(false), []);
  const clearSyncError = useCallback(() => setSyncError(null), []);

  const statusPill: SyncPillStatus = !isOnline
    ? 'offline'
    : isSyncing
      ? 'syncing'
      : reconnectNeeded
        ? 'reconnect'
        : hasValidToken
          ? 'synced'
          : 'disconnected';

  const value = useMemo<SyncContextValue>(
    () => ({
      isOnline,
      isConnected: hasValidToken,
      reconnectNeeded,
      isSyncing,
      statusPill,
      progress,
      lastSyncAt,
      pendingDirtyCount,
      conflicts,
      pausedMediaRemaining,
      syncError,
      persistentStorage,
      requestPersistentStorage,
      connectGoogleDrive,
      disconnectGoogleDrive,
      syncNow,
      downloadLargeMedia,
      dismissConflicts,
      dismissReconnectBanner,
      clearSyncError,
    }),
    [
      isOnline,
      hasValidToken,
      reconnectNeeded,
      isSyncing,
      statusPill,
      progress,
      lastSyncAt,
      pendingDirtyCount,
      conflicts,
      pausedMediaRemaining,
      syncError,
      persistentStorage,
      requestPersistentStorage,
      connectGoogleDrive,
      disconnectGoogleDrive,
      syncNow,
      downloadLargeMedia,
      dismissConflicts,
      dismissReconnectBanner,
      clearSyncError,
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
