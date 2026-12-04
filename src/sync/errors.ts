import { SUPPORTED_SCHEMA_VERSION } from '../db/schema';
import type { SyncProviderId } from './providers/types';

export const JSON_FETCH_TIMEOUT_MS = 15_000;
export const MEDIA_FETCH_TIMEOUT_MS = 60_000;
export const BACKOFF_DELAYS_MS = [1_000, 2_000, 4_000] as const;

export class SyncConflictError extends Error {
  readonly path?: string;
  readonly expectedRev?: string;
  readonly actualRev?: string;

  constructor(
    message = 'Remote file changed concurrently during sync.',
    details?: { path?: string; expectedRev?: string; actualRev?: string },
  ) {
    super(message);
    this.name = 'SyncConflictError';
    this.path = details?.path;
    this.expectedRev = details?.expectedRev;
    this.actualRev = details?.actualRev;
  }
}

export class SyncAuthError extends Error {
  readonly status = 401;
  readonly provider?: SyncProviderId;

  constructor(
    message = 'Cloud sync session expired. Please reconnect.',
    provider?: SyncProviderId,
  ) {
    super(message);
    this.name = 'SyncAuthError';
    this.provider = provider;
  }
}

export class SyncSchemaTooNewError extends Error {
  readonly foundVersion: number;
  readonly supportedVersion: number;

  constructor(foundVersion: number, supportedVersion = SUPPORTED_SCHEMA_VERSION) {
    super(
      `Cloud library uses a newer format (schema v${foundVersion}; this app supports up to v${supportedVersion}). Reload or update Whipleash before syncing.`,
    );
    this.name = 'SyncSchemaTooNewError';
    this.foundVersion = foundVersion;
    this.supportedVersion = supportedVersion;
  }
}

export class SyncTimeoutError extends Error {
  readonly timeoutMs: number;

  constructor(timeoutMs: number) {
    super(
      `Cloud sync request timed out after ${Math.round(timeoutMs / 1000)}s. Check your connection and try again.`,
    );
    this.name = 'SyncTimeoutError';
    this.timeoutMs = timeoutMs;
  }
}

export class SyncProviderError extends Error {
  readonly status: number;
  readonly body: string;
  readonly provider?: SyncProviderId;

  constructor(status: number, body: string, provider?: SyncProviderId) {
    const label = provider === 'dropbox' ? 'Dropbox' : provider === 'google-drive' ? 'Google Drive' : 'Cloud';
    super(`${label} API error (${status}): ${body.slice(0, 200)}`);
    this.name = 'SyncProviderError';
    this.status = status;
    this.body = body;
    this.provider = provider;
  }
}

export class SyncValidationError extends Error {
  readonly filePath?: string;

  constructor(message: string, filePath?: string) {
    super(message);
    this.name = 'SyncValidationError';
    this.filePath = filePath;
  }
}

export interface TimeoutSignalHandle {
  signal: AbortSignal;
  didTimeout: () => boolean;
  cleanup: () => void;
}

/**
 * Creates a linked AbortSignal that automatically aborts after `ms` milliseconds
 * or when `parentSignal` aborts. Always call `cleanup()` in a `finally` block.
 */
export function createTimeoutSignal(
  ms: number,
  parentSignal?: AbortSignal,
): TimeoutSignalHandle {
  const controller = new AbortController();
  let timedOut = false;

  const onParentAbort = () => {
    controller.abort(parentSignal?.reason);
  };

  if (parentSignal) {
    if (parentSignal.aborted) {
      controller.abort(parentSignal.reason);
    } else {
      parentSignal.addEventListener('abort', onParentAbort, { once: true });
    }
  }

  const timer = globalThis.setTimeout(() => {
    timedOut = true;
    controller.abort(new SyncTimeoutError(ms));
  }, ms);

  return {
    signal: controller.signal,
    didTimeout: () => timedOut,
    cleanup: () => {
      globalThis.clearTimeout(timer);
      parentSignal?.removeEventListener('abort', onParentAbort);
    },
  };
}

export function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
  }

  return new Promise((resolve, reject) => {
    const onAbort = () => {
      globalThis.clearTimeout(timer);
      reject(signal?.reason ?? new DOMException('Aborted', 'AbortError'));
    };

    const timer = globalThis.setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);

    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export interface FetchWithBackoffOptions {
  timeoutMs: number;
  parentSignal?: AbortSignal;
  fetchImpl?: typeof fetch;
  sleepImpl?: (ms: number, signal?: AbortSignal) => Promise<void>;
  maxRetries?: number;
}

/**
 * Executes fetch with per-request AbortController timeout enforcement
 * (15s for JSON/metadata, 60s for media/chunks) and exponential backoff on 429/5xx.
 */
export async function fetchWithTimeoutAndBackoff(
  url: string,
  init: RequestInit,
  options: FetchWithBackoffOptions,
): Promise<Response> {
  const fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
  const sleepImpl = options.sleepImpl ?? defaultSleep;
  const maxRetries = options.maxRetries ?? BACKOFF_DELAYS_MS.length;

  let attempt = 0;

  while (true) {
    const timeoutHandle = createTimeoutSignal(options.timeoutMs, options.parentSignal);

    let response: Response;
    try {
      response = await fetchImpl(url, {
        ...init,
        signal: timeoutHandle.signal,
      });
    } catch (err) {
      if (timeoutHandle.didTimeout()) {
        throw new SyncTimeoutError(options.timeoutMs);
      }
      throw err;
    } finally {
      timeoutHandle.cleanup();
    }

    if (
      (response.status === 429 || (response.status >= 500 && response.status <= 599)) &&
      attempt < maxRetries
    ) {
      const retryAfterSec = Number(response.headers.get('Retry-After'));
      const baseDelay = BACKOFF_DELAYS_MS[Math.min(attempt, BACKOFF_DELAYS_MS.length - 1)];
      const delayMs =
        Number.isFinite(retryAfterSec) && retryAfterSec > 0
          ? Math.min(retryAfterSec * 1_000, 10_000)
          : baseDelay;
      attempt += 1;
      await sleepImpl(delayMs, options.parentSignal);
      continue;
    }

    return response;
  }
}
