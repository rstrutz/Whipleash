import type { MeterId } from '../draftDocument';
import {
  disambiguateRelativeMajorMinor,
  type DetectedKeySignature,
} from '../keySignature';
import { inferDetectedMeter } from '../quantizer';
import { applyNaturalTempoPrior } from './dsp';
import type { BeatEstimate, RawChordSpan, RawNoteCandidate } from './types';

/**
 * Pure-TS `PM2S` (Performance MIDI-to-Score, Liu et al. ISMIR 2022) feature encoder,
 * chunk planner, post-processors (`pm2s-hand`, `pm2s-timesig`, `pm2s-key`, `pm2s-beat`),
 * and deterministic tight-quota fallbacks.
 *
 * Matches `cheriell/PM2S` & `bulpara/piano-to-score-onnx`:
 * - Input tensor `feat` `[1, N, 531]` = 128 pitch one-hot + 401 onset-shift one-hot
 *   (`resolution = 0.01 s`, max `4.0 s`) + 1 raw duration (`max(0.01, dur)`) + 1 norm velocity (`vel / 127`).
 * - Notes are sorted by `(startSec asc, midiPitch asc)` before encoding.
 */

export const PM2S_FEATURE_DIM = 531;
export const PM2S_PITCH_BINS = 128;
export const PM2S_ONSET_RESOLUTION_SEC = 0.01;
export const PM2S_MAX_ONSET_SHIFT_SEC = 4.0;
export const PM2S_ONSET_BINS = 401; // int(4.0 / 0.01) + 1
export const PM2S_DEFAULT_CHUNK_NOTES = 500;
export const PM2S_CHUNK_OVERLAP_NOTES = 100;
export const PM2S_MIN_BPM = 40;
export const PM2S_BEAT_TOLERANCE_SEC = 0.07;

export type PianoHand = 'right' | 'left';

export interface EncodedPm2sSequence {
  readonly features: Float32Array; // [N * 531]
  readonly noteCount: number;
  /** Maps sorted PM2S position `i` -> original index in input `notes`. */
  readonly sortedToOriginal: Int32Array;
  /** Sorted note onset timestamps in seconds (length `N`). */
  readonly sortedOnsetsSec: Float64Array;
}

export interface Pm2sChunkPlan {
  readonly start: number;
  readonly end: number;
  readonly keepStart: number;
  readonly keepEnd: number;
}

/**
 * Exact port of `pm2s.models.utils.encode_note_sequence` + canonical `(onset, pitch)` sort.
 */
export function encodePm2sNoteSequence(notes: readonly RawNoteCandidate[]): EncodedPm2sSequence {
  const n = notes.length;
  if (n === 0) {
    return {
      features: new Float32Array(0),
      noteCount: 0,
      sortedToOriginal: new Int32Array(0),
      sortedOnsetsSec: new Float64Array(0),
    };
  }

  const order = Array.from({ length: n }, (_, i) => i);
  order.sort((ia, ib) => {
    const a = notes[ia];
    const b = notes[ib];
    if (a.startSec !== b.startSec) return a.startSec - b.startSec;
    return a.midiPitch - b.midiPitch;
  });

  const sortedToOriginal = Int32Array.from(order);
  const sortedOnsetsSec = new Float64Array(n);
  const features = new Float32Array(n * PM2S_FEATURE_DIM);

  for (let i = 0; i < n; i += 1) {
    const note = notes[order[i]];
    const onset = Number.isFinite(note.startSec) ? Math.max(0, note.startSec) : 0;
    const end = Number.isFinite(note.endSec) ? Math.max(onset, note.endSec) : onset;
    sortedOnsetsSec[i] = onset;

    const pitch = Math.max(0, Math.min(127, Math.round(note.midiPitch)));
    const dt =
      i === 0
        ? 0
        : Math.max(0, Math.min(PM2S_MAX_ONSET_SHIFT_SEC, onset - sortedOnsetsSec[i - 1]));
    const onsetBin = Math.max(
      0,
      Math.min(PM2S_ONSET_BINS - 1, Math.round(dt / PM2S_ONSET_RESOLUTION_SEC)),
    );
    const dur = Math.max(0.01, end - onset);
    const vel = Math.max(0, Math.min(127, note.velocity ?? 80)) / 127.0;

    const base = i * PM2S_FEATURE_DIM;
    features[base + pitch] = 1.0;
    features[base + PM2S_PITCH_BINS + onsetBin] = 1.0;
    features[base + PM2S_PITCH_BINS + PM2S_ONSET_BINS] = dur;
    features[base + PM2S_PITCH_BINS + PM2S_ONSET_BINS + 1] = vel;
  }

  return {
    features,
    noteCount: n,
    sortedToOriginal,
    sortedOnsetsSec,
  };
}

/**
 * Plans overlapping note-sequence chunks (`<= 500` notes with `100`-note overlap) matching
 * PM2S's training `max_length: 500` while keeping GRU memory bounded on dense piano pieces.
 */
export function planPm2sChunks(
  noteCount: number,
  maxLen = PM2S_DEFAULT_CHUNK_NOTES,
  overlap = PM2S_CHUNK_OVERLAP_NOTES,
): Pm2sChunkPlan[] {
  if (noteCount <= 0) return [];
  if (noteCount <= maxLen) {
    return [{ start: 0, end: noteCount, keepStart: 0, keepEnd: noteCount }];
  }

  const safeOverlap = Math.max(0, Math.min(Math.floor(maxLen / 2), overlap));
  const stride = Math.max(1, maxLen - safeOverlap);
  const plans: Pm2sChunkPlan[] = [];
  let start = 0;

  while (start < noteCount) {
    const end = Math.min(noteCount, start + maxLen);
    const isFirst = plans.length === 0;
    const isLast = end >= noteCount;
    const halfOv = Math.floor(safeOverlap / 2);

    const keepStart = isFirst ? 0 : start + halfOv;
    const keepEnd = isLast ? noteCount : end - halfOv;
    plans.push({ start, end, keepStart, keepEnd });

    if (isLast) break;
    start += stride;
  }

  return plans;
}

/**
 * Slices a contiguous `[chunk.start, chunk.end)` window out of a flat `[N * 531]` feature array.
 */
export function slicePm2sFeatures(
  features: Float32Array,
  startNote: number,
  endNote: number,
): Float32Array {
  return features.slice(startNote * PM2S_FEATURE_DIM, endNote * PM2S_FEATURE_DIM);
}

/**
 * Maps `pm2s-hand.onnx` per-note sigmoid probabilities (`[N]` in sorted order) back to original
 * note indices: `prob > 0.5` -> `'left'` (track 1), `prob <= 0.5` -> `'right'` (track 0).
 */
export function decodePm2sHandParts(
  handProbsSorted: Float32Array | readonly number[],
  sortedToOriginal: Int32Array,
): PianoHand[] {
  const n = sortedToOriginal.length;
  const hands: PianoHand[] = new Array(n).fill('right');
  for (let i = 0; i < n; i += 1) {
    const origIdx = sortedToOriginal[i];
    const p = i < handProbsSorted.length ? handProbsSorted[i] : 0;
    hands[origIdx] = p > 0.5 ? 'left' : 'right';
  }
  return hands;
}

/**
 * Deterministic pure-TS fallback hand assignment used ONLY under tight storage quota
 * or if `pm2s-hand.onnx` fails: splits around middle C (`C4 = 60`) with voice-proximity
 * hysteresis in the `G3..E4` (`55..64`) crossover zone so flowing melodies don't rapidly
 * ping-pong between Treble and Bass staves.
 */
export function assignPianoHandsFallback(notes: readonly RawNoteCandidate[]): PianoHand[] {
  const n = notes.length;
  if (n === 0) return [];

  const order = Array.from({ length: n }, (_, i) => i).sort((ia, ib) => {
    const a = notes[ia];
    const b = notes[ib];
    if (a.startSec !== b.startSec) return a.startSec - b.startSec;
    return a.midiPitch - b.midiPitch;
  });

  const hands: PianoHand[] = new Array(n).fill('right');
  let lastRightMidi = 67; // G4
  let lastLeftMidi = 48; // C3
  let lastRightSec = -10;
  let lastLeftSec = -10;

  let cursor = 0;
  while (cursor < n) {
    const anchorSec = notes[order[cursor]].startSec;
    const chordGroup: number[] = [order[cursor]];
    cursor += 1;
    while (cursor < n && notes[order[cursor]].startSec - anchorSec <= 0.03) {
      chordGroup.push(order[cursor]);
      cursor += 1;
    }

    // Sort simultaneous chord low-to-high
    chordGroup.sort((ia, ib) => notes[ia].midiPitch - notes[ib].midiPitch);

    for (const idx of chordGroup) {
      const pitch = Math.round(notes[idx].midiPitch);
      let hand: PianoHand;
      if (pitch <= 54) {
        hand = 'left';
      } else if (pitch >= 65) {
        hand = 'right';
      } else {
        // Crossover zone [55..64] (G3..E4): combine middle-C bias with recent voice proximity
        const rightRecent = anchorSec - lastRightSec <= 1.2;
        const leftRecent = anchorSec - lastLeftSec <= 1.2;
        const distRight = rightRecent ? Math.abs(pitch - lastRightMidi) : Math.abs(pitch - 64);
        const distLeft = leftRecent ? Math.abs(pitch - lastLeftMidi) : Math.abs(pitch - 55);
        // Gentle tie-break at middle C (60+ -> right, <60 -> left)
        const rightCost = distRight + (pitch < 60 ? 2.5 : 0);
        const leftCost = distLeft + (pitch >= 60 ? 2.5 : 0);
        hand = leftCost < rightCost ? 'left' : 'right';
      }

      hands[idx] = hand;
      if (hand === 'right') {
        lastRightMidi = pitch;
        lastRightSec = anchorSec;
      } else {
        lastLeftMidi = pitch;
        lastLeftSec = anchorSec;
      }
    }
  }

  return hands;
}

/**
 * Decodes `pm2s-timesig.onnx` binary probabilities (`0` = 4-based, `1` = 3-based) into
 * Whipleash's `MeterId` (`3/4 | 4/4 | 5/4 | 6/8 | 7/8 | 12/8`), honoring confident odd/compound
 * meters detected from symbolic beat/downbeat intervals before falling back to `3/4` vs `4/4`.
 */
export function decodePm2sTimeSignature(
  timesigProbs: Float32Array | readonly number[],
  beats?: BeatEstimate,
): MeterId {
  const beatMeter = beats ? inferDetectedMeter(beats) : '4/4';
  if (beatMeter === '5/4' || beatMeter === '7/8' || beatMeter === '12/8') {
    return beatMeter;
  }

  if (!timesigProbs || timesigProbs.length === 0) {
    return beatMeter;
  }

  let threeBasedCount = 0;
  for (let i = 0; i < timesigProbs.length; i += 1) {
    if (timesigProbs[i] > 0.5) threeBasedCount += 1;
  }

  const isThreeBased = threeBasedCount > timesigProbs.length / 2;
  if (!isThreeBased) {
    return '4/4';
  }

  if (beatMeter === '6/8') return '6/8';
  return '3/4';
}

/**
 * Decodes `pm2s-key.onnx` softmax probabilities (`[N * 12]` over `C, Db, D, Eb, E, F, F#, G, Ab, A, Bb, B`)
 * and disambiguates relative Major vs Minor using Krumhansl + `chords_lvc` tonic consensus while
 * strictly preserving `pm2s-key`'s accidental signature (`fifths` & `preferFlats`).
 */
export function decodePm2sKeySignature(
  keyProbsFlat: Float32Array | readonly number[],
  noteCount: number,
  notes: readonly RawNoteCandidate[],
  chords?: readonly RawChordSpan[],
): DetectedKeySignature | null {
  if (noteCount <= 0 || keyProbsFlat.length < noteCount * 12) return null;

  const meanProbs = new Float64Array(12);
  for (let i = 0; i < noteCount; i += 1) {
    const base = i * 12;
    for (let k = 0; k < 12; k += 1) {
      const v = keyProbsFlat[base + k];
      if (Number.isFinite(v)) {
        meanProbs[k] += v;
      }
    }
  }

  let bestIdx = 0;
  let bestProb = -1;
  for (let k = 0; k < 12; k += 1) {
    const avg = meanProbs[k] / noteCount;
    if (avg > bestProb) {
      bestProb = avg;
      bestIdx = k;
    }
  }

  return disambiguateRelativeMajorMinor(bestIdx, notes, chords, Math.max(0.5, bestProb));
}

function medianSorted(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : 0.5 * (sorted[mid - 1] + sorted[mid]);
}

function collapseCloseEvents(times: readonly number[], minGap: number): number[] {
  if (times.length <= 1) return [...times];

  const mins: number[] = [times[0]];
  for (let i = 1; i < times.length; i += 1) {
    if (Math.abs(times[i] - times[i - 1]) > minGap) {
      mins.push(times[i]);
    }
  }

  const maxsRev: number[] = [times[times.length - 1]];
  for (let i = times.length - 2; i >= 0; i -= 1) {
    if (Math.abs(times[i] - times[i + 1]) > minGap) {
      maxsRev.push(times[i]);
    }
  }
  maxsRev.reverse();

  const count = Math.min(mins.length, maxsRev.length);
  const merged: number[] = new Array(count);
  for (let i = 0; i < count; i += 1) {
    merged[i] = 0.5 * (mins[i] + maxsRev[i]);
  }
  return merged;
}

/**
 * Exact port of `pm2s.features.beat.RNNJointBeatProcessor.beat_complement_dp` to fill
 * missing beats across sustained chords or rests.
 */
export function complementPm2sBeatsDp(rawBeats: readonly number[], penalty = 1.0): number[] {
  if (rawBeats.length < 3) return [...rawBeats];

  // 1. Fill obvious 2x/3x/4x out-of-note gaps using local median IBI
  const wlen = 5;
  const ibis: number[] = [];
  for (let i = 0; i < rawBeats.length - 1; i += 1) {
    ibis.push(rawBeats[i + 1] - rawBeats[i]);
  }

  const filled: number[] = [];
  for (let i = 0; i < rawBeats.length - 1; i += 1) {
    filled.push(rawBeats[i]);
    const ibi = ibis[i];
    const nearSlice = ibis.slice(Math.max(0, i - wlen), Math.min(ibis.length, i + wlen + 1));
    const nearMed = medianSorted(nearSlice);
    if (nearMed > 1e-4) {
      for (const ratio of [2, 3, 4]) {
        if (Math.abs(ibi / nearMed - ratio) / ratio < 0.15) {
          for (let x = 1; x < ratio; x += 1) {
            filled.push(rawBeats[i] + (x * ibi) / ratio);
          }
          break;
        }
      }
    }
  }
  filled.push(rawBeats[rawBeats.length - 1]);
  filled.sort((a, b) => a - b);

  if (filled.length < 3) return filled;

  // 2. Dynamic programming smoothing (0..3 beat insertions per interval)
  let beatsDp: number[][] = [
    [filled[0], filled[1]],
    [filled[0], filled[1]],
    [filled[0], filled[1]],
    [filled[0], filled[1]],
  ];
  let objDp = [0, 0, 0, 0];

  for (let i = 2; i < filled.length; i += 1) {
    const nextBeatsDp: number[][] = new Array(4);
    const nextObjDp = [0, 0, 0, 0];

    for (let x = 0; x < 4; x += 1) {
      const ibi = Math.max(1e-4, (filled[i] - filled[i - 1]) / (x + 1));
      let bestPrev = 0;
      let bestObj = Infinity;

      for (let xp = 0; xp < 4; xp += 1) {
        const prevSeq = beatsDp[xp];
        const prevIbi = Math.max(1e-4, prevSeq[prevSeq.length - 1] - prevSeq[prevSeq.length - 2]);
        const o1 = Math.abs(Math.log(ibi / prevIbi));
        const o = objDp[xp] + o1 + penalty * x;
        if (o < bestObj) {
          bestObj = o;
          bestPrev = xp;
        }
      }

      const extended = [...beatsDp[bestPrev]];
      for (let k = 1; k <= x; k += 1) {
        extended.push(filled[i - 1] + ibi * k);
      }
      extended.push(filled[i]);
      nextBeatsDp[x] = extended;
      nextObjDp[x] = bestObj;
    }

    beatsDp = nextBeatsDp;
    objDp = nextObjDp;
  }

  let bestState = 0;
  for (let x = 1; x < 4; x += 1) {
    if (objDp[x] < objDp[bestState]) bestState = x;
  }
  return beatsDp[bestState];
}

/**
 * Exact port of `pm2s.features.beat.RNNJointBeatProcessor.pps` returning a Whipleash `BeatEstimate`.
 */
export function decodePm2sBeats(
  beatProbs: Float32Array | readonly number[],
  downbeatProbs: Float32Array | readonly number[],
  onsetsSec: Float64Array | readonly number[],
  options?: { probThresh?: number; penalty?: number },
): BeatEstimate {
  const n = Math.min(beatProbs.length, downbeatProbs.length, onsetsSec.length);
  if (n < 2) {
    return { beatsSec: [], downbeatsSec: [], estimatedBpm: null, confidence: 0 };
  }

  const probThresh = options?.probThresh ?? 0.5;
  const penalty = options?.penalty ?? 1.0;
  const wlenBeats = (60.0 / PM2S_MIN_BPM) * 4; // 6.0 s
  const wlenDownbeats = (60.0 / PM2S_MIN_BPM) * 8; // 12.0 s
  const minGap = PM2S_BEAT_TOLERANCE_SEC * 2; // 0.14 s

  const rawBeats: number[] = [];
  const rawDownbeats: number[] = [];
  let lb = 0;
  let rb = 0;
  let ldb = 0;
  let rdb = 0;
  let maxBeatProb = 0;

  for (let i = 0; i < n; i += 1) {
    const onset = onsetsSec[i];
    if (beatProbs[i] > maxBeatProb) maxBeatProb = beatProbs[i];

    while (lb < n && onsetsSec[lb] < onset - wlenBeats / 2) lb += 1;
    while (rb < n && onsetsSec[rb] < onset + wlenBeats / 2) rb += 1;
    while (ldb < n && onsetsSec[ldb] < onset - wlenDownbeats / 2) ldb += 1;
    while (rdb < n && onsetsSec[rdb] < onset + wlenDownbeats / 2) rdb += 1;

    let localMaxBeat = 0;
    for (let k = lb; k < rb; k += 1) {
      if (beatProbs[k] > localMaxBeat) localMaxBeat = beatProbs[k];
    }
    let localMaxDb = 0;
    for (let k = ldb; k < rdb; k += 1) {
      if (downbeatProbs[k] > localMaxDb) localMaxDb = downbeatProbs[k];
    }

    if (localMaxBeat > 0.15 && beatProbs[i] > localMaxBeat * probThresh) {
      rawBeats.push(onset);
    }
    if (localMaxDb > 0.15 && downbeatProbs[i] > localMaxDb * probThresh) {
      rawDownbeats.push(onset);
    }
  }

  if (rawBeats.length < 2) {
    return { beatsSec: rawBeats, downbeatsSec: rawDownbeats, estimatedBpm: null, confidence: 0 };
  }

  let beats = collapseCloseEvents(rawBeats, minGap);
  const downbeats = collapseCloseEvents(rawDownbeats, minGap);

  // Merge any downbeats missing from beats
  if (downbeats.length > 0 && beats.length > 0) {
    const toMerge: number[] = [];
    for (const db of downbeats) {
      let minDist = Infinity;
      for (const b of beats) {
        const d = Math.abs(b - db);
        if (d < minDist) minDist = d;
      }
      if (minDist > minGap) {
        toMerge.push(db);
      }
    }
    if (toMerge.length > 0) {
      beats = [...beats, ...toMerge].sort((a, b) => a - b);
    }
  }

  beats = complementPm2sBeatsDp(beats, penalty);

  const ibis: number[] = [];
  for (let i = 1; i < beats.length; i += 1) {
    const d = beats[i] - beats[i - 1];
    if (d >= 0.18 && d <= 2.2) ibis.push(d);
  }
  const medIbi = medianSorted(ibis);
  const estimatedBpm =
    medIbi > 0 ? Math.max(30, Math.min(300, Math.round(60 / medIbi))) : null;

  // Derive confidence from IBI consistency and peak beat probability
  let consistency = 0;
  if (medIbi > 0 && ibis.length >= 2) {
    let withinTol = 0;
    for (const d of ibis) {
      if (Math.abs(d - medIbi) / medIbi <= 0.18) withinTol += 1;
    }
    consistency = withinTol / ibis.length;
  }
  const rawConf =
    beats.length >= 4 && estimatedBpm !== null
      ? Math.max(0, Math.min(1, 0.55 * maxBeatProb + 0.45 * consistency))
      : 0;

  return applyNaturalTempoPrior({
    beatsSec: beats.map((b) => Math.round(b * 10000) / 10000),
    downbeatsSec: downbeats.map((d) => Math.round(d * 10000) / 10000),
    estimatedBpm,
    confidence: Math.round(rawConf * 1000) / 1000,
  });
}
