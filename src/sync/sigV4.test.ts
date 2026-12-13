import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WhipleashDB } from '../db';
import { setSyncKV } from '../db/syncKV';
import { SyncConflictError } from './errors';
import {
  S3_MULTIPART_CHUNK_BYTES,
  S3_SIMPLE_UPLOAD_LIMIT_BYTES,
  S3SyncProvider,
  testS3Connection,
} from './providers/s3';
import { awsUriEncode, signAwsV4Request } from './sigV4';

describe('Phase 2.1-6: Pure-TS Web Crypto AWS SigV4 & S3 / Cloudflare R2 Provider', () => {
  it('matches official AWS S3 SigV4 GET Object test vector bit-for-bit', async () => {
    const signed = await signAwsV4Request({
      method: 'GET',
      url: 'https://examplebucket.s3.amazonaws.com/test.txt',
      region: 'us-east-1',
      service: 's3',
      accessKeyId: 'AKIAIOSFODNN7EXAMPLE',
      secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
      headers: {
        Range: 'bytes=0-9',
      },
      now: new Date('2013-05-24T00:00:00Z'),
    });

    expect(signed.amzDate).toBe('20130524T000000Z');
    expect(signed.payloadHash).toBe(
      'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
    );
    expect(signed.authorization).toBe(
      'AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request, ' +
        'SignedHeaders=host;range;x-amz-content-sha256;x-amz-date, ' +
        'Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41',
    );
    // Forbidden browser `host` header must NOT be passed into fetch headers
    expect(signed.headers.host).toBeUndefined();
  });

  it('matches official AWS S3 SigV4 ListObjects query test vector and RFC 3986 encoding', async () => {
    const signed = await signAwsV4Request({
      method: 'GET',
      url: 'https://examplebucket.s3.amazonaws.com/?max-keys=2&prefix=J',
      region: 'us-east-1',
      service: 's3',
      accessKeyId: 'AKIAIOSFODNN7EXAMPLE',
      secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
      now: new Date('2013-05-24T00:00:00Z'),
    });

    expect(signed.authorization).toContain(
      'Signature=34b48302e7b5fa45bde8084f4b7868a86f0a534bc59db6670ed5711ef69dc6f7',
    );
    expect(awsUriEncode("a!b'c(d)e*f~g")).toBe('a%21b%27c%28d%29e%2Af~g');
  });

  describe('S3SyncProvider & Test connection diagnostics', () => {
    let db: WhipleashDB;

    beforeEach(async () => {
      db = new WhipleashDB(`whipleash-s3-test-${crypto.randomUUID()}`);
      await db.open();
      await setSyncKV(
        'adapterState',
        {
          s3: {
            endpointUrl: 'https://acct.r2.cloudflarestorage.com',
            bucket: 'band-vault',
            region: 'auto',
            accessKeyId: 'AKIA_TEST',
            secretAccessKey: 'SECRET_TEST',
            prefix: 'whipleash/',
            accountId: 's3:acct.r2.cloudflarestorage.com:band-vault:whipleash/',
          },
        },
        db,
      );
    });

    afterEach(async () => {
      await db.delete();
    });

    it('distinguishes CORS/network, bad credentials (401/403), missing bucket (404), and success', async () => {
      const baseCfg = {
        endpointUrl: 'https://acct.r2.cloudflarestorage.com',
        bucket: 'band-vault',
        region: 'auto',
        accessKeyId: 'AKIA_TEST',
        secretAccessKey: 'SECRET_TEST',
        prefix: 'whipleash/',
      };

      const corsRes = await testS3Connection(baseCfg, {
        isOnline: () => true,
        fetchImpl: vi.fn(async () => {
          throw new TypeError('Failed to fetch');
        }) as typeof fetch,
      });
      expect(corsRes.ok).toBe(false);
      expect(corsRes.category).toBe('cors-or-network');

      const authRes = await testS3Connection(baseCfg, {
        isOnline: () => true,
        fetchImpl: vi.fn(async () => new Response('<Error><Code>AccessDenied</Code></Error>', { status: 403 })) as typeof fetch,
      });
      expect(authRes.ok).toBe(false);
      expect(authRes.category).toBe('auth-failed');

      const notFoundRes = await testS3Connection(baseCfg, {
        isOnline: () => true,
        fetchImpl: vi.fn(async () => new Response('<Error><Code>NoSuchBucket</Code></Error>', { status: 404 })) as typeof fetch,
      });
      expect(notFoundRes.ok).toBe(false);
      expect(notFoundRes.category).toBe('not-found');

      const okRes = await testS3Connection(baseCfg, {
        isOnline: () => true,
        fetchImpl: vi.fn(async () => new Response('<ListBucketResult><IsTruncated>false</IsTruncated></ListBucketResult>', { status: 200 })) as typeof fetch,
      });
      expect(okRes.ok).toBe(true);
      expect(okRes.category).toBe('ok');
    });

    it('lists objects, enforces HEAD/If-Match conflict detection, and runs Multipart Upload for media > 20 MB', async () => {
      const seenCalls: Array<{ method: string; url: string }> = [];
      const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = (init?.method ?? 'GET').toUpperCase();
        seenCalls.push({ method, url });

        if (method === 'GET' && url.includes('list-type=2')) {
          return new Response(
            '<?xml version="1.0" encoding="UTF-8"?>' +
              '<ListBucketResult>' +
              '<IsTruncated>false</IsTruncated>' +
              '<Contents><Key>whipleash/songs/s1.json</Key><Size>99</Size><LastModified>2026-01-01T00:00:00.000Z</LastModified><ETag>"abc123"</ETag></Contents>' +
              '</ListBucketResult>',
            { status: 200 },
          );
        }
        if (method === 'HEAD' && url.endsWith('/whipleash/songs/s1.json')) {
          return new Response(null, { status: 200, headers: { ETag: '"remote-newer"' } });
        }
        if (method === 'POST' && url.includes('uploads=')) {
          return new Response(
            '<InitiateMultipartUploadResult><UploadId>up-777</UploadId></InitiateMultipartUploadResult>',
            { status: 200 },
          );
        }
        if (method === 'PUT' && url.includes('uploadId=up-777')) {
          const partMatch = url.match(/partNumber=(\d+)/);
          return new Response(null, {
            status: 200,
            headers: { ETag: `"part-etag-${partMatch?.[1] ?? '1'}"` },
          });
        }
        if (method === 'POST' && url.includes('uploadId=up-777')) {
          return new Response(
            '<CompleteMultipartUploadResult><ETag>"final-mp-etag"</ETag></CompleteMultipartUploadResult>',
            { status: 200 },
          );
        }
        return new Response('', { status: 200 });
      });

      const provider = new S3SyncProvider({ database: db, fetchImpl: fetchMock as typeof fetch });
      expect(provider.supportsManualDrops).toBe(false);

      const listed = await provider.listFiles('songs');
      expect(listed).toHaveLength(1);
      expect(listed[0]).toMatchObject({ path: 'songs/s1.json', rev: 'abc123', size: 99 });

      // Conflict detection on mismatched expectedRev
      await expect(
        provider.writeFile('songs/s1.json', '{}', {
          contentType: 'application/json',
          expectedRev: 'abc123',
        }),
      ).rejects.toBeInstanceOf(SyncConflictError);

      // Multipart upload (> 20 MB -> 3 parts of 8 MB + 8 MB + remainder)
      const largeSize = S3_SIMPLE_UPLOAD_LIMIT_BYTES + 1024;
      const largeBuf = new Uint8Array(largeSize).buffer;
      const mpRes = await provider.writeFile('media/long-stem.wav', largeBuf, {
        contentType: 'audio/wav',
      });
      expect(mpRes.rev).toBe('final-mp-etag');
      const putParts = seenCalls.filter((c) => c.method === 'PUT' && c.url.includes('partNumber='));
      expect(putParts).toHaveLength(Math.ceil(largeSize / S3_MULTIPART_CHUNK_BYTES));
    });
  });
});
