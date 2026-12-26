import * as alphaTab from '@coderline/alphatab';
import { describe, expect, it, vi } from 'vitest';
import { applyCommittedCleanupToDraft } from '../cleanupEngine';
import { DEFAULT_MUSICAL_SETTINGS } from '../draftDocument';
import { emitAlphaTex } from '../emitAlphaTex';
import { emitAsciiTab } from '../emitAsciiTab';
import {
  MUSCRIPTOR_MEDIUM_ASSET_IDS,
  MUSCRIPTOR_SMALL_ASSET_IDS,
  T3_HIGH_DETAIL_ASSET_IDS,
  areT3HighDetailAssetsCached,
  getRequiredModelAssetIds,
  resolveQuotaAwareRoute,
  resolveTranscriptionRoute,
  type TranscribeModelManifest,
} from '../modelCache';
import { buildDraftTabFromRaw } from '../pipeline';
import type { OpfsDirectoryHandleLike } from '../transcriptionStorage';
import {
  declumpMonophonicBassNotes,
  fuseBassNotes,
  fuseFullMixPianoNotes,
  fuseFullMixVocalNotes,
  fuseGuitarOrUkuleleNotes,
} from './hybridFusion';
import {
  MUSCRIPTOR_ACTIVE_VOCAB_SIZE,
  MUSCRIPTOR_CHUNK_SAMPLES,
  MUSCRIPTOR_DRUM_OFFSET,
  MUSCRIPTOR_EOS_TOKEN,
  MUSCRIPTOR_MEL_FRAMES,
  MUSCRIPTOR_N_MELS,
  MUSCRIPTOR_PITCH_OFFSET,
  MUSCRIPTOR_PROGRAM_OFFSET,
  MUSCRIPTOR_SHIFT_OFFSET,
  MUSCRIPTOR_TIE_TOKEN,
  MUSCRIPTOR_VELOCITY_OFFSET,
  MuscriptorOpenNoteTracker,
  addMuscriptorSinusoidalPosEmbedding,
  buildMuscriptorCausalMask,
  buildMuscriptorForbiddenTokenMask,
  computeMuscriptorLogMelChunk,
  getMuscriptorConditioningGroups,
  runMuscriptorWebGpuTranscription,
  selectGreedyMuscriptorToken,
  type MuscriptorOrtModuleLike,
  type MuscriptorOrtTensorLike,
} from './muscriptorDsp';
import type { RawNoteCandidate, RawTranscriptionResult } from './types';
import { WebGpuInferenceFaultError, createGuardedWebGpuSession } from './webgpuRuntime';

function makeFakeMuscriptorOrt(options: {
  tokenScriptsByChunk: readonly (readonly number[])[];
  failGraphCapture?: boolean;
  injectNaNAtStep?: number;
  injectErrorScope?: 'out-of-memory' | 'validation' | 'internal';
  onSessionEvent?: (ev: string) => void;
}): {
  ort: MuscriptorOrtModuleLike;
  getPeakActiveSessions: () => number;
  getActiveSessions: () => number;
} {
  let activeSessions = 0;
  let peakActiveSessions = 0;
  let createCalls = 0;
  let chunkIdx = -1;
  let stepInChunk = 0;
  const scopeFilterStack: string[] = [];

  class FakeTensor implements MuscriptorOrtTensorLike {
    constructor(
      public readonly type: string,
      public readonly data: Float32Array | BigInt64Array,
      public readonly dims: readonly number[],
    ) {}
    dispose(): void {
      // No-op
    }
  }

  const fakeDevice = {
    pushErrorScope(filter: 'validation' | 'out-of-memory' | 'internal') {
      scopeFilterStack.push(filter);
    },
    async popErrorScope() {
      const f = scopeFilterStack.pop();
      if (options.injectErrorScope && f === options.injectErrorScope && stepInChunk >= 1) {
        return { message: `simulated ${f} fault` };
      }
      return null;
    },
  };

  const ort: MuscriptorOrtModuleLike = {
    env: {
      webgpu: {
        device: fakeDevice,
      },
    },
    Tensor: FakeTensor,
    InferenceSession: {
      create: async (_bytes, createOpts) => {
        if (options.failGraphCapture && createOpts?.enableGraphCapture) {
          options.onSessionEvent?.('graph-capture-rejected');
          throw new Error('Graph capture unsupported for dynamic dims');
        }
        createCalls += 1;
        const callId = createCalls;
        activeSessions += 1;
        peakActiveSessions = Math.max(peakActiveSessions, activeSessions);
        const isCond = createOpts?.executionProviders?.[0] === 'wasm';
        options.onSessionEvent?.(
          `create:${isCond ? 'cond' : 'dec'}:${callId}:gc=${Boolean(createOpts?.enableGraphCapture)}`,
        );

        return {
          inputNames: isCond
            ? ['mel_frames', 'inst_group_ids']
            : ['hidden_in', 'past_k', 'past_v', 'attn_mask'],
          outputNames: isCond
            ? ['cond_embeds', 'tok_emb_table']
            : ['logits', 'present_k', 'present_v'],
          run: async (feeds): Promise<Record<string, MuscriptorOrtTensorLike>> => {
            if (isCond) {
              const instDims = feeds.inst_group_ids.dims;
              const numInst = Number(instDims[1] ?? 1);
              const condLen = MUSCRIPTOR_MEL_FRAMES + 1 + numInst;
              const dim = 64;
              const condData = new Float32Array(condLen * dim).fill(0.05);
              const tokTable = new Float32Array((MUSCRIPTOR_ACTIVE_VOCAB_SIZE + 1) * dim).fill(0.02);
              return {
                cond_embeds: new FakeTensor('float32', condData, [1, condLen, dim]),
                tok_emb_table: new FakeTensor('float32', tokTable, [
                  MUSCRIPTOR_ACTIVE_VOCAB_SIZE + 1,
                  dim,
                ]),
              };
            }

            const tQ = Number(feeds.hidden_in.dims[1] ?? 1);
            const pastDims = feeds.past_k.dims;
            const tPast = Number(pastDims[3] ?? 1);
            if (tQ > 1) {
              chunkIdx += 1;
              stepInChunk = 0;
            }
            const script = options.tokenScriptsByChunk[chunkIdx] ?? [MUSCRIPTOR_EOS_TOKEN];
            const emitTok =
              stepInChunk < script.length ? script[stepInChunk] : MUSCRIPTOR_EOS_TOKEN;
            stepInChunk += 1;

            const logits = new Float32Array(MUSCRIPTOR_ACTIVE_VOCAB_SIZE).fill(-5.0);
            logits[emitTok] = 10.0;
            if (options.injectNaNAtStep !== undefined && stepInChunk === options.injectNaNAtStep) {
              logits[emitTok] = Number.NaN;
            }

            const newT = tPast + tQ;
            const kvSize =
              Number(pastDims[0]) *
              Number(pastDims[1]) *
              Number(pastDims[2]) *
              newT *
              Number(pastDims[4]);
            const nextDims = [
              Number(pastDims[0]),
              Number(pastDims[1]),
              Number(pastDims[2]),
              newT,
              Number(pastDims[4]),
            ];
            return {
              logits: new FakeTensor('float32', logits, [1, MUSCRIPTOR_ACTIVE_VOCAB_SIZE]),
              present_k: new FakeTensor('float32', new Float32Array(kvSize), nextDims),
              present_v: new FakeTensor('float32', new Float32Array(kvSize), nextDims),
            };
          },
          release: async () => {
            activeSessions -= 1;
            options.onSessionEvent?.(`release:${isCond ? 'cond' : 'dec'}:${callId}`);
          },
        };
      },
    },
  };

  return {
    ort,
    getPeakActiveSessions: () => peakActiveSessions,
    getActiveSessions: () => activeSessions,
  };
}

describe('Phase 2.4-6: MuScriptor DSP, WebGPU KV-Cache Lifecycle & Hybrid Specialist Fusion', () => {
  it('computes exact 512-bin HTK log-mel frames with frame-500 zero masking and valid sinusoidal positions', () => {
    const chunk = new Float32Array(MUSCRIPTOR_CHUNK_SAMPLES);
    for (let i = 0; i < chunk.length; i += 1) {
      chunk[i] = 0.25 * Math.sin((2 * Math.PI * 440 * i) / 16_000);
    }
    const mel = computeMuscriptorLogMelChunk(chunk);
    expect(mel).toHaveLength(MUSCRIPTOR_MEL_FRAMES * MUSCRIPTOR_N_MELS);
    // Frames 0..499 are finite negative/positive log energies; frame 500 is strictly 0.0
    for (let i = 0; i < 500 * MUSCRIPTOR_N_MELS; i += 37) {
      expect(Number.isFinite(mel[i])).toBe(true);
    }
    for (let m = 0; m < MUSCRIPTOR_N_MELS; m += 1) {
      expect(mel[500 * MUSCRIPTOR_N_MELS + m]).toBe(0);
    }

    // Sinusoidal position embeddings match exact cos/sin at offset 0 and > 2048 (FP32 precision)
    const hidden = new Float32Array(2 * 8);
    addMuscriptorSinusoidalPosEmbedding(hidden, 2, 8, 2049);
    expect(hidden[0]).not.toBe(hidden[8]); // distinct odd positions above 2048
    expect(hidden.every((v) => Number.isFinite(v))).toBe(true);

    // Causal mask strictly masks dummy slot 0 and future keys
    const mask = buildMuscriptorCausalMask(1, 3, true);
    expect(mask[0]).toBeLessThan(-1e8); // dummy slot 0 masked
    expect(mask[1]).toBe(0); // q=0 attends to k=1 (itself)
    expect(mask[2]).toBeLessThan(-1e8); // q=0 masks future k=2
  });

  it('enforces MT3_FULL_PLUS hard instrument masking and multi-chunk tie-prologue stitching', () => {
    const { groupIds, allowedPrograms } = getMuscriptorConditioningGroups(['guitar-6', 'bass-4']);
    expect(groupIds).toEqual([4, 5, 6, 7, 8]);
    expect(allowedPrograms.has(24)).toBe(true);
    expect(allowedPrograms.has(33)).toBe(true);
    expect(allowedPrograms.has(0)).toBe(false); // piano disallowed

    const forbidden = buildMuscriptorForbiddenTokenMask(allowedPrograms, 1395);
    expect(forbidden[MUSCRIPTOR_PROGRAM_OFFSET + 24]).toBe(0); // acoustic_guitar allowed
    expect(forbidden[MUSCRIPTOR_PROGRAM_OFFSET + 0]).toBe(1); // piano forbidden
    expect(forbidden[MUSCRIPTOR_DRUM_OFFSET + 36]).toBe(1); // drums forbidden
    expect(forbidden[1393]).toBe(1); // reserved OOV forbidden
    expect(forbidden[1394]).toBe(1);

    // Greedy selection skips forbidden highest logit and selects valid allowed token
    const logits = new Float32Array(1395).fill(-10);
    logits[MUSCRIPTOR_PROGRAM_OFFSET + 0] = 99; // forbidden piano
    logits[MUSCRIPTOR_PROGRAM_OFFSET + 24] = 5; // allowed guitar
    expect(selectGreedyMuscriptorToken(logits, forbidden)).toBe(MUSCRIPTOR_PROGRAM_OFFSET + 24);

    // OpenNoteTracker stitches a sustained guitar note cleanly across chunk 0 -> chunk 1 boundary
    const tracker = new MuscriptorOpenNoteTracker();
    tracker.beginChunk(0, 5.0);
    // Prologue: empty -> tie, then shift 100 (1.0s), program 24 (guitar), vel 1, pitch 64 (E4)
    for (const tok of [
      MUSCRIPTOR_TIE_TOKEN,
      MUSCRIPTOR_SHIFT_OFFSET + 100,
      MUSCRIPTOR_PROGRAM_OFFSET + 24,
      MUSCRIPTOR_VELOCITY_OFFSET + 1,
      MUSCRIPTOR_PITCH_OFFSET + 64,
    ]) {
      tracker.feedToken(tok);
    }

    // Teacher-forced tie prologue for chunk 1 declares (24, 64) sustained
    const tiePrologue = tracker.buildTieSectionTokenIds();
    expect(tiePrologue).toEqual([
      MUSCRIPTOR_PROGRAM_OFFSET + 24,
      MUSCRIPTOR_PITCH_OFFSET + 64,
      MUSCRIPTOR_TIE_TOKEN,
    ]);

    tracker.beginChunk(5.0, null);
    for (const tok of tiePrologue) tracker.feedToken(tok);
    // Chunk 1 closes E4 at 5.5s (shift 50, vel 0, pitch 64)
    for (const tok of [
      MUSCRIPTOR_SHIFT_OFFSET + 50,
      MUSCRIPTOR_PROGRAM_OFFSET + 24,
      MUSCRIPTOR_VELOCITY_OFFSET + 0,
      MUSCRIPTOR_PITCH_OFFSET + 64,
    ]) {
      tracker.feedToken(tok);
    }

    const notes = tracker.finish(6.0);
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatchObject({
      family: 'guitar',
      pitch: 64,
      startSec: 1.0,
      endSec: 5.5,
    });
  });

  it('runs MuScriptor sequentially (peak sessions = 1), falls back from rejected Graph Capture, and terminates on EOS or maxTokens', async () => {
    const events: string[] = [];
    const { ort, getPeakActiveSessions, getActiveSessions } = makeFakeMuscriptorOrt({
      failGraphCapture: true,
      onSessionEvent: (e) => events.push(e),
      tokenScriptsByChunk: [
        [
          MUSCRIPTOR_TIE_TOKEN,
          MUSCRIPTOR_SHIFT_OFFSET + 50, // 0.5s
          MUSCRIPTOR_PROGRAM_OFFSET + 26, // clean electric guitar
          MUSCRIPTOR_VELOCITY_OFFSET + 1,
          MUSCRIPTOR_PITCH_OFFSET + 60, // C4
          MUSCRIPTOR_SHIFT_OFFSET + 150, // 1.5s
          MUSCRIPTOR_VELOCITY_OFFSET + 0,
          MUSCRIPTOR_PITCH_OFFSET + 60,
          MUSCRIPTOR_EOS_TOKEN,
        ],
      ],
    });

    const pcm16k = new Float32Array(32_000).fill(0.1); // 2.0 s
    const res = await runMuscriptorWebGpuTranscription({
      ort,
      variant: 'small',
      condModelBytes: new ArrayBuffer(16),
      decoderModelBytes: new ArrayBuffer(16),
      pcm16000: pcm16k,
      durationSec: 2.0,
      targets: ['guitar-6'],
      enableGraphCapture: true,
      hasExternalGpuIoBuffers: true,
    });

    // Strict sequential VRAM lifecycle: cond released BEFORE decoder created, peak sessions = 1, end = 0
    expect(getPeakActiveSessions()).toBe(1);
    expect(getActiveSessions()).toBe(0);
    expect(events).toContain('graph-capture-rejected');
    expect(events.indexOf('release:cond:1')).toBeLessThan(events.indexOf('create:dec:2:gc=false'));
    expect(res.graphCaptureEnabled).toBe(false);
    expect(res.notesByFamily.guitar).toHaveLength(1);
    expect(res.notesByFamily.guitar?.[0]).toMatchObject({
      midiPitch: 60,
      startSec: 0.5,
      endSec: 1.5,
    });

    // Guarded Graph Capture succeeds when adapter supports static GPU IO buffers
    const gcRes = await createGuardedWebGpuSession({
      create: async (opts) => ({ ok: true, gc: Boolean(opts.enableGraphCapture) }),
      enableGraphCapture: true,
      hasExternalGpuIoBuffers: true,
    });
    expect(gcRes.graphCaptureEnabled).toBe(true);
    expect(gcRes.session.gc).toBe(true);
  });

  it('triggers WebGPU circuit breaker on NaN logits, OOM error scope, and degenerate repeat loops while releasing sessions', async () => {
    // 1. NaN logits fault
    const nanMock = makeFakeMuscriptorOrt({
      injectNaNAtStep: 2,
      tokenScriptsByChunk: [[MUSCRIPTOR_TIE_TOKEN, MUSCRIPTOR_SHIFT_OFFSET + 20, MUSCRIPTOR_EOS_TOKEN]],
    });
    await expect(
      runMuscriptorWebGpuTranscription({
        ort: nanMock.ort,
        variant: 'medium',
        condModelBytes: new ArrayBuffer(16),
        decoderModelBytes: new ArrayBuffer(16),
        pcm16000: new Float32Array(16_000).fill(0.1),
        durationSec: 1.0,
        targets: ['guitar-6'],
      }),
    ).rejects.toBeInstanceOf(WebGpuInferenceFaultError);
    expect(nanMock.getActiveSessions()).toBe(0);

    // 2. WebGPU out-of-memory error scope fault
    const oomMock = makeFakeMuscriptorOrt({
      injectErrorScope: 'out-of-memory',
      tokenScriptsByChunk: [[MUSCRIPTOR_TIE_TOKEN, MUSCRIPTOR_EOS_TOKEN]],
    });
    await expect(
      runMuscriptorWebGpuTranscription({
        ort: oomMock.ort,
        variant: 'medium',
        condModelBytes: new ArrayBuffer(16),
        decoderModelBytes: new ArrayBuffer(16),
        pcm16000: new Float32Array(16_000).fill(0.1),
        durationSec: 1.0,
        targets: ['guitar-6'],
      }),
    ).rejects.toMatchObject({ name: 'WebGpuInferenceFaultError', reason: 'oom' });
    expect(oomMock.getActiveSessions()).toBe(0);

    // 3. Degenerate infinite repeat loop guard
    const loopTokens = Array.from({ length: 40 }, () => MUSCRIPTOR_PITCH_OFFSET + 64);
    const loopMock = makeFakeMuscriptorOrt({
      tokenScriptsByChunk: [[MUSCRIPTOR_TIE_TOKEN, ...loopTokens]],
    });
    await expect(
      runMuscriptorWebGpuTranscription({
        ort: loopMock.ort,
        variant: 'small',
        condModelBytes: new ArrayBuffer(16),
        decoderModelBytes: new ArrayBuffer(16),
        pcm16000: new Float32Array(16_000).fill(0.1),
        durationSec: 1.0,
        targets: ['guitar-6'],
        maxTokensPerChunk: 200,
      }),
    ).rejects.toMatchObject({ name: 'WebGpuInferenceFaultError', reason: 'corrupt-output' });
    expect(loopMock.getActiveSessions()).toBe(0);
  });

  it('enforces tier routing: T0/T1/Solo Piano untouched, T2 shader-f16 -> Small, T3 High detail -> Medium, and quota downgrade', async () => {
    // T0 Mobile -> never MuScriptor
    const t0 = resolveTranscriptionRoute({
      instrument: 'guitar-6',
      tuningId: 'guitar-standard',
      guitarTone: 'clean',
      modelTier: 'mobile',
      recordingMode: 'full-mix',
      hardwareTier: 'T0',
      detailLevel: 'high-detail',
      hasShaderF16: true,
    });
    expect(t0.muscriptorModelId).toBeUndefined();

    // T1 Desktop CPU -> never MuScriptor
    const t1 = resolveTranscriptionRoute({
      instrument: 'guitar-6',
      tuningId: 'guitar-standard',
      guitarTone: 'clean',
      modelTier: 'desktop',
      recordingMode: 'full-mix',
      hardwareTier: 'T1',
      detailLevel: 'high-detail',
      hasShaderF16: true,
    });
    expect(t1.muscriptorModelId).toBeUndefined();

    // Solo Piano on T3 High detail -> ALWAYS Transkun v2 + PM2S (NEVER MuScriptor!)
    const soloPianoT3 = resolveTranscriptionRoute({
      instrument: 'piano',
      tuningId: 'guitar-standard',
      guitarTone: 'clean',
      modelTier: 'desktop',
      recordingMode: 'solo',
      hardwareTier: 'T3',
      detailLevel: 'high-detail',
      hasShaderF16: true,
    });
    expect(soloPianoT3.noteEngine).toBe('transkun');
    expect(soloPianoT3.muscriptorModelId).toBeUndefined();

    // T2 Desktop WebGPU with shader-f16 Full-mix Guitar -> MuScriptor Small + chords_lvc preserved
    const t2Gtr = resolveTranscriptionRoute({
      instrument: 'guitar-6',
      tuningId: 'guitar-standard',
      guitarTone: 'clean',
      modelTier: 'desktop',
      recordingMode: 'full-mix',
      separatorTier: 'high-gpu',
      hardwareTier: 'T2',
      detailLevel: 'standard',
      hasShaderF16: true,
    });
    expect(t2Gtr.muscriptorModelId).toBe('muscriptor_small');
    const t2Ids = getRequiredModelAssetIds(t2Gtr, 'webgpu');
    for (const id of MUSCRIPTOR_SMALL_ASSET_IDS) expect(t2Ids).toContain(id);
    expect(t2Ids).toContain('chords_lvc');
    expect(t2Ids).toContain('guitab_e25');

    // T3 High detail Full-mix Guitar + Vocals -> MuScriptor Medium + chords_lvc + GAME preserved
    const t3Combo = resolveTranscriptionRoute({
      instrument: 'guitar-6',
      tuningId: 'guitar-standard',
      guitarTone: 'clean',
      modelTier: 'desktop',
      recordingMode: 'full-mix',
      targets: ['guitar-6', 'vocals'],
      separatorTier: 'high-gpu',
      hardwareTier: 'T3',
      detailLevel: 'high-detail',
      hasShaderF16: true,
    });
    expect(t3Combo.muscriptorModelId).toBe('muscriptor_medium');
    const t3Ids = getRequiredModelAssetIds(t3Combo, 'webgpu');
    for (const id of MUSCRIPTOR_MEDIUM_ASSET_IDS) expect(t3Ids).toContain(id);
    expect(t3Ids).toContain('chords_lvc');
    expect(t3Ids).toContain('game_encoder');

    // Demoted muscriptor_medium on T3 High detail drops down from Medium to Standard (Small),
    // and demoting muscriptor_small as well drops MuScriptor completely (specialist-only)
    const t3Demoted = resolveTranscriptionRoute({
      instrument: 'guitar-6',
      tuningId: 'guitar-standard',
      guitarTone: 'clean',
      modelTier: 'desktop',
      recordingMode: 'full-mix',
      hardwareTier: 'T3',
      detailLevel: 'high-detail',
      hasShaderF16: true,
      demotedModels: ['muscriptor_medium', 't3_high_detail'],
    });
    expect(t3Demoted.detailLevel).toBeUndefined();
    expect(t3Demoted.muscriptorModelId).toBe('muscriptor_small');

    const t3AllMuscDemoted = resolveTranscriptionRoute({
      instrument: 'guitar-6',
      tuningId: 'guitar-standard',
      guitarTone: 'clean',
      modelTier: 'desktop',
      recordingMode: 'full-mix',
      hardwareTier: 'T3',
      detailLevel: 'high-detail',
      hasShaderF16: true,
      demotedModels: ['muscriptor_medium', 'muscriptor_small', 't3_high_detail'],
    });
    expect(t3AllMuscDemoted.muscriptorModelId).toBeUndefined();

    // Tight storage quota drops optional MuScriptor cleanly before failing
    const quotaOut = await resolveQuotaAwareRoute({
      route: t2Gtr,
      tier: 'webgpu',
      cacheStorage: null,
      estimateStorage: async () => ({ quota: 500_000_000, usage: 100_000_000 }),
    });
    expect(quotaOut.downgradedForQuota).toBe(true);
    expect(quotaOut.route.muscriptorModelId).toBeUndefined();

    // T3_HIGH_DETAIL_ASSET_IDS includes MuScriptor Medium + LarsNet + SCNet-XL
    expect(T3_HIGH_DETAIL_ASSET_IDS).toContain('muscriptor_medium_cond');
    expect(T3_HIGH_DETAIL_ASSET_IDS).toContain('muscriptor_medium');
    expect(T3_HIGH_DETAIL_ASSET_IDS).toContain('stem_scnet_xl');
  });

  it('requires MuScriptor Medium shards in areT3HighDetailAssetsCached before hiding the ~600 MB Stage 2 notice', async () => {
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
            sha256: 'b'.repeat(64),
            license: id === 'stem_scnet_xl' ? 'MIT' : 'CC-BY-NC-4.0',
            storage: 'opfs' as const,
            ...(id === 'muscriptor_medium'
              ? {
                  externalData: {
                    fileName: 'muscriptor_medium_fp16.onnx_data',
                    totalSizeBytes: 2048,
                    shardMode: 'concat' as const,
                    shards: [
                      {
                        name: 'muscriptor_medium_fp16.onnx_data.part0',
                        path: 'models/v4/muscriptor_medium_fp16.onnx_data.part0',
                        sizeBytes: 2048,
                        sha256: 'c'.repeat(64),
                      },
                    ],
                  },
                }
              : {}),
          },
        ]),
      ),
    };

    const fakeCache = {
      match: async () =>
        new Response(JSON.stringify(manifest), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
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

    const stored = new Map<string, { size: number; text?: string }>();
    const fakeDir: OpfsDirectoryHandleLike = {
      getDirectoryHandle: async () => fakeDir,
      getFileHandle: async (name) => {
        const hit = stored.get(name);
        if (!hit) throw new DOMException('Not found', 'NotFoundError');
        return {
          getFile: async () => ({ size: hit.size, text: async () => hit.text ?? '' }) as File,
          createWritable: vi.fn(),
        };
      },
      removeEntry: vi.fn(),
      values: () => (async function* () {})(),
    };
    const storageEnv = { getOpfsRoot: async () => fakeDir, cacheStorage: fakeCacheStorage };

    // Populate all graphs EXCEPT MuScriptor Medium external-data shard -> still false!
    for (const id of T3_HIGH_DETAIL_ASSET_IDS) {
      const f = `models__v4__${id}.onnx`;
      stored.set(f, { size: 1024 });
      stored.set(`${f}.meta.json`, {
        size: 64,
        text: JSON.stringify({ sha256: 'b'.repeat(64), sizeBytes: 1024 }),
      });
    }
    expect(await areT3HighDetailAssetsCached({ baseUrl, cacheStorage: fakeCacheStorage, storageEnv })).toBe(false);

    // Add MuScriptor Medium shard -> now true!
    const shardKey = 'models__v4__muscriptor_medium_fp16.onnx_data.part0';
    stored.set(shardKey, { size: 2048 });
    stored.set(`${shardKey}.meta.json`, {
      size: 64,
      text: JSON.stringify({ sha256: 'c'.repeat(64), sizeBytes: 2048 }),
    });
    expect(await areT3HighDetailAssetsCached({ baseUrl, cacheStorage: fakeCacheStorage, storageEnv })).toBe(true);
  });

  it('fuses Guitar, Bass, Piano & Vocals while preserving Guitab fingerings, bends, 2-voice TAB, monophonic bass, Transkun pedal & GAME boundaries', () => {
    // 1. Guitar (6-string clean): preserves detectedString/detectedFret/articulation, boosts consensus, rescues missed chord tone
    const gtrSpec: RawNoteCandidate[] = [
      {
        startSec: 0.0,
        endSec: 0.5,
        midiPitch: 40, // low E2 bass note (tests 2-voice TAB separation)
        confidence: 0.72,
        detectedString: 6,
        detectedFret: 0,
      },
      {
        startSec: 0.0,
        endSec: 0.45,
        midiPitch: 64, // E4 melody with bend
        confidence: 0.7,
        detectedString: 1,
        detectedFret: 0,
        articulation: { bendSemitones: 2 },
      },
    ];
    const gtrMusc: RawNoteCandidate[] = [
      { startSec: 0.02, endSec: 0.48, midiPitch: 64, confidence: 0.62 }, // consensus on E4
      { startSec: 0.5, endSec: 0.95, midiPitch: 59, confidence: 0.62 }, // missed B3 rescued
      { startSec: 0.5, endSec: 0.95, midiPitch: 24, confidence: 0.62 }, // out-of-range bass bleed rejected
    ];
    const fusedGtr = fuseGuitarOrUkuleleNotes(gtrSpec, gtrMusc, {
      instrument: 'guitar-6',
      variant: 'medium',
      durationSec: 2.0,
      minMidi: 40,
      maxMidi: 88,
    });
    expect(fusedGtr).toHaveLength(3);
    const e4 = fusedGtr.find((n) => n.midiPitch === 64)!;
    expect(e4.detectedString).toBe(1);
    expect(e4.detectedFret).toBe(0);
    expect(e4.articulation?.bendSemitones).toBe(2);
    expect(e4.confidence).toBeGreaterThan(0.75);
    expect(fusedGtr.some((n) => n.midiPitch === 59)).toBe(true);
    expect(fusedGtr.some((n) => n.midiPitch === 24)).toBe(false);

    // Verify 2-voice Split bass voice anti-overlap + alphaTab Gp7Exporter + Clean up notes parity
    const rawGtr: RawTranscriptionResult = {
      engineId: 'stem_bs_roformer_6s+guitab_e25+muscriptor_medium+beat_this_final0+chords_lvc',
      backendUsed: 'webgpu',
      durationSec: 2.0,
      elapsedMs: 120,
      beats: { beatsSec: [0, 0.5, 1.0, 1.5], downbeatsSec: [0], estimatedBpm: 120, confidence: 0.9 },
      chords: [{ startSec: 0, endSec: 2.0, label: 'Em' }],
      notes: fusedGtr,
    };
    const builtGtr = buildDraftTabFromRaw(rawGtr, {
      ...DEFAULT_MUSICAL_SETTINGS,
      instrument: 'guitar-6',
      twoVoiceGuitar: true,
      bpm: 120,
      timingGrid: '1/8',
    });
    const importer = new alphaTab.importer.AlphaTexImporter();
    importer.initFromString(builtGtr.scoreNotation, new alphaTab.Settings());
    const score = importer.readScore();
    const gp7 = new alphaTab.exporter.Gp7Exporter().export(score, new alphaTab.Settings());
    expect(gp7.byteLength).toBeGreaterThan(500);
    expect(emitAsciiTab(builtGtr.draft)).toContain('Em');
    const cleaned = applyCommittedCleanupToDraft(builtGtr.draft, {
      bars: builtGtr.draft.bars,
      barEditCounts: {},
      perBarGridOverrides: {},
      editCount: 0,
      revision: 1,
    });
    expect(emitAlphaTex(cleaned)).toBe(builtGtr.scoreNotation);

    // 2. 5-string Bass: preserves low B0 (MIDI 23) and de-clumps simultaneous bleed
    const fusedBass = fuseBassNotes(
      [{ startSec: 0.0, endSec: 0.5, midiPitch: 23, confidence: 0.74 }],
      [
        { startSec: 0.01, endSec: 0.48, midiPitch: 23, confidence: 0.62 },
        { startSec: 0.015, endSec: 0.45, midiPitch: 35, confidence: 0.6 }, // simultaneous octave bleed -> de-clumped!
        { startSec: 0.5, endSec: 1.0, midiPitch: 28, confidence: 0.62 }, // rescued E1
      ],
      { instrument: 'bass-5', variant: 'medium', durationSec: 2.0, minMidi: 23, maxMidi: 67 },
    );
    expect(fusedBass).toHaveLength(2);
    expect(fusedBass[0].midiPitch).toBe(23);
    expect(fusedBass[1].midiPitch).toBe(28);
    expect(
      declumpMonophonicBassNotes([
        { startSec: 0.0, endSec: 0.4, midiPitch: 28, confidence: 0.7 },
        { startSec: 0.01, endSec: 0.4, midiPitch: 40, confidence: 0.68 },
      ]),
    ).toHaveLength(1);

    // 3. Full-mix Piano: preserves Transkun velocity & sustainedEndSec pedal + rescues missed harmony
    const fusedPiano = fuseFullMixPianoNotes(
      [
        {
          startSec: 0.0,
          endSec: 0.4,
          sustainedEndSec: 1.2,
          velocity: 98,
          midiPitch: 60,
          confidence: 0.72,
        },
      ],
      [
        { startSec: 0.01, endSec: 0.42, midiPitch: 60, confidence: 0.62 },
        { startSec: 0.01, endSec: 0.42, midiPitch: 64, confidence: 0.62 },
      ],
      { instrument: 'piano', variant: 'medium', durationSec: 2.0 },
    );
    expect(fusedPiano).toHaveLength(2);
    const c4 = fusedPiano.find((n) => n.midiPitch === 60)!;
    expect(c4.velocity).toBe(98);
    expect(c4.sustainedEndSec).toBe(1.2);
    expect(c4.confidence).toBeGreaterThan(0.8);

    // 4. T3 Full-mix Vocals: preserves exact GAME boundaries, never injects backing polyphony, fixes low-conf octave flip
    const fusedVocals = fuseFullMixVocalNotes(
      [
        { startSec: 0.0, endSec: 0.5, midiPitch: 69, confidence: 0.8 }, // confirmed A4
        { startSec: 0.6, endSec: 1.1, midiPitch: 57, confidence: 0.48 }, // low-conf octave-down error -> fixed to A4 (69)
      ],
      [
        { startSec: 0.01, endSec: 0.49, midiPitch: 69, confidence: 0.62 },
        { startSec: 0.61, endSec: 1.09, midiPitch: 69, confidence: 0.62 },
        { startSec: 1.4, endSec: 1.9, midiPitch: 72, confidence: 0.62 }, // backing vocal NOT injected
      ],
    );
    expect(fusedVocals).toHaveLength(2);
    expect(fusedVocals[0].midiPitch).toBe(69);
    expect(fusedVocals[0].confidence).toBeGreaterThan(0.85);
    expect(fusedVocals[1].startSec).toBe(0.6);
    expect(fusedVocals[1].endSec).toBe(1.1);
    expect(fusedVocals[1].midiPitch).toBe(69);
  });
});
