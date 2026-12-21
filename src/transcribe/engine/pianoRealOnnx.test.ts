import 'fake-indexeddb/auto';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import * as alphaTab from '@coderline/alphatab';
import { describe, expect, it } from 'vitest';
import { WhipleashDB } from '../../db';
import { DEFAULT_MUSICAL_SETTINGS, type MusicalTranscribeSettings } from '../draftDocument';
import { exportNotationToGp7Binary } from '../exportDraft';
import {
  FALLBACK_ASSET_SIZES_BYTES,
  PM2S_ALL_ASSET_IDS,
  TRANSKUN_ASSET_IDS,
  getRequiredModelAssetIds,
  resolveQuotaAwareRoute,
  resolveTranscriptionRoute,
  type TranscribeModelManifest,
} from '../modelCache';
import { buildDraftTabFromRaw } from '../pipeline';
import { sanitizeAudioToTabPrefs } from '../prefs';
import { saveDraftToWhipleash } from '../saveToWhipleash';
import {
  ALL_FULL_MIX_STEMS,
  ALL_TRANSCRIBE_INSTRUMENTS,
  isFullMixStemImplemented,
  isInstrumentImplemented,
} from '../tunings';
import { formatAdjustTabSummary } from '../workbenchLogic';
import {
  PM2S_FEATURE_DIM,
  assignPianoHandsFallback,
  decodePm2sBeats,
  decodePm2sHandParts,
  decodePm2sKeySignature,
  decodePm2sTimeSignature,
  encodePm2sNoteSequence,
  planPm2sChunks,
  slicePm2sFeatures,
} from './pm2sDsp';
import {
  BsRoformer6sSeparator,
  Htdemucs6sSeparator,
  ScnetBaseSeparator,
  type StemOrtModuleLike,
} from './stemSeparator';
import {
  TRANSKUN_ATTR_DIM,
  TRANSKUN_N_MELS,
  TRANSKUN_N_SYMBOLS,
  TRANSKUN_N_WINDOWS,
  TRANSKUN_SAMPLE_RATE,
  TRANSKUN_SEG_SAMPLES,
  TRANSKUN_START_FRAME_IDX,
  TRANSKUN_SUSTAIN_SYMBOL,
  buildTranskunNoteCandidates,
  buildTranskunSegmentEvents,
  computeTranskunMelFeatures,
  continuousBernoulliMeanOffset,
  createTranskunBuffers,
  decodeSemiCrfViterbi,
  fillTranskunSegmentBuffer,
  finalizeTranskunEvents,
  gatherTranskunIntervalAttrs,
  mapTranskunScoreToConfidence,
  mergeTranskunSegmentEvents,
  planTranskunSegments,
  type TranskunRawEvent,
} from './transkunDsp';
import type { RawNoteCandidate, RawTranscriptionResult } from './types';

const CACHE_DIR = resolve(process.cwd(), '.cache/r2-models');
const MANIFEST_V3_PATH = resolve(CACHE_DIR, 'manifest-v3.json');
const TRANSKUN_PATHS = {
  model: resolve(CACHE_DIR, 'transkun.onnx'),
  heads: resolve(CACHE_DIR, 'transkun-heads.onnx'),
  freq2mels: resolve(CACHE_DIR, 'transkun_freq2mels.f32'),
  windows: resolve(CACHE_DIR, 'transkun_windows.f32'),
};
const PM2S_PATHS = {
  hand: resolve(CACHE_DIR, 'pm2s-hand.onnx'),
  timesig: resolve(CACHE_DIR, 'pm2s-timesig.onnx'),
  key: resolve(CACHE_DIR, 'pm2s-key.onnx'),
  beat: resolve(CACHE_DIR, 'pm2s-beat.onnx'),
};

const HAS_TRANSKUN = Object.values(TRANSKUN_PATHS).every((p) => existsSync(p));
const HAS_PM2S = Object.values(PM2S_PATHS).every((p) => existsSync(p));
const HAS_MANIFEST_V3 = existsSync(MANIFEST_V3_PATH);

/**
 * Synthesizes a realistic acoustic-piano-like polyphonic 44.1 kHz clip with percussive hammer
 * attack, slight piano string inharmonicity, and exponentially decaying upper partials.
 */
function synthesizePianoClip44100(
  notes: ReadonlyArray<{ midi: number; startSec: number; durSec: number; amp?: number }>,
  totalSec: number,
): Float32Array {
  const sr = TRANSKUN_SAMPLE_RATE;
  const pcm = new Float32Array(Math.round(totalSec * sr));

  for (const n of notes) {
    const f0 = 440 * Math.pow(2, (n.midi - 69) / 12);
    const startIdx = Math.round(n.startSec * sr);
    const len = Math.round((n.durSec + 0.15) * sr);
    const amp = n.amp ?? 0.35;
    const B = 0.00018; // mild piano string stiffness coefficient

    for (let i = 0; i < len && startIdx + i < pcm.length; i += 1) {
      const t = i / sr;
      const attack = Math.min(1, t / 0.004);
      const release = t > n.durSec ? Math.exp(-(t - n.durSec) / 0.04) : 1.0;
      let sample = 0;
      for (let h = 1; h <= 6; h += 1) {
        const fh = f0 * h * Math.sqrt(1 + B * h * h);
        if (fh > 16000) break;
        const decay = Math.exp(-t * (1.2 + 0.85 * h));
        sample += (1 / Math.pow(h, 1.15)) * decay * Math.sin(2 * Math.PI * fh * t);
      }
      pcm[startIdx + i] += amp * attack * release * sample;
    }
  }

  let peak = 0;
  for (let i = 0; i < pcm.length; i += 1) {
    const a = Math.abs(pcm[i]);
    if (a > peak) peak = a;
  }
  if (peak > 0.88) {
    const scale = 0.88 / peak;
    for (let i = 0; i < pcm.length; i += 1) pcm[i] *= scale;
  }
  return pcm;
}

describe('Transkun v2 DSP & Semi-CRF Viterbi unit invariants', () => {
  it('decodes synthetic Semi-CRF pairwise score matrix and honors forcedStartPos carry', () => {
    const T = 6;
    const nBatch = 2;
    const S = new Float32Array(T * T * nBatch).fill(-10);
    const setScore = (e: number, b: number, k: number, val: number) => {
      S[(e * T + b) * nBatch + k] = val;
    };

    // Track 0: interval [1, 3] (+4.5) and singleton [5, 5] (+2.0)
    setScore(3, 1, 0, 4.5);
    setScore(5, 5, 0, 2.0);
    // Track 1: interval [0, 2] (+3.0) and [3, 5] (+5.0)
    setScore(2, 0, 1, 3.0);
    setScore(5, 3, 1, 5.0);

    const decoded = decodeSemiCrfViterbi(S, T, nBatch);
    expect(decoded[0]).toEqual([
      { begin: 1, end: 3, score: 4.5 },
      { begin: 5, end: 5, score: 2.0 },
    ]);
    expect(decoded[1]).toEqual([
      { begin: 0, end: 2, score: 3.0 },
      { begin: 3, end: 5, score: 5.0 },
    ]);

    // forcedStartPos=[3, 3] skips earlier intervals cleanly
    const forced = decodeSemiCrfViterbi(S, T, nBatch, [3, 3]);
    expect(forced[0]).toEqual([{ begin: 5, end: 5, score: 2.0 }]);
    expect(forced[1]).toEqual([{ begin: 3, end: 5, score: 5.0 }]);
  });

  it('computes exact ContinuousBernoulli sub-frame offsets including Taylor stability near p=0.5', () => {
    expect(continuousBernoulliMeanOffset(0)).toBeCloseTo(0, 6);
    expect(continuousBernoulliMeanOffset(1e-4)).toBeGreaterThan(0);
    expect(continuousBernoulliMeanOffset(-1e-4)).toBeLessThan(0);
    expect(continuousBernoulliMeanOffset(20)).toBeCloseTo((0.95 - 0.5) / 0.99, 4);
    expect(continuousBernoulliMeanOffset(-20)).toBeCloseTo(-(0.95 - 0.5) / 0.99, 4);
    expect(continuousBernoulliMeanOffset(500)).toBeCloseTo(0.5, 2);
    expect(continuousBernoulliMeanOffset(-500)).toBeCloseTo(-0.5, 2);
  });

  it('stitches overlapping 16 s / 8 s segments cleanly and applies CC64 sustain pedal extensions', () => {
    const plans = planTranskunSegments(Math.round(22 * TRANSKUN_SAMPLE_RATE));
    expect(plans.length).toBeGreaterThanOrEqual(3);

    const byPitch = new Map<number, TranskunRawEvent[]>();
    // Segment 1: C4 starts at 7.5s, stays open past boundary at 8.2s; CC64 pedal covers 7.4..9.5s
    mergeTranskunSegmentEvents(
      [
        {
          pitch: 60,
          startSec: 7.5,
          endSec: 8.2,
          hasOnset: true,
          hasOffset: false,
          velocity: 90,
          crfScore: 4.2,
        },
        {
          pitch: TRANSKUN_SUSTAIN_SYMBOL,
          startSec: 7.4,
          endSec: 9.5,
          hasOnset: true,
          hasOffset: true,
          velocity: 100,
          crfScore: 3.5,
        },
      ],
      byPitch,
    );
    // Segment 2: continuation of C4 (hasOnset=false) ending at 8.6s
    mergeTranskunSegmentEvents(
      [
        {
          pitch: 60,
          startSec: 8.0,
          endSec: 8.6,
          hasOnset: false,
          hasOffset: true,
          velocity: 88,
          crfScore: 3.8,
        },
      ],
      byPitch,
    );

    const finalized = finalizeTranskunEvents(byPitch, 12.0);
    const { notes, pedalSpans } = buildTranskunNoteCandidates(finalized, 12.0);
    expect(pedalSpans).toHaveLength(1);
    expect(notes).toHaveLength(1);
    expect(notes[0].midiPitch).toBe(60);
    expect(notes[0].startSec).toBeCloseTo(7.5, 3);
    expect(notes[0].endSec).toBeCloseTo(8.6, 3);
    // CC64 sustain pedal extends `sustainedEndSec` to 9.5s for `Let notes ring`
    expect(notes[0].sustainedEndSec).toBeCloseTo(9.5, 3);
    expect(notes[0].confidence).toBeGreaterThanOrEqual(0.5);
    expect(mapTranskunScoreToConfidence(-0.6, 50)).toBeLessThan(0.5);
    expect(mapTranskunScoreToConfidence(-0.6, 50)).toBeGreaterThanOrEqual(0.16);
  });
});

describe.skipIf(!HAS_TRANSKUN)('real Node ONNX Transkun v2 live parity verification', () => {
  it('transcribes a synthetic polyphonic 44.1 kHz piano clip via transkun.onnx + transkun-heads.onnx', async () => {
    const ort = await import('onnxruntime-web/wasm');
    ort.env.wasm.numThreads = 1;
    ort.env.logLevel = 'error';

    const melBuf = readFileSync(TRANSKUN_PATHS.freq2mels);
    const winBuf = readFileSync(TRANSKUN_PATHS.windows);
    const buffers = createTranskunBuffers(
      melBuf.buffer.slice(melBuf.byteOffset, melBuf.byteOffset + melBuf.byteLength),
      winBuf.buffer.slice(winBuf.byteOffset, winBuf.byteOffset + winBuf.byteLength),
    );

    // 4-second polyphonic piano progression: C3 + C4/E4/G4 -> G2 + B3/D4/G4
    const pcm = synthesizePianoClip44100(
      [
        { midi: 48, startSec: 0.4, durSec: 1.4, amp: 0.35 },
        { midi: 60, startSec: 0.4, durSec: 1.4, amp: 0.35 },
        { midi: 64, startSec: 0.4, durSec: 1.4, amp: 0.35 },
        { midi: 67, startSec: 0.4, durSec: 1.4, amp: 0.35 },
        { midi: 43, startSec: 2.0, durSec: 1.4, amp: 0.35 },
        { midi: 59, startSec: 2.0, durSec: 1.4, amp: 0.35 },
        { midi: 62, startSec: 2.0, durSec: 1.4, amp: 0.35 },
        { midi: 67, startSec: 2.0, durSec: 1.4, amp: 0.35 },
      ],
      4.0,
    );

    const mainSess = await ort.InferenceSession.create(
      new Uint8Array(readFileSync(TRANSKUN_PATHS.model)),
      { executionProviders: ['wasm'] },
    );
    const headsSess = await ort.InferenceSession.create(
      new Uint8Array(readFileSync(TRANSKUN_PATHS.heads)),
      { executionProviders: ['wasm'] },
    );

    try {
      const plans = planTranskunSegments(pcm.length);
      const segBuf = new Float32Array(TRANSKUN_SEG_SAMPLES);
      const startPos = new Int32Array(TRANSKUN_N_SYMBOLS).fill(TRANSKUN_START_FRAME_IDX);
      const byPitch = new Map<number, TranskunRawEvent[]>();

      for (const plan of plans) {
        fillTranskunSegmentBuffer(pcm, plan, segBuf);
        const mel = computeTranskunMelFeatures(segBuf, buffers);
        const out = await mainSess.run({
          featuresBatch: new ort.Tensor('float32', mel.data, [
            1,
            mel.nFrames,
            TRANSKUN_N_MELS,
            TRANSKUN_N_WINDOWS,
          ]),
        });
        const sArr = out.S.data as Float32Array;
        const ctxArr = out.ctx.data as Float32Array;
        const T = Number(out.S.dims[0]);
        const intervals = decodeSemiCrfViterbi(sArr, T, TRANSKUN_N_SYMBOLS, startPos, 0);
        const { attr, count } = gatherTranskunIntervalAttrs(intervals, ctxArr, T);
        let velLogits: Float32Array = new Float32Array(0);
        let ofRaw: Float32Array = new Float32Array(0);
        if (count > 0) {
          const hOut = await headsSess.run({
            attr: new ort.Tensor('float32', attr, [count, TRANSKUN_ATTR_DIM]),
          });
          velLogits = hOut.velLogits.data as Float32Array;
          ofRaw = hOut.ofRaw.data as Float32Array;
        }
        const evs = buildTranskunSegmentEvents({
          intervalsByTrack: intervals,
          velLogits,
          ofRaw,
          beginTimeSec: plan.beginTimeSec,
          startPos,
        });
        mergeTranskunSegmentEvents(evs, byPitch);
      }

      const finalized = finalizeTranskunEvents(byPitch, 4.0);
      const { notes } = buildTranskunNoteCandidates(finalized, 4.0);
      const detectedPitches = new Set(notes.map((n) => n.midiPitch));
      expect(notes.length).toBeGreaterThanOrEqual(4);
      // Confirm true polyphonic C-major / G-major notes recovered with valid velocity & timing
      const expectedSet = [43, 48, 59, 60, 62, 64, 67];
      const matches = expectedSet.filter((p) => detectedPitches.has(p));
      expect(matches.length).toBeGreaterThanOrEqual(4);
      for (const n of notes) {
        expect(n.midiPitch).toBeGreaterThanOrEqual(21);
        expect(n.midiPitch).toBeLessThanOrEqual(108);
        expect(n.velocity).toBeGreaterThanOrEqual(1);
        expect(n.velocity).toBeLessThanOrEqual(127);
        expect(n.confidence).toBeGreaterThanOrEqual(0.5);
      }
    } finally {
      await mainSess.release();
      await headsSess.release();
    }
  }, 90_000);
});

describe.skipIf(!HAS_PM2S)('real Node ONNX full PM2S symbolic engraving suite parity', () => {
  it('runs pm2s-hand, pm2s-timesig, pm2s-key, and pm2s-beat on a 4-bar G-major two-hand piece', async () => {
    const ort = await import('onnxruntime-web/wasm');
    ort.env.wasm.numThreads = 1;
    ort.env.logLevel = 'error';

    // 4 bars of 4/4 at 120 BPM (0.5 s per quarter beat) in G major (F# present)
    const notes: RawNoteCandidate[] = [];
    const rhPattern = [67, 71, 74, 78, 79, 78, 74, 71]; // G4 B4 D5 F#5 G5 F#5 D5 B4
    const lhPattern = [43, 50, 43, 50]; // G2 D3 G2 D3
    for (let bar = 0; bar < 4; bar += 1) {
      const barStart = bar * 2.0;
      for (let b = 0; b < 4; b += 1) {
        notes.push({
          startSec: barStart + b * 0.5,
          endSec: barStart + b * 0.5 + 0.45,
          midiPitch: lhPattern[b],
          confidence: 0.9,
          velocity: b === 0 ? 96 : 74,
        });
      }
      for (let e = 0; e < 8; e += 1) {
        notes.push({
          startSec: barStart + e * 0.25,
          endSec: barStart + e * 0.25 + 0.22,
          midiPitch: rhPattern[e],
          confidence: 0.92,
          velocity: e % 2 === 0 ? 88 : 70,
        });
      }
    }

    const encoded = encodePm2sNoteSequence(notes);
    expect(encoded.noteCount).toBe(notes.length);
    expect(encoded.features.length).toBe(notes.length * PM2S_FEATURE_DIM);

    const featTensor = new ort.Tensor('float32', encoded.features, [
      1,
      encoded.noteCount,
      PM2S_FEATURE_DIM,
    ]);

    // 1. pm2s-hand: confirm LH (G2/D3 <= 50) -> 'left' and RH (>= 67) -> 'right'
    const handSess = await ort.InferenceSession.create(
      new Uint8Array(readFileSync(PM2S_PATHS.hand)),
      { executionProviders: ['wasm'] },
    );
    try {
      const out = await handSess.run({ feat: featTensor });
      const probs = out.hand.data as Float32Array;
      const hands = decodePm2sHandParts(probs, encoded.sortedToOriginal);
      const lowNotes = notes.map((n, i) => ({ n, h: hands[i] })).filter((x) => x.n.midiPitch <= 50);
      const highNotes = notes.map((n, i) => ({ n, h: hands[i] })).filter((x) => x.n.midiPitch >= 67);
      const leftAccuracy = lowNotes.filter((x) => x.h === 'left').length / lowNotes.length;
      const rightAccuracy = highNotes.filter((x) => x.h === 'right').length / highNotes.length;
      expect(leftAccuracy).toBeGreaterThanOrEqual(0.85);
      expect(rightAccuracy).toBeGreaterThanOrEqual(0.85);
    } finally {
      await handSess.release();
    }

    // 2. pm2s-beat: confirm finite beat/downbeat probabilities and valid BeatEstimate
    let pm2sBeats;
    const beatSess = await ort.InferenceSession.create(
      new Uint8Array(readFileSync(PM2S_PATHS.beat)),
      { executionProviders: ['wasm'] },
    );
    try {
      const out = await beatSess.run({ feat: featTensor });
      const bProbs = out.beat.data as Float32Array;
      const dbProbs = out.downbeat.data as Float32Array;
      pm2sBeats = decodePm2sBeats(bProbs, dbProbs, encoded.sortedOnsetsSec);
      expect(pm2sBeats.beatsSec.length).toBeGreaterThanOrEqual(8);
      expect(pm2sBeats.estimatedBpm).not.toBeNull();
      expect(pm2sBeats.estimatedBpm!).toBeGreaterThanOrEqual(90);
      expect(pm2sBeats.estimatedBpm!).toBeLessThanOrEqual(150);
    } finally {
      await beatSess.release();
    }

    // 3. pm2s-timesig: confirm 4/4 classification
    const tsSess = await ort.InferenceSession.create(
      new Uint8Array(readFileSync(PM2S_PATHS.timesig)),
      { executionProviders: ['wasm'] },
    );
    try {
      const out = await tsSess.run({ feat: featTensor });
      const meter = decodePm2sTimeSignature(out.timesig.data as Float32Array, pm2sBeats);
      expect(meter).toBe('4/4');
    } finally {
      await tsSess.release();
    }

    // 4. pm2s-key: confirm G major key signature detection
    const keySess = await ort.InferenceSession.create(
      new Uint8Array(readFileSync(PM2S_PATHS.key)),
      { executionProviders: ['wasm'] },
    );
    try {
      const out = await keySess.run({ feat: featTensor });
      const detectedKey = decodePm2sKeySignature(
        out.key.data as Float32Array,
        encoded.noteCount,
        notes,
        [{ startSec: 0, endSec: 8, label: 'G' }],
      );
      expect(detectedKey).not.toBeNull();
      expect(detectedKey!.alphaTexToken).toBe('G');
      expect(detectedKey!.fifths).toBe(1);
    } finally {
      await keySess.release();
    }
  }, 45_000);
});

describe('PM2S chunking, tight-quota pure-TS fallbacks & Grand Staff alphaTex GP7 round-trip', () => {
  it('plans overlapping chunks for >500-note sequences and assigns deterministic C4 fallback hands', () => {
    const chunks = planPm2sChunks(1100, 500, 100);
    expect(chunks.length).toBe(3);
    expect(chunks[0].keepStart).toBe(0);
    expect(chunks[chunks.length - 1].keepEnd).toBe(1100);
    const sliced = slicePm2sFeatures(new Float32Array(20 * PM2S_FEATURE_DIM), 2, 7);
    expect(sliced.length).toBe(5 * PM2S_FEATURE_DIM);

    const fbNotes: RawNoteCandidate[] = [
      { startSec: 0.0, endSec: 0.5, midiPitch: 36, confidence: 0.9 }, // C2 -> left
      { startSec: 0.0, endSec: 0.5, midiPitch: 72, confidence: 0.9 }, // C5 -> right
      { startSec: 0.5, endSec: 1.0, midiPitch: 48, confidence: 0.9 }, // C3 -> left
      { startSec: 0.5, endSec: 1.0, midiPitch: 64, confidence: 0.9 }, // E4 -> right
    ];
    expect(assignPianoHandsFallback(fbNotes)).toEqual(['left', 'right', 'left', 'right']);
  });

  it('emits 2-staff Grand Staff alphaTex (G2 + F4, equal bar counts, A0..C8, chords, ties) and round-trips through Gp7Exporter', async () => {
    const raw: RawTranscriptionResult = {
      engineId: 'transkun+pm2s+pm2s_beat+chords_lvc',
      backendUsed: 'wasm',
      durationSec: 4.0,
      noteEngine: 'transkun',
      beats: {
        beatsSec: [0, 0.5, 1.0, 1.5, 2.0, 2.5, 3.0, 3.5],
        downbeatsSec: [0, 2.0],
        estimatedBpm: 120,
        confidence: 0.92,
      },
      chords: [
        { startSec: 0, endSec: 2.0, label: 'G' },
        { startSec: 2.0, endSec: 4.0, label: 'C' },
      ],
      detectedKeySignature: {
        label: 'G',
        alphaTexToken: 'G',
        fifths: 1,
        mode: 'major',
        tonicPc: 7,
        preferFlats: false,
        confidence: 0.95,
      },
      detectedMeter: '4/4',
      elapsedMs: 120,
      notes: [
        // Bar 1: LH A0 (MIDI 21) + G2, RH G-major chord with CC64 sustain into Bar 2
        {
          startSec: 0.0,
          endSec: 0.45,
          sustainedEndSec: 1.5,
          midiPitch: 21,
          confidence: 0.9,
          hand: 'left',
        },
        {
          startSec: 0.0,
          endSec: 0.95,
          midiPitch: 43,
          confidence: 0.9,
          hand: 'left',
        },
        {
          startSec: 0.0,
          endSec: 0.95,
          midiPitch: 67,
          confidence: 0.92,
          hand: 'right',
        },
        {
          startSec: 0.0,
          endSec: 0.95,
          midiPitch: 71,
          confidence: 0.92,
          hand: 'right',
        },
        // Bar 2: RH plays alone -> LH Bar 2 MUST pad cleanly with a rest bar so both staves have 2 bars
        {
          startSec: 2.0,
          endSec: 3.0,
          midiPitch: 72,
          confidence: 0.92,
          hand: 'right',
        },
      ],
    };

    const baseSettings: MusicalTranscribeSettings = {
      ...DEFAULT_MUSICAL_SETTINGS,
      instrument: 'piano',
      bpm: 120,
      meter: '4/4',
      timingGrid: '1/8',
      showChords: true,
      letNotesRing: false,
      title: 'Grand Staff Parity',
    };

    const legatoOut = buildDraftTabFromRaw(raw, baseSettings);
    expect(legatoOut.asciiTab).toBe('');
    expect(legatoOut.draft.bars).toHaveLength(2);
    expect(legatoOut.draft.bassStaffBars).toHaveLength(2);
    expect(legatoOut.draft.keySignature).toBe('G');
    expect(legatoOut.scoreNotation).toContain('\\instrument 0');
    expect(legatoOut.scoreNotation).toContain('\\clef G2');
    expect(legatoOut.scoreNotation).toContain('\\clef F4');
    expect(legatoOut.scoreNotation).toContain('\\ks G');
    expect(legatoOut.scoreNotation).toContain('A0');
    expect(legatoOut.scoreNotation).toContain('ch "G"');

    // Let notes ring extends A0 via CC64 sustain pedal (`sustainedEndSec: 1.5`)
    const ringOut = buildDraftTabFromRaw(raw, { ...baseSettings, letNotesRing: true });
    expect(ringOut.scoreNotation).toContain('{t}');

    // Round-trip through real `@coderline/alphatab` Gp7Exporter -> ScoreLoader
    const { bytes } = await exportNotationToGp7Binary(ringOut.scoreNotation, alphaTab);
    expect(bytes.byteLength).toBeGreaterThan(500);
    const reloaded = alphaTab.importer.ScoreLoader.loadScoreFromBytes(
      bytes,
      new alphaTab.Settings(),
    );
    expect(reloaded.tracks).toHaveLength(1);
    expect(reloaded.tracks[0].playbackInfo.program).toBe(0);
    expect(reloaded.tracks[0].staves).toHaveLength(2);
    expect(reloaded.tracks[0].staves[0].bars).toHaveLength(2);
    expect(reloaded.tracks[0].staves[1].bars).toHaveLength(2);
    expect(reloaded.tracks[0].staves[0].bars[0].clef).toBe(alphaTab.model.Clef.G2);
    expect(reloaded.tracks[0].staves[1].bars[0].clef).toBe(alphaTab.model.Clef.F4);
    expect(reloaded.tracks[0].staves[0].bars[0].keySignature).toBe(1);
  });
});

describe('Engine V3C routing, 6-stem piano extraction, quota downgrade, and 8-instrument Stage 3 invariants', () => {
  it('unlocks all 8 Solo instruments and all 5 Full-mix stems, preserving prefs and summaries cleanly', () => {
    for (const inst of ALL_TRANSCRIBE_INSTRUMENTS) {
      expect(isInstrumentImplemented(inst)).toBe(true);
    }
    for (const stem of ALL_FULL_MIX_STEMS) {
      expect(isFullMixStemImplemented(stem)).toBe(true);
    }

    const prefs = sanitizeAudioToTabPrefs({
      instrument: 'piano',
      recordingMode: 'full-mix',
      fullMixStems: ['piano', 'drums'],
    });
    expect(prefs.instrument).toBe('piano');
    expect(prefs.fullMixStems).toEqual(['piano', 'drums']);
    expect(prefs.fullMixInstruments).toEqual(['piano', 'drums']);

    // Mobile collapsed summary never leaks guitar tuning on Piano
    expect(
      formatAdjustTabSummary({
        instrument: 'piano',
        tuningId: 'guitar-standard',
        tuningLabel: 'Grand Staff',
        bpm: 112,
        timingGrid: '1/16',
      }),
    ).toBe('Piano · 112 BPM · 1/16');
  });

  it('routes Full-mix Piano & Piano+Drums+Vocals to 6-stem while keeping Bass+Drums+Vocals on SCNet Base', () => {
    const pianoOnlyFullMix = resolveTranscriptionRoute({
      instrument: 'piano',
      tuningId: 'guitar-standard',
      guitarTone: 'clean',
      modelTier: 'desktop',
      recordingMode: 'full-mix',
      separatorTier: 'high-gpu',
      targets: ['piano'],
    });
    expect(pianoOnlyFullMix.stemModelId).toBe('stem_bs_roformer_6s');
    expect(pianoOnlyFullMix.fallbackStemModelId).toBe('stem_htdemucs_6s');
    expect(pianoOnlyFullMix.stemTargets).toEqual(['piano']);

    const pianoBand = resolveTranscriptionRoute({
      instrument: 'piano',
      tuningId: 'guitar-standard',
      guitarTone: 'clean',
      modelTier: 'desktop',
      recordingMode: 'full-mix',
      separatorTier: 'standard',
      targets: ['piano', 'drums', 'vocals'],
    });
    expect(pianoBand.stemModelId).toBe('stem_htdemucs_6s');
    expect(pianoBand.stemTargets).toEqual(['piano', 'drums', 'vocals']);

    // Full-mix Piano MUST NOT download pm2s_beat (stays bar-locked to original-mix Beat This!)
    const fullMixAssets = getRequiredModelAssetIds(pianoBand, 'wasm');
    expect(fullMixAssets).toContain('transkun_model');
    expect(fullMixAssets).toContain('pm2s_hand');
    expect(fullMixAssets).toContain('pm2s_timesig');
    expect(fullMixAssets).toContain('pm2s_key');
    expect(fullMixAssets).not.toContain('pm2s_beat');
    expect(fullMixAssets).toContain('beat_this_final0');

    // Rhythm + Vocals without Guitar or Piano stays on fast 22.6 MB SCNet Base
    const rhythmSection = resolveTranscriptionRoute({
      instrument: 'bass-4',
      tuningId: 'bass-standard',
      guitarTone: 'clean',
      modelTier: 'desktop',
      recordingMode: 'full-mix',
      separatorTier: 'high-gpu',
      targets: ['bass-4', 'drums', 'vocals'],
    });
    expect(rhythmSection.stemModelId).toBe('stem_scnet_base');

    // Solo Piano uses pm2s_beat and skips Beat This! download under normal quota
    const soloPiano = resolveTranscriptionRoute({
      instrument: 'piano',
      tuningId: 'guitar-standard',
      guitarTone: 'clean',
      modelTier: 'desktop',
      recordingMode: 'solo',
    });
    const soloAssets = getRequiredModelAssetIds(soloPiano, 'webgpu');
    for (const tid of TRANSKUN_ASSET_IDS) expect(soloAssets).toContain(tid);
    for (const pid of PM2S_ALL_ASSET_IDS) expect(soloAssets).toContain(pid);
    expect(soloAssets).not.toContain('beat_this_final0');
    expect(soloAssets).not.toContain('logmel');

    // 6-stem separators support 'piano' while SCNet does not
    const dummyOrt = {} as StemOrtModuleLike;
    expect(new BsRoformer6sSeparator(dummyOrt, new ArrayBuffer(0)).supportedStems).toContain('piano');
    expect(new Htdemucs6sSeparator(dummyOrt, new ArrayBuffer(0), 'wasm').supportedStems).toContain(
      'piano',
    );
    expect(new ScnetBaseSeparator(dummyOrt, new ArrayBuffer(0)).supportedStems).not.toContain(
      'piano',
    );
  });

  it('downgrades Solo Piano gracefully under tight storage quota by skipping PM2S in favor of Beat This!', async () => {
    const soloPiano = resolveTranscriptionRoute({
      instrument: 'piano',
      tuningId: 'guitar-standard',
      guitarTone: 'clean',
      modelTier: 'desktop',
      recordingMode: 'solo',
    });

    // Tight quota: 140 MB free (< 179 MB full Solo Piano + 20 MB headroom, > ~115 MB without PM2S)
    const { route: effectiveRoute, downgradedForQuota } = await resolveQuotaAwareRoute({
      route: soloPiano,
      tier: 'wasm',
      cacheStorage: null,
      estimateStorage: async () => ({ quota: 140_000_000, usage: 0 }),
    });

    expect(downgradedForQuota).toBe(true);
    expect(effectiveRoute.skipPm2s).toBe(true);
    const downgradedIds = getRequiredModelAssetIds(effectiveRoute, 'wasm');
    expect(downgradedIds).toContain('transkun_model');
    expect(downgradedIds).toContain('beat_this_final0');
    expect(downgradedIds).not.toContain('pm2s_hand');
    expect(downgradedIds).not.toContain('pm2s_beat');

    const totalFallbackBytes = downgradedIds.reduce(
      (sum, id) => sum + FALLBACK_ASSET_SIZES_BYTES[id],
      0,
    );
    expect(totalFallbackBytes).toBeLessThan(120_000_000);
  });

  it('saves Piano as its own strictly separate ScoreBlock (-piano.gp) with zero TabBlocks in single & multi-track saves', async () => {
    const db = new WhipleashDB(`whipleash-piano-save-test-${Date.now()}`);
    await db.open();
    try {
      const pianoDraft = buildDraftTabFromRaw(
        {
          engineId: 'transkun+pm2s+pm2s_beat+chords_lvc',
          backendUsed: 'wasm',
          durationSec: 2.0,
          noteEngine: 'transkun',
          beats: { beatsSec: [0, 0.5, 1.0, 1.5], downbeatsSec: [0], estimatedBpm: 120, confidence: 0.9 },
          elapsedMs: 50,
          notes: [
            { startSec: 0, endSec: 0.9, midiPitch: 48, confidence: 0.9, hand: 'left' },
            { startSec: 0, endSec: 0.9, midiPitch: 64, confidence: 0.9, hand: 'right' },
          ],
        },
        { ...DEFAULT_MUSICAL_SETTINGS, instrument: 'piano', bpm: 120, meter: '4/4' },
      );

      const guitarDraft = buildDraftTabFromRaw(
        {
          engineId: 'guitab_e25+beat_this_final0+chords_lvc',
          backendUsed: 'wasm',
          durationSec: 2.0,
          noteEngine: 'guitab',
          beats: { beatsSec: [0, 0.5, 1.0, 1.5], downbeatsSec: [0], estimatedBpm: 120, confidence: 0.9 },
          elapsedMs: 50,
          notes: [{ startSec: 0, endSec: 0.5, midiPitch: 52, confidence: 0.9 }],
        },
        { ...DEFAULT_MUSICAL_SETTINGS, instrument: 'guitar-6', bpm: 120, meter: '4/4' },
      );

      const res = await saveDraftToWhipleash(
        {
          target: { mode: 'new', title: 'Band Piano Session', folderId: null },
          includeGp: true,
          includeText: true,
          draft: guitarDraft.draft,
          scoreNotation: guitarDraft.scoreNotation,
          asciiTab: guitarDraft.asciiTab,
          isMultiTrack: true,
          tracks: [
            {
              instrument: 'guitar-6',
              draft: guitarDraft.draft,
              scoreNotation: guitarDraft.scoreNotation,
              asciiTab: guitarDraft.asciiTab,
            },
            {
              instrument: 'piano',
              draft: pianoDraft.draft,
              scoreNotation: pianoDraft.scoreNotation,
              asciiTab: pianoDraft.asciiTab,
            },
          ],
          sourceFileName: 'band-session.wav',
        },
        { database: db, alphaTabEngine: alphaTab, skipSyncPush: true },
      );

      const scoreBlocks = res.addedBlocks.filter((b) => b.type === 'score');
      const tabBlocks = res.addedBlocks.filter((b) => b.type === 'tab');
      expect(scoreBlocks).toHaveLength(2);
      expect(tabBlocks).toHaveLength(1); // Guitar text tab only; Piano never emits a TabBlock
      const pianoScore = scoreBlocks.find((b) => b.fileName === 'band-session-piano.gp');
      expect(pianoScore).toBeDefined();
      expect(pianoScore?.title).toBe('Piano');
    } finally {
      await db.delete();
    }
  });
});

describe.skipIf(!HAS_MANIFEST_V3)('local manifest-v3.json Piano asset SHA-256 validation', () => {
  it('validates all 8 Engine V3C Piano assets and 33 total entries in manifest-v3.json', () => {
    const manifest = JSON.parse(readFileSync(MANIFEST_V3_PATH, 'utf8')) as TranscribeModelManifest;
    expect(manifest.version).toBe(3);
    expect(Object.keys(manifest.files)).toHaveLength(33);

    const v3cIds = [...TRANSKUN_ASSET_IDS, ...PM2S_ALL_ASSET_IDS] as const;
    for (const id of v3cIds) {
      const entry = manifest.files[id];
      expect(entry, `Missing ${id} in manifest-v3.json`).toBeDefined();
      expect(entry!.path.startsWith('models/v3/')).toBe(true);
      const localName = entry!.path.split('/').pop()!;
      const localPath = resolve(CACHE_DIR, localName);
      expect(existsSync(localPath)).toBe(true);
      const buf = readFileSync(localPath);
      expect(buf.byteLength).toBe(entry!.sizeBytes);
      expect(createHash('sha256').update(buf).digest('hex')).toBe(entry!.sha256);
    }
  });
});
