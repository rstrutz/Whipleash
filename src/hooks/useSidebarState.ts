import { useCallback, useState } from 'react';

export const SIDEBAR_OPEN_KEY = 'whipleash:userSidebarOpen';
export const SIDEBAR_WIDTH_KEY = 'whipleash:sidebarWidth';
export const MIN_SIDEBAR_WIDTH = 220;
export const MAX_SIDEBAR_WIDTH = 420;
export const DEFAULT_SIDEBAR_WIDTH = 280;

export function clampSidebarWidth(width: number): number {
  if (!Number.isFinite(width)) return DEFAULT_SIDEBAR_WIDTH;
  return Math.round(Math.min(MAX_SIDEBAR_WIDTH, Math.max(MIN_SIDEBAR_WIDTH, width)));
}

function readStoredOpen(): boolean {
  try {
    const raw = window.localStorage.getItem(SIDEBAR_OPEN_KEY);
    if (raw === null) return true;
    return raw === 'true';
  } catch {
    return true;
  }
}

function readStoredWidth(): number {
  try {
    const raw = window.localStorage.getItem(SIDEBAR_WIDTH_KEY);
    if (raw === null) return DEFAULT_SIDEBAR_WIDTH;
    return clampSidebarWidth(Number(raw));
  } catch {
    return DEFAULT_SIDEBAR_WIDTH;
  }
}

export function useSidebarState() {
  const [userSidebarOpen, setUserSidebarOpenState] = useState<boolean>(readStoredOpen);
  const [sidebarWidth, setSidebarWidthState] = useState<number>(readStoredWidth);

  const setUserSidebarOpen = useCallback((next: boolean | ((prev: boolean) => boolean)) => {
    setUserSidebarOpenState((prev) => {
      const value = typeof next === 'function' ? next(prev) : next;
      try {
        window.localStorage.setItem(SIDEBAR_OPEN_KEY, String(value));
      } catch {
        // Ignore storage quota/private-mode errors
      }
      return value;
    });
  }, []);

  const toggleSidebar = useCallback(() => {
    setUserSidebarOpen((prev) => !prev);
  }, [setUserSidebarOpen]);

  const setSidebarWidth = useCallback((width: number) => {
    const clamped = clampSidebarWidth(width);
    setSidebarWidthState(clamped);
    try {
      window.localStorage.setItem(SIDEBAR_WIDTH_KEY, String(clamped));
    } catch {
      // Ignore storage quota/private-mode errors
    }
  }, []);

  return {
    userSidebarOpen,
    setUserSidebarOpen,
    toggleSidebar,
    sidebarWidth,
    setSidebarWidth,
  };
}
