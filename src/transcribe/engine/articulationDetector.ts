import type { NoteArticulation } from '../draftDocument';
import type { RawNoteCandidate } from './types';

/**
 * Conservative pure-TS guitar pitch-contour articulation detector (zero DOM, zero ML).
 *
 * Runs over solo or isolated mono guitar PCM (`22,050 Hz`) across detected note sustain spans
 * to identify unambiguous half-step / whole-step string bends (including bend-and-release)
 * and legato slides without false-triggering on vibrato, chords, or room noise.
 */

const HOP_SEC = 0.01; // 10 ms frame hop
const MIN_BEND_DURATION_SEC = 0.16;
const ATTACK_SKIP_SEC = 0.025;
const ANCHOR_END_SEC = 0.075;
const MAX_YIN_APERIODICITY = 0.18;
const MIN_FRAME_RMS_ABS = 0.01;
const MIN_FRAME_RMS_REL = 0.15;
const MIN_VALID_FRAME_RATIO = 0.55;
const MAX_ANCHOR_DRIFT_SEMITONES = 0.45;
const BEND_HALF_MIN_SEMITONES = 0.8;
const BEND_WHOLE_MIN_SEMITONES = 1.55;
const BEND_MAX_SEMITONES = 2.65;
const BEND_HALF_PLATEAU_FLOOR = 0.7;
const BEND_WHOLE_PLATEAU_FLOOR = 1.45;
const BEND_MIN_PLATEAU_FRAMES = 5; // >= 50 ms sustained elevation
const BEND_RELEASE_TAIL_FRAMES = 4; // >= 40 ms return near anchor
const BEND_RELEASE_TOLERANCE = 0.35;

const SLIDE_MIN_INTERVAL = 1;
const SLIDE_MAX_INTERVAL = 7;
const SLIDE_MIN_GAP_SEC = -0.02;
const SLIDE_MAX_GAP_SEC = 0.045;
const SLIDE_MIN_BOUNDARY_RMS_RATIO = 0.25;

function midiToHz(midi: number): number {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

function hzToMidi(hz: number): number {
  return 69 + 12 * Math.log2(hz / 440);
}

function medianOf(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 === 1 ? sorted[mid] : 0.5 * (sorted[mid - 1] + sorted[mid]);
}

function medianSmooth3(values: readonly number[]): number[] {
  if (values.length < 3) return [...values];
  const out = new Array<number>(values.length);
  out[0] = values[0];
  out[values.length - 1] = values[values.length - 1];
  for (let i = 1; i < values.length - 1; i += 1) {
    const a = values[i - 1];
    const b = values[i];
    const c = values[i + 1];
    out[i] = a <= b ? (b <= c ? b : a <= c ? c : a) : a <= c ? a : b <= c ? c : b;
  }
  return out;
}

function computeWindowRms(pcm: Float32Array, start: number, len: number): number {
  const s = Math.max(0, start);
  const e = Math.min(pcm.length, start + len);
  if (e <= s) return 0;
  let sq = 0;
  for (let i = s; i < e; i += 1) {
    const v = pcm[i];
    sq += v * v;
  }
  return Math.sqrt(sq / (e - s));
}

/**
 * Band-limited YIN CMNDF fundamental pitch estimator constrained to `[minHz, maxHz]`.
 * Returns `null` when signal lacks clear periodicity (`cmndfMin > MAX_YIN_APERIODICITY`).
 */
function estimateFramePitchYin(
  pcm: Float32Array,
  frameStart: number,
  sampleRate: number,
  minHz: number,
  maxHz: number,
): { hz: number; aperiodicity: number } | null {
  const tauMin = Math.max(2, Math.floor(sampleRate / Math.max(20, maxHz)));
  const tauMax = Math.max(tauMin + 2, Math.ceil(sampleRate / Math.max(20, minHz)));
  const winLen = Math.max(Math.round(sampleRate * 0.025), tauMax);
  if (frameStart < 0 || frameStart + winLen + tauMax >= pcm.length) {
    return null;
  }

  // Compute YIN squared difference d(tau) for tau = 1..tauMax
  const diff = new Float64Array(tauMax + 1);
  for (let tau = 1; tau <= tauMax; tau += 1) {
    let sum = 0;
    for (let j = 0; j < winLen; j += 1) {
      const delta = pcm[frameStart + j] - pcm[frameStart + j + tau];
      sum += delta * delta;
    }
    diff[tau] = sum;
  }

  // Cumulative mean normalized difference function (CMNDF)
  const cmndf = new Float64Array(tauMax + 1);
  cmndf[0] = 1;
  let runningSum = 0;
  for (let tau = 1; tau <= tauMax; tau += 1) {
    runningSum += diff[tau];
    cmndf[tau] = runningSum > 1e-12 ? (diff[tau] * tau) / runningSum : 1;
  }

  // Search strictly inside [tauMin, tauMax] for the lowest periodic valley
  let bestTau = -1;
  let bestVal = Infinity;
  for (let tau = tauMin; tau <= tauMax; tau += 1) {
    const v = cmndf[tau];
    if (v < bestVal) {
      bestVal = v;
      bestTau = tau;
    }
  }

  if (bestTau < 0 || bestVal > MAX_YIN_APERIODICITY) {
    return null;
  }

  // Parabolic interpolation around bestTau for sub-sample frequency precision
  let refinedTau = bestTau;
  if (bestTau > tauMin && bestTau < tauMax) {
    const y0 = cmndf[bestTau - 1];
    const y1 = cmndf[bestTau];
    const y2 = cmndf[bestTau + 1];
    const denom = y0 - 2 * y1 + y2;
    if (Math.abs(denom) > 1e-12) {
      const shift = Math.max(-0.5, Math.min(0.5, (0.5 * (y0 - y2)) / denom));
      refinedTau = bestTau + shift;
    }
  }

  if (refinedTau <= 0) return null;
  return { hz: sampleRate / refinedTau, aperiodicity: bestVal };
}

function countSimultaneousOverlaps(
  notes: readonly RawNoteCandidate[],
  targetIdx: number,
): number {
  const target = notes[targetIdx];
  const midStart = target.startSec + 0.02;
  const midEnd = Math.max(midStart + 0.01, target.endSec - 0.02);
  let overlaps = 0;
  for (let i = 0; i < notes.length; i += 1) {
    if (i === targetIdx) continue;
    const other = notes[i];
    if (other.startSec < midEnd && other.endSec > midStart) {
      overlaps += 1;
    }
  }
  return overlaps;
}

function detectBendOnNote(
  pcm: Float32Array,
  note: RawNoteCandidate,
  sampleRate: number,
): Pick<NoteArticulation, 'bendSemitones' | 'bendRelease'> | null {
  const dur = note.endSec - note.startSec;
  if (dur < MIN_BEND_DURATION_SEC) return null;

  const expectedMidi = Math.round(note.midiPitch);
  // Guitar playable range E2 (40) .. E6 (88)
  if (expectedMidi < 40 || expectedMidi > 88) return null;

  const minHz = midiToHz(expectedMidi - 1.5);
  const maxHz = midiToHz(expectedMidi + 3.5);
  const hopSamples = Math.max(64, Math.round(sampleRate * HOP_SEC));
  const startSample = Math.max(0, Math.round((note.startSec + ATTACK_SKIP_SEC) * sampleRate));
  const endSample = Math.min(pcm.length, Math.round((note.endSec - 0.015) * sampleRate));
  if (endSample <= startSample) return null;

  const rmsWin = Math.max(hopSamples * 2, Math.round(sampleRate * 0.025));
  let notePeakRms = 0;
  for (let s = startSample; s < endSample; s += hopSamples) {
    const r = computeWindowRms(pcm, s, rmsWin);
    if (r > notePeakRms) notePeakRms = r;
  }
  if (notePeakRms < MIN_FRAME_RMS_ABS) return null;

  const rmsGate = Math.max(MIN_FRAME_RMS_ABS, notePeakRms * MIN_FRAME_RMS_REL);
  const timesSec: number[] = [];
  const deviations: number[] = [];
  let totalChecked = 0;

  for (let s = startSample; s < endSample; s += hopSamples) {
    const r = computeWindowRms(pcm, s, rmsWin);
    if (r < rmsGate) continue;
    totalChecked += 1;
    const est = estimateFramePitchYin(pcm, s, sampleRate, minHz, maxHz);
    if (!est) continue;
    timesSec.push(s / sampleRate - note.startSec);
    deviations.push(hzToMidi(est.hz) - expectedMidi);
  }

  if (totalChecked < 8 || deviations.length < 8) return null;
  if (deviations.length / totalChecked < MIN_VALID_FRAME_RATIO) return null;

  const smoothed = medianSmooth3(deviations);

  // Anchor pitch from early settled frames [25 ms .. 75 ms] (or first 3 valid frames)
  const anchorVals: number[] = [];
  for (let i = 0; i < timesSec.length; i += 1) {
    if (timesSec[i] <= ANCHOR_END_SEC) {
      anchorVals.push(smoothed[i]);
    }
  }
  if (anchorVals.length < 2) {
    anchorVals.push(...smoothed.slice(0, Math.min(3, smoothed.length)));
  }
  const d0 = medianOf(anchorVals);
  if (Math.abs(d0) > MAX_ANCHOR_DRIFT_SEMITONES) {
    return null;
  }

  // Relative pitch curve above anchor
  const rel = smoothed.map((v) => v - d0);
  let peakVal = -Infinity;
  let peakIdx = -1;
  for (let i = 0; i < rel.length; i += 1) {
    if (rel[i] > peakVal) {
      peakVal = rel[i];
      peakIdx = i;
    }
  }

  if (peakVal < BEND_HALF_MIN_SEMITONES || peakVal > BEND_MAX_SEMITONES || peakIdx < 2) {
    return null;
  }

  // Reject vibrato: count repeated upward crossings past +0.35 semitones
  let upCrossings = 0;
  let aboveMid = false;
  for (let i = 0; i < rel.length; i += 1) {
    if (!aboveMid && rel[i] >= 0.35) {
      aboveMid = true;
      upCrossings += 1;
    } else if (aboveMid && rel[i] <= 0.15) {
      aboveMid = false;
    }
  }
  if (upCrossings >= 2) {
    return null;
  }

  // Require sustained contiguous plateau above the half/whole bend floor (>= 50 ms)
  const longestPlateau = (floor: number): number => {
    let best = 0;
    let cur = 0;
    for (let i = 0; i < rel.length; i += 1) {
      if (rel[i] >= floor) {
        cur += 1;
        if (cur > best) best = cur;
      } else {
        cur = 0;
      }
    }
    return best;
  };

  let bendSemitones: 1 | 2 | null = null;
  if (
    peakVal >= BEND_WHOLE_MIN_SEMITONES &&
    longestPlateau(BEND_WHOLE_PLATEAU_FLOOR) >= BEND_MIN_PLATEAU_FRAMES
  ) {
    bendSemitones = 2;
  } else if (
    peakVal >= BEND_HALF_MIN_SEMITONES &&
    longestPlateau(BEND_HALF_PLATEAU_FLOOR) >= BEND_MIN_PLATEAU_FRAMES
  ) {
    bendSemitones = 1;
  }

  if (!bendSemitones) return null;

  // Check for clean bend-and-release back to starting pitch in final >= 40 ms
  let bendRelease = false;
  const tailStart = Math.max(peakIdx + 2, rel.length - BEND_RELEASE_TAIL_FRAMES);
  if (rel.length - tailStart >= BEND_RELEASE_TAIL_FRAMES) {
    let allReturned = true;
    for (let i = tailStart; i < rel.length; i += 1) {
      if (Math.abs(rel[i]) > BEND_RELEASE_TOLERANCE) {
        allReturned = false;
        break;
      }
    }
    bendRelease = allReturned;
  }

  return bendRelease ? { bendSemitones, bendRelease: true } : { bendSemitones };
}

function detectLegatoSlideBetween(
  pcm: Float32Array,
  fromNote: RawNoteCandidate,
  toNote: RawNoteCandidate,
  sampleRate: number,
): 'up' | 'down' | null {
  const fromMidi = Math.round(fromNote.midiPitch);
  const toMidi = Math.round(toNote.midiPitch);
  const diff = toMidi - fromMidi;
  const absDiff = Math.abs(diff);
  if (absDiff < SLIDE_MIN_INTERVAL || absDiff > SLIDE_MAX_INTERVAL) {
    return null;
  }

  // If both notes have Guitab audio-detected strings, require matching string
  if (
    fromNote.detectedString !== undefined &&
    toNote.detectedString !== undefined &&
    fromNote.detectedString !== toNote.detectedString
  ) {
    return null;
  }

  const gapSec = toNote.startSec - fromNote.endSec;
  if (gapSec < SLIDE_MIN_GAP_SEC || gapSec > SLIDE_MAX_GAP_SEC) {
    return null;
  }

  const fromStartSample = Math.max(0, Math.round(fromNote.startSec * sampleRate));
  const fromEndSample = Math.min(pcm.length, Math.round(fromNote.endSec * sampleRate));
  const boundarySample = Math.min(pcm.length, Math.round(toNote.startSec * sampleRate));
  const hopSamples = Math.max(64, Math.round(sampleRate * HOP_SEC));
  const rmsWin = Math.max(hopSamples * 2, Math.round(sampleRate * 0.02));

  // Verify continuous energy across the note boundary (no silence/re-pluck dip)
  const fromPeakRms = computeWindowRms(
    pcm,
    Math.max(fromStartSample, fromStartSample + Math.round(0.02 * sampleRate)),
    Math.max(rmsWin, Math.min(fromEndSample - fromStartSample, Math.round(0.08 * sampleRate))),
  );
  if (fromPeakRms < MIN_FRAME_RMS_ABS) return null;

  const boundaryStart = Math.max(0, boundarySample - Math.round(0.025 * sampleRate));
  const boundaryEnd = Math.min(pcm.length, boundarySample + Math.round(0.025 * sampleRate));
  let minBoundaryRms = Infinity;
  for (let s = boundaryStart; s < boundaryEnd; s += hopSamples) {
    const r = computeWindowRms(pcm, s, rmsWin);
    if (r < minBoundaryRms) minBoundaryRms = r;
  }
  if (!Number.isFinite(minBoundaryRms) || minBoundaryRms < fromPeakRms * SLIDE_MIN_BOUNDARY_RMS_RATIO) {
    return null;
  }

  // Inspect pitch trajectory across [fromNote.endSec - 0.09, toNote.startSec + 0.07]
  const lowMidi = Math.min(fromMidi, toMidi);
  const highMidi = Math.max(fromMidi, toMidi);
  const minHz = midiToHz(lowMidi - 1.0);
  const maxHz = midiToHz(highMidi + 1.0);

  const scanStart = Math.max(
    fromStartSample + Math.round(0.02 * sampleRate),
    Math.round((fromNote.endSec - 0.09) * sampleRate),
  );
  const scanEnd = Math.min(
    pcm.length,
    Math.round((toNote.startSec + 0.07) * sampleRate),
  );
  if (scanEnd <= scanStart) return null;

  const contour: number[] = [];
  const rmsGate = Math.max(MIN_FRAME_RMS_ABS, fromPeakRms * MIN_FRAME_RMS_REL);
  for (let s = scanStart; s < scanEnd; s += hopSamples) {
    if (computeWindowRms(pcm, s, rmsWin) < rmsGate) continue;
    const est = estimateFramePitchYin(pcm, s, sampleRate, minHz, maxHz);
    if (!est) continue;
    contour.push(hzToMidi(est.hz));
  }

  if (contour.length < 4) return null;
  const smoothed = medianSmooth3(contour);

  // Confirm start near fromMidi, end near toMidi, monotonic progression, and intermediate pitch sample(s)
  const dir = Math.sign(diff);
  const startErr = Math.abs(smoothed[0] - fromMidi);
  const endErr = Math.abs(smoothed[smoothed.length - 1] - toMidi);
  if (startErr > 0.65 || endErr > 0.65) return null;

  const lowBound = lowMidi + 0.3;
  const highBound = highMidi - 0.3;
  let intermediateCount = 0;
  let reversals = 0;
  for (let i = 0; i < smoothed.length; i += 1) {
    const p = smoothed[i];
    if (p >= lowBound && p <= highBound) {
      intermediateCount += 1;
    }
    if (i > 0) {
      const step = (smoothed[i] - smoothed[i - 1]) * dir;
      if (step < -0.35) {
        reversals += 1;
      }
    }
  }

  if (intermediateCount < 1 || reversals > 0) {
    return null;
  }

  return diff > 0 ? 'up' : 'down';
}

/**
 * Pure-TS post-pass enriching detected guitar `RawNoteCandidate[]` with conservative
 * half-step/whole-step bends and legato slides. Returns a new array without mutating input.
 */
export function detectGuitarArticulations(
  pcm22050: Float32Array,
  notes: readonly RawNoteCandidate[],
  sampleRate = 22050,
): RawNoteCandidate[] {
  if (pcm22050.length < 1024 || notes.length === 0) {
    return notes.map((n) => ({ ...n }));
  }

  const out: RawNoteCandidate[] = notes.map((n) => ({ ...n }));
  // Track strictly monophonic notes (zero simultaneous overlapping notes so mono YIN never misfires on dyads/chords)
  const isolatedFlags = out.map((_, idx) => countSimultaneousOverlaps(out, idx) === 0);

  // 1. Detect unambiguous bends on isolated sustained notes
  for (let i = 0; i < out.length; i += 1) {
    if (!isolatedFlags[i]) continue;
    const bend = detectBendOnNote(pcm22050, out[i], sampleRate);
    if (bend) {
      out[i].articulation = { ...out[i].articulation, ...bend };
    }
  }

  // 2. Detect legato slides between adjacent isolated notes (never double-tag an existing bend)
  for (let i = 0; i < out.length - 1; i += 1) {
    if (!isolatedFlags[i] || out[i].articulation?.bendSemitones) continue;
    // Find the immediate next candidate in time that starts near out[i].endSec
    let nextIdx = -1;
    for (let j = i + 1; j < out.length; j += 1) {
      if (out[j].startSec - out[i].endSec > SLIDE_MAX_GAP_SEC + 0.01) break;
      if (out[j].startSec >= out[i].startSec + 0.04) {
        nextIdx = j;
        break;
      }
    }
    if (nextIdx === -1 || !isolatedFlags[nextIdx]) continue;
    const slideDir = detectLegatoSlideBetween(pcm22050, out[i], out[nextIdx], sampleRate);
    if (slideDir) {
      out[i].articulation = { ...out[i].articulation, slideOut: slideDir };
    }
  }

  return out;
}
