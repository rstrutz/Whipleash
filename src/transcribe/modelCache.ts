import {
  getTranscribeOfflineMessage,
  getTranscribeStorageSpaceMessage,
} from './messages';
import type { DesktopSeparatorTier } from './deviceTier';
import {
  requestBestEffortPersistentStorage,
  type HardwareCapabilityTier,
} from './hwCapability';
import {
  OpfsIntegrityError,
  ensureExternalDataShardsCached,
  isOpfsWeightEntryCached,
  loadOpfsExternalDataForSession,
  readStoredOpfsBlob,
  streamVerifiedWeightToOpfsOrFallback,
  type OpfsExternalDataSpec,
  type OrtExternalDataBinding,
} from './opfsWeightStore';
import type { GuitarToneMode, RecordingMode, TranscribeDetailLevel } from './prefs';
import {
  TRANSCRIBE_CACHE_NAME,
  TRANSCRIBE_CACHE_PREFIX,
  TRANSCRIBE_OPFS_DIR_NAME,
  TRANSCRIBE_OPFS_FALLBACK_CACHE_NAME,
  clearTranscriptionToolsStorage,
  getTranscriptionToolsStorageStats,
  type TranscriptionStorageEnv,
} from './transcriptionStorage';
import {
  getStemForInstrument,
  isBassInstrument,
  isHarmonicInstrument,
  isInstrumentImplemented,
  type TranscribeInstrument,
  type TuningSelectionId,
} from './tunings';

export {
  TRANSCRIBE_CACHE_NAME,
  TRANSCRIBE_CACHE_PREFIX,
  TRANSCRIBE_OPFS_DIR_NAME,
  TRANSCRIBE_OPFS_FALLBACK_CACHE_NAME,
};
export const TRANSCRIBE_MODEL_MANIFEST_VERSION = 4;
export const TRANSCRIBE_MODEL_MANIFEST_FILENAME = 'manifest-v4.json';
export const TRANSCRIBE_MODEL_MANIFEST_V3_FILENAME = 'manifest-v3.json';
const HEAVY_MODEL_PERSIST_THRESHOLD_BYTES = 40 * 1024 * 1024; // 40 MiB

export const DEFAULT_TRANSCRIBE_MODELS_URL = 'https://models.whipleash.app';

export const TRANSCRIBE_LOCAL_BASE = '/transcribe-models';
export const ORT_WASM_MJS_URL = `${TRANSCRIBE_LOCAL_BASE}/ort/ort.wasm.min.mjs`;
export const ORT_WASM_GLUE_URL = `${TRANSCRIBE_LOCAL_BASE}/ort/ort-wasm-simd-threaded.mjs`;
export const ORT_WEBGPU_MJS_URL = `${TRANSCRIBE_LOCAL_BASE}/ort/ort.webgpu.min.mjs`;
export const ORT_WEBGPU_GLUE_URL = `${TRANSCRIBE_LOCAL_BASE}/ort/ort-wasm-simd-threaded.jsep.mjs`;

export type InferenceBackendTier = 'wasm' | 'webgpu';
export type ModelSizeTier = 'desktop' | 'mobile';

export type StemModelAssetId =
  | 'stem_bs_roformer_6s'
  | 'stem_htdemucs_6s'
  | 'stem_scnet_base'
  | 'stem_scnet_xl';

export type ActiveStemTarget = 'guitar' | 'bass' | 'piano' | 'drums' | 'vocals';

/** Retired remote asset paths evicted automatically from `whipleash-transcribe-v2` on upgrade. */
export const RETIRED_REMOTE_ASSET_PATHS: ReadonlySet<string> = new Set([
  'models/v2/htdemucs_6s_fp16weights.onnx',
]);

export const GAME_VOCAL_ASSET_IDS = [
  'game_encoder',
  'game_segmenter',
  'game_estimator',
  'game_dur2bd',
  'game_bd2dur',
  'game_config',
] as const;

export const TRANSKUN_ASSET_IDS = [
  'transkun_model',
  'transkun_heads',
  'transkun_freq2mels',
  'transkun_windows',
] as const;

export const PM2S_ENGRAVING_ASSET_IDS = [
  'pm2s_hand',
  'pm2s_timesig',
  'pm2s_key',
] as const;

export const PM2S_ALL_ASSET_IDS = [
  'pm2s_hand',
  'pm2s_timesig',
  'pm2s_key',
  'pm2s_beat',
] as const;

export const LARSNET_DRUM_SUBSTEM_ASSET_IDS = [
  'larsnet_kick',
  'larsnet_snare',
  'larsnet_toms',
  'larsnet_hihat',
  'larsnet_cymbals',
] as const;

export const MUSCRIPTOR_SMALL_ASSET_IDS = [
  'muscriptor_small_cond',
  'muscriptor_small',
] as const;

export const MUSCRIPTOR_MEDIUM_ASSET_IDS = [
  'muscriptor_medium_cond',
  'muscriptor_medium',
] as const;

export const T3_HIGH_DETAIL_ASSET_IDS = [
  ...LARSNET_DRUM_SUBSTEM_ASSET_IDS,
  'stem_scnet_xl',
  ...MUSCRIPTOR_MEDIUM_ASSET_IDS,
] as const;

export type ModelAssetId =
  | 'guitab_e25'
  | 'guitab_e24'
  | 'chord_model'
  | 'chords_lvc'
  | 'chords_lvc_vocab'
  | 'guitab_dsp'
  | 'beat_this_final0'
  | 'beat_this_small0'
  | 'cqt156'
  | 'okarina_l'
  | 'okarina_m'
  | 'logmel'
  | 'game_encoder'
  | 'game_segmenter'
  | 'game_estimator'
  | 'game_dur2bd'
  | 'game_bd2dur'
  | 'game_config'
  | 'swift_f0'
  | 'adtof_drums'
  | 'larsnet_kick'
  | 'larsnet_snare'
  | 'larsnet_toms'
  | 'larsnet_hihat'
  | 'larsnet_cymbals'
  | 'dereverb_mbr'
  | 'muscriptor_small_cond'
  | 'muscriptor_small'
  | 'muscriptor_medium_cond'
  | 'muscriptor_medium'
  | 'transkun_model'
  | 'transkun_heads'
  | 'transkun_freq2mels'
  | 'transkun_windows'
  | 'pm2s_hand'
  | 'pm2s_timesig'
  | 'pm2s_key'
  | 'pm2s_beat'
  | 'ort_wasm_bin'
  | 'ort_webgpu_bin'
  | StemModelAssetId;

/** Accurate byte-size fallbacks used strictly when offline before manifest-v4.json is cached. */
export const FALLBACK_ASSET_SIZES_BYTES: Readonly<Record<ModelAssetId, number>> = Object.freeze({
  guitab_e25: 21_085_721,
  guitab_e24: 9_504_911,
  chord_model: 552_555,
  chords_lvc: 9_449_912,
  chords_lvc_vocab: 9_659,
  guitab_dsp: 73_699,
  beat_this_final0: 22_065_540,
  beat_this_small0: 3_783_954,
  cqt156: 17_479_436,
  okarina_l: 13_141_883,
  okarina_m: 2_896_039,
  logmel: 4_467_499,
  game_encoder: 10_805_372,
  game_segmenter: 20_906_659,
  game_estimator: 19_335_163,
  game_dur2bd: 2_632,
  game_bd2dur: 4_569,
  game_config: 198,
  swift_f0: 135_090,
  adtof_drums: 2_171_762,
  larsnet_kick: 19_679_241,
  larsnet_snare: 19_679_241,
  larsnet_toms: 19_679_241,
  larsnet_hihat: 19_679_241,
  larsnet_cymbals: 19_679_241,
  dereverb_mbr: 248_457_830,
  muscriptor_small_cond: 8_939_685,
  muscriptor_small: 200_568_210,
  muscriptor_medium_cond: 11_926_695,
  muscriptor_medium: 607_309_701,
  transkun_model: 53_391_226,
  transkun_heads: 3_422_740,
  transkun_freq2mels: 1_876_884,
  transkun_windows: 98_304,
  pm2s_hand: 20_989_208,
  pm2s_timesig: 1_354_204,
  pm2s_key: 20_999_600,
  pm2s_beat: 37_802_062,
  ort_wasm_bin: 14_848_852,
  ort_webgpu_bin: 29_520_971,
  stem_bs_roformer_6s: 352_778_874,
  stem_htdemucs_6s: 55_845_005,
  stem_scnet_base: 22_608_133,
  stem_scnet_xl: 109_426_145,
});

const STORAGE_QUOTA_HEADROOM_BYTES = 20 * 1024 * 1024; // 20 MiB safety margin

export interface TranscribeManifestFileEntry {
  path: string;
  sizeBytes: number;
  sha256: string;
  license: string;
  source?: string;
  /** Optional sharded external-data specification (`<= 100 MB` per shard) stored in OPFS. */
  externalData?: OpfsExternalDataSpec;
  /** Optional explicit storage target (`'opfs'` stores in `whipleash-transcribe-opfs-v4` with Cache Storage fallback). */
  storage?: 'cache' | 'opfs';
}

export interface OkarinaThresholdSet {
  vocal: [number, number];
  bass: [number, number];
  other: [number, number];
}

export interface OkarinaModelThresholds {
  f8: OkarinaThresholdSet;
  f16: OkarinaThresholdSet;
  off: OkarinaThresholdSet;
}

export interface TranscribeModelManifest {
  version: number;
  ortVersion: string;
  generatedAt?: string;
  files: Partial<Record<ModelAssetId, TranscribeManifestFileEntry>>;
  okarinaThresholds?: Partial<Record<'okarina_l' | 'okarina_m', OkarinaModelThresholds>>;
}

export interface TranscriptionRouteInput {
  instrument: TranscribeInstrument;
  tuningId: TuningSelectionId;
  customTuning?: readonly string[];
  guitarTone: GuitarToneMode;
  modelTier: ModelSizeTier;
  recordingMode?: RecordingMode;
  /** Desktop separator tier (`'high-gpu'` -> BS-RoFormer-SW 6-stem, `'standard'` -> HTDemucs-6s FP16). */
  separatorTier?: DesktopSeparatorTier;
  /** Optional multi-instrument target list for single-pass Full-mix extraction. */
  targets?: readonly TranscribeInstrument[];
  /** When true (tight browser quota or low-memory fallback), routes Desktop vocals to lightweight SwiftF0. */
  forceSwiftF0?: boolean;
  /** When true (tight browser quota fallback), skips PM2S symbolic engraving models in favor of pure-TS C4/BeatThis/Krumhansl. */
  skipPm2s?: boolean;
  /** Engine V4 hardware capability tier (`T0`–`T3`) for T2/T3 drum & De-Reverb routing. */
  hardwareTier?: HardwareCapabilityTier;
  /** Engine V4 detail tier (`'standard'` default; `'high-detail'` gated strictly to T3 Desktop). */
  detailLevel?: TranscribeDetailLevel;
  /** True when the verified WebGPU adapter supports `shader-f16` and passed the FP16 sanity micro-probe. */
  hasShaderF16?: boolean;
  /** Optional list of already-demoted model keys from `whipleash:hwCapabilityCache`. */
  demotedModels?: readonly string[];
}

export interface TranscriptionRoute {
  noteEngine: 'guitab' | 'okarina' | 'transkun' | 'game' | 'swift_f0' | 'adtof';
  noteModelId:
    | 'guitab_e25'
    | 'guitab_e24'
    | 'okarina_l'
    | 'okarina_m'
    | 'transkun_model'
    | 'game_encoder'
    | 'swift_f0'
    | 'adtof_drums';
  okarinaPart?: 'bass' | 'other';
  beatModelId: 'beat_this_final0' | 'beat_this_small0';
  modelTier: ModelSizeTier;
  instrument: TranscribeInstrument;
  guitarTone: GuitarToneMode;
  tuningId: TuningSelectionId;
  customTuning?: readonly string[];
  recordingMode: RecordingMode;
  stemModelId?: StemModelAssetId;
  fallbackStemModelId?: StemModelAssetId;
  stemTarget?: ActiveStemTarget;
  stemTargets?: readonly ActiveStemTarget[];
  targets?: readonly TranscribeInstrument[];
  /** When true (tight browser quota fallback), skips downloading `chords_lvc` (~9.45 MB). */
  skipChordsLvc?: boolean;
  /** When true (tight browser quota / low-memory fallback), uses SwiftF0 instead of GAME 1.0 Small for vocals. */
  forceSwiftF0?: boolean;
  /** When true (tight browser quota fallback), skips optional PM2S symbolic engraving models (~43–81 MB). */
  skipPm2s?: boolean;
  /** Optional lightweight fallback vocal engine for Desktop GAME runs. */
  fallbackVocalEngine?: 'swift_f0';
  /** Engine V4 hardware capability tier (`T0`–`T3`). */
  hardwareTier?: HardwareCapabilityTier;
  /** Engine V4 effective detail level (`'high-detail'` strictly on T3 Desktop). */
  detailLevel?: TranscribeDetailLevel;
  /** Dedicated transient-faithful drum separator (`stem_scnet_xl`) run sequentially after 6-stem harmonic separation when both Guitar/Piano and Drums are selected on T2/T3. */
  drumStemModelId?: 'stem_scnet_xl';
  /** True on T3 High detail when LarsNet 5-stem drum sub-stems should refine drum hits. */
  useLarsNetSubStems?: boolean;
  /** True on T2/T3 Desktop WebGPU so invisible auto-gated De-Reverb may run on wet recordings. */
  allowAutoDeReverb?: boolean;
  /** Optional MuScriptor FP16 full-mix hybrid fusion model (`muscriptor_small` on T2 / `muscriptor_medium` on T3 High detail). */
  muscriptorModelId?: 'muscriptor_small' | 'muscriptor_medium';
}

export interface CacheDownloadProgress {
  loadedBytes: number;
  totalBytes: number;
  percent: number;
  missingBytes: number;
  hasUncachedStem?: boolean;
}

export interface CachedModelsStorageStats {
  totalBytes: number;
  fileCount: number;
}

export class TranscribeOfflineError extends Error {
  readonly missingBytes: number;

  constructor(message = getTranscribeOfflineMessage(), missingBytes = 0) {
    super(message);
    this.name = 'TranscribeOfflineError';
    this.missingBytes = missingBytes;
  }
}

export class TranscribeStorageSpaceError extends Error {
  readonly requiredBytes: number;

  constructor(requiredBytes: number, message = getTranscribeStorageSpaceMessage(requiredBytes)) {
    super(message);
    this.name = 'TranscribeStorageSpaceError';
    this.requiredBytes = requiredBytes;
  }
}

export class TranscribeIntegrityError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TranscribeIntegrityError';
  }
}

export function getTranscribeModelsBaseUrl(override?: string): string {
  const envUrl =
    override ??
    (typeof import.meta !== 'undefined' &&
    typeof import.meta.env === 'object' &&
    typeof import.meta.env.VITE_TRANSCRIBE_MODELS_URL === 'string'
      ? import.meta.env.VITE_TRANSCRIBE_MODELS_URL
      : '');
  const trimmed = envUrl.trim().replace(/\/+$/, '');
  return trimmed || DEFAULT_TRANSCRIBE_MODELS_URL;
}

export function getTranscribeManifestUrl(baseUrl = getTranscribeModelsBaseUrl()): string {
  return `${baseUrl.replace(/\/+$/, '')}/${TRANSCRIBE_MODEL_MANIFEST_FILENAME}`;
}

export function getTranscribeManifestV3Url(baseUrl = getTranscribeModelsBaseUrl()): string {
  return `${baseUrl.replace(/\/+$/, '')}/${TRANSCRIBE_MODEL_MANIFEST_V3_FILENAME}`;
}

export function resolveRemoteAssetUrl(
  manifest: TranscribeModelManifest,
  assetId: ModelAssetId,
  baseUrl = getTranscribeModelsBaseUrl(),
): string {
  const entry = manifest.files[assetId];
  if (!entry || typeof entry.path !== 'string' || !entry.path.trim()) {
    throw new Error(`Manifest is missing required asset "${assetId}"`);
  }
  const cleanPath = entry.path.replace(/^\/+/, '');
  return `${baseUrl.replace(/\/+$/, '')}/${cleanPath}`;
}

/**
 * Deterministic Engine V3b model router:
 * - Clean / Acoustic Standard 6-String Guitar -> Guitab E25 (Desktop) / E24 (Mobile)
 * - 7-String Guitar, 4-String Bass, 5-String Bass, Ukulele, Distorted Guitar, or Non-Standard Tunings
 *   -> Okarina L (Desktop) / M (Mobile) + cqt156
 * - Drums -> ADTOF Drums (`adtof_drums.onnx`, 44.1 kHz, calibrated per-class + hi-hat decay)
 * - Vocals -> GAME 1.0 Small (Desktop primary w/ SwiftF0 fallback) / SwiftF0 (Mobile/iOS & tight-quota)
 * - Beats & Downbeats -> Beat This! final0 (Desktop) / small0 (Mobile) + logmel
 * - Chords -> `chords_lvc.onnx` (~9.45 MB MIT) once per pass on original mix / solo harmonic clip (skipped for Drums-only)
 * - Full-mix Stem Routing:
 *   - Any subset of `{Bass, Drums, Vocals}` stays on fast 22.6 MB SCNet Base (WASM SIMD, 1 pass).
 *   - Any selection including `Guitar` (6-string, 7-string, or Ukulele) runs the 6-stem separator
 *     (`bs_roformer_sw` WebGPU primary w/ `htdemucs_6s` fallback) ONCE and extracts all selected stems together.
 */
export function resolveTranscriptionRoute(input: TranscriptionRouteInput): TranscriptionRoute {
  const beatModelId: 'beat_this_final0' | 'beat_this_small0' =
    input.modelTier === 'desktop' ? 'beat_this_final0' : 'beat_this_small0';

  const recordingMode: RecordingMode =
    input.modelTier === 'desktop' && input.recordingMode === 'full-mix' ? 'full-mix' : 'solo';

  const safeFallbackInst: TranscribeInstrument = isInstrumentImplemented(input.instrument)
    ? input.instrument
    : 'guitar-6';

  const rawTargets =
    input.targets && input.targets.length > 0 ? Array.from(new Set(input.targets)) : [safeFallbackInst];
  const implementedTargets = rawTargets.filter((inst) => isInstrumentImplemented(inst));

  // Canonical order: guitar -> bass -> piano -> drums -> vocals (max 1 per stem family)
  const guitarTarget = implementedTargets.find((inst) => getStemForInstrument(inst) === 'guitar');
  const bassTarget = implementedTargets.find((inst) => getStemForInstrument(inst) === 'bass');
  const pianoTarget = implementedTargets.find((inst) => inst === 'piano');
  const drumsTarget = implementedTargets.find((inst) => inst === 'drums');
  const vocalsTarget = implementedTargets.find((inst) => inst === 'vocals');

  const normalizedTargets: TranscribeInstrument[] = [
    ...(guitarTarget ? [guitarTarget] : []),
    ...(bassTarget ? [bassTarget] : []),
    ...(pianoTarget ? [pianoTarget] : []),
    ...(drumsTarget ? [drumsTarget] : []),
    ...(vocalsTarget ? [vocalsTarget] : []),
  ];
  const primaryInstrument: TranscribeInstrument =
    normalizedTargets.length > 0 ? normalizedTargets[0] : safeFallbackInst;

  const selectedStemTargets: ActiveStemTarget[] = [];
  for (const inst of normalizedTargets.length > 0 ? normalizedTargets : [primaryInstrument]) {
    const stem = getStemForInstrument(inst);
    if (
      (stem === 'guitar' ||
        stem === 'bass' ||
        stem === 'piano' ||
        stem === 'drums' ||
        stem === 'vocals') &&
      !selectedStemTargets.includes(stem)
    ) {
      selectedStemTargets.push(stem);
    }
  }
  const primaryStemTarget: ActiveStemTarget = selectedStemTargets[0] ?? 'guitar';

  const hasGuitarFamily = selectedStemTargets.includes('guitar');
  const hasPianoStem = selectedStemTargets.includes('piano');
  const hasDrumsStem = selectedStemTargets.includes('drums');
  const wantsSixStem = recordingMode === 'full-mix' && (hasGuitarFamily || hasPianoStem);
  const preferHighGpu6Stem = input.separatorTier === 'high-gpu';
  const demoted = new Set(input.demotedModels ?? []);
  const hardwareTier: HardwareCapabilityTier =
    input.hardwareTier ?? (input.modelTier === 'mobile' ? 'T0' : 'T1');
  const isT2OrT3 = hardwareTier === 'T2' || hardwareTier === 'T3';
  const scnetXlAllowed =
    isT2OrT3 && !demoted.has('*') && !demoted.has('stem_scnet_xl');
  const effectiveDetailLevel: TranscribeDetailLevel =
    hardwareTier === 'T3' &&
    input.detailLevel === 'high-detail' &&
    !demoted.has('*') &&
    !demoted.has('t3_high_detail')
      ? 'high-detail'
      : 'standard';
  const useLarsNetSubStems = effectiveDetailLevel === 'high-detail' && hasDrumsStem;
  const allowAutoDeReverb =
    isT2OrT3 && !demoted.has('*') && !demoted.has('dereverb_mbr');
  const hasMuscriptorHarmonic =
    hasGuitarFamily || hasPianoStem || selectedStemTargets.includes('bass');
  const hasMuscriptorVocal = selectedStemTargets.includes('vocals');
  const t3HasShaderF16 = hardwareTier === 'T3' && input.hasShaderF16 !== false;
  const t2HasShaderF16 = isT2OrT3 && input.hasShaderF16 === true;
  const muscriptorModelId: 'muscriptor_small' | 'muscriptor_medium' | undefined =
    recordingMode !== 'full-mix' || demoted.has('*')
      ? undefined
      : effectiveDetailLevel === 'high-detail' &&
          t3HasShaderF16 &&
          (hasMuscriptorHarmonic || hasMuscriptorVocal) &&
          !demoted.has('muscriptor_medium')
        ? 'muscriptor_medium'
        : t2HasShaderF16 && hasMuscriptorHarmonic && !demoted.has('muscriptor_small')
          ? 'muscriptor_small'
          : undefined;

  const stemFields: Pick<
    TranscriptionRoute,
    'stemModelId' | 'fallbackStemModelId' | 'drumStemModelId' | 'stemTarget' | 'stemTargets'
  > =
    recordingMode === 'full-mix'
      ? wantsSixStem
        ? {
            stemModelId: preferHighGpu6Stem ? 'stem_bs_roformer_6s' : 'stem_htdemucs_6s',
            ...(preferHighGpu6Stem ? { fallbackStemModelId: 'stem_htdemucs_6s' } : {}),
            ...(hasDrumsStem && scnetXlAllowed ? { drumStemModelId: 'stem_scnet_xl' as const } : {}),
            stemTarget: primaryStemTarget,
            stemTargets: selectedStemTargets,
          }
        : hasDrumsStem && scnetXlAllowed
          ? {
              stemModelId: 'stem_scnet_xl',
              fallbackStemModelId: 'stem_scnet_base',
              stemTarget: primaryStemTarget,
              stemTargets: selectedStemTargets,
            }
          : {
              stemModelId: 'stem_scnet_base',
              stemTarget: primaryStemTarget,
              stemTargets: selectedStemTargets,
            }
      : {};

  const v4Fields: Pick<
    TranscriptionRoute,
    'hardwareTier' | 'detailLevel' | 'useLarsNetSubStems' | 'allowAutoDeReverb' | 'muscriptorModelId'
  > = {
    ...(input.hardwareTier ? { hardwareTier } : {}),
    ...(effectiveDetailLevel === 'high-detail' ? { detailLevel: 'high-detail' as const } : {}),
    ...(useLarsNetSubStems ? { useLarsNetSubStems: true } : {}),
    ...(allowAutoDeReverb ? { allowAutoDeReverb: true } : {}),
    ...(muscriptorModelId ? { muscriptorModelId } : {}),
  };

  const targetField = normalizedTargets.length > 1 ? { targets: normalizedTargets } : {};
  const customTuningField =
    input.tuningId === 'custom' && input.customTuning && input.customTuning.length > 0
      ? { customTuning: input.customTuning }
      : {};
  const forceSwiftField = input.forceSwiftF0 ? { forceSwiftF0: true } : {};
  const skipPm2sField = input.skipPm2s ? { skipPm2s: true } : {};

  if (primaryInstrument === 'piano') {
    return {
      noteEngine: 'transkun',
      noteModelId: 'transkun_model',
      beatModelId,
      modelTier: input.modelTier,
      instrument: primaryInstrument,
      guitarTone: input.guitarTone,
      tuningId: input.tuningId,
      recordingMode,
      ...stemFields,
      ...v4Fields,
      ...targetField,
      ...forceSwiftField,
      ...skipPm2sField,
    };
  }

  if (primaryInstrument === 'drums') {
    const hasHarmonic = normalizedTargets.some((t) => t !== 'drums');
    return {
      noteEngine: 'adtof',
      noteModelId: 'adtof_drums',
      beatModelId,
      modelTier: input.modelTier,
      instrument: primaryInstrument,
      guitarTone: input.guitarTone,
      tuningId: input.tuningId,
      recordingMode,
      ...(!hasHarmonic ? { skipChordsLvc: true } : {}),
      ...stemFields,
      ...v4Fields,
      ...targetField,
      ...forceSwiftField,
      ...skipPm2sField,
    };
  }

  if (primaryInstrument === 'vocals') {
    const useGame = input.modelTier === 'desktop' && !input.forceSwiftF0;
    return {
      noteEngine: useGame ? 'game' : 'swift_f0',
      noteModelId: useGame ? 'game_encoder' : 'swift_f0',
      ...(useGame ? { fallbackVocalEngine: 'swift_f0' as const } : {}),
      beatModelId,
      modelTier: input.modelTier,
      instrument: primaryInstrument,
      guitarTone: input.guitarTone,
      tuningId: input.tuningId,
      recordingMode,
      ...stemFields,
      ...v4Fields,
      ...targetField,
      ...forceSwiftField,
      ...skipPm2sField,
    };
  }

  const isCleanStandardGuitar =
    primaryInstrument === 'guitar-6' &&
    input.tuningId === 'guitar-standard' &&
    input.guitarTone === 'clean';

  if (isCleanStandardGuitar) {
    return {
      noteEngine: 'guitab',
      noteModelId: input.modelTier === 'desktop' ? 'guitab_e25' : 'guitab_e24',
      beatModelId,
      modelTier: input.modelTier,
      instrument: primaryInstrument,
      guitarTone: input.guitarTone,
      tuningId: input.tuningId,
      ...customTuningField,
      recordingMode,
      ...stemFields,
      ...v4Fields,
      ...targetField,
      ...forceSwiftField,
      ...skipPm2sField,
    };
  }

  return {
    noteEngine: 'okarina',
    noteModelId: input.modelTier === 'desktop' ? 'okarina_l' : 'okarina_m',
    okarinaPart: isBassInstrument(primaryInstrument) ? 'bass' : 'other',
    beatModelId,
    modelTier: input.modelTier,
    instrument: primaryInstrument,
    guitarTone: input.guitarTone,
    tuningId: input.tuningId,
    ...customTuningField,
    recordingMode,
    ...stemFields,
    ...v4Fields,
    ...targetField,
    ...forceSwiftField,
    ...skipPm2sField,
  };
}

/**
 * Exact set of R2 asset IDs required for one `(route, backendTier)` transcription run.
 * Guarantees each device downloads strictly ONE ORT WASM binary (never both) and ONLY
 * the note/beat/stem/chord/symbolic weights needed for the active instrument(s), tone, tuning, recording mode, and tier.
 */
export function getRequiredModelAssetIds(
  route: TranscriptionRoute,
  tier: InferenceBackendTier,
): ModelAssetId[] {
  const ids: ModelAssetId[] = [];
  const pushUnique = (id: ModelAssetId) => {
    if (!ids.includes(id)) ids.push(id);
  };

  const allTargets = route.targets && route.targets.length > 0 ? route.targets : [route.instrument];
  const usesSoloPm2sBeatOnly =
    route.recordingMode === 'solo' &&
    allTargets.length === 1 &&
    allTargets[0] === 'piano' &&
    !route.skipPm2s;

  if (route.stemModelId) {
    pushUnique(route.stemModelId);
  }
  if (route.drumStemModelId) {
    pushUnique(route.drumStemModelId);
  }
  if (route.muscriptorModelId === 'muscriptor_medium') {
    for (const mid of MUSCRIPTOR_MEDIUM_ASSET_IDS) {
      pushUnique(mid);
    }
  } else if (route.muscriptorModelId === 'muscriptor_small') {
    for (const mid of MUSCRIPTOR_SMALL_ASSET_IDS) {
      pushUnique(mid);
    }
  }
  pushUnique(tier === 'webgpu' ? 'ort_webgpu_bin' : 'ort_wasm_bin');
  if (!usesSoloPm2sBeatOnly) {
    pushUnique('logmel');
    pushUnique(route.beatModelId);
  }

  for (const inst of allTargets) {
    if (inst === 'piano') {
      for (const tid of TRANSKUN_ASSET_IDS) {
        pushUnique(tid);
      }
      if (!route.skipPm2s) {
        for (const pid of PM2S_ENGRAVING_ASSET_IDS) {
          pushUnique(pid);
        }
        // Solo Piano uses symbolic `pm2s-beat`; Full-mix Piano stays bar-locked to original-mix Beat This!
        if (route.recordingMode === 'solo') {
          pushUnique('pm2s_beat');
        }
      }
      continue;
    }
    if (inst === 'drums') {
      pushUnique('adtof_drums');
      if (route.useLarsNetSubStems) {
        for (const lid of LARSNET_DRUM_SUBSTEM_ASSET_IDS) {
          pushUnique(lid);
        }
      }
      continue;
    }
    if (inst === 'vocals') {
      if (route.modelTier === 'desktop' && !route.forceSwiftF0) {
        for (const gid of GAME_VOCAL_ASSET_IDS) {
          pushUnique(gid);
        }
      } else {
        pushUnique('swift_f0');
      }
      continue;
    }
    const isCleanStdGtr =
      inst === 'guitar-6' &&
      route.guitarTone === 'clean' &&
      (inst !== route.instrument || route.tuningId === 'guitar-standard');
    if (isCleanStdGtr) {
      pushUnique(route.modelTier === 'desktop' ? 'guitab_e25' : 'guitab_e24');
      pushUnique('guitab_dsp');
    } else {
      pushUnique('cqt156');
      pushUnique(route.modelTier === 'desktop' ? 'okarina_l' : 'okarina_m');
    }
  }

  const wantsHarmonicChords = allTargets.some((inst) => isHarmonicInstrument(inst));
  if (wantsHarmonicChords && !route.skipChordsLvc) {
    pushUnique('chords_lvc');
    pushUnique('chords_lvc_vocab');
  }

  return ids;
}

export function getRequiredLocalOrtGlueUrls(tier: InferenceBackendTier): string[] {
  return tier === 'webgpu'
    ? [ORT_WEBGPU_MJS_URL, ORT_WEBGPU_GLUE_URL]
    : [ORT_WASM_MJS_URL, ORT_WASM_GLUE_URL];
}

function normalizeLocalRuntimeUrls(extraRuntimeUrls: readonly string[]): string[] {
  const out: string[] = [];
  for (const raw of extraRuntimeUrls) {
    try {
      const parsed = new URL(
        raw,
        typeof location !== 'undefined' ? location.origin : 'https://whipleash.app',
      );
      if (parsed.pathname.startsWith(`${TRANSCRIBE_LOCAL_BASE}/`)) {
        const rel = parsed.pathname;
        if (!out.includes(rel)) {
          out.push(rel);
        }
      }
    } catch {
      // Ignore non-URL strings
    }
  }
  return out;
}

function getCacheStorage(): CacheStorage | null {
  if (typeof caches === 'undefined') return null;
  return caches;
}

function isAbortError(err: unknown): boolean {
  return (
    (err instanceof DOMException && err.name === 'AbortError') ||
    (err instanceof Error && err.name === 'AbortError')
  );
}

function createAbortError(): Error {
  if (typeof DOMException !== 'undefined') {
    return new DOMException('Aborted', 'AbortError');
  }
  const err = new Error('Aborted');
  err.name = 'AbortError';
  return err;
}

function getContentTypeForUrl(url: string): string {
  if (url.endsWith('.wasm')) return 'application/wasm';
  if (url.endsWith('.mjs') || url.endsWith('.js')) return 'application/javascript; charset=utf-8';
  if (url.endsWith('.json')) return 'application/json; charset=utf-8';
  return 'application/octet-stream';
}

function isValidManifest(parsed: unknown): parsed is TranscribeModelManifest {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return false;
  const m = parsed as Partial<TranscribeModelManifest>;
  return (
    (m.version === TRANSCRIBE_MODEL_MANIFEST_VERSION || m.version === 3) &&
    typeof m.ortVersion === 'string' &&
    Boolean(m.files) &&
    typeof m.files === 'object'
  );
}

function getEntryTotalBytes(id: ModelAssetId, entry?: TranscribeManifestFileEntry): number {
  if (!entry) return FALLBACK_ASSET_SIZES_BYTES[id] ?? 0;
  const baseBytes = entry.sizeBytes > 0 ? entry.sizeBytes : (FALLBACK_ASSET_SIZES_BYTES[id] ?? 0);
  const externalBytes = entry.externalData?.totalSizeBytes ?? 0;
  return baseBytes + externalBytes;
}

export async function computeBufferSha256Hex(buffer: ArrayBuffer | Uint8Array): Promise<string> {
  const view =
    buffer instanceof Uint8Array
      ? buffer.byteOffset === 0 && buffer.byteLength === buffer.buffer.byteLength
        ? buffer
        : buffer.slice()
      : new Uint8Array(buffer);
  const digest = await crypto.subtle.digest('SHA-256', view as BufferSource);
  const bytes = new Uint8Array(digest);
  let hex = '';
  for (let i = 0; i < bytes.length; i += 1) {
    hex += bytes[i].toString(16).padStart(2, '0');
  }
  return hex;
}

function manifestContainsRetiredAsset(manifest: TranscribeModelManifest): boolean {
  for (const entry of Object.values(manifest.files)) {
    if (!entry || typeof entry.path !== 'string') continue;
    const clean = entry.path.replace(/^\/+/, '');
    if (RETIRED_REMOTE_ASSET_PATHS.has(clean)) {
      return true;
    }
  }
  return false;
}

/**
 * Deletes retired remote model keys from `whipleash-transcribe-v2` without touching
 * healthy cached checkpoints (`guitab_*`, `okarina_*`, `beat_this_*`, `scnet_base`, ORT WASM).
 */
export async function evictRetiredManifestAssets(
  cache: Cache,
  manifest: TranscribeModelManifest | null,
  baseUrl = getTranscribeModelsBaseUrl(),
): Promise<number> {
  const cleanBase = baseUrl.replace(/\/+$/, '');
  const manifestUrl = getTranscribeManifestUrl(cleanBase);
  const manifestV3Url = getTranscribeManifestV3Url(cleanBase);
  const activeUrls = new Set<string>([manifestUrl, manifestV3Url]);

  if (manifest) {
    for (const entry of Object.values(manifest.files)) {
      if (!entry || typeof entry.path !== 'string') continue;
      const cleanPath = entry.path.replace(/^\/+/, '');
      if (RETIRED_REMOTE_ASSET_PATHS.has(cleanPath)) continue;
      activeUrls.add(`${cleanBase}/${cleanPath}`);
      if (entry.externalData?.shards) {
        for (const shard of entry.externalData.shards) {
          activeUrls.add(`${cleanBase}/${shard.path.replace(/^\/+/, '')}`);
        }
      }
    }
  }

  let evicted = 0;
  try {
    const keys = await cache.keys();
    for (const req of keys) {
      const url = typeof req === 'string' ? req : req.url;
      if (!url.startsWith(`${cleanBase}/`)) continue;
      const relPath = url.slice(cleanBase.length + 1);
      const isExplicitlyRetired = RETIRED_REMOTE_ASSET_PATHS.has(relPath);
      const isOrphanedFromFreshManifest = Boolean(manifest && !activeUrls.has(url));
      if (isExplicitlyRetired || isOrphanedFromFreshManifest) {
        const deleted = await cache.delete(req, { ignoreVary: true });
        if (deleted) evicted += 1;
      }
    }
  } catch {
    // Non-fatal in restricted CacheStorage environments
  }
  return evicted;
}

/**
 * Evicts legacy `whipleash-transcribe-v1` caches and retired remote weights without wiping
 * healthy v2 weights inside `whipleash-transcribe-v2` when upgrading to Engine V3 (`manifest-v3.json`).
 */
export async function evictStaleTranscribeCaches(
  cacheStorage: CacheStorage | null = getCacheStorage(),
  baseUrl = getTranscribeModelsBaseUrl(),
): Promise<void> {
  if (!cacheStorage) return;

  try {
    const names = await cacheStorage.keys();
    for (const name of names) {
      if (
        name.startsWith(TRANSCRIBE_CACHE_PREFIX) &&
        name !== TRANSCRIBE_CACHE_NAME &&
        name !== TRANSCRIBE_OPFS_FALLBACK_CACHE_NAME
      ) {
        await cacheStorage.delete(name);
      }
    }

    const cache = await cacheStorage.open(TRANSCRIBE_CACHE_NAME);
    const manifestUrls = [getTranscribeManifestUrl(baseUrl), getTranscribeManifestV3Url(baseUrl)];
    let sawValidManifest = false;

    for (const manifestUrl of manifestUrls) {
      const cachedManifestRes = await cache.match(manifestUrl, { ignoreVary: true });
      if (!cachedManifestRes || !cachedManifestRes.ok) continue;
      try {
        const parsed: unknown = await cachedManifestRes.clone().json();
        if (!isValidManifest(parsed)) {
          await cacheStorage.delete(TRANSCRIBE_CACHE_NAME);
          return;
        }
        sawValidManifest = true;
        if (manifestContainsRetiredAsset(parsed)) {
          await cache.delete(manifestUrl, { ignoreVary: true });
        }
      } catch {
        await cache.delete(manifestUrl, { ignoreVary: true });
      }
    }

    if (!sawValidManifest) {
      // Preserve healthy cached v2/v3 weights unless only an invalid manifest existed
      const keys = await cache.keys();
      if (keys.length === 0) {
        await cacheStorage.delete(TRANSCRIBE_CACHE_NAME);
        return;
      }
    }
    await evictRetiredManifestAssets(cache, null, baseUrl);
  } catch {
    // Non-fatal in restricted storage environments
  }
}

export async function readCachedManifest(
  cacheStorage: CacheStorage | null = getCacheStorage(),
  baseUrl = getTranscribeModelsBaseUrl(),
): Promise<TranscribeModelManifest | null> {
  if (!cacheStorage) return null;
  try {
    const cache = await cacheStorage.open(TRANSCRIBE_CACHE_NAME);
    for (const url of [getTranscribeManifestUrl(baseUrl), getTranscribeManifestV3Url(baseUrl)]) {
      const hit = await cache.match(url, { ignoreVary: true });
      if (!hit || !hit.ok) continue;
      const parsed: unknown = await hit.clone().json();
      if (isValidManifest(parsed)) return parsed;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Zero-network cache inspection for a specific `(route, backendTier)` pair.
 * Returns whether every required R2 asset + local ORT glue is cached and the exact
 * uncached byte total (for dynamic honest rounded-MB copy before downloads begin).
 */
async function isManifestEntryFullyCached(options: {
  manifest: TranscribeModelManifest;
  id: ModelAssetId;
  baseUrl: string;
  cache: Cache | null;
  storageEnv?: TranscriptionStorageEnv;
}): Promise<{ cached: boolean; missingBytes: number }> {
  const { manifest, id, baseUrl, cache, storageEnv } = options;
  const entry = manifest.files[id];
  if (!entry) {
    return { cached: false, missingBytes: FALLBACK_ASSET_SIZES_BYTES[id] ?? 0 };
  }

  let missingBytes = 0;

  if (entry.storage === 'opfs') {
    const ok = await isOpfsWeightEntryCached({
      remotePath: entry.path,
      expectedSha256: entry.sha256,
      baseUrl,
      env: storageEnv,
    });
    if (!ok) {
      missingBytes += entry.sizeBytes > 0 ? entry.sizeBytes : (FALLBACK_ASSET_SIZES_BYTES[id] ?? 0);
    }
  } else {
    const remoteUrl = resolveRemoteAssetUrl(manifest, id, baseUrl);
    const hit = cache ? await cache.match(remoteUrl, { ignoreVary: true }) : undefined;
    if (!hit || !hit.ok) {
      missingBytes += entry.sizeBytes > 0 ? entry.sizeBytes : (FALLBACK_ASSET_SIZES_BYTES[id] ?? 0);
    }
  }

  if (entry.externalData?.shards && entry.externalData.shards.length > 0) {
    for (const shard of entry.externalData.shards) {
      const shardOk = await isOpfsWeightEntryCached({
        remotePath: shard.path,
        expectedSha256: shard.sha256,
        baseUrl,
        env: storageEnv,
      });
      if (!shardOk) {
        missingBytes += shard.sizeBytes;
      }
    }
  }

  return { cached: missingBytes === 0, missingBytes };
}

/**
 * Zero-network check verifying whether all T3 High-detail assets (`LarsNet` 5-stem sub-stems
 * and `SCNet-XL`) are already cached locally in OPFS or Cache Storage, so Stage 2 hides the
 * uncached size helper line automatically once downloaded.
 */
export async function areT3HighDetailAssetsCached(options?: {
  baseUrl?: string;
  cacheStorage?: CacheStorage | null;
  storageEnv?: TranscriptionStorageEnv;
}): Promise<boolean> {
  const baseUrl = options?.baseUrl ?? getTranscribeModelsBaseUrl();
  const cacheStorage = options?.cacheStorage !== undefined ? options.cacheStorage : getCacheStorage();
  const storageEnv: TranscriptionStorageEnv = options?.storageEnv ?? { cacheStorage };
  if (!cacheStorage) return false;
  try {
    const manifest = await readCachedManifest(cacheStorage, baseUrl);
    if (!manifest) return false;
    const cache = await cacheStorage.open(TRANSCRIBE_CACHE_NAME);
    let checkedAny = false;
    for (const id of T3_HIGH_DETAIL_ASSET_IDS) {
      if (!manifest.files[id]) return false;
      checkedAny = true;
      const status = await isManifestEntryFullyCached({
        manifest,
        id,
        baseUrl,
        cache,
        storageEnv,
      });
      if (!status.cached) return false;
    }
    return checkedAny;
  } catch {
    return false;
  }
}

export async function inspectRouteCacheState(options: {
  route: TranscriptionRoute;
  tier: InferenceBackendTier;
  extraRuntimeUrls?: readonly string[];
  baseUrl?: string;
  cacheStorage?: CacheStorage | null;
  storageEnv?: TranscriptionStorageEnv;
}): Promise<{
  allCached: boolean;
  missingAssetIds: ModelAssetId[];
  missingLocalUrls: string[];
  missingBytes: number;
  hasUncachedStem: boolean;
  manifest: TranscribeModelManifest | null;
}> {
  const { route, tier, extraRuntimeUrls = [] } = options;
  const baseUrl = options.baseUrl ?? getTranscribeModelsBaseUrl();
  const cacheStorage = options.cacheStorage !== undefined ? options.cacheStorage : getCacheStorage();
  const storageEnv: TranscriptionStorageEnv = options.storageEnv ?? { cacheStorage };

  const requiredIds = getRequiredModelAssetIds(route, tier);
  const requiredLocalUrls = [
    ...getRequiredLocalOrtGlueUrls(tier),
    ...normalizeLocalRuntimeUrls(extraRuntimeUrls),
  ];

  const fallbackTotalBytes = requiredIds.reduce(
    (sum, id) => sum + (FALLBACK_ASSET_SIZES_BYTES[id] ?? 0),
    0,
  );
  const routeHasStem = Boolean(route.stemModelId);

  if (!cacheStorage) {
    return {
      allCached: false,
      missingAssetIds: requiredIds,
      missingLocalUrls: requiredLocalUrls,
      missingBytes: fallbackTotalBytes,
      hasUncachedStem: routeHasStem,
      manifest: null,
    };
  }

  try {
    const cache = await cacheStorage.open(TRANSCRIBE_CACHE_NAME);
    const manifest = await readCachedManifest(cacheStorage, baseUrl);

    const missingLocalUrls: string[] = [];
    for (const localUrl of requiredLocalUrls) {
      const hit = await cache.match(localUrl, { ignoreVary: true });
      if (!hit || !hit.ok) {
        missingLocalUrls.push(localUrl);
      }
    }

    if (!manifest) {
      return {
        allCached: false,
        missingAssetIds: requiredIds,
        missingLocalUrls,
        missingBytes: fallbackTotalBytes,
        hasUncachedStem: routeHasStem,
        manifest: null,
      };
    }

    const missingAssetIds: ModelAssetId[] = [];
    let missingBytes = 0;
    for (const id of requiredIds) {
      const check = await isManifestEntryFullyCached({
        manifest,
        id,
        baseUrl,
        cache,
        storageEnv,
      });
      if (!check.cached) {
        missingAssetIds.push(id);
        missingBytes += check.missingBytes > 0 ? check.missingBytes : getEntryTotalBytes(id, manifest.files[id]);
      }
    }

    return {
      allCached: missingAssetIds.length === 0 && missingLocalUrls.length === 0,
      missingAssetIds,
      missingLocalUrls,
      missingBytes,
      hasUncachedStem: Boolean(route.stemModelId && missingAssetIds.includes(route.stemModelId)),
      manifest,
    };
  } catch {
    return {
      allCached: false,
      missingAssetIds: requiredIds,
      missingLocalUrls: requiredLocalUrls,
      missingBytes: fallbackTotalBytes,
      hasUncachedStem: routeHasStem,
      manifest: null,
    };
  }
}

export async function checkStorageQuotaForDownload(
  requiredBytes: number,
  estimateFn?: () => Promise<StorageEstimate>,
): Promise<void> {
  if (!Number.isFinite(requiredBytes) || requiredBytes <= 0) return;
  const estimator =
    estimateFn ??
    (typeof navigator !== 'undefined' &&
    navigator.storage &&
    typeof navigator.storage.estimate === 'function'
      ? () => navigator.storage.estimate()
      : null);

  if (!estimator) return;

  let estimate: StorageEstimate;
  try {
    estimate = await estimator();
  } catch {
    // Ignore storage estimate permission quirks; allow download to attempt
    return;
  }

  const quota = estimate.quota;
  const usage = estimate.usage ?? 0;
  if (typeof quota !== 'number' || !Number.isFinite(quota) || quota <= 0) {
    return;
  }
  const available = Math.max(0, quota - (Number.isFinite(usage) ? usage : 0));
  if (available < requiredBytes + STORAGE_QUOTA_HEADROOM_BYTES) {
    throw new TranscribeStorageSpaceError(requiredBytes);
  }
}

async function fetchBufferWithProgress(
  url: string,
  options: {
    cors: boolean;
    signal?: AbortSignal;
    onChunk: (deltaBytes: number) => void;
    fetchImpl?: typeof fetch;
  },
): Promise<{ buffer: ArrayBuffer; contentType: string }> {
  const fetcher = options.fetchImpl ?? fetch;
  const res = await fetcher(url, {
    mode: options.cors ? 'cors' : 'same-origin',
    credentials: 'omit',
    signal: options.signal,
    cache: 'default',
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} while fetching ${url}`);
  }

  const contentType = res.headers.get('content-type') || getContentTypeForUrl(url);

  if (!res.body || typeof res.body.getReader !== 'function') {
    const buffer = await res.arrayBuffer();
    options.onChunk(buffer.byteLength);
    return { buffer, contentType };
  }

  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let received = 0;

  while (true) {
    if (options.signal?.aborted) {
      try {
        await reader.cancel();
      } catch {
        // Ignore reader cancel errors
      }
      throw createAbortError();
    }
    const { done, value } = await reader.read();
    if (done) break;
    if (value && value.byteLength > 0) {
      chunks.push(value);
      received += value.byteLength;
      options.onChunk(value.byteLength);
    }
  }

  const merged = new Uint8Array(received);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }

  return { buffer: merged.buffer, contentType };
}

export function downgradeRouteToFallbackStem(
  route: TranscriptionRoute,
): TranscriptionRoute | null {
  if (!route.fallbackStemModelId || route.stemModelId === route.fallbackStemModelId) {
    return null;
  }
  return {
    ...route,
    stemModelId: route.fallbackStemModelId,
    fallbackStemModelId: undefined,
  };
}

export function downgradeRouteToSwiftF0(route: TranscriptionRoute): TranscriptionRoute | null {
  if (route.forceSwiftF0 || route.modelTier !== 'desktop') return null;
  const allTargets = route.targets && route.targets.length > 0 ? route.targets : [route.instrument];
  if (!allTargets.includes('vocals')) return null;
  return {
    ...route,
    forceSwiftF0: true,
    fallbackVocalEngine: undefined,
    ...(route.instrument === 'vocals'
      ? { noteEngine: 'swift_f0' as const, noteModelId: 'swift_f0' as const }
      : {}),
  };
}

export function downgradeRouteSkipPm2s(route: TranscriptionRoute): TranscriptionRoute | null {
  if (route.skipPm2s) return null;
  const allTargets = route.targets && route.targets.length > 0 ? route.targets : [route.instrument];
  if (!allTargets.includes('piano')) return null;
  return {
    ...route,
    skipPm2s: true,
  };
}

export function downgradeRouteSkipMuscriptor(
  route: TranscriptionRoute,
): TranscriptionRoute | null {
  if (!route.muscriptorModelId) return null;
  const next: TranscriptionRoute = { ...route };
  delete next.muscriptorModelId;
  return next;
}

/**
 * Inspects available storage quota and gracefully downgrades heavy desktop weights
 * (`352.8 MB` `stem_bs_roformer_6s` -> `55.8 MB` `stem_htdemucs_6s`, and/or `51.1 MB`
 * Desktop `GAME` vocals -> `135 KB` `SwiftF0`) whenever browser storage quota is tight.
 */
export async function resolveQuotaAwareRoute(options: {
  route: TranscriptionRoute;
  tier: InferenceBackendTier;
  extraRuntimeUrls?: readonly string[];
  baseUrl?: string;
  cacheStorage?: CacheStorage | null;
  estimateStorage?: () => Promise<StorageEstimate>;
}): Promise<{
  route: TranscriptionRoute;
  downgradedForQuota: boolean;
  cacheState: Awaited<ReturnType<typeof inspectRouteCacheState>>;
}> {
  let currentRoute = options.route;
  let currentState = await inspectRouteCacheState(options);
  let downgradedForQuota = false;

  if (currentState.allCached) {
    return { route: currentRoute, downgradedForQuota: false, cacheState: currentState };
  }

  const checkFits = async (bytes: number): Promise<boolean> => {
    try {
      await checkStorageQuotaForDownload(bytes, options.estimateStorage);
      return true;
    } catch (err) {
      if (err instanceof TranscribeStorageSpaceError) return false;
      return true;
    }
  };

  if (await checkFits(currentState.missingBytes)) {
    return { route: currentRoute, downgradedForQuota: false, cacheState: currentState };
  }

  if (
    currentRoute.muscriptorModelId &&
    currentState.missingAssetIds.some(
      (id) =>
        (MUSCRIPTOR_SMALL_ASSET_IDS as readonly string[]).includes(id) ||
        (MUSCRIPTOR_MEDIUM_ASSET_IDS as readonly string[]).includes(id),
    )
  ) {
    const downgradedMusc = downgradeRouteSkipMuscriptor(currentRoute);
    if (downgradedMusc) {
      currentRoute = downgradedMusc;
      downgradedForQuota = true;
      currentState = await inspectRouteCacheState({ ...options, route: currentRoute });
      if (await checkFits(currentState.missingBytes)) {
        return { route: currentRoute, downgradedForQuota, cacheState: currentState };
      }
    }
  }

  if (
    currentRoute.fallbackStemModelId &&
    currentRoute.stemModelId &&
    currentState.missingAssetIds.includes(currentRoute.stemModelId)
  ) {
    const downgraded = downgradeRouteToFallbackStem(currentRoute);
    if (downgraded) {
      currentRoute = downgraded;
      downgradedForQuota = true;
      currentState = await inspectRouteCacheState({ ...options, route: currentRoute });
      if (await checkFits(currentState.missingBytes)) {
        return { route: currentRoute, downgradedForQuota, cacheState: currentState };
      }
    }
  }

  if (currentState.missingAssetIds.some((id) => (GAME_VOCAL_ASSET_IDS as readonly string[]).includes(id))) {
    const downgradedVocals = downgradeRouteToSwiftF0(currentRoute);
    if (downgradedVocals) {
      currentRoute = downgradedVocals;
      downgradedForQuota = true;
      currentState = await inspectRouteCacheState({ ...options, route: currentRoute });
      if (await checkFits(currentState.missingBytes)) {
        return { route: currentRoute, downgradedForQuota, cacheState: currentState };
      }
    }
  }

  if (currentState.missingAssetIds.some((id) => (PM2S_ALL_ASSET_IDS as readonly string[]).includes(id))) {
    const downgradedPiano = downgradeRouteSkipPm2s(currentRoute);
    if (downgradedPiano) {
      currentRoute = downgradedPiano;
      downgradedForQuota = true;
      currentState = await inspectRouteCacheState({ ...options, route: currentRoute });
    }
  }

  return { route: currentRoute, downgradedForQuota, cacheState: currentState };
}

/**
 * Ensures every R2 model/WASM asset and same-origin ORT glue script required for this
 * `(route, tier)` run is verified via SHA-256 and stored in `whipleash-transcribe-v2`.
 * Automatically falls back from `352.8 MB` `stem_bs_roformer_6s` to `55.8 MB` `stem_htdemucs_6s`
 * when browser storage quota is tight rather than failing with a raw storage error.
 */
export async function ensureTranscribeAssetsCached(options: {
  route: TranscriptionRoute;
  tier: InferenceBackendTier;
  extraRuntimeUrls?: readonly string[];
  baseUrl?: string;
  signal?: AbortSignal;
  onProgress?: (progress: CacheDownloadProgress) => void;
  cacheStorage?: CacheStorage | null;
  storageEnv?: TranscriptionStorageEnv;
  fetchImpl?: typeof fetch;
  estimateStorage?: () => Promise<StorageEstimate>;
}): Promise<{
  downloaded: boolean;
  manifest: TranscribeModelManifest;
  effectiveRoute: TranscriptionRoute;
  downgradedForQuota?: boolean;
}> {
  const { tier, extraRuntimeUrls = [], signal, onProgress, fetchImpl, estimateStorage } = options;
  let effectiveRoute = options.route;
  let downgradedForQuota = false;
  const baseUrl = options.baseUrl ?? getTranscribeModelsBaseUrl();
  const cacheStorage = options.cacheStorage !== undefined ? options.cacheStorage : getCacheStorage();
  const storageEnv: TranscriptionStorageEnv = options.storageEnv ?? { cacheStorage };
  const fetcher = fetchImpl ?? fetch;

  if (signal?.aborted) {
    throw createAbortError();
  }

  await evictStaleTranscribeCaches(cacheStorage, baseUrl);

  let initial = await inspectRouteCacheState({
    route: effectiveRoute,
    tier,
    extraRuntimeUrls,
    baseUrl,
    cacheStorage,
    storageEnv,
  });

  if (initial.allCached && initial.manifest) {
    return { downloaded: false, manifest: initial.manifest, effectiveRoute };
  }

  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    throw new TranscribeOfflineError(
      getTranscribeOfflineMessage({
        instrument: effectiveRoute.instrument,
        targets: effectiveRoute.targets,
        missingBytes: initial.missingBytes,
        hasUncachedStem: initial.hasUncachedStem,
      }),
      initial.missingBytes,
    );
  }

  const cache = cacheStorage ? await cacheStorage.open(TRANSCRIBE_CACHE_NAME) : null;
  let activeManifestUrl = getTranscribeManifestUrl(baseUrl);
  const fallbackManifestV3Url = getTranscribeManifestV3Url(baseUrl);
  const initialRequiredIds = getRequiredModelAssetIds(effectiveRoute, tier);
  const cachedManifestCoversAll = Boolean(
    initial.manifest && initialRequiredIds.every((id) => Boolean(initial.manifest?.files[id])),
  );

  let manifest: TranscribeModelManifest;
  let fetchedFreshManifest = false;

  if (initial.manifest && cachedManifestCoversAll) {
    manifest = initial.manifest;
  } else {
    const fetchManifestCandidate = async (url: string): Promise<Response | null> => {
      try {
        const res = await fetcher(url, {
          mode: 'cors',
          credentials: 'omit',
          signal,
          cache: initial.manifest ? 'no-cache' : 'default',
        });
        return res.ok ? res : null;
      } catch (err) {
        if (isAbortError(err)) throw err;
        return null;
      }
    };

    let manifestRes = await fetchManifestCandidate(activeManifestUrl);
    if (!manifestRes) {
      // Clean fallback to manifest-v3.json if manifest-v4.json is unreachable in dev/offline mirrors
      const v3Res = await fetchManifestCandidate(fallbackManifestV3Url);
      if (v3Res) {
        manifestRes = v3Res;
        activeManifestUrl = fallbackManifestV3Url;
      }
    }

    if (!manifestRes) {
      throw new TranscribeOfflineError(
        getTranscribeOfflineMessage({
          instrument: effectiveRoute.instrument,
          targets: effectiveRoute.targets,
          missingBytes: initial.missingBytes,
          hasUncachedStem: initial.hasUncachedStem,
        }),
        initial.missingBytes,
      );
    }

    const parsed: unknown = await manifestRes.json();
    if (!isValidManifest(parsed)) {
      throw new TranscribeIntegrityError('Invalid transcription model manifest.');
    }
    manifest = parsed;
    fetchedFreshManifest = true;
  }

  // Gracefully skip optional MuScriptor fusion if fetched manifest (e.g. legacy v3 mirror) omits it
  if (effectiveRoute.muscriptorModelId) {
    const condId: ModelAssetId =
      effectiveRoute.muscriptorModelId === 'muscriptor_medium'
        ? 'muscriptor_medium_cond'
        : 'muscriptor_small_cond';
    if (!manifest.files[effectiveRoute.muscriptorModelId] || !manifest.files[condId]) {
      const stripped = downgradeRouteSkipMuscriptor(effectiveRoute);
      if (stripped) {
        effectiveRoute = stripped;
      }
    }
  }

  const computeMissingForRoute = async (routeToCheck: TranscriptionRoute) => {
    const reqIds = getRequiredModelAssetIds(routeToCheck, tier);
    const missingIds: ModelAssetId[] = [];
    let bytes = 0;
    for (const id of reqIds) {
      const entry = manifest.files[id];
      if (!entry) {
        throw new TranscribeIntegrityError(`Model manifest is missing "${id}".`);
      }
      const check = await isManifestEntryFullyCached({
        manifest,
        id,
        baseUrl,
        cache,
        storageEnv,
      });
      if (!check.cached) {
        missingIds.push(id);
        bytes += check.missingBytes > 0 ? check.missingBytes : getEntryTotalBytes(id, entry);
      }
    }
    return {
      missingIds,
      bytes,
      hasUncachedStem: Boolean(routeToCheck.stemModelId && missingIds.includes(routeToCheck.stemModelId)),
    };
  };

  // Re-evaluate exact missing R2 assets and exact byte total from the verified manifest
  let plan = await computeMissingForRoute(effectiveRoute);

  // Pre-check available browser storage quota; downgrade cleanly from 352.8 MB bs_roformer_6s
  // to 55.8 MB Unblend htdemucs_6s, or skip optional 9.45 MB chords_lvc, when quota is tight
  // before failing with a storage error.
  try {
    await checkStorageQuotaForDownload(plan.bytes, estimateStorage);
  } catch (err) {
    if (!(err instanceof TranscribeStorageSpaceError)) {
      throw err;
    }

    let recovered = false;
    if (
      effectiveRoute.muscriptorModelId &&
      plan.missingIds.some(
        (id) =>
          (MUSCRIPTOR_SMALL_ASSET_IDS as readonly string[]).includes(id) ||
          (MUSCRIPTOR_MEDIUM_ASSET_IDS as readonly string[]).includes(id),
      )
    ) {
      const downgradedMusc = downgradeRouteSkipMuscriptor(effectiveRoute);
      if (downgradedMusc) {
        effectiveRoute = downgradedMusc;
        downgradedForQuota = true;
        plan = await computeMissingForRoute(effectiveRoute);
        initial = await inspectRouteCacheState({
          route: effectiveRoute,
          tier,
          extraRuntimeUrls,
          baseUrl,
          cacheStorage,
        });
        try {
          await checkStorageQuotaForDownload(plan.bytes, estimateStorage);
          recovered = true;
        } catch (errMusc) {
          if (!(errMusc instanceof TranscribeStorageSpaceError)) {
            throw errMusc;
          }
        }
      }
    }

    if (!recovered && effectiveRoute.stemModelId === 'stem_bs_roformer_6s' && plan.hasUncachedStem) {
      const downgraded = downgradeRouteToFallbackStem(effectiveRoute);
      if (downgraded) {
        effectiveRoute = downgraded;
        downgradedForQuota = true;
        plan = await computeMissingForRoute(effectiveRoute);
        initial = await inspectRouteCacheState({
          route: effectiveRoute,
          tier,
          extraRuntimeUrls,
          baseUrl,
          cacheStorage,
        });
        try {
          await checkStorageQuotaForDownload(plan.bytes, estimateStorage);
          recovered = true;
        } catch (err2) {
          if (!(err2 instanceof TranscribeStorageSpaceError)) {
            throw err2;
          }
        }
      }
    }

    if (
      !recovered &&
      plan.missingIds.some((id) => (GAME_VOCAL_ASSET_IDS as readonly string[]).includes(id))
    ) {
      const downgradedVocals = downgradeRouteToSwiftF0(effectiveRoute);
      if (downgradedVocals) {
        effectiveRoute = downgradedVocals;
        downgradedForQuota = true;
        plan = await computeMissingForRoute(effectiveRoute);
        initial = await inspectRouteCacheState({
          route: effectiveRoute,
          tier,
          extraRuntimeUrls,
          baseUrl,
          cacheStorage,
        });
        try {
          await checkStorageQuotaForDownload(plan.bytes, estimateStorage);
          recovered = true;
        } catch (errVoc) {
          if (!(errVoc instanceof TranscribeStorageSpaceError)) {
            throw errVoc;
          }
        }
      }
    }

    if (
      !recovered &&
      plan.missingIds.some((id) => (PM2S_ALL_ASSET_IDS as readonly string[]).includes(id))
    ) {
      const downgradedPiano = downgradeRouteSkipPm2s(effectiveRoute);
      if (downgradedPiano) {
        effectiveRoute = downgradedPiano;
        downgradedForQuota = true;
        plan = await computeMissingForRoute(effectiveRoute);
        initial = await inspectRouteCacheState({
          route: effectiveRoute,
          tier,
          extraRuntimeUrls,
          baseUrl,
          cacheStorage,
        });
        try {
          await checkStorageQuotaForDownload(plan.bytes, estimateStorage);
          recovered = true;
        } catch (errPm2s) {
          if (!(errPm2s instanceof TranscribeStorageSpaceError)) {
            throw errPm2s;
          }
        }
      }
    }

    if (!recovered && !effectiveRoute.skipChordsLvc && plan.missingIds.includes('chords_lvc')) {
      effectiveRoute = { ...effectiveRoute, skipChordsLvc: true };
      plan = await computeMissingForRoute(effectiveRoute);
      initial = await inspectRouteCacheState({
        route: effectiveRoute,
        tier,
        extraRuntimeUrls,
        baseUrl,
        cacheStorage,
      });
      await checkStorageQuotaForDownload(plan.bytes, estimateStorage);
      recovered = true;
    }

    if (!recovered) {
      throw err;
    }
  }

  if (plan.missingIds.length === 0 && initial.missingLocalUrls.length === 0) {
    if (cache && fetchedFreshManifest) {
      const manifestBytes = new TextEncoder().encode(JSON.stringify(manifest));
      try {
        await cache.put(
          activeManifestUrl,
          new Response(manifestBytes, {
            status: 200,
            headers: {
              'Content-Type': 'application/json; charset=utf-8',
              'Content-Length': String(manifestBytes.byteLength),
            },
          }),
        );
        await evictRetiredManifestAssets(cache, manifest, baseUrl);
      } catch {
        // Non-fatal
      }
    }
    return {
      downloaded: false,
      manifest,
      effectiveRoute,
      ...(downgradedForQuota ? { downgradedForQuota: true } : {}),
    };
  }

  let missingR2Ids = plan.missingIds;
  let missingBytes = plan.bytes;
  let hasUncachedStem = plan.hasUncachedStem;
  let totalExpectedBytes = Math.max(missingBytes, initial.missingLocalUrls.length * 60_000, 1);
  let loadedBytes = 0;

  if (missingBytes >= HEAVY_MODEL_PERSIST_THRESHOLD_BYTES) {
    void requestBestEffortPersistentStorage();
  }

  onProgress?.({
    loadedBytes: 0,
    totalBytes: totalExpectedBytes,
    percent: 0,
    missingBytes,
    hasUncachedStem,
  });

  const emitChunkProgress = (delta: number) => {
    loadedBytes += delta;
    const denom = Math.max(loadedBytes, totalExpectedBytes, 1);
    const percent = Math.min(99, Math.round((loadedBytes / denom) * 100));
    onProgress?.({ loadedBytes, totalBytes: denom, percent, missingBytes, hasUncachedStem });
  };

  try {
    // 1. Download, SHA-256 verify, and cache every missing R2 weight / WASM / DSP asset
    for (let idx = 0; idx < missingR2Ids.length; idx += 1) {
      const id = missingR2Ids[idx];
      if (signal?.aborted) {
        throw createAbortError();
      }
      const entry = manifest.files[id]!;
      const remoteUrl = resolveRemoteAssetUrl(manifest, id, baseUrl);

      if (entry.storage === 'opfs') {
        const alreadyOpfs = await isOpfsWeightEntryCached({
          remotePath: entry.path,
          expectedSha256: entry.sha256,
          baseUrl,
          env: storageEnv,
        });
        if (!alreadyOpfs) {
          try {
            await streamVerifiedWeightToOpfsOrFallback({
              remotePath: entry.path,
              expectedSha256: entry.sha256,
              expectedSizeBytes: entry.sizeBytes,
              baseUrl,
              signal,
              fetchImpl: fetcher,
              env: storageEnv,
              onChunk: emitChunkProgress,
            });
          } catch (opfsErr) {
            if (opfsErr instanceof OpfsIntegrityError) {
              throw new TranscribeIntegrityError(opfsErr.message);
            }
            throw opfsErr;
          }
        }
      } else {
        const hit = cache ? await cache.match(remoteUrl, { ignoreVary: true }) : undefined;
        if (!hit || !hit.ok) {
          const { buffer, contentType } = await fetchBufferWithProgress(remoteUrl, {
            cors: true,
            signal,
            fetchImpl: fetcher,
            onChunk: emitChunkProgress,
          });

          if (signal?.aborted) {
            throw createAbortError();
          }

          const actualSha256 = await computeBufferSha256Hex(buffer);
          if (actualSha256 !== entry.sha256.toLowerCase()) {
            throw new TranscribeIntegrityError(
              `SHA-256 verification failed for ${entry.path}: expected ${entry.sha256}, got ${actualSha256}.`,
            );
          }

          if (cache) {
            const cleanRes = new Response(buffer, {
              status: 200,
              headers: {
                'Content-Type': contentType,
                'Content-Length': String(buffer.byteLength),
                'X-Whipleash-Sha256': actualSha256,
              },
            });
            try {
              await cache.put(remoteUrl, cleanRes);
            } catch {
              // If caching a heavy desktop checkpoint hit browser storage quota, seamlessly downgrade
              // (352.8 MB bs_roformer_6s -> 55.8 MB htdemucs_6s, 51.1 MB GAME -> SwiftF0, or PM2S -> pure-TS fallback).
              const downgraded =
                id === 'stem_bs_roformer_6s'
                  ? downgradeRouteToFallbackStem(effectiveRoute)
                  : (GAME_VOCAL_ASSET_IDS as readonly string[]).includes(id)
                    ? downgradeRouteToSwiftF0(effectiveRoute)
                    : (PM2S_ALL_ASSET_IDS as readonly string[]).includes(id)
                      ? downgradeRouteSkipPm2s(effectiveRoute)
                      : null;
              if (downgraded) {
                effectiveRoute = downgraded;
                downgradedForQuota = true;
                const fallbackPlan = await computeMissingForRoute(effectiveRoute);
                missingR2Ids = fallbackPlan.missingIds;
                missingBytes = fallbackPlan.bytes;
                hasUncachedStem = fallbackPlan.hasUncachedStem;
                totalExpectedBytes = Math.max(missingBytes, initial.missingLocalUrls.length * 60_000, 1);
                loadedBytes = 0;
                idx = -1;
                onProgress?.({
                  loadedBytes: 0,
                  totalBytes: totalExpectedBytes,
                  percent: 0,
                  missingBytes,
                  hasUncachedStem,
                });
                continue;
              }
              throw new TranscribeStorageSpaceError(missingBytes);
            }
          }
        }
      }

      if (entry.externalData?.shards && entry.externalData.shards.length > 0) {
        try {
          await ensureExternalDataShardsCached({
            externalData: entry.externalData,
            baseUrl,
            signal,
            fetchImpl: fetcher,
            env: storageEnv,
            onChunk: emitChunkProgress,
          });
        } catch (opfsErr) {
          if (opfsErr instanceof OpfsIntegrityError) {
            throw new TranscribeIntegrityError(opfsErr.message);
          }
          throw opfsErr;
        }
      }
    }

    // 2. Cache any missing same-origin ORT .mjs glue or lazy worker chunks
    for (const localUrl of initial.missingLocalUrls) {
      if (signal?.aborted) {
        throw createAbortError();
      }
      const { buffer, contentType } = await fetchBufferWithProgress(localUrl, {
        cors: false,
        signal,
        fetchImpl: fetcher,
        onChunk: (delta) => {
          loadedBytes += delta;
          const denom = Math.max(loadedBytes, totalExpectedBytes, 1);
          const percent = Math.min(99, Math.round((loadedBytes / denom) * 100));
          onProgress?.({ loadedBytes, totalBytes: denom, percent, missingBytes, hasUncachedStem });
        },
      });

      if (cache) {
        const cleanRes = new Response(buffer, {
          status: 200,
          headers: {
            'Content-Type': contentType,
            'Content-Length': String(buffer.byteLength),
            'Cross-Origin-Embedder-Policy': 'require-corp',
            'Cross-Origin-Resource-Policy': 'same-origin',
          },
        });
        try {
          await cache.put(localUrl, cleanRes);
        } catch {
          // Non-fatal for tiny JS glue files
        }
      }
    }

    // 3. Persist manifest.json into Cache Storage only after all required weights succeeded,
    //    then evict any retired/orphaned remote model keys cleanly.
    if (cache && fetchedFreshManifest) {
      const manifestBytes = new TextEncoder().encode(JSON.stringify(manifest));
      try {
        await cache.put(
          activeManifestUrl,
          new Response(manifestBytes, {
            status: 200,
            headers: {
              'Content-Type': 'application/json; charset=utf-8',
              'Content-Length': String(manifestBytes.byteLength),
            },
          }),
        );
        await evictRetiredManifestAssets(cache, manifest, baseUrl);
      } catch {
        // Non-fatal
      }
    }

    onProgress?.({
      loadedBytes: Math.max(loadedBytes, totalExpectedBytes),
      totalBytes: Math.max(loadedBytes, totalExpectedBytes),
      percent: 100,
      missingBytes,
      hasUncachedStem,
    });

    return {
      downloaded: missingR2Ids.length > 0 || initial.missingLocalUrls.length > 0,
      manifest,
      effectiveRoute,
      ...(downgradedForQuota ? { downgradedForQuota: true } : {}),
    };
  } catch (err) {
    if (
      isAbortError(err) ||
      err instanceof TranscribeStorageSpaceError ||
      err instanceof TranscribeIntegrityError
    ) {
      throw err;
    }
    throw new TranscribeOfflineError(
      getTranscribeOfflineMessage({
        instrument: effectiveRoute.instrument,
        targets: effectiveRoute.targets,
        missingBytes,
        hasUncachedStem,
      }),
      missingBytes,
    );
  }
}

/**
 * Loads one R2 asset from `whipleash-transcribe-v2` or OPFS `whipleash-transcribe-opfs-v4`,
 * or downloads, verifies SHA-256 (including any `<= 100 MB` external-data shards), and caches it
 * cleanly (used for automatic runtime fallback and lazy auto-gated De-Reverb).
 */
export async function loadOrFetchVerifiedTranscribeAsset(
  manifest: TranscribeModelManifest,
  assetId: ModelAssetId,
  options?: {
    baseUrl?: string;
    cacheStorage?: CacheStorage | null;
    storageEnv?: TranscriptionStorageEnv;
    fetchImpl?: typeof fetch;
    signal?: AbortSignal;
    estimateStorage?: () => Promise<StorageEstimate>;
  },
): Promise<ArrayBuffer> {
  const baseUrl = options?.baseUrl ?? getTranscribeModelsBaseUrl();
  const cacheStorage = options?.cacheStorage !== undefined ? options.cacheStorage : getCacheStorage();
  const storageEnv: TranscriptionStorageEnv = options?.storageEnv ?? { cacheStorage };
  const entry = manifest.files[assetId];
  if (!entry) {
    throw new TranscribeIntegrityError(`Model manifest is missing "${assetId}".`);
  }
  const remoteUrl = resolveRemoteAssetUrl(manifest, assetId, baseUrl);

  // Ensure any sharded external data is cached and verified in OPFS
  const ensureShards = async () => {
    if (entry.externalData?.shards && entry.externalData.shards.length > 0) {
      await ensureExternalDataShardsCached({
        externalData: entry.externalData,
        baseUrl,
        signal: options?.signal,
        fetchImpl: options?.fetchImpl,
        env: storageEnv,
      });
    }
  };

  if (entry.storage === 'opfs') {
    const existingOk = await isOpfsWeightEntryCached({
      remotePath: entry.path,
      expectedSha256: entry.sha256,
      baseUrl,
      env: storageEnv,
    });
    if (existingOk) {
      await ensureShards();
      const blob = await readStoredOpfsBlob({ remotePath: entry.path, baseUrl, env: storageEnv });
      if (blob && blob.size > 0) {
        return blob.arrayBuffer();
      }
    }

    const totalNeed = getEntryTotalBytes(assetId, entry);
    await checkStorageQuotaForDownload(totalNeed, options?.estimateStorage);
    if (totalNeed >= HEAVY_MODEL_PERSIST_THRESHOLD_BYTES) {
      void requestBestEffortPersistentStorage();
    }
    await streamVerifiedWeightToOpfsOrFallback({
      remotePath: entry.path,
      expectedSha256: entry.sha256,
      expectedSizeBytes: entry.sizeBytes,
      baseUrl,
      signal: options?.signal,
      fetchImpl: options?.fetchImpl,
      env: storageEnv,
    });
    await ensureShards();
    const blob = await readStoredOpfsBlob({ remotePath: entry.path, baseUrl, env: storageEnv });
    if (blob && blob.size > 0) {
      return blob.arrayBuffer();
    }
  }

  if (cacheStorage) {
    try {
      const cache = await cacheStorage.open(TRANSCRIBE_CACHE_NAME);
      const hit = await cache.match(remoteUrl, { ignoreVary: true });
      if (hit && hit.ok) {
        await ensureShards();
        const buf = await hit.arrayBuffer();
        if (buf.byteLength > 0) return buf;
      }
    } catch {
      // Fall through to network fetch
    }
  }

  const totalNeed = getEntryTotalBytes(assetId, entry);
  await checkStorageQuotaForDownload(totalNeed, options?.estimateStorage);
  if (totalNeed >= HEAVY_MODEL_PERSIST_THRESHOLD_BYTES) {
    void requestBestEffortPersistentStorage();
  }

  const { buffer, contentType } = await fetchBufferWithProgress(remoteUrl, {
    cors: true,
    signal: options?.signal,
    fetchImpl: options?.fetchImpl,
    onChunk: () => {},
  });
  const actualSha256 = await computeBufferSha256Hex(buffer);
  if (actualSha256 !== entry.sha256.toLowerCase()) {
    throw new TranscribeIntegrityError(
      `SHA-256 verification failed for ${entry.path}: expected ${entry.sha256}, got ${actualSha256}.`,
    );
  }

  if (cacheStorage) {
    try {
      const cache = await cacheStorage.open(TRANSCRIBE_CACHE_NAME);
      await cache.put(
        remoteUrl,
        new Response(buffer.slice(0), {
          status: 200,
          headers: {
            'Content-Type': contentType,
            'Content-Length': String(buffer.byteLength),
            'X-Whipleash-Sha256': actualSha256,
          },
        }),
      );
    } catch {
      // Non-fatal if cache write fails during fallback
    }
  }

  await ensureShards();
  return buffer;
}

/**
 * Reads a cached binary asset from `whipleash-transcribe-v2` (falling back to CORS fetch if uncached).
 * Works identically inside both Main Thread and Dedicated Web Workers under `COEP: require-corp`.
 */
export async function loadCachedExternalDataBindings(
  manifest: TranscribeModelManifest,
  assetId: ModelAssetId,
  options?: {
    baseUrl?: string;
    storageEnv?: TranscriptionStorageEnv;
  },
): Promise<OrtExternalDataBinding[] | undefined> {
  const entry = manifest.files[assetId];
  if (!entry?.externalData?.shards || entry.externalData.shards.length === 0) {
    return undefined;
  }
  const baseUrl = options?.baseUrl ?? getTranscribeModelsBaseUrl();
  return loadOpfsExternalDataForSession({
    externalData: entry.externalData,
    baseUrl,
    env: options?.storageEnv,
  });
}

/**
 * Reads a cached binary asset from `whipleash-transcribe-v2` or OPFS `whipleash-transcribe-opfs-v4`
 * (falling back to CORS fetch if uncached). Works identically inside Main Thread and Dedicated Web Workers.
 */
export async function loadCachedTranscribeBinary(
  url: string,
  cacheStorage: CacheStorage | null = getCacheStorage(),
  options?: {
    remotePath?: string;
    baseUrl?: string;
    storageEnv?: TranscriptionStorageEnv;
  },
): Promise<ArrayBuffer> {
  if (options?.remotePath) {
    const opfsBlob = await readStoredOpfsBlob({
      remotePath: options.remotePath,
      baseUrl: options.baseUrl ?? getTranscribeModelsBaseUrl(),
      env: options.storageEnv ?? { cacheStorage },
    });
    if (opfsBlob && opfsBlob.size > 0) {
      return opfsBlob.arrayBuffer();
    }
  }

  if (cacheStorage) {
    try {
      const cache = await cacheStorage.open(TRANSCRIBE_CACHE_NAME);
      const hit = await cache.match(url, { ignoreVary: true });
      if (hit && hit.ok) {
        const buf = await hit.arrayBuffer();
        if (buf.byteLength > 0) return buf;
      }
    } catch {
      // Fall back to direct fetch
    }
  }

  const isRemote = /^https?:\/\//i.test(url);
  const res = await fetch(url, {
    mode: isRemote ? 'cors' : 'same-origin',
    credentials: 'omit',
    cache: 'default',
  });
  if (!res.ok) {
    throw new Error(`Failed to load transcription asset ${url} (HTTP ${res.status})`);
  }
  return res.arrayBuffer();
}

export async function loadCachedTranscribeJson<T>(
  url: string,
  cacheStorage: CacheStorage | null = getCacheStorage(),
): Promise<T> {
  const buf = await loadCachedTranscribeBinary(url, cacheStorage);
  const text = new TextDecoder('utf-8').decode(buf);
  return JSON.parse(text) as T;
}

/**
 * Summarizes combined cached transcription weight storage across Cache Storage
 * (`whipleash-transcribe-v2`, `whipleash-transcribe-opfs-fallback-v4`) and OPFS
 * (`whipleash-transcribe-opfs-v4`), strictly excluding `whipleash-transcribe-drafts-v1`.
 */
export async function getCachedModelsStorageStats(
  cacheStorage: CacheStorage | null = getCacheStorage(),
  storageEnv?: TranscriptionStorageEnv,
): Promise<CachedModelsStorageStats> {
  const stats = await getTranscriptionToolsStorageStats(
    storageEnv ?? { cacheStorage },
  );
  return {
    totalBytes: stats.totalBytes,
    fileCount: stats.fileCount,
  };
}

/**
 * Deletes all downloaded Audio-to-Tab model caches across Cache Storage and OPFS
 * (strictly leaving `whipleash-transcribe-drafts-v1` untouched).
 */
export async function clearDownloadedModelsCache(
  cacheStorage: CacheStorage | null = getCacheStorage(),
  storageEnv?: TranscriptionStorageEnv,
): Promise<boolean> {
  return clearTranscriptionToolsStorage(storageEnv ?? { cacheStorage });
}

/**
 * Ensures ONLY the 6-stem separator weights (`stem_bs_roformer_6s` or `stem_htdemucs_6s`)
 * and single matching ORT runtime binary + JS glue are SHA-256 verified and cached in
 * `whipleash-transcribe-v2` / OPFS `whipleash-transcribe-opfs-v4` for the In-Song Practice Stem Mixer
 * (zero note/beat/chord/PM2S models downloaded, zero extra R2 assets).
 */
export async function ensureStemSeparatorAssetsCached(options: {
  primaryModelId: 'stem_bs_roformer_6s' | 'stem_htdemucs_6s';
  fallbackModelId?: 'stem_htdemucs_6s';
  tier: InferenceBackendTier;
  extraRuntimeUrls?: readonly string[];
  baseUrl?: string;
  signal?: AbortSignal;
  onProgress?: (progress: CacheDownloadProgress) => void;
  cacheStorage?: CacheStorage | null;
  storageEnv?: TranscriptionStorageEnv;
  fetchImpl?: typeof fetch;
  estimateStorage?: () => Promise<StorageEstimate>;
}): Promise<{
  downloaded: boolean;
  manifest: TranscribeModelManifest;
  effectiveStemModelId: 'stem_bs_roformer_6s' | 'stem_htdemucs_6s';
  effectiveTier: InferenceBackendTier;
  downgradedForQuota?: boolean;
}> {
  const {
    fallbackModelId,
    extraRuntimeUrls = [],
    signal,
    onProgress,
    fetchImpl,
    estimateStorage,
  } = options;
  let effectiveStemModelId = options.primaryModelId;
  const effectiveTier: InferenceBackendTier = options.tier;
  let downgradedForQuota = false;
  const baseUrl = options.baseUrl ?? getTranscribeModelsBaseUrl();
  const cacheStorage = options.cacheStorage !== undefined ? options.cacheStorage : getCacheStorage();
  const storageEnv: TranscriptionStorageEnv = options.storageEnv ?? { cacheStorage };
  const fetcher = fetchImpl ?? fetch;

  if (signal?.aborted) {
    throw createAbortError();
  }

  await evictStaleTranscribeCaches(cacheStorage, baseUrl);

  const requiredIdsFor = (
    modelId: 'stem_bs_roformer_6s' | 'stem_htdemucs_6s',
    tier: InferenceBackendTier,
  ): ModelAssetId[] => [modelId, tier === 'webgpu' ? 'ort_webgpu_bin' : 'ort_wasm_bin'];

  const requiredLocalUrlsFor = (tier: InferenceBackendTier): string[] => [
    ...getRequiredLocalOrtGlueUrls(tier),
    ...normalizeLocalRuntimeUrls(extraRuntimeUrls),
  ];

  const cache = cacheStorage ? await cacheStorage.open(TRANSCRIBE_CACHE_NAME) : null;
  const cachedManifest = await readCachedManifest(cacheStorage, baseUrl);

  const inspectMissing = async (
    manifest: TranscribeModelManifest | null,
    modelId: 'stem_bs_roformer_6s' | 'stem_htdemucs_6s',
    tier: InferenceBackendTier,
  ) => {
    const reqIds = requiredIdsFor(modelId, tier);
    const reqLocal = requiredLocalUrlsFor(tier);
    const missingLocal: string[] = [];
    if (cache) {
      for (const localUrl of reqLocal) {
        const hit = await cache.match(localUrl, { ignoreVary: true });
        if (!hit || !hit.ok) missingLocal.push(localUrl);
      }
    } else {
      missingLocal.push(...reqLocal);
    }

    if (!manifest) {
      const fallbackBytes = reqIds.reduce(
        (sum, id) => sum + (FALLBACK_ASSET_SIZES_BYTES[id] ?? 0),
        0,
      );
      return { missingIds: reqIds, missingLocal, missingBytes: fallbackBytes };
    }

    const missingIds: ModelAssetId[] = [];
    let missingBytes = 0;
    for (const id of reqIds) {
      const check = await isManifestEntryFullyCached({
        manifest,
        id,
        baseUrl,
        cache,
        storageEnv,
      });
      if (!check.cached) {
        missingIds.push(id);
        missingBytes +=
          check.missingBytes > 0 ? check.missingBytes : getEntryTotalBytes(id, manifest.files[id]);
      }
    }
    return { missingIds, missingLocal, missingBytes };
  };

  const initialPlan = await inspectMissing(cachedManifest, effectiveStemModelId, effectiveTier);
  if (
    cachedManifest &&
    initialPlan.missingIds.length === 0 &&
    initialPlan.missingLocal.length === 0
  ) {
    return {
      downloaded: false,
      manifest: cachedManifest,
      effectiveStemModelId,
      effectiveTier,
    };
  }

  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    throw new TranscribeOfflineError(
      'Connect to the internet once to download separation tools on this computer.',
      initialPlan.missingBytes,
    );
  }

  let activeManifestUrl = getTranscribeManifestUrl(baseUrl);
  const fallbackManifestV3Url = getTranscribeManifestV3Url(baseUrl);
  const cachedCoversAll = Boolean(
    cachedManifest &&
      requiredIdsFor(effectiveStemModelId, effectiveTier).every((id) =>
        Boolean(cachedManifest.files[id]),
      ),
  );

  let manifest: TranscribeModelManifest;
  let fetchedFreshManifest = false;

  if (cachedManifest && cachedCoversAll) {
    manifest = cachedManifest;
  } else {
    const fetchManifestCandidate = async (url: string): Promise<Response | null> => {
      try {
        const res = await fetcher(url, {
          mode: 'cors',
          credentials: 'omit',
          signal,
          cache: cachedManifest ? 'no-cache' : 'default',
        });
        return res.ok ? res : null;
      } catch (err) {
        if (isAbortError(err)) throw err;
        return null;
      }
    };

    let manifestRes = await fetchManifestCandidate(activeManifestUrl);
    if (!manifestRes) {
      const v3Res = await fetchManifestCandidate(fallbackManifestV3Url);
      if (v3Res) {
        manifestRes = v3Res;
        activeManifestUrl = fallbackManifestV3Url;
      }
    }
    if (!manifestRes) {
      throw new TranscribeOfflineError(
        'Connect to the internet once to download separation tools on this computer.',
        initialPlan.missingBytes,
      );
    }
    const parsed: unknown = await manifestRes.json();
    if (!isValidManifest(parsed)) {
      throw new TranscribeIntegrityError('Invalid separation model manifest.');
    }
    manifest = parsed;
    fetchedFreshManifest = true;
  }

  let plan = await inspectMissing(manifest, effectiveStemModelId, effectiveTier);

  try {
    await checkStorageQuotaForDownload(plan.missingBytes, estimateStorage);
  } catch (err) {
    if (
      err instanceof TranscribeStorageSpaceError &&
      effectiveStemModelId === 'stem_bs_roformer_6s' &&
      fallbackModelId === 'stem_htdemucs_6s'
    ) {
      effectiveStemModelId = 'stem_htdemucs_6s';
      downgradedForQuota = true;
      plan = await inspectMissing(manifest, effectiveStemModelId, effectiveTier);
      await checkStorageQuotaForDownload(plan.missingBytes, estimateStorage);
    } else {
      throw err;
    }
  }

  if (plan.missingIds.length === 0 && plan.missingLocal.length === 0) {
    if (cache && fetchedFreshManifest) {
      const manifestBytes = new TextEncoder().encode(JSON.stringify(manifest));
      await cache
        .put(
          activeManifestUrl,
          new Response(manifestBytes, {
            status: 200,
            headers: {
              'Content-Type': 'application/json; charset=utf-8',
              'Content-Length': String(manifestBytes.byteLength),
            },
          }),
        )
        .catch(() => {});
    }
    return {
      downloaded: false,
      manifest,
      effectiveStemModelId,
      effectiveTier,
      ...(downgradedForQuota ? { downgradedForQuota: true } : {}),
    };
  }

  let missingIds = plan.missingIds;
  let missingLocal = plan.missingLocal;
  let missingBytes = plan.missingBytes;
  let totalExpectedBytes = Math.max(missingBytes, missingLocal.length * 60_000, 1);
  let loadedBytes = 0;

  if (missingBytes >= HEAVY_MODEL_PERSIST_THRESHOLD_BYTES) {
    void requestBestEffortPersistentStorage();
  }

  const emitChunk = (delta: number) => {
    loadedBytes += delta;
    const denom = Math.max(loadedBytes, totalExpectedBytes, 1);
    const percent = Math.min(99, Math.round((loadedBytes / denom) * 100));
    onProgress?.({
      loadedBytes,
      totalBytes: denom,
      percent,
      missingBytes,
      hasUncachedStem: true,
    });
  };

  onProgress?.({
    loadedBytes: 0,
    totalBytes: totalExpectedBytes,
    percent: 0,
    missingBytes,
    hasUncachedStem: true,
  });

  try {
    for (let idx = 0; idx < missingIds.length; idx += 1) {
      const id = missingIds[idx];
      if (signal?.aborted) throw createAbortError();
      const entry = manifest.files[id];
      if (!entry) {
        throw new TranscribeIntegrityError(`Model manifest is missing "${id}".`);
      }
      const remoteUrl = resolveRemoteAssetUrl(manifest, id, baseUrl);

      if (entry.storage === 'opfs') {
        const ok = await isOpfsWeightEntryCached({
          remotePath: entry.path,
          expectedSha256: entry.sha256,
          baseUrl,
          env: storageEnv,
        });
        if (!ok) {
          try {
            await streamVerifiedWeightToOpfsOrFallback({
              remotePath: entry.path,
              expectedSha256: entry.sha256,
              expectedSizeBytes: entry.sizeBytes,
              baseUrl,
              signal,
              fetchImpl: fetcher,
              env: storageEnv,
              onChunk: emitChunk,
            });
          } catch (opfsErr) {
            if (opfsErr instanceof OpfsIntegrityError) {
              throw new TranscribeIntegrityError(opfsErr.message);
            }
            throw opfsErr;
          }
        }
      } else {
        const hit = cache ? await cache.match(remoteUrl, { ignoreVary: true }) : undefined;
        if (!hit || !hit.ok) {
          const { buffer, contentType } = await fetchBufferWithProgress(remoteUrl, {
            cors: true,
            signal,
            fetchImpl: fetcher,
            onChunk: emitChunk,
          });
          if (signal?.aborted) throw createAbortError();

          const actualSha256 = await computeBufferSha256Hex(buffer);
          if (actualSha256 !== entry.sha256.toLowerCase()) {
            throw new TranscribeIntegrityError(
              `SHA-256 verification failed for ${entry.path}: expected ${entry.sha256}, got ${actualSha256}.`,
            );
          }

          if (cache) {
            try {
              await cache.put(
                remoteUrl,
                new Response(buffer, {
                  status: 200,
                  headers: {
                    'Content-Type': contentType,
                    'Content-Length': String(buffer.byteLength),
                    'X-Whipleash-Sha256': actualSha256,
                  },
                }),
              );
            } catch {
              if (id === 'stem_bs_roformer_6s' && fallbackModelId === 'stem_htdemucs_6s') {
                effectiveStemModelId = 'stem_htdemucs_6s';
                downgradedForQuota = true;
                const fbPlan = await inspectMissing(manifest, effectiveStemModelId, effectiveTier);
                missingIds = fbPlan.missingIds;
                missingLocal = fbPlan.missingLocal;
                missingBytes = fbPlan.missingBytes;
                totalExpectedBytes = Math.max(missingBytes, missingLocal.length * 60_000, 1);
                loadedBytes = 0;
                idx = -1;
                continue;
              }
              throw new TranscribeStorageSpaceError(missingBytes);
            }
          }
        }
      }

      if (entry.externalData?.shards && entry.externalData.shards.length > 0) {
        try {
          await ensureExternalDataShardsCached({
            externalData: entry.externalData,
            baseUrl,
            signal,
            fetchImpl: fetcher,
            env: storageEnv,
            onChunk: emitChunk,
          });
        } catch (opfsErr) {
          if (opfsErr instanceof OpfsIntegrityError) {
            throw new TranscribeIntegrityError(opfsErr.message);
          }
          throw opfsErr;
        }
      }
    }

    for (const localUrl of missingLocal) {
      if (signal?.aborted) throw createAbortError();
      const { buffer, contentType } = await fetchBufferWithProgress(localUrl, {
        cors: false,
        signal,
        fetchImpl: fetcher,
        onChunk: emitChunk,
      });
      if (cache) {
        await cache
          .put(
            localUrl,
            new Response(buffer, {
              status: 200,
              headers: {
                'Content-Type': contentType,
                'Content-Length': String(buffer.byteLength),
                'Cross-Origin-Embedder-Policy': 'require-corp',
                'Cross-Origin-Resource-Policy': 'same-origin',
              },
            }),
          )
          .catch(() => {});
      }
    }

    if (cache && fetchedFreshManifest) {
      const manifestBytes = new TextEncoder().encode(JSON.stringify(manifest));
      await cache
        .put(
          activeManifestUrl,
          new Response(manifestBytes, {
            status: 200,
            headers: {
              'Content-Type': 'application/json; charset=utf-8',
              'Content-Length': String(manifestBytes.byteLength),
            },
          }),
        )
        .catch(() => {});
      await evictRetiredManifestAssets(cache, manifest, baseUrl);
    }

    onProgress?.({
      loadedBytes: Math.max(loadedBytes, totalExpectedBytes),
      totalBytes: Math.max(loadedBytes, totalExpectedBytes),
      percent: 100,
      missingBytes,
      hasUncachedStem: true,
    });

    return {
      downloaded: true,
      manifest,
      effectiveStemModelId,
      effectiveTier,
      ...(downgradedForQuota ? { downgradedForQuota: true } : {}),
    };
  } catch (err) {
    if (
      isAbortError(err) ||
      err instanceof TranscribeStorageSpaceError ||
      err instanceof TranscribeIntegrityError
    ) {
      throw err;
    }
    throw new TranscribeOfflineError(
      'Connect to the internet once to download separation tools on this computer.',
      missingBytes,
    );
  }
}
