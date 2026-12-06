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
import type { SyncProvider, SyncProviderId } from './types';

export * from './types';
export {
  DropboxSyncProvider,
  getEnvDropboxAppKey,
  GoogleDriveSyncProvider,
  getEnvGoogleClientId,
  loadGoogleGsiScript,
  preloadGoogleGsiIfOnline,
};

export const dropboxProvider = new DropboxSyncProvider();
export const googleDriveProvider = new GoogleDriveSyncProvider();

export function getSyncProvider(id: SyncProviderId): SyncProvider {
  return id === 'dropbox' ? dropboxProvider : googleDriveProvider;
}

export function getProviderLabel(id: SyncProviderId): string {
  return id === 'dropbox' ? 'Dropbox' : 'Google Drive';
}

export function getProviderRootPath(id: SyncProviderId): string {
  return id === 'dropbox' ? '/Apps/Whipleash/' : '/Whipleash/';
}

export function getEnvOAuthDefaults(): {
  dropboxAppKey: string;
  googleClientId: string;
} {
  return {
    dropboxAppKey: getEnvDropboxAppKey(),
    googleClientId: getEnvGoogleClientId(),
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
