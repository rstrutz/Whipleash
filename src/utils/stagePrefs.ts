export const STAGE_PEDAL_MODE_KEY = 'whipleash:stagePedalMode';

export type StagePedalMode = 'scroll' | 'song';

export function readStagePedalMode(): StagePedalMode {
  if (typeof window === 'undefined') return 'scroll';
  try {
    const raw = window.localStorage.getItem(STAGE_PEDAL_MODE_KEY);
    return raw === 'song' ? 'song' : 'scroll';
  } catch {
    return 'scroll';
  }
}

export function writeStagePedalMode(mode: StagePedalMode): StagePedalMode {
  const normalized: StagePedalMode = mode === 'song' ? 'song' : 'scroll';
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(STAGE_PEDAL_MODE_KEY, normalized);
    } catch {
      // Ignore restricted storage environments
    }
  }
  return normalized;
}
