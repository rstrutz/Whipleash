import type { CanonicalPitch } from '../db/schema';
import {
  DEFAULT_PAD_ROOTS,
  formatPitchForNotation,
  parsePitchFromInput,
  pitchToSemitone,
  type ChordNotation,
} from './pitch';

export const TUNER_WINDOW_SIZE = 4096;
export const TUNER_MIN_FREQ_HZ = 27.5; // A0 (safely below 5-string bass low B0 at 30.87 Hz)
export const TUNER_MAX_FREQ_HZ = 2093.0; // C7
export const TUNER_DEFAULT_REF_HZ = 440;
export const TUNER_MIN_REF_HZ = 430;
export const TUNER_MAX_REF_HZ = 450;
export const TUNER_IN_TUNE_CENTS = 3;
export const TUNER_REF_HZ_STORAGE_KEY = 'whipleash:tunerRefHz';

const DEFAULT_RMS_GATE = 0.008;
const DEFAULT_YIN_THRESHOLD = 0.15;
const FALLBACK_YIN_THRESHOLD = 0.21;
const DEFAULT_SMOOTH_WINDOW = 5;
const DEFAULT_SMOOTH_MAX_AGE_MS = 450;
const DEFAULT_HOLD_MS = 1200;

export interface YinDetectOptions {
  minFreqHz?: number;
  maxFreqHz?: number;
  rmsGate?: number;
  threshold?: number;
}

export interface PitchDetectionResult {
  frequencyHz: number;
  clarity: number;
  rms: number;
}

export interface TunerNoteReading {
  frequencyHz: number;
  midi: number;
  canonicalPitch: CanonicalPitch;
  noteName: string;
  octave: number;
  displayLabel: string;
  cents: number;
  inTune: boolean;
}

export interface SmoothedPitchSample {
  frequencyHz: number;
  clarity: number;
  held: boolean;
}

export interface TargetTuningString {
  canonicalPitch: CanonicalPitch;
  octave: number;
  midi: number;
  label: string;
}

export interface ResolvedTuningTarget {
  tuningLabel: string;
  strings: TargetTuningString[];
}

// ---------------------------------------------------------------------------
// Reusable Radix-2 Cooley-Tukey FFT Workspace (zero steady-state allocations)
// ---------------------------------------------------------------------------

interface FftWorkspace {
  size: number;
  bitRev: Uint32Array;
  cosTable: Float64Array;
  sinTable: Float64Array;
  aRe: Float64Array;
  aIm: Float64Array;
  bRe: Float64Array;
  bIm: Float64Array;
}

const fftWorkspaceCache = new Map<number, FftWorkspace>();

function getFftWorkspace(size: number): FftWorkspace {
  const cached = fftWorkspaceCache.get(size);
  if (cached) return cached;

  const bits = Math.round(Math.log2(size));
  const bitRev = new Uint32Array(size);
  for (let i = 0; i < size; i += 1) {
    let x = i;
    let rev = 0;
    for (let b = 0; b < bits; b += 1) {
      rev = (rev << 1) | (x & 1);
      x >>= 1;
    }
    bitRev[i] = rev;
  }

  const half = size >> 1;
  const cosTable = new Float64Array(half);
  const sinTable = new Float64Array(half);
  for (let i = 0; i < half; i += 1) {
    const angle = (-2 * Math.PI * i) / size;
    cosTable[i] = Math.cos(angle);
    sinTable[i] = Math.sin(angle);
  }

  const ws: FftWorkspace = {
    size,
    bitRev,
    cosTable,
    sinTable,
    aRe: new Float64Array(size),
    aIm: new Float64Array(size),
    bRe: new Float64Array(size),
    bIm: new Float64Array(size),
  };
  fftWorkspaceCache.set(size, ws);
  return ws;
}

function fftInPlace(
  re: Float64Array,
  im: Float64Array,
  ws: FftWorkspace,
  inverse: boolean,
): void {
  const n = ws.size;
  const { bitRev, cosTable, sinTable } = ws;

  for (let i = 0; i < n; i += 1) {
    const j = bitRev[i];
    if (j > i) {
      const tmpRe = re[i];
      re[i] = re[j];
      re[j] = tmpRe;
      const tmpIm = im[i];
      im[i] = im[j];
      im[j] = tmpIm;
    }
  }

  for (let len = 2; len <= n; len <<= 1) {
    const halfLen = len >> 1;
    const step = n / len;
    for (let i = 0; i < n; i += len) {
      let tableIdx = 0;
      for (let j = 0; j < halfLen; j += 1) {
        const wRe = cosTable[tableIdx];
        const wIm = inverse ? -sinTable[tableIdx] : sinTable[tableIdx];
        tableIdx += step;

        const uIdx = i + j;
        const vIdx = uIdx + halfLen;
        const tRe = re[vIdx] * wRe - im[vIdx] * wIm;
        const tIm = re[vIdx] * wIm + im[vIdx] * wRe;

        re[vIdx] = re[uIdx] - tRe;
        im[vIdx] = im[uIdx] - tIm;
        re[uIdx] += tRe;
        im[uIdx] += tIm;
      }
    }
  }

  if (inverse) {
    const invN = 1 / n;
    for (let i = 0; i < n; i += 1) {
      re[i] *= invN;
      im[i] *= invN;
    }
  }
}

function nextPowerOfTwo(n: number): number {
  let p = 1;
  while (p < n) p <<= 1;
  return p;
}

/**
 * Pure-TS FFT-accelerated YIN pitch detector over a 4096-sample analysis window.
 * Supports fundamental detection cleanly down to 5-string bass low B0 (30.87 Hz)
 * with parabolic lag refinement for sub-cent accuracy.
 */
export function detectPitchYin(
  rawSamples: Float32Array,
  rawSampleRate: number,
  options: YinDetectOptions = {},
): PitchDetectionResult | null {
  if (!rawSamples.length || !Number.isFinite(rawSampleRate) || rawSampleRate < 8000) {
    return null;
  }

  let samples = rawSamples;
  let sampleRate = rawSampleRate;

  // Decimate 2x on ultra-high sample rate interfaces (e.g. 96 kHz) so low B0 fits in lag range
  if (sampleRate > 64000 && samples.length >= 2048) {
    const halfLen = samples.length >> 1;
    const decimated = new Float32Array(halfLen);
    for (let i = 0; i < halfLen; i += 1) {
      decimated[i] = 0.5 * (samples[i * 2] + samples[i * 2 + 1]);
    }
    samples = decimated;
    sampleRate = rawSampleRate * 0.5;
  }

  const n = samples.length;
  if (n < 1024) return null;

  const minFreq = options.minFreqHz ?? TUNER_MIN_FREQ_HZ;
  const maxFreq = options.maxFreqHz ?? TUNER_MAX_FREQ_HZ;
  const rmsGate = options.rmsGate ?? DEFAULT_RMS_GATE;
  const threshold = options.threshold ?? DEFAULT_YIN_THRESHOLD;

  // 1. Remove DC offset and check RMS noise gate
  let mean = 0;
  for (let i = 0; i < n; i += 1) {
    mean += samples[i];
  }
  mean /= n;

  const centered = new Float64Array(n);
  const prefixSq = new Float64Array(n + 1);
  let sumSq = 0;
  for (let i = 0; i < n; i += 1) {
    const v = samples[i] - mean;
    centered[i] = v;
    sumSq += v * v;
    prefixSq[i + 1] = sumSq;
  }

  const rms = Math.sqrt(sumSq / n);
  if (!Number.isFinite(rms) || rms < rmsGate) {
    return null;
  }

  const halfN = n >> 1;
  const minTau = Math.max(2, Math.floor(sampleRate / maxFreq));
  const maxTau = Math.min(halfN - 1, Math.ceil(sampleRate / minFreq));
  if (maxTau <= minTau + 2) return null;

  // 2. Exact YIN difference function via FFT cross-correlation:
  //    d(tau) = E0 + E_tau - 2 * sum_{j=0}^{W-1} x[j] * x[j + tau]
  const W = halfN;
  const fftSize = nextPowerOfTwo(n + W);
  const ws = getFftWorkspace(fftSize);
  const { aRe, aIm, bRe, bIm } = ws;

  aRe.fill(0);
  aIm.fill(0);
  bRe.fill(0);
  bIm.fill(0);

  for (let i = 0; i < W; i += 1) {
    aRe[i] = centered[i];
  }
  for (let i = 0; i < n; i += 1) {
    bRe[i] = centered[i];
  }

  fftInPlace(aRe, aIm, ws, false);
  fftInPlace(bRe, bIm, ws, false);

  // R[k] = conj(A[k]) * B[k]
  for (let k = 0; k < fftSize; k += 1) {
    const ar = aRe[k];
    const ai = aIm[k];
    const br = bRe[k];
    const bi = bIm[k];
    aRe[k] = ar * br + ai * bi;
    aIm[k] = ar * bi - ai * br;
  }

  fftInPlace(aRe, aIm, ws, true);

  // 3. Cumulative Mean Normalized Difference Function (CMNDF)
  const cmndf = new Float64Array(maxTau + 1);
  cmndf[0] = 1;
  const energy0 = prefixSq[W];
  let runningSum = 0;

  for (let tau = 1; tau <= maxTau; tau += 1) {
    const energyTau = prefixSq[tau + W] - prefixSq[tau];
    const diff = Math.max(0, energy0 + energyTau - 2 * aRe[tau]);
    runningSum += diff;
    cmndf[tau] = runningSum > 1e-12 ? (diff * tau) / runningSum : 1;
  }

  // 4. First local minimum below threshold (with strict periodic fallback)
  let bestTau = -1;
  for (let tau = minTau; tau <= maxTau; tau += 1) {
    if (cmndf[tau] < threshold) {
      while (tau + 1 <= maxTau && cmndf[tau + 1] < cmndf[tau]) {
        tau += 1;
      }
      bestTau = tau;
      break;
    }
  }

  if (bestTau === -1) {
    let globalMinVal = Infinity;
    let globalMinTau = -1;
    for (let tau = minTau; tau <= maxTau; tau += 1) {
      if (cmndf[tau] < globalMinVal) {
        globalMinVal = cmndf[tau];
        globalMinTau = tau;
      }
    }
    if (globalMinTau !== -1 && globalMinVal <= FALLBACK_YIN_THRESHOLD) {
      bestTau = globalMinTau;
    } else {
      return null;
    }
  }

  const clarity = Math.max(0, Math.min(1, 1 - cmndf[bestTau]));

  // 5. Parabolic interpolation around local minimum for sub-sample precision
  let refinedTau = bestTau;
  if (bestTau > 1 && bestTau < maxTau) {
    const y0 = cmndf[bestTau - 1];
    const y1 = cmndf[bestTau];
    const y2 = cmndf[bestTau + 1];
    const denom = y0 - 2 * y1 + y2;
    if (Math.abs(denom) > 1e-12) {
      const shift = 0.5 * ((y0 - y2) / denom);
      if (Number.isFinite(shift) && Math.abs(shift) <= 0.5) {
        refinedTau = bestTau + shift;
      }
    }
  }

  const frequencyHz = sampleRate / refinedTau;
  if (!Number.isFinite(frequencyHz) || frequencyHz < minFreq * 0.9 || frequencyHz > maxFreq * 1.1) {
    return null;
  }

  return {
    frequencyHz,
    clarity,
    rms,
  };
}

// ---------------------------------------------------------------------------
// Calibration Persistence & Note Conversion
// ---------------------------------------------------------------------------

export function clampTunerRefHz(
  hz: number,
  fallback = TUNER_DEFAULT_REF_HZ,
): number {
  if (!Number.isFinite(hz)) return fallback;
  return Math.min(TUNER_MAX_REF_HZ, Math.max(TUNER_MIN_REF_HZ, Math.round(hz)));
}

export function readTunerRefHz(): number {
  if (typeof window === 'undefined') return TUNER_DEFAULT_REF_HZ;
  try {
    const raw = window.localStorage.getItem(TUNER_REF_HZ_STORAGE_KEY);
    if (raw === null) return TUNER_DEFAULT_REF_HZ;
    return clampTunerRefHz(Number(raw), TUNER_DEFAULT_REF_HZ);
  } catch {
    return TUNER_DEFAULT_REF_HZ;
  }
}

export function writeTunerRefHz(hz: number): number {
  const clean = clampTunerRefHz(hz);
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(TUNER_REF_HZ_STORAGE_KEY, String(clean));
    } catch {
      // Ignore storage quota/private-mode errors
    }
  }
  return clean;
}

/**
 * Converts a detected frequency (Hz) into note name, octave, and signed cents
 * respecting A4 calibration (`430–450 Hz`) and `whipleash:chordNotation` (`B/Bb` <-> `H/B`).
 */
export function frequencyToTunerReading(
  frequencyHz: number,
  refHz = TUNER_DEFAULT_REF_HZ,
  notation: ChordNotation = 'intl',
): TunerNoteReading | null {
  if (!Number.isFinite(frequencyHz) || frequencyHz <= 0) return null;
  const safeRef = clampTunerRefHz(refHz);
  const midiFloat = 69 + 12 * Math.log2(frequencyHz / safeRef);
  if (!Number.isFinite(midiFloat)) return null;

  const midi = Math.round(midiFloat);
  const rawCents = (midiFloat - midi) * 100;
  const cents = Math.max(-50, Math.min(50, Math.round(rawCents)));

  const pitchClass = ((midi % 12) + 12) % 12;
  const octave = Math.floor(midi / 12) - 1;
  const canonicalPitch = DEFAULT_PAD_ROOTS[pitchClass];
  const noteName = formatPitchForNotation(canonicalPitch, notation);

  return {
    frequencyHz,
    midi,
    canonicalPitch,
    noteName,
    octave,
    displayLabel: `${noteName}${octave}`,
    cents: Object.is(cents, -0) ? 0 : cents,
    inTune: Math.abs(cents) <= TUNER_IN_TUNE_CENTS,
  };
}

export function formatCentsReadout(cents: number): string {
  const rounded = Math.max(-50, Math.min(50, Math.round(cents)));
  if (rounded === 0) return '0¢';
  return rounded > 0 ? `+${rounded}¢` : `${rounded}¢`;
}

// ---------------------------------------------------------------------------
// Median Smoother & Brief Note Hold (Eliminates Room Jitter)
// ---------------------------------------------------------------------------

export class TunerSmoother {
  private readonly windowSize: number;
  private readonly maxAgeMs: number;
  private readonly holdMs: number;
  private readonly history: Array<{ frequencyHz: number; clarity: number; atMs: number }> = [];
  private lastLocked: { frequencyHz: number; clarity: number; atMs: number } | null = null;

  constructor(options?: { windowSize?: number; maxAgeMs?: number; holdMs?: number }) {
    this.windowSize = options?.windowSize ?? DEFAULT_SMOOTH_WINDOW;
    this.maxAgeMs = options?.maxAgeMs ?? DEFAULT_SMOOTH_MAX_AGE_MS;
    this.holdMs = options?.holdMs ?? DEFAULT_HOLD_MS;
  }

  reset(): void {
    this.history.length = 0;
    this.lastLocked = null;
  }

  push(
    sample: Pick<PitchDetectionResult, 'frequencyHz' | 'clarity'> | null,
    nowMs: number,
  ): SmoothedPitchSample | null {
    // Expire stale history samples
    while (this.history.length > 0 && nowMs - this.history[0].atMs > this.maxAgeMs) {
      this.history.shift();
    }

    if (!sample) {
      if (this.lastLocked && nowMs - this.lastLocked.atMs <= this.holdMs) {
        return {
          frequencyHz: this.lastLocked.frequencyHz,
          clarity: this.lastLocked.clarity,
          held: true,
        };
      }
      this.lastLocked = null;
      return null;
    }

    this.history.push({
      frequencyHz: sample.frequencyHz,
      clarity: sample.clarity,
      atMs: nowMs,
    });
    if (this.history.length > this.windowSize) {
      this.history.shift();
    }

    const sortedFreqs = this.history.map((h) => h.frequencyHz).sort((a, b) => a - b);
    const mid = sortedFreqs.length >> 1;
    const medianFreq =
      sortedFreqs.length % 2 === 1
        ? sortedFreqs[mid]
        : 0.5 * (sortedFreqs[mid - 1] + sortedFreqs[mid]);

    this.lastLocked = {
      frequencyHz: medianFreq,
      clarity: sample.clarity,
      atMs: nowMs,
    };

    return {
      frequencyHz: medianFreq,
      clarity: sample.clarity,
      held: false,
    };
  }
}

// ---------------------------------------------------------------------------
// Passive Target-String Tuning Strip Resolver (Zero Synth)
// ---------------------------------------------------------------------------

type OpenStringSpec = readonly [CanonicalPitch, number];

const GUITAR_TUNING_MAP: Record<string, readonly OpenStringSpec[]> = {
  'e std': [
    ['E', 2],
    ['A', 2],
    ['D', 3],
    ['G', 3],
    ['B', 3],
    ['E', 4],
  ],
  standard: [
    ['E', 2],
    ['A', 2],
    ['D', 3],
    ['G', 3],
    ['B', 3],
    ['E', 4],
  ],
  eb: [
    ['Eb', 2],
    ['Ab', 2],
    ['Db', 3],
    ['Gb', 3],
    ['Bb', 3],
    ['Eb', 4],
  ],
  'eb std': [
    ['Eb', 2],
    ['Ab', 2],
    ['Db', 3],
    ['Gb', 3],
    ['Bb', 3],
    ['Eb', 4],
  ],
  'd std': [
    ['D', 2],
    ['G', 2],
    ['C', 3],
    ['F', 3],
    ['A', 3],
    ['D', 4],
  ],
  'drop d': [
    ['D', 2],
    ['A', 2],
    ['D', 3],
    ['G', 3],
    ['B', 3],
    ['E', 4],
  ],
  'drop c#': [
    ['C#', 2],
    ['G#', 2],
    ['C#', 3],
    ['F#', 3],
    ['Bb', 3],
    ['Eb', 4],
  ],
  'drop db': [
    ['Db', 2],
    ['Ab', 2],
    ['Db', 3],
    ['Gb', 3],
    ['Bb', 3],
    ['Eb', 4],
  ],
  'drop c': [
    ['C', 2],
    ['G', 2],
    ['C', 3],
    ['F', 3],
    ['A', 3],
    ['D', 4],
  ],
  dadgad: [
    ['D', 2],
    ['A', 2],
    ['D', 3],
    ['G', 3],
    ['A', 3],
    ['D', 4],
  ],
  'open g': [
    ['D', 2],
    ['G', 2],
    ['D', 3],
    ['G', 3],
    ['B', 3],
    ['D', 4],
  ],
  'open e': [
    ['E', 2],
    ['B', 2],
    ['E', 3],
    ['G#', 3],
    ['B', 3],
    ['E', 4],
  ],
  'open d': [
    ['D', 2],
    ['A', 2],
    ['D', 3],
    ['F#', 3],
    ['A', 3],
    ['D', 4],
  ],
  'c std': [
    ['C', 2],
    ['F', 2],
    ['Bb', 2],
    ['Eb', 3],
    ['G', 3],
    ['C', 4],
  ],
  'drop b': [
    ['B', 1],
    ['F#', 2],
    ['B', 2],
    ['E', 3],
    ['G#', 3],
    ['C#', 4],
  ],
  '7-str std (beadgbe)': [
    ['B', 1],
    ['E', 2],
    ['A', 2],
    ['D', 3],
    ['G', 3],
    ['B', 3],
    ['E', 4],
  ],
  '7-str drop a': [
    ['A', 1],
    ['E', 2],
    ['A', 2],
    ['D', 3],
    ['G', 3],
    ['B', 3],
    ['E', 4],
  ],
};

const BASS_TUNING_MAP: Record<string, readonly OpenStringSpec[]> = {
  'e std': [
    ['E', 1],
    ['A', 1],
    ['D', 2],
    ['G', 2],
  ],
  standard: [
    ['E', 1],
    ['A', 1],
    ['D', 2],
    ['G', 2],
  ],
  'drop d': [
    ['D', 1],
    ['A', 1],
    ['D', 2],
    ['G', 2],
  ],
  eb: [
    ['Eb', 1],
    ['Ab', 1],
    ['Db', 2],
    ['Gb', 2],
  ],
  'd std': [
    ['D', 1],
    ['G', 1],
    ['C', 2],
    ['F', 2],
  ],
  'drop c': [
    ['C', 1],
    ['G', 1],
    ['C', 2],
    ['F', 2],
  ],
  '5-str std (beadg)': [
    ['B', 0],
    ['E', 1],
    ['A', 1],
    ['D', 2],
    ['G', 2],
  ],
  '5-str drop a': [
    ['A', 0],
    ['E', 1],
    ['A', 1],
    ['D', 2],
    ['G', 2],
  ],
};

function specToTargetStrings(
  specs: readonly OpenStringSpec[],
  notation: ChordNotation,
): TargetTuningString[] {
  return specs.map(([canonicalPitch, octave]) => {
    const midi = (octave + 1) * 12 + pitchToSemitone(canonicalPitch);
    const note = formatPitchForNotation(canonicalPitch, notation);
    return {
      canonicalPitch,
      octave,
      midi,
      label: `${note}${octave}`,
    };
  });
}

function parseExplicitStringSequence(
  raw: string,
  isBass: boolean,
  notation: ChordNotation,
): TargetTuningString[] | null {
  const tokens = raw.split(/[\s,-]+/).filter(Boolean);
  if (tokens.length < 4 || tokens.length > 7) return null;

  const parsed: Array<{ pitch: CanonicalPitch; explicitOctave?: number }> = [];
  for (const tok of tokens) {
    const match = /^([A-Ga-gHh][#b♯♭]?)(\d)?$/.exec(tok);
    if (!match) return null;
    const pitch =
      parsePitchFromInput(match[1], 'intl', { allowLowercase: true }) ??
      (match[1].toUpperCase() === 'H' ? 'B' : null);
    if (!pitch) return null;
    parsed.push({
      pitch,
      explicitOctave: match[2] !== undefined ? Number(match[2]) : undefined,
    });
  }

  let currentOctave = isBass ? (tokens.length >= 5 && parsed[0].pitch === 'B' ? 0 : 1) : 2;
  let prevSemitone = -1;

  const specs: OpenStringSpec[] = parsed.map(({ pitch, explicitOctave }) => {
    const semi = pitchToSemitone(pitch);
    if (explicitOctave !== undefined) {
      currentOctave = explicitOctave;
    } else if (prevSemitone !== -1 && semi <= prevSemitone) {
      currentOctave += 1;
    }
    prevSemitone = semi;
    return [pitch, currentOctave];
  });

  return specToTargetStrings(specs, notation);
}

/**
 * Resolves a song's tuning label (e.g. "Drop D", "E Std", "5-Str Std (BEADG)", or
 * explicit note list like "D A D G B E") into passive target-string hints for the tuner.
 */
export function resolveTuningTargetStrings(
  tuning?: string | null,
  instrument?: string | null,
  notation: ChordNotation = 'intl',
): ResolvedTuningTarget | null {
  if (!tuning) return null;
  const trimmed = tuning.trim();
  if (!trimmed) return null;

  const lower = trimmed.toLowerCase().replace(/\s+/g, ' ');
  const isBass = Boolean(
    (instrument && /bass/i.test(instrument)) || /5-str|beadg|bass/i.test(lower),
  );

  if (isBass && BASS_TUNING_MAP[lower]) {
    return {
      tuningLabel: trimmed,
      strings: specToTargetStrings(BASS_TUNING_MAP[lower], notation),
    };
  }
  if (GUITAR_TUNING_MAP[lower]) {
    return {
      tuningLabel: trimmed,
      strings: specToTargetStrings(GUITAR_TUNING_MAP[lower], notation),
    };
  }
  if (BASS_TUNING_MAP[lower]) {
    return {
      tuningLabel: trimmed,
      strings: specToTargetStrings(BASS_TUNING_MAP[lower], notation),
    };
  }

  const explicit = parseExplicitStringSequence(trimmed, isBass, notation);
  if (explicit) {
    return {
      tuningLabel: trimmed,
      strings: explicit,
    };
  }

  return null;
}
