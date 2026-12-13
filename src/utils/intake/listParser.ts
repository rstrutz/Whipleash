import type { SongMetadata } from '../../db/schema';
import { normalizeTuningLabel } from '../../music/intakeInference';
import { normalizeKeyToCanonical, type ChordNotation } from '../../music/pitch';
import { sanitizeMetadata } from '../../db/mutations/songs';

export interface ParsedSongListItem {
  id: string;
  title: string;
  artist: string;
  metadata: Partial<SongMetadata>;
  tags: string[];
  rawLine: string;
}

const DECORATIVE_DIVIDER_REGEX = /^[\s\-_=*~•·]+$/;
const LEADING_LIST_MARKER_REGEX =
  /^\s*(?:[-*+•]\s*(?:\[[ xX]\]\s*)?|\[\d{1,3}\]\s*|\d{1,3}\s*[.)]\s*|\d{1,3}\s*[-–]\s+)/;

const VALID_TIME_SIGNATURES = new Set([
  '2/2',
  '2/4',
  '3/4',
  '3/8',
  '4/4',
  '5/4',
  '5/8',
  '6/4',
  '6/8',
  '7/4',
  '7/8',
  '9/8',
  '12/8',
]);

const KNOWN_TUNING_HINT_REGEX =
  /^(?:(?:tuning|lad[eě]n[ií])\s*[:=-]\s*.+|(?:e\s*)?standard|drop\s+[a-g][#b]?|half[\s-]*step\s*down|full[\s-]*step\s*down|whole[\s-]*step\s*down|[a-g][#b]?\s+standard|open\s+[a-g][#b]?m?|dadgad|d\s*a\s*d\s*g\s*a\s*d|eadgbe|eb\s+standard|c#\s+standard|d#\s+standard|drop\s+c#|drop\s+db|drop\s+d|drop\s+c|drop\s+b|drop\s+a)$/i;

export function formatDurationSeconds(totalSeconds: number): string | undefined {
  if (!Number.isFinite(totalSeconds) || totalSeconds <= 0) return undefined;
  const rounded = Math.round(totalSeconds);
  if (rounded <= 0 || rounded > 60 * 60 * 3) return undefined;
  const mins = Math.floor(rounded / 60);
  const secs = rounded % 60;
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

export function normalizeDurationString(raw: string): string | undefined {
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  const clock = trimmed.match(/^(\d{1,2}):([0-5]\d)(?::([0-5]\d))?$/);
  if (clock) {
    if (clock[3] !== undefined) {
      const h = Number(clock[1]);
      const m = Number(clock[2]);
      const s = Number(clock[3]);
      return formatDurationSeconds(h * 3600 + m * 60 + s);
    }
    const mins = Number(clock[1]);
    const secs = Number(clock[2]);
    if (mins === 0 && secs === 0) return undefined;
    return `${mins}:${String(secs).padStart(2, '0')}`;
  }
  if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
    const num = Number(trimmed);
    if (!Number.isFinite(num) || num <= 0) return undefined;
    // Heuristic: values >= 10000 are milliseconds (e.g. Spotify/Exportify Duration (ms))
    return formatDurationSeconds(num >= 10_000 ? num / 1000 : num);
  }
  return undefined;
}

function parseSingleHintToken(
  token: string,
  notation: ChordNotation,
  metadata: Partial<SongMetadata>,
): boolean {
  const trimmed = token.trim();
  if (!trimmed) return false;

  // BPM: "132 BPM", "132bpm", "BPM 132", "Tempo: 120"
  const bpmMatch =
    trimmed.match(/^(\d{2,3})(?:\.\d+)?\s*bpm$/i) ??
    trimmed.match(/^(?:bpm|tempo)\s*[:=-]?\s*(\d{2,3})(?:\.\d+)?$/i);
  if (bpmMatch) {
    const val = Math.round(Number(bpmMatch[1]));
    if (val >= 30 && val <= 300) {
      if (metadata.bpm === undefined) metadata.bpm = val;
      return true;
    }
  }

  // Duration: "3:45", "04:12"
  if (/^\d{1,2}:[0-5]\d$/.test(trimmed)) {
    const dur = normalizeDurationString(trimmed);
    if (dur) {
      if (!metadata.duration) metadata.duration = dur;
      return true;
    }
  }

  // Capo: "Capo 2", "Capo: 4", "Kapodastr 3"
  const capoMatch = trimmed.match(/^(?:capo|kapodastr)\s*[:=-]?\s*(\d{1,2})$/i);
  if (capoMatch) {
    const val = Number(capoMatch[1]);
    if (Number.isInteger(val) && val >= 0 && val <= 15) {
      if (metadata.capo === undefined) metadata.capo = val;
      return true;
    }
  }

  // Key: "Key Em", "Key: F#m", "Tónina: Hm"
  const keyMatch = trimmed.match(
    /^(?:key|t[oó]nina)\s*[:=-]?\s*([A-GH][#b♯♭]?(?:m|mi|min|minor|maj|major)?)$/i,
  );
  if (keyMatch) {
    const rawKey = keyMatch[1].replace(/^([A-GH][#b♯♭]?)mi$/i, '$1m');
    const effNotation: ChordNotation =
      notation === 'euro' || /^H/i.test(rawKey) ? 'euro' : 'intl';
    const canonical = normalizeKeyToCanonical(rawKey, effNotation);
    if (canonical) {
      if (!metadata.key) metadata.key = canonical;
      return true;
    }
  }

  // Time signature: "6/8", "4/4"
  if (VALID_TIME_SIGNATURES.has(trimmed)) {
    if (!metadata.timeSignature) metadata.timeSignature = trimmed;
    return true;
  }

  // Tuning: "Drop D", "Eb Standard", "DADGAD", "Tuning: Drop C"
  if (KNOWN_TUNING_HINT_REGEX.test(trimmed)) {
    const rawTuning = trimmed.replace(/^(?:tuning|lad[eě]n[ií])\s*[:=-]\s*/i, '');
    const normalized = normalizeTuningLabel(rawTuning);
    if (normalized) {
      if (!metadata.tuning) metadata.tuning = normalized;
      return true;
    }
  }

  return false;
}

/**
 * Extracts inline bracketed/parenthesized hints like `(Drop D)`, `[132 BPM]`,
 * `[Key Em]`, `[3:45]`, `[Capo 2]`, or combined `[Key Em, 132 BPM]` from a song line.
 * Preserves non-hint parentheticals such as `(Acoustic)` or `(Live)`.
 */
export function extractInlineSongHints(
  raw: string,
  notation: ChordNotation = 'intl',
): { cleaned: string; metadata: Partial<SongMetadata> } {
  const metadata: Partial<SongMetadata> = {};

  const cleaned = raw.replace(/\s*(?:\[([^\]]+)\]|\(([^)]+)\))/g, (full, sq?: string, paren?: string) => {
    const inner = (sq ?? paren ?? '').trim();
    if (!inner) return full;

    const parts = inner.split(/\s*[,;|·]\s*/).filter(Boolean);
    if (parts.length === 0) return full;

    const tempMeta: Partial<SongMetadata> = {};
    let matchedCount = 0;
    for (const part of parts) {
      if (parseSingleHintToken(part, notation, tempMeta)) {
        matchedCount += 1;
      }
    }

    if (matchedCount === parts.length) {
      Object.assign(metadata, { ...tempMeta, ...metadata });
      return '';
    }

    return full;
  });

  return {
    cleaned: cleaned.replace(/\s+/g, ' ').trim(),
    metadata: sanitizeMetadata(metadata),
  };
}

/**
 * Splits a cleaned song line into `Artist` and `Title` when separated by ` - ` or ` – `.
 * Keeps unsplit lines as `title` with empty `artist`.
 */
export function splitArtistAndTitle(line: string): { title: string; artist: string } {
  const trimmed = line.trim();
  const dashMatch = trimmed.match(/^(.+?)\s+[-–—]\s+(.+)$/);
  if (dashMatch) {
    const left = dashMatch[1].trim();
    const right = dashMatch[2].trim();
    if (left.length >= 1 && right.length >= 1 && !/^\d+$/.test(left)) {
      return { artist: left, title: right };
    }
  }
  return { title: trimmed, artist: '' };
}

/**
 * Parses a single non-empty song line (stripping leading numbering/bullets and inline hints).
 */
export function parseSongListLine(
  rawLine: string,
  notation: ChordNotation = 'intl',
): ParsedSongListItem | null {
  const stripped = rawLine.trim().replace(LEADING_LIST_MARKER_REGEX, '').trim();
  if (!stripped || DECORATIVE_DIVIDER_REGEX.test(stripped)) {
    return null;
  }

  const { cleaned, metadata } = extractInlineSongHints(stripped, notation);
  if (!cleaned) return null;

  const { title, artist } = splitArtistAndTitle(cleaned);
  if (!title) return null;

  return {
    id: crypto.randomUUID(),
    title,
    artist,
    metadata,
    tags: [],
    rawLine,
  };
}

/**
 * Parses a pasted multi-line plain-text song list into editable draft rows.
 */
export function parseSongListText(
  rawText: string,
  notation: ChordNotation = 'intl',
): ParsedSongListItem[] {
  const lines = rawText.replace(/\r\n?/g, '\n').split('\n');
  const results: ParsedSongListItem[] = [];

  for (const line of lines) {
    const parsed = parseSongListLine(line, notation);
    if (parsed) {
      results.push(parsed);
    }
  }

  return results;
}

/**
 * Swaps Title and Artist across rows that have both values populated.
 */
export function swapListTitleAndArtist<T extends { title: string; artist: string }>(
  items: T[],
): T[] {
  return items.map((item) => {
    if (!item.artist.trim()) return item;
    return {
      ...item,
      title: item.artist,
      artist: item.title,
    };
  });
}
