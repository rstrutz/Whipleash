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
  getEffectiveSetlistFieldOrder,
  sanitizeSetlistExportConfig,
  type SetlistExportConfig,
  type SetlistExportFieldId,
  type SetlistItemFieldOverrides,
  type SongFieldKey,
} from '../utils/setlistExportPrefs';
import {
  analyzeSetlist,
  formatBreakDurationEnglish,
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
  extra?: {
    breakMinutes?: number;
    timeRange?: string | null;
  },
): string {
  const parts: string[] = [];
  if (extra?.breakMinutes && extra.breakMinutes > 0) {
    parts.push(formatBreakDurationEnglish(extra.breakMinutes));
  }
  if (config.wallClockTimes && extra?.timeRange) {
    parts.push(extra.timeRange);
  }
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

function formatSongFieldToken(
  field: SetlistExportFieldId,
  song: Song,
  note: string | undefined,
  notation: ChordNotation,
): string | null {
  switch (field) {
    case 'artist':
      return song.metadata.artist || null;
    case 'length':
      return song.metadata.duration || null;
    case 'key': {
      if (!song.metadata.key) return null;
      const keyLabel = formatKeyForDisplay(song.metadata.key, 0, notation) ?? song.metadata.key;
      return `Key ${keyLabel}`;
    }
    case 'tuning':
      return song.metadata.tuning || null;
    case 'capo':
      return song.metadata.capo !== undefined && song.metadata.capo > 0
        ? `Capo ${song.metadata.capo}`
        : null;
    case 'bpm':
      return song.metadata.bpm !== undefined ? `${song.metadata.bpm} BPM` : null;
    case 'timeSignature':
      return song.metadata.timeSignature || null;
    case 'startingNote': {
      if (!song.metadata.startingNote) return null;
      const startLabel =
        formatStartingNoteForDisplay(song.metadata.startingNote, 0, notation) ??
        song.metadata.startingNote;
      return `Start: ${startLabel}`;
    }
    case 'endingNote': {
      if (!song.metadata.endingNote) return null;
      const endLabel =
        formatStartingNoteForDisplay(song.metadata.endingNote, 0, notation) ??
        song.metadata.endingNote;
      return `End: ${endLabel}`;
    }
    case 'instrument':
      return song.metadata.instrument || null;
    case 'notes':
      return note || null;
  }
}

/**
 * Tier 3 — English-Only Plain-Text Setlist Designer Formatter:
 * - English labels (`1 song` / `8 songs`, `50 min`, `Capo 2`, `Tuning switch`)
 * - Verbatim user divider labels (with optional `---` dashes, break durations, and time ranges)
 * - Optional wall-clock timestamps honoring `config.wallClockTimes`
 * - Custom drag-ordered song metadata fields honoring `config.fieldOrder`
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
  const fieldOrder = getEffectiveSetlistFieldOrder(config);

  const analysis = analyzeSetlist(setlist, songMap);
  const lines: string[] = [];

  const headerTimeRange =
    analysis.startTime && analysis.endTimeLabel
      ? `${analysis.startTime}–${analysis.endTimeLabel}`
      : analysis.startTime;

  const headerSuffix = buildSectionSummarySuffix(
    analysis.totalPlayableCount,
    analysis.totalKnownDurationSeconds,
    analysis.totalMissingDurationCount,
    config,
    { timeRange: headerTimeRange },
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
      const secTimeRange =
        sec?.startTimeLabel && sec?.endTimeLabel
          ? `${sec.startTimeLabel}–${sec.endTimeLabel}`
          : null;
      const secSuffix = sec
        ? buildSectionSummarySuffix(
            sec.playableCount,
            sec.knownDurationSeconds,
            sec.missingDurationCount,
            config,
            {
              breakMinutes: sec.hasPrecedingPlayableSongs ? sec.breakMinutes : undefined,
              timeRange: secTimeRange,
            },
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

    let head =
      config.wallClockTimes && entry.startTimeLabel
        ? `${num}. [${entry.startTimeLabel}] ${song.title}`
        : `${num}. ${song.title}`;

    const orderedTokens: Array<{ field: SetlistExportFieldId; token: string }> = [];
    for (const field of fieldOrder) {
      if (!isFieldEnabled(item.id, field)) continue;
      const token = formatSongFieldToken(field, song, item.note, notation);
      if (token) {
        orderedTokens.push({ field, token });
      }
    }

    // Preserve classic `Title — Artist (...) — Note` phrasing when artist is first and/or note is last;
    // when dragged elsewhere in fieldOrder, render them inline in exact dragged sequence.
    if (orderedTokens.length > 0 && orderedTokens[0].field === 'artist') {
      head += ` — ${orderedTokens[0].token}`;
      orderedTokens.shift();
    }

    let noteSuffix = '';
    if (orderedTokens.length > 0 && orderedTokens[orderedTokens.length - 1].field === 'notes') {
      noteSuffix = ` — ${orderedTokens[orderedTokens.length - 1].token}`;
      orderedTokens.pop();
    }

    const detailSuffix =
      orderedTokens.length > 0
        ? ` (${orderedTokens.map((entryToken) => entryToken.token).join(' · ')})`
        : '';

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
