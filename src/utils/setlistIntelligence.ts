import type { Setlist, SetlistItem, Song } from '../db/schema';
import { MAX_SETLIST_BREAK_MINUTES } from '../sync/validators';

export type SetlistSongItemStatus = 'playable' | 'binned' | 'purged';

/** Default estimated song length (3:30) used when a song lacks a parseable duration. */
export const MISSING_DURATION_FALLBACK_SECONDS = 210;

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
  breakMinutes?: number;
  hasPrecedingPlayableSongs: boolean;
  startTimeLabel?: string;
  endTimeLabel?: string;
  isStartEstimated?: boolean;
  isEndEstimated?: boolean;
}

export interface AnalyzedSetlistItem {
  item: SetlistItem;
  status?: SetlistSongItemStatus;
  song?: Song;
  songNumber?: number;
  durationSeconds?: number | null;
  tuningSwitchBefore?: TuningSwitchCallout;
  startTimeLabel?: string;
  isStartTimeEstimated?: boolean;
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
  totalBreakMinutes: number;
  startTime: string | null;
  endTimeLabel: string | null;
  isEndTimeEstimated: boolean;
  tuningSwitchCount: number;
  firstPlayable: { songId: string; itemId: string } | null;
}

export interface TuningReorderSectionPlan {
  dividerItemId: string | null;
  label: string;
  beforeSwitches: number;
  afterSwitches: number;
  changed: boolean;
  beforeItems: SetlistItem[];
  afterItems: SetlistItem[];
}

export interface TuningReorderPlan {
  beforeSwitchCount: number;
  afterSwitchCount: number;
  switchesSaved: number;
  canOptimize: boolean;
  proposedItems: SetlistItem[];
  proposedItemIds: string[];
  sections: TuningReorderSectionPlan[];
}

const MM_SS_RE = /^(\d+):([0-5]\d)$/;
const H_MM_SS_RE = /^(\d+):([0-5]\d):([0-5]\d)$/;
const START_TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;
const STANDARD_TUNING_SUFFIX_RE = /^([a-g][#b]?)\s+standard$/;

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
 * Parses a strict 24-hour `HH:MM` clock string (`00:00`–`23:59`) into minutes since midnight.
 */
export function parseStartTimeMinutes(raw?: string | null): number | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  const match = START_TIME_RE.exec(trimmed);
  if (!match) return null;
  return Number(match[1]) * 60 + Number(match[2]);
}

/**
 * Formats seconds-since-midnight as `HH:MM` with clean midnight rollover (`23:55` -> `00:02`)
 * and optional `~` prefix when estimated.
 */
export function formatWallClockSeconds(
  totalSecondsFromMidnight: number,
  estimated = false,
): string {
  const roundedMinutes = Math.round(totalSecondsFromMidnight / 60);
  const wrapped = ((roundedMinutes % 1440) + 1440) % 1440;
  const hh = String(Math.floor(wrapped / 60)).padStart(2, '0');
  const mm = String(wrapped % 60).padStart(2, '0');
  return estimated ? `~${hh}:${mm}` : `${hh}:${mm}`;
}

export function formatBreakDurationEnglish(minutes: number, compact = false): string {
  return compact ? `${minutes}m break` : `${minutes} min break`;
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
  let normalized = tuning
    .trim()
    .replace(/♭/g, 'b')
    .replace(/♯/g, '#')
    .replace(/\s+/g, ' ')
    .toLowerCase();
  if (!normalized) return null;

  normalized = normalized.replace(STANDARD_TUNING_SUFFIX_RE, '$1 std');
  if (normalized === 'eb std') {
    normalized = 'eb';
  }
  return normalized;
}

export function classifySongRecordStatus(song: Song | undefined): SetlistSongItemStatus {
  if (!song || song.purgedAt != null) return 'purged';
  if (song.deletedAt !== null) return 'binned';
  return 'playable';
}

function resolveValidDividerBreak(raw?: number): number | undefined {
  if (
    typeof raw === 'number' &&
    Number.isFinite(raw) &&
    Number.isInteger(raw) &&
    raw > 0 &&
    raw <= MAX_SETLIST_BREAK_MINUTES
  ) {
    return raw;
  }
  return undefined;
}

/**
 * Pure-TS Setlist Intelligence Engine:
 * - Classifies items as playable / binned / purged
 * - Computes per-section and total playable song counts & known/missing durations
 * - Computes optional wall-clock stage timelines with divider breaks, midnight rollover,
 *   and 3:30 fallback (`~` downstream estimate markers) when `setlist.startTime` is valid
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

  const startMinutes = parseStartTimeMinutes(setlist.startTime);
  const startTime = startMinutes !== null ? setlist.startTime!.trim() : null;
  const hasTimeline = startMinutes !== null;
  let cursorSeconds = hasTimeline ? startMinutes * 60 : 0;
  let hasEstimate = false;

  let currentSection: SetlistSectionSummary | null = null;
  let prevTuningNorm: string | null = null;
  let prevTuningLabel: string | null = null;

  let totalPlayableCount = 0;
  let binnedCount = 0;
  let purgedCount = 0;
  let totalKnownDurationSeconds = 0;
  let totalMissingDurationCount = 0;
  let totalBreakMinutes = 0;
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
        hasPrecedingPlayableSongs: false,
        ...(hasTimeline
          ? {
              startTimeLabel: formatWallClockSeconds(cursorSeconds, hasEstimate),
              isStartEstimated: hasEstimate,
            }
          : {}),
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

      const hasPrecedingPlayableSongs = totalPlayableCount > 0;
      const dividerBreak = resolveValidDividerBreak(item.breakMinutes);
      // Leading break applies between sets (when songs or an earlier break precede this divider)
      const appliedBreak =
        dividerBreak !== undefined && (hasPrecedingPlayableSongs || totalBreakMinutes > 0)
          ? dividerBreak
          : undefined;

      if (appliedBreak !== undefined) {
        totalBreakMinutes += appliedBreak;
        if (hasTimeline) {
          cursorSeconds += appliedBreak * 60;
        }
      }

      const nextSection: SetlistSectionSummary = {
        dividerItemId: item.id,
        label: item.label,
        playableCount: 0,
        knownDurationSeconds: 0,
        missingDurationCount: 0,
        hasAllDurations: true,
        ...(dividerBreak !== undefined ? { breakMinutes: dividerBreak } : {}),
        hasPrecedingPlayableSongs,
        ...(hasTimeline
          ? {
              startTimeLabel: formatWallClockSeconds(cursorSeconds, hasEstimate),
              isStartEstimated: hasEstimate,
            }
          : {}),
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
      // Deleted/binned/purged items are skipped during playback, so prevTuning and clock stay intact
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

    const itemStartTimeLabel = hasTimeline
      ? formatWallClockSeconds(cursorSeconds, hasEstimate)
      : undefined;
    const isStartTimeEstimated = hasTimeline ? hasEstimate : undefined;

    const durSec = parseDurationSeconds(song.metadata.duration);
    if (durSec !== null) {
      sec.knownDurationSeconds += durSec;
      totalKnownDurationSeconds += durSec;
      if (hasTimeline) {
        cursorSeconds += durSec;
      }
    } else {
      sec.missingDurationCount += 1;
      sec.hasAllDurations = false;
      totalMissingDurationCount += 1;
      if (hasTimeline) {
        cursorSeconds += MISSING_DURATION_FALLBACK_SECONDS;
        hasEstimate = true;
      }
    }

    if (hasTimeline) {
      sec.endTimeLabel = formatWallClockSeconds(cursorSeconds, hasEstimate);
      sec.isEndEstimated = hasEstimate;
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
      startTimeLabel: itemStartTimeLabel,
      isStartTimeEstimated,
    });
  }

  const endTimeLabel =
    hasTimeline && (totalPlayableCount > 0 || totalBreakMinutes > 0)
      ? formatWallClockSeconds(cursorSeconds, hasEstimate)
      : null;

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
    totalBreakMinutes,
    startTime,
    endTimeLabel,
    isEndTimeEstimated: hasTimeline && hasEstimate,
    tuningSwitchCount,
    firstPlayable,
  };
}

function countSegmentTuningSwitches(
  segmentItems: SetlistItem[],
  songLookup: Map<string, Song>,
): number {
  let switches = 0;
  let prevTuningNorm: string | null = null;

  for (const item of segmentItems) {
    if (item.type !== 'song') continue;
    const song = songLookup.get(item.songId);
    if (classifySongRecordStatus(song) !== 'playable' || !song) {
      continue;
    }
    const currNorm = normalizeTuningForComparison(song.metadata.tuning);
    if (currNorm) {
      if (prevTuningNorm && prevTuningNorm !== currNorm) {
        switches += 1;
      }
      prevTuningNorm = currNorm;
    } else {
      prevTuningNorm = null;
    }
  }

  return switches;
}

/**
 * Pure-TS within-set auto-tuning reorder planner:
 * - Splits strictly at Set Divider boundaries (dividers never move, songs never cross sets)
 * - Clusters matching normalized tunings in first-appearance order (opener's tuning stays first,
 *   relative song order preserved within every cluster)
 * - Pins untuned songs and deleted/binned `titleSnapshot` placeholders to the end of their set
 *   in original order
 * - Leaves any set untouched if clustering does not strictly reduce its tuning switches
 */
export function planAutoTuningReorder(
  setlist: Setlist,
  songLookup: Map<string, Song>,
): TuningReorderPlan {
  interface RawSegment {
    divider: Extract<SetlistItem, { type: 'divider' }> | null;
    items: SetlistItem[];
  }

  const segments: RawSegment[] = [];
  let activeSegment: RawSegment | null = null;

  for (const item of setlist.items) {
    if (item.type === 'divider') {
      activeSegment = { divider: item, items: [] };
      segments.push(activeSegment);
      continue;
    }
    if (!activeSegment) {
      activeSegment = { divider: null, items: [] };
      segments.push(activeSegment);
    }
    activeSegment.items.push(item);
  }

  const sections: TuningReorderSectionPlan[] = [];
  const proposedItems: SetlistItem[] = [];
  let beforeSwitchCount = 0;
  let afterSwitchCount = 0;

  for (const seg of segments) {
    if (seg.divider) {
      proposedItems.push(seg.divider);
    }

    const beforeSwitches = countSegmentTuningSwitches(seg.items, songLookup);
    const clusters = new Map<string, SetlistItem[]>();
    const tailItems: SetlistItem[] = [];

    for (const item of seg.items) {
      if (item.type !== 'song') {
        tailItems.push(item);
        continue;
      }
      const song = songLookup.get(item.songId);
      const status = classifySongRecordStatus(song);
      const norm =
        status === 'playable' && song
          ? normalizeTuningForComparison(song.metadata.tuning)
          : null;

      if (norm) {
        const bucket = clusters.get(norm);
        if (bucket) {
          bucket.push(item);
        } else {
          clusters.set(norm, [item]);
        }
      } else {
        tailItems.push(item);
      }
    }

    const candidate: SetlistItem[] = [];
    for (const bucket of clusters.values()) {
      candidate.push(...bucket);
    }
    candidate.push(...tailItems);

    const candidateSwitches = countSegmentTuningSwitches(candidate, songLookup);
    const changed = candidateSwitches < beforeSwitches;
    const finalItems = changed ? candidate : seg.items;
    const finalSwitches = changed ? candidateSwitches : beforeSwitches;

    beforeSwitchCount += beforeSwitches;
    afterSwitchCount += finalSwitches;
    proposedItems.push(...finalItems);

    if (seg.items.length > 0 || seg.divider) {
      sections.push({
        dividerItemId: seg.divider?.id ?? null,
        label: seg.divider?.label || (segments.length === 1 ? setlist.name : 'Opening'),
        beforeSwitches,
        afterSwitches: finalSwitches,
        changed,
        beforeItems: seg.items,
        afterItems: finalItems,
      });
    }
  }

  const switchesSaved = Math.max(0, beforeSwitchCount - afterSwitchCount);

  return {
    beforeSwitchCount,
    afterSwitchCount,
    switchesSaved,
    canOptimize: switchesSaved > 0,
    proposedItems,
    proposedItemIds: proposedItems.map((i) => i.id),
    sections,
  };
}
