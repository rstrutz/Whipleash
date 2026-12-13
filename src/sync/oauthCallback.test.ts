import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  captureOAuthCallback,
  consumePendingOAuthCallback,
  formatOAuthCallbackError,
  parsePkceQueryCallback,
  peekPendingPkceProvider,
  PKCE_STORAGE_KEY,
  RETURN_PATH_SESSION_KEY,
} from './oauthCallback';

describe('Phase 2.1-6: whipleash:pkceState Dropbox vs. OneDrive Callback Disambiguation', () => {
  beforeEach(() => {
    window.localStorage.clear();
    window.sessionStorage.clear();
    window.history.replaceState(null, '', '/');
  });

  afterEach(() => {
    window.localStorage.clear();
    window.sessionStorage.clear();
    window.history.replaceState(null, '', '/');
  });

  it('routes ?code=&state= to OneDrive when whipleash:pkceState stores provider: onedrive', () => {
    window.localStorage.setItem(
      PKCE_STORAGE_KEY,
      JSON.stringify({
        provider: 'onedrive',
        verifier: 'v-od',
        state: 'st-od',
        startedAt: Date.now(),
        redirectUri: 'http://localhost:3000/',
      }),
    );
    window.sessionStorage.setItem(RETURN_PATH_SESSION_KEY, '/settings');
    window.history.replaceState(null, '', '/?code=od-code-123&state=st-od');

    expect(peekPendingPkceProvider()).toBe('onedrive');
    const captured = captureOAuthCallback();
    expect(captured).toEqual({
      provider: 'onedrive',
      code: 'od-code-123',
      state: 'st-od',
    });

    // Strips query params and restores stashed return path
    expect(window.location.pathname).toBe('/settings');
    expect(window.location.search).toBe('');

    const consumed = consumePendingOAuthCallback();
    expect(consumed).toEqual(captured);
    expect(consumePendingOAuthCallback()).toBeNull();
  });

  it('routes ?code=&state= to Dropbox when whipleash:pkceState stores provider: dropbox or legacy payload', () => {
    window.localStorage.setItem(
      PKCE_STORAGE_KEY,
      JSON.stringify({
        provider: 'dropbox',
        verifier: 'v-dbx',
        state: 'st-dbx',
        startedAt: Date.now(),
        redirectUri: 'http://localhost:3000/',
      }),
    );
    window.history.replaceState(null, '', '/?code=dbx-code-456&state=st-dbx');

    expect(peekPendingPkceProvider()).toBe('dropbox');
    const captured = captureOAuthCallback();
    expect(captured).toEqual({
      provider: 'dropbox',
      code: 'dbx-code-456',
      state: 'st-dbx',
    });
    expect(consumePendingOAuthCallback()).toEqual(captured);

    // Legacy state without explicit provider field still resolves to dropbox
    window.localStorage.setItem(
      PKCE_STORAGE_KEY,
      JSON.stringify({
        verifier: 'v-legacy',
        state: 'st-legacy',
        startedAt: Date.now(),
        redirectUri: 'http://localhost:3000/',
      }),
    );
    expect(peekPendingPkceProvider()).toBe('dropbox');
  });

  it('routes ?error=access_denied to the active PKCE provider and formats errors cleanly', () => {
    const parsed = parsePkceQueryCallback(
      '?error=access_denied&error_description=User+cancelled&state=st-od',
      'onedrive',
    );
    expect(parsed).toEqual({
      provider: 'onedrive',
      state: 'st-od',
      error: 'access_denied',
      errorDescription: 'User cancelled',
    });
    expect(formatOAuthCallbackError('onedrive', 'access_denied')).toBe(
      'OneDrive sign-in was cancelled.',
    );
    expect(formatOAuthCallbackError('dropbox', 'server_error', 'Try later')).toBe(
      'Dropbox sign-in failed: Try later',
    );
  });
});
