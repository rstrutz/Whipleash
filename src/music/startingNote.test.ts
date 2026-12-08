import { describe, expect, it } from 'vitest';
import {
  formatStartingNoteForDisplay,
  normalizeStartingNoteToCanonical,
  parseStartingNote,
  transposeStartingNote,
} from './startingNote';

describe('pitch-aware startingNote parser & transposer', () => {
  it('parses pitch-prefixed starting notes with and without octaves', () => {
    expect(parseStartingNote('F#4 (vocal)')).toEqual({
      pitch: 'F#',
      octave: 4,
      suffix: ' (vocal)',
    });
    expect(parseStartingNote('Bb3')).toEqual({
      pitch: 'Bb',
      octave: 3,
      suffix: '',
    });
    expect(parseStartingNote('D3 (low drop D)')).toEqual({
      pitch: 'D',
      octave: 3,
      suffix: ' (low drop D)',
    });
    expect(parseStartingNote('C# — intro synth')).toEqual({
      pitch: 'C#',
      octave: undefined,
      suffix: ' — intro synth',
    });
  });

  it('ignores non-pitch prose strings cleanly', () => {
    expect(parseStartingNote('Begin on drums')).toBeNull();
    expect(parseStartingNote('Humming drone')).toBeNull();
    expect(parseStartingNote('Acapella vocal')).toBeNull();
    expect(transposeStartingNote('Begin on drums', 3)).toBe('Begin on drums');
  });

  it('transposes pitch and wraps octaves across C boundary accurately', () => {
    expect(transposeStartingNote('B4 (vocal)', 1)).toBe('C5 (vocal)');
    expect(transposeStartingNote('C4 (vocal)', -1)).toBe('B3 (vocal)');
    expect(transposeStartingNote('F#4 (vocal)', 2, false)).toBe('G#4 (vocal)');
    expect(transposeStartingNote('F#4 (vocal)', 2, true)).toBe('Ab4 (vocal)');
    expect(transposeStartingNote('D3 (low drop D)', -2)).toBe('C3 (low drop D)');
    expect(transposeStartingNote('A (falsetto)', 2)).toBe('B (falsetto)');
  });

  it('applies intl/euro notation strictly at input and display boundaries', () => {
    expect(normalizeStartingNoteToCanonical('H4 (vocal)', 'euro')).toBe('B4 (vocal)');
    expect(normalizeStartingNoteToCanonical('B3 (vocal)', 'euro')).toBe('Bb3 (vocal)');

    expect(formatStartingNoteForDisplay('A4 (vocal)', 2, 'intl')).toBe('B4 (vocal)');
    expect(formatStartingNoteForDisplay('A4 (vocal)', 2, 'euro')).toBe('H4 (vocal)');
    expect(formatStartingNoteForDisplay('A4 (vocal)', 1, 'euro', true)).toBe('B4 (vocal)');
  });

  it('parses, transposes, and formats chord-prefixed note cues (e.g. endingNote) across intl and euro', () => {
    expect(parseStartingNote('Em (hold)')).toEqual({
      pitch: 'E',
      octave: undefined,
      chordSuffix: 'm',
      suffix: ' (hold)',
    });
    expect(transposeStartingNote('Em (hold)', 2)).toBe('F#m (hold)');
    expect(transposeStartingNote('D/F# (ring out)', 2)).toBe('E/G# (ring out)');
    expect(transposeStartingNote('Fade out', 3)).toBe('Fade out');
    expect(transposeStartingNote('End on snare', -2)).toBe('End on snare');

    expect(normalizeStartingNoteToCanonical('Hm (hold)', 'euro')).toBe('Bm (hold)');
    expect(normalizeStartingNoteToCanonical('Bm (hold)', 'euro')).toBe('Bbm (hold)');
    expect(formatStartingNoteForDisplay('Am (hold)', 2, 'intl')).toBe('Bm (hold)');
    expect(formatStartingNoteForDisplay('Am (hold)', 2, 'euro')).toBe('Hm (hold)');
    expect(formatStartingNoteForDisplay('Am (hold)', 1, 'euro', true)).toBe('Bm (hold)');
  });
});
