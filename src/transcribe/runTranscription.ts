import {
  sliceAudioFileToMono22050,
  sliceAudioFileToMono44100,
  sliceAudioFileToStereo44100,
} from './audioSlice';
import {
  detectFullMixCapability,
  markDesktopHighGpuSeparatorUnavailable,
} from './deviceTier';
import {
  buildEnvFingerprint,
  getDemotedModelKeys,
  isModelDemoted,
  readHardwareCapabilityCache,
  recordModelDemotion,
  writeHardwareCapabilityCache,
  type HardwareCapabilityProfile,
} from './hwCapability';
import {
  DEFAULT_MUSICAL_SETTINGS,
  type MusicalTranscribeSettings,
} from './draftDocument';
import { applyNaturalTempoPrior } from './engine/dsp';
import {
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
import {
  readAudioToTabPrefs,
  type GuitarToneMode,
  type RecordingMode,
} from './prefs';
import {
  BEAT_CONFIDENCE_FLOOR,
  inferDetectedMeter,
  resolveInitialDetectedBpm,
} from './quantizer';
import { estimateTuningOffsetCents } from './tuningCalibration';
import {
  getDefaultTuningIdForInstrument,
  getStemForInstrument,
  isBassInstrument,
  isInstrumentImplemented,
  resolveTuningFromSongMetadata,
  supportsCapo,
  type TranscribeInstrument,
  type TuningSelectionId,
} from './tunings';
import type { IsolatedStemAudio, TranscribeSelectionPayload } from './types';

export interface TranscribedTrackData {
  instrument: TranscribeInstrument;
  raw: RawTranscriptionResult;
  initialSettings: MusicalTranscribeSettings;
  isolatedStem?: IsolatedStemAudio;
}

export interface RunSelectionTranscriptionResult extends TranscriptionPipelineOutput {
  raw: RawTranscriptionResult;
  settings: MusicalTranscribeSettings;
  isolatedStem?: IsolatedStemAudio;
  /** Per-track transcription entries sharing the exact same beat grid (length 1 on Solo/single-stem, 2 on dual Guitar+Bass). */
  tracks: TranscribedTrackData[];
}

let sharedWorkerEngine: EngineV2WorkerEngine | null = null;
let inflightHwProbe: Promise<HardwareCapabilityProfile> | null = null;

function getSharedWorkerEngine(): EngineV2WorkerEngine {
  if (!sharedWorkerEngine) {
    sharedWorkerEngine = new EngineV2WorkerEngine();
  }
  return sharedWorkerEngine;
}

function getSharedEngine(): TranscriptionEngine {
  return getSharedWorkerEngine();
}

export function disposeTranscriptionEngine(): void {
  inflightHwProbe = null;
  if (sharedWorkerEngine) {
    sharedWorkerEngine.dispose();
    sharedWorkerEngine = null;
  }
}

/**
 * Resolves the silent 4-tier hardware capability profile (`T0`–`T3`) from bounded
 * `localStorage` cache (`whipleash:hwCapabilityCache`) or by probing silently inside
 * the Dedicated Web Worker on first run / browser-or-driver fingerprint change.
 */
export async function resolveHardwareCapabilityProfile(options?: {
  signal?: AbortSignal;
  forceReprobe?: boolean;
}): Promise<HardwareCapabilityProfile> {
  const envFingerprint = buildEnvFingerprint();
  if (!options?.forceReprobe) {
    const cached = readHardwareCapabilityCache({ expectedEnvFingerprint: envFingerprint });
    if (cached) {
      return cached;
    }
  }

  if (!inflightHwProbe) {
    inflightHwProbe = getSharedWorkerEngine()
      .probeHardware(options?.signal)
      .then((fresh) => {
        // Preserve any prior demotion latches if browser + driver fingerprint matches
        const prior = readHardwareCapabilityCache({ expectedFingerprint: fresh.fingerprint });
        const merged: HardwareCapabilityProfile =
          prior && Object.keys(prior.demotions).length > 0
            ? {
                ...fresh,
                demotions: { ...prior.demotions, ...fresh.demotions },
                ...(prior.demotions['*']
                  ? { backendTier: 'wasm', separatorTier: 'standard' }
                  : {}),
                ...(prior.demotions.stem_bs_roformer_6s ? { separatorTier: 'standard' } : {}),
              }
            : fresh;
        return writeHardwareCapabilityCache(merged);
      })
      .finally(() => {
        inflightHwProbe = null;
      });
  }

  return inflightHwProbe;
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
    !supportsCapo(instrument)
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
    letNotesRing: instrument === 'drums' ? false : prefs.letNotesRing,
    showChords: instrument === 'drums' ? false : prefs.showChords,
    twoVoiceGuitar: prefs.twoVoiceGuitar,
    vocalClef: prefs.vocalClef,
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
    hwProfile?: HardwareCapabilityProfile;
  } = {},
): Promise<RunSelectionTranscriptionResult> {
  const { signal, onProgress } = options;
  const hwProfile = options.hwProfile ?? (await resolveHardwareCapabilityProfile({ signal }));
  const backendTier = hwProfile.backendTier;
  const modelTier = hwProfile.modelSizeTier;
  const demotedModels = getDemotedModelKeys(hwProfile);
  const fullMixCapability = detectFullMixCapability();
  const prefs = readAudioToTabPrefs(undefined, { allowFullMix: fullMixCapability.supported });
  const guitarTone: GuitarToneMode = payload.guitarTone ?? prefs.guitarTone;
  const requestedRecordingMode: RecordingMode = payload.recordingMode ?? prefs.recordingMode;
  const recordingMode: RecordingMode =
    fullMixCapability.supported && requestedRecordingMode === 'full-mix' ? 'full-mix' : 'solo';

  const rawTargets =
    recordingMode === 'full-mix' && payload.targets && payload.targets.length > 0
      ? payload.targets.filter((inst) => isInstrumentImplemented(inst))
      : [payload.instrument ?? prefs.instrument].filter((inst) => isInstrumentImplemented(inst));
  const guitarTarget = rawTargets.find((inst) => getStemForInstrument(inst) === 'guitar');
  const bassTarget = rawTargets.find((inst) => getStemForInstrument(inst) === 'bass');
  const pianoTarget = rawTargets.find((inst) => inst === 'piano');
  const drumsTarget = rawTargets.find((inst) => inst === 'drums');
  const vocalsTarget = rawTargets.find((inst) => inst === 'vocals');
  const requestedTargets: TranscribeInstrument[] = [
    ...(guitarTarget ? [guitarTarget] : []),
    ...(bassTarget ? [bassTarget] : []),
    ...(pianoTarget ? [pianoTarget] : []),
    ...(drumsTarget ? [drumsTarget] : []),
    ...(vocalsTarget ? [vocalsTarget] : []),
  ];
  const primaryInstrument: TranscribeInstrument =
    requestedTargets.length > 0
      ? requestedTargets[0]
      : isInstrumentImplemented(payload.instrument ?? prefs.instrument)
        ? (payload.instrument ?? prefs.instrument)
        : 'guitar-6';

  const baseSettings = resolveInitialMusicalSettings({
    ...payload,
    instrument: primaryInstrument,
  });

  const separatorTier =
    recordingMode === 'full-mix' &&
    hwProfile.separatorTier === 'high-gpu' &&
    !isModelDemoted(hwProfile, 'stem_bs_roformer_6s')
      ? 'high-gpu'
      : 'standard';

  const detailLevel = payload.detailLevel ?? prefs.detailLevel ?? 'standard';
  const initialRoute = resolveTranscriptionRoute({
    instrument: baseSettings.instrument,
    tuningId: baseSettings.tuningId,
    ...(baseSettings.customTuning ? { customTuning: baseSettings.customTuning } : {}),
    guitarTone,
    modelTier,
    recordingMode,
    separatorTier,
    hardwareTier: hwProfile.tier,
    detailLevel,
    hasShaderF16: Boolean(hwProfile.hasShaderF16 && hwProfile.fp16ProbePassed),
    demotedModels,
    ...(recordingMode === 'full-mix' && requestedTargets.length > 0
      ? { targets: requestedTargets }
      : {}),
  });

  const modelsBaseUrl = getTranscribeModelsBaseUrl();
  const extraRuntimeUrls = [import.meta.url, getTranscribeWorkerScriptUrl()];

  const { manifest, effectiveRoute: route, downgradedForQuota } =
    await ensureTranscribeAssetsCached({
      route: initialRoute,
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
          hasUncachedStem: p.hasUncachedStem,
        });
      },
    });

  if (downgradedForQuota) {
    markDesktopHighGpuSeparatorUnavailable();
  }

  const engine = options.engine ?? getSharedEngine();
  let rawEngineOut: RawTranscriptionResult;
  let isolatedStem: IsolatedStemAudio | undefined;
  const isolatedStemsByInstrument: Partial<Record<TranscribeInstrument, IsolatedStemAudio>> = {};

  if (route.recordingMode === 'full-mix' && route.stemModelId) {
    onProgress?.({ phase: 'separating', percent: 0 });
    const stereo = await sliceAudioFileToStereo44100(
      payload.file,
      payload.startSec,
      payload.endSec,
      signal,
    );

    rawEngineOut = await engine.transcribe(
      {
        pcm22050Mono: new Float32Array(0),
        stereo44100: { left: stereo.left, right: stereo.right },
        sampleRate: 22050,
        durationSec: stereo.durationSec,
        route,
        modelsBaseUrl,
        manifest,
      },
      {
        signal,
        backendTier,
        demotedModels,
        onProgress,
      },
    );

    const activeGuitarInst: TranscribeInstrument =
      guitarTarget ??
      (getStemForInstrument(baseSettings.instrument) === 'guitar'
        ? baseSettings.instrument
        : 'guitar-6');
    const activeBassInst: TranscribeInstrument =
      bassTarget ?? (isBassInstrument(baseSettings.instrument) ? baseSettings.instrument : 'bass-4');

    const stemToInstrumentMap: Record<
      'guitar' | 'bass' | 'piano' | 'drums' | 'vocals',
      TranscribeInstrument
    > = {
      guitar: activeGuitarInst,
      bass: activeBassInst,
      piano: 'piano',
      drums: 'drums',
      vocals: 'vocals',
    };

    if (rawEngineOut.isolatedStemWavBuffers) {
      for (const stemKey of ['guitar', 'bass', 'piano', 'drums', 'vocals'] as const) {
        const buf = rawEngineOut.isolatedStemWavBuffers[stemKey];
        if (buf && buf.byteLength > 44) {
          isolatedStemsByInstrument[stemToInstrumentMap[stemKey]] = {
            wavBlob: new Blob([buf], { type: 'audio/wav' }),
            sampleRate: 44100,
            durationSec: stereo.durationSec,
            targetStem: stemKey,
          };
        }
      }
    }

    if (rawEngineOut.isolatedStemWavBuffer && rawEngineOut.isolatedStemWavBuffer.byteLength > 44) {
      const rawTargetStem = route.stemTarget ?? getStemForInstrument(baseSettings.instrument);
      const targetStem: 'guitar' | 'bass' | 'piano' | 'drums' | 'vocals' =
        rawTargetStem === 'bass' ||
        rawTargetStem === 'piano' ||
        rawTargetStem === 'drums' ||
        rawTargetStem === 'vocals' ||
        rawTargetStem === 'guitar'
          ? rawTargetStem
          : 'guitar';
      const targetInst: TranscribeInstrument = stemToInstrumentMap[targetStem];
      isolatedStem = isolatedStemsByInstrument[targetInst] ?? {
        wavBlob: new Blob([rawEngineOut.isolatedStemWavBuffer], { type: 'audio/wav' }),
        sampleRate: 44100,
        durationSec: stereo.durationSec,
        targetStem,
      };
      if (!isolatedStemsByInstrument[targetInst]) {
        isolatedStemsByInstrument[targetInst] = isolatedStem;
      }
    } else {
      isolatedStem = isolatedStemsByInstrument[baseSettings.instrument];
    }
  } else {
    onProgress?.({ phase: 'transcribing', percent: 0 });

    const wantsFullBandwidth44k =
      route.noteEngine === 'adtof' ||
      route.noteEngine === 'game' ||
      route.noteEngine === 'transkun';

    if (wantsFullBandwidth44k) {
      const sliced44 = await sliceAudioFileToMono44100(
        payload.file,
        payload.startSec,
        payload.endSec,
        signal,
      );

      rawEngineOut = await engine.transcribe(
        {
          pcm22050Mono: new Float32Array(0),
          pcm44100Mono: sliced44.pcm44100Mono,
          sampleRate: 44100,
          durationSec: sliced44.durationSec,
          tuningOffsetCents: 0,
          route,
          modelsBaseUrl,
          manifest,
        },
          {
            signal,
            backendTier,
            demotedModels,
            onProgress,
          },
      );
    } else {
      const sliced = await sliceAudioFileToMono22050(
        payload.file,
        payload.startSec,
        payload.endSec,
        signal,
      );

      const tuningOffsetCents =
        baseSettings.instrument === 'vocals' || baseSettings.instrument === 'drums'
          ? 0
          : estimateTuningOffsetCents(sliced.pcm22050Mono, sliced.sampleRate, {
              instrument: baseSettings.instrument,
            });

      rawEngineOut = await engine.transcribe(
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
            demotedModels,
            onProgress,
          },
      );
    }
  }

  if (rawEngineOut.stemFallbackUsed) {
    markDesktopHighGpuSeparatorUnavailable();
    recordModelDemotion({
      modelKey: 'stem_bs_roformer_6s',
      reason: 'driver',
      profile: hwProfile,
    });
  }

  if (rawEngineOut.demotedModels && rawEngineOut.demotedModels.length > 0) {
    let latestProfile: HardwareCapabilityProfile | null = hwProfile;
    for (const d of rawEngineOut.demotedModels) {
      latestProfile =
        recordModelDemotion({
          modelKey: d.modelKey,
          reason: d.reason,
          profile: latestProfile,
        }) ?? latestProfile;
    }
  }

  // Strip transient WAV transfer buffers and internal demotion latches from `raw`
  const {
    isolatedStemWavBuffer: _droppedWav,
    isolatedStemWavBuffers: _droppedWavs,
    demotedModels: _droppedDemotions,
    ...cleanRawBase
  } = rawEngineOut;
  void _droppedWav;
  void _droppedWavs;
  void _droppedDemotions;

  const normalizedBeats = applyNaturalTempoPrior(cleanRawBase.beats);
  const raw: RawTranscriptionResult =
    normalizedBeats === cleanRawBase.beats
      ? cleanRawBase
      : { ...cleanRawBase, beats: normalizedBeats };

  const detectedBpm = resolveInitialDetectedBpm(raw.beats);
  const detectedMeter = raw.detectedMeter ?? inferDetectedMeter(raw.beats);
  const hasConfidentBeats =
    raw.beats.confidence >= BEAT_CONFIDENCE_FLOOR && raw.beats.beatsSec.length >= 4;

  const buildTrackSettings = (
    inst: TranscribeInstrument,
    trackNotes: RawTranscriptionResult['notes'],
    trackMeterOverride?: RawTranscriptionResult['detectedMeter'],
  ): MusicalTranscribeSettings => {
    const instBase =
      inst === baseSettings.instrument
        ? baseSettings
        : resolveInitialMusicalSettings({
            fileName: payload.fileName,
            songContext: payload.songContext,
            instrument: inst,
          });
    const hasDetectedFingerings =
      instBase.instrument === 'guitar-6' &&
      instBase.tuningId === 'guitar-standard' &&
      instBase.capo === 0 &&
      trackNotes.some((n) => n.detectedString !== undefined && n.detectedFret !== undefined);

    return {
      ...instBase,
      bpm: detectedBpm,
      meter: trackMeterOverride ?? detectedMeter,
      followTempoDrift: route.recordingMode === 'solo' && hasConfidentBeats,
      useDetectedFingerings: hasDetectedFingerings,
    };
  };

  const tracks: TranscribedTrackData[] = [];
  if (raw.tracks && Object.keys(raw.tracks).length > 1) {
    const orderedKeys = Array.from(
      new Set<TranscribeInstrument>([
        ...requestedTargets,
        ...(Object.keys(raw.tracks) as TranscribeInstrument[]),
      ]),
    ).filter((inst) => Boolean(raw.tracks?.[inst]));
    for (const inst of orderedKeys) {
      const tr = raw.tracks[inst]!;
      const trackRaw: RawTranscriptionResult = {
        ...raw,
        notes: tr.notes,
        chords: tr.chords,
        noteEngine: tr.noteEngine,
        ...(tr.tuningOffsetCents !== undefined ? { tuningOffsetCents: tr.tuningOffsetCents } : {}),
        ...(tr.detectedKeySignature ? { detectedKeySignature: tr.detectedKeySignature } : {}),
        ...(tr.detectedMeter ? { detectedMeter: tr.detectedMeter } : {}),
        tracks: undefined,
      };
      const trackSettings = buildTrackSettings(inst, tr.notes, tr.detectedMeter);
      const trackStem = isolatedStemsByInstrument[inst];
      tracks.push({
        instrument: inst,
        raw: trackRaw,
        initialSettings: trackSettings,
        ...(trackStem ? { isolatedStem: trackStem } : {}),
      });
    }
  }

  const settings = buildTrackSettings(baseSettings.instrument, raw.notes, raw.detectedMeter);
  if (tracks.length === 0) {
    tracks.push({
      instrument: baseSettings.instrument,
      raw,
      initialSettings: settings,
      ...(isolatedStem ? { isolatedStem } : {}),
    });
  }

  const primaryTrack = tracks[0];
  const pipelineOut = buildDraftTabFromRaw(primaryTrack.raw, primaryTrack.initialSettings);

  return {
    raw: primaryTrack.raw,
    settings: primaryTrack.initialSettings,
    ...(primaryTrack.isolatedStem ? { isolatedStem: primaryTrack.isolatedStem } : {}),
    tracks,
    ...pipelineOut,
  };
}
