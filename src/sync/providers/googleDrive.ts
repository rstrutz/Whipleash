import { db as defaultDb, type WhipleashDB } from '../../db';
import {
  getSyncKV,
  setSyncKV,
  type GDriveAdapterState,
  type SyncAdapterState,
} from '../../db/syncKV';
import type { GoogleTokenResponse } from '../../types/google-gsi';
import {
  fetchWithTimeoutAndBackoff,
  JSON_FETCH_TIMEOUT_MS,
  MEDIA_FETCH_TIMEOUT_MS,
  SyncAuthError,
  SyncConflictError,
  SyncProviderError,
} from '../errors';
import {
  formatOAuthCallbackError,
  GDRIVE_OAUTH_STATE_STORAGE_KEY,
  stashOAuthReturnPath,
  type CapturedGoogleDriveCallback,
} from '../oauthCallback';
import type {
  ConnectLaunchResult,
  RemoteFileMeta,
  SyncAccountInfo,
  SyncProvider,
} from './types';

export const GOOGLE_DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.file';
export const DRIVE_FOLDER_MIME = 'application/vnd.google-apps.folder';
export const GDRIVE_MULTIPART_LIMIT_BYTES = 5 * 1024 * 1024; // 5 MB
export const GDRIVE_RESUMABLE_CHUNK_BYTES = 8 * 1024 * 1024; // 8 MB (multiple of 256 KiB)

const GDRIVE_TOKEN_SESSION_KEY = 'whipleash:gdriveToken';
const GSI_SCRIPT_SRC = 'https://accounts.google.com/gsi/client';
const GSI_LOAD_TIMEOUT_MS = 10_000;
const TOKEN_EXPIRY_BUFFER_MS = 60_000;
const CSRF_STATE_TTL_MS = 10 * 60_000; // 10 minutes

const IGNORED_OS_FILENAMES = new Set(['.ds_store', 'thumbs.db', 'desktop.ini']);

interface GDriveSessionToken {
  accessToken: string;
  expiresAt: number;
}

interface StoredGDriveOAuthState {
  state: string;
  startedAt: number;
}

interface DriveFileRecord {
  id: string;
  name: string;
  mimeType?: string;
  size?: string;
  createdTime?: string;
  modifiedTime?: string;
  md5Checksum?: string;
  trashed?: boolean;
}

export interface GoogleDriveProviderOptions {
  database?: WhipleashDB;
  fetchImpl?: typeof fetch;
}

let gsiScriptLoadPromise: Promise<void> | null = null;
let cachedGoogleClientId: string = readEnvGoogleClientId();

function readEnvGoogleClientId(): string {
  try {
    const env = (import.meta as ImportMeta & { env?: Record<string, string | undefined> }).env;
    return (env?.VITE_GOOGLE_CLIENT_ID ?? '').trim();
  } catch {
    return '';
  }
}

export function getEnvGoogleClientId(): string {
  return readEnvGoogleClientId();
}

export function primeGoogleClientIdCache(clientId: string): void {
  cachedGoogleClientId = clientId.trim() || readEnvGoogleClientId();
}

export function isIosStandaloneMode(): boolean {
  if (typeof navigator === 'undefined') return false;
  return navigator.standalone === true;
}

/**
 * Lazy-loads Google Identity Services ONLY when the user visits `/settings`
 * or clicks Connect / Reconnect Google Drive. Zero network request on cold `/` or `/library` boot.
 */
export function loadGoogleGsiScript(timeoutMs = GSI_LOAD_TIMEOUT_MS): Promise<void> {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return Promise.reject(new Error('Google Sign-In is unavailable in this environment.'));
  }

  if (window.google?.accounts?.oauth2?.initTokenClient) {
    return Promise.resolve();
  }

  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    return Promise.reject(new Error('You are offline. Reconnect to load Google Sign-In.'));
  }

  if (gsiScriptLoadPromise) {
    return gsiScriptLoadPromise;
  }

  gsiScriptLoadPromise = new Promise<void>((resolve, reject) => {
    let settled = false;

    const finishError = (message: string) => {
      if (settled) return;
      settled = true;
      globalThis.clearTimeout(timer);
      gsiScriptLoadPromise = null;
      reject(new Error(message));
    };

    const finishOk = () => {
      if (settled) return;
      settled = true;
      globalThis.clearTimeout(timer);
      if (window.google?.accounts?.oauth2?.initTokenClient) {
        resolve();
      } else {
        gsiScriptLoadPromise = null;
        reject(
          new Error(
            'Google Sign-In script loaded, but Google Identity Services failed to initialize.',
          ),
        );
      }
    };

    const timer = globalThis.setTimeout(() => {
      finishError(
        'Google Sign-In timed out while loading. A privacy shield or content blocker may be blocking accounts.google.com.',
      );
    }, timeoutMs);

    const existing = document.querySelector<HTMLScriptElement>(
      `script[src="${GSI_SCRIPT_SRC}"]`,
    );
    if (existing) {
      existing.addEventListener('load', finishOk, { once: true });
      existing.addEventListener(
        'error',
        () =>
          finishError(
            'Could not load Google Sign-In (blocked by privacy shield or network error).',
          ),
        { once: true },
      );
      return;
    }

    const script = document.createElement('script');
    script.src = GSI_SCRIPT_SRC;
    script.async = true;
    script.defer = true;
    script.dataset.whipleashGsi = '1';
    script.onload = finishOk;
    script.onerror = () => {
      script.remove();
      finishError(
        'Could not load Google Sign-In (blocked by privacy shield or network error).',
      );
    };
    document.head.appendChild(script);
  });

  return gsiScriptLoadPromise;
}

/**
 * Quietly preloads Google GSI when `/settings` mounts online so clicking
 * "Connect Google Drive" can invoke `requestAccessToken()` synchronously inside
 * the user gesture without tripping browser popup blockers.
 */
export function preloadGoogleGsiIfOnline(): void {
  if (typeof window === 'undefined') return;
  if (typeof navigator !== 'undefined' && !navigator.onLine) return;
  if (isIosStandaloneMode()) return;
  void loadGoogleGsiScript().catch(() => {
    // Non-fatal preload failure — explicit click surfaces the detailed error.
  });
}

function generateCsrfState(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function escapeDriveQueryValue(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

function parseCanonicalPath(path: string): { dir: 'meta' | 'songs' | 'media'; name: string } {
  const clean = path.replace(/^\/+/, '');
  const slashIdx = clean.indexOf('/');
  if (slashIdx <= 0) {
    throw new SyncProviderError(400, `Invalid canonical sync path: ${path}`, 'google-drive');
  }
  const dir = clean.slice(0, slashIdx);
  const name = clean.slice(slashIdx + 1);
  if (dir !== 'meta' && dir !== 'songs' && dir !== 'media') {
    throw new SyncProviderError(400, `Unsupported sync directory: ${dir}`, 'google-drive');
  }
  return { dir, name };
}

function isValidWhipleashFileName(dir: 'meta' | 'songs' | 'media', name: string): boolean {
  const trimmed = name.trim();
  if (!trimmed || trimmed.startsWith('.')) return false;
  if (trimmed.includes('/') || trimmed.includes('\\')) return false;
  if (IGNORED_OS_FILENAMES.has(trimmed.toLowerCase())) return false;
  if (dir === 'meta') return trimmed === 'folders.json' || trimmed === 'setlists.json';
  if (dir === 'songs') return trimmed.endsWith('.json') && trimmed.length > '.json'.length;
  return !trimmed.startsWith('.');
}

function buildMultipartBody(
  metadata: Record<string, unknown>,
  contentType: string,
  payload: ArrayBuffer | string,
): { body: Blob; boundary: string } {
  const boundary = `whipleash_${Math.random().toString(36).slice(2)}_${Date.now()}`;
  const preamble =
    `--${boundary}\r\n` +
    `Content-Type: application/json; charset=UTF-8\r\n\r\n` +
    `${JSON.stringify(metadata)}\r\n` +
    `--${boundary}\r\n` +
    `Content-Type: ${contentType}\r\n\r\n`;
  const closing = `\r\n--${boundary}--`;

  const body = new Blob([preamble, payload, closing], {
    type: `multipart/related; boundary=${boundary}`,
  });
  return { body, boundary };
}

function toArrayBuffer(data: ArrayBuffer | string): ArrayBuffer {
  if (typeof data === 'string') {
    const encoded = new TextEncoder().encode(data);
    return encoded.buffer.slice(encoded.byteOffset, encoded.byteOffset + encoded.byteLength);
  }
  return data;
}

function computeDriveRev(file: Pick<DriveFileRecord, 'md5Checksum' | 'modifiedTime' | 'id'>): string {
  return file.md5Checksum || file.modifiedTime || file.id;
}

export class GoogleDriveSyncProvider implements SyncProvider {
  readonly id = 'google-drive' as const;
  readonly supportsManualDrops = false;

  private readonly database: WhipleashDB;
  private readonly fetchImpl?: typeof fetch;
  private sessionToken: GDriveSessionToken | null = null;

  constructor(options: GoogleDriveProviderOptions = {}) {
    this.database = options.database ?? defaultDb;
    this.fetchImpl = options.fetchImpl;
  }

  private readTokenFromSession(): GDriveSessionToken | null {
    if (this.sessionToken) return this.sessionToken;
    if (typeof window === 'undefined') return null;
    try {
      const raw = window.sessionStorage.getItem(GDRIVE_TOKEN_SESSION_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw) as Partial<GDriveSessionToken>;
      if (
        typeof parsed.accessToken === 'string' &&
        parsed.accessToken.length > 0 &&
        typeof parsed.expiresAt === 'number' &&
        Number.isFinite(parsed.expiresAt)
      ) {
        this.sessionToken = { accessToken: parsed.accessToken, expiresAt: parsed.expiresAt };
        return this.sessionToken;
      }
      return null;
    } catch {
      return null;
    }
  }

  private saveSessionToken(accessToken: string, expiresInSec: number): GDriveSessionToken {
    const safeSec = Number.isFinite(expiresInSec) && expiresInSec > 0 ? expiresInSec : 3600;
    const token: GDriveSessionToken = {
      accessToken,
      expiresAt: Date.now() + safeSec * 1_000,
    };
    this.sessionToken = token;
    if (typeof window !== 'undefined') {
      try {
        window.sessionStorage.setItem(GDRIVE_TOKEN_SESSION_KEY, JSON.stringify(token));
      } catch {
        // Ignore sessionStorage restrictions
      }
    }
    return token;
  }

  private clearSessionToken(): void {
    this.sessionToken = null;
    if (typeof window !== 'undefined') {
      try {
        window.sessionStorage.removeItem(GDRIVE_TOKEN_SESSION_KEY);
      } catch {
        // Ignore sessionStorage restrictions
      }
    }
  }

  getValidSessionAccessToken(bufferMs = TOKEN_EXPIRY_BUFFER_MS): string | null {
    const token = this.readTokenFromSession();
    if (!token) return null;
    if (Date.now() >= token.expiresAt - bufferMs) return null;
    return token.accessToken;
  }

  hasExpiredSessionToken(): boolean {
    const token = this.readTokenFromSession();
    if (!token) return false;
    return Date.now() >= token.expiresAt - TOKEN_EXPIRY_BUFFER_MS;
  }

  async resolveClientId(): Promise<string> {
    try {
      const overrides = await getSyncKV('oauthOverrides', this.database);
      const resolved = overrides?.googleClientId?.trim() || readEnvGoogleClientId();
      cachedGoogleClientId = resolved;
      return resolved;
    } catch {
      const fallback = readEnvGoogleClientId();
      cachedGoogleClientId = fallback;
      return fallback;
    }
  }

  private async readGDriveState(): Promise<GDriveAdapterState> {
    const adapterState = await getSyncKV('adapterState', this.database);
    return {
      ...(adapterState?.gdrive ?? {}),
      dirIds: { ...(adapterState?.gdrive?.dirIds ?? {}) },
      pathMap: { ...(adapterState?.gdrive?.pathMap ?? {}) },
    };
  }

  private async writeGDriveState(next: GDriveAdapterState | undefined): Promise<void> {
    const existing: SyncAdapterState = {
      ...((await getSyncKV('adapterState', this.database)) ?? {}),
    };
    if (next) {
      existing.gdrive = next;
    } else {
      delete existing.gdrive;
    }
    await setSyncKV('adapterState', existing, this.database);
  }

  async isAuthenticated(): Promise<boolean> {
    return this.getValidSessionAccessToken() !== null;
  }

  private async authorizedFetch(
    url: string,
    init: RequestInit,
    timeoutMs: number,
    signal?: AbortSignal,
  ): Promise<Response> {
    const token = this.getValidSessionAccessToken(0);
    if (!token) {
      throw new SyncAuthError('Google Drive session expired. Please reconnect.', 'google-drive');
    }

    const headers = new Headers(init.headers);
    if (!headers.has('Authorization')) {
      headers.set('Authorization', `Bearer ${token}`);
    }

    const res = await fetchWithTimeoutAndBackoff(
      url,
      { ...init, headers },
      {
        timeoutMs,
        parentSignal: signal,
        fetchImpl: this.fetchImpl,
      },
    );

    if (res.status === 401) {
      this.clearSessionToken();
      throw new SyncAuthError('Google Drive session expired. Please reconnect.', 'google-drive');
    }

    return res;
  }

  /**
   * Fetches user identity exclusively via Drive `about?fields=user(permissionId,emailAddress,displayName)`
   * so ZERO additional OAuth consent scopes beyond `drive.file` are requested.
   */
  async getAccountInfo(signal?: AbortSignal): Promise<SyncAccountInfo> {
    const params = new URLSearchParams({
      fields: 'user(permissionId,emailAddress,displayName)',
    });
    const res = await this.authorizedFetch(
      `https://www.googleapis.com/drive/v3/about?${params.toString()}`,
      { method: 'GET' },
      JSON_FETCH_TIMEOUT_MS,
      signal,
    );

    if (!res.ok) {
      throw new SyncProviderError(res.status, await res.text(), 'google-drive');
    }

    const json = (await res.json()) as {
      user?: {
        permissionId?: string;
        emailAddress?: string;
        displayName?: string;
      };
    };

    const user = json.user;
    if (!user?.permissionId) {
      throw new SyncProviderError(
        500,
        'Google Drive profile response missing permissionId.',
        'google-drive',
      );
    }

    return {
      provider: 'google-drive',
      accountId: user.permissionId,
      ...(user.emailAddress ? { email: user.emailAddress } : {}),
      ...(user.displayName ? { displayName: user.displayName } : {}),
    };
  }

  private triggerCsrfProtectedRedirect(
    clientId: string,
    opts?: { promptAccountSelect?: boolean },
  ): ConnectLaunchResult {
    try {
      const state = generateCsrfState();
      const stored: StoredGDriveOAuthState = {
        state,
        startedAt: Date.now(),
      };
      window.localStorage.setItem(GDRIVE_OAUTH_STATE_STORAGE_KEY, JSON.stringify(stored));
      stashOAuthReturnPath();

      const params = new URLSearchParams({
        client_id: clientId,
        redirect_uri: `${window.location.origin}/`,
        response_type: 'token',
        scope: GOOGLE_DRIVE_SCOPE,
        include_granted_scopes: 'true',
        state,
      });
      if (opts?.promptAccountSelect) {
        params.set('prompt', 'select_account');
      }

      window.location.assign(`https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`);
      return { status: 'redirecting' };
    } catch (err) {
      return {
        status: 'error',
        message: err instanceof Error ? err.message : 'Failed to start Google Drive redirect.',
      };
    }
  }

  private requestGisPopupToken(
    clientId: string,
    opts?: { promptAccountSelect?: boolean },
  ): Promise<ConnectLaunchResult> {
    return new Promise<ConnectLaunchResult>((resolve) => {
      const oauth2 = window.google?.accounts?.oauth2;
      if (!oauth2?.initTokenClient) {
        resolve({
          status: 'error',
          message: 'Google Identity Services is not loaded. Please try again.',
        });
        return;
      }

      let settled = false;
      const done = (result: ConnectLaunchResult) => {
        if (settled) return;
        settled = true;
        resolve(result);
      };

      const client = oauth2.initTokenClient({
        client_id: clientId,
        scope: GOOGLE_DRIVE_SCOPE,
        callback: (response: GoogleTokenResponse) => {
          if (response.error) {
            if (response.error === 'access_denied') {
              done({ status: 'cancelled' });
              return;
            }
            done({
              status: 'error',
              message: formatOAuthCallbackError(
                'google-drive',
                response.error,
                response.error_description,
              ),
            });
            return;
          }

          if (!response.access_token) {
            done({
              status: 'error',
              message: 'Google Sign-In did not return an access token.',
            });
            return;
          }

          const expiresIn = Number(response.expires_in) || 3600;
          this.saveSessionToken(response.access_token, expiresIn);

          void this.getAccountInfo()
            .then(async (account) => {
              await setSyncKV(
                'activeConnection',
                {
                  provider: 'google-drive',
                  accountId: account.accountId,
                  accountEmail: account.email,
                  displayName: account.displayName,
                },
                this.database,
              );
              done({ status: 'connected', account });
            })
            .catch((err) => {
              this.clearSessionToken();
              done({
                status: 'error',
                message:
                  err instanceof Error
                    ? err.message
                    : 'Connected to Google, but failed to fetch Drive profile.',
              });
            });
        },
        error_callback: (err) => {
          if (err?.type === 'popup_closed') {
            done({ status: 'cancelled' });
            return;
          }
          if (err?.type === 'popup_failed_to_open') {
            done({
              status: 'popup-blocked',
              message:
                'Google Sign-In popup was blocked by your browser. Allow popups for Whipleash and try again.',
            });
            return;
          }
          done({
            status: 'error',
            message: err?.message || `Google Sign-In error: ${err?.type ?? 'unknown'}`,
          });
        },
      });

      try {
        client.requestAccessToken({
          prompt: opts?.promptAccountSelect ? 'select_account' : '',
        });
      } catch (err) {
        done({
          status: 'error',
          message: err instanceof Error ? err.message : 'Unable to launch Google Sign-In popup.',
        });
      }
    });
  }

  startAuth(opts?: { promptAccountSelect?: boolean }): Promise<ConnectLaunchResult> {
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      return Promise.resolve({
        status: 'offline',
        message: 'You are offline. Reconnect to the internet to sign in to Google Drive.',
      });
    }

    // Fast synchronous path: when Client ID and GSI are already ready (e.g. preloaded on /settings),
    // call requestAccessToken() immediately inside the user click gesture so popups are never blocked.
    if (
      !isIosStandaloneMode() &&
      cachedGoogleClientId &&
      typeof window !== 'undefined' &&
      window.google?.accounts?.oauth2?.initTokenClient
    ) {
      return this.requestGisPopupToken(cachedGoogleClientId, opts);
    }

    return this.startAuthAsync(opts);
  }

  private async startAuthAsync(opts?: {
    promptAccountSelect?: boolean;
  }): Promise<ConnectLaunchResult> {
    const clientId = await this.resolveClientId();
    if (!clientId) {
      return {
        status: 'missing-client-id',
        message:
          'Google OAuth Web Client ID is not configured. Open Advanced / Self-Hosting in Settings to provide a Client ID.',
      };
    }

    if (isIosStandaloneMode()) {
      return this.triggerCsrfProtectedRedirect(clientId, opts);
    }

    try {
      await loadGoogleGsiScript();
    } catch (err) {
      return {
        status: 'error',
        message:
          err instanceof Error
            ? err.message
            : 'Could not load Google Sign-In script.',
      };
    }

    return this.requestGisPopupToken(clientId, opts);
  }

  /**
   * Completes the CSRF-verified Google implicit redirect callback captured at boot.
   */
  async completeAuthCallback(
    callback: CapturedGoogleDriveCallback,
  ): Promise<ConnectLaunchResult> {
    let storedRaw: string | null = null;
    try {
      storedRaw = window.localStorage.getItem(GDRIVE_OAUTH_STATE_STORAGE_KEY);
      window.localStorage.removeItem(GDRIVE_OAUTH_STATE_STORAGE_KEY);
    } catch {
      storedRaw = null;
    }

    if (callback.error) {
      if (callback.error === 'access_denied') {
        return { status: 'cancelled' };
      }
      return {
        status: 'error',
        message: formatOAuthCallbackError(
          'google-drive',
          callback.error,
          callback.errorDescription,
        ),
      };
    }

    if (!callback.accessToken || !callback.state || !storedRaw) {
      return {
        status: 'error',
        message: 'Google sign-in state was missing or already consumed. Please try connecting again.',
      };
    }

    let stored: StoredGDriveOAuthState;
    try {
      stored = JSON.parse(storedRaw) as StoredGDriveOAuthState;
    } catch {
      return {
        status: 'error',
        message: 'Google sign-in state was corrupted. Please try connecting again.',
      };
    }

    if (
      !stored.state ||
      stored.state !== callback.state ||
      Date.now() - stored.startedAt > CSRF_STATE_TTL_MS
    ) {
      return {
        status: 'error',
        message: 'Google sign-in expired or failed CSRF validation. Please try connecting again.',
      };
    }

    this.saveSessionToken(callback.accessToken, callback.expiresIn ?? 3600);

    try {
      const account = await this.getAccountInfo();
      await setSyncKV(
        'activeConnection',
        {
          provider: 'google-drive',
          accountId: account.accountId,
          accountEmail: account.email,
          displayName: account.displayName,
        },
        this.database,
      );
      return { status: 'connected', account };
    } catch (err) {
      this.clearSessionToken();
      return {
        status: 'error',
        message:
          err instanceof Error ? err.message : 'Failed to verify Google Drive account info.',
      };
    }
  }

  async disconnect(): Promise<void> {
    const token = this.readTokenFromSession()?.accessToken;
    this.clearSessionToken();
    await this.writeGDriveState(undefined);

    if (token && typeof window !== 'undefined' && window.google?.accounts?.oauth2?.revoke) {
      try {
        window.google.accounts.oauth2.revoke(token);
      } catch {
        // Ignore revoke errors when offline
      }
    }
  }

  // -------------------------------------------------------------------------
  // Private Drive Folder Tree & File Helpers (all IDs stay in adapterState)
  // -------------------------------------------------------------------------

  private async queryDriveFiles(
    query: string,
    orderBy?: string,
    signal?: AbortSignal,
  ): Promise<DriveFileRecord[]> {
    const allFiles: DriveFileRecord[] = [];
    let pageToken: string | undefined;

    do {
      const params = new URLSearchParams({
        q: query,
        pageSize: '1000',
        spaces: 'drive',
        fields:
          'nextPageToken,files(id,name,mimeType,size,createdTime,modifiedTime,md5Checksum,trashed)',
      });
      if (orderBy) params.set('orderBy', orderBy);
      if (pageToken) params.set('pageToken', pageToken);

      const res = await this.authorizedFetch(
        `https://www.googleapis.com/drive/v3/files?${params.toString()}`,
        { method: 'GET' },
        JSON_FETCH_TIMEOUT_MS,
        signal,
      );
      if (!res.ok) {
        throw new SyncProviderError(res.status, await res.text(), 'google-drive');
      }

      const json = (await res.json()) as {
        files?: DriveFileRecord[];
        nextPageToken?: string;
      };
      if (Array.isArray(json.files)) {
        allFiles.push(...json.files);
      }
      pageToken = json.nextPageToken || undefined;
    } while (pageToken);

    return allFiles;
  }

  private async getDriveFileMeta(
    fileId: string,
    signal?: AbortSignal,
  ): Promise<DriveFileRecord | null> {
    const params = new URLSearchParams({
      fields: 'id,name,mimeType,size,createdTime,modifiedTime,md5Checksum,trashed',
    });
    const res = await this.authorizedFetch(
      `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?${params.toString()}`,
      { method: 'GET' },
      JSON_FETCH_TIMEOUT_MS,
      signal,
    );
    if (res.status === 404) return null;
    if (!res.ok) {
      throw new SyncProviderError(res.status, await res.text(), 'google-drive');
    }
    return (await res.json()) as DriveFileRecord;
  }

  private async ensureFolder(
    name: string,
    parentId?: string,
    cachedId?: string,
    signal?: AbortSignal,
  ): Promise<string> {
    if (cachedId) {
      const meta = await this.getDriveFileMeta(cachedId, signal);
      if (meta && !meta.trashed && meta.mimeType === DRIVE_FOLDER_MIME) {
        return meta.id;
      }
    }

    const escaped = escapeDriveQueryValue(name);
    const parentClause = parentId ? ` and '${escapeDriveQueryValue(parentId)}' in parents` : '';
    const query = `name='${escaped}' and mimeType='${DRIVE_FOLDER_MIME}' and trashed=false${parentClause}`;

    const matches = await this.queryDriveFiles(query, 'createdTime asc', signal);
    if (matches.length > 0) {
      return matches[0].id;
    }

    const metadata: Record<string, unknown> = {
      name,
      mimeType: DRIVE_FOLDER_MIME,
    };
    if (parentId) metadata.parents = [parentId];

    const res = await this.authorizedFetch(
      'https://www.googleapis.com/drive/v3/files?fields=id,name,mimeType,createdTime',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json; charset=UTF-8' },
        body: JSON.stringify(metadata),
      },
      JSON_FETCH_TIMEOUT_MS,
      signal,
    );
    if (!res.ok) {
      throw new SyncProviderError(res.status, await res.text(), 'google-drive');
    }

    const created = (await res.json()) as DriveFileRecord;
    return created.id;
  }

  private async ensureDirId(
    dir: 'meta' | 'songs' | 'media',
    signal?: AbortSignal,
  ): Promise<{ dirId: string; state: GDriveAdapterState }> {
    const state = await this.readGDriveState();
    const cachedDir = state.dirIds?.[dir];
    if (state.rootId && cachedDir) {
      return { dirId: cachedDir, state };
    }

    const rootId = await this.ensureFolder('Whipleash', undefined, state.rootId, signal);
    const dirId = await this.ensureFolder(dir, rootId, cachedDir, signal);

    const nextState: GDriveAdapterState = {
      ...state,
      rootId,
      dirIds: {
        ...(state.dirIds ?? {}),
        [dir]: dirId,
      },
      pathMap: { ...(state.pathMap ?? {}) },
    };
    await this.writeGDriveState(nextState);
    return { dirId, state: nextState };
  }

  private async resolveFileId(
    path: string,
    signal?: AbortSignal,
  ): Promise<{ fileId: string | null; dirId: string; state: GDriveAdapterState }> {
    const { dir, name } = parseCanonicalPath(path);
    const canonical = `${dir}/${name}`;
    const { dirId, state } = await this.ensureDirId(dir, signal);

    const cached = state.pathMap?.[canonical];
    if (cached) {
      return { fileId: cached, dirId, state };
    }

    const matches = await this.queryDriveFiles(
      `name='${escapeDriveQueryValue(name)}' and '${escapeDriveQueryValue(dirId)}' in parents and trashed=false`,
      'createdTime asc',
      signal,
    );
    if (matches.length > 0) {
      const foundId = matches[0].id;
      const nextState: GDriveAdapterState = {
        ...state,
        pathMap: {
          ...(state.pathMap ?? {}),
          [canonical]: foundId,
        },
      };
      await this.writeGDriveState(nextState);
      return { fileId: foundId, dirId, state: nextState };
    }

    return { fileId: null, dirId, state };
  }

  // -------------------------------------------------------------------------
  // SyncProvider File Methods
  // -------------------------------------------------------------------------

  async listFiles(
    dir: 'meta' | 'songs' | 'media',
    signal?: AbortSignal,
  ): Promise<RemoteFileMeta[]> {
    const { dirId, state } = await this.ensureDirId(dir, signal);
    const records = await this.queryDriveFiles(
      `'${escapeDriveQueryValue(dirId)}' in parents and trashed=false`,
      'createdTime asc',
      signal,
    );

    const nextPathMap: Record<string, string> = { ...(state.pathMap ?? {}) };
    const result: RemoteFileMeta[] = [];

    for (const file of records) {
      if (file.mimeType === DRIVE_FOLDER_MIME) continue;
      if (!isValidWhipleashFileName(dir, file.name)) continue;

      const canonicalPath = `${dir}/${file.name}`;
      nextPathMap[canonicalPath] = file.id;

      const parsedSize = file.size ? Number(file.size) : 0;
      result.push({
        path: canonicalPath,
        name: file.name,
        size: Number.isFinite(parsedSize) ? parsedSize : 0,
        modifiedTime: file.modifiedTime || file.createdTime || new Date(0).toISOString(),
        rev: computeDriveRev(file),
      });
    }

    await this.writeGDriveState({ ...state, pathMap: nextPathMap });
    return result;
  }

  async readFile(path: string, signal?: AbortSignal): Promise<{ data: ArrayBuffer; rev: string }> {
    const { dir } = parseCanonicalPath(path);
    const { fileId } = await this.resolveFileId(path, signal);
    if (!fileId) {
      throw new SyncProviderError(404, `File not found in Google Drive: ${path}`, 'google-drive');
    }

    const timeoutMs = dir === 'media' ? MEDIA_FETCH_TIMEOUT_MS : JSON_FETCH_TIMEOUT_MS;
    const [meta, contentRes] = await Promise.all([
      this.getDriveFileMeta(fileId, signal),
      this.authorizedFetch(
        `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media`,
        { method: 'GET' },
        timeoutMs,
        signal,
      ),
    ]);

    if (!contentRes.ok) {
      throw new SyncProviderError(contentRes.status, await contentRes.text(), 'google-drive');
    }

    const data = await contentRes.arrayBuffer();
    const rev = meta ? computeDriveRev(meta) : fileId;
    return { data, rev };
  }

  async writeFile(
    path: string,
    data: ArrayBuffer | string,
    opts?: { contentType: string; expectedRev?: string; signal?: AbortSignal },
  ): Promise<RemoteFileMeta> {
    const { dir, name } = parseCanonicalPath(path);
    const canonical = `${dir}/${name}`;
    const buffer = toArrayBuffer(data);
    const contentType = opts?.contentType || 'application/octet-stream';

    const { fileId: resolvedId, dirId, state } = await this.resolveFileId(canonical, opts?.signal);
    let existingFileId = resolvedId;

    // Optimistic concurrency guard: prevent silent clobber on simultaneous edits
    if (opts?.expectedRev) {
      if (!existingFileId) {
        throw new SyncConflictError(`Google Drive file missing for expected rev on ${canonical}.`, {
          path: canonical,
          expectedRev: opts.expectedRev,
        });
      }
      const meta = await this.getDriveFileMeta(existingFileId, opts.signal);
      if (!meta || meta.trashed) {
        throw new SyncConflictError(`Google Drive file was removed on ${canonical}.`, {
          path: canonical,
          expectedRev: opts.expectedRev,
        });
      }
      const actualRev = computeDriveRev(meta);
      if (actualRev !== opts.expectedRev) {
        throw new SyncConflictError(`Google Drive rev mismatch on ${canonical}.`, {
          path: canonical,
          expectedRev: opts.expectedRev,
          actualRev,
        });
      }
    } else if (existingFileId && dir !== 'media') {
      // Caller expected a brand-new JSON file, but another device already created it.
      const meta = await this.getDriveFileMeta(existingFileId, opts?.signal);
      if (meta && !meta.trashed) {
        throw new SyncConflictError(`Google Drive file already exists on ${canonical}.`, {
          path: canonical,
          actualRev: computeDriveRev(meta),
        });
      }
      existingFileId = null;
    }

    let uploaded: DriveFileRecord;

    if (buffer.byteLength <= GDRIVE_MULTIPART_LIMIT_BYTES) {
      const metadata: Record<string, unknown> = existingFileId
        ? { name, mimeType: contentType }
        : { name, mimeType: contentType, parents: [dirId] };
      const { body, boundary } = buildMultipartBody(metadata, contentType, buffer);

      const url = existingFileId
        ? `https://www.googleapis.com/upload/drive/v3/files/${encodeURIComponent(existingFileId)}?uploadType=multipart&fields=id,name,size,modifiedTime,md5Checksum`
        : 'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,size,modifiedTime,md5Checksum';

      const timeoutMs = dir === 'media' ? MEDIA_FETCH_TIMEOUT_MS : JSON_FETCH_TIMEOUT_MS;
      const res = await this.authorizedFetch(
        url,
        {
          method: existingFileId ? 'PATCH' : 'POST',
          headers: { 'Content-Type': `multipart/related; boundary=${boundary}` },
          body,
        },
        timeoutMs,
        opts?.signal,
      );

      if (!res.ok) {
        throw new SyncProviderError(res.status, await res.text(), 'google-drive');
      }
      uploaded = (await res.json()) as DriveFileRecord;
    } else {
      // Chunked Resumable Upload (> 5 MB / > 10 MB media): 8 MB chunks, 60s timeout per chunk
      const initUrl = existingFileId
        ? `https://www.googleapis.com/upload/drive/v3/files/${encodeURIComponent(existingFileId)}?uploadType=resumable&fields=id,name,size,modifiedTime,md5Checksum`
        : 'https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&fields=id,name,size,modifiedTime,md5Checksum';

      const metadata: Record<string, unknown> = existingFileId
        ? { name, mimeType: contentType }
        : { name, mimeType: contentType, parents: [dirId] };

      const initRes = await this.authorizedFetch(
        initUrl,
        {
          method: existingFileId ? 'PATCH' : 'POST',
          headers: {
            'Content-Type': 'application/json; charset=UTF-8',
            'X-Upload-Content-Type': contentType,
            'X-Upload-Content-Length': String(buffer.byteLength),
          },
          body: JSON.stringify(metadata),
        },
        JSON_FETCH_TIMEOUT_MS,
        opts?.signal,
      );

      if (!initRes.ok) {
        throw new SyncProviderError(initRes.status, await initRes.text(), 'google-drive');
      }

      const sessionUri = initRes.headers.get('Location') || initRes.headers.get('location');
      if (!sessionUri) {
        throw new SyncProviderError(
          500,
          'Google Drive resumable upload missing Location header.',
          'google-drive',
        );
      }

      const totalBytes = buffer.byteLength;
      let offset = 0;
      let finalRecord: DriveFileRecord | null = null;

      while (offset < totalBytes) {
        const end = Math.min(offset + GDRIVE_RESUMABLE_CHUNK_BYTES, totalBytes);
        const chunk = buffer.slice(offset, end);
        const isLastChunk = end >= totalBytes;

        const chunkRes = await this.authorizedFetch(
          sessionUri,
          {
            method: 'PUT',
            headers: {
              'Content-Type': contentType,
              'Content-Range': `bytes ${offset}-${end - 1}/${totalBytes}`,
            },
            body: chunk,
          },
          MEDIA_FETCH_TIMEOUT_MS,
          opts?.signal,
        );

        if (!isLastChunk && chunkRes.status === 308) {
          offset = end;
          continue;
        }

        if (chunkRes.ok) {
          finalRecord = (await chunkRes.json()) as DriveFileRecord;
          break;
        }

        throw new SyncProviderError(chunkRes.status, await chunkRes.text(), 'google-drive');
      }

      if (!finalRecord) {
        throw new SyncProviderError(
          500,
          'Google Drive resumable upload finished without file metadata.',
          'google-drive',
        );
      }
      uploaded = finalRecord;
    }

    await this.writeGDriveState({
      ...state,
      pathMap: {
        ...(state.pathMap ?? {}),
        [canonical]: uploaded.id,
      },
    });

    const parsedSize = uploaded.size ? Number(uploaded.size) : buffer.byteLength;
    return {
      path: canonical,
      name: uploaded.name || name,
      size: Number.isFinite(parsedSize) ? parsedSize : buffer.byteLength,
      modifiedTime: uploaded.modifiedTime || new Date().toISOString(),
      rev: computeDriveRev(uploaded),
    };
  }

  async deleteFile(path: string, signal?: AbortSignal): Promise<void> {
    const { dir, name } = parseCanonicalPath(path);
    const canonical = `${dir}/${name}`;
    const { fileId, state } = await this.resolveFileId(canonical, signal);
    if (!fileId) return;

    const res = await this.authorizedFetch(
      `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}`,
      { method: 'DELETE' },
      JSON_FETCH_TIMEOUT_MS,
      signal,
    );

    if (res.status !== 404 && !res.ok) {
      throw new SyncProviderError(res.status, await res.text(), 'google-drive');
    }

    const nextPathMap = { ...(state.pathMap ?? {}) };
    delete nextPathMap[canonical];
    await this.writeGDriveState({ ...state, pathMap: nextPathMap });
  }
}
