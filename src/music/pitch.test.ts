import { describe, expect, it } from 'vitest';
import type { ChordSection } from '../db/schema';
import {
  formatChordSymbol,
  formatKeyForDisplay,
  formatPitchForNotation,
  parseChordSymbol,
  parsePitchFromInput,
  shouldPreferFlatsForKey,
  transposeChordSections,
  transposeKeyString,
  transposePitch,
} from './pitch';

describe('pitch & chord engine (canonical B/Bb <-> euro H/B)', () => {
  it('converts canonical pitches cleanly at the intl/euro display boundary', () => {
    expect(formatPitchForNotation('B', 'intl')).toBe('B');
    expect(formatPitchForNotation('Bb', 'intl')).toBe('Bb');
    expect(formatPitchForNotation('B', 'euro')).toBe('H');
    expect(formatPitchForNotation('Bb', 'euro')).toBe('B');
    expect(formatPitchForNotation('F#', 'euro')).toBe('F#');
    expect(formatPitchForNotation('Eb', 'euro')).toBe('Eb');
  });

  it('parses intl and euro pitch inputs into canonical Anglo-American spelling', () => {
    expect(parsePitchFromInput('B', 'intl')).toBe('B');
    expect(parsePitchFromInput('Bb', 'intl')).toBe('Bb');
    expect(parsePitchFromInput('H', 'intl')).toBeNull();

    expect(parsePitchFromInput('H', 'euro')).toBe('B');
    expect(parsePitchFromInput('B', 'euro')).toBe('Bb');
    expect(parsePitchFromInput('Hb', 'euro')).toBe('Bb');
    expect(parsePitchFromInput('H#', 'euro')).toBe('C');

    // Enharmonic normalization & Unicode accidentals
    expect(parsePitchFromInput('F♯', 'intl')).toBe('F#');
    expect(parsePitchFromInput('E♭', 'intl')).toBe('Eb');
    expect(parsePitchFromInput('Cb', 'intl')).toBe('B');
    expect(parsePitchFromInput('E#', 'intl')).toBe('F');
    expect(parsePitchFromInput('Fb', 'intl')).toBe('E');
    expect(parsePitchFromInput('B#', 'intl')).toBe('C');
  });

  it('parses complex chord symbols, suffixes, and slash chords while rejecting English words', () => {
    expect(parseChordSymbol('Dm7')).toEqual({ root: 'D', suffix: 'm7' });
    expect(parseChordSymbol('F#m7b5/C#')).toEqual({
      root: 'F#',
      suffix: 'm7b5',
      bass: 'C#',
    });
    expect(parseChordSymbol('Bbmaj7/D')).toEqual({
      root: 'Bb',
      suffix: 'maj7',
      bass: 'D',
    });
    expect(parseChordSymbol('C6/9')).toEqual({ root: 'C', suffix: '6/9' });
    expect(parseChordSymbol('G7sus4')).toEqual({ root: 'G', suffix: '7sus4' });
    expect(parseChordSymbol('E7(#9)')).toEqual({ root: 'E', suffix: '7(#9)' });

    // Euro input normalization to canonical B/Bb
    expect(parseChordSymbol('Hm7/F#', 'euro')).toEqual({
      root: 'B',
      suffix: 'm7',
      bass: 'F#',
    });
    expect(parseChordSymbol('Bmaj7/D', 'euro')).toEqual({
      root: 'Bb',
      suffix: 'maj7',
      bass: 'D',
    });

    // Reject ordinary English words
    expect(parseChordSymbol('Hold')).toBeNull();
    expect(parseChordSymbol('Fade')).toBeNull();
    expect(parseChordSymbol('Bridge')).toBeNull();
    expect(parseChordSymbol('Verse')).toBeNull();
    expect(parseChordSymbol('Be')).toBeNull();
    expect(parseChordSymbol('Dead')).toBeNull();
  });

  it('transposes pitches, slash chords, and sections accurately across octave wraparound', () => {
    expect(transposePitch('B', 1)).toBe('C');
    expect(transposePitch('C', -1)).toBe('B');
    expect(transposePitch('Bb', 2)).toBe('C');
    expect(transposePitch('F#', -1, true)).toBe('F');
    expect(transposePitch('D', 1, true)).toBe('Eb');
    expect(transposePitch('D', 1, false)).toBe('D#');

    const sections: ChordSection[] = [
      {
        id: 's1',
        label: 'Verse',
        repeat: 2,
        items: [
          { kind: 'chord', id: '1', root: 'D', suffix: 'm7' },
          { kind: 'bar', id: '2' },
          { kind: 'chord', id: '3', root: 'Bb', suffix: 'maj7', bass: 'F' },
          { kind: 'nc', id: '4' },
          { kind: 'chord', id: '5', root: 'A', suffix: '7' },
        ],
      },
    ];

    const up2 = transposeChordSections(sections, 2, false);
    expect(up2[0].items[0]).toEqual({ kind: 'chord', id: '1', root: 'E', suffix: 'm7' });
    expect(up2[0].items[1]).toEqual({ kind: 'bar', id: '2' });
    expect(up2[0].items[2]).toEqual({
      kind: 'chord',
      id: '3',
      root: 'C',
      suffix: 'maj7',
      bass: 'G',
    });
    expect(up2[0].items[4]).toEqual({ kind: 'chord', id: '5', root: 'B', suffix: '7' });

    // Format transposed B7 in euro mode -> H7 (while persisted root stays canonical 'B')
    const last = up2[0].items[4];
    expect(last.kind).toBe('chord');
    if (last.kind === 'chord') {
      expect(formatChordSymbol(last.root, last.suffix, last.bass, 'euro')).toBe('H7');
      expect(formatChordSymbol(last.root, last.suffix, last.bass, 'intl')).toBe('B7');
    }
  });

  it('transposes and formats song keys with musically idiomatic accidental spelling', () => {
    expect(shouldPreferFlatsForKey('Dm')).toBe(true);
    expect(shouldPreferFlatsForKey('Em')).toBe(false);
    expect(shouldPreferFlatsForKey('F')).toBe(true);
    expect(shouldPreferFlatsForKey('D')).toBe(false);

    expect(transposeKeyString('Dm', 2)).toBe('Em');
    expect(transposeKeyString('Am', 2)).toBe('Bm');
    expect(transposeKeyString('Am', 1)).toBe('Bbm');
    expect(formatKeyForDisplay('Am', 2, 'euro')).toBe('Hm');
    expect(formatKeyForDisplay('Am', 1, 'euro')).toBe('Bm');
  });
});
