import {
  processSongCoverImage,
  type CoverImagePipelineDeps,
  type ProcessedCoverImage,
} from '../coverImage';
import { parseYouTubeUrl } from '../youtube';
import {
  BPM_DETECT_MAX_BYTES,
  detectBpmFromArrayBuffer,
  detectBpmFromPcm,
  type BpmDetectionResult,
} from './bpmDetector';
import { normalizeSongMatchKey } from './filenameGrouping';
import { formatDurationSeconds } from './listParser';
import { detectKeyFromPcm } from './previewKeyDetector';

export const ONLINE_LOOKUP_TIMEOUT_MS = 8000;
export const BULK_AUTOFILL_MAX_SONGS = 25;
export const BULK_AUTOFILL_THROTTLE_MS = 220;
const MAX_REMOTE_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_REMOTE_PREVIEW_BYTES = 10 * 1024 * 1024;

export interface ItunesTrackCandidate {
  id: string;
  trackName: string;
  artistName: string;
  albumName?: string;
  duration?: string;
  artworkUrl?: string;
  previewUrl?: string;
}

export interface LrclibLyricsCandidate {
  id: string;
  trackName: string;
  artistName: string;
  albumName?: string;
  duration?: string;
  plainLyrics: string;
}

export interface YouTubeVideoMetadata {
  title: string;
  authorName: string;
}

export interface OnlineFetchOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

function sanitizeText(raw: unknown, maxLen: number): string {
  if (typeof raw !== 'string') return '';
  let cleaned = '';
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if (
      (code >= 0 && code <= 8) ||
      code === 11 ||
      code === 12 ||
      (code >= 14 && code <= 31) ||
      code === 127
    ) {
      continue;
    }
    cleaned += raw[i];
  }
  return cleaned.trim().slice(0, maxLen);
}

function sanitizeHttpsUrl(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim().slice(0, 2048);
  if (!trimmed) return undefined;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:') return parsed.toString();
    if (parsed.protocol === 'http:') {
      parsed.protocol = 'https:';
      return parsed.toString();
    }
  } catch {
    // Ignore malformed URLs
  }
  return undefined;
}

function upgradeArtworkUrl(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  return raw.replace(/\/100x100bb\.(jpg|png|webp)$/i, '/300x300bb.$1');
}

async function fetchWithTimeout(
  url: string,
  options: OnlineFetchOptions = {},
): Promise<Response> {
  const fetchFn = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? ONLINE_LOOKUP_TIMEOUT_MS;
  const controller = new AbortController();

  const onParentAbort = () => controller.abort();
  if (options.signal) {
    if (options.signal.aborted) {
      controller.abort();
    } else {
      options.signal.addEventListener('abort', onParentAbort, { once: true });
    }
  }

  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetchFn(url, {
      method: 'GET',
      mode: 'cors',
      credentials: 'omit',
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener('abort', onParentAbort);
  }
}

/**
 * Searches the zero-auth iTunes Search catalog and returns up to 5 sanitized candidates.
 */
export async function searchItunesTracks(
  query: string,
  options: OnlineFetchOptions = {},
): Promise<ItunesTrackCandidate[]> {
  const cleanQuery = sanitizeText(query, 180);
  if (!cleanQuery) return [];

  const endpoint = `https://itunes.apple.com/search?term=${encodeURIComponent(cleanQuery)}&media=music&entity=song&limit=5`;
  const res = await fetchWithTimeout(endpoint, options);
  if (!res.ok) {
    throw new Error(`Lookup returned status ${res.status}.`);
  }

  const json = (await res.json()) as { results?: unknown };
  if (!Array.isArray(json.results)) return [];

  const out: ItunesTrackCandidate[] = [];
  for (let i = 0; i < json.results.length && out.length < 5; i += 1) {
    const item = json.results[i];
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const trackName = sanitizeText(rec.trackName, 200);
    const artistName = sanitizeText(rec.artistName, 200);
    if (!trackName) continue;

    const ms = typeof rec.trackTimeMillis === 'number' ? rec.trackTimeMillis : Number.NaN;
    const duration = Number.isFinite(ms) && ms > 0 ? formatDurationSeconds(ms / 1000) : undefined;
    const rawArt = sanitizeHttpsUrl(rec.artworkUrl100 ?? rec.artworkUrl60);
    const artworkUrl = upgradeArtworkUrl(rawArt);
    const previewUrl = sanitizeHttpsUrl(rec.previewUrl);
    const albumName = sanitizeText(rec.collectionName, 200) || undefined;
    const id =
      typeof rec.trackId === 'number' || typeof rec.trackId === 'string'
        ? String(rec.trackId)
        : `itunes-${i}-${trackName}`;

    out.push({
      id,
      trackName,
      artistName,
      albumName,
      duration,
      artworkUrl,
      previewUrl,
    });
  }

  return out;
}

/**
 * Fetches a remote cover image and downscales it via Whipleash's mandatory <= 30 KB
 * Safari-safe pipeline. Silently returns `null` if CORS, network, or decoding fails
 * so the rest of an Auto-Fill match still succeeds cleanly.
 */
export async function fetchAndDownscaleRemoteCover(
  artworkUrl: string | undefined,
  options: OnlineFetchOptions & { coverPipelineDeps?: CoverImagePipelineDeps } = {},
): Promise<ProcessedCoverImage | null> {
  const safeUrl = sanitizeHttpsUrl(artworkUrl);
  if (!safeUrl) return null;

  try {
    const res = await fetchWithTimeout(safeUrl, options);
    if (!res.ok) return null;
    const blob = await res.blob();
    if (!blob || blob.size === 0 || blob.size > MAX_REMOTE_IMAGE_BYTES) return null;

    const mime = (blob.type || 'image/jpeg').toLowerCase();
    const ext = mime.includes('png') ? 'png' : mime.includes('webp') ? 'webp' : 'jpg';
    const file = new File([blob], `cover.${ext}`, {
      type: mime.startsWith('image/') ? mime : 'image/jpeg',
    });

    return await processSongCoverImage(file, options.coverPipelineDeps);
  } catch {
    // Silent fallback when remote artwork is blocked by CORS or network error
    return null;
  }
}

/**
 * Transiently downloads a 30s preview into RAM (NEVER saved to IndexedDB) and runs
 * Phase 2.1-2's local onset BPM detector. Returns null cleanly if CORS blocks fetch.
 */
export async function detectBpmFromPreviewUrl(
  previewUrl: string | undefined,
  options: OnlineFetchOptions & {
    detectBpmImpl?: (buffer: ArrayBuffer) => Promise<BpmDetectionResult | null>;
  } = {},
): Promise<BpmDetectionResult | null> {
  const safeUrl = sanitizeHttpsUrl(previewUrl);
  if (!safeUrl) return null;

  try {
    const res = await fetchWithTimeout(safeUrl, options);
    if (!res.ok) return null;
    const buffer = await res.arrayBuffer();
    if (buffer.byteLength === 0 || buffer.byteLength > MAX_REMOTE_PREVIEW_BYTES) return null;
    const detector = options.detectBpmImpl ?? detectBpmFromArrayBuffer;
    return await detector(buffer);
  } catch {
    return null;
  }
}

export interface PreviewAudioAnalysisResult {
  bpm?: number;
  key?: string;
}

/**
 * Decodes an ArrayBuffer (`<= 25 MB` iOS OOM guard) once via Web Audio and runs both
 * local onset BPM detection and Krumhansl-Kessler chroma key estimation over the same
 * mono PCM samples. Always closes the AudioContext in `finally`.
 */
export async function analyzePreviewArrayBuffer(
  buffer: ArrayBuffer,
): Promise<PreviewAudioAnalysisResult | null> {
  if (buffer.byteLength === 0 || buffer.byteLength > BPM_DETECT_MAX_BYTES) {
    return null;
  }

  const AudioCtxCtor =
    typeof window !== 'undefined'
      ? window.AudioContext ||
        (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
      : undefined;

  if (!AudioCtxCtor) return null;

  const ctx = new AudioCtxCtor();
  try {
    const decoded = await ctx.decodeAudioData(buffer.slice(0));
    const len = decoded.length;
    if (len === 0) return null;

    let mono: Float32Array;
    if (decoded.numberOfChannels === 1) {
      mono = decoded.getChannelData(0);
    } else {
      const ch0 = decoded.getChannelData(0);
      const ch1 = decoded.getChannelData(1);
      mono = new Float32Array(len);
      for (let i = 0; i < len; i += 1) {
        mono[i] = (ch0[i] + ch1[i]) * 0.5;
      }
    }

    const bpmRes = detectBpmFromPcm(mono, decoded.sampleRate);
    const keyRes = detectKeyFromPcm(mono, decoded.sampleRate);
    if (!bpmRes && !keyRes) return null;

    return {
      ...(bpmRes ? { bpm: bpmRes.bpm } : {}),
      ...(keyRes ? { key: keyRes.key } : {}),
    };
  } catch {
    return null;
  } finally {
    try {
      await ctx.close();
    } catch {
      // Ignore close errors
    }
  }
}

/**
 * Silently downloads a 30s preview into transient RAM (NEVER persisted to IndexedDB) and
 * estimates BPM and musical key locally in a single decode pass. Returns `null` cleanly if
 * CORS, network, abort, or audio decoding fails.
 */
export async function analyzePreviewAudioUrl(
  previewUrl: string | undefined,
  options: OnlineFetchOptions & {
    analyzeBufferImpl?: (buffer: ArrayBuffer) => Promise<PreviewAudioAnalysisResult | null>;
  } = {},
): Promise<PreviewAudioAnalysisResult | null> {
  const safeUrl = sanitizeHttpsUrl(previewUrl);
  if (!safeUrl) return null;

  try {
    const res = await fetchWithTimeout(safeUrl, options);
    if (!res.ok) return null;
    const buffer = await res.arrayBuffer();
    if (
      options.signal?.aborted ||
      buffer.byteLength === 0 ||
      buffer.byteLength > MAX_REMOTE_PREVIEW_BYTES
    ) {
      return null;
    }
    const analyzer = options.analyzeBufferImpl ?? analyzePreviewArrayBuffer;
    return await analyzer(buffer);
  } catch {
    return null;
  }
}

export interface BulkItunesLookupItem {
  id: string;
  title: string;
  artist?: string;
  needsDuration: boolean;
  needsCover: boolean;
}

export interface BulkItunesLookupPatch {
  duration?: string;
  preparedCover?: ProcessedCoverImage | null;
}

function isConfidentBulkMatch(
  queryTitle: string,
  queryArtist: string | undefined,
  candidate: ItunesTrackCandidate,
): boolean {
  const targetTitle = normalizeSongMatchKey(queryTitle);
  const candTitle = normalizeSongMatchKey(candidate.trackName);
  if (!targetTitle || !candTitle) return false;
  const titleMatch =
    candTitle === targetTitle ||
    candTitle.startsWith(targetTitle) ||
    targetTitle.startsWith(candTitle);
  if (!titleMatch) return false;

  if (queryArtist?.trim()) {
    const targetArtist = normalizeSongMatchKey(queryArtist);
    const candArtist = normalizeSongMatchKey(candidate.artistName);
    if (
      targetArtist &&
      candArtist &&
      !candArtist.includes(targetArtist) &&
      !targetArtist.includes(candArtist)
    ) {
      return false;
    }
  }
  return true;
}

function sleepAbortable(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve();
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Explicit opt-in bulk iTunes Duration + <= 30 KB Cover Art lookup:
 * - Hard-capped at 25 songs per batch.
 * - Throttled sequentially with live progress and immediate AbortSignal Cancel.
 * - Single-song failures or CORS cover errors never fail the rest of the batch.
 */
export async function runBulkItunesLookup(
  items: BulkItunesLookupItem[],
  options: OnlineFetchOptions & {
    maxItems?: number;
    throttleMs?: number;
    onProgress?: (completed: number, total: number, currentTitle: string) => void;
    coverPipelineDeps?: CoverImagePipelineDeps;
  } = {},
): Promise<{
  results: Map<string, BulkItunesLookupPatch>;
  processedCount: number;
  cappedCount: number;
  aborted: boolean;
}> {
  const cap = Math.max(1, Math.min(BULK_AUTOFILL_MAX_SONGS, options.maxItems ?? BULK_AUTOFILL_MAX_SONGS));
  const eligible = items.filter((item) => item.title.trim() && (item.needsDuration || item.needsCover));
  const batch = eligible.slice(0, cap);
  const cappedCount = Math.max(0, eligible.length - batch.length);
  const throttleMs = options.throttleMs ?? BULK_AUTOFILL_THROTTLE_MS;

  const results = new Map<string, BulkItunesLookupPatch>();
  let processedCount = 0;

  for (let i = 0; i < batch.length; i += 1) {
    if (options.signal?.aborted) {
      return { results, processedCount, cappedCount, aborted: true };
    }

    const item = batch[i];
    options.onProgress?.(i + 1, batch.length, item.title);

    try {
      const query = [item.title, item.artist].filter(Boolean).join(' ');
      const candidates = await searchItunesTracks(query, options);
      const best = candidates.find((c) => isConfidentBulkMatch(item.title, item.artist, c));

      if (best) {
        const patch: BulkItunesLookupPatch = {};
        if (item.needsDuration && best.duration) {
          patch.duration = best.duration;
        }
        if (item.needsCover && best.artworkUrl && !options.signal?.aborted) {
          const cover = await fetchAndDownscaleRemoteCover(best.artworkUrl, {
            ...options,
            coverPipelineDeps: options.coverPipelineDeps,
          });
          if (cover) {
            patch.preparedCover = cover;
          }
        }
        if (patch.duration || patch.preparedCover) {
          results.set(item.id, patch);
        }
      }
    } catch {
      if (options.signal?.aborted) {
        return { results, processedCount, cappedCount, aborted: true };
      }
      // Continue batch on individual lookup failures
    }

    processedCount += 1;
    if (i < batch.length - 1 && throttleMs > 0) {
      await sleepAbortable(throttleMs, options.signal);
    }
  }

  return {
    results,
    processedCount,
    cappedCount,
    aborted: Boolean(options.signal?.aborted),
  };
}

function stripLrcTimestamps(syncedLyrics: string): string {
  return syncedLyrics
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.replace(/^\s*(?:\[\d{1,2}:\d{2}(?:\.\d{1,3})?\]\s*)+/, '').trimEnd())
    .join('\n')
    .trim();
}

/**
 * Single-song LRCLIB lyrics search (never used in bulk). Returns up to 5 sanitized candidates
 * with plain lyrics and optional duration.
 */
export async function searchLrclibLyrics(
  input: { title: string; artist?: string },
  options: OnlineFetchOptions = {},
): Promise<LrclibLyricsCandidate[]> {
  const cleanTitle = sanitizeText(input.title, 180);
  const cleanArtist = sanitizeText(input.artist ?? '', 180);
  if (!cleanTitle) return [];

  const params = new URLSearchParams();
  params.set('track_name', cleanTitle);
  if (cleanArtist) {
    params.set('artist_name', cleanArtist);
  }

  const endpoint = `https://lrclib.net/api/search?${params.toString()}`;
  const res = await fetchWithTimeout(endpoint, options);
  if (!res.ok) {
    throw new Error(`Lyrics search returned status ${res.status}.`);
  }

  const json = (await res.json()) as unknown;
  if (!Array.isArray(json)) return [];

  const out: LrclibLyricsCandidate[] = [];
  for (let i = 0; i < json.length && out.length < 5; i += 1) {
    const item = json[i];
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;

    let plainLyrics = sanitizeText(rec.plainLyrics, 40_000);
    if (!plainLyrics && typeof rec.syncedLyrics === 'string' && rec.syncedLyrics.trim()) {
      plainLyrics = sanitizeText(stripLrcTimestamps(rec.syncedLyrics), 40_000);
    }
    if (!plainLyrics) continue;

    const trackName = sanitizeText(rec.trackName ?? rec.name, 200) || cleanTitle;
    const artistName = sanitizeText(rec.artistName, 200);
    const albumName = sanitizeText(rec.albumName, 200) || undefined;
    const durSec = typeof rec.duration === 'number' ? rec.duration : Number.NaN;
    const duration =
      Number.isFinite(durSec) && durSec > 0 ? formatDurationSeconds(durSec) : undefined;
    const id =
      typeof rec.id === 'number' || typeof rec.id === 'string'
        ? String(rec.id)
        : `lrclib-${i}-${trackName}`;

    out.push({
      id,
      trackName,
      artistName,
      albumName,
      duration,
      plainLyrics,
    });
  }

  return out;
}

/**
 * Selects the strongest plain-lyrics match from LRCLIB candidates for a template selection.
 */
export function pickBestLrclibMatch(
  candidates: readonly LrclibLyricsCandidate[],
  target: { title: string; artist?: string; duration?: string },
): LrclibLyricsCandidate | null {
  if (candidates.length === 0) return null;

  const targetTitle = normalizeSongMatchKey(target.title);
  const targetArtist = target.artist ? normalizeSongMatchKey(target.artist) : '';

  let best: LrclibLyricsCandidate = candidates[0];
  let bestScore = -Infinity;

  for (const cand of candidates) {
    if (!cand.plainLyrics.trim()) continue;
    let score = 0;
    const candTitle = normalizeSongMatchKey(cand.trackName);
    const candArtist = normalizeSongMatchKey(cand.artistName);

    if (targetTitle && candTitle === targetTitle) {
      score += 4;
    } else if (
      targetTitle &&
      candTitle &&
      (candTitle.includes(targetTitle) || targetTitle.includes(candTitle))
    ) {
      score += 2;
    }

    if (targetArtist && candArtist === targetArtist) {
      score += 4;
    } else if (
      targetArtist &&
      candArtist &&
      (candArtist.includes(targetArtist) || targetArtist.includes(candArtist))
    ) {
      score += 2;
    }

    if (target.duration && cand.duration && target.duration === cand.duration) {
      score += 1;
    }

    if (score > bestScore) {
      bestScore = score;
      best = cand;
    }
  }

  return best.plainLyrics.trim() ? best : null;
}

/**
 * Fetches YouTube video title and channel name via YouTube's public metadata endpoint
 * (with noembed fallback). Returns null cleanly on invalid URL, offline, or timeout.
 */
export async function fetchYouTubeMetadata(
  rawUrl: string,
  options: OnlineFetchOptions = {},
): Promise<YouTubeVideoMetadata | null> {
  const parsed = parseYouTubeUrl(rawUrl);
  if (!parsed) return null;

  const canonicalWatchUrl = `https://www.youtube.com/watch?v=${parsed.videoId}`;
  const endpoints = [
    `https://www.youtube.com/oembed?url=${encodeURIComponent(canonicalWatchUrl)}&format=json`,
    `https://noembed.com/embed?url=${encodeURIComponent(canonicalWatchUrl)}`,
  ];

  for (const endpoint of endpoints) {
    if (options.signal?.aborted) return null;
    try {
      const res = await fetchWithTimeout(endpoint, options);
      if (!res.ok) continue;
      const data = (await res.json()) as Record<string, unknown>;
      const title = sanitizeText(data.title, 200);
      const authorName = sanitizeText(data.author_name, 160);
      if (title) {
        return { title, authorName };
      }
    } catch {
      // Try next endpoint or fail silently
    }
  }

  return null;
}
