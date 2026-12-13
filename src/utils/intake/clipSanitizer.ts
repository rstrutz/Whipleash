import type { ChordSection, SongMetadata } from '../../db/schema';
import { sanitizeMetadata } from '../../db/mutations/songs';
import { normalizeTuningLabel } from '../../music/intakeInference';
import { normalizeKeyToCanonical, type ChordNotation } from '../../music/pitch';
import { parseYouTubeUrl } from '../youtube';
import { normalizeDurationString } from './listParser';
import { sanitizeAndClassifyWorkspacePaste } from './pasteSanitizer';

export const MAX_CLIP_PAYLOAD_BYTES = 200 * 1024; // 200 KB hard cap
export const CLIP_CLIPBOARD_PREFIX = 'WHIPLEASH_CLIP_V1:';

export type ClippedElementKind = 'lyrics' | 'chords' | 'tab' | 'youtube' | 'notes';

export interface SanitizedClipPayload {
  title: string;
  artist: string;
  sourceUrl?: string;
  sourceHost?: string;
  kind: ClippedElementKind;
  content: string;
  sections?: ChordSection[];
  youtubeUrl?: string;
  youtubeStartSeconds?: number;
  metadata: Partial<SongMetadata>;
}

export type ClipSanitizeResult =
  | { ok: true; payload: SanitizedClipPayload }
  | { ok: false; error: string };

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function stripControlChars(input: string): string {
  let out = '';
  for (let i = 0; i < input.length; i += 1) {
    const code = input.charCodeAt(i);
    if (
      (code >= 0 && code <= 8) ||
      code === 11 ||
      code === 12 ||
      (code >= 14 && code <= 31) ||
      code === 127
    ) {
      continue;
    }
    out += input[i];
  }
  return out;
}

function cleanPlainString(value: unknown, maxLen: number): string {
  if (typeof value !== 'string') return '';
  return stripControlChars(value).trim().slice(0, maxLen);
}

function sanitizeSourceUrl(raw: unknown): { url?: string; host?: string } {
  const str = cleanPlainString(raw, 2048);
  if (!str) return {};
  try {
    const parsed = new URL(str);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return {};
    }
    return {
      url: parsed.toString(),
      host: parsed.hostname.replace(/^www\./i, '').toLowerCase(),
    };
  } catch {
    return {};
  }
}

function sanitizeClipMetadataObject(
  rawMeta: unknown,
  notation: ChordNotation,
): Partial<SongMetadata> {
  if (!rawMeta || typeof rawMeta !== 'object' || Array.isArray(rawMeta)) {
    return {};
  }
  const rec = rawMeta as Record<string, unknown>;
  const out: Partial<SongMetadata> = {};

  const artist = cleanPlainString(rec.artist, 160);
  if (artist) out.artist = artist;

  const tuning = cleanPlainString(rec.tuning, 64);
  if (tuning) {
    out.tuning = normalizeTuningLabel(tuning) ?? tuning;
  }

  const rawKey = cleanPlainString(rec.key, 24);
  if (rawKey) {
    const effNotation: ChordNotation =
      notation === 'euro' || /^H/i.test(rawKey) ? 'euro' : 'intl';
    out.key = normalizeKeyToCanonical(rawKey, effNotation);
  }

  const bpmRaw = typeof rec.bpm === 'number' ? rec.bpm : Number(cleanPlainString(rec.bpm, 10));
  if (Number.isFinite(bpmRaw) && bpmRaw >= 30 && bpmRaw <= 300) {
    out.bpm = Math.round(bpmRaw);
  }

  const capoRaw = typeof rec.capo === 'number' ? rec.capo : Number(cleanPlainString(rec.capo, 10));
  if (Number.isFinite(capoRaw) && capoRaw >= 0 && capoRaw <= 15) {
    out.capo = Math.round(capoRaw);
  }

  const timeSig = cleanPlainString(rec.timeSignature, 12);
  if (/^\d{1,2}\/\d{1,2}$/.test(timeSig)) {
    out.timeSignature = timeSig;
  }

  const dur = normalizeDurationString(cleanPlainString(rec.duration, 24));
  if (dur) out.duration = dur;

  const instrument = cleanPlainString(rec.instrument, 48);
  if (instrument) out.instrument = instrument;

  return sanitizeMetadata(out);
}

function measureUtf8Bytes(str: string): number {
  return new TextEncoder().encode(str).byteLength;
}

/**
 * Strips any unknown/unsafe keys, enforces the 200 KB cap, runs Phase 2.1-2's
 * Site-Aware Paste Sanitizer + Czech H/B normalization, and produces a safe preview model.
 */
export function sanitizeClipPayload(
  rawInput: unknown,
  chordNotation: ChordNotation = 'intl',
): ClipSanitizeResult {
  let obj: Record<string, unknown>;

  if (typeof rawInput === 'string') {
    const trimmed = rawInput.trim();
    if (!trimmed) {
      return { ok: false, error: 'Nothing to import. Copy or clip a chart first.' };
    }
    if (measureUtf8Bytes(trimmed) > MAX_CLIP_PAYLOAD_BYTES) {
      return { ok: false, error: 'Clipped content is too large (limit is 200 KB).' };
    }

    if (trimmed.startsWith(CLIP_CLIPBOARD_PREFIX)) {
      const jsonPart = trimmed.slice(CLIP_CLIPBOARD_PREFIX.length).trim();
      try {
        const parsed = JSON.parse(jsonPart) as unknown;
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          return { ok: false, error: 'Clipped data could not be read.' };
        }
        obj = parsed as Record<string, unknown>;
      } catch {
        return { ok: false, error: 'Clipped data could not be read.' };
      }
    } else {
      // Allow raw chart / URL paste fallback directly inside /clip
      obj = { content: trimmed };
    }
  } else if (rawInput && typeof rawInput === 'object' && !Array.isArray(rawInput)) {
    let serialized: string;
    try {
      serialized = JSON.stringify(rawInput);
    } catch {
      return { ok: false, error: 'Clipped data could not be read.' };
    }
    if (measureUtf8Bytes(serialized) > MAX_CLIP_PAYLOAD_BYTES) {
      return { ok: false, error: 'Clipped content is too large (limit is 200 KB).' };
    }
    obj = rawInput as Record<string, unknown>;
  } else {
    return { ok: false, error: 'Clipped data could not be read.' };
  }

  // Strictly allowlist primitive fields (reject prototype keys)
  const safeObj: Record<string, unknown> = {};
  for (const key of ['title', 'artist', 'sourceUrl', 'sourceHost', 'content', 'kindHint', 'metadata']) {
    if (!FORBIDDEN_KEYS.has(key) && Object.prototype.hasOwnProperty.call(obj, key)) {
      safeObj[key] = obj[key];
    }
  }

  let title = cleanPlainString(safeObj.title, 200);
  const artistFromRoot = cleanPlainString(safeObj.artist, 160);
  const { url: sourceUrl, host: parsedHost } = sanitizeSourceUrl(safeObj.sourceUrl);
  const sourceHost = parsedHost ?? (cleanPlainString(safeObj.sourceHost, 120).toLowerCase() || undefined);
  const rawContent = typeof safeObj.content === 'string' ? stripControlChars(safeObj.content) : '';

  const providedMeta = sanitizeClipMetadataObject(safeObj.metadata, chordNotation);

  // 1. Direct YouTube source URL or content
  const ytCandidate =
    (sourceUrl ? parseYouTubeUrl(sourceUrl) : null) ??
    (!rawContent.includes('\n') ? parseYouTubeUrl(rawContent.trim()) : null);

  if (ytCandidate && (!rawContent.trim() || parseYouTubeUrl(rawContent.trim()))) {
    const ytUrl = sourceUrl && parseYouTubeUrl(sourceUrl) ? sourceUrl : rawContent.trim();
    const cleanedTitle = title
      .replace(/\s*[-–|]\s*YouTube$/i, '')
      .replace(/^\(\d+\)\s*/, '')
      .trim();
    const mergedMeta = sanitizeMetadata({
      ...providedMeta,
      ...(artistFromRoot && !providedMeta.artist ? { artist: artistFromRoot } : {}),
    });

    return {
      ok: true,
      payload: {
        title: cleanedTitle || 'YouTube Reference',
        artist: mergedMeta.artist ?? artistFromRoot,
        sourceUrl: ytUrl,
        sourceHost: sourceHost ?? 'youtube.com',
        kind: 'youtube',
        content: ytUrl,
        youtubeUrl: ytUrl,
        youtubeStartSeconds: ytCandidate.startSeconds,
        metadata: mergedMeta,
      },
    };
  }

  // 2. Run Phase 2.1-2 Site-Aware Paste Sanitizer + Czech H/B normalization on text body
  const sanitized = rawContent.trim()
    ? sanitizeAndClassifyWorkspacePaste(rawContent, chordNotation)
    : null;

  const mergedMeta = sanitizeMetadata({
    ...(sanitized?.peeledMetadata ?? {}),
    ...providedMeta,
    ...(artistFromRoot ? { artist: artistFromRoot } : {}),
  });

  if (!title) {
    title = sourceHost ? `Clipped from ${sourceHost}` : 'Clipped Song';
  }

  if (!sanitized) {
    if (!sourceUrl) {
      return { ok: false, error: 'Nothing to import from that page.' };
    }
    return {
      ok: true,
      payload: {
        title,
        artist: mergedMeta.artist ?? '',
        sourceUrl,
        sourceHost,
        kind: 'notes',
        content: `Source: ${sourceUrl}`,
        metadata: mergedMeta,
      },
    };
  }

  if (sanitized.kind === 'youtube') {
    return {
      ok: true,
      payload: {
        title,
        artist: mergedMeta.artist ?? '',
        sourceUrl: sourceUrl ?? sanitized.url,
        sourceHost: sourceHost ?? 'youtube.com',
        kind: 'youtube',
        content: sanitized.url,
        youtubeUrl: sanitized.url,
        youtubeStartSeconds: sanitized.startSeconds,
        metadata: mergedMeta,
      },
    };
  }

  if (sanitized.kind === 'chords') {
    return {
      ok: true,
      payload: {
        title,
        artist: mergedMeta.artist ?? '',
        sourceUrl,
        sourceHost,
        kind: 'chords',
        content: rawContent.trim(),
        sections: sanitized.sections,
        metadata: mergedMeta,
      },
    };
  }

  const contentWithLink =
    sanitized.kind === 'notes' && sourceUrl && !sanitized.content.includes(sourceUrl)
      ? `${sanitized.content}\n\nSource: ${sourceUrl}`
      : sanitized.content;

  return {
    ok: true,
    payload: {
      title,
      artist: mergedMeta.artist ?? '',
      sourceUrl,
      sourceHost,
      kind: sanitized.kind,
      content: contentWithLink,
      metadata: mergedMeta,
    },
  };
}
