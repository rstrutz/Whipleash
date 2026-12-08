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
import {
  DEFAULT_SETLIST_EXPORT_CONFIG,
  sanitizeSetlistExportConfig,
  type SetlistExportConfig,
  type SetlistItemFieldOverrides,
  type SongFieldKey,
} from '../utils/setlistExportPrefs';
import {
  analyzeSetlist,
  formatMissingDurationEnglish,
  formatSetDurationEnglish,
  formatSongCountEnglish,
} from '../utils/setlistIntelligence';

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

  if (song.metadata.endingNote) {
    const endDisplay = formatStartingNoteForDisplay(
      song.metadata.endingNote,
      semitones,
      notation,
      soundPreferFlats,
    );
    if (endDisplay) {
      metaBits.push(`End: ${endDisplay}`);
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

export interface SetlistPlainTextOptions {
  config?: Partial<SetlistExportConfig>;
  itemOverrides?: Record<string, SetlistItemFieldOverrides>;
  notation?: ChordNotation;
}

function buildSectionSummarySuffix(
  playableCount: number,
  knownDurationSeconds: number,
  missingDurationCount: number,
  config: SetlistExportConfig,
): string {
  const parts: string[] = [];
  if (config.counts) {
    parts.push(formatSongCountEnglish(playableCount));
  }
  if (config.setDuration && playableCount > 0) {
    if (knownDurationSeconds > 0) {
      const durLabel = formatSetDurationEnglish(knownDurationSeconds);
      parts.push(
        missingDurationCount > 0
          ? `${durLabel}, ${formatMissingDurationEnglish(missingDurationCount)}`
          : durLabel,
      );
    } else if (missingDurationCount > 0) {
      parts.push(formatMissingDurationEnglish(missingDurationCount));
    }
  }
  return parts.length > 0 ? ` (${parts.join(' · ')})` : '';
}

/**
 * Tier 3 — English-Only Plain-Text Setlist Designer Formatter:
 * - English labels (`1 song` / `8 songs`, `50 min`, `Capo 2`, `Tuning switch`)
 * - Verbatim user divider labels (with optional `---` dashes)
 * - Pitch spelling for Key & Starting Note honoring `whipleash:chordNotation`
 * - Duplicate-safe per-item field overrides (`itemOverrides[item.id]`)
 */
export function formatSetlistPlainText(
  setlist: Setlist,
  songMap: Map<string, Song>,
  options: SetlistPlainTextOptions = {},
): string {
  const config: SetlistExportConfig = sanitizeSetlistExportConfig({
    ...DEFAULT_SETLIST_EXPORT_CONFIG,
    ...options.config,
  });
  const itemOverrides = options.itemOverrides ?? {};
  const notation: ChordNotation = options.notation ?? 'intl';

  const analysis = analyzeSetlist(setlist, songMap);
  const lines: string[] = [];

  const headerSuffix = buildSectionSummarySuffix(
    analysis.totalPlayableCount,
    analysis.totalKnownDurationSeconds,
    analysis.totalMissingDurationCount,
    config,
  );
  lines.push(`${setlist.name}${headerSuffix}`);

  const isFieldEnabled = (itemId: string, field: SongFieldKey): boolean => {
    const override = itemOverrides[itemId]?.[field];
    return typeof override === 'boolean' ? override : config[field];
  };

  for (const entry of analysis.items) {
    const { item } = entry;

    if (item.type === 'divider') {
      const sec = analysis.sectionByDividerId.get(item.id);
      const secSuffix = sec
        ? buildSectionSummarySuffix(
            sec.playableCount,
            sec.knownDurationSeconds,
            sec.missingDurationCount,
            config,
          )
        : '';
      const verbatimLabel = item.label;
      const dividerText = config.dashes
        ? `--- ${verbatimLabel}${secSuffix} ---`
        : `${verbatimLabel}${secSuffix}`;
      lines.push(`\n${dividerText}`);
      continue;
    }

    if (entry.status !== 'playable' || !entry.song) {
      if (config.deletedSongs) {
        const deletedLabel =
          (entry.status === 'binned' && entry.song?.title) ||
          item.titleSnapshot ||
          '[Deleted Song]';
        lines.push(`• ${deletedLabel} (Deleted)`);
      }
      continue;
    }

    if (config.tuningSwitches && entry.tuningSwitchBefore) {
      lines.push(
        `  [Tuning switch: ${entry.tuningSwitchBefore.fromTuning} → ${entry.tuningSwitchBefore.toTuning}]`,
      );
    }

    const song = entry.song;
    const num = entry.songNumber ?? 0;

    let head = `${num}. ${song.title}`;
    if (isFieldEnabled(item.id, 'artist') && song.metadata.artist) {
      head += ` — ${song.metadata.artist}`;
    }

    const details: string[] = [];
    if (isFieldEnabled(item.id, 'length') && song.metadata.duration) {
      details.push(song.metadata.duration);
    }
    if (isFieldEnabled(item.id, 'key') && song.metadata.key) {
      const keyLabel = formatKeyForDisplay(song.metadata.key, 0, notation) ?? song.metadata.key;
      details.push(`Key ${keyLabel}`);
    }
    if (isFieldEnabled(item.id, 'tuning') && song.metadata.tuning) {
      details.push(song.metadata.tuning);
    }
    if (
      isFieldEnabled(item.id, 'capo') &&
      song.metadata.capo !== undefined &&
      song.metadata.capo > 0
    ) {
      details.push(`Capo ${song.metadata.capo}`);
    }
    if (isFieldEnabled(item.id, 'bpm') && song.metadata.bpm !== undefined) {
      details.push(`${song.metadata.bpm} BPM`);
    }
    if (isFieldEnabled(item.id, 'timeSignature') && song.metadata.timeSignature) {
      details.push(song.metadata.timeSignature);
    }
    if (isFieldEnabled(item.id, 'startingNote') && song.metadata.startingNote) {
      const startLabel =
        formatStartingNoteForDisplay(song.metadata.startingNote, 0, notation) ??
        song.metadata.startingNote;
      details.push(`Start: ${startLabel}`);
    }
    if (isFieldEnabled(item.id, 'endingNote') && song.metadata.endingNote) {
      const endLabel =
        formatStartingNoteForDisplay(song.metadata.endingNote, 0, notation) ??
        song.metadata.endingNote;
      details.push(`End: ${endLabel}`);
    }
    if (isFieldEnabled(item.id, 'instrument') && song.metadata.instrument) {
      details.push(song.metadata.instrument);
    }

    const detailSuffix = details.length > 0 ? ` (${details.join(' · ')})` : '';
    const noteSuffix =
      isFieldEnabled(item.id, 'notes') && item.note ? ` — ${item.note}` : '';

    lines.push(`${head}${detailSuffix}${noteSuffix}`);
  }

  return lines.join('\n').trim();
}

/**
 * Convenience wrapper delegating to `formatSetlistPlainText` with default config.
 */
export function formatSetlistPlainTextBasic(
  setlist: Setlist,
  songMap: Map<string, Song>,
  notation: ChordNotation = 'intl',
): string {
  return formatSetlistPlainText(setlist, songMap, { notation });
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
