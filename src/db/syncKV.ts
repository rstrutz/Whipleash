import type { SyncProviderId } from '../sync/providers/types';
import { db as defaultDb, type WhipleashDB } from './index';
import type { EpochMs } from './schema';

export interface ActiveConnectionState {
  provider: SyncProviderId;
  accountId?: string;
  accountEmail?: string;
  displayName?: string;
}

export interface SyncRemoteIndexState {
  folders?: Record<string, EpochMs>;
  setlists?: Record<string, EpochMs>;
  songs?: Record<string, { updatedAt: EpochMs; remoteRev?: string; remoteModifiedTime?: string }>;
}

export interface DropboxAdapterState {
  accessToken: string;
  refreshToken?: string;
  expiresAt: EpochMs;
  account?: {
    provider: 'dropbox';
    accountId: string;
    email?: string;
    displayName?: string;
  };
}

export interface GDriveAdapterState {
  rootId?: string;
  dirIds?: Partial<Record<'meta' | 'songs' | 'media', string>>;
  pathMap?: Record<string, string>;
}

export interface OneDriveAdapterState {
  accessToken: string;
  refreshToken?: string;
  expiresAt: EpochMs;
  account?: {
    provider: 'onedrive';
    accountId: string;
    email?: string;
    displayName?: string;
  };
}

export interface WebDavAdapterState {
  serverUrl: string;
  username: string;
  password: string;
  baseFolder: string;
  accountId: string;
  displayName?: string;
}

export interface S3AdapterState {
  endpointUrl: string;
  bucket: string;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
  prefix: string;
  accountId: string;
  displayName?: string;
}

export interface SyncAdapterState {
  dropbox?: DropboxAdapterState;
  gdrive?: GDriveAdapterState;
  onedrive?: OneDriveAdapterState;
  webdav?: WebDavAdapterState;
  s3?: S3AdapterState;
}

export interface OAuthOverridesState {
  googleClientId?: string;
  dropboxAppKey?: string;
  onedriveClientId?: string;
}

export type MediaCacheMode = 'auto' | 'on-demand';

export interface SyncKVMap {
  activeConnection: ActiveConnectionState | null;
  syncRemoteIndex: SyncRemoteIndexState;
  adapterState: SyncAdapterState;
  lastSyncAt: EpochMs;
  hasUserEdited: boolean;
  oauthOverrides: OAuthOverridesState;
  mediaCacheMode: MediaCacheMode;
  seeded: EpochMs;
  localOnlySongIds: string[];
}

export type SyncKVKey = keyof SyncKVMap;

export function serializeSyncKVValue<K extends SyncKVKey>(value: SyncKVMap[K]): string {
  return JSON.stringify(value);
}

export function parseSyncKVValue<K extends SyncKVKey>(
  key: K,
  raw: string | undefined,
): SyncKVMap[K] | undefined {
  if (raw === undefined) return undefined;

  try {
    return JSON.parse(raw) as SyncKVMap[K];
  } catch {
    // Graceful fallback if raw primitive strings were ever written
    if (key === 'hasUserEdited') {
      return (raw === '1' || raw === 'true') as SyncKVMap[K];
    }
    if (key === 'lastSyncAt' || key === 'seeded') {
      const n = Number(raw);
      return (Number.isFinite(n) ? n : undefined) as SyncKVMap[K] | undefined;
    }
    return undefined;
  }
}

export async function getSyncKV<K extends SyncKVKey>(
  key: K,
  database: WhipleashDB = defaultDb,
): Promise<SyncKVMap[K] | undefined> {
  const row = await database.syncKV.get(key);
  if (!row) return undefined;
  return parseSyncKVValue(key, row.value);
}

export async function setSyncKV<K extends SyncKVKey>(
  key: K,
  value: SyncKVMap[K],
  database: WhipleashDB = defaultDb,
): Promise<void> {
  await database.syncKV.put({
    key,
    value: serializeSyncKVValue(value),
  });
}
