/**
 * Pure-TS, zero-dependency XML helpers for WebDAV PROPFIND multistatus responses
 * and S3 ListObjectsV2 / Multipart Upload responses.
 */

export interface NormalizedEtag {
  value: string;
  isWeak: boolean;
}

/**
 * Normalizes strong (`"abc"`) and weak (`W/"abc"`) ETags to a comparable unquoted token.
 */
export function normalizeWebDavEtag(raw: string | null | undefined): NormalizedEtag {
  const trimmed = (raw ?? '').trim();
  if (!trimmed) {
    return { value: '', isWeak: false };
  }

  let isWeak = false;
  let body = trimmed;
  if (body.startsWith('W/') || body.startsWith('w/')) {
    isWeak = true;
    body = body.slice(2).trim();
  }
  if (body.startsWith('"') && body.endsWith('"') && body.length >= 2) {
    body = body.slice(1, -1);
  }
  return { value: body, isWeak };
}

export interface WebDavPropfindEntry {
  href: string;
  decodedPath: string;
  name: string;
  isCollection: boolean;
  size: number;
  modifiedTime: string;
  etag: string;
  isWeakEtag: boolean;
}

function localNameOf(el: Element): string {
  const raw = el.localName || el.tagName || '';
  const colonIdx = raw.lastIndexOf(':');
  return (colonIdx >= 0 ? raw.slice(colonIdx + 1) : raw).toLowerCase();
}

function findDirectChildrenByLocalName(parent: Element, localName: string): Element[] {
  const target = localName.toLowerCase();
  const out: Element[] = [];
  for (let i = 0; i < parent.children.length; i += 1) {
    const child = parent.children[i];
    if (localNameOf(child) === target) {
      out.push(child);
    }
  }
  return out;
}

function findFirstDescendantByLocalName(root: Document | Element, localName: string): Element | null {
  const target = localName.toLowerCase();
  const all = root.getElementsByTagName('*');
  for (let i = 0; i < all.length; i += 1) {
    if (localNameOf(all[i]) === target) {
      return all[i];
    }
  }
  return null;
}

function findAllDescendantsByLocalName(root: Document | Element, localName: string): Element[] {
  const target = localName.toLowerCase();
  const out: Element[] = [];
  const all = root.getElementsByTagName('*');
  for (let i = 0; i < all.length; i += 1) {
    if (localNameOf(all[i]) === target) {
      out.push(all[i]);
    }
  }
  return out;
}

function safeDecodeUriPath(rawHref: string): string {
  let pathname = rawHref.trim();
  if (/^https?:\/\//i.test(pathname)) {
    try {
      pathname = new URL(pathname).pathname;
    } catch {
      // Keep raw string
    }
  }
  try {
    return decodeURIComponent(pathname);
  } catch {
    return pathname;
  }
}

function normalizePathForComparison(p: string): string {
  const cleaned = p.replace(/\/+/g, '/').replace(/\/+$/, '');
  return cleaned || '/';
}

function parseHttpDateToIso(raw: string | null | undefined): string {
  if (!raw) return new Date(0).toISOString();
  const parsed = Date.parse(raw.trim());
  if (!Number.isFinite(parsed)) return new Date(0).toISOString();
  return new Date(parsed).toISOString();
}

function parseXmlDocument(xmlText: string): Document {
  if (typeof DOMParser === 'undefined') {
    throw new Error('XML parser is unavailable in this environment.');
  }
  const doc = new DOMParser().parseFromString(xmlText, 'application/xml');
  const parseErr = doc.getElementsByTagName('parsererror');
  if (parseErr.length > 0) {
    throw new Error('Malformed XML response from storage server.');
  }
  return doc;
}

/**
 * Parses a WebDAV `207 Multi-Status` XML body (namespace-agnostic: `D:`, `d:`, `DAV:`, or unprefixed).
 * When `excludeSelfPath` is supplied, skips the queried directory's own `<response>` entry.
 */
export function parseWebDavPropfind(
  xmlText: string,
  excludeSelfPath?: string,
): WebDavPropfindEntry[] {
  const doc = parseXmlDocument(xmlText);
  const responses = findAllDescendantsByLocalName(doc, 'response');
  const selfNorm = excludeSelfPath
    ? normalizePathForComparison(safeDecodeUriPath(excludeSelfPath))
    : null;

  const entries: WebDavPropfindEntry[] = [];

  for (const responseEl of responses) {
    const hrefEl = findDirectChildrenByLocalName(responseEl, 'href')[0];
    const href = hrefEl?.textContent?.trim() ?? '';
    if (!href) continue;

    const decodedPath = safeDecodeUriPath(href);
    const normPath = normalizePathForComparison(decodedPath);
    if (selfNorm && normPath === selfNorm) {
      continue;
    }

    // Prefer propstat with HTTP 200 OK
    const propstats = findDirectChildrenByLocalName(responseEl, 'propstat');
    let okProp: Element | null = null;
    for (const ps of propstats) {
      const statusText = findDirectChildrenByLocalName(ps, 'status')[0]?.textContent ?? '';
      if (/\b200\b/.test(statusText) || !statusText) {
        okProp = findDirectChildrenByLocalName(ps, 'prop')[0] ?? null;
        if (okProp) break;
      }
    }
    if (!okProp) continue;

    const resourceTypeEl = findFirstDescendantByLocalName(okProp, 'resourcetype');
    const isCollection = Boolean(
      resourceTypeEl && findFirstDescendantByLocalName(resourceTypeEl, 'collection'),
    );

    const lenText = findFirstDescendantByLocalName(okProp, 'getcontentlength')?.textContent?.trim();
    const parsedSize = lenText ? Number(lenText) : 0;
    const size = Number.isFinite(parsedSize) && parsedSize >= 0 ? parsedSize : 0;

    const lastModText = findFirstDescendantByLocalName(okProp, 'getlastmodified')?.textContent;
    const modifiedTime = parseHttpDateToIso(lastModText);

    const rawEtag = findFirstDescendantByLocalName(okProp, 'getetag')?.textContent;
    const normalizedEtag = normalizeWebDavEtag(rawEtag);

    const trimmedNoSlash = decodedPath.replace(/\/+$/, '');
    const slashIdx = trimmedNoSlash.lastIndexOf('/');
    const name = slashIdx >= 0 ? trimmedNoSlash.slice(slashIdx + 1) : trimmedNoSlash;
    if (!name) continue;

    entries.push({
      href,
      decodedPath,
      name,
      isCollection,
      size,
      modifiedTime,
      etag: normalizedEtag.value,
      isWeakEtag: normalizedEtag.isWeak,
    });
  }

  return entries;
}

export interface S3ListObjectItem {
  key: string;
  size: number;
  modifiedTime: string;
  etag: string;
}

export interface S3ListObjectsV2Result {
  contents: S3ListObjectItem[];
  isTruncated: boolean;
  nextContinuationToken: string | null;
}

export function parseS3ListObjectsV2(xmlText: string): S3ListObjectsV2Result {
  const doc = parseXmlDocument(xmlText);
  const contentsEls = findAllDescendantsByLocalName(doc, 'contents');
  const contents: S3ListObjectItem[] = [];

  for (const el of contentsEls) {
    const key = findFirstDescendantByLocalName(el, 'key')?.textContent ?? '';
    if (!key) continue;
    const sizeRaw = Number(findFirstDescendantByLocalName(el, 'size')?.textContent ?? '0');
    const lastMod = findFirstDescendantByLocalName(el, 'lastmodified')?.textContent ?? '';
    const etagRaw = findFirstDescendantByLocalName(el, 'etag')?.textContent ?? '';
    contents.push({
      key,
      size: Number.isFinite(sizeRaw) && sizeRaw >= 0 ? sizeRaw : 0,
      modifiedTime: lastMod.trim() || new Date(0).toISOString(),
      etag: normalizeWebDavEtag(etagRaw).value,
    });
  }

  const isTruncatedText =
    findFirstDescendantByLocalName(doc, 'istruncated')?.textContent?.trim().toLowerCase() ?? '';
  const nextToken =
    findFirstDescendantByLocalName(doc, 'nextcontinuationtoken')?.textContent?.trim() || null;

  return {
    contents,
    isTruncated: isTruncatedText === 'true',
    nextContinuationToken: nextToken,
  };
}

export function parseS3InitiateMultipart(xmlText: string): string {
  const doc = parseXmlDocument(xmlText);
  const uploadId = findFirstDescendantByLocalName(doc, 'uploadid')?.textContent?.trim();
  if (!uploadId) {
    throw new Error('S3 CreateMultipartUpload response missing UploadId.');
  }
  return uploadId;
}

export function parseS3XmlError(xmlText: string): { code: string; message: string } | null {
  if (!xmlText || !xmlText.includes('<')) return null;
  try {
    const doc = parseXmlDocument(xmlText);
    const errEl = findFirstDescendantByLocalName(doc, 'error');
    if (!errEl) return null;
    const code = findFirstDescendantByLocalName(errEl, 'code')?.textContent?.trim() ?? '';
    const message = findFirstDescendantByLocalName(errEl, 'message')?.textContent?.trim() ?? '';
    if (!code && !message) return null;
    return { code, message };
  } catch {
    return null;
  }
}

export function parseS3CompleteMultipart(xmlText: string): { etag: string } {
  const xmlErr = parseS3XmlError(xmlText);
  if (xmlErr) {
    throw new Error(`S3 multipart completion failed (${xmlErr.code}): ${xmlErr.message}`);
  }
  const doc = parseXmlDocument(xmlText);
  const etagRaw = findFirstDescendantByLocalName(doc, 'etag')?.textContent ?? '';
  return { etag: normalizeWebDavEtag(etagRaw).value };
}

export function escapeXmlText(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}
