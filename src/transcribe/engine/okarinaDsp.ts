import { calibrateOnsetConfidence, type RawNoteCandidate } from './types';

// Exact TypeScript port of mazun/rekord Okarina (MIT License code; CC BY-NC-SA 4.0 weights):
// - `cqt156.onnx`: 16 kHz mono, hop 512 (32 ms/frame), 156 frames/window, margin 15,254 samples -> 109,869 samples
// - `okarina_l.onnx` / `okarina_m.onnx`: `[1, 156, 264]` -> `onset`, `sustain`, `offset` each `[1, 3, 156, 88]`
// - Output part axis order: `0 = vocal` (ignored), `1 = bass`, `2 = other` (guitar)

export const OKARINA_SAMPLE_RATE = 16000;
export const OKARINA_HOP = 512;
export const OKARINA_FRAME_SEC = OKARINA_HOP / OKARINA_SAMPLE_RATE; // 0.032 s exact
export const OKARINA_CHUNK = 156;
export const OKARINA_MARGIN = 15254;
export const OKARINA_N_BINS = 264;
export const OKARINA_N_PITCH = 88;
export const OKARINA_MIN_MIDI = 21; // A0
export const OKARINA_WINDOW_SAMPLES = (OKARINA_CHUNK - 1) * OKARINA_HOP + 2 * OKARINA_MARGIN + 1; // 109,869
export const OKARINA_CONTEXT_BORDER = 16; // 16-frame (512 ms) past & future context matching f16 look-ahead
export const OKARINA_USABLE_FRAMES = OKARINA_CHUNK - 2 * OKARINA_CONTEXT_BORDER; // 124 frames (~3.968 s/window)

export const OKARINA_PART_INDEX = {
  vocal: 0,
  bass: 1,
  other: 2,
} as const;

export type OkarinaTargetPart = 'bass' | 'other';

/** Verified calibrated `[th_on, th_sus]` thresholds from `okarina_l.onnx` & `okarina_m.onnx` metadata. */
export const DEFAULT_OKARINA_THRESHOLDS: Readonly<Record<OkarinaTargetPart, [number, number]>> =
  Object.freeze({
    bass: [0.25, 0.5],
    other: [0.15, 0.2],
  });

/**
 * Target RMS normalization constants applied to 16 kHz mono PCM right before `cqt156.onnx`.
 * Because `okarina_l/m.onnx` applies hardcoded `log10(cqt_mag + 1.0)` internally, quiet
 * `-20` to `-40 dBFS` solo DI/mic bass collapses unless normalized near `0.21` RMS.
 */
export const OKARINA_TARGET_RMS = 0.21;
export const OKARINA_MAX_PEAK = 0.95;
export const OKARINA_SILENCE_RMS_FLOOR = 1e-4;
/** Maximum linear gain (~+28 dB) so quiet `-30 dBFS` stems recover without amplifying floor hiss. */
export const OKARINA_MAX_NORM_GAIN = 24;

/** Relaxed sustain threshold for Solo Bass so staccato/plucked notes don't collapse to 1-frame blips. */
export const OKARINA_SOLO_BASS_TH_SUS = 0.3;
/** Playable 4-string bass MIDI range (`D1 = 26` through `G4 = 67`, 24th fret on G string). */
export const OKARINA_SOLO_BASS_MIN_MIDI = 26;
/** Expanded 5-string bass MIDI floor (`B0 = 23`, 30.87 Hz; Drop A extends to `A0 = 21`). */
export const OKARINA_BASS5_MIN_MIDI = 23;
export const OKARINA_SOLO_BASS_MAX_MIDI = 67;
/** Low-end guitar `other + bass` head fusion range (`A1 = 33` through `E3 = 52`). */
export const OKARINA_LOW_GUITAR_FUSION_MIN_MIDI = 33;
export const OKARINA_LOW_GUITAR_FUSION_MAX_MIDI = 52;
/** Playable Ukulele MIDI range (`D3 = 50` Baritone / `C4 = 60` High-G up to `E6 = 88`). */
export const OKARINA_UKULELE_MIN_MIDI = 48;
export const OKARINA_UKULELE_MAX_MIDI = 88;
/** Preserves valid 1-frame (`32 ms`) Okarina detections through pre-quantization cleaning. */
export const OKARINA_MIN_NOTE_DURATION_SEC = 0.028;

export interface NormalizeOkarinaPcmOptions {
  targetRms?: number;
  maxPeak?: number;
  silenceRmsFloor?: number;
  maxGain?: number;
}

/**
 * Universal RMS normalization for 16 kHz mono PCM right before `cqt156.onnx`
 * across ALL isolated Full-mix stems (Guitar, Bass, Ukulele) and quiet Solo clips.
 *
 * Uses active-frame RMS (`>= 12%` of max frame RMS) so long rests never skew gain,
 * and evaluates a 99.5th-percentile peak + smooth soft-clipping above `0.95` so
 * quiet `-30 dBFS` isolated stems with occasional transient bleed spikes still
 * recover cleanly to `~0.21 RMS` without `log10(cqt_mag + 1.0)` sustain collapse.
 */
export function normalizeOkarinaPcm16k(
  pcm16k: Float32Array,
  options: NormalizeOkarinaPcmOptions = {},
): Float32Array {
  if (pcm16k.length === 0) return new Float32Array(0);

  const targetRms = options.targetRms ?? OKARINA_TARGET_RMS;
  const maxPeak = options.maxPeak ?? OKARINA_MAX_PEAK;
  const silenceFloor = options.silenceRmsFloor ?? OKARINA_SILENCE_RMS_FLOOR;
  const maxGain = options.maxGain ?? OKARINA_MAX_NORM_GAIN;

  let peak = 0;
  let globalSqSum = 0;
  for (let i = 0; i < pcm16k.length; i += 1) {
    const v = pcm16k[i];
    const abs = Math.abs(v);
    if (abs > peak) peak = abs;
    globalSqSum += v * v;
  }

  const globalRms = Math.sqrt(globalSqSum / pcm16k.length);
  if (!Number.isFinite(globalRms) || globalRms <= silenceFloor || peak <= 1e-6) {
    return pcm16k.slice();
  }

  // Compute active-frame RMS across 32 ms (512-sample) frames so long rests don't skew gain
  const frameSize = OKARINA_HOP;
  const numFrames = Math.max(1, Math.ceil(pcm16k.length / frameSize));
  const frameRms = new Float32Array(numFrames);
  const framePeaks = new Float32Array(numFrames);
  let maxFrameRms = 0;

  for (let f = 0; f < numFrames; f += 1) {
    const start = f * frameSize;
    const end = Math.min(pcm16k.length, start + frameSize);
    let sq = 0;
    let fp = 0;
    for (let i = start; i < end; i += 1) {
      const v = pcm16k[i];
      const abs = Math.abs(v);
      if (abs > fp) fp = abs;
      sq += v * v;
    }
    const r = Math.sqrt(sq / Math.max(1, end - start));
    frameRms[f] = r;
    framePeaks[f] = fp;
    if (r > maxFrameRms) maxFrameRms = r;
  }

  const activeThreshold = Math.max(silenceFloor, maxFrameRms * 0.12);
  let activeSqSum = 0;
  let activeCount = 0;
  const activeFramePeaks: number[] = [];
  for (let f = 0; f < numFrames; f += 1) {
    if (frameRms[f] >= activeThreshold) {
      activeSqSum += frameRms[f] * frameRms[f];
      activeCount += 1;
      activeFramePeaks.push(framePeaks[f]);
    }
  }

  const measuredRms =
    activeCount > 0 ? Math.sqrt(activeSqSum / activeCount) : globalRms;
  if (!Number.isFinite(measuredRms) || measuredRms <= silenceFloor) {
    return pcm16k.slice();
  }

  // Use 95th-percentile active-frame peak as the soft-limit reference so a single transient
  // drum bleed spike on an isolated stem cannot starve the entire stem of normalization gain.
  let robustPeak = peak;
  if (activeFramePeaks.length >= 6) {
    activeFramePeaks.sort((a, b) => a - b);
    const p95 = activeFramePeaks[Math.min(activeFramePeaks.length - 1, Math.floor(activeFramePeaks.length * 0.95))];
    if (p95 > 1e-6) {
      robustPeak = p95;
    }
  }

  const gain = Math.min(maxGain, targetRms / measuredRms, maxPeak / robustPeak);
  if (!Number.isFinite(gain) || Math.abs(gain - 1) < 1e-4) {
    return pcm16k.slice();
  }

  const out = new Float32Array(pcm16k.length);
  const softKnee = maxPeak * 0.88;
  const headroom = Math.max(1e-4, maxPeak - softKnee);
  for (let i = 0; i < pcm16k.length; i += 1) {
    const scaled = pcm16k[i] * gain;
    const abs = Math.abs(scaled);
    if (abs <= softKnee) {
      out[i] = scaled;
    } else {
      // Smooth tanh limiter above soft knee strictly bounded within [-maxPeak, +maxPeak]
      const excess = (abs - softKnee) / headroom;
      out[i] = Math.sign(scaled) * (softKnee + headroom * Math.tanh(excess));
    }
  }
  return out;
}

/**
 * Fuses Okarina's `bass` and `other` head detections strictly for Solo 4-string Bass
 * within playable bass MIDI range (`26..67`), recovering bright J-bass, pick/overdriven/fuzz
 * bass, phone-miked HPF bass, and upper-neck (`G2..A3`) lines while suppressing duplicate
 * same-pitch hits and `+12/+19` harmonic overtones from the `other` head.
 */
export function fuseSoloBassHeadCandidates(
  bassCandidates: readonly RawNoteCandidate[],
  otherCandidates: readonly RawNoteCandidate[],
  options?: { minMidi?: number; maxMidi?: number },
): RawNoteCandidate[] {
  const minMidi = options?.minMidi ?? OKARINA_SOLO_BASS_MIN_MIDI;
  const maxMidi = options?.maxMidi ?? OKARINA_SOLO_BASS_MAX_MIDI;
  const SAME_PITCH_MERGE_SEC = 0.064;
  const HARMONIC_SUPPRESS_SEC = 0.048;

  const fused: RawNoteCandidate[] = bassCandidates
    .filter((n) => n.midiPitch >= minMidi && n.midiPitch <= maxMidi)
    .map((n) => ({ ...n }));

  for (const cand of otherCandidates) {
    const pitch = Math.round(cand.midiPitch);
    if (pitch < minMidi || pitch > maxMidi) continue;

    // 1. Merge into an existing same-pitch bass-head detection within <= 64 ms
    let merged = false;
    for (let i = 0; i < fused.length; i += 1) {
      const existing = fused[i];
      if (
        Math.round(existing.midiPitch) === pitch &&
        Math.abs(existing.startSec - cand.startSec) <= SAME_PITCH_MERGE_SEC + 1e-6
      ) {
        existing.startSec = Math.min(existing.startSec, cand.startSec);
        existing.endSec = Math.max(existing.endSec, cand.endSec);
        if (cand.confidence > existing.confidence) {
          existing.confidence = cand.confidence;
        }
        merged = true;
        break;
      }
    }
    if (merged) continue;

    // 2. Suppress +12 / +19 harmonic overtone bleed from the `other` head above a surviving bass fundamental
    let isOvertoneOfBass = false;
    for (let i = 0; i < bassCandidates.length; i += 1) {
      const b = bassCandidates[i];
      const interval = pitch - Math.round(b.midiPitch);
      if (interval !== 12 && interval !== 19) continue;
      if (Math.abs(cand.startSec - b.startSec) > HARMONIC_SUPPRESS_SEC + 1e-6) continue;
      if (cand.confidence <= b.confidence * 1.15) {
        isOvertoneOfBass = true;
        break;
      }
    }
    if (isOvertoneOfBass) continue;

    fused.push({ ...cand, midiPitch: pitch });
  }

  fused.sort((a, b) => a.startSec - b.startSec || a.midiPitch - b.midiPitch);
  return fused;
}

/**
 * Mandatory low-end `other + bass` head fusion (`MIDI 33..52`, A1..E3) for 7-String Guitar
 * and drop-tuned / baritone 6-string guitars whose active tuning extends below standard E2 (MIDI 40).
 * Runs across BOTH Solo recordings AND isolated Full-mix guitar stems so low 7th-string and
 * drop-tuned notes routed into Okarina's `bass` head are never dropped.
 */
export function fuseLowGuitarHeadCandidates(
  otherCandidates: readonly RawNoteCandidate[],
  bassCandidates: readonly RawNoteCandidate[],
  options?: { minMidi?: number; maxMidi?: number },
): RawNoteCandidate[] {
  const minMidi = options?.minMidi ?? OKARINA_LOW_GUITAR_FUSION_MIN_MIDI;
  const maxMidi = options?.maxMidi ?? OKARINA_LOW_GUITAR_FUSION_MAX_MIDI;
  const SAME_PITCH_MERGE_SEC = 0.064;

  const fused: RawNoteCandidate[] = otherCandidates.map((n) => ({
    ...n,
    midiPitch: Math.round(n.midiPitch),
  }));

  for (const cand of bassCandidates) {
    const pitch = Math.round(cand.midiPitch);
    if (pitch < minMidi || pitch > maxMidi) continue;

    let merged = false;
    for (let i = 0; i < fused.length; i += 1) {
      const existing = fused[i];
      if (
        Math.round(existing.midiPitch) === pitch &&
        Math.abs(existing.startSec - cand.startSec) <= SAME_PITCH_MERGE_SEC + 1e-6
      ) {
        existing.startSec = Math.min(existing.startSec, cand.startSec);
        existing.endSec = Math.max(existing.endSec, cand.endSec);
        if (cand.confidence > existing.confidence) {
          existing.confidence = cand.confidence;
        }
        merged = true;
        break;
      }
    }
    if (!merged) {
      fused.push({ ...cand, midiPitch: pitch });
    }
  }

  fused.sort((a, b) => a.startSec - b.startSec || a.midiPitch - b.midiPitch);
  return fused;
}

/**
 * High-quality 16-tap Blackman-windowed sinc anti-aliasing downsampler (`22,050 Hz -> 16,000 Hz`).
 * Preserves spectral accuracy up to 8 kHz Nyquist with minimal aliasing and flat memory overhead.
 */
export function resample22050To16000(pcm22050: Float32Array): Float32Array {
  if (pcm22050.length === 0) return new Float32Array(0);

  const srcRate = 22050;
  const dstRate = OKARINA_SAMPLE_RATE;
  const ratio = srcRate / dstRate; // 1.378125
  const outLen = Math.max(1, Math.round(pcm22050.length / ratio));
  const out = new Float32Array(outLen);

  const halfTaps = 8; // 16-tap sinc kernel
  const cutoff = 0.92 / ratio; // anti-alias lowpass just below 8 kHz Nyquist
  const srcLen = pcm22050.length;

  for (let i = 0; i < outLen; i += 1) {
    const center = i * ratio;
    const base = Math.floor(center);
    let acc = 0;
    let wSum = 0;

    for (let k = -halfTaps + 1; k <= halfTaps; k += 1) {
      const idx = base + k;
      if (idx < 0 || idx >= srcLen) continue;
      const dx = center - idx;
      const x = dx * cutoff;
      const sinc = Math.abs(x) < 1e-7 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x);
      const u = (dx + halfTaps) / (2 * halfTaps);
      if (u < 0 || u > 1) continue;
      // Blackman window
      const win = 0.42 - 0.5 * Math.cos(2 * Math.PI * u) + 0.08 * Math.cos(4 * Math.PI * u);
      const w = sinc * win;
      acc += pcm22050[idx] * w;
      wSum += w;
    }

    out[i] = wSum > 1e-9 ? acc / wSum : 0;
  }

  return out;
}

/**
 * Fills `outWindow` (length `OKARINA_WINDOW_SAMPLES = 109,869`) for a 156-frame CQT window
 * whose frame `0` sits at `windowStartFrame * OKARINA_HOP`.
 * Frame `i` (0..155) is centered on sample `(windowStartFrame + i) * HOP`, so `outWindow[0]`
 * corresponds to global sample `windowStartFrame * HOP - OKARINA_MARGIN`.
 */
export function fillOkarinaAudioWindow(
  pcm16k: Float32Array,
  windowStartFrame: number,
  outWindow: Float32Array,
): void {
  outWindow.fill(0);
  const wStartSample = windowStartFrame * OKARINA_HOP - OKARINA_MARGIN;
  const wEndSample = wStartSample + OKARINA_WINDOW_SAMPLES;

  const lo = Math.max(0, wStartSample);
  const hi = Math.min(pcm16k.length, wEndSample);
  if (hi <= lo) return;

  outWindow.set(pcm16k.subarray(lo, hi), lo - wStartSample);
}

/**
 * Zeros CQT rows corresponding to frames `< 0` or `>= totalFrames` (matching `okarina_stream.rs`).
 */
export function maskOkarinaCqtOutOfRange(
  cqtMag: Float32Array,
  windowStartFrame: number,
  totalFrames: number,
): void {
  for (let i = 0; i < OKARINA_CHUNK; i += 1) {
    const globalFrame = windowStartFrame + i;
    if (globalFrame < 0 || globalFrame >= totalFrames) {
      cqtMag.fill(0, i * OKARINA_N_BINS, (i + 1) * OKARINA_N_BINS);
    }
  }
}

export interface OkarinaWindowPlan {
  windowStartFrame: number;
  localKeepStart: number;
  localKeepEnd: number;
  globalKeepStart: number;
}

/**
 * Plans overlapping 156-frame windows covering `[0, totalFrames)` with 16-frame context borders
 * on every interior boundary (`usable = 124` frames = 3.968 s per window, strict `batch_size = 1`).
 */
export function planOkarinaWindows(totalFrames: number): OkarinaWindowPlan[] {
  if (totalFrames <= 0) return [];
  if (totalFrames <= OKARINA_CHUNK) {
    return [
      {
        windowStartFrame: 0,
        localKeepStart: 0,
        localKeepEnd: totalFrames,
        globalKeepStart: 0,
      },
    ];
  }

  const plans: OkarinaWindowPlan[] = [];
  let nextGlobal = 0;

  while (nextGlobal < totalFrames) {
    if (nextGlobal === 0) {
      const keepEnd = Math.min(totalFrames, OKARINA_CHUNK - OKARINA_CONTEXT_BORDER);
      plans.push({
        windowStartFrame: 0,
        localKeepStart: 0,
        localKeepEnd: keepEnd,
        globalKeepStart: 0,
      });
      nextGlobal = keepEnd;
      continue;
    }

    const windowStartFrame = nextGlobal - OKARINA_CONTEXT_BORDER;
    const localKeepStart = OKARINA_CONTEXT_BORDER;
    const remaining = totalFrames - nextGlobal;
    const maxUsableHere = OKARINA_CHUNK - 2 * OKARINA_CONTEXT_BORDER;
    const isFinal = remaining <= OKARINA_CHUNK - OKARINA_CONTEXT_BORDER;
    const keepLen = isFinal ? remaining : Math.min(remaining, maxUsableHere);

    plans.push({
      windowStartFrame,
      localKeepStart,
      localKeepEnd: localKeepStart + keepLen,
      globalKeepStart: nextGlobal,
    });
    nextGlobal += keepLen;
  }

  return plans;
}

interface PitchState {
  prevOn: number;
  pendingOn: number;
  activeStart: number; // -1 when inactive
  activeVel: number;
}

export interface DecodedOkarinaFrameNote {
  startFrame: number;
  endFrame: number;
  midiPitch: number;
  onsetProb: number;
}

/**
 * Exact streaming port of `mazun/rekord/rust/core/src/okarina_decode.rs`:
 * - Frame `t` is an onset candidate iff `on[t] > on[t-1]`, `on[t] >= on[t+1]`, and `on[t] > thOn`.
 * - An active note closes at the earlier of the next onset candidate or the first later frame
 *   where `sustain < thSus` (or at `finish()`).
 */
export class OkarinaStreamingDecoder {
  private readonly thOn: number;
  private readonly thSus: number;
  private framesSeen = 0;
  private finished = false;
  private readonly pitches: PitchState[];

  constructor(thOn: number, thSus: number) {
    this.thOn = thOn;
    this.thSus = thSus;
    this.pitches = Array.from({ length: OKARINA_N_PITCH }, () => ({
      prevOn: -Infinity,
      pendingOn: -Infinity,
      activeStart: -1,
      activeVel: 0,
    }));
  }

  private decidePending(
    p: number,
    u: number,
    nextOn: number,
    out: DecodedOkarinaFrameNote[],
  ): void {
    if (u === 0) return;
    const st = this.pitches[p];
    const prev = st.prevOn;
    const v = st.pendingOn;
    if (v > prev && v >= nextOn && v > this.thOn) {
      if (st.activeStart !== -1) {
        out.push({
          startFrame: st.activeStart,
          endFrame: u - 1,
          midiPitch: OKARINA_MIN_MIDI + p,
          onsetProb: st.activeVel,
        });
      }
      st.activeStart = u - 1;
      st.activeVel = v;
    }
  }

  /**
   * Pushes `numRows` consecutive frames of shape `[numRows, 88]` for one part.
   */
  push(
    onsetFlat: Float32Array,
    sustainFlat: Float32Array,
    numRows: number,
  ): DecodedOkarinaFrameNote[] {
    if (this.finished || numRows <= 0) return [];
    const out: DecodedOkarinaFrameNote[] = [];

    for (let r = 0; r < numRows; r += 1) {
      const u = this.framesSeen;
      const rowOffset = r * OKARINA_N_PITCH;

      for (let p = 0; p < OKARINA_N_PITCH; p += 1) {
        const onU = onsetFlat[rowOffset + p];
        const susU = sustainFlat[rowOffset + p];

        this.decidePending(p, u, onU, out);

        const st = this.pitches[p];
        st.prevOn = st.pendingOn;
        st.pendingOn = onU;

        if (st.activeStart !== -1 && st.activeStart < u && susU < this.thSus) {
          out.push({
            startFrame: st.activeStart,
            endFrame: u,
            midiPitch: OKARINA_MIN_MIDI + p,
            onsetProb: st.activeVel,
          });
          st.activeStart = -1;
          st.activeVel = 0;
        }
      }
      this.framesSeen = u + 1;
    }

    out.sort((a, b) => a.startFrame - b.startFrame || a.midiPitch - b.midiPitch);
    return out;
  }

  finish(): DecodedOkarinaFrameNote[] {
    if (this.finished) return [];
    const out: DecodedOkarinaFrameNote[] = [];
    const u = this.framesSeen;

    for (let p = 0; p < OKARINA_N_PITCH; p += 1) {
      this.decidePending(p, u, -Infinity, out);
    }

    for (let p = 0; p < OKARINA_N_PITCH; p += 1) {
      const st = this.pitches[p];
      if (st.activeStart !== -1) {
        out.push({
          startFrame: st.activeStart,
          endFrame: u,
          midiPitch: OKARINA_MIN_MIDI + p,
          onsetProb: st.activeVel,
        });
        st.activeStart = -1;
        st.activeVel = 0;
      }
    }

    this.finished = true;
    out.sort((a, b) => a.startFrame - b.startFrame || a.midiPitch - b.midiPitch);
    return out;
  }
}

/**
 * Extracts `[localEnd - localStart, 88]` for one part (`bass = 1` or `other = 2`, never `vocal = 0`)
 * from Okarina's `[1, 3, 156, 88]` output tensor.
 */
export function sliceOkarinaPartFrames(
  tensorData: Float32Array,
  part: OkarinaTargetPart,
  localStart: number,
  localEnd: number,
  chunkFrames = OKARINA_CHUNK,
): Float32Array {
  const partIdx = OKARINA_PART_INDEX[part];
  const partBase = partIdx * chunkFrames * OKARINA_N_PITCH;
  return tensorData.subarray(
    partBase + localStart * OKARINA_N_PITCH,
    partBase + localEnd * OKARINA_N_PITCH,
  );
}

/**
 * Converts Okarina decoded frame notes into calibrated `RawNoteCandidate[]`,
 * mapping the part's validated onset threshold (`bass: 0.25`, `other: 0.15`) to `0.50`
 * (Stage 3's default 50% sensitivity) while retaining softer candidates down to `0.15`.
 */
export function convertOkarinaNotesToCandidates(
  frameNotes: readonly DecodedOkarinaFrameNote[],
  calibratedThOn: number,
  maxDurationSec: number,
  minConfidence = 0.15,
): RawNoteCandidate[] {
  const out: RawNoteCandidate[] = [];
  for (const n of frameNotes) {
    const confidence = calibrateOnsetConfidence(n.onsetProb, calibratedThOn);
    if (confidence < minConfidence) continue;

    const startSec = Math.max(0, Math.min(maxDurationSec, n.startFrame * OKARINA_FRAME_SEC));
    const endSec = Math.max(
      startSec + 0.01,
      Math.min(maxDurationSec, n.endFrame * OKARINA_FRAME_SEC),
    );
    out.push({
      startSec: Math.round(startSec * 10000) / 10000,
      endSec: Math.round(endSec * 10000) / 10000,
      midiPitch: n.midiPitch,
      confidence,
    });
  }
  out.sort((a, b) => a.startSec - b.startSec || a.midiPitch - b.midiPitch);
  return out;
}
