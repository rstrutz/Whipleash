import {
  calibrateOnsetConfidence,
  type RawChordSpan,
  type RawNoteCandidate,
} from './types';

// Exact TypeScript port of DanieleMorotti/guitab (MIT License):
// - Browser CQT frontend (`docs/js/dsp.js`)
// - Overlapping 432-frame tab inference + note extraction (`docs/js/notes.js`)
// - Eighth-note chord feature builder + Chordonomicon bigram Viterbi decoder (`docs/js/chords.js`)

export const GUITAB_SR = 22050;
export const GUITAB_HOP = 256;
export const GUITAB_FPS = GUITAB_SR / GUITAB_HOP; // ~86.1328125
export const GUITAB_N_BINS = 288;
export const GUITAB_WINDOW_FRAMES = 432;
export const GUITAB_WINDOW_HOP = 288;
export const GUITAB_N_CLASSES = 21; // class 0 = silent, classes 1..20 = frets 0..19

/** Column order of Guitab outputs: low E (string 6) .. high E (string 1). */
export const GUITAB_STRINGS = [6, 5, 4, 3, 2, 1] as const;

/** Standard 6-string guitar open-string MIDI pitches by 1-based string number. */
export const GUITAB_OPEN_PITCH: Readonly<Record<number, number>> = Object.freeze({
  6: 40,
  5: 45,
  4: 50,
  3: 55,
  2: 59,
  1: 64,
});

export const GUITAB_E25_ONSET_THRESHOLD = 0.45;
export const GUITAB_E24_ONSET_THRESHOLD = 0.5;

export interface GuitabChordBigram {
  qualities: string[];
  source?: string;
  count: number[][][];
}

export interface GuitabDspConstants {
  sr: number;
  hop: number;
  n_bins: number;
  bins_per_octave: number;
  cqt: {
    n_fft: number;
    rows: number[];
    cols: number[];
    re: number[];
    im: number[];
    lengths: number[];
  };
  halving: {
    taps: number[];
  };
  chord_bigram: GuitabChordBigram;
}

class Radix2Fft {
  readonly n: number;
  private readonly rev: Uint32Array;
  private readonly cos: Float64Array;
  private readonly sin: Float64Array;

  constructor(n: number) {
    this.n = n;
    this.rev = new Uint32Array(n);
    const bits = Math.round(Math.log2(n));
    for (let i = 0; i < n; i += 1) {
      let r = 0;
      for (let b = 0; b < bits; b += 1) {
        r |= ((i >> b) & 1) << (bits - 1 - b);
      }
      this.rev[i] = r;
    }
    this.cos = new Float64Array(n / 2);
    this.sin = new Float64Array(n / 2);
    for (let i = 0; i < n / 2; i += 1) {
      this.cos[i] = Math.cos((2 * Math.PI * i) / n);
      this.sin[i] = -Math.sin((2 * Math.PI * i) / n);
    }
  }

  forward(re: Float64Array, im: Float64Array): void {
    const n = this.n;
    const rev = this.rev;
    for (let i = 0; i < n; i += 1) {
      const j = rev[i];
      if (j > i) {
        const tr = re[i];
        re[i] = re[j];
        re[j] = tr;
        const ti = im[i];
        im[i] = im[j];
        im[j] = ti;
      }
    }
    for (let size = 2; size <= n; size <<= 1) {
      const half = size >> 1;
      const step = n / size;
      for (let start = 0; start < n; start += size) {
        for (let k = 0; k < half; k += 1) {
          const wr = this.cos[k * step];
          const wi = this.sin[k * step];
          const a = start + k;
          const b = a + half;
          const xr = re[b] * wr - im[b] * wi;
          const xi = re[b] * wi + im[b] * wr;
          re[b] = re[a] - xr;
          im[b] = im[a] - xi;
          re[a] += xr;
          im[a] += xi;
        }
      }
    }
  }

  inverse(re: Float64Array, im: Float64Array): void {
    for (let i = 0; i < this.n; i += 1) im[i] = -im[i];
    this.forward(re, im);
    for (let i = 0; i < this.n; i += 1) {
      re[i] /= this.n;
      im[i] = -im[i] / this.n;
    }
  }
}

function roundHalfEven(x: number): number {
  const f = Math.floor(x);
  const d = x - f;
  if (d > 0.5) return f + 1;
  if (d < 0.5) return f;
  return f % 2 === 0 ? f : f + 1;
}

/**
 * Zero-phase FIR low-pass matching librosa's `soxr_hq` 2:1 halving resampler (`scale=True`).
 */
function halveSignal(y: Float64Array, taps: readonly number[], fft32k: Radix2Fft): Float64Array {
  const L = taps.length;
  const delay = (L - 1) / 2;
  const nfft = fft32k.n; // 32768
  const block = nfft - L + 1;
  const hr = new Float64Array(nfft);
  const hi = new Float64Array(nfft);
  for (let i = 0; i < L; i += 1) hr[i] = taps[i];
  fft32k.forward(hr, hi);

  const full = new Float64Array(y.length + L - 1);
  const re = new Float64Array(nfft);
  const im = new Float64Array(nfft);

  for (let start = 0; start < y.length; start += block) {
    re.fill(0);
    im.fill(0);
    const len = Math.min(block, y.length - start);
    for (let i = 0; i < len; i += 1) re[i] = y[start + i];
    fft32k.forward(re, im);
    for (let k = 0; k < nfft; k += 1) {
      const r = re[k] * hr[k] - im[k] * hi[k];
      im[k] = re[k] * hi[k] + im[k] * hr[k];
      re[k] = r;
    }
    fft32k.inverse(re, im);
    const end = Math.min(len + L - 1, full.length - start);
    for (let i = 0; i < end; i += 1) full[start + i] += re[i];
  }

  const out = new Float64Array(Math.ceil(y.length / 2));
  for (let i = 0; i < out.length; i += 1) {
    out[i] = full[2 * i + delay] * Math.SQRT2;
  }
  return out;
}

/** Rounds to nearest IEEE-754 float16 (matching Guitab's Python float16 feature storage). */
function toHalf(x: number): number {
  if (x === 0) return 0;
  const a = Math.abs(x);
  const e = Math.max(Math.floor(Math.log2(a)), -14);
  const step = Math.pow(2, e - 10);
  let q = a / step;
  const f = Math.floor(q);
  const d = q - f;
  q = d > 0.5 || (d === 0.5 && f % 2 === 1) ? f + 1 : f;
  return Math.sign(x) * q * step;
}

/**
 * Exact Guitab log-magnitude CQT feature extractor:
 * 36 bins/octave from E1, 288 bins, hop 256 at 22,050 Hz, scaled to `[0, 1]` (80 dB top_db).
 */
export function computeGuitabCqt(
  pcm22050: Float32Array,
  dsp: GuitabDspConstants,
  onProgress?: (fraction: number) => void,
): { data: Float32Array; frames: number } {
  if (pcm22050.length === 0) {
    return { data: new Float32Array(0), frames: 0 };
  }

  const { n_fft: nfft, rows, cols, re: bre, im: bim, lengths } = dsp.cqt;
  const bpo = dsp.bins_per_octave;
  const nBins = dsp.n_bins;
  const octaves = Math.round(nBins / bpo);
  const fft = new Radix2Fft(nfft);
  const fft32k = new Radix2Fft(1 << 15);
  const re = new Float64Array(nfft);
  const im = new Float64Array(nfft);
  const accR = new Float64Array(bpo);
  const accI = new Float64Array(bpo);

  let sig: Float64Array = new Float64Array(pcm22050);
  let hop = dsp.hop;
  const perOctave: Array<{ out: Float64Array; frames: number }> = [];

  for (let k = 0; k < octaves; k += 1) {
    const frames = 1 + Math.floor(sig.length / hop);
    const out = new Float64Array(frames * bpo);
    const scale = Math.sqrt(2 ** k);
    const half = nfft >> 1;

    for (let t = 0; t < frames; t += 1) {
      const s0 = t * hop - half;
      for (let i = 0; i < nfft; i += 1) {
        const j = s0 + i;
        re[i] = j >= 0 && j < sig.length ? sig[j] : 0;
        im[i] = 0;
      }
      fft.forward(re, im);
      accR.fill(0);
      accI.fill(0);
      for (let z = 0; z < rows.length; z += 1) {
        const r = rows[z];
        const c = cols[z];
        accR[r] += bre[z] * re[c] - bim[z] * im[c];
        accI[r] += bre[z] * im[c] + bim[z] * re[c];
      }
      for (let r = 0; r < bpo; r += 1) {
        out[t * bpo + r] = Math.hypot(accR[r], accI[r]) * scale;
      }
    }

    perOctave.push({ out, frames });
    onProgress?.((k + 1) / octaves);
    if (k < octaves - 1) {
      sig = halveSignal(sig, dsp.halving.taps, fft32k);
      hop /= 2;
    }
  }

  let T = Infinity;
  for (const o of perOctave) {
    if (o.frames < T) T = o.frames;
  }
  if (!Number.isFinite(T) || T <= 0) {
    return { data: new Float32Array(0), frames: 0 };
  }

  const c = new Float64Array(T * nBins);
  let maxVal = 0;
  perOctave.forEach(({ out }, k) => {
    const base = (octaves - 1 - k) * bpo;
    for (let t = 0; t < T; t += 1) {
      for (let r = 0; r < bpo; r += 1) {
        const v = out[t * bpo + r] / Math.sqrt(lengths[base + r]);
        c[t * nBins + base + r] = v;
        if (v > maxVal) maxVal = v;
      }
    }
  });

  const amin = 1e-5;
  const ref = 20 * Math.log10(Math.max(amin, maxVal + 1e-9));
  const db = new Float64Array(c.length);
  let top = -Infinity;
  for (let i = 0; i < c.length; i += 1) {
    db[i] = 20 * Math.log10(Math.max(amin, c[i])) - ref;
    if (db[i] > top) top = db[i];
  }
  const floor = top - 80;
  const data = new Float32Array(c.length);
  for (let i = 0; i < c.length; i += 1) {
    data[i] = toHalf((Math.max(db[i], floor) + 80) / 80);
  }

  return { data, frames: T };
}

/**
 * Runs overlapping 432-frame Guitab windows (hop 288) with Hann taper weighted averaging,
 * strictly enforcing `batch_size = 1`.
 */
export async function predictGuitabWindows(
  feat: Float32Array,
  frames: number,
  nBins: number,
  runWindow: (windowFlat: Float32Array) => Promise<{ tab: Float32Array; onset: Float32Array }>,
  onProgress?: (fraction: number) => void,
  win = GUITAB_WINDOW_FRAMES,
  hop = GUITAB_WINDOW_HOP,
): Promise<{ tab: Float32Array; onset: Float32Array; frames: number }> {
  if (frames <= 0) {
    return { tab: new Float32Array(0), onset: new Float32Array(0), frames: 0 };
  }

  const tab = new Float32Array(frames * 6 * GUITAB_N_CLASSES);
  const onset = new Float32Array(frames * 6);
  const weight = new Float32Array(frames);

  const starts: number[] = [];
  for (let s = 0; s <= Math.max(frames - win, 0); s += hop) {
    starts.push(s);
  }
  if (starts[starts.length - 1] + win < frames) {
    starts.push(frames - win);
  }

  const taper = new Float32Array(win);
  for (let i = 0; i < win; i += 1) {
    taper[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * (i + 1)) / (win + 1)) + 1e-3;
  }

  for (let idx = 0; idx < starts.length; idx += 1) {
    const s = starts[idx];
    const n = Math.min(win, frames - s);
    const x = new Float32Array(win * nBins);
    x.set(feat.subarray(s * nBins, (s + n) * nBins));

    const out = await runWindow(x);
    for (let t = 0; t < n; t += 1) {
      const w = taper[t];
      const dstTabBase = (s + t) * 6 * GUITAB_N_CLASSES;
      const srcTabBase = t * 6 * GUITAB_N_CLASSES;
      for (let j = 0; j < 6 * GUITAB_N_CLASSES; j += 1) {
        tab[dstTabBase + j] += out.tab[srcTabBase + j] * w;
      }
      const dstOnBase = (s + t) * 6;
      const srcOnBase = t * 6;
      for (let j = 0; j < 6; j += 1) {
        onset[dstOnBase + j] += out.onset[srcOnBase + j] * w;
      }
      weight[s + t] += w;
    }

    onProgress?.((idx + 1) / starts.length);
  }

  for (let t = 0; t < frames; t += 1) {
    const invW = weight[t] > 0 ? 1 / weight[t] : 1;
    const tabBase = t * 6 * GUITAB_N_CLASSES;
    for (let j = 0; j < 6 * GUITAB_N_CLASSES; j += 1) {
      tab[tabBase + j] *= invW;
    }
    const onBase = t * 6;
    for (let j = 0; j < 6; j += 1) {
      onset[onBase + j] *= invW;
    }
  }

  return { tab, onset, frames };
}

export interface DecodeGuitabOptions {
  /** Model's calibrated onset threshold (E25: 0.45, E24: 0.50). */
  calibratedOnsetThreshold?: number;
  frameThreshold?: number;
  minFrames?: number;
  legatoFrames?: number;
  fretFrames?: number;
  dedupFrames?: number;
  reattackThreshold?: number;
  /** Minimum calibrated confidence retained for Stage 3 sensitivity slider (default 0.15). */
  minConfidence?: number;
  maxDurationSec?: number;
}

interface InternalGuitabNote {
  onset: number;
  offset: number;
  string: number;
  fret: number;
  pitch: number;
  onsetProb: number;
  activeProb: number;
  fretConf: number;
}

/**
 * Decodes Guitab `[T, 6, 21]` fret posteriors + `[T, 6]` onset probabilities into
 * `RawNoteCandidate[]` retaining both `midiPitch` and audio-matched `(detectedString, detectedFret)`.
 * Calibrates confidence around `(calibratedOnsetThreshold -> 0.50)` so Stage 3's default `50%`
 * sensitivity matches upstream Guitab decoding while dragging sensitivity re-filters in `< 5 ms`.
 */
export function decodeGuitabPosteriors(
  probs: { tab: Float32Array; onset: Float32Array; frames: number },
  options: DecodeGuitabOptions = {},
): RawNoteCandidate[] {
  const T = probs.frames;
  if (T <= 1) return [];

  const calibratedOnset = options.calibratedOnsetThreshold ?? GUITAB_E25_ONSET_THRESHOLD;
  // Soft floor admits quiet isolated notes for Stage 3's sensitivity slider without letting
  // mid-sustain sympathetic ripples split an already-ringing string (upstream Guitab parity).
  const decodeOnsetFloor = Math.max(0.25, calibratedOnset * 0.6);
  const frameThresh = options.frameThreshold ?? 0.6;
  const legato = options.legatoFrames ?? 8;
  const fretFrames = options.fretFrames ?? 3;
  const dedup = options.dedupFrames ?? 4;
  const reattack = options.reattackThreshold ?? 0.75;
  const minConfidence = options.minConfidence ?? 0.15;
  const maxDurationSec = options.maxDurationSec ?? T / GUITAB_FPS;

  const { tab, onset } = probs;
  const at = (t: number, col: number, cls: number) =>
    tab[(t * 6 + col) * GUITAB_N_CLASSES + cls];

  let notes: InternalGuitabNote[] = [];

  for (let col = 0; col < 6; col += 1) {
    const stringNum = GUITAB_STRINGS[col];
    const active = new Float64Array(T);
    const frets = new Int32Array(T);
    const o = new Float64Array(T);

    for (let t = 0; t < T; t += 1) {
      active[t] = 1 - at(t, col, 0);
      let best = 1;
      for (let c = 2; c < GUITAB_N_CLASSES; c += 1) {
        if (at(t, col, c) > at(t, col, best)) best = c;
      }
      frets[t] = best - 1;
      o[t] = onset[t * 6 + col];
    }

    const strongPeakSet = new Set<number>();
    const softPeakSet = new Set<number>();
    for (let t = 0; t < T; t += 1) {
      const isLocalMax =
        o[t] >= o[Math.max(t - 1, 0)] && o[t] > o[Math.min(t + 1, T - 1)];
      if (!isLocalMax) continue;
      if (o[t] >= calibratedOnset) {
        strongPeakSet.add(t);
      } else if (o[t] >= decodeOnsetFloor && active[t] > frameThresh) {
        softPeakSet.add(t);
      }
    }

    let t = 0;
    while (t < T) {
      if (!strongPeakSet.has(t) && !softPeakSet.has(t)) {
        t += 1;
        continue;
      }
      const start = t;
      const headEnd = Math.min(start + fretFrames, T);
      let fret = 0;
      let bestMean = -Infinity;
      for (let f = 0; f < GUITAB_N_CLASSES - 1; f += 1) {
        let sum = 0;
        for (let k = start; k < headEnd; k += 1) sum += at(k, col, f + 1);
        const mean = sum / (headEnd - start);
        if (mean > bestMean) {
          bestMean = mean;
          fret = f;
        }
      }

      let end = start + 1;
      let changed = 0;
      while (end < T) {
        // Strictly ignore sub-threshold sympathetic ripples while string is actively ringing
        if (strongPeakSet.has(end) || active[end] <= frameThresh) break;
        changed = frets[end] !== fret ? changed + 1 : 0;
        if (changed >= legato) {
          end -= changed - 1;
          break;
        }
        end += 1;
      }

      if (end - start >= 2 || strongPeakSet.has(start) || softPeakSet.has(start)) {
        const confEnd = Math.max(end, start + 1);
        let sumFret = 0;
        for (let k = start; k < confEnd; k += 1) sumFret += at(k, col, fret + 1);
        notes.push({
          onset: start / GUITAB_FPS,
          offset: end / GUITAB_FPS,
          string: stringNum,
          fret,
          pitch: GUITAB_OPEN_PITCH[stringNum] + fret,
          onsetProb: o[start],
          activeProb: active[start],
          fretConf: sumFret / (confEnd - start),
        });
      }

      // Legato change: next note starts where the fret changed (no onset peak needed)
      if (end < T && !strongPeakSet.has(end) && active[end] > frameThresh) {
        strongPeakSet.add(end);
      }
      t = Math.max(end, start + 1);
    }
  }

  notes.sort((a, b) => a.onset - b.onset || a.string - b.string);

  // Drop duplicate same-pitch notes starting on two strings within `dedup / FPS`
  if (dedup > 0 && notes.length > 1) {
    const windowSec = dedup / GUITAB_FPS;
    const keep = new Uint8Array(notes.length).fill(1);
    for (let i = 0; i < notes.length; i += 1) {
      const a = notes[i];
      for (let j = i + 1; j < notes.length; j += 1) {
        const b = notes[j];
        if (b.onset - a.onset > windowSec) break;
        if (keep[i] && keep[j] && a.pitch === b.pitch && a.string !== b.string) {
          if (a.fretConf >= b.fretConf) keep[j] = 0;
          else keep[i] = 0;
        }
      }
    }
    notes = notes.filter((_, i) => keep[i] === 1);
  }

  // Merge split ringing reattacks on the same string + fret unless onset reaches `reattack`
  if (reattack > 0 && notes.length > 1) {
    const merged: InternalGuitabNote[] = [];
    const lastByString = new Map<number, InternalGuitabNote>();
    for (const n of notes) {
      const prev = lastByString.get(n.string);
      const tIdx = Math.max(0, Math.min(T - 1, roundHalfEven(n.onset * GUITAB_FPS)));
      const col = GUITAB_STRINGS.indexOf(n.string as (typeof GUITAB_STRINGS)[number]);
      if (
        prev &&
        prev.fret === n.fret &&
        Math.abs(prev.offset - n.onset) <= 1.5 / GUITAB_FPS &&
        col >= 0 &&
        onset[tIdx * 6 + col] < reattack
      ) {
        prev.offset = n.offset;
        continue;
      }
      merged.push(n);
      lastByString.set(n.string, n);
    }
    notes = merged;
  }

  const out: RawNoteCandidate[] = [];
  for (const n of notes) {
    // Legato notes may have low onsetProb but strong activeProb: calibrate using the stronger cue
    const effectiveProb = n.onsetProb >= decodeOnsetFloor ? n.onsetProb : Math.max(n.onsetProb, n.activeProb * calibratedOnset);
    const confidence = calibrateOnsetConfidence(effectiveProb, calibratedOnset);
    if (confidence < minConfidence) continue;

    const startSec = Math.max(0, Math.min(maxDurationSec, n.onset));
    const endSec = Math.max(startSec + 0.01, Math.min(maxDurationSec, n.offset));
    out.push({
      startSec: Math.round(startSec * 10000) / 10000,
      endSec: Math.round(endSec * 10000) / 10000,
      midiPitch: n.pitch,
      confidence,
      detectedString: n.string,
      detectedFret: n.fret,
    });
  }

  out.sort((a, b) => a.startSec - b.startSec || a.midiPitch - b.midiPitch);
  return out;
}

// ---------------------------------------------------------------------------
// Chord Model (`chord_model.onnx` + Chordonomicon bigram Viterbi decoder)
// ---------------------------------------------------------------------------

export const CHORD_QUALITIES = [
  'maj',
  'min',
  '7',
  'maj7',
  'min7',
  'hdim7',
  'dim',
  'sus2',
  'sus4',
  '5',
] as const;

const CHORD_SUFFIX: Record<(typeof CHORD_QUALITIES)[number], string> = {
  maj: '',
  min: 'm',
  '7': '7',
  maj7: 'maj7',
  min7: 'm7',
  hdim7: 'm7b5',
  dim: 'dim',
  sus2: 'sus2',
  sus4: 'sus4',
  '5': '5',
};

const CHORD_ROOT_NAMES = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'] as const;
const NQ = CHORD_QUALITIES.length; // 10
export const CHORD_NUM_CLASSES = 12 * NQ; // 120 + 1 NO_CHORD = 121
const NO_CHORD = CHORD_NUM_CLASSES;
const N_PC = 6;
const N_GLOBAL = 6;
const LOW_PITCH = 55;
const CHORD_CHANGE_PENALTY = 2.0;
const CHORD_PROGRESSION_WEIGHT = 0.25;
const CHORD_CONFIDENCE_FLOOR = 0.5;

const CHORD_FAMILY: Partial<Record<(typeof CHORD_QUALITIES)[number], number>> = {
  maj: 0,
  '7': 0,
  maj7: 0,
  min: 1,
  min7: 1,
};

const roundStep = (x: number, step: number) => Math.floor(x / step + 0.5) * step;

function searchsorted(a: readonly number[], v: number, side: 'left' | 'right'): number {
  let lo = 0;
  let hi = a.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (side === 'right' ? a[mid] <= v : a[mid] < v) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function arange(start: number, stop: number, step: number): number[] {
  const n = Math.max(Math.ceil((stop - start) / step), 0);
  return Array.from({ length: n }, (_, i) => start + i * step);
}

function medianNum(values: readonly number[]): number {
  const s = [...values].sort((a, b) => a - b);
  const m = s.length;
  return m % 2 ? s[(m - 1) >> 1] : (s[m / 2 - 1] + s[m / 2]) / 2;
}

export function chordClassToName(k: number): string {
  if (k < 0 || k >= CHORD_NUM_CLASSES) return '';
  return CHORD_ROOT_NAMES[Math.floor(k / NQ)] + CHORD_SUFFIX[CHORD_QUALITIES[k % NQ]];
}

export function buildChordSegmentBounds(beatsIn: readonly number[], end: number): number[] {
  let beats = beatsIn.filter((b) => b < end);
  if (beats.length < 2) {
    beats = arange(0, end + 0.5, 0.5);
  }
  const diffs: number[] = [];
  for (let i = 1; i < beats.length; i += 1) {
    const d = beats[i] - beats[i - 1];
    if (d > 1e-4) diffs.push(d);
  }
  const period = diffs.length > 0 ? medianNum(diffs) : 0.5;
  const before = arange(beats[0] - period, -period, -period).reverse();
  const after = arange(beats[beats.length - 1] + period, end + period, period);
  const grid = [...before, ...beats, ...after];
  const edges: number[] = [];
  for (let i = 0; i < grid.length - 1; i += 1) {
    const d = grid[i + 1] - grid[i];
    edges.push(grid[i], grid[i] + d * 0.5);
  }
  edges.push(grid[grid.length - 1]);
  return [0, ...edges.filter((e) => e > 0 && e < end), end];
}

export function buildChordModelFeatures(
  notes: readonly RawNoteCandidate[],
  bounds: readonly number[],
  beats: readonly number[],
  downbeats: readonly number[],
  capo = 0,
): { pcf: Float32Array; glob: Float32Array; n: number } {
  const n = Math.max(0, bounds.length - 1);
  const pcf = new Float64Array(n * N_PC * 12);
  const glob = new Float64Array(n * N_GLOBAL);
  const low = new Int32Array(n).fill(999);
  const high = new Int32Array(n).fill(-1);
  const P = (i: number, c: number, pc: number) => (i * N_PC + c) * 12 + pc;

  for (const note of notes) {
    const on = note.startSec;
    const off = note.endSec;
    const pitch = Math.round(note.midiPitch);
    const pc = ((pitch % 12) + 12) % 12;
    const first = Math.max(searchsorted(bounds, on, 'right') - 1, 0);
    const last = Math.min(searchsorted(bounds, off, 'left'), n);

    if (first < n && bounds[first] <= on && on < bounds[first + 1]) {
      pcf[P(first, 1, pc)] += 1;
      glob[first * N_GLOBAL + 1] += 1;
    }

    const isOpen = note.detectedFret !== undefined ? note.detectedFret === capo : false;
    const endSeg = Math.min(Math.max(last, first + 1), n);
    for (let i = first; i < endSeg; i += 1) {
      const length = Math.max(1e-6, bounds[i + 1] - bounds[i]);
      const share = (Math.min(off, bounds[i + 1]) - Math.max(on, bounds[i])) / length;
      if (share <= 0) continue;
      pcf[P(i, 0, pc)] += share;
      glob[i * N_GLOBAL] += share;
      if (isOpen) pcf[P(i, 3, pc)] += share;
      if (pitch < LOW_PITCH) pcf[P(i, 4, pc)] += share;
      if (share >= 0.3) {
        if (pitch < low[i]) low[i] = pitch;
        if (pitch > high[i]) high[i] = pitch;
      }
    }
  }

  for (let i = 0; i < n; i += 1) {
    const has = low[i] < 999;
    if (has) {
      pcf[P(i, 2, ((low[i] % 12) + 12) % 12)] = 1;
      pcf[P(i, 5, ((high[i] % 12) + 12) % 12)] = 1;
    }
    for (const c of [0, 1, 3, 4]) {
      for (let pc = 0; pc < 12; pc += 1) {
        pcf[P(i, c, pc)] = Math.min(pcf[P(i, c, pc)], 2) / 2;
      }
    }
    const start = bounds[i];
    const gridRefs: Array<[number, readonly number[]]> = [
      [2, beats],
      [3, downbeats],
    ];
    for (const [col, times] of gridRefs) {
      if (times.length > 1) {
        const j = Math.min(Math.max(searchsorted(times, start, 'left'), 1), times.length - 1);
        glob[i * N_GLOBAL + col] =
          Math.min(Math.abs(times[j] - start), Math.abs(times[j - 1] - start)) < 0.03 ? 1 : 0;
      }
    }
    glob[i * N_GLOBAL] = Math.min(glob[i * N_GLOBAL], 6) / 6;
    glob[i * N_GLOBAL + 1] = Math.min(glob[i * N_GLOBAL + 1], 6) / 6;
    glob[i * N_GLOBAL + 4] = has ? 1 : 0;
    glob[i * N_GLOBAL + 5] = Math.min((bounds[i + 1] - bounds[i]) / 0.5, 2);
  }

  return { pcf: Float32Array.from(pcf), glob: Float32Array.from(glob), n };
}

function softmaxChordLogits(logits: Float32Array, n: number): Float64Array {
  const c = CHORD_NUM_CLASSES + 1;
  const out = new Float64Array(n * c);
  for (let i = 0; i < n; i += 1) {
    let mx = -Infinity;
    const x = new Float64Array(c);
    for (let k = 0; k < c; k += 1) {
      const v = roundStep(logits[i * c + k], 1e-3);
      x[k] = v;
      if (v > mx) mx = v;
    }
    let sum = 0;
    const e = new Float64Array(c);
    for (let k = 0; k < c; k += 1) {
      const ev = Math.exp(x[k] - mx);
      e[k] = ev;
      sum += ev;
    }
    const invSum = sum > 0 ? 1 / sum : 0;
    for (let k = 0; k < c; k += 1) {
      out[i * c + k] = roundStep(e[k] * invSum, 1e-4);
    }
  }
  return out;
}

function buildProgressionScores(bigram?: GuitabChordBigram | null): Float64Array {
  const c = CHORD_NUM_CLASSES + 1;
  const out = new Float64Array(c * c);
  if (!bigram || !Array.isArray(bigram.qualities) || !Array.isArray(bigram.count)) {
    return out;
  }
  const used = CHORD_QUALITIES.map((q) => bigram.qualities.indexOf(q));
  if (used.some((idx) => idx < 0)) return out;

  const count = (a: number, d: number, b: number) => bigram.count[used[a]][d][used[b]] + 1;
  const total = CHORD_QUALITIES.map((_, a) => {
    let s = 0;
    for (let d = 0; d < 12; d += 1) {
      for (let b = 0; b < NQ; b += 1) s += count(a, d, b);
    }
    return s;
  });

  for (let i = 0; i < CHORD_NUM_CLASSES; i += 1) {
    for (let j = 0; j < CHORD_NUM_CLASSES; j += 1) {
      const qi = i % NQ;
      const qj = j % NQ;
      const d = (((Math.floor(j / NQ) - Math.floor(i / NQ)) % 12) + 12) % 12;
      out[i * c + j] = roundStep(Math.log((count(qi, d, qj) / total[qi]) * CHORD_NUM_CLASSES), 1e-9);
    }
  }
  return out;
}

function chordFamily(k: number): number {
  if (k === NO_CHORD) return 36;
  const q = CHORD_QUALITIES[k % NQ];
  return Math.floor(k / NQ) * 3 + (CHORD_FAMILY[q] ?? 2);
}

/**
 * Decodes `[S, 121]` chord logits via Chordonomicon-weighted Viterbi DP into merged,
 * confidence-filtered `RawChordSpan[]`.
 */
export function decodeChordLogits(
  bounds: readonly number[],
  logits: Float32Array,
  n: number,
  bigram?: GuitabChordBigram | null,
  confidenceFloor = CHORD_CONFIDENCE_FLOOR,
): RawChordSpan[] {
  if (n <= 0 || bounds.length < n + 1) return [];

  const c = CHORD_NUM_CLASSES + 1;
  const probs = softmaxChordLogits(logits, n);
  const scores = buildProgressionScores(bigram);

  const logProbs = new Float64Array(probs.length);
  for (let i = 0; i < probs.length; i += 1) {
    logProbs[i] = roundStep(Math.log(Math.max(probs[i], 1e-9)), 1e-9);
  }

  const move = new Float64Array(c * c);
  for (let i = 0; i < c * c; i += 1) {
    move[i] = CHORD_PROGRESSION_WEIGHT * scores[i] - CHORD_CHANGE_PENALTY;
  }
  for (let i = 0; i < c; i += 1) {
    move[i * c + i] = -Infinity;
  }

  let total = Float64Array.from(logProbs.subarray(0, c));
  const back = new Int32Array(n * c);

  for (let t = 1; t < n; t += 1) {
    const next = new Float64Array(c);
    for (let j = 0; j < c; j += 1) {
      let best = -Infinity;
      let from = 0;
      for (let i = 0; i < c; i += 1) {
        const v = total[i] + move[i * c + j];
        if (v > best) {
          best = v;
          from = i;
        }
      }
      const stay = total[j] >= best;
      back[t * c + j] = stay ? j : from;
      next[j] = (stay ? total[j] : best) + logProbs[t * c + j];
    }
    total = next;
  }

  const path = new Int32Array(n);
  let bestLast = -Infinity;
  for (let j = 0; j < c; j += 1) {
    if (total[j] > bestLast) {
      bestLast = total[j];
      path[n - 1] = j;
    }
  }
  for (let t = n - 1; t > 0; t -= 1) {
    path[t - 1] = back[t * c + path[t]];
  }

  const out: RawChordSpan[] = [];
  let start = 0;
  for (let i = 1; i <= n; i += 1) {
    if (i === n || chordFamily(path[i]) !== chordFamily(path[start])) {
      const k = path[start];
      if (k !== NO_CHORD) {
        const fam = chordFamily(k);
        const same: number[] = [];
        for (let m = 0; m < CHORD_NUM_CLASSES; m += 1) {
          if (chordFamily(m) === fam) same.push(m);
        }
        let sumProb = 0;
        const per = new Float64Array(same.length);
        for (let r = start; r < i; r += 1) {
          for (let j = 0; j < same.length; j += 1) {
            const p = probs[r * c + same[j]];
            sumProb += p;
            per[j] += p;
          }
        }
        if (sumProb / (i - start) >= confidenceFloor) {
          let arg = 0;
          for (let j = 1; j < per.length; j += 1) {
            if (per[j] > per[arg]) arg = j;
          }
          const label = chordClassToName(same[arg]);
          if (label) {
            out.push({
              startSec: Math.round(bounds[start] * 10000) / 10000,
              endSec: Math.round(bounds[i] * 10000) / 10000,
              label,
            });
          }
        }
      }
      start = i;
    }
  }

  return out;
}

export async function suggestChordsFromNotes(
  notes: readonly RawNoteCandidate[],
  beatsSec: readonly number[],
  downbeatsSec: readonly number[],
  runChordModel: (features: { pcf: Float32Array; glob: Float32Array; n: number }) => Promise<Float32Array>,
  bigram?: GuitabChordBigram | null,
  options?: { fallbackBpm?: number | null; capo?: number },
): Promise<RawChordSpan[]> {
  // Use notes at/above default 0.50 confidence for clean chord estimation (falling back to all if sparse)
  const confidentNotes = notes.filter((n) => n.confidence >= 0.5);
  const workingNotes = confidentNotes.length >= 2 ? confidentNotes : notes;
  if (workingNotes.length === 0) return [];

  let end = 0;
  for (const n of workingNotes) {
    if (n.endSec > end) end = n.endSec;
  }
  if (end <= 0.2) return [];

  let effectiveBeats = beatsSec;
  if (effectiveBeats.length < 2) {
    const bpm =
      options?.fallbackBpm && options.fallbackBpm >= 40 && options.fallbackBpm <= 240
        ? options.fallbackBpm
        : 120;
    const period = 60 / bpm;
    effectiveBeats = arange(0, end + period, period);
  }

  const bounds = buildChordSegmentBounds(effectiveBeats, end);
  const features = buildChordModelFeatures(
    workingNotes,
    bounds,
    effectiveBeats,
    downbeatsSec,
    options?.capo ?? 0,
  );
  if (features.n <= 0) return [];

  const logits = await runChordModel(features);
  return decodeChordLogits(bounds, logits, features.n, bigram);
}
