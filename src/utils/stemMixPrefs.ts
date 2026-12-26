export const STEM_MIX_PREFS_STORAGE_KEY = 'whipleash:stemMixPrefs';
export const STEM_MIX_PREFS_MAX_ENTRIES = 50;

export const PRACTICE_STEM_IDS = [
  'vocals',
  'guitar',
  'bass',
  'piano',
  'drums',
  'other',
] as const;

export type PracticeStemId = (typeof PRACTICE_STEM_IDS)[number];

export const PRACTICE_STEM_LABELS: Readonly<Record<PracticeStemId, string>> = Object.freeze({
  vocals: 'Vocals',
  guitar: 'Guitar',
  bass: 'Bass',
  piano: 'Piano',
  drums: 'Drums',
  other: 'Other',
});

export const MIN_STEM_LEVEL = 0;
export const DEFAULT_STEM_LEVEL = 1.0;
export const MAX_STEM_LEVEL = 1.5;
export const STEM_UNITY_SNAP_MIN_PERCENT = 97;
export const STEM_UNITY_SNAP_MAX_PERCENT = 103;

export interface StemChannelSetting {
  /** Linear gain multiplier in `[0, 1.5]` (`0%`–`150%`, default `1.0`). */
  level: number;
  muted: boolean;
  solo: boolean;
}

export interface StemMixState {
  stems: Record<PracticeStemId, StemChannelSetting>;
}

function roundTwoDecimals(value: number): number {
  const rounded = Math.round(value * 100) / 100;
  return Object.is(rounded, -0) ? 0 : rounded;
}

export function clampStemLevel(value: number, fallback = DEFAULT_STEM_LEVEL): number {
  if (!Number.isFinite(value)) return fallback;
  const clamped = Math.min(MAX_STEM_LEVEL, Math.max(MIN_STEM_LEVEL, value));
  return roundTwoDecimals(clamped);
}

/**
 * Snaps pointer-dragged percentage values in `[97, 103]` cleanly to `100%` unity while
 * still permitting exact 1% step adjustments away from `100%` (e.g. keyboard arrows).
 */
export function snapStemLevelPercent(rawPercent: number, prevPercent?: number): number {
  const clamped = Math.min(150, Math.max(0, Math.round(rawPercent)));
  if (
    clamped >= STEM_UNITY_SNAP_MIN_PERCENT &&
    clamped <= STEM_UNITY_SNAP_MAX_PERCENT &&
    clamped !== 100
  ) {
    // Allow stepping off 100% by 1–2% via keyboard arrow keys without getting trapped
    if (prevPercent === 100 && Math.abs(clamped - prevPercent) <= 2) {
      return clamped;
    }
    return 100;
  }
  return clamped;
}

export function formatStemLevelPercent(level: number): string {
  if (!Number.isFinite(level)) return '100%';
  return `${Math.round(clampStemLevel(level) * 100)}%`;
}

export function createDefaultStemMix(): StemMixState {
  return {
    stems: {
      vocals: { level: DEFAULT_STEM_LEVEL, muted: false, solo: false },
      guitar: { level: DEFAULT_STEM_LEVEL, muted: false, solo: false },
      bass: { level: DEFAULT_STEM_LEVEL, muted: false, solo: false },
      piano: { level: DEFAULT_STEM_LEVEL, muted: false, solo: false },
      drums: { level: DEFAULT_STEM_LEVEL, muted: false, solo: false },
      other: { level: DEFAULT_STEM_LEVEL, muted: false, solo: false },
    },
  };
}

export function sanitizeStemMixState(raw: unknown): StemMixState {
  const base = createDefaultStemMix();
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return base;

  const rawStems = (raw as { stems?: unknown }).stems;
  if (!rawStems || typeof rawStems !== 'object' || Array.isArray(rawStems)) return base;

  const record = rawStems as Record<string, unknown>;
  for (const id of PRACTICE_STEM_IDS) {
    const entry = record[id];
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const e = entry as Record<string, unknown>;
    base.stems[id] = {
      level:
        typeof e.level === 'number' && Number.isFinite(e.level)
          ? clampStemLevel(e.level)
          : DEFAULT_STEM_LEVEL,
      muted: e.muted === true,
      solo: e.solo === true,
    };
  }
  return base;
}

export function setStemMixLevel(
  mix: StemMixState,
  stemId: PracticeStemId,
  level: number,
): StemMixState {
  const nextLevel = clampStemLevel(level);
  const current = mix.stems[stemId];
  if (Math.abs(current.level - nextLevel) <= 1e-6) return mix;
  return {
    stems: {
      ...mix.stems,
      [stemId]: {
        ...current,
        level: nextLevel,
      },
    },
  };
}

export function toggleStemMixMute(mix: StemMixState, stemId: PracticeStemId): StemMixState {
  const current = mix.stems[stemId];
  return {
    stems: {
      ...mix.stems,
      [stemId]: {
        ...current,
        muted: !current.muted,
      },
    },
  };
}

export function toggleStemMixSolo(mix: StemMixState, stemId: PracticeStemId): StemMixState {
  const current = mix.stems[stemId];
  return {
    stems: {
      ...mix.stems,
      [stemId]: {
        ...current,
        solo: !current.solo,
      },
    },
  };
}

export function hasAnyStemSolo(mix: StemMixState): boolean {
  for (const id of PRACTICE_STEM_IDS) {
    if (mix.stems[id].solo) return true;
  }
  return false;
}

/**
 * Matches Score Mix Mute/Solo semantics:
 * - Multi-solo is supported: when one or more stems are soloed, only soloed stems play.
 * - Mute always silences a stem, even when soloed.
 */
export function isStemAudible(mix: StemMixState, stemId: PracticeStemId): boolean {
  const ch = mix.stems[stemId];
  if (ch.muted) return false;
  if (hasAnyStemSolo(mix)) {
    return ch.solo;
  }
  return true;
}

export function hasCustomStemMix(mix: StemMixState): boolean {
  for (const id of PRACTICE_STEM_IDS) {
    const ch = mix.stems[id];
    if (ch.muted || ch.solo) return true;
    if (Math.abs(clampStemLevel(ch.level) - DEFAULT_STEM_LEVEL) > 1e-6) return true;
  }
  return false;
}

/**
 * Soft master headroom trim so boosting multiple stems above `100%` never causes
 * harsh digital clipping while keeping untouched `<= 100%` mixes at exact `1.0` unity.
 */
export function computeMixHeadroomGain(rawGains: Record<PracticeStemId, number>): number {
  let excessAboveUnity = 0;
  let activeCount = 0;
  let maxGain = 0;

  for (const id of PRACTICE_STEM_IDS) {
    const g = Math.max(0, rawGains[id] ?? 0);
    if (g > 1e-6) {
      activeCount += 1;
      if (g > maxGain) maxGain = g;
      if (g > 1.0) {
        excessAboveUnity += g - 1.0;
      }
    }
  }

  if (excessAboveUnity <= 1e-6 || activeCount <= 1) {
    // Untouched mix or single soloed stem keeps exact unity headroom (safety compressor guards peaks)
    return 1.0;
  }

  // Smooth soft-knee headroom compensation when multiple stems are boosted above 100%
  // e.g. 2 stems at 150% -> excess 1.0 -> ~0.82; all 6 at 150% -> excess 3.0 -> ~0.68
  const scaled = 1 / (1 + 0.22 * excessAboveUnity);
  return Math.max(0.55, Math.min(1.0, Math.round(scaled * 1000) / 1000));
}

export interface EffectiveStemGains {
  perStem: Record<PracticeStemId, number>;
  headroomGain: number;
}

export function computeStemEffectiveGains(mix: StemMixState): EffectiveStemGains {
  const rawGains: Record<PracticeStemId, number> = {
    vocals: 0,
    guitar: 0,
    bass: 0,
    piano: 0,
    drums: 0,
    other: 0,
  };

  for (const id of PRACTICE_STEM_IDS) {
    rawGains[id] = isStemAudible(mix, id) ? clampStemLevel(mix.stems[id].level) : 0;
  }

  const headroomGain = computeMixHeadroomGain(rawGains);
  return {
    perStem: rawGains,
    headroomGain,
  };
}

// ---------------------------------------------------------------------------
// Bounded Device-Local LRU-50 Mix Recall (`whipleash:stemMixPrefs`)
// ---------------------------------------------------------------------------

function resolveStorage(storage?: Storage | null): Storage | null {
  if (storage !== undefined) return storage;
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function readPrefsMap(storage?: Storage | null): Record<string, StemMixState> {
  const target = resolveStorage(storage);
  if (!target) return {};
  try {
    const raw = target.getItem(STEM_MIX_PREFS_STORAGE_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};

    const clean: Record<string, StemMixState> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof k === 'string' && k.length > 0) {
        clean[k] = sanitizeStemMixState(v);
      }
    }
    return clean;
  } catch {
    return {};
  }
}

function writePrefsMap(map: Record<string, StemMixState>, storage?: Storage | null): void {
  const target = resolveStorage(storage);
  if (!target) return;
  try {
    if (Object.keys(map).length === 0) {
      target.removeItem(STEM_MIX_PREFS_STORAGE_KEY);
    } else {
      target.setItem(STEM_MIX_PREFS_STORAGE_KEY, JSON.stringify(map));
    }
  } catch {
    // Ignore quota or private-mode errors
  }
}

export function readStemMixPrefs(
  mediaId: string,
  storage?: Storage | null,
): StemMixState | null {
  if (!mediaId) return null;
  const map = readPrefsMap(storage);
  const existing = map[mediaId];
  if (!existing) return null;

  // Refresh LRU recency when entry is not already at the tail
  const keys = Object.keys(map);
  if (keys.length > 1 && keys[keys.length - 1] !== mediaId) {
    delete map[mediaId];
    map[mediaId] = existing;
    writePrefsMap(map, storage);
  }
  return existing;
}

export function writeStemMixPrefs(
  mediaId: string,
  mix: StemMixState,
  storage?: Storage | null,
): StemMixState {
  const clean = sanitizeStemMixState(mix);
  if (!mediaId) return clean;

  const map = readPrefsMap(storage);
  if (Object.prototype.hasOwnProperty.call(map, mediaId)) {
    delete map[mediaId];
  }

  // If mix is back to pure default, drop entry instead of bloating storage
  if (hasCustomStemMix(clean)) {
    map[mediaId] = clean;
    const keys = Object.keys(map);
    if (keys.length > STEM_MIX_PREFS_MAX_ENTRIES) {
      const overflow = keys.length - STEM_MIX_PREFS_MAX_ENTRIES;
      for (let i = 0; i < overflow; i += 1) {
        delete map[keys[i]];
      }
    }
  }

  writePrefsMap(map, storage);
  return clean;
}

export function pruneStemMixPrefs(
  mediaIds: Iterable<string>,
  storage?: Storage | null,
): number {
  const toRemove = new Set(mediaIds);
  if (toRemove.size === 0) return 0;

  const map = readPrefsMap(storage);
  let removed = 0;
  for (const id of toRemove) {
    if (Object.prototype.hasOwnProperty.call(map, id)) {
      delete map[id];
      removed += 1;
    }
  }
  if (removed > 0) {
    writePrefsMap(map, storage);
  }
  return removed;
}

export function clearStemMixPrefs(storage?: Storage | null): void {
  const target = resolveStorage(storage);
  if (!target) return;
  try {
    target.removeItem(STEM_MIX_PREFS_STORAGE_KEY);
  } catch {
    // Ignore storage errors
  }
}
