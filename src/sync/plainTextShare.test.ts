import { describe, expect, it } from 'vitest';
import type { Song } from '../db/schema';
import { formatSongPlainTextBasic } from './plainTextShare';

function makeTestSong(): Song {
  return {
    id: 'song-1',
    folderId: null,
    title: 'Neon Overdrive',
    metadata: {
      artist: 'The Static Collective',
      tuning: 'Drop D',
      key: 'Dm',
      bpm: 124,
      startingNote: 'A4 (vocal)',
    },
    tags: ['rock'],
    blocks: [
      {
        id: 'b-chords',
        title: 'Progression',
        type: 'chords',
        sections: [
          {
            id: 'sec-1',
            label: 'Verse',
            repeat: 2,
            items: [
              { kind: 'chord', id: 'c1', root: 'D', suffix: 'm7' },
              { kind: 'bar', id: 'c2' },
              { kind: 'chord', id: 'c3', root: 'Bb', suffix: 'maj7' },
              { kind: 'bar', id: 'c4' },
              { kind: 'chord', id: 'c5', root: 'A', suffix: '7' },
            ],
          },
        ],
      },
      {
        id: 'b-lyrics',
        title: 'Lyrics',
        type: 'lyrics',
        content: '### Verse 1\n[Dm]Streetlights [Bb]humming in the **rain**',
      },
    ],
    localDirty: 0,
    updatedAt: 1700000000000,
    deletedAt: null,
  };
}

describe('formatSongPlainTextBasic (Phase 5 Transpose + Capo + H/B export)', () => {
  it('renders 2-line chord-over-lyric output honoring Transpose (+2) and Euro H/B notation', () => {
    const song = makeTestSong();
    const out = formatSongPlainTextBasic(song, {
      semitones: 2,
      capoFret: 0,
      notation: 'euro',
    });

    // Sounded key Dm + 2 = Em; startingNote A4 + 2 = B4 -> Euro H4
    expect(out).toContain('Key: Em');
    expect(out).toContain('Start: H4 (vocal)');
    // Chords: Dm7+2=Em7, Bbmaj7+2=Cmaj7, A7+2=B7 -> Euro H7
    expect(out).toContain('[Verse ×2]\nEm7 | Cmaj7 | H7');
    // Lyrics: 2-line chord-over-lyric
    expect(out).toContain('Em           C\nStreetlights humming in the rain');
  });

  it('honors non-destructive Capo Helper (shifts played shapes without lowering sounded Key/Starting Note)', () => {
    const song = makeTestSong();
    const out = formatSongPlainTextBasic(song, {
      semitones: 2,
      capoFret: 2,
      notation: 'intl',
    });

    // Sounded key is Em, Capo 2 -> Play Dm shapes; startingNote stays sounded B4
    expect(out).toContain('Key: Em');
    expect(out).toContain('Capo 2 (Play Dm shapes)');
    expect(out).toContain('Start: B4 (vocal)');
    // Played chord shapes shift by semitones - capoFret = 0 -> Dm7 | Bbmaj7 | A7
    expect(out).toContain('[Verse ×2]\nDm7 | Bbmaj7 | A7');
    expect(out).toContain('Dm           Bb\nStreetlights humming in the rain');
  });
});
