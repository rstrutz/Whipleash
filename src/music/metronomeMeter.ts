export type MetronomeSubdivision = 1 | 2 | 3;

export type BeatAccentTier = 'strong' | 'secondary' | 'normal' | 'sub';

export const MIN_METRONOME_BPM = 30;
export const MAX_METRONOME_BPM = 300;
export const DEFAULT_METRONOME_BPM = 120;

export const TIME_SIGNATURE_PRESETS = [
  '4/4',
  '3/4',
  '6/8',
  '2/4',
  '5/4',
  '7/8',
  '12/8',
] as const;

const VALID_DENOMINATORS = new Set([1, 2, 4, 8, 16]);
const MIN_NUMERATOR = 1;
const MAX_NUMERATOR = 32;

export interface ParsedTimeSignature {
  numerator: number;
  denominator: number;
  label: string;
  isCompound: boolean;
  /** Zero-based beat indices that receive compound secondary accents (e.g. [3] for 6/8, [3, 6, 9] for 12/8). */
  secondaryBeats: readonly number[];
}

export const DEFAULT_TIME_SIGNATURE: ParsedTimeSignature = {
  numerator: 4,
  denominator: 4,
  label: '4/4',
  isCompound: false,
  secondaryBeats: [],
};

/**
 * Clamps a numeric BPM into the frozen V2 integer range (30–300).
 */
export function clampBpm(bpm: number, fallback = DEFAULT_METRONOME_BPM): number {
  if (!Number.isFinite(bpm)) return fallback;
  const rounded = Math.round(bpm);
  return Math.min(MAX_METRONOME_BPM, Math.max(MIN_METRONOME_BPM, rounded));
}

/**
 * Defensive time-signature parser supporting standard meters (`4/4`, `3/4`, `2/4`, `5/4`, `7/8`),
 * compound meters (`6/8`, `9/8`, `12/8`), and shorthand (`C`, `C|`, `cut`).
 * Falls back cleanly to `4/4` on missing or malformed values without throwing.
 */
export function parseTimeSignature(raw?: string | null): ParsedTimeSignature {
  if (typeof raw !== 'string') return DEFAULT_TIME_SIGNATURE;
  const trimmed = raw.trim();
  if (!trimmed) return DEFAULT_TIME_SIGNATURE;

  const lowered = trimmed.toLowerCase();
  if (lowered === 'c' || lowered === 'common') {
    return DEFAULT_TIME_SIGNATURE;
  }
  if (lowered === 'c|' || lowered === 'cut' || lowered === 'cut time') {
    return {
      numerator: 2,
      denominator: 2,
      label: '2/2',
      isCompound: false,
      secondaryBeats: [],
    };
  }

  const match = /^(\d{1,2})\s*\/\s*(\d{1,2})$/.exec(trimmed);
  if (!match) return DEFAULT_TIME_SIGNATURE;

  const numerator = Number.parseInt(match[1], 10);
  const denominator = Number.parseInt(match[2], 10);

  if (
    !Number.isInteger(numerator) ||
    numerator < MIN_NUMERATOR ||
    numerator > MAX_NUMERATOR ||
    !VALID_DENOMINATORS.has(denominator)
  ) {
    return DEFAULT_TIME_SIGNATURE;
  }

  const isCompound =
    (denominator === 8 || denominator === 16) &&
    numerator >= 6 &&
    numerator % 3 === 0;

  const secondaryBeats: number[] = [];
  if (isCompound) {
    for (let beatIdx = 3; beatIdx < numerator; beatIdx += 3) {
      secondaryBeats.push(beatIdx);
    }
  }

  return {
    numerator,
    denominator,
    label: `${numerator}/${denominator}`,
    isCompound,
    secondaryBeats,
  };
}

export function normalizeSubdivision(raw: unknown): MetronomeSubdivision {
  if (raw === 2 || raw === 3) return raw;
  return 1;
}

/**
 * Returns the 3-tier meter accent (or `'sub'` for off-beat subdivisions) for any step index.
 * - Off-beat subdivisions (`stepIndex % subdivision !== 0`) -> `'sub'`
 * - When `accentDownbeat === false`, all main beats drop to a flat uniform `'normal'` pulse
 * - When `accentDownbeat === true`:
 *   - Beat 1 (`beatIndex === 0`) -> `'strong'`
 *   - Compound secondary beats (e.g. 6/8 beat 4, 9/8 beats 4 & 7, 12/8 beats 4, 7 & 10) -> `'secondary'`
 *   - All other main beats -> `'normal'`
 */
export function getStepAccentTier(
  meter: ParsedTimeSignature,
  stepIndex: number,
  subdivision: MetronomeSubdivision,
  accentDownbeat: boolean,
): BeatAccentTier {
  const sub = normalizeSubdivision(subdivision);
  const totalSteps = Math.max(1, meter.numerator * sub);
  const normalized = ((Math.trunc(stepIndex) % totalSteps) + totalSteps) % totalSteps;

  if (normalized % sub !== 0) {
    return 'sub';
  }

  if (!accentDownbeat) {
    return 'normal';
  }

  const beatIndex = Math.floor(normalized / sub);
  if (beatIndex === 0) {
    return 'strong';
  }
  if (meter.secondaryBeats.includes(beatIndex)) {
    return 'secondary';
  }
  return 'normal';
}

/**
 * Computes step duration in seconds using per-written-beat pulse (`60 / bpm`) divided by subdivision.
 */
export function getStepDurationSeconds(
  bpm: number,
  subdivision: MetronomeSubdivision = 1,
): number {
  const clamped = clampBpm(bpm);
  const sub = normalizeSubdivision(subdivision);
  return 60 / clamped / sub;
}

/**
 * Generates the complete bar accent pattern for unit verification and diagnostics.
 */
export function buildBarAccentPattern(
  timeSignature: string | undefined,
  subdivision: MetronomeSubdivision = 1,
  accentDownbeat = true,
): BeatAccentTier[] {
  const meter = parseTimeSignature(timeSignature);
  const sub = normalizeSubdivision(subdivision);
  const totalSteps = meter.numerator * sub;
  const pattern: BeatAccentTier[] = [];
  for (let i = 0; i < totalSteps; i += 1) {
    pattern.push(getStepAccentTier(meter, i, sub, accentDownbeat));
  }
  return pattern;
}
