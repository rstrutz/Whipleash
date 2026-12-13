import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WhipleashDB } from '../../db';
import { getSyncKV, setSyncKV } from '../../db/syncKV';
import { SyncConflictError, SyncProviderError } from '../errors';
import {
  ONEDRIVE_CHUNK_SIZE_BYTES,
  ONEDRIVE_SERVICE_READONLY_MESSAGE,
  ONEDRIVE_SIMPLE_UPLOAD_LIMIT_BYTES,
  OneDriveSyncProvider,
} from './onedrive';

function jsonResponse(body: unknown, status = 200, headers?: Record<string, string>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...(headers ?? {}) },
  });
}

describe('Phase 2.1-6: Microsoft OneDrive PKCE Provider', () => {
  let db: WhipleashDB;

  beforeEach(async () => {
    db = new WhipleashDB(`whipleash-od-test-${crypto.randomUUID()}`);
    await db.open();
    await setSyncKV(
      'oauthOverrides',
      { onedriveClientId: 'test-od-client-id' },
      db,
    );
    await setSyncKV(
      'adapterState',
      {
        onedrive: {
          accessToken: 'tok-valid',
          refreshToken: 'ref-1',
          expiresAt: Date.now() + 3_600_000,
        },
      },
      db,
    );
  });

  afterEach(async () => {
    await db.delete();
  });

  it('lists files across @odata.nextLink pages and treats 404 folder as empty', async () => {
    const calls: string[] = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      calls.push(url);
      if (url.includes('/approot:/songs:/children')) {
        return jsonResponse({
          value: [
            {
              id: '1',
              name: 'song-a.json',
              size: 120,
              eTag: '"etag-a"',
              lastModifiedDateTime: '2026-01-01T00:00:00Z',
              file: {},
            },
            { id: 'ignored-dir', name: 'sub', folder: { childCount: 1 } },
            { id: 'ignored-dot', name: '.DS_Store', file: {} },
          ],
          '@odata.nextLink': 'https://graph.microsoft.com/v1.0/next-songs-page',
        });
      }
      if (url === 'https://graph.microsoft.com/v1.0/next-songs-page') {
        return jsonResponse({
          value: [
            {
              id: '2',
              name: 'song-b.json',
              size: 240,
              eTag: '"etag-b"',
              lastModifiedDateTime: '2026-01-02T00:00:00Z',
              file: {},
            },
          ],
        });
      }
      if (url.includes('/approot:/meta:/children')) {
        return new Response('{"error":{"code":"itemNotFound"}}', { status: 404 });
      }
      return new Response('not found', { status: 404 });
    });

    const provider = new OneDriveSyncProvider({ database: db, fetchImpl: fetchMock as typeof fetch });
    expect(provider.supportsManualDrops).toBe(true);

    const songs = await provider.listFiles('songs');
    expect(songs).toEqual([
      {
        path: 'songs/song-a.json',
        name: 'song-a.json',
        size: 120,
        modifiedTime: '2026-01-01T00:00:00Z',
        rev: '"etag-a"',
      },
      {
        path: 'songs/song-b.json',
        name: 'song-b.json',
        size: 240,
        modifiedTime: '2026-01-02T00:00:00Z',
        rev: '"etag-b"',
      },
    ]);
    expect(await provider.listFiles('meta')).toEqual([]);
    expect(calls).toHaveLength(3);
  });

  it('sends If-Match on updates and maps HTTP 412 to SyncConflictError', async () => {
    let capturedIfMatch: string | null = null;
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      capturedIfMatch = headers.get('If-Match');
      return jsonResponse({ error: { code: 'preconditionFailed' } }, 412);
    });

    const provider = new OneDriveSyncProvider({ database: db, fetchImpl: fetchMock as typeof fetch });
    await expect(
      provider.writeFile('songs/s1.json', '{"hello":1}', {
        contentType: 'application/json',
        expectedRev: '"etag-old"',
      }),
    ).rejects.toBeInstanceOf(SyncConflictError);
    expect(capturedIfMatch).toBe('"etag-old"');
  });

  it('surfaces an actionable diagnostic when Microsoft Graph returns 403 serviceReadOnly', async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse(
        {
          error: {
            code: 'serviceReadOnly',
            message: 'The service is currently read only.',
          },
        },
        403,
      ),
    );

    const provider = new OneDriveSyncProvider({ database: db, fetchImpl: fetchMock as typeof fetch });
    try {
      await provider.writeFile('meta/folders.json', '{}', { contentType: 'application/json' });
      expect.unreachable('Expected SyncProviderError');
    } catch (err) {
      expect(err).toBeInstanceOf(SyncProviderError);
      const spe = err as SyncProviderError;
      expect(spe.status).toBe(403);
      expect(spe.message).toContain(ONEDRIVE_SERVICE_READONLY_MESSAGE);
    }

    // Valid tokens must NOT be wiped on transient 403 serviceReadOnly
    const state = (await getSyncKV('adapterState', db))?.onedrive;
    expect(state?.accessToken).toBe('tok-valid');
  });

  it('uses 320 KiB-aligned chunked upload sessions for media > 4 MB without Authorization on uploadUrl', async () => {
    const totalSize = ONEDRIVE_SIMPLE_UPLOAD_LIMIT_BYTES + ONEDRIVE_CHUNK_SIZE_BYTES + 1024;
    const payload = new Uint8Array(totalSize);
    payload.fill(7);

    const ranges: string[] = [];
    const chunkAuthHeaders: Array<string | null> = [];

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const headers = new Headers(init?.headers);
      if (url.includes(':/createUploadSession')) {
        return jsonResponse({ uploadUrl: 'https://upload.onedrive.example/session/123' });
      }
      if (url === 'https://upload.onedrive.example/session/123') {
        const range = headers.get('Content-Range') ?? '';
        ranges.push(range);
        chunkAuthHeaders.push(headers.get('Authorization'));
        const isLast = range.endsWith(`/${totalSize}`) && range.includes(`-${totalSize - 1}/`);
        if (isLast) {
          return jsonResponse(
            {
              name: 'big.mp3',
              size: totalSize,
              eTag: '"etag-big"',
              lastModifiedDateTime: '2026-02-01T00:00:00Z',
            },
            201,
          );
        }
        return jsonResponse({ nextExpectedRanges: [] }, 202);
      }
      return new Response('unexpected', { status: 500 });
    });

    const provider = new OneDriveSyncProvider({ database: db, fetchImpl: fetchMock as typeof fetch });
    const result = await provider.writeFile('media/big.mp3', payload.buffer, {
      contentType: 'audio/mpeg',
    });

    expect(result.rev).toBe('"etag-big"');
    expect(result.size).toBe(totalSize);
    expect(ranges.length).toBeGreaterThanOrEqual(2);
    expect(ranges[0]).toBe(`bytes 0-${ONEDRIVE_CHUNK_SIZE_BYTES - 1}/${totalSize}`);
    expect(ONEDRIVE_CHUNK_SIZE_BYTES % (320 * 1024)).toBe(0);
    // Pre-authenticated uploadUrl must NOT receive Authorization header
    expect(chunkAuthHeaders.every((h) => h === null)).toBe(true);
  });

  it('silently refreshes expired tokens and persists rotated refresh_token', async () => {
    await setSyncKV(
      'adapterState',
      {
        onedrive: {
          accessToken: 'tok-expired',
          refreshToken: 'ref-old',
          expiresAt: Date.now() - 10_000,
        },
      },
      db,
    );

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/consumers/oauth2/v2.0/token')) {
        return jsonResponse({
          access_token: 'tok-fresh',
          refresh_token: 'ref-rotated',
          expires_in: 3600,
        });
      }
      return jsonResponse({ value: [] });
    });

    const provider = new OneDriveSyncProvider({ database: db, fetchImpl: fetchMock as typeof fetch });
    await provider.listFiles('meta');

    const saved = (await getSyncKV('adapterState', db))?.onedrive;
    expect(saved?.accessToken).toBe('tok-fresh');
    expect(saved?.refreshToken).toBe('ref-rotated');
  });
});
