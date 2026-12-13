import { db as defaultDb, type WhipleashDB } from '../../db';
import {
  getSyncKV,
  setSyncKV,
  type DropboxAdapterState,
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
  type CapturedDropboxCallback,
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

const DROPBOX_API_BASE = 'https://api.dropboxapi.com';
const DROPBOX_CONTENT_BASE = 'https://content.dropboxapi.com';
const DROPBOX_AUTH_URL = 'https://www.dropbox.com/oauth2/authorize';
const DROPBOX_TOKEN_URL = `${DROPBOX_API_BASE}/oauth2/token`;

export const DROPBOX_SIMPLE_UPLOAD_LIMIT_BYTES = 20 * 1024 * 1024; // 20 MB
export const DROPBOX_CHUNK_SIZE_BYTES = 8 * 1024 * 1024; // 8 MB
const TOKEN_REFRESH_BUFFER_MS = 60_000;

const IGNORED_OS_FILENAMES = new Set(['.ds_store', 'thumbs.db', 'desktop.ini']);

interface DropboxListEntry {
  '.tag': 'file' | 'folder' | 'deleted' | string;
  name: string;
  path_lower?: string;
  path_display?: string;
  size?: number;
  server_modified?: string;
  client_modified?: string;
  rev?: string;
}

interface DropboxUploadResult {
  name: string;
  size?: number;
  server_modified?: string;
  client_modified?: string;
  rev: string;
}

export interface DropboxProviderOptions {
  database?: WhipleashDB;
  fetchImpl?: typeof fetch;
}

function readEnvDropboxAppKey(): string {
  try {
    const env = (import.meta as ImportMeta & { env?: Record<string, string | undefined> }).env;
    return (env?.VITE_DROPBOX_APP_KEY ?? '').trim();
  } catch {
    return '';
  }
}

export function getEnvDropboxAppKey(): string {
  return readEnvDropboxAppKey();
}

/**
 * Dropbox requires non-ASCII characters inside `Dropbox-API-Arg` headers
 * to be escaped as `\uXXXX` sequences.
 */
function encodeDropboxApiArg(payload: unknown): string {
  return JSON.stringify(payload).replace(/[\u007f-\uffff]/g, (ch) => {
    return `\\u${ch.charCodeAt(0).toString(16).padStart(4, '0')}`;
  });
}

function toDropboxPath(relativePath: string): string {
  const clean = relativePath.replace(/^\/+/, '');
  return `/${clean}`;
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
  // media/
  const dotIdx = trimmed.indexOf('.');
  return dotIdx !== 0;
}

function isDropboxConflictBody(body: string): boolean {
  const lower = body.toLowerCase();
  return lower.includes('conflict');
}

function isDropboxNotFoundBody(body: string): boolean {
  const lower = body.toLowerCase();
  return lower.includes('not_found');
}

function toArrayBuffer(data: ArrayBuffer | string): ArrayBuffer {
  if (typeof data === 'string') {
    const encoded = new TextEncoder().encode(data);
    return encoded.buffer.slice(encoded.byteOffset, encoded.byteOffset + encoded.byteLength);
  }
  return data;
}

export class DropboxSyncProvider implements SyncProvider {
  readonly id = 'dropbox' as const;
  readonly supportsManualDrops = true;

  private readonly database: WhipleashDB;
  private readonly fetchImpl?: typeof fetch;
  private refreshInFlight: Promise<DropboxAdapterState> | null = null;

  constructor(options: DropboxProviderOptions = {}) {
    this.database = options.database ?? defaultDb;
    this.fetchImpl = options.fetchImpl;
  }

  async resolveAppKey(): Promise<string> {
    try {
      const overrides = await getSyncKV('oauthOverrides', this.database);
      return overrides?.dropboxAppKey?.trim() || readEnvDropboxAppKey();
    } catch {
      return readEnvDropboxAppKey();
    }
  }

  private async readDropboxState(): Promise<DropboxAdapterState | undefined> {
    const adapterState = await getSyncKV('adapterState', this.database);
    return adapterState?.dropbox;
  }

  private async writeDropboxState(next: DropboxAdapterState | undefined): Promise<void> {
    const existing: SyncAdapterState = {
      ...((await getSyncKV('adapterState', this.database)) ?? {}),
    };
    if (next) {
      existing.dropbox = next;
    } else {
      delete existing.dropbox;
    }
    await setSyncKV('adapterState', existing, this.database);
  }

  async isAuthenticated(): Promise<boolean> {
    const state = await this.readDropboxState();
    if (!state) return false;
    if (state.refreshToken && state.refreshToken.length > 0) return true;
    return Boolean(state.accessToken && Date.now() < state.expiresAt - TOKEN_REFRESH_BUFFER_MS);
  }

  private async refreshAccessToken(
    currentState: DropboxAdapterState,
    signal?: AbortSignal,
  ): Promise<DropboxAdapterState> {
    if (this.refreshInFlight) {
      return this.refreshInFlight;
    }

    const run = async (): Promise<DropboxAdapterState> => {
      if (!currentState.refreshToken) {
        await this.writeDropboxState(undefined);
        throw new SyncAuthError('Dropbox session expired. Please reconnect.', 'dropbox');
      }

      const appKey = await this.resolveAppKey();
      if (!appKey) {
        throw new SyncAuthError('Dropbox App Key is missing. Please reconnect in Settings.', 'dropbox');
      }

      const body = new URLSearchParams({
        grant_type: 'refresh_token',
        refresh_token: currentState.refreshToken,
        client_id: appKey,
      });

      const res = await fetchWithTimeoutAndBackoff(
        DROPBOX_TOKEN_URL,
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
        if (text.includes('invalid_grant') || res.status === 401) {
          await this.writeDropboxState(undefined);
          throw new SyncAuthError('Dropbox authorization expired. Please reconnect.', 'dropbox');
        }
        throw new SyncProviderError(res.status, text, 'dropbox');
      }

      if (!res.ok) {
        throw new SyncProviderError(res.status, await res.text(), 'dropbox');
      }

      const json = (await res.json()) as {
        access_token?: string;
        expires_in?: number;
      };
      if (!json.access_token) {
        await this.writeDropboxState(undefined);
        throw new SyncAuthError('Dropbox token refresh returned no access token.', 'dropbox');
      }

      const expiresInSec =
        typeof json.expires_in === 'number' && Number.isFinite(json.expires_in) && json.expires_in > 0
          ? json.expires_in
          : 14_400;

      const updated: DropboxAdapterState = {
        ...currentState,
        accessToken: json.access_token,
        expiresAt: Date.now() + expiresInSec * 1_000,
      };
      await this.writeDropboxState(updated);
      return updated;
    };

    this.refreshInFlight = run().finally(() => {
      this.refreshInFlight = null;
    });
    return this.refreshInFlight;
  }

  private async getValidAccessToken(signal?: AbortSignal): Promise<string> {
    const state = await this.readDropboxState();
    if (!state) {
      throw new SyncAuthError('Not connected to Dropbox.', 'dropbox');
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
      const state = await this.readDropboxState();
      if (!state?.refreshToken) {
        await this.writeDropboxState(undefined);
        throw new SyncAuthError('Dropbox session expired. Please reconnect.', 'dropbox');
      }
      const refreshed = await this.refreshAccessToken(state, signal);
      token = refreshed.accessToken;
      res = await makeRequest(token);
      if (res.status === 401) {
        await this.writeDropboxState(undefined);
        throw new SyncAuthError('Dropbox session expired. Please reconnect.', 'dropbox');
      }
    }

    return res;
  }

  async getAccountInfo(signal?: AbortSignal): Promise<SyncAccountInfo> {
    const res = await this.authorizedFetch(
      `${DROPBOX_API_BASE}/2/users/get_current_account`,
      { method: 'POST' },
      JSON_FETCH_TIMEOUT_MS,
      signal,
    );

    if (!res.ok) {
      throw new SyncProviderError(res.status, await res.text(), 'dropbox');
    }

    const data = (await res.json()) as {
      account_id?: string;
      email?: string;
      name?: { display_name?: string };
    };

    if (!data.account_id) {
      throw new SyncProviderError(500, 'Dropbox account payload missing account_id.', 'dropbox');
    }

    const account: SyncAccountInfo = {
      provider: 'dropbox',
      accountId: data.account_id,
      ...(data.email ? { email: data.email } : {}),
      ...(data.name?.display_name ? { displayName: data.name.display_name } : {}),
    };

    const existing = await this.readDropboxState();
    if (existing) {
      await this.writeDropboxState({
        ...existing,
        account: {
          provider: 'dropbox',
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
        message: 'You are offline. Reconnect to the internet to sign in to Dropbox.',
      };
    }

    const appKey = await this.resolveAppKey();
    if (!appKey) {
      return {
        status: 'missing-client-id',
        message:
          'Dropbox App Key is not configured. Open Advanced / Self-Hosting in Settings to provide a Dropbox App Key.',
      };
    }

    if (typeof window === 'undefined' || !crypto?.subtle) {
      return {
        status: 'error',
        message: 'Dropbox PKCE requires a secure browser context (HTTPS or localhost).',
      };
    }

    try {
      const verifier = generateRandomBase64Url(64);
      const challenge = await computePkceChallenge(verifier);
      const state = generateRandomBase64Url(32);
      const redirectUri = `${window.location.origin}/`;

      const pkcePayload: StoredPkceState = {
        provider: 'dropbox',
        verifier,
        state,
        startedAt: Date.now(),
        redirectUri,
      };
      window.localStorage.setItem(PKCE_STORAGE_KEY, JSON.stringify(pkcePayload));
      stashOAuthReturnPath();

      const params = new URLSearchParams({
        client_id: appKey,
        response_type: 'code',
        code_challenge: challenge,
        code_challenge_method: 'S256',
        token_access_type: 'offline',
        redirect_uri: redirectUri,
        state,
      });
      if (opts?.promptAccountSelect) {
        params.set('force_reapprove', 'true');
      }

      window.location.assign(`${DROPBOX_AUTH_URL}?${params.toString()}`);
      return { status: 'redirecting' };
    } catch (err) {
      return {
        status: 'error',
        message: err instanceof Error ? err.message : 'Failed to start Dropbox PKCE sign-in.',
      };
    }
  }

  /**
   * Completes the PKCE code exchange captured at boot by `oauthCallback.ts`.
   */
  async completeAuthCallback(callback: CapturedDropboxCallback): Promise<ConnectLaunchResult> {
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
        message: formatOAuthCallbackError('dropbox', callback.error, callback.errorDescription),
      };
    }

    if (!callback.code || !callback.state || !storedRaw) {
      return {
        status: 'error',
        message: 'Dropbox sign-in state was missing or already consumed. Please try connecting again.',
      };
    }

    let pkce: StoredPkceState;
    try {
      pkce = JSON.parse(storedRaw) as StoredPkceState;
    } catch {
      return {
        status: 'error',
        message: 'Dropbox sign-in state was corrupted. Please try connecting again.',
      };
    }

    if (
      (pkce.provider && pkce.provider !== 'dropbox') ||
      !pkce.verifier ||
      !pkce.state ||
      pkce.state !== callback.state ||
      Date.now() - pkce.startedAt > PKCE_STATE_TTL_MS
    ) {
      return {
        status: 'error',
        message: 'Dropbox sign-in expired or failed CSRF validation. Please try connecting again.',
      };
    }

    const appKey = await this.resolveAppKey();
    if (!appKey) {
      return {
        status: 'missing-client-id',
        message: 'Dropbox App Key is not configured.',
      };
    }

    try {
      const body = new URLSearchParams({
        grant_type: 'authorization_code',
        code: callback.code,
        client_id: appKey,
        code_verifier: pkce.verifier,
        redirect_uri: pkce.redirectUri || `${window.location.origin}/`,
      });

      const res = await fetchWithTimeoutAndBackoff(
        DROPBOX_TOKEN_URL,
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
          message: `Dropbox token exchange failed (${res.status}): ${errBody.slice(0, 160)}`,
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
          message: 'Dropbox token exchange returned no access token.',
        };
      }

      const expiresInSec =
        typeof tokenJson.expires_in === 'number' &&
        Number.isFinite(tokenJson.expires_in) &&
        tokenJson.expires_in > 0
          ? tokenJson.expires_in
          : 14_400;

      const adapterState: DropboxAdapterState = {
        accessToken: tokenJson.access_token,
        refreshToken: tokenJson.refresh_token,
        expiresAt: Date.now() + expiresInSec * 1_000,
      };
      await this.writeDropboxState(adapterState);

      const account = await this.getAccountInfo();
      await setSyncKV(
        'activeConnection',
        {
          provider: 'dropbox',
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
        message: err instanceof Error ? err.message : 'Dropbox sign-in failed unexpectedly.',
      };
    }
  }

  async disconnect(): Promise<void> {
    const state = await this.readDropboxState();
    await this.writeDropboxState(undefined);

    if (state?.accessToken && (typeof navigator === 'undefined' || navigator.onLine)) {
      try {
        await fetchWithTimeoutAndBackoff(
          `${DROPBOX_API_BASE}/2/auth/token/revoke`,
          {
            method: 'POST',
            headers: { Authorization: `Bearer ${state.accessToken}` },
          },
          {
            timeoutMs: 5_000,
            maxRetries: 0,
            fetchImpl: this.fetchImpl,
          },
        );
      } catch {
        // Best-effort revocation only
      }
    }
  }

  async listFiles(
    dir: 'meta' | 'songs' | 'media',
    signal?: AbortSignal,
  ): Promise<RemoteFileMeta[]> {
    const files: RemoteFileMeta[] = [];
    let cursor: string | null = null;
    let hasMore = false;

    const firstRes = await this.authorizedFetch(
      `${DROPBOX_API_BASE}/2/files/list_folder`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          path: `/${dir}`,
          recursive: false,
          include_deleted: false,
          include_non_downloadable_files: false,
        }),
      },
      JSON_FETCH_TIMEOUT_MS,
      signal,
    );

    if (firstRes.status === 409) {
      const body = await firstRes.text();
      if (isDropboxNotFoundBody(body)) {
        return [];
      }
      throw new SyncProviderError(firstRes.status, body, 'dropbox');
    }
    if (!firstRes.ok) {
      throw new SyncProviderError(firstRes.status, await firstRes.text(), 'dropbox');
    }

    const collect = (entries: DropboxListEntry[] | undefined) => {
      if (!Array.isArray(entries)) return;
      for (const entry of entries) {
        if (entry['.tag'] !== 'file') continue;
        if (!isValidWhipleashFileName(dir, entry.name)) continue;
        if (!entry.rev) continue;
        files.push({
          path: `${dir}/${entry.name}`,
          name: entry.name,
          size: typeof entry.size === 'number' && Number.isFinite(entry.size) ? entry.size : 0,
          modifiedTime: entry.server_modified || entry.client_modified || new Date(0).toISOString(),
          rev: entry.rev,
        });
      }
    };

    const firstJson = (await firstRes.json()) as {
      entries?: DropboxListEntry[];
      cursor?: string;
      has_more?: boolean;
    };
    collect(firstJson.entries);
    cursor = firstJson.cursor ?? null;
    hasMore = Boolean(firstJson.has_more && cursor);

    while (hasMore && cursor) {
      const nextRes = await this.authorizedFetch(
        `${DROPBOX_API_BASE}/2/files/list_folder/continue`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ cursor }),
        },
        JSON_FETCH_TIMEOUT_MS,
        signal,
      );
      if (!nextRes.ok) {
        throw new SyncProviderError(nextRes.status, await nextRes.text(), 'dropbox');
      }
      const nextJson = (await nextRes.json()) as {
        entries?: DropboxListEntry[];
        cursor?: string;
        has_more?: boolean;
      };
      collect(nextJson.entries);
      cursor = nextJson.cursor ?? null;
      hasMore = Boolean(nextJson.has_more && cursor);
    }

    return files;
  }

  async readFile(path: string, signal?: AbortSignal): Promise<{ data: ArrayBuffer; rev: string }> {
    const dbxPath = toDropboxPath(path);
    const timeoutMs = isMediaPath(path) ? MEDIA_FETCH_TIMEOUT_MS : JSON_FETCH_TIMEOUT_MS;

    const res = await this.authorizedFetch(
      `${DROPBOX_CONTENT_BASE}/2/files/download`,
      {
        method: 'POST',
        headers: {
          'Dropbox-API-Arg': encodeDropboxApiArg({ path: dbxPath }),
        },
      },
      timeoutMs,
      signal,
    );

    if (!res.ok) {
      throw new SyncProviderError(res.status, await res.text(), 'dropbox');
    }

    const resultHeader = res.headers.get('Dropbox-API-Result') || res.headers.get('dropbox-api-result');
    let rev = '';
    if (resultHeader) {
      try {
        const parsed = JSON.parse(resultHeader) as { rev?: string };
        rev = parsed.rev ?? '';
      } catch {
        rev = '';
      }
    }

    const data = await res.arrayBuffer();
    return { data, rev };
  }

  async writeFile(
    path: string,
    data: ArrayBuffer | string,
    opts?: { contentType: string; expectedRev?: string; signal?: AbortSignal },
  ): Promise<RemoteFileMeta> {
    const buffer = toArrayBuffer(data);
    const dbxPath = toDropboxPath(path);
    const mode = opts?.expectedRev
      ? { '.tag': 'update', update: opts.expectedRev }
      : { '.tag': 'add' };

    if (buffer.byteLength <= DROPBOX_SIMPLE_UPLOAD_LIMIT_BYTES) {
      const timeoutMs = isMediaPath(path) ? MEDIA_FETCH_TIMEOUT_MS : JSON_FETCH_TIMEOUT_MS;
      const res = await this.authorizedFetch(
        `${DROPBOX_CONTENT_BASE}/2/files/upload`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/octet-stream',
            'Dropbox-API-Arg': encodeDropboxApiArg({
              path: dbxPath,
              mode,
              autorename: false,
              mute: true,
            }),
          },
          body: buffer,
        },
        timeoutMs,
        opts?.signal,
      );

      if (res.status === 409) {
        const body = await res.text();
        if (isDropboxConflictBody(body)) {
          throw new SyncConflictError(`Dropbox write conflict on ${path}.`, {
            path,
            expectedRev: opts?.expectedRev,
          });
        }
        throw new SyncProviderError(res.status, body, 'dropbox');
      }

      if (!res.ok) {
        throw new SyncProviderError(res.status, await res.text(), 'dropbox');
      }

      const uploaded = (await res.json()) as DropboxUploadResult;
      return {
        path: path.replace(/^\/+/, ''),
        name: uploaded.name,
        size: uploaded.size ?? buffer.byteLength,
        modifiedTime: uploaded.server_modified || uploaded.client_modified || new Date().toISOString(),
        rev: uploaded.rev,
      };
    }

    // Large media (> 20 MB): Chunked upload session (8 MB chunks, 60s timeout per chunk)
    const totalBytes = buffer.byteLength;
    const firstChunk = buffer.slice(0, Math.min(DROPBOX_CHUNK_SIZE_BYTES, totalBytes));
    const startRes = await this.authorizedFetch(
      `${DROPBOX_CONTENT_BASE}/2/files/upload_session/start`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/octet-stream',
          'Dropbox-API-Arg': encodeDropboxApiArg({ close: false }),
        },
        body: firstChunk,
      },
      MEDIA_FETCH_TIMEOUT_MS,
      opts?.signal,
    );

    if (!startRes.ok) {
      throw new SyncProviderError(startRes.status, await startRes.text(), 'dropbox');
    }

    const { session_id: sessionId } = (await startRes.json()) as { session_id: string };
    let offset = firstChunk.byteLength;

    while (offset + DROPBOX_CHUNK_SIZE_BYTES < totalBytes) {
      const nextEnd = offset + DROPBOX_CHUNK_SIZE_BYTES;
      const chunk = buffer.slice(offset, nextEnd);
      const appendRes = await this.authorizedFetch(
        `${DROPBOX_CONTENT_BASE}/2/files/upload_session/append_v2`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/octet-stream',
            'Dropbox-API-Arg': encodeDropboxApiArg({
              cursor: { session_id: sessionId, offset },
              close: false,
            }),
          },
          body: chunk,
        },
        MEDIA_FETCH_TIMEOUT_MS,
        opts?.signal,
      );

      if (!appendRes.ok) {
        throw new SyncProviderError(appendRes.status, await appendRes.text(), 'dropbox');
      }
      offset = nextEnd;
    }

    const finalChunk = buffer.slice(offset, totalBytes);
    const finishRes = await this.authorizedFetch(
      `${DROPBOX_CONTENT_BASE}/2/files/upload_session/finish`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/octet-stream',
          'Dropbox-API-Arg': encodeDropboxApiArg({
            cursor: { session_id: sessionId, offset },
            commit: {
              path: dbxPath,
              mode,
              autorename: false,
              mute: true,
            },
          }),
        },
        body: finalChunk,
      },
      MEDIA_FETCH_TIMEOUT_MS,
      opts?.signal,
    );

    if (finishRes.status === 409) {
      const body = await finishRes.text();
      if (isDropboxConflictBody(body)) {
        throw new SyncConflictError(`Dropbox chunked upload conflict on ${path}.`, {
          path,
          expectedRev: opts?.expectedRev,
        });
      }
      throw new SyncProviderError(finishRes.status, body, 'dropbox');
    }

    if (!finishRes.ok) {
      throw new SyncProviderError(finishRes.status, await finishRes.text(), 'dropbox');
    }

    const uploaded = (await finishRes.json()) as DropboxUploadResult;
    return {
      path: path.replace(/^\/+/, ''),
      name: uploaded.name,
      size: uploaded.size ?? totalBytes,
      modifiedTime: uploaded.server_modified || uploaded.client_modified || new Date().toISOString(),
      rev: uploaded.rev,
    };
  }

  async deleteFile(path: string, signal?: AbortSignal): Promise<void> {
    const dbxPath = toDropboxPath(path);
    const res = await this.authorizedFetch(
      `${DROPBOX_API_BASE}/2/files/delete_v2`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: dbxPath }),
      },
      JSON_FETCH_TIMEOUT_MS,
      signal,
    );

    if (res.status === 409) {
      const body = await res.text();
      if (isDropboxNotFoundBody(body)) {
        return;
      }
      throw new SyncProviderError(res.status, body, 'dropbox');
    }
    if (!res.ok) {
      throw new SyncProviderError(res.status, await res.text(), 'dropbox');
    }
  }

  private async listDropboxFolderRaw(
    dbxPath: string,
    signal?: AbortSignal,
  ): Promise<DropboxListEntry[]> {
    const entries: DropboxListEntry[] = [];
    const firstRes = await this.authorizedFetch(
      `${DROPBOX_API_BASE}/2/files/list_folder`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          path: dbxPath,
          recursive: false,
          include_deleted: false,
          include_non_downloadable_files: false,
        }),
      },
      JSON_FETCH_TIMEOUT_MS,
      signal,
    );

    if (firstRes.status === 409) {
      const body = await firstRes.text();
      if (isDropboxNotFoundBody(body)) {
        return [];
      }
      throw new SyncProviderError(firstRes.status, body, 'dropbox');
    }
    if (!firstRes.ok) {
      throw new SyncProviderError(firstRes.status, await firstRes.text(), 'dropbox');
    }

    const firstJson = (await firstRes.json()) as {
      entries?: DropboxListEntry[];
      cursor?: string;
      has_more?: boolean;
    };
    if (Array.isArray(firstJson.entries)) entries.push(...firstJson.entries);
    let cursor = firstJson.cursor ?? null;
    let hasMore = Boolean(firstJson.has_more && cursor);

    while (hasMore && cursor) {
      const nextRes = await this.authorizedFetch(
        `${DROPBOX_API_BASE}/2/files/list_folder/continue`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ cursor }),
        },
        JSON_FETCH_TIMEOUT_MS,
        signal,
      );
      if (!nextRes.ok) {
        throw new SyncProviderError(nextRes.status, await nextRes.text(), 'dropbox');
      }
      const nextJson = (await nextRes.json()) as {
        entries?: DropboxListEntry[];
        cursor?: string;
        has_more?: boolean;
      };
      if (Array.isArray(nextJson.entries)) entries.push(...nextJson.entries);
      cursor = nextJson.cursor ?? null;
      hasMore = Boolean(nextJson.has_more && cursor);
    }

    return entries;
  }

  async listInboxFiles(signal?: AbortSignal): Promise<RemoteInboxEntry[]> {
    const rootEntries = await this.listDropboxFolderRaw('/Inbox', signal);
    const results: RemoteInboxEntry[] = [];
    const subfolders: string[] = [];

    for (const entry of rootEntries) {
      if (entry['.tag'] === 'file') {
        results.push({
          path: `Inbox/${entry.name}`,
          name: entry.name,
          subfolder: null,
          size: typeof entry.size === 'number' && Number.isFinite(entry.size) ? entry.size : 0,
          modifiedTime: entry.server_modified || entry.client_modified || new Date(0).toISOString(),
        });
      } else if (entry['.tag'] === 'folder') {
        const name = entry.name.trim();
        if (!name || name.startsWith('.') || name.toLowerCase() === 'processed') continue;
        subfolders.push(entry.name);
      }
    }

    for (const subfolder of subfolders) {
      const childEntries = await this.listDropboxFolderRaw(`/Inbox/${subfolder}`, signal);
      for (const child of childEntries) {
        if (child['.tag'] !== 'file') continue;
        results.push({
          path: `Inbox/${subfolder}/${child.name}`,
          name: child.name,
          subfolder,
          size: typeof child.size === 'number' && Number.isFinite(child.size) ? child.size : 0,
          modifiedTime: child.server_modified || child.client_modified || new Date(0).toISOString(),
        });
      }
    }

    return results;
  }

  async moveFile(fromPath: string, toPath: string, signal?: AbortSignal): Promise<void> {
    const res = await this.authorizedFetch(
      `${DROPBOX_API_BASE}/2/files/move_v2`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          from_path: toDropboxPath(fromPath),
          to_path: toDropboxPath(toPath),
          autorename: true,
        }),
      },
      JSON_FETCH_TIMEOUT_MS,
      signal,
    );

    if (!res.ok) {
      throw new SyncProviderError(res.status, await res.text(), 'dropbox');
    }
  }
}
