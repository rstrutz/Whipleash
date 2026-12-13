import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { WhipleashDB } from '../../db';
import { commitPastedSetlist, createSetlist } from '../../db/mutations/setlists';
import { createSong } from '../../db/mutations/songs';
import { parsePastedSetlist } from './setlistParser';

describe('setlistParser & commitPastedSetlist', () => {
  it('recognizes Set 1, Sada 2, Encore, and --- dividers and links existing library songs first', async () => {
    const db = new WhipleashDB(`setlist-paste-${crypto.randomUUID()}`);
    try {
      const existing = await createSong(
        { title: 'Červená řeka', folderId: null, artist: 'Helena Vondráčková' },
        db,
      );
      const setlist = await createSetlist({ name: 'Friday Gig' }, db);

      const pasted = `
        Set 1
        1. Cervena reka
        2. Led Zeppelin - Black Dog [Key A] (4:55)
        ---
        Sada 2
        - New Original [128 BPM]
        Encore
        3. Sweet Child O Mine
      `;

      const songs = await db.songs.toArray();
      const rows = parsePastedSetlist(pasted, songs, []);

      expect(rows.map((r) => r.kind)).toEqual([
        'divider',
        'song',
        'song',
        'divider',
        'divider',
        'song',
        'divider',
        'song',
      ]);

      expect(rows[0]).toMatchObject({ kind: 'divider', label: 'Set 1' });
      expect(rows[1]).toMatchObject({
        kind: 'song',
        mode: 'link',
        linkedSongId: existing.id,
      });
      expect(rows[2]).toMatchObject({
        kind: 'song',
        mode: 'create',
        title: 'Black Dog',
        artist: 'Led Zeppelin',
      });
      expect(rows[4]).toMatchObject({ kind: 'divider', label: 'Sada 2' });
      expect(rows[6]).toMatchObject({ kind: 'divider', label: 'Encore' });

      const commitRes = await commitPastedSetlist(
        setlist.id,
        [
          { kind: 'divider', label: 'Set 1' },
          { kind: 'link', songId: existing.id, titleSnapshot: existing.title },
          {
            kind: 'create',
            title: 'Black Dog',
            artist: 'Led Zeppelin',
            metadata: { key: 'A', duration: '4:55' },
          },
          { kind: 'divider', label: 'Encore' },
        ],
        null,
        db,
      );

      expect(commitRes.dividerCount).toBe(2);
      expect(commitRes.linkedCount).toBe(1);
      expect(commitRes.createdSongIds).toHaveLength(1);

      const updatedSetlist = await db.setlists.get(setlist.id);
      expect(updatedSetlist?.items).toHaveLength(4);
      expect(updatedSetlist?.items[0]).toMatchObject({ type: 'divider', label: 'Set 1' });
      expect(updatedSetlist?.items[1]).toMatchObject({ type: 'song', songId: existing.id });
      expect(updatedSetlist?.items[2]).toMatchObject({
        type: 'song',
        songId: commitRes.createdSongIds[0],
      });
      expect(updatedSetlist?.items[3]).toMatchObject({ type: 'divider', label: 'Encore' });

      const createdSong = await db.songs.get(commitRes.createdSongIds[0]);
      expect(createdSong?.metadata).toMatchObject({
        artist: 'Led Zeppelin',
        key: 'A',
        duration: '4:55',
      });
    } finally {
      db.close();
      await db.delete();
    }
  });
});
