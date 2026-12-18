import type { BeatEstimate, RawNoteCandidate } from './engine/types';
import {
  getQuartersPerBar,
  getStepsPerBar,
  type MeterId,
  type MusicalTranscribeSettings,
} from './draftDocument';
import type { TimingGrid } from './prefs';

export const BEAT_CONFIDENCE_FLOOR = 0.45;
export const DEFAULT_FALLBACK_BPM = 120;
export const MIN_BPM = 30;
export const MAX_BPM = 300;

export interface QuantizedPitchNote {
  midiPitch: number;
  confidence: number;
  tieFromPrev?: boolean;
  tieToNext?: boolean;
}

export interface QuantizedSlot {
  step: number;
  durationSteps: number;
  /** Approximate onset time in seconds (for inter-onset hand-shift weighting). */
  onsetSec: number;
  notes: QuantizedPitchNote[];
}

export interface QuantizedBar {
  barIndex: number;
  grid: TimingGrid;
  stepsPerBar: number;
  slots: QuantizedSlot[];
}

export interface QuantizationResult {
  bpm: number;
  meter: MeterId;
  timingGrid: TimingGrid;
  usedTempoDrift: boolean;
  bars: QuantizedBar[];
}

export function clampBpm(raw: number): number {
  if (!Number.isFinite(raw) || raw <= 0) return DEFAULT_FALLBACK_BPM;
  return Math.max(MIN_BPM, Math.min(MAX_BPM, Math.round(raw)));
}

/**
 * Infers default time signature (`4/4 | 3/4 | 6/8`) from detected downbeat grouping
 * when beat confidence passes the floor and at least 2 downbeats are present.
 */
export function inferDetectedMeter(beats: BeatEstimate): MeterId {
  if (
    beats.confidence < BEAT_CONFIDENCE_FLOOR ||
    beats.beatsSec.length < 4 ||
    beats.downbeatsSec.length < 2
  ) {
    return '4/4';
  }

  const beatsPerBarCounts: number[] = [];
  for (let i = 0; i < beats.downbeatsSec.length - 1; i += 1) {
    const startDb = beats.downbeatsSec[i];
    const endDb = beats.downbeatsSec[i + 1];
    if (!Number.isFinite(startDb) || !Number.isFinite(endDb) || endDb <= startDb) continue;

    // Count beats falling inside [startDb - 0.04, endDb - 0.04)
    let count = 0;
    for (const b of beats.beatsSec) {
      if (b >= startDb - 0.04 && b < endDb - 0.04) {
        count += 1;
      }
    }
    if (count >= 2 && count <= 8) {
      beatsPerBarCounts.push(count);
    }
  }

  if (beatsPerBarCounts.length === 0) return '4/4';
  beatsPerBarCounts.sort((a, b) => a - b);
  const median = beatsPerBarCounts[Math.floor(beatsPerBarCounts.length / 2)];
  if (median === 3) return '3/4';
  if (median === 6) return '6/8';
  return '4/4';
}

/**
 * Scales a beat timestamp array by `tempoMultiplier` (`0.5` = half-time every 2nd beat,
 * `1` = native beats, `2` = double-time inserting exact midpoints between consecutive beats).
 */
function scaleBeatTrack(beatsSec: readonly number[], multiplier: 0.5 | 1 | 2): number[] {
  if (beatsSec.length < 2 || multiplier === 1) {
    return [...beatsSec];
  }
  if (multiplier === 0.5) {
    const out: number[] = [];
    for (let i = 0; i < beatsSec.length; i += 2) {
      out.push(beatsSec[i]);
    }
    return out;
  }
  // multiplier === 2: insert exact midpoint between every consecutive pair
  const out: number[] = [];
  for (let i = 0; i < beatsSec.length - 1; i += 1) {
    out.push(beatsSec[i]);
    out.push(0.5 * (beatsSec[i] + beatsSec[i + 1]));
  }
  out.push(beatsSec[beatsSec.length - 1]);
  return out;
}

export interface ResolvedQuantizerTiming {
  hasConfidentBeats: boolean;
  effectiveBpm: number;
  usedTempoDrift: boolean;
  quartersPerBar: number;
  baseStepsPerBar: number;
  baseStepQuarters: number;
  bar1OffsetQuarters: number;
}

export function resolveQuantizerTiming(
  beats: BeatEstimate,
  settings: Pick<
    MusicalTranscribeSettings,
    'timingGrid' | 'bpm' | 'tempoMultiplier' | 'meter' | 'followTempoDrift' | 'bar1OffsetSteps'
  >,
): ResolvedQuantizerTiming {
  const hasConfidentBeats =
    beats.confidence >= BEAT_CONFIDENCE_FLOOR && beats.beatsSec.length >= 4;

  const baseBpm =
    typeof settings.bpm === 'number' && Number.isFinite(settings.bpm) && settings.bpm > 0
      ? settings.bpm
      : beats.estimatedBpm && beats.estimatedBpm > 0
        ? beats.estimatedBpm
        : DEFAULT_FALLBACK_BPM;

  const effectiveBpm = clampBpm(baseBpm * settings.tempoMultiplier);
  const usedTempoDrift = Boolean(settings.followTempoDrift && hasConfidentBeats);

  const quartersPerBar = getQuartersPerBar(settings.meter);
  const baseStepsPerBar = getStepsPerBar(settings.meter, settings.timingGrid);
  const baseStepQuarters = quartersPerBar / baseStepsPerBar;
  const bar1OffsetQuarters =
    (Number.isFinite(settings.bar1OffsetSteps) ? Math.trunc(settings.bar1OffsetSteps) : 0) *
    baseStepQuarters;

  return {
    hasConfidentBeats,
    effectiveBpm,
    usedTempoDrift,
    quartersPerBar,
    baseStepsPerBar,
    baseStepQuarters,
    bar1OffsetQuarters,
  };
}

/**
 * Builds a monotonic time(sec) -> continuous quarter-note position mapper.
 * - Steady mode: anchors to the first reliable downbeat (or first beat, or 0) + `bar1OffsetQuarters`.
 * - Beat-warped mode: piece-wise linear interpolation along detected beats with linear edge extrapolation.
 */
export function buildTimeToQuarterMapper(options: {
  beats: BeatEstimate;
  effectiveBpm: number;
  tempoMultiplier: 0.5 | 1 | 2;
  useBeatWarp: boolean;
  bar1OffsetQuarters: number;
}): {
  timeToQuarter: (sec: number) => number;
  quarterToTime: (q: number) => number;
} {
  const { beats, effectiveBpm, tempoMultiplier, useBeatWarp, bar1OffsetQuarters } = options;
  const quarterSec = 60 / effectiveBpm;

  if (useBeatWarp) {
    const scaled = scaleBeatTrack(beats.beatsSec, tempoMultiplier);
    if (scaled.length >= 2) {
      // Find anchor beat index (nearest beat to first downbeat, else index 0)
      let anchorIdx = 0;
      if (beats.downbeatsSec.length > 0) {
        const firstDb = beats.downbeatsSec[0];
        let bestDist = Infinity;
        for (let i = 0; i < scaled.length; i += 1) {
          const d = Math.abs(scaled[i] - firstDb);
          if (d < bestDist) {
            bestDist = d;
            anchorIdx = i;
          }
        }
      }

      const firstIbi = Math.max(0.12, scaled[1] - scaled[0]);
      const lastIbi = Math.max(0.12, scaled[scaled.length - 1] - scaled[scaled.length - 2]);

      const timeToQuarter = (sec: number): number => {
        let rawBeatIndex: number;
        if (sec <= scaled[0]) {
          rawBeatIndex = (sec - scaled[0]) / firstIbi;
        } else if (sec >= scaled[scaled.length - 1]) {
          rawBeatIndex =
            scaled.length - 1 + (sec - scaled[scaled.length - 1]) / lastIbi;
        } else {
          // Binary search for segment [lo, lo + 1]
          let lo = 0;
          let hi = scaled.length - 1;
          while (hi - lo > 1) {
            const mid = (lo + hi) >> 1;
            if (scaled[mid] <= sec) lo = mid;
            else hi = mid;
          }
          const span = Math.max(1e-6, scaled[lo + 1] - scaled[lo]);
          rawBeatIndex = lo + (sec - scaled[lo]) / span;
        }
        return rawBeatIndex - anchorIdx + bar1OffsetQuarters;
      };

      const quarterToTime = (q: number): number => {
        const beatIdx = q + anchorIdx - bar1OffsetQuarters;
        if (beatIdx <= 0) return scaled[0] + beatIdx * firstIbi;
        if (beatIdx >= scaled.length - 1) {
          return scaled[scaled.length - 1] + (beatIdx - (scaled.length - 1)) * lastIbi;
        }
        const lo = Math.floor(beatIdx);
        const frac = beatIdx - lo;
        return scaled[lo] + frac * (scaled[lo + 1] - scaled[lo]);
      };

      return { timeToQuarter, quarterToTime };
    }
  }

  // Steady BPM mode: anchor to first reliable downbeat/beat (only if near start), else 0
  let anchorSec = 0;
  if (beats.confidence >= BEAT_CONFIDENCE_FLOOR) {
    if (beats.downbeatsSec.length > 0 && beats.downbeatsSec[0] < quarterSec * 4) {
      anchorSec = beats.downbeatsSec[0];
    } else if (beats.beatsSec.length > 0 && beats.beatsSec[0] < quarterSec * 2) {
      anchorSec = beats.beatsSec[0];
    }
  }

  return {
    timeToQuarter: (sec: number) => (sec - anchorSec) / quarterSec + bar1OffsetQuarters,
    quarterToTime: (q: number) => anchorSec + (q - bar1OffsetQuarters) * quarterSec,
  };
}

interface BarNoteSpan {
  midiPitch: number;
  confidence: number;
  startStep: number;
  endStep: number;
  tieFromPrevBar: boolean;
  tieToNextBar: boolean;
}

/**
 * Pure-TS beat-warped rhythm quantizer (zero DOM, zero ML coupling).
 *
 * Converts raw note candidates + beat estimates + musical settings into strictly balanced,
 * non-overlapping quantized bars ready for the Viterbi fretboard solver and dual emitters.
 */
export function quantizeRawNotes(
  rawNotes: readonly RawNoteCandidate[],
  beats: BeatEstimate,
  durationSec: number,
  settings: Pick<
    MusicalTranscribeSettings,
    | 'sensitivity'
    | 'timingGrid'
    | 'bpm'
    | 'tempoMultiplier'
    | 'meter'
    | 'followTempoDrift'
    | 'bar1OffsetSteps'
    | 'perBarGridOverrides'
  >,
): QuantizationResult {
  const sensitivity = Math.max(0.05, Math.min(0.95, settings.sensitivity));
  const meter = settings.meter;
  const baseGrid = settings.timingGrid;
  const multiplier = settings.tempoMultiplier;

  const {
    effectiveBpm,
    usedTempoDrift,
    quartersPerBar,
    bar1OffsetQuarters,
  } = resolveQuantizerTiming(beats, settings);

  const { timeToQuarter, quarterToTime } = buildTimeToQuarterMapper({
    beats,
    effectiveBpm,
    tempoMultiplier: multiplier,
    useBeatWarp: usedTempoDrift,
    bar1OffsetQuarters,
  });

  // 1. Filter by sensitivity threshold (lower sensitivity = lower threshold = more notes)
  const filtered = rawNotes.filter(
    (n) =>
      Number.isFinite(n.startSec) &&
      Number.isFinite(n.endSec) &&
      n.endSec > n.startSec &&
      n.confidence >= sensitivity,
  );

  if (filtered.length === 0) {
    return {
      bpm: effectiveBpm,
      meter,
      timingGrid: baseGrid,
      usedTempoDrift,
      bars: [],
    };
  }

  // 2. Map every note into continuous quarter-note coordinates
  interface QuarterNoteEvent {
    midiPitch: number;
    confidence: number;
    startQ: number;
    endQ: number;
  }

  const mapped: QuarterNoteEvent[] = [];
  let maxEndQ = 0;

  for (const n of filtered) {
    const startQ = Math.max(0, timeToQuarter(n.startSec));
    const endQ = Math.max(startQ + 0.05, timeToQuarter(n.endSec));
    if (endQ > maxEndQ) maxEndQ = endQ;
    mapped.push({
      midiPitch: Math.round(n.midiPitch),
      confidence: n.confidence,
      startQ,
      endQ,
    });
  }

  const durationEndQ = durationSec > 0 ? Math.max(0, timeToQuarter(durationSec)) : maxEndQ;
  const totalBars = Math.max(1, Math.ceil(Math.max(maxEndQ, Math.min(durationEndQ, maxEndQ + quartersPerBar)) / quartersPerBar));

  // 3. Bucket note spans into per-bar grid coordinates (supporting per-bar grid overrides & barline ties)
  const spansByBar: BarNoteSpan[][] = Array.from({ length: totalBars }, () => []);

  for (const ev of mapped) {
    const firstBar = Math.max(0, Math.floor(ev.startQ / quartersPerBar));
    const lastBar = Math.min(totalBars - 1, Math.max(firstBar, Math.floor((ev.endQ - 1e-6) / quartersPerBar)));

    for (let barIdx = firstBar; barIdx <= lastBar; barIdx += 1) {
      const grid = settings.perBarGridOverrides?.[barIdx] ?? baseGrid;
      const stepsPerBar = getStepsPerBar(meter, grid);
      const barStartQ = barIdx * quartersPerBar;
      const barEndQ = barStartQ + quartersPerBar;

      const localStartQ = Math.max(barStartQ, ev.startQ) - barStartQ;
      const localEndQ = Math.min(barEndQ, ev.endQ) - barStartQ;

      const startStep =
        barIdx === firstBar
          ? Math.round((localStartQ / quartersPerBar) * stepsPerBar)
          : 0;
      let endStep =
        barIdx === lastBar
          ? Math.round((localEndQ / quartersPerBar) * stepsPerBar)
          : stepsPerBar;

      // Handle onset rounding onto exact end of bar -> roll cleanly into next bar if available
      if (startStep >= stepsPerBar) {
        if (barIdx + 1 < totalBars) {
          const nextGrid = settings.perBarGridOverrides?.[barIdx + 1] ?? baseGrid;
          const nextSteps = getStepsPerBar(meter, nextGrid);
          spansByBar[barIdx + 1].push({
            midiPitch: ev.midiPitch,
            confidence: ev.confidence,
            startStep: 0,
            endStep: Math.min(nextSteps, 1),
            tieFromPrevBar: false,
            tieToNextBar: false,
          });
        }
        continue;
      }

      if (endStep <= startStep) {
        endStep = Math.min(stepsPerBar, startStep + 1);
      }

      const tieFromPrevBar = barIdx > firstBar;
      const tieToNextBar = barIdx < lastBar && endStep === stepsPerBar;

      spansByBar[barIdx].push({
        midiPitch: ev.midiPitch,
        confidence: ev.confidence,
        startStep,
        endStep,
        tieFromPrevBar,
        tieToNextBar,
      });
    }
  }

  // 4. Trim trailing completely empty bars
  let activeBarCount = totalBars;
  while (activeBarCount > 1 && spansByBar[activeBarCount - 1].length === 0) {
    activeBarCount -= 1;
  }

  // 5. Within each bar, deduplicate same-pitch overlaps and split into non-overlapping slots
  //    so polyphonic sustains become clean single-voice tied beats matching alphaTex exactly.
  const bars: QuantizedBar[] = [];

  for (let barIdx = 0; barIdx < activeBarCount; barIdx += 1) {
    const grid = settings.perBarGridOverrides?.[barIdx] ?? baseGrid;
    const stepsPerBar = getStepsPerBar(meter, grid);
    const rawSpans = spansByBar[barIdx];

    if (rawSpans.length === 0) {
      bars.push({ barIndex: barIdx, grid, stepsPerBar, slots: [] });
      continue;
    }

    // Deduplicate same-pitch spans starting on the same step (keep higher confidence / longer)
    const byPitch = new Map<number, BarNoteSpan[]>();
    for (const s of rawSpans) {
      const list = byPitch.get(s.midiPitch) ?? [];
      list.push({ ...s });
      byPitch.set(s.midiPitch, list);
    }

    const cleanSpans: BarNoteSpan[] = [];
    for (const list of byPitch.values()) {
      list.sort(
        (a, b) =>
          a.startStep - b.startStep ||
          b.confidence - a.confidence ||
          b.endStep - a.endStep,
      );
      const deduped: BarNoteSpan[] = [];
      for (const cur of list) {
        const prev = deduped[deduped.length - 1];
        if (!prev) {
          deduped.push(cur);
          continue;
        }
        if (cur.startStep === prev.startStep) {
          // Same pitch + same step: keep stronger one, extend end if tie
          if (cur.endStep > prev.endStep) {
            prev.endStep = cur.endStep;
            prev.tieToNextBar = cur.tieToNextBar;
          }
          continue;
        }
        // Trim previous span before re-attack of same pitch
        if (prev.endStep > cur.startStep) {
          prev.endStep = cur.startStep;
          prev.tieToNextBar = false;
        }
        deduped.push(cur);
      }
      cleanSpans.push(...deduped);
    }

    // Collect every distinct boundary step where any note begins or ends
    const boundarySet = new Set<number>();
    for (const s of cleanSpans) {
      boundarySet.add(s.startStep);
      boundarySet.add(s.endStep);
    }
    const boundaries = Array.from(boundarySet).sort((a, b) => a - b);

    const barStartQ = barIdx * quartersPerBar;
    const slots: QuantizedSlot[] = [];

    for (let i = 0; i < boundaries.length - 1; i += 1) {
      const segStart = boundaries[i];
      const segEnd = boundaries[i + 1];
      if (segEnd <= segStart) continue;

      const activeNotes: QuantizedPitchNote[] = [];
      for (const s of cleanSpans) {
        if (s.startStep <= segStart && s.endStep >= segEnd) {
          const isContinuationInsideBar = s.startStep < segStart;
          const continuesInsideBar = s.endStep > segEnd;
          const tieFromPrev = isContinuationInsideBar || (segStart === 0 && s.tieFromPrevBar);
          const tieToNext = continuesInsideBar || (segEnd === stepsPerBar && s.tieToNextBar);
          activeNotes.push({
            midiPitch: s.midiPitch,
            confidence: s.confidence,
            ...(tieFromPrev ? { tieFromPrev: true } : {}),
            ...(tieToNext ? { tieToNext: true } : {}),
          });
        }
      }

      if (activeNotes.length === 0) continue;

      // Sort low-to-high pitch deterministically
      activeNotes.sort((a, b) => a.midiPitch - b.midiPitch);

      const segQ = barStartQ + (segStart / stepsPerBar) * quartersPerBar;
      slots.push({
        step: segStart,
        durationSteps: segEnd - segStart,
        onsetSec: Math.max(0, quarterToTime(segQ)),
        notes: activeNotes,
      });
    }

    bars.push({
      barIndex: barIdx,
      grid,
      stepsPerBar,
      slots,
    });
  }

  return {
    bpm: effectiveBpm,
    meter,
    timingGrid: baseGrid,
    usedTempoDrift,
    bars,
  };
}
