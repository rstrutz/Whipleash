import { db as defaultDb, type WhipleashDB } from '../index';
import {
  isChordsBlock,
  isTextContentBlock,
  type ChordSection,
  type EpochMs,
  type SongMetadata,
} from '../schema';
import { serializeSyncKVValue } from '../syncKV';

export const PENDING_FLUSHES_KEY = 'whipleash:pendingSongFlushes';

export type PendingFlushEntry =
  | { kind: 'blockContent'; songId: string; blockId: string; content: string; updatedAt: EpochMs }
  | {
      kind: 'chordsSections';
      songId: string;
      blockId: string;
      sections: ChordSection[];
      updatedAt: EpochMs;
    }
  | { kind: 'songTitle'; songId: string; title: string; updatedAt: EpochMs }
  | { kind: 'songMetadata'; songId: string; metadata: SongMetadata; updatedAt: EpochMs };

type PendingWalListener = (hasPending: boolean) => void;

const walListeners = new Set<PendingWalListener>();
let lastWalTimestamp = 0;

/**
 * Generates monotonically increasing EpochMs timestamps so rapid sequential
 * WAL flushes within the same millisecond have deterministic ordering.
 */
export function nextWalTimestamp(now = Date.now()): EpochMs {
  const next = now > lastWalTimestamp ? now : lastWalTimestamp + 1;
  lastWalTimestamp = next;
  return next;
}

export function blockWalKey(songId: string, blockId: string): string {
  return `${songId}:block:${blockId}`;
}

export function songTitleWalKey(songId: string): string {
  return `${songId}:title`;
}

export function songMetadataWalKey(songId: string): string {
  return `${songId}:metadata`;
}

export function readPendingFlushMap(): Record<string, PendingFlushEntry> {
  if (typeof window === 'undefined') return {};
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

function notifyWalListeners(hasPending: boolean): void {
  for (const listener of walListeners) {
    try {
      listener(hasPending);
    } catch {
      // Ignore subscriber errors
    }
  }
}

function writePendingFlushMap(map: Record<string, PendingFlushEntry>): void {
  const hasEntries = Object.keys(map).length > 0;
  if (typeof window !== 'undefined') {
    try {
      if (!hasEntries) {
        window.sessionStorage.removeItem(PENDING_FLUSHES_KEY);
      } else {
        window.sessionStorage.setItem(PENDING_FLUSHES_KEY, JSON.stringify(map));
      }
    } catch {
      // Ignore storage errors in restricted environments
    }
  }
  notifyWalListeners(hasEntries);
}

export function hasPendingWalFlushes(): boolean {
  return Object.keys(readPendingFlushMap()).length > 0;
}

export function subscribePendingWal(listener: PendingWalListener): () => void {
  walListeners.add(listener);
  return () => {
    walListeners.delete(listener);
  };
}

export function stagePendingFlush(key: string, entry: PendingFlushEntry): void {
  const map = readPendingFlushMap();
  map[key] = entry;
  writePendingFlushMap(map);
}

export function clearPendingFlush(key: string, updatedAt: EpochMs): void {
  const map = readPendingFlushMap();
  const existing = map[key];
  if (existing && existing.updatedAt === updatedAt) {
    delete map[key];
    writePendingFlushMap(map);
  }
}

export function removePendingFlush(key: string): void {
  const map = readPendingFlushMap();
  if (key in map) {
    delete map[key];
    writePendingFlushMap(map);
  }
}

export function removeSongPendingFlushes(songId: string): void {
  const map = readPendingFlushMap();
  let removed = false;
  for (const [key, entry] of Object.entries(map)) {
    if (entry?.songId === songId) {
      delete map[key];
      removed = true;
    }
  }
  if (removed) {
    writePendingFlushMap(map);
  }
}

export function clearAllPendingFlushes(): void {
  writePendingFlushMap({});
}

/**
 * Replays any transient unload-interrupted block content (Lyrics, Notes, Tab),
 * song title, or song metadata writes into Dexie on startup in deterministic
 * updatedAt order so abrupt reloads before IDB commit are lossless.
 */
export async function replayPendingSongFlushes(
  database: WhipleashDB = defaultDb,
): Promise<void> {
  const snapshot = readPendingFlushMap();
  const entries = Object.entries(snapshot);
  if (entries.length === 0) return;

  const bySong = new Map<string, PendingFlushEntry[]>();
  for (const [, entry] of entries) {
    if (!entry || typeof entry.songId !== 'string' || typeof entry.updatedAt !== 'number') {
      continue;
    }
    const list = bySong.get(entry.songId) ?? [];
    list.push(entry);
    bySong.set(entry.songId, list);
  }

  try {
    await database.transaction('rw', database.songs, database.syncKV, async () => {
      let anyChanged = false;

      for (const [songId, songEntries] of bySong.entries()) {
        const existing = await database.songs.get(songId);
        if (!existing || existing.deletedAt !== null) continue;

        // Apply entries in deterministic ascending updatedAt order
        songEntries.sort((a, b) => a.updatedAt - b.updatedAt);

        let changed = false;
        let nextTitle = existing.title;
        let nextMetadata = existing.metadata;
        let nextBlocks = existing.blocks;
        let maxUpdatedAt = existing.updatedAt;

        for (const entry of songEntries) {
          if (entry.updatedAt < existing.updatedAt) continue;

          if (
            entry.kind === 'blockContent' &&
            typeof entry.blockId === 'string' &&
            typeof entry.content === 'string'
          ) {
            const idx = nextBlocks.findIndex((b) => b.id === entry.blockId);
            if (idx !== -1 && isTextContentBlock(nextBlocks[idx])) {
              if (nextBlocks === existing.blocks) {
                nextBlocks = existing.blocks.slice();
              }
              nextBlocks[idx] = { ...nextBlocks[idx], content: entry.content };
              maxUpdatedAt = Math.max(maxUpdatedAt, entry.updatedAt);
              changed = true;
            }
          } else if (
            entry.kind === 'chordsSections' &&
            typeof entry.blockId === 'string' &&
            Array.isArray(entry.sections)
          ) {
            const idx = nextBlocks.findIndex((b) => b.id === entry.blockId);
            if (idx !== -1 && isChordsBlock(nextBlocks[idx])) {
              if (nextBlocks === existing.blocks) {
                nextBlocks = existing.blocks.slice();
              }
              nextBlocks[idx] = { ...nextBlocks[idx], sections: entry.sections };
              maxUpdatedAt = Math.max(maxUpdatedAt, entry.updatedAt);
              changed = true;
            }
          } else if (entry.kind === 'songTitle' && typeof entry.title === 'string') {
            const trimmed = entry.title.trim();
            if (trimmed) {
              nextTitle = trimmed;
              maxUpdatedAt = Math.max(maxUpdatedAt, entry.updatedAt);
              changed = true;
            }
          } else if (
            entry.kind === 'songMetadata' &&
            entry.metadata &&
            typeof entry.metadata === 'object'
          ) {
            nextMetadata = entry.metadata;
            maxUpdatedAt = Math.max(maxUpdatedAt, entry.updatedAt);
            changed = true;
          }
        }

        if (changed) {
          anyChanged = true;
          await database.songs.update(songId, {
            title: nextTitle,
            metadata: nextMetadata,
            blocks: nextBlocks,
            updatedAt: maxUpdatedAt,
            localDirty: 1,
          });
        }
      }

      if (anyChanged) {
        await database.syncKV.put({
          key: 'hasUserEdited',
          value: serializeSyncKVValue<'hasUserEdited'>(true),
        });
      }
    });
  } finally {
    // Only clear entries that were part of this snapshot (preserves concurrent newer writes)
    const current = readPendingFlushMap();
    let modified = false;
    for (const [key, snapEntry] of entries) {
      if (current[key] && current[key].updatedAt === snapEntry.updatedAt) {
        delete current[key];
        modified = true;
      }
    }
    if (modified) {
      writePendingFlushMap(current);
    }
  }
}
