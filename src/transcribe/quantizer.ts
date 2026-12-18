import type { BeatEstimate, RawChordSpan, RawNoteCandidate } from './engine/types';
import { applyNaturalTempoPrior } from './engine/dsp';
import {
  getQuartersPerBar,
  getStepsPerBar,
  type DraftTabChordMark,
  type MeterId,
  type MusicalTranscribeSettings,
} from './draftDocument';
import type { TimingGrid } from './prefs';

export const BEAT_CONFIDENCE_FLOOR = 0.45;
export const DEFAULT_FALLBACK_BPM = 120;
export const MIN_BPM = 30;
export const MAX_BPM = 300;

export const STRUM_WINDOW_SEC = 0.035;
export const MIN_NOTE_DURATION_SEC = 0.045;
export const SAME_PITCH_STUTTER_IOI_SEC = 0.06;
export const HARMONIC_GHOST_ONSET_WINDOW_SEC = 0.045;
export const HARMONIC_GHOST_CONFIDENCE_RATIO = 0.82;
const MICRO_REST_MAX_GAP_SEC = 0.14;
const MICRO_REST_MIN_COVERAGE_RATIO = 0.55;

export interface QuantizedPitchNote {
  midiPitch: number;
  confidence: number;
  tieFromPrev?: boolean;
  tieToNext?: boolean;
  detectedString?: number;
  detectedFret?: number;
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
  chords?: DraftTabChordMark[];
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
 * Resolves initial detected BPM from beat estimates applying the natural `70-145 BPM`
 * musical tempo octave prior when beat confidence is ambiguous.
 */
export function resolveInitialDetectedBpm(beats: BeatEstimate): number {
  const normalized = applyNaturalTempoPrior(beats);
  return normalized.estimatedBpm && normalized.estimatedBpm > 0
    ? clampBpm(normalized.estimatedBpm)
    : DEFAULT_FALLBACK_BPM;
}

/**
 * Pure-TS pre-quantization note de-cluttering pipeline (`< 2 ms`):
 * 1. Merge same-pitch rapid re-trigger stutters within `<= 60 ms` IOI
 *    (preserves deliberate repeated-note 8th/16th riffs).
 * 2. Strip sub-`45 ms` transient pick-click blips.
 * 3. Suppress weaker simultaneous harmonic overtone ghosts sitting `+12` or `+19`
 *    semitones above a stronger surviving fundamental (preserves real struck octaves/chords).
 * 4. Snap simultaneous chord strums within `<= 35 ms` to a shared chord onset.
 */
export function cleanRawNoteCandidates(
  rawNotes: readonly RawNoteCandidate[],
): RawNoteCandidate[] {
  if (rawNotes.length === 0) return [];

  // Step 1: Merge same-pitch rapid re-trigger stutters (inter-onset interval <= 60 ms)
  const byPitch = new Map<number, RawNoteCandidate[]>();
  for (const n of rawNotes) {
    const pitch = Math.round(n.midiPitch);
    const list = byPitch.get(pitch) ?? [];
    list.push({ ...n, midiPitch: pitch });
    byPitch.set(pitch, list);
  }

  const stutterMerged: RawNoteCandidate[] = [];
  for (const list of byPitch.values()) {
    list.sort((a, b) => a.startSec - b.startSec || b.confidence - a.confidence);
    const mergedForPitch: RawNoteCandidate[] = [];
    for (const cur of list) {
      const prev = mergedForPitch[mergedForPitch.length - 1];
      if (prev && cur.startSec - prev.startSec <= SAME_PITCH_STUTTER_IOI_SEC + 1e-6) {
        prev.endSec = Math.max(prev.endSec, cur.endSec);
        if (cur.confidence > prev.confidence) {
          prev.confidence = cur.confidence;
          if (cur.detectedString !== undefined && cur.detectedFret !== undefined) {
            prev.detectedString = cur.detectedString;
            prev.detectedFret = cur.detectedFret;
          }
        }
        continue;
      }
      mergedForPitch.push(cur);
    }
    stutterMerged.push(...mergedForPitch);
  }

  // Step 2: Strip sub-45 ms transient pick-click blips
  const nonBlips = stutterMerged.filter(
    (n) => n.endSec - n.startSec >= MIN_NOTE_DURATION_SEC - 1e-6,
  );
  if (nonBlips.length === 0) return [];

  // Step 3: Suppress weaker simultaneous +12 / +19 harmonic overtone ghosts
  // Process low-to-high pitch so only surviving fundamentals suppress upper harmonics
  nonBlips.sort(
    (a, b) => a.midiPitch - b.midiPitch || a.startSec - b.startSec || b.confidence - a.confidence,
  );
  const surviving: RawNoteCandidate[] = [];
  for (const candidate of nonBlips) {
    let isHarmonicGhost = false;
    for (let i = 0; i < surviving.length; i += 1) {
      const fund = surviving[i];
      const interval = candidate.midiPitch - fund.midiPitch;
      if (interval !== 12 && interval !== 19) continue;
      if (Math.abs(candidate.startSec - fund.startSec) > HARMONIC_GHOST_ONSET_WINDOW_SEC + 1e-6) {
        continue;
      }
      if (candidate.confidence < fund.confidence * HARMONIC_GHOST_CONFIDENCE_RATIO) {
        isHarmonicGhost = true;
        break;
      }
    }
    if (!isHarmonicGhost) {
      surviving.push(candidate);
    }
  }

  if (surviving.length <= 1) {
    return surviving;
  }

  // Step 4: Strum-window chord alignment (<= 35 ms from cluster anchor, distinct pitches)
  surviving.sort(
    (a, b) => a.startSec - b.startSec || b.confidence - a.confidence || a.midiPitch - b.midiPitch,
  );

  const aligned: RawNoteCandidate[] = [];
  let idx = 0;
  while (idx < surviving.length) {
    const first = surviving[idx];
    const cluster: RawNoteCandidate[] = [first];
    const clusterPitches = new Set<number>([first.midiPitch]);
    const anchorStart = first.startSec;
    idx += 1;

    while (idx < surviving.length) {
      const next = surviving[idx];
      if (next.startSec - anchorStart > STRUM_WINDOW_SEC + 1e-6) break;
      if (clusterPitches.has(next.midiPitch)) break;
      cluster.push(next);
      clusterPitches.add(next.midiPitch);
      idx += 1;
    }

    if (cluster.length === 1) {
      aligned.push(cluster[0]);
      continue;
    }

    let weightedStartSum = 0;
    let weightSum = 0;
    for (const item of cluster) {
      const w = Math.max(0.1, item.confidence);
      weightedStartSum += item.startSec * w;
      weightSum += w;
    }
    const sharedStart = weightSum > 0 ? weightedStartSum / weightSum : anchorStart;

    for (const item of cluster) {
      aligned.push({
        ...item,
        startSec: sharedStart,
        endSec: Math.max(item.endSec, sharedStart + MIN_NOTE_DURATION_SEC),
      });
    }
  }

  aligned.sort((a, b) => a.startSec - b.startSec || a.midiPitch - b.midiPitch);
  return aligned;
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
  const effectiveBeats =
    typeof settings.bpm === 'number' && Number.isFinite(settings.bpm) && settings.bpm > 0
      ? beats
      : applyNaturalTempoPrior(beats);

  const hasConfidentBeats =
    effectiveBeats.confidence >= BEAT_CONFIDENCE_FLOOR && effectiveBeats.beatsSec.length >= 4;

  const baseBpm =
    typeof settings.bpm === 'number' && Number.isFinite(settings.bpm) && settings.bpm > 0
      ? settings.bpm
      : effectiveBeats.estimatedBpm && effectiveBeats.estimatedBpm > 0
        ? effectiveBeats.estimatedBpm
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
  /** Unrounded end position in bar-local step coordinates (for Clean Legato micro-rest checks). */
  rawEndStepFloat?: number;
  tieFromPrevBar: boolean;
  tieToNextBar: boolean;
  detectedString?: number;
  detectedFret?: number;
}

/**
 * Maps raw detected chord spans onto per-bar grid steps using the active quantizer time map,
 * deduplicating consecutive identical chords and keeping symbols aligned to beats/grid steps.
 */
function attachChordsToQuantizedBars(
  bars: QuantizedBar[],
  rawChords: readonly RawChordSpan[] | undefined,
  timeToQuarter: (sec: number) => number,
  quartersPerBar: number,
): void {
  if (!rawChords || rawChords.length === 0 || bars.length === 0) return;

  const chordsByBar = new Map<number, DraftTabChordMark[]>();
  let lastGlobalLabel: string | null = null;

  for (const span of rawChords) {
    const label = span.label?.trim();
    if (!label || !Number.isFinite(span.startSec)) continue;

    const startQ = Math.max(0, timeToQuarter(span.startSec));
    const barIdx = Math.floor(startQ / quartersPerBar);
    if (barIdx < 0 || barIdx >= bars.length) continue;

    const bar = bars[barIdx];
    const localQ = startQ - barIdx * quartersPerBar;
    let step = Math.round((localQ / quartersPerBar) * bar.stepsPerBar);

    let targetBarIdx = barIdx;
    if (step >= bar.stepsPerBar) {
      if (barIdx + 1 < bars.length) {
        targetBarIdx = barIdx + 1;
        step = 0;
      } else {
        step = bar.stepsPerBar - 1;
      }
    }
    step = Math.max(0, step);

    // Skip duplicate consecutive chord label unless starting a fresh bar far later
    if (label === lastGlobalLabel) continue;
    lastGlobalLabel = label;

    const list = chordsByBar.get(targetBarIdx) ?? [];
    const existingIdx = list.findIndex((c) => c.step === step);
    if (existingIdx >= 0) {
      list[existingIdx] = { step, label };
    } else {
      list.push({ step, label });
    }
    chordsByBar.set(targetBarIdx, list);
  }

  for (const bar of bars) {
    const list = chordsByBar.get(bar.barIndex);
    if (list && list.length > 0) {
      list.sort((a, b) => a.step - b.step);
      bar.chords = list;
    }
  }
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
    | 'letNotesRing'
  >,
  rawChords?: readonly RawChordSpan[],
): QuantizationResult {
  const sensitivity = Math.max(0.05, Math.min(0.95, settings.sensitivity));
  const meter = settings.meter;
  const baseGrid = settings.timingGrid;
  const multiplier = settings.tempoMultiplier;
  const letNotesRing = settings.letNotesRing === true;

  const effectiveBeats =
    typeof settings.bpm === 'number' && Number.isFinite(settings.bpm) && settings.bpm > 0
      ? beats
      : applyNaturalTempoPrior(beats);

  const {
    effectiveBpm,
    usedTempoDrift,
    quartersPerBar,
    bar1OffsetQuarters,
  } = resolveQuantizerTiming(effectiveBeats, settings);

  const { timeToQuarter, quarterToTime } = buildTimeToQuarterMapper({
    beats: effectiveBeats,
    effectiveBpm,
    tempoMultiplier: multiplier,
    useBeatWarp: usedTempoDrift,
    bar1OffsetQuarters,
  });

  // 1. Filter by sensitivity threshold & run pure-TS de-ghosting + <=35 ms strum alignment
  const sensitivityFiltered = rawNotes.filter(
    (n) =>
      Number.isFinite(n.startSec) &&
      Number.isFinite(n.endSec) &&
      n.endSec > n.startSec &&
      n.confidence >= sensitivity,
  );
  const filtered = cleanRawNoteCandidates(sensitivityFiltered);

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
    detectedString?: number;
    detectedFret?: number;
  }

  const mapped: QuarterNoteEvent[] = [];
  let maxEndQ = 0;

  for (const n of filtered) {
    const startQ = Math.max(0, timeToQuarter(n.startSec));
    const endQ = Math.max(startQ + 0.05, timeToQuarter(n.endSec));
    const effectiveEndForBars = letNotesRing
      ? endQ
      : Math.min(endQ, (Math.floor(startQ / quartersPerBar) + 1) * quartersPerBar);
    if (effectiveEndForBars > maxEndQ) maxEndQ = effectiveEndForBars;
    mapped.push({
      midiPitch: Math.round(n.midiPitch),
      confidence: n.confidence,
      startQ,
      endQ,
      ...(n.detectedString !== undefined && n.detectedFret !== undefined
        ? { detectedString: n.detectedString, detectedFret: n.detectedFret }
        : {}),
    });
  }

  const durationEndQ = durationSec > 0 ? Math.max(0, timeToQuarter(durationSec)) : maxEndQ;
  const totalBars = Math.max(
    1,
    Math.ceil(Math.max(maxEndQ, Math.min(durationEndQ, maxEndQ + quartersPerBar)) / quartersPerBar),
  );

  // 3. Bucket note spans into per-bar grid coordinates
  const spansByBar: BarNoteSpan[][] = Array.from({ length: totalBars }, () => []);

  for (const ev of mapped) {
    const firstBar = Math.max(0, Math.floor(ev.startQ / quartersPerBar));
    const lastBar = letNotesRing
      ? Math.min(totalBars - 1, Math.max(firstBar, Math.floor((ev.endQ - 1e-6) / quartersPerBar)))
      : Math.min(totalBars - 1, firstBar);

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
      const rawEndStepFloat = (localEndQ / quartersPerBar) * stepsPerBar;
      let endStep =
        barIdx === lastBar
          ? Math.round(rawEndStepFloat)
          : stepsPerBar;

      // Handle onset rounding onto exact end of bar -> roll cleanly into next bar if available
      if (startStep >= stepsPerBar) {
        if (barIdx + 1 < totalBars) {
          const nextBarIdx = barIdx + 1;
          const nextGrid = settings.perBarGridOverrides?.[nextBarIdx] ?? baseGrid;
          const nextSteps = getStepsPerBar(meter, nextGrid);
          const nextBarStartQ = nextBarIdx * quartersPerBar;
          const nextBarEndQ = nextBarStartQ + quartersPerBar;
          const nextLocalEndQ = Math.min(nextBarEndQ, ev.endQ) - nextBarStartQ;
          const nextRawEndFloat = Math.max(1, (nextLocalEndQ / quartersPerBar) * nextSteps);
          const nextEndStep = Math.max(1, Math.min(nextSteps, Math.round(nextRawEndFloat)));
          spansByBar[nextBarIdx].push({
            midiPitch: ev.midiPitch,
            confidence: ev.confidence,
            startStep: 0,
            endStep: nextEndStep,
            rawEndStepFloat: nextRawEndFloat,
            tieFromPrevBar: false,
            tieToNextBar: false,
            ...(ev.detectedString !== undefined && ev.detectedFret !== undefined
              ? { detectedString: ev.detectedString, detectedFret: ev.detectedFret }
              : {}),
          });
        }
        continue;
      }

      if (endStep <= startStep) {
        endStep = Math.min(stepsPerBar, startStep + 1);
      }
      endStep = Math.min(stepsPerBar, endStep);

      const tieFromPrevBar = letNotesRing && barIdx > firstBar;
      const tieToNextBar = letNotesRing && barIdx < lastBar && endStep === stepsPerBar;

      spansByBar[barIdx].push({
        midiPitch: ev.midiPitch,
        confidence: ev.confidence,
        startStep,
        endStep,
        rawEndStepFloat,
        tieFromPrevBar,
        tieToNextBar,
        ...(ev.detectedString !== undefined && ev.detectedFret !== undefined
          ? { detectedString: ev.detectedString, detectedFret: ev.detectedFret }
          : {}),
      });
    }
  }

  // 4. Trim trailing completely empty bars
  let activeBarCount = totalBars;
  while (activeBarCount > 1 && spansByBar[activeBarCount - 1].length === 0) {
    activeBarCount -= 1;
  }

  // 5. Build clean per-bar quantized slots:
  //    - Clean Legato (`letNotesRing === false`, default): single-voice onset-trimmed chords,
  //      truncating overlapping sustain tails cleanly at the next onset or barline with zero
  //      overlapping `(0)`/`(1)`/`(2)` tie chains and bridging 1-step decay micro-rests.
  //    - Let notes ring (`letNotesRing === true`): full polyphonic ring-out + barline ties.
  const bars: QuantizedBar[] = [];

  for (let barIdx = 0; barIdx < activeBarCount; barIdx += 1) {
    const grid = settings.perBarGridOverrides?.[barIdx] ?? baseGrid;
    const stepsPerBar = getStepsPerBar(meter, grid);
    const rawSpans = spansByBar[barIdx];

    if (rawSpans.length === 0) {
      bars.push({ barIndex: barIdx, grid, stepsPerBar, slots: [] });
      continue;
    }

    const barStartQ = barIdx * quartersPerBar;

    if (!letNotesRing) {
      // Group spans by quantized onset step into vertical chords (dedupe same pitch by confidence)
      const clustersByStep = new Map<number, Map<number, BarNoteSpan>>();
      for (const s of rawSpans) {
        let pitchMap = clustersByStep.get(s.startStep);
        if (!pitchMap) {
          pitchMap = new Map<number, BarNoteSpan>();
          clustersByStep.set(s.startStep, pitchMap);
        }
        const existing = pitchMap.get(s.midiPitch);
        if (
          !existing ||
          s.confidence > existing.confidence ||
          (s.confidence === existing.confidence && s.endStep > existing.endStep)
        ) {
          pitchMap.set(s.midiPitch, s);
        }
      }

      const orderedSteps = Array.from(clustersByStep.keys()).sort((a, b) => a - b);
      const stepSec = ((quartersPerBar / stepsPerBar) * 60) / effectiveBpm;
      const slots: QuantizedSlot[] = [];

      for (let k = 0; k < orderedSteps.length; k += 1) {
        const startStep = orderedSteps[k];
        const nextStartStep = k + 1 < orderedSteps.length ? orderedSteps[k + 1] : stepsPerBar;
        const capEnd = Math.min(nextStartStep, stepsPerBar);
        if (capEnd <= startStep) continue;

        const pitchMap = clustersByStep.get(startStep)!;
        const clusterSpans = Array.from(pitchMap.values());

        let maxClampedEnd = startStep + 1;
        let maxRawEndFloat = startStep + 1;
        for (const s of clusterSpans) {
          const clamped = Math.min(capEnd, Math.max(startStep + 1, s.endStep));
          if (clamped > maxClampedEnd) maxClampedEnd = clamped;
          const rawFloat = s.rawEndStepFloat ?? s.endStep;
          if (rawFloat > maxRawEndFloat) maxRawEndFloat = rawFloat;
        }

        let finalEnd = maxClampedEnd;

        // Bridge 1-step decay micro-rest between consecutive onsets when note already covered >= 55% of IOI
        const hasNextOnset = k + 1 < orderedSteps.length;
        const gapSteps = capEnd - finalEnd;
        const ioiSteps = capEnd - startStep;
        if (
          hasNextOnset &&
          gapSteps === 1 &&
          ioiSteps >= 2 &&
          (grid === '1/16' || grid === 'triplets' || gapSteps * stepSec <= MICRO_REST_MAX_GAP_SEC)
        ) {
          const rawCoverage = (Math.min(capEnd, maxRawEndFloat) - startStep) / ioiSteps;
          if (rawCoverage >= MICRO_REST_MIN_COVERAGE_RATIO) {
            finalEnd = capEnd;
          }
        }

        const notes: QuantizedPitchNote[] = clusterSpans
          .map((s) => ({
            midiPitch: s.midiPitch,
            confidence: s.confidence,
            ...(s.detectedString !== undefined && s.detectedFret !== undefined
              ? { detectedString: s.detectedString, detectedFret: s.detectedFret }
              : {}),
          }))
          .sort((a, b) => a.midiPitch - b.midiPitch);

        const segQ = barStartQ + (startStep / stepsPerBar) * quartersPerBar;
        slots.push({
          step: startStep,
          durationSteps: Math.max(1, finalEnd - startStep),
          onsetSec: Math.max(0, quarterToTime(segQ)),
          notes,
        });
      }

      bars.push({
        barIndex: barIdx,
        grid,
        stepsPerBar,
        slots,
      });
      continue;
    }

    // Let notes ring mode: deduplicate same-pitch overlaps and split into non-overlapping tied slots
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
          if (cur.endStep > prev.endStep) {
            prev.endStep = cur.endStep;
            prev.tieToNextBar = cur.tieToNextBar;
          }
          continue;
        }
        if (prev.endStep > cur.startStep) {
          prev.endStep = cur.startStep;
          prev.tieToNextBar = false;
        }
        deduped.push(cur);
      }
      cleanSpans.push(...deduped);
    }

    const boundarySet = new Set<number>();
    for (const s of cleanSpans) {
      boundarySet.add(s.startStep);
      boundarySet.add(s.endStep);
    }
    const boundaries = Array.from(boundarySet).sort((a, b) => a - b);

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
            ...(s.detectedString !== undefined && s.detectedFret !== undefined
              ? { detectedString: s.detectedString, detectedFret: s.detectedFret }
              : {}),
          });
        }
      }

      if (activeNotes.length === 0) continue;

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

  attachChordsToQuantizedBars(bars, rawChords, timeToQuarter, quartersPerBar);

  return {
    bpm: effectiveBpm,
    meter,
    timingGrid: baseGrid,
    usedTempoDrift,
    bars,
  };
}
