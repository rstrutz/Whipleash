import { describe, expect, it } from 'vitest';
import {
  AUDIO_TO_TAB_PREFS_KEY,
  DEFAULT_AUDIO_TO_TAB_PREFS,
  normalizeFullMixInstruments,
  readAudioToTabPrefs,
  resolveFullMixTargets,
  sanitizeAudioToTabPrefs,
  toggleFullMixInstrument,
  toggleFullMixStem,
  writeAudioToTabPrefs,
} from './prefs';
import {
  ALL_TUNING_PRESETS,
  getStringCountForInstrument,
  resolveTuning,
  resolveTuningFromSongMetadata,
  supportsCapo,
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

describe('whipleash:audioToTabPrefs defensive parsing & v2.2 -> v2.3 migration', () => {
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

  it('defensively migrates legacy v2.2 payloads without crash or lost defaults', () => {
    const storage = createMemoryStorage();
    // Exact v2.2 payload shape (no fullMixStems / fullMixGuitarVariant / fullMixBassVariant)
    storage.setItem(
      AUDIO_TO_TAB_PREFS_KEY,
      JSON.stringify({
        instrument: 'bass-4',
        tuningId: 'bass-drop-d',
        timingGrid: 'triplets',
        letNotesRing: true,
        guitarTone: 'distorted',
        recordingMode: 'full-mix',
        fullMixInstruments: ['guitar-6', 'bass-4'],
        showChords: false,
        twoVoiceGuitar: false,
      }),
    );

    const migrated = readAudioToTabPrefs(storage);
    expect(migrated).toEqual({
      instrument: 'bass-4',
      tuningId: 'bass-drop-d',
      timingGrid: 'triplets',
      letNotesRing: true,
      guitarTone: 'distorted',
      recordingMode: 'full-mix',
      fullMixStems: ['guitar', 'bass'],
      fullMixGuitarVariant: 'guitar-6',
      fullMixBassVariant: 'bass-4',
      fullMixInstruments: ['guitar-6', 'bass-4'],
      showChords: false,
      twoVoiceGuitar: false,
      vocalClef: 'treble',
      detailLevel: 'standard',
    });
  });

  it('round-trips all 8 instruments, fretted sub-variants, and strips unknown keys', () => {
    const storage = createMemoryStorage();
    const saved = writeAudioToTabPrefs(
      {
        instrument: 'guitar-7',
        tuningId: 'guitar7-drop-a',
        timingGrid: '1/16',
        fullMixStems: ['guitar', 'bass'],
        fullMixGuitarVariant: 'ukulele',
        fullMixBassVariant: 'bass-5',
        ...({ perFileMap: { foo: 1 } } as object),
      },
      storage,
    );

    expect(saved).toEqual({
      instrument: 'guitar-7',
      tuningId: 'guitar7-drop-a',
      timingGrid: '1/16',
      letNotesRing: false,
      guitarTone: 'clean',
      recordingMode: 'solo',
      fullMixStems: ['guitar', 'bass'],
      fullMixGuitarVariant: 'ukulele',
      fullMixBassVariant: 'bass-5',
      fullMixInstruments: ['ukulele', 'bass-5'],
      showChords: true,
      twoVoiceGuitar: true,
      vocalClef: 'treble',
      detailLevel: 'standard',
    });
    expect(readAudioToTabPrefs(storage)).toEqual(saved);
    expect(storage.getItem(AUDIO_TO_TAB_PREFS_KEY)).not.toContain('perFileMap');

    // Persists optional Engine V4 detailLevel ('high-detail') and sanitizes invalid values to 'standard'
    const hiDetailSaved = writeAudioToTabPrefs({ ...saved, detailLevel: 'high-detail' }, storage);
    expect(hiDetailSaved.detailLevel).toBe('high-detail');
    expect(readAudioToTabPrefs(storage).detailLevel).toBe('high-detail');
    expect(
      sanitizeAudioToTabPrefs({ detailLevel: 'ultra' as unknown as 'standard' }).detailLevel,
    ).toBe('standard');

    // Persists vocalClef ('treble-8vb') and sanitizes invalid clef strings back to 'treble'
    const vocalPrefSaved = writeAudioToTabPrefs(
      { ...saved, instrument: 'vocals', vocalClef: 'treble-8vb' },
      storage,
    );
    expect(vocalPrefSaved.vocalClef).toBe('treble-8vb');
    expect(readAudioToTabPrefs(storage).vocalClef).toBe('treble-8vb');
    expect(
      sanitizeAudioToTabPrefs({ instrument: 'vocals', vocalClef: 'alto' }).vocalClef,
    ).toBe('treble');

    // Mobile / unsupported environment safely coerces full-mix -> solo on read
    const fullMixSaved = writeAudioToTabPrefs(
      { ...saved, recordingMode: 'full-mix', letNotesRing: true, guitarTone: 'distorted' },
      storage,
    );
    expect(readAudioToTabPrefs(storage, { allowFullMix: false }).recordingMode).toBe('solo');
    expect(readAudioToTabPrefs(storage, { allowFullMix: true })).toEqual(fullMixSaved);

    const sanitizedBad = sanitizeAudioToTabPrefs({
      instrument: 'guitar-6',
      tuningId: 'guitar-standard',
      timingGrid: '1/16',
      letNotesRing: 'yes' as unknown as boolean,
      guitarTone: 'fuzz' as unknown as 'clean',
      recordingMode: 'live-band' as unknown as 'solo',
      fullMixStems: ['banjo', 'kazoo'] as unknown as ('guitar' | 'bass')[],
      fullMixGuitarVariant: 'lute' as unknown as 'guitar-6',
      fullMixBassVariant: 'tuba' as unknown as 'bass-4',
      showChords: 'nope' as unknown as boolean,
      twoVoiceGuitar: 'maybe' as unknown as boolean,
    });
    expect(sanitizedBad.letNotesRing).toBe(false);
    expect(sanitizedBad.guitarTone).toBe('clean');
    expect(sanitizedBad.recordingMode).toBe('solo');
    expect(sanitizedBad.fullMixStems).toEqual(['guitar']);
    expect(sanitizedBad.fullMixGuitarVariant).toBe('guitar-6');
    expect(sanitizedBad.fullMixBassVariant).toBe('bass-4');
    expect(sanitizedBad.fullMixInstruments).toEqual(['guitar-6']);
    expect(sanitizedBad.showChords).toBe(true);
    expect(sanitizedBad.twoVoiceGuitar).toBe(true);
  });

  it('enforces Stage 2 Full-mix min-1 active stem guard and canonical ordering', () => {
    expect(toggleFullMixStem(['guitar'], 'guitar')).toEqual(['guitar']);
    expect(toggleFullMixStem(['bass'], 'bass')).toEqual(['bass']);
    expect(toggleFullMixStem(['guitar'], 'bass')).toEqual(['guitar', 'bass']);
    expect(toggleFullMixStem(['bass'], 'guitar')).toEqual(['guitar', 'bass']);
    expect(toggleFullMixStem(['guitar', 'bass'], 'guitar')).toEqual(['bass']);
    expect(toggleFullMixStem(['guitar', 'bass'], 'bass')).toEqual(['guitar']);

    expect(resolveFullMixTargets(['guitar', 'bass'], 'guitar-7', 'bass-5')).toEqual([
      'guitar-7',
      'bass-5',
    ]);
    expect(resolveFullMixTargets(['guitar'], 'ukulele', 'bass-5')).toEqual(['ukulele']);

    // Legacy instrument-level toggle helper stays intact
    expect(normalizeFullMixInstruments([], 'bass-5')).toEqual(['bass-5']);
    expect(toggleFullMixInstrument(['guitar-6'], 'guitar-6')).toEqual(['guitar-6']);
    expect(toggleFullMixInstrument(['guitar-6'], 'bass-4')).toEqual(['guitar-6', 'bass-4']);
  });

  it('validates custom tuning length across 4, 5, 6, and 7-string instruments including re-entrant ukulele', () => {
    const validCustom = sanitizeAudioToTabPrefs({
      instrument: 'guitar-6',
      tuningId: 'custom',
      customTuning: ['D', 'G', 'C', 'F', 'A', 'D'],
      timingGrid: '1/8',
    });
    expect(validCustom.tuningId).toBe('custom');
    expect(validCustom.customTuning).toEqual(['D2', 'G2', 'C3', 'F3', 'A3', 'D4']);

    const validUkeCustom = sanitizeAudioToTabPrefs({
      instrument: 'ukulele',
      tuningId: 'custom',
      customTuning: ['G4', 'C4', 'E4', 'A4'],
      timingGrid: '1/16',
    });
    expect(validUkeCustom.tuningId).toBe('custom');
    expect(validUkeCustom.customTuning).toEqual(['G4', 'C4', 'E4', 'A4']);

    // Wrong string count (4 notes for 7-string guitar) -> falls back to guitar7-standard
    const badCount = sanitizeAudioToTabPrefs({
      instrument: 'guitar-7',
      tuningId: 'custom',
      customTuning: ['E1', 'A1', 'D2', 'G2'],
      timingGrid: '1/16',
    });
    expect(badCount.tuningId).toBe('guitar7-standard');
    expect(badCount.customTuning).toBeUndefined();

    // Instrument/preset mismatch (guitar preset on bass-5) -> falls back to bass5-standard
    const mismatched = sanitizeAudioToTabPrefs({
      instrument: 'bass-5',
      tuningId: 'guitar-dadgad',
      timingGrid: 'invalid-grid',
    });
    expect(mismatched.tuningId).toBe('bass5-standard');
    expect(mismatched.timingGrid).toBe('1/16');
  });
});

describe('tunings presets and song handoff resolution (6/7-string Guitar, 4/5-string Bass, Ukulele)', () => {
  it('resolves all 15 locked presets with exact string counts, MIDI pitches, and capo rules', () => {
    expect(ALL_TUNING_PRESETS).toHaveLength(15);
    for (const preset of ALL_TUNING_PRESETS) {
      const resolved = resolveTuning({
        instrument: preset.instrument,
        tuningId: preset.id,
        capo: 3,
      });
      expect(resolved.stringCount).toBe(getStringCountForInstrument(preset.instrument));
      expect(resolved.midiHighToLow).toHaveLength(resolved.stringCount);
      expect(resolved.capo).toBe(supportsCapo(preset.instrument) ? 3 : 0);
    }

    // Verify exact High-G re-entrant Ukulele string ordering (top-to-bottom A4 E4 C4 G4)
    const highG = resolveTuning({ instrument: 'ukulele', tuningId: 'ukulele-high-g', capo: 0 });
    expect(highG.notesHighToLow).toEqual(['A4', 'E4', 'C4', 'G4']);
    expect(highG.midiHighToLow).toEqual([69, 64, 60, 67]);
    expect(highG.asciiLabelsHighToLow).toEqual(['A', 'E', 'C', 'G']);

    // Verify 7-string Guitar Standard (low B1 = 35) & Drop A (A1 = 33)
    const g7Std = resolveTuning({ instrument: 'guitar-7', tuningId: 'guitar7-standard', capo: 0 });
    expect(g7Std.stringCount).toBe(7);
    expect(g7Std.midiHighToLow[6]).toBe(35);
    const g7DropA = resolveTuning({ instrument: 'guitar-7', tuningId: 'guitar7-drop-a', capo: 0 });
    expect(g7DropA.midiHighToLow[6]).toBe(33);

    // Verify 5-string Bass Standard (low B0 = 23) & Drop A (A0 = 21)
    const b5Std = resolveTuning({ instrument: 'bass-5', tuningId: 'bass5-standard', capo: 0 });
    expect(b5Std.stringCount).toBe(5);
    expect(b5Std.midiHighToLow[4]).toBe(23);
    const b5DropA = resolveTuning({ instrument: 'bass-5', tuningId: 'bass5-drop-a', capo: 0 });
    expect(b5DropA.midiHighToLow[4]).toBe(21);
  });

  it('resolves Whipleash song metadata tuning, instrument, and capo cleanly across all fretted instruments', () => {
    expect(
      resolveTuningFromSongMetadata({ tuning: 'Drop D', instrument: 'Electric Guitar', capo: 2 }),
    ).toEqual({
      instrument: 'guitar-6',
      tuningId: 'guitar-drop-d',
      capo: 2,
    });

    expect(
      resolveTuningFromSongMetadata({ tuning: 'Drop A', instrument: '7-String Guitar', capo: 0 }),
    ).toEqual({
      instrument: 'guitar-7',
      tuningId: 'guitar7-drop-a',
      capo: 0,
    });

    expect(
      resolveTuningFromSongMetadata({ tuning: 'B Std', instrument: '5-String Bass', capo: 3 }),
    ).toEqual({
      instrument: 'bass-5',
      tuningId: 'bass5-standard',
      capo: 0,
    });

    expect(
      resolveTuningFromSongMetadata({ tuning: 'High-G', instrument: 'Ukulele', capo: 2 }),
    ).toEqual({
      instrument: 'ukulele',
      tuningId: 'ukulele-high-g',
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
