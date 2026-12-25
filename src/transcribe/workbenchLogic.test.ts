import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_MUSICAL_SETTINGS, type MusicalTranscribeSettings } from './draftDocument';
import type { BeatEstimate, RawTranscriptionResult } from './engine/types';
import { buildDraftTabFromRaw } from './pipeline';
import { readAudioToTabPrefs, writeAudioToTabPrefs } from './prefs';
import { inferDetectedMeter } from './quantizer';
import {
  ALPHATAB_LONG_SELECTION_DEBOUNCE_MS,
  aggregateStage3CleanupStatus,
  applyCapoChange,
  applyDirectBpmChange,
  applyHandPositionChange,
  applyInstrumentChange,
  applyLetNotesRingToggle,
  applyMeterChange,
  applySensitivitySlider,
  applyShowChordsToggle,
  applyTempoDriftToggle,
  applyTempoHalfOrDouble,
  applyTimingGridChange,
  applyTuningSelection,
  applyTwoVoiceGuitarToggle,
  commitActiveStage3TrackCleanup,
  createDebouncedTask,
  createInitialStage3TrackState,
  extractPrefsFromSettings,
  formatAdjustTabSummary,
  formatBar1OffsetLabel,
  formatCollapsedTrimSummary,
  formatFineTuneTimingSummary,
  getEffectiveBpm,
  getNotationUpdateDebounceMs,
  getTrackDisplayLabel,
  markStage3TracksSaved,
  resetBar1Offset,
  sensitivityThresholdToSlider,
  sliderToSensitivityThreshold,
  stepBar1Offset,
  stepCustomTuningString,
  switchActiveStage3Track,
  updateActiveStage3TrackSettings,
} from './workbenchLogic';

function makeRawRiff(): RawTranscriptionResult {
  return {
    engineId: 'test-engine',
    backendUsed: 'wasm',
    durationSec: 4.0,
    elapsedMs: 12,
    beats: {
      beatsSec: [0, 0.5, 1.0, 1.5, 2.0, 2.5, 3.0, 3.5],
      downbeatsSec: [0, 2.0],
      estimatedBpm: 120,
      confidence: 0.9,
    },
    notes: [
      { startSec: 0.0, endSec: 0.5, midiPitch: 40, confidence: 0.92 },
      { startSec: 0.5, endSec: 1.0, midiPitch: 43, confidence: 0.65 },
      { startSec: 1.0, endSec: 1.5, midiPitch: 45, confidence: 0.32 },
      { startSec: 1.5, endSec: 2.0, midiPitch: 52, confidence: 0.22 },
      { startSec: 2.0, endSec: 2.5, midiPitch: 55, confidence: 0.88 },
    ],
  };
}

function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    getItem: (key: string) => map.get(key) ?? null,
    key: (idx: number) => Array.from(map.keys())[idx] ?? null,
    removeItem: (key: string) => {
      map.delete(key);
    },
    setItem: (key: string, val: string) => {
      map.set(key, val);
    },
  };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('workbenchLogic instant non-re-inference re-tuning', () => {
  it('maps sensitivity slider Fewer (0) -> More (100) to threshold 0.85 -> 0.15 and changes note count live', () => {
    expect(sliderToSensitivityThreshold(0)).toBe(0.85);
    expect(sliderToSensitivityThreshold(50)).toBe(0.5);
    expect(sliderToSensitivityThreshold(100)).toBe(0.15);
    expect(sensitivityThresholdToSlider(0.85)).toBe(0);
    expect(sensitivityThresholdToSlider(0.5)).toBe(50);
    expect(sensitivityThresholdToSlider(0.15)).toBe(100);

    const raw = makeRawRiff();
    const base: MusicalTranscribeSettings = { ...DEFAULT_MUSICAL_SETTINGS, bpm: 120 };

    const fewerOut = buildDraftTabFromRaw(raw, applySensitivitySlider(base, 0));
    const defaultOut = buildDraftTabFromRaw(raw, applySensitivitySlider(base, 50));
    const moreOut = buildDraftTabFromRaw(raw, applySensitivitySlider(base, 100));

    expect(fewerOut.draft.totalNoteCount).toBe(2); // only 0.92 and 0.88 >= 0.85
    expect(defaultOut.draft.totalNoteCount).toBe(3); // >= 0.50
    expect(moreOut.draft.totalNoteCount).toBe(5); // all >= 0.15
  });

  it('infers 3/4, 6/8, and 4/4 meter cleanly from detected downbeat grouping', () => {
    const waltzBeats: BeatEstimate = {
      beatsSec: [0, 0.5, 1.0, 1.5, 2.0, 2.5, 3.0, 3.5, 4.0],
      downbeatsSec: [0, 1.5, 3.0],
      estimatedBpm: 120,
      confidence: 0.85,
    };
    expect(inferDetectedMeter(waltzBeats)).toBe('3/4');

    const compoundBeats: BeatEstimate = {
      beatsSec: [0, 0.3, 0.6, 0.9, 1.2, 1.5, 1.8, 2.1, 2.4, 2.7, 3.0, 3.3],
      downbeatsSec: [0, 1.8],
      estimatedBpm: 100,
      confidence: 0.82,
    };
    expect(inferDetectedMeter(compoundBeats)).toBe('6/8');

    const weakBeats: BeatEstimate = {
      beatsSec: [0, 0.5, 1.0, 1.5],
      downbeatsSec: [0, 1.5],
      estimatedBpm: 120,
      confidence: 0.2,
    };
    expect(inferDetectedMeter(weakBeats)).toBe('4/4');
  });

  it('handles instrument, tuning, custom per-string steppers, capo, hand position, and pref persistence', () => {
    const storage = createMemoryStorage();
    const raw = makeRawRiff();
    let settings: MusicalTranscribeSettings = { ...DEFAULT_MUSICAL_SETTINGS, bpm: 120 };

    // Drop D + Capo 2 + Mid hand position
    settings = applyTuningSelection(settings, 'guitar-drop-d');
    settings = applyCapoChange(settings, 2);
    settings = applyHandPositionChange(settings, 'mid');
    settings = applyTimingGridChange(settings, '1/8');

    const dropDOut = buildDraftTabFromRaw(raw, settings);
    expect(dropDOut.draft.tuningId).toBe('guitar-drop-d');
    expect(dropDOut.draft.capo).toBe(2);
    expect(dropDOut.draft.timingGrid).toBe('1/8');

    // Switch to Custom... seeds from Drop D (D2 A2 D3 G3 B3 E4) and allows stepping string 0 down 2 semitones to C2
    settings = applyTuningSelection(settings, 'custom');
    expect(settings.customTuning).toEqual(['D2', 'A2', 'D3', 'G3', 'B3', 'E4']);
    settings = stepCustomTuningString(settings, 0, -2);
    expect(settings.customTuning?.[0]).toBe('C2');

    // Persist to whipleash:audioToTabPrefs (including fullMixInstruments, letNotesRing, guitarTone, recordingMode, showChords, twoVoiceGuitar)
    settings = applyLetNotesRingToggle(settings, true);
    settings = applyTwoVoiceGuitarToggle(settings, false);
    writeAudioToTabPrefs(
      extractPrefsFromSettings(settings, 'distorted', 'full-mix', ['guitar-6', 'bass-4']),
      storage,
    );
    const saved = readAudioToTabPrefs(storage);
    expect(saved).toEqual({
      instrument: 'guitar-6',
      tuningId: 'custom',
      customTuning: ['C2', 'A2', 'D3', 'G3', 'B3', 'E4'],
      timingGrid: '1/8',
      letNotesRing: true,
      guitarTone: 'distorted',
      recordingMode: 'full-mix',
      fullMixStems: ['guitar', 'bass'],
      fullMixGuitarVariant: 'guitar-6',
      fullMixBassVariant: 'bass-4',
      fullMixInstruments: ['guitar-6', 'bass-4'],
      showChords: true,
      twoVoiceGuitar: false,
      vocalClef: 'treble',
      detailLevel: 'standard',
    });

    // Vocals & Drums Adjust tab summary formatting (no guitar tuning string)
    expect(
      formatAdjustTabSummary({
        instrument: 'vocals',
        tuningId: 'guitar-standard',
        tuningLabel: 'Standard',
        bpm: 112,
        timingGrid: '1/8',
        vocalClef: 'treble-8vb',
      }),
    ).toBe('Vocals · Treble 8vb · 112 BPM · 1/8');
    expect(
      formatAdjustTabSummary({
        instrument: 'drums',
        tuningId: 'guitar-standard',
        tuningLabel: 'Standard',
        bpm: 128,
        timingGrid: '1/16',
      }),
    ).toBe('Drums · 128 BPM · 1/16');

    // Switch Guitar -> Bass resets capo to 0 and maps equivalent preset cleanly
    const dropDGuitar = applyTuningSelection(
      { ...DEFAULT_MUSICAL_SETTINGS, capo: 5 },
      'guitar-drop-d',
    );
    const bassSettings = applyInstrumentChange(dropDGuitar, 'bass-4');
    expect(bassSettings.instrument).toBe('bass-4');
    expect(bassSettings.tuningId).toBe('bass-drop-d');
    expect(bassSettings.capo).toBe(0);
    expect(applyCapoChange(bassSettings, 4).capo).toBe(0);
  });

  it('handles BPM direct edits, ÷2/×2 actions, meter, tempo drift toggle, and Bar-1 shift with readable labels', () => {
    const raw = makeRawRiff();
    let settings: MusicalTranscribeSettings = { ...DEFAULT_MUSICAL_SETTINGS, bpm: 120 };

    // ÷2 halves 120 -> 60 and sets tempoMultiplier = 0.5
    settings = applyTempoHalfOrDouble(settings, 'half', 120);
    expect(getEffectiveBpm(settings, 120)).toBe(60);
    expect(settings.tempoMultiplier).toBe(0.5);

    // ×2 restores 60 -> 120 and tempoMultiplier = 1
    settings = applyTempoHalfOrDouble(settings, 'double', 120);
    expect(getEffectiveBpm(settings, 120)).toBe(120);
    expect(settings.tempoMultiplier).toBe(1);

    // ×2 again doubles 120 -> 240 and sets tempoMultiplier = 2
    settings = applyTempoHalfOrDouble(settings, 'double', 120);
    expect(getEffectiveBpm(settings, 120)).toBe(240);
    expect(settings.tempoMultiplier).toBe(2);

    // Direct BPM edit clamps 30..300 and locks exact effective BPM
    settings = applyDirectBpmChange(settings, 112);
    expect(getEffectiveBpm(settings, 120)).toBe(112);
    expect(applyDirectBpmChange(settings, 999).bpm).toBe(300);
    expect(applyDirectBpmChange(settings, 10).bpm).toBe(30);

    // Meter + tempo drift + Bar-1 offset
    settings = applyMeterChange(settings, '3/4');
    settings = applyTempoDriftToggle(settings, true);
    settings = stepBar1Offset(settings, 2);
    expect(settings.bar1OffsetSteps).toBe(2);

    const out = buildDraftTabFromRaw(raw, settings);
    expect(out.draft.bpm).toBe(112);
    expect(out.draft.meter).toBe('3/4');
    expect(out.draft.usedTempoDrift).toBe(true);

    expect(formatBar1OffsetLabel(0, '4/4', '1/16')).toBe('0 steps');
    expect(formatBar1OffsetLabel(2, '4/4', '1/16')).toBe('+2 steps');
    expect(formatBar1OffsetLabel(-4, '4/4', '1/16')).toBe('-1 beat');
    expect(formatBar1OffsetLabel(3, '4/4', 'triplets')).toBe('+1 beat');
    expect(formatFineTuneTimingSummary(settings, out.draft)).toBe('112 BPM · 3/4 · +2 steps');

    settings = resetBar1Offset(settings);
    expect(formatFineTuneTimingSummary(settings, out.draft)).toBe('112 BPM · 3/4 · Drift');

    settings = applyTempoDriftToggle(settings, false);
    expect(formatFineTuneTimingSummary(settings, out.draft)).toBe('112 BPM · 3/4 · Steady');
    expect(formatAdjustTabSummary(out.draft)).toBe('Guitar · E Std · 112 BPM · 1/16');
    expect(formatCollapsedTrimSummary(12, 42)).toBe('Selection 0:12.0 to 0:42.0 · 30.0s');
  });

  it('debounces score redraws strictly on long selections (> 2:00) and fires immediately on <= 2:00', () => {
    expect(getNotationUpdateDebounceMs(30)).toBe(0);
    expect(getNotationUpdateDebounceMs(120)).toBe(0);
    expect(getNotationUpdateDebounceMs(120.1)).toBe(ALPHATAB_LONG_SELECTION_DEBOUNCE_MS);

    vi.useFakeTimers();
    const immediateSpy = vi.fn();
    const immediateTask = createDebouncedTask<string>(immediateSpy, getNotationUpdateDebounceMs(45));
    immediateTask.schedule('v1');
    expect(immediateSpy).toHaveBeenCalledTimes(1);
    expect(immediateSpy).toHaveBeenCalledWith('v1');

    const debouncedSpy = vi.fn();
    const debouncedTask = createDebouncedTask<string>(debouncedSpy, getNotationUpdateDebounceMs(150));
    debouncedTask.schedule('a');
    debouncedTask.schedule('b');
    debouncedTask.schedule('c');
    expect(debouncedSpy).not.toHaveBeenCalled();

    vi.advanceTimersByTime(149);
    expect(debouncedSpy).not.toHaveBeenCalled();

    vi.advanceTimersByTime(1);
    expect(debouncedSpy).toHaveBeenCalledTimes(1);
    expect(debouncedSpy).toHaveBeenCalledWith('c');
  });

  it('maintains completely independent Stage 3 Left Rail settings, Clean Up edits, and saved revisions per track', () => {
    const guitarInit: MusicalTranscribeSettings = {
      ...DEFAULT_MUSICAL_SETTINGS,
      instrument: 'guitar-6',
      tuningId: 'guitar-standard',
      bpm: 120,
    };
    const bassInit: MusicalTranscribeSettings = {
      ...DEFAULT_MUSICAL_SETTINGS,
      instrument: 'bass-4',
      tuningId: 'bass-standard',
      bpm: 120,
    };

    let state = createInitialStage3TrackState([
      { instrument: 'guitar-6', initialSettings: guitarInit },
      { instrument: 'bass-4', initialSettings: bassInit },
    ]);

    expect(state.trackOrder).toEqual(['guitar-6', 'bass-4']);
    expect(state.activeTrack).toBe('guitar-6');
    expect(getTrackDisplayLabel('guitar-6')).toBe('Guitar (6)');
    expect(getTrackDisplayLabel('bass-4')).toBe('Bass (4)');

    // Edit Guitar tuning, capo, Show chords, and commit 2 manual Clean Up edits
    state = updateActiveStage3TrackSettings(
      state,
      applyShowChordsToggle(applyCapoChange(applyTuningSelection(guitarInit, 'guitar-drop-d'), 2), false),
      true,
    );
    state = commitActiveStage3TrackCleanup(state, {
      bars: [],
      barEditCounts: { 0: 2 },
      perBarGridOverrides: {},
      editCount: 2,
      revision: 1,
    });

    // Switch to Bass: Guitar edits remain preserved, Bass starts at its own defaults
    state = switchActiveStage3Track(state, 'bass-4');
    expect(state.activeTrack).toBe('bass-4');
    expect(state.byInstrument['bass-4']?.settings.tuningId).toBe('bass-standard');
    expect(state.byInstrument['bass-4']?.settings.showChords).toBe(true);
    expect(state.byInstrument['bass-4']?.committedCleanup).toBeNull();

    // Edit Bass tuning and commit 1 manual Clean Up edit
    state = updateActiveStage3TrackSettings(
      state,
      applyTuningSelection(bassInit, 'bass-eb-standard'),
      false,
    );
    state = commitActiveStage3TrackCleanup(state, {
      bars: [],
      barEditCounts: { 0: 1 },
      perBarGridOverrides: {},
      editCount: 1,
      revision: 1,
    });

    // Aggregate unsaved status spans BOTH tracks (2 + 1 = 3 edits)
    expect(aggregateStage3CleanupStatus(state)).toEqual({
      editCount: 3,
      hasUnsavedEdits: true,
    });

    // Destructive setting change on Bass resets ONLY Bass edits (Guitar keeps its 2 edits & Drop D + Capo 2)
    state = updateActiveStage3TrackSettings(
      state,
      applyTimingGridChange(state.byInstrument['bass-4']!.settings, '1/8'),
      false,
    );
    expect(state.byInstrument['bass-4']?.committedCleanup).toBeNull();
    expect(state.byInstrument['guitar-6']?.committedCleanup?.editCount).toBe(2);
    expect(state.byInstrument['guitar-6']?.settings.tuningId).toBe('guitar-drop-d');
    expect(state.byInstrument['guitar-6']?.settings.capo).toBe(2);
    expect(aggregateStage3CleanupStatus(state)).toEqual({
      editCount: 2,
      hasUnsavedEdits: true,
    });

    // Saving ONLY Bass leaves Guitar's unsaved edits flagged; saving Guitar clears unsaved status
    state = markStage3TracksSaved(state, ['bass-4']);
    expect(aggregateStage3CleanupStatus(state).hasUnsavedEdits).toBe(true);
    state = markStage3TracksSaved(state, ['guitar-6']);
    expect(aggregateStage3CleanupStatus(state)).toEqual({
      editCount: 2,
      hasUnsavedEdits: false,
    });
  });
});
