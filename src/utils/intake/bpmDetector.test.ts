import { describe, expect, it } from 'vitest';
import {
  adjustBpmOctave,
  BPM_DETECT_MAX_BYTES,
  detectBpmFromArrayBuffer,
  detectBpmFromPcm,
} from './bpmDetector';

function synthesizeClickTrack(bpm: number, sampleRate: number, seconds: number): Float32Array {
  const totalSamples = Math.floor(sampleRate * seconds);
  const pcm = new Float32Array(totalSamples);
  const beatIntervalSamples = (60 / bpm) * sampleRate;
  const clickDurationSamples = Math.floor(sampleRate * 0.015);

  for (let beat = 0; beat * beatIntervalSamples < totalSamples; beat += 1) {
    const start = Math.floor(beat * beatIntervalSamples);
    const accent = beat % 4 === 0 ? 1.0 : 0.72;
    for (let i = 0; i < clickDurationSamples && start + i < totalSamples; i += 1) {
      const env = Math.exp(-i / (clickDurationSamples * 0.25));
      pcm[start + i] = accent * env * Math.sin((2 * Math.PI * 1000 * i) / sampleRate);
    }
  }
  return pcm;
}

describe('bpmDetector offline onset BPM estimator', () => {
  it('detects BPM accurately on synthetic click tracks at 80, 120, and 150 BPM', () => {
    const sr = 22050;
    for (const targetBpm of [80, 120, 150]) {
      const pcm = synthesizeClickTrack(targetBpm, sr, 24);
      const result = detectBpmFromPcm(pcm, sr);
      expect(result).not.toBeNull();
      // Allow +-2 BPM or octave-related double/half match (adjustBpmOctave handles octave)
      const detected = result!.bpm;
      const matchesTarget =
        Math.abs(detected - targetBpm) <= 2 ||
        Math.abs(detected * 2 - targetBpm) <= 2 ||
        Math.abs(detected / 2 - targetBpm) <= 2;
      expect(matchesTarget).toBe(true);
    }
  });

  it('returns null on silence or clips shorter than 3 seconds', () => {
    expect(detectBpmFromPcm(new Float32Array(22050 * 2), 22050)).toBeNull();
    expect(detectBpmFromPcm(new Float32Array(22050 * 10), 22050)).toBeNull();
  });

  it('clamps octave adjustments strictly inside 30..300 BPM', () => {
    expect(adjustBpmOctave(120, 0.5)).toBe(60);
    expect(adjustBpmOctave(120, 2)).toBe(240);
    expect(adjustBpmOctave(50, 0.5)).toBeNull();
    expect(adjustBpmOctave(180, 2)).toBeNull();
  });

  it('enforces the 25 MB iOS OOM guard before decoding', async () => {
    const oversized = { byteLength: BPM_DETECT_MAX_BYTES + 1 } as ArrayBuffer;
    await expect(detectBpmFromArrayBuffer(oversized)).resolves.toBeNull();
  });
});
