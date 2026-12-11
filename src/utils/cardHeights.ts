import { isFileBlock, isUnknownSongBlock, type SongBlock } from '../db/schema';

export const CARD_HEIGHTS_STORAGE_KEY = 'whipleash:cardHeights';
export const CARD_HEIGHTS_MAX_ENTRIES = 100;
export const MIN_CARD_HEIGHT_PX = 160;
export const MAX_CARD_HEIGHT_PX = 1200;
export const CARD_HEIGHT_KEY_STEP_PX = 24;
export const CARD_HEIGHT_KEY_LARGE_STEP_PX = 80;

const RESIZABLE_BLOCK_TYPES = new Set([
  'lyrics',
  'chords',
  'tab',
  'score',
  'pdf',
  'notes',
]);

/**
 * Returns true when an inline song element card supports Desktop/Tablet
 * vertical height resizing (excludes Audio, YouTube, non-image Files, and unknown blocks).
 */
export function isCardHeightResizable(block: SongBlock): boolean {
  if (isUnknownSongBlock(block)) return false;
  if (RESIZABLE_BLOCK_TYPES.has(block.type)) return true;
  if (isFileBlock(block)) {
    return block.mimeType.toLowerCase().startsWith('image/');
  }
  return false;
}

export function clampCardHeight(heightPx: number): number {
  if (!Number.isFinite(heightPx)) return MIN_CARD_HEIGHT_PX;
  return Math.round(Math.min(MAX_CARD_HEIGHT_PX, Math.max(MIN_CARD_HEIGHT_PX, heightPx)));
}

export function readCardHeights(): Record<string, number> {
  if (typeof window === 'undefined') return {};
  try {
    const raw = window.localStorage.getItem(CARD_HEIGHTS_STORAGE_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};

    const clean: Record<string, number> = {};
    for (const [blockId, val] of Object.entries(parsed as Record<string, unknown>)) {
      if (
        typeof blockId === 'string' &&
        blockId.length > 0 &&
        typeof val === 'number' &&
        Number.isFinite(val)
      ) {
        clean[blockId] = clampCardHeight(val);
      }
    }
    return clean;
  } catch {
    return {};
  }
}

function writeCardHeightsMap(map: Record<string, number>): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(CARD_HEIGHTS_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // Ignore storage quota/private-mode errors
  }
}

export function getCardHeight(blockId: string): number | undefined {
  if (!blockId) return undefined;
  const map = readCardHeights();
  return Object.prototype.hasOwnProperty.call(map, blockId) ? map[blockId] : undefined;
}

/**
 * Persists a device-local custom height for a block with LRU 100-entry capping.
 */
export function writeCardHeight(blockId: string, heightPx: number): number {
  const clamped = clampCardHeight(heightPx);
  if (typeof window === 'undefined' || !blockId) return clamped;

  const map = readCardHeights();
  if (Object.prototype.hasOwnProperty.call(map, blockId)) {
    delete map[blockId];
  }
  map[blockId] = clamped;

  const keys = Object.keys(map);
  if (keys.length > CARD_HEIGHTS_MAX_ENTRIES) {
    const overflow = keys.length - CARD_HEIGHTS_MAX_ENTRIES;
    for (let i = 0; i < overflow; i += 1) {
      delete map[keys[i]];
    }
  }

  writeCardHeightsMap(map);
  return clamped;
}

export function deleteCardHeight(blockId: string): boolean {
  if (typeof window === 'undefined' || !blockId) return false;
  const map = readCardHeights();
  if (!Object.prototype.hasOwnProperty.call(map, blockId)) return false;
  delete map[blockId];
  writeCardHeightsMap(map);
  return true;
}

/**
 * Prunes custom card height entries when blocks are deleted or songs are purged.
 */
export function pruneCardHeights(blockIds: Iterable<string>): number {
  if (typeof window === 'undefined') return 0;
  const ids = new Set(blockIds);
  if (ids.size === 0) return 0;

  const map = readCardHeights();
  let removed = 0;
  for (const id of ids) {
    if (Object.prototype.hasOwnProperty.call(map, id)) {
      delete map[id];
      removed += 1;
    }
  }
  if (removed > 0) {
    writeCardHeightsMap(map);
  }
  return removed;
}
