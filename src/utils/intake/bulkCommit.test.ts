import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { WhipleashDB } from '../../db';
import { createSong } from '../../db/mutations/songs';
import { buildBulkSongDrafts, commitBulkSongDrafts } from './bulkCommit';
import { parseSongListText } from './listParser';

describe('bulkCommit', () => {
  it('commits new songs and blank-only Smart Attach updates in one Dexie transaction without overwriting existing manual fields', async () => {
    const db = new WhipleashDB(`bulk-commit-${crypto.randomUUID()}`);
    try {
      const existing = await createSong(
        {
          title: 'Everlong',
          folderId: null,
          metadata: { artist: 'Foo Fighters', tuning: 'Drop D' },
        },
        db,
      );

      const parsed = parseSongListText(
        [
          'Foo Fighters - Everlong (Standard) [158 BPM] [4:10]',
          'Nirvana - Come As You Are [120 BPM] [3:39]',
        ].join('\n'),
      );

      const allSongs = await db.songs.toArray();
      const drafts = buildBulkSongDrafts(parsed, null, allSongs, []);

      expect(drafts[0].action).toEqual({ mode: 'attach', songId: existing.id });
      expect(drafts[1].action).toEqual({ mode: 'new' });

      // Attach a <= 30 KB prepared cover to the new song
      drafts[1].preparedCover = {
        data: new Uint8Array([1, 2, 3, 4]).buffer,
        mimeType: 'image/webp',
        size: 4,
        fileName: 'cover.webp',
      };

      const res = await commitBulkSongDrafts(drafts, { targetFolderId: null, database: db });
      expect(res.updatedSongIds).toEqual([existing.id]);
      expect(res.createdSongIds).toHaveLength(1);
      expect(res.importedMediaCount).toBe(1);

      const refreshedExisting = await db.songs.get(existing.id);
      // Existing tuning "Drop D" preserved, blank BPM & duration filled
      expect(refreshedExisting?.metadata).toMatchObject({
        artist: 'Foo Fighters',
        tuning: 'Drop D',
        bpm: 158,
        duration: '4:10',
      });

      const created = await db.songs.get(res.createdSongIds[0]);
      expect(created?.title).toBe('Come As You Are');
      expect(created?.coverMediaId).toBeTruthy();
      expect(created?.metadata).toMatchObject({
        artist: 'Nirvana',
        bpm: 120,
        duration: '3:39',
      });
    } finally {
      db.close();
      await db.delete();
    }
  });
});
