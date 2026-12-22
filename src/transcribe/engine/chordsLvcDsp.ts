import {
  FLAT_CHROMATIC_SCALE,
  SHARP_CHROMATIC_SCALE,
  parsePitchFromInput,
} from '../../music/pitch';
import type { RawChordSpan } from './types';

// Exact TypeScript port of Music X Lab ISMIR 2019 Large-Vocabulary Chord Recognition
// (`d0d0d9/prisjam-models` `chords_lvc.onnx` + `chords_lvc.json`, MIT License):
// - Input: `cqt` float32 `[1, frames, 252]` (linear magnitude CQT, sr=22050, hop=512, 36 bpo,
//   sliced `[18..270)` from `fmin=23.12465141947715 Hz` (F#0) -> 7 octaves starting at C1 = 32.7032 Hz)
// - Outputs (already softmaxed probabilities):
//   `triad [frames, 73]`, `bass [frames, 13]`, `seventh [frames, 4]`,
//   `ninth [frames, 4]`, `eleventh [frames, 3]`, `thirteenth [frames, 3]`
// - Decoding: 6-head log-probability Viterbi with `change_penalty = 30.0` over the 301-chord dictionary.

export const CHORDS_LVC_SAMPLE_RATE = 22050;
export const CHORDS_LVC_HOP = 512;
export const CHORDS_LVC_FPS = CHORDS_LVC_SAMPLE_RATE / CHORDS_LVC_HOP; // ~43.06640625
export const CHORDS_LVC_BINS_PER_OCTAVE = 36;
export const CHORDS_LVC_FMIN_RAW = 23.12465141947715; // F#0
export const CHORDS_LVC_SLICE_START = 18;
export const CHORDS_LVC_N_BINS = 252; // 7 octaves (C1..B7)
export const CHORDS_LVC_OCTAVES = 7;
export const CHORDS_LVC_DEFAULT_CHANGE_PENALTY = 30.0;
export const CHORDS_LVC_WINDOW_FRAMES = 1000; // Matches upstream LSTM_TRAIN_LENGTH (~23.2 s)
export const CHORDS_LVC_WINDOW_BORDER = 128; // ~3.0 s interior overlap context
export const CHORDS_LVC_MIN_SPAN_SEC = 0.15;

export const CHORDS_LVC_HEAD_WIDTHS = [73, 13, 4, 4, 3, 3] as const;

export interface ChordsLvcVocabConfig {
  name: string;
  sample_rate: number;
  hop: number;
  fmin: number;
  n_bins: number;
  bins_per_octave: number;
  slice_start: number;
  slice_len: number;
  change_penalty: number;
  chords: readonly string[];
  heads: ReadonlyArray<readonly number[]>;
}

export interface ChordsLvcHeadsOutput {
  triad: Float32Array;
  bass: Float32Array;
  seventh: Float32Array;
  ninth: Float32Array;
  eleventh: Float32Array;
  thirteenth: Float32Array;
}

interface SparseTopOctaveKernel {
  nfft: number;
  bins: Uint16Array[];
  re: Float64Array[];
  im: Float64Array[];
}

interface Radix2FftWorkspace {
  n: number;
  rev: Uint32Array;
  cos: Float64Array;
  sin: Float64Array;
}

let cachedFft1024: Radix2FftWorkspace | null = null;
let cachedTopKernel: SparseTopOctaveKernel | null = null;
let cachedDecimateTaps: Float64Array | null = null;

function getFftWorkspace(n: number): Radix2FftWorkspace {
  if (n === 1024 && cachedFft1024) return cachedFft1024;
  const rev = new Uint32Array(n);
  const bits = Math.round(Math.log2(n));
  for (let i = 0; i < n; i += 1) {
    let r = 0;
    for (let b = 0; b < bits; b += 1) {
      r |= ((i >> b) & 1) << (bits - 1 - b);
    }
    rev[i] = r;
  }
  const half = n >> 1;
  const cos = new Float64Array(half);
  const sin = new Float64Array(half);
  for (let i = 0; i < half; i += 1) {
    const angle = (-2 * Math.PI * i) / n;
    cos[i] = Math.cos(angle);
    sin[i] = Math.sin(angle);
  }
  const ws: Radix2FftWorkspace = { n, rev, cos, sin };
  if (n === 1024) cachedFft1024 = ws;
  return ws;
}

function fftForwardInPlace(ws: Radix2FftWorkspace, re: Float64Array, im: Float64Array): void {
  const { n, rev, cos, sin } = ws;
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
      let tableIdx = 0;
      for (let k = 0; k < half; k += 1) {
        const wr = cos[tableIdx];
        const wi = sin[tableIdx];
        tableIdx += step;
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

function getSparseTopOctaveKernel(): SparseTopOctaveKernel {
  if (cachedTopKernel) return cachedTopKernel;

  const nfft = 1024;
  const sr = CHORDS_LVC_SAMPLE_RATE;
  const bpo = CHORDS_LVC_BINS_PER_OCTAVE;
  const fminC1 = CHORDS_LVC_FMIN_RAW * Math.pow(2, CHORDS_LVC_SLICE_START / bpo);
  const topFmin = fminC1 * Math.pow(2, CHORDS_LVC_OCTAVES - 1); // C7 ≈ 2093 Hz
  const Q = 1 / (Math.pow(2, 1 / bpo) - 1);
  const ws = getFftWorkspace(nfft);

  const bins: Uint16Array[] = [];
  const reList: Float64Array[] = [];
  const imList: Float64Array[] = [];

  for (let r = 0; r < bpo; r += 1) {
    const fk = topFmin * Math.pow(2, r / bpo);
    const Nk = Math.min(nfft, Math.max(8, Math.ceil((Q * sr) / fk)));
    const kr = new Float64Array(nfft);
    const ki = new Float64Array(nfft);
    const start = Math.floor((nfft - Nk) / 2);

    let l1 = 0;
    for (let n = 0; n < Nk; n += 1) {
      const w = 0.5 - 0.5 * Math.cos((2 * Math.PI * n) / Nk);
      l1 += w;
      const phase = (2 * Math.PI * fk * (n - Nk / 2)) / sr;
      kr[start + n] = w * Math.cos(phase);
      ki[start + n] = w * Math.sin(phase);
    }

    const scale = Math.sqrt(Nk) / (Math.max(1e-9, l1) * nfft);
    for (let i = 0; i < nfft; i += 1) {
      kr[i] *= scale;
      ki[i] *= scale;
    }

    fftForwardInPlace(ws, kr, ki);

    let maxMag = 0;
    for (let m = 0; m < nfft; m += 1) {
      const mag = Math.hypot(kr[m], ki[m]);
      if (mag > maxMag) maxMag = mag;
    }

    const thresh = maxMag * 0.005;
    const keptBins: number[] = [];
    const keptRe: number[] = [];
    const keptIm: number[] = [];
    for (let m = 0; m < nfft; m += 1) {
      if (Math.hypot(kr[m], ki[m]) > thresh) {
        keptBins.push(m);
        keptRe.push(kr[m]);
        keptIm.push(-ki[m]); // conjugate for correlation in frequency domain
      }
    }

    bins.push(Uint16Array.from(keptBins));
    reList.push(Float64Array.from(keptRe));
    imList.push(Float64Array.from(keptIm));
  }

  cachedTopKernel = { nfft, bins, re: reList, im: imList };
  return cachedTopKernel;
}

function getHalfBandFirTaps(): Float64Array {
  if (cachedDecimateTaps) return cachedDecimateTaps;
  const half = 15; // 31-tap Blackman-windowed sinc anti-aliasing lowpass at 0.46 Nyquist
  const len = half * 2 + 1;
  const taps = new Float64Array(len);
  const cutoff = 0.46;
  let sum = 0;
  for (let i = 0; i < len; i += 1) {
    const k = i - half;
    const sinc = k === 0 ? 2 * cutoff : Math.sin(2 * Math.PI * cutoff * k) / (Math.PI * k);
    const u = i / (len - 1);
    const win = 0.42 - 0.5 * Math.cos(2 * Math.PI * u) + 0.08 * Math.cos(4 * Math.PI * u);
    const v = sinc * win;
    taps[i] = v;
    sum += v;
  }
  const norm = sum > 0 ? Math.SQRT2 / sum : Math.SQRT2;
  for (let i = 0; i < len; i += 1) {
    taps[i] *= norm;
  }
  cachedDecimateTaps = taps;
  return taps;
}

function decimateBy2EnergyPreserving(src: Float64Array): Float64Array {
  const taps = getHalfBandFirTaps();
  const half = (taps.length - 1) >> 1;
  const outLen = Math.ceil(src.length / 2);
  const out = new Float64Array(outLen);
  const srcLen = src.length;

  for (let i = 0; i < outLen; i += 1) {
    const center = i * 2;
    let acc = 0;
    for (let t = 0; t < taps.length; t += 1) {
      const idx = center + t - half;
      if (idx >= 0 && idx < srcLen) {
        acc += src[idx] * taps[t];
      }
    }
    out[i] = acc;
  }

  return out;
}

/**
 * Computes the exact 252-bin linear-magnitude CQT expected by `chords_lvc.onnx`
 * (`sr = 22050`, `hop = 512`, `36 bins/octave`, 7 octaves from `C1 = 32.7032 Hz`).
 * Because `hop = 512 = 8 * 2^6`, every octave has an exact integer hop (`512..8`).
 */
export function computeChordsLvcCqt(
  pcm22050: Float32Array,
  onProgress?: (fraction: number) => void,
): { data: Float32Array; frames: number } {
  if (pcm22050.length === 0) {
    return { data: new Float32Array(0), frames: 0 };
  }

  const kernel = getSparseTopOctaveKernel();
  const ws = getFftWorkspace(kernel.nfft);
  const bpo = CHORDS_LVC_BINS_PER_OCTAVE;
  const nfft = kernel.nfft;
  const half = nfft >> 1;

  const re = new Float64Array(nfft);
  const im = new Float64Array(nfft);
  let sig: Float64Array<ArrayBufferLike> = Float64Array.from(pcm22050);
  let curHop = CHORDS_LVC_HOP;

  const octavesOut: Array<{ arr: Float32Array; frames: number }> = [];

  for (let oct = 0; oct < CHORDS_LVC_OCTAVES; oct += 1) {
    const frames = 1 + Math.floor(sig.length / curHop);
    const arr = new Float32Array(frames * bpo);

    for (let t = 0; t < frames; t += 1) {
      const s0 = t * curHop - half;
      for (let i = 0; i < nfft; i += 1) {
        const j = s0 + i;
        re[i] = j >= 0 && j < sig.length ? sig[j] : 0;
        im[i] = 0;
      }
      fftForwardInPlace(ws, re, im);

      for (let r = 0; r < bpo; r += 1) {
        const kBins = kernel.bins[r];
        const kRe = kernel.re[r];
        const kIm = kernel.im[r];
        let ar = 0;
        let ai = 0;
        for (let z = 0; z < kBins.length; z += 1) {
          const m = kBins[z];
          ar += re[m] * kRe[z] - im[m] * kIm[z];
          ai += re[m] * kIm[z] + im[m] * kRe[z];
        }
        arr[t * bpo + r] = Math.hypot(ar, ai);
      }
    }

    octavesOut.push({ arr, frames });
    onProgress?.((oct + 1) / CHORDS_LVC_OCTAVES);

    if (oct < CHORDS_LVC_OCTAVES - 1) {
      sig = decimateBy2EnergyPreserving(sig);
      curHop >>= 1;
    }
  }

  let T = Infinity;
  for (const o of octavesOut) {
    if (o.frames < T) T = o.frames;
  }
  if (!Number.isFinite(T) || T <= 0) {
    return { data: new Float32Array(0), frames: 0 };
  }

  const data = new Float32Array(T * CHORDS_LVC_N_BINS);
  for (let oct = 0; oct < CHORDS_LVC_OCTAVES; oct += 1) {
    const base = (CHORDS_LVC_OCTAVES - 1 - oct) * bpo;
    const { arr } = octavesOut[oct];
    for (let t = 0; t < T; t += 1) {
      const dstOff = t * CHORDS_LVC_N_BINS + base;
      const srcOff = t * bpo;
      for (let r = 0; r < bpo; r += 1) {
        data[dstOff + r] = arr[srcOff + r];
      }
    }
  }

  return { data, frames: T };
}

export interface ChordsLvcWindowPlan {
  startFrame: number;
  windowFrames: number;
  localKeepStart: number;
  localKeepEnd: number;
  globalKeepStart: number;
}

/**
 * Plans single-window (`<= 1000` frames) or overlapping `1000`-frame (`128`-frame context border)
 * windows for flat bounded peak memory on long desktop clips (strict `batch_size = 1`).
 */
export function planChordsLvcWindows(
  totalFrames: number,
  windowSize = CHORDS_LVC_WINDOW_FRAMES,
  border = CHORDS_LVC_WINDOW_BORDER,
): ChordsLvcWindowPlan[] {
  if (totalFrames <= 0) return [];
  if (totalFrames <= windowSize) {
    return [
      {
        startFrame: 0,
        windowFrames: totalFrames,
        localKeepStart: 0,
        localKeepEnd: totalFrames,
        globalKeepStart: 0,
      },
    ];
  }

  const plans: ChordsLvcWindowPlan[] = [];
  const usable = Math.max(1, windowSize - 2 * border);
  let nextGlobal = 0;

  while (nextGlobal < totalFrames) {
    if (nextGlobal === 0) {
      const keepEnd = Math.min(totalFrames, windowSize - border);
      plans.push({
        startFrame: 0,
        windowFrames: Math.min(totalFrames, windowSize),
        localKeepStart: 0,
        localKeepEnd: keepEnd,
        globalKeepStart: 0,
      });
      nextGlobal = keepEnd;
      continue;
    }

    const remaining = totalFrames - nextGlobal;
    const startFrame = Math.max(0, nextGlobal - border);
    const localKeepStart = nextGlobal - startFrame;
    const isFinal = remaining <= windowSize - localKeepStart;
    const windowFrames = Math.min(windowSize, totalFrames - startFrame);
    const keepLen = isFinal ? remaining : Math.min(remaining, usable);

    plans.push({
      startFrame,
      windowFrames,
      localKeepStart,
      localKeepEnd: localKeepStart + keepLen,
      globalKeepStart: nextGlobal,
    });
    nextGlobal += keepLen;
  }

  return plans;
}

/**
 * Runs `chords_lvc.onnx` window-by-window (`batch_size = 1`) and stitches the 6 probability heads.
 */
export async function runChordsLvcWindowed(
  cqtData: Float32Array,
  totalFrames: number,
  runWindow: (windowFlat: Float32Array, windowFrames: number) => Promise<ChordsLvcHeadsOutput>,
  onProgress?: (fraction: number) => void,
): Promise<ChordsLvcHeadsOutput> {
  const [w0, w1, w2, w3, w4, w5] = CHORDS_LVC_HEAD_WIDTHS;
  const out: ChordsLvcHeadsOutput = {
    triad: new Float32Array(totalFrames * w0),
    bass: new Float32Array(totalFrames * w1),
    seventh: new Float32Array(totalFrames * w2),
    ninth: new Float32Array(totalFrames * w3),
    eleventh: new Float32Array(totalFrames * w4),
    thirteenth: new Float32Array(totalFrames * w5),
  };
  if (totalFrames <= 0) return out;

  const plans = planChordsLvcWindows(totalFrames);
  for (let i = 0; i < plans.length; i += 1) {
    const p = plans[i];
    const slice = cqtData.slice(
      p.startFrame * CHORDS_LVC_N_BINS,
      (p.startFrame + p.windowFrames) * CHORDS_LVC_N_BINS,
    );
    const res = await runWindow(slice, p.windowFrames);
    const keepCount = p.localKeepEnd - p.localKeepStart;

    out.triad.set(
      res.triad.subarray(p.localKeepStart * w0, p.localKeepEnd * w0),
      p.globalKeepStart * w0,
    );
    out.bass.set(
      res.bass.subarray(p.localKeepStart * w1, p.localKeepEnd * w1),
      p.globalKeepStart * w1,
    );
    out.seventh.set(
      res.seventh.subarray(p.localKeepStart * w2, p.localKeepEnd * w2),
      p.globalKeepStart * w2,
    );
    out.ninth.set(
      res.ninth.subarray(p.localKeepStart * w3, p.localKeepEnd * w3),
      p.globalKeepStart * w3,
    );
    out.eleventh.set(
      res.eleventh.subarray(p.localKeepStart * w4, p.localKeepEnd * w4),
      p.globalKeepStart * w4,
    );
    out.thirteenth.set(
      res.thirteenth.subarray(p.localKeepStart * w5, p.localKeepEnd * w5),
      p.globalKeepStart * w5,
    );

    void keepCount;
    onProgress?.((i + 1) / plans.length);
  }

  return out;
}

const DEGREE_TO_SEMITONES: Readonly<Record<string, number>> = Object.freeze({
  '1': 0,
  b2: 1,
  '2': 2,
  '#2': 3,
  b3: 3,
  '3': 4,
  '4': 5,
  '#4': 6,
  b5: 6,
  '5': 7,
  '#5': 8,
  b6: 8,
  '6': 9,
  b7: 10,
  '7': 11,
});

const QUALITY_MAP: Readonly<Record<string, string>> = Object.freeze({
  maj: '',
  min: 'm',
  '7': '7',
  maj7: 'maj7',
  min7: 'm7',
  dim: 'dim',
  dim7: 'dim7',
  hdim7: 'm7b5',
  aug: 'aug',
  sus2: 'sus2',
  sus4: 'sus4',
  'sus4(b7)': '7sus4',
  '9': '9',
  maj9: 'maj9',
  min9: 'm9',
  '11': '11',
  '13': '13',
  '5': '5',
});

const CANONICAL_PITCH_TO_PC: Readonly<Record<string, number>> = Object.freeze({
  C: 0,
  'C#': 1,
  Db: 1,
  D: 2,
  'D#': 3,
  Eb: 3,
  E: 4,
  F: 5,
  'F#': 6,
  Gb: 6,
  G: 7,
  'G#': 8,
  Ab: 8,
  A: 9,
  'A#': 10,
  Bb: 10,
  B: 11,
});

/**
 * Idiomatic spelling preference for slash bass notes when no explicit key preference is passed.
 * Ensures e.g. `D:maj/3 -> D/F#`, `A:maj/3 -> A/C#`, `E:maj/3 -> E/G#`, `C:maj/b7 -> C/Bb`,
 * `F:maj/b7 -> F/Eb`, `Bb:maj/5 -> Bb/F`, `Eb:maj/3 -> Eb/G`.
 */
function shouldUseFlatBassForRoot(root: string, quality: string, bassDegree: string): boolean {
  if (root.endsWith('b')) return true;
  if (root.endsWith('#')) return false;
  if (bassDegree.startsWith('b')) return true;
  if (root === 'F') return true;
  if (root === 'C' && quality === 'min') return true;
  if (root === 'G' && quality === 'min') return true;
  if (root === 'D' && quality === 'min') return true;
  return false;
}

/**
 * Converts a raw `chords_lvc.json` Harte chord token (e.g. `D:maj/3`, `C:maj/5`, `G:sus4(b7)`,
 * `B:hdim7`, `Bb:min7`, `N`) into Whipleash's canonical Anglo-American `'B'`/`'Bb'` chord notation.
 */
export function formatLvcChordLabel(rawLabel: string, preferFlats?: boolean): string {
  const trimmed = rawLabel.trim();
  if (!trimmed || trimmed === 'N' || /^N\.?C\.?$/i.test(trimmed)) {
    return '';
  }

  const colonIdx = trimmed.indexOf(':');
  if (colonIdx <= 0) {
    const bareRoot = parsePitchFromInput(trimmed, 'intl');
    return bareRoot ?? '';
  }

  const rawRoot = trimmed.slice(0, colonIdx);
  const rest = trimmed.slice(colonIdx + 1);
  const parsedRoot = parsePitchFromInput(rawRoot, 'intl');
  if (!parsedRoot) return '';
  // Prefer musician-standard Bb over A# unless sharps are explicitly requested
  const canonicalRoot = parsedRoot === 'A#' && preferFlats !== false ? 'Bb' : parsedRoot;

  let rawQuality = rest;
  let bassDegree: string | null = null;
  const slashIdx = rest.indexOf('/');
  if (slashIdx >= 0) {
    rawQuality = rest.slice(0, slashIdx);
    bassDegree = rest.slice(slashIdx + 1);
  }

  const suffix = QUALITY_MAP[rawQuality];
  if (suffix === undefined) return '';

  let bassPart = '';
  if (bassDegree) {
    const semitoneDelta = DEGREE_TO_SEMITONES[bassDegree];
    const rootPc = CANONICAL_PITCH_TO_PC[canonicalRoot];
    if (semitoneDelta !== undefined && rootPc !== undefined && semitoneDelta !== 0) {
      const bassPc = (rootPc + semitoneDelta) % 12;
      const useFlats =
        preferFlats !== undefined
          ? preferFlats
          : shouldUseFlatBassForRoot(canonicalRoot, rawQuality, bassDegree);
      const bassPitch = useFlats ? FLAT_CHROMATIC_SCALE[bassPc] : SHARP_CHROMATIC_SCALE[bassPc];
      bassPart = `/${bassPitch}`;
    }
  }

  return `${canonicalRoot}${suffix}${bassPart}`;
}

export interface DecodeChordsLvcOptions {
  maxDurationSec?: number;
  changePenalty?: number;
  minSpanSec?: number;
  preferFlats?: boolean;
}

/**
 * Exact 6-head log-probability Viterbi decoder over the 301-chord `chords_lvc.json` vocabulary.
 * Emits clean, merged, musician-readable canonical Whipleash `'B'`/`'Bb'` `RawChordSpan[]`.
 */
export function decodeChordsLvcHeads(
  outputs: ChordsLvcHeadsOutput,
  totalFrames: number,
  vocab: ChordsLvcVocabConfig,
  options: DecodeChordsLvcOptions = {},
): RawChordSpan[] {
  const nChords = Math.min(vocab.chords.length, vocab.heads.length);
  if (totalFrames <= 0 || nChords === 0) return [];

  const sr = vocab.sample_rate > 0 ? vocab.sample_rate : CHORDS_LVC_SAMPLE_RATE;
  const hop = vocab.hop > 0 ? vocab.hop : CHORDS_LVC_HOP;
  const deltaSec = hop / sr;
  const maxDurationSec = options.maxDurationSec ?? totalFrames * deltaSec;
  const penalty =
    options.changePenalty ??
    (Number.isFinite(vocab.change_penalty) ? vocab.change_penalty : CHORDS_LVC_DEFAULT_CHANGE_PENALTY);
  const minSpanSec = options.minSpanSec ?? CHORDS_LVC_MIN_SPAN_SEC;

  const headArrays = [
    outputs.triad,
    outputs.bass,
    outputs.seventh,
    outputs.ninth,
    outputs.eleventh,
    outputs.thirteenth,
  ] as const;
  const [w0, w1, w2, w3, w4, w5] = CHORDS_LVC_HEAD_WIDTHS;
  const headWidths = [w0, w1, w2, w3, w4, w5] as const;

  const dpPrev = new Float64Array(nChords);
  const dpCurr = new Float64Array(nChords);
  const backPtr = new Int32Array(totalFrames * nChords);
  const EPS = 1e-12;

  for (let t = 0; t < totalFrames; t += 1) {
    let bestPrevIdx = 0;
    let bestPrevVal = -Infinity;
    if (t > 0) {
      for (let c = 0; c < nChords; c += 1) {
        if (dpPrev[c] > bestPrevVal) {
          bestPrevVal = dpPrev[c];
          bestPrevIdx = c;
        }
      }
    }

    const rowBase = t * nChords;
    const switchBase = bestPrevVal - penalty;

    for (let c = 0; c < nChords; c += 1) {
      const h = vocab.heads[c];
      let obs = 0;
      for (let k = 0; k < 6; k += 1) {
        const idx = h[k];
        if (idx >= 0 && idx < headWidths[k]) {
          const p = headArrays[k][t * headWidths[k] + idx];
          obs += Math.log(p > EPS ? p : EPS);
        }
      }

      if (t === 0) {
        dpCurr[c] = obs;
        backPtr[rowBase + c] = -1;
      } else {
        const stay = dpPrev[c];
        if (stay >= switchBase) {
          dpCurr[c] = stay + obs;
          backPtr[rowBase + c] = c;
        } else {
          dpCurr[c] = switchBase + obs;
          backPtr[rowBase + c] = bestPrevIdx;
        }
      }
    }

    dpPrev.set(dpCurr);
  }

  let bestEnd = 0;
  for (let c = 1; c < nChords; c += 1) {
    if (dpPrev[c] > dpPrev[bestEnd]) bestEnd = c;
  }

  const decodedIds = new Int32Array(totalFrames);
  decodedIds[totalFrames - 1] = bestEnd;
  for (let t = totalFrames - 2; t >= 0; t -= 1) {
    decodedIds[t] = backPtr[(t + 1) * nChords + decodedIds[t + 1]];
  }

  // Collapse consecutive identical chord labels & filter ultra-short flicker spans
  const spans: RawChordSpan[] = [];
  let runStart = 0;
  for (let t = 0; t < totalFrames; t += 1) {
    if (t + 1 < totalFrames && decodedIds[t + 1] === decodedIds[t]) {
      continue;
    }

    const label = formatLvcChordLabel(vocab.chords[decodedIds[t]], options.preferFlats);
    const startSec = Math.max(0, Math.min(maxDurationSec, runStart * deltaSec));
    const endSec = Math.max(startSec, Math.min(maxDurationSec, (t + 1) * deltaSec));
    runStart = t + 1;

    if (!label || endSec - startSec < minSpanSec) {
      continue;
    }

    const prev = spans[spans.length - 1];
    if (prev && prev.label === label && startSec - prev.endSec <= 0.1) {
      prev.endSec = Math.round(endSec * 1000) / 1000;
    } else {
      spans.push({
        startSec: Math.round(startSec * 1000) / 1000,
        endSec: Math.round(endSec * 1000) / 1000,
        label,
      });
    }
  }

  return spans;
}
