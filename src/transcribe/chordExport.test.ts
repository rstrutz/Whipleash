import { describe, expect, it } from 'vitest';
import { formatChordSymbol, transposeChordSections } from '../music/pitch';
import { validateSongBlock } from '../sync/validators';
import {
  buildChordsBlockSections,
  formatChordsForClipboard,
  hasDetectedChords,
} from './chordExport';
import type { DraftTabBar, DraftTabDocument } from './draftDocument';
import type { TranscribeInstrument } from './tunings';

function makeHarmonicDraft(
  bars: DraftTabBar[],
  instrument: TranscribeInstrument = 'guitar-6',
): DraftTabDocument {
  return {
    version: 1,
    title: 'Progression Test',
    instrument,
    tuningId: 'guitar-standard',
    tuningLabel: 'Standard',
    shortTuningLowToHigh: 'EADGBE',
    stringCount: 6,
    stringNotesHighToLow: ['E4', 'B3', 'G3', 'D3', 'A2', 'E2'],
    stringMidiHighToLow: [64, 59, 55, 50, 45, 40],
    asciiLabelsHighToLow: ['e', 'B', 'G', 'D', 'A', 'E'],
    capo: 0,
    bpm: 112,
    meter: '4/4',
    timingGrid: '1/16',
    usedTempoDrift: false,
    bars,
    totalNoteCount: 4,
  };
}

function makeBar(barIndex: number, chords?: Array<{ step: number; label: string }>, hasNote = true): DraftTabBar {
  return {
    barIndex,
    grid: '1/16',
    stepsPerBar: 16,
    events: hasNote
      ? [
          {
            id: `b${barIndex}-e0`,
            step: 0,
            durationSteps: 4,
            notes: [{ id: `b${barIndex}-n0`, midiPitch: 57, string: 3, fret: 2, confidence: 0.9 }],
          },
        ]
      : [],
    ...(chords ? { chords } : {}),
  };
}

describe('chordExport (ChordsBlock & Copy chords, 2B1)', () => {
  it('formats 4-bar phrases preserving 7ths, sus2/sus4, dim/aug, and slash-bass inversions', () => {
    const draft = makeHarmonicDraft([
      makeBar(0, [{ step: 0, label: 'Am7' }]),
      makeBar(1, [{ step: 0, label: 'Fmaj7' }]),
      makeBar(2, [{ step: 0, label: 'C/G' }]),
      makeBar(3, [{ step: 0, label: 'Gsus4' }]),
      makeBar(4, [{ step: 0, label: 'D/F#' }]),
      makeBar(5, [{ step: 0, label: 'Bdim' }]),
      makeBar(6, [{ step: 0, label: 'Bbaug' }]),
      makeBar(7, [{ step: 0, label: 'Esus2' }, { step: 8, label: 'E7' }]),
    ]);

    expect(hasDetectedChords(draft)).toBe(true);
    expect(formatChordsForClipboard(draft)).toBe(
      '| Am7 | Fmaj7 | C/G | Gsus4 |\n| D/F# | Bdim | Bbaug | Esus2 E7 |',
    );
  });

  it('builds native ChordsBlock sections with canonical B/Bb storage compatible with H/B notation and Transpose', () => {
    const draft = makeHarmonicDraft(
      [
        makeBar(0, [{ step: 0, label: 'Bm7' }]),
        makeBar(1), // held bar -> % repeat
        makeBar(2, [{ step: 0, label: 'Bbmaj7' }]),
        makeBar(3, [{ step: 0, label: 'D/F#' }]),
        makeBar(4, [{ step: 0, label: 'G7sus4' }]),
      ],
      'piano',
    );

    const sections = buildChordsBlockSections(draft);
    expect(sections).toHaveLength(1);
    const items = sections[0].items;

    // Validate through frozen V2 SongBlock validator
    const validated = validateSongBlock({
      id: 'blk-chords-1',
      type: 'chords',
      title: 'Chord Progression',
      sections,
      instruments: ['keys'],
    });
    expect(validated).not.toBeNull();
    expect(validated && validated.type).toBe('chords');

    // Canonical Anglo-American pitches ('B' and 'Bb') preserved
    const chordItems = items.filter((i) => i.kind === 'chord');
    expect(chordItems.map((c) => `${c.root}${c.suffix}${c.bass ? `/${c.bass}` : ''}`)).toEqual([
      'Bm7',
      'Bbmaj7',
      'D/F#',
      'G7sus4',
    ]);

    // Euro H/B display boundary renders B -> H and Bb -> B automatically
    expect(formatChordSymbol(chordItems[0].root, chordItems[0].suffix, chordItems[0].bass, 'euro')).toBe('Hm7');
    expect(formatChordSymbol(chordItems[1].root, chordItems[1].suffix, chordItems[1].bass, 'euro')).toBe('Bmaj7');

    // Repeat (%) and phrase break preserved
    expect(items.some((i) => i.kind === 'repeat')).toBe(true);
    expect(items.some((i) => i.kind === 'break')).toBe(true);

    // Song-Level Transpose (+2 semitones) shifts roots & slash-bass cleanly
    const transposed = transposeChordSections(sections, 2);
    const shiftedChords = transposed[0].items.filter((i) => i.kind === 'chord');
    expect(shiftedChords.map((c) => `${c.root}${c.suffix}${c.bass ? `/${c.bass}` : ''}`)).toEqual([
      'C#m7',
      'Cmaj7',
      'E/G#',
      'A7sus4',
    ]);
  });

  it('strictly excludes Drums and returns empty output when zero chords exist', () => {
    const drumDraft = makeHarmonicDraft(
      [makeBar(0, [{ step: 0, label: 'Am7' }])],
      'drums',
    );
    expect(hasDetectedChords(drumDraft)).toBe(false);
    expect(formatChordsForClipboard(drumDraft)).toBe('');
    expect(buildChordsBlockSections(drumDraft)).toEqual([]);

    const noChordGuitar = makeHarmonicDraft([makeBar(0), makeBar(1)], 'guitar-6');
    expect(hasDetectedChords(noChordGuitar)).toBe(false);
    expect(formatChordsForClipboard(noChordGuitar)).toBe('');
    expect(buildChordsBlockSections(noChordGuitar)).toEqual([]);
  });
});
