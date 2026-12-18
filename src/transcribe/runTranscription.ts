import { sliceAudioFileToMono22050 } from './audioSlice';
import {
  DEFAULT_MUSICAL_SETTINGS,
  type MusicalTranscribeSettings,
} from './draftDocument';
import { applyNaturalTempoPrior } from './engine/dsp';
import {
  selectInferenceBackend,
  type RawTranscriptionResult,
  type TranscribeProgress,
  type TranscriptionEngine,
} from './engine/types';
import {
  BasicPitchBeatThisWorkerEngine,
  getTranscribeWorkerScriptUrl,
} from './engine/workerEngine';
import { ensureTranscribeAssetsCached } from './modelCache';
import { buildDraftTabFromRaw, type TranscriptionPipelineOutput } from './pipeline';
import { readAudioToTabPrefs } from './prefs';
import { inferDetectedMeter, resolveInitialDetectedBpm } from './quantizer';
import { estimateTuningOffsetCents } from './tuningCalibration';
import { resolveTuningFromSongMetadata } from './tunings';
import type { TranscribeSelectionPayload } from './types';

export interface RunSelectionTranscriptionResult extends TranscriptionPipelineOutput {
  raw: RawTranscriptionResult;
  settings: MusicalTranscribeSettings;
}

let sharedWorkerEngine: BasicPitchBeatThisWorkerEngine | null = null;

function getSharedEngine(): TranscriptionEngine {
  if (!sharedWorkerEngine) {
    sharedWorkerEngine = new BasicPitchBeatThisWorkerEngine();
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
 * applying optional `?fromSong=` song metadata overrides (`tuning`, `instrument`, `capo`)
 * for the current session without overwriting the user's saved preferences.
 */
export function resolveInitialMusicalSettings(
  payload: Pick<TranscribeSelectionPayload, 'fileName' | 'songContext'>,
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

  if (songOverride) {
    return {
      ...DEFAULT_MUSICAL_SETTINGS,
      instrument: songOverride.instrument,
      tuningId: songOverride.tuningId,
      customTuning: songOverride.customTuning,
      capo: songOverride.capo,
      timingGrid: prefs.timingGrid,
      letNotesRing: prefs.letNotesRing,
      title: baseTitle,
    };
  }

  return {
    ...DEFAULT_MUSICAL_SETTINGS,
    instrument: prefs.instrument,
    tuningId: prefs.tuningId,
    customTuning: prefs.customTuning,
    capo: 0,
    timingGrid: prefs.timingGrid,
    letNotesRing: prefs.letNotesRing,
    title: baseTitle,
  };
}

/**
 * Full Stage 2 transcription runner (lazy-loaded strictly on `Transcribe selection` click):
 * 1. Ensures versioned `whipleash-transcribe-v1` Cache Storage holds this tier's models & runtime.
 * 2. Slices strictly `[startSec, endSec]` into 22,050 Hz mono PCM.
 * 3. Executes the isolated Dedicated Web Worker engine with AbortSignal & progress.
 * 4. Runs the deterministic pure-TS quantizer + fretboard solver + dual emitters.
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

  // Include both the lazy engine bundle and worker script so offline reload works even after
  // a first-visit run on an uncontrolled tab before the Service Worker claims clients.
  const extraRuntimeUrls = [import.meta.url, getTranscribeWorkerScriptUrl()];

  await ensureTranscribeAssetsCached({
    tier: backendTier,
    extraRuntimeUrls,
    signal,
    onProgress: (p) => {
      onProgress?.({
        phase: 'downloading',
        percent: p.percent,
        loadedBytes: p.loadedBytes,
        totalBytes: p.totalBytes,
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
    },
    {
      signal,
      backendTier,
      onProgress,
    },
  );

  // Normalize beat octave with the natural 70-145 BPM prior (idempotent if worker already ran it)
  const normalizedBeats = applyNaturalTempoPrior(rawEngineOut.beats);
  const raw: RawTranscriptionResult =
    normalizedBeats === rawEngineOut.beats
      ? rawEngineOut
      : { ...rawEngineOut, beats: normalizedBeats };

  const baseSettings = resolveInitialMusicalSettings(payload);
  const detectedBpm = resolveInitialDetectedBpm(raw.beats);
  const detectedMeter = inferDetectedMeter(raw.beats);
  const settings: MusicalTranscribeSettings = {
    ...baseSettings,
    bpm: detectedBpm,
    meter: detectedMeter,
  };
  const pipelineOut = buildDraftTabFromRaw(raw, settings);

  return {
    raw,
    settings,
    ...pipelineOut,
  };
}
