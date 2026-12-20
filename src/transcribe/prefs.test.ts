import { describe, expect, it } from 'vitest';
import {
  AUDIO_TO_TAB_PREFS_KEY,
  DEFAULT_AUDIO_TO_TAB_PREFS,
  normalizeFullMixInstruments,
  readAudioToTabPrefs,
  sanitizeAudioToTabPrefs,
  toggleFullMixInstrument,
  writeAudioToTabPrefs,
} from './prefs';
import {
  ALL_TUNING_PRESETS,
  resolveTuning,
  resolveTuningFromSongMetadata,
} from './tunings';

function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key: string) {
      return map.has(key) ? map.get(key)! : null;
    },
    key(index: number) {
      return Array.from(map.keys())[index] ?? null;
    },
    removeItem(key: string) {
      map.delete(key);
    },
    setItem(key: string, value: string) {
      map.set(key, value);
    },
  };
}

describe('whipleash:audioToTabPrefs defensive parsing', () => {
  it('returns defaults on empty, malformed, or oversized storage values', () => {
    const storage = createMemoryStorage();
    expect(readAudioToTabPrefs(storage)).toEqual(DEFAULT_AUDIO_TO_TAB_PREFS);

    storage.setItem(AUDIO_TO_TAB_PREFS_KEY, '{not-valid-json');
    expect(readAudioToTabPrefs(storage)).toEqual(DEFAULT_AUDIO_TO_TAB_PREFS);

    storage.setItem(AUDIO_TO_TAB_PREFS_KEY, '[]');
    expect(readAudioToTabPrefs(storage)).toEqual(DEFAULT_AUDIO_TO_TAB_PREFS);

    storage.setItem(AUDIO_TO_TAB_PREFS_KEY, JSON.stringify({ junk: 'x'.repeat(3000) }));
    expect(readAudioToTabPrefs(storage)).toEqual(DEFAULT_AUDIO_TO_TAB_PREFS);
  });

  it('round-trips valid guitar and bass presets and strips unknown keys', () => {
    const storage = createMemoryStorage();
    const saved = writeAudioToTabPrefs(
      {
        instrument: 'bass-4',
        tuningId: 'bass-drop-d',
        timingGrid: 'triplets',
        ...({ perFileMap: { foo: 1 } } as object),
      },
      storage,
    );

    expect(saved).toEqual({
      instrument: 'bass-4',
      tuningId: 'bass-drop-d',
      timingGrid: 'triplets',
      letNotesRing: false,
      guitarTone: 'clean',
      recordingMode: 'solo',
      fullMixInstruments: ['bass-4'],
      showChords: true,
      twoVoiceGuitar: true,
    });
    expect(readAudioToTabPrefs(storage)).toEqual(saved);
    expect(storage.getItem(AUDIO_TO_TAB_PREFS_KEY)).not.toContain('perFileMap');

    // Persist letNotesRing, guitarTone, recordingMode, fullMixInstruments, showChords, and twoVoiceGuitar; verify defensive fallback
    const updatedSaved = writeAudioToTabPrefs(
      {
        ...saved,
        letNotesRing: true,
        guitarTone: 'distorted',
        recordingMode: 'full-mix',
        fullMixInstruments: ['bass-4', 'guitar-6'],
        showChords: false,
        twoVoiceGuitar: false,
      },
      storage,
    );
    expect(updatedSaved.letNotesRing).toBe(true);
    expect(updatedSaved.guitarTone).toBe('distorted');
    expect(updatedSaved.recordingMode).toBe('full-mix');
    expect(updatedSaved.fullMixInstruments).toEqual(['guitar-6', 'bass-4']);
    expect(updatedSaved.showChords).toBe(false);
    expect(updatedSaved.twoVoiceGuitar).toBe(false);
    expect(readAudioToTabPrefs(storage)).toEqual(updatedSaved);
    // Mobile / unsupported environment safely coerces full-mix -> solo on read
    expect(readAudioToTabPrefs(storage, { allowFullMix: false }).recordingMode).toBe('solo');

    const sanitizedBad = sanitizeAudioToTabPrefs({
      instrument: 'guitar-6',
      tuningId: 'guitar-standard',
      timingGrid: '1/16',
      letNotesRing: 'yes' as unknown as boolean,
      guitarTone: 'fuzz' as unknown as 'clean',
      recordingMode: 'live-band' as unknown as 'solo',
      fullMixInstruments: ['drums', 'piano'] as unknown as ('guitar-6' | 'bass-4')[],
      showChords: 'nope' as unknown as boolean,
      twoVoiceGuitar: 'maybe' as unknown as boolean,
    });
    expect(sanitizedBad.letNotesRing).toBe(false);
    expect(sanitizedBad.guitarTone).toBe('clean');
    expect(sanitizedBad.recordingMode).toBe('solo');
    expect(sanitizedBad.fullMixInstruments).toEqual(['guitar-6']);
    expect(sanitizedBad.showChords).toBe(true);
    expect(sanitizedBad.twoVoiceGuitar).toBe(true);
  });

  it('enforces Stage 2 fullMixInstruments min-1 toggle guard and canonical normalization', () => {
    expect(normalizeFullMixInstruments([], 'bass-4')).toEqual(['bass-4']);
    expect(normalizeFullMixInstruments(['bass-4', 'guitar-6', 'bass-4'])).toEqual([
      'guitar-6',
      'bass-4',
    ]);

    // Min-1 invariant: attempting to deselect the sole active instrument is blocked cleanly
    expect(toggleFullMixInstrument(['guitar-6'], 'guitar-6')).toEqual(['guitar-6']);
    expect(toggleFullMixInstrument(['bass-4'], 'bass-4')).toEqual(['bass-4']);

    // Adding the second instrument produces canonical ['guitar-6', 'bass-4']
    expect(toggleFullMixInstrument(['guitar-6'], 'bass-4')).toEqual(['guitar-6', 'bass-4']);
    expect(toggleFullMixInstrument(['bass-4'], 'guitar-6')).toEqual(['guitar-6', 'bass-4']);

    // Removing one instrument when both are active leaves the other cleanly
    expect(toggleFullMixInstrument(['guitar-6', 'bass-4'], 'guitar-6')).toEqual(['bass-4']);
    expect(toggleFullMixInstrument(['guitar-6', 'bass-4'], 'bass-4')).toEqual(['guitar-6']);
  });

  it('validates custom tuning length and note tokens, falling back safely on mismatches', () => {
    const validCustom = sanitizeAudioToTabPrefs({
      instrument: 'guitar-6',
      tuningId: 'custom',
      customTuning: ['D', 'G', 'C', 'F', 'A', 'D'],
      timingGrid: '1/8',
    });
    expect(validCustom).toEqual({
      instrument: 'guitar-6',
      tuningId: 'custom',
      customTuning: ['D2', 'G2', 'C3', 'F3', 'A3', 'D4'],
      timingGrid: '1/8',
      letNotesRing: false,
      guitarTone: 'clean',
      recordingMode: 'solo',
      fullMixInstruments: ['guitar-6'],
      showChords: true,
      twoVoiceGuitar: true,
    });

    // Wrong string count (4 notes for 6-string guitar) -> falls back to guitar-standard
    const badCount = sanitizeAudioToTabPrefs({
      instrument: 'guitar-6',
      tuningId: 'custom',
      customTuning: ['E1', 'A1', 'D2', 'G2'],
      timingGrid: '1/16',
    });
    expect(badCount).toEqual({
      instrument: 'guitar-6',
      tuningId: 'guitar-standard',
      timingGrid: '1/16',
      letNotesRing: false,
      guitarTone: 'clean',
      recordingMode: 'solo',
      fullMixInstruments: ['guitar-6'],
      showChords: true,
      twoVoiceGuitar: true,
    });

    // Instrument/preset mismatch (guitar preset on bass-4) -> falls back to bass-standard
    const mismatched = sanitizeAudioToTabPrefs({
      instrument: 'bass-4',
      tuningId: 'guitar-dadgad',
      timingGrid: 'invalid-grid',
    });
    expect(mismatched).toEqual({
      instrument: 'bass-4',
      tuningId: 'bass-standard',
      timingGrid: '1/16',
      letNotesRing: false,
      guitarTone: 'clean',
      recordingMode: 'solo',
      fullMixInstruments: ['bass-4'],
      showChords: true,
      twoVoiceGuitar: true,
    });
  });
});

describe('tunings presets and song handoff resolution', () => {
  it('resolves all locked guitar and bass presets with exact string counts and MIDI ordering', () => {
    expect(ALL_TUNING_PRESETS).toHaveLength(8);
    for (const preset of ALL_TUNING_PRESETS) {
      const resolved = resolveTuning({
        instrument: preset.instrument,
        tuningId: preset.id,
        capo: preset.instrument === 'guitar-6' ? 3 : 5,
      });
      expect(resolved.stringCount).toBe(preset.instrument === 'bass-4' ? 4 : 6);
      expect(resolved.midiHighToLow).toHaveLength(resolved.stringCount);
      expect(resolved.capo).toBe(preset.instrument === 'bass-4' ? 0 : 3);
    }
  });

  it('resolves Whipleash song metadata tuning, instrument, and capo cleanly', () => {
    expect(
      resolveTuningFromSongMetadata({ tuning: 'Drop D', instrument: 'Electric Guitar', capo: 2 }),
    ).toEqual({
      instrument: 'guitar-6',
      tuningId: 'guitar-drop-d',
      capo: 2,
    });

    expect(resolveTuningFromSongMetadata({ tuning: 'DADGAD' })).toEqual({
      instrument: 'guitar-6',
      tuningId: 'guitar-dadgad',
      capo: 0,
    });

    expect(
      resolveTuningFromSongMetadata({ tuning: 'Drop D', instrument: 'Bass', capo: 4 }),
    ).toEqual({
      instrument: 'bass-4',
      tuningId: 'bass-drop-d',
      capo: 0,
    });

    expect(resolveTuningFromSongMetadata({ tuning: 'D G C F A D' })).toEqual({
      instrument: 'guitar-6',
      tuningId: 'custom',
      customTuning: ['D2', 'G2', 'C3', 'F3', 'A3', 'D4'],
      capo: 0,
    });
  });
});
