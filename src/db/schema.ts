export const SUPPORTED_SCHEMA_VERSION = 2;
export type EpochMs = number;
export type SongStatus = 'idea' | 'learning' | 'ready';

export interface SongMetadata {
  artist?: string;
  tuning?: string;
  key?: string;
  bpm?: number;             // 30–300 integer
  capo?: number;            // 0–15 integer
  timeSignature?: string;   // e.g. '4/4', '3/4', '6/8', '7/8'
  instrument?: string;
  status?: SongStatus;
  duration?: string;        // e.g. '3:45'
  startingNote?: string;    // e.g. 'F#4 (vocal)'
}

export interface Folder {
  id: string;
  name: string;
  sortOrder: number;
  icon?: string;
  isSample?: boolean;
  localDirty: 0 | 1;
  updatedAt: EpochMs;
  deletedAt: EpochMs | null;
  purgedAt?: EpochMs | null;
}

export interface Song {
  id: string;
  folderId: string | null;
  previousFolderId?: string | null;
  title: string;
  metadata: SongMetadata;
  blocks: SongBlock[];
  tags: string[];
  coverMediaId?: string;
  isSample?: boolean;
  localDirty: 0 | 1;
  updatedAt: EpochMs;
  deletedAt: EpochMs | null;
  purgedAt?: EpochMs | null;
}

export type SetlistItem =
  | { type: 'song'; id: string; songId: string; titleSnapshot?: string; note?: string }
  | { type: 'divider'; id: string; label: string };

export interface Setlist {
  id: string;
  name: string;
  items: SetlistItem[];
  isSample?: boolean;
  localDirty: 0 | 1;
  updatedAt: EpochMs;
  deletedAt: EpochMs | null; // NO purgedAt on Setlist
}

export interface MediaMeta {
  mediaId: string;
  name: string;
  mimeType: string;
  size: number;
  syncStatus: 'local-only' | 'synced' | 'remote-only' | 'error';
}

export interface MediaBlobRecord {
  mediaId: string;
  data: ArrayBuffer;
}

export interface SyncKV {
  key: string;
  value: string;
}

export const CANONICAL_PITCHES = [
  'C', 'C#', 'Db', 'D', 'D#', 'Eb',
  'E', 'F', 'F#', 'Gb', 'G', 'G#',
  'Ab', 'A', 'A#', 'Bb', 'B',
] as const;

export type CanonicalPitch = (typeof CANONICAL_PITCHES)[number];

export type ChordItem =
  | { kind: 'chord'; id: string; root: CanonicalPitch; suffix: string; bass?: CanonicalPitch }
  | { kind: 'nc'; id: string }
  | { kind: 'repeat'; id: string }
  | { kind: 'bar'; id: string }
  | { kind: 'break'; id: string };

export interface ChordSection {
  id: string;
  label: string;
  repeat?: number;
  items: ChordItem[];
}

export interface SavedAudioLoop {
  id: string;
  label: string;
  start: number;
  end: number;
}

export interface BaseBlock { id: string; title: string; }
export interface LyricsBlock extends BaseBlock { type: 'lyrics'; content: string; }
export interface NotesBlock extends BaseBlock { type: 'notes'; content: string; }
export interface ChordsBlock extends BaseBlock { type: 'chords'; sections: ChordSection[]; }
export interface TabBlock extends BaseBlock { type: 'tab'; content: string; }
export interface ScoreBlock extends BaseBlock { type: 'score'; mediaId: string; fileName: string; defaultTrackIndex?: number; }
export interface PdfBlock extends BaseBlock { type: 'pdf'; mediaId: string; fileName: string; }
export interface AudioBlock extends BaseBlock { type: 'audio'; mediaId: string; fileName: string; mimeType: string; loops?: SavedAudioLoop[]; }
export interface YoutubeBlock extends BaseBlock { type: 'youtube'; url: string; startSeconds?: number; }
export interface FileBlock extends BaseBlock { type: 'file'; mediaId: string; fileName: string; mimeType: string; }
export interface UnknownSongBlock extends BaseBlock { type: string; __unknownRaw: true; [key: string]: unknown; }

export type KnownSongBlock =
  | LyricsBlock | NotesBlock | ChordsBlock | TabBlock
  | ScoreBlock | PdfBlock | AudioBlock | YoutubeBlock | FileBlock;
export type SongBlock = KnownSongBlock | UnknownSongBlock;

export type KnownSongBlockType = KnownSongBlock['type'];

export const KNOWN_SONG_BLOCK_TYPES: readonly KnownSongBlockType[] = [
  'lyrics',
  'notes',
  'chords',
  'tab',
  'score',
  'pdf',
  'audio',
  'youtube',
  'file',
] as const;

const KNOWN_BLOCK_TYPE_SET = new Set<string>(KNOWN_SONG_BLOCK_TYPES);

// ---------------------------------------------------------------------------
// SongBlock Runtime Type Guards & Forward-Compat Parser
// ---------------------------------------------------------------------------

export function isUnknownSongBlock(block: SongBlock): block is UnknownSongBlock {
  return (
    '__unknownRaw' in block &&
    (block as { __unknownRaw?: unknown }).__unknownRaw === true
  );
}

export function isKnownSongBlock(block: SongBlock): block is KnownSongBlock {
  return !isUnknownSongBlock(block) && KNOWN_BLOCK_TYPE_SET.has(block.type);
}

export function isLyricsBlock(block: SongBlock): block is LyricsBlock {
  return !isUnknownSongBlock(block) && block.type === 'lyrics';
}

export function isNotesBlock(block: SongBlock): block is NotesBlock {
  return !isUnknownSongBlock(block) && block.type === 'notes';
}

export function isChordsBlock(block: SongBlock): block is ChordsBlock {
  return !isUnknownSongBlock(block) && block.type === 'chords';
}

export function isTabBlock(block: SongBlock): block is TabBlock {
  return !isUnknownSongBlock(block) && block.type === 'tab';
}

export function isScoreBlock(block: SongBlock): block is ScoreBlock {
  return !isUnknownSongBlock(block) && block.type === 'score';
}

export function isPdfBlock(block: SongBlock): block is PdfBlock {
  return !isUnknownSongBlock(block) && block.type === 'pdf';
}

export function isAudioBlock(block: SongBlock): block is AudioBlock {
  return !isUnknownSongBlock(block) && block.type === 'audio';
}

export function isYoutubeBlock(block: SongBlock): block is YoutubeBlock {
  return !isUnknownSongBlock(block) && block.type === 'youtube';
}

export function isFileBlock(block: SongBlock): block is FileBlock {
  return !isUnknownSongBlock(block) && block.type === 'file';
}

export type TextContentBlock = LyricsBlock | NotesBlock | TabBlock;

export function isTextContentBlock(block: SongBlock): block is TextContentBlock {
  return isLyricsBlock(block) || isNotesBlock(block) || isTabBlock(block);
}

export type MediaSongBlock = ScoreBlock | PdfBlock | AudioBlock | FileBlock;

export function isMediaBlock(block: SongBlock): block is MediaSongBlock {
  return (
    isScoreBlock(block) ||
    isPdfBlock(block) ||
    isAudioBlock(block) ||
    isFileBlock(block)
  );
}

/**
 * Parses an untrusted/remote block object into a typed V2 SongBlock:
 * - Recognizes and validates all 9 known V2 block variants.
 * - Preserves any unrecognized future block type (or already-tagged __unknownRaw block)
 *   losslessly as an UnknownSongBlock with `__unknownRaw: true`.
 * - Returns null only if the input is not an object or lacks valid string `id` / `type`.
 */
export function parseSongBlock(raw: unknown): SongBlock | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return null;
  }

  const obj = raw as Record<string, unknown>;
  if (typeof obj.id !== 'string' || obj.id.length === 0) return null;
  if (typeof obj.type !== 'string' || obj.type.length === 0) return null;

  const id = obj.id;
  const title = typeof obj.title === 'string' ? obj.title : '';

  if (obj.__unknownRaw === true || !KNOWN_BLOCK_TYPE_SET.has(obj.type)) {
    return {
      ...obj,
      id,
      title,
      type: obj.type,
      __unknownRaw: true,
    };
  }

  switch (obj.type as KnownSongBlockType) {
    case 'lyrics':
      if (typeof obj.content !== 'string') return null;
      return { id, title, type: 'lyrics', content: obj.content };

    case 'notes':
      if (typeof obj.content !== 'string') return null;
      return { id, title, type: 'notes', content: obj.content };

    case 'chords':
      if (!Array.isArray(obj.sections)) return null;
      return { id, title, type: 'chords', sections: obj.sections as ChordSection[] };

    case 'tab':
      if (typeof obj.content !== 'string') return null;
      return { id, title, type: 'tab', content: obj.content };

    case 'score': {
      if (typeof obj.mediaId !== 'string' || typeof obj.fileName !== 'string') return null;
      const score: ScoreBlock = {
        id,
        title,
        type: 'score',
        mediaId: obj.mediaId,
        fileName: obj.fileName,
      };
      if (typeof obj.defaultTrackIndex === 'number' && Number.isFinite(obj.defaultTrackIndex)) {
        score.defaultTrackIndex = obj.defaultTrackIndex;
      }
      return score;
    }

    case 'pdf':
      if (typeof obj.mediaId !== 'string' || typeof obj.fileName !== 'string') return null;
      return {
        id,
        title,
        type: 'pdf',
        mediaId: obj.mediaId,
        fileName: obj.fileName,
      };

    case 'audio': {
      if (
        typeof obj.mediaId !== 'string' ||
        typeof obj.fileName !== 'string' ||
        typeof obj.mimeType !== 'string'
      ) {
        return null;
      }
      const audio: AudioBlock = {
        id,
        title,
        type: 'audio',
        mediaId: obj.mediaId,
        fileName: obj.fileName,
        mimeType: obj.mimeType,
      };
      if (Array.isArray(obj.loops)) {
        audio.loops = obj.loops as SavedAudioLoop[];
      }
      return audio;
    }

    case 'youtube': {
      if (typeof obj.url !== 'string') return null;
      const yt: YoutubeBlock = { id, title, type: 'youtube', url: obj.url };
      if (typeof obj.startSeconds === 'number' && Number.isFinite(obj.startSeconds)) {
        yt.startSeconds = obj.startSeconds;
      }
      return yt;
    }

    case 'file':
      if (
        typeof obj.mediaId !== 'string' ||
        typeof obj.fileName !== 'string' ||
        typeof obj.mimeType !== 'string'
      ) {
        return null;
      }
      return {
        id,
        title,
        type: 'file',
        mediaId: obj.mediaId,
        fileName: obj.fileName,
        mimeType: obj.mimeType,
      };
  }
}

export const TUNING_PRESETS = [
  'E Std',
  'Eb',
  'D Std',
  'Drop D',
  'Drop C#',
  'Drop C',
  'DADGAD',
  'Open G',
] as const;

export const ALLOWED_FOLDER_ICONS = [
  'folder',
  'music',
  'guitar',
  'mic',
  'mic-2',
  'drum',
  'piano',
  'disc',
  'disc-3',
  'headphones',
  'radio',
  'speaker',
  'volume-2',
  'list-music',
  'star',
  'flame',
  'sparkles',
  'heart',
  'bookmark',
  'archive',
] as const;

export type AllowedFolderIcon = (typeof ALLOWED_FOLDER_ICONS)[number];

export const FOLDER_ICON_OPTIONS = [
  { id: 'folder', label: 'Folder' },
  { id: 'music', label: 'Music' },
  { id: 'guitar', label: 'Guitar' },
  { id: 'mic', label: 'Vocals' },
  { id: 'disc', label: 'Album' },
  { id: 'star', label: 'Favorites' },
] as const;

export const SONG_STATUS_OPTIONS: Array<{ value: SongStatus; label: string }> = [
  { value: 'idea', label: 'Idea' },
  { value: 'learning', label: 'Learning' },
  { value: 'ready', label: 'Ready' },
];
