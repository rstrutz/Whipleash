import {
  isChordsBlock,
  isLyricsBlock,
  isNotesBlock,
  isTabBlock,
  isUnknownSongBlock,
  type ChordSection,
  type Setlist,
  type Song,
} from '../db/schema';
import {
  formatChordSymbol,
  formatKeyForDisplay,
  shouldPreferFlatsForKey,
  transposeChordItem,
  transposeKeyString,
  type ChordNotation,
} from '../music/pitch';
import { formatStartingNoteForDisplay } from '../music/startingNote';
import { renderChordProToTwoLinePlainText } from '../music/chordPro';

export interface SongPlainTextOptions {
  semitones?: number;
  capoFret?: number;
  notation?: ChordNotation;
  showLyricsChords?: boolean;
}

function formatChordSection(
  section: ChordSection,
  chordShift: number,
  notation: ChordNotation,
  preferFlats?: boolean,
): string {
  const heading =
    section.repeat && section.repeat > 1
      ? `[${section.label || 'Section'} ×${section.repeat}]`
      : `[${section.label || 'Section'}]`;

  const lines: string[] = [];
  let currentTokens: string[] = [];

  for (const item of section.items) {
    if (item.kind === 'break') {
      lines.push(currentTokens.join(' '));
      currentTokens = [];
    } else if (item.kind === 'bar') {
      currentTokens.push('|');
    } else if (item.kind === 'nc') {
      currentTokens.push('N.C.');
    } else if (item.kind === 'repeat') {
      currentTokens.push('%');
    } else {
      const shifted = transposeChordItem(item, chordShift, preferFlats);
      if (shifted.kind === 'chord') {
        const symbol = formatChordSymbol(
          shifted.root,
          shifted.suffix,
          shifted.bass,
          notation,
        );
        currentTokens.push(symbol);
      }
    }
  }
  if (currentTokens.length > 0) {
    lines.push(currentTokens.join(' '));
  }

  return [heading, ...lines].join('\n');
}

/**
 * Tier 3 — Plain-Text Song Export honoring active ephemeral Transpose/Capo,
 * 2-line chord-over-lyric formatting, pitch-aware startingNote, and `whipleash:chordNotation`.
 */
export function formatSongPlainTextBasic(
  song: Song,
  options: SongPlainTextOptions = {},
): string {
  const semitones = options.semitones ?? 0;
  const capoFret = options.capoFret ?? 0;
  const notation: ChordNotation = options.notation ?? 'intl';
  const showLyricsChords = options.showLyricsChords ?? true;

  const chordShift = semitones - capoFret;
  const shiftedSoundedKey = transposeKeyString(song.metadata.key, semitones);
  const shiftedShapeKey = transposeKeyString(song.metadata.key, chordShift);
  const soundPreferFlats = shouldPreferFlatsForKey(shiftedSoundedKey);
  const shapePreferFlats = shouldPreferFlatsForKey(shiftedShapeKey);

  const parts: string[] = [];

  const titleLine = song.metadata.artist
    ? `${song.title} — ${song.metadata.artist}`
    : song.title;
  parts.push(titleLine);

  const metaBits: string[] = [];
  if (song.metadata.tuning) metaBits.push(`Tuning: ${song.metadata.tuning}`);

  if (song.metadata.key) {
    const keyDisplay = formatKeyForDisplay(
      song.metadata.key,
      semitones,
      notation,
      soundPreferFlats,
    );
    if (keyDisplay) {
      metaBits.push(`Key: ${keyDisplay}`);
    }
  }

  if (capoFret > 0) {
    const shapeDisplay = song.metadata.key
      ? formatKeyForDisplay(song.metadata.key, chordShift, notation, shapePreferFlats)
      : undefined;
    metaBits.push(
      shapeDisplay ? `Capo ${capoFret} (Play ${shapeDisplay} shapes)` : `Capo ${capoFret}`,
    );
  } else if (song.metadata.capo !== undefined && song.metadata.capo > 0) {
    metaBits.push(`Capo ${song.metadata.capo}`);
  }

  if (song.metadata.bpm !== undefined) metaBits.push(`${song.metadata.bpm} BPM`);
  if (song.metadata.timeSignature) metaBits.push(song.metadata.timeSignature);
  if (song.metadata.duration) metaBits.push(song.metadata.duration);

  if (song.metadata.startingNote) {
    const startDisplay = formatStartingNoteForDisplay(
      song.metadata.startingNote,
      semitones,
      notation,
      soundPreferFlats,
    );
    if (startDisplay) {
      metaBits.push(`Start: ${startDisplay}`);
    }
  }

  if (metaBits.length > 0) {
    parts.push(metaBits.join(' · '));
  }

  for (const block of song.blocks) {
    if (isUnknownSongBlock(block)) continue;

    if (isLyricsBlock(block)) {
      const rendered = renderChordProToTwoLinePlainText(block.content, {
        semitones: chordShift,
        notation,
        preferFlats: shapePreferFlats,
        showChords: showLyricsChords,
      });
      if (!rendered) continue;
      const heading = block.title.trim() || 'Lyrics';
      parts.push(`\n## ${heading}\n${rendered}`);
    } else if (isNotesBlock(block) || isTabBlock(block)) {
      const body = block.content.trim();
      if (!body) continue;
      const heading = block.title.trim() || (block.type === 'tab' ? 'Tab' : 'Notes');
      parts.push(`\n## ${heading}\n${body}`);
    } else if (isChordsBlock(block) && block.sections.length > 0) {
      const heading = block.title.trim() || 'Chords';
      const body = block.sections
        .map((sec) => formatChordSection(sec, chordShift, notation, shapePreferFlats))
        .join('\n\n');
      parts.push(`\n## ${heading}\n${body}`);
    }
  }

  return parts.join('\n').trim();
}

/**
 * Tier 3 — Plain-Text Sharing Scaffold for Setlists.
 * Phase 7 will expand this into the customizable Plain-Text Setlist Designer.
 */
export function formatSetlistPlainTextBasic(
  setlist: Setlist,
  songMap: Map<string, Song>,
  notation: ChordNotation = 'intl',
): string {
  const lines: string[] = [setlist.name];
  let songNumber = 0;

  for (const item of setlist.items) {
    if (item.type === 'divider') {
      lines.push(`\n--- ${item.label || 'Section'} ---`);
      continue;
    }

    const song = songMap.get(item.songId);
    if (!song || song.deletedAt !== null || song.purgedAt != null) {
      lines.push(`• ${item.titleSnapshot || '[Deleted Song]'} (Deleted)`);
      continue;
    }

    songNumber += 1;
    const details: string[] = [];
    if (song.metadata.tuning) details.push(song.metadata.tuning);
    if (song.metadata.key) {
      const keyLabel = formatKeyForDisplay(song.metadata.key, 0, notation) ?? song.metadata.key;
      details.push(`Key ${keyLabel}`);
    }
    if (song.metadata.bpm !== undefined) details.push(`${song.metadata.bpm} BPM`);
    const suffix = details.length > 0 ? ` (${details.join(' · ')})` : '';
    const noteSuffix = item.note ? ` — ${item.note}` : '';
    lines.push(`${songNumber}. ${song.title}${suffix}${noteSuffix}`);
  }

  return lines.join('\n').trim();
}

export async function copyTextToClipboard(text: string): Promise<void> {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(text);
    return;
  }

  if (typeof document !== 'undefined') {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.setAttribute('readonly', 'true');
    textarea.style.position = 'fixed';
    textarea.style.opacity = '0';
    document.body.appendChild(textarea);
    textarea.select();
    try {
      document.execCommand('copy');
    } finally {
      textarea.remove();
    }
  }
}

export async function sharePlainText(
  title: string,
  text: string,
): Promise<'web-share' | 'clipboard' | 'cancelled'> {
  if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
    try {
      await navigator.share({ title, text });
      return 'web-share';
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        return 'cancelled';
      }
      // Fall back to clipboard on unsupported share sheet
    }
  }

  await copyTextToClipboard(text);
  return 'clipboard';
}
