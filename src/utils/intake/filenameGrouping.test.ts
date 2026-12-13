import { describe, expect, it } from 'vitest';
import type { Folder, Song } from '../../db/schema';
import {
  buildIntakePlan,
  classifyIntakeFile,
  normalizeSongMatchKey,
  parseSongFileName,
} from './filenameGrouping';

function makeFile(name: string, type = ''): File {
  return new File(['test'], name, { type });
}

function makeSong(overrides: Partial<Song> & { id: string; title: string }): Song {
  return {
    folderId: null,
    metadata: {},
    blocks: [],
    tags: [],
    localDirty: 0,
    updatedAt: 1000,
    deletedAt: null,
    ...overrides,
  };
}

const FOLDERS: Folder[] = [
  { id: 'band-a', name: 'Rock Band', sortOrder: 0, localDirty: 0, updatedAt: 1000, deletedAt: null },
  { id: 'band-b', name: 'Jazz Trio', sortOrder: 1, localDirty: 0, updatedAt: 1000, deletedAt: null },
];

describe('filenameGrouping & Smart Attach planning', () => {
  it('classifies supported score (.gp*, .ptb, .mxl), audio, PDF, text, image, and bundle files', () => {
    expect(classifyIntakeFile(makeFile('riff.ptb'))).toBe('score');
    expect(classifyIntakeFile(makeFile('riff.gp5'))).toBe('score');
    expect(classifyIntakeFile(makeFile('riff.gpx'))).toBe('score');
    expect(classifyIntakeFile(makeFile('riff.mxl'))).toBe('score');
    expect(classifyIntakeFile(makeFile('track.mp3', 'audio/mpeg'))).toBe('audio');
    expect(classifyIntakeFile(makeFile('chart.pdf', 'application/pdf'))).toBe('pdf');
    expect(classifyIntakeFile(makeFile('lyrics.cho'))).toBe('text');
    expect(classifyIntakeFile(makeFile('chords.txt'))).toBe('text');
    expect(classifyIntakeFile(makeFile('cover.png', 'image/png'))).toBe('image');
    expect(classifyIntakeFile(makeFile('pack.whipleash.zip'))).toBe('bundle');
    expect(classifyIntakeFile(makeFile('installer.exe'))).toBe('unsupported');
  });

  it('strips leading track numbers, noisy suffixes, and splits Artist - Title cleanly', () => {
    expect(parseSongFileName('01 - Metallica - Master of Puppets (Official Audio).mp3')).toEqual({
      artist: 'Metallica',
      title: 'Master of Puppets',
    });
    expect(parseSongFileName('03. Black Sabbath - Paranoid [Remastered 2012].gp5')).toEqual({
      artist: 'Black Sabbath',
      title: 'Paranoid',
    });
    expect(parseSongFileName('Track 04 - Blue_Bossa_backing_track.pdf')).toEqual({
      title: 'Blue Bossa',
    });
    expect(parseSongFileName('Stairway to Heaven (Guitar Pro) (Ver 2).ptb')).toEqual({
      title: 'Stairway to Heaven',
    });
  });

  it('groups multiple files sharing a normalized base name (including diacritics) into one song', () => {
    const files = [
      makeFile('01 - Černý Motýl (Backing Track).mp3', 'audio/mpeg'),
      makeFile('Cerny Motyl (Guitar Pro).ptb'),
      makeFile('Černý Motýl - Chords.txt'),
    ];
    expect(normalizeSongMatchKey('Černý Motýl')).toBe(normalizeSongMatchKey('Cerny Motyl'));

    const plan = buildIntakePlan(files, 'band-a', [], FOLDERS);
    expect(plan.groups).toHaveLength(1);
    expect(plan.groups[0].files).toHaveLength(3);
    // >= 2 files grouping into 1 song opens Review Modal (not fast path)
    expect(plan.isSingleUnmatchedFastPath).toBe(false);
  });

  it('uses single-file fast path ONLY for 1 unmatched file', () => {
    const plan = buildIntakePlan([makeFile('Brand New Song.ptb')], 'band-a', [], FOLDERS);
    expect(plan.isSingleUnmatchedFastPath).toBe(true);
    expect(plan.groups).toHaveLength(1);
    expect(plan.groups[0].defaultAction).toEqual({ mode: 'new' });
  });

  it('matches same-folder non-deleted songs by default and keeps other-folder matches strictly opt-in', () => {
    const existing: Song[] = [
      makeSong({ id: 's-same', title: 'Iron Riff', folderId: 'band-a' }),
      makeSong({ id: 's-other', title: 'Iron Riff', folderId: 'band-b' }),
      makeSong({ id: 's-binned', title: 'Iron Riff', folderId: 'band-a', deletedAt: 2000 }),
      makeSong({ id: 's-only-other', title: 'Autumn Leaves', folderId: 'band-b' }),
    ];

    // Target = band-a: "Iron Riff" defaults to attaching to s-same, ignores s-binned, lists s-other as opt-in
    const plan1 = buildIntakePlan([makeFile('Iron Riff.mp3')], 'band-a', existing, FOLDERS);
    expect(plan1.isSingleUnmatchedFastPath).toBe(false);
    expect(plan1.groups[0].defaultAction).toEqual({ mode: 'attach', songId: 's-same' });
    expect(plan1.groups[0].sameFolderMatches.map((m) => m.songId)).toEqual(['s-same']);
    expect(plan1.groups[0].otherFolderMatches.map((m) => m.songId)).toEqual(['s-other']);
    expect(plan1.groups[0].otherFolderMatches[0].folderName).toBe('Jazz Trio');

    // Target = band-a: "Autumn Leaves" exists ONLY in band-b -> defaults to NEW (never silently cross-band attaches!)
    const plan2 = buildIntakePlan([makeFile('Autumn Leaves.pdf')], 'band-a', existing, FOLDERS);
    expect(plan2.isSingleUnmatchedFastPath).toBe(false);
    expect(plan2.groups[0].defaultAction).toEqual({ mode: 'new' });
    expect(plan2.groups[0].sameFolderMatches).toHaveLength(0);
    expect(plan2.groups[0].otherFolderMatches).toHaveLength(1);
    expect(plan2.groups[0].otherFolderMatches[0].folderName).toBe('Jazz Trio');
  });
});
