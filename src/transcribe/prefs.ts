import {
  ALL_FULL_MIX_STEMS,
  ALL_TRANSCRIBE_INSTRUMENTS,
  getDefaultTuningIdForInstrument,
  getStemForInstrument,
  getTuningPreset,
  isFrettedInstrument,
  normalizeCustomTuning,
  type BassFamilyVariant,
  type FullMixStemId,
  type GuitarFamilyVariant,
  type TranscribeInstrument,
  type TuningSelectionId,
} from './tunings';

export const AUDIO_TO_TAB_PREFS_KEY = 'whipleash:audioToTabPrefs';

export type TimingGrid = '1/8' | '1/16' | 'triplets';
export type GuitarToneMode = 'clean' | 'distorted';
export type RecordingMode = 'solo' | 'full-mix';
export type VocalClef = 'treble' | 'treble-8vb';
export type TranscribeDetailLevel = 'standard' | 'high-detail';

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
  /** Selected desktop `Full mix` stems (non-empty, canonical order `guitar`, `bass`, `piano`, `drums`, `vocals`). */
  fullMixStems: FullMixStemId[];
  /** Selected fretted variant when the Full-mix `guitar` stem is active (`6-string | 7-string | Ukulele`). */
  fullMixGuitarVariant: GuitarFamilyVariant;
  /** Selected fretted variant when the Full-mix `bass` stem is active (`4-string | 5-string`). */
  fullMixBassVariant: BassFamilyVariant;
  /** Derived concrete desktop `Full mix` target instruments in canonical stem order. */
  fullMixInstruments: TranscribeInstrument[];
  /** Default `true` = show detected chord names above bars in Tab and Text views. */
  showChords: boolean;
  /** Default `true` = emit 2-voice treble/bass notation for fingerstyle guitar when overlapping. */
  twoVoiceGuitar: boolean;
  /** Default `'treble'` = standard vocal Treble clef (`'treble-8vb'` = octave-down Treble 8vb). */
  vocalClef: VocalClef;
  /** Optional Engine V4 detail tier (`'standard'` default; `'high-detail'` gated to T3 in Phases 2.4-5 / 2.4-6). */
  detailLevel?: TranscribeDetailLevel;
}

export const DEFAULT_AUDIO_TO_TAB_PREFS: Readonly<AudioToTabPrefs> = Object.freeze({
  instrument: 'guitar-6',
  tuningId: 'guitar-standard',
  timingGrid: '1/16',
  letNotesRing: false,
  guitarTone: 'clean',
  recordingMode: 'solo',
  fullMixStems: ['guitar'] as FullMixStemId[],
  fullMixGuitarVariant: 'guitar-6',
  fullMixBassVariant: 'bass-4',
  fullMixInstruments: ['guitar-6'] as TranscribeInstrument[],
  showChords: true,
  twoVoiceGuitar: true,
  vocalClef: 'treble',
  detailLevel: 'standard',
});

function cloneDefaultPrefs(): AudioToTabPrefs {
  return {
    ...DEFAULT_AUDIO_TO_TAB_PREFS,
    fullMixStems: [...DEFAULT_AUDIO_TO_TAB_PREFS.fullMixStems],
    fullMixInstruments: [...DEFAULT_AUDIO_TO_TAB_PREFS.fullMixInstruments],
  };
}

const VALID_INSTRUMENTS = new Set<TranscribeInstrument>(ALL_TRANSCRIBE_INSTRUMENTS);
const VALID_STEMS = new Set<FullMixStemId>(ALL_FULL_MIX_STEMS);
const VALID_GUITAR_VARIANTS = new Set<GuitarFamilyVariant>(['guitar-6', 'guitar-7', 'ukulele']);
const VALID_BASS_VARIANTS = new Set<BassFamilyVariant>(['bass-4', 'bass-5']);
const VALID_TIMING_GRIDS = new Set<TimingGrid>(['1/8', '1/16', 'triplets']);
const VALID_GUITAR_TONES = new Set<GuitarToneMode>(['clean', 'distorted']);
const VALID_RECORDING_MODES = new Set<RecordingMode>(['solo', 'full-mix']);
const VALID_VOCAL_CLEFS = new Set<VocalClef>(['treble', 'treble-8vb']);
const VALID_DETAIL_LEVELS = new Set<TranscribeDetailLevel>(['standard', 'high-detail']);

export function resolveFullMixTargets(
  stems: readonly FullMixStemId[],
  guitarVariant: GuitarFamilyVariant,
  bassVariant: BassFamilyVariant,
): TranscribeInstrument[] {
  const safeStems = normalizeFullMixStems(stems);
  return safeStems.map((stem): TranscribeInstrument => {
    switch (stem) {
      case 'guitar':
        return guitarVariant;
      case 'bass':
        return bassVariant;
      case 'piano':
        return 'piano';
      case 'drums':
        return 'drums';
      case 'vocals':
        return 'vocals';
    }
  });
}

export function normalizeFullMixStems(
  raw: unknown,
  fallbackStem: FullMixStemId = 'guitar',
): FullMixStemId[] {
  if (!Array.isArray(raw)) {
    return [fallbackStem];
  }
  const picked = new Set<FullMixStemId>();
  for (const item of raw) {
    if (typeof item === 'string' && VALID_STEMS.has(item as FullMixStemId)) {
      picked.add(item as FullMixStemId);
    }
  }
  if (picked.size === 0) {
    return [fallbackStem];
  }
  return ALL_FULL_MIX_STEMS.filter((s) => picked.has(s));
}

/**
 * Multi-select toggle for desktop `Full mix` stems with a strict min-1 invariant:
 * attempting to deselect the last remaining active stem returns the selection unchanged.
 */
export function toggleFullMixStem(
  current: readonly FullMixStemId[],
  target: FullMixStemId,
): FullMixStemId[] {
  const normalized = normalizeFullMixStems(current);
  const hasTarget = normalized.includes(target);
  if (hasTarget) {
    if (normalized.length <= 1) {
      return normalized;
    }
    return normalized.filter((s) => s !== target);
  }
  return ALL_FULL_MIX_STEMS.filter((s) => s === target || normalized.includes(s));
}

/**
 * Normalizes a candidate list of desktop `Full mix` instruments into a non-empty,
 * deduplicated array in canonical stem order (`guitar*`, `bass*`, `piano`, `drums`, `vocals`),
 * keeping at most one guitar-family variant and one bass-family variant.
 */
export function normalizeFullMixInstruments(
  raw: unknown,
  fallbackInstrument: TranscribeInstrument = DEFAULT_AUDIO_TO_TAB_PREFS.instrument,
): TranscribeInstrument[] {
  if (!Array.isArray(raw)) {
    return [fallbackInstrument];
  }
  const byStem = new Map<FullMixStemId, TranscribeInstrument>();
  for (const item of raw) {
    if (typeof item === 'string' && VALID_INSTRUMENTS.has(item as TranscribeInstrument)) {
      const inst = item as TranscribeInstrument;
      const stem = getStemForInstrument(inst);
      if (!byStem.has(stem)) {
        byStem.set(stem, inst);
      }
    }
  }
  if (byStem.size === 0) {
    return [fallbackInstrument];
  }
  return ALL_FULL_MIX_STEMS.filter((stem) => byStem.has(stem)).map((stem) => byStem.get(stem)!);
}

/**
 * Backwards-compatible multi-select toggle for concrete Full-mix instrument lists with min-1 guard.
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
  const targetStem = getStemForInstrument(target);
  const withoutSameStem = normalized.filter((inst) => getStemForInstrument(inst) !== targetStem);
  return normalizeFullMixInstruments([...withoutSameStem, target], target);
}

export interface SanitizeAudioToTabPrefsOptions {
  /** When `false` (e.g. mobile / iOS WebKit / non-isolated), forces `recordingMode` safely to `'solo'`. */
  allowFullMix?: boolean;
}

/**
 * Defensively validates any parsed JSON value into a strict, bounded `AudioToTabPrefs` shape.
 * Seamlessly migrates existing v2.2 `whipleash:audioToTabPrefs` payloads (preserving `fullMixInstruments`,
 * tuning, tone, timing, chord, and voice preferences) while stripping unknown keys.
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

  // Migrate v2.2 `fullMixInstruments` cleanly when v2.3 `fullMixStems` is absent
  const legacyInstruments = Array.isArray(record.fullMixInstruments)
    ? normalizeFullMixInstruments(record.fullMixInstruments, instrument)
    : null;

  let fullMixGuitarVariant: GuitarFamilyVariant =
    typeof record.fullMixGuitarVariant === 'string' &&
    VALID_GUITAR_VARIANTS.has(record.fullMixGuitarVariant as GuitarFamilyVariant)
      ? (record.fullMixGuitarVariant as GuitarFamilyVariant)
      : VALID_GUITAR_VARIANTS.has(instrument as GuitarFamilyVariant)
        ? (instrument as GuitarFamilyVariant)
        : DEFAULT_AUDIO_TO_TAB_PREFS.fullMixGuitarVariant;

  let fullMixBassVariant: BassFamilyVariant =
    typeof record.fullMixBassVariant === 'string' &&
    VALID_BASS_VARIANTS.has(record.fullMixBassVariant as BassFamilyVariant)
      ? (record.fullMixBassVariant as BassFamilyVariant)
      : VALID_BASS_VARIANTS.has(instrument as BassFamilyVariant)
        ? (instrument as BassFamilyVariant)
        : DEFAULT_AUDIO_TO_TAB_PREFS.fullMixBassVariant;

  if (legacyInstruments && !Array.isArray(record.fullMixStems)) {
    const legacyGuitar = legacyInstruments.find((inst) =>
      VALID_GUITAR_VARIANTS.has(inst as GuitarFamilyVariant),
    );
    const legacyBass = legacyInstruments.find((inst) =>
      VALID_BASS_VARIANTS.has(inst as BassFamilyVariant),
    );
    if (legacyGuitar && typeof record.fullMixGuitarVariant !== 'string') {
      fullMixGuitarVariant = legacyGuitar as GuitarFamilyVariant;
    }
    if (legacyBass && typeof record.fullMixBassVariant !== 'string') {
      fullMixBassVariant = legacyBass as BassFamilyVariant;
    }
  }

  const fallbackStem = getStemForInstrument(instrument);
  const fullMixStems: FullMixStemId[] = Array.isArray(record.fullMixStems)
    ? normalizeFullMixStems(record.fullMixStems, fallbackStem)
    : legacyInstruments
      ? normalizeFullMixStems(
          legacyInstruments.map((inst) => getStemForInstrument(inst)),
          fallbackStem,
        )
      : [fallbackStem];

  const fullMixInstruments = resolveFullMixTargets(
    fullMixStems,
    fullMixGuitarVariant,
    fullMixBassVariant,
  );

  const showChords = typeof record.showChords === 'boolean' ? record.showChords : true;
  const twoVoiceGuitar =
    typeof record.twoVoiceGuitar === 'boolean' ? record.twoVoiceGuitar : true;
  const vocalClef: VocalClef =
    typeof record.vocalClef === 'string' && VALID_VOCAL_CLEFS.has(record.vocalClef as VocalClef)
      ? (record.vocalClef as VocalClef)
      : DEFAULT_AUDIO_TO_TAB_PREFS.vocalClef;
  const detailLevel: TranscribeDetailLevel =
    typeof record.detailLevel === 'string' &&
    VALID_DETAIL_LEVELS.has(record.detailLevel as TranscribeDetailLevel)
      ? (record.detailLevel as TranscribeDetailLevel)
      : 'standard';

  const rawTuningId = typeof record.tuningId === 'string' ? record.tuningId.trim() : '';

  const baseResult: Omit<AudioToTabPrefs, 'tuningId' | 'customTuning'> = {
    instrument,
    timingGrid,
    letNotesRing,
    guitarTone,
    recordingMode,
    fullMixStems,
    fullMixGuitarVariant,
    fullMixBassVariant,
    fullMixInstruments,
    showChords,
    twoVoiceGuitar,
    vocalClef,
    detailLevel,
  };

  if (rawTuningId === 'custom' && isFrettedInstrument(instrument)) {
    const rawCustom = Array.isArray(record.customTuning)
      ? record.customTuning.filter((v): v is string => typeof v === 'string')
      : undefined;
    const normalizedCustom = normalizeCustomTuning(rawCustom, instrument);
    if (normalizedCustom) {
      return {
        ...baseResult,
        tuningId: 'custom',
        customTuning: normalizedCustom,
      };
    }
    return {
      ...baseResult,
      tuningId: getDefaultTuningIdForInstrument(instrument),
    };
  }

  const preset = getTuningPreset(rawTuningId);
  if (preset && preset.instrument === instrument) {
    return {
      ...baseResult,
      tuningId: preset.id,
    };
  }

  return {
    ...baseResult,
    tuningId: getDefaultTuningIdForInstrument(instrument),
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
