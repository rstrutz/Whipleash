import { describe, expect, it } from 'vitest';
import type { Song } from '../db/schema';
import {
  createEmptyBlueprintBlocks,
  extractBlueprintFromSong,
  formatBlueprintSummary,
} from './folderBlueprint';

function makeSong(blocks: Song['blocks'], metadata: Song['metadata'] = {}): Song {
  return {
    id: 'song-1',
    folderId: 'folder-1',
    title: 'Template Song',
    metadata,
    blocks,
    tags: [],
    localDirty: 0,
    updatedAt: 1000,
    deletedAt: null,
  };
}

describe('folderBlueprint helpers', () => {
  it('extracts unique authoring block types in source order and strips media/content', () => {
    const song = makeSong(
      [
        { id: 'b1', type: 'lyrics', title: 'Lyrics', content: 'Secret lyrics' },
        { id: 'b2', type: 'audio', title: 'Track', mediaId: 'm1', fileName: 'a.mp3', mimeType: 'audio/mpeg' },
        {
          id: 'b3',
          type: 'chords',
          title: 'Chords',
          sections: [
            {
              id: 's1',
              label: 'A',
              items: [{ kind: 'chord', id: 'c1', root: 'A', suffix: 'm' }],
            },
          ],
        },
        { id: 'b4', type: 'lyrics', title: 'Duplicate Lyrics', content: 'More lyrics' },
        { id: 'b5', type: 'tab', title: 'Solo', content: 'e|--0--|' },
        { id: 'b6', type: 'pdf', title: 'Chart', mediaId: 'm2', fileName: 'c.pdf' },
      ],
      {
        tuning: 'Drop D',
        instrument: 'Guitar',
        timeSignature: '6/8',
        artist: 'Should Not Be Copied',
        key: 'Dm',
        bpm: 120,
      },
    );

    const bp = extractBlueprintFromSong(song);
    expect(bp).toEqual({
      blockTypes: ['lyrics', 'chords', 'tab'],
      tuning: 'Drop D',
      instrument: 'Guitar',
      timeSignature: '6/8',
    });

    expect(formatBlueprintSummary(bp!)).toBe('Lyrics, Chords, ASCII Tab · Drop D · 6/8 · Guitar');

    const emptyBlocks = createEmptyBlueprintBlocks(bp!);
    expect(emptyBlocks.map((b) => b.type)).toEqual(['lyrics', 'chords', 'tab']);
    expect(emptyBlocks[0]).toMatchObject({ type: 'lyrics', content: '' });
    expect(emptyBlocks[1]).toMatchObject({ type: 'chords', sections: [] });
    expect(emptyBlocks[2]).toMatchObject({ type: 'tab', content: '' });
  });

  it('returns null when a song has neither authoring blocks nor blueprint defaults', () => {
    const mediaOnly = makeSong([
      { id: 'b1', type: 'pdf', title: 'Chart', mediaId: 'm1', fileName: 'c.pdf' },
    ]);
    expect(extractBlueprintFromSong(mediaOnly)).toBeUndefined();
  });
});
