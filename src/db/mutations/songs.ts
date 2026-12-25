import { db as defaultDb, type WhipleashDB } from '../index';
import { cleanupUnusedLocalMedia } from '../media';
import {
  isChordsBlock,
  isLyricsBlock,
  type EpochMs,
  type MediaMeta,
  type Setlist,
  type Song,
  type SongBlock,
  type SongMetadata,
} from '../schema';
import { serializeSyncKVValue } from '../syncKV';
import {
  shouldPreferFlatsForKey,
  transposeChordSections,
  transposeKeyString,
} from '../../music/pitch';
import { transposeStartingNote } from '../../music/startingNote';
import { transposeChordPro } from '../../music/chordPro';
import {
  processSongCoverImage,
  type CoverImagePipelineDeps,
  type ProcessedCoverImage,
} from '../../utils/coverImage';
import { pruneTemplateLookupPending } from '../../utils/templateLookupPending';
import { enforceBinCap } from './bin';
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
  if (meta.endingNote?.trim()) cleaned.endingNote = meta.endingNote.trim();

  return cleaned;
}

export async function createSong(
  input: {
    title: string;
    folderId: string | null;
    artist?: string;
    tags?: string[];
    metadata?: Partial<SongMetadata>;
    blocks?: SongBlock[];
  },
  database: WhipleashDB = defaultDb,
): Promise<Song> {
  const title = input.title.trim();
  if (!title) {
    throw new Error('Song title is required.');
  }

  const now = Date.now();
  const metadata = sanitizeMetadata({
    ...input.metadata,
    artist: input.artist ?? input.metadata?.artist,
  });
  const song: Song = {
    id: crypto.randomUUID(),
    folderId: input.folderId,
    title,
    metadata,
    blocks: input.blocks ? input.blocks.slice() : [],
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
    // Manually moving a song to any folder (or explicitly to Unfiled) clears prior folder provenance
    updates.previousFolderId = null;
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

/**
 * WAL-backed partial SongMetadata merge (used by Tap Tempo, Quick-Tune, and SetSongTempoModal).
 * Merges inside a single Dexie transaction so concurrent edits to sibling fields are preserved.
 */
export async function patchSongMetadata(
  songId: string,
  patch: Partial<SongMetadata>,
  updatedAt: EpochMs = nextWalTimestamp(),
  database: WhipleashDB = defaultDb,
): Promise<SongMetadata | null> {
  let merged: SongMetadata | null = null;
  const walKey = songMetadataWalKey(songId);

  await database.transaction('rw', database.songs, database.syncKV, async () => {
    const song = await database.songs.get(songId);
    if (!song || song.deletedAt !== null || song.purgedAt != null) return;

    merged = sanitizeMetadata({ ...song.metadata, ...patch });
    stagePendingFlush(walKey, { kind: 'songMetadata', songId, metadata: merged, updatedAt });

    await database.songs.update(songId, {
      metadata: merged,
      updatedAt,
      localDirty: 1,
    });
    await database.syncKV.put({
      key: 'hasUserEdited',
      value: serializeSyncKVValue<'hasUserEdited'>(true),
    });
  });

  if (merged) {
    clearPendingFlush(walKey, updatedAt);
  }
  return merged;
}

export async function findActiveSetlistsReferencingSong(
  songId: string,
  database: WhipleashDB = defaultDb,
): Promise<Setlist[]> {
  const allSetlists = await database.setlists.toArray();
  return allSetlists.filter(
    (setlist) =>
      setlist.deletedAt === null &&
      setlist.items.some((item) => item.type === 'song' && item.songId === songId),
  );
}

export type DeleteSongSetlistMode = 'keep-placeholder' | 'remove-from-setlists';

/**
 * Soft-deletes a song (moves to Bin) while applying the user's chosen setlist
 * handling across every active setlist referencing the song, then enforces the
 * 30-item combined Bin cap.
 */
export async function deleteSongWithSetlistChoice(
  songId: string,
  mode: DeleteSongSetlistMode,
  database: WhipleashDB = defaultDb,
): Promise<void> {
  removeSongPendingFlushes(songId);
  const now = Date.now();

  await database.transaction(
    'rw',
    database.songs,
    database.setlists,
    database.syncKV,
    async () => {
      const song = await database.songs.get(songId);
      if (!song) return;

      const allSetlists = await database.setlists.toArray();
      const affectedSetlists = allSetlists.filter(
        (sl) =>
          sl.deletedAt === null &&
          sl.items.some((item) => item.type === 'song' && item.songId === songId),
      );

      for (const sl of affectedSetlists) {
        const nextItems =
          mode === 'keep-placeholder'
            ? sl.items.map((item) =>
                item.type === 'song' && item.songId === songId
                  ? { ...item, titleSnapshot: song.title }
                  : item,
              )
            : sl.items.filter((item) => !(item.type === 'song' && item.songId === songId));

        await database.setlists.update(sl.id, {
          items: nextItems,
          updatedAt: now,
          localDirty: 1,
        });
      }

      await database.songs.update(songId, {
        deletedAt: now,
        updatedAt: now,
        localDirty: 1,
      });

      await database.syncKV.put({
        key: 'hasUserEdited',
        value: serializeSyncKVValue<'hasUserEdited'>(true),
      });
    },
  );

  await enforceBinCap(database, now);
  pruneTemplateLookupPending([songId]);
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

  await enforceBinCap(database, now);
  pruneTemplateLookupPending([id]);
}

/**
 * Persists an already-processed (`<= 30 KB` via `coverImage.ts`) cover image blob
 * without re-encoding, links `song.coverMediaId`, and reaps any unreferenced previous cover.
 */
export async function setSongProcessedCover(
  songId: string,
  processed: ProcessedCoverImage,
  database: WhipleashDB = defaultDb,
): Promise<MediaMeta> {
  const mediaId = crypto.randomUUID();
  const now = nextWalTimestamp();

  const meta: MediaMeta = {
    mediaId,
    name: processed.fileName,
    mimeType: processed.mimeType,
    size: processed.size,
    syncStatus: 'local-only',
  };

  let hadPreviousCover = false;

  await database.transaction(
    'rw',
    [database.songs, database.mediaMeta, database.mediaBlobs, database.syncKV],
    async () => {
      const song = await database.songs.get(songId);
      if (!song || song.deletedAt !== null || song.purgedAt != null) {
        throw new Error('Song not found.');
      }
      hadPreviousCover = Boolean(song.coverMediaId);

      await database.mediaMeta.add(meta);
      await database.mediaBlobs.add({ mediaId, data: processed.data });
      await database.songs.update(songId, {
        coverMediaId: mediaId,
        updatedAt: now,
        localDirty: 1,
      });
      await database.syncKV.put({
        key: 'hasUserEdited',
        value: serializeSyncKVValue<'hasUserEdited'>(true),
      });
    },
  );

  if (hadPreviousCover) {
    await cleanupUnusedLocalMedia(database);
  }

  return meta;
}

/**
 * Downscales & encodes a cover image via the mandatory <= 30 KB Safari-safe
 * pipeline, stores an immutable local-only media blob + metadata, links
 * `song.coverMediaId`, and reaps any unreferenced previous cover blob.
 */
export async function setSongCover(
  songId: string,
  file: File,
  database: WhipleashDB = defaultDb,
  pipelineDeps?: CoverImagePipelineDeps,
): Promise<MediaMeta> {
  const processed = await processSongCoverImage(file, pipelineDeps);
  return setSongProcessedCover(songId, processed, database);
}

export async function removeSongCover(
  songId: string,
  database: WhipleashDB = defaultDb,
): Promise<void> {
  const now = nextWalTimestamp();
  let hadCover = false;

  await database.transaction('rw', database.songs, database.syncKV, async () => {
    const song = await database.songs.get(songId);
    if (!song || song.deletedAt !== null || song.purgedAt != null || !song.coverMediaId) {
      return;
    }
    hadCover = true;
    await database.songs.update(songId, {
      coverMediaId: undefined,
      updatedAt: now,
      localDirty: 1,
    });
    await database.syncKV.put({
      key: 'hasUserEdited',
      value: serializeSyncKVValue<'hasUserEdited'>(true),
    });
  });

  if (hadCover) {
    await cleanupUnusedLocalMedia(database);
  }
}

export interface SongTransposeSnapshot {
  songId: string;
  metadata: SongMetadata;
  blocks: SongBlock[];
}

/**
 * Atomically bakes a semitone transposition into canonical Anglo-American values across
 * `metadata.key`, pitch-prefixed `metadata.startingNote`, every `ChordsBlock`, and every
 * `LyricsBlock` inside ONE Dexie transaction. Never touches `.gp`/`.mxl` ScoreBlocks or PDFs.
 * Returns the pre-bake snapshot so a 5-second Undo toast can restore it losslessly.
 */
export async function bakeSongTranspose(
  songId: string,
  semitones: number,
  database: WhipleashDB = defaultDb,
): Promise<SongTransposeSnapshot | null> {
  const shift = Number.isFinite(semitones) ? Math.trunc(semitones) : 0;
  if (shift === 0) return null;

  const now = nextWalTimestamp();
  let snapshot: SongTransposeSnapshot | null = null;

  await database.transaction('rw', database.songs, database.syncKV, async () => {
    const song = await database.songs.get(songId);
    if (!song || song.deletedAt !== null || song.purgedAt != null) return;

    snapshot = {
      songId,
      metadata: structuredClone(song.metadata),
      blocks: structuredClone(song.blocks),
    };

    const nextKey = transposeKeyString(song.metadata.key, shift);
    const preferFlats = shouldPreferFlatsForKey(nextKey);
    const nextStartingNote = transposeStartingNote(
      song.metadata.startingNote,
      shift,
      preferFlats,
    );
    const nextEndingNote = transposeStartingNote(
      song.metadata.endingNote,
      shift,
      preferFlats,
    );

    const nextMetadata: SongMetadata = {
      ...song.metadata,
      ...(nextKey !== undefined ? { key: nextKey } : {}),
      ...(nextStartingNote !== undefined ? { startingNote: nextStartingNote } : {}),
      ...(nextEndingNote !== undefined ? { endingNote: nextEndingNote } : {}),
    };

    const nextBlocks: SongBlock[] = song.blocks.map((block) => {
      if (isChordsBlock(block)) {
        return {
          ...block,
          sections: transposeChordSections(block.sections, shift, preferFlats),
        };
      }
      if (isLyricsBlock(block)) {
        return {
          ...block,
          content: transposeChordPro(block.content, shift, preferFlats),
        };
      }
      return block;
    });

    await database.songs.update(songId, {
      metadata: sanitizeMetadata(nextMetadata),
      blocks: nextBlocks,
      updatedAt: now,
      localDirty: 1,
    });
    await database.syncKV.put({
      key: 'hasUserEdited',
      value: serializeSyncKVValue<'hasUserEdited'>(true),
    });
  });

  return snapshot;
}

/**
 * Atomically restores a pre-bake SongTransposeSnapshot (used by the 5-second Undo toast).
 */
export async function restoreSongTransposeSnapshot(
  snapshot: SongTransposeSnapshot,
  database: WhipleashDB = defaultDb,
): Promise<void> {
  const now = nextWalTimestamp();

  await database.transaction('rw', database.songs, database.syncKV, async () => {
    const song = await database.songs.get(snapshot.songId);
    if (!song || song.deletedAt !== null || song.purgedAt != null) return;

    await database.songs.update(snapshot.songId, {
      metadata: sanitizeMetadata(snapshot.metadata),
      blocks: snapshot.blocks,
      updatedAt: now,
      localDirty: 1,
    });
    await database.syncKV.put({
      key: 'hasUserEdited',
      value: serializeSyncKVValue<'hasUserEdited'>(true),
    });
  });
}
