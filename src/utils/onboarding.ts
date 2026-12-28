export const GUIDE_SEEN_STORAGE_KEY = 'whipleash:guideSeen';
export const HOME_INTRO_DISMISSED_KEY = 'whipleash:homeIntroDismissed';

const STANDALONE_ZERO_DEXIE_PATHS = new Set(['/privacy', '/terms', '/audio-to-tab']);

export function hasSeenWelcomeGuide(): boolean {
  if (typeof window === 'undefined') return true;
  const normalizedPath = window.location.pathname.replace(/\/+$/, '') || '/';
  if (STANDALONE_ZERO_DEXIE_PATHS.has(normalizedPath)) {
    return true;
  }
  try {
    return window.localStorage.getItem(GUIDE_SEEN_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

export function markWelcomeGuideSeen(): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(GUIDE_SEEN_STORAGE_KEY, '1');
  } catch {
    // Ignore restricted storage environments
  }
}

export function isHomeIntroDismissed(): boolean {
  if (typeof window === 'undefined') return true;
  try {
    return window.localStorage.getItem(HOME_INTRO_DISMISSED_KEY) !== '0';
  } catch {
    return true;
  }
}

export function setHomeIntroDismissed(dismissed: boolean): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(HOME_INTRO_DISMISSED_KEY, dismissed ? '1' : '0');
  } catch {
    // Ignore restricted storage environments
  }
}
