export const AUDIO_SPEED_STORAGE_KEY = 'whipleash:audioSpeed';
export const AUDIO_SPEED_MIN = 0.5;
export const AUDIO_SPEED_MAX = 1.25;
export const AUDIO_SPEED_MAX_ENTRIES = 50;
export const SOFT_MAX_SAVED_LOOPS = 20;

export function formatPreciseAudioTime(seconds: number): string {
  const s = Number.isFinite(seconds) && seconds >= 0 ? seconds : 0;
  const mins = Math.floor(s / 60);
  const secs = s % 60;
  return `${mins}:${secs < 10 ? '0' : ''}${secs.toFixed(1)}`;
}

/**
 * Compact timestamp for 1-tap Saved Loop pills (omits `.0` on whole seconds to fit 2–3 pills/row at 375px).
 */
export function formatCompactAudioTime(seconds: number): string {
  const s = Number.isFinite(seconds) && seconds >= 0 ? Math.round(seconds * 10) / 10 : 0;
  const mins = Math.floor(s / 60);
  const secs = s % 60;
  const isWhole = Math.abs(secs - Math.round(secs)) < 0.05;
  if (isWhole) {
    const wholeSecs = Math.round(secs);
    if (wholeSecs === 60) {
      return `${mins + 1}:00`;
    }
    return `${mins}:${wholeSecs < 10 ? '0' : ''}${wholeSecs}`;
  }
  return `${mins}:${secs < 10 ? '0' : ''}${secs.toFixed(1)}`;
}

export function clampAudioSpeed(rate: number): number {
  if (!Number.isFinite(rate)) return 1.0;
  const clamped = Math.min(AUDIO_SPEED_MAX, Math.max(AUDIO_SPEED_MIN, rate));
  return Math.round(clamped * 100) / 100;
}

function readSpeedMap(): Record<string, number> {
  if (typeof window === 'undefined') return {};
  try {
    const raw = window.localStorage.getItem(AUDIO_SPEED_STORAGE_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};

    const clean: Record<string, number> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof k === 'string' && k.length > 0 && typeof v === 'number' && Number.isFinite(v)) {
        clean[k] = clampAudioSpeed(v);
      }
    }
    return clean;
  } catch {
    return {};
  }
}

export function readAudioSpeed(blockId: string): number {
  const map = readSpeedMap();
  return map[blockId] ?? 1.0;
}

/**
 * Persists device-local playback speed for an AudioBlock (`0.5–1.25`),
 * enforcing a 50-entry recency cap in `whipleash:audioSpeed`.
 */
export function writeAudioSpeed(blockId: string, rate: number): number {
  const clamped = clampAudioSpeed(rate);
  if (typeof window === 'undefined' || !blockId) return clamped;

  try {
    const map = readSpeedMap();
    // Move blockId to end of insertion order for LRU-like recency
    if (Object.prototype.hasOwnProperty.call(map, blockId)) {
      delete map[blockId];
    }
    map[blockId] = clamped;

    const keys = Object.keys(map);
    if (keys.length > AUDIO_SPEED_MAX_ENTRIES) {
      const overflow = keys.length - AUDIO_SPEED_MAX_ENTRIES;
      for (let i = 0; i < overflow; i += 1) {
        delete map[keys[i]];
      }
    }

    window.localStorage.setItem(AUDIO_SPEED_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // Ignore storage quota/private-mode errors
  }

  return clamped;
}
