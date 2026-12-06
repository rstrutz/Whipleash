import type { CanonicalPitch, ChordItem, ChordSection } from '../db/schema';

export type ChordNotation = 'intl' | 'euro';

export interface ParsedChord {
  root: CanonicalPitch;
  suffix: string;
  bass?: CanonicalPitch;
}

export const SHARP_CHROMATIC_SCALE: readonly CanonicalPitch[] = [
  'C',
  'C#',
  'D',
  'D#',
  'E',
  'F',
  'F#',
  'G',
  'G#',
  'A',
  'A#',
  'B',
] as const;

export const FLAT_CHROMATIC_SCALE: readonly CanonicalPitch[] = [
  'C',
  'Db',
  'D',
  'Eb',
  'E',
  'F',
  'Gb',
  'G',
  'Ab',
  'A',
  'Bb',
  'B',
] as const;

/**
 * Default practical 2x6 chromatic root pad ordering (sharp/flat idiomatic defaults).
 */
export const DEFAULT_PAD_ROOTS: readonly CanonicalPitch[] = [
  'C',
  'C#',
  'D',
  'Eb',
  'E',
  'F',
  'F#',
  'G',
  'Ab',
  'A',
  'Bb',
  'B',
] as const;

export const SHARP_PAD_ROOTS: readonly CanonicalPitch[] = SHARP_CHROMATIC_SCALE;
export const FLAT_PAD_ROOTS: readonly CanonicalPitch[] = FLAT_CHROMATIC_SCALE;

export const CHORD_SUFFIX_PRESETS: ReadonlyArray<{ suffix: string; label: string }> = [
  { suffix: '', label: 'maj' },
  { suffix: 'm', label: 'm' },
  { suffix: '7', label: '7' },
  { suffix: 'maj7', label: 'maj7' },
  { suffix: 'm7', label: 'm7' },
  { suffix: 'sus2', label: 'sus2' },
  { suffix: 'sus4', label: 'sus4' },
  { suffix: 'add9', label: 'add9' },
  { suffix: '5', label: '5' },
  { suffix: 'dim', label: 'dim' },
  { suffix: 'dim7', label: 'dim7' },
  { suffix: 'aug', label: 'aug' },
  { suffix: '6', label: '6' },
  { suffix: 'm6', label: 'm6' },
  { suffix: '9', label: '9' },
  { suffix: 'm9', label: 'm9' },
  { suffix: 'maj9', label: 'maj9' },
  { suffix: '7sus4', label: '7sus4' },
  { suffix: 'm7b5', label: 'm7b5' },
  { suffix: '11', label: '11' },
  { suffix: '13', label: '13' },
] as const;

const PITCH_TO_SEMITONE: Record<CanonicalPitch, number> = {
  C: 0,
  'C#': 1,
  Db: 1,
  D: 2,
  'D#': 3,
  Eb: 3,
  E: 4,
  F: 5,
  'F#': 6,
  Gb: 6,
  G: 7,
  'G#': 8,
  Ab: 8,
  A: 9,
  'A#': 10,
  Bb: 10,
  B: 11,
};

const FLAT_MAJOR_KEYS = new Set<string>(['F', 'Bb', 'Eb', 'Ab', 'Db', 'Gb']);
const FLAT_MINOR_KEYS = new Set<string>(['D', 'G', 'C', 'F', 'Bb', 'Eb']);

/**
 * Valid musical chord suffix grammar (rejects ordinary English words like "Hold", "Fade", "Be").
 */
const CHORD_SUFFIX_TOKEN =
  '(?:maj(?:7|9|11|13)?|min(?:7|9|11|13)?|dim(?:7)?|aug|alt|sus[24]?|add(?:2|4|6|9|11|13)|no[35]|omit[35]|M(?:7|9|11|13)?|m(?:aj(?:7|9|11|13)?)?|o|°|ø|\\+|-|Δ|6\\/9|2|4|5|6|7|9|11|13|[#b♯♭](?:5|9|11|13)|\\((?:[#b♯♭+-]?(?:2|4|5|6|7|9|11|13)|maj7|min7|add\\d+|sus[24]?|no[35]|omit[35]|alt)(?:[,/\\s]+(?:[#b♯♭+-]?(?:2|4|5|6|7|9|11|13)|maj7|min7|add\\d+|sus[24]?|no[35]|omit[35]|alt))*\\))';

const VALID_CHORD_SUFFIX_REGEX = new RegExp(`^(?:${CHORD_SUFFIX_TOKEN})*$`);

export function normalizeSemitones(semitones: number): number {
  if (!Number.isFinite(semitones)) return 0;
  const rounded = Math.trunc(semitones);
  const mod = ((rounded % 12) + 12) % 12;
  return mod === 0 ? 0 : mod;
}

export function clampTransposeSemitones(semitones: number): number {
  if (!Number.isFinite(semitones)) return 0;
  return Math.max(-11, Math.min(11, Math.trunc(semitones)));
}

export function clampCapoFret(fret: number): number {
  if (!Number.isFinite(fret)) return 0;
  return Math.max(0, Math.min(12, Math.trunc(fret)));
}

export function pitchToSemitone(pitch: CanonicalPitch): number {
  return PITCH_TO_SEMITONE[pitch];
}

export function semitoneToPitch(semitone: number, preferFlats = false): CanonicalPitch {
  const idx = normalizeSemitones(semitone);
  return preferFlats ? FLAT_CHROMATIC_SCALE[idx] : SHARP_CHROMATIC_SCALE[idx];
}

export function isFlatPitch(pitch: CanonicalPitch): boolean {
  return pitch.endsWith('b');
}

export function isSharpPitch(pitch: CanonicalPitch): boolean {
  return pitch.endsWith('#');
}

/**
 * Determines whether flat spellings (Bb, Eb, Ab...) are musically preferable for a given key.
 */
export function shouldPreferFlatsForKey(keyStr: string | undefined): boolean | undefined {
  if (!keyStr) return undefined;
  const trimmed = keyStr.trim();
  if (!trimmed) return undefined;

  const parsed = parseKeyString(trimmed, 'intl');
  if (!parsed) return undefined;

  const isMinor = /^(?:m(?!aj)|min|-)/i.test(parsed.quality.trim());
  if (isMinor) {
    return FLAT_MINOR_KEYS.has(parsed.root);
  }
  return FLAT_MAJOR_KEYS.has(parsed.root);
}

/**
 * Converts a canonical Anglo-American pitch (`B` / `Bb`) strictly at display/export boundaries.
 */
export function formatPitchForNotation(
  pitch: CanonicalPitch,
  notation: ChordNotation,
): string {
  if (notation === 'intl') return pitch;
  if (pitch === 'B') return 'H';
  if (pitch === 'Bb') return 'B';
  return pitch;
}

/**
 * Parses a raw pitch token from user input or clipboard into canonical Anglo-American spelling.
 * - `'intl'`: `B` -> `B`, `Bb` -> `Bb` (`H` rejected to prevent English word false positives)
 * - `'euro'`: `H` -> `B`, `B` -> `Bb`, `Hb` -> `Bb`
 */
export function parsePitchFromInput(
  raw: string,
  notation: ChordNotation = 'intl',
  options?: { allowLowercase?: boolean },
): CanonicalPitch | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const allowLowercase = options?.allowLowercase ?? false;
  const letterPattern =
    notation === 'euro'
      ? allowLowercase
        ? /^([A-Ga-gHh])([#b♯♭]?)$/
        : /^([A-GH])([#b♯♭]?)$/
      : allowLowercase
        ? /^([A-Ga-g])([#b♯♭]?)$/
        : /^([A-G])([#b♯♭]?)$/;

  const match = trimmed.match(letterPattern);
  if (!match) return null;

  const letter = match[1].toUpperCase();
  const rawAcc = match[2] ?? '';
  const acc = rawAcc === '♯' ? '#' : rawAcc === '♭' ? 'b' : rawAcc;

  if (notation === 'euro') {
    if (letter === 'H') {
      if (acc === '') return 'B';
      if (acc === 'b') return 'Bb';
      if (acc === '#') return 'C';
      return null;
    }
    if (letter === 'B') {
      if (acc === '' || acc === 'b') return 'Bb';
      if (acc === '#') return 'B';
      return null;
    }
  }

  // Canonical Anglo-American mapping including standard enharmonic edge spellings
  const combined = `${letter}${acc}`;
  switch (combined) {
    case 'Cb':
      return 'B';
    case 'B#':
      return 'C';
    case 'E#':
      return 'F';
    case 'Fb':
      return 'E';
    default:
      return combined in PITCH_TO_SEMITONE ? (combined as CanonicalPitch) : null;
  }
}

/**
 * Parses a chord symbol such as `Dm7`, `F#m7b5/C#`, `Bbmaj7`, `H7` (in euro mode) into canonical form.
 */
export function parseChordSymbol(
  raw: string,
  notation: ChordNotation = 'intl',
  options?: { allowLowercaseRoot?: boolean },
): ParsedChord | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const allowLower = options?.allowLowercaseRoot ?? false;

  // Separate optional slash bass only if the suffix after the last `/` is a valid pitch token
  // (preserves `6/9` chords where `/9` is an extension, not a bass note).
  let mainPart = trimmed;
  let bass: CanonicalPitch | undefined;

  const slashIdx = trimmed.lastIndexOf('/');
  if (slashIdx > 0 && slashIdx < trimmed.length - 1) {
    const candidateBass = trimmed.slice(slashIdx + 1);
    const parsedBass = parsePitchFromInput(candidateBass, notation, {
      allowLowercase: allowLower,
    });
    if (parsedBass) {
      mainPart = trimmed.slice(0, slashIdx);
      bass = parsedBass;
    }
  }

  const rootRegex =
    notation === 'euro'
      ? allowLower
        ? /^([A-Ga-gHh])([#b♯♭]?)(.*)$/
        : /^([A-GH])([#b♯♭]?)(.*)$/
      : allowLower
        ? /^([A-Ga-g])([#b♯♭]?)(.*)$/
        : /^([A-G])([#b♯♭]?)(.*)$/;

  const match = mainPart.match(rootRegex);
  if (!match) return null;

  const root = parsePitchFromInput(`${match[1]}${match[2] ?? ''}`, notation, {
    allowLowercase: allowLower,
  });
  if (!root) return null;

  const suffix = (match[3] ?? '').replace(/♯/g, '#').replace(/♭/g, 'b');
  if (suffix.length > 0 && !VALID_CHORD_SUFFIX_REGEX.test(suffix)) {
    return null;
  }

  return bass ? { root, suffix, bass } : { root, suffix };
}

export function formatChordSymbol(
  root: CanonicalPitch,
  suffix: string,
  bass: CanonicalPitch | undefined,
  notation: ChordNotation = 'intl',
): string {
  const rootLabel = formatPitchForNotation(root, notation);
  const bassLabel = bass ? `/${formatPitchForNotation(bass, notation)}` : '';
  return `${rootLabel}${suffix}${bassLabel}`;
}

export function transposePitch(
  pitch: CanonicalPitch,
  semitones: number,
  preferFlats?: boolean,
): CanonicalPitch {
  const shift = normalizeSemitones(semitones);
  if (shift === 0) return pitch;

  const nextSemitone = (pitchToSemitone(pitch) + shift) % 12;
  const useFlats = preferFlats ?? isFlatPitch(pitch);
  return semitoneToPitch(nextSemitone, useFlats);
}

export function transposeParsedChord(
  chord: ParsedChord,
  semitones: number,
  preferFlats?: boolean,
): ParsedChord {
  const shift = normalizeSemitones(semitones);
  if (shift === 0) return chord;

  const nextRoot = transposePitch(chord.root, shift, preferFlats);
  const nextBass = chord.bass ? transposePitch(chord.bass, shift, preferFlats) : undefined;
  return nextBass
    ? { root: nextRoot, suffix: chord.suffix, bass: nextBass }
    : { root: nextRoot, suffix: chord.suffix };
}

export function transposeChordItem(
  item: ChordItem,
  semitones: number,
  preferFlats?: boolean,
): ChordItem {
  if (item.kind !== 'chord') return item;
  const shift = normalizeSemitones(semitones);
  if (shift === 0) return item;

  const nextRoot = transposePitch(item.root, shift, preferFlats);
  const nextBass = item.bass ? transposePitch(item.bass, shift, preferFlats) : undefined;
  return nextBass
    ? { ...item, root: nextRoot, bass: nextBass }
    : { kind: 'chord', id: item.id, root: nextRoot, suffix: item.suffix };
}

export function transposeChordSections(
  sections: ChordSection[],
  semitones: number,
  preferFlats?: boolean,
): ChordSection[] {
  const shift = normalizeSemitones(semitones);
  if (shift === 0) return sections;

  return sections.map((section) => ({
    ...section,
    items: section.items.map((item) => transposeChordItem(item, shift, preferFlats)),
  }));
}

export interface ParsedKey {
  root: CanonicalPitch;
  quality: string;
}

export function parseKeyString(
  raw: string,
  notation: ChordNotation = 'intl',
): ParsedKey | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const regex =
    notation === 'euro'
      ? /^([A-Ga-gHh])([#b♯♭]?)(.*)$/
      : /^([A-Ga-g])([#b♯♭]?)(.*)$/;
  const match = trimmed.match(regex);
  if (!match) return null;

  const quality = match[3] ?? '';
  // Guard against arbitrary words like "Drop D" or "Standard"
  if (
    quality.length > 0 &&
    !/^(?:m|min|minor|maj|major|dim|aug|dorian|mixolydian|lydian|phrygian|locrian|aeolian|ionian|-|\s+(?:minor|major|min|maj|dorian|mixolydian|lydian|phrygian|locrian|aeolian|ionian))$/i.test(
      quality,
    )
  ) {
    return null;
  }

  const root = parsePitchFromInput(`${match[1]}${match[2] ?? ''}`, notation, {
    allowLowercase: true,
  });
  if (!root) return null;

  return { root, quality };
}

export function normalizeKeyToCanonical(
  raw: string | undefined,
  notation: ChordNotation,
): string | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  const parsed = parseKeyString(trimmed, notation);
  if (!parsed) return trimmed;
  return `${parsed.root}${parsed.quality}`;
}

export function transposeKeyString(
  keyStr: string | undefined,
  semitones: number,
  preferFlats?: boolean,
): string | undefined {
  if (!keyStr) return undefined;
  const trimmed = keyStr.trim();
  if (!trimmed) return undefined;
  const shift = normalizeSemitones(semitones);
  if (shift === 0) return trimmed;

  const parsed = parseKeyString(trimmed, 'intl');
  if (!parsed) return trimmed;

  const isMinor = /^(?:m(?!aj)|min|-)/i.test(parsed.quality.trim());
  const nextSemitone = (pitchToSemitone(parsed.root) + shift) % 12;
  // Choose idiomatic key signature spelling (e.g., Dm + 1 -> Ebm vs D#m, C + 5 -> F, A + 1 -> Bb)
  const sharpCandidate = SHARP_CHROMATIC_SCALE[nextSemitone];
  const flatCandidate = FLAT_CHROMATIC_SCALE[nextSemitone];

  let nextRoot: CanonicalPitch;
  if (preferFlats !== undefined) {
    nextRoot = preferFlats ? flatCandidate : sharpCandidate;
  } else if (sharpCandidate === flatCandidate) {
    nextRoot = sharpCandidate;
  } else if (isMinor) {
    nextRoot = FLAT_MINOR_KEYS.has(flatCandidate) ? flatCandidate : sharpCandidate;
  } else {
    nextRoot = FLAT_MAJOR_KEYS.has(flatCandidate) ? flatCandidate : sharpCandidate;
  }

  return `${nextRoot}${parsed.quality}`;
}

export function formatKeyForDisplay(
  keyStr: string | undefined,
  semitones: number,
  notation: ChordNotation,
  preferFlats?: boolean,
): string | undefined {
  if (!keyStr) return undefined;
  const shifted = transposeKeyString(keyStr, semitones, preferFlats);
  if (!shifted) return undefined;
  const parsed = parseKeyString(shifted, 'intl');
  if (!parsed) return shifted;
  return `${formatPitchForNotation(parsed.root, notation)}${parsed.quality}`;
}
