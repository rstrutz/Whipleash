import type { Setlist, Song } from '../db/schema';

export interface TraversalNeighbor {
  songId: string;
  title: string;
  to: string;
  itemId?: string;
}

export interface TraversalState {
  mode: 'setlist' | 'library';
  backTo: string;
  backLabel: string;
  currentIndex: number; // 0-based, or -1 if not in list
  total: number;
  prev: TraversalNeighbor | null;
  next: TraversalNeighbor | null;
}

/**
 * Computes Prev/Next neighbors for a song inside a Setlist:
 * - Automatically skips type === 'divider' entries and deleted/missing songs.
 * - Indexes strictly by itemId (NOT songId) so duplicate songs in a single
 *   setlist traverse cleanly without looping.
 */
export function computeSetlistTraversal(
  setlist: Setlist,
  activeSongMap: Map<string, Song>,
  currentSongId: string,
  activeItemId: string | null,
): TraversalState {
  const playable: Array<{ itemId: string; song: Song }> = [];

  for (const item of setlist.items) {
    if (item.type !== 'song') continue;
    const song = activeSongMap.get(item.songId);
    if (!song || song.deletedAt !== null) continue;
    playable.push({ itemId: item.id, song });
  }

  let currentIndex = -1;
  if (activeItemId) {
    currentIndex = playable.findIndex((p) => p.itemId === activeItemId);
  }
  if (currentIndex === -1) {
    currentIndex = playable.findIndex((p) => p.song.id === currentSongId);
  }

  const prevEntry = currentIndex > 0 ? playable[currentIndex - 1] : null;
  const nextEntry =
    currentIndex >= 0 && currentIndex < playable.length - 1
      ? playable[currentIndex + 1]
      : null;

  const makeUrl = (entry: { itemId: string; song: Song }) =>
    `/songs/${entry.song.id}?fromSetlist=${encodeURIComponent(setlist.id)}&itemId=${encodeURIComponent(entry.itemId)}`;

  return {
    mode: 'setlist',
    backTo: `/setlists/${setlist.id}`,
    backLabel: setlist.name,
    currentIndex,
    total: playable.length,
    prev: prevEntry
      ? {
          songId: prevEntry.song.id,
          title: prevEntry.song.title,
          to: makeUrl(prevEntry),
          itemId: prevEntry.itemId,
        }
      : null,
    next: nextEntry
      ? {
          songId: nextEntry.song.id,
          title: nextEntry.song.title,
          to: makeUrl(nextEntry),
          itemId: nextEntry.itemId,
        }
      : null,
  };
}

/**
 * Computes Prev/Next neighbors for a song inside the active filtered Library list.
 */
export function computeLibraryTraversal(
  orderedSongs: Song[],
  currentSongId: string,
  backLabel = 'Library',
  backTo = '/library',
): TraversalState {
  const playable = orderedSongs.filter((s) => s.deletedAt === null);
  const currentIndex = playable.findIndex((s) => s.id === currentSongId);

  const prevSong = currentIndex > 0 ? playable[currentIndex - 1] : null;
  const nextSong =
    currentIndex >= 0 && currentIndex < playable.length - 1
      ? playable[currentIndex + 1]
      : null;

  return {
    mode: 'library',
    backTo,
    backLabel,
    currentIndex,
    total: playable.length,
    prev: prevSong
      ? {
          songId: prevSong.id,
          title: prevSong.title,
          to: `/songs/${prevSong.id}`,
        }
      : null,
    next: nextSong
      ? {
          songId: nextSong.id,
          title: nextSong.title,
          to: `/songs/${nextSong.id}`,
        }
      : null,
  };
}
