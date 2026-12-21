import { db as defaultDb, type WhipleashDB } from '../index';
import {
  isAudioBlock,
  isChordsBlock,
  isTextContentBlock,
  isUnknownSongBlock,
  type AudioBlock,
  type ChordSection,
  type ChordsBlock,
  type EpochMs,
  type FileBlock,
  type KnownSongBlock,
  type LyricsBlock,
  type NotesBlock,
  type PdfBlock,
  type SavedAudioLoop,
  type ScoreBlock,
  type SongBlock,
  type TabBlock,
  type YoutubeBlock,
} from '../schema';
import { serializeSyncKVValue } from '../syncKV';
import { normalizeBlockInstruments } from '../../sync/validators';
import { pruneCardHeights } from '../../utils/cardHeights';
import {
  blockWalKey,
  clearPendingFlush,
  nextWalTimestamp,
  removePendingFlush,
  stagePendingFlush,
} from './wal';

export type NewSongBlockInput =
  | Omit<LyricsBlock, 'id'>
  | Omit<NotesBlock, 'id'>
  | Omit<ChordsBlock, 'id'>
  | Omit<TabBlock, 'id'>
  | Omit<ScoreBlock, 'id'>
  | Omit<PdfBlock, 'id'>
  | Omit<AudioBlock, 'id'>
  | Omit<YoutubeBlock, 'id'>
  | Omit<FileBlock, 'id'>;

export type SongBlockPatch = Partial<
  Omit<LyricsBlock, 'id' | 'type'> &
    Omit<NotesBlock, 'id' | 'type'> &
    Omit<ChordsBlock, 'id' | 'type'> &
    Omit<TabBlock, 'id' | 'type'> &
    Omit<ScoreBlock, 'id' | 'type'> &
    Omit<PdfBlock, 'id' | 'type'> &
    Omit<AudioBlock, 'id' | 'type'> &
    Omit<YoutubeBlock, 'id' | 'type'> &
    Omit<FileBlock, 'id' | 'type'>
>;

export async function addSongBlock(
  songId: string,
  input: NewSongBlockInput,
  database: WhipleashDB = defaultDb,
): Promise<KnownSongBlock> {
  const newBlock: KnownSongBlock = {
    ...input,
    id: crypto.randomUUID(),
  };
  if ('instruments' in input) {
    const normalized = normalizeBlockInstruments(input.instruments);
    if (normalized) {
      newBlock.instruments = normalized;
    } else {
      delete newBlock.instruments;
    }
  }
  const now = nextWalTimestamp();

  await database.transaction('rw', database.songs, database.syncKV, async () => {
    const song = await database.songs.get(songId);
    if (!song || song.deletedAt !== null) {
      throw new Error('Song not found.');
    }
    // Top-of-Stack Insertion: always prepend new elements at index 0
    await database.songs.update(songId, {
      blocks: [newBlock, ...song.blocks],
      updatedAt: now,
      localDirty: 1,
    });
    await database.syncKV.put({
      key: 'hasUserEdited',
      value: serializeSyncKVValue<'hasUserEdited'>(true),
    });
  });

  return newBlock;
}

/**
 * Re-inserts a previously removed SongBlock at its original index (used by the
 * local 5-second Undo Delete element toast). Preserves exact block ID & mediaId.
 */
export async function insertSongBlockAt(
  songId: string,
  block: SongBlock,
  index: number,
  database: WhipleashDB = defaultDb,
): Promise<void> {
  const now = nextWalTimestamp();

  await database.transaction('rw', database.songs, database.syncKV, async () => {
    const song = await database.songs.get(songId);
    if (!song || song.deletedAt !== null) return;
    if (song.blocks.some((b) => b.id === block.id)) return;

    const clampedIdx = Math.max(0, Math.min(index, song.blocks.length));
    const nextBlocks = song.blocks.slice();
    nextBlocks.splice(clampedIdx, 0, block);

    await database.songs.update(songId, {
      blocks: nextBlocks,
      updatedAt: now,
      localDirty: 1,
    });
    await database.syncKV.put({
      key: 'hasUserEdited',
      value: serializeSyncKVValue<'hasUserEdited'>(true),
    });
  });
}

export async function updateSongBlock(
  songId: string,
  blockId: string,
  patch: SongBlockPatch,
  database: WhipleashDB = defaultDb,
): Promise<void> {
  const now = nextWalTimestamp();

  await database.transaction('rw', database.songs, database.syncKV, async () => {
    const song = await database.songs.get(songId);
    if (!song || song.deletedAt !== null) return;
    const idx = song.blocks.findIndex((b) => b.id === blockId);
    if (idx === -1) return;

    const current = song.blocks[idx];
    // Never mutate UnknownSongBlock payloads (preserves future-version fields losslessly)
    if (isUnknownSongBlock(current)) return;

    const nextBlocks = song.blocks.slice();
    const updatedBlock = { ...current, ...patch } as SongBlock;
    if ('instruments' in patch) {
      const normalized = normalizeBlockInstruments(patch.instruments);
      if (normalized) {
        updatedBlock.instruments = normalized;
      } else {
        delete updatedBlock.instruments;
      }
    }
    nextBlocks[idx] = updatedBlock;

    await database.songs.update(songId, {
      blocks: nextBlocks,
      updatedAt: now,
      localDirty: 1,
    });
    await database.syncKV.put({
      key: 'hasUserEdited',
      value: serializeSyncKVValue<'hasUserEdited'>(true),
    });
  });
}

/**
 * Unified WAL-backed persistence for text/textarea blocks (Lyrics, Notes, Tab).
 * Stages synchronously into sessionStorage WAL first, then writes through
 * standard Dexie transaction (zero raw db.backendDB() bypasses).
 */
export async function updateSongBlockContent(
  songId: string,
  blockId: string,
  content: string,
  updatedAt: EpochMs = nextWalTimestamp(),
  database: WhipleashDB = defaultDb,
): Promise<void> {
  const walKey = blockWalKey(songId, blockId);
  stagePendingFlush(walKey, {
    kind: 'blockContent',
    songId,
    blockId,
    content,
    updatedAt,
  });

  await database.transaction('rw', database.songs, database.syncKV, async () => {
    const song = await database.songs.get(songId);
    if (!song || song.deletedAt !== null) return;
    const idx = song.blocks.findIndex((b) => b.id === blockId);
    if (idx === -1) return;

    const existing = song.blocks[idx];
    if (!isTextContentBlock(existing)) return;

    const nextBlocks = song.blocks.slice();
    nextBlocks[idx] = { ...existing, content };

    await database.songs.update(songId, {
      blocks: nextBlocks,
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
 * WAL-backed persistence for structured ChordsBlock sections (250ms debounced builder).
 * Persists canonical Anglo-American `CanonicalPitch` values (`B`/`Bb`).
 */
export async function updateChordsBlockSections(
  songId: string,
  blockId: string,
  sections: ChordSection[],
  updatedAt: EpochMs = nextWalTimestamp(),
  database: WhipleashDB = defaultDb,
): Promise<void> {
  const walKey = blockWalKey(songId, blockId);
  stagePendingFlush(walKey, {
    kind: 'chordsSections',
    songId,
    blockId,
    sections,
    updatedAt,
  });

  await database.transaction('rw', database.songs, database.syncKV, async () => {
    const song = await database.songs.get(songId);
    if (!song || song.deletedAt !== null) return;
    const idx = song.blocks.findIndex((b) => b.id === blockId);
    if (idx === -1) return;

    const existing = song.blocks[idx];
    if (!isChordsBlock(existing)) return;

    const nextBlocks = song.blocks.slice();
    nextBlocks[idx] = { ...existing, sections };

    await database.songs.update(songId, {
      blocks: nextBlocks,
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

export async function deleteSongBlock(
  songId: string,
  blockId: string,
  database: WhipleashDB = defaultDb,
): Promise<void> {
  removePendingFlush(blockWalKey(songId, blockId));
  const now = nextWalTimestamp();

  await database.transaction('rw', database.songs, database.syncKV, async () => {
    const song = await database.songs.get(songId);
    if (!song || song.deletedAt !== null) return;
    const nextBlocks = song.blocks.filter((b) => b.id !== blockId);
    if (nextBlocks.length === song.blocks.length) return;

    await database.songs.update(songId, {
      blocks: nextBlocks,
      updatedAt: now,
      localDirty: 1,
    });
    await database.syncKV.put({
      key: 'hasUserEdited',
      value: serializeSyncKVValue<'hasUserEdited'>(true),
    });
  });

  pruneCardHeights([blockId]);
}

export async function reorderSongBlocks(
  songId: string,
  orderedBlockIds: string[],
  database: WhipleashDB = defaultDb,
): Promise<void> {
  const now = nextWalTimestamp();

  await database.transaction('rw', database.songs, database.syncKV, async () => {
    const song = await database.songs.get(songId);
    if (!song || song.deletedAt !== null) return;

    const byId = new Map(song.blocks.map((b) => [b.id, b]));
    const nextBlocks: SongBlock[] = [];
    const seen = new Set<string>();

    for (const id of orderedBlockIds) {
      const block = byId.get(id);
      if (block && !seen.has(id)) {
        nextBlocks.push(block);
        seen.add(id);
      }
    }

    for (const block of song.blocks) {
      if (!seen.has(block.id)) {
        nextBlocks.push(block);
      }
    }

    await database.songs.update(songId, {
      blocks: nextBlocks,
      updatedAt: now,
      localDirty: 1,
    });
    await database.syncKV.put({
      key: 'hasUserEdited',
      value: serializeSyncKVValue<'hasUserEdited'>(true),
    });
  });
}

/**
 * Atomically reads and updates an AudioBlock's `loops[]` inside a single Dexie rw transaction
 * so rapid consecutive saves, renames, deletes, or undos never race or resurrect stale loops.
 */
export async function mutateSongBlockLoops(
  songId: string,
  blockId: string,
  mutator: (currentLoops: SavedAudioLoop[]) => SavedAudioLoop[],
  database: WhipleashDB = defaultDb,
): Promise<SavedAudioLoop[] | null> {
  const now = nextWalTimestamp();
  let committedLoops: SavedAudioLoop[] | null = null;

  await database.transaction('rw', database.songs, database.syncKV, async () => {
    const song = await database.songs.get(songId);
    if (!song || song.deletedAt !== null || song.purgedAt != null) return;
    const idx = song.blocks.findIndex((b) => b.id === blockId);
    if (idx === -1) return;

    const current = song.blocks[idx];
    if (!isAudioBlock(current)) return;

    const prevLoops = current.loops ? current.loops.slice() : [];
    const nextLoops = mutator(prevLoops);
    committedLoops = nextLoops;

    const updatedBlock: AudioBlock = { ...current };
    if (nextLoops.length > 0) {
      updatedBlock.loops = nextLoops;
    } else {
      delete updatedBlock.loops;
    }

    const nextBlocks = song.blocks.slice();
    nextBlocks[idx] = updatedBlock;

    await database.songs.update(songId, {
      blocks: nextBlocks,
      updatedAt: now,
      localDirty: 1,
    });
    await database.syncKV.put({
      key: 'hasUserEdited',
      value: serializeSyncKVValue<'hasUserEdited'>(true),
    });
  });

  return committedLoops;
}
