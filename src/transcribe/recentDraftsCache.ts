import type { CommittedCleanupState } from './cleanupEngine';
import type { MusicalTranscribeSettings } from './draftDocument';
import type { RawTranscriptionResult } from './engine/types';
import { cleanSongTitleFromFileName } from './exportDraft';
import type { GuitarToneMode, RecordingMode } from './prefs';
import type { SelectionWindow } from './trimmerLogic';
import { ALL_TRANSCRIBE_INSTRUMENTS, type TranscribeInstrument } from './tunings';
import { getTrackDisplayLabel, getTrackShortName } from './workbenchLogic';

export const RECENT_DRAFTS_CACHE_NAME = 'whipleash-transcribe-drafts-v1';
export const MAX_RECENT_DRAFTS = 8;
export const RECENT_DRAFT_URL_PREFIX = '/_whipleash-recent-drafts/';

export interface RecentDraftTrackSnapshot {
  instrument: TranscribeInstrument;
  /** Audio-buffer-free raw worker detections for instant Stage 3 re-tuning & Clean Up. */
  raw: RawTranscriptionResult;
  settings: MusicalTranscribeSettings;
  committedCleanup: CommittedCleanupState | null;
  scoreNotation: string;
  asciiTab: string;
  totalNoteCount: number;
  barCount: number;
}

export interface RecentTranscribeDraftRecord {
  version: 1;
  id: string;
  title: string;
  sourceFileName: string;
  sourceDurationSec: number;
  selection: SelectionWindow;
  guitarTone: GuitarToneMode;
  recordingMode: RecordingMode;
  activeTrack: TranscribeInstrument;
  tracks: RecentDraftTrackSnapshot[];
  createdAt: number;
  updatedAt: number;
}

const VALID_INSTRUMENT_SET = new Set<string>(ALL_TRANSCRIBE_INSTRUMENTS);

function getDefaultCacheStorage(): CacheStorage | null {
  if (typeof caches === 'undefined') return null;
  return caches;
}

function buildDraftCacheKey(id: string): string {
  const origin =
    typeof location !== 'undefined' && location.origin && location.origin !== 'null'
      ? location.origin
      : 'https://whipleash.local';
  return `${origin}${RECENT_DRAFT_URL_PREFIX}${encodeURIComponent(id)}.json`;
}

/**
 * Explicitly strips any transient binary audio buffers from `RawTranscriptionResult`
 * so `whipleash-transcribe-drafts-v1` strictly NEVER persists raw audio blobs.
 */
export function sanitizeRawForDraftCache(raw: RawTranscriptionResult): RawTranscriptionResult {
  const {
    isolatedStemWavBuffer: _droppedWav,
    isolatedStemWavBuffers: _droppedWavs,
    tracks: _droppedNestedTracks,
    ...rest
  } = raw;
  void _droppedWav;
  void _droppedWavs;
  void _droppedNestedTracks;
  return rest;
}

function isPlainObject(val: unknown): val is Record<string, unknown> {
  return typeof val === 'object' && val !== null && !Array.isArray(val);
}

function isValidTrackSnapshot(val: unknown): val is RecentDraftTrackSnapshot {
  if (!isPlainObject(val)) return false;
  if (typeof val.instrument !== 'string' || !VALID_INSTRUMENT_SET.has(val.instrument)) return false;
  if (!isPlainObject(val.raw) || !Array.isArray(val.raw.notes) || !isPlainObject(val.raw.beats)) {
    return false;
  }
  if (!isPlainObject(val.settings)) return false;
  if (typeof val.scoreNotation !== 'string' || typeof val.asciiTab !== 'string') return false;
  if (typeof val.totalNoteCount !== 'number' || typeof val.barCount !== 'number') return false;
  return true;
}

export function parseRecentDraftRecord(raw: unknown): RecentTranscribeDraftRecord | null {
  if (!isPlainObject(raw)) return null;
  if (raw.version !== 1) return null;
  if (typeof raw.id !== 'string' || !raw.id.trim()) return null;
  if (typeof raw.sourceFileName !== 'string' || !raw.sourceFileName.trim()) return null;
  if (typeof raw.sourceDurationSec !== 'number' || !Number.isFinite(raw.sourceDurationSec)) {
    return null;
  }
  if (
    !isPlainObject(raw.selection) ||
    typeof raw.selection.startSec !== 'number' ||
    typeof raw.selection.endSec !== 'number'
  ) {
    return null;
  }
  if (!Array.isArray(raw.tracks) || raw.tracks.length === 0) return null;

  const validTracks: RecentDraftTrackSnapshot[] = [];
  for (const t of raw.tracks) {
    if (isValidTrackSnapshot(t)) {
      validTracks.push({
        ...t,
        raw: sanitizeRawForDraftCache(t.raw),
      });
    }
  }
  if (validTracks.length === 0) return null;

  const activeTrack: TranscribeInstrument =
    typeof raw.activeTrack === 'string' &&
    validTracks.some((t) => t.instrument === raw.activeTrack)
      ? (raw.activeTrack as TranscribeInstrument)
      : validTracks[0].instrument;

  const createdAt =
    typeof raw.createdAt === 'number' && Number.isFinite(raw.createdAt) ? raw.createdAt : Date.now();
  const updatedAt =
    typeof raw.updatedAt === 'number' && Number.isFinite(raw.updatedAt) ? raw.updatedAt : createdAt;

  return {
    version: 1,
    id: raw.id.trim(),
    title:
      typeof raw.title === 'string' && raw.title.trim()
        ? raw.title.trim()
        : cleanSongTitleFromFileName(raw.sourceFileName),
    sourceFileName: raw.sourceFileName,
    sourceDurationSec: Math.max(0, raw.sourceDurationSec),
    selection: {
      startSec: Math.max(0, raw.selection.startSec),
      endSec: Math.max(Math.max(0, raw.selection.startSec), raw.selection.endSec),
    },
    guitarTone: raw.guitarTone === 'distorted' ? 'distorted' : 'clean',
    recordingMode: raw.recordingMode === 'full-mix' ? 'full-mix' : 'solo',
    activeTrack,
    tracks: validTracks,
    createdAt,
    updatedAt,
  };
}

/**
 * Defensively reads all valid recent drafts from `whipleash-transcribe-drafts-v1`,
 * sorted newest-updated first. Zero Dexie calls; never throws on corrupt entries
 * or restricted Cache Storage environments.
 */
export async function listRecentDrafts(
  cacheStorage: CacheStorage | null = getDefaultCacheStorage(),
): Promise<RecentTranscribeDraftRecord[]> {
  if (!cacheStorage) return [];
  try {
    const names = await cacheStorage.keys();
    if (!names.includes(RECENT_DRAFTS_CACHE_NAME)) return [];

    const cache = await cacheStorage.open(RECENT_DRAFTS_CACHE_NAME);
    const keys = await cache.keys();
    const results: RecentTranscribeDraftRecord[] = [];

    for (const req of keys) {
      try {
        const res = await cache.match(req, { ignoreVary: true });
        if (!res || !res.ok) continue;
        const json: unknown = await res.json();
        const parsed = parseRecentDraftRecord(json);
        if (parsed) {
          results.push(parsed);
        }
      } catch {
        // Defensively skip malformed/corrupted cache entries
      }
    }

    results.sort((a, b) => b.updatedAt - a.updatedAt || b.createdAt - a.createdAt);
    return results;
  } catch {
    return [];
  }
}

/**
 * Inserts or updates a lightweight recent draft snapshot in `whipleash-transcribe-drafts-v1`
 * (strictly zero raw audio blobs), enforcing FIFO eviction (`createdAt` ascending) at cap 8.
 * Returns the refreshed sorted list of stored drafts.
 */
export async function upsertRecentDraft(
  record: RecentTranscribeDraftRecord,
  cacheStorage: CacheStorage | null = getDefaultCacheStorage(),
): Promise<RecentTranscribeDraftRecord[]> {
  const sanitizedTracks: RecentDraftTrackSnapshot[] = record.tracks.map((t) => ({
    ...t,
    raw: sanitizeRawForDraftCache(t.raw),
  }));
  const cleanRecord: RecentTranscribeDraftRecord = {
    ...record,
    version: 1,
    tracks: sanitizedTracks,
  };

  if (!cacheStorage) return [cleanRecord];

  try {
    const cache = await cacheStorage.open(RECENT_DRAFTS_CACHE_NAME);
    const cacheUrl = buildDraftCacheKey(cleanRecord.id);
    const payload = JSON.stringify(cleanRecord);
    await cache.put(
      cacheUrl,
      new Response(payload, {
        status: 200,
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
        },
      }),
    );

    // Enforce strict cap 8 via FIFO eviction (oldest createdAt removed first)
    const all = await listRecentDrafts(cacheStorage);
    if (all.length > MAX_RECENT_DRAFTS) {
      const fifoOrder = [...all].sort(
        (a, b) => a.createdAt - b.createdAt || a.updatedAt - b.updatedAt,
      );
      const excessCount = all.length - MAX_RECENT_DRAFTS;
      for (let i = 0; i < excessCount; i += 1) {
        await cache.delete(buildDraftCacheKey(fifoOrder[i].id), { ignoreVary: true });
      }
      return listRecentDrafts(cacheStorage);
    }

    return all;
  } catch {
    return [];
  }
}

/**
 * Deletes a single draft by ID from `whipleash-transcribe-drafts-v1`.
 */
export async function deleteRecentDraft(
  id: string,
  cacheStorage: CacheStorage | null = getDefaultCacheStorage(),
): Promise<RecentTranscribeDraftRecord[]> {
  if (!cacheStorage) return [];
  try {
    const names = await cacheStorage.keys();
    if (!names.includes(RECENT_DRAFTS_CACHE_NAME)) return [];
    const cache = await cacheStorage.open(RECENT_DRAFTS_CACHE_NAME);
    await cache.delete(buildDraftCacheKey(id), { ignoreVary: true });
    return listRecentDrafts(cacheStorage);
  } catch {
    return [];
  }
}

/**
 * Clears all stored recent drafts by deleting `whipleash-transcribe-drafts-v1`
 * (leaves `whipleash-transcribe-v2` downloaded models completely untouched).
 */
export async function clearRecentDraftsCache(
  cacheStorage: CacheStorage | null = getDefaultCacheStorage(),
): Promise<void> {
  if (!cacheStorage) return;
  try {
    await cacheStorage.delete(RECENT_DRAFTS_CACHE_NAME);
  } catch {
    // Ignore restricted cache errors
  }
}

const SHORT_MONTHS = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
] as const;

export function formatDraftRelativeTime(timestampMs: number, nowMs: number = Date.now()): string {
  const diffSec = Math.max(0, Math.floor((nowMs - timestampMs) / 1000));
  if (diffSec < 60) return 'Just now';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHours = Math.floor(diffMin / 60);
  if (diffHours < 24) return `${diffHours}h ago`;
  const diffDays = Math.floor(diffHours / 24);
  if (diffDays < 7) return `${diffDays}d ago`;
  const date = new Date(timestampMs);
  return `${SHORT_MONTHS[date.getMonth()] ?? 'Jan'} ${date.getDate()}`;
}

export function formatDraftSummaryMeta(draft: RecentTranscribeDraftRecord): string {
  const primary =
    draft.tracks.find((t) => t.instrument === draft.activeTrack) ?? draft.tracks[0];
  const instLabel =
    draft.tracks.length > 1
      ? draft.tracks.map((t) => getTrackShortName(t.instrument)).join(' & ')
      : getTrackDisplayLabel(primary.instrument);
  const bpm = Math.round(
    primary.settings.bpm ?? primary.raw.beats.estimatedBpm ?? 120,
  );
  const parts = [instLabel, `${bpm} BPM`];
  if (primary.barCount > 0) {
    parts.push(`${primary.barCount} ${primary.barCount === 1 ? 'bar' : 'bars'}`);
  }
  return parts.join(' · ');
}
