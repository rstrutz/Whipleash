import {
  FileAudio,
  FileCode2,
  FileMusic,
  FileSpreadsheet,
  FileText,
  HelpCircle,
  Music,
  Paperclip,
  StickyNote,
  Video,
} from 'lucide-react';
import {
  isMediaBlock,
  isUnknownSongBlock,
  type Folder,
  type KnownSongBlockType,
  type Song,
  type SongBlock,
} from '../db/schema';
import {
  formatKeyForDisplay,
  shouldPreferFlatsForKey,
  transposeKeyString,
  type ChordNotation,
} from '../music/pitch';
import { formatStartingNoteForDisplay } from '../music/startingNote';

export interface ElementMetaEntry {
  label: string;
  badgeClass: string;
  Icon: typeof FileText;
}

const KNOWN_ELEMENT_META: Record<KnownSongBlockType, ElementMetaEntry> = {
  lyrics: {
    label: 'Lyrics',
    badgeClass: 'bg-surface-2 text-ink-secondary ring-border-subtle',
    Icon: FileText,
  },
  notes: {
    label: 'Notes',
    badgeClass: 'bg-accent-soft text-accent ring-accent-border',
    Icon: StickyNote,
  },
  chords: {
    label: 'Chords',
    badgeClass: 'bg-cyan-500/15 text-cyan-700 dark:text-cyan-300 ring-cyan-500/30',
    Icon: Music,
  },
  tab: {
    label: 'ASCII Tab',
    badgeClass: 'bg-accent-soft text-accent ring-accent-border',
    Icon: FileCode2,
  },
  score: {
    label: 'Score',
    badgeClass: 'bg-indigo-500/15 text-indigo-700 dark:text-indigo-300 ring-indigo-500/30',
    Icon: FileMusic,
  },
  pdf: {
    label: 'PDF Chart',
    badgeClass: 'bg-sky-500/15 text-sky-700 dark:text-sky-300 ring-sky-500/30',
    Icon: FileSpreadsheet,
  },
  audio: {
    label: 'Practice Audio',
    badgeClass: 'bg-success-soft text-success ring-success-border',
    Icon: FileAudio,
  },
  youtube: {
    label: 'YouTube',
    badgeClass: 'bg-danger-soft text-danger ring-danger-border',
    Icon: Video,
  },
  file: {
    label: 'Image / File',
    badgeClass: 'bg-violet-500/15 text-violet-700 dark:text-violet-300 ring-violet-500/30',
    Icon: Paperclip,
  },
};

const UNKNOWN_ELEMENT_META: ElementMetaEntry = {
  label: 'Unknown Element',
  badgeClass: 'bg-surface-2 text-ink-secondary ring-border-subtle',
  Icon: HelpCircle,
};

export function getElementMeta(block: SongBlock): ElementMetaEntry {
  if (isUnknownSongBlock(block)) return UNKNOWN_ELEMENT_META;
  return KNOWN_ELEMENT_META[block.type];
}

export function getElementDisplayTitle(block: SongBlock): string {
  const trimmed = block.title.trim();
  if (trimmed) return trimmed;
  const meta = getElementMeta(block);
  if (isMediaBlock(block) && block.fileName) {
    return block.fileName;
  }
  return meta.label;
}

/**
 * Compact 1-line summary for Slim Mobile Song Header Row 2 (`Info · Key/StartNote ▾`).
 */
export function formatCompactSongSummary(
  song: Song,
  folder?: Folder | null,
  transpose?: { semitones?: number; capoFret?: number; notation?: ChordNotation },
): string {
  const semitones = transpose?.semitones ?? 0;
  const capoFret = transpose?.capoFret ?? 0;
  const notation: ChordNotation = transpose?.notation ?? 'intl';
  const shiftedKey = transposeKeyString(song.metadata.key, semitones);
  const preferFlats = shouldPreferFlatsForKey(shiftedKey);

  const parts: string[] = [];
  if (song.metadata.key) {
    const keyDisplay =
      formatKeyForDisplay(song.metadata.key, semitones, notation, preferFlats) ??
      song.metadata.key;
    parts.push(capoFret > 0 ? `${keyDisplay} (Capo ${capoFret})` : keyDisplay);
  } else if (capoFret > 0) {
    parts.push(`Capo ${capoFret}`);
  }
  if (song.metadata.startingNote) {
    const startDisplay =
      formatStartingNoteForDisplay(
        song.metadata.startingNote,
        semitones,
        notation,
        preferFlats,
      ) ?? song.metadata.startingNote;
    parts.push(`Start ${startDisplay}`);
  }
  if (song.metadata.tuning && parts.length < 2) parts.push(song.metadata.tuning);
  if (song.metadata.bpm !== undefined && parts.length < 2) parts.push(`${song.metadata.bpm} BPM`);
  if (parts.length === 0 && song.metadata.artist) parts.push(song.metadata.artist);
  if (parts.length === 0 && folder) parts.push(folder.name);
  return parts.length > 0 ? `Info · ${parts.join(' · ')}` : 'Info';
}
