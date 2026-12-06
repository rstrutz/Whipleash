import type { Setlist, SetlistItem, Song } from '../db/schema';

export type SetlistSongItemStatus = 'playable' | 'binned' | 'purged';

export interface TuningSwitchCallout {
  fromTuning: string;
  toTuning: string;
}

export interface SetlistSectionSummary {
  dividerItemId: string | null;
  label: string | null;
  playableCount: number;
  knownDurationSeconds: number;
  missingDurationCount: number;
  hasAllDurations: boolean;
}

export interface AnalyzedSetlistItem {
  item: SetlistItem;
  status?: SetlistSongItemStatus;
  song?: Song;
  songNumber?: number;
  durationSeconds?: number | null;
  tuningSwitchBefore?: TuningSwitchCallout;
}

export interface SetlistAnalysis {
  items: AnalyzedSetlistItem[];
  sections: SetlistSectionSummary[];
  sectionByDividerId: Map<string, SetlistSectionSummary>;
  tuningSwitchesByItemId: Map<string, TuningSwitchCallout>;
  songNumberByItemId: Map<string, number>;
  totalPlayableCount: number;
  deletedCount: number;
  binnedCount: number;
  purgedCount: number;
  totalKnownDurationSeconds: number;
  totalMissingDurationCount: number;
  tuningSwitchCount: number;
  firstPlayable: { songId: string; itemId: string } | null;
}

const MM_SS_RE = /^(\d+):([0-5]\d)$/;
const H_MM_SS_RE = /^(\d+):([0-5]\d):([0-5]\d)$/;

/**
 * Defensive duration parser supporting `m:ss` (and optional `h:mm:ss`).
 * Rejects malformed strings, negative numbers, single-digit seconds, or seconds >= 60.
 */
export function parseDurationSeconds(raw?: string | null): number | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const mmss = MM_SS_RE.exec(trimmed);
  if (mmss) {
    const minutes = Number(mmss[1]);
    const seconds = Number(mmss[2]);
    if (!Number.isSafeInteger(minutes) || minutes < 0) return null;
    const total = minutes * 60 + seconds;
    return total > 0 ? total : null;
  }

  const hmmss = H_MM_SS_RE.exec(trimmed);
  if (hmmss) {
    const hours = Number(hmmss[1]);
    const minutes = Number(hmmss[2]);
    const seconds = Number(hmmss[3]);
    if (!Number.isSafeInteger(hours) || hours < 0) return null;
    const total = hours * 3600 + minutes * 60 + seconds;
    return total > 0 ? total : null;
  }

  return null;
}

/**
 * Formats a total duration in seconds as crisp English-only minutes (`50 min`, `1h 15m`, `< 1 min`).
 */
export function formatSetDurationEnglish(totalSeconds: number): string {
  if (!Number.isFinite(totalSeconds) || totalSeconds <= 0) return '0 min';
  if (totalSeconds < 30) return '< 1 min';
  const totalMinutes = Math.max(1, Math.round(totalSeconds / 60));
  if (totalMinutes < 60) {
    return `${totalMinutes} min`;
  }
  const hours = Math.floor(totalMinutes / 60);
  const mins = totalMinutes % 60;
  return mins > 0 ? `${hours}h ${mins}m` : `${hours}h`;
}

export function formatSongCountEnglish(count: number): string {
  return `${count} ${count === 1 ? 'song' : 'songs'}`;
}

export function formatMissingDurationEnglish(missingCount: number): string {
  return `${missingCount} ${missingCount === 1 ? 'song' : 'songs'} missing duration`;
}

export function normalizeTuningForComparison(tuning?: string | null): string | null {
  if (typeof tuning !== 'string') return null;
  const normalized = tuning.trim().replace(/\s+/g, ' ').toLowerCase();
  return normalized.length > 0 ? normalized : null;
}

export function classifySongRecordStatus(song: Song | undefined): SetlistSongItemStatus {
  if (!song || song.purgedAt != null) return 'purged';
  if (song.deletedAt !== null) return 'binned';
  return 'playable';
}

/**
 * Pure-TS Setlist Intelligence Engine:
 * - Classifies items as playable / binned / purged
 * - Computes per-section and total playable song counts & known/missing durations
 * - Detects adjacent tuning switches between consecutive playable songs within the same section
 *   (automatically skipping deleted/binned/purged rows and resetting cleanly across dividers
 *    and playable songs without a specified tuning)
 */
export function analyzeSetlist(
  setlist: Setlist,
  songLookup: Map<string, Song>,
): SetlistAnalysis {
  const items: AnalyzedSetlistItem[] = [];
  const sections: SetlistSectionSummary[] = [];
  const sectionByDividerId = new Map<string, SetlistSectionSummary>();
  const tuningSwitchesByItemId = new Map<string, TuningSwitchCallout>();
  const songNumberByItemId = new Map<string, number>();

  let currentSection: SetlistSectionSummary | null = null;
  let prevTuningNorm: string | null = null;
  let prevTuningLabel: string | null = null;

  let totalPlayableCount = 0;
  let binnedCount = 0;
  let purgedCount = 0;
  let totalKnownDurationSeconds = 0;
  let totalMissingDurationCount = 0;
  let tuningSwitchCount = 0;
  let firstPlayable: { songId: string; itemId: string } | null = null;

  const ensureCurrentSection = (): SetlistSectionSummary => {
    if (!currentSection) {
      currentSection = {
        dividerItemId: null,
        label: null,
        playableCount: 0,
        knownDurationSeconds: 0,
        missingDurationCount: 0,
        hasAllDurations: true,
      };
      sections.push(currentSection);
    }
    return currentSection;
  };

  for (const item of setlist.items) {
    if (item.type === 'divider') {
      // Dividers reset adjacent tuning-switch tracking
      prevTuningNorm = null;
      prevTuningLabel = null;
      const nextSection: SetlistSectionSummary = {
        dividerItemId: item.id,
        label: item.label,
        playableCount: 0,
        knownDurationSeconds: 0,
        missingDurationCount: 0,
        hasAllDurations: true,
      };
      sections.push(nextSection);
      sectionByDividerId.set(item.id, nextSection);
      currentSection = nextSection;
      items.push({ item });
      continue;
    }

    const song = songLookup.get(item.songId);
    const status = classifySongRecordStatus(song);

    if (status !== 'playable' || !song) {
      if (status === 'binned') {
        binnedCount += 1;
      } else {
        purgedCount += 1;
      }
      // Deleted/binned/purged items are skipped during playback, so prevTuning stays intact
      items.push({ item, status, song });
      continue;
    }

    totalPlayableCount += 1;
    songNumberByItemId.set(item.id, totalPlayableCount);
    if (!firstPlayable) {
      firstPlayable = { songId: song.id, itemId: item.id };
    }

    const sec = ensureCurrentSection();
    sec.playableCount += 1;

    const durSec = parseDurationSeconds(song.metadata.duration);
    if (durSec !== null) {
      sec.knownDurationSeconds += durSec;
      totalKnownDurationSeconds += durSec;
    } else {
      sec.missingDurationCount += 1;
      sec.hasAllDurations = false;
      totalMissingDurationCount += 1;
    }

    const currTuningLabel = song.metadata.tuning?.trim() || null;
    const currTuningNorm = normalizeTuningForComparison(currTuningLabel);

    let tuningSwitchBefore: TuningSwitchCallout | undefined;
    if (currTuningNorm && currTuningLabel) {
      if (prevTuningNorm && prevTuningLabel && prevTuningNorm !== currTuningNorm) {
        tuningSwitchBefore = {
          fromTuning: prevTuningLabel,
          toTuning: currTuningLabel,
        };
        tuningSwitchesByItemId.set(item.id, tuningSwitchBefore);
        tuningSwitchCount += 1;
      }
      prevTuningNorm = currTuningNorm;
      prevTuningLabel = currTuningLabel;
    } else {
      // Conservative reset on playable songs with unspecified tuning
      prevTuningNorm = null;
      prevTuningLabel = null;
    }

    items.push({
      item,
      status: 'playable',
      song,
      songNumber: totalPlayableCount,
      durationSeconds: durSec,
      tuningSwitchBefore,
    });
  }

  return {
    items,
    sections,
    sectionByDividerId,
    tuningSwitchesByItemId,
    songNumberByItemId,
    totalPlayableCount,
    deletedCount: binnedCount + purgedCount,
    binnedCount,
    purgedCount,
    totalKnownDurationSeconds,
    totalMissingDurationCount,
    tuningSwitchCount,
    firstPlayable,
  };
}
