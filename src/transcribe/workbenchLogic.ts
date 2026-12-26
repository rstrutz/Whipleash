import type { CommittedCleanupState } from './cleanupEngine';
import {
  getStepsPerBar,
  type DraftTabDocument,
  type HandPosition,
  type MeterId,
  type MusicalTranscribeSettings,
  type TempoMultiplier,
} from './draftDocument';
import {
  normalizeFullMixInstruments,
  normalizeFullMixStems,
  resolveFullMixTargets,
  type AudioToTabPrefs,
  type GuitarToneMode,
  type RecordingMode,
  type TimingGrid,
  type VocalClef,
} from './prefs';
import type { ExportInstrumentSuffix } from './exportDraft';
import {
  clampBpm,
  DEFAULT_FALLBACK_BPM,
  MAX_BPM,
  MIN_BPM,
} from './quantizer';
import {
  clampCapoForInstrument,
  getDefaultTuningIdForInstrument,
  getStemForInstrument,
  getTuningPreset,
  isBassInstrument,
  midiToNoteName,
  normalizeCustomTuning,
  parseTuningNoteToken,
  resolveTuning,
  supportsCapo,
  type BassFamilyVariant,
  type FullMixStemId,
  type GuitarFamilyVariant,
  type TranscribeInstrument,
  type TuningSelectionId,
} from './tunings';
import {
  formatTrimmerTime,
  LONG_SELECTION_TIP_SEC,
  roundToTenth,
} from './trimmerLogic';

export const SENSITIVITY_THRESHOLD_MIN = 0.15;
export const SENSITIVITY_THRESHOLD_MAX = 0.85;
export const ALPHATAB_LONG_SELECTION_DEBOUNCE_MS = 150;

const MIN_PLAYABLE_STRING_MIDI = 21; // A0
const MAX_PLAYABLE_STRING_MIDI = 84; // C6

/**
 * Converts confidence threshold (`0.85` = Fewer .. `0.15` = More) into an intuitive
 * `0..100` slider integer (`0` = Fewer notes, `50` = default, `100` = More notes).
 */
export function sensitivityThresholdToSlider(threshold: number): number {
  const clamped = Math.max(
    SENSITIVITY_THRESHOLD_MIN,
    Math.min(SENSITIVITY_THRESHOLD_MAX, Number.isFinite(threshold) ? threshold : 0.5),
  );
  const ratio =
    (SENSITIVITY_THRESHOLD_MAX - clamped) /
    (SENSITIVITY_THRESHOLD_MAX - SENSITIVITY_THRESHOLD_MIN);
  return Math.max(0, Math.min(100, Math.round(ratio * 100)));
}

/**
 * Converts `0..100` slider integer (`0` = Fewer .. `100` = More) into a confidence threshold
 * (`0.85` = strictest/fewest notes .. `0.15` = most sensitive/most notes).
 */
export function sliderToSensitivityThreshold(sliderValue: number): number {
  const clamped = Math.max(0, Math.min(100, Number.isFinite(sliderValue) ? sliderValue : 50));
  const raw =
    SENSITIVITY_THRESHOLD_MAX -
    (clamped / 100) * (SENSITIVITY_THRESHOLD_MAX - SENSITIVITY_THRESHOLD_MIN);
  return Math.round(raw * 1000) / 1000;
}

export function getEffectiveBpm(
  settings: Pick<MusicalTranscribeSettings, 'bpm' | 'tempoMultiplier'>,
  detectedBpm: number | null,
): number {
  const base =
    typeof settings.bpm === 'number' && Number.isFinite(settings.bpm) && settings.bpm > 0
      ? settings.bpm
      : detectedBpm && detectedBpm > 0
        ? detectedBpm
        : DEFAULT_FALLBACK_BPM;
  return clampBpm(base * settings.tempoMultiplier);
}

export function getStepsPerBeat(meter: MeterId, grid: TimingGrid): number {
  if (meter === '6/8' || meter === '12/8') {
    switch (grid) {
      case '1/8':
        return 3;
      case '1/16':
        return 6;
      case 'triplets':
        return 9;
    }
  }
  if (meter === '7/8') {
    switch (grid) {
      case '1/8':
        return 1;
      case '1/16':
        return 2;
      case 'triplets':
        return 3;
    }
  }
  switch (grid) {
    case '1/8':
      return 2;
    case '1/16':
      return 4;
    case 'triplets':
      return 3;
  }
}

export function clampBar1OffsetSteps(
  offsetSteps: number,
  meter: MeterId,
  grid: TimingGrid,
): number {
  const maxOffset = getStepsPerBar(meter, grid);
  const safe = Number.isFinite(offsetSteps) ? Math.trunc(offsetSteps) : 0;
  return Math.max(-maxOffset, Math.min(maxOffset, safe));
}

export interface ExtractPrefsExtraOptions {
  fullMixStems?: readonly FullMixStemId[];
  fullMixGuitarVariant?: GuitarFamilyVariant;
  fullMixBassVariant?: BassFamilyVariant;
}

export function extractPrefsFromSettings(
  settings: Pick<
    MusicalTranscribeSettings,
    | 'instrument'
    | 'tuningId'
    | 'customTuning'
    | 'timingGrid'
    | 'letNotesRing'
    | 'showChords'
    | 'twoVoiceGuitar'
    | 'vocalClef'
  >,
  guitarTone: GuitarToneMode = 'clean',
  recordingMode: RecordingMode = 'solo',
  fullMixInstruments?: readonly TranscribeInstrument[],
  extra?: ExtractPrefsExtraOptions,
): AudioToTabPrefs {
  const letNotesRing = settings.letNotesRing === true;
  const showChords = settings.showChords !== false;
  const twoVoiceGuitar = settings.twoVoiceGuitar !== false;
  const vocalClef: VocalClef = settings.vocalClef === 'treble-8vb' ? 'treble-8vb' : 'treble';
  const normalizedFullMix = normalizeFullMixInstruments(fullMixInstruments, settings.instrument);

  const derivedGuitarVariant: GuitarFamilyVariant =
    extra?.fullMixGuitarVariant ??
    (normalizedFullMix.find(
      (i): i is GuitarFamilyVariant => i === 'guitar-6' || i === 'guitar-7' || i === 'ukulele',
    ) ??
      (settings.instrument === 'guitar-7' || settings.instrument === 'ukulele'
        ? settings.instrument
        : 'guitar-6'));
  const derivedBassVariant: BassFamilyVariant =
    extra?.fullMixBassVariant ??
    (normalizedFullMix.find((i): i is BassFamilyVariant => i === 'bass-4' || i === 'bass-5') ??
      (settings.instrument === 'bass-5' ? 'bass-5' : 'bass-4'));
  const fullMixStems = extra?.fullMixStems
    ? normalizeFullMixStems(extra.fullMixStems)
    : normalizeFullMixStems(normalizedFullMix.map((i) => getStemForInstrument(i)));
  const finalFullMixInstruments = extra?.fullMixStems
    ? resolveFullMixTargets(fullMixStems, derivedGuitarVariant, derivedBassVariant)
    : normalizedFullMix;

  if (settings.tuningId === 'custom') {
    const normalized = normalizeCustomTuning(settings.customTuning, settings.instrument);
    if (normalized) {
      return {
        instrument: settings.instrument,
        tuningId: 'custom',
        customTuning: normalized,
        timingGrid: settings.timingGrid,
        letNotesRing,
        guitarTone,
        recordingMode,
        fullMixStems,
        fullMixGuitarVariant: derivedGuitarVariant,
        fullMixBassVariant: derivedBassVariant,
        fullMixInstruments: finalFullMixInstruments,
        showChords,
        twoVoiceGuitar,
        vocalClef,
      };
    }
  }

  return {
    instrument: settings.instrument,
    tuningId:
      settings.tuningId === 'custom'
        ? getDefaultTuningIdForInstrument(settings.instrument)
        : settings.tuningId,
    timingGrid: settings.timingGrid,
    letNotesRing,
    guitarTone,
    recordingMode,
    fullMixStems,
    fullMixGuitarVariant: derivedGuitarVariant,
    fullMixBassVariant: derivedBassVariant,
    fullMixInstruments: finalFullMixInstruments,
    showChords,
    twoVoiceGuitar,
    vocalClef,
  };
}

export function applyInstrumentChange(
  settings: MusicalTranscribeSettings,
  nextInstrument: TranscribeInstrument,
): MusicalTranscribeSettings {
  if (settings.instrument === nextInstrument) return settings;

  let nextTuningId: TuningSelectionId = getDefaultTuningIdForInstrument(nextInstrument);
  if (settings.tuningId === 'guitar-drop-d' && nextInstrument === 'bass-4') {
    nextTuningId = 'bass-drop-d';
  } else if (settings.tuningId === 'bass-drop-d' && nextInstrument === 'guitar-6') {
    nextTuningId = 'guitar-drop-d';
  } else if (settings.tuningId === 'guitar-eb-standard' && nextInstrument === 'bass-4') {
    nextTuningId = 'bass-eb-standard';
  } else if (settings.tuningId === 'bass-eb-standard' && nextInstrument === 'guitar-6') {
    nextTuningId = 'guitar-eb-standard';
  } else if (settings.tuningId === 'guitar7-drop-a' && nextInstrument === 'bass-5') {
    nextTuningId = 'bass5-drop-a';
  } else if (settings.tuningId === 'bass5-drop-a' && nextInstrument === 'guitar-7') {
    nextTuningId = 'guitar7-drop-a';
  }

  return {
    ...settings,
    instrument: nextInstrument,
    tuningId: nextTuningId,
    customTuning: undefined,
    capo: supportsCapo(nextInstrument) ? settings.capo : 0,
    useDetectedFingerings: false,
  };
}

export function applyTuningSelection(
  settings: MusicalTranscribeSettings,
  nextTuningId: TuningSelectionId,
): MusicalTranscribeSettings {
  if (nextTuningId === 'custom') {
    const existingValid = normalizeCustomTuning(settings.customTuning, settings.instrument);
    if (existingValid) {
      return {
        ...settings,
        tuningId: 'custom',
        customTuning: existingValid,
        useDetectedFingerings: false,
      };
    }
    const resolved = resolveTuning({
      instrument: settings.instrument,
      tuningId: settings.tuningId,
      customTuning: settings.customTuning,
      capo: settings.capo,
    });
    const seededLowToHigh = [...resolved.notesHighToLow].reverse();
    return {
      ...settings,
      tuningId: 'custom',
      customTuning: seededLowToHigh,
      useDetectedFingerings: false,
    };
  }

  const preset = getTuningPreset(nextTuningId);
  if (!preset || preset.instrument !== settings.instrument) {
    return {
      ...settings,
      tuningId: getDefaultTuningIdForInstrument(settings.instrument),
      customTuning: undefined,
      useDetectedFingerings: false,
    };
  }

  return {
    ...settings,
    tuningId: preset.id,
    customTuning: undefined,
    useDetectedFingerings: false,
  };
}

export function stepCustomTuningString(
  settings: MusicalTranscribeSettings,
  stringIndexLowToHigh: number,
  deltaSemitones: number,
): MusicalTranscribeSettings {
  const baseCustom =
    normalizeCustomTuning(settings.customTuning, settings.instrument) ??
    [
      ...resolveTuning({
        instrument: settings.instrument,
        tuningId: settings.tuningId,
        customTuning: settings.customTuning,
        capo: settings.capo,
      }).notesHighToLow,
    ].reverse();

  if (stringIndexLowToHigh < 0 || stringIndexLowToHigh >= baseCustom.length) {
    return settings;
  }

  const currentTok = parseTuningNoteToken(baseCustom[stringIndexLowToHigh]);
  if (!currentTok) return settings;

  const fallbackOctave = isBassInstrument(settings.instrument)
    ? 1
    : settings.instrument === 'ukulele'
      ? 4
      : 2;
  const currentOctave = currentTok.octave ?? fallbackOctave;
  const currentMidi = (currentOctave + 1) * 12 + currentTok.semitone;
  const nextMidi = Math.max(
    MIN_PLAYABLE_STRING_MIDI,
    Math.min(MAX_PLAYABLE_STRING_MIDI, currentMidi + Math.trunc(deltaSemitones)),
  );

  const nextCustom = [...baseCustom];
  nextCustom[stringIndexLowToHigh] = midiToNoteName(nextMidi);

  return {
    ...settings,
    tuningId: 'custom',
    customTuning: nextCustom,
    useDetectedFingerings: false,
  };
}

export function applyCapoChange(
  settings: MusicalTranscribeSettings,
  nextCapo: number,
): MusicalTranscribeSettings {
  return {
    ...settings,
    capo: clampCapoForInstrument(nextCapo, settings.instrument),
    useDetectedFingerings: false,
  };
}

export function applyHandPositionChange(
  settings: MusicalTranscribeSettings,
  handPosition: HandPosition,
): MusicalTranscribeSettings {
  return {
    ...settings,
    handPosition,
    useDetectedFingerings: false,
  };
}

export function applyRestoreDetectedFingerings(
  settings: MusicalTranscribeSettings,
): MusicalTranscribeSettings {
  if (
    settings.instrument !== 'guitar-6' ||
    settings.tuningId !== 'guitar-standard' ||
    settings.capo !== 0
  ) {
    return settings;
  }
  return {
    ...settings,
    useDetectedFingerings: true,
  };
}

export function applyShowChordsToggle(
  settings: MusicalTranscribeSettings,
  showChords: boolean,
): MusicalTranscribeSettings {
  return {
    ...settings,
    showChords,
  };
}

export function applyTwoVoiceGuitarToggle(
  settings: MusicalTranscribeSettings,
  twoVoiceGuitar: boolean,
): MusicalTranscribeSettings {
  return {
    ...settings,
    twoVoiceGuitar,
  };
}

export function applyVocalClefChange(
  settings: MusicalTranscribeSettings,
  vocalClef: VocalClef,
): MusicalTranscribeSettings {
  return {
    ...settings,
    vocalClef,
  };
}

export function applySensitivitySlider(
  settings: MusicalTranscribeSettings,
  sliderValue: number,
): MusicalTranscribeSettings {
  return {
    ...settings,
    sensitivity: sliderToSensitivityThreshold(sliderValue),
  };
}

export function applyTimingGridChange(
  settings: MusicalTranscribeSettings,
  timingGrid: TimingGrid,
): MusicalTranscribeSettings {
  return {
    ...settings,
    timingGrid,
    bar1OffsetSteps: clampBar1OffsetSteps(settings.bar1OffsetSteps, settings.meter, timingGrid),
  };
}

export function applyDirectBpmChange(
  settings: MusicalTranscribeSettings,
  nextBpm: number,
): MusicalTranscribeSettings {
  return {
    ...settings,
    bpm: clampBpm(nextBpm),
    tempoMultiplier: 1,
  };
}

/**
 * One-shot halve/double tempo action on active BPM (`30..300`) while keeping
 * `tempoMultiplier` (`0.5 | 1 | 2`) synchronized so `Follow tempo drift` scales
 * detected beat tracks cleanly.
 */
export function applyTempoHalfOrDouble(
  settings: MusicalTranscribeSettings,
  direction: 'half' | 'double',
  detectedBpm: number | null,
): MusicalTranscribeSettings {
  const currentEffective = getEffectiveBpm(settings, detectedBpm);
  const rawTarget = direction === 'half' ? currentEffective / 2 : currentEffective * 2;
  const targetEffective = clampBpm(rawTarget);

  let nextMultiplier: TempoMultiplier = settings.tempoMultiplier;
  if (direction === 'half') {
    nextMultiplier = settings.tempoMultiplier === 2 ? 1 : 0.5;
  } else {
    nextMultiplier = settings.tempoMultiplier === 0.5 ? 1 : 2;
  }

  let nextBaseBpm = targetEffective / nextMultiplier;
  if (nextBaseBpm < MIN_BPM || nextBaseBpm > MAX_BPM) {
    nextMultiplier = 1;
    nextBaseBpm = targetEffective;
  }

  return {
    ...settings,
    bpm: nextBaseBpm,
    tempoMultiplier: nextMultiplier,
  };
}

export function applyMeterChange(
  settings: MusicalTranscribeSettings,
  meter: MeterId,
): MusicalTranscribeSettings {
  return {
    ...settings,
    meter,
    bar1OffsetSteps: clampBar1OffsetSteps(settings.bar1OffsetSteps, meter, settings.timingGrid),
  };
}

export function applyTempoDriftToggle(
  settings: MusicalTranscribeSettings,
  followTempoDrift: boolean,
): MusicalTranscribeSettings {
  return {
    ...settings,
    followTempoDrift,
  };
}

export function applyLetNotesRingToggle(
  settings: MusicalTranscribeSettings,
  letNotesRing: boolean,
): MusicalTranscribeSettings {
  return {
    ...settings,
    letNotesRing,
  };
}

export function stepBar1Offset(
  settings: MusicalTranscribeSettings,
  deltaSteps: number,
): MusicalTranscribeSettings {
  return {
    ...settings,
    bar1OffsetSteps: clampBar1OffsetSteps(
      settings.bar1OffsetSteps + deltaSteps,
      settings.meter,
      settings.timingGrid,
    ),
  };
}

export function resetBar1Offset(
  settings: MusicalTranscribeSettings,
): MusicalTranscribeSettings {
  if (settings.bar1OffsetSteps === 0) return settings;
  return {
    ...settings,
    bar1OffsetSteps: 0,
  };
}

export function formatCompactTuningShort(
  draft: Pick<DraftTabDocument, 'tuningId' | 'tuningLabel'>,
): string {
  switch (draft.tuningId) {
    case 'guitar-standard':
    case 'bass-standard':
      return 'E Std';
    case 'guitar-eb-standard':
    case 'bass-eb-standard':
      return 'Eb Std';
    case 'guitar7-standard':
    case 'bass5-standard':
      return 'B Std';
    case 'guitar7-drop-a':
    case 'bass5-drop-a':
      return 'Drop A';
    case 'ukulele-high-g':
      return 'High-G';
    case 'ukulele-low-g':
      return 'Low-G';
    case 'ukulele-baritone':
      return 'Baritone';
    default:
      return draft.tuningLabel;
  }
}

export function formatTimingGridLabel(grid: TimingGrid): string {
  switch (grid) {
    case '1/8':
      return '1/8';
    case '1/16':
      return '1/16';
    case 'triplets':
      return 'Triplets';
  }
}

/**
 * Passive middot summary for the collapsed Mobile/Tablet `Adjust tab` tray:
 * e.g. `Guitar · E Std · 112 BPM · 1/16`, `Vocals · Treble · 112 BPM · 1/16`, or `Drums · 112 BPM · 1/16`.
 */
export function formatAdjustTabSummary(
  draft: Pick<
    DraftTabDocument,
    'instrument' | 'tuningId' | 'tuningLabel' | 'bpm' | 'timingGrid' | 'vocalClef'
  >,
): string {
  const inst = getTrackShortName(draft.instrument);
  const grid = formatTimingGridLabel(draft.timingGrid);
  if (draft.instrument === 'vocals') {
    const clefLabel = draft.vocalClef === 'treble-8vb' ? 'Treble 8vb' : 'Treble';
    return `${inst} · ${clefLabel} · ${draft.bpm} BPM · ${grid}`;
  }
  if (draft.instrument === 'drums' || draft.instrument === 'piano') {
    return `${inst} · ${draft.bpm} BPM · ${grid}`;
  }
  const tuning = formatCompactTuningShort(draft);
  return `${inst} · ${tuning} · ${draft.bpm} BPM · ${grid}`;
}

/**
 * Plain musician offset label for `Shift bar 1`:
 * e.g. `0 steps`, `+2 steps`, `-1 beat`, `+1 beat`.
 */
export function formatBar1OffsetLabel(
  offsetSteps: number,
  meter: MeterId,
  grid: TimingGrid,
): string {
  const safe = Number.isFinite(offsetSteps) ? Math.trunc(offsetSteps) : 0;
  if (safe === 0) return '0 steps';

  const sign = safe > 0 ? '+' : '-';
  const abs = Math.abs(safe);
  const perBeat = getStepsPerBeat(meter, grid);

  if (perBeat > 0 && abs % perBeat === 0) {
    const beats = abs / perBeat;
    return `${sign}${beats} ${beats === 1 ? 'beat' : 'beats'}`;
  }

  return `${sign}${abs} ${abs === 1 ? 'step' : 'steps'}`;
}

/**
 * Passive summary for the collapsed `Fine-tune timing` sub-drawer:
 * e.g. `112 BPM · 4/4 · Steady` or `112 BPM · 4/4 · +2 steps`.
 */
export function formatFineTuneTimingSummary(
  settings: Pick<MusicalTranscribeSettings, 'bar1OffsetSteps' | 'followTempoDrift' | 'meter' | 'timingGrid'>,
  draft: Pick<DraftTabDocument, 'bpm' | 'meter'>,
): string {
  const tail =
    settings.bar1OffsetSteps !== 0
      ? formatBar1OffsetLabel(settings.bar1OffsetSteps, settings.meter, settings.timingGrid)
      : settings.followTempoDrift
        ? 'Drift'
        : 'Steady';
  return `${draft.bpm} BPM · ${draft.meter} · ${tail}`;
}

/**
 * Compact hairline summary for the auto-collapsed Stage 3 Trimmer strip:
 * e.g. `Selection 0:12.0 to 0:42.0 · 30.0s`.
 */
export function formatCollapsedTrimSummary(startSec: number, endSec: number): string {
  const spanSec = Math.max(0, roundToTenth(endSec - startSec));
  const spanLabel = spanSec < 60 ? `${spanSec.toFixed(1)}s` : formatTrimmerTime(spanSec);
  return `Selection ${formatTrimmerTime(startSec)} to ${formatTrimmerTime(endSec)} · ${spanLabel}`;
}

/**
 * Returns `0 ms` for normal selections (`<= 2:00`) and `150 ms` for long selections (`> 2:00`)
 * so slider drags stay smooth without redundant score redraws.
 */
export function getNotationUpdateDebounceMs(selectionDurationSec: number): number {
  return selectionDurationSec > LONG_SELECTION_TIP_SEC ? ALPHATAB_LONG_SELECTION_DEBOUNCE_MS : 0;
}

export interface DebouncedTask<T> {
  schedule: (payload: T) => void;
  flush: () => void;
  cancel: () => void;
}

export function createDebouncedTask<T>(
  callback: (payload: T) => void,
  delayMs: number,
): DebouncedTask<T> {
  let timerId: ReturnType<typeof setTimeout> | null = null;
  let pending: { hasValue: true; value: T } | { hasValue: false } = { hasValue: false };

  const cancel = () => {
    if (timerId !== null) {
      clearTimeout(timerId);
      timerId = null;
    }
    pending = { hasValue: false };
  };

  const flush = () => {
    if (timerId !== null) {
      clearTimeout(timerId);
      timerId = null;
    }
    if (pending.hasValue) {
      const value = pending.value;
      pending = { hasValue: false };
      callback(value);
    }
  };

  const schedule = (payload: T) => {
    if (delayMs <= 0) {
      cancel();
      callback(payload);
      return;
    }
    pending = { hasValue: true, value: payload };
    if (timerId !== null) {
      clearTimeout(timerId);
    }
    timerId = setTimeout(() => {
      timerId = null;
      if (pending.hasValue) {
        const value = pending.value;
        pending = { hasValue: false };
        callback(value);
      }
    }, delayMs);
  };

  return { schedule, flush, cancel };
}

// ---------------------------------------------------------------------------
// Stage 3 Multi-Track Independent State Helpers (pure-TS, zero DOM coupling)
// ---------------------------------------------------------------------------

export interface Stage3TrackRuntimeState {
  settings: MusicalTranscribeSettings;
  committedCleanup: CommittedCleanupState | null;
  lastSavedRevision: number;
}

export interface Stage3MultiTrackState {
  trackOrder: TranscribeInstrument[];
  activeTrack: TranscribeInstrument;
  byInstrument: Partial<Record<TranscribeInstrument, Stage3TrackRuntimeState>>;
}

export function getTrackDisplayLabel(instrument: TranscribeInstrument): string {
  switch (instrument) {
    case 'guitar-6':
      return 'Guitar (6)';
    case 'guitar-7':
      return 'Guitar (7)';
    case 'bass-4':
      return 'Bass (4)';
    case 'bass-5':
      return 'Bass (5)';
    case 'ukulele':
      return 'Ukulele';
    case 'piano':
      return 'Piano';
    case 'drums':
      return 'Drums';
    case 'vocals':
      return 'Vocals';
  }
}

export function getTrackShortName(instrument: TranscribeInstrument): string {
  switch (instrument) {
    case 'guitar-6':
      return 'Guitar';
    case 'guitar-7':
      return 'Guitar (7)';
    case 'bass-4':
      return 'Bass';
    case 'bass-5':
      return 'Bass (5)';
    case 'ukulele':
      return 'Ukulele';
    case 'piano':
      return 'Piano';
    case 'drums':
      return 'Drums';
    case 'vocals':
      return 'Vocals';
  }
}

export function getInstrumentExportSuffix(instrument: TranscribeInstrument): ExportInstrumentSuffix {
  switch (instrument) {
    case 'guitar-6':
      return 'guitar';
    case 'guitar-7':
      return 'guitar-7';
    case 'bass-4':
      return 'bass';
    case 'bass-5':
      return 'bass-5';
    case 'ukulele':
      return 'ukulele';
    case 'piano':
      return 'piano';
    case 'drums':
      return 'drums';
    case 'vocals':
      return 'vocals';
  }
}

export function createInitialStage3TrackState(
  tracks: ReadonlyArray<{
    instrument: TranscribeInstrument;
    initialSettings: MusicalTranscribeSettings;
  }>,
): Stage3MultiTrackState {
  const trackOrder: TranscribeInstrument[] = [];
  const byInstrument: Partial<Record<TranscribeInstrument, Stage3TrackRuntimeState>> = {};

  for (const t of tracks) {
    if (!byInstrument[t.instrument]) {
      trackOrder.push(t.instrument);
      byInstrument[t.instrument] = {
        settings: t.initialSettings,
        committedCleanup: null,
        lastSavedRevision: 0,
      };
    }
  }

  return {
    trackOrder,
    activeTrack: trackOrder[0] ?? 'guitar-6',
    byInstrument,
  };
}

export function switchActiveStage3Track(
  state: Stage3MultiTrackState,
  nextInstrument: TranscribeInstrument,
): Stage3MultiTrackState {
  if (state.activeTrack === nextInstrument || !state.byInstrument[nextInstrument]) {
    return state;
  }
  return {
    ...state,
    activeTrack: nextInstrument,
  };
}

export function updateActiveStage3TrackSettings(
  state: Stage3MultiTrackState,
  nextSettings: MusicalTranscribeSettings,
  nonDestructive = false,
): Stage3MultiTrackState {
  const current = state.byInstrument[state.activeTrack];
  if (!current) return state;
  return {
    ...state,
    byInstrument: {
      ...state.byInstrument,
      [state.activeTrack]: {
        settings: nextSettings,
        committedCleanup: nonDestructive ? current.committedCleanup : null,
        lastSavedRevision: nonDestructive ? current.lastSavedRevision : 0,
      },
    },
  };
}

export function commitActiveStage3TrackCleanup(
  state: Stage3MultiTrackState,
  committed: CommittedCleanupState | null,
): Stage3MultiTrackState {
  const current = state.byInstrument[state.activeTrack];
  if (!current) return state;
  return {
    ...state,
    byInstrument: {
      ...state.byInstrument,
      [state.activeTrack]: {
        ...current,
        committedCleanup: committed,
      },
    },
  };
}

export function markStage3TracksSaved(
  state: Stage3MultiTrackState,
  instruments: readonly TranscribeInstrument[],
): Stage3MultiTrackState {
  let changed = false;
  const nextByInstrument = { ...state.byInstrument };
  for (const inst of instruments) {
    const entry = nextByInstrument[inst];
    if (entry && entry.committedCleanup && entry.lastSavedRevision !== entry.committedCleanup.revision) {
      nextByInstrument[inst] = {
        ...entry,
        lastSavedRevision: entry.committedCleanup.revision,
      };
      changed = true;
    }
  }
  return changed ? { ...state, byInstrument: nextByInstrument } : state;
}

export function aggregateStage3CleanupStatus(state: Stage3MultiTrackState): {
  editCount: number;
  hasUnsavedEdits: boolean;
} {
  let editCount = 0;
  let hasUnsavedEdits = false;
  for (const inst of state.trackOrder) {
    const entry = state.byInstrument[inst];
    if (!entry?.committedCleanup) continue;
    const count = entry.committedCleanup.editCount;
    editCount += count;
    if (count > 0 && entry.committedCleanup.revision !== entry.lastSavedRevision) {
      hasUnsavedEdits = true;
    }
  }
  return { editCount, hasUnsavedEdits };
}
