import {
  ALLOWED_FOLDER_COLORS,
  ALLOWED_FOLDER_ICONS,
  BLUEPRINT_BLOCK_TYPES,
  CANONICAL_PITCHES,
  INSTRUMENT_ROLE_IDS,
  isUnknownSongBlock,
  KNOWN_SONG_BLOCK_TYPES,
  SUPPORTED_SCHEMA_VERSION,
  type AllowedFolderIcon,
  type AudioBlock,
  type BlueprintBlockType,
  type CanonicalPitch,
  type ChordItem,
  type ChordSection,
  type ChordsBlock,
  type EpochMs,
  type FileBlock,
  type Folder,
  type FolderColorId,
  type FolderSongBlueprint,
  type InstrumentRoleId,
  type KnownSongBlockType,
  type LyricsBlock,
  type NotesBlock,
  type PdfBlock,
  type SavedAudioLoop,
  type ScoreBlock,
  type Setlist,
  type SetlistItem,
  type Song,
  type SongBlock,
  type SongMetadata,
  type TabBlock,
  type UnknownSongBlock,
  type YoutubeBlock,
} from '../db/schema';
import { SyncSchemaTooNewError, SyncValidationError } from './errors';

export {
  ALLOWED_FOLDER_COLORS,
  ALLOWED_FOLDER_ICONS,
  type AllowedFolderIcon,
  type FolderColorId,
};

export const MAX_AUDIO_LOOP_LABEL_CHARS = 40;
export const MIN_AUDIO_LOOP_DURATION_SEC = 0.25;
export const MAX_SETLIST_NOTE_CHARS = 80;
export const MAX_SETLIST_BREAK_MINUTES = 180;

const SETLIST_START_TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

const ALLOWED_FOLDER_ICON_SET = new Set<string>(ALLOWED_FOLDER_ICONS);
const ALLOWED_FOLDER_COLOR_SET = new Set<string>(ALLOWED_FOLDER_COLORS);
const BLUEPRINT_BLOCK_TYPE_SET = new Set<string>(BLUEPRINT_BLOCK_TYPES);
const INSTRUMENT_ROLE_ID_SET = new Set<string>(INSTRUMENT_ROLE_IDS);
const KNOWN_BLOCK_TYPE_SET = new Set<string>(KNOWN_SONG_BLOCK_TYPES);
const CANONICAL_PITCH_SET = new Set<string>(CANONICAL_PITCHES);
const MAX_BLUEPRINT_META_CHARS = 64;

// ---------------------------------------------------------------------------
// Cloud DTO & Envelope Contracts (V2-native, schemaVersion: 2)
// ---------------------------------------------------------------------------

export type RemoteFolderDTO = Omit<Folder, 'localDirty'>;
export type RemoteSetlistDTO = Omit<Setlist, 'localDirty'>;
export type RemoteSongDTO = Omit<Song, 'localDirty'>;

export interface FoldersFileEnvelope {
  schemaVersion: typeof SUPPORTED_SCHEMA_VERSION;
  updatedAt: EpochMs;
  folders: RemoteFolderDTO[];
}

export interface SetlistsFileEnvelope {
  schemaVersion: typeof SUPPORTED_SCHEMA_VERSION;
  updatedAt: EpochMs;
  setlists: RemoteSetlistDTO[];
}

export interface SongFileEnvelope {
  schemaVersion: typeof SUPPORTED_SCHEMA_VERSION;
  song: RemoteSongDTO;
}

// ---------------------------------------------------------------------------
// Internal Runtime Narrowing Helpers
// ---------------------------------------------------------------------------

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

function isCanonicalPitch(value: unknown): value is CanonicalPitch {
  return typeof value === 'string' && CANONICAL_PITCH_SET.has(value);
}

function roundToTenth(value: number): number {
  return Math.round(value * 10) / 10;
}

export function normalizeFolderIcon(raw: unknown): AllowedFolderIcon {
  if (typeof raw === 'string' && ALLOWED_FOLDER_ICON_SET.has(raw)) {
    return raw as AllowedFolderIcon;
  }
  return 'folder';
}

export function normalizeFolderColor(raw: unknown): FolderColorId | undefined {
  if (typeof raw === 'string' && ALLOWED_FOLDER_COLOR_SET.has(raw)) {
    return raw as FolderColorId;
  }
  return undefined;
}

/**
 * Validates optional 24-hour HH:MM setlist start time (00:00-23:59); omits invalid values.
 */
export function normalizeSetlistStartTime(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  return SETLIST_START_TIME_RE.test(trimmed) ? trimmed : undefined;
}

/**
 * Validates optional divider break duration (integer 0-180 minutes); omits invalid values.
 */
export function normalizeSetlistBreakMinutes(raw: unknown): number | undefined {
  if (
    typeof raw === 'number' &&
    Number.isFinite(raw) &&
    Number.isInteger(raw) &&
    raw >= 0 &&
    raw <= MAX_SETLIST_BREAK_MINUTES
  ) {
    return raw;
  }
  return undefined;
}

/**
 * Validates and sanitizes an optional FolderSongBlueprint, preserving only
 * unique authoring block types (`lyrics` | `chords` | `tab` | `notes`) in order
 * plus bounded optional `tuning`, `instrument`, and `timeSignature`.
 * Never retains song content, media IDs, or unrecognized keys.
 */
export function normalizeFolderSongBlueprint(raw: unknown): FolderSongBlueprint | undefined {
  if (!isPlainRecord(raw)) return undefined;

  const blockTypes: BlueprintBlockType[] = [];
  const seen = new Set<string>();
  if (Array.isArray(raw.blockTypes)) {
    for (const item of raw.blockTypes) {
      if (typeof item === 'string' && BLUEPRINT_BLOCK_TYPE_SET.has(item) && !seen.has(item)) {
        seen.add(item);
        blockTypes.push(item as BlueprintBlockType);
      }
    }
  }

  const tuning =
    typeof raw.tuning === 'string' ? raw.tuning.trim().slice(0, MAX_BLUEPRINT_META_CHARS) : '';
  const instrument =
    typeof raw.instrument === 'string'
      ? raw.instrument.trim().slice(0, MAX_BLUEPRINT_META_CHARS)
      : '';
  const timeSignature =
    typeof raw.timeSignature === 'string'
      ? raw.timeSignature.trim().slice(0, 16)
      : '';

  if (blockTypes.length === 0 && !tuning && !instrument && !timeSignature) {
    return undefined;
  }

  return {
    blockTypes,
    ...(tuning ? { tuning } : {}),
    ...(instrument ? { instrument } : {}),
    ...(timeSignature ? { timeSignature } : {}),
  };
}

function assertSupportedSchemaVersion(
  envelope: Record<string, unknown>,
  filePath?: string,
): typeof SUPPORTED_SCHEMA_VERSION {
  const version = envelope.schemaVersion;
  if (typeof version !== 'number' || !Number.isInteger(version) || version < 1) {
    throw new SyncValidationError(
      `Missing or invalid schemaVersion in ${filePath ?? 'cloud payload'}.`,
      filePath,
    );
  }
  if (version > SUPPORTED_SCHEMA_VERSION) {
    throw new SyncSchemaTooNewError(version, SUPPORTED_SCHEMA_VERSION);
  }
  if (version !== SUPPORTED_SCHEMA_VERSION) {
    throw new SyncValidationError(
      `Unsupported schemaVersion ${version} in ${filePath ?? 'cloud payload'}; Whipleash V2 requires schemaVersion ${SUPPORTED_SCHEMA_VERSION}.`,
      filePath,
    );
  }
  return SUPPORTED_SCHEMA_VERSION;
}

export function parseJsonArrayBuffer(buffer: ArrayBuffer, filePath?: string): unknown {
  const text = new TextDecoder().decode(buffer);
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new SyncValidationError(
      `Malformed JSON in ${filePath ?? 'cloud payload'}.`,
      filePath,
    );
  }
}

// ---------------------------------------------------------------------------
// Field Sanitizers (Frozen Guardrail #2)
// ---------------------------------------------------------------------------

/**
 * Validates and normalizes optional per-element instrument role tags:
 * - Deduplicates preserving canonical `INSTRUMENT_ROLE_IDS` order.
 * - Silently ignores unrecognized strings / non-strings for forward compatibility.
 * - Returns `undefined` when empty so untagged blocks stay clean without `instruments: []`.
 */
export function normalizeBlockInstruments(raw: unknown): InstrumentRoleId[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const seen = new Set<string>();
  for (const item of raw) {
    if (typeof item === 'string' && INSTRUMENT_ROLE_ID_SET.has(item)) {
      seen.add(item);
    }
  }
  if (seen.size === 0) return undefined;
  return INSTRUMENT_ROLE_IDS.filter((id) => seen.has(id));
}

export function sanitizeAudioLoops(rawLoops: unknown[]): SavedAudioLoop[] {
  const valid: SavedAudioLoop[] = [];
  for (const item of rawLoops) {
    if (!isPlainRecord(item)) continue;
    if (!isNonEmptyString(item.id)) continue;
    if (!isFiniteNumber(item.start) || !isFiniteNumber(item.end)) continue;
    if (item.start < 0 || item.end <= item.start + MIN_AUDIO_LOOP_DURATION_SEC) continue;

    const label =
      typeof item.label === 'string'
        ? item.label.trim().slice(0, MAX_AUDIO_LOOP_LABEL_CHARS)
        : '';

    valid.push({
      id: item.id,
      label,
      start: roundToTenth(item.start),
      end: roundToTenth(item.end),
    });
  }
  return valid;
}

function validateChordItem(raw: unknown, filePath?: string): ChordItem {
  if (!isPlainRecord(raw)) {
    throw new SyncValidationError('Chord item must be an object.', filePath);
  }
  if (!isNonEmptyString(raw.id)) {
    throw new SyncValidationError('Chord item missing valid id.', filePath);
  }

  switch (raw.kind) {
    case 'chord': {
      if (!isCanonicalPitch(raw.root)) {
        throw new SyncValidationError('Chord item has invalid canonical root pitch.', filePath);
      }
      if (typeof raw.suffix !== 'string') {
        throw new SyncValidationError('Chord item missing string suffix.', filePath);
      }
      const item: Extract<ChordItem, { kind: 'chord' }> = {
        kind: 'chord',
        id: raw.id,
        root: raw.root,
        suffix: raw.suffix,
      };
      if (isCanonicalPitch(raw.bass)) {
        item.bass = raw.bass;
      }
      return item;
    }

    case 'nc':
    case 'repeat':
    case 'bar':
    case 'break':
      return { kind: raw.kind, id: raw.id };

    default:
      throw new SyncValidationError('Chord item has unrecognized kind.', filePath);
  }
}

function validateChordSection(raw: unknown, filePath?: string): ChordSection {
  if (!isPlainRecord(raw)) {
    throw new SyncValidationError('Chord section must be an object.', filePath);
  }
  if (!isNonEmptyString(raw.id)) {
    throw new SyncValidationError('Chord section missing valid id.', filePath);
  }
  if (typeof raw.label !== 'string') {
    throw new SyncValidationError('Chord section missing string label.', filePath);
  }
  if (!Array.isArray(raw.items)) {
    throw new SyncValidationError('Chord section missing items array.', filePath);
  }

  const section: ChordSection = {
    id: raw.id,
    label: raw.label,
    items: raw.items.map((item) => validateChordItem(item, filePath)),
  };

  if (
    isFiniteNumber(raw.repeat) &&
    Number.isInteger(raw.repeat) &&
    raw.repeat >= 1 &&
    raw.repeat <= 16
  ) {
    section.repeat = raw.repeat;
  }

  return section;
}

export function validateSongMetadata(raw: unknown, filePath?: string): SongMetadata {
  if (!isPlainRecord(raw)) {
    throw new SyncValidationError('Song metadata must be an object.', filePath);
  }

  const cleaned: SongMetadata = {};

  if (typeof raw.artist === 'string' && raw.artist.trim()) {
    cleaned.artist = raw.artist.trim();
  }
  if (typeof raw.tuning === 'string' && raw.tuning.trim()) {
    cleaned.tuning = raw.tuning.trim();
  }
  if (typeof raw.key === 'string' && raw.key.trim()) {
    cleaned.key = raw.key.trim();
  }
  if (
    isFiniteNumber(raw.bpm) &&
    Number.isInteger(raw.bpm) &&
    raw.bpm >= 30 &&
    raw.bpm <= 300
  ) {
    cleaned.bpm = raw.bpm;
  }
  if (
    isFiniteNumber(raw.capo) &&
    Number.isInteger(raw.capo) &&
    raw.capo >= 0 &&
    raw.capo <= 15
  ) {
    cleaned.capo = raw.capo;
  }
  if (typeof raw.timeSignature === 'string' && raw.timeSignature.trim()) {
    cleaned.timeSignature = raw.timeSignature.trim();
  }
  if (typeof raw.instrument === 'string' && raw.instrument.trim()) {
    cleaned.instrument = raw.instrument.trim();
  }
  if (raw.status === 'idea' || raw.status === 'learning' || raw.status === 'ready') {
    cleaned.status = raw.status;
  }
  if (typeof raw.duration === 'string' && raw.duration.trim()) {
    cleaned.duration = raw.duration.trim();
  }
  if (typeof raw.startingNote === 'string' && raw.startingNote.trim()) {
    cleaned.startingNote = raw.startingNote.trim();
  }
  if (typeof raw.endingNote === 'string' && raw.endingNote.trim()) {
    cleaned.endingNote = raw.endingNote.trim();
  }

  return cleaned;
}

export function validateSongBlock(raw: unknown, filePath?: string): SongBlock {
  if (!isPlainRecord(raw)) {
    throw new SyncValidationError('Song block must be an object.', filePath);
  }
  if (!isNonEmptyString(raw.id)) {
    throw new SyncValidationError('Song block missing valid id.', filePath);
  }
  if (!isNonEmptyString(raw.type)) {
    throw new SyncValidationError('Song block missing valid type.', filePath);
  }

  const id = raw.id;
  const title = typeof raw.title === 'string' ? raw.title : '';

  // Forward-compat preservation: any unrecognized block type (or already-tagged __unknownRaw block)
  // is preserved verbatim with __unknownRaw: true and never stripped on read or write.
  if (raw.__unknownRaw === true || !KNOWN_BLOCK_TYPE_SET.has(raw.type)) {
    const unknownBlock: UnknownSongBlock = {
      ...raw,
      id,
      title,
      type: raw.type,
      __unknownRaw: true,
    };
    return unknownBlock;
  }

  const instruments = normalizeBlockInstruments(raw.instruments);
  const instrumentPatch = instruments ? { instruments } : {};

  switch (raw.type as KnownSongBlockType) {
    case 'lyrics': {
      if (typeof raw.content !== 'string') {
        throw new SyncValidationError('Lyrics block missing string content.', filePath);
      }
      const block: LyricsBlock = {
        id,
        title,
        ...instrumentPatch,
        type: 'lyrics',
        content: raw.content,
      };
      return block;
    }

    case 'notes': {
      if (typeof raw.content !== 'string') {
        throw new SyncValidationError('Notes block missing string content.', filePath);
      }
      const block: NotesBlock = {
        id,
        title,
        ...instrumentPatch,
        type: 'notes',
        content: raw.content,
      };
      return block;
    }

    case 'chords': {
      if (!Array.isArray(raw.sections)) {
        throw new SyncValidationError('Chords block missing sections array.', filePath);
      }
      const block: ChordsBlock = {
        id,
        title,
        ...instrumentPatch,
        type: 'chords',
        sections: raw.sections.map((sec) => validateChordSection(sec, filePath)),
      };
      return block;
    }

    case 'tab': {
      if (typeof raw.content !== 'string') {
        throw new SyncValidationError('Tab block missing string content.', filePath);
      }
      const block: TabBlock = {
        id,
        title,
        ...instrumentPatch,
        type: 'tab',
        content: raw.content,
      };
      return block;
    }

    case 'score': {
      if (!isNonEmptyString(raw.mediaId) || !isNonEmptyString(raw.fileName)) {
        throw new SyncValidationError('Score block missing mediaId or fileName.', filePath);
      }
      const block: ScoreBlock = {
        id,
        title,
        ...instrumentPatch,
        type: 'score',
        mediaId: raw.mediaId,
        fileName: raw.fileName,
      };
      if (
        isFiniteNumber(raw.defaultTrackIndex) &&
        Number.isInteger(raw.defaultTrackIndex) &&
        raw.defaultTrackIndex >= 0
      ) {
        block.defaultTrackIndex = raw.defaultTrackIndex;
      }
      return block;
    }

    case 'pdf': {
      if (!isNonEmptyString(raw.mediaId) || !isNonEmptyString(raw.fileName)) {
        throw new SyncValidationError('PDF block missing mediaId or fileName.', filePath);
      }
      const block: PdfBlock = {
        id,
        title,
        ...instrumentPatch,
        type: 'pdf',
        mediaId: raw.mediaId,
        fileName: raw.fileName,
      };
      return block;
    }

    case 'audio': {
      if (
        !isNonEmptyString(raw.mediaId) ||
        !isNonEmptyString(raw.fileName) ||
        !isNonEmptyString(raw.mimeType)
      ) {
        throw new SyncValidationError('Audio block missing mediaId, fileName, or mimeType.', filePath);
      }
      const block: AudioBlock = {
        id,
        title,
        ...instrumentPatch,
        type: 'audio',
        mediaId: raw.mediaId,
        fileName: raw.fileName,
        mimeType: raw.mimeType,
      };
      if (Array.isArray(raw.loops)) {
        block.loops = sanitizeAudioLoops(raw.loops);
      }
      return block;
    }

    case 'youtube': {
      if (!isNonEmptyString(raw.url)) {
        throw new SyncValidationError('YouTube block missing url.', filePath);
      }
      const block: YoutubeBlock = {
        id,
        title,
        ...instrumentPatch,
        type: 'youtube',
        url: raw.url,
      };
      if (isFiniteNumber(raw.startSeconds) && raw.startSeconds >= 0) {
        block.startSeconds = raw.startSeconds;
      }
      return block;
    }

    case 'file': {
      if (
        !isNonEmptyString(raw.mediaId) ||
        !isNonEmptyString(raw.fileName) ||
        !isNonEmptyString(raw.mimeType)
      ) {
        throw new SyncValidationError('File block missing mediaId, fileName, or mimeType.', filePath);
      }
      const block: FileBlock = {
        id,
        title,
        ...instrumentPatch,
        type: 'file',
        mediaId: raw.mediaId,
        fileName: raw.fileName,
        mimeType: raw.mimeType,
      };
      return block;
    }
  }
}

// ---------------------------------------------------------------------------
// Entity & Envelope Validators
// ---------------------------------------------------------------------------

export function validateFolderDTO(raw: unknown, filePath?: string): RemoteFolderDTO {
  if (!isPlainRecord(raw)) {
    throw new SyncValidationError('Folder entry must be an object.', filePath);
  }
  if (!isNonEmptyString(raw.id)) {
    throw new SyncValidationError('Folder entry missing valid id.', filePath);
  }
  if (!isFiniteNumber(raw.updatedAt)) {
    throw new SyncValidationError('Folder entry missing finite updatedAt.', filePath);
  }
  if (raw.deletedAt !== null && !isFiniteNumber(raw.deletedAt)) {
    throw new SyncValidationError('Folder entry has invalid deletedAt.', filePath);
  }

  let purgedAt: EpochMs | null | undefined;
  if (raw.purgedAt !== undefined) {
    if (raw.purgedAt !== null && !isFiniteNumber(raw.purgedAt)) {
      throw new SyncValidationError('Folder entry has invalid purgedAt.', filePath);
    }
    purgedAt = raw.purgedAt;
  }

  const isPurged = typeof purgedAt === 'number';
  const name = typeof raw.name === 'string' ? raw.name : isPurged ? '' : null;
  if (name === null) {
    throw new SyncValidationError('Folder entry missing string name.', filePath);
  }

  const sortOrder = isFiniteNumber(raw.sortOrder) ? raw.sortOrder : isPurged ? 0 : null;
  if (sortOrder === null) {
    throw new SyncValidationError('Folder entry missing finite sortOrder.', filePath);
  }

  const color = isPurged ? undefined : normalizeFolderColor(raw.color);
  const defaultBlueprint = isPurged ? undefined : normalizeFolderSongBlueprint(raw.defaultBlueprint);

  const dto: RemoteFolderDTO = {
    id: raw.id,
    name,
    sortOrder,
    icon: normalizeFolderIcon(raw.icon),
    ...(color ? { color } : {}),
    ...(defaultBlueprint ? { defaultBlueprint } : {}),
    updatedAt: raw.updatedAt,
    deletedAt: raw.deletedAt,
  };

  if (typeof raw.isSample === 'boolean') {
    dto.isSample = raw.isSample;
  }
  if (purgedAt !== undefined) {
    dto.purgedAt = purgedAt;
  }

  return dto;
}

export function validateFoldersEnvelope(
  raw: unknown,
  filePath = 'meta/folders.json',
): FoldersFileEnvelope {
  if (!isPlainRecord(raw)) {
    throw new SyncValidationError('Folders envelope must be a JSON object.', filePath);
  }
  const schemaVersion = assertSupportedSchemaVersion(raw, filePath);

  if (!isFiniteNumber(raw.updatedAt) || raw.updatedAt < 0) {
    throw new SyncValidationError('Folders envelope missing valid updatedAt.', filePath);
  }
  if (!Array.isArray(raw.folders)) {
    throw new SyncValidationError('Folders envelope missing folders array.', filePath);
  }

  return {
    schemaVersion,
    updatedAt: raw.updatedAt,
    folders: raw.folders.map((entry) => validateFolderDTO(entry, filePath)),
  };
}

function validateSetlistItem(raw: unknown, filePath?: string): SetlistItem {
  if (!isPlainRecord(raw)) {
    throw new SyncValidationError('Setlist item must be an object.', filePath);
  }
  if (!isNonEmptyString(raw.id)) {
    throw new SyncValidationError('Setlist item missing valid id.', filePath);
  }

  if (raw.type === 'song') {
    if (!isNonEmptyString(raw.songId)) {
      throw new SyncValidationError('Song setlist item missing valid songId.', filePath);
    }
    const item: Extract<SetlistItem, { type: 'song' }> = {
      type: 'song',
      id: raw.id,
      songId: raw.songId,
    };
    if (typeof raw.titleSnapshot === 'string') {
      const trimmedTitle = raw.titleSnapshot.trim();
      if (trimmedTitle) {
        item.titleSnapshot = trimmedTitle;
      }
    }
    if (typeof raw.note === 'string') {
      const clampedNote = raw.note.trim().slice(0, MAX_SETLIST_NOTE_CHARS);
      if (clampedNote) {
        item.note = clampedNote;
      }
    }
    return item;
  }

  if (raw.type === 'divider') {
    if (typeof raw.label !== 'string') {
      throw new SyncValidationError('Divider setlist item missing string label.', filePath);
    }
    const breakMinutes = normalizeSetlistBreakMinutes(raw.breakMinutes);
    return {
      type: 'divider',
      id: raw.id,
      label: raw.label.trim(),
      ...(breakMinutes !== undefined ? { breakMinutes } : {}),
    };
  }

  throw new SyncValidationError('Setlist item has unrecognized type.', filePath);
}

export function validateSetlistDTO(raw: unknown, filePath?: string): RemoteSetlistDTO {
  if (!isPlainRecord(raw)) {
    throw new SyncValidationError('Setlist entry must be an object.', filePath);
  }
  if ('purgedAt' in raw && raw.purgedAt !== undefined) {
    throw new SyncValidationError(
      'Setlist must not contain purgedAt (setlists use deletedAt tombstones only).',
      filePath,
    );
  }
  if (!isNonEmptyString(raw.id)) {
    throw new SyncValidationError('Setlist entry missing valid id.', filePath);
  }
  if (typeof raw.name !== 'string') {
    throw new SyncValidationError('Setlist entry missing string name.', filePath);
  }
  if (!Array.isArray(raw.items)) {
    throw new SyncValidationError('Setlist entry missing items array.', filePath);
  }
  if (!isFiniteNumber(raw.updatedAt)) {
    throw new SyncValidationError('Setlist entry missing finite updatedAt.', filePath);
  }
  if (raw.deletedAt !== null && !isFiniteNumber(raw.deletedAt)) {
    throw new SyncValidationError('Setlist entry has invalid deletedAt.', filePath);
  }

  const startTime = normalizeSetlistStartTime(raw.startTime);

  const dto: RemoteSetlistDTO = {
    id: raw.id,
    name: raw.name,
    items: raw.items.map((item) => validateSetlistItem(item, filePath)),
    ...(startTime !== undefined ? { startTime } : {}),
    updatedAt: raw.updatedAt,
    deletedAt: raw.deletedAt,
  };

  if (typeof raw.isSample === 'boolean') {
    dto.isSample = raw.isSample;
  }

  return dto;
}

export function validateSetlistsEnvelope(
  raw: unknown,
  filePath = 'meta/setlists.json',
): SetlistsFileEnvelope {
  if (!isPlainRecord(raw)) {
    throw new SyncValidationError('Setlists envelope must be a JSON object.', filePath);
  }
  const schemaVersion = assertSupportedSchemaVersion(raw, filePath);

  if (!isFiniteNumber(raw.updatedAt) || raw.updatedAt < 0) {
    throw new SyncValidationError('Setlists envelope missing valid updatedAt.', filePath);
  }
  if (!Array.isArray(raw.setlists)) {
    throw new SyncValidationError('Setlists envelope missing setlists array.', filePath);
  }

  return {
    schemaVersion,
    updatedAt: raw.updatedAt,
    setlists: raw.setlists.map((entry) => validateSetlistDTO(entry, filePath)),
  };
}

export function validateSongDTO(raw: unknown, filePath?: string): RemoteSongDTO {
  if (!isPlainRecord(raw)) {
    throw new SyncValidationError('Song payload must be an object.', filePath);
  }
  if (!isNonEmptyString(raw.id)) {
    throw new SyncValidationError('Song payload missing valid id.', filePath);
  }
  if (raw.folderId !== null && typeof raw.folderId !== 'string') {
    throw new SyncValidationError('Song payload has invalid folderId.', filePath);
  }
  if (!isFiniteNumber(raw.updatedAt)) {
    throw new SyncValidationError('Song payload missing finite updatedAt.', filePath);
  }
  if (raw.deletedAt !== null && !isFiniteNumber(raw.deletedAt)) {
    throw new SyncValidationError('Song payload has invalid deletedAt.', filePath);
  }

  let purgedAt: EpochMs | null | undefined;
  if (raw.purgedAt !== undefined) {
    if (raw.purgedAt !== null && !isFiniteNumber(raw.purgedAt)) {
      throw new SyncValidationError('Song payload has invalid purgedAt.', filePath);
    }
    purgedAt = raw.purgedAt;
  }

  const isPurged = typeof purgedAt === 'number';

  const title = typeof raw.title === 'string' ? raw.title : isPurged ? '' : null;
  if (title === null) {
    throw new SyncValidationError('Song payload missing string title.', filePath);
  }

  const metadata =
    raw.metadata === undefined && isPurged
      ? {}
      : validateSongMetadata(raw.metadata, filePath);

  const rawBlocks = raw.blocks === undefined && isPurged ? [] : raw.blocks;
  if (!Array.isArray(rawBlocks)) {
    throw new SyncValidationError('Song payload missing blocks array.', filePath);
  }
  const blocks = rawBlocks.map((b) => validateSongBlock(b, filePath));

  const rawTags = raw.tags === undefined && isPurged ? [] : raw.tags;
  if (!Array.isArray(rawTags)) {
    throw new SyncValidationError('Song payload missing tags array.', filePath);
  }
  const tags: string[] = [];
  for (const tag of rawTags) {
    if (typeof tag !== 'string') {
      throw new SyncValidationError('Song tags must contain strings only.', filePath);
    }
    const trimmed = tag.trim();
    if (trimmed) tags.push(trimmed);
  }

  const dto: RemoteSongDTO = {
    id: raw.id,
    folderId: raw.folderId,
    title,
    metadata,
    blocks,
    tags,
    updatedAt: raw.updatedAt,
    deletedAt: raw.deletedAt,
  };

  if (raw.previousFolderId === null || typeof raw.previousFolderId === 'string') {
    dto.previousFolderId = raw.previousFolderId;
  }
  if (typeof raw.coverMediaId === 'string' && raw.coverMediaId.trim()) {
    dto.coverMediaId = raw.coverMediaId.trim();
  }
  if (typeof raw.isSample === 'boolean') {
    dto.isSample = raw.isSample;
  }
  if (purgedAt !== undefined) {
    dto.purgedAt = purgedAt;
  }

  return dto;
}

export function validateSongEnvelope(
  raw: unknown,
  filePath = 'songs/<id>.json',
): SongFileEnvelope {
  if (!isPlainRecord(raw)) {
    throw new SyncValidationError('Song envelope must be a JSON object.', filePath);
  }
  const schemaVersion = assertSupportedSchemaVersion(raw, filePath);

  return {
    schemaVersion,
    song: validateSongDTO(raw.song, filePath),
  };
}

// ---------------------------------------------------------------------------
// Outgoing Cloud DTO Serializers
// Strips device-local fields (`localDirty`, `syncStatus`) and NEVER emits
// retired V1 fields (`driveFileId`, `quickNote`) or `purgedAt` on Setlist.
// Preserves `UnknownSongBlock` verbatim.
// ---------------------------------------------------------------------------

function serializeSongBlock(block: SongBlock): SongBlock {
  if (isUnknownSongBlock(block)) {
    return { ...block };
  }
  // Validate/sanitize known blocks on outgoing serialization too so out-of-range
  // fields are never emitted to cloud storage.
  return validateSongBlock(block);
}

export function toRemoteFolderDTO(folder: Folder | RemoteFolderDTO): RemoteFolderDTO {
  const color = folder.purgedAt == null ? normalizeFolderColor(folder.color) : undefined;
  const defaultBlueprint =
    folder.purgedAt == null ? normalizeFolderSongBlueprint(folder.defaultBlueprint) : undefined;
  const dto: RemoteFolderDTO = {
    id: folder.id,
    name: folder.name,
    sortOrder: folder.sortOrder,
    icon: normalizeFolderIcon(folder.icon),
    ...(color ? { color } : {}),
    ...(defaultBlueprint ? { defaultBlueprint } : {}),
    updatedAt: folder.updatedAt,
    deletedAt: folder.deletedAt,
  };
  if (typeof folder.isSample === 'boolean') {
    dto.isSample = folder.isSample;
  }
  if (folder.purgedAt !== undefined) {
    dto.purgedAt = folder.purgedAt;
  }
  return dto;
}

export function toRemoteSetlistDTO(setlist: Setlist | RemoteSetlistDTO): RemoteSetlistDTO {
  const items: SetlistItem[] = setlist.items.map((item) => {
    if (item.type === 'song') {
      const out: Extract<SetlistItem, { type: 'song' }> = {
        type: 'song',
        id: item.id,
        songId: item.songId,
      };
      if (typeof item.titleSnapshot === 'string' && item.titleSnapshot.trim()) {
        out.titleSnapshot = item.titleSnapshot.trim();
      }
      if (typeof item.note === 'string') {
        const clamped = item.note.trim().slice(0, MAX_SETLIST_NOTE_CHARS);
        if (clamped) out.note = clamped;
      }
      return out;
    }
    const breakMinutes = normalizeSetlistBreakMinutes(item.breakMinutes);
    return {
      type: 'divider',
      id: item.id,
      label: item.label.trim(),
      ...(breakMinutes !== undefined ? { breakMinutes } : {}),
    };
  });

  const startTime = normalizeSetlistStartTime(setlist.startTime);

  const dto: RemoteSetlistDTO = {
    id: setlist.id,
    name: setlist.name,
    items,
    ...(startTime !== undefined ? { startTime } : {}),
    updatedAt: setlist.updatedAt,
    deletedAt: setlist.deletedAt,
  };
  if (typeof setlist.isSample === 'boolean') {
    dto.isSample = setlist.isSample;
  }
  return dto;
}

export function toRemoteSongDTO(song: Song | RemoteSongDTO): RemoteSongDTO {
  const dto: RemoteSongDTO = {
    id: song.id,
    folderId: song.folderId,
    title: song.title,
    metadata: validateSongMetadata(song.metadata),
    blocks: song.blocks.map(serializeSongBlock),
    tags: song.tags.map((t) => t.trim()).filter(Boolean),
    updatedAt: song.updatedAt,
    deletedAt: song.deletedAt,
  };
  if (song.previousFolderId !== undefined) {
    dto.previousFolderId = song.previousFolderId;
  }
  if (typeof song.coverMediaId === 'string' && song.coverMediaId.trim()) {
    dto.coverMediaId = song.coverMediaId.trim();
  }
  if (typeof song.isSample === 'boolean') {
    dto.isSample = song.isSample;
  }
  if (song.purgedAt !== undefined) {
    dto.purgedAt = song.purgedAt;
  }
  return dto;
}

export function serializeFoldersEnvelope(
  folders: Array<Folder | RemoteFolderDTO>,
  updatedAt: EpochMs = Date.now(),
): FoldersFileEnvelope {
  return {
    schemaVersion: SUPPORTED_SCHEMA_VERSION,
    updatedAt,
    folders: folders.map(toRemoteFolderDTO),
  };
}

export function serializeSetlistsEnvelope(
  setlists: Array<Setlist | RemoteSetlistDTO>,
  updatedAt: EpochMs = Date.now(),
): SetlistsFileEnvelope {
  return {
    schemaVersion: SUPPORTED_SCHEMA_VERSION,
    updatedAt,
    setlists: setlists.map(toRemoteSetlistDTO),
  };
}

export function serializeSongEnvelope(song: Song | RemoteSongDTO): SongFileEnvelope {
  return {
    schemaVersion: SUPPORTED_SCHEMA_VERSION,
    song: toRemoteSongDTO(song),
  };
}
