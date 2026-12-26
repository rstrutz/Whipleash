// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';
import {
  PRACTICE_STEM_IDS,
  STEM_MIX_PREFS_MAX_ENTRIES,
  STEM_MIX_PREFS_STORAGE_KEY,
  clampStemLevel,
  clearStemMixPrefs,
  computeMixHeadroomGain,
  computeStemEffectiveGains,
  createDefaultStemMix,
  hasCustomStemMix,
  isStemAudible,
  pruneStemMixPrefs,
  readStemMixPrefs,
  setStemMixLevel,
  snapStemLevelPercent,
  toggleStemMixMute,
  toggleStemMixSolo,
  writeStemMixPrefs,
} from './stemMixPrefs';

describe('stemMixPrefs & 6-stem gain math', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('orders the 6 practice stems canonically and starts at 100% unmuted/unsoloed', () => {
    expect(PRACTICE_STEM_IDS).toEqual(['vocals', 'guitar', 'bass', 'piano', 'drums', 'other']);
    const def = createDefaultStemMix();
    expect(hasCustomStemMix(def)).toBe(false);
    const gains = computeStemEffectiveGains(def);
    expect(gains.headroomGain).toBe(1.0);
    for (const id of PRACTICE_STEM_IDS) {
      expect(gains.perStem[id]).toBe(1.0);
      expect(isStemAudible(def, id)).toBe(true);
    }
  });

  it('implements multi-solo and mute-overrides-solo matching Score Mix semantics', () => {
    let mix = createDefaultStemMix();
    mix = toggleStemMixSolo(mix, 'guitar');
    mix = toggleStemMixSolo(mix, 'bass');

    expect(isStemAudible(mix, 'guitar')).toBe(true);
    expect(isStemAudible(mix, 'bass')).toBe(true);
    expect(isStemAudible(mix, 'vocals')).toBe(false);
    expect(isStemAudible(mix, 'drums')).toBe(false);

    // Muting a soloed stem silences it while keeping other soloed stems audible
    mix = toggleStemMixMute(mix, 'guitar');
    expect(isStemAudible(mix, 'guitar')).toBe(false);
    expect(isStemAudible(mix, 'bass')).toBe(true);
    const gains = computeStemEffectiveGains(mix);
    expect(gains.perStem.guitar).toBe(0);
    expect(gains.perStem.bass).toBe(1.0);
    expect(gains.perStem.vocals).toBe(0);
  });

  it('clamps levels to 0%–150%, snaps pointer drags near 100%, and trims master headroom when multiple stems boost', () => {
    expect(clampStemLevel(-0.5)).toBe(0);
    expect(clampStemLevel(2.5)).toBe(1.5);
    expect(clampStemLevel(Number.NaN)).toBe(1.0);

    // Pointer drag into [97, 103] snaps to 100%; arrow step off 100% by 1% is preserved
    expect(snapStemLevelPercent(98, 80)).toBe(100);
    expect(snapStemLevelPercent(102, 120)).toBe(100);
    expect(snapStemLevelPercent(101, 100)).toBe(101);
    expect(snapStemLevelPercent(99, 100)).toBe(99);

    // Single soloed stem boosted to 150% keeps headroom at 1.0
    let singleBoost = toggleStemMixSolo(createDefaultStemMix(), 'guitar');
    singleBoost = setStemMixLevel(singleBoost, 'guitar', 1.5);
    expect(computeStemEffectiveGains(singleBoost).headroomGain).toBe(1.0);

    // Multiple stems boosted to 150% trigger smooth soft headroom attenuation < 1.0
    let multiBoost = createDefaultStemMix();
    for (const id of PRACTICE_STEM_IDS) {
      multiBoost = setStemMixLevel(multiBoost, id, 1.5);
    }
    const headroom = computeMixHeadroomGain(computeStemEffectiveGains(multiBoost).perStem);
    expect(headroom).toBeLessThan(0.8);
    expect(headroom).toBeGreaterThanOrEqual(0.55);
  });

  it('saves, restores, LRU-evicts at cap 50, and prunes whipleash:stemMixPrefs cleanly', () => {
    const custom = toggleStemMixMute(setStemMixLevel(createDefaultStemMix(), 'guitar', 1.3), 'vocals');
    writeStemMixPrefs('m-1', custom);

    const restored = readStemMixPrefs('m-1');
    expect(restored?.stems.vocals.muted).toBe(true);
    expect(restored?.stems.guitar.level).toBe(1.3);

    // Resetting to default drops the entry from localStorage cleanly
    writeStemMixPrefs('m-1', createDefaultStemMix());
    expect(readStemMixPrefs('m-1')).toBeNull();
    expect(localStorage.getItem(STEM_MIX_PREFS_STORAGE_KEY)).toBeNull();

    // Fill 50 entries, touch media-0, then write media-50 -> evicts media-1 (LRU)
    for (let i = 0; i < STEM_MIX_PREFS_MAX_ENTRIES; i += 1) {
      writeStemMixPrefs(`media-${i}`, toggleStemMixMute(createDefaultStemMix(), 'vocals'));
    }
    expect(readStemMixPrefs('media-0')).not.toBeNull();
    writeStemMixPrefs('media-50', toggleStemMixSolo(createDefaultStemMix(), 'drums'));

    expect(readStemMixPrefs('media-0')).not.toBeNull();
    expect(readStemMixPrefs('media-1')).toBeNull();
    expect(readStemMixPrefs('media-50')?.stems.drums.solo).toBe(true);

    // Prune specific mediaIds
    expect(pruneStemMixPrefs(['media-0', 'media-50', 'nonexistent'])).toBe(2);
    expect(readStemMixPrefs('media-0')).toBeNull();
    expect(readStemMixPrefs('media-50')).toBeNull();

    clearStemMixPrefs();
    expect(localStorage.getItem(STEM_MIX_PREFS_STORAGE_KEY)).toBeNull();
  });
});
