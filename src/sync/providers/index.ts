import { db as defaultDb, type WhipleashDB } from '../../db';
import { getSyncKV, setSyncKV, type OAuthOverridesState } from '../../db/syncKV';
import { DropboxSyncProvider, getEnvDropboxAppKey } from './dropbox';
import {
  getEnvGoogleClientId,
  GoogleDriveSyncProvider,
  loadGoogleGsiScript,
  preloadGoogleGsiIfOnline,
  primeGoogleClientIdCache,
} from './googleDrive';
import { getEnvOneDriveClientId, OneDriveSyncProvider } from './onedrive';
import {
  DEFAULT_S3_PREFIX,
  DEFAULT_S3_REGION,
  S3SyncProvider,
  testS3Connection,
  type S3ConfigInput,
} from './s3';
import {
  PROVIDER_LABELS,
  type SyncProvider,
  type SyncProviderId,
} from './types';
import {
  DEFAULT_WEBDAV_BASE_FOLDER,
  testWebDavConnection,
  WebDavSyncProvider,
  type WebDavConfigInput,
} from './webdav';

export * from './types';
export {
  DEFAULT_S3_PREFIX,
  DEFAULT_S3_REGION,
  DEFAULT_WEBDAV_BASE_FOLDER,
  DropboxSyncProvider,
  getEnvDropboxAppKey,
  getEnvGoogleClientId,
  getEnvOneDriveClientId,
  GoogleDriveSyncProvider,
  loadGoogleGsiScript,
  OneDriveSyncProvider,
  preloadGoogleGsiIfOnline,
  S3SyncProvider,
  testS3Connection,
  testWebDavConnection,
  WebDavSyncProvider,
  type S3ConfigInput,
  type WebDavConfigInput,
};

export const dropboxProvider = new DropboxSyncProvider();
export const googleDriveProvider = new GoogleDriveSyncProvider();
export const oneDriveProvider = new OneDriveSyncProvider();
export const webDavProvider = new WebDavSyncProvider();
export const s3Provider = new S3SyncProvider();

export function getSyncProvider(id: SyncProviderId): SyncProvider {
  switch (id) {
    case 'dropbox':
      return dropboxProvider;
    case 'google-drive':
      return googleDriveProvider;
    case 'onedrive':
      return oneDriveProvider;
    case 'webdav':
      return webDavProvider;
    case 's3':
      return s3Provider;
  }
}

export function getProviderLabel(id: SyncProviderId): string {
  return PROVIDER_LABELS[id];
}

export function getProviderRootPath(id: SyncProviderId): string {
  switch (id) {
    case 'dropbox':
    case 'onedrive':
      return '/Apps/Whipleash/';
    case 'google-drive':
    case 'webdav':
      return '/Whipleash/';
    case 's3':
      return 'whipleash/';
  }
}

export async function getActiveProviderRootPath(
  id: SyncProviderId,
  database: WhipleashDB = defaultDb,
): Promise<string> {
  if (id === 'webdav') {
    const adapterState = await getSyncKV('adapterState', database);
    return adapterState?.webdav?.baseFolder || DEFAULT_WEBDAV_BASE_FOLDER;
  }
  if (id === 's3') {
    const adapterState = await getSyncKV('adapterState', database);
    const s3 = adapterState?.s3;
    if (s3?.bucket) {
      return s3.prefix ? `${s3.bucket}/${s3.prefix}` : `${s3.bucket}/`;
    }
  }
  return getProviderRootPath(id);
}

export function getEnvOAuthDefaults(): {
  dropboxAppKey: string;
  googleClientId: string;
  onedriveClientId: string;
} {
  return {
    dropboxAppKey: getEnvDropboxAppKey(),
    googleClientId: getEnvGoogleClientId(),
    onedriveClientId: getEnvOneDriveClientId(),
  };
}

export async function loadOAuthOverrides(
  database: WhipleashDB = defaultDb,
): Promise<OAuthOverridesState> {
  const overrides = (await getSyncKV('oauthOverrides', database)) ?? {};
  primeGoogleClientIdCache(overrides.googleClientId ?? '');
  return overrides;
}

export async function saveOAuthOverrides(
  patch: OAuthOverridesState,
  database: WhipleashDB = defaultDb,
): Promise<OAuthOverridesState> {
  const current = (await getSyncKV('oauthOverrides', database)) ?? {};
  const next: OAuthOverridesState = { ...current };

  if (patch.dropboxAppKey !== undefined) {
    const trimmed = patch.dropboxAppKey.trim();
    if (trimmed) next.dropboxAppKey = trimmed;
    else delete next.dropboxAppKey;
  }

  if (patch.googleClientId !== undefined) {
    const trimmed = patch.googleClientId.trim();
    if (trimmed) next.googleClientId = trimmed;
    else delete next.googleClientId;
  }

  if (patch.onedriveClientId !== undefined) {
    const trimmed = patch.onedriveClientId.trim();
    if (trimmed) next.onedriveClientId = trimmed;
    else delete next.onedriveClientId;
  }

  await setSyncKV('oauthOverrides', next, database);
  primeGoogleClientIdCache(next.googleClientId ?? '');
  return next;
}

export async function clearOAuthOverrides(
  database: WhipleashDB = defaultDb,
): Promise<OAuthOverridesState> {
  const empty: OAuthOverridesState = {};
  await setSyncKV('oauthOverrides', empty, database);
  primeGoogleClientIdCache('');
  return empty;
}
