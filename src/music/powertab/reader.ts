import {
  PTB_MAGIC,
  PTB_VERSION_1_7,
  type PowerTabHeader,
  type PowerTabParseResult,
  type PowerTabScoreSection,
  type PtbAlternateEnding,
  type PtbBarline,
  type PtbBarlineType,
  type PtbChordText,
  type PtbGuitar,
  type PtbGuitarIn,
  type PtbKeySignature,
  type PtbNote,
  type PtbPosition,
  type PtbRehearsalSign,
  type PtbStaff,
  type PtbSystem,
  type PtbTempoMarker,
  type PtbTimeSignature,
  type PtbTuning,
} from './types';

const MAX_REASONABLE_ARRAY_ITEMS = 65_535;
const MAX_REASONABLE_STRING_BYTES = 1_048_576;

class PtbCorruptError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PtbCorruptError';
  }
}

/**
 * Bounds-checked little-endian binary reader implementing MFC CArchive primitives
 * used by PowerTab Editor v1.7 (.ptb).
 */
class PtbBinaryReader {
  private readonly view: DataView;
  private readonly bytes: Uint8Array;
  private offset = 0;

  constructor(data: Uint8Array) {
    this.bytes = data;
    this.view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  }

  get position(): number {
    return this.offset;
  }

  get remaining(): number {
    return this.bytes.byteLength - this.offset;
  }

  private ensure(count: number): void {
    if (count < 0 || this.offset + count > this.bytes.byteLength) {
      throw new PtbCorruptError('Unexpected end of PowerTab file.');
    }
  }

  skip(count: number): void {
    this.ensure(count);
    this.offset += count;
  }

  readUint8(): number {
    this.ensure(1);
    const val = this.view.getUint8(this.offset);
    this.offset += 1;
    return val;
  }

  readInt8(): number {
    this.ensure(1);
    const val = this.view.getInt8(this.offset);
    this.offset += 1;
    return val;
  }

  readUint16(): number {
    this.ensure(2);
    const val = this.view.getUint16(this.offset, true);
    this.offset += 2;
    return val;
  }

  readInt16(): number {
    this.ensure(2);
    const val = this.view.getInt16(this.offset, true);
    this.offset += 2;
    return val;
  }

  readUint32(): number {
    this.ensure(4);
    const val = this.view.getUint32(this.offset, true);
    this.offset += 4;
    return val;
  }

  readInt32(): number {
    this.ensure(4);
    const val = this.view.getInt32(this.offset, true);
    this.offset += 4;
    return val;
  }

  readAscii(length: number): string {
    this.ensure(length);
    let out = '';
    for (let i = 0; i < length; i += 1) {
      out += String.fromCharCode(this.bytes[this.offset + i]);
    }
    this.offset += length;
    return out;
  }

  /**
   * Decodes MFC CArchive CString serialization:
   * - byte < 0xFF => byte length
   * - byte == 0xFF => uint16 length (if 0xFFFF => uint32 length)
   */
  readMfcString(): string {
    let len = this.readUint8();
    if (len === 0xff) {
      len = this.readUint16();
      if (len === 0xffff) {
        len = this.readUint32();
      }
    }
    if (len > MAX_REASONABLE_STRING_BYTES) {
      throw new PtbCorruptError('String length exceeds PowerTab limits.');
    }
    if (len === 0) return '';
    this.ensure(len);
    const slice = this.bytes.subarray(this.offset, this.offset + len);
    this.offset += len;
    // Decode UTF-8 when valid, otherwise fall back to Windows-1252 / Latin-1
    try {
      return new TextDecoder('utf-8', { fatal: true }).decode(slice);
    } catch {
      let out = '';
      for (let i = 0; i < slice.length; i += 1) {
        out += String.fromCharCode(slice[i]);
      }
      return out;
    }
  }

  /**
   * Reads an MFC CRect (4 little-endian int32 values: left, top, right, bottom).
   */
  skipMfcRect(): void {
    this.skip(16);
  }

  /**
   * Reads a PowerTab CFontSetting (faceName CString + pointSize int32 + weight int32 + italic uint8 + underline uint8 + strikeout uint8 + color uint32).
   */
  skipFontSetting(): void {
    this.readMfcString();
    this.skip(4 + 4 + 1 + 1 + 1 + 4);
  }

  /**
   * Reads an MFC serialized CObArray of homogeneous PowerTab objects.
   * PowerTab v1.7 writes:
   *   uint16 count
   *   if count > 0:
   *     first item preceded by MFC class header (0xFFFF + uint16 schema + uint16 nameLen + ascii name)
   *     OR 0x8001/tag back-reference if already registered in archive
   *     subsequent items preceded by uint16 class tag (or 0xFFFF if new class)
   */
  readSectionArray<T>(readItem: () => T): T[] {
    const count = this.readUint16();
    if (count > MAX_REASONABLE_ARRAY_ITEMS) {
      throw new PtbCorruptError('Section item count exceeds PowerTab limits.');
    }
    if (count === 0) return [];

    const items: T[] = [];
    for (let i = 0; i < count; i += 1) {
      const tag = this.readUint16();
      if (tag === 0xffff) {
        // Class descriptor: uint16 schemaVersion + uint16 classNameLen + ASCII className
        this.readUint16(); // schema
        const classNameLen = this.readUint16();
        if (classNameLen > 256) {
          throw new PtbCorruptError('Invalid PowerTab class descriptor.');
        }
        this.skip(classNameLen);
      } else if (tag === 0x0000) {
        // Null object placeholder
        continue;
      }
      items.push(readItem());
    }
    return items;
  }
}

const CHORD_ROOT_STEPS: ReadonlyArray<{ step: string; alter: number; label: string }> = [
  { step: 'C', alter: 0, label: 'C' },
  { step: 'C', alter: 1, label: 'C#' },
  { step: 'D', alter: 0, label: 'D' },
  { step: 'E', alter: -1, label: 'Eb' },
  { step: 'E', alter: 0, label: 'E' },
  { step: 'F', alter: 0, label: 'F' },
  { step: 'F', alter: 1, label: 'F#' },
  { step: 'G', alter: 0, label: 'G' },
  { step: 'A', alter: -1, label: 'Ab' },
  { step: 'A', alter: 0, label: 'A' },
  { step: 'B', alter: -1, label: 'Bb' },
  { step: 'B', alter: 0, label: 'B' },
];

function decodePtbChordPitch(rawKey: number): { step: string; alter: number; label: string } {
  // PowerTab CChordName encodes tonic as low 4 bits (0=C, 1=D, 2=E, 3=F, 4=G, 5=A, 6=B)
  // and accidental in bits 4..5 (0=natural, 1=sharp, 2=flat) OR chromatic 0..11 in simplified encoding.
  const tonicIdx = rawKey & 0x0f;
  const accBits = (rawKey >> 4) & 0x03;

  const diatonicSteps = ['C', 'D', 'E', 'F', 'G', 'A', 'B'];
  if (tonicIdx < 7) {
    const step = diatonicSteps[tonicIdx];
    const alter = accBits === 1 ? 1 : accBits === 2 ? -1 : 0;
    const accLabel = alter === 1 ? '#' : alter === -1 ? 'b' : '';
    return { step, alter, label: `${step}${accLabel}` };
  }
  const fallback = CHORD_ROOT_STEPS[tonicIdx % 12];
  return fallback;
}

function decodePtbChordFormula(formula: number): { kind: string; suffix: string } {
  switch (formula & 0x0f) {
    case 0:
      return { kind: 'major', suffix: '' };
    case 1:
      return { kind: 'minor', suffix: 'm' };
    case 2:
      return { kind: 'augmented', suffix: 'aug' };
    case 3:
      return { kind: 'diminished', suffix: 'dim' };
    case 4:
      return { kind: 'power', suffix: '5' };
    case 5:
      return { kind: 'major-sixth', suffix: '6' };
    case 6:
      return { kind: 'minor-sixth', suffix: 'm6' };
    case 7:
      return { kind: 'dominant', suffix: '7' };
    case 8:
      return { kind: 'major-seventh', suffix: 'maj7' };
    case 9:
      return { kind: 'minor-seventh', suffix: 'm7' };
    case 10:
      return { kind: 'augmented-seventh', suffix: 'aug7' };
    case 11:
      return { kind: 'diminished-seventh', suffix: 'dim7' };
    case 12:
      return { kind: 'minor-major', suffix: 'm(maj7)' };
    case 13:
      return { kind: 'half-diminished', suffix: 'm7b5' };
    default:
      return { kind: 'major', suffix: '' };
  }
}

function readChordName(r: PtbBinaryReader): {
  rootStep: string;
  rootAlter: number;
  kind: string;
  bassStep?: string;
  bassAlter?: number;
  displayText: string;
} {
  const keyAndVariation = r.readUint16();
  const formula = r.readUint8();
  const formulaMods = r.readUint16();
  const fretPos = r.readUint8();
  const type = r.readUint8();
  void fretPos;
  void type;

  const tonicByte = keyAndVariation & 0xff;
  const bassByte = (keyAndVariation >> 8) & 0xff;
  const root = decodePtbChordPitch(tonicByte);
  const { kind, suffix } = decodePtbChordFormula(formula);

  let extSuffix = suffix;
  if (formulaMods & 0x0010) extSuffix += 'sus2';
  else if (formulaMods & 0x0020) extSuffix += 'sus4';
  else if (formulaMods & 0x0008) extSuffix += 'add9';

  const hasDistinctBass = bassByte !== 0 && bassByte !== tonicByte && (bassByte & 0x0f) < 7;
  const bass = hasDistinctBass ? decodePtbChordPitch(bassByte) : undefined;
  const displayText = bass ? `${root.label}${extSuffix}/${bass.label}` : `${root.label}${extSuffix}`;

  return {
    rootStep: root.step,
    rootAlter: root.alter,
    kind,
    ...(bass ? { bassStep: bass.step, bassAlter: bass.alter } : {}),
    displayText,
  };
}

function decodeBarlineType(rawType: number): PtbBarlineType {
  switch (rawType) {
    case 0:
      return 'bar';
    case 1:
      return 'doubleBar';
    case 2:
      return 'freeTimeBar';
    case 3:
      return 'repeatStart';
    case 4:
      return 'repeatEnd';
    case 5:
      return 'doubleBarFine';
    default:
      return 'bar';
  }
}

function readKeySignature(r: PtbBinaryReader): PtbKeySignature | undefined {
  const data = r.readUint8();
  const alias = r.readUint8();
  void alias;
  const shown = (data & 0x80) !== 0;
  const isMinor = (data & 0x40) !== 0;
  const keyCode = data & 0x0f;
  // PowerTab keyCode: 0 = none/C, 1..7 = 1..7 sharps, 8..14 = 1..7 flats
  let fifths = 0;
  if (keyCode >= 1 && keyCode <= 7) {
    fifths = keyCode;
  } else if (keyCode >= 8 && keyCode <= 14) {
    fifths = -(keyCode - 7);
  }
  if (!shown && keyCode === 0) return undefined;
  return { fifths, isMinor, shown };
}

function readTimeSignature(r: PtbBinaryReader): PtbTimeSignature | undefined {
  const data = r.readUint32();
  const pulses = r.readUint8();
  void pulses;

  // PowerTab CTimeSignature bit layout:
  // bits 0..4 = beatsPerMeasure - 1 (or raw 1..32 when shifted in bits 24..28)
  // Support canonical PTB v1.7 layout:
  //   shown = (data & 0x80000000) !== 0
  //   commonTime = (data & 0x40000000) !== 0
  //   cutTime = (data & 0x20000000) !== 0
  //   beatsPerMeasure = ((data >> 24) & 0x1f) + 1
  //   beatAmount = 1 << ((data >> 21) & 0x07)
  const shown = (data & 0x80000000) !== 0;
  const commonTime = (data & 0x40000000) !== 0;
  const cutTime = (data & 0x20000000) !== 0;

  if (commonTime) {
    return { beatsPerMeasure: 4, beatAmount: 4, shown: true };
  }
  if (cutTime) {
    return { beatsPerMeasure: 2, beatAmount: 2, shown: true };
  }

  const beatsPerMeasure = ((data >>> 24) & 0x1f) + 1;
  const beatExp = (data >>> 21) & 0x07;
  const beatAmount = 1 << Math.min(5, beatExp);

  if (!shown) return undefined;
  return {
    beatsPerMeasure: Math.max(1, Math.min(32, beatsPerMeasure)),
    beatAmount: [1, 2, 4, 8, 16, 32].includes(beatAmount) ? beatAmount : 4,
    shown,
  };
}

function readRehearsalSign(r: PtbBinaryReader): PtbRehearsalSign | undefined {
  const letterCode = r.readUint8();
  const description = r.readMfcString().trim();
  if (letterCode === 0 && !description) return undefined;
  const letter =
    letterCode >= 32 && letterCode <= 126 ? String.fromCharCode(letterCode) : '';
  if (!letter && !description) return undefined;
  return { letter, description };
}

function readTuning(r: PtbBinaryReader): PtbTuning {
  const name = r.readMfcString().trim();
  const data = r.readUint8();
  const sharps = (data & 0x01) !== 0;
  // Bits 1..7 encode signed notation offset (-12..+12)
  const rawOffset = (data >> 1) & 0x7f;
  const musicNotationOffset = rawOffset >= 64 ? rawOffset - 128 : rawOffset;
  const stringCount = r.readUint8();
  if (stringCount < 1 || stringCount > 12) {
    throw new PtbCorruptError(`Invalid tuning string count: ${stringCount}`);
  }
  const notes: number[] = [];
  for (let i = 0; i < stringCount; i += 1) {
    notes.push(r.readUint8());
  }
  return { name, musicNotationOffset, sharps, notes };
}

function readGuitar(r: PtbBinaryReader): PtbGuitar {
  const number = r.readUint8();
  const description = r.readMfcString().trim();
  const preset = r.readUint8();
  const initialVolume = r.readUint8();
  const pan = r.readUint8();
  const reverb = r.readUint8();
  const chorus = r.readUint8();
  const tremolo = r.readUint8();
  const phaser = r.readUint8();
  const capo = r.readUint8();
  const tuning = readTuning(r);

  return {
    number,
    description: description || `Track ${number + 1}`,
    preset,
    initialVolume,
    pan,
    reverb,
    chorus,
    tremolo,
    phaser,
    capo: capo <= 15 ? capo : 0,
    tuning,
  };
}

function readHeader(r: PtbBinaryReader): PowerTabHeader {
  const fileTypeByte = r.readUint8();

  if (fileTypeByte === 0) {
    const contentType = r.readUint8();
    const title = r.readMfcString().trim();
    const artist = r.readMfcString().trim();
    const releaseType = r.readUint8();

    let album = '';
    if (releaseType === 0) {
      r.readUint8(); // audioReleaseType
      album = r.readMfcString().trim();
      r.readUint16(); // year
      r.readUint8(); // liveRecording
    } else if (releaseType === 1) {
      album = r.readMfcString().trim();
      r.readUint8(); // liveRecording
    } else if (releaseType === 2) {
      album = r.readMfcString().trim();
      r.readUint16(); // month
      r.readUint16(); // day
      r.readUint16(); // year
    }

    const authorType = r.readUint8();
    let author = '';
    if (authorType === 0) {
      const composer = r.readMfcString().trim();
      const lyricist = r.readMfcString().trim();
      author = composer || lyricist;
    }

    const arranger = r.readMfcString().trim();
    r.readMfcString(); // guitarTranscriber
    r.readMfcString(); // bassTranscriber
    const copyright = r.readMfcString().trim();
    const lyrics = r.readMfcString().trim();
    const guitarNotes = r.readMfcString().trim();
    const bassNotes = r.readMfcString().trim();

    return {
      fileType: 'song',
      contentType,
      title,
      artist,
      album,
      author,
      arranger,
      copyright,
      lyrics,
      guitarNotes,
      bassNotes,
    };
  }

  if (fileTypeByte === 1) {
    const title = r.readMfcString().trim();
    const subtitle = r.readMfcString().trim();
    r.readUint16(); // musicStyle
    r.readUint8(); // level
    const author = r.readMfcString().trim();
    const notes = r.readMfcString().trim();
    const copyright = r.readMfcString().trim();

    return {
      fileType: 'lesson',
      contentType: 0,
      title,
      artist: author || subtitle,
      album: subtitle,
      author,
      arranger: '',
      copyright,
      lyrics: '',
      guitarNotes: notes,
      bassNotes: '',
    };
  }

  throw new PtbCorruptError(`Unsupported PowerTab file classification: ${fileTypeByte}`);
}

function readNote(r: PtbBinaryReader): PtbNote {
  const posByte = r.readUint8();
  const stringIndex = (posByte >> 5) & 0x07;
  const fret = posByte & 0x1f;
  const simpleData = r.readUint16();
  const complexCount = r.readUint8();

  const note: PtbNote = {
    stringIndex,
    fret,
    tied: (simpleData & 0x0001) !== 0,
    muted: (simpleData & 0x0002) !== 0,
    hammerOn: (simpleData & 0x0004) !== 0,
    pullOff: (simpleData & 0x0008) !== 0,
    naturalHarmonic: (simpleData & 0x0010) !== 0,
    ghostNote: (simpleData & 0x0020) !== 0,
    artificialHarmonic: false,
    tappedHarmonic: false,
    slideOut: 'none',
    slideIn: 'none',
  };

  for (let i = 0; i < complexCount; i += 1) {
    const symbol = r.readUint32();
    const symbolType = (symbol >>> 24) & 0xff;
    // PowerTab CNote complex symbol types:
    // 1 = Slide, 2 = Bend, 3 = Tapped Harmonic, 4 = Trill, 5 = Artificial Harmonic
    if (symbolType === 1) {
      const slideOutCode = symbol & 0x0f;
      const slideInCode = (symbol >>> 4) & 0x0f;
      if (slideOutCode === 1) note.slideOut = 'shift';
      else if (slideOutCode === 2) note.slideOut = 'legato';
      else if (slideOutCode === 3) note.slideOut = 'down';
      else if (slideOutCode === 4) note.slideOut = 'up';

      if (slideInCode === 1) note.slideIn = 'below';
      else if (slideInCode === 2) note.slideIn = 'above';
    } else if (symbolType === 2) {
      const bendTypeCode = (symbol >>> 16) & 0x0f;
      const quarterSteps = (symbol >>> 8) & 0xff; // 4 = full step (2 semitones), 2 = half step (1 semitone)
      note.bendSemitones = Math.max(0.5, quarterSteps / 2);
      if (bendTypeCode === 1) note.bendType = 'bend-and-release';
      else if (bendTypeCode === 2) note.bendType = 'pre-bend';
      else if (bendTypeCode === 3) note.bendType = 'pre-bend-and-release';
      else note.bendType = 'normal';
    } else if (symbolType === 3) {
      note.tappedHarmonic = true;
    } else if (symbolType === 4) {
      note.trill = true;
    } else if (symbolType === 5) {
      note.artificialHarmonic = true;
    }
  }

  return note;
}

function readPosition(r: PtbBinaryReader): PtbPosition {
  const position = r.readUint8();
  const beaming = r.readUint8();
  const data = r.readUint32();

  // Duration type encoded in bits 24..31 (1, 2, 4, 8, 16, 32, 64)
  const rawDuration = (data >>> 24) & 0xff;
  const durationType = [1, 2, 4, 8, 16, 32, 64].includes(rawDuration) ? rawDuration : 4;

  const dotted = (data & 0x00000001) !== 0;
  const doubleDotted = (data & 0x00000002) !== 0;
  const isRest = (data & 0x00000004) !== 0;
  const vibrato = (data & 0x00000008) !== 0;
  const wideVibrato = (data & 0x00000010) !== 0;
  const palmMute = (data & 0x00000040) !== 0;
  const staccato = (data & 0x00000100) !== 0;
  const accent = (data & 0x00000200) !== 0;
  const letRing = (data & 0x00000800) !== 0;
  const fermata = (data & 0x00001000) !== 0;

  let irregularGrouping: { played: number; over: number } | undefined;
  const played = (beaming >> 4) & 0x0f;
  const over = beaming & 0x0f;
  if (played > 1 && over > 1 && played !== over) {
    irregularGrouping = { played, over };
  }

  // Complex position symbols (volume swell, tremolo bar, multibar rest)
  const complexCount = r.readUint8();
  for (let i = 0; i < complexCount; i += 1) {
    r.readUint32();
  }

  const notes = r.readSectionArray(() => readNote(r));

  return {
    position,
    durationType,
    dotted,
    doubleDotted,
    isRest: isRest || notes.length === 0,
    irregularGrouping,
    palmMute,
    vibrato,
    wideVibrato,
    staccato,
    accent,
    letRing,
    fermata,
    notes,
  };
}

function readBarline(r: PtbBinaryReader): PtbBarline {
  const position = r.readUint8();
  const data = r.readUint8();
  const rawType = (data >> 5) & 0x07;
  const repeatCount = data & 0x1f;
  const keySignature = readKeySignature(r);
  const timeSignature = readTimeSignature(r);
  const rehearsalSign = readRehearsalSign(r);

  return {
    position,
    type: decodeBarlineType(rawType),
    repeatCount: repeatCount > 0 ? repeatCount : 2,
    ...(keySignature ? { keySignature } : {}),
    ...(timeSignature ? { timeSignature } : {}),
    ...(rehearsalSign ? { rehearsalSign } : {}),
  };
}

function readSystem(r: PtbBinaryReader): PtbSystem {
  r.skipMfcRect();
  const endBarData = r.readUint8();
  const endBarType = decodeBarlineType((endBarData >> 5) & 0x07);
  const endBarRepeatCount = (endBarData & 0x1f) || 2;
  r.readUint8(); // positionSpacing
  r.readUint8(); // rhythmSlashSpacing

  // 1. Directions
  r.readSectionArray(() => {
    r.readUint8(); // position
    const symbolCount = r.readUint8();
    for (let i = 0; i < symbolCount; i += 1) {
      r.readUint16();
    }
    return null;
  });

  // 2. Chord Texts
  const chordTexts = r.readSectionArray<PtbChordText>(() => {
    const position = r.readUint8();
    const chord = readChordName(r);
    return {
      position,
      ...chord,
    };
  });

  // 3. Rhythm Slashes
  r.readSectionArray(() => {
    r.readUint8(); // position
    r.readUint8(); // beaming
    r.readUint32(); // data
    return null;
  });

  // 4. Staves
  const staves = r.readSectionArray<PtbStaff>(() => {
    const data = r.readUint8();
    const clef: 'treble' | 'bass' = (data & 0x01) === 1 ? 'bass' : 'treble';
    r.readUint8(); // tabStaffFretSpacing
    r.readUint8(); // standardNotationSize
    r.readUint8(); // symbolSpacing
    const highVoice = r.readSectionArray(() => readPosition(r));
    const lowVoice = r.readSectionArray(() => readPosition(r));
    return {
      clef,
      voices: [highVoice, lowVoice],
    };
  });

  // 5. Barlines
  const barlines = r.readSectionArray(() => readBarline(r));

  return {
    endBarType,
    endBarRepeatCount,
    chordTexts,
    staves,
    barlines,
  };
}

function readScoreSection(
  r: PtbBinaryReader,
  sectionKind: 'guitar' | 'bass',
): PowerTabScoreSection {
  // 1. Guitars
  const guitars = r.readSectionArray(() => readGuitar(r));

  // 2. Chord Diagrams (skip cleanly)
  r.readSectionArray(() => {
    readChordName(r);
    r.readUint8(); // topFret
    const fretCount = r.readUint8();
    r.skip(fretCount);
    return null;
  });

  // 3. Floating Texts (skip cleanly)
  r.readSectionArray(() => {
    r.readMfcString(); // text
    r.skipMfcRect();
    r.readUint8(); // flags
    r.skipFontSetting();
    return null;
  });

  // 4. Guitar-Ins
  const guitarIns = r.readSectionArray<PtbGuitarIn>(() => {
    const system = r.readUint16();
    const staff = r.readUint8();
    const position = r.readUint8();
    const staffGuitars = r.readUint8();
    const rhythmSlashGuitars = r.readUint8();
    return { system, staff, position, staffGuitars, rhythmSlashGuitars };
  });

  // 5. Tempo Markers
  const tempoMarkers = r.readSectionArray<PtbTempoMarker>(() => {
    const system = r.readUint16();
    const position = r.readUint8();
    const data = r.readUint32();
    const description = r.readMfcString().trim();
    const beatsPerMinute = data & 0xffff;
    const beatType = (data >>> 16) & 0x0f;
    const tripletFeel = (data >>> 20) & 0x0f;
    return {
      system,
      position,
      beatsPerMinute: beatsPerMinute >= 30 && beatsPerMinute <= 300 ? beatsPerMinute : 120,
      beatType,
      tripletFeel,
      description,
    };
  });

  // 6. Dynamics (skip cleanly)
  r.readSectionArray(() => {
    r.readUint16(); // system
    r.readUint8(); // staff
    r.readUint8(); // position
    r.readUint16(); // data
    return null;
  });

  // 7. Alternate Endings
  const alternateEndings = r.readSectionArray<PtbAlternateEnding>(() => {
    const system = r.readUint16();
    const position = r.readUint8();
    const numbers = r.readUint16();
    return { system, position, numbers };
  });

  // 8. Systems
  const systems = r.readSectionArray(() => readSystem(r));

  return {
    sectionKind,
    guitars,
    guitarIns,
    tempoMarkers,
    alternateEndings,
    systems,
  };
}

export function hasPowerTabMagic(bytes: Uint8Array): boolean {
  return (
    bytes.byteLength >= 4 &&
    bytes[0] === 0x70 && // 'p'
    bytes[1] === 0x74 && // 't'
    bytes[2] === 0x61 && // 'a'
    bytes[3] === 0x62    // 'b'
  );
}

/**
 * Parses a PowerTab v1.7 (.ptb) binary buffer into a structured PowerTabDocument.
 * Cleanly rejects pre-1.7 files (version < 4) and malformed/truncated streams.
 */
export function parsePowerTabV17(data: Uint8Array): PowerTabParseResult {
  if (data.byteLength < 8) {
    return {
      ok: false,
      reason: 'corrupt',
      message: 'This file appears damaged or incomplete.',
    };
  }

  try {
    const reader = new PtbBinaryReader(data);
    const magic = reader.readAscii(4);
    if (magic !== PTB_MAGIC) {
      return {
        ok: false,
        reason: 'corrupt',
        message: 'This file is not a valid PowerTab score.',
      };
    }

    const version = reader.readUint16();
    if (version < PTB_VERSION_1_7) {
      return {
        ok: false,
        reason: 'pre-1.7',
        message: 'Only PowerTab 1.7 files are supported. You can still download the original file.',
      };
    }
    if (version > PTB_VERSION_1_7) {
      return {
        ok: false,
        reason: 'corrupt',
        message: 'Unsupported PowerTab file version. You can still download the original file.',
      };
    }

    const header = readHeader(reader);
    const guitarScore = readScoreSection(reader, 'guitar');

    // Bass score section may be empty or absent in minimal single-section files
    let bassScore: PowerTabScoreSection = {
      sectionKind: 'bass',
      guitars: [],
      guitarIns: [],
      tempoMarkers: [],
      alternateEndings: [],
      systems: [],
    };
    if (reader.remaining >= 16) {
      bassScore = readScoreSection(reader, 'bass');
    }

    const totalTracks = guitarScore.guitars.length + bassScore.guitars.length;
    const totalSystems = guitarScore.systems.length + bassScore.systems.length;
    if (totalTracks === 0 || totalSystems === 0) {
      return {
        ok: false,
        reason: 'corrupt',
        message: 'This PowerTab file contains no readable tracks or measures.',
      };
    }

    return {
      ok: true,
      document: {
        version,
        header,
        guitarScore,
        bassScore,
      },
    };
  } catch (err) {
    return {
      ok: false,
      reason: 'corrupt',
      message:
        err instanceof PtbCorruptError
          ? 'This file appears damaged or incomplete.'
          : 'Could not read this PowerTab file.',
    };
  }
}
