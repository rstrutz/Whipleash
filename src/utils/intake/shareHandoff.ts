export const SHARE_HANDOFF_CACHE_NAME = 'whipleash-share-handoff-v1';
export const SHARE_HANDOFF_PREFIX = '/__whipleash_share_handoff__/';
export const SHARE_TARGET_MAX_FILES = 10;
export const SHARE_TARGET_MAX_BYTES = 50 * 1024 * 1024; // 50 MB per share
export const SHARE_TARGET_MAX_TEXT_BYTES = 200 * 1024; // 200 KB text cap
export const SHARE_HANDOFF_TTL_MS = 15 * 60 * 1000; // 15 minutes stale sweep

export interface ShareHandoffFileMeta {
  index: number;
  name: string;
  type: string;
  size: number;
}

export interface ShareHandoffManifest {
  id: string;
  createdAt: number;
  title: string;
  text: string;
  url: string;
  files: ShareHandoffFileMeta[];
  skippedCount: number;
  skippedReason?: string;
}

export interface ConsumedSharePayload {
  source: 'post' | 'query';
  title: string;
  text: string;
  url: string;
  files: File[];
  skippedCount: number;
  skippedReason?: string;
}

function clampUtf8String(value: string, maxBytes: number): string {
  const trimmed = value.trim();
  if (!trimmed) return '';
  if (trimmed.length * 4 <= maxBytes) return trimmed;
  const encoder = new TextEncoder();
  const bytes = encoder.encode(trimmed);
  if (bytes.byteLength <= maxBytes) return trimmed;
  const decoder = new TextDecoder('utf-8', { fatal: false });
  return decoder.decode(bytes.subarray(0, maxBytes)).trim();
}

function sanitizeHttpUrl(raw: string): string {
  const trimmed = raw.trim().slice(0, 2048);
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.toString();
    }
  } catch {
    // Ignore non-URL strings
  }
  return '';
}

function metaUrlFor(origin: string, id: string): string {
  return new URL(`${SHARE_HANDOFF_PREFIX}${encodeURIComponent(id)}/meta`, origin).toString();
}

function fileUrlFor(origin: string, id: string, index: number): string {
  return new URL(`${SHARE_HANDOFF_PREFIX}${encodeURIComponent(id)}/file/${index}`, origin).toString();
}

export async function sweepStaleShareHandoffs(
  cacheStorage: CacheStorage | undefined,
  now = Date.now(),
): Promise<void> {
  if (!cacheStorage) return;
  try {
    const cache = await cacheStorage.open(SHARE_HANDOFF_CACHE_NAME);
    const keys = await cache.keys();
    const expiredIds = new Set<string>();

    for (const req of keys) {
      const url = new URL(req.url);
      if (!url.pathname.startsWith(SHARE_HANDOFF_PREFIX) || !url.pathname.endsWith('/meta')) {
        continue;
      }
      try {
        const res = await cache.match(req);
        if (!res) continue;
        const manifest = (await res.json()) as Partial<ShareHandoffManifest>;
        const createdAt = typeof manifest.createdAt === 'number' ? manifest.createdAt : 0;
        if (!manifest.id || now - createdAt > SHARE_HANDOFF_TTL_MS) {
          if (manifest.id) {
            expiredIds.add(manifest.id);
          } else {
            await cache.delete(req);
          }
        }
      } catch {
        await cache.delete(req);
      }
    }

    if (expiredIds.size > 0) {
      for (const req of keys) {
        const url = new URL(req.url);
        for (const id of expiredIds) {
          if (url.pathname.startsWith(`${SHARE_HANDOFF_PREFIX}${encodeURIComponent(id)}/`)) {
            await cache.delete(req);
            break;
          }
        }
      }
    }
  } catch {
    // Best-effort sweep
  }
}

export interface StoreShareHandoffInput {
  title?: string;
  text?: string;
  url?: string;
  files?: File[];
}

export async function storeShareHandoff(
  input: StoreShareHandoffInput,
  options: {
    cacheStorage: CacheStorage;
    origin: string;
    id?: string;
    now?: number;
  },
): Promise<ShareHandoffManifest> {
  const id = options.id ?? crypto.randomUUID();
  const now = options.now ?? Date.now();
  const cache = await options.cacheStorage.open(SHARE_HANDOFF_CACHE_NAME);

  await sweepStaleShareHandoffs(options.cacheStorage, now);

  const title = clampUtf8String(input.title ?? '', 512);
  const text = clampUtf8String(input.text ?? '', SHARE_TARGET_MAX_TEXT_BYTES);
  const url = sanitizeHttpUrl(input.url ?? '');

  const rawFiles = (input.files ?? []).filter(
    (f): f is File => Boolean(f) && typeof f.size === 'number' && f.size > 0,
  );

  const acceptedFiles: File[] = [];
  let totalBytes = 0;
  let skippedCount = 0;
  let hitCountCap = false;
  let hitByteCap = false;

  for (const file of rawFiles) {
    if (acceptedFiles.length >= SHARE_TARGET_MAX_FILES) {
      skippedCount += 1;
      hitCountCap = true;
      continue;
    }
    if (totalBytes + file.size > SHARE_TARGET_MAX_BYTES) {
      skippedCount += 1;
      hitByteCap = true;
      continue;
    }
    acceptedFiles.push(file);
    totalBytes += file.size;
  }

  let skippedReason: string | undefined;
  if (skippedCount > 0) {
    if (hitCountCap && hitByteCap) {
      skippedReason = `Skipped ${skippedCount} ${skippedCount === 1 ? 'file' : 'files'} over the 10-file / 50 MB share limit.`;
    } else if (hitCountCap) {
      skippedReason = `Only the first ${SHARE_TARGET_MAX_FILES} shared files were kept (${skippedCount} skipped).`;
    } else if (hitByteCap) {
      skippedReason = `Skipped ${skippedCount} ${skippedCount === 1 ? 'file' : 'files'} exceeding the 50 MB share limit.`;
    }
  }

  const fileMetas: ShareHandoffFileMeta[] = [];
  for (let i = 0; i < acceptedFiles.length; i += 1) {
    const file = acceptedFiles[i];
    const safeName = file.name.trim().slice(0, 240) || `shared-file-${i + 1}`;
    const safeType = (file.type || 'application/octet-stream').trim().slice(0, 120);
    fileMetas.push({
      index: i,
      name: safeName,
      type: safeType,
      size: file.size,
    });
    const fileBytes = await file.arrayBuffer();
    await cache.put(
      new Request(fileUrlFor(options.origin, id, i)),
      new Response(fileBytes, {
        headers: {
          'Content-Type': safeType,
        },
      }),
    );
  }

  const manifest: ShareHandoffManifest = {
    id,
    createdAt: now,
    title,
    text,
    url,
    files: fileMetas,
    skippedCount,
    ...(skippedReason ? { skippedReason } : {}),
  };

  await cache.put(
    new Request(metaUrlFor(options.origin, id)),
    new Response(JSON.stringify(manifest), {
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
    }),
  );

  return manifest;
}

/**
 * Reads a transient POST share handoff once and deletes all its cache entries immediately.
 */
export async function consumeShareHandoff(
  id: string,
  options?: {
    cacheStorage?: CacheStorage;
    origin?: string;
    now?: number;
  },
): Promise<ConsumedSharePayload | null> {
  const cleanId = id.trim();
  if (!cleanId) return null;
  const cacheStorage =
    options?.cacheStorage ?? (typeof caches !== 'undefined' ? caches : undefined);
  const origin =
    options?.origin ??
    (typeof globalThis.location !== 'undefined'
      ? globalThis.location.origin
      : 'https://whipleash.app');
  if (!cacheStorage) return null;

  const cache = await cacheStorage.open(SHARE_HANDOFF_CACHE_NAME);
  const metaReq = new Request(metaUrlFor(origin, cleanId));
  const metaRes = await cache.match(metaReq);
  if (!metaRes) {
    await sweepStaleShareHandoffs(cacheStorage, options?.now);
    return null;
  }

  let manifest: ShareHandoffManifest;
  try {
    manifest = (await metaRes.json()) as ShareHandoffManifest;
  } catch {
    await cache.delete(metaReq);
    return null;
  }

  const files: File[] = [];
  const fileMetas = Array.isArray(manifest.files) ? manifest.files : [];

  try {
    for (const meta of fileMetas.slice(0, SHARE_TARGET_MAX_FILES)) {
      const fReq = new Request(fileUrlFor(origin, cleanId, meta.index));
      const fRes = await cache.match(fReq);
      if (fRes) {
        const bytes = await fRes.arrayBuffer();
        if (bytes.byteLength > 0) {
          files.push(
            new File([bytes], meta.name || `shared-file-${meta.index + 1}`, {
              type: meta.type || fRes.headers.get('Content-Type') || 'application/octet-stream',
            }),
          );
        }
      }
      await cache.delete(fReq);
    }
  } finally {
    await cache.delete(metaReq);
    await sweepStaleShareHandoffs(cacheStorage, options?.now);
  }

  return {
    source: 'post',
    title: typeof manifest.title === 'string' ? manifest.title : '',
    text: typeof manifest.text === 'string' ? manifest.text : '',
    url: typeof manifest.url === 'string' ? manifest.url : '',
    files,
    skippedCount: typeof manifest.skippedCount === 'number' ? manifest.skippedCount : 0,
    ...(manifest.skippedReason ? { skippedReason: manifest.skippedReason } : {}),
  };
}

/**
 * Parses GET `/share-target?title=...&text=...&url=...` parameters safely.
 */
export function parseShareQueryParams(searchParams: URLSearchParams): ConsumedSharePayload | null {
  const title = clampUtf8String(searchParams.get('title') ?? '', 512);
  const text = clampUtf8String(searchParams.get('text') ?? '', SHARE_TARGET_MAX_TEXT_BYTES);
  let url = sanitizeHttpUrl(searchParams.get('url') ?? '');

  // Android shares often place the URL inside `text` when `url` is empty
  if (!url && text) {
    const urlMatch = text.match(/https?:\/\/[^\s<>"{}|\\^`[\]]+/i);
    if (urlMatch) {
      url = sanitizeHttpUrl(urlMatch[0]);
    }
  }

  if (!title && !text && !url) return null;

  return {
    source: 'query',
    title,
    text,
    url,
    files: [],
    skippedCount: 0,
  };
}
