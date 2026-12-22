import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_OKARINA_THRESHOLDS,
  OKARINA_CHUNK,
  OKARINA_HOP,
  OKARINA_N_BINS,
  OKARINA_SAMPLE_RATE,
  OKARINA_SOLO_BASS_TH_SUS,
  OKARINA_WINDOW_SAMPLES,
  OkarinaStreamingDecoder,
  convertOkarinaNotesToCandidates,
  fillOkarinaAudioWindow,
  fuseLowGuitarHeadCandidates,
  fuseSoloBassHeadCandidates,
  maskOkarinaCqtOutOfRange,
  normalizeOkarinaPcm16k,
  planOkarinaWindows,
  sliceOkarinaPartFrames,
  type DecodedOkarinaFrameNote,
} from './okarinaDsp';
import { cleanRawNoteCandidates } from '../quantizer';
import type { RawNoteCandidate } from './types';

const CACHE_DIR = resolve(process.cwd(), '.cache/r2-models');
const CQT_PATH = resolve(CACHE_DIR, 'cqt156.onnx');
const OKARINA_L_PATH = resolve(CACHE_DIR, 'okarina_l.onnx');
const OKARINA_M_PATH = resolve(CACHE_DIR, 'okarina_m.onnx');
const HAS_LOCAL_MODELS =
  existsSync(CQT_PATH) && existsSync(OKARINA_L_PATH) && existsSync(OKARINA_M_PATH);

function synthesizePluckedBassLine(
  notes: ReadonlyArray<{ midi: number; startSec: number; durSec: number }>,
  totalSec: number,
  options: { targetPeak: number; brightPick?: boolean; hpfHz?: number },
): Float32Array {
  const sr = OKARINA_SAMPLE_RATE;
  const pcm = new Float32Array(Math.round(totalSec * sr));

  for (const n of notes) {
    const f0 = 440 * Math.pow(2, (n.midi - 69) / 12);
    const startIdx = Math.round(n.startSec * sr);
    const len = Math.round(n.durSec * sr);
    for (let i = 0; i < len && startIdx + i < pcm.length; i += 1) {
      const t = i / sr;
      const attack = Math.min(1, t / 0.008);
      const decay = Math.exp(-t * 2.8);
      const env = attack * decay;
      // Rich plucked electric bass spectrum (fundamental + 2nd..6th harmonics)
      const h1 = options.brightPick ? 0.35 : 0.72;
      const h2 = options.brightPick ? 0.55 : 0.42;
      const h3 = options.brightPick ? 0.45 : 0.22;
      const h4 = options.brightPick ? 0.32 : 0.1;
      const h5 = options.brightPick ? 0.2 : 0.05;
      pcm[startIdx + i] +=
        env *
        (h1 * Math.sin(2 * Math.PI * f0 * t) +
          h2 * Math.sin(2 * Math.PI * 2 * f0 * t) +
          h3 * Math.sin(2 * Math.PI * 3 * f0 * t) +
          h4 * Math.sin(2 * Math.PI * 4 * f0 * t) +
          h5 * Math.sin(2 * Math.PI * 5 * f0 * t));
    }
  }

  // Optional 1st-order high-pass filter (simulates phone mic / bright pick HPF at 120 Hz)
  if (options.hpfHz && options.hpfHz > 0) {
    const rc = 1 / (2 * Math.PI * options.hpfHz);
    const dt = 1 / sr;
    const alpha = rc / (rc + dt);
    let prevY = 0;
    let prevX = 0;
    for (let i = 0; i < pcm.length; i += 1) {
      const x = pcm[i];
      const y = alpha * (prevY + x - prevX);
      pcm[i] = y;
      prevX = x;
      prevY = y;
    }
  }

  let peak = 0;
  for (let i = 0; i < pcm.length; i += 1) {
    const a = Math.abs(pcm[i]);
    if (a > peak) peak = a;
  }
  if (peak > 0) {
    const scale = options.targetPeak / peak;
    for (let i = 0; i < pcm.length; i += 1) {
      pcm[i] *= scale;
    }
  }
  return pcm;
}

describe.skipIf(!HAS_LOCAL_MODELS)('real Node ONNX Okarina Solo Bass verification (okarina_l & okarina_m)', () => {
  async function runOkarinaOnPcm(
    ort: typeof import('onnxruntime-web/wasm'),
    cqtSess: import('onnxruntime-web/wasm').InferenceSession,
    netSess: import('onnxruntime-web/wasm').InferenceSession,
    pcm16k: Float32Array,
    mode: 'legacy-unnormalized' | 'v21-solo-bass',
  ): Promise<RawNoteCandidate[]> {
    const inputPcm = mode === 'v21-solo-bass' ? normalizeOkarinaPcm16k(pcm16k) : pcm16k;
    const totalFrames = Math.ceil(inputPcm.length / OKARINA_HOP);
    const plans = planOkarinaWindows(totalFrames);
    const audioWin = new Float32Array(OKARINA_WINDOW_SAMPLES);

    const [bassThOn, rawBassThSus] = DEFAULT_OKARINA_THRESHOLDS.bass;
    const [otherThOn, otherThSus] = DEFAULT_OKARINA_THRESHOLDS.other;
    const bassThSus = mode === 'v21-solo-bass' ? OKARINA_SOLO_BASS_TH_SUS : rawBassThSus;

    const bassDec = new OkarinaStreamingDecoder(Math.max(0.05, bassThOn * 0.45), bassThSus);
    const otherDec =
      mode === 'v21-solo-bass'
        ? new OkarinaStreamingDecoder(Math.max(0.05, otherThOn * 0.45), otherThSus)
        : null;

    const bassFrames: DecodedOkarinaFrameNote[] = [];
    const otherFrames: DecodedOkarinaFrameNote[] = [];

    for (const plan of plans) {
      fillOkarinaAudioWindow(inputPcm, plan.windowStartFrame, audioWin);
      const cqtIn = new ort.Tensor('float32', audioWin, [1, OKARINA_WINDOW_SAMPLES]);
      const cqtOut = await cqtSess.run({ [cqtSess.inputNames[0]]: cqtIn });
      const cqtData = (cqtOut[cqtSess.outputNames[0]].data as Float32Array).slice();
      maskOkarinaCqtOutOfRange(cqtData, plan.windowStartFrame, totalFrames);

      const netIn = new ort.Tensor('float32', cqtData, [1, OKARINA_CHUNK, OKARINA_N_BINS]);
      const netOut = await netSess.run({ [netSess.inputNames[0]]: netIn });
      const onsetAll = netOut.onset.data as Float32Array;
      const sustainAll = netOut.sustain.data as Float32Array;
      const keepRows = plan.localKeepEnd - plan.localKeepStart;

      bassFrames.push(
        ...bassDec.push(
          sliceOkarinaPartFrames(onsetAll, 'bass', plan.localKeepStart, plan.localKeepEnd),
          sliceOkarinaPartFrames(sustainAll, 'bass', plan.localKeepStart, plan.localKeepEnd),
          keepRows,
        ),
      );
      if (otherDec) {
        otherFrames.push(
          ...otherDec.push(
            sliceOkarinaPartFrames(onsetAll, 'other', plan.localKeepStart, plan.localKeepEnd),
            sliceOkarinaPartFrames(sustainAll, 'other', plan.localKeepStart, plan.localKeepEnd),
            keepRows,
          ),
        );
      }
    }

    bassFrames.push(...bassDec.finish());
    const durationSec = inputPcm.length / OKARINA_SAMPLE_RATE;
    const bassCands = convertOkarinaNotesToCandidates(bassFrames, bassThOn, durationSec, 0.15);

    if (!otherDec) return bassCands;

    otherFrames.push(...otherDec.finish());
    const otherCands = convertOkarinaNotesToCandidates(otherFrames, otherThOn, durationSec, 0.15);
    return fuseSoloBassHeadCandidates(bassCands, otherCands);
  }

  it('recovers quiet -30 dBFS DI bass, bright pick/120 Hz HPF bass, and upper-neck G2-A3 bass cleanly across okarina_l and okarina_m', async () => {
    const ort = await import('onnxruntime-web/wasm');
    ort.env.wasm.numThreads = 1;
    ort.env.logLevel = 'error';

    const cqtSess = await ort.InferenceSession.create(new Uint8Array(readFileSync(CQT_PATH)), {
      executionProviders: ['wasm'],
    });
    const lSess = await ort.InferenceSession.create(new Uint8Array(readFileSync(OKARINA_L_PATH)), {
      executionProviders: ['wasm'],
    });
    const mSess = await ort.InferenceSession.create(new Uint8Array(readFileSync(OKARINA_M_PATH)), {
      executionProviders: ['wasm'],
    });

    try {
      // 1. Very quiet -36 dBFS DI bass line: E1 (28), A1 (33), D2 (38), G2 (43)
      const quietDi = synthesizePluckedBassLine(
        [
          { midi: 28, startSec: 0.2, durSec: 0.65 },
          { midi: 33, startSec: 1.0, durSec: 0.65 },
          { midi: 38, startSec: 1.8, durSec: 0.65 },
          { midi: 43, startSec: 2.6, durSec: 0.65 },
        ],
        3.6,
        { targetPeak: 0.014 }, // ~ -37 dBFS peak (~ -42 dBFS RMS)
      );

      // 2. Bright pick / phone-miked 120 Hz HPF bass line: E1, A1, D2, G2
      const brightHpf = synthesizePluckedBassLine(
        [
          { midi: 28, startSec: 0.2, durSec: 0.65 },
          { midi: 33, startSec: 1.0, durSec: 0.65 },
          { midi: 38, startSec: 1.8, durSec: 0.65 },
          { midi: 43, startSec: 2.6, durSec: 0.65 },
        ],
        3.6,
        { targetPeak: 0.12, brightPick: true, hpfHz: 120 },
      );

      // 3. Upper-neck Solo Bass G2 (43) -> C3 (48) -> E3 (52) -> A3 (57)
      const upperNeck = synthesizePluckedBassLine(
        [
          { midi: 43, startSec: 0.2, durSec: 0.65 },
          { midi: 48, startSec: 1.0, durSec: 0.65 },
          { midi: 52, startSec: 1.8, durSec: 0.65 },
          { midi: 57, startSec: 2.6, durSec: 0.65 },
        ],
        3.6,
        { targetPeak: 0.15, brightPick: true },
      );

      const legacyQuietL = await runOkarinaOnPcm(ort, cqtSess, lSess, quietDi, 'legacy-unnormalized');
      const legacyBrightL = await runOkarinaOnPcm(ort, cqtSess, lSess, brightHpf, 'legacy-unnormalized');
      const legacyUpperL = await runOkarinaOnPcm(ort, cqtSess, lSess, upperNeck, 'legacy-unnormalized');
      const v21QuietL = await runOkarinaOnPcm(ort, cqtSess, lSess, quietDi, 'v21-solo-bass');
      const v21QuietM = await runOkarinaOnPcm(ort, cqtSess, mSess, quietDi, 'v21-solo-bass');

      const v21BrightL = await runOkarinaOnPcm(ort, cqtSess, lSess, brightHpf, 'v21-solo-bass');
      const v21BrightM = await runOkarinaOnPcm(ort, cqtSess, mSess, brightHpf, 'v21-solo-bass');

      const v21UpperL = await runOkarinaOnPcm(ort, cqtSess, lSess, upperNeck, 'v21-solo-bass');
      const v21UpperM = await runOkarinaOnPcm(ort, cqtSess, mSess, upperNeck, 'v21-solo-bass');

      const defaultSurviving = (cands: RawNoteCandidate[]) =>
        cleanRawNoteCandidates(
          cands.filter((c) => c.confidence >= 0.5),
          { minNoteDurationSec: 0.028, instrument: 'bass-4' },
        );

      const legacyTotal =
        defaultSurviving(legacyQuietL).length +
        defaultSurviving(legacyBrightL).length +
        defaultSurviving(legacyUpperL).length;
      const quietLNotes = defaultSurviving(v21QuietL);
      const quietMNotes = defaultSurviving(v21QuietM);
      const brightLNotes = defaultSurviving(v21BrightL);
      const brightMNotes = defaultSurviving(v21BrightM);
      const upperLNotes = defaultSurviving(v21UpperL);
      const upperMNotes = defaultSurviving(v21UpperM);
      const v21Total = quietLNotes.length + brightLNotes.length + upperLNotes.length;

      // V2.1 recovers dramatically more Solo Bass notes than legacy unnormalized bass-only decoding
      expect(legacyTotal).toBeLessThan(v21Total);

      // V2.1 recovers notes cleanly across ALL 3 Solo Bass failure cases on BOTH okarina_l and okarina_m
      expect(quietLNotes.length).toBeGreaterThanOrEqual(3);
      expect(quietMNotes.length).toBeGreaterThanOrEqual(3);
      expect(brightLNotes.length).toBeGreaterThanOrEqual(3);
      expect(brightMNotes.length).toBeGreaterThanOrEqual(3);
      expect(upperLNotes.length).toBeGreaterThanOrEqual(3);
      expect(upperMNotes.length).toBeGreaterThanOrEqual(3);
    } finally {
      await cqtSess.release();
      await lSess.release();
      await mSess.release();
    }
  }, 60_000);
});

describe('universal Okarina RMS stem normalization & low-end guitar head fusion', () => {
  it('recovers a quiet -30 dBFS isolated stem (even with a brief transient spike) without hard clipping', () => {
    const sr = OKARINA_SAMPLE_RATE;
    const pcm = new Float32Array(sr * 2);
    for (let i = 0; i < pcm.length; i += 1) {
      pcm[i] = 0.031 * Math.sin((2 * Math.PI * 220 * i) / sr);
    }
    pcm[1000] = 0.35;

    const normalized = normalizeOkarinaPcm16k(pcm);
    let sumSq = 0;
    let peak = 0;
    for (let i = 0; i < normalized.length; i += 1) {
      const v = normalized[i];
      sumSq += v * v;
      const a = Math.abs(v);
      if (a > peak) peak = a;
    }
    const rms = Math.sqrt(sumSq / normalized.length);
    expect(rms).toBeGreaterThan(0.16);
    expect(peak).toBeLessThanOrEqual(1.0);
  });

  it('fuses low-end MIDI 33..52 bass-head notes into 7-String / Drop-tuned Guitar other-head candidates', () => {
    const otherCands: RawNoteCandidate[] = [
      { startSec: 0.5, endSec: 1.0, midiPitch: 40, confidence: 0.82 },
      { startSec: 1.0, endSec: 1.5, midiPitch: 55, confidence: 0.9 },
    ];
    const bassCands: RawNoteCandidate[] = [
      { startSec: 0.0, endSec: 0.48, midiPitch: 33, confidence: 0.88 },
      { startSec: 0.25, endSec: 0.48, midiPitch: 35, confidence: 0.86 },
      { startSec: 0.51, endSec: 1.02, midiPitch: 40, confidence: 0.91 },
      { startSec: 1.2, endSec: 1.5, midiPitch: 28, confidence: 0.95 },
      { startSec: 1.6, endSec: 1.9, midiPitch: 60, confidence: 0.95 },
    ];

    const fused = fuseLowGuitarHeadCandidates(otherCands, bassCands);
    expect(fused.map((n) => n.midiPitch)).toEqual([33, 35, 40, 55]);
    const e2 = fused.find((n) => n.midiPitch === 40)!;
    expect(e2.confidence).toBe(0.91);
    expect(e2.endSec).toBe(1.02);
  });
});
