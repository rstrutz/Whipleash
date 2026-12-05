import { describe, expect, it } from 'vitest';
import {
  DEFAULT_TIME_SIGNATURE,
  buildBarAccentPattern,
  clampBpm,
  getStepAccentTier,
  getStepDurationSeconds,
  parseTimeSignature,
} from './metronomeMeter';

describe('Phase 6 Module #6: Metronome time-signature parser, 3-tier accents & subdivisions', () => {
  it('parses standard, odd, compound, and shorthand time signatures accurately', () => {
    expect(parseTimeSignature('4/4')).toEqual({
      numerator: 4,
      denominator: 4,
      label: '4/4',
      isCompound: false,
      secondaryBeats: [],
    });

    expect(parseTimeSignature('3/4')).toEqual({
      numerator: 3,
      denominator: 4,
      label: '3/4',
      isCompound: false,
      secondaryBeats: [],
    });

    expect(parseTimeSignature(' 6 / 8 ')).toEqual({
      numerator: 6,
      denominator: 8,
      label: '6/8',
      isCompound: true,
      secondaryBeats: [3],
    });

    expect(parseTimeSignature('9/8')).toEqual({
      numerator: 9,
      denominator: 8,
      label: '9/8',
      isCompound: true,
      secondaryBeats: [3, 6],
    });

    expect(parseTimeSignature('12/8')).toEqual({
      numerator: 12,
      denominator: 8,
      label: '12/8',
      isCompound: true,
      secondaryBeats: [3, 6, 9],
    });

    expect(parseTimeSignature('7/8')).toEqual({
      numerator: 7,
      denominator: 8,
      label: '7/8',
      isCompound: false,
      secondaryBeats: [],
    });

    expect(parseTimeSignature('C')).toEqual(DEFAULT_TIME_SIGNATURE);
    expect(parseTimeSignature('cut')).toEqual({
      numerator: 2,
      denominator: 2,
      label: '2/2',
      isCompound: false,
      secondaryBeats: [],
    });
  });

  it('defensively falls back to 4/4 for empty, missing, or malformed meters', () => {
    expect(parseTimeSignature(undefined)).toEqual(DEFAULT_TIME_SIGNATURE);
    expect(parseTimeSignature(null)).toEqual(DEFAULT_TIME_SIGNATURE);
    expect(parseTimeSignature('')).toEqual(DEFAULT_TIME_SIGNATURE);
    expect(parseTimeSignature('   ')).toEqual(DEFAULT_TIME_SIGNATURE);
    expect(parseTimeSignature('fast')).toEqual(DEFAULT_TIME_SIGNATURE);
    expect(parseTimeSignature('0/4')).toEqual(DEFAULT_TIME_SIGNATURE);
    expect(parseTimeSignature('4/3')).toEqual(DEFAULT_TIME_SIGNATURE);
    expect(parseTimeSignature('4/0')).toEqual(DEFAULT_TIME_SIGNATURE);
    expect(parseTimeSignature('33/4')).toEqual(DEFAULT_TIME_SIGNATURE);
    expect(parseTimeSignature('4/4/4')).toEqual(DEFAULT_TIME_SIGNATURE);
  });

  it('produces exact 3-tier meter accents for simple and compound meters', () => {
    expect(buildBarAccentPattern('4/4', 1, true)).toEqual([
      'strong',
      'normal',
      'normal',
      'normal',
    ]);

    expect(buildBarAccentPattern('3/4', 1, true)).toEqual([
      'strong',
      'normal',
      'normal',
    ]);

    // 6/8: beat 1 strong, beat 4 (index 3) secondary
    expect(buildBarAccentPattern('6/8', 1, true)).toEqual([
      'strong',
      'normal',
      'normal',
      'secondary',
      'normal',
      'normal',
    ]);

    // 12/8: beat 1 strong, beats 4, 7, 10 (indices 3, 6, 9) secondary
    expect(buildBarAccentPattern('12/8', 1, true)).toEqual([
      'strong',
      'normal',
      'normal',
      'secondary',
      'normal',
      'normal',
      'secondary',
      'normal',
      'normal',
      'secondary',
      'normal',
      'normal',
    ]);
  });

  it('supports subdivisions 1, 2, and 3 while keeping accents aligned to main beats', () => {
    expect(buildBarAccentPattern('2/4', 2, true)).toEqual([
      'strong',
      'sub',
      'normal',
      'sub',
    ]);

    expect(buildBarAccentPattern('2/4', 3, true)).toEqual([
      'strong',
      'sub',
      'sub',
      'normal',
      'sub',
      'sub',
    ]);

    // Compound 6/8 with 2x subdivisions keeps secondary accent on beat 4 (step index 6)
    const sixEightSub2 = buildBarAccentPattern('6/8', 2, true);
    expect(sixEightSub2).toHaveLength(12);
    expect(sixEightSub2[0]).toBe('strong');
    expect(sixEightSub2[1]).toBe('sub');
    expect(sixEightSub2[6]).toBe('secondary');
    expect(sixEightSub2[7]).toBe('sub');
  });

  it('drops all main beats to flat normal pulse when accentDownbeat is false while keeping subdivisions soft', () => {
    expect(buildBarAccentPattern('6/8', 1, false)).toEqual([
      'normal',
      'normal',
      'normal',
      'normal',
      'normal',
      'normal',
    ]);

    expect(buildBarAccentPattern('3/4', 2, false)).toEqual([
      'normal',
      'sub',
      'normal',
      'sub',
      'normal',
      'sub',
    ]);
  });

  it('wraps step indices safely and calculates accurate step durations & clamped BPMs', () => {
    const meter = parseTimeSignature('4/4');
    expect(getStepAccentTier(meter, 4, 1, true)).toBe('strong');
    expect(getStepAccentTier(meter, 5, 1, true)).toBe('normal');
    expect(getStepAccentTier(meter, -4, 1, true)).toBe('strong');

    expect(clampBpm(10)).toBe(30);
    expect(clampBpm(450)).toBe(300);
    expect(clampBpm(123.6)).toBe(124);
    expect(clampBpm(Number.NaN, 100)).toBe(100);

    expect(getStepDurationSeconds(120, 1)).toBeCloseTo(0.5, 6);
    expect(getStepDurationSeconds(120, 2)).toBeCloseTo(0.25, 6);
    expect(getStepDurationSeconds(120, 3)).toBeCloseTo(1 / 6, 6);
  });
});
