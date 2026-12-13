import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WhipleashDB } from '../../db';
import { setSyncKV } from '../../db/syncKV';
import { SyncConflictError } from '../errors';
import { normalizeWebDavEtag, parseWebDavPropfind } from '../webdavXml';
import { testWebDavConnection, WebDavSyncProvider } from './webdav';

describe('Phase 2.1-6: WebDAV XML PROPFIND, Weak ETags, Conflict Fallback & Diagnostics', () => {
  let db: WhipleashDB;

  beforeEach(async () => {
    db = new WhipleashDB(`whipleash-dav-test-${crypto.randomUUID()}`);
    await db.open();
    await setSyncKV(
      'adapterState',
      {
        webdav: {
          serverUrl: 'https://cloud.example.com/dav',
          username: 'alice',
          password: 'secret-app-password',
          baseFolder: '/Whipleash/',
          accountId: 'webdav:cloud.example.com:alice:/Whipleash/',
        },
      },
      db,
    );
  });

  afterEach(async () => {
    await db.delete();
  });

  it('normalizes weak and strong ETags and parses namespace-prefixed PROPFIND Depth 1 XML', () => {
    expect(normalizeWebDavEtag('W/"etag-weak-1"')).toEqual({ value: 'etag-weak-1', isWeak: true });
    expect(normalizeWebDavEtag('"etag-strong-2"')).toEqual({
      value: 'etag-strong-2',
      isWeak: false,
    });

    const xml = `<?xml version="1.0" encoding="utf-8"?>
      <D:multistatus xmlns:D="DAV:">
        <D:response>
          <D:href>/dav/Whipleash/songs/</D:href>
          <D:propstat>
            <D:prop><D:resourcetype><D:collection/></D:resourcetype></D:prop>
            <D:status>HTTP/1.1 200 OK</D:status>
          </D:propstat>
        </D:response>
        <D:response>
          <D:href>/dav/Whipleash/songs/song-1.json</D:href>
          <D:propstat>
            <D:prop>
              <D:resourcetype/>
              <D:getcontentlength>512</D:getcontentlength>
              <D:getlastmodified>Thu, 01 Jan 2026 12:00:00 GMT</D:getlastmodified>
              <D:getetag>W/"weak-rev-9"</D:getetag>
            </D:prop>
            <D:status>HTTP/1.1 200 OK</D:status>
          </D:propstat>
        </D:response>
      </D:multistatus>`;

    const entries = parseWebDavPropfind(xml, '/dav/Whipleash/songs/');
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      name: 'song-1.json',
      isCollection: false,
      size: 512,
      etag: 'weak-rev-9',
      isWeakEtag: true,
      modifiedTime: '2026-01-01T12:00:00.000Z',
    });
  });

  it('detects concurrent conflicts via lightweight PROPFIND Depth 0 fallback on weak ETags without clobbering', async () => {
    let putCalled = false;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const method = (init?.method ?? 'GET').toUpperCase();
      const url = String(input);
      if (method === 'MKCOL') {
        return new Response('', { status: 405 });
      }
      if (method === 'PROPFIND' && url.endsWith('/songs/s1.json')) {
        return new Response(
          `<?xml version="1.0"?>
          <d:multistatus xmlns:d="DAV:">
            <d:response>
              <d:href>/dav/Whipleash/songs/s1.json</d:href>
              <d:propstat>
                <d:prop><d:getetag>W/"rev-remote-new"</d:getetag></d:prop>
                <d:status>HTTP/1.1 200 OK</d:status>
              </d:propstat>
            </d:response>
          </d:multistatus>`,
          { status: 207 },
        );
      }
      if (method === 'PUT') {
        putCalled = true;
        return new Response('', { status: 204 });
      }
      return new Response('', { status: 200 });
    });

    const provider = new WebDavSyncProvider({ database: db, fetchImpl: fetchMock as typeof fetch });
    await expect(
      provider.writeFile('songs/s1.json', '{"title":"Local"}', {
        contentType: 'application/json',
        expectedRev: 'W/"rev-old"',
      }),
    ).rejects.toBeInstanceOf(SyncConflictError);
    expect(putCalled).toBe(false);
  });

  it('distinguishes CORS/network errors, bad credentials (401/403), missing path (404), and success in Test connection', async () => {
    const cfg = {
      serverUrl: 'https://cloud.example.com/dav',
      username: 'alice',
      password: 'pw',
      baseFolder: '/Whipleash/',
    };

    const corsRes = await testWebDavConnection(cfg, {
      isOnline: () => true,
      fetchImpl: vi.fn(async () => {
        throw new TypeError('Failed to fetch');
      }) as typeof fetch,
    });
    expect(corsRes.ok).toBe(false);
    expect(corsRes.category).toBe('cors-or-network');

    const authRes = await testWebDavConnection(cfg, {
      isOnline: () => true,
      fetchImpl: vi.fn(async () => new Response('Unauthorized', { status: 401 })) as typeof fetch,
    });
    expect(authRes.ok).toBe(false);
    expect(authRes.category).toBe('auth-failed');

    const missingRes = await testWebDavConnection(cfg, {
      isOnline: () => true,
      fetchImpl: vi.fn(async () => new Response('Not Found', { status: 404 })) as typeof fetch,
    });
    expect(missingRes.ok).toBe(false);
    expect(missingRes.category).toBe('not-found');

    const okRes = await testWebDavConnection(cfg, {
      isOnline: () => true,
      fetchImpl: vi.fn(async () => new Response('<d:multistatus xmlns:d="DAV:"/>', { status: 207 })) as typeof fetch,
    });
    expect(okRes.ok).toBe(true);
    expect(okRes.category).toBe('ok');
  });

  it('retries MOVE with a collision-safe suffix on HTTP 412 when /Inbox/Processed/ already has same name', async () => {
    const destinations: string[] = [];
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const method = (init?.method ?? 'GET').toUpperCase();
      if (method === 'MKCOL') return new Response('', { status: 201 });
      if (method === 'MOVE') {
        const headers = new Headers(init?.headers);
        destinations.push(headers.get('Destination') ?? '');
        if (destinations.length === 1) {
          return new Response('Precondition Failed', { status: 412 });
        }
        return new Response('', { status: 201 });
      }
      return new Response('', { status: 200 });
    });

    const provider = new WebDavSyncProvider({ database: db, fetchImpl: fetchMock as typeof fetch });
    await provider.moveFile('Inbox/chart.pdf', 'Inbox/Processed/chart.pdf');

    expect(destinations).toHaveLength(2);
    expect(destinations[0]).toBe('https://cloud.example.com/dav/Whipleash/Inbox/Processed/chart.pdf');
    expect(destinations[1]).toMatch(
      /^https:\/\/cloud\.example\.com\/dav\/Whipleash\/Inbox\/Processed\/chart-\d{14}\.pdf$/,
    );
  });
});
