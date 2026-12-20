import {
  getDefaultTuningIdForInstrument,
  getTuningPreset,
  normalizeCustomTuning,
  type TranscribeInstrument,
  type TuningSelectionId,
} from './tunings';

export const AUDIO_TO_TAB_PREFS_KEY = 'whipleash:audioToTabPrefs';

export type TimingGrid = '1/8' | '1/16' | 'triplets';
export type GuitarToneMode = 'clean' | 'distorted';
export type RecordingMode = 'solo' | 'full-mix';

export interface AudioToTabPrefs {
  instrument: TranscribeInstrument;
  tuningId: TuningSelectionId;
  customTuning?: string[];
  timingGrid: TimingGrid;
  /** Default `false` = Clean Legato overlap trimming; `true` = preserve overlapping sustain ties. */
  letNotesRing: boolean;
  /** Default `'clean'` = clean/acoustic guitar routing; `'distorted'` routes to distorted guitar model. */
  guitarTone: GuitarToneMode;
  /** Default `'solo'` = direct solo recording; `'full-mix'` runs desktop stereo stem separation first. */
  recordingMode: RecordingMode;
  /** Selected desktop `Full mix` instruments (non-empty, canonical order `guitar-6` before `bass-4`). */
  fullMixInstruments: TranscribeInstrument[];
  /** Default `true` = show detected chord names above bars in Tab and Text views. */
  showChords: boolean;
  /** Default `true` = emit 2-voice treble/bass notation for fingerstyle guitar when overlapping. */
  twoVoiceGuitar: boolean;
}

const CANONICAL_INSTRUMENT_ORDER: readonly TranscribeInstrument[] = ['guitar-6', 'bass-4'] as const;

export const DEFAULT_AUDIO_TO_TAB_PREFS: Readonly<AudioToTabPrefs> = Object.freeze({
  instrument: 'guitar-6',
  tuningId: 'guitar-standard',
  timingGrid: '1/16',
  letNotesRing: false,
  guitarTone: 'clean',
  recordingMode: 'solo',
  fullMixInstruments: ['guitar-6'] as TranscribeInstrument[],
  showChords: true,
  twoVoiceGuitar: true,
});

function cloneDefaultPrefs(): AudioToTabPrefs {
  return {
    ...DEFAULT_AUDIO_TO_TAB_PREFS,
    fullMixInstruments: [...DEFAULT_AUDIO_TO_TAB_PREFS.fullMixInstruments],
  };
}

const VALID_INSTRUMENTS = new Set<TranscribeInstrument>(['guitar-6', 'bass-4']);
const VALID_TIMING_GRIDS = new Set<TimingGrid>(['1/8', '1/16', 'triplets']);
const VALID_GUITAR_TONES = new Set<GuitarToneMode>(['clean', 'distorted']);
const VALID_RECORDING_MODES = new Set<RecordingMode>(['solo', 'full-mix']);

/**
 * Normalizes a candidate list of desktop `Full mix` instruments into a non-empty,
 * deduplicated array in canonical order (`['guitar-6']`, `['bass-4']`, or `['guitar-6', 'bass-4']`).
 */
export function normalizeFullMixInstruments(
  raw: unknown,
  fallbackInstrument: TranscribeInstrument = DEFAULT_AUDIO_TO_TAB_PREFS.instrument,
): TranscribeInstrument[] {
  if (!Array.isArray(raw)) {
    return [fallbackInstrument];
  }
  const picked = new Set<TranscribeInstrument>();
  for (const item of raw) {
    if (typeof item === 'string' && VALID_INSTRUMENTS.has(item as TranscribeInstrument)) {
      picked.add(item as TranscribeInstrument);
    }
  }
  if (picked.size === 0) {
    return [fallbackInstrument];
  }
  return CANONICAL_INSTRUMENT_ORDER.filter((inst) => picked.has(inst));
}

/**
 * Multi-select toggle for desktop `Full mix` instruments with a strict min-1 invariant:
 * attempting to deselect the last remaining active instrument returns the selection unchanged.
 */
export function toggleFullMixInstrument(
  current: readonly TranscribeInstrument[],
  target: TranscribeInstrument,
): TranscribeInstrument[] {
  const normalized = normalizeFullMixInstruments(current);
  const hasTarget = normalized.includes(target);
  if (hasTarget) {
    if (normalized.length <= 1) {
      return normalized;
    }
    return normalized.filter((inst) => inst !== target);
  }
  return CANONICAL_INSTRUMENT_ORDER.filter((inst) => inst === target || normalized.includes(inst));
}

export interface SanitizeAudioToTabPrefsOptions {
  /** When `false` (e.g. mobile / iOS WebKit / non-isolated), forces `recordingMode` safely to `'solo'`. */
  allowFullMix?: boolean;
}

/**
 * Defensively validates any parsed JSON value into a strict, bounded `AudioToTabPrefs` shape.
 * Strips unknown keys and falls back cleanly on corrupted, partial, or mismatched values.
 */
export function sanitizeAudioToTabPrefs(
  raw: unknown,
  options?: SanitizeAudioToTabPrefsOptions,
): AudioToTabPrefs {
  const allowFullMix = options?.allowFullMix !== false;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return cloneDefaultPrefs();
  }

  const record = raw as Record<string, unknown>;

  const instrument: TranscribeInstrument =
    typeof record.instrument === 'string' &&
    VALID_INSTRUMENTS.has(record.instrument as TranscribeInstrument)
      ? (record.instrument as TranscribeInstrument)
      : DEFAULT_AUDIO_TO_TAB_PREFS.instrument;

  const timingGrid: TimingGrid =
    typeof record.timingGrid === 'string' &&
    VALID_TIMING_GRIDS.has(record.timingGrid as TimingGrid)
      ? (record.timingGrid as TimingGrid)
      : DEFAULT_AUDIO_TO_TAB_PREFS.timingGrid;

  const letNotesRing = record.letNotesRing === true;

  const guitarTone: GuitarToneMode =
    typeof record.guitarTone === 'string' &&
    VALID_GUITAR_TONES.has(record.guitarTone as GuitarToneMode)
      ? (record.guitarTone as GuitarToneMode)
      : DEFAULT_AUDIO_TO_TAB_PREFS.guitarTone;

  const parsedRecordingMode: RecordingMode =
    typeof record.recordingMode === 'string' &&
    VALID_RECORDING_MODES.has(record.recordingMode as RecordingMode)
      ? (record.recordingMode as RecordingMode)
      : DEFAULT_AUDIO_TO_TAB_PREFS.recordingMode;
  const recordingMode: RecordingMode = allowFullMix ? parsedRecordingMode : 'solo';

  const fullMixInstruments = normalizeFullMixInstruments(record.fullMixInstruments, instrument);

  const showChords = typeof record.showChords === 'boolean' ? record.showChords : true;
  const twoVoiceGuitar =
    typeof record.twoVoiceGuitar === 'boolean' ? record.twoVoiceGuitar : true;

  const rawTuningId = typeof record.tuningId === 'string' ? record.tuningId.trim() : '';

  if (rawTuningId === 'custom') {
    const rawCustom = Array.isArray(record.customTuning)
      ? record.customTuning.filter((v): v is string => typeof v === 'string')
      : undefined;
    const normalizedCustom = normalizeCustomTuning(rawCustom, instrument);
    if (normalizedCustom) {
      return {
        instrument,
        tuningId: 'custom',
        customTuning: normalizedCustom,
        timingGrid,
        letNotesRing,
        guitarTone,
        recordingMode,
        fullMixInstruments,
        showChords,
        twoVoiceGuitar,
      };
    }
    return {
      instrument,
      tuningId: getDefaultTuningIdForInstrument(instrument),
      timingGrid,
      letNotesRing,
      guitarTone,
      recordingMode,
      fullMixInstruments,
      showChords,
      twoVoiceGuitar,
    };
  }

  const preset = getTuningPreset(rawTuningId);
  if (preset && preset.instrument === instrument) {
    return {
      instrument,
      tuningId: preset.id,
      timingGrid,
      letNotesRing,
      guitarTone,
      recordingMode,
      fullMixInstruments,
      showChords,
      twoVoiceGuitar,
    };
  }

  return {
    instrument,
    tuningId: getDefaultTuningIdForInstrument(instrument),
    timingGrid,
    letNotesRing,
    guitarTone,
    recordingMode,
    fullMixInstruments,
    showChords,
    twoVoiceGuitar,
  };
}

export function readAudioToTabPrefs(
  storage?: Storage | null,
  options?: SanitizeAudioToTabPrefsOptions,
): AudioToTabPrefs {
  const target =
    storage !== undefined
      ? storage
      : typeof window !== 'undefined'
        ? window.localStorage
        : null;

  if (!target) {
    return cloneDefaultPrefs();
  }

  try {
    const raw = target.getItem(AUDIO_TO_TAB_PREFS_KEY);
    if (!raw || raw.length > 2048) {
      return cloneDefaultPrefs();
    }
    const parsed: unknown = JSON.parse(raw);
    return sanitizeAudioToTabPrefs(parsed, options);
  } catch {
    return cloneDefaultPrefs();
  }
}

export function writeAudioToTabPrefs(
  prefs: Partial<AudioToTabPrefs>,
  storage?: Storage | null,
): AudioToTabPrefs {
  const clean = sanitizeAudioToTabPrefs(prefs);
  const target =
    storage !== undefined
      ? storage
      : typeof window !== 'undefined'
        ? window.localStorage
        : null;

  if (target) {
    try {
      target.setItem(AUDIO_TO_TAB_PREFS_KEY, JSON.stringify(clean));
    } catch {
      // Ignore private-mode / quota errors cleanly
    }
  }

  return clean;
}
