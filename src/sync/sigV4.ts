/**
 * Pure-TS Web Crypto (`crypto.subtle`) AWS Signature Version 4 request signer.
 * Supports AWS S3, Cloudflare R2, MinIO, Backblaze B2, and any S3-compatible endpoint
 * with zero external SDK dependencies.
 */

export interface SigV4SignInput {
  method: string;
  url: string;
  region: string;
  service?: string;
  accessKeyId: string;
  secretAccessKey: string;
  headers?: Record<string, string>;
  body?: ArrayBuffer | Uint8Array | string | null;
  /** Optional deterministic timestamp override for unit tests. */
  now?: Date;
}

export interface SigV4SignedResult {
  /** Headers to attach to `fetch()` (omits forbidden `Host` header, includes `Authorization`, `x-amz-date`, `x-amz-content-sha256`). */
  headers: Record<string, string>;
  canonicalRequest: string;
  stringToSign: string;
  authorization: string;
  amzDate: string;
  payloadHash: string;
}

const encoder = new TextEncoder();

function toHex(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 1) {
    out += bytes[i].toString(16).padStart(2, '0');
  }
  return out;
}

function toUint8Array(data: ArrayBuffer | Uint8Array | string | null | undefined): Uint8Array {
  if (data == null) return new Uint8Array(0);
  if (typeof data === 'string') return encoder.encode(data);
  if (data instanceof Uint8Array) return data;
  return new Uint8Array(data);
}

function toArrayBufferCopy(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

export async function sha256Hex(
  data: ArrayBuffer | Uint8Array | string | null | undefined,
): Promise<string> {
  const bytes = toUint8Array(data);
  const digest = await crypto.subtle.digest('SHA-256', toArrayBufferCopy(bytes));
  return toHex(new Uint8Array(digest));
}

export async function hmacSha256(key: Uint8Array | string, message: string): Promise<Uint8Array> {
  const keyBytes = typeof key === 'string' ? encoder.encode(key) : key;
  const cryptoKey = await crypto.subtle.importKey(
    'raw',
    toArrayBufferCopy(keyBytes),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = await crypto.subtle.sign('HMAC', cryptoKey, toArrayBufferCopy(encoder.encode(message)));
  return new Uint8Array(sig);
}

/**
 * Strict RFC 3986 percent-encoding required by AWS SigV4 (encodes `! ' ( ) *`).
 */
export function awsUriEncode(value: string, encodeSlash = true): string {
  const bytes = encoder.encode(value);
  let out = '';
  for (let i = 0; i < bytes.length; i += 1) {
    const b = bytes[i];
    const isUnreserved =
      (b >= 0x41 && b <= 0x5a) || // A-Z
      (b >= 0x61 && b <= 0x7a) || // a-z
      (b >= 0x30 && b <= 0x39) || // 0-9
      b === 0x2d || // -
      b === 0x2e || // .
      b === 0x5f || // _
      b === 0x7e; // ~

    if (isUnreserved || (!encodeSlash && b === 0x2f)) {
      out += String.fromCharCode(b);
    } else {
      out += `%${b.toString(16).toUpperCase().padStart(2, '0')}`;
    }
  }
  return out;
}

export function formatAmzDate(date: Date): { amzDate: string; dateStamp: string } {
  const iso = date.toISOString(); // YYYY-MM-DDTHH:mm:ss.sssZ
  const dateStamp = `${iso.slice(0, 4)}${iso.slice(5, 7)}${iso.slice(8, 10)}`;
  const timeStamp = `${iso.slice(11, 13)}${iso.slice(14, 16)}${iso.slice(17, 19)}`;
  return {
    dateStamp,
    amzDate: `${dateStamp}T${timeStamp}Z`,
  };
}

function buildCanonicalUri(pathname: string): string {
  if (!pathname || pathname === '/') return '/';
  const segments = pathname.split('/').map((seg) => {
    let decoded = seg;
    try {
      decoded = decodeURIComponent(seg);
    } catch {
      decoded = seg;
    }
    return awsUriEncode(decoded, true);
  });
  const joined = segments.join('/');
  return joined.startsWith('/') ? joined : `/${joined}`;
}

function buildCanonicalQueryString(search: string): string {
  if (!search || search === '?') return '';
  const raw = search.startsWith('?') ? search.slice(1) : search;
  if (!raw) return '';

  const pairs: Array<[string, string]> = [];
  for (const part of raw.split('&')) {
    if (!part) continue;
    const eqIdx = part.indexOf('=');
    const rawKey = eqIdx >= 0 ? part.slice(0, eqIdx) : part;
    const rawVal = eqIdx >= 0 ? part.slice(eqIdx + 1) : '';
    let decKey = rawKey;
    let decVal = rawVal;
    try {
      decKey = decodeURIComponent(rawKey.replace(/\+/g, ' '));
    } catch {
      decKey = rawKey;
    }
    try {
      decVal = decodeURIComponent(rawVal.replace(/\+/g, ' '));
    } catch {
      decVal = rawVal;
    }
    pairs.push([awsUriEncode(decKey, true), awsUriEncode(decVal, true)]);
  }

  pairs.sort((a, b) => {
    if (a[0] !== b[0]) return a[0] < b[0] ? -1 : 1;
    if (a[1] !== b[1]) return a[1] < b[1] ? -1 : 1;
    return 0;
  });

  return pairs.map(([k, v]) => `${k}=${v}`).join('&');
}

function normalizeHeaderValue(value: string): string {
  return value.trim().replace(/\s+/g, ' ');
}

export async function signAwsV4Request(input: SigV4SignInput): Promise<SigV4SignedResult> {
  const service = input.service ?? 's3';
  const region = input.region.trim() || 'auto';
  const method = input.method.toUpperCase();
  const parsedUrl = new URL(input.url);
  const { amzDate, dateStamp } = formatAmzDate(input.now ?? new Date());
  const payloadHash = await sha256Hex(input.body);

  const canonicalHeaderMap = new Map<string, string>();
  const fetchHeaders: Record<string, string> = {};

  canonicalHeaderMap.set('host', parsedUrl.host);

  if (input.headers) {
    for (const [k, v] of Object.entries(input.headers)) {
      const lower = k.toLowerCase().trim();
      if (!lower || v === undefined) continue;
      const normVal = normalizeHeaderValue(v);
      canonicalHeaderMap.set(lower, normVal);
      if (lower !== 'host') {
        fetchHeaders[lower] = normVal;
      }
    }
  }

  canonicalHeaderMap.set('x-amz-content-sha256', payloadHash);
  canonicalHeaderMap.set('x-amz-date', amzDate);
  fetchHeaders['x-amz-content-sha256'] = payloadHash;
  fetchHeaders['x-amz-date'] = amzDate;

  const sortedHeaderNames = Array.from(canonicalHeaderMap.keys()).sort();
  const canonicalHeaders = sortedHeaderNames
    .map((name) => `${name}:${canonicalHeaderMap.get(name) ?? ''}\n`)
    .join('');
  const signedHeaders = sortedHeaderNames.join(';');

  const canonicalUri = buildCanonicalUri(parsedUrl.pathname);
  const canonicalQuery = buildCanonicalQueryString(parsedUrl.search);

  const canonicalRequest = [
    method,
    canonicalUri,
    canonicalQuery,
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join('\n');

  const credentialScope = `${dateStamp}/${region}/${service}/aws4_request`;
  const canonicalRequestHash = await sha256Hex(canonicalRequest);
  const stringToSign = [
    'AWS4-HMAC-SHA256',
    amzDate,
    credentialScope,
    canonicalRequestHash,
  ].join('\n');

  const kDate = await hmacSha256(`AWS4${input.secretAccessKey}`, dateStamp);
  const kRegion = await hmacSha256(kDate, region);
  const kService = await hmacSha256(kRegion, service);
  const kSigning = await hmacSha256(kService, 'aws4_request');
  const signatureBytes = await hmacSha256(kSigning, stringToSign);
  const signature = toHex(signatureBytes);

  const authorization =
    `AWS4-HMAC-SHA256 Credential=${input.accessKeyId}/${credentialScope}, ` +
    `SignedHeaders=${signedHeaders}, Signature=${signature}`;

  fetchHeaders.authorization = authorization;

  return {
    headers: fetchHeaders,
    canonicalRequest,
    stringToSign,
    authorization,
    amzDate,
    payloadHash,
  };
}
