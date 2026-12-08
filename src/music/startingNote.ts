import type { CanonicalPitch } from '../db/schema';
import {
  formatChordSymbol,
  formatPitchForNotation,
  isFlatPitch,
  parseChordSymbol,
  parsePitchFromInput,
  pitchToSemitone,
  semitoneToPitch,
  transposePitch,
  type ChordNotation,
} from './pitch';

export interface ParsedStartingNote {
  pitch: CanonicalPitch;
  octave?: number;
  suffix: string;
  chordSuffix?: string;
  bass?: CanonicalPitch;
}

/**
 * Parses pitch- or chord-prefixed note cues (used by both `startingNote` and `endingNote`) like:
 * - "F#4 (vocal)" -> { pitch: 'F#', octave: 4, suffix: ' (vocal)' }
 * - "Bb3" -> { pitch: 'Bb', octave: 3, suffix: '' }
 * - "D3 (low drop D)" -> { pitch: 'D', octave: 3, suffix: ' (low drop D)' }
 * - "C# (harmonica)" -> { pitch: 'C#', octave: undefined, suffix: ' (harmonica)' }
 * - "Em (hold)" -> { pitch: 'E', octave: undefined, chordSuffix: 'm', suffix: ' (hold)' }
 * - "D/F# (ring out)" -> { pitch: 'D', octave: undefined, chordSuffix: '', bass: 'F#', suffix: ' (ring out)' }
 *
 * Returns null for non-pitch strings like "Humming drone", "Begin on drums", "Fade out", or "Acapella".
 */
export function parseStartingNote(
  raw: string,
  notation: ChordNotation = 'intl',
): ParsedStartingNote | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const prefixRegex =
    notation === 'euro'
      ? /^([A-GH])([#b♯♭]?)(-?\d+)?(?=$|[\s(\-\u2013\u2014,:;])/
      : /^([A-G])([#b♯♭]?)(-?\d+)?(?=$|[\s(\-\u2013\u2014,:;])/;

  const match = trimmed.match(prefixRegex);
  if (match) {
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

  // Secondary match: leading chord symbol (e.g. "Em (hold)", "Bm7", "D/F# (ring out)")
  const tokenMatch = trimmed.match(/^([^\s(\-\u2013\u2014,:;]+)(.*)$/);
  if (!tokenMatch) return null;

  const parsedChord = parseChordSymbol(tokenMatch[1], notation);
  if (!parsedChord) return null;

  const result: ParsedStartingNote = {
    pitch: parsedChord.root,
    octave: undefined,
    chordSuffix: parsedChord.suffix,
    suffix: tokenMatch[2],
  };
  if (parsedChord.bass) {
    result.bass = parsedChord.bass;
  }
  return result;
}

function formatParsedNote(parsed: ParsedStartingNote, notation: ChordNotation): string {
  if (parsed.chordSuffix !== undefined || parsed.bass !== undefined) {
    return `${formatChordSymbol(parsed.pitch, parsed.chordSuffix ?? '', parsed.bass, notation)}${parsed.suffix}`;
  }
  const pitchLabel = formatPitchForNotation(parsed.pitch, notation);
  const oct = parsed.octave !== undefined ? String(parsed.octave) : '';
  return `${pitchLabel}${oct}${parsed.suffix}`;
}

/**
 * Transposes a pitch- or chord-prefixed note cue in canonical Anglo-American spelling,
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

  if (parsed.chordSuffix !== undefined || parsed.bass !== undefined) {
    const nextPitch = transposePitch(parsed.pitch, shift, useFlats);
    const nextBass = parsed.bass ? transposePitch(parsed.bass, shift, useFlats) : undefined;
    return `${formatChordSymbol(nextPitch, parsed.chordSuffix ?? '', nextBass, 'intl')}${parsed.suffix}`;
  }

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
 * Normalizes a user-typed note cue into canonical Anglo-American pitch spelling (`B`/`Bb`)
 * so European `H4 (vocal)` persists as `B4 (vocal)`, `B3 (vocal)` as `Bb3 (vocal)`,
 * and `Hm (hold)` as `Bm (hold)`.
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

  return formatParsedNote(parsed, 'intl');
}

/**
 * Formats a canonical note cue for display or export with active transpose and notation.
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

  return formatParsedNote(parsed, notation);
}
