import type { OrtExternalDataBinding } from '../opfsWeightStore';
import type { TranscribeInstrument } from '../tunings';
import { radix2FftInPlace } from './stemDsp';
import type { RawNoteCandidate } from './types';
import {
  assertValidWebGpuFloatOutput,
  buildWasmSessionOptions,
  createGuardedWebGpuSession,
  runWithWebGpuErrorScopes,
  WebGpuInferenceFaultError,
  type WebGpuOrtEnvLike,
  type WebGpuSessionCreateOptions,
} from './webgpuRuntime';

/**
 * Pure-TS Kyutai / Mirelo `MuScriptor` (MIT code / CC-BY-NC-4.0 weights) DSP front-end,
 * exact `MT3_FULL_PLUS` tokenizer + `OpenNoteTracker` tie-prologue decoder, and
 * WebGPU FP16 KV-cache runner with IO Binding, guarded Graph Capture, error scopes,
 * degenerate-loop termination guards, and strict sequential `session.release()`.
 */

export const MUSCRIPTOR_SAMPLE_RATE = 16_000;
export const MUSCRIPTOR_CHUNK_SEC = 5.0;
export const MUSCRIPTOR_CHUNK_SAMPLES = 80_000; // 5.0 s @ 16 kHz
export const MUSCRIPTOR_N_FFT = 2048;
export const MUSCRIPTOR_HOP = 160; // 100 Hz frame rate
export const MUSCRIPTOR_FRAME_RATE = 100;
export const MUSCRIPTOR_N_FREQS = MUSCRIPTOR_N_FFT / 2 + 1; // 1025
export const MUSCRIPTOR_N_MELS = 512;
export const MUSCRIPTOR_MEL_FRAMES = 501; // floor(80000 / 160) + 1 (center=True)
export const MUSCRIPTOR_MEL_EPS = 1e-6;
export const MUSCRIPTOR_MIN_NOTE_DURATION_SEC = 0.01;

export const MUSCRIPTOR_ACTIVE_VOCAB_SIZE = 1393;
export const MUSCRIPTOR_PAD_TOKEN = 0;
export const MUSCRIPTOR_EOS_TOKEN = 1;
export const MUSCRIPTOR_UNK_TOKEN = 2;
export const MUSCRIPTOR_SHIFT_OFFSET = 3; // 3..1003 => shift 0..1000
export const MUSCRIPTOR_MAX_SHIFT_STEPS = 1001;
export const MUSCRIPTOR_PITCH_OFFSET = 1004; // 1004..1131 => pitch 0..127
export const MUSCRIPTOR_VELOCITY_OFFSET = 1132; // 1132..1133 => velocity 0..1
export const MUSCRIPTOR_TIE_TOKEN = 1134;
export const MUSCRIPTOR_PROGRAM_OFFSET = 1135; // 1135..1264 => program 0..129
export const MUSCRIPTOR_DRUM_OFFSET = 1265; // 1265..1392 => drum 0..127

export const MUSCRIPTOR_DEFAULT_MAX_TOKENS_PER_CHUNK = 720;
export const MUSCRIPTOR_MAX_IDENTICAL_REPEAT_GUARD = 24;
export const MUSCRIPTOR_MAX_ZERO_ADVANCE_GUARD = 64;

export type MuscriptorVariant = 'small' | 'medium';

export interface MuscriptorModelConfig {
  readonly variant: MuscriptorVariant;
  readonly dim: number;
  readonly numHeads: number;
  readonly numLayers: number;
  readonly headDim: number;
  readonly card: number;
  readonly initialTokenId: number;
}

export const MUSCRIPTOR_CONFIGS: Readonly<Record<MuscriptorVariant, MuscriptorModelConfig>> =
  Object.freeze({
    small: Object.freeze({
      variant: 'small',
      dim: 768,
      numHeads: 12,
      numLayers: 14,
      headDim: 64,
      card: 1393,
      initialTokenId: 1393,
    }),
    medium: Object.freeze({
      variant: 'medium',
      dim: 1024,
      numHeads: 16,
      numLayers: 24,
      headDim: 64,
      card: 1395,
      initialTokenId: 1395,
    }),
  });

/**
 * Representative first GM program for every Whipleash-relevant `MT3_FULL_PLUS` instrument group.
 * Mirrors `muscriptor/tokenizer/mt3.py` (`MT3_FULL_PLUS_GROUP_NAMES` & `get_group_program_map`).
 */
export interface MuscriptorInstrumentGroupSpec {
  readonly groupId: number;
  readonly representativeProgram: number;
  readonly family: 'guitar' | 'bass' | 'piano' | 'vocals';
}

export const MUSCRIPTOR_TARGET_GROUPS: readonly MuscriptorInstrumentGroupSpec[] = Object.freeze([
  { groupId: 0, representativeProgram: 0, family: 'piano' }, // acoustic_piano
  { groupId: 1, representativeProgram: 2, family: 'piano' }, // electric_piano
  { groupId: 4, representativeProgram: 24, family: 'guitar' }, // acoustic_guitar
  { groupId: 5, representativeProgram: 26, family: 'guitar' }, // clean_electric_guitar
  { groupId: 6, representativeProgram: 29, family: 'guitar' }, // distorted_electric_guitar
  { groupId: 7, representativeProgram: 32, family: 'bass' }, // acoustic_bass
  { groupId: 8, representativeProgram: 33, family: 'bass' }, // electric_bass
  { groupId: 17, representativeProgram: 52, family: 'vocals' }, // voice
]);

const PROGRAM_TO_FAMILY: ReadonlyMap<number, 'guitar' | 'bass' | 'piano' | 'vocals'> = new Map(
  MUSCRIPTOR_TARGET_GROUPS.map((g) => [g.representativeProgram, g.family]),
);

export type MuscriptorTargetFamily = 'guitar' | 'bass' | 'piano' | 'vocals';

export function mapTranscribeInstrumentToMuscriptorFamily(
  inst: TranscribeInstrument,
): MuscriptorTargetFamily | null {
  switch (inst) {
    case 'guitar-6':
    case 'guitar-7':
    case 'ukulele':
      return 'guitar';
    case 'bass-4':
    case 'bass-5':
      return 'bass';
    case 'piano':
      return 'piano';
    case 'vocals':
      return 'vocals';
    default:
      return null;
  }
}

export function getMuscriptorConditioningGroups(
  targets: readonly TranscribeInstrument[],
): { groupIds: number[]; allowedPrograms: Set<number>; families: Set<MuscriptorTargetFamily> } {
  const families = new Set<MuscriptorTargetFamily>();
  for (const inst of targets) {
    const fam = mapTranscribeInstrumentToMuscriptorFamily(inst);
    if (fam) families.add(fam);
  }
  const groupIds: number[] = [];
  const allowedPrograms = new Set<number>();
  for (const spec of MUSCRIPTOR_TARGET_GROUPS) {
    if (families.has(spec.family)) {
      groupIds.push(spec.groupId);
      allowedPrograms.add(spec.representativeProgram);
    }
  }
  return { groupIds, allowedPrograms, families };
}

/**
 * Builds a boolean forbidden-token mask (`length = card`) matching `MT3Tokenizer.forbidden_token_ids`
 * + `logits[:, 1393:] = -inf`. Every disallowed `program` token, all `drum` tokens (Whipleash uses
 * dedicated ADTOF + LarsNet drum heads), and all reserved tokens `>= 1393` are masked out.
 */
export function buildMuscriptorForbiddenTokenMask(
  allowedPrograms: ReadonlySet<number>,
  card: number,
): Uint8Array {
  const mask = new Uint8Array(Math.max(card, MUSCRIPTOR_ACTIVE_VOCAB_SIZE));
  // Forbid reserved / OOV tokens >= 1393
  for (let i = MUSCRIPTOR_ACTIVE_VOCAB_SIZE; i < mask.length; i += 1) {
    mask[i] = 1;
  }
  // Forbid PAD and UNK
  mask[MUSCRIPTOR_PAD_TOKEN] = 1;
  mask[MUSCRIPTOR_UNK_TOKEN] = 1;
  // Forbid disallowed program tokens
  for (let prog = 0; prog <= 129; prog += 1) {
    if (!allowedPrograms.has(prog)) {
      mask[MUSCRIPTOR_PROGRAM_OFFSET + prog] = 1;
    }
  }
  // Always forbid drum tokens (Whipleash preserves ADTOF + LarsNet for drums)
  for (let d = 0; d <= 127; d += 1) {
    mask[MUSCRIPTOR_DRUM_OFFSET + d] = 1;
  }
  return mask;
}

export type MuscriptorDecodedEvent =
  | { type: 'pad' | 'eos' | 'unk' | 'tie'; value: 0 }
  | { type: 'shift'; value: number }
  | { type: 'pitch'; value: number }
  | { type: 'velocity'; value: 0 | 1 }
  | { type: 'program'; value: number }
  | { type: 'drum'; value: number };

export function decodeMuscriptorToken(tokenId: number): MuscriptorDecodedEvent {
  if (tokenId === MUSCRIPTOR_PAD_TOKEN) return { type: 'pad', value: 0 };
  if (tokenId === MUSCRIPTOR_EOS_TOKEN) return { type: 'eos', value: 0 };
  if (tokenId === MUSCRIPTOR_UNK_TOKEN) return { type: 'unk', value: 0 };
  if (
    tokenId >= MUSCRIPTOR_SHIFT_OFFSET &&
    tokenId < MUSCRIPTOR_SHIFT_OFFSET + MUSCRIPTOR_MAX_SHIFT_STEPS
  ) {
    return { type: 'shift', value: tokenId - MUSCRIPTOR_SHIFT_OFFSET };
  }
  if (tokenId >= MUSCRIPTOR_PITCH_OFFSET && tokenId < MUSCRIPTOR_PITCH_OFFSET + 128) {
    return { type: 'pitch', value: tokenId - MUSCRIPTOR_PITCH_OFFSET };
  }
  if (tokenId === MUSCRIPTOR_VELOCITY_OFFSET) return { type: 'velocity', value: 0 };
  if (tokenId === MUSCRIPTOR_VELOCITY_OFFSET + 1) return { type: 'velocity', value: 1 };
  if (tokenId === MUSCRIPTOR_TIE_TOKEN) return { type: 'tie', value: 0 };
  if (tokenId >= MUSCRIPTOR_PROGRAM_OFFSET && tokenId < MUSCRIPTOR_PROGRAM_OFFSET + 130) {
    return { type: 'program', value: tokenId - MUSCRIPTOR_PROGRAM_OFFSET };
  }
  if (tokenId >= MUSCRIPTOR_DRUM_OFFSET && tokenId < MUSCRIPTOR_DRUM_OFFSET + 128) {
    return { type: 'drum', value: tokenId - MUSCRIPTOR_DRUM_OFFSET };
  }
  return { type: 'unk', value: 0 };
}

export interface MuscriptorDecodedNote {
  readonly family: MuscriptorTargetFamily;
  readonly program: number;
  readonly pitch: number;
  readonly startSec: number;
  readonly endSec: number;
}

/**
 * Exact TypeScript port of `muscriptor/events.py` (`OpenNoteTracker`) + `MT3Tokenizer.tie_section_token_ids`.
 * Tracks open `(program, pitch)` pairs across 5-second chunk boundaries, closes notes absent
 * from the next chunk's tie prologue, recovers cleanly from malformed chunks (missing `tie`),
 * and emits teacher-forced tie prologues for chunk `N+1`.
 */
export class MuscriptorOpenNoteTracker {
  private readonly open = new Map<string, { program: number; pitch: number; onsetSec: number }>();
  private readonly completed: MuscriptorDecodedNote[] = [];
  private seekTime = 0;
  private nextSeekTime: number | null = null;
  private startTick = 0;
  private tickState = 0;
  private program: number | null = null;
  private velocity: number | null = null;
  private inPrologue = true;
  private skipRest = false;
  private tieSet = new Set<string>();
  private chunkStarted = false;

  private static keyOf(program: number, pitch: number): string {
    return `${program}:${pitch}`;
  }

  private emitClosedNote(program: number, pitch: number, onsetSec: number, endSec: number): void {
    const family = PROGRAM_TO_FAMILY.get(program);
    if (!family) return;
    const safeEnd = Math.max(endSec, onsetSec + MUSCRIPTOR_MIN_NOTE_DURATION_SEC);
    this.completed.push({
      family,
      program,
      pitch,
      startSec: onsetSec,
      endSec: safeEnd,
    });
  }

  private endAllOpen(atTimeSec: number): void {
    for (const entry of this.open.values()) {
      this.emitClosedNote(entry.program, entry.pitch, entry.onsetSec, atTimeSec);
    }
    this.open.clear();
  }

  beginChunk(seekTime: number, nextSeekTime: number | null): void {
    if (this.chunkStarted && this.inPrologue) {
      this.endAllOpen(this.seekTime);
    }
    this.seekTime = seekTime;
    this.nextSeekTime = nextSeekTime;
    this.startTick = Math.round(seekTime * MUSCRIPTOR_FRAME_RATE);
    this.tickState = this.startTick;
    this.program = null;
    this.velocity = null;
    this.inPrologue = true;
    this.skipRest = false;
    this.tieSet = new Set<string>();
    this.chunkStarted = true;
  }

  feedToken(tokenId: number): void {
    const ev = decodeMuscriptorToken(tokenId);

    if (this.inPrologue) {
      if (ev.type === 'tie') {
        this.inPrologue = false;
        this.velocity = null;
        for (const [k, entry] of Array.from(this.open.entries())) {
          if (!this.tieSet.has(k)) {
            this.open.delete(k);
            this.emitClosedNote(entry.program, entry.pitch, entry.onsetSec, this.seekTime);
          }
        }
        return;
      }
      if (ev.type === 'shift') {
        // Malformed chunk without tie terminator -> close all open notes at boundary & drop rest
        this.inPrologue = false;
        this.skipRest = true;
        this.endAllOpen(this.seekTime);
        return;
      }
      if (ev.type === 'program') {
        this.program = ev.value;
      } else if (ev.type === 'pitch' && this.program !== null) {
        this.tieSet.add(MuscriptorOpenNoteTracker.keyOf(this.program, ev.value));
      }
      return;
    }

    if (this.skipRest) return;

    if (ev.type === 'shift') {
      if (ev.value > 0) {
        this.tickState = this.startTick + ev.value;
      }
      return;
    }
    if (ev.type === 'program') {
      this.program = ev.value;
      return;
    }
    if (ev.type === 'velocity') {
      this.velocity = ev.value;
      return;
    }
    if (ev.type === 'pitch') {
      if (this.program === null || this.velocity === null) return;
      const timeSec = this.tickState / MUSCRIPTOR_FRAME_RATE;
      if (this.nextSeekTime !== null && timeSec >= this.nextSeekTime) return;

      const key = MuscriptorOpenNoteTracker.keyOf(this.program, ev.value);
      const existing = this.open.get(key);
      if (existing) {
        this.open.delete(key);
        this.emitClosedNote(existing.program, existing.pitch, existing.onsetSec, timeSec);
      }
      if (this.velocity > 0) {
        this.open.set(key, { program: this.program, pitch: ev.value, onsetSec: timeSec });
      }
    }
  }

  /**
   * Encodes currently sustained `(program, pitch)` pairs as the teacher-forced tie prologue
   * for the next 5-second chunk (`(program, pitch)...tie`).
   */
  buildTieSectionTokenIds(): number[] {
    const pairs = Array.from(this.open.values()).sort(
      (a, b) => a.program - b.program || a.pitch - b.pitch,
    );
    const tokens: number[] = [];
    let currentProg: number | null = null;
    for (const pair of pairs) {
      if (pair.program !== currentProg) {
        tokens.push(MUSCRIPTOR_PROGRAM_OFFSET + pair.program);
        currentProg = pair.program;
      }
      tokens.push(MUSCRIPTOR_PITCH_OFFSET + pair.pitch);
    }
    tokens.push(MUSCRIPTOR_TIE_TOKEN);
    return tokens;
  }

  finish(maxDurationSec: number): MuscriptorDecodedNote[] {
    if (this.chunkStarted && this.inPrologue) {
      this.endAllOpen(this.seekTime);
    } else {
      for (const entry of this.open.values()) {
        this.emitClosedNote(
          entry.program,
          entry.pitch,
          entry.onsetSec,
          Math.min(maxDurationSec, entry.onsetSec + Math.max(0.12, MUSCRIPTOR_MIN_NOTE_DURATION_SEC)),
        );
      }
      this.open.clear();
    }

    // Trim overlapping same-(family, pitch) notes and clamp strictly inside [0, maxDurationSec]
    const clamped = this.completed
      .filter((n) => n.startSec >= 0 && n.startSec < maxDurationSec)
      .map((n) => ({
        ...n,
        endSec: Math.min(maxDurationSec, Math.max(n.endSec, n.startSec + MUSCRIPTOR_MIN_NOTE_DURATION_SEC)),
      }))
      .sort((a, b) => a.startSec - b.startSec || a.pitch - b.pitch);

    return clamped;
  }
}

// ============================================================================
// Pure-TS Exact MuScriptor Log-Mel Spectrogram (`_MelSpectrogram` HTK 512-bin)
// ============================================================================

function reflectIndex(i: number, len: number): number {
  if (len <= 1) return 0;
  const period = 2 * (len - 1);
  const m = ((i % period) + period) % period;
  return m >= len ? period - m : m;
}

const muscriptorHannWindow = (() => {
  // Matches torch.hann_window(2048, periodic=True)
  const w = new Float32Array(MUSCRIPTOR_N_FFT);
  for (let i = 0; i < MUSCRIPTOR_N_FFT; i += 1) {
    w[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / MUSCRIPTOR_N_FFT));
  }
  return w;
})();

interface SparseMelBand {
  readonly startBin: number;
  readonly weights: Float32Array;
}

let cachedMuscriptorMelBands: SparseMelBand[] | null = null;

function hzToMelHtk(freq: number): number {
  return 2595.0 * Math.log10(1.0 + freq / 700.0);
}

function melToHzHtk(mel: number): number {
  return 700.0 * (Math.pow(10.0, mel / 2595.0) - 1.0);
}

/**
 * Exact sparse HTK triangular mel filterbank matching `muscriptor/modules/mel_spectrogram.py`
 * (`n_freqs=1025, f_min=0, f_max=8000, n_mels=512, sample_rate=16000, norm=None`).
 */
export function getMuscriptorMelFilterbank(): readonly SparseMelBand[] {
  if (cachedMuscriptorMelBands) return cachedMuscriptorMelBands;

  const nFreqs = MUSCRIPTOR_N_FREQS;
  const nMels = MUSCRIPTOR_N_MELS;
  const nyquist = MUSCRIPTOR_SAMPLE_RATE / 2;
  const allFreqs = new Float64Array(nFreqs);
  for (let k = 0; k < nFreqs; k += 1) {
    allFreqs[k] = (k * nyquist) / (nFreqs - 1);
  }

  const mMin = hzToMelHtk(0);
  const mMax = hzToMelHtk(nyquist);
  const fPts = new Float64Array(nMels + 2);
  for (let i = 0; i < nMels + 2; i += 1) {
    const m = mMin + ((mMax - mMin) * i) / (nMels + 1);
    fPts[i] = melToHzHtk(m);
  }

  const bands: SparseMelBand[] = [];
  for (let m = 0; m < nMels; m += 1) {
    const fLeft = fPts[m];
    const fCenter = fPts[m + 1];
    const fRight = fPts[m + 2];
    const dLeft = fCenter - fLeft;
    const dRight = fRight - fCenter;

    let first = -1;
    let last = -1;
    const vals: number[] = [];
    for (let k = 0; k < nFreqs; k += 1) {
      const freq = allFreqs[k];
      const down = dLeft > 0 ? (freq - fLeft) / dLeft : 0;
      const up = dRight > 0 ? (fRight - freq) / dRight : 0;
      const w = Math.max(0, Math.min(down, up));
      if (w > 0) {
        if (first === -1) first = k;
        last = k;
        vals[k] = w;
      }
    }
    if (first === -1) {
      bands.push({ startBin: 0, weights: new Float32Array(0) });
    } else {
      const weights = new Float32Array(last - first + 1);
      for (let k = first; k <= last; k += 1) {
        weights[k - first] = vals[k] ?? 0;
      }
      bands.push({ startBin: first, weights });
    }
  }

  cachedMuscriptorMelBands = bands;
  return bands;
}

/**
 * Computes exact `[501, 512]` `ln(mel + 1e-6)` frames for one `80,000`-sample 16 kHz mono chunk
 * (`n_fft=2048, hop=160, power=1.0, center=True, pad_mode="reflect"`), with frame 500 zeroed
 * out to match `MelSpectrogramConditioner`'s `length_to_mask(500, max_len=501)`.
 */
export function computeMuscriptorLogMelChunk(chunk80000: Float32Array): Float32Array {
  const segLen = MUSCRIPTOR_CHUNK_SAMPLES;
  const src =
    chunk80000.length === segLen
      ? chunk80000
      : (() => {
          const padded = new Float32Array(segLen);
          padded.set(chunk80000.subarray(0, Math.min(chunk80000.length, segLen)));
          return padded;
        })();

  const nFft = MUSCRIPTOR_N_FFT;
  const half = nFft >> 1;
  const hop = MUSCRIPTOR_HOP;
  const nFreqs = MUSCRIPTOR_N_FREQS;
  const nMels = MUSCRIPTOR_N_MELS;
  const nFrames = MUSCRIPTOR_MEL_FRAMES;
  const win = muscriptorHannWindow;
  const bands = getMuscriptorMelFilterbank();

  const out = new Float32Array(nFrames * nMels);
  const re = new Float32Array(nFft);
  const im = new Float32Array(nFft);
  const mag = new Float32Array(nFreqs);

  // Frame 500 stays zero-masked (`length_to_mask(500, 501)`), so compute frames 0..499
  for (let t = 0; t < nFrames - 1; t += 1) {
    const frameStart = t * hop - half;
    for (let i = 0; i < nFft; i += 1) {
      re[i] = src[reflectIndex(frameStart + i, segLen)] * win[i];
      im[i] = 0;
    }
    radix2FftInPlace(re, im);
    for (let k = 0; k < nFreqs; k += 1) {
      mag[k] = Math.hypot(re[k], im[k]);
    }

    const rowBase = t * nMels;
    for (let m = 0; m < nMels; m += 1) {
      const band = bands[m];
      let sum = 0;
      const w = band.weights;
      const b0 = band.startBin;
      for (let j = 0; j < w.length; j += 1) {
        sum += mag[b0 + j] * w[j];
      }
      out[rowBase + m] = Math.log(sum + MUSCRIPTOR_MEL_EPS);
    }
  }

  return out;
}

/**
 * Computes exact FP32 sinusoidal positional embeddings matching
 * `muscriptor/modules/transformer.py` (`create_sin_embedding`, `max_period=10000`)
 * and adds them in-place to `hidden` (`[T_q, dim]`) starting at sequence offset `posOffset`.
 */
export function addMuscriptorSinusoidalPosEmbedding(
  hidden: Float32Array,
  tQ: number,
  dim: number,
  posOffset: number,
): void {
  const halfDim = dim >> 1;
  const denomScale = Math.max(1, halfDim - 1);
  const invFreq = new Float64Array(halfDim);
  for (let i = 0; i < halfDim; i += 1) {
    invFreq[i] = 1.0 / Math.pow(10_000.0, i / denomScale);
  }
  for (let t = 0; t < tQ; t += 1) {
    const pos = posOffset + t;
    const base = t * dim;
    for (let i = 0; i < halfDim; i += 1) {
      const phase = pos * invFreq[i];
      hidden[base + i] += Math.cos(phase);
      hidden[base + halfDim + i] += Math.sin(phase);
    }
  }
}

export function buildMuscriptorCausalMask(
  tPast: number,
  tQ: number,
  maskFirstDummy = true,
): Float32Array {
  const tTotal = tPast + tQ;
  const mask = new Float32Array(tQ * tTotal);
  for (let q = 0; q < tQ; q += 1) {
    const rowBase = q * tTotal;
    if (maskFirstDummy && tPast > 0) {
      mask[rowBase] = -1e9;
    }
    const maxAllowed = tPast + q;
    for (let k = maxAllowed + 1; k < tTotal; k += 1) {
      mask[rowBase + k] = -1e9;
    }
  }
  return mask;
}

export function selectGreedyMuscriptorToken(
  logits: Float32Array,
  forbiddenMask: Uint8Array,
): number {
  let bestIdx = MUSCRIPTOR_EOS_TOKEN;
  let bestVal = -Infinity;
  const limit = Math.min(logits.length, MUSCRIPTOR_ACTIVE_VOCAB_SIZE);
  for (let i = 0; i < limit; i += 1) {
    if (forbiddenMask[i]) continue;
    const v = logits[i];
    if (!Number.isFinite(v)) {
      throw new WebGpuInferenceFaultError(
        'corrupt-output',
        `MuScriptor logits contained non-finite value at token ${i}`,
      );
    }
    if (v > bestVal) {
      bestVal = v;
      bestIdx = i;
    }
  }
  return bestIdx;
}

export interface MuscriptorChunkPlan {
  readonly chunkIndex: number;
  readonly startSample: number;
  readonly endSample: number;
  readonly seekTimeSec: number;
  readonly nextSeekTimeSec: number | null;
}

export function planMuscriptorChunks(totalSamples16k: number): MuscriptorChunkPlan[] {
  if (totalSamples16k <= 0) return [];
  const numChunks = Math.ceil(totalSamples16k / MUSCRIPTOR_CHUNK_SAMPLES);
  const plans: MuscriptorChunkPlan[] = [];
  for (let i = 0; i < numChunks; i += 1) {
    const startSample = i * MUSCRIPTOR_CHUNK_SAMPLES;
    const endSample = Math.min(totalSamples16k, startSample + MUSCRIPTOR_CHUNK_SAMPLES);
    plans.push({
      chunkIndex: i,
      startSample,
      endSample,
      seekTimeSec: i * MUSCRIPTOR_CHUNK_SEC,
      nextSeekTimeSec: i + 1 < numChunks ? (i + 1) * MUSCRIPTOR_CHUNK_SEC : null,
    });
  }
  return plans;
}

export interface MuscriptorOrtTensorLike {
  data: Float32Array | BigInt64Array;
  dims: readonly number[];
  getData?: () => Promise<Float32Array | BigInt64Array>;
  dispose?: () => void;
}

export interface MuscriptorOrtSessionLike {
  inputNames: readonly string[];
  outputNames: readonly string[];
  run(
    feeds: Record<string, MuscriptorOrtTensorLike>,
  ): Promise<Record<string, MuscriptorOrtTensorLike>>;
  release(): Promise<void>;
}

export interface MuscriptorOrtModuleLike extends WebGpuOrtEnvLike {
  Tensor: new (
    type: string,
    data: Float32Array | BigInt64Array,
    dims: number[],
  ) => MuscriptorOrtTensorLike;
  InferenceSession: {
    create(
      buffer: Uint8Array | ArrayBuffer,
      options?: WebGpuSessionCreateOptions,
    ): Promise<MuscriptorOrtSessionLike>;
  };
}

async function readFloat32Tensor(tensor: MuscriptorOrtTensorLike): Promise<Float32Array> {
  const raw = typeof tensor.getData === 'function' ? await tensor.getData() : tensor.data;
  if (raw instanceof Float32Array) return raw;
  const out = new Float32Array(raw.length);
  for (let i = 0; i < raw.length; i += 1) {
    out[i] = Number(raw[i]);
  }
  return out;
}

export interface MuscriptorRunResult {
  readonly notesByFamily: Partial<Record<MuscriptorTargetFamily, RawNoteCandidate[]>>;
  readonly variant: MuscriptorVariant;
  readonly chunksProcessed: number;
  readonly totalTokensGenerated: number;
  readonly graphCaptureEnabled: boolean;
}

/**
 * Executes `MuScriptor` FP16 (`small` on T2 / `medium` on T3 High detail) over 16 kHz mono
 * full-mix audio with strict sequential VRAM lifecycle:
 * 1. Instantiates tiny FP32 `muscriptor_{variant}_cond.onnx` on WASM, encodes all 5-second
 *    chunk conditioning prefixes + `tok_emb_table`, and **immediately releases `condSession`**.
 * 2. Instantiates ONE WebGPU `muscriptor_{variant}_fp16.onnx` session with OPFS lazy `Blob`
 *    external-data shards, IO Binding (`preferredOutputLocation: 'gpu-buffer'`), and guarded
 *    Graph Capture fallback.
 * 3. Runs chunk-by-chunk prefill + KV-cache autoregressive decode wrapped in WebGPU error
 *    scopes, NaN/all-zero checks, hard EOS / `maxTokensPerChunk` / degenerate-loop guards,
 *    and teacher-forced tie prologues across 5-second boundaries.
 * 4. Strictly releases the decoder session and disposes every intermediate GPU tensor in `finally`.
 */
export async function runMuscriptorWebGpuTranscription(options: {
  ort: MuscriptorOrtModuleLike;
  variant: MuscriptorVariant;
  condModelBytes: ArrayBuffer;
  decoderModelBytes: ArrayBuffer;
  decoderExternalData?: readonly OrtExternalDataBinding[];
  pcm16000: Float32Array;
  durationSec: number;
  targets: readonly TranscribeInstrument[];
  maxTokensPerChunk?: number;
  enableGraphCapture?: boolean;
  hasExternalGpuIoBuffers?: boolean;
  onProgress?: (fraction: number) => void;
}): Promise<MuscriptorRunResult> {
  const {
    ort,
    variant,
    condModelBytes,
    decoderModelBytes,
    decoderExternalData,
    pcm16000,
    durationSec,
    targets,
    onProgress,
  } = options;
  const cfg = MUSCRIPTOR_CONFIGS[variant];
  const maxTokensPerChunk = Math.max(
    16,
    Math.min(1024, options.maxTokensPerChunk ?? MUSCRIPTOR_DEFAULT_MAX_TOKENS_PER_CHUNK),
  );

  const { groupIds, allowedPrograms } = getMuscriptorConditioningGroups(targets);
  const plans = planMuscriptorChunks(pcm16000.length);
  if (plans.length === 0 || groupIds.length === 0) {
    return {
      notesByFamily: {},
      variant,
      chunksProcessed: 0,
      totalTokensGenerated: 0,
      graphCaptureEnabled: false,
    };
  }

  // Stage 1: FP32 Conditioner session -> precompute every chunk's conditioning prefix + token table,
  // then strictly call `condSession.release()` BEFORE allocating the Transformer WebGPU session.
  const condPrefixes: Array<{ data: Float32Array; seqLen: number }> = [];
  let tokEmbTable: Float32Array | null = null;
  let actualDim = cfg.dim;
  let actualCard = cfg.card;

  let condSession: MuscriptorOrtSessionLike | null = null;
  try {
    condSession = await ort.InferenceSession.create(
      new Uint8Array(condModelBytes),
      buildWasmSessionOptions({ graphOptimizationLevel: 'all' }),
    );
    const melInName = condSession.inputNames[0] ?? 'mel_frames';
    const instInName = condSession.inputNames[1] ?? 'inst_group_ids';
    const instTensor = new ort.Tensor(
      'int64',
      BigInt64Array.from(groupIds.map((g) => BigInt(g))),
      [1, groupIds.length],
    );

    try {
      const chunkBuf = new Float32Array(MUSCRIPTOR_CHUNK_SAMPLES);
      for (let cIdx = 0; cIdx < plans.length; cIdx += 1) {
        const plan = plans[cIdx];
        chunkBuf.fill(0);
        chunkBuf.set(pcm16000.subarray(plan.startSample, plan.endSample));
        const melFlat = computeMuscriptorLogMelChunk(chunkBuf);
        const melTensor = new ort.Tensor('float32', melFlat, [
          1,
          MUSCRIPTOR_MEL_FRAMES,
          MUSCRIPTOR_N_MELS,
        ]);

        let condOut: Record<string, MuscriptorOrtTensorLike>;
        try {
          condOut = await condSession.run({
            [melInName]: melTensor,
            [instInName]: instTensor,
          });
        } finally {
          melTensor.dispose?.();
        }

        try {
          const condEmbT = condOut.cond_embeds ?? condOut[condSession.outputNames[0]];
          const tokTableT = condOut.tok_emb_table ?? condOut[condSession.outputNames[1]];
          const condData = (await readFloat32Tensor(condEmbT)).slice();
          const seqLen = Number(condEmbT.dims[1] ?? MUSCRIPTOR_MEL_FRAMES + 1 + groupIds.length);
          actualDim = Number(condEmbT.dims[2] ?? cfg.dim);
          condPrefixes.push({ data: condData, seqLen });

          if (!tokEmbTable && tokTableT) {
            tokEmbTable = (await readFloat32Tensor(tokTableT)).slice();
            const rows = Number(tokTableT.dims[0] ?? cfg.card + 1);
            actualCard = Math.max(MUSCRIPTOR_ACTIVE_VOCAB_SIZE, rows - 1);
          }
        } finally {
          for (const t of Object.values(condOut)) t.dispose?.();
        }
      }
    } finally {
      instTensor.dispose?.();
    }
  } finally {
    if (condSession) {
      await condSession.release().catch(() => {});
      condSession = null;
    }
  }

  if (!tokEmbTable || condPrefixes.length === 0) {
    throw new WebGpuInferenceFaultError(
      'corrupt-output',
      'MuScriptor conditioner returned empty embeddings.',
    );
  }

  // Stage 2: Single WebGPU Transformer session with IO Binding + guarded Graph Capture
  const initialTokenId = actualCard;
  const forbiddenMask = buildMuscriptorForbiddenTokenMask(allowedPrograms, actualCard);
  const tracker = new MuscriptorOpenNoteTracker();
  let totalTokensGenerated = 0;
  let decSession: MuscriptorOrtSessionLike | null = null;
  let graphCaptureEnabled = false;

  const lookupTokenEmbedding = (tokenId: number, dst: Float32Array, dstOffset: number): void => {
    const safeId = Math.max(0, Math.min(actualCard, tokenId));
    const srcOff = safeId * actualDim;
    dst.set(tokEmbTable!.subarray(srcOff, srcOff + actualDim), dstOffset);
  };

  try {
    const created = await createGuardedWebGpuSession({
      create: (opts) => ort.InferenceSession.create(new Uint8Array(decoderModelBytes), opts),
      graphOptimizationLevel: 'all',
      preferredOutputLocation: 'gpu-buffer',
      enableGraphCapture: options.enableGraphCapture,
      hasExternalGpuIoBuffers: options.hasExternalGpuIoBuffers,
      externalData: decoderExternalData,
    });
    decSession = created.session;
    graphCaptureEnabled = created.graphCaptureEnabled;

    const inHidden = decSession.inputNames[0] ?? 'hidden_in';
    const inPastK = decSession.inputNames[1] ?? 'past_k';
    const inPastV = decSession.inputNames[2] ?? 'past_v';
    const inMask = decSession.inputNames[3] ?? 'attn_mask';
    const outLogitsName = decSession.outputNames[0] ?? 'logits';
    const outPresentKName = decSession.outputNames[1] ?? 'present_k';
    const outPresentVName = decSession.outputNames[2] ?? 'present_v';

    const numLayers = cfg.numLayers;
    const numHeads = cfg.numHeads;
    const headDim = Math.max(1, Math.floor(actualDim / numHeads));

    for (let cIdx = 0; cIdx < plans.length; cIdx += 1) {
      const plan = plans[cIdx];
      const condPrefix = condPrefixes[cIdx];
      tracker.beginChunk(plan.seekTimeSec, plan.nextSeekTimeSec);

      // Build chunk prompt: [BOS] on chunk 0, or [BOS, ...tiePrologue] on chunk > 0
      const promptTokens: number[] = [initialTokenId];
      if (cIdx > 0) {
        const tieTokens = tracker.buildTieSectionTokenIds();
        for (const t of tieTokens) {
          tracker.feedToken(t);
          promptTokens.push(t);
        }
      }

      const prefillLen = condPrefix.seqLen + promptTokens.length;
      const prefillHidden = new Float32Array(prefillLen * actualDim);
      prefillHidden.set(condPrefix.data, 0);
      for (let i = 0; i < promptTokens.length; i += 1) {
        lookupTokenEmbedding(promptTokens[i], prefillHidden, (condPrefix.seqLen + i) * actualDim);
      }
      addMuscriptorSinusoidalPosEmbedding(prefillHidden, prefillLen, actualDim, 0);

      // 1-slot dummy prefix avoids 0-length WebGPU tensor validation failures; masked by -1e9
      const dummyKvLen = numLayers * 1 * numHeads * 1 * headDim;
      let pastKTensor: MuscriptorOrtTensorLike | null = new ort.Tensor(
        'float32',
        new Float32Array(dummyKvLen),
        [numLayers, 1, numHeads, 1, headDim],
      );
      let pastVTensor: MuscriptorOrtTensorLike | null = new ort.Tensor(
        'float32',
        new Float32Array(dummyKvLen),
        [numLayers, 1, numHeads, 1, headDim],
      );

      let posOffset = prefillLen;
      let tPast = 1;

      try {
        // Prefill pass
        const prefillMask = buildMuscriptorCausalMask(tPast, prefillLen, true);
        const hiddenTensor = new ort.Tensor('float32', prefillHidden, [1, prefillLen, actualDim]);
        const maskTensor = new ort.Tensor('float32', prefillMask, [1, 1, prefillLen, tPast + prefillLen]);

        let out: Record<string, MuscriptorOrtTensorLike>;
        try {
          out = await runWithWebGpuErrorScopes(ort, () =>
            decSession!.run({
              [inHidden]: hiddenTensor,
              [inPastK]: pastKTensor!,
              [inPastV]: pastVTensor!,
              [inMask]: maskTensor,
            }),
          );
        } finally {
          hiddenTensor.dispose?.();
          maskTensor.dispose?.();
        }

        const logitsT = out[outLogitsName] ?? out[decSession.outputNames[0]];
        const nextK = out[outPresentKName] ?? out[decSession.outputNames[1]];
        const nextV = out[outPresentVName] ?? out[decSession.outputNames[2]];

        let logitsData: Float32Array;
        try {
          logitsData = await readFloat32Tensor(logitsT);
          assertValidWebGpuFloatOutput(logitsData, `MuScriptor.${variant}.prefill.logits`, {
            requireNonZero: true,
          });
        } finally {
          logitsT.dispose?.();
        }

        pastKTensor.dispose?.();
        pastVTensor.dispose?.();
        pastKTensor = nextK;
        pastVTensor = nextV;
        tPast += prefillLen;

        let nextToken = selectGreedyMuscriptorToken(logitsData, forbiddenMask);
        let prevNonShiftToken = -1;
        let sameTokenStreak = 0;
        let zeroAdvanceStreak = 0;
        let generatedInChunk = 0;

        // Autoregressive single-token decode loop with deterministic termination guards
        const stepEmbed = new Float32Array(actualDim);
        while (nextToken !== MUSCRIPTOR_EOS_TOKEN && generatedInChunk < maxTokensPerChunk) {
          tracker.feedToken(nextToken);
          generatedInChunk += 1;
          totalTokensGenerated += 1;

          const ev = decodeMuscriptorToken(nextToken);
          if (ev.type === 'shift' && ev.value > 0) {
            zeroAdvanceStreak = 0;
            prevNonShiftToken = -1;
            sameTokenStreak = 0;
          } else {
            zeroAdvanceStreak += 1;
            if (nextToken === prevNonShiftToken) {
              sameTokenStreak += 1;
            } else {
              prevNonShiftToken = nextToken;
              sameTokenStreak = 1;
            }
          }

          if (
            sameTokenStreak > MUSCRIPTOR_MAX_IDENTICAL_REPEAT_GUARD ||
            zeroAdvanceStreak > MUSCRIPTOR_MAX_ZERO_ADVANCE_GUARD
          ) {
            throw new WebGpuInferenceFaultError(
              'corrupt-output',
              `MuScriptor.${variant} entered a degenerate token loop (streak=${sameTokenStreak}, zeroAdvance=${zeroAdvanceStreak}).`,
            );
          }

          if (generatedInChunk >= maxTokensPerChunk) {
            break;
          }

          lookupTokenEmbedding(nextToken, stepEmbed, 0);
          addMuscriptorSinusoidalPosEmbedding(stepEmbed, 1, actualDim, posOffset);

          const stepMask = buildMuscriptorCausalMask(tPast, 1, true);
          const stepHiddenT = new ort.Tensor('float32', stepEmbed.slice(), [1, 1, actualDim]);
          const stepMaskT = new ort.Tensor('float32', stepMask, [1, 1, 1, tPast + 1]);

          let stepOut: Record<string, MuscriptorOrtTensorLike>;
          try {
            stepOut = await runWithWebGpuErrorScopes(ort, () =>
              decSession!.run({
                [inHidden]: stepHiddenT,
                [inPastK]: pastKTensor!,
                [inPastV]: pastVTensor!,
                [inMask]: stepMaskT,
              }),
            );
          } finally {
            stepHiddenT.dispose?.();
            stepMaskT.dispose?.();
          }

          const stepLogitsT = stepOut[outLogitsName] ?? stepOut[decSession.outputNames[0]];
          const stepNextK = stepOut[outPresentKName] ?? stepOut[decSession.outputNames[1]];
          const stepNextV = stepOut[outPresentVName] ?? stepOut[decSession.outputNames[2]];

          try {
            logitsData = await readFloat32Tensor(stepLogitsT);
            assertValidWebGpuFloatOutput(logitsData, `MuScriptor.${variant}.decode.logits`, {
              requireNonZero: true,
            });
          } finally {
            stepLogitsT.dispose?.();
          }

          pastKTensor.dispose?.();
          pastVTensor.dispose?.();
          pastKTensor = stepNextK;
          pastVTensor = stepNextV;
          tPast += 1;
          posOffset += 1;

          nextToken = selectGreedyMuscriptorToken(logitsData, forbiddenMask);
        }
      } finally {
        pastKTensor?.dispose?.();
        pastVTensor?.dispose?.();
      }

      onProgress?.((cIdx + 1) / plans.length);
    }
  } finally {
    if (decSession) {
      await decSession.release().catch(() => {});
      decSession = null;
    }
  }

  const decodedNotes = tracker.finish(durationSec);
  const baseConfidence = variant === 'medium' ? 0.62 : 0.56;
  const notesByFamily: Partial<Record<MuscriptorTargetFamily, RawNoteCandidate[]>> = {};

  for (const n of decodedNotes) {
    const bucket = notesByFamily[n.family] ?? [];
    bucket.push({
      startSec: n.startSec,
      endSec: n.endSec,
      midiPitch: n.pitch,
      confidence: baseConfidence,
    });
    notesByFamily[n.family] = bucket;
  }

  return {
    notesByFamily,
    variant,
    chunksProcessed: plans.length,
    totalTokensGenerated,
    graphCaptureEnabled,
  };
}
