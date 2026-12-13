import { PROVIDER_LABELS, type SyncProviderId } from './providers/types';

export const RETURN_PATH_SESSION_KEY = 'whipleash:oauthReturnPath';
export const PENDING_CALLBACK_SESSION_KEY = 'whipleash:pendingOAuthCallback';
export const PKCE_STORAGE_KEY = 'whipleash:pkceState';
export const DROPBOX_PKCE_STORAGE_KEY = PKCE_STORAGE_KEY;
export const GDRIVE_OAUTH_STATE_STORAGE_KEY = 'whipleash:gdriveOAuthState';

export type PkceProviderId = 'dropbox' | 'onedrive';

export interface StoredPkceState {
  provider: PkceProviderId;
  verifier: string;
  state: string;
  startedAt: number;
  redirectUri: string;
}

export interface CapturedDropboxCallback {
  provider: 'dropbox';
  code?: string;
  state?: string;
  error?: string;
  errorDescription?: string;
}

export interface CapturedOneDriveCallback {
  provider: 'onedrive';
  code?: string;
  state?: string;
  error?: string;
  errorDescription?: string;
}

export interface CapturedGoogleDriveCallback {
  provider: 'google-drive';
  accessToken?: string;
  expiresIn?: number;
  state?: string;
  error?: string;
  errorDescription?: string;
}

export type CapturedOAuthCallback =
  | CapturedDropboxCallback
  | CapturedOneDriveCallback
  | CapturedGoogleDriveCallback;

let memoryCapturedCallback: CapturedOAuthCallback | null = null;

function safeSessionGet(key: string): string | null {
  try {
    return window.sessionStorage.getItem(key);
  } catch {
    return null;
  }
}

function safeSessionSet(key: string, value: string): void {
  try {
    window.sessionStorage.setItem(key, value);
  } catch {
    // Ignore storage quota or private-mode sessionStorage restrictions
  }
}

function safeSessionRemove(key: string): void {
  try {
    window.sessionStorage.removeItem(key);
  } catch {
    // Ignore storage restrictions
  }
}

/**
 * Peeks the pending PKCE provider stored in `localStorage['whipleash:pkceState']`
 * synchronously without touching IndexedDB / Dexie.
 */
export function peekPendingPkceProvider(): PkceProviderId | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(PKCE_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StoredPkceState> | null;
    if (parsed && parsed.provider === 'onedrive') {
      return 'onedrive';
    }
    return 'dropbox';
  } catch {
    return null;
  }
}

export function stashOAuthReturnPath(path?: string): void {
  if (typeof window === 'undefined') return;
  const target =
    path && path.startsWith('/')
      ? path
      : `${window.location.pathname}${window.location.search}` || '/settings';
  safeSessionSet(RETURN_PATH_SESSION_KEY, target);
}

/**
 * Pure parser for Google implicit OAuth hash fragments (`#access_token=...` or `#error=...`).
 */
export function parseGoogleHashCallback(hash: string): CapturedGoogleDriveCallback | null {
  if (!hash || !hash.startsWith('#')) return null;
  const body = hash.slice(1);
  if (!body.includes('access_token=') && !body.includes('error=')) {
    return null;
  }

  const params = new URLSearchParams(body);
  const error = params.get('error') ?? undefined;
  const errorDescription = params.get('error_description') ?? undefined;
  const state = params.get('state') ?? undefined;

  if (error) {
    return {
      provider: 'google-drive',
      state,
      error,
      errorDescription,
    };
  }

  const accessToken = params.get('access_token');
  if (!accessToken) return null;

  const rawExpires = Number(params.get('expires_in'));
  const expiresIn = Number.isFinite(rawExpires) && rawExpires > 0 ? rawExpires : 3600;

  return {
    provider: 'google-drive',
    accessToken,
    expiresIn,
    state,
  };
}

/**
 * Pure parser for PKCE query callbacks (`?code=...&state=...` or `?error=...`)
 * routing to either Dropbox or OneDrive based on `pendingProvider`.
 */
export function parsePkceQueryCallback(
  search: string,
  pendingProvider: PkceProviderId | null,
): CapturedDropboxCallback | CapturedOneDriveCallback | null {
  if (!search || !search.startsWith('?')) return null;
  const params = new URLSearchParams(search.slice(1));

  const code = params.get('code') ?? undefined;
  const state = params.get('state') ?? undefined;
  const error = params.get('error') ?? undefined;
  const errorDescription = params.get('error_description') ?? undefined;

  const hasPending = pendingProvider !== null;
  const provider: PkceProviderId = pendingProvider ?? 'dropbox';

  if (code && (state || hasPending)) {
    return {
      provider,
      code,
      state,
    };
  }

  if (error && (state || hasPending)) {
    return {
      provider,
      state,
      error,
      errorDescription,
    };
  }

  return null;
}

/**
 * Backwards-compatible alias for Dropbox PKCE query callback parsing.
 */
export function parseDropboxQueryCallback(
  search: string,
  hasPendingPkceState: boolean,
): CapturedDropboxCallback | null {
  const parsed = parsePkceQueryCallback(search, hasPendingPkceState ? 'dropbox' : null);
  return parsed && parsed.provider === 'dropbox' ? parsed : null;
}

function restoreCleanUrl(stripQueryOAuthParams: boolean): void {
  const stashed = safeSessionGet(RETURN_PATH_SESSION_KEY);
  safeSessionRemove(RETURN_PATH_SESSION_KEY);

  if (stashed && stashed.startsWith('/')) {
    try {
      window.history.replaceState(null, '', stashed);
      return;
    } catch {
      // Fallback below
    }
  }

  let nextSearch = window.location.search;
  if (stripQueryOAuthParams && nextSearch) {
    const params = new URLSearchParams(nextSearch.slice(1));
    params.delete('code');
    params.delete('state');
    params.delete('error');
    params.delete('error_description');
    params.delete('session_state');
    const serialized = params.toString();
    nextSearch = serialized ? `?${serialized}` : '';
  }

  const cleanUrl = `${window.location.pathname || '/'}${nextSearch}`;
  try {
    window.history.replaceState(null, '', cleanUrl);
  } catch {
    // Ignore history API restrictions
  }
}

/**
 * MUST run synchronously at app boot in `main.tsx` BEFORE `<BrowserRouter>` mounts
 * (and NEVER on standalone `/privacy` or `/terms` legal routes).
 * Touches ZERO IndexedDB / Dexie APIs.
 */
export function captureOAuthCallback(): CapturedOAuthCallback | null {
  if (typeof window === 'undefined') return null;

  // 1. Check Dropbox / OneDrive PKCE query callback (?code=...&state=... or ?error=...)
  const pkceParsed = parsePkceQueryCallback(window.location.search, peekPendingPkceProvider());
  if (pkceParsed) {
    memoryCapturedCallback = pkceParsed;
    safeSessionSet(PENDING_CALLBACK_SESSION_KEY, JSON.stringify(pkceParsed));
    restoreCleanUrl(true);
    return pkceParsed;
  }

  // 2. Check Google Drive implicit hash callback (#access_token=... or #error=...)
  const googleParsed = parseGoogleHashCallback(window.location.hash);
  if (googleParsed) {
    memoryCapturedCallback = googleParsed;
    safeSessionSet(PENDING_CALLBACK_SESSION_KEY, JSON.stringify(googleParsed));
    restoreCleanUrl(false);
    return googleParsed;
  }

  return null;
}

/**
 * Consumes a captured OAuth callback once inside SyncContext.
 */
export function consumePendingOAuthCallback(): CapturedOAuthCallback | null {
  if (memoryCapturedCallback) {
    const found = memoryCapturedCallback;
    memoryCapturedCallback = null;
    if (typeof window !== 'undefined') {
      safeSessionRemove(PENDING_CALLBACK_SESSION_KEY);
    }
    return found;
  }

  if (typeof window === 'undefined') return null;
  const raw = safeSessionGet(PENDING_CALLBACK_SESSION_KEY);
  if (!raw) return null;

  safeSessionRemove(PENDING_CALLBACK_SESSION_KEY);
  try {
    const parsed = JSON.parse(raw) as CapturedOAuthCallback;
    if (
      parsed &&
      (parsed.provider === 'dropbox' ||
        parsed.provider === 'onedrive' ||
        parsed.provider === 'google-drive')
    ) {
      return parsed;
    }
    return null;
  } catch {
    return null;
  }
}

export function formatOAuthCallbackError(
  provider: SyncProviderId,
  error?: string,
  errorDescription?: string,
): string {
  const label = PROVIDER_LABELS[provider] ?? 'Cloud';
  if (error === 'access_denied') {
    return `${label} sign-in was cancelled.`;
  }
  if (errorDescription && errorDescription.trim()) {
    return `${label} sign-in failed: ${errorDescription.trim()}`;
  }
  if (error && error.trim()) {
    return `${label} sign-in failed (${error.trim()}).`;
  }
  return `${label} sign-in failed. Please try again.`;
}
