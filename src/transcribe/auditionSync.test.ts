import { describe, expect, it } from 'vitest';
import { DEFAULT_MUSICAL_SETTINGS, type MusicalTranscribeSettings } from './draftDocument';
import type { RawTranscriptionResult } from './engine/types';
import { buildDraftTabFromRaw } from './pipeline';
import {
  AUDITION_SPEEDS,
  buildAuditionTimeline,
  computeSyncCorrection,
  formatAuditionReadout,
  formatTransportClock,
  getAuditionMixLevels,
  isValidAuditionSpeed,
  resolveAuditionAudioWindow,
} from './auditionSync';

function makeRawSample(anchorOffsetSec = 0): RawTranscriptionResult {
  const beats = [0, 0.5, 1.0, 1.5, 2.0, 2.5, 3.0, 3.5].map((t) => t + anchorOffsetSec);
  const downbeats = [0, 2.0].map((t) => t + anchorOffsetSec);
  return {
    engineId: 'test',
    backendUsed: 'wasm',
    durationSec: 4.5,
    elapsedMs: 10,
    beats: {
      beatsSec: beats,
      downbeatsSec: downbeats,
      estimatedBpm: 120,
      confidence: 0.9,
    },
    notes: [
      { startSec: anchorOffsetSec + 0.0, endSec: anchorOffsetSec + 0.5, midiPitch: 40, confidence: 0.9 },
      { startSec: anchorOffsetSec + 2.0, endSec: anchorOffsetSec + 3.0, midiPitch: 45, confidence: 0.9 },
    ],
  };
}

describe('auditionSync Tab | Original | Both timeline & speed math', () => {
  it('maps bar clicks, tab time, and trimmed [startSec, endSec] file time accurately with anchor & bar-1 shift', () => {
    const raw = makeRawSample(0.35); // 0.35s lead-in before first downbeat
    const settings: MusicalTranscribeSettings = {
      ...DEFAULT_MUSICAL_SETTINGS,
      bpm: 120,
      meter: '4/4',
      timingGrid: '1/16',
      bar1OffsetSteps: 0,
    };
    const { draft } = buildDraftTabFromRaw(raw, settings);
    const selection = { startSec: 12.0, endSec: 16.5 };

    const timeline = buildAuditionTimeline({ raw, settings, draft, selection });

    expect(timeline.effectiveBpm).toBe(120);
    expect(timeline.barDurationSec).toBeCloseTo(2.0, 5);
    expect(timeline.barIndexToTabSec(0)).toBeCloseTo(0.0, 5);
    expect(timeline.barIndexToTabSec(1)).toBeCloseTo(2.0, 5);

    // Bar 1 Beat 1 (tabSec = 0) aligns with selection.startSec + 0.35s lead-in
    expect(timeline.tabSecToFileSec(0)).toBeCloseTo(12.35, 5);
    // Bar 2 Beat 1 (tabSec = 2.0) aligns with selection.startSec + 2.35s
    expect(timeline.tabSecToFileSec(2.0)).toBeCloseTo(14.35, 5);

    // Reverse mapping from Original audio file position -> Bar & slice time
    const atBar2 = timeline.fileSecToBarAndTime(14.4);
    expect(atBar2.barNumber).toBe(2);
    expect(atBar2.sliceSec).toBeCloseTo(2.4, 5);

    // Shifting Bar 1 by +2 sixteenth steps (0.25s at 120 BPM) shifts file anchor 0.25s earlier
    const shiftedSettings: MusicalTranscribeSettings = {
      ...settings,
      bar1OffsetSteps: 2,
    };
    const shiftedOut = buildDraftTabFromRaw(raw, shiftedSettings);
    const shiftedTimeline = buildAuditionTimeline({
      raw,
      settings: shiftedSettings,
      draft: shiftedOut.draft,
      selection,
    });
    expect(shiftedTimeline.tabSecToFileSec(0)).toBeCloseTo(12.1, 5);
  });

  it('clamps out-of-window sync positions and triggers drift correction only beyond 90 ms', () => {
    const selection = { startSec: 10, endSec: 20 };

    // Within 90 ms tolerance -> no seek stutter
    expect(computeSyncCorrection(12.5, 12.44, selection)).toBeNull();
    expect(computeSyncCorrection(12.5, 12.58, selection)).toBeNull();

    // Beyond 90 ms drift -> returns clamped correction target
    expect(computeSyncCorrection(12.5, 12.35, selection)).toBeCloseTo(12.5, 5);
    expect(computeSyncCorrection(25.0, 18.0, selection)).toBe(20);
    expect(computeSyncCorrection(8.0, 11.0, selection)).toBe(10);
  });

  it('formats transport clock, bar readout, valid speeds, and balanced mix levels', () => {
    expect(AUDITION_SPEEDS).toEqual([0.5, 0.75, 1]);
    expect(isValidAuditionSpeed(0.5)).toBe(true);
    expect(isValidAuditionSpeed(0.75)).toBe(true);
    expect(isValidAuditionSpeed(1)).toBe(true);
    expect(isValidAuditionSpeed(1.25)).toBe(false);

    expect(formatTransportClock(0)).toBe('0:00');
    expect(formatTransportClock(8.9)).toBe('0:08');
    expect(formatTransportClock(65.2)).toBe('1:05');
    expect(formatAuditionReadout(3, 12.7)).toBe('Bar 3 · 0:12');

    expect(getAuditionMixLevels('tab')).toEqual({ tabVolume: 1, originalVolume: 0 });
    expect(getAuditionMixLevels('original')).toEqual({ tabVolume: 0, originalVolume: 1 });
    expect(getAuditionMixLevels('both')).toEqual({ tabVolume: 0.85, originalVolume: 0.72 });
  });

  it('aligns Isolated stem to 0-based slice duration and Original mix to [startSec, endSec]', () => {
    const selection = { startSec: 15.5, endSec: 30.5 };
    expect(resolveAuditionAudioWindow(selection, 'isolated-stem', true)).toEqual({
      startSec: 0,
      endSec: 15,
    });
    expect(resolveAuditionAudioWindow(selection, 'original-mix', true)).toEqual({
      startSec: 15.5,
      endSec: 30.5,
    });
    // Falls back cleanly to original mix bounds when no isolated stem is present
    expect(resolveAuditionAudioWindow(selection, 'isolated-stem', false)).toEqual({
      startSec: 15.5,
      endSec: 30.5,
    });
  });
});
