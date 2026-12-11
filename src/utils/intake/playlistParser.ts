import type { SongMetadata } from '../../db/schema';
import { sanitizeMetadata } from '../../db/mutations/songs';
import { normalizeTuningLabel } from '../../music/intakeInference';
import { normalizeKeyToCanonical, type ChordNotation } from '../../music/pitch';
import { parseSongFileName } from './filenameGrouping';
import {
  extractInlineSongHints,
  formatDurationSeconds,
  normalizeDurationString,
  splitArtistAndTitle,
  type ParsedSongListItem,
} from './listParser';

export type PlaylistFormatKind = 'csv' | 'm3u';

export interface ParsedPlaylistResult {
  format: PlaylistFormatKind;
  detectedPreset?: 'spotify' | 'rekordbox' | 'mixxx' | 'generic' | 'm3u';
  items: ParsedSongListItem[];
}

// Spotify pitch class integer (0..11) + mode (0 = minor, 1 = major)
const SPOTIFY_PITCH_CLASSES = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];

// Standard Camelot Wheel (used by Rekordbox / Mixed In Key / DJ exports)
const CAMELOT_TO_KEY: Record<string, string> = {
  '1A': 'Abm',
  '2A': 'Ebm',
  '3A': 'Bbm',
  '4A': 'Fm',
  '5A': 'Cm',
  '6A': 'Gm',
  '7A': 'Dm',
  '8A': 'Am',
  '9A': 'Em',
  '10A': 'Bm',
  '11A': 'F#m',
  '12A': 'C#m',
  '1B': 'B',
  '2B': 'F#',
  '3B': 'Db',
  '4B': 'Ab',
  '5B': 'Eb',
  '6B': 'Bb',
  '7B': 'F',
  '8B': 'C',
  '9B': 'G',
  '10B': 'D',
  '11B': 'A',
  '12B': 'E',
};

function stripBom(raw: string): string {
  return raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw;
}

function detectCsvDelimiter(text: string): ',' | ';' | '\t' {
  // Inspect first non-empty line outside quotes
  const firstLineEnd = text.search(/\r?\n/);
  const headerLine = firstLineEnd >= 0 ? text.slice(0, firstLineEnd) : text;
  let commas = 0;
  let semicolons = 0;
  let tabs = 0;
  let inQuotes = false;

  for (let i = 0; i < headerLine.length; i += 1) {
    const ch = headerLine[i];
    if (ch === '"') {
      inQuotes = !inQuotes;
    } else if (!inQuotes) {
      if (ch === ',') commas += 1;
      else if (ch === ';') semicolons += 1;
      else if (ch === '\t') tabs += 1;
    }
  }

  if (tabs > commas && tabs >= semicolons) return '\t';
  if (semicolons > commas && semicolons > 0) return ';';
  return ',';
}

/**
 * Pure-TS RFC-4180 CSV parser supporting BOM, CRLF/LF, quoted fields with embedded
 * delimiters and newlines, and escaped double quotes (`""`).
 */
export function parseRfc4180Csv(rawText: string): string[][] {
  const text = stripBom(rawText);
  if (!text.trim()) return [];

  const delimiter = detectCsvDelimiter(text);
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];

    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === '"' && field.length === 0) {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(field);
      field = '';
    } else if (ch === '\r') {
      if (text[i + 1] === '\n') i += 1;
      row.push(field);
      field = '';
      if (row.some((cell) => cell.trim() !== '')) {
        rows.push(row);
      }
      row = [];
    } else if (ch === '\n') {
      row.push(field);
      field = '';
      if (row.some((cell) => cell.trim() !== '')) {
        rows.push(row);
      }
      row = [];
    } else {
      field += ch;
    }
  }

  row.push(field);
  if (row.some((cell) => cell.trim() !== '')) {
    rows.push(row);
  }

  return rows;
}

function normalizeHeader(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function parsePlaylistKey(
  rawKey: string | undefined,
  rawMode: string | undefined,
  notation: ChordNotation,
): string | undefined {
  const trimmed = rawKey?.trim() ?? '';
  if (!trimmed) return undefined;

  // Camelot key (Rekordbox / DJ software): e.g. "8A", "11B"
  const camelot = CAMELOT_TO_KEY[trimmed.toUpperCase()];
  if (camelot) return camelot;

  // Spotify numeric pitch class 0..11 + optional Mode (0 = minor, 1 = major)
  if (/^\d{1,2}$/.test(trimmed)) {
    const pitchIdx = Number(trimmed);
    if (pitchIdx >= 0 && pitchIdx <= 11) {
      const root = SPOTIFY_PITCH_CLASSES[pitchIdx];
      const modeVal = rawMode?.trim();
      const isMinor = modeVal === '0' || /^minor$/i.test(modeVal ?? '');
      return isMinor ? `${root}m` : root;
    }
    return undefined;
  }

  // Standard or European key text (e.g. "Am", "F#m", "C major", "Hm")
  const cleaned = trimmed
    .replace(/\s+minor$/i, 'm')
    .replace(/\s+major$/i, '')
    .replace(/^([A-GH][#b♯♭]?)mi$/i, '$1m')
    .trim();
  const effNotation: ChordNotation =
    notation === 'euro' || /^H/i.test(cleaned) ? 'euro' : 'intl';
  return normalizeKeyToCanonical(cleaned, effNotation);
}

function parsePlaylistBpm(raw: string | undefined): number | undefined {
  if (!raw) return undefined;
  const cleaned = raw.trim().replace(',', '.').replace(/\s*bpm$/i, '');
  const n = Number(cleaned);
  if (!Number.isFinite(n)) return undefined;
  const rounded = Math.round(n);
  return rounded >= 30 && rounded <= 300 ? rounded : undefined;
}

function parsePlaylistTimeSignature(raw: string | undefined): string | undefined {
  const trimmed = raw?.trim() ?? '';
  if (!trimmed) return undefined;
  if (/^\d{1,2}\/\d{1,2}$/.test(trimmed)) return trimmed;
  // Spotify Exportify uses integer beats per bar (3, 4, 5, 6, 7)
  if (/^[2-7]$/.test(trimmed)) return `${trimmed}/4`;
  return undefined;
}

function parsePlaylistCapo(raw: string | undefined): number | undefined {
  const trimmed = raw?.trim() ?? '';
  if (!trimmed) return undefined;
  const m = trimmed.match(/\d{1,2}/);
  if (!m) return undefined;
  const val = Number(m[0]);
  return Number.isInteger(val) && val >= 0 && val <= 15 ? val : undefined;
}

function parseSpotifyArtistList(raw: string): string {
  // Exportify separates multiple artists with ";" or ","
  return raw
    .split(/\s*;\s*/)
    .map((s) => s.trim())
    .filter(Boolean)
    .join(', ');
}

interface CsvColumnMap {
  title: number;
  artist: number;
  bpm: number;
  key: number;
  mode: number;
  duration: number;
  durationMs: number;
  tuning: number;
  capo: number;
  timeSignature: number;
  tags: number;
  preset: 'spotify' | 'rekordbox' | 'mixxx' | 'generic';
}

function resolveCsvColumns(headerRow: string[]): CsvColumnMap | null {
  const headers = headerRow.map(normalizeHeader);

  const findExact = (candidates: string[]): number => {
    for (const c of candidates) {
      const idx = headers.indexOf(c);
      if (idx !== -1) return idx;
    }
    return -1;
  };

  const title = findExact(['track name', 'track title', 'song name', 'song title', 'title', 'song', 'track', 'name']);
  const artist = findExact(['artist name s', 'artist names', 'artist name', 'artists', 'artist', 'band', 'composer', 'performer']);
  const bpm = findExact(['bpm', 'tempo', 'average bpm']);
  const key = findExact(['key', 'musical key', 'tonality', 'initial key']);
  const mode = findExact(['mode']);
  const durationMs = findExact(['duration ms', 'track duration ms', 'length ms']);
  const duration = findExact(['duration', 'time', 'length', 'duration s', 'duration sec']);
  const tuning = findExact(['tuning', 'guitar tuning']);
  const capo = findExact(['capo']);
  const timeSignature = findExact(['time signature', 'meter']);
  const tags = findExact(['tags', 'genres', 'genre']);

  if (title === -1 && artist === -1) {
    return null;
  }

  let preset: CsvColumnMap['preset'] = 'generic';
  if (headers.includes('track name') && (headers.includes('artist name s') || durationMs !== -1)) {
    preset = 'spotify';
  } else if (headers.includes('track title') || headers.includes('dj play count')) {
    preset = 'rekordbox';
  } else if (headers.includes('bpm') && headers.includes('duration') && headers.includes('key')) {
    preset = 'mixxx';
  }

  return {
    title: title !== -1 ? title : 0,
    artist,
    bpm,
    key,
    mode,
    duration,
    durationMs,
    tuning,
    capo,
    timeSignature,
    tags,
    preset,
  };
}

/**
 * Parses a `.csv` playlist export (Spotify/Exportify, Rekordbox, Mixxx, or generic).
 */
export function parseCsvPlaylist(
  rawText: string,
  notation: ChordNotation = 'intl',
): ParsedPlaylistResult {
  const rows = parseRfc4180Csv(rawText);
  if (rows.length === 0) {
    return { format: 'csv', detectedPreset: 'generic', items: [] };
  }

  const colMap = resolveCsvColumns(rows[0]);
  const dataRows = colMap ? rows.slice(1) : rows;
  const items: ParsedSongListItem[] = [];

  for (const row of dataRows) {
    if (colMap) {
      const rawTitle = (row[colMap.title] ?? '').trim();
      const rawArtist = colMap.artist >= 0 ? parseSpotifyArtistList(row[colMap.artist] ?? '') : '';
      if (!rawTitle) continue;

      const { cleaned: cleanedTitle, metadata: inlineMeta } = extractInlineSongHints(
        rawTitle,
        notation,
      );

      let title = cleanedTitle || rawTitle;
      let artist = rawArtist;
      if (!artist) {
        const split = splitArtistAndTitle(title);
        title = split.title;
        artist = split.artist;
      }

      const rawDurMs = colMap.durationMs >= 0 ? row[colMap.durationMs]?.trim() : undefined;
      let duration: string | undefined;
      if (rawDurMs && /^\d+(?:\.\d+)?$/.test(rawDurMs)) {
        duration = formatDurationSeconds(Number(rawDurMs) / 1000);
      } else if (colMap.duration >= 0) {
        duration = normalizeDurationString(row[colMap.duration] ?? '');
      }

      const metadata: Partial<SongMetadata> = sanitizeMetadata({
        ...inlineMeta,
        ...(artist ? { artist } : {}),
        ...(colMap.bpm >= 0 ? { bpm: parsePlaylistBpm(row[colMap.bpm]) } : {}),
        ...(colMap.key >= 0
          ? {
              key: parsePlaylistKey(
                row[colMap.key],
                colMap.mode >= 0 ? row[colMap.mode] : undefined,
                notation,
              ),
            }
          : {}),
        ...(duration ? { duration } : {}),
        ...(colMap.tuning >= 0 ? { tuning: normalizeTuningLabel(row[colMap.tuning] ?? '') } : {}),
        ...(colMap.capo >= 0 ? { capo: parsePlaylistCapo(row[colMap.capo]) } : {}),
        ...(colMap.timeSignature >= 0
          ? { timeSignature: parsePlaylistTimeSignature(row[colMap.timeSignature]) }
          : {}),
      });

      const tags =
        colMap.tags >= 0
          ? (row[colMap.tags] ?? '')
              .split(/[,;|]/)
              .map((t) => t.trim())
              .filter(Boolean)
              .slice(0, 6)
          : [];

      items.push({
        id: crypto.randomUUID(),
        title,
        artist: metadata.artist ?? artist,
        metadata,
        tags,
        rawLine: row.join(', '),
      });
    } else {
      // Headerless fallback: Col 0 = Title (or "Artist - Title"), Col 1 = Artist
      const col0 = (row[0] ?? '').trim();
      const col1 = (row[1] ?? '').trim();
      if (!col0) continue;
      const { cleaned, metadata } = extractInlineSongHints(col0, notation);
      let title = cleaned || col0;
      let artist = col1;
      if (!artist) {
        const split = splitArtistAndTitle(title);
        title = split.title;
        artist = split.artist;
      }
      items.push({
        id: crypto.randomUUID(),
        title,
        artist,
        metadata: sanitizeMetadata({ ...metadata, ...(artist ? { artist } : {}) }),
        tags: [],
        rawLine: row.join(', '),
      });
    }
  }

  return {
    format: 'csv',
    detectedPreset: colMap?.preset ?? 'generic',
    items,
  };
}

/**
 * Parses an `.m3u` or `.m3u8` playlist (`#EXTINF:<seconds>,<Artist - Title>` + path fallback).
 */
export function parseM3uPlaylist(
  rawText: string,
  notation: ChordNotation = 'intl',
): ParsedPlaylistResult {
  const lines = stripBom(rawText).replace(/\r\n?/g, '\n').split('\n');
  const items: ParsedSongListItem[] = [];

  let pendingExtInf: { duration?: string; display: string } | null = null;

  const pushEntry = (
    displayOrPath: string,
    durationFromExtInf: string | undefined,
    fromFilePath: boolean,
  ) => {
    let title = '';
    let artist = '';
    let metadata: Partial<SongMetadata> = {};

    if (fromFilePath) {
      const cleanPath = displayOrPath.split(/[\\/]/).pop() ?? displayOrPath;
      const parsed = parseSongFileName(cleanPath);
      const hints = extractInlineSongHints(parsed.title, notation);
      title = hints.cleaned || parsed.title;
      artist = parsed.artist ?? '';
      metadata = hints.metadata;
    } else {
      const hints = extractInlineSongHints(displayOrPath, notation);
      const split = splitArtistAndTitle(hints.cleaned || displayOrPath);
      title = split.title;
      artist = split.artist;
      metadata = hints.metadata;
    }

    if (!title) return;
    const mergedMeta = sanitizeMetadata({
      ...metadata,
      ...(artist ? { artist } : {}),
      ...(durationFromExtInf && !metadata.duration ? { duration: durationFromExtInf } : {}),
    });

    items.push({
      id: crypto.randomUUID(),
      title,
      artist: mergedMeta.artist ?? artist,
      metadata: mergedMeta,
      tags: [],
      rawLine: displayOrPath,
    });
  };

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;

    if (trimmed.startsWith('#')) {
      const extinfMatch = trimmed.match(/^#EXTINF:\s*(-?\d+(?:\.\d+)?)\s*(?:[^,]*)?,\s*(.*)$/i);
      if (extinfMatch) {
        const secs = Number(extinfMatch[1]);
        const duration = secs > 0 ? formatDurationSeconds(secs) : undefined;
        const display = extinfMatch[2].trim();
        pendingExtInf = { duration, display };
      }
      continue;
    }

    if (pendingExtInf && pendingExtInf.display) {
      pushEntry(pendingExtInf.display, pendingExtInf.duration, false);
    } else {
      pushEntry(trimmed, pendingExtInf?.duration, true);
    }
    pendingExtInf = null;
  }

  // Handle dangling #EXTINF with no trailing path line
  if (pendingExtInf && pendingExtInf.display) {
    pushEntry(pendingExtInf.display, pendingExtInf.duration, false);
  }

  return {
    format: 'm3u',
    detectedPreset: 'm3u',
    items,
  };
}

export function parsePlaylistFileContent(
  fileName: string,
  content: string,
  notation: ChordNotation = 'intl',
): ParsedPlaylistResult {
  const lower = fileName.trim().toLowerCase();
  if (lower.endsWith('.m3u') || lower.endsWith('.m3u8') || /^#EXTM3U\b/im.test(content)) {
    return parseM3uPlaylist(content, notation);
  }
  return parseCsvPlaylist(content, notation);
}
