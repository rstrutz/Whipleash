/**
 * Lazy-loaded streaming STORE-mode ZIP exporter powered by `client-zip`.
 *
 * - Desktop Chromium: invokes `showSaveFilePicker()` synchronously on the user click
 *   gesture (before any `await`) and pipes chunks straight to disk with O(1) RAM.
 * - Safari / Firefox / Mobile: streams entries sequentially one-by-one into a Blob
 *   without `jszip` full-archive double-buffering.
 */

export interface ZipStreamEntry {
  name: string;
  input: ArrayBuffer | Uint8Array | string | ReadableStream<Uint8Array>;
  lastModified?: Date;
}

interface FileSystemWritableLike {
  write: (chunk: Uint8Array) => Promise<void>;
  close: () => Promise<void>;
  abort?: () => Promise<void>;
}

export interface SaveFileHandleLike {
  createWritable: () => Promise<FileSystemWritableLike>;
  name?: string;
}

type SavePickerWindow = Window & {
  showSaveFilePicker?: (options?: {
    suggestedName?: string;
    types?: Array<{
      description?: string;
      accept: Record<string, string[]>;
    }>;
  }) => Promise<SaveFileHandleLike>;
};

/**
 * Feature-detects Desktop Chromium's File System Access save picker.
 * Disabled on mobile viewports and browsers without `showSaveFilePicker`.
 */
export function isStreamingSaveSupported(isDesktop = true): boolean {
  if (!isDesktop || typeof window === 'undefined') return false;
  return typeof (window as SavePickerWindow).showSaveFilePicker === 'function';
}

/**
 * MUST be called synchronously inside a user click handler BEFORE any `await`
 * so Chromium preserves transient user activation and never throws `SecurityError`.
 */
export function requestStreamingSaveFileHandle(
  suggestedName: string,
  isDesktop = true,
): Promise<SaveFileHandleLike> | null {
  if (!isStreamingSaveSupported(isDesktop)) return null;
  const picker = (window as SavePickerWindow).showSaveFilePicker;
  if (typeof picker !== 'function') return null;

  return picker({
    suggestedName,
    types: [
      {
        description: 'ZIP archive',
        accept: { 'application/zip': ['.zip'] },
      },
    ],
  });
}

export function isPickerAbortError(err: unknown): boolean {
  if (err instanceof DOMException && err.name === 'AbortError') return true;
  return Boolean(
    err &&
      typeof err === 'object' &&
      'name' in err &&
      (err as { name?: string }).name === 'AbortError',
  );
}

const utf8Encoder = new TextEncoder();

function isReadableStreamLike(value: unknown): value is ReadableStream<Uint8Array> {
  return Boolean(
    value &&
      typeof value === 'object' &&
      'getReader' in value &&
      typeof (value as { getReader?: unknown }).getReader === 'function',
  );
}

/**
 * Normalizes string and cross-realm ArrayBuffer/TypedArray inputs into a same-realm
 * `Uint8Array` so `client-zip`'s `instanceof Uint8Array` check succeeds reliably in
 * browsers, workers, Node, and jsdom.
 */
async function* normalizeZipEntries(
  entries: AsyncIterable<ZipStreamEntry>,
): AsyncGenerator<ZipStreamEntry> {
  for await (const entry of entries) {
    const raw = entry.input;
    if (isReadableStreamLike(raw)) {
      yield entry;
      continue;
    }

    let bytes: Uint8Array;
    if (typeof raw === 'string') {
      const encoded = utf8Encoder.encode(raw);
      bytes = new Uint8Array(encoded.byteLength);
      bytes.set(encoded);
    } else if (ArrayBuffer.isView(raw)) {
      const view = new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
      bytes = new Uint8Array(view.byteLength);
      bytes.set(view);
    } else {
      const view = new Uint8Array(raw);
      bytes = new Uint8Array(view.byteLength);
      bytes.set(view);
    }

    yield {
      ...entry,
      input: bytes,
    };
  }
}

/**
 * Lazily imports `client-zip` and pipes STORE-mode ZIP chunks straight to disk.
 */
export async function streamZipEntriesToFileHandle(
  entries: AsyncIterable<ZipStreamEntry>,
  fileHandle: SaveFileHandleLike,
): Promise<{ sizeBytes: number }> {
  const { makeZip } = await import('client-zip');
  const writable = await fileHandle.createWritable();
  const stream = makeZip(normalizeZipEntries(entries));
  const reader = stream.getReader();

  let sizeBytes = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (value && value.byteLength > 0) {
        await writable.write(value);
        sizeBytes += value.byteLength;
      }
    }
    await writable.close();
    return { sizeBytes };
  } catch (err) {
    await reader.cancel().catch(() => {});
    if (typeof writable.abort === 'function') {
      await writable.abort().catch(() => {});
    }
    throw err;
  } finally {
    reader.releaseLock();
  }
}

/**
 * Lazily imports `client-zip` and streams STORE-mode ZIP entries sequentially
 * into a `Blob` (Safari / Firefox / Mobile fallback, zero `jszip` double-buffering).
 */
export async function streamZipEntriesToBlob(
  entries: AsyncIterable<ZipStreamEntry>,
): Promise<Blob> {
  const { makeZip } = await import('client-zip');
  const stream = makeZip(normalizeZipEntries(entries));
  const reader = stream.getReader();
  const chunks: ArrayBuffer[] = [];

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (value && value.byteLength > 0) {
        const copy = new Uint8Array(value.byteLength);
        copy.set(value);
        chunks.push(copy.buffer);
      }
    }
  } finally {
    reader.releaseLock();
  }

  return new Blob(chunks, { type: 'application/zip' });
}
