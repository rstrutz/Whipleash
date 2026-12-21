import { describe, expect, it } from 'vitest';
import type { RawNoteCandidate } from './engine/types';
import {
  MAX_TUNING_CALIBRATION_CENTS,
  clampTuningOffsetCents,
  compensateRawNoteTuningDrift,
  createStreamingPcmResampler,
  estimateTuningOffsetCents,
  getPitchCalibrationRate,
  resamplePcmForPitchCalibration,
  scaleNoteTimestampsByRate,
} from './tuningCalibration';

function synthesizeGuitarChordPcm(
  midiPitches: readonly number[],
  offsetCents: number,
  durationSec = 2.5,
  sampleRate = 22050,
): Float32Array {
  const len = Math.floor(durationSec * sampleRate);
  const pcm = new Float32Array(len);
  const ratio = Math.pow(2, offsetCents / 1200);

  for (const midi of midiPitches) {
    const f0 = 440 * Math.pow(2, (midi - 69) / 12) * ratio;
    for (let i = 0; i < len; i += 1) {
      const t = i / sampleRate;
      const env = Math.exp(-t * 0.6);
      // Fundamental + 2nd + 4th octave harmonics (acoustic guitar body)
      pcm[i] +=
        env *
        (0.55 * Math.sin(2 * Math.PI * f0 * t) +
          0.3 * Math.sin(2 * Math.PI * f0 * 2 * t) +
          0.12 * Math.sin(2 * Math.PI * f0 * 4 * t));
    }
  }

  // Normalize peak to ~0.7
  let peak = 0;
  for (let i = 0; i < len; i += 1) {
    const a = Math.abs(pcm[i]);
    if (a > peak) peak = a;
  }
  if (peak > 0) {
    const gain = 0.7 / peak;
    for (let i = 0; i < len; i += 1) {
      pcm[i] *= gain;
    }
  }
  return pcm;
}

describe('global A440 tuning-drift calibration (+/-45 cents)', () => {
  it('accurately estimates and compensates -35 cents flat and +30 cents sharp guitar recordings onto A440', () => {
    // Open E minor chord (E3, G3, B3, E4)
    const flatPcm = synthesizeGuitarChordPcm([52, 55, 59, 64], -35);
    const flatOffset = estimateTuningOffsetCents(flatPcm, 22050);
    expect(flatOffset).toBeLessThan(-30);
    expect(flatOffset).toBeGreaterThan(-40);

    const calibratedFlat = resamplePcmForPitchCalibration(flatPcm, flatOffset);
    const residualFlat = estimateTuningOffsetCents(calibratedFlat, 22050);
    expect(residualFlat).toBe(0); // within +/-6 cent deadband -> exact A440

    const sharpPcm = synthesizeGuitarChordPcm([50, 57, 62, 66], +30);
    const sharpOffset = estimateTuningOffsetCents(sharpPcm, 22050);
    expect(sharpOffset).toBeGreaterThan(25);
    expect(sharpOffset).toBeLessThan(35);

    const calibratedSharp = resamplePcmForPitchCalibration(sharpPcm, sharpOffset);
    const residualSharp = estimateTuningOffsetCents(calibratedSharp, 22050);
    expect(residualSharp).toBe(0);
  });

  it('clamps extreme offsets strictly within +/-45 cents and ignores in-tune or noise signals', () => {
    expect(clampTuningOffsetCents(80)).toBe(MAX_TUNING_CALIBRATION_CENTS);
    expect(clampTuningOffsetCents(-90)).toBe(-MAX_TUNING_CALIBRATION_CENTS);
    expect(clampTuningOffsetCents(4)).toBe(0);
    expect(clampTuningOffsetCents(-5.5)).toBe(0);

    // Already in tune (+2 cents) -> 0
    const inTune = synthesizeGuitarChordPcm([52, 59, 64], +2);
    expect(estimateTuningOffsetCents(inTune, 22050)).toBe(0);

    // Silence -> 0
    expect(estimateTuningOffsetCents(new Float32Array(22050), 22050)).toBe(0);

    // Deterministic pseudo-random white noise -> low circular coherence -> 0
    const noise = new Float32Array(22050 * 2);
    let seed = 1234567;
    for (let i = 0; i < noise.length; i += 1) {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      noise[i] = (seed / 0xffffffff) * 2 - 1;
    }
    expect(estimateTuningOffsetCents(noise, 22050)).toBe(0);
  });

  it('matches chunked streaming resampling bit-for-bit with single-buffer resampling and restores timestamps', () => {
    const pcm = synthesizeGuitarChordPcm([52, 57, 64], -35, 1.2);
    const rate = getPitchCalibrationRate(-35);
    expect(rate).toBeGreaterThan(1.015);

    const full = resamplePcmForPitchCalibration(pcm, -35);

    // Stream in 3 uneven chunks
    const streamer = createStreamingPcmResampler(rate);
    const c1 = streamer.process(pcm.slice(0, 7000), false);
    const c2 = streamer.process(pcm.slice(7000, 19000), false);
    const c3 = streamer.process(pcm.slice(19000), true);

    const stitched = new Float32Array(c1.length + c2.length + c3.length);
    stitched.set(c1, 0);
    stitched.set(c2, c1.length);
    stitched.set(c3, c1.length + c2.length);

    expect(stitched.length).toBe(full.length);
    let maxDiff = 0;
    for (let i = 0; i < full.length; i += 1) {
      const d = Math.abs(stitched[i] - full[i]);
      if (d > maxDiff) maxDiff = d;
    }
    expect(maxDiff).toBeLessThan(1e-6);

    // Verify inverse timestamp scaling restores exact original wall-clock times
    const rawInCalibratedTime: RawNoteCandidate[] = [
      { startSec: 1.0 / rate, endSec: 2.0 / rate, midiPitch: 52, confidence: 0.9 },
    ];
    const restored = scaleNoteTimestampsByRate(rawInCalibratedTime, rate, 10);
    expect(restored[0].startSec).toBeCloseTo(1.0, 3);
    expect(restored[0].endSec).toBeCloseTo(2.0, 3);
  });

  it('compensates systematic tuning drift on raw fractional/bend-biased note detections', () => {
    // 4 notes all consistently ~35 cents flat (e.g. 51.65 -> E3=52, 54.64 -> G3=55, ...)
    const rawNotes: RawNoteCandidate[] = [
      { startSec: 0.0, endSec: 0.5, midiPitch: 51.65, confidence: 0.9 },
      { startSec: 0.5, endSec: 1.0, midiPitch: 54.64, confidence: 0.88 },
      { startSec: 1.0, endSec: 1.5, midiPitch: 58.66, confidence: 0.91 },
      { startSec: 1.5, endSec: 2.0, midiPitch: 63.65, confidence: 0.89 },
    ];
    const res = compensateRawNoteTuningDrift(rawNotes);
    expect(res.estimatedOffsetCents).toBeLessThan(-30);
    expect(res.notes.map((n) => n.midiPitch)).toEqual([52, 55, 59, 64]);
  });

  it('calibrates low-frequency 4-string Bass tones (41.2 Hz-98 Hz) cleanly with the 40 Hz bass floor', () => {
    // Low E1 (28 = 41.2 Hz), A1 (33 = 55 Hz), D2 (38 = 73.4 Hz) shifted -35 cents flat
    const flatBass = synthesizeGuitarChordPcm([28, 33, 38], -35, 2.5, 22050);
    const bassFlatOffset = estimateTuningOffsetCents(flatBass, 22050, { instrument: 'bass-4' });
    expect(bassFlatOffset).toBeLessThan(-30);
    expect(bassFlatOffset).toBeGreaterThan(-40);

    const calibratedBass = resamplePcmForPitchCalibration(flatBass, bassFlatOffset);
    expect(
      Math.abs(estimateTuningOffsetCents(calibratedBass, 22050, { instrument: 'bass-4' })),
    ).toBeLessThanOrEqual(10);

    // Low A1 (33 = 55 Hz) + G2 (43 = 98 Hz) shifted +30 cents sharp
    const sharpBass = synthesizeGuitarChordPcm([33, 43], +30, 2.5, 22050);
    const bassSharpOffset = estimateTuningOffsetCents(sharpBass, 22050, { instrument: 'bass-4' });
    expect(bassSharpOffset).toBeGreaterThan(25);
    expect(bassSharpOffset).toBeLessThan(35);
  });

  it('calibrates 5-string Bass low B0 (30.87 Hz, MIDI 23) cleanly with the lowered 30 Hz floor', () => {
    // Pure low B0 (23 = 30.87 Hz) + E1 (28 = 41.2 Hz) shifted -35 cents flat
    const flatBass5 = synthesizeGuitarChordPcm([23, 28], -35, 2.5, 22050);
    const offset = estimateTuningOffsetCents(flatBass5, 22050, { instrument: 'bass-5' });
    expect(offset).toBeLessThan(-30);
    expect(offset).toBeGreaterThan(-40);

    const calibrated = resamplePcmForPitchCalibration(flatBass5, offset);
    expect(
      Math.abs(estimateTuningOffsetCents(calibrated, 22050, { instrument: 'bass-5' })),
    ).toBeLessThanOrEqual(10);
  });
});
