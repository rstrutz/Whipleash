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
  LAST_SYNC_KV_KEY,
  runSync,
  type SyncConflictItem,
  type SyncProgress,
  type SyncRunResult,
} from '../sync/syncEngine';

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
  syncNow: () => Promise<SyncRunResult>;
  downloadLargeMedia: (
    mediaId: string,
  ) => Promise<{ ok: true; size: number } | { ok: false; reason: string; message?: string }>;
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

  // Live Dexie reads for lastSyncAt & pending dirty count
  const lastSyncRaw = useLiveQuery(async () => {
    const row = await db.syncKV.get(LAST_SYNC_KV_KEY);
    return row?.value ? Number(row.value) : null;
  }, []);
  const lastSyncAt = lastSyncRaw && Number.isFinite(lastSyncRaw) ? lastSyncRaw : null;

  const pendingDirtyCount =
    useLiveQuery(async () => countPendingDirtyRecords(db), []) ?? 0;

  const syncNow = useCallback(async (): Promise<SyncRunResult> => {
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

  // Subscribe to OAuth token updates from GIS popup or expiry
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
        // Automatically kick off sync right after connecting/reconnecting
        void syncNow();
      }
    });
  }, [syncNow]);

  // If app just returned from an iOS standalone OAuth implicit redirect, resume sync
  useEffect(() => {
    if (consumeOAuthJustReturnedFlag() && getValidAccessToken()) {
      setHasValidToken(true);
      setReconnectNeeded(false);
      void syncNow();
    }
  }, [syncNow]);

  // Periodically check whether an active session token has expired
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

  // Gentle non-blocking auto-sync on focus / online ONLY when valid token & dirty records exist
  useEffect(() => {
    const tryGentleAutoSync = async () => {
      if (!navigator.onLine) return;
      if (!getValidAccessToken()) return;
      if (syncingRef.current) return;
      const dirty = await hasPendingDirtyRecords(db);
      if (dirty) {
        void syncNow();
      }
    };

    const onFocus = () => void tryGentleAutoSync();
    const onOnline = () => void tryGentleAutoSync();

    window.addEventListener('focus', onFocus);
    window.addEventListener('online', onOnline);
    return () => {
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('online', onOnline);
    };
  }, [syncNow]);

  // Persistent storage request on boot + first user gesture (iOS/Chrome hardening)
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

    // Retry once on first user interaction in case browser requires user gesture
    const onFirstGesture = () => {
      void requestPersistentStorage();
      window.removeEventListener('pointerdown', onFirstGesture);
    };
    window.addEventListener('pointerdown', onFirstGesture, { once: true, passive: true });
    return () => window.removeEventListener('pointerdown', onFirstGesture);
  }, [requestPersistentStorage]);

  // SYNCHRONOUS OAuth launch for onClick handlers (zero await before requestAccessToken)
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
