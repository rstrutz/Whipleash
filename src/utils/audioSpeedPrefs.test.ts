// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';
import {
  AUDIO_SPEED_MAX_ENTRIES,
  AUDIO_SPEED_STORAGE_KEY,
  formatCompactAudioTime,
  readAudioSpeed,
  writeAudioSpeed,
} from './audioSpeedPrefs';
import {
  DEFAULT_METRONOME_PREFS,
  METRONOME_PREFS_KEY,
  readMetronomePrefs,
  writeMetronomePrefs,
} from './metronomePrefs';

describe('Phase 6 device-local prefs (whipleash:metronomePrefs & whipleash:audioSpeed)', () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it('persists and sanitizes whipleash:metronomePrefs cleanly', () => {
    expect(readMetronomePrefs()).toEqual(DEFAULT_METRONOME_PREFS);

    writeMetronomePrefs({
      sound: 'click',
      subdivision: 3,
      accentDownbeat: false,
      volume: 1.5,
    });

    expect(readMetronomePrefs()).toEqual({
      sound: 'click',
      subdivision: 3,
      accentDownbeat: false,
      volume: 1,
    });

    window.localStorage.setItem(METRONOME_PREFS_KEY, '{corrupt');
    expect(readMetronomePrefs()).toEqual(DEFAULT_METRONOME_PREFS);
  });

  it('clamps whipleash:audioSpeed to 0.5–1.25 and enforces the 50-entry cap', () => {
    expect(readAudioSpeed('b1')).toBe(1.0);
    expect(writeAudioSpeed('b1', 0.2)).toBe(0.5);
    expect(writeAudioSpeed('b2', 2.0)).toBe(1.25);
    expect(readAudioSpeed('b1')).toBe(0.5);
    expect(readAudioSpeed('b2')).toBe(1.25);

    for (let i = 0; i < 65; i += 1) {
      writeAudioSpeed(`block-${i}`, 0.75);
    }

    const raw = JSON.parse(window.localStorage.getItem(AUDIO_SPEED_STORAGE_KEY) || '{}') as Record<
      string,
      number
    >;
    expect(Object.keys(raw)).toHaveLength(AUDIO_SPEED_MAX_ENTRIES);
    expect(raw['block-64']).toBe(0.75);
    expect(raw['block-0']).toBeUndefined();
  });

  it('formats compact audio loop timestamps concisely for 1-tap pills', () => {
    expect(formatCompactAudioTime(0)).toBe('0:00');
    expect(formatCompactAudioTime(8.0)).toBe('0:08');
    expect(formatCompactAudioTime(8.5)).toBe('0:08.5');
    expect(formatCompactAudioTime(64.0)).toBe('1:04');
    expect(formatCompactAudioTime(59.98)).toBe('1:00');
  });
});
