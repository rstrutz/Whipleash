import { db as defaultDb, type WhipleashDB } from '../../db';
import {
  getSyncKV,
  setSyncKV,
  type SyncAdapterState,
  type WebDavAdapterState,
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
  normalizeWebDavEtag,
  parseWebDavPropfind,
  type WebDavPropfindEntry,
} from '../webdavXml';
import type {
  ConnectionTestResult,
  ConnectLaunchResult,
  RemoteFileMeta,
  RemoteInboxEntry,
  SyncAccountInfo,
  SyncProvider,
} from './types';

export const DEFAULT_WEBDAV_BASE_FOLDER = '/Whipleash/';

const IGNORED_OS_FILENAMES = new Set(['.ds_store', 'thumbs.db', 'desktop.ini']);

const PROPFIND_LIST_BODY =
  '<?xml version="1.0" encoding="utf-8"?>' +
  '<d:propfind xmlns:d="DAV:">' +
  '<d:prop><d:resourcetype/><d:getcontentlength/><d:getlastmodified/><d:getetag/></d:prop>' +
  '</d:propfind>';

const PROPFIND_META_BODY =
  '<?xml version="1.0" encoding="utf-8"?>' +
  '<d:propfind xmlns:d="DAV:">' +
  '<d:prop><d:getetag/><d:getlastmodified/><d:getcontentlength/><d:resourcetype/></d:prop>' +
  '</d:propfind>';

export interface WebDavConfigInput {
  serverUrl: string;
  username: string;
  password: string;
  baseFolder?: string;
}

export interface WebDavProviderOptions {
  database?: WhipleashDB;
  fetchImpl?: typeof fetch;
}

function encodeUtf8Base64(value: string): string {
  const bytes = new TextEncoder().encode(value);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

export function normalizeWebDavServerUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, '');
  const parsed = new URL(trimmed);
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Server URL must start with https:// or http://.');
  }
  return parsed.toString().replace(/\/+$/, '');
}

export function normalizeWebDavBaseFolder(raw?: string): string {
  const trimmed = (raw ?? '').trim();
  if (!trimmed) return DEFAULT_WEBDAV_BASE_FOLDER;
  if (trimmed === '/') return '/';
  const clean = trimmed.replace(/^\/+|\/+$/g, '').replace(/\/+/g, '/');
  return clean ? `/${clean}/` : '/';
}

function encodeRelativeSegments(relativePath: string): string {
  return relativePath
    .replace(/^\/+|\/+$/g, '')
    .split('/')
    .filter(Boolean)
    .map((seg) => encodeURIComponent(seg))
    .join('/');
}

function buildWebDavUrl(
  serverUrl: string,
  baseFolder: string,
  relativePath = '',
  trailingSlash = false,
): string {
  const baseSegments = encodeRelativeSegments(baseFolder);
  const relSegments = encodeRelativeSegments(relativePath);
  const parts = [serverUrl.replace(/\/+$/, '')];
  if (baseSegments) parts.push(baseSegments);
  if (relSegments) parts.push(relSegments);
  const joined = parts.join('/');
  return trailingSlash ? `${joined}/` : joined;
}

function buildBasicAuthHeader(username: string, password: string): string | null {
  if (!username && !password) return null;
  return `Basic ${encodeUtf8Base64(`${username}:${password}`)}`;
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

function isFetchNetworkOrCorsError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  if (err.name === 'TypeError') return true;
  const msg = err.message.toLowerCase();
  return (
    msg.includes('failed to fetch') ||
    msg.includes('networkerror') ||
    msg.includes('load failed')
  );
}

function appendCollisionSuffix(filePath: string): string {
  const clean = filePath.replace(/^\/+/, '');
  const slashIdx = clean.lastIndexOf('/');
  const dir = slashIdx >= 0 ? clean.slice(0, slashIdx + 1) : '';
  const name = slashIdx >= 0 ? clean.slice(slashIdx + 1) : clean;
  const dotIdx = name.lastIndexOf('.');
  const stamp = new Date().toISOString().replace(/[-:T.Z]/g, '').slice(0, 14);
  if (dotIdx > 0) {
    return `${dir}${name.slice(0, dotIdx)}-${stamp}${name.slice(dotIdx)}`;
  }
  return `${dir}${name}-${stamp}`;
}

function buildWebDavAccountId(serverUrl: string, username: string, baseFolder: string): string {
  const parsed = new URL(serverUrl);
  const userPart = username.trim().toLowerCase() || 'anon';
  return `webdav:${parsed.host.toLowerCase()}:${userPart}:${baseFolder}`;
}

function buildWebDavDisplayName(serverUrl: string, username: string): string {
  try {
    const host = new URL(serverUrl).host;
    return username.trim() ? `${username.trim()} @ ${host}` : host;
  } catch {
    return username.trim() || serverUrl;
  }
}

/**
 * Tests WebDAV connectivity before saving credentials, clearly distinguishing:
 * - Offline device
 * - Browser cross-origin / CORS or network blocks (`TypeError` while online)
 * - Rejected credentials (`401` / `403`)
 * - Missing folder / server path (`404`)
 */
export async function testWebDavConnection(
  input: WebDavConfigInput,
  opts?: { fetchImpl?: typeof fetch; signal?: AbortSignal; isOnline?: () => boolean },
): Promise<ConnectionTestResult> {
  const isOnline =
    opts?.isOnline ?? (() => (typeof navigator === 'undefined' ? true : navigator.onLine));
  if (!isOnline()) {
    return {
      ok: false,
      category: 'offline',
      summary: 'You are offline. Reconnect to the internet to test this server.',
    };
  }

  let serverUrl: string;
  try {
    serverUrl = normalizeWebDavServerUrl(input.serverUrl);
  } catch (err) {
    return {
      ok: false,
      category: 'invalid-config',
      summary: err instanceof Error ? err.message : 'Enter a valid server URL.',
    };
  }

  const baseFolder = normalizeWebDavBaseFolder(input.baseFolder);
  const auth = buildBasicAuthHeader(input.username, input.password);
  const headers: Record<string, string> = {
    Depth: '0',
    'Content-Type': 'application/xml; charset=utf-8',
  };
  if (auth) headers.Authorization = auth;

  const probe = async (url: string): Promise<Response> => {
    return fetchWithTimeoutAndBackoff(
      url,
      {
        method: 'PROPFIND',
        headers,
        body: PROPFIND_META_BODY,
      },
      {
        timeoutMs: JSON_FETCH_TIMEOUT_MS,
        maxRetries: 0,
        parentSignal: opts?.signal,
        fetchImpl: opts?.fetchImpl,
      },
    );
  };

  try {
    const targetUrl = buildWebDavUrl(serverUrl, baseFolder, '', true);
    const res = await probe(targetUrl);

    if (res.status === 207 || res.ok) {
      return {
        ok: true,
        category: 'ok',
        summary: 'Connection succeeded. Ready to sync.',
        httpStatus: res.status,
      };
    }

    if (res.status === 401 || res.status === 403) {
      return {
        ok: false,
        category: 'auth-failed',
        summary: 'Server rejected your credentials (401/403).',
        detail: 'Check your username, app password, and folder permissions.',
        httpStatus: res.status,
      };
    }

    if (res.status === 404) {
      // If baseFolder is non-root, probe serverUrl itself to see if the folder just needs to be created
      if (baseFolder !== '/') {
        const rootRes = await probe(`${serverUrl}/`);
        if (rootRes.status === 207 || rootRes.ok) {
          return {
            ok: true,
            category: 'ok',
            summary: `Server reachable. Folder ${baseFolder} will be created on first sync.`,
            httpStatus: rootRes.status,
          };
        }
        if (rootRes.status === 401 || rootRes.status === 403) {
          return {
            ok: false,
            category: 'auth-failed',
            summary: 'Server rejected your credentials (401/403).',
            detail: 'Check your username, app password, and folder permissions.',
            httpStatus: rootRes.status,
          };
        }
      }

      return {
        ok: false,
        category: 'not-found',
        summary: 'Server path or folder not found (404).',
        detail: 'Verify the full WebDAV endpoint URL and base folder path.',
        httpStatus: 404,
      };
    }

    return {
      ok: false,
      category: 'server-error',
      summary: `Server returned HTTP ${res.status}.`,
      detail: (await res.text().catch(() => '')).slice(0, 160) || undefined,
      httpStatus: res.status,
    };
  } catch (err) {
    if (isFetchNetworkOrCorsError(err)) {
      return {
        ok: false,
        category: 'cors-or-network',
        summary: 'Blocked by browser cross-origin (CORS) rules or unreachable server.',
        detail:
          'Allow this site origin, WebDAV methods (OPTIONS, GET, PUT, DELETE, MKCOL, MOVE), Authorization/Depth/Destination/If-Match/Overwrite headers, and expose ETag on your server.',
      };
    }

    return {
      ok: false,
      category: 'server-error',
      summary: err instanceof Error ? err.message : 'Connection test failed.',
    };
  }
}

export class WebDavSyncProvider implements SyncProvider {
  readonly id = 'webdav' as const;
  readonly supportsManualDrops = true;

  private readonly database: WhipleashDB;
  private readonly fetchImpl?: typeof fetch;
  private readonly ensuredDirs = new Set<string>();

  constructor(options: WebDavProviderOptions = {}) {
    this.database = options.database ?? defaultDb;
    this.fetchImpl = options.fetchImpl;
  }

  async readState(): Promise<WebDavAdapterState | undefined> {
    const adapterState = await getSyncKV('adapterState', this.database);
    return adapterState?.webdav;
  }

  private async writeState(next: WebDavAdapterState | undefined): Promise<void> {
    const existing: SyncAdapterState = {
      ...((await getSyncKV('adapterState', this.database)) ?? {}),
    };
    if (next) {
      existing.webdav = next;
    } else {
      delete existing.webdav;
    }
    await setSyncKV('adapterState', existing, this.database);
  }

  private async requireState(): Promise<WebDavAdapterState> {
    const state = await this.readState();
    if (!state?.serverUrl) {
      throw new SyncAuthError('Not connected to WebDAV.', 'webdav');
    }
    return state;
  }

  private async davFetch(
    state: WebDavAdapterState,
    url: string,
    init: RequestInit,
    timeoutMs: number,
    signal?: AbortSignal,
  ): Promise<Response> {
    const headers = new Headers(init.headers);
    const auth = buildBasicAuthHeader(state.username, state.password);
    if (auth) {
      headers.set('Authorization', auth);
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

    if (res.status === 401 || res.status === 403) {
      throw new SyncAuthError(
        'WebDAV credentials were rejected. Update your password in Settings.',
        'webdav',
      );
    }

    return res;
  }

  async isAuthenticated(): Promise<boolean> {
    const state = await this.readState();
    return Boolean(state?.serverUrl);
  }

  async getAccountInfo(): Promise<SyncAccountInfo> {
    const state = await this.requireState();
    return {
      provider: 'webdav',
      accountId: state.accountId,
      email: state.username || undefined,
      displayName: state.displayName || buildWebDavDisplayName(state.serverUrl, state.username),
    };
  }

  async startAuth(): Promise<ConnectLaunchResult> {
    const state = await this.readState();
    if (!state?.serverUrl) {
      return {
        status: 'error',
        message: 'Open Self-hosted / Advanced storage in Settings to configure WebDAV.',
      };
    }
    return {
      status: 'connected',
      account: await this.getAccountInfo(),
    };
  }

  /**
   * Validates, tests, and persists WebDAV credentials strictly in device-local `syncKV['adapterState']`.
   */
  async connectWithConfig(
    input: WebDavConfigInput,
    opts?: { skipTest?: boolean; signal?: AbortSignal },
  ): Promise<ConnectLaunchResult> {
    if (!opts?.skipTest) {
      const testRes = await testWebDavConnection(input, {
        fetchImpl: this.fetchImpl,
        signal: opts?.signal,
      });
      if (!testRes.ok) {
        if (testRes.category === 'offline') {
          return { status: 'offline', message: testRes.summary };
        }
        return {
          status: 'error',
          message: testRes.detail ? `${testRes.summary} ${testRes.detail}` : testRes.summary,
        };
      }
    }

    const serverUrl = normalizeWebDavServerUrl(input.serverUrl);
    const baseFolder = normalizeWebDavBaseFolder(input.baseFolder);
    const username = input.username.trim();
    const accountId = buildWebDavAccountId(serverUrl, username, baseFolder);
    const displayName = buildWebDavDisplayName(serverUrl, username);

    const state: WebDavAdapterState = {
      serverUrl,
      username,
      password: input.password,
      baseFolder,
      accountId,
      displayName,
    };

    this.ensuredDirs.clear();
    await this.writeState(state);
    await setSyncKV(
      'activeConnection',
      {
        provider: 'webdav',
        accountId,
        accountEmail: username || undefined,
        displayName,
      },
      this.database,
    );

    return {
      status: 'connected',
      account: {
        provider: 'webdav',
        accountId,
        email: username || undefined,
        displayName,
      },
    };
  }

  async disconnect(): Promise<void> {
    this.ensuredDirs.clear();
    await this.writeState(undefined);
  }

  private async ensureCollection(
    state: WebDavAdapterState,
    relativeDir: string,
    signal?: AbortSignal,
  ): Promise<void> {
    const baseSegments = state.baseFolder.replace(/^\/+|\/+$/g, '').split('/').filter(Boolean);
    const relSegments = relativeDir.replace(/^\/+|\/+$/g, '').split('/').filter(Boolean);
    const allSegments = [...baseSegments, ...relSegments];
    if (allSegments.length === 0) return;

    let current = state.serverUrl.replace(/\/+$/, '');
    for (const seg of allSegments) {
      current = `${current}/${encodeURIComponent(seg)}`;
      const dirUrl = `${current}/`;
      if (this.ensuredDirs.has(dirUrl)) continue;

      const res = await this.davFetch(
        state,
        dirUrl,
        { method: 'MKCOL' },
        JSON_FETCH_TIMEOUT_MS,
        signal,
      );

      // 201 Created, 405 Method Not Allowed (already exists), 301/302/200 OK
      if (res.status === 201 || res.status === 405 || res.status === 200 || res.status === 301) {
        this.ensuredDirs.add(dirUrl);
        continue;
      }
      if (!res.ok) {
        throw new SyncProviderError(res.status, await res.text(), 'webdav');
      }
      this.ensuredDirs.add(dirUrl);
    }
  }

  private async propfindSingle(
    state: WebDavAdapterState,
    fileUrl: string,
    signal?: AbortSignal,
  ): Promise<WebDavPropfindEntry | null> {
    const res = await this.davFetch(
      state,
      fileUrl,
      {
        method: 'PROPFIND',
        headers: {
          Depth: '0',
          'Content-Type': 'application/xml; charset=utf-8',
        },
        body: PROPFIND_META_BODY,
      },
      JSON_FETCH_TIMEOUT_MS,
      signal,
    );

    if (res.status === 404) {
      return null;
    }
    if (res.status !== 207 && !res.ok) {
      throw new SyncProviderError(res.status, await res.text(), 'webdav');
    }

    const xml = await res.text();
    const entries = parseWebDavPropfind(xml);
    return entries[0] ?? null;
  }

  private async propfindDir(
    state: WebDavAdapterState,
    relativeDir: string,
    signal?: AbortSignal,
  ): Promise<WebDavPropfindEntry[]> {
    const dirUrl = buildWebDavUrl(state.serverUrl, state.baseFolder, relativeDir, true);
    const res = await this.davFetch(
      state,
      dirUrl,
      {
        method: 'PROPFIND',
        headers: {
          Depth: '1',
          'Content-Type': 'application/xml; charset=utf-8',
        },
        body: PROPFIND_LIST_BODY,
      },
      JSON_FETCH_TIMEOUT_MS,
      signal,
    );

    if (res.status === 404) {
      return [];
    }
    if (res.status !== 207 && !res.ok) {
      throw new SyncProviderError(res.status, await res.text(), 'webdav');
    }

    const xml = await res.text();
    const requestedPathname = new URL(dirUrl).pathname;
    return parseWebDavPropfind(xml, requestedPathname);
  }

  async listFiles(
    dir: 'meta' | 'songs' | 'media',
    signal?: AbortSignal,
  ): Promise<RemoteFileMeta[]> {
    const state = await this.requireState();
    const entries = await this.propfindDir(state, dir, signal);
    const files: RemoteFileMeta[] = [];

    for (const entry of entries) {
      if (entry.isCollection) continue;
      if (!isValidWhipleashFileName(dir, entry.name)) continue;
      const rev = entry.etag || entry.modifiedTime;
      if (!rev) continue;
      files.push({
        path: `${dir}/${entry.name}`,
        name: entry.name,
        size: entry.size,
        modifiedTime: entry.modifiedTime,
        rev,
      });
    }

    return files;
  }

  async readFile(path: string, signal?: AbortSignal): Promise<{ data: ArrayBuffer; rev: string }> {
    const state = await this.requireState();
    const cleanPath = path.replace(/^\/+/, '');
    const url = buildWebDavUrl(state.serverUrl, state.baseFolder, cleanPath, false);
    const timeoutMs = isMediaPath(cleanPath) ? MEDIA_FETCH_TIMEOUT_MS : JSON_FETCH_TIMEOUT_MS;

    const res = await this.davFetch(state, url, { method: 'GET' }, timeoutMs, signal);
    if (!res.ok) {
      throw new SyncProviderError(res.status, await res.text(), 'webdav');
    }

    const etagNorm = normalizeWebDavEtag(res.headers.get('ETag') || res.headers.get('etag'));
    const lastModHeader = res.headers.get('Last-Modified');
    const fallbackMod =
      lastModHeader && Number.isFinite(Date.parse(lastModHeader))
        ? new Date(Date.parse(lastModHeader)).toISOString()
        : '';

    const data = await res.arrayBuffer();
    return { data, rev: etagNorm.value || fallbackMod };
  }

  async writeFile(
    path: string,
    data: ArrayBuffer | string,
    opts?: { contentType: string; expectedRev?: string; signal?: AbortSignal },
  ): Promise<RemoteFileMeta> {
    const state = await this.requireState();
    const cleanPath = path.replace(/^\/+/, '');
    const slashIdx = cleanPath.lastIndexOf('/');
    const parentDir = slashIdx > 0 ? cleanPath.slice(0, slashIdx) : '';
    const fileName = slashIdx >= 0 ? cleanPath.slice(slashIdx + 1) : cleanPath;

    await this.ensureCollection(state, parentDir, opts?.signal);

    const url = buildWebDavUrl(state.serverUrl, state.baseFolder, cleanPath, false);
    const buffer = toArrayBuffer(data);
    const headers: Record<string, string> = {
      'Content-Type': opts?.contentType || 'application/octet-stream',
    };

    // Lightweight PROPFIND Depth 0 conflict fallback (handles weak ETags W/"..." & servers ignoring If-Match)
    if (opts?.expectedRev) {
      const expectedNorm = normalizeWebDavEtag(opts.expectedRev).value || opts.expectedRev.trim();
      const currentRemote = await this.propfindSingle(state, url, opts.signal);
      if (currentRemote) {
        const actualRev = currentRemote.etag || currentRemote.modifiedTime;
        if (actualRev && actualRev !== expectedNorm) {
          throw new SyncConflictError(`WebDAV write conflict on ${cleanPath}.`, {
            path: cleanPath,
            expectedRev: expectedNorm,
            actualRev,
          });
        }
        // Only send strong If-Match header when the server uses strong ETags (weak ETags fail strong comparison)
        if (currentRemote.etag && !currentRemote.isWeakEtag) {
          headers['If-Match'] = `"${currentRemote.etag}"`;
        }
      }
    }

    const timeoutMs = isMediaPath(cleanPath) ? MEDIA_FETCH_TIMEOUT_MS : JSON_FETCH_TIMEOUT_MS;
    const res = await this.davFetch(
      state,
      url,
      {
        method: 'PUT',
        headers,
        body: buffer,
      },
      timeoutMs,
      opts?.signal,
    );

    if (res.status === 412) {
      throw new SyncConflictError(`WebDAV write conflict on ${cleanPath}.`, {
        path: cleanPath,
        expectedRev: opts?.expectedRev,
      });
    }
    if (!res.ok) {
      throw new SyncProviderError(res.status, await res.text(), 'webdav');
    }

    let rev = normalizeWebDavEtag(res.headers.get('ETag') || res.headers.get('etag')).value;
    let modifiedTime = new Date().toISOString();

    if (!rev) {
      const meta = await this.propfindSingle(state, url, opts?.signal).catch(() => null);
      if (meta) {
        rev = meta.etag || meta.modifiedTime;
        modifiedTime = meta.modifiedTime || modifiedTime;
      }
    }

    return {
      path: cleanPath,
      name: fileName,
      size: buffer.byteLength,
      modifiedTime,
      rev: rev || modifiedTime,
    };
  }

  async deleteFile(path: string, signal?: AbortSignal): Promise<void> {
    const state = await this.requireState();
    const cleanPath = path.replace(/^\/+/, '');
    const url = buildWebDavUrl(state.serverUrl, state.baseFolder, cleanPath, false);

    const res = await this.davFetch(state, url, { method: 'DELETE' }, JSON_FETCH_TIMEOUT_MS, signal);
    if (res.status === 404) {
      return;
    }
    if (!res.ok) {
      throw new SyncProviderError(res.status, await res.text(), 'webdav');
    }
  }

  async listInboxFiles(signal?: AbortSignal): Promise<RemoteInboxEntry[]> {
    const state = await this.requireState();
    const rootEntries = await this.propfindDir(state, 'Inbox', signal);
    const results: RemoteInboxEntry[] = [];
    const subfolders: string[] = [];

    for (const entry of rootEntries) {
      if (entry.isCollection) {
        const trimmed = entry.name.trim();
        if (!trimmed || trimmed.startsWith('.') || trimmed.toLowerCase() === 'processed') continue;
        subfolders.push(entry.name);
      } else {
        results.push({
          path: `Inbox/${entry.name}`,
          name: entry.name,
          subfolder: null,
          size: entry.size,
          modifiedTime: entry.modifiedTime,
        });
      }
    }

    for (const subfolder of subfolders) {
      const childEntries = await this.propfindDir(state, `Inbox/${subfolder}`, signal);
      for (const child of childEntries) {
        if (child.isCollection) continue;
        results.push({
          path: `Inbox/${subfolder}/${child.name}`,
          name: child.name,
          subfolder,
          size: child.size,
          modifiedTime: child.modifiedTime,
        });
      }
    }

    return results;
  }

  async moveFile(fromPath: string, toPath: string, signal?: AbortSignal): Promise<void> {
    const state = await this.requireState();
    const cleanFrom = fromPath.replace(/^\/+/, '');
    const cleanTo = toPath.replace(/^\/+/, '');
    const slashIdx = cleanTo.lastIndexOf('/');
    const parentDir = slashIdx > 0 ? cleanTo.slice(0, slashIdx) : '';

    await this.ensureCollection(state, parentDir, signal);

    const fromUrl = buildWebDavUrl(state.serverUrl, state.baseFolder, cleanFrom, false);
    const attemptMove = async (destPath: string): Promise<Response> => {
      const toUrl = buildWebDavUrl(state.serverUrl, state.baseFolder, destPath, false);
      return this.davFetch(
        state,
        fromUrl,
        {
          method: 'MOVE',
          headers: {
            Destination: toUrl,
            Overwrite: 'F',
          },
        },
        JSON_FETCH_TIMEOUT_MS,
        signal,
      );
    };

    let res = await attemptMove(cleanTo);
    if (res.status === 412) {
      // Destination already exists; retry once with timestamp suffix so processed drops never overwrite
      res = await attemptMove(appendCollisionSuffix(cleanTo));
    }

    if (!res.ok) {
      throw new SyncProviderError(res.status, await res.text(), 'webdav');
    }
  }
}
