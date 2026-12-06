export type SyncProviderId = 'dropbox' | 'google-drive';

export interface RemoteFileMeta {
  path: string;          // Canonical relative path: 'meta/folders.json', 'songs/<id>.json', 'media/<id>.<ext>'
  name: string;
  size: number;
  modifiedTime: string;  // ISO 8601 from provider
  rev: string;           // Dropbox `rev`, Google Drive `md5Checksum || modifiedTime`
}

export interface SyncAccountInfo {
  provider: SyncProviderId;
  accountId: string;     // Stable immutable ID (Dropbox `account_id` / Google `permissionId` or `sub`)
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
}
