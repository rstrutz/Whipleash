import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_SCORE_MASTER_VOLUME,
  DEFAULT_TRACK_VOLUME,
  SCORE_MASTER_VOLUME_KEY,
  clampScoreMasterVolume,
  clampTrackVolume,
  createScoreTrackMix,
  formatVolumePercent,
  getTrackVolume,
  hasActiveMixIndicator,
  hasCustomTrackMix,
  isTrackMuted,
  isTrackSolo,
  readScoreMasterVolume,
  resetTrackMix,
  setTrackMute,
  setTrackSolo,
  setTrackVolume,
  writeScoreMasterVolume,
} from './scoreMix';

describe('scoreMix pure helpers & localStorage persistence', () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    window.localStorage.clear();
  });

  it('clamps master volume to [0, 1] and handles non-finite inputs cleanly', () => {
    expect(clampScoreMasterVolume(-0.25)).toBe(0);
    expect(clampScoreMasterVolume(-0)).toBe(0);
    expect(clampScoreMasterVolume(0.850000001)).toBe(0.85);
    expect(clampScoreMasterVolume(1.75)).toBe(1);
    expect(clampScoreMasterVolume(Number.NaN)).toBe(DEFAULT_SCORE_MASTER_VOLUME);
    expect(clampScoreMasterVolume(Number.POSITIVE_INFINITY, 0.6)).toBe(0.6);
  });

  it('clamps per-track volume multipliers to [0, 2.0] and formats percentages cleanly', () => {
    expect(clampTrackVolume(-0.5)).toBe(0);
    expect(clampTrackVolume(0)).toBe(0);
    expect(clampTrackVolume(1.35000002)).toBe(1.35);
    expect(clampTrackVolume(2.0)).toBe(2);
    expect(clampTrackVolume(3.5)).toBe(2);
    expect(clampTrackVolume(Number.NaN)).toBe(DEFAULT_TRACK_VOLUME);

    expect(formatVolumePercent(0)).toBe('0%');
    expect(formatVolumePercent(0.85)).toBe('85%');
    expect(formatVolumePercent(1)).toBe('100%');
    expect(formatVolumePercent(1.5)).toBe('150%');
    expect(formatVolumePercent(2)).toBe('200%');
    expect(formatVolumePercent(Number.NaN)).toBe('100%');
  });

  it('persists whipleash:scoreMasterVolume device-locally with guarded fallbacks', () => {
    expect(readScoreMasterVolume()).toBe(1);

    expect(writeScoreMasterVolume(0.75)).toBe(0.75);
    expect(window.localStorage.getItem(SCORE_MASTER_VOLUME_KEY)).toBe('0.75');
    expect(readScoreMasterVolume()).toBe(0.75);

    // Out-of-bounds and mute persistence
    expect(writeScoreMasterVolume(0)).toBe(0);
    expect(readScoreMasterVolume()).toBe(0);
    expect(writeScoreMasterVolume(2.5)).toBe(1);
    expect(readScoreMasterVolume()).toBe(1);

    // Invalid / empty stored values safely fall back to 1
    window.localStorage.setItem(SCORE_MASTER_VOLUME_KEY, '');
    expect(readScoreMasterVolume()).toBe(1);
    window.localStorage.setItem(SCORE_MASTER_VOLUME_KEY, 'not-a-number');
    expect(readScoreMasterVolume()).toBe(1);
    window.localStorage.setItem(SCORE_MASTER_VOLUME_KEY, '1.8');
    expect(readScoreMasterVolume()).toBe(1);

    // Storage throws in private browsing / blocked storage -> never crashes
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('SecurityError');
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceededError');
    });
    expect(readScoreMasterVolume()).toBe(1);
    expect(writeScoreMasterVolume(0.4)).toBe(0.4);
  });

  it('tracks sparse per-instrument volume, mute, and solo overrides and prunes defaults', () => {
    let mix = createScoreTrackMix();
    expect(hasCustomTrackMix(mix, 3)).toBe(false);
    expect(getTrackVolume(mix, 0)).toBe(1);
    expect(isTrackMuted(mix, 0)).toBe(false);
    expect(isTrackSolo(mix, 0)).toBe(false);

    // Boost bass (track 1) to 150%, pull lead (track 0) to 0%
    mix = setTrackVolume(mix, 1, 1.5);
    mix = setTrackVolume(mix, 0, 0);
    expect(getTrackVolume(mix, 1)).toBe(1.5);
    expect(getTrackVolume(mix, 0)).toBe(0);
    expect(hasCustomTrackMix(mix, 3)).toBe(true);

    // Returning a track to 100% prunes the sparse entry
    mix = setTrackVolume(mix, 1, 1.0);
    mix = setTrackVolume(mix, 0, 1.0);
    expect(mix.trackVolumes).toEqual({});
    expect(hasCustomTrackMix(mix, 3)).toBe(false);

    // Mute & Solo sync
    mix = setTrackMute(mix, 2, true);
    expect(isTrackMuted(mix, 2)).toBe(true);
    expect(hasCustomTrackMix(mix, 3)).toBe(true);

    mix = setTrackMute(mix, 2, false);
    expect(mix.trackMutes).toEqual({});
    expect(hasCustomTrackMix(mix, 3)).toBe(false);

    mix = setTrackSolo(mix, 1, true);
    expect(isTrackSolo(mix, 1)).toBe(true);
    expect(hasCustomTrackMix(mix, 3)).toBe(true);

    // Reset mix clears all per-track overrides cleanly
    const reset = resetTrackMix();
    expect(reset).toEqual({ trackVolumes: {}, trackMutes: {}, trackSolos: {} });
    expect(hasCustomTrackMix(reset, 3)).toBe(false);
  });

  it('sanitizes restored ReaderState track mix overrides and ignores out-of-range track indexes', () => {
    const restored = createScoreTrackMix({
      trackVolumes: { 0: 1.0, 1: 2.5, 2: -0.2, [-1]: 0.5 },
      trackMutes: { 0: false, 1: true },
      trackSolos: { 2: true, 3: false },
    });

    expect(restored.trackVolumes).toEqual({ 1: 2, 2: 0 });
    expect(restored.trackMutes).toEqual({ 1: true });
    expect(restored.trackSolos).toEqual({ 2: true });

    // Out-of-bounds track index is ignored when trackCount is supplied
    const outOfBoundsOnly = createScoreTrackMix({ trackVolumes: { 5: 1.6 } });
    expect(hasCustomTrackMix(outOfBoundsOnly, 2)).toBe(false);
    expect(hasCustomTrackMix(outOfBoundsOnly, 6)).toBe(true);
  });

  it('computes active mix indicator when master volume or track mix differs from default', () => {
    const cleanMix = resetTrackMix();
    expect(hasActiveMixIndicator(1, cleanMix, 2)).toBe(false);
    expect(hasActiveMixIndicator(0.8, cleanMix, 2)).toBe(true);
    expect(hasActiveMixIndicator(0, cleanMix, 2)).toBe(true);
    expect(hasActiveMixIndicator(1, setTrackVolume(cleanMix, 0, 1.4), 2)).toBe(true);
    expect(hasActiveMixIndicator(1, setTrackMute(cleanMix, 1, true), 2)).toBe(true);
    expect(hasActiveMixIndicator(1, setTrackSolo(cleanMix, 0, true), 2)).toBe(true);
  });
});
