import type { ChordNotation } from '../music/pitch';

export const CHORD_NOTATION_KEY = 'whipleash:chordNotation';
export const TEXT_SCALE_KEY = 'whipleash:textScale';
export const SCORE_SCALE_KEY = 'whipleash:scoreScale';
export const SCORE_VIEW_MODE_KEY = 'whipleash:scoreViewMode';
export const DEFAULT_INSTRUMENT_KEY = 'whipleash:defaultInstrument';

export type TextScale = 'sm' | 'md' | 'lg' | 'xl';
export type ScoreViewMode = 'tab' | 'tab-and-standard' | 'standard';
export type DefaultInstrument = 'none' | 'guitar' | 'bass' | 'drums' | 'vocals' | 'piano';

export const DEFAULT_INSTRUMENT_OPTIONS: ReadonlyArray<{
  value: DefaultInstrument;
  label: string;
}> = [
  { value: 'none', label: 'None' },
  { value: 'guitar', label: 'Guitar' },
  { value: 'bass', label: 'Bass' },
  { value: 'drums', label: 'Drums' },
  { value: 'vocals', label: 'Vocals' },
  { value: 'piano', label: 'Piano' },
] as const;

const DEFAULT_INSTRUMENT_SET = new Set<string>(DEFAULT_INSTRUMENT_OPTIONS.map((o) => o.value));

export const TEXT_SCALES: readonly TextScale[] = ['sm', 'md', 'lg', 'xl'] as const;
export const SCORE_SCALE_MIN = 0.65;
export const SCORE_SCALE_MAX = 1.4;
export const SCORE_SCALE_STEPS = [0.65, 0.75, 0.85, 1.0, 1.15, 1.25, 1.4] as const;
export const PDF_ZOOM_STEPS = [0.75, 1, 1.25, 1.5, 1.75, 2] as const;

export const TEXT_SCALE_CLASSES: Record<
  TextScale,
  { lyric: string; chord: string; chip: string }
> = {
  sm: { lyric: 'text-xs leading-relaxed', chord: 'text-[11px]', chip: 'text-xs' },
  md: { lyric: 'text-sm leading-relaxed', chord: 'text-xs', chip: 'text-sm' },
  lg: { lyric: 'text-base leading-relaxed', chord: 'text-sm', chip: 'text-base' },
  xl: { lyric: 'text-xl leading-relaxed', chord: 'text-base', chip: 'text-xl' },
};

export function clampScoreScale(value: number, fallback = 1.0): number {
  if (!Number.isFinite(value)) return fallback;
  const clamped = Math.min(SCORE_SCALE_MAX, Math.max(SCORE_SCALE_MIN, value));
  return Math.round(clamped * 100) / 100;
}

export function getDefaultScoreScale(isDesktop: boolean): number {
  return isDesktop ? 1.0 : 0.85;
}

export function getDefaultScoreViewMode(isDesktop: boolean): ScoreViewMode {
  return isDesktop ? 'tab-and-standard' : 'tab';
}

export function readChordNotation(): ChordNotation {
  if (typeof window === 'undefined') return 'intl';
  try {
    return window.localStorage.getItem(CHORD_NOTATION_KEY) === 'euro' ? 'euro' : 'intl';
  } catch {
    return 'intl';
  }
}

export function writeChordNotation(notation: ChordNotation): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(CHORD_NOTATION_KEY, notation);
  } catch {
    // Ignore storage quota/private-mode errors
  }
}

export function readTextScale(): TextScale {
  if (typeof window === 'undefined') return 'md';
  try {
    const raw = window.localStorage.getItem(TEXT_SCALE_KEY);
    if (raw === 'sm' || raw === 'md' || raw === 'lg' || raw === 'xl') {
      return raw;
    }
    return 'md';
  } catch {
    return 'md';
  }
}

export function writeTextScale(scale: TextScale): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(TEXT_SCALE_KEY, scale);
  } catch {
    // Ignore storage errors
  }
}

export function readScoreScale(isDesktop: boolean): number {
  const fallback = getDefaultScoreScale(isDesktop);
  if (typeof window === 'undefined') return fallback;
  try {
    const raw = window.localStorage.getItem(SCORE_SCALE_KEY);
    if (raw === null) return fallback;
    return clampScoreScale(Number(raw), fallback);
  } catch {
    return fallback;
  }
}

export function writeScoreScale(scale: number): number {
  const clamped = clampScoreScale(scale);
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(SCORE_SCALE_KEY, String(clamped));
    } catch {
      // Ignore storage errors
    }
  }
  return clamped;
}

export function readScoreViewMode(isDesktop: boolean): ScoreViewMode {
  const fallback = getDefaultScoreViewMode(isDesktop);
  if (typeof window === 'undefined') return fallback;
  try {
    const raw = window.localStorage.getItem(SCORE_VIEW_MODE_KEY);
    if (raw === 'tab' || raw === 'tab-and-standard' || raw === 'standard') {
      return raw;
    }
    return fallback;
  } catch {
    return fallback;
  }
}

export function writeScoreViewMode(mode: ScoreViewMode): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(SCORE_VIEW_MODE_KEY, mode);
  } catch {
    // Ignore storage errors
  }
}

export function readDefaultInstrument(): DefaultInstrument {
  if (typeof window === 'undefined') return 'none';
  try {
    const raw = window.localStorage.getItem(DEFAULT_INSTRUMENT_KEY);
    if (raw && DEFAULT_INSTRUMENT_SET.has(raw)) {
      return raw as DefaultInstrument;
    }
    return 'none';
  } catch {
    return 'none';
  }
}

export function writeDefaultInstrument(instrument: DefaultInstrument): DefaultInstrument {
  const safe: DefaultInstrument = DEFAULT_INSTRUMENT_SET.has(instrument) ? instrument : 'none';
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(DEFAULT_INSTRUMENT_KEY, safe);
    } catch {
      // Ignore storage errors
    }
  }
  return safe;
}
