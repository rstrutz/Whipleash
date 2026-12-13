import { db as defaultDb, type WhipleashDB } from '../../db';
import {
  getSyncKV,
  setSyncKV,
  type OneDriveAdapterState,
  type SyncAdapterState,
} from '../../db/syncKV';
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
  PKCE_STORAGE_KEY,
  stashOAuthReturnPath,
  type CapturedOneDriveCallback,
  type StoredPkceState,
} from '../oauthCallback';
import {
  computePkceChallenge,
  generateRandomBase64Url,
  PKCE_STATE_TTL_MS,
} from '../pkce';
import type {
  ConnectLaunchResult,
  RemoteFileMeta,
  RemoteInboxEntry,
  SyncAccountInfo,
  SyncProvider,
} from './types';

const ONEDRIVE_AUTH_URL = 'https://login.microsoftonline.com/consumers/oauth2/v2.0/authorize';
const ONEDRIVE_TOKEN_URL = 'https://login.microsoftonline.com/consumers/oauth2/v2.0/token';
const GRAPH_API_BASE = 'https://graph.microsoft.com/v1.0';
const ONEDRIVE_SCOPES = 'Files.ReadWrite.AppFolder offline_access User.Read';

export const ONEDRIVE_SIMPLE_UPLOAD_LIMIT_BYTES = 4 * 1024 * 1024; // 4 MB
// Microsoft Graph upload sessions require chunk sizes to be exact multiples of 320 KiB.
export const ONEDRIVE_CHUNK_SIZE_BYTES = 16 * 320 * 1024; // 5 MiB (5,242,880 bytes)
const TOKEN_REFRESH_BUFFER_MS = 60_000;

const IGNORED_OS_FILENAMES = new Set(['.ds_store', 'thumbs.db', 'desktop.ini']);

export const ONEDRIVE_SERVICE_READONLY_MESSAGE =
  'OneDrive is temporarily read-only for this account. Microsoft may still be setting up the app folder, or storage may be full. Open OneDrive once, wait a moment, then tap Sync Now.';

interface GraphDriveItem {
  id?: string;
  name?: string;
  size?: number;
  eTag?: string;
  cTag?: string;
  lastModifiedDateTime?: string;
  file?: Record<string, unknown>;
  folder?: { childCount?: number };
  '@microsoft.graph.downloadUrl'?: string;
}

export interface OneDriveProviderOptions {
  database?: WhipleashDB;
  fetchImpl?: typeof fetch;
}

function readEnvOneDriveClientId(): string {
  try {
    const env = (import.meta as ImportMeta & { env?: Record<string, string | undefined> }).env;
    return (env?.VITE_ONEDRIVE_CLIENT_ID ?? '').trim();
  } catch {
    return '';
  }
}

export function getEnvOneDriveClientId(): string {
  return readEnvOneDriveClientId();
}

function encodeGraphPath(relativePath: string): string {
  return relativePath
    .replace(/^\/+|\/+$/g, '')
    .split('/')
    .filter(Boolean)
    .map((segment) => encodeURIComponent(segment))
    .join('/');
}

function isMediaPath(path: string): boolean {
  return path.replace(/^\/+/, '').startsWith('media/');
}

function isValidWhipleashFileName(dir: 'meta' | 'songs' | 'media', name: string): boolean {
  const trimmed = name.trim();
  if (!trimmed || trimmed.startsWith('.')) return false;
  if (trimmed.includes('/') || trimmed.includes('\\')) return false;
  if (IGNORED_OS_FILENAMES.has(trimmed.toLowerCase())) return false;

  if (dir === 'meta') {
    return trimmed === 'folders.json' || trimmed === 'setlists.json';
  }
  if (dir === 'songs') {
    return trimmed.endsWith('.json') && trimmed.length > '.json'.length;
  }
  const dotIdx = trimmed.indexOf('.');
  return dotIdx !== 0;
}

function toArrayBuffer(data: ArrayBuffer | string): ArrayBuffer {
  if (typeof data === 'string') {
    const encoded = new TextEncoder().encode(data);
    return encoded.buffer.slice(encoded.byteOffset, encoded.byteOffset + encoded.byteLength);
  }
  return data;
}

function isServiceReadOnlyError(status: number, body: string): boolean {
  if (status !== 403) return false;
  const lower = body.toLowerCase();
  if (lower.includes('servicereadonly')) return true;
  try {
    const parsed = JSON.parse(body) as {
      error?: { code?: string; innerError?: { code?: string }; message?: string };
    };
    const code = (parsed.error?.code ?? '').toLowerCase();
    const innerCode = (parsed.error?.innerError?.code ?? '').toLowerCase();
    return code === 'servicereadonly' || innerCode === 'servicereadonly';
  } catch {
    return false;
  }
}

function buildGraphError(status: number, body: string): SyncProviderError {
  if (isServiceReadOnlyError(status, body)) {
    return new SyncProviderError(403, ONEDRIVE_SERVICE_READONLY_MESSAGE, 'onedrive');
  }
  return new SyncProviderError(status, body, 'onedrive');
}

export class OneDriveSyncProvider implements SyncProvider {
  readonly id = 'onedrive' as const;
  readonly supportsManualDrops = true;

  private readonly database: WhipleashDB;
  private readonly fetchImpl?: typeof fetch;
  private refreshInFlight: Promise<OneDriveAdapterState> | null = null;

  constructor(options: OneDriveProviderOptions = {}) {
    this.database = options.database ?? defaultDb;
    this.fetchImpl = options.fetchImpl;
  }

  async resolveClientId(): Promise<string> {
    try {
      const overrides = await getSyncKV('oauthOverrides', this.database);
      return overrides?.onedriveClientId?.trim() || readEnvOneDriveClientId();
    } catch {
      return readEnvOneDriveClientId();
    }
  }

  private async readState(): Promise<OneDriveAdapterState | undefined> {
    const adapterState = await getSyncKV('adapterState', this.database);
    return adapterState?.onedrive;
  }

  private async writeState(next: OneDriveAdapterState | undefined): Promise<void> {
    const existing: SyncAdapterState = {
      ...((await getSyncKV('adapterState', this.database)) ?? {}),
    };
    if (next) {
      existing.onedrive = next;
    } else {
      delete existing.onedrive;
    }
    await setSyncKV('adapterState', existing, this.database);
  }

  async isAuthenticated(): Promise<boolean> {
    const state = await this.readState();
    if (!state) return false;
    if (state.refreshToken && state.refreshToken.length > 0) return true;
    return Boolean(state.accessToken && Date.now() < state.expiresAt - TOKEN_REFRESH_BUFFER_MS);
  }

  private async refreshAccessToken(
    currentState: OneDriveAdapterState,
    signal?: AbortSignal,
  ): Promise<OneDriveAdapterState> {
    if (this.refreshInFlight) {
      return this.refreshInFlight;
    }

    const run = async (): Promise<OneDriveAdapterState> => {
      if (!currentState.refreshToken) {
        await this.writeState(undefined);
        throw new SyncAuthError('OneDrive session expired. Please reconnect.', 'onedrive');
      }

      const clientId = await this.resolveClientId();
      if (!clientId) {
        throw new SyncAuthError(
          'OneDrive Client ID is missing. Please reconnect in Settings.',
          'onedrive',
        );
      }

      const body = new URLSearchParams({
        client_id: clientId,
        grant_type: 'refresh_token',
        refresh_token: currentState.refreshToken,
        scope: ONEDRIVE_SCOPES,
      });

      const res = await fetchWithTimeoutAndBackoff(
        ONEDRIVE_TOKEN_URL,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: body.toString(),
        },
        {
          timeoutMs: JSON_FETCH_TIMEOUT_MS,
          parentSignal: signal,
          fetchImpl: this.fetchImpl,
        },
      );

      if (res.status === 400 || res.status === 401) {
        const text = await res.text();
        if (
          text.includes('invalid_grant') ||
          text.includes('interaction_required') ||
          res.status === 401
        ) {
          await this.writeState(undefined);
          throw new SyncAuthError('OneDrive authorization expired. Please reconnect.', 'onedrive');
        }
        throw new SyncProviderError(res.status, text, 'onedrive');
      }

      if (!res.ok) {
        throw new SyncProviderError(res.status, await res.text(), 'onedrive');
      }

      const json = (await res.json()) as {
        access_token?: string;
        refresh_token?: string;
        expires_in?: number;
      };
      if (!json.access_token) {
        await this.writeState(undefined);
        throw new SyncAuthError('OneDrive token refresh returned no access token.', 'onedrive');
      }

      const expiresInSec =
        typeof json.expires_in === 'number' && Number.isFinite(json.expires_in) && json.expires_in > 0
          ? json.expires_in
          : 3_600;

      // Microsoft Entra SPA refresh tokens rotate — always persist the newest refresh token.
      const updated: OneDriveAdapterState = {
        ...currentState,
        accessToken: json.access_token,
        refreshToken: json.refresh_token || currentState.refreshToken,
        expiresAt: Date.now() + expiresInSec * 1_000,
      };
      await this.writeState(updated);
      return updated;
    };

    this.refreshInFlight = run().finally(() => {
      this.refreshInFlight = null;
    });
    return this.refreshInFlight;
  }

  private async getValidAccessToken(signal?: AbortSignal): Promise<string> {
    const state = await this.readState();
    if (!state) {
      throw new SyncAuthError('Not connected to OneDrive.', 'onedrive');
    }

    if (state.accessToken && Date.now() < state.expiresAt - TOKEN_REFRESH_BUFFER_MS) {
      return state.accessToken;
    }

    const refreshed = await this.refreshAccessToken(state, signal);
    return refreshed.accessToken;
  }

  private async authorizedFetch(
    url: string,
    init: RequestInit,
    timeoutMs: number,
    signal?: AbortSignal,
  ): Promise<Response> {
    let token = await this.getValidAccessToken(signal);

    const makeRequest = async (accessToken: string): Promise<Response> => {
      const headers = new Headers(init.headers);
      headers.set('Authorization', `Bearer ${accessToken}`);
      return fetchWithTimeoutAndBackoff(
        url,
        { ...init, headers },
        {
          timeoutMs,
          parentSignal: signal,
          fetchImpl: this.fetchImpl,
        },
      );
    };

    let res = await makeRequest(token);

    if (res.status === 401) {
      const state = await this.readState();
      if (!state?.refreshToken) {
        await this.writeState(undefined);
        throw new SyncAuthError('OneDrive session expired. Please reconnect.', 'onedrive');
      }
      const refreshed = await this.refreshAccessToken(state, signal);
      token = refreshed.accessToken;
      res = await makeRequest(token);
      if (res.status === 401) {
        await this.writeState(undefined);
        throw new SyncAuthError('OneDrive session expired. Please reconnect.', 'onedrive');
      }
    }

    return res;
  }

  async getAccountInfo(signal?: AbortSignal): Promise<SyncAccountInfo> {
    const res = await this.authorizedFetch(
      `${GRAPH_API_BASE}/me?$select=id,displayName,userPrincipalName,mail`,
      { method: 'GET' },
      JSON_FETCH_TIMEOUT_MS,
      signal,
    );

    if (!res.ok) {
      throw buildGraphError(res.status, await res.text());
    }

    const data = (await res.json()) as {
      id?: string;
      displayName?: string;
      mail?: string;
      userPrincipalName?: string;
    };

    if (!data.id) {
      throw new SyncProviderError(500, 'OneDrive account payload missing user id.', 'onedrive');
    }

    const email = data.mail || data.userPrincipalName;
    const account: SyncAccountInfo = {
      provider: 'onedrive',
      accountId: data.id,
      ...(email ? { email } : {}),
      ...(data.displayName ? { displayName: data.displayName } : {}),
    };

    const existing = await this.readState();
    if (existing) {
      await this.writeState({
        ...existing,
        account: {
          provider: 'onedrive',
          accountId: account.accountId,
          email: account.email,
          displayName: account.displayName,
        },
      });
    }

    return account;
  }

  async startAuth(opts?: { promptAccountSelect?: boolean }): Promise<ConnectLaunchResult> {
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      return {
        status: 'offline',
        message: 'You are offline. Reconnect to the internet to sign in to OneDrive.',
      };
    }

    const clientId = await this.resolveClientId();
    if (!clientId) {
      return {
        status: 'missing-client-id',
        message:
          'OneDrive Client ID is not configured. Open Self-hosted / Advanced storage in Settings to provide a OneDrive Client ID.',
      };
    }

    if (typeof window === 'undefined' || !crypto?.subtle) {
      return {
        status: 'error',
        message: 'OneDrive sign-in requires a secure browser context (HTTPS or localhost).',
      };
    }

    try {
      const verifier = generateRandomBase64Url(64);
      const challenge = await computePkceChallenge(verifier);
      const state = generateRandomBase64Url(32);
      const redirectUri = `${window.location.origin}/`;

      const pkcePayload: StoredPkceState = {
        provider: 'onedrive',
        verifier,
        state,
        startedAt: Date.now(),
        redirectUri,
      };
      window.localStorage.setItem(PKCE_STORAGE_KEY, JSON.stringify(pkcePayload));
      stashOAuthReturnPath();

      const params = new URLSearchParams({
        client_id: clientId,
        response_type: 'code',
        redirect_uri: redirectUri,
        response_mode: 'query',
        scope: ONEDRIVE_SCOPES,
        code_challenge: challenge,
        code_challenge_method: 'S256',
        state,
      });
      if (opts?.promptAccountSelect) {
        params.set('prompt', 'select_account');
      }

      window.location.assign(`${ONEDRIVE_AUTH_URL}?${params.toString()}`);
      return { status: 'redirecting' };
    } catch (err) {
      return {
        status: 'error',
        message: err instanceof Error ? err.message : 'Failed to start OneDrive sign-in.',
      };
    }
  }

  async completeAuthCallback(callback: CapturedOneDriveCallback): Promise<ConnectLaunchResult> {
    let storedRaw: string | null = null;
    try {
      storedRaw = window.localStorage.getItem(PKCE_STORAGE_KEY);
      window.localStorage.removeItem(PKCE_STORAGE_KEY);
    } catch {
      storedRaw = null;
    }

    if (callback.error) {
      if (callback.error === 'access_denied') {
        return { status: 'cancelled' };
      }
      return {
        status: 'error',
        message: formatOAuthCallbackError('onedrive', callback.error, callback.errorDescription),
      };
    }

    if (!callback.code || !callback.state || !storedRaw) {
      return {
        status: 'error',
        message: 'OneDrive sign-in state was missing or already consumed. Please try connecting again.',
      };
    }

    let pkce: StoredPkceState;
    try {
      pkce = JSON.parse(storedRaw) as StoredPkceState;
    } catch {
      return {
        status: 'error',
        message: 'OneDrive sign-in state was corrupted. Please try connecting again.',
      };
    }

    if (
      pkce.provider !== 'onedrive' ||
      !pkce.verifier ||
      !pkce.state ||
      pkce.state !== callback.state ||
      Date.now() - pkce.startedAt > PKCE_STATE_TTL_MS
    ) {
      return {
        status: 'error',
        message: 'OneDrive sign-in expired or failed state validation. Please try connecting again.',
      };
    }

    const clientId = await this.resolveClientId();
    if (!clientId) {
      return {
        status: 'missing-client-id',
        message: 'OneDrive Client ID is not configured.',
      };
    }

    try {
      const body = new URLSearchParams({
        client_id: clientId,
        grant_type: 'authorization_code',
        code: callback.code,
        code_verifier: pkce.verifier,
        redirect_uri: pkce.redirectUri || `${window.location.origin}/`,
        scope: ONEDRIVE_SCOPES,
      });

      const res = await fetchWithTimeoutAndBackoff(
        ONEDRIVE_TOKEN_URL,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: body.toString(),
        },
        {
          timeoutMs: JSON_FETCH_TIMEOUT_MS,
          fetchImpl: this.fetchImpl,
        },
      );

      if (!res.ok) {
        const errBody = await res.text();
        return {
          status: 'error',
          message: `OneDrive token exchange failed (${res.status}): ${errBody.slice(0, 160)}`,
        };
      }

      const tokenJson = (await res.json()) as {
        access_token?: string;
        refresh_token?: string;
        expires_in?: number;
      };
      if (!tokenJson.access_token) {
        return {
          status: 'error',
          message: 'OneDrive token exchange returned no access token.',
        };
      }

      const expiresInSec =
        typeof tokenJson.expires_in === 'number' &&
        Number.isFinite(tokenJson.expires_in) &&
        tokenJson.expires_in > 0
          ? tokenJson.expires_in
          : 3_600;

      const adapterState: OneDriveAdapterState = {
        accessToken: tokenJson.access_token,
        refreshToken: tokenJson.refresh_token,
        expiresAt: Date.now() + expiresInSec * 1_000,
      };
      await this.writeState(adapterState);

      const account = await this.getAccountInfo();
      await setSyncKV(
        'activeConnection',
        {
          provider: 'onedrive',
          accountId: account.accountId,
          accountEmail: account.email,
          displayName: account.displayName,
        },
        this.database,
      );

      return { status: 'connected', account };
    } catch (err) {
      return {
        status: 'error',
        message: err instanceof Error ? err.message : 'OneDrive sign-in failed unexpectedly.',
      };
    }
  }

  async disconnect(): Promise<void> {
    await this.writeState(undefined);
  }

  private async listGraphChildren(
    relativeDir: string,
    signal?: AbortSignal,
  ): Promise<GraphDriveItem[]> {
    const encoded = encodeGraphPath(relativeDir);
    const items: GraphDriveItem[] = [];
    let nextUrl: string | null =
      `${GRAPH_API_BASE}/me/drive/special/approot:/${encoded}:/children?$select=id,name,size,eTag,cTag,lastModifiedDateTime,file,folder&$top=200`;

    while (nextUrl) {
      const res = await this.authorizedFetch(
        nextUrl,
        { method: 'GET' },
        JSON_FETCH_TIMEOUT_MS,
        signal,
      );

      if (res.status === 404) {
        return [];
      }
      if (!res.ok) {
        throw buildGraphError(res.status, await res.text());
      }

      const json = (await res.json()) as {
        value?: GraphDriveItem[];
        '@odata.nextLink'?: string;
      };
      if (Array.isArray(json.value)) {
        items.push(...json.value);
      }
      nextUrl = typeof json['@odata.nextLink'] === 'string' ? json['@odata.nextLink'] : null;
    }

    return items;
  }

  async listFiles(
    dir: 'meta' | 'songs' | 'media',
    signal?: AbortSignal,
  ): Promise<RemoteFileMeta[]> {
    const children = await this.listGraphChildren(dir, signal);
    const files: RemoteFileMeta[] = [];

    for (const item of children) {
      if (!item.file || !item.name) continue;
      if (!isValidWhipleashFileName(dir, item.name)) continue;
      const rev = item.eTag || item.cTag || item.lastModifiedDateTime || '';
      if (!rev) continue;
      files.push({
        path: `${dir}/${item.name}`,
        name: item.name,
        size: typeof item.size === 'number' && Number.isFinite(item.size) ? item.size : 0,
        modifiedTime: item.lastModifiedDateTime || new Date(0).toISOString(),
        rev,
      });
    }

    return files;
  }

  async readFile(path: string, signal?: AbortSignal): Promise<{ data: ArrayBuffer; rev: string }> {
    const encoded = encodeGraphPath(path);
    const timeoutMs = isMediaPath(path) ? MEDIA_FETCH_TIMEOUT_MS : JSON_FETCH_TIMEOUT_MS;

    const metaRes = await this.authorizedFetch(
      `${GRAPH_API_BASE}/me/drive/special/approot:/${encoded}?$select=id,name,size,eTag,cTag,lastModifiedDateTime,@microsoft.graph.downloadUrl`,
      { method: 'GET' },
      JSON_FETCH_TIMEOUT_MS,
      signal,
    );

    if (!metaRes.ok) {
      throw buildGraphError(metaRes.status, await metaRes.text());
    }

    const meta = (await metaRes.json()) as GraphDriveItem;
    const rev = meta.eTag || meta.cTag || meta.lastModifiedDateTime || '';
    const downloadUrl = meta['@microsoft.graph.downloadUrl'];

    if (downloadUrl) {
      // Pre-authenticated URL — omit Authorization header to avoid cross-origin CORS preflight failures.
      const dlRes = await fetchWithTimeoutAndBackoff(
        downloadUrl,
        { method: 'GET' },
        {
          timeoutMs,
          parentSignal: signal,
          fetchImpl: this.fetchImpl,
        },
      );
      if (!dlRes.ok) {
        throw buildGraphError(dlRes.status, await dlRes.text());
      }
      return { data: await dlRes.arrayBuffer(), rev };
    }

    const contentRes = await this.authorizedFetch(
      `${GRAPH_API_BASE}/me/drive/special/approot:/${encoded}:/content`,
      { method: 'GET' },
      timeoutMs,
      signal,
    );
    if (!contentRes.ok) {
      throw buildGraphError(contentRes.status, await contentRes.text());
    }
    const headerRev = contentRes.headers.get('ETag') || contentRes.headers.get('etag') || rev;
    return { data: await contentRes.arrayBuffer(), rev: headerRev };
  }

  async writeFile(
    path: string,
    data: ArrayBuffer | string,
    opts?: { contentType: string; expectedRev?: string; signal?: AbortSignal },
  ): Promise<RemoteFileMeta> {
    const buffer = toArrayBuffer(data);
    const cleanPath = path.replace(/^\/+/, '');
    const encoded = encodeGraphPath(cleanPath);
    const contentType = opts?.contentType || 'application/octet-stream';

    if (buffer.byteLength <= ONEDRIVE_SIMPLE_UPLOAD_LIMIT_BYTES) {
      const headers: Record<string, string> = {
        'Content-Type': contentType,
      };
      if (opts?.expectedRev) {
        headers['If-Match'] = opts.expectedRev;
      }

      const timeoutMs = isMediaPath(cleanPath) ? MEDIA_FETCH_TIMEOUT_MS : JSON_FETCH_TIMEOUT_MS;
      const res = await this.authorizedFetch(
        `${GRAPH_API_BASE}/me/drive/special/approot:/${encoded}:/content`,
        {
          method: 'PUT',
          headers,
          body: buffer,
        },
        timeoutMs,
        opts?.signal,
      );

      if (res.status === 412 || res.status === 409) {
        throw new SyncConflictError(`OneDrive write conflict on ${cleanPath}.`, {
          path: cleanPath,
          expectedRev: opts?.expectedRev,
        });
      }
      if (!res.ok) {
        throw buildGraphError(res.status, await res.text());
      }

      const item = (await res.json()) as GraphDriveItem;
      return {
        path: cleanPath,
        name: item.name || cleanPath.split('/').pop() || cleanPath,
        size: typeof item.size === 'number' ? item.size : buffer.byteLength,
        modifiedTime: item.lastModifiedDateTime || new Date().toISOString(),
        rev: item.eTag || item.cTag || item.lastModifiedDateTime || '',
      };
    }

    // Large media (> 4 MB): Graph Upload Session with 320 KiB-aligned chunks & 60s timeout per chunk
    const sessionHeaders: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    if (opts?.expectedRev) {
      sessionHeaders['If-Match'] = opts.expectedRev;
    }

    const sessionRes = await this.authorizedFetch(
      `${GRAPH_API_BASE}/me/drive/special/approot:/${encoded}:/createUploadSession`,
      {
        method: 'POST',
        headers: sessionHeaders,
        body: JSON.stringify({
          item: {
            '@microsoft.graph.conflictBehavior': 'replace',
          },
        }),
      },
      JSON_FETCH_TIMEOUT_MS,
      opts?.signal,
    );

    if (sessionRes.status === 412 || sessionRes.status === 409) {
      throw new SyncConflictError(`OneDrive upload session conflict on ${cleanPath}.`, {
        path: cleanPath,
        expectedRev: opts?.expectedRev,
      });
    }
    if (!sessionRes.ok) {
      throw buildGraphError(sessionRes.status, await sessionRes.text());
    }

    const sessionJson = (await sessionRes.json()) as { uploadUrl?: string };
    if (!sessionJson.uploadUrl) {
      throw new SyncProviderError(500, 'OneDrive upload session missing uploadUrl.', 'onedrive');
    }

    const totalBytes = buffer.byteLength;
    let offset = 0;
    let finalItem: GraphDriveItem | null = null;

    while (offset < totalBytes) {
      const endExclusive = Math.min(offset + ONEDRIVE_CHUNK_SIZE_BYTES, totalBytes);
      const chunk = buffer.slice(offset, endExclusive);
      const rangeEnd = endExclusive - 1;

      const chunkRes = await fetchWithTimeoutAndBackoff(
        sessionJson.uploadUrl,
        {
          method: 'PUT',
          headers: {
            'Content-Range': `bytes ${offset}-${rangeEnd}/${totalBytes}`,
            'Content-Type': 'application/octet-stream',
          },
          body: chunk,
        },
        {
          timeoutMs: MEDIA_FETCH_TIMEOUT_MS,
          parentSignal: opts?.signal,
          fetchImpl: this.fetchImpl,
        },
      );

      if (chunkRes.status === 412 || chunkRes.status === 409) {
        throw new SyncConflictError(`OneDrive chunked upload conflict on ${cleanPath}.`, {
          path: cleanPath,
          expectedRev: opts?.expectedRev,
        });
      }
      if (!chunkRes.ok && chunkRes.status !== 202) {
        throw buildGraphError(chunkRes.status, await chunkRes.text());
      }

      if (endExclusive >= totalBytes) {
        finalItem = (await chunkRes.json()) as GraphDriveItem;
      }

      offset = endExclusive;
    }

    return {
      path: cleanPath,
      name: finalItem?.name || cleanPath.split('/').pop() || cleanPath,
      size: typeof finalItem?.size === 'number' ? finalItem.size : totalBytes,
      modifiedTime: finalItem?.lastModifiedDateTime || new Date().toISOString(),
      rev: finalItem?.eTag || finalItem?.cTag || finalItem?.lastModifiedDateTime || '',
    };
  }

  async deleteFile(path: string, signal?: AbortSignal): Promise<void> {
    const encoded = encodeGraphPath(path);
    const res = await this.authorizedFetch(
      `${GRAPH_API_BASE}/me/drive/special/approot:/${encoded}`,
      { method: 'DELETE' },
      JSON_FETCH_TIMEOUT_MS,
      signal,
    );

    if (res.status === 404) {
      return;
    }
    if (!res.ok) {
      throw buildGraphError(res.status, await res.text());
    }
  }

  async listInboxFiles(signal?: AbortSignal): Promise<RemoteInboxEntry[]> {
    const rootItems = await this.listGraphChildren('Inbox', signal);
    const results: RemoteInboxEntry[] = [];
    const subfolders: string[] = [];

    for (const item of rootItems) {
      if (!item.name) continue;
      if (item.file) {
        results.push({
          path: `Inbox/${item.name}`,
          name: item.name,
          subfolder: null,
          size: typeof item.size === 'number' && Number.isFinite(item.size) ? item.size : 0,
          modifiedTime: item.lastModifiedDateTime || new Date(0).toISOString(),
        });
      } else if (item.folder) {
        const trimmed = item.name.trim();
        if (!trimmed || trimmed.startsWith('.') || trimmed.toLowerCase() === 'processed') continue;
        subfolders.push(item.name);
      }
    }

    for (const subfolder of subfolders) {
      const children = await this.listGraphChildren(`Inbox/${subfolder}`, signal);
      for (const child of children) {
        if (!child.file || !child.name) continue;
        results.push({
          path: `Inbox/${subfolder}/${child.name}`,
          name: child.name,
          subfolder,
          size: typeof child.size === 'number' && Number.isFinite(child.size) ? child.size : 0,
          modifiedTime: child.lastModifiedDateTime || new Date(0).toISOString(),
        });
      }
    }

    return results;
  }

  private async ensureFolderId(relativeDir: string, signal?: AbortSignal): Promise<string> {
    const segments = relativeDir.replace(/^\/+|\/+$/g, '').split('/').filter(Boolean);
    let currentPath = '';
    let lastId = '';

    for (const seg of segments) {
      const nextPath = currentPath ? `${currentPath}/${seg}` : seg;
      const encodedNext = encodeGraphPath(nextPath);

      const checkRes = await this.authorizedFetch(
        `${GRAPH_API_BASE}/me/drive/special/approot:/${encodedNext}?$select=id,folder`,
        { method: 'GET' },
        JSON_FETCH_TIMEOUT_MS,
        signal,
      );

      if (checkRes.ok) {
        const found = (await checkRes.json()) as GraphDriveItem;
        if (found.id) {
          lastId = found.id;
          currentPath = nextPath;
          continue;
        }
      } else if (checkRes.status !== 404) {
        throw buildGraphError(checkRes.status, await checkRes.text());
      }

      const parentEndpoint = currentPath
        ? `${GRAPH_API_BASE}/me/drive/special/approot:/${encodeGraphPath(currentPath)}:/children`
        : `${GRAPH_API_BASE}/me/drive/special/approot/children`;

      const createRes = await this.authorizedFetch(
        parentEndpoint,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            name: seg,
            folder: {},
            '@microsoft.graph.conflictBehavior': 'rename',
          }),
        },
        JSON_FETCH_TIMEOUT_MS,
        signal,
      );

      if (!createRes.ok) {
        throw buildGraphError(createRes.status, await createRes.text());
      }

      const created = (await createRes.json()) as GraphDriveItem;
      if (!created.id) {
        throw new SyncProviderError(500, `OneDrive folder creation failed for ${nextPath}.`, 'onedrive');
      }
      lastId = created.id;
      currentPath = nextPath;
    }

    return lastId;
  }

  async moveFile(fromPath: string, toPath: string, signal?: AbortSignal): Promise<void> {
    const cleanTo = toPath.replace(/^\/+/, '');
    const slashIdx = cleanTo.lastIndexOf('/');
    const parentDir = slashIdx > 0 ? cleanTo.slice(0, slashIdx) : '';
    const fileName = slashIdx >= 0 ? cleanTo.slice(slashIdx + 1) : cleanTo;

    const parentId = await this.ensureFolderId(parentDir, signal);
    const encodedFrom = encodeGraphPath(fromPath);

    const res = await this.authorizedFetch(
      `${GRAPH_API_BASE}/me/drive/special/approot:/${encodedFrom}?@microsoft.graph.conflictBehavior=rename`,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          parentReference: { id: parentId },
          name: fileName,
        }),
      },
      JSON_FETCH_TIMEOUT_MS,
      signal,
    );

    if (!res.ok) {
      throw buildGraphError(res.status, await res.text());
    }
  }
}
