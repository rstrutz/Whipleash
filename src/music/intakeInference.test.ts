import { describe, expect, it } from 'vitest';
import type { ChordItem } from '../db/schema';
import {
  detectTabTuningAndInstrument,
  inferHarmonyMetadata,
  inferMetadataFromSongBlocks,
  normalizeTuningLabel,
  parseChordProDirectives,
  parseChordTokenNormalized,
} from './intakeInference';

function toChords(tokens: string[], notation: 'intl' | 'euro' = 'intl') {
  return tokens
    .map((t) => parseChordTokenNormalized(t, notation))
    .filter((c): c is NonNullable<typeof c> => c !== null);
}

describe('intakeInference (ChordPro directives, ASCII tab tuning, diatonic harmony)', () => {
  it('parses ChordPro directives and normalizes Czech H/B keys to canonical B/Bb', () => {
    const raw = [
      '{title: Podzimní Ráno}',
      '{artist: Acoustic Trio}',
      '{key: Hmi}',
      '{tempo: 98}',
      '{capo: 2}',
      '{time: 3/4}',
      '{tuning: Drop D}',
      '[Hm]Listí padá [G]dolů',
    ].join('\n');

    const res = parseChordProDirectives(raw, 'euro');
    expect(res.title).toBe('Podzimní Ráno');
    expect(res.metadata).toEqual({
      artist: 'Acoustic Trio',
      key: 'Bm',
      bpm: 98,
      capo: 2,
      timeSignature: '3/4',
      tuning: 'Drop D',
    });
    expect(res.cleanedBody).toBe('[Hm]Listí padá [G]dolů');
  });

  it('detects 6-string Drop D, 6-string Czech H-string E Std, and 4-string Bass ASCII tab headers', () => {
    const dropD = [
      'e|--0--2--3--|',
      'B|--3--3--3--|',
      'G|--2--2--0--|',
      'D|--0--0--0--|',
      'A|--0--0--2--|',
      'D|--0--0--0--|',
    ].join('\n');
    expect(detectTabTuningAndInstrument(dropD)).toMatchObject({
      tuning: 'Drop D',
      instrument: 'Guitar',
      stringCount: 6,
    });

    const czechStd = [
      'e|---0---|',
      'H|---1---|',
      'G|---0---|',
      'D|---2---|',
      'A|---3---|',
      'E|-------|',
    ].join('\n');
    expect(detectTabTuningAndInstrument(czechStd)).toMatchObject({
      tuning: 'E Std',
      instrument: 'Guitar',
      stringCount: 6,
    });

    const bassTab = [
      'G|---5---7---|',
      'D|---5---7---|',
      'A|---3---5---|',
      'E|-----------|',
    ].join('\n');
    expect(detectTabTuningAndInstrument(bassTab)).toMatchObject({
      tuning: 'E Std',
      instrument: 'Bass',
      stringCount: 4,
    });
  });

  it('infers diatonic Key, startingNote, and endingNote with canonical B/Bb storage and H/B input', () => {
    const minorInf = inferHarmonyMetadata(toChords(['Am', 'F', 'C', 'G', 'Am', 'Dm', 'E', 'Am'], 'intl'));
    expect(minorInf.key).toBe('Am');
    expect(minorInf.startingNote).toBe('Am');
    expect(minorInf.endingNote).toBe('Am');

    const czechInf = inferHarmonyMetadata(toChords(['Hm', 'G', 'D', 'A', 'Hm', 'Em', 'F#', 'Hm'], 'euro'));
    expect(czechInf.key).toBe('Bm');
    expect(czechInf.startingNote).toBe('Bm');
    expect(czechInf.endingNote).toBe('Bm');

    const bbInf = inferHarmonyMetadata(toChords(['B', 'Eb', 'F', 'Gm', 'B', 'Eb', 'F', 'B'], 'euro'));
    expect(bbInf.key).toBe('Bb');
    expect(bbInf.startingNote).toBe('Bb');
    expect(bbInf.endingNote).toBe('Bb');
  });

  it('normalizes tuning labels and aggregates inference across song blocks', () => {
    expect(normalizeTuningLabel('half-step down')).toBe('Eb');
    expect(normalizeTuningLabel('D A D G B E')).toBe('Drop D');

    const items: ChordItem[] = [
      { kind: 'chord', id: 'c1', root: 'D', suffix: 'm' },
      { kind: 'chord', id: 'c2', root: 'Bb', suffix: '' },
      { kind: 'chord', id: 'c3', root: 'C', suffix: '' },
      { kind: 'chord', id: 'c4', root: 'D', suffix: 'm' },
      { kind: 'chord', id: 'c5', root: 'F', suffix: '' },
      { kind: 'chord', id: 'c6', root: 'C', suffix: '' },
      { kind: 'chord', id: 'c7', root: 'D', suffix: 'm' },
    ];

    const inferred = inferMetadataFromSongBlocks([
      {
        id: 'b1',
        type: 'tab',
        title: '',
        content: 'e|-0-|\nB|-1-|\nG|-2-|\nD|-2-|\nA|-0-|\nD|-0-|',
      },
      {
        id: 'b2',
        type: 'chords',
        title: '',
        sections: [{ id: 's1', label: 'Verse', items }],
      },
    ]);
    expect(inferred.tuning).toBe('Drop D');
    expect(inferred.instrument).toBe('Guitar');
    expect(inferred.key).toBe('Dm');
    expect(inferred.startingNote).toBe('Dm');
    expect(inferred.endingNote).toBe('Dm');
  });
});
