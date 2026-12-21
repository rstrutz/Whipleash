import { radix2FftInPlace } from './stemDsp';
import type { RawNoteCandidate } from './types';

/**
 * Pure-TS `Transkun v2` DSP & Semi-CRF Viterbi decoder (exact upstream parity with
 * `TuesdayCrowd/transkun-onnx` `DECODE_SPEC.md` & `Yujia-Yan/Skipping-The-Frame-Level` v2.0.1).
 *
 * Pipeline:
 * 1. `44.1 kHz` mono audio -> `16 s` segments (`8 s` hop, `8 s` zero-pad on both ends)
 * 2. Exact `makeFrame` (win=4096, hop=1024) -> unbiased framed-tensor gain normalization
 *    -> 6 analysis windows (Hann + 5 learned Gaussians) -> ortho `rfft` power -> 229 mel bins
 *    -> log-norm -> `featuresBatch [1, T, 229, 6]`
 * 3. `transkun.onnx` -> `S [T, T, 90]`, `ctx [90, T, 256]`
 * 4. Exact `SemiCrfViterbi` backward DP + backtracking (`forcedStartPos` carry across segments)
 * 5. Gather `[ctx_a, ctx_b, ctx_a * ctx_b]` (`[N, 768]`) -> `transkun-heads.onnx`
 *    -> `velLogits [N, 128]` (argmax) + `ofRaw [N, 4]` (ContinuousBernoulli sub-frame offset + presence)
 * 6. Segment merge, overlap resolution, and CC64 sustain-pedal duration capture (`sustainedEndSec`).
 */

export const TRANSKUN_SAMPLE_RATE = 44100;
export const TRANSKUN_WINDOW_SIZE = 4096;
export const TRANSKUN_HOP_SIZE = 1024;
export const TRANSKUN_N_MELS = 229;
export const TRANSKUN_N_WINDOWS = 6;
export const TRANSKUN_RFFT_BINS = 2049;
export const TRANSKUN_EPS = 1e-5;
export const TRANSKUN_CTX_DIM = 256;
export const TRANSKUN_ATTR_DIM = 768;
export const TRANSKUN_VELOCITY_CLASSES = 128;
export const TRANSKUN_SEG_SEC = 16.0;
export const TRANSKUN_HOP_SEC = 8.0;
export const TRANSKUN_N_SYMBOLS = 90;
export const TRANSKUN_SUSTAIN_SYMBOL = -64;
export const TRANSKUN_SOFT_SYMBOL = -67;
export const TRANSKUN_MIN_MIDI = 21; // A0
export const TRANSKUN_MAX_MIDI = 108; // C8

/** Canonical 90-track symbol map: `[-64 (CC64 sustain), -67 (CC67 soft), 21..108 (88 piano keys)]`. */
export const TRANSKUN_SYMBOLS: readonly number[] = Object.freeze([
  TRANSKUN_SUSTAIN_SYMBOL,
  TRANSKUN_SOFT_SYMBOL,
  ...Array.from({ length: 88 }, (_, i) => TRANSKUN_MIN_MIDI + i),
]);

export const TRANSKUN_FRAME_DUR_SEC = TRANSKUN_HOP_SIZE / TRANSKUN_SAMPLE_RATE;
export const TRANSKUN_PAD_SEC = TRANSKUN_SEG_SEC - TRANSKUN_HOP_SEC; // 8.0s
export const TRANSKUN_PAD_SAMPLES = Math.ceil(TRANSKUN_PAD_SEC * TRANSKUN_SAMPLE_RATE); // 352,800
export const TRANSKUN_START_FRAME_IDX = Math.floor(
  (TRANSKUN_PAD_SEC * TRANSKUN_SAMPLE_RATE) / TRANSKUN_HOP_SIZE,
); // 344
export const TRANSKUN_STEP_SAMPLES =
  Math.ceil((TRANSKUN_HOP_SEC * TRANSKUN_SAMPLE_RATE) / TRANSKUN_HOP_SIZE) * TRANSKUN_HOP_SIZE; // 353,280
export const TRANSKUN_STEP_FRAMES = TRANSKUN_STEP_SAMPLES / TRANSKUN_HOP_SIZE; // 345
export const TRANSKUN_SEG_SAMPLES = Math.ceil(TRANSKUN_SEG_SEC * TRANSKUN_SAMPLE_RATE); // 705,600
export const TRANSKUN_LAST_FRAME_IDX = Math.round(TRANSKUN_SEG_SAMPLES / TRANSKUN_HOP_SIZE); // 689

/** Soft sub-threshold skip bias used strictly to surface borderline quiet notes when Stage 3 sensitivity > 50%. */
export const TRANSKUN_SOFT_SKIP_BIAS = -1.2;

export interface TranskunMelRanges {
  readonly first: Int32Array;
  readonly last: Int32Array;
}

export interface TranskunBuffersData {
  readonly freq2mels: Float32Array; // [2049 * 229] row-major
  readonly windows: Float32Array; // [6 * 4096] row-major
  readonly melRanges: TranskunMelRanges;
}

export interface SemiCrfInterval {
  readonly begin: number;
  readonly end: number;
  /** Raw Semi-CRF pairwise score `S[end, begin, track]`. */
  readonly score: number;
}

export interface TranskunRawEvent {
  pitch: number; // -64, -67, or 21..108
  startSec: number;
  endSec: number;
  hasOnset: boolean;
  hasOffset: boolean;
  velocity: number; // 1..127
  crfScore: number;
}

export interface TranskunPedalSpan {
  startSec: number;
  endSec: number;
}

/**
 * Precomputes the contiguous non-zero `rfft` bin span `[first[m], last[m]]` for each of the
 * 229 triangular mel filters (exact algebraic identity, ~100x faster than dense matmul).
 */
export function precomputeTranskunMelRanges(freq2mels: Float32Array): TranskunMelRanges {
  const first = new Int32Array(TRANSKUN_N_MELS);
  const last = new Int32Array(TRANSKUN_N_MELS);

  for (let m = 0; m < TRANSKUN_N_MELS; m += 1) {
    let f = -1;
    let l = -1;
    for (let k = 0; k < TRANSKUN_RFFT_BINS; k += 1) {
      if (freq2mels[k * TRANSKUN_N_MELS + m] !== 0) {
        if (f < 0) f = k;
        l = k;
      }
    }
    first[m] = f < 0 ? 0 : f;
    last[m] = l < 0 ? -1 : l;
  }

  return { first, last };
}

export function createTranskunBuffers(
  freq2melsBuffer: ArrayBuffer,
  windowsBuffer: ArrayBuffer,
): TranskunBuffersData {
  const expectedMelBytes = TRANSKUN_RFFT_BINS * TRANSKUN_N_MELS * 4;
  const expectedWinBytes = TRANSKUN_N_WINDOWS * TRANSKUN_WINDOW_SIZE * 4;
  if (freq2melsBuffer.byteLength !== expectedMelBytes) {
    throw new Error(
      `Invalid transkun freq2mels buffer length: ${freq2melsBuffer.byteLength} !== ${expectedMelBytes}`,
    );
  }
  if (windowsBuffer.byteLength !== expectedWinBytes) {
    throw new Error(
      `Invalid transkun windows buffer length: ${windowsBuffer.byteLength} !== ${expectedWinBytes}`,
    );
  }
  const freq2mels = new Float32Array(freq2melsBuffer);
  const windows = new Float32Array(windowsBuffer);
  return {
    freq2mels,
    windows,
    melRanges: precomputeTranskunMelRanges(freq2mels),
  };
}

/**
 * Computes exact `Transkun v2` `featuresBatch [1, nFrame, 229, 6]` from a mono 44.1 kHz segment.
 * Matches `TranskunMelFrontEnd.Compute` & PyTorch `makeFrame` -> unbiased gain norm -> 6-window ortho rfft -> mel -> log-norm.
 */
export function computeTranskunMelFeatures(
  audio: Float32Array,
  buffers: TranskunBuffersData,
): { data: Float32Array; nFrames: number } {
  const n = audio.length;
  const win = TRANSKUN_WINDOW_SIZE;
  const hop = TRANSKUN_HOP_SIZE;
  const nMels = TRANSKUN_N_MELS;
  const nWindows = TRANSKUN_N_WINDOWS;
  const rfftBins = TRANSKUN_RFFT_BINS;
  const eps = TRANSKUN_EPS;
  const logEps = Math.log(eps);
  const invNegLogEps = 1.0 / -logEps;
  const orthoSq = 1.0 / win;

  const nFrames = Math.ceil(n / hop) + 1;
  const lPad = win >> 1;
  const rPad = Math.max(0, (nFrames - 1) * hop + lPad - n);
  const padded = new Float64Array(lPad + n + rPad);
  for (let i = 0; i < n; i += 1) {
    padded[lPad + i] = audio[i];
  }

  // Exact per-segment gain normalization over all framed samples (unbiased torch.std)
  const count = nFrames * win;
  let sum = 0.0;
  for (let f = 0; f < nFrames; f += 1) {
    const base = f * hop;
    for (let j = 0; j < win; j += 1) {
      sum += padded[base + j];
    }
  }
  const mean = sum / count;

  let sqSum = 0.0;
  for (let f = 0; f < nFrames; f += 1) {
    const base = f * hop;
    for (let j = 0; j < win; j += 1) {
      const d = padded[base + j] - mean;
      sqSum += d * d;
    }
  }
  const std = count > 1 ? Math.sqrt(sqSum / (count - 1)) : 0;
  const invStd = 1.0 / (std + 1e-8);

  const features = new Float32Array(nFrames * nMels * nWindows);
  const re = new Float32Array(win);
  const im = new Float32Array(win);
  const power = new Float64Array(rfftBins);
  const freq2mels = buffers.freq2mels;
  const windows = buffers.windows;
  const melFirst = buffers.melRanges.first;
  const melLast = buffers.melRanges.last;

  for (let f = 0; f < nFrames; f += 1) {
    const base = f * hop;
    const fOutBase = f * nMels * nWindows;

    for (let w = 0; w < nWindows; w += 1) {
      const winBase = w * win;
      for (let j = 0; j < win; j += 1) {
        re[j] = (padded[base + j] - mean) * invStd * windows[winBase + j];
        im[j] = 0;
      }

      radix2FftInPlace(re, im);

      for (let k = 0; k < rfftBins; k += 1) {
        const rv = re[k];
        const iv = im[k];
        power[k] = (rv * rv + iv * iv) * orthoSq;
      }

      for (let m = 0; m < nMels; m += 1) {
        let acc = 0.0;
        const kEnd = melLast[m];
        for (let k = melFirst[m]; k <= kEnd; k += 1) {
          acc += power[k] * freq2mels[k * nMels + m];
        }
        features[fOutBase + m * nWindows + w] = (Math.log(acc + eps) - logEps) * invNegLogEps;
      }
    }
  }

  return { data: features, nFrames };
}

/**
 * Exact Semi-CRF Viterbi backward DP + backtracking (`SemiCrfViterbi.Decode` / `viterbiBackward`).
 * `score` is flat `[T, T, nBatch]` row-major where `S[e, b, k] = score[(e * T + b) * nBatch + k]`.
 *
 * `skipScore` defaults to `0.0` (exact upstream Transkun v2). Passing a negative `skipScore`
 * (e.g. `-1.2`) runs a permissive pass strictly to discover borderline quiet note candidates for
 * Stage 3 `Note sensitivity > 50%` without affecting the primary upstream decode.
 */
export function decodeSemiCrfViterbi(
  score: Float32Array,
  t: number,
  nBatch: number,
  forcedStartPos?: readonly number[] | Int32Array | null,
  skipScore = 0,
): SemiCrfInterval[][] {
  if (t <= 0 || nBatch <= 0) {
    return Array.from({ length: Math.max(0, nBatch) }, () => []);
  }
  const expected = t * t * nBatch;
  if (score.length !== expected) {
    throw new Error(`Semi-CRF score length ${score.length} !== expected ${expected} ([${t},${t},${nBatch}])`);
  }

  const q = new Float32Array(t * nBatch);
  const ptr = new Int32Array(Math.max(0, (t - 1) * nBatch));

  const lastRowBase = (t - 1) * t * nBatch;
  const lastQBase = (t - 1) * nBatch;
  for (let k = 0; k < nBatch; k += 1) {
    const diag = score[lastRowBase + (t - 1) * nBatch + k];
    q[lastQBase + k] = diag > skipScore ? diag - skipScore : 0;
  }

  for (let i = 1; i < t; i += 1) {
    const begin = t - i - 1;
    const ptrRowBase = (i - 1) * nBatch;
    const nextQBase = (t - i) * nBatch;
    const curQBase = begin * nBatch;

    for (let k = 0; k < nBatch; k += 1) {
      let best = q[nextQBase + k];
      let sel = 0;
      const colOff = begin * nBatch + k;

      for (let e = t - i; e < t; e += 1) {
        const sVal = score[e * t * nBatch + colOff] - skipScore;
        const cand = q[e * nBatch + k] + sVal;
        if (cand > best) {
          best = cand;
          sel = e - (t - i) + 1;
        }
      }

      ptr[ptrRowBase + k] = sel - 1;
      const diag = score[(begin * t + begin) * nBatch + k];
      q[curQBase + k] = best + (diag > skipScore ? diag - skipScore : 0);
    }
  }

  const result: SemiCrfInterval[][] = new Array(nBatch);
  for (let k = 0; k < nBatch; k += 1) {
    let j = forcedStartPos ? Math.max(0, Math.min(t - 1, forcedStartPos[k] ?? 0)) : 0;
    const intervals: SemiCrfInterval[] = [];

    while (j < t - 1) {
      const curSel = ptr[(t - j - 2) * nBatch + k];
      const diag = score[(j * t + j) * nBatch + k];
      if (diag > skipScore) {
        intervals.push({ begin: j, end: j, score: diag });
      }
      if (curSel < 0) {
        j += 1;
      } else {
        const e = curSel + j + 1;
        const ivScore = score[(e * t + j) * nBatch + k];
        intervals.push({ begin: j, end: e, score: ivScore });
        j = e;
      }
    }

    const lastDiag = score[((t - 1) * t + (t - 1)) * nBatch + k];
    if (lastDiag > skipScore) {
      intervals.push({ begin: t - 1, end: t - 1, score: lastDiag });
    }

    result[k] = intervals;
  }

  return result;
}

/**
 * Gathers `[ctx_a, ctx_b, ctx_a * ctx_b]` (`[N, 768]`) across all tracks in canonical order
 * for `transkun-heads.onnx`. `ctx` has shape `[90, T, 256]`.
 */
export function gatherTranskunIntervalAttrs(
  intervalsByTrack: readonly (readonly SemiCrfInterval[])[],
  ctx: Float32Array,
  t: number,
): { attr: Float32Array; count: number } {
  let count = 0;
  for (let track = 0; track < intervalsByTrack.length; track += 1) {
    count += intervalsByTrack[track].length;
  }
  if (count === 0) {
    return { attr: new Float32Array(0), count: 0 };
  }

  const attr = new Float32Array(count * TRANSKUN_ATTR_DIM);
  const dDim = TRANSKUN_CTX_DIM;
  let row = 0;

  for (let track = 0; track < intervalsByTrack.length; track += 1) {
    const list = intervalsByTrack[track];
    const trackBase = track * t * dDim;
    for (let idx = 0; idx < list.length; idx += 1) {
      const iv = list[idx];
      const baseA = trackBase + iv.begin * dDim;
      const baseB = trackBase + iv.end * dDim;
      const outBase = row * TRANSKUN_ATTR_DIM;

      for (let d = 0; d < dDim; d += 1) {
        const a = ctx[baseA + d];
        const b = ctx[baseB + d];
        attr[outBase + d] = a;
        attr[outBase + dDim + d] = b;
        attr[outBase + 2 * dDim + d] = a * b;
      }
      row += 1;
    }
  }

  return { attr, count };
}

/**
 * Exact `Transkun` sub-frame timing offset: mean of `ContinuousBernoulli(logits)` recentered
 * into `[-0.5, 0.5]` frames (with Taylor expansion near `p = 0.5` matching PyTorch).
 */
export function continuousBernoulliMeanOffset(logit: number): number {
  const p = 1.0 / (1.0 + Math.exp(-logit));
  let mean: number;
  if (p < 0.499 || p > 0.501) {
    // ln((1 - p) / p) === -logit identically, avoiding log(0) underflow for |logit| > 36
    mean = p / (2.0 * p - 1.0) - 1.0 / logit;
  } else {
    const x = p - 0.5;
    mean = 0.5 + (1.0 / 3.0 + (16.0 / 45.0) * x * x) * x;
  }
  const shifted = (mean - 0.5) / 0.99;
  return Math.max(-0.5, Math.min(0.5, shifted));
}

function argMaxRange(arr: Float32Array, offset: number, length: number): number {
  let bestIdx = 0;
  let bestVal = arr[offset];
  for (let i = 1; i < length; i += 1) {
    const v = arr[offset + i];
    if (v > bestVal) {
      bestVal = v;
      bestIdx = i;
    }
  }
  return bestIdx;
}

function compareTranskunEvents(a: TranskunRawEvent, b: TranskunRawEvent): number {
  if (a.startSec !== b.startSec) return a.startSec - b.startSec;
  if (a.endSec !== b.endSec) return a.endSec - b.endSec;
  return a.pitch - b.pitch;
}

/**
 * Converts one segment's decoded intervals + `transkun-heads.onnx` outputs into real-time
 * `TranskunRawEvent`s and updates `startPos` (`forcedStartPos` carry) in place when `updateStartPos` is true.
 */
export function buildTranskunSegmentEvents(options: {
  intervalsByTrack: readonly (readonly SemiCrfInterval[])[];
  velLogits: Float32Array;
  ofRaw: Float32Array;
  beginTimeSec: number;
  startPos?: Int32Array;
  updateStartPos?: boolean;
}): TranskunRawEvent[] {
  const {
    intervalsByTrack,
    velLogits,
    ofRaw,
    beginTimeSec,
    startPos,
    updateStartPos = true,
  } = options;
  const events: TranskunRawEvent[] = [];
  let cursor = 0;

  for (let track = 0; track < TRANSKUN_N_SYMBOLS; track += 1) {
    const pitch = TRANSKUN_SYMBOLS[track];
    const list = intervalsByTrack[track] ?? [];
    let lastEnd = 0.0;
    let lastClosedEnd = 0;

    for (let i = 0; i < list.length; i += 1) {
      const iv = list[i];
      const rawVel =
        velLogits.length >= (cursor + 1) * TRANSKUN_VELOCITY_CLASSES
          ? argMaxRange(velLogits, cursor * TRANSKUN_VELOCITY_CLASSES, TRANSKUN_VELOCITY_CLASSES)
          : 64;
      const velocity = Math.max(1, Math.min(127, rawVel));

      let of0 = 0;
      let of1 = 0;
      let presence0 = false;
      let presence1 = false;
      if (ofRaw.length >= (cursor + 1) * 4) {
        of0 = continuousBernoulliMeanOffset(ofRaw[cursor * 4 + 0]);
        of1 = continuousBernoulliMeanOffset(ofRaw[cursor * 4 + 1]);
        presence0 = ofRaw[cursor * 4 + 2] > 0;
        presence1 = ofRaw[cursor * 4 + 3] > 0;
      }
      cursor += 1;

      let start = (iv.begin + of0) * TRANSKUN_FRAME_DUR_SEC;
      let end = (iv.end + of1) * TRANSKUN_FRAME_DUR_SEC;
      if (start < lastEnd) start = lastEnd;
      if (end < start + 1e-8) end = start + 1e-8;
      lastEnd = end;

      const hasOnset = iv.begin > 0 || presence0;
      const hasOffset = iv.end < TRANSKUN_LAST_FRAME_IDX || presence1;
      if (hasOffset) {
        lastClosedEnd = iv.end;
      }

      const shiftedStart = Math.max(start + beginTimeSec, 0.0);
      const shiftedEnd = Math.max(end + beginTimeSec, shiftedStart);
      events.push({
        pitch,
        startSec: shiftedStart,
        endSec: shiftedEnd,
        hasOnset,
        hasOffset,
        velocity,
        crfScore: iv.score,
      });
    }

    if (updateStartPos && startPos) {
      startPos[track] = Math.max(lastClosedEnd - TRANSKUN_STEP_FRAMES, 0);
    }
  }

  events.sort(compareTranskunEvents);
  return events;
}

/**
 * Exact `Transkun` cross-segment event merge:
 * - overlap + new onset -> replaces previous segment's boundary note
 * - overlap + no onset -> extends previous note's end & offset flag (stitches long held notes)
 * - no overlap + onset -> appends new note
 * - no overlap + no onset -> drops orphan tail
 */
export function mergeTranskunSegmentEvents(
  segmentEvents: readonly TranskunRawEvent[],
  eventsByPitch: Map<number, TranskunRawEvent[]>,
): void {
  for (const ev of segmentEvents) {
    let list = eventsByPitch.get(ev.pitch);
    if (!list) {
      list = [];
      eventsByPitch.set(ev.pitch, list);
    }

    if (list.length > 0 && ev.startSec < list[list.length - 1].endSec) {
      const prev = list[list.length - 1];
      if (ev.hasOnset) {
        list[list.length - 1] = { ...ev };
      } else {
        prev.endSec = Math.max(ev.endSec, prev.endSec);
        prev.hasOffset = ev.hasOffset;
        prev.crfScore = Math.max(prev.crfScore, ev.crfScore);
      }
      continue;
    }

    if (ev.hasOnset) {
      list.push({ ...ev });
    }
  }
}

/**
 * Finalizes stitched per-pitch event lists at EOF (force-closes last note per track,
 * drops still-unclosed fragments, truncates hairline same-pitch overlaps).
 */
export function finalizeTranskunEvents(
  eventsByPitch: Map<number, TranskunRawEvent[]>,
  maxDurationSec: number,
): TranskunRawEvent[] {
  const all: TranskunRawEvent[] = [];
  for (const list of eventsByPitch.values()) {
    if (list.length > 0) {
      list[list.length - 1].hasOffset = true;
    }
    for (const ev of list) {
      if (ev.hasOffset) {
        all.push({
          ...ev,
          startSec: Math.max(0, Math.min(maxDurationSec, ev.startSec)),
          endSec: Math.max(0, Math.min(maxDurationSec, ev.endSec)),
        });
      }
    }
  }

  all.sort(compareTranskunEvents);
  const lastByPitch = new Map<number, TranskunRawEvent>();
  for (const ev of all) {
    const prev = lastByPitch.get(ev.pitch);
    if (prev && ev.startSec < prev.endSec) {
      prev.endSec = ev.startSec;
    }
    lastByPitch.set(ev.pitch, ev);
  }

  const kept = all.filter((e) => e.startSec < e.endSec);
  kept.sort(compareTranskunEvents);
  return kept;
}

/**
 * Maps a `Transkun` Semi-CRF interval score (`S[e, b, k]`) + velocity onto Whipleash's
 * calibrated `[0.15..0.99]` confidence scale:
 * - Primary upstream intervals (`score >= 0`): `[0.50 .. 0.99]` (100% pass at Stage 3 default 50%).
 * - Borderline soft intervals (`score in [-1.2, 0)`): `[0.16 .. 0.49]` (visible only when dragging
 *   Stage 3 `Note sensitivity` > 50% toward `More`, zero false notes at default 50%).
 */
export function mapTranskunScoreToConfidence(crfScore: number, velocity: number): number {
  const velNorm = Math.max(0, Math.min(1, velocity / 127));
  if (crfScore >= 0) {
    const margin = 1 - Math.exp(-crfScore / 3.0);
    const score = 0.5 + 0.44 * margin + 0.05 * velNorm;
    return Math.round(Math.max(0.5, Math.min(0.99, score)) * 1000) / 1000;
  }
  const softFrac = Math.max(0, Math.min(1, (crfScore - TRANSKUN_SOFT_SKIP_BIAS) / -TRANSKUN_SOFT_SKIP_BIAS));
  const score = 0.16 + 0.31 * softFrac + 0.02 * velNorm;
  return Math.round(Math.max(0.16, Math.min(0.49, score)) * 1000) / 1000;
}

/**
 * Converts finalized primary `TranskunRawEvent`s (plus optional non-overlapping soft candidates)
 * into Whipleash `RawNoteCandidate[]` with MIDI 21–108 pitches, velocities, and CC64 sustain pedal
 * release extensions (`sustainedEndSec`).
 */
export function buildTranskunNoteCandidates(
  primaryEvents: readonly TranskunRawEvent[],
  maxDurationSec: number,
  softEvents: readonly TranskunRawEvent[] = [],
): { notes: RawNoteCandidate[]; pedalSpans: TranskunPedalSpan[] } {
  const pedalSpans: TranskunPedalSpan[] = [];
  const rawNotes: Array<{
    pitch: number;
    startSec: number;
    endSec: number;
    velocity: number;
    confidence: number;
  }> = [];

  for (const ev of primaryEvents) {
    if (ev.pitch === TRANSKUN_SUSTAIN_SYMBOL) {
      if (ev.endSec > ev.startSec + 0.02) {
        pedalSpans.push({ startSec: ev.startSec, endSec: ev.endSec });
      }
      continue;
    }
    if (ev.pitch < TRANSKUN_MIN_MIDI || ev.pitch > TRANSKUN_MAX_MIDI) continue;
    rawNotes.push({
      pitch: ev.pitch,
      startSec: ev.startSec,
      endSec: ev.endSec,
      velocity: ev.velocity,
      confidence: mapTranskunScoreToConfidence(Math.max(0, ev.crfScore), ev.velocity),
    });
  }

  // Merge non-overlapping sub-threshold soft candidates strictly below 0.50 confidence
  if (softEvents.length > 0) {
    for (const ev of softEvents) {
      if (ev.pitch < TRANSKUN_MIN_MIDI || ev.pitch > TRANSKUN_MAX_MIDI) continue;
      if (ev.crfScore >= 0) continue;
      const overlapsPrimary = rawNotes.some(
        (p) =>
          p.pitch === ev.pitch &&
          ev.startSec < p.endSec + 0.025 &&
          ev.endSec > p.startSec - 0.025,
      );
      if (overlapsPrimary) continue;
      rawNotes.push({
        pitch: ev.pitch,
        startSec: ev.startSec,
        endSec: ev.endSec,
        velocity: ev.velocity,
        confidence: mapTranskunScoreToConfidence(ev.crfScore, ev.velocity),
      });
    }
  }

  rawNotes.sort((a, b) => a.startSec - b.startSec || a.pitch - b.pitch);
  pedalSpans.sort((a, b) => a.startSec - b.startSec);

  // Compute next same-pitch onset so sustain pedal never bleeds past a re-struck key
  const nextSamePitchStart = new Float64Array(rawNotes.length).fill(maxDurationSec);
  const lastIdxByPitch = new Map<number, number>();
  for (let i = rawNotes.length - 1; i >= 0; i -= 1) {
    const p = rawNotes[i].pitch;
    const nextIdx = lastIdxByPitch.get(p);
    if (nextIdx !== undefined) {
      nextSamePitchStart[i] = rawNotes[nextIdx].startSec;
    }
    lastIdxByPitch.set(p, i);
  }

  const notes: RawNoteCandidate[] = rawNotes.map((n, idx) => {
    let sustainedEnd = n.endSec;
    if (pedalSpans.length > 0) {
      for (let p = 0; p < pedalSpans.length; p += 1) {
        const span = pedalSpans[p];
        if (span.startSec - 0.03 <= n.endSec && n.endSec < span.endSec) {
          const capped = Math.min(
            span.endSec,
            nextSamePitchStart[idx],
            maxDurationSec,
            n.startSec + 6.0,
          );
          if (capped > sustainedEnd) {
            sustainedEnd = capped;
          }
          break;
        }
      }
    }

    return {
      startSec: n.startSec,
      endSec: n.endSec,
      midiPitch: n.pitch,
      confidence: n.confidence,
      velocity: n.velocity,
      ...(sustainedEnd > n.endSec + 0.015 ? { sustainedEndSec: sustainedEnd } : {}),
    };
  });

  return { notes, pedalSpans };
}

export interface TranskunSegmentPlan {
  readonly index: number;
  readonly paddedStartSample: number;
  readonly copyLen: number;
  readonly beginTimeSec: number;
}

/**
 * Plans exact `16 s / 8 s` padded segments over `[padSamples + audio.length + padSamples]`
 * matching `TranskunTranscriber.DecodeAllSegments`.
 */
export function planTranskunSegments(audioSampleCount: number): TranskunSegmentPlan[] {
  if (audioSampleCount <= 0) return [];
  const totalPadded = TRANSKUN_PAD_SAMPLES + audioSampleCount + TRANSKUN_PAD_SAMPLES;
  const plans: TranskunSegmentPlan[] = [];

  for (let i = 0; i < totalPadded; i += TRANSKUN_STEP_SAMPLES) {
    const copyLen = Math.min(TRANSKUN_SEG_SAMPLES, totalPadded - i);
    plans.push({
      index: plans.length,
      paddedStartSample: i,
      copyLen,
      beginTimeSec: i / TRANSKUN_SAMPLE_RATE - TRANSKUN_PAD_SEC,
    });
  }
  return plans;
}

/**
 * Fills a reusable `705,600`-sample segment buffer from `audio` using virtual `8 s` zero padding
 * on both ends (avoids allocating a giant padded copy of long clips).
 */
export function fillTranskunSegmentBuffer(
  audio: Float32Array,
  plan: TranskunSegmentPlan,
  outSegment: Float32Array,
): void {
  outSegment.fill(0);
  const segStartInAudio = plan.paddedStartSample - TRANSKUN_PAD_SAMPLES;
  const segEndInAudio = segStartInAudio + plan.copyLen;
  const srcStart = Math.max(0, segStartInAudio);
  const srcEnd = Math.min(audio.length, segEndInAudio);
  if (srcEnd <= srcStart) return;
  const dstOffset = srcStart - segStartInAudio;
  outSegment.set(audio.subarray(srcStart, srcEnd), dstOffset);
}
