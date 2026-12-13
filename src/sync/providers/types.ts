export type SyncProviderId = 'dropbox' | 'google-drive' | 'onedrive' | 'webdav' | 's3';

export const PROVIDER_LABELS: Record<SyncProviderId, string> = {
  dropbox: 'Dropbox',
  'google-drive': 'Google Drive',
  onedrive: 'OneDrive',
  webdav: 'WebDAV',
  s3: 'S3 / R2',
};

export interface RemoteFileMeta {
  path: string;          // Canonical relative path: 'meta/folders.json', 'songs/<id>.json', 'media/<id>.<ext>'
  name: string;
  size: number;
  modifiedTime: string;  // ISO 8601 from provider
  rev: string;           // Provider revision / ETag / md5Checksum
}

export interface RemoteInboxEntry {
  path: string;          // Canonical relative path: 'Inbox/<file>' or 'Inbox/<Subfolder>/<file>'
  name: string;
  subfolder: string | null;
  size: number;
  modifiedTime: string;
}

export type ConnectionTestCategory =
  | 'ok'
  | 'offline'
  | 'cors-or-network'
  | 'auth-failed'
  | 'not-found'
  | 'invalid-config'
  | 'server-error';

export interface ConnectionTestResult {
  ok: boolean;
  category: ConnectionTestCategory;
  summary: string;
  detail?: string;
  httpStatus?: number;
}

export interface SyncAccountInfo {
  provider: SyncProviderId;
  accountId: string;     // Stable immutable ID (or normalized server/bucket identity)
  email?: string;
  displayName?: string;
}

export type ConnectLaunchResult =
  | { status: 'connected'; account: SyncAccountInfo }
  | { status: 'redirecting' }
  | { status: 'cancelled' }
  | { status: 'missing-client-id'; message: string }
  | { status: 'offline'; message: string }
  | { status: 'popup-blocked'; message: string }
  | { status: 'error'; message: string };

export interface SyncProvider {
  readonly id: SyncProviderId;
  readonly supportsManualDrops: boolean;

  isAuthenticated(): Promise<boolean>;
  getAccountInfo(signal?: AbortSignal): Promise<SyncAccountInfo>;
  startAuth(opts?: { promptAccountSelect?: boolean }): Promise<ConnectLaunchResult>;
  disconnect(): Promise<void>;

  listFiles(dir: 'meta' | 'songs' | 'media', signal?: AbortSignal): Promise<RemoteFileMeta[]>;
  readFile(path: string, signal?: AbortSignal): Promise<{ data: ArrayBuffer; rev: string }>;
  writeFile(
    path: string,
    data: ArrayBuffer | string,
    opts?: { contentType: string; expectedRev?: string; signal?: AbortSignal },
  ): Promise<RemoteFileMeta>; // Throws SyncConflictError on rev mismatch
  deleteFile(path: string, signal?: AbortSignal): Promise<void>;

  /** Optional manual-drop /Inbox/ operations (implemented when supportsManualDrops === true). */
  listInboxFiles?(signal?: AbortSignal): Promise<RemoteInboxEntry[]>;
  moveFile?(fromPath: string, toPath: string, signal?: AbortSignal): Promise<void>;
}
