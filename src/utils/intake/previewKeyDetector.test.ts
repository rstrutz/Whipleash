import { describe, expect, it } from 'vitest';
import { detectKeyFromPcm } from './previewKeyDetector';

/**
 * Generates a synthetic multi-chord harmonic progression waveform at `sampleRate` Hz
 * so Krumhansl-Kessler chroma correlation has rich tonal evidence.
 */
function synthesizeProgression(
  chords: readonly (readonly number[])[],
  sampleRate = 22050,
  chordDurationSec = 0.8,
): Float32Array {
  const samplesPerChord = Math.floor(sampleRate * chordDurationSec);
  const total = samplesPerChord * chords.length;
  const buf = new Float32Array(total);

  for (let c = 0; c < chords.length; c += 1) {
    const notes = chords[c];
    const offset = c * samplesPerChord;
    for (let i = 0; i < samplesPerChord; i += 1) {
      const t = i / sampleRate;
      let val = 0;
      for (const midi of notes) {
        const f = 440 * Math.pow(2, (midi - 69) / 12);
        val += Math.sin(2 * Math.PI * f * t) * 0.65;
        val += Math.sin(2 * Math.PI * f * 2 * t) * 0.25;
      }
      buf[offset + i] = val / (notes.length * 1.2);
    }
  }

  return buf;
}

describe('previewKeyDetector', () => {
  it('detects a C major progression accurately', () => {
    // C - F - G - C
    const pcm = synthesizeProgression([
      [60, 64, 67],
      [65, 69, 72],
      [67, 71, 74],
      [60, 64, 67],
    ]);
    const res = detectKeyFromPcm(pcm, 22050);
    expect(res).not.toBeNull();
    expect(res?.key).toBe('C');
    expect(res?.confidence).toBeGreaterThan(0.5);
  });

  it('detects an A minor progression accurately', () => {
    // Am - Dm - E - Am
    const pcm = synthesizeProgression([
      [57, 60, 64],
      [62, 65, 69],
      [64, 68, 71],
      [57, 60, 64],
    ]);
    const res = detectKeyFromPcm(pcm, 22050);
    expect(res).not.toBeNull();
    expect(res?.key).toBe('Am');
  });

  it('detects a G major progression accurately', () => {
    // G - C - D - G
    const pcm = synthesizeProgression([
      [55, 59, 62],
      [60, 64, 67],
      [62, 66, 69],
      [55, 59, 62],
    ]);
    const res = detectKeyFromPcm(pcm, 22050);
    expect(res).not.toBeNull();
    expect(res?.key).toBe('G');
  });

  it('returns null cleanly on silence or too-short clips', () => {
    expect(detectKeyFromPcm(new Float32Array(44100), 22050)).toBeNull();
    expect(detectKeyFromPcm(new Float32Array(4000), 22050)).toBeNull();
    expect(detectKeyFromPcm(new Float32Array(0), 22050)).toBeNull();
  });
});
