export type ISOTimestamp = number; // Unix ms (Date.now())
export type DirtyFlag = 0 | 1;     // IndexedDB-safe boolean

export interface Folder {
  id: string;                      // crypto.randomUUID()
  name: string;
  color: string;                   // Hex or Tailwind token key
  sortOrder: number;
  createdAt: ISOTimestamp;
  updatedAt: ISOTimestamp;
  deletedAt: ISOTimestamp | null;  // Soft-delete tombstone
  // Local-only sync tracking (stripped before Drive upload)
  baseUpdatedAt: ISOTimestamp | null;
  localDirty: DirtyFlag;
}

export type SongStatus = 'idea' | 'learning' | 'ready';

export interface SongMetadata {
  artist?: string;
  tuning?: string;                 // Presets (E Std, Eb, Drop D, etc.) or custom
  key?: string;
  bpm?: number;
  capo?: number;                   // 0–15
  timeSignature?: string;          // e.g. "4/4", "6/8"
  instrumentRole?: string;         // e.g. "Lead Guitar", "Bass"
  status?: SongStatus;
  duration?: string;               // Freeform "m:ss"
}

export type SongBlockType = 'text' | 'tab' | 'youtube' | 'pdf' | 'audio' | 'file';

export interface SongBlock {
  id: string;                      // crypto.randomUUID()
  type: SongBlockType;
  title?: string;
  content?: string;                // text (Markdown), tab (raw ASCII), youtube (raw URL)
  mediaId?: string;                // pdf, audio, file pointer into mediaMeta/mediaBlobs
  fileName?: string;
  mimeType?: string;
  fileSize?: number;
}

export interface Song {
  id: string;
  folderId: string | null;         // Flat top-level folder or null (Unfiled)
  title: string;                   // Required
  tags: string[];                  // Trimmed strings; case-preserved display, case-insensitive filter
  quickNote: string;               // Dedicated plain-text drawer note
  metadata: SongMetadata;
  blocks: SongBlock[];             // Array order IS canonical block order (no sortOrder)
  createdAt: ISOTimestamp;
  updatedAt: ISOTimestamp;
  deletedAt: ISOTimestamp | null;
  // Local-only sync tracking (stripped before Drive upload)
  driveFileId: string | null;
  baseUpdatedAt: ISOTimestamp | null;
  localDirty: DirtyFlag;
}

export type SetlistItem =
  | { id: string; type: 'song'; songId: string }
  | { id: string; type: 'divider'; label: string };

export interface Setlist {
  id: string;
  name: string;
  description?: string;
  items: SetlistItem[];            // Array order IS canonical order; no per-setlist song notes
  createdAt: ISOTimestamp;
  updatedAt: ISOTimestamp;
  deletedAt: ISOTimestamp | null;
  // Local-only sync tracking (stripped before Drive upload)
  baseUpdatedAt: ISOTimestamp | null;
  localDirty: DirtyFlag;
}

export type MediaSyncStatus = 'local-only' | 'synced' | 'remote-only' | 'skipped-large';

export interface MediaMeta {
  mediaId: string;
  driveFileId: string | null;
  fileName: string;
  ext: string;                     // Lowercase without dot
  mimeType: string;                // Extension-normalized MIME
  size: number;                    // Bytes
  syncStatus: MediaSyncStatus;
  createdAt: ISOTimestamp;
}

export interface MediaBlobRecord {
  mediaId: string;
  data: ArrayBuffer;               // NEVER store raw File objects in IndexedDB
}

export interface SyncKV {
  key: string;
  value: string;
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

export const FOLDER_COLORS = [
  { name: 'Amber', hex: '#f59e0b' },
  { name: 'Emerald', hex: '#10b981' },
  { name: 'Sky', hex: '#38bdf8' },
  { name: 'Rose', hex: '#fb7185' },
  { name: 'Violet', hex: '#a78bfa' },
  { name: 'Orange', hex: '#fb923c' },
  { name: 'Teal', hex: '#2dd4bf' },
  { name: 'Zinc', hex: '#a1a1aa' },
] as const;

export const SONG_STATUS_OPTIONS: Array<{ value: SongStatus; label: string }> = [
  { value: 'idea', label: 'Idea' },
  { value: 'learning', label: 'Learning' },
  { value: 'ready', label: 'Ready' },
];
