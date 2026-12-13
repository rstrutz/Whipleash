import type { SongMetadata } from '../../db/schema';
import { normalizeKeyToCanonical, type ChordNotation } from '../../music/pitch';
import { normalizeTuningLabel } from '../../music/intakeInference';

export interface ParsedHeaderLinesResult {
  metadata: Partial<SongMetadata>;
  peeledLineIndices: Set<number>;
}

const CAPO_WORDS: Record<string, number> = {
  none: 0,
  no: 0,
  zero: 0,
  first: 1,
  second: 2,
  third: 3,
  fourth: 4,
  fifth: 5,
  sixth: 6,
  seventh: 7,
  eighth: 8,
  ninth: 9,
  tenth: 10,
};

function parseCapoValue(raw: string): number | undefined {
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed || /^(?:no\s*capo|none|0)$/i.test(trimmed)) return undefined;
  const digitMatch = trimmed.match(/\b(\d{1,2})(?:st|nd|rd|th)?\b/);
  if (digitMatch) {
    const n = Number(digitMatch[1]);
    if (Number.isInteger(n) && n >= 1 && n <= 15) return n;
  }
  for (const [word, num] of Object.entries(CAPO_WORDS)) {
    if (num > 0 && new RegExp(`\\b${word}\\b`, 'i').test(trimmed)) {
      return num;
    }
  }
  return undefined;
}

function parseBpmValue(raw: string): number | undefined {
  const match = raw.match(/\b(\d{2,3})(?:\.\d+)?\b/);
  if (!match) return undefined;
  const bpm = Math.round(Number(match[1]));
  if (Number.isFinite(bpm) && bpm >= 30 && bpm <= 300) {
    return bpm;
  }
  return undefined;
}

function parseKeyValue(raw: string, notation: ChordNotation): string | undefined {
  const cleaned = raw
    .trim()
    .replace(/^(?:of\s+)/i, '')
    .replace(/\s*\(.*?\)\s*$/, '')
    .replace(/^([A-Ga-gHh][#b♯♭]?)mi(?=$|\s)/, '$1m')
    .trim();
  if (!cleaned) return undefined;
  const effNotation: ChordNotation =
    notation === 'euro' || /^H(?:[mb#]|in|or)?$/i.test(cleaned) ? 'euro' : 'intl';
  const normalized = normalizeKeyToCanonical(cleaned, effNotation);
  if (!normalized || normalized.length > 16) return undefined;
  // Guard against capturing unrelated prose
  if (!/^[A-G][#b]?(?:m|min|minor|maj|major|dim|aug|dorian|mixolydian|lydian|phrygian)?$/i.test(normalized)) {
    return undefined;
  }
  return normalized;
}

/**
 * Parses leading or header-region lines for musical metadata (`Key`, `Capo`,
 * `BPM`/`Tempo`, `Tuning`, `Time Signature`) without false-positiving on lyrics.
 * Shared by the lazy PDF page-1 text scanner and the SongPage Paste Sanitizer.
 */
export function parseMetadataHeaderLines(
  lines: string[],
  notation: ChordNotation = 'intl',
  options?: { maxScanLines?: number; stopOnNonHeader?: boolean },
): ParsedHeaderLinesResult {
  const maxScan = options?.maxScanLines ?? 20;
  const stopOnNonHeader = options?.stopOnNonHeader ?? false;
  const metadata: Partial<SongMetadata> = {};
  const peeledLineIndices = new Set<number>();

  let nonEmptySeen = 0;

  for (let i = 0; i < lines.length && nonEmptySeen < maxScan; i += 1) {
    const rawLine = lines[i];
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    nonEmptySeen += 1;

    // Split multi-field header lines like "Key: Am | Capo: 2 | BPM: 120" or "Key: G · Tempo: 96"
    const segments = trimmed.split(/\s*[|·•]\s*/).filter(Boolean);
    let matchedSegmentCount = 0;

    for (const seg of segments) {
      let matched = false;

      const tuningMatch = seg.match(/^(?:tuning|lad[eě]n[ií])\s*[:=-]\s*(.+)$/i);
      if (tuningMatch) {
        const val = normalizeTuningLabel(tuningMatch[1]);
        if (val && !metadata.tuning) metadata.tuning = val;
        matched = true;
      }

      const capoMatch =
        seg.match(/^(?:capo|kapodastr)\s*[:=-]?\s*(.+)$/i) ??
        seg.match(/^no\s+capo$/i);
      if (!matched && capoMatch) {
        if (capoMatch[1]) {
          const val = parseCapoValue(capoMatch[1]);
          if (val !== undefined && metadata.capo === undefined) metadata.capo = val;
        }
        matched = true;
      }

      const keyMatch = seg.match(/^(?:key|t[oó]nina)\s*(?:of\s*)?[:=-]\s*(.+)$/i);
      if (!matched && keyMatch) {
        const val = parseKeyValue(keyMatch[1], notation);
        if (val && !metadata.key) metadata.key = val;
        matched = true;
      }

      const bpmMatch =
        seg.match(/^(?:bpm|tempo)\s*[:=-]\s*(.+)$/i) ??
        seg.match(/^(?:♩|q)\s*=\s*(\d{2,3})\b/i) ??
        seg.match(/^(\d{2,3})\s*bpm$/i);
      if (!matched && bpmMatch) {
        const val = parseBpmValue(bpmMatch[1]);
        if (val !== undefined && metadata.bpm === undefined) metadata.bpm = val;
        matched = true;
      }

      const timeMatch = seg.match(/^(?:time(?:\s+signature)?|meter|takt)\s*[:=-]\s*(\d{1,2}\/\d{1,2})\b/i);
      if (!matched && timeMatch) {
        if (!metadata.timeSignature) metadata.timeSignature = timeMatch[1];
        matched = true;
      }

      if (matched) matchedSegmentCount += 1;
    }

    if (matchedSegmentCount > 0 && matchedSegmentCount === segments.length) {
      peeledLineIndices.add(i);
    } else if (stopOnNonHeader && peeledLineIndices.size > 0) {
      break;
    } else if (stopOnNonHeader && nonEmptySeen >= 2 && peeledLineIndices.size === 0) {
      // Allow at most 1 non-header title/artist line before header fields when peeling pastes
      if (nonEmptySeen > 3) break;
    }
  }

  return { metadata, peeledLineIndices };
}

/**
 * Filters a metadata suggestion down to ONLY fields that are currently blank
 * on the song so existing manual fields are never overwritten.
 */
export function filterBlankMetadataPatch(
  patch: Partial<SongMetadata>,
  current: SongMetadata,
): Partial<SongMetadata> {
  const out: Partial<SongMetadata> = {};
  if (patch.artist && !current.artist) out.artist = patch.artist;
  if (patch.tuning && !current.tuning) out.tuning = patch.tuning;
  if (patch.key && !current.key) out.key = patch.key;
  if (patch.bpm !== undefined && current.bpm === undefined) out.bpm = patch.bpm;
  if (patch.capo !== undefined && current.capo === undefined) out.capo = patch.capo;
  if (patch.timeSignature && !current.timeSignature) out.timeSignature = patch.timeSignature;
  if (patch.instrument && !current.instrument) out.instrument = patch.instrument;
  if (patch.duration && !current.duration) out.duration = patch.duration;
  if (patch.startingNote && !current.startingNote) out.startingNote = patch.startingNote;
  if (patch.endingNote && !current.endingNote) out.endingNote = patch.endingNote;
  return out;
}
