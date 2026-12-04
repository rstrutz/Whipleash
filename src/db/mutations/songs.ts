import { db as defaultDb, type WhipleashDB } from '../index';
import type { EpochMs, Song, SongMetadata } from '../schema';
import { serializeSyncKVValue } from '../syncKV';
import {
  clearPendingFlush,
  nextWalTimestamp,
  removeSongPendingFlushes,
  songMetadataWalKey,
  songTitleWalKey,
  stagePendingFlush,
} from './wal';

/**
 * Trims tags, drops empty entries, and deduplicates case-insensitively
 * while preserving the original display casing of the first occurrence.
 */
export function normalizeTags(tags: string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];

  for (const raw of tags) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(trimmed);
  }

  return result;
}

/**
 * Removes empty string / undefined / out-of-range optional fields from SongMetadata
 * so collapsed metadata pills render cleanly only for populated valid values.
 * Enforces V2 BPM (30–300 integer) and Capo (0–15 integer) constraints.
 */
export function sanitizeMetadata(meta: SongMetadata): SongMetadata {
  const cleaned: SongMetadata = {};

  if (meta.artist?.trim()) cleaned.artist = meta.artist.trim();
  if (meta.tuning?.trim()) cleaned.tuning = meta.tuning.trim();
  if (meta.key?.trim()) cleaned.key = meta.key.trim();
  if (typeof meta.bpm === 'number' && Number.isFinite(meta.bpm)) {
    const rounded = Math.round(meta.bpm);
    if (rounded >= 30 && rounded <= 300) {
      cleaned.bpm = rounded;
    }
  }
  if (typeof meta.capo === 'number' && Number.isFinite(meta.capo)) {
    const rounded = Math.round(meta.capo);
    if (rounded >= 0 && rounded <= 15) {
      cleaned.capo = rounded;
    }
  }
  if (meta.timeSignature?.trim()) cleaned.timeSignature = meta.timeSignature.trim();
  if (meta.instrument?.trim()) cleaned.instrument = meta.instrument.trim();
  if (meta.status === 'idea' || meta.status === 'learning' || meta.status === 'ready') {
    cleaned.status = meta.status;
  }
  if (meta.duration?.trim()) cleaned.duration = meta.duration.trim();
  if (meta.startingNote?.trim()) cleaned.startingNote = meta.startingNote.trim();

  return cleaned;
}

export async function createSong(
  input: {
    title: string;
    folderId: string | null;
    artist?: string;
    tags?: string[];
  },
  database: WhipleashDB = defaultDb,
): Promise<Song> {
  const title = input.title.trim();
  if (!title) {
    throw new Error('Song title is required.');
  }

  const now = Date.now();
  const metadata = sanitizeMetadata({ artist: input.artist });
  const song: Song = {
    id: crypto.randomUUID(),
    folderId: input.folderId,
    title,
    metadata,
    blocks: [],
    tags: normalizeTags(input.tags ?? []),
    localDirty: 1,
    updatedAt: now,
    deletedAt: null,
  };

  await database.transaction('rw', database.songs, database.syncKV, async () => {
    await database.songs.add(song);
    await database.syncKV.put({
      key: 'hasUserEdited',
      value: serializeSyncKVValue<'hasUserEdited'>(true),
    });
  });

  return song;
}

export async function updateSong(
  id: string,
  patch: Partial<Pick<Song, 'title' | 'folderId' | 'tags' | 'metadata' | 'coverMediaId'>>,
  database: WhipleashDB = defaultDb,
): Promise<void> {
  const updates: Partial<Song> = {
    updatedAt: nextWalTimestamp(),
    localDirty: 1,
  };

  if (patch.title !== undefined) {
    const trimmed = patch.title.trim();
    if (trimmed) {
      updates.title = trimmed;
    }
  }
  if (patch.folderId !== undefined) {
    updates.folderId = patch.folderId;
  }
  if (patch.tags !== undefined) {
    updates.tags = normalizeTags(patch.tags);
  }
  if (patch.metadata !== undefined) {
    updates.metadata = sanitizeMetadata(patch.metadata);
  }
  if (patch.coverMediaId !== undefined) {
    updates.coverMediaId = patch.coverMediaId;
  }

  await database.transaction('rw', database.songs, database.syncKV, async () => {
    await database.songs.update(id, updates);
    await database.syncKV.put({
      key: 'hasUserEdited',
      value: serializeSyncKVValue<'hasUserEdited'>(true),
    });
  });
}

/**
 * WAL-backed song title update: stages synchronously in sessionStorage WAL before
 * committing via standard Dexie transaction, eliminating unload loss without raw IDB bypasses.
 */
export async function updateSongTitle(
  songId: string,
  rawTitle: string,
  updatedAt: EpochMs = nextWalTimestamp(),
  database: WhipleashDB = defaultDb,
): Promise<void> {
  const title = rawTitle.trim();
  if (!title) return;

  const walKey = songTitleWalKey(songId);
  stagePendingFlush(walKey, { kind: 'songTitle', songId, title, updatedAt });

  await database.transaction('rw', database.songs, database.syncKV, async () => {
    await database.songs.update(songId, {
      title,
      updatedAt,
      localDirty: 1,
    });
    await database.syncKV.put({
      key: 'hasUserEdited',
      value: serializeSyncKVValue<'hasUserEdited'>(true),
    });
  });

  clearPendingFlush(walKey, updatedAt);
}

/**
 * WAL-backed song metadata update: stages synchronously in sessionStorage WAL before
 * committing via standard Dexie transaction.
 */
export async function updateSongMetadata(
  songId: string,
  rawMetadata: SongMetadata,
  updatedAt: EpochMs = nextWalTimestamp(),
  database: WhipleashDB = defaultDb,
): Promise<void> {
  const metadata = sanitizeMetadata(rawMetadata);
  const walKey = songMetadataWalKey(songId);
  stagePendingFlush(walKey, { kind: 'songMetadata', songId, metadata, updatedAt });

  await database.transaction('rw', database.songs, database.syncKV, async () => {
    await database.songs.update(songId, {
      metadata,
      updatedAt,
      localDirty: 1,
    });
    await database.syncKV.put({
      key: 'hasUserEdited',
      value: serializeSyncKVValue<'hasUserEdited'>(true),
    });
  });

  clearPendingFlush(walKey, updatedAt);
}

export async function deleteSong(
  id: string,
  database: WhipleashDB = defaultDb,
): Promise<void> {
  removeSongPendingFlushes(id);
  const now = Date.now();

  await database.transaction('rw', database.songs, database.syncKV, async () => {
    await database.songs.update(id, {
      deletedAt: now,
      updatedAt: now,
      localDirty: 1,
    });
    await database.syncKV.put({
      key: 'hasUserEdited',
      value: serializeSyncKVValue<'hasUserEdited'>(true),
    });
  });
}
