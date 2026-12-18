import { sliceAudioFileToMono22050 } from './audioSlice';
import {
  DEFAULT_MUSICAL_SETTINGS,
  type MusicalTranscribeSettings,
} from './draftDocument';
import { applyNaturalTempoPrior } from './engine/dsp';
import {
  selectInferenceBackend,
  selectModelSizeTier,
  type RawTranscriptionResult,
  type TranscribeProgress,
  type TranscriptionEngine,
} from './engine/types';
import {
  EngineV2WorkerEngine,
  getTranscribeWorkerScriptUrl,
} from './engine/workerEngine';
import {
  ensureTranscribeAssetsCached,
  getTranscribeModelsBaseUrl,
  resolveTranscriptionRoute,
} from './modelCache';
import { buildDraftTabFromRaw, type TranscriptionPipelineOutput } from './pipeline';
import { readAudioToTabPrefs, type GuitarToneMode } from './prefs';
import { inferDetectedMeter, resolveInitialDetectedBpm } from './quantizer';
import { estimateTuningOffsetCents } from './tuningCalibration';
import {
  getDefaultTuningIdForInstrument,
  resolveTuningFromSongMetadata,
  type TranscribeInstrument,
  type TuningSelectionId,
} from './tunings';
import type { TranscribeSelectionPayload } from './types';

export interface RunSelectionTranscriptionResult extends TranscriptionPipelineOutput {
  raw: RawTranscriptionResult;
  settings: MusicalTranscribeSettings;
}

let sharedWorkerEngine: EngineV2WorkerEngine | null = null;

function getSharedEngine(): TranscriptionEngine {
  if (!sharedWorkerEngine) {
    sharedWorkerEngine = new EngineV2WorkerEngine();
  }
  return sharedWorkerEngine;
}

export function disposeTranscriptionEngine(): void {
  if (sharedWorkerEngine) {
    sharedWorkerEngine.dispose();
    sharedWorkerEngine = null;
  }
}

/**
 * Resolves initial musical settings from device-local `whipleash:audioToTabPrefs`,
 * applying explicit Stage 2 source selections and optional `?fromSong=` song metadata
 * overrides without mutating saved defaults unexpectedly.
 */
export function resolveInitialMusicalSettings(
  payload: Pick<
    TranscribeSelectionPayload,
    'fileName' | 'songContext' | 'instrument' | 'tuningId' | 'customTuning'
  >,
): MusicalTranscribeSettings {
  const prefs = readAudioToTabPrefs();
  const baseTitle =
    payload.songContext?.songTitle ||
    payload.fileName.replace(/\.[^.]+$/, '') ||
    'Transcribed Draft';

  const songOverride = payload.songContext
    ? resolveTuningFromSongMetadata({
        tuning: payload.songContext.tuning,
        instrument: payload.songContext.instrument,
        capo: payload.songContext.capo,
        fallbackInstrument: prefs.instrument,
      })
    : null;

  const instrument: TranscribeInstrument =
    payload.instrument ?? songOverride?.instrument ?? prefs.instrument;
  const tuningId: TuningSelectionId =
    payload.tuningId ??
    (songOverride && songOverride.instrument === instrument
      ? songOverride.tuningId
      : prefs.instrument === instrument
        ? prefs.tuningId
        : getDefaultTuningIdForInstrument(instrument));
  const customTuning =
    tuningId === 'custom'
      ? payload.customTuning ??
        (songOverride?.tuningId === 'custom' ? songOverride.customTuning : prefs.customTuning)
      : undefined;
  const capo =
    instrument === 'bass-4'
      ? 0
      : songOverride && songOverride.instrument === instrument
        ? songOverride.capo
        : 0;

  return {
    ...DEFAULT_MUSICAL_SETTINGS,
    instrument,
    tuningId,
    customTuning,
    capo,
    timingGrid: prefs.timingGrid,
    letNotesRing: prefs.letNotesRing,
    showChords: prefs.showChords,
    title: baseTitle,
  };
}

/**
 * Full Stage 2 transcription runner (lazy-loaded strictly on `Transcribe selection` click):
 * 1. Routes active `(instrument, tuningId, guitarTone, modelTier)` to Guitab or Okarina + Beat This + Chord Model.
 * 2. Ensures versioned `whipleash-transcribe-v2` Cache Storage holds SHA-256-verified R2 weights & ORT runtime.
 * 3. Slices strictly `[startSec, endSec]` into 22,050 Hz mono PCM.
 * 4. Executes the isolated Dedicated Web Worker engine with AbortSignal & progress.
 * 5. Runs the deterministic pure-TS quantizer + fretboard solver + chord mapper + dual emitters.
 */
export async function runSelectionTranscription(
  payload: TranscribeSelectionPayload,
  options: {
    signal?: AbortSignal;
    onProgress?: (progress: TranscribeProgress) => void;
    engine?: TranscriptionEngine;
  } = {},
): Promise<RunSelectionTranscriptionResult> {
  const { signal, onProgress } = options;
  const backendTier = selectInferenceBackend();
  const modelTier = selectModelSizeTier();
  const baseSettings = resolveInitialMusicalSettings(payload);
  const prefs = readAudioToTabPrefs();
  const guitarTone: GuitarToneMode = payload.guitarTone ?? prefs.guitarTone;

  const route = resolveTranscriptionRoute({
    instrument: baseSettings.instrument,
    tuningId: baseSettings.tuningId,
    guitarTone,
    modelTier,
  });

  const modelsBaseUrl = getTranscribeModelsBaseUrl();
  const extraRuntimeUrls = [import.meta.url, getTranscribeWorkerScriptUrl()];

  const { manifest } = await ensureTranscribeAssetsCached({
    route,
    tier: backendTier,
    extraRuntimeUrls,
    baseUrl: modelsBaseUrl,
    signal,
    onProgress: (p) => {
      onProgress?.({
        phase: 'downloading',
        percent: p.percent,
        loadedBytes: p.loadedBytes,
        totalBytes: p.totalBytes,
        missingBytes: p.missingBytes,
      });
    },
  });

  onProgress?.({ phase: 'transcribing', percent: 0 });

  const sliced = await sliceAudioFileToMono22050(
    payload.file,
    payload.startSec,
    payload.endSec,
    signal,
  );

  const tuningOffsetCents = estimateTuningOffsetCents(sliced.pcm22050Mono, sliced.sampleRate);

  const engine = options.engine ?? getSharedEngine();
  const rawEngineOut = await engine.transcribe(
    {
      pcm22050Mono: sliced.pcm22050Mono,
      sampleRate: sliced.sampleRate,
      durationSec: sliced.durationSec,
      tuningOffsetCents,
      route,
      modelsBaseUrl,
      manifest,
    },
    {
      signal,
      backendTier,
      onProgress,
    },
  );

  const normalizedBeats = applyNaturalTempoPrior(rawEngineOut.beats);
  const raw: RawTranscriptionResult =
    normalizedBeats === rawEngineOut.beats
      ? rawEngineOut
      : { ...rawEngineOut, beats: normalizedBeats };

  const detectedBpm = resolveInitialDetectedBpm(raw.beats);
  const detectedMeter = inferDetectedMeter(raw.beats);
  const hasDetectedFingerings =
    baseSettings.instrument === 'guitar-6' &&
    baseSettings.tuningId === 'guitar-standard' &&
    baseSettings.capo === 0 &&
    raw.notes.some((n) => n.detectedString !== undefined && n.detectedFret !== undefined);

  const settings: MusicalTranscribeSettings = {
    ...baseSettings,
    bpm: detectedBpm,
    meter: detectedMeter,
    useDetectedFingerings: hasDetectedFingerings,
  };
  const pipelineOut = buildDraftTabFromRaw(raw, settings);

  return {
    raw,
    settings,
    ...pipelineOut,
  };
}
