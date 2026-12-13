import {
  clampBpm,
  normalizeSubdivision,
  type MetronomeSubdivision,
} from '../music/metronomeMeter';

export const METRONOME_PREFS_KEY = 'whipleash:metronomePrefs';
export const STANDALONE_METRONOME_BPM_KEY = 'whipleash:standaloneMetronomeBpm';
export const STANDALONE_METRONOME_DEFAULT_BPM = 100;

export type MetronomeSound = 'woodblock' | 'click' | 'soft';

export interface MetronomePrefs {
  sound: MetronomeSound;
  subdivision: MetronomeSubdivision;
  accentDownbeat: boolean;
  volume: number;
}

export const DEFAULT_METRONOME_PREFS: MetronomePrefs = {
  sound: 'woodblock',
  subdivision: 1,
  accentDownbeat: true,
  volume: 0.8,
};

function isValidSound(raw: unknown): raw is MetronomeSound {
  return raw === 'woodblock' || raw === 'click' || raw === 'soft';
}

export function clampMetronomeVolume(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_METRONOME_PREFS.volume;
  return Math.round(Math.min(1, Math.max(0, value)) * 100) / 100;
}

export function sanitizeMetronomePrefs(raw: unknown): MetronomePrefs {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ...DEFAULT_METRONOME_PREFS };
  }
  const rec = raw as Record<string, unknown>;
  return {
    sound: isValidSound(rec.sound) ? rec.sound : DEFAULT_METRONOME_PREFS.sound,
    subdivision: normalizeSubdivision(rec.subdivision),
    accentDownbeat:
      typeof rec.accentDownbeat === 'boolean'
        ? rec.accentDownbeat
        : DEFAULT_METRONOME_PREFS.accentDownbeat,
    volume:
      typeof rec.volume === 'number'
        ? clampMetronomeVolume(rec.volume)
        : DEFAULT_METRONOME_PREFS.volume,
  };
}

export function readMetronomePrefs(): MetronomePrefs {
  if (typeof window === 'undefined') return { ...DEFAULT_METRONOME_PREFS };
  try {
    const raw = window.localStorage.getItem(METRONOME_PREFS_KEY);
    if (!raw) return { ...DEFAULT_METRONOME_PREFS };
    return sanitizeMetronomePrefs(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_METRONOME_PREFS };
  }
}

export function writeMetronomePrefs(prefs: MetronomePrefs): MetronomePrefs {
  const clean = sanitizeMetronomePrefs(prefs);
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(METRONOME_PREFS_KEY, JSON.stringify(clean));
    } catch {
      // Ignore storage quota/private-mode errors
    }
  }
  return clean;
}

export function readStandaloneMetronomeBpm(): number {
  if (typeof window === 'undefined') return STANDALONE_METRONOME_DEFAULT_BPM;
  try {
    const raw = window.localStorage.getItem(STANDALONE_METRONOME_BPM_KEY);
    if (raw === null) return STANDALONE_METRONOME_DEFAULT_BPM;
    return clampBpm(Number(raw), STANDALONE_METRONOME_DEFAULT_BPM);
  } catch {
    return STANDALONE_METRONOME_DEFAULT_BPM;
  }
}

export function writeStandaloneMetronomeBpm(bpm: number): number {
  const clean = clampBpm(bpm, STANDALONE_METRONOME_DEFAULT_BPM);
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(STANDALONE_METRONOME_BPM_KEY, String(clean));
    } catch {
      // Ignore storage quota/private-mode errors
    }
  }
  return clean;
}
