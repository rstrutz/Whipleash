export const PTB_MAGIC = 'ptab';
export const PTB_VERSION_1_7 = 4;

export interface PowerTabHeader {
  fileType: 'song' | 'lesson';
  contentType: number;
  title: string;
  artist: string;
  album: string;
  author: string;
  arranger: string;
  copyright: string;
  lyrics: string;
  guitarNotes: string;
  bassNotes: string;
}

export interface PtbTuning {
  name: string;
  musicNotationOffset: number;
  sharps: boolean;
  /** MIDI pitches from highest string (index 0) to lowest string (index N-1). */
  notes: number[];
}

export interface PtbGuitar {
  number: number;
  description: string;
  preset: number;
  initialVolume: number;
  pan: number;
  reverb: number;
  chorus: number;
  tremolo: number;
  phaser: number;
  capo: number;
  tuning: PtbTuning;
}

export interface PtbGuitarIn {
  system: number;
  staff: number;
  position: number;
  staffGuitars: number;
  rhythmSlashGuitars: number;
}

export interface PtbTempoMarker {
  system: number;
  position: number;
  beatsPerMinute: number;
  beatType: number;
  tripletFeel: number;
  description: string;
}

export interface PtbAlternateEnding {
  system: number;
  position: number;
  /** Bitmask where bit 0 = ending 1, bit 1 = ending 2, etc. */
  numbers: number;
}

export interface PtbKeySignature {
  /** Signed fifths (-7..+7); positive = sharps, negative = flats. */
  fifths: number;
  isMinor: boolean;
  shown: boolean;
}

export interface PtbTimeSignature {
  beatsPerMeasure: number;
  beatAmount: number;
  shown: boolean;
}

export interface PtbRehearsalSign {
  letter: string;
  description: string;
}

export type PtbBarlineType =
  | 'bar'
  | 'doubleBar'
  | 'freeTimeBar'
  | 'repeatStart'
  | 'repeatEnd'
  | 'doubleBarFine';

export interface PtbBarline {
  position: number;
  type: PtbBarlineType;
  repeatCount: number;
  keySignature?: PtbKeySignature;
  timeSignature?: PtbTimeSignature;
  rehearsalSign?: PtbRehearsalSign;
}

export interface PtbChordText {
  position: number;
  rootStep: string;
  rootAlter: number;
  kind: string;
  bassStep?: string;
  bassAlter?: number;
  displayText: string;
}

export interface PtbNote {
  /** 0-based string index where 0 is the highest string. */
  stringIndex: number;
  fret: number;
  tied: boolean;
  muted: boolean;
  hammerOn: boolean;
  pullOff: boolean;
  naturalHarmonic: boolean;
  artificialHarmonic: boolean;
  tappedHarmonic: boolean;
  ghostNote: boolean;
  slideOut: 'none' | 'shift' | 'legato' | 'down' | 'up';
  slideIn: 'none' | 'below' | 'above';
  bendSemitones?: number;
  bendType?: 'normal' | 'bend-and-release' | 'pre-bend' | 'pre-bend-and-release';
  trill?: boolean;
}

export interface PtbPosition {
  position: number;
  /** 1 = whole, 2 = half, 4 = quarter, 8 = eighth, 16 = 16th, 32 = 32nd, 64 = 64th. */
  durationType: number;
  dotted: boolean;
  doubleDotted: boolean;
  isRest: boolean;
  irregularGrouping?: { played: number; over: number };
  palmMute: boolean;
  vibrato: boolean;
  wideVibrato: boolean;
  staccato: boolean;
  accent: boolean;
  letRing: boolean;
  fermata: boolean;
  notes: PtbNote[];
}

export interface PtbStaff {
  clef: 'treble' | 'bass';
  voices: [PtbPosition[], PtbPosition[]];
}

export interface PtbSystem {
  endBarType: PtbBarlineType;
  endBarRepeatCount: number;
  chordTexts: PtbChordText[];
  staves: PtbStaff[];
  barlines: PtbBarline[];
}

export interface PowerTabScoreSection {
  sectionKind: 'guitar' | 'bass';
  guitars: PtbGuitar[];
  guitarIns: PtbGuitarIn[];
  tempoMarkers: PtbTempoMarker[];
  alternateEndings: PtbAlternateEnding[];
  systems: PtbSystem[];
}

export interface PowerTabDocument {
  version: number;
  header: PowerTabHeader;
  guitarScore: PowerTabScoreSection;
  bassScore: PowerTabScoreSection;
}

export type PowerTabParseResult =
  | { ok: true; document: PowerTabDocument }
  | { ok: false; reason: 'pre-1.7' | 'corrupt'; message: string };

export type PowerTabConvertResult =
  | { ok: true; musicXml: string; musicXmlBytes: Uint8Array; header: PowerTabHeader }
  | { ok: false; reason: 'pre-1.7' | 'corrupt'; message: string };
