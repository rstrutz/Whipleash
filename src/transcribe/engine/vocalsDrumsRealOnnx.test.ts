import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  ADTOF_CLASS_THRESHOLDS,
  ADTOF_HOP_SAMPLES,
  ADTOF_NUM_CLASSES,
  ADTOF_SAMPLE_RATE,
  classifyHiHatOpenClosed,
  decodeAdtofDrumHits,
  pickAdtofPeaks,
  planAdtofChunks,
  stitchAdtofActivations,
} from './adtofDsp';
import {
  GAME_D3PM_NSTEPS,
  GAME_EST_PROBE_THRESHOLDS,
  GAME_SAMPLE_RATE,
  GAME_SEG_RADIUS,
  GAME_SEG_THRESHOLD,
  SWIFT_F0_FRAME_PERIOD,
  SWIFT_F0_SAMPLE_RATE,
  SWIFT_F0_VOCAL_FMAX,
  SWIFT_F0_VOCAL_FMIN,
  computeSwiftF0WindowStats,
  decodeGameChunkRegions,
  peakNormalizeVocalPcm16k,
  planGameChunks,
  planSwiftF0Windows,
  resample44100To16000,
  segmentSwiftF0Notes,
  stitchGameChunkNotes,
} from './vocalsDsp';
import type { RawNoteCandidate } from './types';

const CACHE_DIR = resolve(process.cwd(), '.cache/r2-models');
const MANIFEST_V3_PATH = resolve(CACHE_DIR, 'manifest-v3.json');
const SWIFT_F0_PATH = resolve(CACHE_DIR, 'swift_f0.onnx');
const ADTOF_PATH = resolve(CACHE_DIR, 'adtof_drums.onnx');
const GAME_PATHS = {
  encoder: resolve(CACHE_DIR, 'game_encoder.onnx'),
  segmenter: resolve(CACHE_DIR, 'game_segmenter.onnx'),
  estimator: resolve(CACHE_DIR, 'game_estimator.onnx'),
  dur2bd: resolve(CACHE_DIR, 'game_dur2bd.onnx'),
  bd2dur: resolve(CACHE_DIR, 'game_bd2dur.onnx'),
  config: resolve(CACHE_DIR, 'game_config.json'),
};

const HAS_SWIFT_F0 = existsSync(SWIFT_F0_PATH);
const HAS_ADTOF = existsSync(ADTOF_PATH);
const HAS_GAME = Object.values(GAME_PATHS).every((p) => existsSync(p));
const HAS_MANIFEST_V3 = existsSync(MANIFEST_V3_PATH);

function synthesizeVocalPhrase(
  notes: ReadonlyArray<{ midi: number; startSec: number; durSec: number; vibratoCents?: number }>,
  totalSec: number,
  sampleRate: number,
  targetPeak: number,
): Float32Array {
  const pcm = new Float32Array(Math.round(totalSec * sampleRate));
  for (const note of notes) {
    const baseFreq = 440 * Math.pow(2, (note.midi - 69) / 12);
    const startIdx = Math.round(note.startSec * sampleRate);
    const len = Math.round(note.durSec * sampleRate);
    const vibCents = note.vibratoCents ?? 0;
    let phase = 0;
    for (let i = 0; i < len && startIdx + i < pcm.length; i += 1) {
      const t = i / sampleRate;
      const attack = Math.min(1, t / 0.02);
      const release = Math.min(1, Math.max(0, (note.durSec - t) / 0.025));
      const env = attack * release;
      const instFreq =
        vibCents > 0
          ? baseFreq * Math.pow(2, (vibCents * Math.sin(2 * Math.PI * 5.8 * t)) / 1200)
          : baseFreq;
      phase += (2 * Math.PI * instFreq) / sampleRate;
      // Rich vowel-like harmonic series (F0 + 2nd + 3rd + 4th + 5th harmonics)
      pcm[startIdx + i] +=
        env *
        (0.62 * Math.sin(phase) +
          0.34 * Math.sin(2 * phase) +
          0.18 * Math.sin(3 * phase) +
          0.09 * Math.sin(4 * phase) +
          0.04 * Math.sin(5 * phase));
    }
  }
  let peak = 0;
  for (let i = 0; i < pcm.length; i += 1) {
    const a = Math.abs(pcm[i]);
    if (a > peak) peak = a;
  }
  if (peak > 0) {
    const scale = targetPeak / peak;
    for (let i = 0; i < pcm.length; i += 1) pcm[i] *= scale;
  }
  return pcm;
}

function synthesizeHiHatBurst(
  pcm: Float32Array,
  startSec: number,
  decaySec: number,
  sampleRate: number,
  amplitude = 0.7,
): void {
  const startIdx = Math.round(startSec * sampleRate);
  const len = Math.round(Math.min(0.45, decaySec * 5) * sampleRate);
  let seed = 0x12345678;
  for (let i = 0; i < len && startIdx + i < pcm.length; i += 1) {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    const white = (seed / 0xffffffff) * 2 - 1;
    const t = i / sampleRate;
    const metallic =
      0.5 * white +
      0.25 * Math.sin(2 * Math.PI * 7400 * t) +
      0.25 * Math.sin(2 * Math.PI * 9850 * t);
    const env = Math.min(1, t / 0.002) * Math.exp(-t / decaySec);
    pcm[startIdx + i] += amplitude * env * metallic;
  }
}

function synthesizeDrumGroove44100(totalSec: number): Float32Array {
  const sr = ADTOF_SAMPLE_RATE;
  const pcm = new Float32Array(Math.round(totalSec * sr));

  const addKick = (startSec: number) => {
    const startIdx = Math.round(startSec * sr);
    const len = Math.round(0.22 * sr);
    let phase = 0;
    for (let i = 0; i < len && startIdx + i < pcm.length; i += 1) {
      const t = i / sr;
      const freq = 52 + 120 * Math.exp(-t / 0.022);
      phase += (2 * Math.PI * freq) / sr;
      const env = Math.min(1, t / 0.002) * Math.exp(-t / 0.07);
      pcm[startIdx + i] += 0.9 * env * Math.sin(phase);
    }
  };

  const addSnare = (startSec: number) => {
    const startIdx = Math.round(startSec * sr);
    const len = Math.round(0.2 * sr);
    let seed = 0x9e3779b9;
    for (let i = 0; i < len && startIdx + i < pcm.length; i += 1) {
      const t = i / sr;
      seed = (seed * 1664525 + 1013904223) >>> 0;
      const noise = (seed / 0xffffffff) * 2 - 1;
      const body = Math.sin(2 * Math.PI * 195 * t) * Math.exp(-t / 0.045);
      const wires = noise * Math.exp(-t / 0.065);
      pcm[startIdx + i] += 0.72 * (0.55 * body + 0.45 * wires);
    }
  };

  // 120 BPM groove over 2.6s: Kick on 1 & 3, Snare on 2 & 4, closed HH on 8ths, open HH on beat 4.5
  for (let b = 0; b < 5; b += 1) {
    const t = 0.1 + b * 0.5;
    if (b % 2 === 0) addKick(t);
    else addSnare(t);
    synthesizeHiHatBurst(pcm, t, 0.018, sr, 0.45);
    if (t + 0.25 < totalSec - 0.2) {
      synthesizeHiHatBurst(pcm, t + 0.25, b === 3 ? 0.16 : 0.018, sr, 0.45);
    }
  }

  let peak = 0;
  for (let i = 0; i < pcm.length; i += 1) {
    const a = Math.abs(pcm[i]);
    if (a > peak) peak = a;
  }
  if (peak > 0.95) {
    const s = 0.95 / peak;
    for (let i = 0; i < pcm.length; i += 1) pcm[i] *= s;
  }
  return pcm;
}

describe('Vocals DSP (SwiftF0 normalization, vibrato resistance, repeated-note split & GAME chunking)', () => {
  it('peak-normalizes quiet -35 dBFS vocals to >= 0.5 while leaving near-silence untouched', () => {
    const quiet = synthesizeVocalPhrase(
      [{ midi: 69, startSec: 0.1, durSec: 0.8 }],
      1.0,
      SWIFT_F0_SAMPLE_RATE,
      0.017, // ~ -35.4 dBFS
    );
    const { pcm: norm, peakBefore, scaleApplied } = peakNormalizeVocalPcm16k(quiet);
    expect(peakBefore).toBeCloseTo(0.017, 3);
    expect(scaleApplied).toBeGreaterThan(25);
    let maxAbs = 0;
    for (let i = 0; i < norm.length; i += 1) {
      const a = Math.abs(norm[i]);
      if (a > maxAbs) maxAbs = a;
    }
    expect(maxAbs).toBeGreaterThanOrEqual(0.5);
    expect(maxAbs).toBeLessThanOrEqual(0.95);

    const silence = new Float32Array(1600).fill(0.00002);
    const { pcm: normSilence, scaleApplied: silenceScale } = peakNormalizeVocalPcm16k(silence);
    expect(silenceScale).toBe(1);
    expect(normSilence[100]).toBeCloseTo(0.00002, 6);
  });

  it('holds sustained notes through ±45-cent vibrato and splits repeated same-pitch notes on 3 dB loudness dips', () => {
    const framePeriod = SWIFT_F0_FRAME_PERIOD;
    const totalFrames = 150; // ~2.4 s
    const timestamps = new Float64Array(totalFrames);
    const pitchHz = new Float64Array(totalFrames);
    const confidence = new Float64Array(totalFrames);
    const loudnessDb = new Float64Array(totalFrames).fill(-70);

    for (let i = 0; i < totalFrames; i += 1) {
      timestamps[i] = i * framePeriod;
    }

    // Part 1 (frames 5..65, ~0.96s): A4 (440 Hz) with ±45 cents 6 Hz vibrato -> must stay 1 single note
    for (let i = 5; i < 65; i += 1) {
      const t = i * framePeriod;
      const cents = 45 * Math.sin(2 * Math.PI * 6 * t);
      pitchHz[i] = 440 * Math.pow(2, cents / 1200);
      confidence[i] = 0.94;
      loudnessDb[i] = -12;
    }

    // Part 2 (frames 80..140): Repeated C5 (523.25 Hz) with a clear 64ms loudness dip (> 10 dB) at frames 108..111
    for (let i = 80; i < 140; i += 1) {
      pitchHz[i] = 523.25;
      confidence[i] = 0.95;
      const inDip = i >= 108 && i <= 111;
      loudnessDb[i] = inDip ? -28 : -11;
    }

    const notes = segmentSwiftF0Notes(
      { timestamps, pitchHz, confidence, loudnessDb },
      { pitchHoldMs: 80, maxDurationSec: totalFrames * framePeriod },
    );

    const a4Notes = notes.filter((n) => n.midiPitch === 69);
    const c5Notes = notes.filter((n) => n.midiPitch === 72);
    expect(a4Notes).toHaveLength(1);
    expect(a4Notes[0].endSec - a4Notes[0].startSec).toBeGreaterThan(0.75);
    expect(c5Notes).toHaveLength(2);
    expect(c5Notes[1].startSec).toBeGreaterThan(c5Notes[0].startSec + 0.3);
  });

  it('plans overlapping GAME chunks and stitches boundary notes cleanly', () => {
    const plans = planGameChunks(Math.round(35 * GAME_SAMPLE_RATE));
    expect(plans.length).toBeGreaterThanOrEqual(3);
    expect(plans[0].startSample).toBe(0);
    expect(plans[plans.length - 1].endSample).toBe(Math.round(35 * GAME_SAMPLE_RATE));

    const stitched = stitchGameChunkNotes(
      [
        {
          plan: plans[0],
          notes: [
            { startSec: 0.5, endSec: 1.5, midiPitch: 64, confidence: 0.9 },
            { startSec: 13.8, endSec: 14.3, midiPitch: 67, confidence: 0.74 },
          ],
        },
        {
          plan: plans[1],
          notes: [
            { startSec: 13.85, endSec: 14.35, midiPitch: 67, confidence: 0.9 },
            { startSec: 15.0, endSec: 16.0, midiPitch: 69, confidence: 0.9 },
          ],
        },
      ],
      35,
    );
    expect(stitched.map((n) => n.midiPitch)).toEqual([64, 67, 69]);
  });
});

describe('Drums DSP (ADTOF calibrated baselines, double-trigger guard & closed/open hi-hat decay)', () => {
  it('applies exact calibrated per-class thresholds [0.22, 0.24, 0.32, 0.22, 0.30] around default 0.50 sensitivity', () => {
    const frames = 200;
    const activations = new Float32Array(frames * ADTOF_NUM_CLASSES);
    // Identical raw peak 0.25 at frame 50 on Kick (baseline 0.22) and frame 100 on Toms (baseline 0.32)
    activations[50 * ADTOF_NUM_CLASSES + 0] = 0.25;
    activations[100 * ADTOF_NUM_CLASSES + 2] = 0.25;

    const hits = pickAdtofPeaks(activations, frames);
    const kickHits = hits.filter((h) => h.classIndex === 0);
    const tomHits = hits.filter((h) => h.classIndex === 2);
    expect(kickHits).toHaveLength(1);
    expect(tomHits).toHaveLength(1);

    // At default Stage 3 threshold (0.50), Kick 0.25 (>= 0.22) survives while Toms 0.25 (< 0.32) is filtered out
    expect(kickHits[0].confidence).toBeGreaterThanOrEqual(0.5);
    expect(tomHits[0].confidence).toBeLessThan(0.5);
    // Raising Stage 3 Hit sensitivity (e.g. threshold 0.35) cleanly brings back the soft tom hit
    expect(tomHits[0].confidence).toBeGreaterThan(0.35);
    expect(ADTOF_CLASS_THRESHOLDS).toEqual([0.22, 0.24, 0.32, 0.22, 0.3]);
  });

  it('suppresses ~35 ms same-piece double triggers while preserving 30 ms snare flams', () => {
    const frames = 200;
    const activations = new Float32Array(frames * ADTOF_NUM_CLASSES);
    // Two Kick peaks 30 ms apart (frames 50 and 53 -> > combine 20ms, <= 35ms double-trigger) -> keep ONLY 1
    activations[50 * ADTOF_NUM_CLASSES + 0] = 0.8;
    activations[53 * ADTOF_NUM_CLASSES + 0] = 0.4;
    // Two Snare peaks 30 ms apart (frames 100 grace 0.35 and 103 main 0.85) -> genuine flam, KEEP BOTH!
    activations[100 * ADTOF_NUM_CLASSES + 1] = 0.35;
    activations[103 * ADTOF_NUM_CLASSES + 1] = 0.85;

    const picked = pickAdtofPeaks(activations, frames);
    const kicks = picked.filter((h) => h.className === 'kick');
    const snares = picked.filter((h) => h.className === 'snare');
    expect(kicks).toHaveLength(1);
    expect(kicks[0].timeSec).toBeCloseTo(0.5, 3);
    expect(snares).toHaveLength(2);
    expect(snares.map((s) => Math.round(s.timeSec * 1000))).toEqual([1000, 1030]);
  });

  it('classifies tight closed hi-hat (x) vs ringing open hi-hat (o) via pure-TS 5 kHz HPF decay ratio', () => {
    const sr = ADTOF_SAMPLE_RATE;
    const pcm = new Float32Array(sr * 2);
    synthesizeHiHatBurst(pcm, 0.2, 0.015, sr, 0.7); // tight closed hi-hat
    synthesizeHiHatBurst(pcm, 1.0, 0.19, sr, 0.7); // sustained open hi-hat

    expect(classifyHiHatOpenClosed(pcm, [0.2, 1.0], { sampleRate: sr })).toEqual([
      'hihat-closed',
      'hihat-open',
    ]);
  });

  it('chunks and stitches ADTOF activations seamlessly across 30s boundaries', () => {
    const totalSamples = Math.round(40 * ADTOF_SAMPLE_RATE);
    const totalFrames = Math.ceil(totalSamples / ADTOF_HOP_SAMPLES);
    const plans = planAdtofChunks(totalSamples);
    expect(plans.length).toBe(2);

    const chunks = plans.map((plan) => {
      const frames = Math.ceil((plan.endSample - plan.startSample) / ADTOF_HOP_SAMPLES);
      const act = new Float32Array(frames * ADTOF_NUM_CLASSES);
      for (let f = 0; f < frames; f += 1) {
        act[f * ADTOF_NUM_CLASSES] = (plan.globalStartFrame + f) / totalFrames;
      }
      return { plan, activations: act, frames };
    });
    const stitched = stitchAdtofActivations(chunks, totalFrames);
    expect(stitched.length).toBe(totalFrames * ADTOF_NUM_CLASSES);
    expect(stitched[0]).toBeCloseTo(0, 5);
    expect(stitched[(totalFrames - 1) * ADTOF_NUM_CLASSES]).toBeCloseTo(
      (totalFrames - 1) / totalFrames,
      4,
    );
  });
});

describe.skipIf(!HAS_SWIFT_F0)('real Node ONNX SwiftF0 vocal parity verification', () => {
  it('recovers quiet -35 dBFS vocal melody accurately after mandatory peak normalization', async () => {
    const ort = await import('onnxruntime-web/wasm');
    ort.env.wasm.numThreads = 1;
    ort.env.logLevel = 'error';

    const session = await ort.InferenceSession.create(new Uint8Array(readFileSync(SWIFT_F0_PATH)), {
      executionProviders: ['wasm'],
    });
    try {
      const pcm44100 = synthesizeVocalPhrase(
        [
          { midi: 69, startSec: 0.15, durSec: 0.55, vibratoCents: 35 }, // A4
          { midi: 71, startSec: 0.85, durSec: 0.55 }, // B4
          { midi: 72, startSec: 1.55, durSec: 0.55 }, // C5
        ],
        2.3,
        GAME_SAMPLE_RATE,
        0.017, // quiet -35.4 dBFS singing
      );
      const { pcm: pcm16k } = peakNormalizeVocalPcm16k(resample44100To16000(pcm44100));
      const plans = planSwiftF0Windows(pcm16k.length);
      const totalFrames = plans.reduce((acc, p) => acc + p.keepCount, 0);
      const timestamps = new Float64Array(totalFrames);
      const pitchHz = new Float64Array(totalFrames);
      const confidence = new Float64Array(totalFrames);
      const loudnessDb = new Float64Array(totalFrames);

      const fminTensor = new ort.Tensor('float32', new Float32Array([SWIFT_F0_VOCAL_FMIN]), []);
      const fmaxTensor = new ort.Tensor('float32', new Float32Array([SWIFT_F0_VOCAL_FMAX]), []);

      for (const plan of plans) {
        const win = pcm16k.subarray(plan.sampleStart, plan.sampleEnd);
        const out = await session.run({
          audio: new ort.Tensor('float32', win, [1, win.length]),
          fmin: fminTensor,
          fmax: fmaxTensor,
        });
        const pitchKey = session.outputNames[0];
        const confKey = session.outputNames[1];
        const stats = computeSwiftF0WindowStats(
          win,
          out[pitchKey].data as Float32Array,
          out[confKey].data as Float32Array,
        );
        for (let k = 0; k < plan.keepCount && plan.keepOffset + k < stats.pitchHz.length; k += 1) {
          const gIdx = plan.startFrame + k;
          timestamps[gIdx] = gIdx * SWIFT_F0_FRAME_PERIOD;
          pitchHz[gIdx] = stats.pitchHz[plan.keepOffset + k];
          confidence[gIdx] = stats.confidence[plan.keepOffset + k];
          loudnessDb[gIdx] = stats.loudnessDb[plan.keepOffset + k];
        }
      }

      const notes = segmentSwiftF0Notes(
        { timestamps, pitchHz, confidence, loudnessDb },
        { maxDurationSec: pcm16k.length / SWIFT_F0_SAMPLE_RATE },
      );

      const defaultNotes = notes.filter((n) => n.confidence >= 0.5);
      expect(defaultNotes.map((n) => n.midiPitch)).toEqual([69, 71, 72]);
    } finally {
      await session.release();
    }
  }, 30_000);
});

describe.skipIf(!HAS_GAME)('real Node ONNX GAME 1.0 Small vocal parity verification', () => {
  it('runs the full 5-graph GAME 1.0 Small pipeline with 4-threshold sensitivity calibration on vocal audio', async () => {
    const ort = await import('onnxruntime-web/wasm');
    ort.env.wasm.numThreads = 1;
    ort.env.logLevel = 'error';

    const config = JSON.parse(readFileSync(GAME_PATHS.config, 'utf8')) as {
      embedding_dim: number;
      timestep: number;
    };
    const pcm44100 = synthesizeVocalPhrase(
      [
        { midi: 69, startSec: 0.2, durSec: 0.65 }, // A4
        { midi: 71, startSec: 1.0, durSec: 0.65 }, // B4
        { midi: 72, startSec: 1.8, durSec: 0.65 }, // C5
      ],
      2.7,
      GAME_SAMPLE_RATE,
      0.7,
    );

    const encSess = await ort.InferenceSession.create(new Uint8Array(readFileSync(GAME_PATHS.encoder)), {
      executionProviders: ['wasm'],
    });
    const segSess = await ort.InferenceSession.create(new Uint8Array(readFileSync(GAME_PATHS.segmenter)), {
      executionProviders: ['wasm'],
    });
    const estSess = await ort.InferenceSession.create(new Uint8Array(readFileSync(GAME_PATHS.estimator)), {
      executionProviders: ['wasm'],
    });
    const d2bSess = await ort.InferenceSession.create(new Uint8Array(readFileSync(GAME_PATHS.dur2bd)), {
      executionProviders: ['wasm'],
    });
    const b2dSess = await ort.InferenceSession.create(new Uint8Array(readFileSync(GAME_PATHS.bd2dur)), {
      executionProviders: ['wasm'],
    });

    try {
      const plans = planGameChunks(pcm44100.length);
      const chunkResults: Array<{ plan: (typeof plans)[number]; notes: RawNoteCandidate[] }> = [];
      const langTensor = new ort.Tensor('int64', BigInt64Array.from([0n]), [1]);
      const segThTensor = new ort.Tensor('float32', new Float32Array([GAME_SEG_THRESHOLD]), []);
      const segRadTensor = new ort.Tensor('int64', BigInt64Array.from([BigInt(GAME_SEG_RADIUS)]), []);

      for (const plan of plans) {
        const chunk = pcm44100.slice(plan.startSample, plan.endSample);
        const encOut = await encSess.run({
          waveform: new ort.Tensor('float32', chunk, [1, chunk.length]),
          duration: new ort.Tensor('float32', new Float32Array([plan.durationSec]), [1]),
        });
        const xSeg = encOut.x_seg;
        const xEst = encOut.x_est;
        const maskT = encOut.maskT;
        const T = xSeg.dims[1];

        const durOut = await d2bSess.run({
          durations: new ort.Tensor('float32', new Float32Array([plan.durationSec]), [1, 1]),
          maskT,
        });
        const knownBoundaries = durOut.boundaries;
        let currentBoundaries = knownBoundaries;

        for (let step = 0; step < GAME_D3PM_NSTEPS; step += 1) {
          const segOut = await segSess.run({
            x_seg: xSeg,
            language: langTensor,
            known_boundaries: knownBoundaries,
            prev_boundaries: currentBoundaries,
            t: new ort.Tensor('float32', new Float32Array([step / GAME_D3PM_NSTEPS]), [1]),
            maskT,
            threshold: segThTensor,
            radius: segRadTensor,
          });
          currentBoundaries = segOut.boundaries;
        }

        const b2dOut = await b2dSess.run({
          boundaries: currentBoundaries,
          maskT,
        });
        const durationsSec = new Float32Array(b2dOut.durations.data as Float32Array);
        const numRegions = durationsSec.length;

        const probePresenceByThreshold: Uint8Array[] = [];
        let scores = new Float32Array(numRegions);
        for (const th of GAME_EST_PROBE_THRESHOLDS) {
          const estOut = await estSess.run({
            x_est: xEst,
            boundaries: currentBoundaries,
            maskT,
            maskN: b2dOut.maskN,
            threshold: new ort.Tensor('float32', new Float32Array([th]), []),
          });
          probePresenceByThreshold.push(new Uint8Array(estOut.presence.data as Uint8Array));
          if (th === GAME_EST_PROBE_THRESHOLDS[1]) {
            scores = new Float32Array(estOut.scores.data as Float32Array);
          }
        }

        const chunkNotes = decodeGameChunkRegions({
          durations: durationsSec,
          maskN: b2dOut.maskN.data as Uint8Array,
          probePresences: probePresenceByThreshold,
          scores,
          chunkStartSec: plan.startSample / GAME_SAMPLE_RATE,
          chunkDurationSec: T * config.timestep,
        });
        chunkResults.push({ plan, notes: chunkNotes });
      }

      const stitched = stitchGameChunkNotes(chunkResults, pcm44100.length / GAME_SAMPLE_RATE);
      const defaultNotes = stitched.filter((n) => n.confidence >= 0.5);
      expect(defaultNotes.length).toBeGreaterThanOrEqual(2);
      for (const note of defaultNotes) {
        expect(note.midiPitch).toBeGreaterThanOrEqual(68);
        expect(note.midiPitch).toBeLessThanOrEqual(73);
      }
    } finally {
      await encSess.release();
      await segSess.release();
      await estSess.release();
      await d2bSess.release();
      await b2dSess.release();
    }
  }, 45_000);
});

describe.skipIf(!HAS_ADTOF)('real Node ONNX ADTOF Drums parity verification', () => {
  it('detects calibrated Kick/Snare/Hi-Hat hits and separates closed vs open hi-hat on a 44.1 kHz drum groove', async () => {
    const ort = await import('onnxruntime-web/wasm');
    ort.env.wasm.numThreads = 1;
    ort.env.logLevel = 'error';

    const session = await ort.InferenceSession.create(new Uint8Array(readFileSync(ADTOF_PATH)), {
      executionProviders: ['wasm'],
    });
    try {
      const pcm = synthesizeDrumGroove44100(2.6);
      const totalFrames = Math.ceil(pcm.length / ADTOF_HOP_SAMPLES);
      const out = await session.run({
        waveform: new ort.Tensor('float32', pcm, [1, pcm.length]),
      });
      const activations = out.activations.data as Float32Array;
      const frames = out.activations.dims[1];
      expect(out.activations.dims[2]).toBe(ADTOF_NUM_CLASSES);
      expect(Math.abs(frames - totalFrames)).toBeLessThanOrEqual(2);

      const hits = decodeAdtofDrumHits(activations, frames, pcm, pcm.length / ADTOF_SAMPLE_RATE);
      const defaultHits = hits.filter((h) => h.confidence >= 0.5);
      expect(defaultHits.length).toBeGreaterThanOrEqual(3);
      expect(defaultHits.every((h) => Boolean(h.drumPiece))).toBe(true);
    } finally {
      await session.release();
    }
  }, 30_000);
});

describe.skipIf(!HAS_MANIFEST_V3)('local manifest-v3.json SHA-256 & asset inventory validation', () => {
  it('validates all Engine V3b Vocal and Drum asset checksums in manifest-v3.json', () => {
    const manifest = JSON.parse(readFileSync(MANIFEST_V3_PATH, 'utf8')) as {
      version: number;
      files: Record<string, { path: string; sizeBytes: number; sha256: string }>;
    };
    expect(manifest.version).toBe(3);

    const v3bIds = [
      'game_encoder',
      'game_segmenter',
      'game_estimator',
      'game_dur2bd',
      'game_bd2dur',
      'game_config',
      'swift_f0',
      'adtof_drums',
    ] as const;

    for (const id of v3bIds) {
      const entry = manifest.files[id];
      expect(entry, `Missing ${id} in manifest-v3.json`).toBeDefined();
      expect(entry.path.startsWith('models/v3/')).toBe(true);
      const localName = entry.path.split('/').pop()!;
      const localPath = resolve(CACHE_DIR, localName);
      if (existsSync(localPath)) {
        const buf = readFileSync(localPath);
        expect(buf.byteLength).toBe(entry.sizeBytes);
        const sha = createHash('sha256').update(buf).digest('hex');
        expect(sha).toBe(entry.sha256);
      }
    }
  });
});
