export type TranscribeInstrument = 'guitar-6' | 'bass-4';

export type GuitarTuningPresetId =
  | 'guitar-standard'
  | 'guitar-drop-d'
  | 'guitar-eb-standard'
  | 'guitar-dadgad'
  | 'guitar-open-g';

export type BassTuningPresetId =
  | 'bass-standard'
  | 'bass-drop-d'
  | 'bass-eb-standard';

export type TuningPresetId = GuitarTuningPresetId | BassTuningPresetId;
export type TuningSelectionId = TuningPresetId | 'custom';

export interface TuningPreset {
  readonly id: TuningPresetId;
  readonly instrument: TranscribeInstrument;
  readonly label: string;
  readonly shortNotesLowToHigh: string;
  /** Standard alphaTex pitch tokens, string 1 (highest) to string N (lowest). */
  readonly notesHighToLow: readonly string[];
  /** Open-string MIDI note numbers, string 1 (highest) to string N (lowest). */
  readonly midiHighToLow: readonly number[];
  /** Short ASCII tab string labels, string 1 (highest) to string N (lowest). */
  readonly asciiLabelsHighToLow: readonly string[];
}

export interface ResolvedTuning {
  readonly instrument: TranscribeInstrument;
  readonly tuningId: TuningSelectionId;
  readonly label: string;
  readonly shortNotesLowToHigh: string;
  readonly stringCount: 6 | 4;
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

export const ALL_TUNING_PRESETS: readonly TuningPreset[] = [
  ...GUITAR_TUNING_PRESETS,
  ...BASS_TUNING_PRESETS,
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

export function getStringCountForInstrument(instrument: TranscribeInstrument): 6 | 4 {
  return instrument === 'bass-4' ? 4 : 6;
}

export function getDefaultTuningIdForInstrument(instrument: TranscribeInstrument): TuningPresetId {
  return instrument === 'bass-4' ? 'bass-standard' : 'guitar-standard';
}

export function getTuningPreset(id: string): TuningPreset | null {
  return PRESET_BY_ID.get(id as TuningPresetId) ?? null;
}

export function clampCapoForInstrument(
  capo: number | undefined,
  instrument: TranscribeInstrument,
): number {
  if (instrument === 'bass-4') return 0;
  if (typeof capo !== 'number' || !Number.isFinite(capo)) return 0;
  return Math.max(0, Math.min(12, Math.trunc(capo)));
}

export interface ParsedNoteToken {
  pitchClass: string;
  octave?: number;
  semitone: number;
}

/**
 * Parses a single pitch token such as `E2`, `Eb4`, `F#3`, `D`, `bb2` into canonical spelling.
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
 * Normalizes and validates a low-to-high custom tuning array (e.g. `['D2','G2','C3','F3','A3','D4']`
 * or `['D','G','C','F','A','D']`) for the specified instrument.
 * Returns normalized low-to-high explicit-octave tokens (e.g. `['D2', ...]`) or null if invalid.
 */
export function normalizeCustomTuning(
  rawNotes: readonly string[] | undefined,
  instrument: TranscribeInstrument,
): string[] | null {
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

  let currentOctave = instrument === 'bass-4' ? 1 : 2;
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
    // Playable guitar/bass string bounds: A0 (21) to C6 (84)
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
      const parsedLowToHigh = normalizedLowToHigh.map((tok) => {
        const p = parseTuningNoteToken(tok)!;
        const midi = ((p.octave ?? 2) + 1) * 12 + p.semitone;
        return { token: tok, pitchClass: p.pitchClass, midi };
      });
      const highToLow = [...parsedLowToHigh].reverse();
      const asciiLabelsHighToLow = highToLow.map((item, idx) => {
        // Lowercase top guitar string when same pitch class as lowest string (e.g. e / E)
        if (
          instrument === 'guitar-6' &&
          idx === 0 &&
          item.pitchClass.toUpperCase() === highToLow[highToLow.length - 1].pitchClass.toUpperCase()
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

  // If preset belongs to the wrong instrument, fall back to instrument's Standard preset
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
  const hasExplicitBass = /\bbass\b/i.test(rawInst) || /\bbass\b/i.test(rawTuning);
  const hasExplicitGuitar = /\bguitar\b/i.test(rawInst) || /\bguitar\b/i.test(rawTuning);

  const inferredInstrument: TranscribeInstrument = hasExplicitBass
    ? 'bass-4'
    : hasExplicitGuitar
      ? 'guitar-6'
      : options.fallbackInstrument ?? 'guitar-6';

  const capo = clampCapoForInstrument(options.capo, inferredInstrument);

  if (!rawTuning) {
    if (hasExplicitBass || hasExplicitGuitar || capo > 0) {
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

  // Try explicit 4-note or 6-note custom sequence (e.g. "D G C F A D" or "D1 A1 D2 G2")
  const tokens = rawTuning.split(/[\s,-]+/).filter(Boolean);
  if (tokens.length === 4) {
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

  // Fallback cross-check for well-known 4-string bass alias even if instrument wasn't set
  if (BASS_LABEL_ALIASES[normalized] && tokens.length === 4) {
    return {
      instrument: 'bass-4',
      tuningId: BASS_LABEL_ALIASES[normalized],
      capo: 0,
    };
  }

  return null;
}
