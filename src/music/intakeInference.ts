import {
  isChordsBlock,
  isLyricsBlock,
  isTabBlock,
  type CanonicalPitch,
  type SongBlock,
  type SongMetadata,
} from '../db/schema';
import {
  FLAT_CHROMATIC_SCALE,
  SHARP_CHROMATIC_SCALE,
  formatChordSymbol,
  normalizeKeyToCanonical,
  parseChordSymbol,
  parsePitchFromInput,
  pitchToSemitone,
  type ChordNotation,
  type ParsedChord,
} from './pitch';
import { parseChordPro } from './chordPro';

export interface ChordProDirectiveResult {
  title?: string;
  metadata: Partial<SongMetadata>;
  cleanedBody: string;
  foundAny: boolean;
}

export interface TabTuningDetectionResult {
  tuning: string;
  instrument: 'Guitar' | 'Bass';
  stringCount: number;
}

export interface HarmonyInferenceResult {
  key?: string;
  startingNote?: string;
  endingNote?: string;
}

const KNOWN_TUNINGS_BY_SEMITONES: ReadonlyArray<{
  semitones: readonly number[]; // high-to-low pitch classes
  label: string;
  instrument: 'Guitar' | 'Bass';
}> = [
  // 6-string guitar presets
  { semitones: [4, 11, 7, 2, 9, 4], label: 'E Std', instrument: 'Guitar' },
  { semitones: [3, 10, 6, 1, 8, 3], label: 'Eb', instrument: 'Guitar' },
  { semitones: [2, 9, 5, 0, 7, 2], label: 'D Std', instrument: 'Guitar' },
  { semitones: [4, 11, 7, 2, 9, 2], label: 'Drop D', instrument: 'Guitar' },
  { semitones: [3, 10, 6, 1, 8, 1], label: 'Drop C#', instrument: 'Guitar' },
  { semitones: [2, 9, 5, 0, 7, 0], label: 'Drop C', instrument: 'Guitar' },
  { semitones: [2, 9, 7, 2, 9, 2], label: 'DADGAD', instrument: 'Guitar' },
  { semitones: [2, 11, 7, 2, 7, 2], label: 'Open G', instrument: 'Guitar' },
  { semitones: [4, 11, 8, 4, 11, 4], label: 'Open E', instrument: 'Guitar' },
  { semitones: [2, 9, 6, 2, 9, 2], label: 'Open D', instrument: 'Guitar' },
  { semitones: [0, 7, 3, 10, 5, 0], label: 'C Std', instrument: 'Guitar' },
  { semitones: [1, 8, 4, 11, 6, 11], label: 'Drop B', instrument: 'Guitar' },
  // 7-string guitar
  { semitones: [4, 11, 7, 2, 9, 4, 11], label: '7-Str Std (BEADGBE)', instrument: 'Guitar' },
  { semitones: [4, 11, 7, 2, 9, 4, 9], label: '7-Str Drop A', instrument: 'Guitar' },
  // 4-string bass
  { semitones: [7, 2, 9, 4], label: 'E Std', instrument: 'Bass' },
  { semitones: [7, 2, 9, 2], label: 'Drop D', instrument: 'Bass' },
  { semitones: [6, 1, 8, 3], label: 'Eb', instrument: 'Bass' },
  { semitones: [5, 0, 7, 2], label: 'D Std', instrument: 'Bass' },
  { semitones: [5, 0, 7, 0], label: 'Drop C', instrument: 'Bass' },
  // 5-string bass
  { semitones: [7, 2, 9, 4, 11], label: '5-Str Std (BEADG)', instrument: 'Bass' },
  { semitones: [7, 2, 9, 4, 9], label: '5-Str Drop A', instrument: 'Bass' },
];

/**
 * Normalizes a tuning description or pitch list (e.g. "Eb Ab Db Gb Bb Eb", "Standard", "Drop D")
 * into Whipleash's clean preset label when recognized.
 */
export function normalizeTuningLabel(raw: string): string | undefined {
  const trimmed = raw.trim();
  if (!trimmed) return undefined;

  const lower = trimmed.toLowerCase();
  if (/^(?:e\s*)?std\b|^standard\b|e\s*standard/i.test(lower)) return 'E Std';
  if (/^(?:eb|d#|half[\s-]*step\s*down|1\/2\s*step\s*down|eb\s*std|eb\s*standard)$/i.test(lower)) {
    return 'Eb';
  }
  if (/^(?:d\s*std|d\s*standard|full[\s-]*step\s*down|whole[\s-]*step\s*down)$/i.test(lower)) {
    return 'D Std';
  }
  if (/^drop\s*d$/i.test(lower)) return 'Drop D';
  if (/^drop\s*(?:c#|db)$/i.test(lower)) return 'Drop C#';
  if (/^drop\s*c$/i.test(lower)) return 'Drop C';
  if (/^dadgad$/i.test(lower)) return 'DADGAD';
  if (/^open\s*g$/i.test(lower)) return 'Open G';

  // Try matching a low-to-high note sequence like "E A D G B E" or "Eb Ab Db Gb Bb Eb"
  const tokens = trimmed.split(/[\s,-]+/).filter(Boolean);
  if (tokens.length >= 4 && tokens.length <= 7) {
    const parsedLowToHigh: CanonicalPitch[] = [];
    for (const tok of tokens) {
      const pitch =
        parsePitchFromInput(tok, 'intl', { allowLowercase: true }) ??
        (tok.toUpperCase() === 'H' ? 'B' : null);
      if (!pitch) {
        parsedLowToHigh.length = 0;
        break;
      }
      parsedLowToHigh.push(pitch);
    }
    if (parsedLowToHigh.length === tokens.length) {
      const highToLowSemitones = parsedLowToHigh
        .slice()
        .reverse()
        .map((p) => pitchToSemitone(p));
      const matched = matchSemitonesToTuning(highToLowSemitones);
      if (matched) return matched.label;
      return parsedLowToHigh.join(' ');
    }
  }

  return trimmed.slice(0, 48);
}

export function matchSemitonesToTuning(
  highToLowSemitones: number[],
): { label: string; instrument: 'Guitar' | 'Bass' } | null {
  for (const preset of KNOWN_TUNINGS_BY_SEMITONES) {
    if (preset.semitones.length !== highToLowSemitones.length) continue;
    let allMatch = true;
    for (let i = 0; i < preset.semitones.length; i += 1) {
      if (((highToLowSemitones[i] % 12) + 12) % 12 !== preset.semitones[i]) {
        allMatch = false;
        break;
      }
    }
    if (allMatch) {
      return { label: preset.label, instrument: preset.instrument };
    }
  }
  return null;
}

/**
 * Formats MIDI string pitches (high-to-low, as exposed by alphaTab Staff.tuning)
 * into a concise tuning label matching Whipleash's TUNING_PRESETS when applicable.
 */
export function formatMidiTuning(highToLowMidi: number[]): {
  tuning: string;
  instrument: 'Guitar' | 'Bass';
} | null {
  if (highToLowMidi.length < 4 || highToLowMidi.length > 8) return null;
  const pitchClasses = highToLowMidi.map((m) => ((Math.round(m) % 12) + 12) % 12);
  const matched = matchSemitonesToTuning(pitchClasses);
  if (matched) {
    return { tuning: matched.label, instrument: matched.instrument };
  }
  const lowestMidi = Math.min(...highToLowMidi);
  const instrument: 'Guitar' | 'Bass' =
    highToLowMidi.length <= 5 && lowestMidi <= 36 ? 'Bass' : 'Guitar';
  const lowToHighNames = highToLowMidi
    .slice()
    .reverse()
    .map((m) => SHARP_CHROMATIC_SCALE[((Math.round(m) % 12) + 12) % 12]);
  return { tuning: lowToHighNames.join(' '), instrument };
}

/**
 * Parses ChordPro metadata directives (`{title:}`, `{artist:}`, `{key:}`, `{tempo:}`,
 * `{capo:}`, `{time:}`, `{tuning:}`) and strips them cleanly from the body while
 * preserving section/comment directives (`{c:}`, `{soc:}`, `{eoc:}`, etc.).
 */
export function parseChordProDirectives(
  rawText: string,
  notation: ChordNotation = 'intl',
): ChordProDirectiveResult {
  const lines = rawText.replace(/\r\n?/g, '\n').split('\n');
  const metadata: Partial<SongMetadata> = {};
  let title: string | undefined;
  let foundAny = false;
  const keptLines: string[] = [];

  for (const line of lines) {
    const trimmed = line.trim();
    const match = trimmed.match(/^\{([a-z_]+)\s*:\s*([^}]+)\}$/i);
    if (!match) {
      keptLines.push(line);
      continue;
    }

    const key = match[1].toLowerCase();
    const val = match[2].trim();
    if (!val) {
      keptLines.push(line);
      continue;
    }

    switch (key) {
      case 't':
      case 'title':
        title = val;
        foundAny = true;
        break;
      case 'a':
      case 'artist':
      case 'st':
      case 'subtitle':
        if (!metadata.artist) metadata.artist = val;
        foundAny = true;
        break;
      case 'key': {
        const effNotation: ChordNotation =
          notation === 'euro' || /^H(?:[mb#]|mi|in)?$/i.test(val) ? 'euro' : 'intl';
        const normalized = normalizeKeyToCanonical(val.replace(/mi$/i, 'm'), effNotation);
        if (normalized) {
          metadata.key = normalized;
          foundAny = true;
        }
        break;
      }
      case 'tempo':
      case 'bpm': {
        const num = Math.round(Number(val.replace(/[^\d.]/g, '')));
        if (Number.isFinite(num) && num >= 30 && num <= 300) {
          metadata.bpm = num;
          foundAny = true;
        }
        break;
      }
      case 'capo': {
        const num = Math.round(Number(val.replace(/[^\d]/g, '')));
        if (Number.isFinite(num) && num >= 0 && num <= 15) {
          metadata.capo = num;
          foundAny = true;
        }
        break;
      }
      case 'time': {
        const sig = val.match(/\b(\d{1,2}\/\d{1,2})\b/);
        if (sig) {
          metadata.timeSignature = sig[1];
          foundAny = true;
        }
        break;
      }
      case 'tuning': {
        const norm = normalizeTuningLabel(val);
        if (norm) {
          metadata.tuning = norm;
          foundAny = true;
        }
        break;
      }
      default:
        // Keep section/comment directives (`{c:}`, `{soc:}`, etc.) untouched
        keptLines.push(line);
        break;
    }
  }

  // Trim leading blank lines introduced by stripped directives
  while (keptLines.length > 0 && keptLines[0].trim() === '') {
    keptLines.shift();
  }

  return {
    title,
    metadata,
    cleanedBody: keptLines.join('\n'),
    foundAny,
  };
}

const TAB_STAFF_LINE_REGEX =
  /^\s*([A-Ga-gHh][#b♯♭]?)\s*\|[\s\-0-9hHpPbBrRsS/\\~xX^()*vVtT|+<>.,]{4,}/;

/**
 * Detects whether text contains a contiguous ASCII tablature staff (`>= 4` staff lines)
 * and extracts tuning + instrument from its leading string labels.
 */
export function detectTabTuningAndInstrument(
  tabText: string,
): TabTuningDetectionResult | null {
  const lines = tabText.replace(/\r\n?/g, '\n').split('\n');
  let run: string[] = [];

  const analyzeRun = (labels: string[]): TabTuningDetectionResult | null => {
    if (labels.length < 4 || labels.length > 7) return null;
    const hasEuroH = labels.some((l) => l.toUpperCase().startsWith('H'));
    const pitches: CanonicalPitch[] = [];
    for (const lbl of labels) {
      const p = parsePitchFromInput(lbl, hasEuroH ? 'euro' : 'intl', {
        allowLowercase: true,
      });
      if (!p) return null;
      pitches.push(p);
    }

    const semitones = pitches.map((p) => pitchToSemitone(p));
    const matched = matchSemitonesToTuning(semitones);
    if (matched) {
      return {
        tuning: matched.label,
        instrument: matched.instrument,
        stringCount: labels.length,
      };
    }

    const instrument: 'Guitar' | 'Bass' = labels.length <= 5 ? 'Bass' : 'Guitar';
    const lowToHigh = pitches.slice().reverse().join(' ');
    return {
      tuning: lowToHigh,
      instrument,
      stringCount: labels.length,
    };
  };

  for (const line of lines) {
    const match = line.match(TAB_STAFF_LINE_REGEX);
    if (match) {
      run.push(match[1]);
    } else {
      if (run.length >= 4) {
        const res = analyzeRun(run);
        if (res) return res;
      }
      run = [];
    }
  }
  if (run.length >= 4) {
    return analyzeRun(run);
  }
  return null;
}

export function countContiguousTabStaffLines(text: string): number {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  let best = 0;
  let current = 0;
  for (const line of lines) {
    if (TAB_STAFF_LINE_REGEX.test(line)) {
      current += 1;
      if (current > best) best = current;
    } else {
      current = 0;
    }
  }
  return best;
}

// ---------------------------------------------------------------------------
// Offline Diatonic Chord-to-Key + Starting/Ending Note Inference
// ---------------------------------------------------------------------------

type TriadQuality = 'maj' | 'min' | 'dim' | 'dom' | 'other';

function classifyChordQuality(suffix: string): TriadQuality {
  const s = suffix.trim();
  if (!s) return 'maj';
  if (/^(?:dim|o|°|m7b5|ø)/i.test(s)) return 'dim';
  if (/^(?:m(?!aj)|min|-)/i.test(s)) return 'min';
  if (/^(?:7|9|11|13)(?!maj)/i.test(s)) return 'dom';
  if (/^(?:maj|M|6|add|sus|5|2|aug|\+)/i.test(s)) return 'maj';
  return 'other';
}

// Major diatonic intervals from tonic: I(0,maj), ii(2,min), iii(4,min), IV(5,maj), V(7,maj/dom), vi(9,min), vii°(11,dim)
const MAJOR_DIATONIC_MAP: ReadonlyMap<number, readonly TriadQuality[]> = new Map([
  [0, ['maj', 'dom']],
  [2, ['min']],
  [4, ['min']],
  [5, ['maj']],
  [7, ['maj', 'dom']],
  [9, ['min']],
  [11, ['dim']],
]);

// Natural + Harmonic minor diatonic intervals: i(0,min), ii°(2,dim), bIII(3,maj), iv(5,min), v(7,min)/V(7,maj/dom), bVI(8,maj), bVII(10,maj)
const MINOR_DIATONIC_MAP: ReadonlyMap<number, readonly TriadQuality[]> = new Map([
  [0, ['min']],
  [2, ['dim']],
  [3, ['maj']],
  [5, ['min']],
  [7, ['min', 'maj', 'dom']],
  [8, ['maj']],
  [10, ['maj']],
]);

const FLAT_MAJOR_PC = new Set([5, 10, 3, 8, 1, 6]); // F, Bb, Eb, Ab, Db, Gb
const FLAT_MINOR_PC = new Set([2, 7, 0, 5, 10, 3]); // Dm, Gm, Cm, Fm, Bbm, Ebm

/**
 * Scores all 12 major and 12 minor keys against a sequence of canonical chords
 * and returns a confident canonical Key (`B`/`Bb`) plus first/last chord suggestions
 * for `startingNote` and `endingNote`.
 */
export function inferHarmonyMetadata(chords: ParsedChord[]): HarmonyInferenceResult {
  if (chords.length === 0) return {};

  const firstChord = formatChordSymbol(chords[0].root, chords[0].suffix, chords[0].bass, 'intl');
  const lastChord = formatChordSymbol(
    chords[chords.length - 1].root,
    chords[chords.length - 1].suffix,
    chords[chords.length - 1].bass,
    'intl',
  );

  const distinctRoots = new Set(chords.map((c) => `${c.root}${classifyChordQuality(c.suffix)}`));
  if (chords.length < 3 || distinctRoots.size < 2) {
    return {
      startingNote: firstChord,
      ...(chords.length >= 2 ? { endingNote: lastChord } : {}),
    };
  }

  let bestKey: string | undefined;
  let bestScore = -Infinity;
  let bestFitRatio = 0;

  const firstPc = pitchToSemitone(chords[0].root);
  const firstQual = classifyChordQuality(chords[0].suffix);
  const lastPc = pitchToSemitone(chords[chords.length - 1].root);
  const lastQual = classifyChordQuality(chords[chords.length - 1].suffix);

  for (let tonic = 0; tonic < 12; tonic += 1) {
    for (const mode of ['major', 'minor'] as const) {
      const table = mode === 'major' ? MAJOR_DIATONIC_MAP : MINOR_DIATONIC_MAP;
      let score = 0;
      let diatonicHits = 0;

      for (let i = 0; i < chords.length; i += 1) {
        const pc = pitchToSemitone(chords[i].root);
        const interval = (pc - tonic + 12) % 12;
        const qual = classifyChordQuality(chords[i].suffix);
        const allowed = table.get(interval);

        if (allowed && allowed.includes(qual)) {
          diatonicHits += 1;
          score += interval === 0 ? 2.2 : interval === 7 || interval === 5 ? 1.5 : 1.1;
        } else if (allowed && qual === 'other') {
          diatonicHits += 0.5;
          score += 0.4;
        } else if (mode === 'major' && interval === 10 && qual === 'maj') {
          // Common rock borrowed bVII chord
          diatonicHits += 0.5;
          score += 0.3;
        } else {
          score -= 1.2;
        }

        // Cadence bonus: V -> I / V7 -> i / IV -> I / bVII -> i
        if (i > 0) {
          const prevInterval = (pitchToSemitone(chords[i - 1].root) - tonic + 12) % 12;
          if (interval === 0 && (prevInterval === 7 || (mode === 'minor' && prevInterval === 10))) {
            score += 1.4;
          } else if (interval === 0 && prevInterval === 5) {
            score += 0.7;
          }
        }
      }

      // Tonic anchor bonuses on first and last chord
      const tonicQual: TriadQuality = mode === 'major' ? 'maj' : 'min';
      if (firstPc === tonic && firstQual === tonicQual) {
        score += 2.0;
      }
      if (lastPc === tonic && lastQual === tonicQual) {
        score += 2.6;
      }

      const fitRatio = diatonicHits / chords.length;
      if (score > bestScore) {
        bestScore = score;
        bestFitRatio = fitRatio;
        const useFlats = mode === 'major' ? FLAT_MAJOR_PC.has(tonic) : FLAT_MINOR_PC.has(tonic);
        const rootName = useFlats ? FLAT_CHROMATIC_SCALE[tonic] : SHARP_CHROMATIC_SCALE[tonic];
        bestKey = mode === 'minor' ? `${rootName}m` : rootName;
      }
    }
  }

  return {
    ...(bestKey && bestFitRatio >= 0.7 ? { key: bestKey } : {}),
    startingNote: firstChord,
    endingNote: lastChord,
  };
}

/**
 * Collects canonical chords and tab tuning hints from a song's current blocks
 * so SongPage can offer quiet opt-in suggestions for blank metadata fields.
 */
export function inferMetadataFromSongBlocks(blocks: SongBlock[]): Partial<SongMetadata> {
  const chords: ParsedChord[] = [];
  let detectedTab: TabTuningDetectionResult | null = null;

  for (const block of blocks) {
    if (isChordsBlock(block)) {
      for (const sec of block.sections) {
        for (const item of sec.items) {
          if (item.kind === 'chord') {
            chords.push({
              root: item.root,
              suffix: item.suffix,
              ...(item.bass ? { bass: item.bass } : {}),
            });
          }
        }
      }
    } else if (isLyricsBlock(block) && block.content.trim()) {
      const parsed = parseChordPro(block.content);
      for (const line of parsed) {
        if (line.kind === 'chords-only') {
          for (const c of line.chords) {
            if (c.chord) chords.push(c.chord);
          }
        } else if (line.kind === 'lyric') {
          for (const run of line.runs) {
            if (run.chord) chords.push(run.chord);
          }
        }
      }
    } else if (isTabBlock(block) && !detectedTab && block.content.trim()) {
      detectedTab = detectTabTuningAndInstrument(block.content);
    }
  }

  const out: Partial<SongMetadata> = {};
  if (chords.length > 0) {
    const harmony = inferHarmonyMetadata(chords);
    if (harmony.key) out.key = harmony.key;
    if (harmony.startingNote) out.startingNote = harmony.startingNote;
    if (harmony.endingNote) out.endingNote = harmony.endingNote;
  }
  if (detectedTab) {
    out.tuning = detectedTab.tuning;
    out.instrument = detectedTab.instrument;
  }

  return out;
}

/**
 * Parses a raw chord token while tolerating Czech `mi` minor spelling (e.g. `Ami` -> `Am`, `Hmi` -> `Bm`).
 */
export function parseChordTokenNormalized(
  raw: string,
  notation: ChordNotation,
): ParsedChord | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const cleaned = trimmed.replace(/^([A-Ga-gHh][#b♯♭]?)mi(?=$|\d|\/)/, '$1m');
  return parseChordSymbol(cleaned, notation);
}
