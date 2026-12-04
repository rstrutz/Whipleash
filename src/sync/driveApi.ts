export const DRIVE_FOLDER_MIME = 'application/vnd.google-apps.folder';
export const MULTIPART_UPLOAD_LIMIT_BYTES = 5_242_880; // 5 MB
export const BACKOFF_DELAYS_MS = [1000, 2000, 4000] as const;
export const JSON_FETCH_TIMEOUT_MS = 15_000;  // 15s for metadata & JSON requests
export const MEDIA_FETCH_TIMEOUT_MS = 60_000; // 60s for binary media transfers

export interface DriveFileRecord {
  id: string;
  name: string;
  mimeType?: string;
  size?: string;
  createdTime?: string;
  modifiedTime?: string;
  trashed?: boolean;
}

export class DriveAuthError extends Error {
  readonly status = 401;

  constructor(message = 'Google Drive session expired. Please reconnect.') {
    super(message);
    this.name = 'DriveAuthError';
  }
}

export class DriveApiError extends Error {
  readonly status: number;
  readonly body: string;

  constructor(status: number, body: string) {
    super(`Google Drive API error (${status}): ${body.slice(0, 200)}`);
    this.name = 'DriveApiError';
    this.status = status;
    this.body = body;
  }
}

export class DriveTimeoutError extends Error {
  readonly timeoutMs: number;

  constructor(timeoutMs: number) {
    super(`Network request timed out after ${Math.round(timeoutMs / 1000)}s. Check your connection and try again.`);
    this.name = 'DriveTimeoutError';
    this.timeoutMs = timeoutMs;
  }
}

export interface DriveApiOptions {
  getAccessToken: () => string | null;
  fetchImpl?: typeof fetch;
  sleepImpl?: (ms: number) => Promise<void>;
  jsonTimeoutMs?: number;
  mediaTimeoutMs?: number;
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function escapeDriveQueryValue(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

function buildMultipartBody(
  metadata: Record<string, unknown>,
  contentType: string,
  payload: string | ArrayBuffer,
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

export interface DriveApiClient {
  listFiles: (query: string, orderBy?: string) => Promise<DriveFileRecord[]>;
  getFileMeta: (fileId: string) => Promise<DriveFileRecord | null>;
  ensureFolder: (name: string, parentId?: string, cachedId?: string | null) => Promise<string>;
  downloadJson: <T>(fileId: string) => Promise<T>;
  uploadJson: (
    name: string,
    parentId: string,
    data: unknown,
    existingFileId?: string | null,
  ) => Promise<DriveFileRecord>;
  uploadMediaBinary: (
    name: string,
    parentId: string,
    mimeType: string,
    data: ArrayBuffer,
  ) => Promise<DriveFileRecord>;
  downloadBinary: (fileId: string) => Promise<ArrayBuffer>;
}

export function createDriveApi(options: DriveApiOptions): DriveApiClient {
  const fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
  const sleepImpl = options.sleepImpl ?? defaultSleep;
  const jsonTimeoutMs = options.jsonTimeoutMs ?? JSON_FETCH_TIMEOUT_MS;
  const mediaTimeoutMs = options.mediaTimeoutMs ?? MEDIA_FETCH_TIMEOUT_MS;

  async function fetchWithTimeout(
    url: string,
    init: RequestInit,
    timeoutMs: number,
  ): Promise<Response> {
    const controller = new AbortController();
    let timedOut = false;

    const timer = globalThis.setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);

    const externalSignal = init.signal;
    const onExternalAbort = () => controller.abort();
    if (externalSignal) {
      if (externalSignal.aborted) {
        controller.abort();
      } else {
        externalSignal.addEventListener('abort', onExternalAbort, { once: true });
      }
    }

    try {
      return await fetchImpl(url, { ...init, signal: controller.signal });
    } catch (err) {
      if (timedOut) {
        throw new DriveTimeoutError(timeoutMs);
      }
      throw err;
    } finally {
      globalThis.clearTimeout(timer);
      externalSignal?.removeEventListener('abort', onExternalAbort);
    }
  }

  async function requestWithBackoff(
    url: string,
    init: RequestInit,
    timeoutMs: number = jsonTimeoutMs,
  ): Promise<Response> {
    const token = options.getAccessToken();
    if (!token) {
      throw new DriveAuthError();
    }

    const headers = new Headers(init.headers);
    if (!headers.has('Authorization')) {
      headers.set('Authorization', `Bearer ${token}`);
    }

    let attempt = 0;
    while (true) {
      const response = await fetchWithTimeout(url, { ...init, headers }, timeoutMs);

      if (response.status === 401) {
        throw new DriveAuthError();
      }

      if (
        (response.status === 429 || (response.status >= 500 && response.status <= 599)) &&
        attempt < BACKOFF_DELAYS_MS.length
      ) {
        const delay = BACKOFF_DELAYS_MS[attempt];
        attempt += 1;
        await sleepImpl(delay);
        continue;
      }

      return response;
    }
  }

  /**
   * Full pagination: ALWAYS passes pageSize=1000 and loops nextPageToken until exhausted.
   */
  async function listFiles(query: string, orderBy?: string): Promise<DriveFileRecord[]> {
    const allFiles: DriveFileRecord[] = [];
    let pageToken: string | undefined;

    do {
      const params = new URLSearchParams({
        q: query,
        pageSize: '1000',
        spaces: 'drive',
        fields: 'nextPageToken,files(id,name,mimeType,size,createdTime,modifiedTime,trashed)',
      });
      if (orderBy) params.set('orderBy', orderBy);
      if (pageToken) params.set('pageToken', pageToken);

      const res = await requestWithBackoff(
        `https://www.googleapis.com/drive/v3/files?${params.toString()}`,
        { method: 'GET' },
        jsonTimeoutMs,
      );

      if (!res.ok) {
        throw new DriveApiError(res.status, await res.text());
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

  async function getFileMeta(fileId: string): Promise<DriveFileRecord | null> {
    const params = new URLSearchParams({
      fields: 'id,name,mimeType,size,createdTime,modifiedTime,trashed',
    });
    const res = await requestWithBackoff(
      `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?${params.toString()}`,
      { method: 'GET' },
      jsonTimeoutMs,
    );
    if (res.status === 404) return null;
    if (!res.ok) {
      throw new DriveApiError(res.status, await res.text());
    }
    return (await res.json()) as DriveFileRecord;
  }

  /**
   * Deterministic folder resolution:
   * 1. Validate cachedId (if still alive & not trashed, adopt).
   * 2. Query matching folders ordered by createdTime asc and adopt the oldest match.
   * 3. Only create a new folder if zero matches exist.
   */
  async function ensureFolder(
    name: string,
    parentId?: string,
    cachedId?: string | null,
  ): Promise<string> {
    if (cachedId) {
      const meta = await getFileMeta(cachedId);
      if (meta && !meta.trashed && meta.mimeType === DRIVE_FOLDER_MIME) {
        return meta.id;
      }
    }

    const escaped = escapeDriveQueryValue(name);
    const parentClause = parentId ? ` and '${escapeDriveQueryValue(parentId)}' in parents` : '';
    const query = `name='${escaped}' and mimeType='${DRIVE_FOLDER_MIME}' and trashed=false${parentClause}`;

    const matches = await listFiles(query, 'createdTime asc');
    if (matches.length > 0) {
      return matches[0].id;
    }

    const metadata: Record<string, unknown> = {
      name,
      mimeType: DRIVE_FOLDER_MIME,
    };
    if (parentId) metadata.parents = [parentId];

    const res = await requestWithBackoff(
      'https://www.googleapis.com/drive/v3/files?fields=id,name,mimeType,createdTime',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json; charset=UTF-8' },
        body: JSON.stringify(metadata),
      },
      jsonTimeoutMs,
    );

    if (!res.ok) {
      throw new DriveApiError(res.status, await res.text());
    }
    const created = (await res.json()) as DriveFileRecord;
    return created.id;
  }

  async function downloadJson<T>(fileId: string): Promise<T> {
    const res = await requestWithBackoff(
      `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media`,
      { method: 'GET' },
      jsonTimeoutMs,
    );
    if (!res.ok) {
      throw new DriveApiError(res.status, await res.text());
    }
    return (await res.json()) as T;
  }

  async function uploadJson(
    name: string,
    parentId: string,
    data: unknown,
    existingFileId?: string | null,
  ): Promise<DriveFileRecord> {
    const serialized = JSON.stringify(data);
    const metadata: Record<string, unknown> = existingFileId
      ? { name, mimeType: 'application/json' }
      : { name, mimeType: 'application/json', parents: [parentId] };

    const { body, boundary } = buildMultipartBody(
      metadata,
      'application/json; charset=UTF-8',
      serialized,
    );

    const url = existingFileId
      ? `https://www.googleapis.com/upload/drive/v3/files/${encodeURIComponent(existingFileId)}?uploadType=multipart&fields=id,name,size,modifiedTime`
      : 'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,size,modifiedTime';

    const res = await requestWithBackoff(
      url,
      {
        method: existingFileId ? 'PATCH' : 'POST',
        headers: { 'Content-Type': `multipart/related; boundary=${boundary}` },
        body,
      },
      jsonTimeoutMs,
    );

    if (!res.ok) {
      throw new DriveApiError(res.status, await res.text());
    }
    return (await res.json()) as DriveFileRecord;
  }

  /**
   * Immutable binary media upload:
   * - <= 5 MB (5_242_880 bytes): uploadType=multipart
   * - >  5 MB: uploadType=resumable
   */
  async function uploadMediaBinary(
    name: string,
    parentId: string,
    mimeType: string,
    data: ArrayBuffer,
  ): Promise<DriveFileRecord> {
    const safeMime = mimeType || 'application/octet-stream';

    if (data.byteLength <= MULTIPART_UPLOAD_LIMIT_BYTES) {
      const { body, boundary } = buildMultipartBody(
        { name, mimeType: safeMime, parents: [parentId] },
        safeMime,
        data,
      );

      const res = await requestWithBackoff(
        'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,size,mimeType,modifiedTime',
        {
          method: 'POST',
          headers: { 'Content-Type': `multipart/related; boundary=${boundary}` },
          body,
        },
        mediaTimeoutMs,
      );
      if (!res.ok) {
        throw new DriveApiError(res.status, await res.text());
      }
      return (await res.json()) as DriveFileRecord;
    }

    // Resumable upload (> 5 MB)
    const initRes = await requestWithBackoff(
      'https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&fields=id,name,size,mimeType,modifiedTime',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json; charset=UTF-8',
          'X-Upload-Content-Type': safeMime,
          'X-Upload-Content-Length': String(data.byteLength),
        },
        body: JSON.stringify({
          name,
          mimeType: safeMime,
          parents: [parentId],
        }),
      },
      jsonTimeoutMs,
    );

    if (!initRes.ok) {
      throw new DriveApiError(initRes.status, await initRes.text());
    }

    const sessionUri = initRes.headers.get('Location') || initRes.headers.get('location');
    if (!sessionUri) {
      throw new DriveApiError(500, 'Google Drive resumable upload missing Location header');
    }

    const putRes = await requestWithBackoff(
      sessionUri,
      {
        method: 'PUT',
        headers: {
          'Content-Type': safeMime,
        },
        body: data,
      },
      mediaTimeoutMs,
    );

    if (!putRes.ok) {
      throw new DriveApiError(putRes.status, await putRes.text());
    }
    return (await putRes.json()) as DriveFileRecord;
  }

  async function downloadBinary(fileId: string): Promise<ArrayBuffer> {
    const res = await requestWithBackoff(
      `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media`,
      { method: 'GET' },
      mediaTimeoutMs,
    );
    if (!res.ok) {
      throw new DriveApiError(res.status, await res.text());
    }
    return await res.arrayBuffer();
  }

  return {
    listFiles,
    getFileMeta,
    ensureFolder,
    downloadJson,
    uploadJson,
    uploadMediaBinary,
    downloadBinary,
  };
}
