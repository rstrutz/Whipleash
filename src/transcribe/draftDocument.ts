import type { DrumDynamics, DrumPieceId } from './engine/types';
import type { TimingGrid, VocalClef } from './prefs';
import type { TranscribeInstrument, TuningSelectionId } from './tunings';

export type MeterId = '3/4' | '4/4' | '5/4' | '6/8' | '7/8' | '12/8';
export type TempoMultiplier = 0.5 | 1 | 2;
export type HandPosition = 'open' | 'low' | 'mid' | 'high';

export interface NoteArticulation {
  /** Detected string bend interval in semitones (`1` = half-step, `2` = whole-step). */
  bendSemitones?: 1 | 2;
  /** True when pitch bends up and cleanly releases back to the starting pitch within the note. */
  bendRelease?: boolean;
  /** Legato slide into the immediately following note on the same string. */
  slideOut?: 'up' | 'down';
}

export interface MusicalTranscribeSettings {
  /** Confidence threshold (`0.15..0.85`, default `0.50`). Lower admits more/softer notes. */
  sensitivity: number;
  timingGrid: TimingGrid;
  /** Steady/base BPM (`30..300`). When omitted, uses detected BPM (or `120` fallback). */
  bpm?: number;
  tempoMultiplier: TempoMultiplier;
  meter: MeterId;
  /** Default `false` = steady BPM; `true` = beat-warped when beat confidence is sufficient. */
  followTempoDrift: boolean;
  /** Default `false` = Clean Legato overlap trimming; `true` = preserve overlapping sustain ties. */
  letNotesRing?: boolean;
  /** Integer grid-step shift for Bar 1 alignment (default `0`). */
  bar1OffsetSteps: number;
  /** Optional per-bar (0-based) timing grid override. */
  perBarGridOverrides?: Record<number, TimingGrid>;
  instrument: TranscribeInstrument;
  tuningId: TuningSelectionId;
  customTuning?: string[];
  capo: number;
  handPosition: HandPosition;
  /** Default `true`: show detected chord names above bars in Tab and Text views. */
  showChords?: boolean;
  /** Default `true` on Guitar: emit separate treble (\voice 1) & sustained bass (\voice 2) when overlapping. */
  twoVoiceGuitar?: boolean;
  /** When `true` on Standard 6-string guitar (capo 0), prefer audio-matched `(string, fret)` fingerings. */
  useDetectedFingerings?: boolean;
  /** Vocal staff clef preference (`'treble' | 'treble-8vb'`, default `'treble'`). */
  vocalClef?: VocalClef;
  title?: string;
}

export interface DraftTabNote {
  /** Stable deterministic note ID for note cleanup actions. */
  id: string;
  midiPitch: number;
  /** 1-based string number (`1` = highest-pitched string / top drum lane, `N` = lowest). */
  string: number;
  /** Playable fret number relative to capo (`0..(24 - capo)`), `0` for non-fretted tracks. */
  fret: number;
  confidence: number;
  tieFromPrev?: boolean;
  tieToNext?: boolean;
  /** Optional true acoustic sustain end step inside this bar (for emit-time 2-voice bass sustain). */
  ringEndStep?: number;
  /** Optional detected expressive articulation (guitar bend or legato slide). */
  articulation?: NoteArticulation;
  /** Optional canonical drum kit piece for Drums tracks (closed/open hi-hat, 3 toms, ride/crash). */
  drumPiece?: DrumPieceId;
  /** Optional relative MIDI velocity (`1..127`) for drums & piano. */
  velocity?: number;
  /** Optional expressive drum hit dynamics (`'ghost'` vs `'accent'`). */
  drumDynamics?: DrumDynamics;
}

export interface DraftTabEvent {
  id: string;
  /** 0-based grid step offset inside this bar (`0 <= step < stepsPerBar`). */
  step: number;
  /** Duration in grid steps (`>= 1`, `step + durationSteps <= stepsPerBar`). */
  durationSteps: number;
  /** Simultaneous non-colliding notes (strictly unique `string` values). */
  notes: DraftTabNote[];
}

export interface DraftTabChordMark {
  /** 0-based grid step offset inside this bar (`0 <= step < stepsPerBar`). */
  step: number;
  /** Plain musician chord symbol (e.g. `Em`, `G`, `Am7`, `F#m7b5`). */
  label: string;
}

export interface DraftTabBar {
  barIndex: number;
  grid: TimingGrid;
  stepsPerBar: number;
  /** Strictly sorted, non-overlapping events within `[0, stepsPerBar)`. */
  events: DraftTabEvent[];
  /** Optional sorted chord labels anchored to grid steps inside this bar. */
  chords?: DraftTabChordMark[];
  /** Optional smoothed bar-level tempo change (BPM) emitted when a real dynamic tempo shift occurs. */
  tempoBpm?: number;
}

export interface DraftTabDocument {
  version: 1;
  title: string;
  instrument: TranscribeInstrument;
  tuningId: TuningSelectionId;
  tuningLabel: string;
  shortTuningLowToHigh: string;
  stringCount: 0 | 4 | 5 | 6 | 7;
  /** Open-string alphaTex pitch tokens, string 1 (highest) to string N (lowest). */
  stringNotesHighToLow: readonly string[];
  /** Open-string MIDI pitches, string 1 (highest) to string N (lowest). */
  stringMidiHighToLow: readonly number[];
  /** Short ASCII tab labels, string 1 (highest) to string N (lowest). */
  asciiLabelsHighToLow: readonly string[];
  capo: number;
  bpm: number;
  meter: MeterId;
  /** Optional detected tonal center label (e.g. `G`, `Am`, `Bb`). */
  keySignature?: string;
  /** Optional `@coderline/alphatab`-verified `\ks` token (e.g. `G`, `Aminor`, `Bb`). */
  keySignatureAlphaTex?: string;
  /** True when the detected key signature uses flats (guides vocal enharmonic note spelling). */
  preferFlats?: boolean;
  /** Active vocal staff clef (`'treble' | 'treble-8vb'`). */
  vocalClef?: VocalClef;
  timingGrid: TimingGrid;
  usedTempoDrift: boolean;
  /** Controls chord emission in `emitAlphaTex` and `emitAsciiTab` (default `true`). */
  showChords?: boolean;
  /** Controls emit-time 2-voice splitting in `emitAlphaTex` for Guitar (default `true`). */
  twoVoiceGuitar?: boolean;
  bars: DraftTabBar[];
  /** Optional Left Hand (`\clef F4`) bars for Piano Grand Staff (strictly equal length to `bars`). */
  bassStaffBars?: DraftTabBar[];
  totalNoteCount: number;
}

export function getMeterParts(meter: MeterId): { numerator: number; denominator: number } {
  switch (meter) {
    case '3/4':
      return { numerator: 3, denominator: 4 };
    case '5/4':
      return { numerator: 5, denominator: 4 };
    case '6/8':
      return { numerator: 6, denominator: 8 };
    case '7/8':
      return { numerator: 7, denominator: 8 };
    case '12/8':
      return { numerator: 12, denominator: 8 };
    case '4/4':
    default:
      return { numerator: 4, denominator: 4 };
  }
}

/**
 * Quarter-note length of a single bar in the given time signature.
 * (`4/4` = 4, `3/4` = 3, `5/4` = 5, `6/8` = 3, `7/8` = 3.5, `12/8` = 6).
 */
export function getQuartersPerBar(meter: MeterId): number {
  const { numerator, denominator } = getMeterParts(meter);
  return (numerator * 4) / denominator;
}

/**
 * Exact integer grid steps per bar for a `(meter, timingGrid)` pair.
 */
export function getStepsPerBar(meter: MeterId, grid: TimingGrid): number {
  const { numerator, denominator } = getMeterParts(meter);
  if (denominator === 8) {
    // 6/8, 7/8, 12/8: eighth-note denominator grids
    switch (grid) {
      case '1/8':
        return numerator; // 6, 7, 12 eighth notes
      case '1/16':
        return numerator * 2; // 12, 14, 24 sixteenth notes
      case 'triplets':
        return numerator * 3; // 18, 21, 36 sixteenth-note triplets (3 per eighth)
    }
  }

  const quarters = getQuartersPerBar(meter); // 3, 4, or 5
  switch (grid) {
    case '1/8':
      return quarters * 2;
    case '1/16':
      return quarters * 4;
    case 'triplets':
      return quarters * 3; // 3 eighth-note triplets per quarter
  }
}

export const DEFAULT_MUSICAL_SETTINGS: Readonly<MusicalTranscribeSettings> = Object.freeze({
  sensitivity: 0.5,
  timingGrid: '1/16',
  tempoMultiplier: 1,
  meter: '4/4',
  followTempoDrift: false,
  letNotesRing: false,
  bar1OffsetSteps: 0,
  instrument: 'guitar-6',
  tuningId: 'guitar-standard',
  capo: 0,
  handPosition: 'open',
  showChords: true,
  twoVoiceGuitar: true,
  vocalClef: 'treble',
});
