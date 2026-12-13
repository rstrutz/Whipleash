export const SETLIST_EXPORT_CONFIG_KEY = 'whipleash:setlistExportConfig';
export const SETLIST_EXPORT_OVERRIDES_KEY = 'whipleash:setlistExportOverrides';
export const MAX_SETLIST_EXPORT_OVERRIDE_SETLISTS = 20;

export const SONG_FIELD_KEYS = [
  'artist',
  'length',
  'key',
  'tuning',
  'capo',
  'bpm',
  'timeSignature',
  'startingNote',
  'endingNote',
  'instrument',
  'notes',
] as const;

export type SongFieldKey = (typeof SONG_FIELD_KEYS)[number];
export type SetlistExportFieldId = SongFieldKey;

export const DEFAULT_SETLIST_EXPORT_FIELD_ORDER: readonly SetlistExportFieldId[] = SONG_FIELD_KEYS;

export interface SetlistExportConfig {
  // Song-level toggleable fields (overridable per itemId)
  artist: boolean;
  length: boolean;
  key: boolean;
  tuning: boolean;
  capo: boolean;
  bpm: boolean;
  timeSignature: boolean;
  startingNote: boolean;
  endingNote: boolean;
  instrument: boolean;
  notes: boolean;

  // Setlist-level formatting & intelligence toggles
  counts: boolean;
  setDuration: boolean;
  dashes: boolean;
  wallClockTimes: boolean;
  tuningSwitches: boolean;
  deletedSongs: boolean;

  // Optional custom field order after pinned Title (omitted when default)
  fieldOrder?: SetlistExportFieldId[];
}

export const DEFAULT_SETLIST_EXPORT_CONFIG: SetlistExportConfig = {
  length: true,
  counts: true,
  setDuration: true,
  dashes: true,
  wallClockTimes: true,
  notes: true,
  artist: false,
  key: false,
  tuning: false,
  capo: false,
  bpm: false,
  timeSignature: false,
  startingNote: false,
  endingNote: false,
  instrument: false,
  tuningSwitches: false,
  deletedSongs: false,
};

export type SetlistItemFieldOverrides = Partial<Record<SongFieldKey, boolean>>;
export type SetlistExportOverridesMap = Record<string, Record<string, SetlistItemFieldOverrides>>;

const SONG_FIELD_SET = new Set<string>(SONG_FIELD_KEYS);

export function sanitizeSetlistFieldOrder(raw: unknown): SetlistExportFieldId[] | undefined {
  if (!Array.isArray(raw)) return undefined;

  const ordered: SetlistExportFieldId[] = [];
  const seen = new Set<string>();
  for (const entry of raw) {
    if (typeof entry === 'string' && SONG_FIELD_SET.has(entry) && !seen.has(entry)) {
      seen.add(entry);
      ordered.push(entry as SetlistExportFieldId);
    }
  }
  for (const key of DEFAULT_SETLIST_EXPORT_FIELD_ORDER) {
    if (!seen.has(key)) {
      ordered.push(key);
    }
  }

  const isDefault = ordered.every(
    (field, idx) => field === DEFAULT_SETLIST_EXPORT_FIELD_ORDER[idx],
  );
  return isDefault ? undefined : ordered;
}

export function getEffectiveSetlistFieldOrder(
  config: Pick<SetlistExportConfig, 'fieldOrder'>,
): SetlistExportFieldId[] {
  return config.fieldOrder ? [...config.fieldOrder] : [...DEFAULT_SETLIST_EXPORT_FIELD_ORDER];
}

export function sanitizeSetlistExportConfig(raw: unknown): SetlistExportConfig {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ...DEFAULT_SETLIST_EXPORT_CONFIG };
  }
  const obj = raw as Record<string, unknown>;
  const fieldOrder = sanitizeSetlistFieldOrder(obj.fieldOrder);

  return {
    length: typeof obj.length === 'boolean' ? obj.length : DEFAULT_SETLIST_EXPORT_CONFIG.length,
    counts: typeof obj.counts === 'boolean' ? obj.counts : DEFAULT_SETLIST_EXPORT_CONFIG.counts,
    setDuration:
      typeof obj.setDuration === 'boolean'
        ? obj.setDuration
        : DEFAULT_SETLIST_EXPORT_CONFIG.setDuration,
    dashes: typeof obj.dashes === 'boolean' ? obj.dashes : DEFAULT_SETLIST_EXPORT_CONFIG.dashes,
    wallClockTimes:
      typeof obj.wallClockTimes === 'boolean'
        ? obj.wallClockTimes
        : DEFAULT_SETLIST_EXPORT_CONFIG.wallClockTimes,
    notes: typeof obj.notes === 'boolean' ? obj.notes : DEFAULT_SETLIST_EXPORT_CONFIG.notes,
    artist: typeof obj.artist === 'boolean' ? obj.artist : DEFAULT_SETLIST_EXPORT_CONFIG.artist,
    key: typeof obj.key === 'boolean' ? obj.key : DEFAULT_SETLIST_EXPORT_CONFIG.key,
    tuning: typeof obj.tuning === 'boolean' ? obj.tuning : DEFAULT_SETLIST_EXPORT_CONFIG.tuning,
    capo: typeof obj.capo === 'boolean' ? obj.capo : DEFAULT_SETLIST_EXPORT_CONFIG.capo,
    bpm: typeof obj.bpm === 'boolean' ? obj.bpm : DEFAULT_SETLIST_EXPORT_CONFIG.bpm,
    timeSignature:
      typeof obj.timeSignature === 'boolean'
        ? obj.timeSignature
        : DEFAULT_SETLIST_EXPORT_CONFIG.timeSignature,
    startingNote:
      typeof obj.startingNote === 'boolean'
        ? obj.startingNote
        : DEFAULT_SETLIST_EXPORT_CONFIG.startingNote,
    endingNote:
      typeof obj.endingNote === 'boolean'
        ? obj.endingNote
        : DEFAULT_SETLIST_EXPORT_CONFIG.endingNote,
    instrument:
      typeof obj.instrument === 'boolean'
        ? obj.instrument
        : DEFAULT_SETLIST_EXPORT_CONFIG.instrument,
    tuningSwitches:
      typeof obj.tuningSwitches === 'boolean'
        ? obj.tuningSwitches
        : DEFAULT_SETLIST_EXPORT_CONFIG.tuningSwitches,
    deletedSongs:
      typeof obj.deletedSongs === 'boolean'
        ? obj.deletedSongs
        : DEFAULT_SETLIST_EXPORT_CONFIG.deletedSongs,
    ...(fieldOrder ? { fieldOrder } : {}),
  };
}

export function readSetlistExportConfig(): SetlistExportConfig {
  if (typeof window === 'undefined') return { ...DEFAULT_SETLIST_EXPORT_CONFIG };
  try {
    const raw = window.localStorage.getItem(SETLIST_EXPORT_CONFIG_KEY);
    if (!raw) return { ...DEFAULT_SETLIST_EXPORT_CONFIG };
    return sanitizeSetlistExportConfig(JSON.parse(raw) as unknown);
  } catch {
    return { ...DEFAULT_SETLIST_EXPORT_CONFIG };
  }
}

export function writeSetlistExportConfig(
  patchOrFull: Partial<SetlistExportConfig>,
): SetlistExportConfig {
  const merged = sanitizeSetlistExportConfig({
    ...readSetlistExportConfig(),
    ...patchOrFull,
  });
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(SETLIST_EXPORT_CONFIG_KEY, JSON.stringify(merged));
    } catch {
      // Ignore storage quota/restriction errors
    }
  }
  return merged;
}

function sanitizeOverridesForSetlist(
  raw: unknown,
): Record<string, SetlistItemFieldOverrides> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const cleaned: Record<string, SetlistItemFieldOverrides> = {};
  for (const [itemId, fields] of Object.entries(raw as Record<string, unknown>)) {
    if (!itemId || !fields || typeof fields !== 'object' || Array.isArray(fields)) continue;
    const itemClean: SetlistItemFieldOverrides = {};
    for (const [key, val] of Object.entries(fields as Record<string, unknown>)) {
      if (SONG_FIELD_SET.has(key) && typeof val === 'boolean') {
        itemClean[key as SongFieldKey] = val;
      }
    }
    if (Object.keys(itemClean).length > 0) {
      cleaned[itemId] = itemClean;
    }
  }
  return cleaned;
}

export function readAllSetlistExportOverrides(): SetlistExportOverridesMap {
  if (typeof window === 'undefined') return {};
  try {
    const raw = window.localStorage.getItem(SETLIST_EXPORT_OVERRIDES_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out: SetlistExportOverridesMap = {};
    for (const [setlistId, items] of Object.entries(parsed as Record<string, unknown>)) {
      if (!setlistId) continue;
      const sanitized = sanitizeOverridesForSetlist(items);
      if (Object.keys(sanitized).length > 0) {
        out[setlistId] = sanitized;
      }
    }
    return out;
  } catch {
    return {};
  }
}

export function readSetlistExportOverrides(
  setlistId: string,
): Record<string, SetlistItemFieldOverrides> {
  const all = readAllSetlistExportOverrides();
  return all[setlistId] ?? {};
}

/**
 * Persists per-item field overrides for a setlist in `whipleash:setlistExportOverrides`,
 * enforcing the 20-setlist LRU cap.
 */
export function writeSetlistExportOverrides(
  setlistId: string,
  overrides: Record<string, SetlistItemFieldOverrides>,
): Record<string, SetlistItemFieldOverrides> {
  const cleaned = sanitizeOverridesForSetlist(overrides);
  const all = readAllSetlistExportOverrides();

  // Delete first so re-insertion refreshes recency order at the tail
  delete all[setlistId];
  if (Object.keys(cleaned).length > 0) {
    all[setlistId] = cleaned;
  }

  const keys = Object.keys(all);
  if (keys.length > MAX_SETLIST_EXPORT_OVERRIDE_SETLISTS) {
    const overflow = keys.length - MAX_SETLIST_EXPORT_OVERRIDE_SETLISTS;
    for (let i = 0; i < overflow; i += 1) {
      delete all[keys[i]];
    }
  }

  if (typeof window !== 'undefined') {
    try {
      if (Object.keys(all).length === 0) {
        window.localStorage.removeItem(SETLIST_EXPORT_OVERRIDES_KEY);
      } else {
        window.localStorage.setItem(SETLIST_EXPORT_OVERRIDES_KEY, JSON.stringify(all));
      }
    } catch {
      // Ignore storage quota/restriction errors
    }
  }

  return cleaned;
}
