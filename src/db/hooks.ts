import { useMemo } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from './index';
import { DEMO_SONG_BACH_ID, DEMO_SONG_WAYFARING_ID } from './demoPack';
import type { Folder, Setlist, Song } from './schema';
import { parseSyncKVValue } from './syncKV';
import { normalizeLocalOnlySongIds } from '../sync/localOnlySongs';

export function useFolders(): Folder[] {
  const folders = useLiveQuery(async () => {
    const all = await db.folders.toArray();
    return all
      .filter((f) => f.deletedAt === null && f.purgedAt == null)
      .sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name));
  }, []);

  return folders ?? [];
}

export function useSongs(): Song[] | undefined {
  return useLiveQuery(async () => {
    const all = await db.songs.toArray();
    return all.filter((s) => s.deletedAt === null && s.purgedAt == null);
  }, []);
}

/**
 * Resolves a map of specific Song records (including soft-deleted/binned and purged stubs)
 * by ID so SetlistDetailPage can render smart `[Restore]` + `[✕]` vs purged placeholders.
 */
export function useSongsByIds(songIds: readonly string[]): Map<string, Song> | undefined {
  const key = useMemo(() => {
    const unique = Array.from(new Set(songIds)).sort();
    return unique.join(',');
  }, [songIds]);

  return useLiveQuery(async () => {
    const map = new Map<string, Song>();
    if (!key) return map;
    const ids = key.split(',');
    const records = await db.songs.bulkGet(ids);
    for (const rec of records) {
      if (rec) map.set(rec.id, rec);
    }
    return map;
  }, [key]);
}

export function useBinCount(enabled = true): number {
  return (
    useLiveQuery(async () => {
      if (!enabled) return 0;
      const [songs, folders] = await Promise.all([
        db.songs.toArray(),
        db.folders.toArray(),
      ]);
      const binnedSongs = songs.filter((s) => s.deletedAt !== null && s.purgedAt == null).length;
      const binnedFolders = folders.filter((f) => f.deletedAt !== null && f.purgedAt == null).length;
      return binnedSongs + binnedFolders;
    }, [enabled]) ?? 0
  );
}

/**
 * Returns:
 * - undefined while loading
 * - null if not found or soft-deleted
 * - Song when active
 */
export function useSong(id: string | undefined): Song | null | undefined {
  return useLiveQuery(async () => {
    if (!id) return null;
    const song = await db.songs.get(id);
    if (!song || song.deletedAt !== null || song.purgedAt != null) return null;
    return song;
  }, [id]);
}

export function useSetlists(): Setlist[] | undefined {
  return useLiveQuery(async () => {
    const all = await db.setlists.toArray();
    return all
      .filter((s) => s.deletedAt === null)
      .sort(
        (a, b) =>
          b.updatedAt - a.updatedAt ||
          a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }),
      );
  }, []);
}

export function useSetlist(id: string | undefined): Setlist | null | undefined {
  return useLiveQuery(async () => {
    if (!id) return null;
    const setlist = await db.setlists.get(id);
    if (!setlist || setlist.deletedAt !== null) return null;
    return setlist;
  }, [id]);
}

export interface TagSummary {
  label: string; // Preserved display casing (first seen)
  key: string;   // Lowercase canonical key
  count: number;
}

export function useAllTags(songs: Song[] | undefined): TagSummary[] {
  return useMemo(() => {
    if (!songs) return [];
    const map = new Map<string, TagSummary>();

    for (const song of songs) {
      for (const rawTag of song.tags) {
        const trimmed = rawTag.trim();
        if (!trimmed) continue;
        const key = trimmed.toLowerCase();
        const existing = map.get(key);
        if (existing) {
          existing.count += 1;
        } else {
          map.set(key, { label: trimmed, key, count: 1 });
        }
      }
    }

    return Array.from(map.values()).sort((a, b) =>
      a.label.localeCompare(b.label, undefined, { sensitivity: 'base' }),
    );
  }, [songs]);
}

export interface DemoContentSummary {
  hasDemoContent: boolean;
  demoSongCount: number;
  demoFolderCount: number;
  demoSetlistCount: number;
  hasAllDemoSongs: boolean;
}

export function useDemoContentSummary(enabled = true): DemoContentSummary | undefined {
  return useLiveQuery(async () => {
    if (!enabled) {
      return {
        hasDemoContent: false,
        demoSongCount: 0,
        demoFolderCount: 0,
        demoSetlistCount: 0,
        hasAllDemoSongs: false,
      };
    }

    const [folders, songs, setlists] = await Promise.all([
      db.folders.toArray(),
      db.songs.toArray(),
      db.setlists.toArray(),
    ]);

    const demoFolders = folders.filter(
      (f) => f.isSample === true && f.purgedAt == null,
    );
    const demoSongs = songs.filter(
      (s) => s.isSample === true && s.purgedAt == null,
    );
    const activeDemoSongs = demoSongs.filter((s) => s.deletedAt === null);
    const demoSetlists = setlists.filter(
      (sl) => sl.isSample === true && sl.deletedAt === null,
    );

    return {
      hasDemoContent:
        demoFolders.length > 0 || demoSongs.length > 0 || demoSetlists.length > 0,
      demoSongCount: activeDemoSongs.length,
      demoFolderCount: demoFolders.filter((f) => f.deletedAt === null).length,
      demoSetlistCount: demoSetlists.length,
      hasAllDemoSongs:
        activeDemoSongs.some((s) => s.id === DEMO_SONG_WAYFARING_ID) &&
        activeDemoSongs.some((s) => s.id === DEMO_SONG_BACH_ID),
    };
  }, [enabled]);
}

export function useLocalOnlySongIds(): Set<string> {
  const ids = useLiveQuery(async () => {
    const row = await db.syncKV.get('localOnlySongIds');
    return normalizeLocalOnlySongIds(parseSyncKVValue('localOnlySongIds', row?.value));
  }, []);
  return useMemo(() => new Set(ids ?? []), [ids]);
}
