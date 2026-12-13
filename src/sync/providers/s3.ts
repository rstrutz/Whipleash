import { db as defaultDb, type WhipleashDB } from '../../db';
import {
  getSyncKV,
  setSyncKV,
  type S3AdapterState,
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
import { awsUriEncode, signAwsV4Request } from '../sigV4';
import {
  escapeXmlText,
  normalizeWebDavEtag,
  parseS3CompleteMultipart,
  parseS3InitiateMultipart,
  parseS3ListObjectsV2,
  parseS3XmlError,
} from '../webdavXml';
import type {
  ConnectionTestResult,
  ConnectLaunchResult,
  RemoteFileMeta,
  SyncAccountInfo,
  SyncProvider,
} from './types';

export const DEFAULT_S3_REGION = 'auto';
export const DEFAULT_S3_PREFIX = 'whipleash/';
export const S3_SIMPLE_UPLOAD_LIMIT_BYTES = 20 * 1024 * 1024; // 20 MB
export const S3_MULTIPART_CHUNK_BYTES = 8 * 1024 * 1024; // 8 MB (>= 5 MiB S3 minimum part size)

const IGNORED_OS_FILENAMES = new Set(['.ds_store', 'thumbs.db', 'desktop.ini']);

export interface S3ConfigInput {
  endpointUrl: string;
  bucket: string;
  region?: string;
  accessKeyId: string;
  secretAccessKey: string;
  prefix?: string;
}

export interface S3ProviderOptions {
  database?: WhipleashDB;
  fetchImpl?: typeof fetch;
}

export function normalizeS3EndpointUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, '');
  const parsed = new URL(trimmed);
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Endpoint URL must start with https:// or http://.');
  }
  return parsed.toString().replace(/\/+$/, '');
}

export function normalizeS3Prefix(raw?: string): string {
  if (raw === undefined) return DEFAULT_S3_PREFIX;
  const trimmed = raw.trim().replace(/^\/+|\/+$/g, '').replace(/\/+/g, '/');
  return trimmed ? `${trimmed}/` : '';
}

function buildS3ObjectUrl(
  endpointUrl: string,
  bucket: string,
  key = '',
  query?: Record<string, string>,
): string {
  const base = endpointUrl.replace(/\/+$/, '');
  const bucketEnc = awsUriEncode(bucket.trim(), true);
  const keySegments = key
    .replace(/^\/+/, '')
    .split('/')
    .filter((s) => s.length > 0)
    .map((s) => awsUriEncode(s, true))
    .join('/');

  let url = keySegments ? `${base}/${bucketEnc}/${keySegments}` : `${base}/${bucketEnc}`;
  if (query && Object.keys(query).length > 0) {
    const qs = Object.entries(query)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([k, v]) => `${awsUriEncode(k, true)}=${awsUriEncode(v, true)}`)
      .join('&');
    url = `${url}?${qs}`;
  }
  return url;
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

function buildS3AccountId(endpointUrl: string, bucket: string, prefix: string): string {
  const host = new URL(endpointUrl).host.toLowerCase();
  return `s3:${host}:${bucket.trim()}:${prefix}`;
}

function buildS3DisplayName(endpointUrl: string, bucket: string): string {
  try {
    const host = new URL(endpointUrl).host;
    return `${bucket.trim()} (${host})`;
  } catch {
    return bucket.trim();
  }
}

/**
 * Tests S3 / Cloudflare R2 connectivity using signed `ListObjectsV2 (max-keys=1)`,
 * clearly distinguishing offline, browser CORS/network blocks, bad credentials (401/403),
 * and missing buckets (404).
 */
export async function testS3Connection(
  input: S3ConfigInput,
  opts?: { fetchImpl?: typeof fetch; signal?: AbortSignal; isOnline?: () => boolean },
): Promise<ConnectionTestResult> {
  const isOnline =
    opts?.isOnline ?? (() => (typeof navigator === 'undefined' ? true : navigator.onLine));
  if (!isOnline()) {
    return {
      ok: false,
      category: 'offline',
      summary: 'You are offline. Reconnect to the internet to test this bucket.',
    };
  }

  let endpointUrl: string;
  try {
    endpointUrl = normalizeS3EndpointUrl(input.endpointUrl);
  } catch (err) {
    return {
      ok: false,
      category: 'invalid-config',
      summary: err instanceof Error ? err.message : 'Enter a valid endpoint URL.',
    };
  }

  const bucket = input.bucket.trim();
  const accessKeyId = input.accessKeyId.trim();
  const secretAccessKey = input.secretAccessKey.trim();
  if (!bucket || !accessKeyId || !secretAccessKey) {
    return {
      ok: false,
      category: 'invalid-config',
      summary: 'Bucket name, Access Key ID, and Secret Access Key are required.',
    };
  }

  const region = (input.region ?? '').trim() || DEFAULT_S3_REGION;
  const prefix = normalizeS3Prefix(input.prefix);
  const url = buildS3ObjectUrl(endpointUrl, bucket, '', {
    'list-type': '2',
    'max-keys': '1',
    ...(prefix ? { prefix } : {}),
  });

  try {
    const signed = await signAwsV4Request({
      method: 'GET',
      url,
      region,
      accessKeyId,
      secretAccessKey,
    });

    const res = await fetchWithTimeoutAndBackoff(
      url,
      {
        method: 'GET',
        headers: signed.headers,
      },
      {
        timeoutMs: JSON_FETCH_TIMEOUT_MS,
        maxRetries: 0,
        parentSignal: opts?.signal,
        fetchImpl: opts?.fetchImpl,
      },
    );

    if (res.ok) {
      return {
        ok: true,
        category: 'ok',
        summary: 'Connection succeeded. Ready to sync.',
        httpStatus: res.status,
      };
    }

    const body = await res.text().catch(() => '');
    const xmlErr = parseS3XmlError(body);

    if (res.status === 401 || res.status === 403) {
      return {
        ok: false,
        category: 'auth-failed',
        summary: 'Server rejected your access keys or permissions (401/403).',
        detail:
          xmlErr?.message ||
          'Check your Access Key ID, Secret Access Key, Region, and bucket read/write permissions.',
        httpStatus: res.status,
      };
    }

    if (res.status === 404 || xmlErr?.code === 'NoSuchBucket') {
      return {
        ok: false,
        category: 'not-found',
        summary: 'Bucket not found (404).',
        detail: 'Verify your endpoint URL and bucket name.',
        httpStatus: 404,
      };
    }

    return {
      ok: false,
      category: 'server-error',
      summary: `Storage server returned HTTP ${res.status}.`,
      detail: xmlErr?.message || body.slice(0, 160) || undefined,
      httpStatus: res.status,
    };
  } catch (err) {
    if (isFetchNetworkOrCorsError(err)) {
      return {
        ok: false,
        category: 'cors-or-network',
        summary: 'Blocked by browser cross-origin (CORS) rules or unreachable endpoint.',
        detail:
          'Add a bucket CORS rule allowing this site origin with GET, PUT, POST, DELETE, and HEAD methods and exposing the ETag header.',
      };
    }

    return {
      ok: false,
      category: 'server-error',
      summary: err instanceof Error ? err.message : 'Connection test failed.',
    };
  }
}

export class S3SyncProvider implements SyncProvider {
  readonly id = 's3' as const;
  readonly supportsManualDrops = false;

  private readonly database: WhipleashDB;
  private readonly fetchImpl?: typeof fetch;

  constructor(options: S3ProviderOptions = {}) {
    this.database = options.database ?? defaultDb;
    this.fetchImpl = options.fetchImpl;
  }

  async readState(): Promise<S3AdapterState | undefined> {
    const adapterState = await getSyncKV('adapterState', this.database);
    return adapterState?.s3;
  }

  private async writeState(next: S3AdapterState | undefined): Promise<void> {
    const existing: SyncAdapterState = {
      ...((await getSyncKV('adapterState', this.database)) ?? {}),
    };
    if (next) {
      existing.s3 = next;
    } else {
      delete existing.s3;
    }
    await setSyncKV('adapterState', existing, this.database);
  }

  private async requireState(): Promise<S3AdapterState> {
    const state = await this.readState();
    if (!state?.endpointUrl || !state.bucket || !state.accessKeyId || !state.secretAccessKey) {
      throw new SyncAuthError('Not connected to S3 / R2.', 's3');
    }
    return state;
  }

  private fullKey(state: S3AdapterState, relativePath: string): string {
    const clean = relativePath.replace(/^\/+/, '');
    return `${state.prefix}${clean}`;
  }

  private async signedFetch(
    state: S3AdapterState,
    method: string,
    url: string,
    opts: {
      headers?: Record<string, string>;
      body?: ArrayBuffer | Uint8Array | string | null;
      timeoutMs: number;
      signal?: AbortSignal;
    },
  ): Promise<Response> {
    const signed = await signAwsV4Request({
      method,
      url,
      region: state.region || DEFAULT_S3_REGION,
      accessKeyId: state.accessKeyId,
      secretAccessKey: state.secretAccessKey,
      headers: opts.headers,
      body: opts.body,
    });

    const res = await fetchWithTimeoutAndBackoff(
      url,
      {
        method,
        headers: signed.headers,
        ...(opts.body != null ? { body: opts.body as BodyInit } : {}),
      },
      {
        timeoutMs: opts.timeoutMs,
        parentSignal: opts.signal,
        fetchImpl: this.fetchImpl,
      },
    );

    if (res.status === 401 || res.status === 403) {
      throw new SyncAuthError(
        'S3 / R2 credentials were rejected. Update your access keys in Settings.',
        's3',
      );
    }

    return res;
  }

  async isAuthenticated(): Promise<boolean> {
    const state = await this.readState();
    return Boolean(state?.endpointUrl && state.bucket && state.accessKeyId && state.secretAccessKey);
  }

  async getAccountInfo(): Promise<SyncAccountInfo> {
    const state = await this.requireState();
    return {
      provider: 's3',
      accountId: state.accountId,
      email: state.bucket,
      displayName: state.displayName || buildS3DisplayName(state.endpointUrl, state.bucket),
    };
  }

  async startAuth(): Promise<ConnectLaunchResult> {
    const state = await this.readState();
    if (!state?.endpointUrl) {
      return {
        status: 'error',
        message: 'Open Self-hosted / Advanced storage in Settings to configure S3 / Cloudflare R2.',
      };
    }
    return {
      status: 'connected',
      account: await this.getAccountInfo(),
    };
  }

  async connectWithConfig(
    input: S3ConfigInput,
    opts?: { skipTest?: boolean; signal?: AbortSignal },
  ): Promise<ConnectLaunchResult> {
    if (!opts?.skipTest) {
      const testRes = await testS3Connection(input, {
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

    const endpointUrl = normalizeS3EndpointUrl(input.endpointUrl);
    const bucket = input.bucket.trim();
    const region = (input.region ?? '').trim() || DEFAULT_S3_REGION;
    const prefix = normalizeS3Prefix(input.prefix);
    const accessKeyId = input.accessKeyId.trim();
    const secretAccessKey = input.secretAccessKey.trim();
    const accountId = buildS3AccountId(endpointUrl, bucket, prefix);
    const displayName = buildS3DisplayName(endpointUrl, bucket);

    const state: S3AdapterState = {
      endpointUrl,
      bucket,
      region,
      accessKeyId,
      secretAccessKey,
      prefix,
      accountId,
      displayName,
    };

    await this.writeState(state);
    await setSyncKV(
      'activeConnection',
      {
        provider: 's3',
        accountId,
        accountEmail: bucket,
        displayName,
      },
      this.database,
    );

    return {
      status: 'connected',
      account: {
        provider: 's3',
        accountId,
        email: bucket,
        displayName,
      },
    };
  }

  async disconnect(): Promise<void> {
    await this.writeState(undefined);
  }

  async listFiles(
    dir: 'meta' | 'songs' | 'media',
    signal?: AbortSignal,
  ): Promise<RemoteFileMeta[]> {
    const state = await this.requireState();
    const dirPrefix = `${state.prefix}${dir}/`;
    const files: RemoteFileMeta[] = [];
    let continuationToken: string | null = null;

    while (true) {
      const query: Record<string, string> = {
        'list-type': '2',
        prefix: dirPrefix,
        delimiter: '/',
      };
      if (continuationToken) {
        query['continuation-token'] = continuationToken;
      }

      const url = buildS3ObjectUrl(state.endpointUrl, state.bucket, '', query);
      const res = await this.signedFetch(state, 'GET', url, {
        timeoutMs: JSON_FETCH_TIMEOUT_MS,
        signal,
      });

      if (!res.ok) {
        throw new SyncProviderError(res.status, await res.text(), 's3');
      }

      const parsed = parseS3ListObjectsV2(await res.text());
      for (const item of parsed.contents) {
        if (!item.key.startsWith(dirPrefix)) continue;
        const name = item.key.slice(dirPrefix.length);
        if (!isValidWhipleashFileName(dir, name)) continue;
        const rev = item.etag || item.modifiedTime;
        if (!rev) continue;
        files.push({
          path: `${dir}/${name}`,
          name,
          size: item.size,
          modifiedTime: item.modifiedTime,
          rev,
        });
      }

      if (parsed.isTruncated && parsed.nextContinuationToken) {
        continuationToken = parsed.nextContinuationToken;
      } else {
        break;
      }
    }

    return files;
  }

  async readFile(path: string, signal?: AbortSignal): Promise<{ data: ArrayBuffer; rev: string }> {
    const state = await this.requireState();
    const cleanPath = path.replace(/^\/+/, '');
    const key = this.fullKey(state, cleanPath);
    const url = buildS3ObjectUrl(state.endpointUrl, state.bucket, key);
    const timeoutMs = isMediaPath(cleanPath) ? MEDIA_FETCH_TIMEOUT_MS : JSON_FETCH_TIMEOUT_MS;

    const res = await this.signedFetch(state, 'GET', url, { timeoutMs, signal });
    if (!res.ok) {
      throw new SyncProviderError(res.status, await res.text(), 's3');
    }

    const rev = normalizeWebDavEtag(res.headers.get('ETag') || res.headers.get('etag')).value;
    const data = await res.arrayBuffer();
    return { data, rev };
  }

  private async headObjectEtag(
    state: S3AdapterState,
    key: string,
    signal?: AbortSignal,
  ): Promise<string | null> {
    const url = buildS3ObjectUrl(state.endpointUrl, state.bucket, key);
    const res = await this.signedFetch(state, 'HEAD', url, {
      timeoutMs: JSON_FETCH_TIMEOUT_MS,
      signal,
    });
    if (res.status === 404) return null;
    if (!res.ok) {
      throw new SyncProviderError(res.status, await res.text(), 's3');
    }
    return normalizeWebDavEtag(res.headers.get('ETag') || res.headers.get('etag')).value || null;
  }

  async writeFile(
    path: string,
    data: ArrayBuffer | string,
    opts?: { contentType: string; expectedRev?: string; signal?: AbortSignal },
  ): Promise<RemoteFileMeta> {
    const state = await this.requireState();
    const cleanPath = path.replace(/^\/+/, '');
    const key = this.fullKey(state, cleanPath);
    const fileName = cleanPath.split('/').pop() || cleanPath;
    const buffer = toArrayBuffer(data);
    const contentType = opts?.contentType || 'application/octet-stream';

    if (buffer.byteLength <= S3_SIMPLE_UPLOAD_LIMIT_BYTES) {
      const url = buildS3ObjectUrl(state.endpointUrl, state.bucket, key);
      const timeoutMs = isMediaPath(cleanPath) ? MEDIA_FETCH_TIMEOUT_MS : JSON_FETCH_TIMEOUT_MS;

      const headers: Record<string, string> = {
        'content-type': contentType,
      };

      if (opts?.expectedRev) {
        const expectedNorm = normalizeWebDavEtag(opts.expectedRev).value || opts.expectedRev.trim();
        // Pre-check HEAD on JSON records so even legacy S3 clones that ignore If-Match catch conflicts
        if (!isMediaPath(cleanPath)) {
          const currentEtag = await this.headObjectEtag(state, key, opts.signal);
          if (currentEtag && currentEtag !== expectedNorm) {
            throw new SyncConflictError(`S3 write conflict on ${cleanPath}.`, {
              path: cleanPath,
              expectedRev: expectedNorm,
              actualRev: currentEtag,
            });
          }
        }
        headers['if-match'] = `"${expectedNorm}"`;
      }

      let res = await this.signedFetch(state, 'PUT', url, {
        headers,
        body: buffer,
        timeoutMs,
        signal: opts?.signal,
      });

      // Fallback only if a legacy S3 clone rejects If-Match with 501 Not Implemented
      if (res.status === 501 && headers['if-match']) {
        delete headers['if-match'];
        res = await this.signedFetch(state, 'PUT', url, {
          headers,
          body: buffer,
          timeoutMs,
          signal: opts?.signal,
        });
      }

      if (res.status === 412 || res.status === 409) {
        throw new SyncConflictError(`S3 write conflict on ${cleanPath}.`, {
          path: cleanPath,
          expectedRev: opts?.expectedRev,
        });
      }
      if (!res.ok) {
        throw new SyncProviderError(res.status, await res.text(), 's3');
      }

      const rev =
        normalizeWebDavEtag(res.headers.get('ETag') || res.headers.get('etag')).value ||
        new Date().toISOString();

      return {
        path: cleanPath,
        name: fileName,
        size: buffer.byteLength,
        modifiedTime: new Date().toISOString(),
        rev,
      };
    }

    // Large media (> 20 MB): S3 Multipart Upload (8 MB parts, 60s timeout per part)
    const initUrl = buildS3ObjectUrl(state.endpointUrl, state.bucket, key, { uploads: '' });
    const initRes = await this.signedFetch(state, 'POST', initUrl, {
      headers: { 'content-type': contentType },
      timeoutMs: JSON_FETCH_TIMEOUT_MS,
      signal: opts?.signal,
    });
    if (!initRes.ok) {
      throw new SyncProviderError(initRes.status, await initRes.text(), 's3');
    }

    const uploadId = parseS3InitiateMultipart(await initRes.text());
    const parts: Array<{ partNumber: number; etag: string }> = [];

    try {
      const totalBytes = buffer.byteLength;
      let offset = 0;
      let partNumber = 1;

      while (offset < totalBytes) {
        const end = Math.min(offset + S3_MULTIPART_CHUNK_BYTES, totalBytes);
        const chunk = buffer.slice(offset, end);
        const partUrl = buildS3ObjectUrl(state.endpointUrl, state.bucket, key, {
          partNumber: String(partNumber),
          uploadId,
        });

        const partRes = await this.signedFetch(state, 'PUT', partUrl, {
          headers: { 'content-type': 'application/octet-stream' },
          body: chunk,
          timeoutMs: MEDIA_FETCH_TIMEOUT_MS,
          signal: opts?.signal,
        });

        if (!partRes.ok) {
          throw new SyncProviderError(partRes.status, await partRes.text(), 's3');
        }

        const rawEtag = partRes.headers.get('ETag') || partRes.headers.get('etag') || '';
        const cleanEtag = normalizeWebDavEtag(rawEtag).value;
        if (!cleanEtag) {
          throw new SyncProviderError(
            500,
            'S3 UploadPart response missing ETag header (ensure bucket CORS exposes ETag).',
            's3',
          );
        }

        parts.push({ partNumber, etag: `"${cleanEtag}"` });
        offset = end;
        partNumber += 1;
      }

      const completeBody =
        '<?xml version="1.0" encoding="UTF-8"?>' +
        '<CompleteMultipartUpload>' +
        parts
          .map(
            (p) =>
              `<Part><PartNumber>${p.partNumber}</PartNumber><ETag>${escapeXmlText(p.etag)}</ETag></Part>`,
          )
          .join('') +
        '</CompleteMultipartUpload>';

      const completeUrl = buildS3ObjectUrl(state.endpointUrl, state.bucket, key, { uploadId });
      const completeRes = await this.signedFetch(state, 'POST', completeUrl, {
        headers: { 'content-type': 'application/xml' },
        body: completeBody,
        timeoutMs: MEDIA_FETCH_TIMEOUT_MS,
        signal: opts?.signal,
      });

      if (!completeRes.ok) {
        throw new SyncProviderError(completeRes.status, await completeRes.text(), 's3');
      }

      const completed = parseS3CompleteMultipart(await completeRes.text());
      return {
        path: cleanPath,
        name: fileName,
        size: totalBytes,
        modifiedTime: new Date().toISOString(),
        rev: completed.etag || new Date().toISOString(),
      };
    } catch (err) {
      // Best-effort abort so orphaned multipart fragments do not accumulate
      const abortUrl = buildS3ObjectUrl(state.endpointUrl, state.bucket, key, { uploadId });
      await this.signedFetch(state, 'DELETE', abortUrl, {
        timeoutMs: 5_000,
      }).catch(() => {});
      throw err;
    }
  }

  async deleteFile(path: string, signal?: AbortSignal): Promise<void> {
    const state = await this.requireState();
    const cleanPath = path.replace(/^\/+/, '');
    const key = this.fullKey(state, cleanPath);
    const url = buildS3ObjectUrl(state.endpointUrl, state.bucket, key);

    const res = await this.signedFetch(state, 'DELETE', url, {
      timeoutMs: JSON_FETCH_TIMEOUT_MS,
      signal,
    });
    if (res.status === 404) {
      return;
    }
    if (!res.ok) {
      throw new SyncProviderError(res.status, await res.text(), 's3');
    }
  }
}
