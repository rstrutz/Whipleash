import {
  INSTRUMENT_ROLE_IDS,
  INSTRUMENT_ROLE_LABELS,
  isUnknownSongBlock,
  type InstrumentRoleId,
  type SongBlock,
} from '../db/schema';
import { normalizeBlockInstruments } from '../sync/validators';

export function formatBlockInstrumentLabels(roles: readonly InstrumentRoleId[]): string {
  return roles.map((role) => INSTRUMENT_ROLE_LABELS[role]).join(', ');
}

export const SONG_INSTRUMENT_FILTER_KEY = 'whipleash:songInstrumentFilter';

export interface StoredSongInstrumentFilter {
  roles: InstrumentRoleId[];
  hideUntagged: boolean;
}

export interface EffectiveSongInstrumentFilter {
  /** True when the song has >= 1 element with an instrument role tag. */
  isVisible: boolean;
  /** Distinct roles present on >= 1 element in the current song, in canonical order. */
  presentRoles: InstrumentRoleId[];
  /** Stored roles that apply to this song; empty means "All". */
  activeRoles: InstrumentRoleId[];
  /** Effective hideUntagged flag (only active when >= 1 role filter is active). */
  hideUntagged: boolean;
  /** True when >= 1 role filter is actively narrowing this song. */
  isFiltering: boolean;
  /** Count of untagged elements in the current song. */
  untaggedCount: number;
}

export const DEFAULT_STORED_INSTRUMENT_FILTER: StoredSongInstrumentFilter = {
  roles: [],
  hideUntagged: false,
};

function getSafeStorage(storage?: Storage | null): Storage | null {
  if (storage !== undefined) return storage;
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

/**
 * Defensively reads bounded device-local `whipleash:songInstrumentFilter` preferences.
 * Never throws on malformed JSON, corrupt values, or restricted storage.
 */
export function readSongInstrumentFilter(storage?: Storage | null): StoredSongInstrumentFilter {
  const store = getSafeStorage(storage);
  if (!store) return { ...DEFAULT_STORED_INSTRUMENT_FILTER, roles: [] };
  try {
    const raw = store.getItem(SONG_INSTRUMENT_FILTER_KEY);
    if (!raw) return { ...DEFAULT_STORED_INSTRUMENT_FILTER, roles: [] };
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return { ...DEFAULT_STORED_INSTRUMENT_FILTER, roles: [] };
    }
    const rec = parsed as Record<string, unknown>;
    const roles = normalizeBlockInstruments(rec.roles) ?? [];
    const hideUntagged = rec.hideUntagged === true;
    return { roles, hideUntagged };
  } catch {
    return { ...DEFAULT_STORED_INSTRUMENT_FILTER, roles: [] };
  }
}

/**
 * Writes fixed-shape `{ roles, hideUntagged }` JSON to device-local `localStorage`
 * (strictly never synced to cloud).
 */
export function writeSongInstrumentFilter(
  next: StoredSongInstrumentFilter,
  storage?: Storage | null,
): StoredSongInstrumentFilter {
  const normalized: StoredSongInstrumentFilter = {
    roles: normalizeBlockInstruments(next.roles) ?? [],
    hideUntagged: Boolean(next.hideUntagged),
  };
  const store = getSafeStorage(storage);
  if (store) {
    try {
      store.setItem(SONG_INSTRUMENT_FILTER_KEY, JSON.stringify(normalized));
    } catch {
      // Ignore storage quota / private-mode write errors
    }
  }
  return normalized;
}

/**
 * Returns valid normalized instrument roles attached to a SongBlock (empty for untagged).
 */
export function getBlockInstrumentRoles(block: SongBlock): InstrumentRoleId[] {
  if (isUnknownSongBlock(block)) return [];
  return normalizeBlockInstruments(block.instruments) ?? [];
}

/**
 * Collects distinct instrument roles tagged across a song's blocks in canonical order.
 */
export function getSongPresentInstrumentRoles(blocks: readonly SongBlock[]): InstrumentRoleId[] {
  const present = new Set<InstrumentRoleId>();
  for (const block of blocks) {
    for (const role of getBlockInstrumentRoles(block)) {
      present.add(role);
    }
  }
  if (present.size === 0) return [];
  return INSTRUMENT_ROLE_IDS.filter((id) => present.has(id));
}

/**
 * Computes the effective filter for a specific song using smart device-local carryover:
 * - Auto-hidden (`isVisible: false`) when 0 elements in the song have instrument tags.
 * - Applies `stored.roles` ONLY if >= 1 stored role exists on this song; otherwise cleanly
 *   falls back to `All` (`activeRoles: []`) without mutating/wiping `stored`.
 */
export function resolveEffectiveSongInstrumentFilter(
  blocks: readonly SongBlock[],
  stored: StoredSongInstrumentFilter,
): EffectiveSongInstrumentFilter {
  const presentRoles = getSongPresentInstrumentRoles(blocks);
  let untaggedCount = 0;
  for (const block of blocks) {
    if (getBlockInstrumentRoles(block).length === 0) {
      untaggedCount += 1;
    }
  }

  if (presentRoles.length === 0) {
    return {
      isVisible: false,
      presentRoles: [],
      activeRoles: [],
      hideUntagged: false,
      isFiltering: false,
      untaggedCount,
    };
  }

  const presentSet = new Set<InstrumentRoleId>(presentRoles);
  const activeRoles = stored.roles.filter((role) => presentSet.has(role));

  if (activeRoles.length === 0) {
    return {
      isVisible: true,
      presentRoles,
      activeRoles: [],
      hideUntagged: false,
      isFiltering: false,
      untaggedCount,
    };
  }

  return {
    isVisible: true,
    presentRoles,
    activeRoles,
    hideUntagged: Boolean(stored.hideUntagged),
    isFiltering: true,
    untaggedCount,
  };
}

/**
 * Multi-select OR filtering:
 * - When `All` (`!effective.isFiltering`), returns all blocks unchanged.
 * - When filtering, shows blocks matching ANY active role, plus untagged blocks
 *   unless `effective.hideUntagged` is true.
 */
export function filterSongBlocksByInstrument(
  blocks: readonly SongBlock[],
  effective: EffectiveSongInstrumentFilter,
): SongBlock[] {
  if (!effective.isFiltering || effective.activeRoles.length === 0) {
    return blocks.slice();
  }
  const activeSet = new Set<InstrumentRoleId>(effective.activeRoles);
  return blocks.filter((block) => {
    const roles = getBlockInstrumentRoles(block);
    if (roles.length === 0) {
      return !effective.hideUntagged;
    }
    return roles.some((role) => activeSet.has(role));
  });
}

/**
 * Toggles a single role button in the filter bar against the song's currently effective
 * active roles so tapping a role while carryover fell back to `All` selects just that role,
 * and deselecting the last active role cleanly returns to `All`.
 */
export function toggleSongInstrumentRole(
  stored: StoredSongInstrumentFilter,
  effectiveActiveRoles: readonly InstrumentRoleId[],
  role: InstrumentRoleId,
): StoredSongInstrumentFilter {
  const nextSet = new Set<InstrumentRoleId>(effectiveActiveRoles);
  if (nextSet.has(role)) {
    nextSet.delete(role);
  } else {
    nextSet.add(role);
  }
  const nextRoles = INSTRUMENT_ROLE_IDS.filter((id) => nextSet.has(id));
  return {
    roles: nextRoles,
    hideUntagged: stored.hideUntagged,
  };
}

/**
 * Merges a drag-reorder of visible (filtered) block IDs back into the song's full
 * block ID array so hidden blocks remain anchored at their exact original indices.
 */
export function mergeFilteredBlockOrder(
  allBlockIds: readonly string[],
  reorderedVisibleIds: readonly string[],
): string[] {
  const visibleSet = new Set(reorderedVisibleIds);
  let cursor = 0;
  return allBlockIds.map((id) => {
    if (!visibleSet.has(id)) return id;
    const replacement = reorderedVisibleIds[cursor];
    cursor += 1;
    return replacement ?? id;
  });
}
