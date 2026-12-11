// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';
import {
  TUNER_DEFAULT_REF_HZ,
  TUNER_MAX_REF_HZ,
  TUNER_MIN_REF_HZ,
  TUNER_REF_HZ_STORAGE_KEY,
  TUNER_WINDOW_SIZE,
  TunerSmoother,
  clampTunerRefHz,
  detectPitchYin,
  formatCentsReadout,
  frequencyToTunerReading,
  readTunerRefHz,
  resolveTuningTargetStrings,
  writeTunerRefHz,
} from './tuner';

function synthesizeSignal(
  freqHz: number,
  sampleRate: number,
  length = TUNER_WINDOW_SIZE,
  harmonics: ReadonlyArray<{ mult: number; amp: number }> = [
    { mult: 1, amp: 1.0 },
    { mult: 2, amp: 0.45 },
    { mult: 3, amp: 0.25 },
  ],
  dcOffset = 0,
): Float32Array {
  const buf = new Float32Array(length);
  for (let i = 0; i < length; i += 1) {
    let val = dcOffset;
    const t = i / sampleRate;
    for (const h of harmonics) {
      val += h.amp * Math.sin(2 * Math.PI * freqHz * h.mult * t);
    }
    buf[i] = val * 0.4;
  }
  return buf;
}

describe('Phase 2.1-4: Chromatic Tuner DSP (4096-sample YIN, Bass B0 -> Guitar, H/B & Calibration)', () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it('accurately detects 5-string bass low B0 (30.87 Hz), E1, guitar open strings, and high notes at 44.1 kHz & 48 kHz', () => {
    const targets = [
      { label: 'B0', freq: 30.8677 },
      { label: 'E1', freq: 41.2034 },
      { label: 'E2', freq: 82.4069 },
      { label: 'A2', freq: 110.0 },
      { label: 'D3', freq: 146.8324 },
      { label: 'G3', freq: 195.9977 },
      { label: 'B3', freq: 246.9417 },
      { label: 'E4', freq: 329.6276 },
      { label: 'A4', freq: 440.0 },
      { label: 'E5', freq: 659.2551 },
    ];

    for (const sampleRate of [44100, 48000]) {
      for (const target of targets) {
        const samples = synthesizeSignal(target.freq, sampleRate, TUNER_WINDOW_SIZE, undefined, 0.05);
        const res = detectPitchYin(samples, sampleRate);
        expect(res, `Expected lock for ${target.label} @ ${sampleRate} Hz`).not.toBeNull();

        const reading = frequencyToTunerReading(res!.frequencyHz, 440, 'intl');
        expect(reading?.displayLabel).toBe(target.label);
        expect(Math.abs(reading!.cents)).toBeLessThanOrEqual(2);
        expect(reading?.inTune).toBe(true);
      }
    }
  });

  it('handles 96 kHz audio interfaces via 2x decimation so low B0 still locks cleanly', () => {
    const samples = synthesizeSignal(30.8677, 96000, TUNER_WINDOW_SIZE * 2);
    const res = detectPitchYin(samples, 96000);
    expect(res).not.toBeNull();
    const reading = frequencyToTunerReading(res!.frequencyHz, 440, 'intl');
    expect(reading?.displayLabel).toBe('B0');
    expect(Math.abs(reading!.cents)).toBeLessThanOrEqual(3);
  });

  it('rejects silence / quiet room floor via RMS noise gate', () => {
    const quiet = new Float32Array(TUNER_WINDOW_SIZE);
    for (let i = 0; i < quiet.length; i += 1) {
      quiet[i] = 0.001 * Math.sin((2 * Math.PI * 110 * i) / 48000);
    }
    expect(detectPitchYin(quiet, 48000)).toBeNull();
  });

  it('applies A4 calibration (430-450 Hz) and formats B/Bb <-> H/B per whipleash:chordNotation', () => {
    // 442 Hz with A4=442 calibration -> A4, 0 cents, in tune
    const cal = frequencyToTunerReading(442.0, 442, 'intl');
    expect(cal?.displayLabel).toBe('A4');
    expect(cal?.cents).toBe(0);
    expect(cal?.inTune).toBe(true);

    // 440 Hz when calibrated to A4=442 -> slightly flat (~ -8 cents)
    const flatRel = frequencyToTunerReading(440.0, 442, 'intl');
    expect(flatRel?.displayLabel).toBe('A4');
    expect(flatRel?.cents).toBeLessThan(-5);
    expect(flatRel?.inTune).toBe(false);

    // B3 (246.94 Hz) & Bb3 (233.08 Hz) notation switching
    const bIntl = frequencyToTunerReading(246.9417, 440, 'intl');
    const bEuro = frequencyToTunerReading(246.9417, 440, 'euro');
    expect(bIntl?.displayLabel).toBe('B3');
    expect(bEuro?.displayLabel).toBe('H3');

    const bbIntl = frequencyToTunerReading(233.0819, 440, 'intl');
    const bbEuro = frequencyToTunerReading(233.0819, 440, 'euro');
    expect(bbIntl?.displayLabel).toBe('Bb3');
    expect(bbEuro?.displayLabel).toBe('B3');

    // Low 5-string bass B0 in euro notation -> H0
    const b0Euro = frequencyToTunerReading(30.8677, 440, 'euro');
    expect(b0Euro?.displayLabel).toBe('H0');

    expect(formatCentsReadout(0)).toBe('0¢');
    expect(formatCentsReadout(4)).toBe('+4¢');
    expect(formatCentsReadout(-12)).toBe('-12¢');
  });

  it('persists and clamps whipleash:tunerRefHz between 430 and 450 Hz with 440 default', () => {
    expect(readTunerRefHz()).toBe(TUNER_DEFAULT_REF_HZ);
    expect(clampTunerRefHz(410)).toBe(TUNER_MIN_REF_HZ);
    expect(clampTunerRefHz(480)).toBe(TUNER_MAX_REF_HZ);

    expect(writeTunerRefHz(432)).toBe(432);
    expect(window.localStorage.getItem(TUNER_REF_HZ_STORAGE_KEY)).toBe('432');
    expect(readTunerRefHz()).toBe(432);

    expect(writeTunerRefHz(440)).toBe(440);
    expect(readTunerRefHz()).toBe(440);
  });

  it('smooths single-frame octave glitches via median filter and holds last note briefly on silence', () => {
    const smoother = new TunerSmoother({ windowSize: 5, maxAgeMs: 500, holdMs: 1200 });
    smoother.push({ frequencyHz: 110.0, clarity: 0.95 }, 100);
    smoother.push({ frequencyHz: 110.2, clarity: 0.96 }, 140);
    smoother.push({ frequencyHz: 220.0, clarity: 0.85 }, 180); // transient octave jump
    smoother.push({ frequencyHz: 109.9, clarity: 0.96 }, 220);
    const stable = smoother.push({ frequencyHz: 110.1, clarity: 0.97 }, 260);

    expect(stable?.held).toBe(false);
    expect(stable!.frequencyHz).toBeCloseTo(110.1, 1);

    // Silence within hold window returns held=true
    const held = smoother.push(null, 900);
    expect(held?.held).toBe(true);
    expect(held!.frequencyHz).toBeCloseTo(110.1, 1);

    // Silence past hold window clears to null
    expect(smoother.push(null, 1600)).toBeNull();
  });

  it('resolves passive target-string tuning strips for guitar, bass, and custom sequences honoring H/B notation', () => {
    const dropDIntl = resolveTuningTargetStrings('Drop D', 'Guitar', 'intl');
    expect(dropDIntl?.strings.map((s) => s.label)).toEqual(['D2', 'A2', 'D3', 'G3', 'B3', 'E4']);

    const dropDEuro = resolveTuningTargetStrings('Drop D', 'Guitar', 'euro');
    expect(dropDEuro?.strings.map((s) => s.label)).toEqual(['D2', 'A2', 'D3', 'G3', 'H3', 'E4']);

    const ebEuro = resolveTuningTargetStrings('Eb', 'Guitar', 'euro');
    expect(ebEuro?.strings.map((s) => s.label)).toEqual(['Eb2', 'Ab2', 'Db3', 'Gb3', 'B3', 'Eb4']);

    const bass5Intl = resolveTuningTargetStrings('5-Str Std (BEADG)', 'Bass', 'intl');
    expect(bass5Intl?.strings.map((s) => s.label)).toEqual(['B0', 'E1', 'A1', 'D2', 'G2']);

    const bass4DropD = resolveTuningTargetStrings('Drop D', 'Bass', 'intl');
    expect(bass4DropD?.strings.map((s) => s.label)).toEqual(['D1', 'A1', 'D2', 'G2']);

    const custom = resolveTuningTargetStrings('D A D G B E', null, 'intl');
    expect(custom?.strings.map((s) => s.label)).toEqual(['D2', 'A2', 'D3', 'G3', 'B3', 'E4']);

    expect(resolveTuningTargetStrings('Unknown Custom Tuning', null, 'intl')).toBeNull();
  });
});
