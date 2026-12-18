import { describe, expect, it } from 'vitest';
import {
  BASIC_PITCH_ANNOTATIONS_FPS,
  BASIC_PITCH_MIDI_OFFSET,
  BASIC_PITCH_NUM_CONTOURS,
  BASIC_PITCH_NUM_NOTES,
  BEAT_THIS_FPS,
  BEAT_THIS_HOP_LENGTH,
  BEAT_THIS_N_FFT,
  BEAT_THIS_N_MELS,
  applyNaturalTempoPrior,
  computeBeatThisLogMel,
  decodeBasicPitchPosteriorgrams,
  decodeBeatThisLogits,
} from './dsp';

describe('Beat This! pure-TS Slaney log-mel spectrogram', () => {
  it('computes finite 128-bin features at 50 fps and matches streaming chunks seamlessly', () => {
    const sr = 22050;
    const len = sr * 3; // 3 seconds -> floor(66150 / 441) + 1 = 151 frames
    const pcm = new Float32Array(len);
    for (let i = 0; i < len; i += 1) {
      pcm[i] = 0.5 * Math.sin((2 * Math.PI * 220 * i) / sr);
    }

    const full = computeBeatThisLogMel(pcm);
    expect(full.numFrames).toBe(151);
    expect(full.features.length).toBe(151 * BEAT_THIS_N_MELS);
    for (let i = 0; i < full.features.length; i += 1) {
      expect(Number.isFinite(full.features[i])).toBe(true);
      expect(full.features[i]).toBeGreaterThanOrEqual(0);
    }

    // Stream in 2 chunks with STFT carry-over (identical to worker chunking)
    const split = 30000;
    const c1 = pcm.slice(0, split);
    const c2 = pcm.slice(split);

    const part1 = computeBeatThisLogMel(c1, {
      bufferStartSample: 0,
      startFrame: 0,
      isFirst: true,
      isLast: false,
      totalSamples: split,
    });

    const nextNeeded = Math.max(0, part1.nextFrame * BEAT_THIS_HOP_LENGTH - (BEAT_THIS_N_FFT >> 1));
    const carry = c1.slice(nextNeeded);
    const buf2 = new Float32Array(carry.length + c2.length);
    buf2.set(carry, 0);
    buf2.set(c2, carry.length);

    const part2 = computeBeatThisLogMel(buf2, {
      bufferStartSample: nextNeeded,
      startFrame: part1.nextFrame,
      isFirst: false,
      isLast: true,
      totalSamples: len,
    });

    expect(part1.numFrames + part2.numFrames).toBe(full.numFrames);

    const stitched = new Float32Array(full.features.length);
    stitched.set(part1.features, 0);
    stitched.set(part2.features, part1.features.length);

    let maxDiff = 0;
    for (let i = 0; i < full.features.length; i += 1) {
      const d = Math.abs(full.features[i] - stitched[i]);
      if (d > maxDiff) maxDiff = d;
    }
    expect(maxDiff).toBeLessThan(1e-5);
  });
});

describe('Basic Pitch posteriorgram-to-notes decoder', () => {
  it('extracts onset-seeded notes and optional pitch bends cleanly', () => {
    const numFrames = 120;
    const notes = new Float32Array(numFrames * BASIC_PITCH_NUM_NOTES);
    const onsets = new Float32Array(numFrames * BASIC_PITCH_NUM_NOTES);
    const contours = new Float32Array(numFrames * BASIC_PITCH_NUM_CONTOURS);

    const midi = 52; // E3
    const bin = midi - BASIC_PITCH_MIDI_OFFSET;
    onsets[20 * BASIC_PITCH_NUM_NOTES + bin] = 0.88;
    for (let f = 20; f < 60; f += 1) {
      notes[f * BASIC_PITCH_NUM_NOTES + bin] = 0.8;
      // Add a +1 semitone bend in second half of note
      const bendOffset = f >= 40 ? 3 : 0;
      contours[f * BASIC_PITCH_NUM_CONTOURS + bin * 3 + 1 + bendOffset] = 0.95;
    }

    const decoded = decodeBasicPitchPosteriorgrams(notes, onsets, contours, numFrames);
    expect(decoded).toHaveLength(1);
    expect(decoded[0].midiPitch).toBe(52);
    expect(decoded[0].startSec).toBeCloseTo(20 / BASIC_PITCH_ANNOTATIONS_FPS, 2);
    expect(decoded[0].endSec).toBeCloseTo(60 / BASIC_PITCH_ANNOTATIONS_FPS, 2);
    expect(decoded[0].confidence).toBeGreaterThan(0.75);
    expect(decoded[0].pitchBends?.some((b) => b >= 0.9)).toBe(true);
  });
});

describe('Beat This! minimal logit postprocessor', () => {
  it('detects exact 120 BPM beats and downbeats with high confidence', () => {
    const frames = 500; // 10 seconds at 50 fps
    const beatLogits = new Float32Array(frames).fill(-5);
    const downbeatLogits = new Float32Array(frames).fill(-5);

    // 120 BPM = 1 beat every 25 frames (0.5s), downbeat every 100 frames (2.0s)
    for (let f = 25; f < frames; f += 25) {
      beatLogits[f] = 4.2;
      if ((f - 25) % 100 === 0) {
        downbeatLogits[f] = 3.8;
      }
    }

    const res = decodeBeatThisLogits(beatLogits, downbeatLogits, frames, BEAT_THIS_FPS);
    expect(res.estimatedBpm).toBe(120);
    expect(res.beatsSec.length).toBeGreaterThanOrEqual(18);
    expect(res.downbeatsSec.length).toBeGreaterThanOrEqual(4);
    expect(res.confidence).toBeGreaterThan(0.85);
  });

  it('returns low confidence and null BPM when beats are sparse or missing', () => {
    const beatLogits = new Float32Array(200).fill(-4);
    const downbeatLogits = new Float32Array(200).fill(-4);
    beatLogits[50] = 1.0;

    const res = decodeBeatThisLogits(beatLogits, downbeatLogits, 200, BEAT_THIS_FPS);
    expect(res.estimatedBpm).toBeNull();
    expect(res.confidence).toBe(0);
  });

  it('folds ambiguous 167 BPM double-time arpeggio beats into ~84 BPM with aligned beatsSec and preserves unambiguous fast beats', () => {
    // 167 BPM -> 1 pulse every ~18 frames at 50 fps (0.36s), with 8 pulses per downbeat
    const frames = 400;
    const beatLogits = new Float32Array(frames).fill(-5);
    const downbeatLogits = new Float32Array(frames).fill(-5);
    for (let idx = 0; idx * 18 + 10 < frames; idx += 1) {
      const f = idx * 18 + 10;
      beatLogits[f] = 1.5; // moderate confidence (~0.82)
      if (idx % 8 === 0) {
        downbeatLogits[f] = 1.6;
      }
    }

    const res = decodeBeatThisLogits(beatLogits, downbeatLogits, frames, BEAT_THIS_FPS);
    expect(res.estimatedBpm).toBeGreaterThanOrEqual(82);
    expect(res.estimatedBpm).toBeLessThanOrEqual(85);
    // Decimated beatsSec keeps 4 beats per downbeat bar
    expect(res.beatsSec.length).toBeGreaterThanOrEqual(10);
    expect(res.beatsSec.length).toBeLessThanOrEqual(12);

    // Unambiguous high-confidence 165 BPM with crisp 4-beat downbeats stays 165 BPM
    const unambiguousFast = applyNaturalTempoPrior({
      beatsSec: Array.from({ length: 12 }, (_, i) => Math.round(i * (60 / 165) * 1000) / 1000),
      downbeatsSec: [0, Math.round(4 * (60 / 165) * 1000) / 1000, Math.round(8 * (60 / 165) * 1000) / 1000],
      estimatedBpm: 165,
      confidence: 0.94,
    });
    expect(unambiguousFast.estimatedBpm).toBe(165);
  });
});
