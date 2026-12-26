import type { DraftTabDocument, MusicalTranscribeSettings } from './draftDocument';
import type { RawTranscriptionResult } from './engine/types';
import {
  buildTimeToQuarterMapper,
  resolveQuantizerTiming,
} from './quantizer';
import type { SelectionWindow } from './trimmerLogic';

export type AuditionMode = 'tab' | 'original' | 'both';
export type AuditionAudioSource = 'isolated-stem' | 'original-mix';
export type AuditionSpeed = 0.5 | 0.75 | 1;

export const AUDITION_SPEEDS: readonly AuditionSpeed[] = [0.5, 0.75, 1] as const;
export const DEFAULT_SYNC_DRIFT_THRESHOLD_SEC = 0.09;

export interface AuditionTimeline {
  readonly effectiveBpm: number;
  readonly totalBars: number;
  readonly barDurationSec: number;
  readonly totalTabDurationSec: number;
  readonly selectionStartSec: number;
  readonly selectionEndSec: number;
  readonly selectionDurationSec: number;
  barIndexToTabSec: (barIndex: number) => number;
  tabSecToBarNumber: (tabSec: number) => number;
  tabSecToSliceSec: (tabSec: number) => number;
  tabSecToFileSec: (tabSec: number) => number;
  sliceSecToTabSec: (sliceSec: number) => number;
  fileSecToBarAndTime: (fileSec: number) => {
    barNumber: number;
    sliceSec: number;
    tabSec: number;
  };
}

/**
 * Builds the exact musical-to-audio timeline mapping shared by `Tab | Original | Both`
 * playback and click-a-bar audition, anchored identically to the rhythm quantizer.
 */
export function buildAuditionTimeline(params: {
  raw: RawTranscriptionResult;
  settings: MusicalTranscribeSettings;
  draft: DraftTabDocument;
  selection: SelectionWindow;
}): AuditionTimeline {
  const { raw, settings, draft, selection } = params;
  const timing = resolveQuantizerTiming(raw.beats, settings);

  const { timeToQuarter, quarterToTime } = buildTimeToQuarterMapper({
    beats: raw.beats,
    effectiveBpm: timing.effectiveBpm,
    tempoMultiplier: settings.tempoMultiplier,
    useBeatWarp: timing.usedTempoDrift,
    bar1OffsetQuarters: timing.bar1OffsetQuarters,
    quartersPerBar: timing.quartersPerBar,
  });

  const totalBars = Math.max(1, draft.bars.length);
  const barDurationSec = (timing.quartersPerBar * 60) / timing.effectiveBpm;

  // Piecewise bar start times respecting any bar-level dynamic tempo changes (`bar.tempoBpm`)
  const barStartSec = new Float64Array(totalBars + 1);
  const barBpm = new Float64Array(totalBars);
  let curBpm = timing.effectiveBpm;
  for (let i = 0; i < totalBars; i += 1) {
    const b = draft.bars[i];
    if (i > 0 && b && typeof b.tempoBpm === 'number' && Number.isFinite(b.tempoBpm) && b.tempoBpm > 0) {
      curBpm = b.tempoBpm;
    }
    barBpm[i] = curBpm;
    barStartSec[i + 1] = barStartSec[i] + (timing.quartersPerBar * 60) / curBpm;
  }

  const totalTabDurationSec = barStartSec[totalBars];
  const selectionStartSec = Math.max(0, selection.startSec);
  const selectionEndSec = Math.max(selectionStartSec, selection.endSec);
  const selectionDurationSec = Math.max(0, selectionEndSec - selectionStartSec);

  const barIndexToTabSec = (barIndex: number): number => {
    const safeIdx = Math.max(0, Math.min(totalBars - 1, Math.trunc(barIndex)));
    return barStartSec[safeIdx];
  };

  const tabSecToBarNumber = (tabSec: number): number => {
    if (!Number.isFinite(tabSec) || tabSec <= 0) return 1;
    for (let i = 0; i < totalBars; i += 1) {
      if (tabSec < barStartSec[i + 1] - 1e-6) {
        return i + 1;
      }
    }
    return totalBars;
  };

  const tabSecToSliceSec = (tabSec: number): number => {
    const safeTab = Math.max(0, Number.isFinite(tabSec) ? tabSec : 0);
    let idx = totalBars - 1;
    for (let i = 0; i < totalBars; i += 1) {
      if (safeTab < barStartSec[i + 1]) {
        idx = i;
        break;
      }
    }
    const localSec = safeTab - barStartSec[idx];
    const quarters = idx * timing.quartersPerBar + (localSec * barBpm[idx]) / 60;
    return quarterToTime(quarters);
  };

  const tabSecToFileSec = (tabSec: number): number => {
    const rawFileSec = selectionStartSec + tabSecToSliceSec(tabSec);
    return Math.max(selectionStartSec, Math.min(selectionEndSec, rawFileSec));
  };

  const sliceSecToTabSec = (sliceSec: number): number => {
    const safeSlice = Math.max(0, Number.isFinite(sliceSec) ? sliceSec : 0);
    const quarters = Math.max(0, timeToQuarter(safeSlice));
    const idx = Math.max(0, Math.min(totalBars - 1, Math.floor(quarters / timing.quartersPerBar)));
    const localQ = quarters - idx * timing.quartersPerBar;
    const sec = barStartSec[idx] + (localQ * 60) / barBpm[idx];
    return Math.max(0, Math.min(totalTabDurationSec, sec));
  };

  const fileSecToBarAndTime = (fileSec: number) => {
    const clampedFile = Math.max(selectionStartSec, Math.min(selectionEndSec, fileSec));
    const sliceSec = clampedFile - selectionStartSec;
    const tabSec = sliceSecToTabSec(sliceSec);
    return {
      barNumber: tabSecToBarNumber(tabSec),
      sliceSec,
      tabSec,
    };
  };

  return {
    effectiveBpm: timing.effectiveBpm,
    totalBars,
    barDurationSec,
    totalTabDurationSec,
    selectionStartSec,
    selectionEndSec,
    selectionDurationSec,
    barIndexToTabSec,
    tabSecToBarNumber,
    tabSecToSliceSec,
    tabSecToFileSec,
    sliceSecToTabSec,
    fileSecToBarAndTime,
  };
}

/**
 * Returns the target file position when `<audio>` has drifted beyond `thresholdSec`
 * from expected musical position in `Both` mode, or `null` when tightly in sync.
 */
export function computeSyncCorrection(
  expectedFileSec: number,
  actualFileSec: number,
  selection: SelectionWindow,
  thresholdSec = DEFAULT_SYNC_DRIFT_THRESHOLD_SEC,
): number | null {
  if (!Number.isFinite(expectedFileSec) || !Number.isFinite(actualFileSec)) {
    return null;
  }
  const clampedTarget = Math.max(selection.startSec, Math.min(selection.endSec, expectedFileSec));
  if (Math.abs(clampedTarget - actualFileSec) <= thresholdSec) {
    return null;
  }
  return clampedTarget;
}

/**
 * Formats seconds as steady `m:ss` (flooring partial seconds so transport clocks tick evenly).
 */
export function formatTransportClock(seconds: number): string {
  const safe = Number.isFinite(seconds) && seconds > 0 ? Math.floor(seconds) : 0;
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

/**
 * Formats the Matte Audition Transport Bar readout: `Bar X · m:ss`.
 */
export function formatAuditionReadout(barNumber: number, seconds: number): string {
  const safeBar = Number.isFinite(barNumber) && barNumber >= 1 ? Math.trunc(barNumber) : 1;
  return `Bar ${safeBar} · ${formatTransportClock(seconds)}`;
}

/**
 * Computes balanced audio gain levels for `Tab | Original | Both` so both voices stay
 * clear without clipping when auditioning together.
 */
export function getAuditionMixLevels(mode: AuditionMode): {
  tabVolume: number;
  originalVolume: number;
} {
  switch (mode) {
    case 'both':
      return { tabVolume: 0.85, originalVolume: 0.72 };
    case 'original':
      return { tabVolume: 0, originalVolume: 1.0 };
    case 'tab':
    default:
      return { tabVolume: 1.0, originalVolume: 0 };
  }
}

export function isValidAuditionSpeed(speed: number): speed is AuditionSpeed {
  return speed === 0.5 || speed === 0.75 || speed === 1;
}

/**
 * Resolves the `<audio>` playback window for Stage 3 `Original` / `Both` audition:
 * - `Isolated stem` plays the extracted 0-based stereo WAV `[0, selectionDuration]`.
 * - `Original mix` plays `[selection.startSec, selection.endSec]` of the full source file.
 */
export function resolveAuditionAudioWindow(
  selection: SelectionWindow,
  audioSource: AuditionAudioSource,
  hasIsolatedStem: boolean,
): SelectionWindow {
  const start = Math.max(0, Number.isFinite(selection.startSec) ? selection.startSec : 0);
  const end = Math.max(start, Number.isFinite(selection.endSec) ? selection.endSec : start);
  if (hasIsolatedStem && audioSource === 'isolated-stem') {
    return {
      startSec: 0,
      endSec: Math.max(0, end - start),
    };
  }
  return {
    startSec: start,
    endSec: end,
  };
}
