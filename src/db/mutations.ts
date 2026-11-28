import { db } from './index';
import type { Folder, Setlist, SetlistItem, Song, SongBlock, SongMetadata } from './schema';

export const HAS_USER_EDITED_KV_KEY = 'hasUserEdited';

async function markUserEdited(): Promise<void> {
  await db.syncKV.put({ key: HAS_USER_EDITED_KV_KEY, value: '1' });
}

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
 * Removes empty string / undefined / NaN optional fields from SongMetadata
 * so collapsed metadata pills render cleanly only for populated values.
 */
export function sanitizeMetadata(meta: SongMetadata): SongMetadata {
  const cleaned: SongMetadata = {};

  if (meta.artist?.trim()) cleaned.artist = meta.artist.trim();
  if (meta.tuning?.trim()) cleaned.tuning = meta.tuning.trim();
  if (meta.key?.trim()) cleaned.key = meta.key.trim();
  if (typeof meta.bpm === 'number' && Number.isFinite(meta.bpm) && meta.bpm > 0) {
    cleaned.bpm = Math.round(meta.bpm);
  }
  if (
    typeof meta.capo === 'number' &&
    Number.isFinite(meta.capo) &&
    meta.capo >= 0 &&
    meta.capo <= 15
  ) {
    cleaned.capo = Math.round(meta.capo);
  }
  if (meta.timeSignature?.trim()) cleaned.timeSignature = meta.timeSignature.trim();
  if (meta.instrumentRole?.trim()) cleaned.instrumentRole = meta.instrumentRole.trim();
  if (meta.status === 'idea' || meta.status === 'learning' || meta.status === 'ready') {
    cleaned.status = meta.status;
  }
  if (meta.duration?.trim()) cleaned.duration = meta.duration.trim();

  return cleaned;
}

export async function createFolder(input: {
  name: string;
  color: string;
}): Promise<Folder> {
  const name = input.name.trim();
  if (!name) {
    throw new Error('Folder name is required.');
  }

  const now = Date.now();
  const existing = await db.folders.toArray();
  const maxOrder = existing.reduce(
    (max, f) => (f.deletedAt === null ? Math.max(max, f.sortOrder) : max),
    -1,
  );

  const folder: Folder = {
    id: crypto.randomUUID(),
    name,
    color: input.color || '#f59e0b',
    sortOrder: maxOrder + 1,
    createdAt: now,
    updatedAt: now,
    deletedAt: null,
    baseUpdatedAt: null,
    localDirty: 1,
  };

  await db.transaction('rw', db.folders, db.syncKV, async () => {
    await db.folders.add(folder);
    await db.syncKV.put({ key: HAS_USER_EDITED_KV_KEY, value: '1' });
  });
  return folder;
}

export async function updateFolder(
  id: string,
  patch: Partial<Pick<Folder, 'name' | 'color' | 'sortOrder'>>,
): Promise<void> {
  const updates: Partial<Folder> = {
    updatedAt: Date.now(),
    localDirty: 1,
  };

  if (patch.name !== undefined) {
    const trimmed = patch.name.trim();
    if (!trimmed) throw new Error('Folder name is required.');
    updates.name = trimmed;
  }
  if (patch.color !== undefined) updates.color = patch.color;
  if (patch.sortOrder !== undefined) updates.sortOrder = patch.sortOrder;

  await db.transaction('rw', db.folders, db.syncKV, async () => {
    await db.folders.update(id, updates);
    await db.syncKV.put({ key: HAS_USER_EDITED_KV_KEY, value: '1' });
  });
}

/**
 * Soft-deletes a folder and atomically moves all songs in that folder
 * to Unfiled (folderId = null), marking every affected song dirty.
 * Songs are NEVER deleted when a folder is deleted.
 */
export async function deleteFolder(id: string): Promise<void> {
  const now = Date.now();

  await db.transaction('rw', db.folders, db.songs, db.syncKV, async () => {
    await db.folders.update(id, {
      deletedAt: now,
      updatedAt: now,
      localDirty: 1,
    });

    await db.songs
      .where('folderId')
      .equals(id)
      .modify({
        folderId: null,
        updatedAt: now,
        localDirty: 1,
      });

    await db.syncKV.put({ key: HAS_USER_EDITED_KV_KEY, value: '1' });
  });
}

export async function createSong(input: {
  title: string;
  folderId: string | null;
  artist?: string;
  tags?: string[];
}): Promise<Song> {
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
    tags: normalizeTags(input.tags ?? []),
    quickNote: '',
    metadata,
    blocks: [],
    createdAt: now,
    updatedAt: now,
    deletedAt: null,
    driveFileId: null,
    baseUpdatedAt: null,
    localDirty: 1,
  };

  await db.transaction('rw', db.songs, db.syncKV, async () => {
    await db.songs.add(song);
    await db.syncKV.put({ key: HAS_USER_EDITED_KV_KEY, value: '1' });
  });
  return song;
}

export async function updateSong(
  id: string,
  patch: Partial<Pick<Song, 'title' | 'folderId' | 'tags' | 'metadata'>>,
): Promise<void> {
  const updates: Partial<Song> = {
    updatedAt: Date.now(),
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

  await db.transaction('rw', db.songs, db.syncKV, async () => {
    await db.songs.update(id, updates);
    await db.syncKV.put({ key: HAS_USER_EDITED_KV_KEY, value: '1' });
  });
}

// ---------------------------------------------------------------------------
// Transient sessionStorage WAL shared by Quick-Note, Text blocks, and Tab blocks
// Ensures abrupt reload / pagehide / iOS Safari eviction never drops unsaved edits.
// ---------------------------------------------------------------------------

const PENDING_FLUSHES_KEY = 'whipleash:pendingSongFlushes';
const LEGACY_PENDING_QUICK_NOTE_KEY = 'whipleash:pendingQuickNote';

type PendingFlushEntry =
  | { kind: 'quickNote'; songId: string; quickNote: string; updatedAt: number }
  | { kind: 'blockContent'; songId: string; blockId: string; content: string; updatedAt: number };

function readPendingFlushMap(): Record<string, PendingFlushEntry> {
  try {
    const raw = window.sessionStorage.getItem(PENDING_FLUSHES_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, PendingFlushEntry>;
    }
    return {};
  } catch {
    return {};
  }
}

function writePendingFlushMap(map: Record<string, PendingFlushEntry>): void {
  try {
    const keys = Object.keys(map);
    if (keys.length === 0) {
      window.sessionStorage.removeItem(PENDING_FLUSHES_KEY);
    } else {
      window.sessionStorage.setItem(PENDING_FLUSHES_KEY, JSON.stringify(map));
    }
  } catch {
    // Ignore storage errors in restricted environments
  }
}

function stagePendingFlush(key: string, entry: PendingFlushEntry): void {
  const map = readPendingFlushMap();
  map[key] = entry;
  writePendingFlushMap(map);
}

function clearPendingFlush(key: string, updatedAt: number): void {
  const map = readPendingFlushMap();
  const existing = map[key];
  if (existing && existing.updatedAt === updatedAt) {
    delete map[key];
    writePendingFlushMap(map);
  }
}

function removePendingFlush(key: string): void {
  const map = readPendingFlushMap();
  if (key in map) {
    delete map[key];
    writePendingFlushMap(map);
  }
}

function quickNoteWalKey(songId: string): string {
  return `${songId}:quickNote`;
}

function blockWalKey(songId: string, blockId: string): string {
  return `${songId}:block:${blockId}`;
}

/**
 * Replays any transient unload-interrupted Quick-Note, Text, or Tab block writes
 * into Dexie on startup so even an abrupt reload before IDB commit is lossless.
 */
export async function replayPendingSongFlushes(): Promise<void> {
  const map = readPendingFlushMap();

  try {
    const legacyRaw = window.sessionStorage.getItem(LEGACY_PENDING_QUICK_NOTE_KEY);
    if (legacyRaw) {
      const legacy = JSON.parse(legacyRaw) as {
        songId?: string;
        quickNote?: string;
        updatedAt?: number;
      };
      if (
        typeof legacy.songId === 'string' &&
        typeof legacy.quickNote === 'string' &&
        typeof legacy.updatedAt === 'number'
      ) {
        const key = quickNoteWalKey(legacy.songId);
        if (!map[key] || legacy.updatedAt > map[key].updatedAt) {
          map[key] = {
            kind: 'quickNote',
            songId: legacy.songId,
            quickNote: legacy.quickNote,
            updatedAt: legacy.updatedAt,
          };
        }
      }
      window.sessionStorage.removeItem(LEGACY_PENDING_QUICK_NOTE_KEY);
    }
  } catch {
    // Ignore legacy key parse errors
  }

  const entries = Object.values(map);
  if (entries.length === 0) return;

  const bySong = new Map<string, PendingFlushEntry[]>();
  for (const entry of entries) {
    if (!entry || typeof entry.songId !== 'string' || typeof entry.updatedAt !== 'number') {
      continue;
    }
    const list = bySong.get(entry.songId) ?? [];
    list.push(entry);
    bySong.set(entry.songId, list);
  }

  try {
    await db.transaction('rw', db.songs, db.syncKV, async () => {
      let anyChanged = false;
      for (const [songId, songEntries] of bySong.entries()) {
        const existing = await db.songs.get(songId);
        if (!existing || existing.deletedAt !== null) continue;

        let changed = false;
        let nextQuickNote = existing.quickNote;
        let nextBlocks = existing.blocks;
        let maxUpdatedAt = existing.updatedAt;

        for (const entry of songEntries) {
          if (entry.updatedAt < existing.updatedAt) continue;

          if (entry.kind === 'quickNote' && typeof entry.quickNote === 'string') {
            nextQuickNote = entry.quickNote;
            maxUpdatedAt = Math.max(maxUpdatedAt, entry.updatedAt);
            changed = true;
          } else if (
            entry.kind === 'blockContent' &&
            typeof entry.blockId === 'string' &&
            typeof entry.content === 'string'
          ) {
            const idx = nextBlocks.findIndex((b) => b.id === entry.blockId);
            if (idx !== -1) {
              if (nextBlocks === existing.blocks) {
                nextBlocks = existing.blocks.slice();
              }
              nextBlocks[idx] = { ...nextBlocks[idx], content: entry.content };
              maxUpdatedAt = Math.max(maxUpdatedAt, entry.updatedAt);
              changed = true;
            }
          }
        }

        if (changed) {
          anyChanged = true;
          await db.songs.update(songId, {
            quickNote: nextQuickNote,
            blocks: nextBlocks,
            updatedAt: maxUpdatedAt,
            localDirty: 1,
          });
        }
      }
      if (anyChanged) {
        await db.syncKV.put({ key: HAS_USER_EDITED_KV_KEY, value: '1' });
      }
    });
  } finally {
    try {
      window.sessionStorage.removeItem(PENDING_FLUSHES_KEY);
    } catch {
      // Ignore storage errors
    }
  }
}

export const replayPendingQuickNote = replayPendingSongFlushes;

export async function updateSongQuickNote(
  id: string,
  quickNote: string,
  updatedAt = Date.now(),
): Promise<void> {
  const walKey = quickNoteWalKey(id);
  stagePendingFlush(walKey, { kind: 'quickNote', songId: id, quickNote, updatedAt });
  await db.transaction('rw', db.songs, db.syncKV, async () => {
    await db.songs.update(id, {
      quickNote,
      updatedAt,
      localDirty: 1,
    });
    await db.syncKV.put({ key: HAS_USER_EDITED_KV_KEY, value: '1' });
  });
  clearPendingFlush(walKey, updatedAt);
}

/**
 * Synchronous single-step IDB put for pagehide/beforeunload/visibilitychange:
 * avoids Dexie's async two-step get->put update race during page teardown,
 * backed by the transient sessionStorage WAL cleared once IDB commits.
 */
export function flushSongQuickNoteSync(song: Song, quickNote: string): void {
  const updatedAt = Date.now();
  const walKey = quickNoteWalKey(song.id);
  stagePendingFlush(walKey, { kind: 'quickNote', songId: song.id, quickNote, updatedAt });

  const updatedRecord: Song = {
    ...song,
    quickNote,
    updatedAt,
    localDirty: 1,
  };

  try {
    const idb = db.backendDB();
    if (idb) {
      const tx = idb.transaction(['songs', 'syncKV'], 'readwrite');
      tx.objectStore('songs').put(updatedRecord);
      tx.objectStore('syncKV').put({ key: HAS_USER_EDITED_KV_KEY, value: '1' });
      tx.oncomplete = () => clearPendingFlush(walKey, updatedAt);
      return;
    }
  } catch {
    // Fall back to standard Dexie update below
  }

  void updateSongQuickNote(song.id, quickNote, updatedAt);
}

// ---------------------------------------------------------------------------
// Modular Block Stack Mutations (Milestone 2)
// Every add/update/delete/reorder sets song.updatedAt = Date.now(), localDirty = 1, hasUserEdited = '1'
// ---------------------------------------------------------------------------

export async function addSongBlock(
  songId: string,
  input: Omit<SongBlock, 'id'>,
): Promise<SongBlock> {
  const newBlock: SongBlock = {
    ...input,
    id: crypto.randomUUID(),
  };
  const now = Date.now();

  await db.transaction('rw', db.songs, db.syncKV, async () => {
    const song = await db.songs.get(songId);
    if (!song || song.deletedAt !== null) {
      throw new Error('Song not found.');
    }
    await db.songs.update(songId, {
      blocks: [...song.blocks, newBlock],
      updatedAt: now,
      localDirty: 1,
    });
    await db.syncKV.put({ key: HAS_USER_EDITED_KV_KEY, value: '1' });
  });

  return newBlock;
}

export async function updateSongBlock(
  songId: string,
  blockId: string,
  patch: Partial<Omit<SongBlock, 'id' | 'type'>>,
): Promise<void> {
  const now = Date.now();

  await db.transaction('rw', db.songs, db.syncKV, async () => {
    const song = await db.songs.get(songId);
    if (!song || song.deletedAt !== null) return;
    const idx = song.blocks.findIndex((b) => b.id === blockId);
    if (idx === -1) return;

    const nextBlocks = song.blocks.slice();
    nextBlocks[idx] = { ...nextBlocks[idx], ...patch };

    await db.songs.update(songId, {
      blocks: nextBlocks,
      updatedAt: now,
      localDirty: 1,
    });
    await db.syncKV.put({ key: HAS_USER_EDITED_KV_KEY, value: '1' });
  });
}

export async function updateSongBlockContent(
  songId: string,
  blockId: string,
  content: string,
  updatedAt = Date.now(),
): Promise<void> {
  const walKey = blockWalKey(songId, blockId);
  stagePendingFlush(walKey, {
    kind: 'blockContent',
    songId,
    blockId,
    content,
    updatedAt,
  });

  await db.transaction('rw', db.songs, db.syncKV, async () => {
    const song = await db.songs.get(songId);
    if (!song || song.deletedAt !== null) return;
    const idx = song.blocks.findIndex((b) => b.id === blockId);
    if (idx === -1) return;

    const nextBlocks = song.blocks.slice();
    nextBlocks[idx] = { ...nextBlocks[idx], content };

    await db.songs.update(songId, {
      blocks: nextBlocks,
      updatedAt,
      localDirty: 1,
    });
    await db.syncKV.put({ key: HAS_USER_EDITED_KV_KEY, value: '1' });
  });

  clearPendingFlush(walKey, updatedAt);
}

/**
 * Synchronous single-step IDB put + WAL for text/tab block auto-saves on
 * pagehide/beforeunload/visibilitychange so abrupt reloads never drop edits.
 */
export function flushSongBlockContentSync(
  song: Song,
  blockId: string,
  content: string,
): void {
  const updatedAt = Date.now();
  const walKey = blockWalKey(song.id, blockId);
  stagePendingFlush(walKey, {
    kind: 'blockContent',
    songId: song.id,
    blockId,
    content,
    updatedAt,
  });

  const idx = song.blocks.findIndex((b) => b.id === blockId);
  if (idx === -1) return;

  const nextBlocks = song.blocks.slice();
  nextBlocks[idx] = { ...nextBlocks[idx], content };

  const updatedRecord: Song = {
    ...song,
    blocks: nextBlocks,
    updatedAt,
    localDirty: 1,
  };

  try {
    const idb = db.backendDB();
    if (idb) {
      const tx = idb.transaction(['songs', 'syncKV'], 'readwrite');
      tx.objectStore('songs').put(updatedRecord);
      tx.objectStore('syncKV').put({ key: HAS_USER_EDITED_KV_KEY, value: '1' });
      tx.oncomplete = () => clearPendingFlush(walKey, updatedAt);
      return;
    }
  } catch {
    // Fall back to standard Dexie transaction below
  }

  void updateSongBlockContent(song.id, blockId, content, updatedAt);
}

export async function deleteSongBlock(songId: string, blockId: string): Promise<void> {
  removePendingFlush(blockWalKey(songId, blockId));
  const now = Date.now();

  await db.transaction('rw', db.songs, db.syncKV, async () => {
    const song = await db.songs.get(songId);
    if (!song || song.deletedAt !== null) return;
    const nextBlocks = song.blocks.filter((b) => b.id !== blockId);
    if (nextBlocks.length === song.blocks.length) return;

    await db.songs.update(songId, {
      blocks: nextBlocks,
      updatedAt: now,
      localDirty: 1,
    });
    await db.syncKV.put({ key: HAS_USER_EDITED_KV_KEY, value: '1' });
  });
}

export async function reorderSongBlocks(
  songId: string,
  orderedBlockIds: string[],
): Promise<void> {
  const now = Date.now();

  await db.transaction('rw', db.songs, db.syncKV, async () => {
    const song = await db.songs.get(songId);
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

    await db.songs.update(songId, {
      blocks: nextBlocks,
      updatedAt: now,
      localDirty: 1,
    });
    await db.syncKV.put({ key: HAS_USER_EDITED_KV_KEY, value: '1' });
  });
}

export async function deleteSong(id: string): Promise<void> {
  const now = Date.now();
  await db.transaction('rw', db.songs, db.syncKV, async () => {
    await db.songs.update(id, {
      deletedAt: now,
      updatedAt: now,
      localDirty: 1,
    });
    await db.syncKV.put({ key: HAS_USER_EDITED_KV_KEY, value: '1' });
  });
}

// ---------------------------------------------------------------------------
// Parallel Setlist Mutations (Milestone 3)
// Every create/update/duplicate/reorder sets updatedAt = Date.now(), localDirty = 1, hasUserEdited = '1'
// Every delete soft-deletes (deletedAt = Date.now(), updatedAt = Date.now(), localDirty = 1)
// ---------------------------------------------------------------------------

export async function createSetlist(input: {
  name: string;
  description?: string;
}): Promise<Setlist> {
  const name = input.name.trim();
  if (!name) {
    throw new Error('Setlist name is required.');
  }

  const now = Date.now();
  const description = input.description?.trim() || undefined;

  const setlist: Setlist = {
    id: crypto.randomUUID(),
    name,
    description,
    items: [],
    createdAt: now,
    updatedAt: now,
    deletedAt: null,
    baseUpdatedAt: null,
    localDirty: 1,
  };

  await db.transaction('rw', db.setlists, db.syncKV, async () => {
    await db.setlists.add(setlist);
    await db.syncKV.put({ key: HAS_USER_EDITED_KV_KEY, value: '1' });
  });
  return setlist;
}

export async function updateSetlist(
  id: string,
  patch: { name?: string; description?: string },
): Promise<void> {
  const updates: Partial<Setlist> = {
    updatedAt: Date.now(),
    localDirty: 1,
  };

  if (patch.name !== undefined) {
    const trimmed = patch.name.trim();
    if (!trimmed) throw new Error('Setlist name is required.');
    updates.name = trimmed;
  }

  if (patch.description !== undefined) {
    const trimmed = patch.description.trim();
    updates.description = trimmed || undefined;
  }

  await db.transaction('rw', db.setlists, db.syncKV, async () => {
    await db.setlists.update(id, updates);
    await db.syncKV.put({ key: HAS_USER_EDITED_KV_KEY, value: '1' });
  });
}

/**
 * Duplicates a setlist, assigning fresh unique item IDs to every song & divider item.
 */
export async function duplicateSetlist(sourceId: string): Promise<Setlist> {
  const source = await db.setlists.get(sourceId);
  if (!source || source.deletedAt !== null) {
    throw new Error('Setlist not found.');
  }

  const now = Date.now();
  const clonedItems: SetlistItem[] = source.items.map((item) =>
    item.type === 'song'
      ? { id: crypto.randomUUID(), type: 'song', songId: item.songId }
      : { id: crypto.randomUUID(), type: 'divider', label: item.label },
  );

  const copy: Setlist = {
    id: crypto.randomUUID(),
    name: `${source.name} (Copy)`,
    description: source.description,
    items: clonedItems,
    createdAt: now,
    updatedAt: now,
    deletedAt: null,
    baseUpdatedAt: null,
    localDirty: 1,
  };

  await db.transaction('rw', db.setlists, db.syncKV, async () => {
    await db.setlists.add(copy);
    await db.syncKV.put({ key: HAS_USER_EDITED_KV_KEY, value: '1' });
  });
  return copy;
}

export async function deleteSetlist(id: string): Promise<void> {
  const now = Date.now();
  await db.transaction('rw', db.setlists, db.syncKV, async () => {
    await db.setlists.update(id, {
      deletedAt: now,
      updatedAt: now,
      localDirty: 1,
    });
    await db.syncKV.put({ key: HAS_USER_EDITED_KV_KEY, value: '1' });
  });
}

export async function addSongsToSetlist(
  setlistId: string,
  songIds: string[],
): Promise<SetlistItem[]> {
  if (songIds.length === 0) return [];
  const now = Date.now();
  const newItems: SetlistItem[] = songIds.map((songId) => ({
    id: crypto.randomUUID(),
    type: 'song',
    songId,
  }));

  await db.transaction('rw', db.setlists, db.syncKV, async () => {
    const setlist = await db.setlists.get(setlistId);
    if (!setlist || setlist.deletedAt !== null) {
      throw new Error('Setlist not found.');
    }
    await db.setlists.update(setlistId, {
      items: [...setlist.items, ...newItems],
      updatedAt: now,
      localDirty: 1,
    });
    await db.syncKV.put({ key: HAS_USER_EDITED_KV_KEY, value: '1' });
  });

  return newItems;
}

export async function addDividerToSetlist(
  setlistId: string,
  label = 'Set 1',
): Promise<SetlistItem> {
  const now = Date.now();
  const divider: SetlistItem = {
    id: crypto.randomUUID(),
    type: 'divider',
    label: label.trim() || 'Set 1',
  };

  await db.transaction('rw', db.setlists, db.syncKV, async () => {
    const setlist = await db.setlists.get(setlistId);
    if (!setlist || setlist.deletedAt !== null) {
      throw new Error('Setlist not found.');
    }
    await db.setlists.update(setlistId, {
      items: [...setlist.items, divider],
      updatedAt: now,
      localDirty: 1,
    });
    await db.syncKV.put({ key: HAS_USER_EDITED_KV_KEY, value: '1' });
  });

  return divider;
}

export async function updateSetlistDividerLabel(
  setlistId: string,
  itemId: string,
  label: string,
): Promise<void> {
  const trimmed = label.trim() || 'Section';
  const now = Date.now();

  await db.transaction('rw', db.setlists, db.syncKV, async () => {
    const setlist = await db.setlists.get(setlistId);
    if (!setlist || setlist.deletedAt !== null) return;

    const idx = setlist.items.findIndex(
      (item) => item.id === itemId && item.type === 'divider',
    );
    if (idx === -1) return;

    const existing = setlist.items[idx];
    if (existing.type !== 'divider' || existing.label === trimmed) return;

    const nextItems = setlist.items.slice();
    nextItems[idx] = { ...existing, label: trimmed };

    await db.setlists.update(setlistId, {
      items: nextItems,
      updatedAt: now,
      localDirty: 1,
    });
    await db.syncKV.put({ key: HAS_USER_EDITED_KV_KEY, value: '1' });
  });
}

export async function removeSetlistItem(
  setlistId: string,
  itemId: string,
): Promise<void> {
  const now = Date.now();

  await db.transaction('rw', db.setlists, db.syncKV, async () => {
    const setlist = await db.setlists.get(setlistId);
    if (!setlist || setlist.deletedAt !== null) return;

    const nextItems = setlist.items.filter((item) => item.id !== itemId);
    if (nextItems.length === setlist.items.length) return;

    await db.setlists.update(setlistId, {
      items: nextItems,
      updatedAt: now,
      localDirty: 1,
    });
    await db.syncKV.put({ key: HAS_USER_EDITED_KV_KEY, value: '1' });
  });
}

export async function reorderSetlistItems(
  setlistId: string,
  orderedItemIds: string[],
): Promise<void> {
  const now = Date.now();

  await db.transaction('rw', db.setlists, db.syncKV, async () => {
    const setlist = await db.setlists.get(setlistId);
    if (!setlist || setlist.deletedAt !== null) return;

    const byId = new Map(setlist.items.map((item) => [item.id, item]));
    const nextItems: SetlistItem[] = [];
    const seen = new Set<string>();

    for (const id of orderedItemIds) {
      const item = byId.get(id);
      if (item && !seen.has(id)) {
        nextItems.push(item);
        seen.add(id);
      }
    }

    for (const item of setlist.items) {
      if (!seen.has(item.id)) {
        nextItems.push(item);
      }
    }

    await db.setlists.update(setlistId, {
      items: nextItems,
      updatedAt: now,
      localDirty: 1,
    });
    await db.syncKV.put({ key: HAS_USER_EDITED_KV_KEY, value: '1' });
  });
}

export { markUserEdited };
