import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';

export type WhipleashTheme = 'dark' | 'light';

export const THEME_STORAGE_KEY = 'whipleash:theme';
export const THEME_FOLLOW_SYSTEM_KEY = 'whipleash:themeFollowSystem';

function getSystemTheme(): WhipleashTheme {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return 'dark';
  }
  return window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
}

function readStoredFollowSystem(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.localStorage.getItem(THEME_FOLLOW_SYSTEM_KEY) === 'true';
  } catch {
    return false;
  }
}

function readStoredTheme(followSystem: boolean): WhipleashTheme {
  if (followSystem) return getSystemTheme();
  if (typeof window === 'undefined') return 'dark';
  try {
    const saved = window.localStorage.getItem(THEME_STORAGE_KEY);
    if (saved === 'light' || saved === 'dark') return saved;
  } catch {
    // Ignore storage access errors
  }
  const attr = document.documentElement.dataset.theme;
  return attr === 'light' ? 'light' : 'dark';
}

let themeSwitchRaf: number | null = null;

function applyThemeToDocument(theme: WhipleashTheme): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  const isChanging = root.dataset.theme !== undefined && root.dataset.theme !== theme;

  if (isChanging) {
    if (themeSwitchRaf !== null && typeof window !== 'undefined') {
      window.cancelAnimationFrame(themeSwitchRaf);
      themeSwitchRaf = null;
    }
    root.classList.add('theme-switching');
  }

  root.dataset.theme = theme;
  root.style.colorScheme = theme;
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) {
    meta.setAttribute('content', theme === 'light' ? '#FFFFFF' : '#0E0E11');
  }

  if (isChanging) {
    // Force a synchronous style flush before re-enabling transitions on the next frame
    void root.offsetHeight;
    if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
      themeSwitchRaf = window.requestAnimationFrame(() => {
        root.classList.remove('theme-switching');
        themeSwitchRaf = null;
      });
    } else {
      root.classList.remove('theme-switching');
    }
  }
}

interface ThemeContextValue {
  theme: WhipleashTheme;
  followSystem: boolean;
  setTheme: (next: WhipleashTheme) => void;
  toggleTheme: () => void;
  setFollowSystem: (follow: boolean) => void;
}

const ThemeContext = createContext<ThemeContextValue | null>(null);

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [followSystem, setFollowSystemState] = useState<boolean>(readStoredFollowSystem);
  const [theme, setThemeState] = useState<WhipleashTheme>(() =>
    readStoredTheme(readStoredFollowSystem()),
  );

  // Sync DOM attributes whenever theme changes
  useEffect(() => {
    applyThemeToDocument(theme);
  }, [theme]);

  // Listen to OS color scheme changes only when Follow OS Theme is enabled
  useEffect(() => {
    if (!followSystem || typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return;
    }

    const mql = window.matchMedia('(prefers-color-scheme: light)');
    const syncFromOs = () => {
      const next: WhipleashTheme = mql.matches ? 'light' : 'dark';
      setThemeState(next);
      applyThemeToDocument(next);
    };

    syncFromOs();
    mql.addEventListener('change', syncFromOs);
    return () => mql.removeEventListener('change', syncFromOs);
  }, [followSystem]);

  const setTheme = useCallback((next: WhipleashTheme) => {
    setFollowSystemState(false);
    setThemeState(next);
    applyThemeToDocument(next);
    try {
      window.localStorage.setItem(THEME_FOLLOW_SYSTEM_KEY, 'false');
      window.localStorage.setItem(THEME_STORAGE_KEY, next);
    } catch {
      // Ignore storage quota/private-mode errors
    }
  }, []);

  const toggleTheme = useCallback(() => {
    setFollowSystemState(false);
    setThemeState((prev) => {
      const next: WhipleashTheme = prev === 'dark' ? 'light' : 'dark';
      applyThemeToDocument(next);
      try {
        window.localStorage.setItem(THEME_FOLLOW_SYSTEM_KEY, 'false');
        window.localStorage.setItem(THEME_STORAGE_KEY, next);
      } catch {
        // Ignore storage errors
      }
      return next;
    });
  }, []);

  const setFollowSystem = useCallback((follow: boolean) => {
    setFollowSystemState(follow);
    try {
      window.localStorage.setItem(THEME_FOLLOW_SYSTEM_KEY, String(follow));
    } catch {
      // Ignore storage errors
    }
    if (follow) {
      const osTheme = getSystemTheme();
      setThemeState(osTheme);
      applyThemeToDocument(osTheme);
    } else {
      setThemeState((curr) => {
        try {
          window.localStorage.setItem(THEME_STORAGE_KEY, curr);
        } catch {
          // Ignore storage errors
        }
        return curr;
      });
    }
  }, []);

  const value = useMemo<ThemeContextValue>(
    () => ({
      theme,
      followSystem,
      setTheme,
      toggleTheme,
      setFollowSystem,
    }),
    [theme, followSystem, setTheme, toggleTheme, setFollowSystem],
  );

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useTheme(): ThemeContextValue {
  const ctx = useContext(ThemeContext);
  if (!ctx) {
    throw new Error('useTheme must be used within ThemeProvider');
  }
  return ctx;
}
