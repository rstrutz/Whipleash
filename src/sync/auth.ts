import { db } from '../db';
import type { GoogleTokenClient, GoogleTokenResponse } from '../types/google-gsi';

export const GOOGLE_DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.file';
export const OAUTH_CLIENT_ID_KV_KEY = 'oauthClientId';
export const TOKEN_EXPIRY_BUFFER_MS = 60_000;

const TOKEN_SESSION_KEY = 'whipleash:oauthToken';
const RETURN_PATH_SESSION_KEY = 'whipleash:oauthReturnPath';
const JUST_RETURNED_SESSION_KEY = 'whipleash:oauthJustReturned';

export interface OAuthTokenState {
  accessToken: string;
  expiresAt: number; // Unix ms
}

type AuthListener = (token: OAuthTokenState | null, error?: string) => void;

let activeToken: OAuthTokenState | null = null;
let cachedClientId: string = readEnvClientId();
let tokenClient: GoogleTokenClient | null = null;
let tokenClientForId: string | null = null;
const listeners = new Set<AuthListener>();

function readEnvClientId(): string {
  try {
    const env = (import.meta as ImportMeta & { env?: Record<string, string | undefined> }).env;
    return (env?.VITE_GOOGLE_CLIENT_ID ?? '').trim();
  } catch {
    return '';
  }
}

function notifyListeners(error?: string): void {
  for (const fn of listeners) {
    try {
      fn(activeToken, error);
    } catch {
      // Ignore listener errors
    }
  }
}

export function subscribeAuth(listener: AuthListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function readTokenFromSession(): OAuthTokenState | null {
  try {
    const raw = window.sessionStorage.getItem(TOKEN_SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<OAuthTokenState>;
    if (
      typeof parsed.accessToken === 'string' &&
      parsed.accessToken.length > 0 &&
      typeof parsed.expiresAt === 'number' &&
      Number.isFinite(parsed.expiresAt)
    ) {
      return { accessToken: parsed.accessToken, expiresAt: parsed.expiresAt };
    }
    return null;
  } catch {
    return null;
  }
}

function writeTokenToSession(token: OAuthTokenState | null): void {
  try {
    if (!token) {
      window.sessionStorage.removeItem(TOKEN_SESSION_KEY);
    } else {
      window.sessionStorage.setItem(TOKEN_SESSION_KEY, JSON.stringify(token));
    }
  } catch {
    // Ignore restricted sessionStorage errors
  }
}

export function setAccessToken(accessToken: string, expiresInSeconds: number): OAuthTokenState {
  const safeSeconds =
    Number.isFinite(expiresInSeconds) && expiresInSeconds > 0 ? expiresInSeconds : 3600;
  const next: OAuthTokenState = {
    accessToken,
    expiresAt: Date.now() + safeSeconds * 1000,
  };
  activeToken = next;
  writeTokenToSession(next);
  notifyListeners();
  return next;
}

export function clearAccessToken(): void {
  activeToken = null;
  writeTokenToSession(null);
  notifyListeners();
}

export function getTokenState(): OAuthTokenState | null {
  if (!activeToken && typeof window !== 'undefined') {
    activeToken = readTokenFromSession();
  }
  return activeToken;
}

export function getValidAccessToken(bufferMs = TOKEN_EXPIRY_BUFFER_MS): string | null {
  const token = getTokenState();
  if (!token) return null;
  if (Date.now() >= token.expiresAt - bufferMs) {
    return null;
  }
  return token.accessToken;
}

export function isTokenExpiringOrExpired(bufferMs = TOKEN_EXPIRY_BUFFER_MS): boolean {
  const token = getTokenState();
  if (!token) return true;
  return Date.now() >= token.expiresAt - bufferMs;
}

export function hasStoredSessionToken(): boolean {
  return getTokenState() !== null;
}

export function getEnvDefaultClientId(): string {
  return readEnvClientId();
}

export function getCachedOAuthClientId(): string {
  return cachedClientId;
}

export async function loadOAuthClientId(): Promise<string> {
  const stored = await db.syncKV.get(OAUTH_CLIENT_ID_KV_KEY);
  const resolved = stored?.value?.trim() || readEnvClientId();
  cachedClientId = resolved;
  ensureGisTokenClientInitialized();
  return resolved;
}

export async function saveOAuthClientId(clientId: string): Promise<string> {
  const trimmed = clientId.trim();
  if (trimmed) {
    await db.syncKV.put({ key: OAUTH_CLIENT_ID_KV_KEY, value: trimmed });
  } else {
    await db.syncKV.delete(OAUTH_CLIENT_ID_KV_KEY);
  }
  const resolved = trimmed || readEnvClientId();
  cachedClientId = resolved;
  tokenClient = null;
  tokenClientForId = null;
  ensureGisTokenClientInitialized();
  return resolved;
}

export function isIosStandaloneMode(): boolean {
  if (typeof navigator === 'undefined') return false;
  return navigator.standalone === true;
}

/**
 * Pure parser for OAuth 2.0 implicit redirect hash fragments
 * (`#access_token=...&expires_in=...&token_type=Bearer`).
 */
export function parseOAuthRedirectHash(hash: string): {
  accessToken?: string;
  expiresIn?: number;
  error?: string;
} | null {
  if (!hash || !hash.startsWith('#')) return null;
  const body = hash.slice(1);
  if (!body.includes('access_token=') && !body.includes('error=')) {
    return null;
  }

  const params = new URLSearchParams(body);
  const error = params.get('error');
  if (error) {
    return { error };
  }

  const accessToken = params.get('access_token');
  if (!accessToken) return null;

  const rawExpires = Number(params.get('expires_in'));
  const expiresIn = Number.isFinite(rawExpires) && rawExpires > 0 ? rawExpires : 3600;
  return { accessToken, expiresIn };
}

/**
 * MUST be invoked synchronously at app boot in main.tsx BEFORE <BrowserRouter> mounts!
 * Captures `#access_token=...&expires_in=...` from iOS standalone / implicit redirect,
 * strips the hash via history.replaceState, and restores the stashed app route.
 */
export function captureOAuthRedirectHash(): boolean {
  if (typeof window === 'undefined') return false;

  // Hydrate any existing session token first
  activeToken = readTokenFromSession();

  const parsed = parseOAuthRedirectHash(window.location.hash);
  if (!parsed) return false;

  let restoredPath = `${window.location.pathname}${window.location.search}`;
  try {
    const stashed = window.sessionStorage.getItem(RETURN_PATH_SESSION_KEY);
    window.sessionStorage.removeItem(RETURN_PATH_SESSION_KEY);
    if (stashed && stashed.startsWith('/')) {
      restoredPath = stashed;
    }
  } catch {
    // Ignore storage errors
  }

  // Strip the sensitive hash fragment before React Router initializes
  try {
    window.history.replaceState(null, '', restoredPath || '/');
  } catch {
    // Ignore history API restrictions
  }

  if (parsed.accessToken) {
    setAccessToken(parsed.accessToken, parsed.expiresIn ?? 3600);
    try {
      window.sessionStorage.setItem(JUST_RETURNED_SESSION_KEY, '1');
    } catch {
      // Ignore storage errors
    }
    return true;
  }

  return false;
}

export function consumeOAuthJustReturnedFlag(): boolean {
  try {
    const flag = window.sessionStorage.getItem(JUST_RETURNED_SESSION_KEY);
    if (flag === '1') {
      window.sessionStorage.removeItem(JUST_RETURNED_SESSION_KEY);
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

export function buildImplicitOAuthUrl(clientId: string, origin: string): string {
  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: `${origin}/`,
    response_type: 'token',
    scope: GOOGLE_DRIVE_SCOPE,
    include_granted_scopes: 'true',
  });
  return `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`;
}

export function triggerImplicitOAuthRedirect(clientId: string): void {
  if (typeof window === 'undefined') return;
  try {
    const currentRoute = `${window.location.pathname}${window.location.search}`;
    window.sessionStorage.setItem(RETURN_PATH_SESSION_KEY, currentRoute || '/');
  } catch {
    // Ignore storage errors
  }
  const url = buildImplicitOAuthUrl(clientId, window.location.origin);
  window.location.assign(url);
}

/**
 * Eagerly initializes Google Identity Services TokenClient when online so
 * clicking "Connect Google Drive" can call requestAccessToken() synchronously.
 */
export function ensureGisTokenClientInitialized(): GoogleTokenClient | null {
  if (typeof window === 'undefined') return null;
  if (!cachedClientId) return null;
  if (typeof navigator !== 'undefined' && !navigator.onLine) return null;

  const oauth2 = window.google?.accounts?.oauth2;
  if (!oauth2?.initTokenClient) return null;

  if (tokenClient && tokenClientForId === cachedClientId) {
    return tokenClient;
  }

  const clientIdSnapshot = cachedClientId;
  tokenClient = oauth2.initTokenClient({
    client_id: clientIdSnapshot,
    scope: GOOGLE_DRIVE_SCOPE,
    callback: (response: GoogleTokenResponse) => {
      if (response.error) {
        notifyListeners(response.error_description || response.error);
        return;
      }
      if (response.access_token) {
        const expiresIn = Number(response.expires_in) || 3600;
        setAccessToken(response.access_token, expiresIn);
      }
    },
    error_callback: (err) => {
      // Automatic fallback to implicit redirect if browser blocked the popup
      if (err?.type === 'popup_failed_to_open') {
        triggerImplicitOAuthRedirect(clientIdSnapshot);
        return;
      }
      if (err?.type && err.type !== 'popup_closed') {
        notifyListeners(err.message || `Google Sign-In error: ${err.type}`);
      }
    },
  });
  tokenClientForId = clientIdSnapshot;
  return tokenClient;
}

/**
 * Starts non-blocking background initialization of cachedClientId + GIS client.
 * Never blocks offline boot.
 */
export function bootAuthEagerly(): void {
  activeToken = readTokenFromSession();
  void loadOAuthClientId();

  if (typeof window === 'undefined') return;

  // Poll briefly while online until async gsi/client finishes loading (max ~10s)
  let attempts = 0;
  const tryInit = () => {
    if (ensureGisTokenClientInitialized()) return;
    attempts += 1;
    if (attempts < 20 && navigator.onLine) {
      window.setTimeout(tryInit, 500);
    }
  };
  tryInit();

  window.addEventListener('online', () => {
    attempts = 0;
    tryInit();
  });
}

export type ConnectLaunchResult =
  | { ok: true; method: 'gis-popup' | 'implicit-redirect' }
  | { ok: false; reason: 'missing-client-id' | 'offline' };

/**
 * SYNCHRONOUS entry point called directly from the Connect/Reconnect button onClick handler.
 * Zero `await` calls beforehand so Safari/Chrome never classify the popup as blocked!
 */
export function connectGoogleDriveSync(options?: {
  clientIdOverride?: string;
  prompt?: '' | 'consent' | 'select_account';
}): ConnectLaunchResult {
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    return { ok: false, reason: 'offline' };
  }

  const clientId = (options?.clientIdOverride ?? cachedClientId).trim();
  if (!clientId) {
    return { ok: false, reason: 'missing-client-id' };
  }

  if (clientId !== cachedClientId) {
    cachedClientId = clientId;
    tokenClient = null;
    tokenClientForId = null;
  }

  // CRITICAL iOS STANDALONE PWA FIX: use implicit redirect in iOS Home Screen standalone mode
  if (isIosStandaloneMode()) {
    triggerImplicitOAuthRedirect(clientId);
    return { ok: true, method: 'implicit-redirect' };
  }

  const client = ensureGisTokenClientInitialized();
  if (client) {
    try {
      client.requestAccessToken({ prompt: options?.prompt ?? '' });
      return { ok: true, method: 'gis-popup' };
    } catch {
      triggerImplicitOAuthRedirect(clientId);
      return { ok: true, method: 'implicit-redirect' };
    }
  }

  // Fallback when GIS script is unavailable or blocked
  triggerImplicitOAuthRedirect(clientId);
  return { ok: true, method: 'implicit-redirect' };
}

export function disconnectGoogleDrive(): void {
  const token = activeToken?.accessToken;
  clearAccessToken();
  if (token && typeof window !== 'undefined' && window.google?.accounts?.oauth2?.revoke) {
    try {
      window.google.accounts.oauth2.revoke(token);
    } catch {
      // Ignore revoke errors when offline
    }
  }
}
