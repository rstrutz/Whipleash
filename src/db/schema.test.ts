import { describe, expect, it } from 'vitest';
import {
  isAudioBlock,
  isChordsBlock,
  isFileBlock,
  isKnownSongBlock,
  isLyricsBlock,
  isMediaBlock,
  isNotesBlock,
  isPdfBlock,
  isScoreBlock,
  isTabBlock,
  isTextContentBlock,
  isUnknownSongBlock,
  isYoutubeBlock,
  KNOWN_SONG_BLOCK_TYPES,
  SUPPORTED_SCHEMA_VERSION,
  type AudioBlock,
  type ChordsBlock,
  type FileBlock,
  type KnownSongBlock,
  type LyricsBlock,
  type NotesBlock,
  type PdfBlock,
  type ScoreBlock,
  type SongBlock,
  type TabBlock,
  type UnknownSongBlock,
  type YoutubeBlock,
} from './schema';
import { SyncValidationError } from '../sync/errors';
import { validateSongBlock } from '../sync/validators';

const SAMPLE_LYRICS: LyricsBlock = {
  id: 'b-lyrics',
  title: 'Verse 1',
  type: 'lyrics',
  content: 'Hello darkness my old friend',
};

const SAMPLE_NOTES: NotesBlock = {
  id: 'b-notes',
  title: 'Amp Cues',
  type: 'notes',
  content: 'Kick on fuzz at bar 17',
};

const SAMPLE_CHORDS: ChordsBlock = {
  id: 'b-chords',
  title: 'Chorus Progression',
  type: 'chords',
  sections: [
    {
      id: 'sec-1',
      label: 'Chorus',
      repeat: 2,
      items: [
        { kind: 'chord', id: 'c1', root: 'A', suffix: 'm' },
        { kind: 'bar', id: 'c2' },
        { kind: 'chord', id: 'c3', root: 'F', suffix: 'maj7', bass: 'C' },
        { kind: 'nc', id: 'c4' },
        { kind: 'repeat', id: 'c5' },
        { kind: 'break', id: 'c6' },
      ],
    },
  ],
};

const SAMPLE_TAB: TabBlock = {
  id: 'b-tab',
  title: 'Main Riff',
  type: 'tab',
  content: 'e|--0--3--5--|',
};

const SAMPLE_SCORE: ScoreBlock = {
  id: 'b-score',
  title: 'Full Guitar Pro',
  type: 'score',
  mediaId: 'm-score',
  fileName: 'riff.gp',
  defaultTrackIndex: 0,
};

const SAMPLE_PDF: PdfBlock = {
  id: 'b-pdf',
  title: 'Lead Sheet',
  type: 'pdf',
  mediaId: 'm-pdf',
  fileName: 'chart.pdf',
};

const SAMPLE_AUDIO: AudioBlock = {
  id: 'b-audio',
  title: 'Backing Track',
  type: 'audio',
  mediaId: 'm-audio',
  fileName: 'backing.m4a',
  mimeType: 'audio/mp4',
  loops: [{ id: 'l1', label: 'Solo', start: 42.5, end: 68.0 }],
};

const SAMPLE_YOUTUBE: YoutubeBlock = {
  id: 'b-yt',
  title: 'Live Performance',
  type: 'youtube',
  url: 'https://youtu.be/dQw4w9WgXcQ?t=45s',
  startSeconds: 45,
};

const SAMPLE_FILE: FileBlock = {
  id: 'b-file',
  title: 'Pedalboard Photo',
  type: 'file',
  mediaId: 'm-file',
  fileName: 'board.png',
  mimeType: 'image/png',
};

const SAMPLE_UNKNOWN: UnknownSongBlock = {
  id: 'b-future',
  title: 'MIDI Clock Cue',
  type: 'midi-timeline',
  __unknownRaw: true,
  tempoMap: [{ bar: 1, bpm: 128 }],
  extraFlag: true,
};

const ALL_KNOWN_BLOCKS: KnownSongBlock[] = [
  SAMPLE_LYRICS,
  SAMPLE_NOTES,
  SAMPLE_CHORDS,
  SAMPLE_TAB,
  SAMPLE_SCORE,
  SAMPLE_PDF,
  SAMPLE_AUDIO,
  SAMPLE_YOUTUBE,
  SAMPLE_FILE,
];

const ALL_BLOCKS: SongBlock[] = [...ALL_KNOWN_BLOCKS, SAMPLE_UNKNOWN];

describe('V2 SongBlock schema & type guards', () => {
  it('locks SUPPORTED_SCHEMA_VERSION to 2 and declares all 9 known variants', () => {
    expect(SUPPORTED_SCHEMA_VERSION).toBe(2);
    expect(KNOWN_SONG_BLOCK_TYPES).toEqual([
      'lyrics',
      'notes',
      'chords',
      'tab',
      'score',
      'pdf',
      'audio',
      'youtube',
      'file',
    ]);
  });

  it('accurately narrows each of the 9 known SongBlock variants exclusively', () => {
    const guardMatrix: Array<{
      expectedId: string;
      guard: (b: SongBlock) => boolean;
    }> = [
      { expectedId: SAMPLE_LYRICS.id, guard: isLyricsBlock },
      { expectedId: SAMPLE_NOTES.id, guard: isNotesBlock },
      { expectedId: SAMPLE_CHORDS.id, guard: isChordsBlock },
      { expectedId: SAMPLE_TAB.id, guard: isTabBlock },
      { expectedId: SAMPLE_SCORE.id, guard: isScoreBlock },
      { expectedId: SAMPLE_PDF.id, guard: isPdfBlock },
      { expectedId: SAMPLE_AUDIO.id, guard: isAudioBlock },
      { expectedId: SAMPLE_YOUTUBE.id, guard: isYoutubeBlock },
      { expectedId: SAMPLE_FILE.id, guard: isFileBlock },
    ];

    for (const { expectedId, guard } of guardMatrix) {
      const matchedIds = ALL_BLOCKS.filter(guard).map((b) => b.id);
      expect(matchedIds).toEqual([expectedId]);
    }
  });

  it('classifies text-content blocks, media blocks, known blocks, and UnknownSongBlock accurately', () => {
    expect(ALL_BLOCKS.filter(isTextContentBlock).map((b) => b.type)).toEqual([
      'lyrics',
      'notes',
      'tab',
    ]);
    expect(ALL_BLOCKS.filter(isMediaBlock).map((b) => b.type)).toEqual([
      'score',
      'pdf',
      'audio',
      'file',
    ]);
    expect(ALL_BLOCKS.filter(isKnownSongBlock)).toHaveLength(9);
    expect(ALL_BLOCKS.filter(isUnknownSongBlock)).toEqual([SAMPLE_UNKNOWN]);
  });

  it('validates all 9 known blocks and preserves future UnknownSongBlock payloads losslessly', () => {
    for (const block of ALL_KNOWN_BLOCKS) {
      const parsed = validateSongBlock(structuredClone(block));
      expect(parsed).toEqual(block);
      expect(isKnownSongBlock(parsed)).toBe(true);
    }

    const futureRaw = {
      id: 'b-v3-stem',
      title: 'Drum Stem Mixer',
      type: 'stem-mixer',
      stems: ['kick', 'snare', 'oh'],
      gainDb: -3.5,
      nested: { muted: false },
    };

    const parsedUnknown = validateSongBlock(futureRaw);
    expect(isUnknownSongBlock(parsedUnknown)).toBe(true);
    expect(parsedUnknown).toEqual({
      ...futureRaw,
      __unknownRaw: true,
    });
  });

  it('keeps __unknownRaw blocks isolated even if their type collides with a known name', () => {
    const collidingUnknown: SongBlock = {
      id: 'b-collide',
      title: 'Future Lyrics v3',
      type: 'lyrics',
      __unknownRaw: true,
      customPayload: { version: 3 },
    };

    expect(isUnknownSongBlock(collidingUnknown)).toBe(true);
    expect(isKnownSongBlock(collidingUnknown)).toBe(false);
    expect(isLyricsBlock(collidingUnknown)).toBe(false);

    const reparsed = validateSongBlock(collidingUnknown);
    expect(reparsed).toEqual(collidingUnknown);
  });

  it('throws SyncValidationError for malformed non-object or missing-identity inputs', () => {
    expect(() => validateSongBlock(null)).toThrow(SyncValidationError);
    expect(() => validateSongBlock('lyrics')).toThrow(SyncValidationError);
    expect(() => validateSongBlock([])).toThrow(SyncValidationError);
    expect(() => validateSongBlock({ type: 'lyrics', content: 'no id' })).toThrow(
      SyncValidationError,
    );
    expect(() => validateSongBlock({ id: 'b1', content: 'no type' })).toThrow(SyncValidationError);
    expect(() => validateSongBlock({ id: 'b2', type: 'youtube' })).toThrow(SyncValidationError);
  });
});
