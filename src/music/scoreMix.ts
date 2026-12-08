export const SCORE_MASTER_VOLUME_KEY = 'whipleash:scoreMasterVolume';

export const DEFAULT_SCORE_MASTER_VOLUME = 1.0;
export const MIN_SCORE_MASTER_VOLUME = 0;
export const MAX_SCORE_MASTER_VOLUME = 1.0;
export const SCORE_MASTER_VOLUME_STEP = 0.05;

export const DEFAULT_TRACK_VOLUME = 1.0;
export const MIN_TRACK_VOLUME = 0;
export const MAX_TRACK_VOLUME = 2.0;
export const TRACK_VOLUME_STEP = 0.05;

export interface ScoreTrackMixState {
  trackVolumes: Record<number, number>;
  trackMutes: Record<number, boolean>;
  trackSolos: Record<number, boolean>;
}

function roundTwoDecimals(value: number): number {
  const rounded = Math.round(value * 100) / 100;
  return Object.is(rounded, -0) ? 0 : rounded;
}

export function clampScoreMasterVolume(
  value: number,
  fallback = DEFAULT_SCORE_MASTER_VOLUME,
): number {
  if (!Number.isFinite(value)) return fallback;
  const clamped = Math.min(MAX_SCORE_MASTER_VOLUME, Math.max(MIN_SCORE_MASTER_VOLUME, value));
  return roundTwoDecimals(clamped);
}

export function clampTrackVolume(
  value: number,
  fallback = DEFAULT_TRACK_VOLUME,
): number {
  if (!Number.isFinite(value)) return fallback;
  const clamped = Math.min(MAX_TRACK_VOLUME, Math.max(MIN_TRACK_VOLUME, value));
  return roundTwoDecimals(clamped);
}

export function formatVolumePercent(value: number): string {
  if (!Number.isFinite(value)) return '100%';
  return `${Math.round(Math.max(0, value) * 100)}%`;
}

export function readScoreMasterVolume(): number {
  if (typeof window === 'undefined') return DEFAULT_SCORE_MASTER_VOLUME;
  try {
    const raw = window.localStorage.getItem(SCORE_MASTER_VOLUME_KEY);
    if (raw === null || raw.trim() === '') return DEFAULT_SCORE_MASTER_VOLUME;
    const parsed = Number(raw);
    return clampScoreMasterVolume(parsed, DEFAULT_SCORE_MASTER_VOLUME);
  } catch {
    return DEFAULT_SCORE_MASTER_VOLUME;
  }
}

export function writeScoreMasterVolume(value: number): number {
  const clamped = clampScoreMasterVolume(value, DEFAULT_SCORE_MASTER_VOLUME);
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(SCORE_MASTER_VOLUME_KEY, String(clamped));
    } catch {
      // Ignore storage quota or private-mode errors
    }
  }
  return clamped;
}

export function resetTrackMix(): ScoreTrackMixState {
  return {
    trackVolumes: {},
    trackMutes: {},
    trackSolos: {},
  };
}

export function createScoreTrackMix(
  initial?: Partial<ScoreTrackMixState>,
): ScoreTrackMixState {
  const trackVolumes: Record<number, number> = {};
  const trackMutes: Record<number, boolean> = {};
  const trackSolos: Record<number, boolean> = {};

  if (initial?.trackVolumes) {
    for (const [key, rawVol] of Object.entries(initial.trackVolumes)) {
      const idx = Number(key);
      if (!Number.isInteger(idx) || idx < 0) continue;
      const clamped = clampTrackVolume(rawVol, DEFAULT_TRACK_VOLUME);
      if (Math.abs(clamped - DEFAULT_TRACK_VOLUME) > 1e-6) {
        trackVolumes[idx] = clamped;
      }
    }
  }

  if (initial?.trackMutes) {
    for (const [key, muted] of Object.entries(initial.trackMutes)) {
      const idx = Number(key);
      if (!Number.isInteger(idx) || idx < 0) continue;
      if (muted === true) {
        trackMutes[idx] = true;
      }
    }
  }

  if (initial?.trackSolos) {
    for (const [key, solo] of Object.entries(initial.trackSolos)) {
      const idx = Number(key);
      if (!Number.isInteger(idx) || idx < 0) continue;
      if (solo === true) {
        trackSolos[idx] = true;
      }
    }
  }

  return { trackVolumes, trackMutes, trackSolos };
}

export function getTrackVolume(mix: ScoreTrackMixState, trackIndex: number): number {
  const raw = mix.trackVolumes[trackIndex];
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return DEFAULT_TRACK_VOLUME;
  return clampTrackVolume(raw, DEFAULT_TRACK_VOLUME);
}

export function isTrackMuted(mix: ScoreTrackMixState, trackIndex: number): boolean {
  return mix.trackMutes[trackIndex] === true;
}

export function isTrackSolo(mix: ScoreTrackMixState, trackIndex: number): boolean {
  return mix.trackSolos[trackIndex] === true;
}

export function setTrackVolume(
  mix: ScoreTrackMixState,
  trackIndex: number,
  volume: number,
): ScoreTrackMixState {
  if (!Number.isInteger(trackIndex) || trackIndex < 0) return mix;
  const clamped = clampTrackVolume(volume, DEFAULT_TRACK_VOLUME);
  const nextVolumes = { ...mix.trackVolumes };
  if (Math.abs(clamped - DEFAULT_TRACK_VOLUME) <= 1e-6) {
    delete nextVolumes[trackIndex];
  } else {
    nextVolumes[trackIndex] = clamped;
  }
  return {
    ...mix,
    trackVolumes: nextVolumes,
  };
}

export function setTrackMute(
  mix: ScoreTrackMixState,
  trackIndex: number,
  muted: boolean,
): ScoreTrackMixState {
  if (!Number.isInteger(trackIndex) || trackIndex < 0) return mix;
  const nextMutes = { ...mix.trackMutes };
  if (muted) {
    nextMutes[trackIndex] = true;
  } else {
    delete nextMutes[trackIndex];
  }
  return {
    ...mix,
    trackMutes: nextMutes,
  };
}

export function setTrackSolo(
  mix: ScoreTrackMixState,
  trackIndex: number,
  solo: boolean,
): ScoreTrackMixState {
  if (!Number.isInteger(trackIndex) || trackIndex < 0) return mix;
  const nextSolos = { ...mix.trackSolos };
  if (solo) {
    nextSolos[trackIndex] = true;
  } else {
    delete nextSolos[trackIndex];
  }
  return {
    ...mix,
    trackSolos: nextSolos,
  };
}

function isTrackIndexInBounds(key: string, trackCount?: number): boolean {
  const idx = Number(key);
  if (!Number.isInteger(idx) || idx < 0) return false;
  if (typeof trackCount === 'number' && trackCount >= 0 && idx >= trackCount) return false;
  return true;
}

export function hasCustomTrackMix(mix: ScoreTrackMixState, trackCount?: number): boolean {
  for (const [key, vol] of Object.entries(mix.trackVolumes)) {
    if (!isTrackIndexInBounds(key, trackCount)) continue;
    if (Math.abs(clampTrackVolume(vol, DEFAULT_TRACK_VOLUME) - DEFAULT_TRACK_VOLUME) > 1e-6) {
      return true;
    }
  }
  for (const [key, muted] of Object.entries(mix.trackMutes)) {
    if (!isTrackIndexInBounds(key, trackCount)) continue;
    if (muted === true) return true;
  }
  for (const [key, solo] of Object.entries(mix.trackSolos)) {
    if (!isTrackIndexInBounds(key, trackCount)) continue;
    if (solo === true) return true;
  }
  return false;
}

export function hasActiveMixIndicator(
  masterVolume: number,
  mix: ScoreTrackMixState,
  trackCount?: number,
): boolean {
  const clampedMaster = clampScoreMasterVolume(masterVolume, DEFAULT_SCORE_MASTER_VOLUME);
  return (
    Math.abs(clampedMaster - DEFAULT_SCORE_MASTER_VOLUME) > 1e-6 ||
    hasCustomTrackMix(mix, trackCount)
  );
}
