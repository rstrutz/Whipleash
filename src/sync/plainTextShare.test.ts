import { describe, expect, it } from 'vitest';
import type { Setlist, Song } from '../db/schema';
import { formatSetlistPlainText, formatSongPlainTextBasic } from './plainTextShare';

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
      endingNote: 'Em (hold)',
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

    // Sounded key Dm + 2 = Em; startingNote A4 + 2 = B4 -> Euro H4; endingNote Em + 2 = F#m
    expect(out).toContain('Key: Em');
    expect(out).toContain('Start: H4 (vocal)');
    expect(out).toContain('End: F#m (hold)');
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

    // Sounded key is Em, Capo 2 -> Play Dm shapes; startingNote/endingNote stay sounded
    expect(out).toContain('Key: Em');
    expect(out).toContain('Capo 2 (Play Dm shapes)');
    expect(out).toContain('Start: B4 (vocal)');
    expect(out).toContain('End: F#m (hold)');
    // Played chord shapes shift by semitones - capoFret = 0 -> Dm7 | Bbmaj7 | A7
    expect(out).toContain('[Verse ×2]\nDm7 | Bbmaj7 | A7');
    expect(out).toContain('Dm           Bb\nStreetlights humming in the rain');
  });

  it('omits End: cleanly when endingNote is empty and formats Euro H/B ending chords', () => {
    const withoutEnding = makeTestSong();
    delete withoutEnding.metadata.endingNote;
    expect(formatSongPlainTextBasic(withoutEnding)).not.toContain('End:');

    const euroEnd = makeTestSong();
    euroEnd.metadata.endingNote = 'Am (hold)';
    const out = formatSongPlainTextBasic(euroEnd, {
      semitones: 2,
      notation: 'euro',
    });
    expect(out).toContain('End: Hm (hold)');
  });
});

describe('Phase 7 CI Module #9 — formatSetlistPlainText (English-Only Setlist Designer)', () => {
  const songA: Song = {
    id: 'song-a',
    folderId: null,
    title: 'Midnight Drive',
    metadata: {
      artist: 'The Static Collective',
      tuning: 'Drop D',
      key: 'Bm',
      capo: 2,
      bpm: 124,
      timeSignature: '4/4',
      duration: '3:45',
      startingNote: 'Bb4 (vocal)',
      endingNote: 'Bm (hold)',
      instrument: 'Electric Guitar',
    },
    tags: [],
    blocks: [],
    localDirty: 0,
    updatedAt: 1700000000000,
    deletedAt: null,
  };

  const songB: Song = {
    id: 'song-b',
    folderId: null,
    title: 'Glass Horizon',
    metadata: {
      artist: 'The Static Collective',
      tuning: 'E Std',
      key: 'Bbm',
      bpm: 96,
      duration: '4:15',
      startingNote: 'B3 (guitar)',
      endingNote: 'Bbm (fade)',
    },
    tags: [],
    blocks: [],
    localDirty: 0,
    updatedAt: 1700000000000,
    deletedAt: null,
  };

  const songNoDur: Song = {
    id: 'song-c',
    folderId: null,
    title: 'Soundcheck Jam',
    metadata: {
      tuning: 'E Std',
      key: 'E',
    },
    tags: [],
    blocks: [],
    localDirty: 0,
    updatedAt: 1700000000000,
    deletedAt: null,
  };

  const songMap = new Map<string, Song>([
    [songA.id, songA],
    [songB.id, songB],
    [songNoDur.id, songNoDur],
  ]);

  const setlist: Setlist = {
    id: 'sl-designer',
    name: 'Friday Club Gig',
    items: [
      { type: 'divider', id: 'd1', label: 'Set 1 — Electric' },
      { type: 'song', id: 'it-1', songId: songA.id, note: 'Count in 4 clicks' },
      { type: 'song', id: 'it-2', songId: songB.id, note: 'Quiet acoustic intro' },
      { type: 'divider', id: 'd2', label: 'Encore' },
      { type: 'song', id: 'it-3', songId: songA.id, note: 'Reprise double-time' },
    ],
    localDirty: 0,
    updatedAt: 1700000000000,
    deletedAt: null,
  };

  it('uses exact English defaults (length, counts, setDuration, dashes, notes = true; rest false)', () => {
    const out = formatSetlistPlainText(setlist, songMap);

    // 3 songs, 3:45 + 4:15 + 3:45 = 11:45 -> 12 min
    expect(out).toContain('Friday Club Gig (3 songs · 12 min)');
    // Verbatim divider with dashes & section count/duration
    expect(out).toContain('--- Set 1 — Electric (2 songs · 8 min) ---');
    expect(out).toContain('--- Encore (1 song · 4 min) ---');
    // Default song rows include length & note, NOT key/tuning/capo/bpm
    expect(out).toContain('1. Midnight Drive (3:45) — Count in 4 clicks');
    expect(out).toContain('2. Glass Horizon (4:15) — Quiet acoustic intro');
    expect(out).toContain('3. Midnight Drive (3:45) — Reprise double-time');
    expect(out).not.toContain('Capo 2');
    expect(out).not.toContain('Drop D');
    expect(out).not.toContain('124 BPM');
  });

  it('supports European H/B pitch spelling, Capo 2, Tuning switch, plain dividers without dashes, and missing duration honesty', () => {
    const setlistWithMissing: Setlist = {
      ...setlist,
      items: [
        ...setlist.items,
        { type: 'song', id: 'it-4', songId: songNoDur.id },
      ],
    };

    const out = formatSetlistPlainText(setlistWithMissing, songMap, {
      notation: 'euro',
      config: {
        dashes: false,
        key: true,
        tuning: true,
        capo: true,
        bpm: true,
        startingNote: true,
        endingNote: true,
        tuningSwitches: true,
      },
    });

    expect(out).toContain('Friday Club Gig (4 songs · 12 min, 1 song missing duration)');
    expect(out).toContain('\nSet 1 — Electric (2 songs · 8 min)\n');
    expect(out).not.toContain('--- Set 1');
    // Euro H/B: Bm -> Hm, Bb4 -> B4; Bbm -> Bm, B3 -> H3
    expect(out).toContain('Key Hm · Drop D · Capo 2 · 124 BPM · Start: B4 (vocal) · End: Hm (hold)');
    expect(out).toContain('[Tuning switch: Drop D → E Std]');
    expect(out).toContain('Key Bm · E Std · 96 BPM · Start: H3 (guitar) · End: Bm (fade)');
  });

  it('applies per-item field overrides independently across duplicate occurrences of the same song', () => {
    const out = formatSetlistPlainText(setlist, songMap, {
      notation: 'intl',
      config: {
        key: false,
        capo: false,
        notes: true,
      },
      itemOverrides: {
        'it-1': { key: true, capo: true },
        'it-3': { notes: false, length: false },
      },
    });

    // First occurrence (it-1) overrides key & capo ON
    expect(out).toContain('1. Midnight Drive (3:45 · Key Bm · Capo 2) — Count in 4 clicks');
    // Duplicate occurrence (it-3) overrides notes & length OFF
    expect(out).toContain('3. Midnight Drive');
    expect(out).not.toContain('Reprise double-time');
    expect(out).not.toContain('3. Midnight Drive (3:45');
  });

  it('handles singular 1 song English pluralization accurately', () => {
    const singleSetlist: Setlist = {
      id: 'sl-single',
      name: 'Solo Acoustic',
      items: [{ type: 'song', id: 'only-1', songId: songA.id }],
      localDirty: 0,
      updatedAt: 1700000000000,
      deletedAt: null,
    };

    const out = formatSetlistPlainText(singleSetlist, songMap);
    expect(out).toContain('Solo Acoustic (1 song · 4 min)');
  });

  it('shows latest song.title for renamed-then-binned songs when Deleted Songs is enabled', () => {
    const binnedRenamed: Song = {
      ...songB,
      id: 'song-binned',
      title: 'Glass Horizon (Renamed)',
      deletedAt: 1700001000000,
    };
    const extendedMap = new Map<string, Song>([
      ...songMap.entries(),
      [binnedRenamed.id, binnedRenamed],
    ]);
    const slWithBinned: Setlist = {
      ...setlist,
      items: [
        { type: 'song', id: 'it-1', songId: songA.id },
        {
          type: 'song',
          id: 'it-binned',
          songId: binnedRenamed.id,
          titleSnapshot: 'Stale Old Title',
        },
        {
          type: 'song',
          id: 'it-purged',
          songId: 'missing-purged-id',
          titleSnapshot: 'Purged Track',
        },
      ],
    };

    const out = formatSetlistPlainText(slWithBinned, extendedMap, {
      config: { deletedSongs: true },
    });

    expect(out).toContain('• Glass Horizon (Renamed) (Deleted)');
    expect(out).not.toContain('Stale Old Title');
    expect(out).toContain('• Purged Track (Deleted)');
  });

  it('honors custom drag-reordered fieldOrder including Artist and Note repositioning', () => {
    const out = formatSetlistPlainText(setlist, songMap, {
      config: {
        artist: true,
        tuning: true,
        key: true,
        length: true,
        notes: true,
        fieldOrder: [
          'notes',
          'tuning',
          'key',
          'artist',
          'length',
          'capo',
          'bpm',
          'timeSignature',
          'startingNote',
          'endingNote',
          'instrument',
        ],
      },
    });

    expect(out).toContain(
      '1. Midnight Drive (Count in 4 clicks · Drop D · Key Bm · The Static Collective · 3:45)',
    );
    expect(out).toContain(
      '2. Glass Horizon (Quiet acoustic intro · E Std · Key Bbm · The Static Collective · 4:15)',
    );
  });

  it('includes wall-clock timestamps, divider breaks, midnight rollover, and ~ estimates when wallClockTimes is enabled', () => {
    const timedSetlist: Setlist = {
      ...setlist,
      startTime: '23:55',
      items: [
        { type: 'divider', id: 'd1', label: 'Set 1' },
        { type: 'song', id: 'it-1', songId: songA.id, note: 'Count in 4 clicks' }, // 23:55 + 3:45 -> 23:58:45 (23:59)
        { type: 'song', id: 'it-miss', songId: songNoDur.id }, // 23:59 + 3:30 -> 00:02:15 (~00:02)
        { type: 'divider', id: 'd2', label: 'Encore', breakMinutes: 15 }, // +15m -> 00:17:15 (~00:17)
        { type: 'song', id: 'it-3', songId: songB.id }, // ~00:17 + 4:15 -> 00:21:30 (~00:22)
      ],
    };

    const withClock = formatSetlistPlainText(timedSetlist, songMap, {
      config: { wallClockTimes: true },
    });
    expect(withClock).toContain('Friday Club Gig (23:55–~00:22 · 3 songs · 8 min, 1 song missing duration)');
    expect(withClock).toContain('--- Set 1 (23:55–~00:02 · 2 songs · 4 min, 1 song missing duration) ---');
    expect(withClock).toContain('1. [23:55] Midnight Drive (3:45) — Count in 4 clicks');
    expect(withClock).toContain('2. [23:59] Soundcheck Jam');
    expect(withClock).toContain('--- Encore (15 min break · ~00:17–~00:22 · 1 song · 4 min) ---');
    expect(withClock).toContain('3. [~00:17] Glass Horizon (4:15)');

    const withoutClock = formatSetlistPlainText(timedSetlist, songMap, {
      config: { wallClockTimes: false },
    });
    expect(withoutClock).not.toContain('[23:55]');
    expect(withoutClock).not.toContain('23:55–~00:22');
    expect(withoutClock).toContain('15 min break');
  });
});
