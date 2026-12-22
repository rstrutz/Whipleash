import { calibrateOnsetConfidence, type RawNoteCandidate } from './types';

// ---------------------------------------------------------------------------
// GAME 1.0 Small (`aaatmy/game-small-onnx` / `openvpi/GAME` v1.0.3) constants
// ---------------------------------------------------------------------------

export const GAME_SAMPLE_RATE = 44_100;
export const GAME_TIMESTEP_SEC = 0.01;
export const GAME_CHUNK_SEC = 15.0;
export const GAME_OVERLAP_SEC = 2.0;
export const GAME_D3PM_NSTEPS = 8;
export const GAME_SEG_THRESHOLD = 0.2;
export const GAME_SEG_RADIUS = 2;
/**
 * 4 monotonic estimator presence thresholds probed on precomputed `x_est` features:
 * aligns GAME's validated `0.20` default cleanly above Whipleash's `0.50` (50%) slider
 * while letting musicians drag `Note sensitivity` toward `More` (0.08) or `Fewer` (0.40 / 0.65).
 */
export const GAME_EST_PROBE_THRESHOLDS = [0.08, 0.2, 0.4, 0.65] as const;
export const GAME_EST_PROBE_CONFIDENCES = [0.32, 0.56, 0.74, 0.9] as const;

export const VOCAL_MIN_MIDI = 36; // C2
export const VOCAL_MAX_MIDI = 96; // C7

export interface GameChunkPlan {
  readonly index: number;
  readonly startSample: number;
  readonly endSample: number;
  readonly startSec: number;
  readonly durationSec: number;
  readonly keepStartSec: number;
  readonly keepEndSec: number;
}

/**
 * Plans overlapping 15-second 44.1 kHz chunks for `GAME 1.0 Small` so segmenter runtime
 * stays linear across long vocal clips while boundary notes remain intact inside core windows.
 */
export function planGameChunks(
  totalSamples: number,
  chunkSec = GAME_CHUNK_SEC,
  overlapSec = GAME_OVERLAP_SEC,
  sampleRate = GAME_SAMPLE_RATE,
): GameChunkPlan[] {
  const safeTotal = Math.max(0, Math.trunc(totalSamples));
  if (safeTotal === 0) return [];

  const totalSec = safeTotal / sampleRate;
  const chunkSamples = Math.max(sampleRate, Math.round(chunkSec * sampleRate));
  const overlapSamples = Math.max(
    0,
    Math.min(Math.floor(chunkSamples / 3), Math.round(overlapSec * sampleRate)),
  );

  if (safeTotal <= chunkSamples || overlapSamples === 0) {
    return [
      {
        index: 0,
        startSample: 0,
        endSample: safeTotal,
        startSec: 0,
        durationSec: totalSec,
        keepStartSec: 0,
        keepEndSec: totalSec,
      },
    ];
  }

  const strideSamples = chunkSamples - overlapSamples;
  const halfOverlapSec = (overlapSamples / sampleRate) * 0.5;
  const plans: GameChunkPlan[] = [];
  let startSample = 0;

  while (startSample < safeTotal) {
    const endSample = Math.min(safeTotal, startSample + chunkSamples);
    const isFirst = plans.length === 0;
    const isLast = endSample >= safeTotal;
    const startSec = startSample / sampleRate;
    const endSec = endSample / sampleRate;
    const keepStartSec = isFirst ? 0 : startSec + halfOverlapSec;
    const keepEndSec = isLast ? totalSec : endSec - halfOverlapSec;

    plans.push({
      index: plans.length,
      startSample,
      endSample,
      startSec,
      durationSec: Math.max(0.01, (endSample - startSample) / sampleRate),
      keepStartSec,
      keepEndSec,
    });

    if (isLast) break;
    startSample += strideSamples;
  }

  return plans;
}

/**
 * Decodes one GAME chunk's `durations`, `maskN`, multi-threshold `presence` probes,
 * and MIDI `scores` into sorted monophonic `RawNoteCandidate[]`.
 */
export function decodeGameChunkRegions(params: {
  durations: ArrayLike<number>;
  maskN: ArrayLike<boolean | number>;
  probePresences: ReadonlyArray<ArrayLike<boolean | number>>;
  scores: ArrayLike<number>;
  chunkStartSec: number;
  chunkDurationSec: number;
  probeConfidences?: readonly number[];
}): RawNoteCandidate[] {
  const {
    durations,
    maskN,
    probePresences,
    scores,
    chunkStartSec,
    chunkDurationSec,
    probeConfidences = GAME_EST_PROBE_CONFIDENCES,
  } = params;

  const regionCount = Math.min(durations.length, maskN.length, scores.length);
  const notes: RawNoteCandidate[] = [];
  let cursorSec = 0;

  for (let i = 0; i < regionCount; i += 1) {
    if (!maskN[i]) break;
    const dur = Number(durations[i]);
    if (!Number.isFinite(dur) || dur <= 0) continue;

    const localStart = cursorSec;
    const localEnd = Math.min(chunkDurationSec, cursorSec + dur);
    cursorSec += dur;

    if (localEnd - localStart < 0.025) continue;

    let highestProbeIdx = -1;
    for (let p = 0; p < probePresences.length; p += 1) {
      if (probePresences[p][i]) {
        highestProbeIdx = p;
      }
    }
    if (highestProbeIdx < 0) continue;

    const rawMidi = Number(scores[i]);
    if (!Number.isFinite(rawMidi)) continue;
    const midiPitch = Math.round(rawMidi);
    if (midiPitch < VOCAL_MIN_MIDI || midiPitch > VOCAL_MAX_MIDI) continue;

    const confidence =
      probeConfidences[Math.min(highestProbeIdx, probeConfidences.length - 1)] ?? 0.56;

    notes.push({
      startSec: chunkStartSec + localStart,
      endSec: chunkStartSec + localEnd,
      midiPitch,
      confidence,
    });
  }

  return notes;
}

/**
 * Stitches overlapping GAME chunk detections cleanly along core `[keepStartSec, keepEndSec)`
 * boundaries, merging identical-pitch notes split right on a chunk midpoint.
 */
export function stitchGameChunkNotes(
  chunkNotes: ReadonlyArray<{ plan: GameChunkPlan; notes: readonly RawNoteCandidate[] }>,
  totalDurationSec: number,
): RawNoteCandidate[] {
  const kept: RawNoteCandidate[] = [];

  for (const { plan, notes } of chunkNotes) {
    for (const n of notes) {
      const mid = 0.5 * (n.startSec + n.endSec);
      const isLastChunk = Math.abs(plan.keepEndSec - totalDurationSec) < 1e-4;
      const inside =
        mid >= plan.keepStartSec - 1e-6 &&
        (isLastChunk ? mid <= plan.keepEndSec + 1e-6 : mid < plan.keepEndSec);
      if (!inside) continue;

      const startSec = Math.max(0, Math.min(totalDurationSec, n.startSec));
      const endSec = Math.max(startSec + 0.025, Math.min(totalDurationSec, n.endSec));
      kept.push({
        startSec,
        endSec,
        midiPitch: n.midiPitch,
        confidence: n.confidence,
      });
    }
  }

  kept.sort((a, b) => a.startSec - b.startSec || b.confidence - a.confidence);

  // Merge adjacent identical-pitch fragments caused by chunk overlap splits (gap <= 35 ms)
  const merged: RawNoteCandidate[] = [];
  for (const cur of kept) {
    const prev = merged[merged.length - 1];
    if (
      prev &&
      prev.midiPitch === cur.midiPitch &&
      cur.startSec - prev.endSec <= 0.035 &&
      cur.startSec >= prev.startSec
    ) {
      prev.endSec = Math.max(prev.endSec, cur.endSec);
      prev.confidence = Math.max(prev.confidence, cur.confidence);
      continue;
    }
    // Enforce strict monophonic non-overlap across stitched chunk boundaries
    if (prev && cur.startSec < prev.endSec) {
      prev.endSec = Math.max(prev.startSec + 0.025, cur.startSec);
    }
    merged.push(cur);
  }

  return merged;
}

// ---------------------------------------------------------------------------
// SwiftF0 (`lars76/swift-f0` v0.3.0, MIT) constants & exact DP segmentation
// ---------------------------------------------------------------------------

export const SWIFT_F0_SAMPLE_RATE = 16_000;
export const SWIFT_F0_HOP = 256;
export const SWIFT_F0_FRAME_PERIOD = SWIFT_F0_HOP / SWIFT_F0_SAMPLE_RATE; // 0.016s
export const SWIFT_F0_WINDOW_FRAMES = 1875; // 30.0s
export const SWIFT_F0_LEFT_FRAMES = 11;
export const SWIFT_F0_LOOKAHEAD_FRAMES = 10;
export const SWIFT_F0_SILENCE_PEAK = 1e-3;
export const SWIFT_F0_VOCAL_FMIN = 65.4; // C2
export const SWIFT_F0_VOCAL_FMAX = 1568.0; // G6
export const SWIFT_F0_DEFAULT_HOLD_MS = 80;
export const SWIFT_F0_MIN_NORMALIZE_PEAK = 1e-4;
export const SWIFT_F0_TARGET_PEAK = 0.85;
export const SWIFT_F0_CONFIDENCE_BASELINE = 0.55;

export interface SwiftF0WindowPlan {
  readonly startFrame: number;
  readonly endFrame: number;
  readonly leftFrame: number;
  readonly sampleStart: number;
  readonly sampleEnd: number;
  readonly keepOffset: number;
  readonly keepCount: number;
}

export interface SwiftF0PitchFrames {
  readonly timestamps: Float64Array;
  readonly pitchHz: Float64Array;
  readonly confidence: Float64Array;
  readonly loudnessDb: Float64Array;
}

/**
 * Resamples 44.1 kHz mono PCM to 16 kHz mono with a simple box lowpass anti-aliasing pre-filter.
 */
export function resample44100To16000(pcm44100: Float32Array): Float32Array {
  const len = pcm44100.length;
  if (len === 0) return new Float32Array(0);
  const ratio = 44100 / SWIFT_F0_SAMPLE_RATE; // 2.75625
  const outLen = Math.max(1, Math.round(len / ratio));
  const out = new Float32Array(outLen);

  for (let i = 0; i < outLen; i += 1) {
    const center = i * ratio;
    const lo = Math.max(0, Math.floor(center - 1));
    const hi = Math.min(len - 1, Math.ceil(center + 1));
    let sum = 0;
    let count = 0;
    for (let j = lo; j <= hi; j += 1) {
      sum += pcm44100[j];
      count += 1;
    }
    out[i] = count > 0 ? sum / count : 0;
  }
  return out;
}

/**
 * Mandatory SwiftF0 vocal input-level failure-preventer:
 * Peak-normalizes non-silent vocal PCM (`peak > 1e-4`) so `peak >= 0.5` (targeting `0.85`),
 * preventing quiet `-35 dBFS` singing from dropping below SwiftF0's silence gate while keeping
 * true digital silence strictly silent (`0`).
 */
export function peakNormalizeVocalPcm16k(pcm16k: Float32Array): {
  pcm: Float32Array;
  peakBefore: number;
  scaleApplied: number;
} {
  const len = pcm16k.length;
  if (len === 0) {
    return { pcm: new Float32Array(0), peakBefore: 0, scaleApplied: 1 };
  }

  let peak = 0;
  for (let i = 0; i < len; i += 1) {
    const a = Math.abs(pcm16k[i]);
    if (Number.isFinite(a) && a > peak) peak = a;
  }

  if (peak <= SWIFT_F0_MIN_NORMALIZE_PEAK) {
    return { pcm: new Float32Array(pcm16k), peakBefore: peak, scaleApplied: 1 };
  }

  let scale = 1;
  if (peak < 0.5) {
    scale = SWIFT_F0_TARGET_PEAK / peak;
  } else if (peak > 0.99) {
    scale = 0.95 / peak;
  }

  const out = new Float32Array(len);
  if (scale === 1) {
    out.set(pcm16k);
  } else {
    for (let i = 0; i < len; i += 1) {
      out[i] = pcm16k[i] * scale;
    }
  }
  return { pcm: out, peakBefore: peak, scaleApplied: scale };
}

/**
 * Exact `swift_f0/core.py` windowed inference planner (`WINDOW_FRAMES=1875`, `LEFT_FRAMES=11`, `LOOKAHEAD_FRAMES=10`).
 */
export function planSwiftF0Windows(totalSamples: number): SwiftF0WindowPlan[] {
  if (totalSamples <= 0) return [];
  const totalFrames = Math.max(1, Math.floor(totalSamples / SWIFT_F0_HOP));
  const plans: SwiftF0WindowPlan[] = [];

  for (let start = 0; start < totalFrames; start += SWIFT_F0_WINDOW_FRAMES) {
    const end = Math.min(start + SWIFT_F0_WINDOW_FRAMES, totalFrames);
    const left = Math.max(0, start - SWIFT_F0_LEFT_FRAMES);
    const sampleStart = left * SWIFT_F0_HOP;
    const sampleEnd =
      end < totalFrames
        ? Math.min(totalSamples, (end + SWIFT_F0_LOOKAHEAD_FRAMES) * SWIFT_F0_HOP)
        : totalSamples;

    plans.push({
      startFrame: start,
      endFrame: end,
      leftFrame: left,
      sampleStart,
      sampleEnd,
      keepOffset: start - left,
      keepCount: end - start,
    });
  }

  return plans;
}

/**
 * Exact `swift_f0/core.py` host-side silence gating (`SILENCE_PEAK = 1e-3`) and
 * 32 ms (512-sample) frame loudness in dB.
 */
export function computeSwiftF0WindowStats(
  windowPcm: Float32Array,
  rawPitch: ArrayLike<number>,
  rawConfidence: ArrayLike<number>,
): {
  pitchHz: Float64Array;
  confidence: Float64Array;
  loudnessDb: Float64Array;
} {
  const n = Math.min(rawPitch.length, rawConfidence.length);
  const pitchHz = new Float64Array(n);
  const confidence = new Float64Array(n);
  const loudnessDb = new Float64Array(n);
  const powers = new Float64Array(n);

  for (let f = 0; f < n; f += 1) {
    pitchHz[f] = Number(rawPitch[f]);
    const rawConf = Number(rawConfidence[f]);
    confidence[f] = Number.isFinite(rawConf) ? Math.max(0, Math.min(1, rawConf)) : 0;

    const start = windowPcm.length >= SWIFT_F0_HOP ? f * SWIFT_F0_HOP : 0;
    const end =
      windowPcm.length >= SWIFT_F0_HOP
        ? Math.min(windowPcm.length, start + SWIFT_F0_HOP)
        : windowPcm.length;

    let maxAbs = 0;
    let sqSum = 0;
    for (let i = start; i < end; i += 1) {
      const s = windowPcm[i];
      const a = Math.abs(s);
      if (a > maxAbs) maxAbs = a;
      sqSum += s * s;
    }

    if (maxAbs < SWIFT_F0_SILENCE_PEAK) {
      confidence[f] = 0;
    }
    powers[f] = sqSum;
  }

  for (let f = 0; f < n; f += 1) {
    const prevPow = f > 0 ? powers[f - 1] : 0;
    const rms = Math.sqrt((prevPow + powers[f]) / 512);
    loudnessDb[f] = 20 * Math.log10(Math.max(rms, 1e-7));
  }

  return { pitchHz, confidence, loudnessDb };
}

/**
 * Exact TypeScript port of `swift_f0/music.py` `segment_notes`:
 * Dynamic programming pitch-contour segmentation minimizing
 *   J = sum over notes [ beta + sum over frames (offpitch + unvoiced + quiet) ]
 * - Vibrato-resistant `pitchHoldMs` (~80 ms -> `beta = 5.0` frames)
 * - 64 ms (4-frame) 3 dB loudness-dip penalty splitting repeated same-pitch notes cleanly
 * - Maps per-note mean voicing confidence onto Stage 3 sensitivity (`0.50` default).
 */
export function segmentSwiftF0Notes(
  frames: SwiftF0PitchFrames,
  options?: {
    pitchHoldMs?: number;
    maxDurationSec?: number;
  },
): RawNoteCandidate[] {
  const holdMs = Math.max(0, options?.pitchHoldMs ?? SWIFT_F0_DEFAULT_HOLD_MS);
  const { timestamps, pitchHz, confidence, loudnessDb } = frames;
  const n = Math.min(timestamps.length, pitchHz.length, confidence.length, loudnessDb.length);
  if (n === 0) return [];

  const m = new Float64Array(n);
  const w = new Float64Array(n);
  const q = new Float64Array(n);
  const validCentsSet = new Set<number>();

  let anyValid = false;
  for (let t = 0; t < n; t += 1) {
    const p = pitchHz[t];
    const c = Number.isFinite(confidence[t]) ? Math.max(0, Math.min(1, confidence[t])) : 0;
    if (Number.isFinite(p) && p > 0) {
      anyValid = true;
      const semitone = 69.0 + 12.0 * Math.log2(p / 440.0);
      m[t] = semitone;
      w[t] = c;
      validCentsSet.add(Math.floor(semitone * 100 + 0.5) / 100);
    }
  }

  if (!anyValid || validCentsSet.size === 0) return [];

  const dipThresholdDb = 10 * Math.log10(2.0); // ~3.0103 dB
  const getSymLevel = (idx: number): number => {
    if (idx < 0) return loudnessDb[Math.min(n - 1, -1 - idx)];
    if (idx >= n) return loudnessDb[Math.max(0, 2 * n - 1 - idx)];
    return loudnessDb[idx];
  };

  for (let t = 0; t < n; t += 1) {
    const cc = Math.max(0.01, Math.min(0.99, w[t]));
    let leftMax = -Infinity;
    let rightMax = -Infinity;
    for (let d = 0; d <= 4; d += 1) {
      const lv = getSymLevel(t - d);
      const rv = getSymLevel(t + d);
      if (lv > leftMax) leftMax = lv;
      if (rv > rightMax) rightMax = rv;
    }
    const quietPenalty = Math.max(0, Math.min(leftMax, rightMax) - loudnessDb[t] - dipThresholdDb);
    q[t] = -Math.log(cc / (1.0 - cc)) + quietPenalty;
  }

  const mu = Float64Array.from(Array.from(validCentsSet).sort((a, b) => a - b));
  const numMu = mu.length;
  const beta = holdMs / 1000 / SWIFT_F0_FRAME_PERIOD;

  const vn = new Float64Array(numMu);
  vn.fill(Infinity);
  const noteStart = new Int32Array(numMu);
  const back = new Int32Array(n + 1);
  const kind = new Int32Array(n + 1);
  kind.fill(-1);

  let best = 0.0;
  for (let t = 0; t < n; t += 1) {
    const startCost = best + beta;
    const mt = m[t];
    const wt = w[t];
    const qt = q[t];

    let bestJ = 0;
    let bestVal = Infinity;

    for (let j = 0; j < numMu; j += 1) {
      let cur = vn[j];
      if (startCost < cur) {
        cur = startCost;
        noteStart[j] = t;
      }
      const diff = Math.abs(mu[j] - mt);
      const capped = diff < 2.0 ? diff : 2.0;
      cur += capped * wt + qt;
      vn[j] = cur;
      if (cur < bestVal) {
        bestVal = cur;
        bestJ = j;
      }
    }

    if (bestVal < best) {
      best = bestVal;
      back[t + 1] = noteStart[bestJ];
      kind[t + 1] = bestJ;
    } else {
      back[t + 1] = t;
    }
  }

  const rawOut: RawNoteCandidate[] = [];
  let b = n;
  while (b > 0) {
    const a = back[b];
    const k = kind[b];
    if (k >= 0) {
      const midiPitch = Math.round(mu[k]);
      if (midiPitch >= VOCAL_MIN_MIDI && midiPitch <= VOCAL_MAX_MIDI) {
        let confSum = 0;
        let confCount = 0;
        for (let t = a; t < b; t += 1) {
          if (w[t] > 0) {
            confSum += w[t];
            confCount += 1;
          }
        }
        const meanConf = confCount > 0 ? confSum / confCount : 0.5;
        const startSec = timestamps[a];
        const rawEnd = timestamps[b - 1] + SWIFT_F0_FRAME_PERIOD;
        const endSec =
          options?.maxDurationSec !== undefined
            ? Math.min(options.maxDurationSec, rawEnd)
            : rawEnd;
        if (endSec - startSec >= 0.03) {
          rawOut.push({
            startSec,
            endSec,
            midiPitch,
            confidence: calibrateOnsetConfidence(meanConf, SWIFT_F0_CONFIDENCE_BASELINE),
          });
        }
      }
    }
    b = a;
  }

  rawOut.reverse();
  return rawOut;
}
