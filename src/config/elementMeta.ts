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

const NEUTRAL_ELEMENT_BADGE = 'bg-surface-2 text-ink-secondary ring-border-subtle';

const KNOWN_ELEMENT_META: Record<KnownSongBlockType, ElementMetaEntry> = {
  lyrics: {
    label: 'Lyrics',
    badgeClass: NEUTRAL_ELEMENT_BADGE,
    Icon: FileText,
  },
  notes: {
    label: 'Notes',
    badgeClass: NEUTRAL_ELEMENT_BADGE,
    Icon: StickyNote,
  },
  chords: {
    label: 'Chords',
    badgeClass: NEUTRAL_ELEMENT_BADGE,
    Icon: Music,
  },
  tab: {
    label: 'ASCII Tab',
    badgeClass: NEUTRAL_ELEMENT_BADGE,
    Icon: FileCode2,
  },
  score: {
    label: 'Score',
    badgeClass: NEUTRAL_ELEMENT_BADGE,
    Icon: FileMusic,
  },
  pdf: {
    label: 'PDF Chart',
    badgeClass: NEUTRAL_ELEMENT_BADGE,
    Icon: FileSpreadsheet,
  },
  audio: {
    label: 'Practice Audio',
    badgeClass: NEUTRAL_ELEMENT_BADGE,
    Icon: FileAudio,
  },
  youtube: {
    label: 'YouTube',
    badgeClass: NEUTRAL_ELEMENT_BADGE,
    Icon: Video,
  },
  file: {
    label: 'Image / File',
    badgeClass: NEUTRAL_ELEMENT_BADGE,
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
  if (song.metadata.endingNote && parts.length < 2) {
    const endDisplay =
      formatStartingNoteForDisplay(
        song.metadata.endingNote,
        semitones,
        notation,
        preferFlats,
      ) ?? song.metadata.endingNote;
    parts.push(`End ${endDisplay}`);
  }
  if (song.metadata.tuning && parts.length < 2) parts.push(song.metadata.tuning);
  if (song.metadata.bpm !== undefined && parts.length < 2) parts.push(`${song.metadata.bpm} BPM`);
  if (parts.length === 0 && song.metadata.artist) parts.push(song.metadata.artist);
  if (parts.length === 0 && folder) parts.push(folder.name);
  return parts.length > 0 ? `Info · ${parts.join(' · ')}` : 'Info';
}
