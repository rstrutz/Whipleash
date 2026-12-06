import type { CanonicalPitch } from '../db/schema';
import {
  formatPitchForNotation,
  isFlatPitch,
  parsePitchFromInput,
  pitchToSemitone,
  semitoneToPitch,
  type ChordNotation,
} from './pitch';

export interface ParsedStartingNote {
  pitch: CanonicalPitch;
  octave?: number;
  suffix: string;
}

/**
 * Parses pitch-prefixed startingNote strings like:
 * - "F#4 (vocal)" -> { pitch: 'F#', octave: 4, suffix: ' (vocal)' }
 * - "Bb3" -> { pitch: 'Bb', octave: 3, suffix: '' }
 * - "D3 (low drop D)" -> { pitch: 'D', octave: 3, suffix: ' (low drop D)' }
 * - "C# (harmonica)" -> { pitch: 'C#', octave: undefined, suffix: ' (harmonica)' }
 *
 * Returns null for non-pitch strings like "Humming drone", "Begin on drums", or "Acapella".
 */
export function parseStartingNote(
  raw: string,
  notation: ChordNotation = 'intl',
): ParsedStartingNote | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const prefixRegex =
    notation === 'euro'
      ? /^([A-GH])([#b♯♭]?)(-?\d+)?(?=$|[\s(\-–—,:;])/
      : /^([A-G])([#b♯♭]?)(-?\d+)?(?=$|[\s(\-–—,:;])/;

  const match = trimmed.match(prefixRegex);
  if (!match) return null;

  const pitch = parsePitchFromInput(`${match[1]}${match[2] ?? ''}`, notation);
  if (!pitch) return null;

  let octave: number | undefined;
  if (match[3] !== undefined && match[3].length > 0) {
    const parsedOctave = Number(match[3]);
    if (Number.isInteger(parsedOctave) && parsedOctave >= -1 && parsedOctave <= 9) {
      octave = parsedOctave;
    } else {
      return null;
    }
  }

  const suffix = trimmed.slice(match[0].length);
  return { pitch, octave, suffix };
}

/**
 * Transposes a pitch-prefixed startingNote in canonical Anglo-American spelling,
 * wrapping MIDI octave boundaries cleanly (`B4 + 1 -> C5`, `C4 - 1 -> B3`).
 * Non-pitch notes pass through unchanged.
 */
export function transposeStartingNote(
  raw: string | undefined,
  semitones: number,
  preferFlats?: boolean,
): string | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;

  const shift = Number.isFinite(semitones) ? Math.trunc(semitones) : 0;
  if (shift === 0) return trimmed;

  const parsed = parseStartingNote(trimmed, 'intl');
  if (!parsed) return trimmed;

  const useFlats = preferFlats ?? isFlatPitch(parsed.pitch);
  const baseSemitone = pitchToSemitone(parsed.pitch);

  if (parsed.octave !== undefined) {
    const totalSemitones = parsed.octave * 12 + baseSemitone + shift;
    const nextOctave = Math.floor(totalSemitones / 12);
    const nextPitchClass = ((totalSemitones % 12) + 12) % 12;
    const nextPitch = semitoneToPitch(nextPitchClass, useFlats);
    return `${nextPitch}${nextOctave}${parsed.suffix}`;
  }

  const nextPitchClass = ((baseSemitone + shift) % 12 + 12) % 12;
  const nextPitch = semitoneToPitch(nextPitchClass, useFlats);
  return `${nextPitch}${parsed.suffix}`;
}

/**
 * Normalizes a user-typed startingNote into canonical Anglo-American pitch spelling (`B`/`Bb`)
 * so European `H4 (vocal)` persists canonically as `B4 (vocal)` and `B3 (vocal)` as `Bb3 (vocal)`.
 */
export function normalizeStartingNoteToCanonical(
  raw: string | undefined,
  notation: ChordNotation,
): string | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  if (notation === 'intl') return trimmed;

  const parsed = parseStartingNote(trimmed, 'euro');
  if (!parsed) return trimmed;

  const oct = parsed.octave !== undefined ? String(parsed.octave) : '';
  return `${parsed.pitch}${oct}${parsed.suffix}`;
}

/**
 * Formats a canonical startingNote for display or export with active transpose and notation.
 */
export function formatStartingNoteForDisplay(
  raw: string | undefined,
  semitones: number,
  notation: ChordNotation,
  preferFlats?: boolean,
): string | undefined {
  if (!raw) return undefined;
  const shifted = transposeStartingNote(raw, semitones, preferFlats);
  if (!shifted) return undefined;

  const parsed = parseStartingNote(shifted, 'intl');
  if (!parsed) return shifted;

  const pitchLabel = formatPitchForNotation(parsed.pitch, notation);
  const oct = parsed.octave !== undefined ? String(parsed.octave) : '';
  return `${pitchLabel}${oct}${parsed.suffix}`;
}
