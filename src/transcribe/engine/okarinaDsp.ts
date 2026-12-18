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
