import * as alphaTab from '@coderline/alphatab';
import { describe, expect, it, vi } from 'vitest';
import { applyCommittedCleanupToDraft } from '../cleanupEngine';
import { DEFAULT_MUSICAL_SETTINGS } from '../draftDocument';
import { emitAlphaTex } from '../emitAlphaTex';
import { emitAsciiTab } from '../emitAsciiTab';
import {
  LARSNET_DRUM_SUBSTEM_ASSET_IDS,
  T3_HIGH_DETAIL_ASSET_IDS,
  areT3HighDetailAssetsCached,
  getRequiredModelAssetIds,
  resolveTranscriptionRoute,
  type TranscribeModelManifest,
} from '../modelCache';
import { buildDraftTabFromRaw } from '../pipeline';
import {
  applyDrumHitVelocities,
  classifyCymbalRideVsCrash,
  classifyTomPitchBand,
  decodeLarsNetEnhancedDrumHits,
} from './adtofDsp';
import {
  LARSNET_STEM_ORDER,
  runLarsNetSequentialStems,
  type LarsNetOrtModuleLike,
} from './larsNetDsp';
import type { OpfsDirectoryHandleLike } from '../transcriptionStorage';
import type { RawTranscriptionResult } from './types';

function makeSineBurst(
  sampleRate: number,
  durationSec: number,
  onsetSec: number,
  freqHz: number,
  decaySec: number,
  amplitude = 0.85,
): Float32Array {
  const n = Math.floor(sampleRate * durationSec);
  const out = new Float32Array(n);
  const start = Math.floor(onsetSec * sampleRate);
  const len = Math.min(n - start, Math.floor(Math.max(0.08, decaySec * 5) * sampleRate));
  for (let i = 0; i < len; i += 1) {
    const t = i / sampleRate;
    out[start + i] += amplitude * Math.exp(-t / decaySec) * Math.sin(2 * Math.PI * freqHz * t);
  }
  return out;
}

function makeNoiseBurst(
  sampleRate: number,
  durationSec: number,
  onsetSec: number,
  decaySec: number,
  amplitude = 0.85,
  seed = 7,
): Float32Array {
  const n = Math.floor(sampleRate * durationSec);
  const out = new Float32Array(n);
  const start = Math.floor(onsetSec * sampleRate);
  const len = Math.min(n - start, Math.floor(Math.max(0.12, decaySec * 4) * sampleRate));
  let s = seed >>> 0;
  for (let i = 0; i < len; i += 1) {
    s = (Math.imul(1664525, s) + 1013904223) >>> 0;
    const white = (s / 0xffffffff) * 2 - 1;
    const t = i / sampleRate;
    out[start + i] += amplitude * Math.exp(-t / decaySec) * white;
  }
  return out;
}

describe('Engine V4 drum tier routing (T0–T3), LarsNet sequential lifecycle & engraving parity', () => {
  it('routes T0/T1 unchanged, T2 Full-mix drums to SCNet-XL, and T3 High detail to LarsNet sub-stems', () => {
    // T0 Mobile Solo Drums -> unchanged lightweight ADTOF only
    const t0Solo = resolveTranscriptionRoute({
      instrument: 'drums',
      tuningId: 'guitar-standard',
      guitarTone: 'clean',
      modelTier: 'mobile',
      recordingMode: 'solo',
      hardwareTier: 'T0',
      detailLevel: 'high-detail', // strictly ignored on T0
    });
    expect(t0Solo.noteEngine).toBe('adtof');
    expect(t0Solo.stemModelId).toBeUndefined();
    expect(t0Solo.useLarsNetSubStems).toBeFalsy();
    expect(t0Solo.allowAutoDeReverb).toBeFalsy();

    // T1 Desktop CPU Full-mix Drums -> unchanged SCNet Base FP16
    const t1FullMix = resolveTranscriptionRoute({
      instrument: 'drums',
      tuningId: 'guitar-standard',
      guitarTone: 'clean',
      modelTier: 'desktop',
      recordingMode: 'full-mix',
      targets: ['drums'],
      hardwareTier: 'T1',
      detailLevel: 'high-detail', // strictly ignored on T1
    });
    expect(t1FullMix.stemModelId).toBe('stem_scnet_base');
    expect(t1FullMix.drumStemModelId).toBeUndefined();
    expect(t1FullMix.useLarsNetSubStems).toBeFalsy();
    expect(t1FullMix.allowAutoDeReverb).toBeFalsy();

    // T2 Desktop WebGPU Full-mix Drums only -> SCNet-XL primary + SCNet Base fallback
    const t2DrumsOnly = resolveTranscriptionRoute({
      instrument: 'drums',
      tuningId: 'guitar-standard',
      guitarTone: 'clean',
      modelTier: 'desktop',
      recordingMode: 'full-mix',
      targets: ['drums'],
      separatorTier: 'high-gpu',
      hardwareTier: 'T2',
      detailLevel: 'standard',
    });
    expect(t2DrumsOnly.stemModelId).toBe('stem_scnet_xl');
    expect(t2DrumsOnly.fallbackStemModelId).toBe('stem_scnet_base');
    expect(t2DrumsOnly.allowAutoDeReverb).toBe(true);
    expect(t2DrumsOnly.useLarsNetSubStems).toBeFalsy();
    expect(getRequiredModelAssetIds(t2DrumsOnly, 'webgpu')).toContain('stem_scnet_xl');

    // T2 Desktop WebGPU Full-mix Guitar + Drums -> BS-RoFormer-SW for guitar + sequential SCNet-XL for drums
    const t2GuitarAndDrums = resolveTranscriptionRoute({
      instrument: 'guitar-6',
      tuningId: 'guitar-standard',
      guitarTone: 'clean',
      modelTier: 'desktop',
      recordingMode: 'full-mix',
      targets: ['guitar-6', 'drums'],
      separatorTier: 'high-gpu',
      hardwareTier: 'T2',
      detailLevel: 'standard',
    });
    expect(t2GuitarAndDrums.stemModelId).toBe('stem_bs_roformer_6s');
    expect(t2GuitarAndDrums.drumStemModelId).toBe('stem_scnet_xl');
    const t2ComboIds = getRequiredModelAssetIds(t2GuitarAndDrums, 'webgpu');
    expect(t2ComboIds).toContain('stem_bs_roformer_6s');
    expect(t2ComboIds).toContain('stem_scnet_xl');

    // T3 Desktop High detail Solo Drums -> LarsNet 5-stem enabled
    const t3HighDetailSolo = resolveTranscriptionRoute({
      instrument: 'drums',
      tuningId: 'guitar-standard',
      guitarTone: 'clean',
      modelTier: 'desktop',
      recordingMode: 'solo',
      hardwareTier: 'T3',
      detailLevel: 'high-detail',
    });
    expect(t3HighDetailSolo.useLarsNetSubStems).toBe(true);
    expect(t3HighDetailSolo.allowAutoDeReverb).toBe(true);
    const t3SoloIds = getRequiredModelAssetIds(t3HighDetailSolo, 'webgpu');
    for (const id of LARSNET_DRUM_SUBSTEM_ASSET_IDS) {
      expect(t3SoloIds).toContain(id);
    }

    // Demoted T3 / SCNet-XL / De-Reverb latches cleanly fall back to Standard / SCNet Base / off
    const t3Demoted = resolveTranscriptionRoute({
      instrument: 'drums',
      tuningId: 'guitar-standard',
      guitarTone: 'clean',
      modelTier: 'desktop',
      recordingMode: 'full-mix',
      targets: ['drums'],
      separatorTier: 'high-gpu',
      hardwareTier: 'T3',
      detailLevel: 'high-detail',
      demotedModels: ['t3_high_detail', 'stem_scnet_xl', 'dereverb_mbr'],
    });
    expect(t3Demoted.useLarsNetSubStems).toBeFalsy();
    expect(t3Demoted.stemModelId).toBe('stem_scnet_base');
    expect(t3Demoted.allowAutoDeReverb).toBeFalsy();
  });

  it('runs LarsNet 5 U-Nets strictly sequentially with session.release() between every stem', async () => {
    let activeSessions = 0;
    let peakActiveSessions = 0;
    const events: string[] = [];

    class FakeTensor {
      constructor(
        public readonly type: string,
        public readonly data: Float32Array,
        public readonly dims: readonly number[],
      ) {}
    }

    const fakeOrt: LarsNetOrtModuleLike = {
      Tensor: FakeTensor,
      InferenceSession: {
        create: async (_bytes) => {
          activeSessions += 1;
          peakActiveSessions = Math.max(peakActiveSessions, activeSessions);
          const idx = events.filter((e) => e.startsWith('create')).length;
          events.push(`create:${idx}`);
          return {
            inputNames: ['input'],
            outputNames: ['output'],
            run: async (feeds) => {
              const input = feeds.input as { data: Float32Array; dims: readonly number[] };
              // Unity mask output (all 0.5)
              const out = new Float32Array(input.data.length);
              out.fill(0.5);
              return { output: { data: out, dims: input.dims } };
            },
            release: async () => {
              activeSessions -= 1;
              events.push(`release:${idx}`);
            },
          };
        },
      },
    };

    const left = new Float32Array(44100).fill(0.05);
    const right = new Float32Array(44100).fill(0.05);

    const stems = await runLarsNetSequentialStems({
      ort: fakeOrt,
      left44100: left,
      right44100: right,
      loadStemModelBytes: async (stemName) => {
        events.push(`load:${stemName}`);
        return new Uint8Array([1, 2, 3, 4]).buffer;
      },
    });

    // Strictly sequential VRAM discipline: never more than 1 LarsNet U-Net loaded at once
    expect(peakActiveSessions).toBe(1);
    expect(activeSessions).toBe(0);
    for (const stemName of LARSNET_STEM_ORDER) {
      expect(stems[stemName]).toHaveLength(44100);
      expect(Number.isFinite(stems[stemName][1000])).toBe(true);
    }
    // Verify release happened strictly before next create for all 5 stems
    for (let i = 0; i < 4; i += 1) {
      expect(events.indexOf(`release:${i}`)).toBeLessThan(events.indexOf(`create:${i + 1}`));
    }
  });

  it('classifies High/Mid/Floor toms, Ride vs. Crash, ghost vs. accented snare, and preserves 35 ms double-trigger suppression', () => {
    const SR = 44100;
    // Tom spectral pitch classification (signature: pcm, hitTimeSec, sampleRate)
    const highTom = makeSineBurst(SR, 1.0, 0.2, 195, 0.14);
    const midTom = makeSineBurst(SR, 1.0, 0.2, 128, 0.16);
    const floorTom = makeSineBurst(SR, 1.0, 0.2, 78, 0.2);
    expect(classifyTomPitchBand(highTom, 0.2, SR)).toBe('tom-high');
    expect(classifyTomPitchBand(midTom, 0.2, SR)).toBe('tom-mid');
    expect(classifyTomPitchBand(floorTom, 0.2, SR)).toBe('tom-floor');

    // Ride (clear tonal ping) vs. Crash (broadband splash wash)
    const ridePing = makeSineBurst(SR, 1.5, 0.2, 2600, 0.25, 0.7);
    const crashWash = makeNoiseBurst(SR, 1.5, 0.2, 0.65, 0.9, 99);
    expect(classifyCymbalRideVsCrash(ridePing, 0.2, SR)).toBe('ride');
    expect(classifyCymbalRideVsCrash(crashWash, 0.2, SR)).toBe('crash');

    // Velocity & ghost/accent discrimination on snare stem
    const snareAudio = new Float32Array(SR * 3);
    const loud1 = makeNoiseBurst(SR, 3.0, 0.5, 0.04, 0.95, 11);
    const ghost = makeNoiseBurst(SR, 3.0, 1.0, 0.03, 0.15, 22);
    const loud2 = makeNoiseBurst(SR, 3.0, 1.5, 0.04, 0.9, 33);
    const norm = makeNoiseBurst(SR, 3.0, 2.0, 0.035, 0.52, 44);
    for (let i = 0; i < snareAudio.length; i += 1) {
      snareAudio[i] = loud1[i] + ghost[i] + loud2[i] + norm[i];
    }
    const silentStem = new Float32Array(SR * 3);

    const hits = applyDrumHitVelocities(
      [
        { startSec: 0.5, endSec: 0.58, midiPitch: 38, confidence: 0.92, drumPiece: 'snare' },
        { startSec: 1.0, endSec: 1.08, midiPitch: 38, confidence: 0.65, drumPiece: 'snare' },
        { startSec: 1.5, endSec: 1.58, midiPitch: 38, confidence: 0.91, drumPiece: 'snare' },
        { startSec: 2.0, endSec: 2.08, midiPitch: 38, confidence: 0.8, drumPiece: 'snare' },
      ],
      { kick: silentStem, snare: snareAudio, toms: silentStem, hihat: silentStem, cymbals: silentStem },
      SR,
    );
    expect(hits[1].drumDynamics).toBe('ghost');
    expect(hits[0].velocity!).toBeGreaterThan(hits[1].velocity! + 30);

    // LarsNet enhanced decoder with 5 sub-stems + 35 ms double-trigger suppression + 45 ms snare flam retention
    const kickStem = makeSineBurst(SR, 3.0, 0.1, 62, 0.1, 0.9);
    const tomsStem = new Float32Array(SR * 3);
    const tHigh = makeSineBurst(SR, 3.0, 0.75, 195, 0.12, 0.85);
    const tFloor = makeSineBurst(SR, 3.0, 1.25, 76, 0.18, 0.85);
    for (let i = 0; i < tomsStem.length; i += 1) tomsStem[i] = tHigh[i] + tFloor[i];
    const hhStem = new Float32Array(SR * 3);
    const hhClosed = makeNoiseBurst(SR, 3.0, 0.3, 0.012, 0.75, 51);
    const hhOpen = makeNoiseBurst(SR, 3.0, 1.75, 0.65, 0.75, 52);
    for (let i = 0; i < hhStem.length; i += 1) hhStem[i] = hhClosed[i] + hhOpen[i];
    const cymStem = new Float32Array(SR * 3);
    const cRide = makeSineBurst(SR, 3.0, 0.5, 2550, 0.22, 0.7);
    const cCrash = makeNoiseBurst(SR, 3.0, 2.0, 0.65, 0.9, 53);
    for (let i = 0; i < cymStem.length; i += 1) cymStem[i] = cRide[i] + cCrash[i];

    // Build synthetic 100 FPS ADTOF activations [numFrames=300, 5 classes: 0=kick,1=snare,2=tom,3=hihat,4=cymbal]
    const numFrames = 300;
    const activations = new Float32Array(numFrames * 5);
    const putPeak = (sec: number, cls: number, val: number) => {
      const f = Math.round(sec * 100);
      if (f >= 0 && f < numFrames) activations[f * 5 + cls] = val;
    };
    putPeak(0.1, 0, 0.9); // kick
    putPeak(0.12, 0, 0.55); // 20 ms kick double-trigger -> suppressed (< 35 ms)
    putPeak(0.3, 3, 0.85); // closed hi-hat (class 3 = hihat)
    putPeak(0.5, 4, 0.85); // ride cymbal
    putPeak(0.75, 2, 0.85); // high tom (class 2 = tom)
    putPeak(0.95, 1, 0.65); // snare flam grace (50 ms before main hit -> preserved!)
    putPeak(1.0, 1, 0.92); // snare main
    putPeak(1.25, 2, 0.85); // floor tom (class 2 = tom)
    putPeak(1.75, 3, 0.88); // open hi-hat (class 3 = hihat)
    putPeak(2.0, 4, 0.92); // crash cymbal

    const enhanced = decodeLarsNetEnhancedDrumHits(
      activations,
      numFrames,
      {
        kick: kickStem,
        snare: snareAudio,
        toms: tomsStem,
        hihat: hhStem,
        cymbals: cymStem,
      },
      3.0,
      SR,
    );

    // Kick double-trigger suppressed -> only 1 kick
    expect(enhanced.filter((h) => h.drumPiece === 'kick')).toHaveLength(1);
    // 50 ms snare flam preserved -> 2 snares
    expect(enhanced.filter((h) => h.drumPiece === 'snare')).toHaveLength(2);
    // High & Floor toms distinguished
    expect(enhanced.some((h) => h.drumPiece === 'tom-high')).toBe(true);
    expect(enhanced.some((h) => h.drumPiece === 'tom-floor')).toBe(true);
    // Ride & Crash distinguished
    expect(enhanced.some((h) => h.drumPiece === 'ride')).toBe(true);
    expect(enhanced.some((h) => h.drumPiece === 'crash')).toBe(true);
    // Open & closed hi-hat distinguished
    expect(enhanced.some((h) => h.drumPiece === 'hihat-open')).toBe(true);
    expect(enhanced.some((h) => h.drumPiece === 'hihat-closed')).toBe(true);

    // Full alphaTab 1.9 + Gp7Exporter + ASCII Drum Tab + 5-row cleanupEngine parity
    const rawDrums: RawTranscriptionResult = {
      engineId: 'adtof_drums+larsnet_5s+beat_this_final0',
      backendUsed: 'webgpu',
      durationSec: 2.5,
      elapsedMs: 42,
      beats: {
        beatsSec: [0, 0.5, 1.0, 1.5, 2.0],
        downbeatsSec: [0, 2.0],
        estimatedBpm: 120,
        confidence: 0.92,
      },
      notes: [
        { startSec: 0.0, endSec: 0.1, midiPitch: 36, confidence: 0.95, drumPiece: 'kick', velocity: 0.9, drumDynamics: 'accent' },
        { startSec: 0.0, endSec: 0.1, midiPitch: 49, confidence: 0.9, drumPiece: 'crash', velocity: 0.9 },
        { startSec: 0.5, endSec: 0.6, midiPitch: 51, confidence: 0.85, drumPiece: 'ride', velocity: 0.7 },
        { startSec: 0.5, endSec: 0.6, midiPitch: 38, confidence: 0.75, drumPiece: 'snare', velocity: 0.28, drumDynamics: 'ghost' },
        { startSec: 1.0, endSec: 1.1, midiPitch: 38, confidence: 0.95, drumPiece: 'snare', velocity: 0.95, drumDynamics: 'accent' },
        { startSec: 1.25, endSec: 1.35, midiPitch: 48, confidence: 0.85, drumPiece: 'tom-high', velocity: 0.75 },
        { startSec: 1.5, endSec: 1.6, midiPitch: 47, confidence: 0.85, drumPiece: 'tom-mid', velocity: 0.75 },
        { startSec: 1.75, endSec: 1.85, midiPitch: 41, confidence: 0.85, drumPiece: 'tom-floor', velocity: 0.8 },
      ],
    };

    const out = buildDraftTabFromRaw(rawDrums, {
      ...DEFAULT_MUSICAL_SETTINGS,
      instrument: 'drums',
      bpm: 120,
      timingGrid: '1/16',
    });

    expect(out.scoreNotation).toContain('"Crash High (Hit)"');
    expect(out.scoreNotation).toContain('"Ride (Middle)"');
    expect(out.scoreNotation).toContain('"High Tom (Hit)"');
    expect(out.scoreNotation).toContain('"Mid Tom (Hit)"');
    expect(out.scoreNotation).toContain('"Low Floor Tom (Hit)"');
    expect(out.scoreNotation).toContain('{g}');
    expect(out.scoreNotation).toContain('{ac}');

    // Round-trip through alphaTab 1.9 + Gp7Exporter
    const importer = new alphaTab.importer.AlphaTexImporter();
    importer.initFromString(out.scoreNotation, new alphaTab.Settings());
    const score = importer.readScore();
    const gp7 = new alphaTab.exporter.Gp7Exporter().export(score, new alphaTab.Settings());
    expect(gp7.byteLength).toBeGreaterThan(500);

    // ASCII Drum Tab distinguishes crash (X), ride (x), ghost snare (g), accented snare (O), and high/mid/floor toms (h/m/f)
    const ascii = emitAsciiTab(out.draft);
    expect(ascii).toContain('X');
    expect(ascii).toContain('x');
    expect(ascii).toContain('g');
    expect(ascii).toContain('O');
    expect(ascii).toContain('h');
    expect(ascii).toContain('m');
    expect(ascii).toContain('f');

    // Cleanup engine preserves expanded drum pieces cleanly
    const cleaned = applyCommittedCleanupToDraft(out.draft, {
      bars: out.draft.bars,
      barEditCounts: {},
      perBarGridOverrides: {},
      editCount: 0,
      revision: 1,
    });
    expect(emitAlphaTex(cleaned)).toBe(out.scoreNotation);
  });

  it('reports areT3HighDetailAssetsCached accurately from manifest + OPFS entries', async () => {
    const baseUrl = 'https://models.whipleash.app';
    const manifest: TranscribeModelManifest = {
      version: 4,
      ortVersion: '1.31.1',
      files: Object.fromEntries(
        T3_HIGH_DETAIL_ASSET_IDS.map((id) => [
          id,
          {
            path: `models/v4/${id}.onnx`,
            sizeBytes: 1024,
            sha256: 'a'.repeat(64),
            license: id === 'stem_scnet_xl' ? 'MIT' : 'CC-BY-NC-4.0',
            storage: 'opfs' as const,
          },
        ]),
      ),
    };

    const manifestCacheMap = new Map<string, Response>();
    manifestCacheMap.set(
      `${baseUrl}/manifest-v4.json`,
      new Response(JSON.stringify(manifest), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
    const fakeCache = {
      match: async (req: RequestInfo | URL) => {
        const key = typeof req === 'string' ? req : req instanceof URL ? req.toString() : req.url;
        const hit = manifestCacheMap.get(key);
        return hit ? hit.clone() : undefined;
      },
      put: vi.fn(),
      delete: vi.fn(),
      keys: async () => [],
    };
    const fakeCacheStorage = {
      open: async () => fakeCache as unknown as Cache,
      has: async (name: string) => name === 'whipleash-transcribe-v2',
      keys: async () => ['whipleash-transcribe-v2'],
      delete: vi.fn(),
    } as unknown as CacheStorage;

    const storedFiles = new Map<string, { size: number; textContent?: string }>();
    const fakeDir: OpfsDirectoryHandleLike = {
      getDirectoryHandle: async () => fakeDir,
      getFileHandle: async (name: string) => {
        const entry = storedFiles.get(name);
        if (!entry) throw new DOMException('Not found', 'NotFoundError');
        return {
          getFile: async () =>
            ({
              size: entry.size,
              text: async () => entry.textContent ?? '',
            }) as File,
          createWritable: vi.fn(),
        };
      },
      removeEntry: vi.fn(),
      values: () => (async function* () {})(),
    };
    const storageEnv = {
      getOpfsRoot: async () => fakeDir,
      cacheStorage: fakeCacheStorage,
    };

    expect(
      await areT3HighDetailAssetsCached({
        baseUrl,
        cacheStorage: fakeCacheStorage,
        storageEnv,
      }),
    ).toBe(false);

    for (const id of T3_HIGH_DETAIL_ASSET_IDS) {
      const dataName = `models__v4__${id}.onnx`;
      storedFiles.set(dataName, { size: 1024 });
      storedFiles.set(`${dataName}.meta.json`, {
        size: 64,
        textContent: JSON.stringify({ sha256: 'a'.repeat(64), sizeBytes: 1024 }),
      });
    }
    expect(
      await areT3HighDetailAssetsCached({
        baseUrl,
        cacheStorage: fakeCacheStorage,
        storageEnv,
      }),
    ).toBe(true);
  });
});
