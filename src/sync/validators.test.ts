import { describe, expect, it } from 'vitest';
import {
  ALLOWED_FOLDER_ICONS,
  SUPPORTED_SCHEMA_VERSION,
  isUnknownSongBlock,
  type AudioBlock,
  type ChordsBlock,
  type FileBlock,
  type Folder,
  type KnownSongBlock,
  type LyricsBlock,
  type NotesBlock,
  type PdfBlock,
  type ScoreBlock,
  type Setlist,
  type Song,
  type TabBlock,
  type UnknownSongBlock,
  type YoutubeBlock,
} from '../db/schema';
import { SyncSchemaTooNewError, SyncValidationError } from './errors';
import {
  serializeFoldersEnvelope,
  serializeSetlistsEnvelope,
  serializeSongEnvelope,
  normalizeBlockInstruments,
  toRemoteFolderDTO,
  toRemoteSetlistDTO,
  toRemoteSongDTO,
  validateFoldersEnvelope,
  validateSetlistsEnvelope,
  validateSongBlock,
  validateSongEnvelope,
} from './validators';

const ALL_9_KNOWN_BLOCKS: KnownSongBlock[] = [
  { id: 'b-lyrics', title: 'Verse 1', type: 'lyrics', content: 'Hello world' } satisfies LyricsBlock,
  { id: 'b-notes', title: 'Rig Notes', type: 'notes', content: 'Delay 420ms' } satisfies NotesBlock,
  {
    id: 'b-chords',
    title: 'Chorus',
    type: 'chords',
    sections: [
      {
        id: 'sec-1',
        label: 'Chorus',
        repeat: 4,
        items: [
          { kind: 'chord', id: 'c1', root: 'A', suffix: 'm7' },
          { kind: 'bar', id: 'c2' },
          { kind: 'chord', id: 'c3', root: 'F#', suffix: 'maj7', bass: 'C#' },
          { kind: 'nc', id: 'c4' },
          { kind: 'repeat', id: 'c5' },
          { kind: 'break', id: 'c6' },
        ],
      },
    ],
  } satisfies ChordsBlock,
  { id: 'b-tab', title: 'Intro Riff', type: 'tab', content: 'e|--0-3-5--|' } satisfies TabBlock,
  {
    id: 'b-score',
    title: 'Guitar Pro',
    type: 'score',
    mediaId: 'm-score',
    fileName: 'song.gp',
    defaultTrackIndex: 2,
  } satisfies ScoreBlock,
  {
    id: 'b-pdf',
    title: 'Lead Sheet',
    type: 'pdf',
    mediaId: 'm-pdf',
    fileName: 'chart.pdf',
  } satisfies PdfBlock,
  {
    id: 'b-audio',
    title: 'Backing Track',
    type: 'audio',
    mediaId: 'm-audio',
    fileName: 'track.m4a',
    mimeType: 'audio/mp4',
    loops: [{ id: 'l1', label: 'Solo', start: 12.3, end: 28.9 }],
  } satisfies AudioBlock,
  {
    id: 'b-yt',
    title: 'Live Clip',
    type: 'youtube',
    url: 'https://youtu.be/dQw4w9WgXcQ',
    startSeconds: 30,
  } satisfies YoutubeBlock,
  {
    id: 'b-file',
    title: 'Pedalboard',
    type: 'file',
    mediaId: 'm-file',
    fileName: 'board.png',
    mimeType: 'image/png',
  } satisfies FileBlock,
];

describe('V2 runtime validators & forward-compat shield (validators.ts)', () => {
  it('validates all 9 KnownSongBlock shapes and preserves unrecognized future blocks verbatim on read & write', () => {
    const futureRawBlock = {
      id: 'b-future-stem',
      title: 'Stem Mixer',
      type: 'stem-mixer',
      stems: [
        { name: 'Drums', gainDb: -2.5 },
        { name: 'Bass', gainDb: 0 },
      ],
      nestedFlag: { enabled: true },
    };

    const envelope = validateSongEnvelope({
      schemaVersion: SUPPORTED_SCHEMA_VERSION,
      song: {
        id: 'song-1',
        folderId: 'folder-1',
        previousFolderId: 'folder-old',
        title: 'All Nine Blocks',
        metadata: {
          artist: 'The Band',
          tuning: 'Drop D',
          key: 'Dm',
          bpm: 128,
          capo: 2,
          timeSignature: '4/4',
          instrument: 'Guitar',
          status: 'ready',
          duration: '4:05',
          startingNote: 'D4',
          endingNote: '  Dm (hold)  ',
        },
        blocks: [...ALL_9_KNOWN_BLOCKS, futureRawBlock],
        tags: ['live', 'opener'],
        coverMediaId: 'cover-1',
        isSample: false,
        updatedAt: 1_700_000_000_000,
        deletedAt: null,
        purgedAt: null,
      },
    });

    expect(envelope.schemaVersion).toBe(2);
    expect(envelope.song.blocks).toHaveLength(10);
    expect(envelope.song.blocks.slice(0, 9)).toEqual(ALL_9_KNOWN_BLOCKS);

    const unknownBlock = envelope.song.blocks[9];
    expect(isUnknownSongBlock(unknownBlock)).toBe(true);
    expect(unknownBlock).toEqual({
      ...futureRawBlock,
      __unknownRaw: true,
    } satisfies UnknownSongBlock);

    // Preserved verbatim on outgoing write serialization (never stripped)
    const serialized = serializeSongEnvelope({
      ...envelope.song,
      localDirty: 1,
    });
    expect(serialized.song.blocks[9]).toEqual({
      ...futureRawBlock,
      __unknownRaw: true,
    });
    expect(serialized.song.previousFolderId).toBe('folder-old');
    expect(serialized.song.coverMediaId).toBe('cover-1');
    expect(serialized.song.purgedAt).toBeNull();
    expect(serialized.song.metadata.endingNote).toBe('Dm (hold)');
  });

  it('rejects schemaVersion > SUPPORTED_SCHEMA_VERSION (e.g. 3) with SyncSchemaTooNewError across all envelopes', () => {
    expect(() =>
      validateFoldersEnvelope({ schemaVersion: 3, updatedAt: 1000, folders: [] }),
    ).toThrow(SyncSchemaTooNewError);

    expect(() =>
      validateSetlistsEnvelope({ schemaVersion: 3, updatedAt: 1000, setlists: [] }),
    ).toThrow(SyncSchemaTooNewError);

    expect(() =>
      validateSongEnvelope({ schemaVersion: 3, song: {} }),
    ).toThrow(SyncSchemaTooNewError);

    try {
      validateSongEnvelope({ schemaVersion: 5, song: {} });
    } catch (err) {
      expect(err).toBeInstanceOf(SyncSchemaTooNewError);
      expect((err as SyncSchemaTooNewError).foundVersion).toBe(5);
      expect((err as SyncSchemaTooNewError).supportedVersion).toBe(2);
    }

    // Zero V1 backwards-compatibility shims: schemaVersion: 1 is rejected
    expect(() =>
      validateFoldersEnvelope({ schemaVersion: 1, updatedAt: 1000, folders: [] }),
    ).toThrow(SyncValidationError);
  });

  it('sanitizes SavedAudioLoop (40-char trim, 0.1s rounding, > start+0.25) and drops malformed loops without failing the song', () => {
    const longLabel = '   ' + 'A'.repeat(65) + '   ';
    const rawSongEnvelope = {
      schemaVersion: 2,
      song: {
        id: 'song-loops',
        folderId: null,
        title: 'Loop Test',
        metadata: {},
        tags: [],
        updatedAt: 5000,
        deletedAt: null,
        blocks: [
          {
            id: 'aud-1',
            title: 'Practice Track',
            type: 'audio',
            mediaId: 'm-1',
            fileName: 'practice.mp3',
            mimeType: 'audio/mpeg',
            loops: [
              // Valid loop with overly long label & high precision decimals
              { id: 'ok-1', label: longLabel, start: 1.24, end: 5.67 },
              // Valid edge (> start + 0.25)
              { id: 'ok-2', label: 'Bridge', start: 0, end: 0.26 },
              // Invalid: too short (end === start + 0.25, must be strictly >)
              { id: 'bad-short', label: 'Too short', start: 10, end: 10.25 },
              // Invalid: negative start
              { id: 'bad-neg', label: 'Neg', start: -1, end: 5 },
              // Invalid: NaN / Infinity
              { id: 'bad-nan', label: 'NaN', start: Number.NaN, end: 10 },
              { id: 'bad-inf', label: 'Inf', start: 1, end: Number.POSITIVE_INFINITY },
              // Invalid: missing id / wrong type
              { label: 'No ID', start: 1, end: 5 },
              null,
              'corrupt',
            ],
          },
        ],
      },
    };

    const validated = validateSongEnvelope(rawSongEnvelope);
    const audioBlock = validated.song.blocks[0] as AudioBlock;
    expect(audioBlock.loops).toEqual([
      { id: 'ok-1', label: 'A'.repeat(40), start: 1.2, end: 5.7 },
      { id: 'ok-2', label: 'Bridge', start: 0, end: 0.3 },
    ]);

    // Outgoing serialization also sanitizes out-of-range / overly long SavedAudioLoop entries
    const outgoing = toRemoteSongDTO({
      ...validated.song,
      localDirty: 1,
      blocks: [
        {
          ...audioBlock,
          loops: [
            { id: 'out-1', label: '  Solo Section  ' + 'X'.repeat(50), start: 10.16, end: 18.84 },
            { id: 'out-bad', label: 'Too short', start: 5.0, end: 5.25 },
          ],
        },
      ],
    });
    expect((outgoing.blocks[0] as AudioBlock).loops).toEqual([
      { id: 'out-1', label: ('Solo Section  ' + 'X'.repeat(50)).slice(0, 40), start: 10.2, end: 18.8 },
    ]);
  });

  it('sanitizes SetlistItem.note (max 80 chars trimmed) and titleSnapshot, and rejects purgedAt on Setlist', () => {
    const longNote = '  ' + 'N'.repeat(120) + '  ';
    const validEnv = validateSetlistsEnvelope({
      schemaVersion: 2,
      updatedAt: 9000,
      setlists: [
        {
          id: 'sl-1',
          name: 'Friday Gig',
          updatedAt: 9000,
          deletedAt: null,
          items: [
            {
              type: 'song',
              id: 'i-1',
              songId: 's-1',
              titleSnapshot: '  Midnight Static  ',
              note: longNote,
            },
            {
              type: 'divider',
              id: 'i-2',
              label: '  Encore  ',
            },
          ],
        },
      ],
    });

    expect(validEnv.setlists[0].items[0]).toEqual({
      type: 'song',
      id: 'i-1',
      songId: 's-1',
      titleSnapshot: 'Midnight Static',
      note: 'N'.repeat(80),
    });
    expect(validEnv.setlists[0].items[1]).toEqual({
      type: 'divider',
      id: 'i-2',
      label: 'Encore',
    });

    // Reject purgedAt on Setlist
    expect(() =>
      validateSetlistsEnvelope({
        schemaVersion: 2,
        updatedAt: 9000,
        setlists: [
          {
            id: 'sl-bad',
            name: 'Illegal Purged Setlist',
            items: [],
            updatedAt: 9000,
            deletedAt: 8000,
            purgedAt: 9000,
          },
        ],
      }),
    ).toThrow(SyncValidationError);
  });

  it('validates additive Setlist.startTime (00:00-23:59) and divider-only SetlistItem.breakMinutes (0-180)', () => {
    const env = validateSetlistsEnvelope({
      schemaVersion: 2,
      updatedAt: 9100,
      setlists: [
        {
          id: 'sl-valid-clock',
          name: 'Timed Gig',
          startTime: ' 21:30 ',
          updatedAt: 9100,
          deletedAt: null,
          items: [
            { type: 'divider', id: 'd0', label: 'Set 1', breakMinutes: 0 },
            { type: 'song', id: 's1', songId: 'song-1', breakMinutes: 15 },
            { type: 'divider', id: 'd1', label: 'Set 2', breakMinutes: 15 },
            { type: 'divider', id: 'd2', label: 'Encore', breakMinutes: 180 },
            { type: 'divider', id: 'd3', label: 'Out of Range', breakMinutes: 181 },
            { type: 'divider', id: 'd4', label: 'Negative', breakMinutes: -5 },
            { type: 'divider', id: 'd5', label: 'Float', breakMinutes: 12.5 },
          ],
        },
        {
          id: 'sl-invalid-clock',
          name: 'Bad Time',
          startTime: '24:00',
          updatedAt: 9100,
          deletedAt: null,
          items: [],
        },
        {
          id: 'sl-short-clock',
          name: 'Single Digit Hour',
          startTime: '9:30',
          updatedAt: 9100,
          deletedAt: null,
          items: [],
        },
      ],
    });

    expect(env.setlists[0].startTime).toBe('21:30');
    expect(env.setlists[0].items[0]).toEqual({ type: 'divider', id: 'd0', label: 'Set 1', breakMinutes: 0 });
    expect(env.setlists[0].items[1]).toEqual({ type: 'song', id: 's1', songId: 'song-1' });
    expect(env.setlists[0].items[2]).toEqual({ type: 'divider', id: 'd1', label: 'Set 2', breakMinutes: 15 });
    expect(env.setlists[0].items[3]).toEqual({ type: 'divider', id: 'd2', label: 'Encore', breakMinutes: 180 });
    expect(env.setlists[0].items[4]).toEqual({ type: 'divider', id: 'd3', label: 'Out of Range' });
    expect(env.setlists[0].items[5]).toEqual({ type: 'divider', id: 'd4', label: 'Negative' });
    expect(env.setlists[0].items[6]).toEqual({ type: 'divider', id: 'd5', label: 'Float' });
    expect(env.setlists[1].startTime).toBeUndefined();
    expect(env.setlists[2].startTime).toBeUndefined();

    const outgoing = toRemoteSetlistDTO({
      id: 'sl-out',
      name: 'Outbound',
      startTime: '00:05',
      items: [
        { type: 'divider', id: 'd-ok', label: 'Set 2', breakMinutes: 20 },
        { type: 'divider', id: 'd-bad', label: 'Bad', breakMinutes: 999 },
      ],
      localDirty: 1,
      updatedAt: 9200,
      deletedAt: null,
    });
    expect(outgoing.startTime).toBe('00:05');
    expect(outgoing.items[0]).toEqual({ type: 'divider', id: 'd-ok', label: 'Set 2', breakMinutes: 20 });
    expect(outgoing.items[1]).toEqual({ type: 'divider', id: 'd-bad', label: 'Bad' });
  });

  it('clamps/omits out-of-range BPM (30-300), Capo (0-15), ChordSection.repeat (1-16), and ScoreBlock.defaultTrackIndex (>=0)', () => {
    const outOfRange = validateSongEnvelope({
      schemaVersion: 2,
      song: {
        id: 'song-bounds',
        folderId: null,
        title: 'Bounds Test',
        metadata: {
          bpm: 29,
          capo: 16,
        },
        tags: [],
        updatedAt: 1000,
        deletedAt: null,
        blocks: [
          {
            id: 'c-1',
            title: 'Chords',
            type: 'chords',
            sections: [
              { id: 's1', label: 'A', repeat: 0, items: [] },
              { id: 's2', label: 'B', repeat: 17, items: [] },
              { id: 's3', label: 'C', repeat: 2.5, items: [] },
              { id: 's4', label: 'D', repeat: 16, items: [] },
            ],
          },
          {
            id: 'sc-1',
            title: 'Score Neg',
            type: 'score',
            mediaId: 'm1',
            fileName: 'a.gp',
            defaultTrackIndex: -1,
          },
          {
            id: 'sc-2',
            title: 'Score Float',
            type: 'score',
            mediaId: 'm2',
            fileName: 'b.gp',
            defaultTrackIndex: 1.5,
          },
          {
            id: 'sc-3',
            title: 'Score Zero',
            type: 'score',
            mediaId: 'm3',
            fileName: 'c.gp',
            defaultTrackIndex: 0,
          },
        ],
      },
    });

    expect(outOfRange.song.metadata.bpm).toBeUndefined();
    expect(outOfRange.song.metadata.capo).toBeUndefined();

    const chords = outOfRange.song.blocks[0] as ChordsBlock;
    expect(chords.sections[0].repeat).toBeUndefined();
    expect(chords.sections[1].repeat).toBeUndefined();
    expect(chords.sections[2].repeat).toBeUndefined();
    expect(chords.sections[3].repeat).toBe(16);

    expect((outOfRange.song.blocks[1] as ScoreBlock).defaultTrackIndex).toBeUndefined();
    expect((outOfRange.song.blocks[2] as ScoreBlock).defaultTrackIndex).toBeUndefined();
    expect((outOfRange.song.blocks[3] as ScoreBlock).defaultTrackIndex).toBe(0);

    // Valid BPM & Capo edge boundaries (30, 300, 0, 15) and non-integer rejection
    const minValid = validateSongEnvelope({
      schemaVersion: 2,
      song: {
        id: 's-min',
        folderId: null,
        title: 'Min',
        metadata: { bpm: 30, capo: 0 },
        blocks: [],
        tags: [],
        updatedAt: 1,
        deletedAt: null,
      },
    });
    expect(minValid.song.metadata).toEqual({ bpm: 30, capo: 0 });

    const maxValid = validateSongEnvelope({
      schemaVersion: 2,
      song: {
        id: 's-max',
        folderId: null,
        title: 'Max',
        metadata: { bpm: 300, capo: 15 },
        blocks: [],
        tags: [],
        updatedAt: 1,
        deletedAt: null,
      },
    });
    expect(maxValid.song.metadata).toEqual({ bpm: 300, capo: 15 });

    const floatInvalid = validateSongEnvelope({
      schemaVersion: 2,
      song: {
        id: 's-float',
        folderId: null,
        title: 'Float',
        metadata: { bpm: 120.5, capo: 3.5, endingNote: '   ' },
        blocks: [],
        tags: [],
        updatedAt: 1,
        deletedAt: null,
      },
    });
    expect(floatInvalid.song.metadata).toEqual({});
  });

  it('validates Folder.icon against all 20 ALLOWED_FOLDER_ICONS and falls back to "folder" when unrecognized', () => {
    expect(ALLOWED_FOLDER_ICONS).toHaveLength(20);

    const foldersPayload = ALLOWED_FOLDER_ICONS.map((icon, idx) => ({
      id: `f-${idx}`,
      name: `Folder ${idx}`,
      sortOrder: idx,
      icon,
      updatedAt: 1000,
      deletedAt: null,
    }));

    const validatedAll = validateFoldersEnvelope({
      schemaVersion: 2,
      updatedAt: 1000,
      folders: [
        ...foldersPayload,
        {
          id: 'f-unknown-icon',
          name: 'Bad Icon',
          sortOrder: 99,
          icon: 'not-in-allowlist',
          updatedAt: 1000,
          deletedAt: null,
        },
        {
          id: 'f-missing-icon',
          name: 'No Icon',
          sortOrder: 100,
          updatedAt: 1000,
          deletedAt: null,
        },
      ],
    });

    for (let i = 0; i < ALLOWED_FOLDER_ICONS.length; i += 1) {
      expect(validatedAll.folders[i].icon).toBe(ALLOWED_FOLDER_ICONS[i]);
    }
    expect(validatedAll.folders[20].icon).toBe('folder');
    expect(validatedAll.folders[21].icon).toBe('folder');
  });

  it('strips localDirty, syncStatus, driveFileId, quickNote on outgoing serialization and never emits purgedAt on Setlist', () => {
    const dirtyFolder = {
      id: 'f1',
      name: 'Band',
      sortOrder: 0,
      icon: 'guitar',
      localDirty: 1 as const,
      updatedAt: 500,
      deletedAt: null,
      driveFileId: 'legacy-drive-id',
      syncStatus: 'local-only',
    } as Folder & Record<string, unknown>;

    const folderDto = toRemoteFolderDTO(dirtyFolder);
    expect(folderDto).not.toHaveProperty('localDirty');
    expect(folderDto).not.toHaveProperty('driveFileId');
    expect(folderDto).not.toHaveProperty('syncStatus');

    const dirtySong = {
      id: 's1',
      folderId: 'f1',
      title: 'Clean Out',
      metadata: { bpm: 120 },
      blocks: [],
      tags: ['rock'],
      localDirty: 1 as const,
      updatedAt: 500,
      deletedAt: null,
      quickNote: 'retired v1 quick note',
      driveFileId: 'legacy-song-drive-id',
      syncStatus: 'synced',
    } as Song & Record<string, unknown>;

    const songDto = toRemoteSongDTO(dirtySong);
    expect(songDto).not.toHaveProperty('localDirty');
    expect(songDto).not.toHaveProperty('quickNote');
    expect(songDto).not.toHaveProperty('driveFileId');
    expect(songDto).not.toHaveProperty('syncStatus');

    const dirtySetlist = {
      id: 'sl1',
      name: 'Set 1',
      items: [],
      localDirty: 1 as const,
      updatedAt: 500,
      deletedAt: null,
      purgedAt: 999,
      driveFileId: 'legacy-setlist-id',
    } as Setlist & Record<string, unknown>;

    const setlistDto = toRemoteSetlistDTO(dirtySetlist);
    expect(setlistDto).not.toHaveProperty('localDirty');
    expect(setlistDto).not.toHaveProperty('purgedAt');
    expect(setlistDto).not.toHaveProperty('driveFileId');

    const foldersEnv = serializeFoldersEnvelope([dirtyFolder], 1234);
    expect(foldersEnv).toEqual({
      schemaVersion: 2,
      updatedAt: 1234,
      folders: [folderDto],
    });

    const setlistsEnv = serializeSetlistsEnvelope([dirtySetlist], 1234);
    expect(setlistsEnv).toEqual({
      schemaVersion: 2,
      updatedAt: 1234,
      setlists: [setlistDto],
    });
  });

  it('rejects malformed known blocks strictly while never throwing on unknown types', () => {
    expect(() => validateSongBlock({ id: 'b1', type: 'lyrics', title: 'Missing content' })).toThrow(
      SyncValidationError,
    );
    expect(() =>
      validateSongBlock({ id: 'b2', type: 'audio', title: 'No mime', mediaId: 'm1', fileName: 'a.mp3' }),
    ).toThrow(SyncValidationError);
    expect(() =>
      validateSongBlock({ id: 'b3', type: 'chords', title: 'Bad chords', sections: 'not-array' }),
    ).toThrow(SyncValidationError);
  });

  it('validates Folder.color against the 7-color allowlist and silently drops unrecognized or purged colors', () => {
    const validated = validateFoldersEnvelope({
      schemaVersion: 2,
      updatedAt: 5_000,
      folders: [
        {
          id: 'f-cobalt',
          name: 'Band',
          sortOrder: 0,
          icon: 'guitar',
          color: 'cobalt',
          updatedAt: 5_000,
          deletedAt: null,
        },
        {
          id: 'f-unknown-color',
          name: 'Legacy',
          sortOrder: 1,
          icon: 'folder',
          color: 'hot-pink',
          updatedAt: 5_000,
          deletedAt: null,
        },
        {
          id: 'f-purged',
          name: '',
          sortOrder: 0,
          icon: 'folder',
          color: 'emerald',
          updatedAt: 5_000,
          deletedAt: 4_000,
          purgedAt: 5_000,
        },
      ],
    });

    expect(validated.folders[0].color).toBe('cobalt');
    expect('color' in validated.folders[1]).toBe(false);
    expect('color' in validated.folders[2]).toBe(false);

    const serialized = toRemoteFolderDTO({
      id: 'f-cobalt',
      name: 'Band',
      sortOrder: 0,
      icon: 'guitar',
      color: 'cobalt',
      localDirty: 1,
      updatedAt: 5_000,
      deletedAt: null,
    });
    expect(serialized.color).toBe('cobalt');
  });

  it('validates, deduplicates in canonical order, forward-compat strips unknown roles, and omits empty SongBlock.instruments', () => {
    expect(normalizeBlockInstruments(['keys', 'vocals', 'keys', 'future-banjo', 123, null])).toEqual([
      'vocals',
      'keys',
    ]);
    expect(normalizeBlockInstruments(['unknown-only'])).toBeUndefined();
    expect(normalizeBlockInstruments([])).toBeUndefined();
    expect(normalizeBlockInstruments('vocals')).toBeUndefined();

    const env = validateSongEnvelope({
      schemaVersion: 2,
      song: {
        id: 'song-instruments',
        folderId: null,
        title: 'Role Test',
        metadata: {},
        tags: [],
        updatedAt: 5_000,
        deletedAt: null,
        blocks: [
          {
            id: 'b-1',
            type: 'tab',
            title: 'Solo',
            content: 'e|---|',
            instruments: ['other', 'lead-guitar', 'vocals', 'lead-guitar', 'future-harp'],
          },
          {
            id: 'b-2',
            type: 'lyrics',
            title: 'Empty Roles',
            content: 'Hi',
            instruments: [],
          },
          {
            id: 'b-3',
            type: 'notes',
            title: 'Only Unknown Roles',
            content: 'Note',
            instruments: ['future-cello'],
          },
          {
            id: 'b-4',
            type: 'futureWidget',
            title: 'Future',
            instruments: ['future-cello', 'vocals'],
            payload: { a: 1 },
          },
        ],
      },
    });

    expect(env.song.blocks[0].instruments).toEqual(['vocals', 'lead-guitar', 'other']);
    expect('instruments' in env.song.blocks[1]).toBe(false);
    expect('instruments' in env.song.blocks[2]).toBe(false);
    // UnknownSongBlock stays strictly lossless
    expect(isUnknownSongBlock(env.song.blocks[3])).toBe(true);
    expect(env.song.blocks[3].instruments).toEqual(['future-cello', 'vocals']);

    // Outgoing serialization normalizes and omits empty instruments
    const outgoing = toRemoteSongDTO({
      ...env.song,
      blocks: [
        {
          id: 'b-out-1',
          type: 'audio',
          title: 'Backing',
          mediaId: 'm-1',
          fileName: 'a.m4a',
          mimeType: 'audio/mp4',
          instruments: [],
        },
        {
          id: 'b-out-2',
          type: 'score',
          title: 'Bass GP',
          mediaId: 'm-2',
          fileName: 's.gp',
          instruments: ['drums', 'bass'],
        },
      ],
      localDirty: 1,
    });
    expect('instruments' in outgoing.blocks[0]).toBe(false);
    expect(outgoing.blocks[1].instruments).toEqual(['bass', 'drums']);
  });
});
