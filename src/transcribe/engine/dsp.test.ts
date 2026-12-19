import { describe, expect, it } from 'vitest';
import {
  BEAT_THIS_FPS,
  BEAT_THIS_N_FFT,
  applyNaturalTempoPrior,
  decodeBeatThisLogits,
  padPcmForLogMelOnnx,
  runBeatThisChunkedLogits,
} from './dsp';
import {
  CHORD_NUM_CLASSES,
  GUITAB_E25_ONSET_THRESHOLD,
  GUITAB_FPS,
  GUITAB_N_CLASSES,
  buildChordModelFeatures,
  buildChordSegmentBounds,
  decodeChordLogits,
  decodeGuitabPosteriors,
} from './guitabDsp';
import {
  OKARINA_CHUNK,
  OKARINA_MIN_MIDI,
  OKARINA_N_PITCH,
  OKARINA_SAMPLE_RATE,
  OKARINA_TARGET_RMS,
  OkarinaStreamingDecoder,
  convertOkarinaNotesToCandidates,
  fuseSoloBassHeadCandidates,
  normalizeOkarinaPcm16k,
  planOkarinaWindows,
  resample22050To16000,
  sliceOkarinaPartFrames,
} from './okarinaDsp';
import { calibrateOnsetConfidence } from './types';

describe('Beat This! logmel padding, chunk stitching, and logit postprocessor', () => {
  it('reflect-pads 22,050 Hz PCM by 512 samples on both sides for exact center=True frame count', () => {
    const pcm = new Float32Array(22050);
    for (let i = 0; i < pcm.length; i += 1) pcm[i] = Math.sin(i * 0.05);
    const padded = padPcmForLogMelOnnx(pcm);
    expect(padded.length).toBe(pcm.length + BEAT_THIS_N_FFT);
    // 1 + floor((padded.length - 1024) / 441) === 1 + floor(22050 / 441) = 51 frames
    expect(1 + Math.floor((padded.length - BEAT_THIS_N_FFT) / 441)).toBe(51);
  });

  it('stitches chunked Beat This! logits with keep_first overlap and decodes 120 BPM cleanly', async () => {
    const frames = 500; // 10 seconds at 50 fps
    const spect = new Float32Array(frames * 128);
    const beatSrc = new Float32Array(frames).fill(-5);
    const downSrc = new Float32Array(frames).fill(-5);

    for (let f = 25; f < frames; f += 25) {
      beatSrc[f] = 4.2;
      if ((f - 25) % 100 === 0) downSrc[f] = 3.8;
    }

    const { beatLogits, downbeatLogits } = await runBeatThisChunkedLogits(
      spect,
      frames,
      async () => {
        const b = new Float32Array(1500).fill(-5);
        const d = new Float32Array(1500).fill(-5);
        b.set(beatSrc, 6);
        d.set(downSrc, 6);
        return { beat: b, downbeat: d };
      },
    );

    const res = decodeBeatThisLogits(beatLogits, downbeatLogits, frames, BEAT_THIS_FPS);
    expect(res.estimatedBpm).toBe(120);
    expect(res.beatsSec.length).toBeGreaterThanOrEqual(18);
    expect(res.downbeatsSec.length).toBeGreaterThanOrEqual(4);
    expect(res.confidence).toBeGreaterThan(0.85);
  });

  it('folds ambiguous 167 BPM double-time arpeggios into ~84 BPM and preserves unambiguous fast beats', () => {
    const frames = 400;
    const beatLogits = new Float32Array(frames).fill(-5);
    const downbeatLogits = new Float32Array(frames).fill(-5);
    for (let idx = 0; idx * 18 + 10 < frames; idx += 1) {
      const f = idx * 18 + 10;
      beatLogits[f] = 1.5;
      if (idx % 8 === 0) downbeatLogits[f] = 1.6;
    }

    const res = decodeBeatThisLogits(beatLogits, downbeatLogits, frames, BEAT_THIS_FPS);
    expect(res.estimatedBpm).toBeGreaterThanOrEqual(82);
    expect(res.estimatedBpm).toBeLessThanOrEqual(85);

    const unambiguousFast = applyNaturalTempoPrior({
      beatsSec: Array.from({ length: 12 }, (_, i) => Math.round(i * (60 / 165) * 1000) / 1000),
      downbeatsSec: [
        0,
        Math.round(4 * (60 / 165) * 1000) / 1000,
        Math.round(8 * (60 / 165) * 1000) / 1000,
      ],
      estimatedBpm: 165,
      confidence: 0.94,
    });
    expect(unambiguousFast.estimatedBpm).toBe(165);
  });
});

describe('Guitab posterior decoder & Chord Model Viterbi postprocessor', () => {
  it('decodes Guitab tab + onset posteriors preserving MIDI pitch and audio-matched (string, fret) with calibrated confidence', () => {
    const T = 100;
    const tab = new Float32Array(T * 6 * GUITAB_N_CLASSES);
    const onset = new Float32Array(T * 6);

    // Initialize all frames/strings to silent (class 0 = 1.0)
    for (let t = 0; t < T; t += 1) {
      for (let col = 0; col < 6; col += 1) {
        tab[(t * 6 + col) * GUITAB_N_CLASSES] = 1.0;
      }
    }

    // Place a note on col 0 (string 6 = low E2, MIDI 40), fret 5 -> MIDI 45 (A2), frames 15..55
    onset[15 * 6 + 0] = 0.72;
    for (let t = 15; t < 55; t += 1) {
      tab[(t * 6 + 0) * GUITAB_N_CLASSES + 0] = 0.05;
      tab[(t * 6 + 0) * GUITAB_N_CLASSES + (5 + 1)] = 0.92; // class = fret + 1
    }

    // Place a quieter note on col 1 (string 5 = A2) at onset = 0.30 (below 0.45, discoverable via sensitivity slider)
    onset[65 * 6 + 1] = 0.3;
    for (let t = 65; t < 85; t += 1) {
      tab[(t * 6 + 1) * GUITAB_N_CLASSES + 0] = 0.1;
      tab[(t * 6 + 1) * GUITAB_N_CLASSES + (2 + 1)] = 0.85; // fret 2 -> B2 (MIDI 47)
    }

    const decoded = decodeGuitabPosteriors(
      { tab, onset, frames: T },
      { calibratedOnsetThreshold: GUITAB_E25_ONSET_THRESHOLD },
    );

    expect(decoded).toHaveLength(2);
    expect(decoded[0].midiPitch).toBe(45);
    expect(decoded[0].detectedString).toBe(6);
    expect(decoded[0].detectedFret).toBe(5);
    expect(decoded[0].startSec).toBeCloseTo(15 / GUITAB_FPS, 2);
    expect(decoded[0].confidence).toBeGreaterThan(0.5);

    expect(decoded[1].midiPitch).toBe(47);
    expect(decoded[1].detectedString).toBe(5);
    expect(decoded[1].detectedFret).toBe(2);
    expect(decoded[1].confidence).toBeGreaterThanOrEqual(0.15);
    expect(decoded[1].confidence).toBeLessThan(0.5);
  });

  it('ignores mid-sustain sympathetic onset ripples on an active string without splitting ringing notes', () => {
    const T = 80;
    const tab = new Float32Array(T * 6 * GUITAB_N_CLASSES);
    const onset = new Float32Array(T * 6);

    for (let t = 0; t < T; t += 1) {
      for (let col = 0; col < 6; col += 1) {
        tab[(t * 6 + col) * GUITAB_N_CLASSES] = 1.0;
      }
    }

    // Ringing note on string 6 fret 0 (frames 10..60) with a mid-sustain 0.30 ripple at frame 30
    onset[10 * 6 + 0] = 0.78;
    onset[30 * 6 + 0] = 0.3; // sympathetic ripple < calibrated threshold 0.45 -> must NOT split!
    for (let t = 10; t < 60; t += 1) {
      tab[(t * 6 + 0) * GUITAB_N_CLASSES + 0] = 0.05;
      tab[(t * 6 + 0) * GUITAB_N_CLASSES + 1] = 0.9; // fret 0
    }

    const decoded = decodeGuitabPosteriors(
      { tab, onset, frames: T },
      { calibratedOnsetThreshold: GUITAB_E25_ONSET_THRESHOLD },
    );
    expect(decoded).toHaveLength(1);
    expect(decoded[0].startSec).toBeCloseTo(10 / GUITAB_FPS, 2);
    expect(decoded[0].endSec).toBeCloseTo(60 / GUITAB_FPS, 2);
  });

  it('builds eighth-note chord features and decodes confident Viterbi chord spans cleanly', () => {
    const beats = [0, 0.5, 1.0, 1.5, 2.0, 2.5, 3.0, 3.5];
    const downbeats = [0, 2.0];
    const notes = [
      { startSec: 0.0, endSec: 1.9, midiPitch: 40, confidence: 0.9, detectedString: 6, detectedFret: 0 },
      { startSec: 0.0, endSec: 1.9, midiPitch: 47, confidence: 0.9, detectedString: 5, detectedFret: 2 },
      { startSec: 0.0, endSec: 1.9, midiPitch: 55, confidence: 0.9, detectedString: 3, detectedFret: 0 },
      { startSec: 2.0, endSec: 3.9, midiPitch: 43, confidence: 0.9, detectedString: 6, detectedFret: 3 },
      { startSec: 2.0, endSec: 3.9, midiPitch: 50, confidence: 0.9, detectedString: 4, detectedFret: 0 },
      { startSec: 2.0, endSec: 3.9, midiPitch: 59, confidence: 0.9, detectedString: 2, detectedFret: 0 },
    ];

    const bounds = buildChordSegmentBounds(beats, 3.9);
    const features = buildChordModelFeatures(notes, bounds, beats, downbeats, 0);
    expect(features.n).toBe(bounds.length - 1);
    expect(features.pcf.length).toBe(features.n * 6 * 12);
    expect(features.glob.length).toBe(features.n * 6);

    // Synthesize logits: first half -> E minor (root E = 4, quality min = 1 -> class 41), second half -> G major (root G = 7, quality maj = 0 -> class 70)
    const numClasses = CHORD_NUM_CLASSES + 1;
    const logits = new Float32Array(features.n * numClasses).fill(-4);
    const mid = Math.floor(features.n / 2);
    for (let i = 0; i < features.n; i += 1) {
      const cls = i < mid ? 4 * 10 + 1 : 7 * 10 + 0;
      logits[i * numClasses + cls] = 6.0;
    }

    const spans = decodeChordLogits(bounds, logits, features.n, null);
    expect(spans.map((s) => s.label)).toEqual(['Em', 'G']);
    expect(spans[0].startSec).toBe(0);
    expect(spans[1].startSec).toBeGreaterThan(1.5);
  });
});

describe('Okarina 16 kHz resampler, window planner, part slicer, and streaming decoder', () => {
  it('resamples 22,050 Hz -> 16,000 Hz cleanly and plans overlapping 156-frame windows', () => {
    const pcm22k = new Float32Array(22050 * 2);
    for (let i = 0; i < pcm22k.length; i += 1) {
      pcm22k[i] = Math.sin((2 * Math.PI * 110 * i) / 22050);
    }
    const pcm16k = resample22050To16000(pcm22k);
    expect(Math.abs(pcm16k.length - OKARINA_SAMPLE_RATE * 2)).toBeLessThanOrEqual(2);

    const plans = planOkarinaWindows(400); // ~12.8s
    expect(plans.length).toBeGreaterThanOrEqual(3);
    // Verify contiguous coverage [0..400) with zero gaps or duplicate frames
    let cursor = 0;
    for (const p of plans) {
      expect(p.globalKeepStart).toBe(cursor);
      cursor += p.localKeepEnd - p.localKeepStart;
    }
    expect(cursor).toBe(400);
  });

  it('slices strictly bass (part 1) or other (part 2), ignoring vocal (part 0), and decodes onset/sustain hysteresis cleanly', () => {
    const tensor = new Float32Array(3 * OKARINA_CHUNK * OKARINA_N_PITCH);
    // Put high energy in vocal (part 0), distinct note in bass (part 1), distinct note in other (part 2)
    tensor[0 * OKARINA_CHUNK * OKARINA_N_PITCH + 5 * OKARINA_N_PITCH + 20] = 0.99; // vocal
    tensor[1 * OKARINA_CHUNK * OKARINA_N_PITCH + 5 * OKARINA_N_PITCH + 7] = 0.82; // bass MIDI 28 (E1)
    tensor[2 * OKARINA_CHUNK * OKARINA_N_PITCH + 5 * OKARINA_N_PITCH + 19] = 0.75; // other MIDI 40 (E2)

    const bassSlice = sliceOkarinaPartFrames(tensor, 'bass', 0, 10);
    expect(bassSlice[5 * OKARINA_N_PITCH + 7]).toBeCloseTo(0.82, 4);
    expect(bassSlice[5 * OKARINA_N_PITCH + 20]).toBe(0); // vocal never leaks

    const otherSlice = sliceOkarinaPartFrames(tensor, 'other', 0, 10);
    expect(otherSlice[5 * OKARINA_N_PITCH + 19]).toBeCloseTo(0.75, 4);
    expect(otherSlice[5 * OKARINA_N_PITCH + 20]).toBe(0); // vocal never leaks

    // Streaming decoder hysteresis + plateau tie-break + calibrated sensitivity mapping
    const onset = new Float32Array(8 * OKARINA_N_PITCH);
    const sustain = new Float32Array(8 * OKARINA_N_PITCH);
    // Note 1: onset plateau at frames 1,2 (prob 0.25), sustain drops at frame 4
    onset[1 * OKARINA_N_PITCH + 7] = 0.25;
    onset[2 * OKARINA_N_PITCH + 7] = 0.25;
    sustain[1 * OKARINA_N_PITCH + 7] = 0.8;
    sustain[2 * OKARINA_N_PITCH + 7] = 0.8;
    sustain[3 * OKARINA_N_PITCH + 7] = 0.7;
    sustain[4 * OKARINA_N_PITCH + 7] = 0.2; // < 0.50 closes at frame 4

    const decoder = new OkarinaStreamingDecoder(0.11, 0.5);
    const notes = [...decoder.push(onset, sustain, 8), ...decoder.finish()];
    expect(notes).toHaveLength(1);
    expect(notes[0].startFrame).toBe(1);
    expect(notes[0].endFrame).toBe(4);
    expect(notes[0].midiPitch).toBe(OKARINA_MIN_MIDI + 7);

    // Calibrating bass onset prob 0.25 with thOn=0.25 maps exactly to 0.50 (default Stage 3 sensitivity)
    expect(calibrateOnsetConfidence(0.25, 0.25)).toBe(0.5);
    const cands = convertOkarinaNotesToCandidates(notes, 0.25, 2.0);
    expect(cands).toHaveLength(1);
    expect(cands[0].confidence).toBe(0.5);
  });

  it('RMS-normalizes quiet -30 dBFS solo bass before cqt156 and fuses bass + other heads within MIDI 26-67', () => {
    // Quiet -30 dBFS sine wave (~0.0316 peak, ~0.022 RMS)
    const quiet = new Float32Array(16000);
    for (let i = 0; i < quiet.length; i += 1) {
      quiet[i] = 0.0316 * Math.sin((2 * Math.PI * 55 * i) / 16000);
    }
    const norm = normalizeOkarinaPcm16k(quiet);
    let sumSq = 0;
    let peak = 0;
    for (let i = 0; i < norm.length; i += 1) {
      sumSq += norm[i] * norm[i];
      if (Math.abs(norm[i]) > peak) peak = Math.abs(norm[i]);
    }
    const rms = Math.sqrt(sumSq / norm.length);
    expect(rms).toBeCloseTo(OKARINA_TARGET_RMS, 2);
    expect(peak).toBeLessThanOrEqual(0.9501);

    // Silence stays untouched
    const silence = new Float32Array(1000);
    expect(normalizeOkarinaPcm16k(silence)).toEqual(silence);

    // Solo Bass fusion keeps in-range bass + other notes, drops > 67, and deduplicates overlapping same-pitch onsets
    const fused = fuseSoloBassHeadCandidates(
      [
        { startSec: 0.0, endSec: 0.4, midiPitch: 28, confidence: 0.72 },
        { startSec: 0.5, endSec: 0.9, midiPitch: 33, confidence: 0.65 },
      ],
      [
        { startSec: 0.51, endSec: 0.92, midiPitch: 33, confidence: 0.84 }, // stronger duplicate -> wins
        { startSec: 1.0, endSec: 1.4, midiPitch: 55, confidence: 0.78 }, // upper-neck G3 rescued from other head
        { startSec: 1.5, endSec: 1.9, midiPitch: 76, confidence: 0.9 }, // > 67 out of 4-string bass range -> dropped
      ],
    );
    expect(fused.map((n) => n.midiPitch)).toEqual([28, 33, 55]);
    expect(fused[1].confidence).toBeCloseTo(0.84, 3);
  });
});
