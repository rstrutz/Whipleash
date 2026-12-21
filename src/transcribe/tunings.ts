export type FrettedInstrument = 'guitar-6' | 'guitar-7' | 'bass-4' | 'bass-5' | 'ukulele';

export type TranscribeInstrument =
  | FrettedInstrument
  | 'piano'
  | 'drums'
  | 'vocals';

export type FullMixStemId = 'guitar' | 'bass' | 'piano' | 'drums' | 'vocals';
export type GuitarFamilyVariant = 'guitar-6' | 'guitar-7' | 'ukulele';
export type BassFamilyVariant = 'bass-4' | 'bass-5';

export const ALL_TRANSCRIBE_INSTRUMENTS: readonly TranscribeInstrument[] = [
  'guitar-6',
  'guitar-7',
  'bass-4',
  'bass-5',
  'ukulele',
  'piano',
  'drums',
  'vocals',
] as const;

export const IMPLEMENTED_TRANSCRIBE_INSTRUMENTS: readonly TranscribeInstrument[] = [
  'guitar-6',
  'guitar-7',
  'bass-4',
  'bass-5',
  'ukulele',
  'piano',
  'drums',
  'vocals',
] as const;

export const ALL_FULL_MIX_STEMS: readonly FullMixStemId[] = [
  'guitar',
  'bass',
  'piano',
  'drums',
  'vocals',
] as const;

export const IMPLEMENTED_FULL_MIX_STEMS: readonly FullMixStemId[] = [
  'guitar',
  'bass',
  'piano',
  'drums',
  'vocals',
] as const;

export function isGuitarInstrument(
  instrument: TranscribeInstrument,
): instrument is 'guitar-6' | 'guitar-7' {
  return instrument === 'guitar-6' || instrument === 'guitar-7';
}

export function isBassInstrument(
  instrument: TranscribeInstrument | undefined,
): instrument is 'bass-4' | 'bass-5' {
  return instrument === 'bass-4' || instrument === 'bass-5';
}

export function isFrettedInstrument(
  instrument: TranscribeInstrument,
): instrument is FrettedInstrument {
  return (
    instrument === 'guitar-6' ||
    instrument === 'guitar-7' ||
    instrument === 'bass-4' ||
    instrument === 'bass-5' ||
    instrument === 'ukulele'
  );
}

export function isPianoInstrument(instrument: TranscribeInstrument | undefined): boolean {
  return instrument === 'piano';
}

export function isVocalInstrument(instrument: TranscribeInstrument | undefined): boolean {
  return instrument === 'vocals';
}

export function isDrumInstrument(instrument: TranscribeInstrument | undefined): boolean {
  return instrument === 'drums';
}

export function isHarmonicInstrument(instrument: TranscribeInstrument): boolean {
  return instrument !== 'drums';
}

/**
 * Engine V3C: all 8 instruments (`guitar-6`, `guitar-7`, `bass-4`, `bass-5`, `ukulele`,
 * `piano`, `drums`, `vocals`) and all 5 Full-mix stems are live.
 */
export function isInstrumentImplemented(instrument: TranscribeInstrument): boolean {
  return (
    isFrettedInstrument(instrument) ||
    instrument === 'piano' ||
    instrument === 'drums' ||
    instrument === 'vocals'
  );
}

export function isFullMixStemImplemented(stem: FullMixStemId): boolean {
  return (
    stem === 'guitar' ||
    stem === 'bass' ||
    stem === 'piano' ||
    stem === 'drums' ||
    stem === 'vocals'
  );
}

export function supportsCapo(instrument: TranscribeInstrument): boolean {
  return instrument === 'guitar-6' || instrument === 'guitar-7' || instrument === 'ukulele';
}

export function getStemForInstrument(instrument: TranscribeInstrument): FullMixStemId {
  switch (instrument) {
    case 'bass-4':
    case 'bass-5':
      return 'bass';
    case 'piano':
      return 'piano';
    case 'drums':
      return 'drums';
    case 'vocals':
      return 'vocals';
    case 'guitar-6':
    case 'guitar-7':
    case 'ukulele':
    default:
      return 'guitar';
  }
}

export function getMaxFretForInstrument(instrument: TranscribeInstrument): number {
  return instrument === 'ukulele' ? 18 : 24;
}

export type GuitarTuningPresetId =
  | 'guitar-standard'
  | 'guitar-drop-d'
  | 'guitar-eb-standard'
  | 'guitar-dadgad'
  | 'guitar-open-g';

export type Guitar7TuningPresetId = 'guitar7-standard' | 'guitar7-drop-a';

export type BassTuningPresetId =
  | 'bass-standard'
  | 'bass-drop-d'
  | 'bass-eb-standard';

export type Bass5TuningPresetId = 'bass5-standard' | 'bass5-drop-a';

export type UkuleleTuningPresetId =
  | 'ukulele-high-g'
  | 'ukulele-low-g'
  | 'ukulele-baritone';

export type TuningPresetId =
  | GuitarTuningPresetId
  | Guitar7TuningPresetId
  | BassTuningPresetId
  | Bass5TuningPresetId
  | UkuleleTuningPresetId;

export type TuningSelectionId = TuningPresetId | 'custom';

export interface TuningPreset {
  readonly id: TuningPresetId;
  readonly instrument: FrettedInstrument;
  readonly label: string;
  readonly shortNotesLowToHigh: string;
  /** Standard alphaTex pitch tokens, string 1 (top tab row) to string N (bottom tab row). */
  readonly notesHighToLow: readonly string[];
  /** Open-string MIDI note numbers, string 1 (top tab row) to string N (bottom tab row). */
  readonly midiHighToLow: readonly number[];
  /** Short ASCII tab string labels, string 1 (top tab row) to string N (bottom tab row). */
  readonly asciiLabelsHighToLow: readonly string[];
}

export interface ResolvedTuning {
  readonly instrument: TranscribeInstrument;
  readonly tuningId: TuningSelectionId;
  readonly label: string;
  readonly shortNotesLowToHigh: string;
  readonly stringCount: 4 | 5 | 6 | 7;
  readonly notesHighToLow: readonly string[];
  readonly midiHighToLow: readonly number[];
  readonly asciiLabelsHighToLow: readonly string[];
  readonly capo: number;
}

export const GUITAR_TUNING_PRESETS: readonly TuningPreset[] = [
  {
    id: 'guitar-standard',
    instrument: 'guitar-6',
    label: 'Standard',
    shortNotesLowToHigh: 'E A D G B E',
    notesHighToLow: ['E4', 'B3', 'G3', 'D3', 'A2', 'E2'],
    midiHighToLow: [64, 59, 55, 50, 45, 40],
    asciiLabelsHighToLow: ['e', 'B', 'G', 'D', 'A', 'E'],
  },
  {
    id: 'guitar-drop-d',
    instrument: 'guitar-6',
    label: 'Drop D',
    shortNotesLowToHigh: 'D A D G B E',
    notesHighToLow: ['E4', 'B3', 'G3', 'D3', 'A2', 'D2'],
    midiHighToLow: [64, 59, 55, 50, 45, 38],
    asciiLabelsHighToLow: ['e', 'B', 'G', 'D', 'A', 'D'],
  },
  {
    id: 'guitar-eb-standard',
    instrument: 'guitar-6',
    label: 'Eb Standard',
    shortNotesLowToHigh: 'Eb Ab Db Gb Bb Eb',
    notesHighToLow: ['Eb4', 'Bb3', 'Gb3', 'Db3', 'Ab2', 'Eb2'],
    midiHighToLow: [63, 58, 54, 49, 44, 39],
    asciiLabelsHighToLow: ['eb', 'Bb', 'Gb', 'Db', 'Ab', 'Eb'],
  },
  {
    id: 'guitar-dadgad',
    instrument: 'guitar-6',
    label: 'DADGAD',
    shortNotesLowToHigh: 'D A D G A D',
    notesHighToLow: ['D4', 'A3', 'G3', 'D3', 'A2', 'D2'],
    midiHighToLow: [62, 57, 55, 50, 45, 38],
    asciiLabelsHighToLow: ['d', 'A', 'G', 'D', 'A', 'D'],
  },
  {
    id: 'guitar-open-g',
    instrument: 'guitar-6',
    label: 'Open G',
    shortNotesLowToHigh: 'D G D G B D',
    notesHighToLow: ['D4', 'B3', 'G3', 'D3', 'G2', 'D2'],
    midiHighToLow: [62, 59, 55, 50, 43, 38],
    asciiLabelsHighToLow: ['d', 'B', 'G', 'D', 'G', 'D'],
  },
] as const;

export const GUITAR7_TUNING_PRESETS: readonly TuningPreset[] = [
  {
    id: 'guitar7-standard',
    instrument: 'guitar-7',
    label: 'Standard',
    shortNotesLowToHigh: 'B E A D G B E',
    notesHighToLow: ['E4', 'B3', 'G3', 'D3', 'A2', 'E2', 'B1'],
    midiHighToLow: [64, 59, 55, 50, 45, 40, 35],
    asciiLabelsHighToLow: ['e', 'B', 'G', 'D', 'A', 'E', 'B'],
  },
  {
    id: 'guitar7-drop-a',
    instrument: 'guitar-7',
    label: 'Drop A',
    shortNotesLowToHigh: 'A E A D G B E',
    notesHighToLow: ['E4', 'B3', 'G3', 'D3', 'A2', 'E2', 'A1'],
    midiHighToLow: [64, 59, 55, 50, 45, 40, 33],
    asciiLabelsHighToLow: ['e', 'B', 'G', 'D', 'A', 'E', 'A'],
  },
] as const;

export const BASS_TUNING_PRESETS: readonly TuningPreset[] = [
  {
    id: 'bass-standard',
    instrument: 'bass-4',
    label: 'Standard',
    shortNotesLowToHigh: 'E A D G',
    notesHighToLow: ['G2', 'D2', 'A1', 'E1'],
    midiHighToLow: [43, 38, 33, 28],
    asciiLabelsHighToLow: ['G', 'D', 'A', 'E'],
  },
  {
    id: 'bass-drop-d',
    instrument: 'bass-4',
    label: 'Drop D',
    shortNotesLowToHigh: 'D A D G',
    notesHighToLow: ['G2', 'D2', 'A1', 'D1'],
    midiHighToLow: [43, 38, 33, 26],
    asciiLabelsHighToLow: ['G', 'D', 'A', 'D'],
  },
  {
    id: 'bass-eb-standard',
    instrument: 'bass-4',
    label: 'Eb Standard',
    shortNotesLowToHigh: 'Eb Ab Db Gb',
    notesHighToLow: ['Gb2', 'Db2', 'Ab1', 'Eb1'],
    midiHighToLow: [42, 37, 32, 27],
    asciiLabelsHighToLow: ['Gb', 'Db', 'Ab', 'Eb'],
  },
] as const;

export const BASS5_TUNING_PRESETS: readonly TuningPreset[] = [
  {
    id: 'bass5-standard',
    instrument: 'bass-5',
    label: 'Standard',
    shortNotesLowToHigh: 'B E A D G',
    notesHighToLow: ['G2', 'D2', 'A1', 'E1', 'B0'],
    midiHighToLow: [43, 38, 33, 28, 23],
    asciiLabelsHighToLow: ['G', 'D', 'A', 'E', 'B'],
  },
  {
    id: 'bass5-drop-a',
    instrument: 'bass-5',
    label: 'Drop A',
    shortNotesLowToHigh: 'A E A D G',
    notesHighToLow: ['G2', 'D2', 'A1', 'E1', 'A0'],
    midiHighToLow: [43, 38, 33, 28, 21],
    asciiLabelsHighToLow: ['G', 'D', 'A', 'E', 'A'],
  },
] as const;

export const UKULELE_TUNING_PRESETS: readonly TuningPreset[] = [
  {
    id: 'ukulele-high-g',
    instrument: 'ukulele',
    label: 'High-G',
    shortNotesLowToHigh: 'G C E A',
    notesHighToLow: ['A4', 'E4', 'C4', 'G4'],
    midiHighToLow: [69, 64, 60, 67],
    asciiLabelsHighToLow: ['A', 'E', 'C', 'G'],
  },
  {
    id: 'ukulele-low-g',
    instrument: 'ukulele',
    label: 'Low-G',
    shortNotesLowToHigh: 'G C E A',
    notesHighToLow: ['A4', 'E4', 'C4', 'G3'],
    midiHighToLow: [69, 64, 60, 55],
    asciiLabelsHighToLow: ['A', 'E', 'C', 'G'],
  },
  {
    id: 'ukulele-baritone',
    instrument: 'ukulele',
    label: 'Baritone',
    shortNotesLowToHigh: 'D G B E',
    notesHighToLow: ['E4', 'B3', 'G3', 'D3'],
    midiHighToLow: [64, 59, 55, 50],
    asciiLabelsHighToLow: ['E', 'B', 'G', 'D'],
  },
] as const;

export const ALL_TUNING_PRESETS: readonly TuningPreset[] = [
  ...GUITAR_TUNING_PRESETS,
  ...GUITAR7_TUNING_PRESETS,
  ...BASS_TUNING_PRESETS,
  ...BASS5_TUNING_PRESETS,
  ...UKULELE_TUNING_PRESETS,
];

const PRESET_BY_ID = new Map<TuningPresetId, TuningPreset>(
  ALL_TUNING_PRESETS.map((preset) => [preset.id, preset]),
);

const PITCH_CLASS_TO_SEMITONE: Record<string, number> = {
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

const SEMITONE_TO_SHARP = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'] as const;

export function getTuningPresetsForInstrument(
  instrument: TranscribeInstrument,
): readonly TuningPreset[] {
  switch (instrument) {
    case 'guitar-7':
      return GUITAR7_TUNING_PRESETS;
    case 'bass-4':
      return BASS_TUNING_PRESETS;
    case 'bass-5':
      return BASS5_TUNING_PRESETS;
    case 'ukulele':
      return UKULELE_TUNING_PRESETS;
    case 'guitar-6':
    default:
      return GUITAR_TUNING_PRESETS;
  }
}

export function getStringCountForInstrument(instrument: TranscribeInstrument): 4 | 5 | 6 | 7 {
  switch (instrument) {
    case 'guitar-7':
      return 7;
    case 'bass-5':
      return 5;
    case 'bass-4':
    case 'ukulele':
      return 4;
    case 'guitar-6':
    default:
      return 6;
  }
}

export function getDefaultTuningIdForInstrument(instrument: TranscribeInstrument): TuningPresetId {
  switch (instrument) {
    case 'guitar-7':
      return 'guitar7-standard';
    case 'bass-4':
      return 'bass-standard';
    case 'bass-5':
      return 'bass5-standard';
    case 'ukulele':
      return 'ukulele-high-g';
    case 'guitar-6':
    default:
      return 'guitar-standard';
  }
}

export function getTuningPreset(id: string): TuningPreset | null {
  return PRESET_BY_ID.get(id as TuningPresetId) ?? null;
}

export function clampCapoForInstrument(
  capo: number | undefined,
  instrument: TranscribeInstrument,
): number {
  if (!supportsCapo(instrument)) return 0;
  if (typeof capo !== 'number' || !Number.isFinite(capo)) return 0;
  return Math.max(0, Math.min(12, Math.trunc(capo)));
}

export function getDefaultStartingOctaveForInstrument(instrument: TranscribeInstrument): number {
  switch (instrument) {
    case 'bass-5':
      return 0;
    case 'bass-4':
    case 'guitar-7':
      return 1;
    case 'ukulele':
      return 4;
    case 'guitar-6':
    default:
      return 2;
  }
}

export interface ParsedNoteToken {
  pitchClass: string;
  octave?: number;
  semitone: number;
}

/**
 * Parses a single pitch token such as `E2`, `Eb4`, `F#3`, `B0`, `D`, `bb2` into canonical spelling.
 */
export function parseTuningNoteToken(raw: string): ParsedNoteToken | null {
  const trimmed = raw.trim().replace(/♯/g, '#').replace(/♭/g, 'b');
  const match = /^([A-Ga-g])([#b]?)(-?\d)?$/.exec(trimmed);
  if (!match) return null;

  const letter = match[1].toUpperCase();
  const acc = match[2] ?? '';
  let combined = `${letter}${acc}`;
  if (combined === 'Cb') combined = 'B';
  else if (combined === 'B#') combined = 'C';
  else if (combined === 'E#') combined = 'F';
  else if (combined === 'Fb') combined = 'E';

  const semitone = PITCH_CLASS_TO_SEMITONE[combined];
  if (semitone === undefined) return null;

  let octave: number | undefined;
  if (match[3] !== undefined) {
    const parsedOct = Number(match[3]);
    if (!Number.isInteger(parsedOct) || parsedOct < 0 || parsedOct > 6) return null;
    octave = parsedOct;
  }

  return { pitchClass: combined, octave, semitone };
}

export function midiToNoteName(midi: number): string {
  const rounded = Math.round(midi);
  const pc = ((rounded % 12) + 12) % 12;
  const oct = Math.floor(rounded / 12) - 1;
  return `${SEMITONE_TO_SHARP[pc]}${oct}`;
}

/**
 * Normalizes and validates a low-to-high (bottom-row to top-row) custom tuning array
 * for the specified fretted instrument, preserving non-monotonic re-entrant octaves
 * (e.g. `['G4', 'C4', 'E4', 'A4']` on High-G ukulele).
 */
export function normalizeCustomTuning(
  rawNotes: readonly string[] | undefined,
  instrument: TranscribeInstrument,
): string[] | null {
  if (!isFrettedInstrument(instrument)) return null;
  const expectedCount = getStringCountForInstrument(instrument);
  if (!Array.isArray(rawNotes) || rawNotes.length !== expectedCount) {
    return null;
  }

  const parsed: ParsedNoteToken[] = [];
  for (const item of rawNotes) {
    if (typeof item !== 'string') return null;
    const tok = parseTuningNoteToken(item);
    if (!tok) return null;
    parsed.push(tok);
  }

  // Octave-less standard High-G ukulele shorthand `G C E A` -> re-entrant `G4 C4 E4 A4`
  if (
    instrument === 'ukulele' &&
    parsed.every((p) => p.octave === undefined) &&
    parsed[0].pitchClass === 'G' &&
    parsed[1].pitchClass === 'C' &&
    parsed[2].pitchClass === 'E' &&
    parsed[3].pitchClass === 'A'
  ) {
    return ['G4', 'C4', 'E4', 'A4'];
  }

  let currentOctave = getDefaultStartingOctaveForInstrument(instrument);
  let prevSemitone = -1;
  const normalizedLowToHigh: string[] = [];

  for (let i = 0; i < parsed.length; i += 1) {
    const p = parsed[i];
    if (p.octave !== undefined) {
      currentOctave = p.octave;
    } else if (prevSemitone !== -1 && p.semitone <= prevSemitone) {
      currentOctave += 1;
    }
    prevSemitone = p.semitone;
    const midi = (currentOctave + 1) * 12 + p.semitone;
    // Playable string bounds: A0 (21) to C6 (84)
    if (midi < 21 || midi > 84) return null;
    normalizedLowToHigh.push(`${p.pitchClass}${currentOctave}`);
  }

  return normalizedLowToHigh;
}

/**
 * Resolves a complete `ResolvedTuning` from instrument + preset/custom + capo.
 */
export function resolveTuning(options: {
  instrument: TranscribeInstrument;
  tuningId: TuningSelectionId;
  customTuning?: readonly string[];
  capo?: number;
}): ResolvedTuning {
  const { instrument, tuningId, customTuning } = options;
  const capo = clampCapoForInstrument(options.capo, instrument);
  const stringCount = getStringCountForInstrument(instrument);

  if (tuningId === 'custom') {
    const normalizedLowToHigh = normalizeCustomTuning(customTuning, instrument);
    if (normalizedLowToHigh) {
      const fallbackOct = getDefaultStartingOctaveForInstrument(instrument);
      const parsedLowToHigh = normalizedLowToHigh.map((tok) => {
        const p = parseTuningNoteToken(tok)!;
        const midi = ((p.octave ?? fallbackOct) + 1) * 12 + p.semitone;
        return { token: tok, pitchClass: p.pitchClass, midi };
      });
      const highToLow = [...parsedLowToHigh].reverse();
      const asciiLabelsHighToLow = highToLow.map((item, idx) => {
        // Lowercase top guitar string when same pitch class as lowest/E string (e.g. e / E)
        if (
          isGuitarInstrument(instrument) &&
          idx === 0 &&
          highToLow.some(
            (other, otherIdx) =>
              otherIdx > 0 && other.pitchClass.toUpperCase() === item.pitchClass.toUpperCase(),
          )
        ) {
          return item.pitchClass.toLowerCase();
        }
        return item.pitchClass;
      });
      return {
        instrument,
        tuningId: 'custom',
        label: 'Custom',
        shortNotesLowToHigh: parsedLowToHigh.map((p) => p.pitchClass).join(' '),
        stringCount,
        notesHighToLow: highToLow.map((p) => p.token),
        midiHighToLow: highToLow.map((p) => p.midi),
        asciiLabelsHighToLow,
        capo,
      };
    }
  }

  const preset =
    getTuningPreset(tuningId) ??
    getTuningPreset(getDefaultTuningIdForInstrument(instrument))!;

  const safePreset =
    preset.instrument === instrument
      ? preset
      : getTuningPreset(getDefaultTuningIdForInstrument(instrument))!;

  return {
    instrument,
    tuningId: safePreset.id,
    label: safePreset.label,
    shortNotesLowToHigh: safePreset.shortNotesLowToHigh,
    stringCount,
    notesHighToLow: safePreset.notesHighToLow,
    midiHighToLow: safePreset.midiHighToLow,
    asciiLabelsHighToLow: safePreset.asciiLabelsHighToLow,
    capo,
  };
}

/**
 * Returns the true minimum open-string MIDI pitch across all strings (safe for non-monotonic tunings).
 */
export function getLowestOpenMidiForTuning(options: {
  instrument: TranscribeInstrument;
  tuningId: TuningSelectionId;
  customTuning?: readonly string[];
}): number {
  const resolved = resolveTuning({
    instrument: options.instrument,
    tuningId: options.tuningId,
    customTuning: options.customTuning,
    capo: 0,
  });
  let minMidi = Infinity;
  for (const m of resolved.midiHighToLow) {
    if (m < minMidi) minMidi = m;
  }
  return Number.isFinite(minMidi) ? minMidi : 40;
}

export interface SongTuningResolution {
  instrument: TranscribeInstrument;
  tuningId: TuningSelectionId;
  customTuning?: string[];
  capo: number;
}

const GUITAR_LABEL_ALIASES: Record<string, GuitarTuningPresetId> = {
  standard: 'guitar-standard',
  'e std': 'guitar-standard',
  'e standard': 'guitar-standard',
  'e a d g b e': 'guitar-standard',
  eadgbe: 'guitar-standard',
  'drop d': 'guitar-drop-d',
  'd a d g b e': 'guitar-drop-d',
  dadgbe: 'guitar-drop-d',
  eb: 'guitar-eb-standard',
  'eb std': 'guitar-eb-standard',
  'eb standard': 'guitar-eb-standard',
  'd# std': 'guitar-eb-standard',
  'd# standard': 'guitar-eb-standard',
  'half step down': 'guitar-eb-standard',
  '1/2 step down': 'guitar-eb-standard',
  dadgad: 'guitar-dadgad',
  'd a d g a d': 'guitar-dadgad',
  'open g': 'guitar-open-g',
  'd g d g b d': 'guitar-open-g',
  dgdgbd: 'guitar-open-g',
};

const GUITAR7_LABEL_ALIASES: Record<string, Guitar7TuningPresetId> = {
  standard: 'guitar7-standard',
  'b std': 'guitar7-standard',
  'b standard': 'guitar7-standard',
  'b e a d g b e': 'guitar7-standard',
  beadgbe: 'guitar7-standard',
  'drop a': 'guitar7-drop-a',
  'a e a d g b e': 'guitar7-drop-a',
  aeadgbe: 'guitar7-drop-a',
};

const BASS_LABEL_ALIASES: Record<string, BassTuningPresetId> = {
  standard: 'bass-standard',
  'e std': 'bass-standard',
  'e standard': 'bass-standard',
  'e a d g': 'bass-standard',
  eadg: 'bass-standard',
  'drop d': 'bass-drop-d',
  'd a d g': 'bass-drop-d',
  dadg: 'bass-drop-d',
  eb: 'bass-eb-standard',
  'eb std': 'bass-eb-standard',
  'eb standard': 'bass-eb-standard',
  'd# std': 'bass-eb-standard',
  'half step down': 'bass-eb-standard',
};

const BASS5_LABEL_ALIASES: Record<string, Bass5TuningPresetId> = {
  standard: 'bass5-standard',
  'b std': 'bass5-standard',
  'b standard': 'bass5-standard',
  'b e a d g': 'bass5-standard',
  beadg: 'bass5-standard',
  'drop a': 'bass5-drop-a',
  'a e a d g': 'bass5-drop-a',
  aeadg: 'bass5-drop-a',
};

const UKULELE_LABEL_ALIASES: Record<string, UkuleleTuningPresetId> = {
  standard: 'ukulele-high-g',
  'high-g': 'ukulele-high-g',
  'high g': 'ukulele-high-g',
  'g c e a': 'ukulele-high-g',
  gcea: 'ukulele-high-g',
  'low-g': 'ukulele-low-g',
  'low g': 'ukulele-low-g',
  baritone: 'ukulele-baritone',
  'd g b e': 'ukulele-baritone',
  dgbe: 'ukulele-baritone',
};

/**
 * Resolves Whipleash song metadata (`tuning`, `instrument`, `capo`) from `?fromSong=`
 * into a valid Audio to Tab tuning selection without mutating user defaults.
 */
export function resolveTuningFromSongMetadata(options: {
  tuning?: string;
  instrument?: string;
  capo?: number;
  fallbackInstrument?: TranscribeInstrument;
}): SongTuningResolution | null {
  const rawTuning = options.tuning?.trim() ?? '';
  const rawInst = options.instrument?.trim() ?? '';
  const combinedText = `${rawInst} ${rawTuning}`;

  const hasExplicitUkulele = /\b(?:ukulele|uke)\b/i.test(combinedText);
  const hasExplicitPiano = /\b(?:piano|keys|keyboard)\b/i.test(combinedText);
  const hasExplicitDrums = /\b(?:drums?|percussion)\b/i.test(combinedText);
  const hasExplicitVocals = /\b(?:vocals?|voice|singing)\b/i.test(combinedText);
  const hasExplicitBass5 = /\b5[- ]?string\b/i.test(combinedText) && /\bbass\b/i.test(combinedText) || /\bbass\s*\(5\)/i.test(combinedText);
  const hasExplicitGuitar7 = /\b7[- ]?string\b/i.test(combinedText) || /\bguitar\s*\(7\)/i.test(combinedText);
  const hasExplicitBass = /\bbass\b/i.test(combinedText);
  const hasExplicitGuitar = /\bguitar\b/i.test(combinedText);

  const inferredInstrument: TranscribeInstrument = hasExplicitUkulele
    ? 'ukulele'
    : hasExplicitPiano
      ? 'piano'
      : hasExplicitDrums
        ? 'drums'
        : hasExplicitVocals
          ? 'vocals'
          : hasExplicitBass5
            ? 'bass-5'
            : hasExplicitGuitar7
              ? 'guitar-7'
              : hasExplicitBass
                ? 'bass-4'
                : hasExplicitGuitar
                  ? 'guitar-6'
                  : options.fallbackInstrument ?? 'guitar-6';

  const capo = clampCapoForInstrument(options.capo, inferredInstrument);

  if (!rawTuning) {
    if (
      hasExplicitUkulele ||
      hasExplicitPiano ||
      hasExplicitDrums ||
      hasExplicitVocals ||
      hasExplicitBass5 ||
      hasExplicitGuitar7 ||
      hasExplicitBass ||
      hasExplicitGuitar ||
      capo > 0
    ) {
      return {
        instrument: inferredInstrument,
        tuningId: getDefaultTuningIdForInstrument(inferredInstrument),
        capo,
      };
    }
    return null;
  }

  const normalized = rawTuning
    .toLowerCase()
    .replace(/♭/g, 'b')
    .replace(/♯/g, '#')
    .replace(/\s+/g, ' ')
    .trim();

  if (inferredInstrument === 'ukulele' && UKULELE_LABEL_ALIASES[normalized]) {
    return {
      instrument: 'ukulele',
      tuningId: UKULELE_LABEL_ALIASES[normalized],
      capo,
    };
  }
  if (inferredInstrument === 'guitar-7' && GUITAR7_LABEL_ALIASES[normalized]) {
    return {
      instrument: 'guitar-7',
      tuningId: GUITAR7_LABEL_ALIASES[normalized],
      capo,
    };
  }
  if (inferredInstrument === 'bass-5' && BASS5_LABEL_ALIASES[normalized]) {
    return {
      instrument: 'bass-5',
      tuningId: BASS5_LABEL_ALIASES[normalized],
      capo: 0,
    };
  }
  if (inferredInstrument === 'bass-4' && BASS_LABEL_ALIASES[normalized]) {
    return {
      instrument: 'bass-4',
      tuningId: BASS_LABEL_ALIASES[normalized],
      capo: 0,
    };
  }
  if (inferredInstrument === 'guitar-6' && GUITAR_LABEL_ALIASES[normalized]) {
    return {
      instrument: 'guitar-6',
      tuningId: GUITAR_LABEL_ALIASES[normalized],
      capo,
    };
  }

  // Try explicit 4/5/6/7-note custom sequences
  const tokens = rawTuning.split(/[\s,-]+/).filter(Boolean);
  if (tokens.length === 7) {
    const normalizedG7 = normalizeCustomTuning(tokens, 'guitar-7');
    if (normalizedG7) {
      return {
        instrument: 'guitar-7',
        tuningId: 'custom',
        customTuning: normalizedG7,
        capo: clampCapoForInstrument(options.capo, 'guitar-7'),
      };
    }
  } else if (tokens.length === 5) {
    const normalizedB5 = normalizeCustomTuning(tokens, 'bass-5');
    if (normalizedB5) {
      return {
        instrument: 'bass-5',
        tuningId: 'custom',
        customTuning: normalizedB5,
        capo: 0,
      };
    }
  } else if (tokens.length === 4) {
    if (inferredInstrument === 'ukulele') {
      const normalizedUke = normalizeCustomTuning(tokens, 'ukulele');
      if (normalizedUke) {
        return {
          instrument: 'ukulele',
          tuningId: 'custom',
          customTuning: normalizedUke,
          capo,
        };
      }
    }
    const normalizedBass = normalizeCustomTuning(tokens, 'bass-4');
    if (normalizedBass) {
      return {
        instrument: 'bass-4',
        tuningId: 'custom',
        customTuning: normalizedBass,
        capo: 0,
      };
    }
  } else if (tokens.length === 6) {
    const normalizedGuitar = normalizeCustomTuning(tokens, 'guitar-6');
    if (normalizedGuitar) {
      return {
        instrument: 'guitar-6',
        tuningId: 'custom',
        customTuning: normalizedGuitar,
        capo,
      };
    }
  }

  if (BASS_LABEL_ALIASES[normalized] && tokens.length === 4) {
    return {
      instrument: 'bass-4',
      tuningId: BASS_LABEL_ALIASES[normalized],
      capo: 0,
    };
  }

  return null;
}
