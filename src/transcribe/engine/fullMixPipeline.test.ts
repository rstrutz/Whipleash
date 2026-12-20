import { describe, expect, it, vi } from 'vitest';
import { FALLBACK_ASSET_SIZES_BYTES } from '../modelCache';
import {
  runFullMixTwoStagePipeline,
  runSafeChordDetection,
  type MutableStereoInput,
} from './fullMixPipeline';
import { downmixStereo44100ToMono22050 } from './stemDsp';
import type { RawTranscriptionResult } from './types';

function computeRms(samples: Float32Array, start = 0, end = samples.length): number {
  const s = Math.max(0, start);
  const e = Math.min(samples.length, end);
  if (e <= s) return 0;
  let sum = 0;
  for (let i = s; i < e; i += 1) {
    sum += samples[i] * samples[i];
  }
  return Math.sqrt(sum / (e - s));
}

describe('Full-mix two-stage pipeline: original-mix beat routing & peak-memory hygiene', () => {
  it('passes drum-retaining original mix downmix to beat tracking while keeping isolated stem for notes/calibration and freeing stereo buffers before Stage 2', async () => {
    const sr = 44100;
    const frames = sr; // 1.0s stereo 44.1 kHz
    const originalMixL = new Float32Array(frames);
    const originalMixR = new Float32Array(frames);
    const isolatedGuitarL = new Float32Array(frames);
    const isolatedGuitarR = new Float32Array(frames);

    // Build a mix with strong drum kicks at t=0.0s & t=0.5s PLUS a gentle A3 (220 Hz) guitar note.
    // The isolated stem keeps ONLY the gentle 220 Hz guitar note (no drums).
    for (let i = 0; i < frames; i += 1) {
      const t = i / sr;
      const gtr = 0.08 * Math.sin(2 * Math.PI * 220 * t);
      const beatPos = t % 0.5;
      const kick =
        beatPos < 0.04
          ? 0.85 * Math.exp(-beatPos * 45) * Math.sin(2 * Math.PI * 80 * beatPos)
          : 0;
      originalMixL[i] = gtr + kick;
      originalMixR[i] = gtr + kick;
      isolatedGuitarL[i] = gtr;
      isolatedGuitarR[i] = gtr;
    }

    const expectedOriginalMono = downmixStereo44100ToMono22050(originalMixL, originalMixR);
    const expectedIsolatedMono = downmixStereo44100ToMono22050(isolatedGuitarL, isolatedGuitarR);

    const events: string[] = [];
    const stereoInput: MutableStereoInput = {
      left: originalMixL.slice(),
      right: originalMixR.slice(),
    };

    let receivedNotePcm: Float32Array | null = null;
    let receivedBeatPcm: Float32Array | null = null;

    const mockResult: RawTranscriptionResult = {
      engineId: 'stem_htdemucs_6s+guitab_e25+beat_this_final0+chord_model',
      backendUsed: 'wasm',
      durationSec: 1,
      notes: [],
      beats: { beatsSec: [0, 0.5], downbeatsSec: [0], estimatedBpm: 120, confidence: 0.9 },
      elapsedMs: 25,
      stemModelId: 'stem_htdemucs_6s',
      stemBackendUsed: 'wasm',
      stemElapsedMs: 12,
    };

    const output = await runFullMixTwoStagePipeline({
      stereoInput,
      stemModelId: 'stem_htdemucs_6s',
      separateStem: async (mixL, mixR, onProgress) => {
        events.push('separateStem');
        expect(mixL.length).toBe(frames);
        expect(mixR.length).toBe(frames);
        onProgress(1);
        return {
          left: isolatedGuitarL.slice(),
          right: isolatedGuitarR.slice(),
          backendUsed: 'wasm',
        };
      },
      disposeStem: async () => {
        events.push('disposeStem');
      },
      onOriginalStereoReleased: () => {
        events.push('originalStereoReleased');
        expect(stereoInput.left).toBeNull();
        expect(stereoInput.right).toBeNull();
      },
      onStage2Start: async () => {
        events.push('stage2SessionsStart');
        // Peak-memory invariant: original 44.1 kHz stereo buffers MUST be null before Stage 2 sessions are created
        expect(stereoInput.left).toBeNull();
        expect(stereoInput.right).toBeNull();
      },
      finalizeStage2: async ({ isolatedMono22050, originalMixMono22050, stemMeta }) => {
        events.push('finalizeStage2');
        receivedNotePcm = isolatedMono22050;
        receivedBeatPcm = originalMixMono22050;
        expect(stemMeta.stemModelId).toBe('stem_htdemucs_6s');
        expect(stemMeta.stemBackendUsed).toBe('wasm');
        return mockResult;
      },
    });

    expect(events).toEqual([
      'separateStem',
      'disposeStem',
      'originalStereoReleased',
      'stage2SessionsStart',
      'finalizeStage2',
    ]);

    expect(receivedNotePcm).not.toBeNull();
    expect(receivedBeatPcm).not.toBeNull();
    expect(receivedBeatPcm).not.toBe(receivedNotePcm);

    // Beat tracking buffer must retain the original mix drum transient energy at t=0.5s (sample ~11025)
    const kickWindowStart = 11000;
    const kickWindowEnd = 11800;
    const beatKickRms = computeRms(receivedBeatPcm!, kickWindowStart, kickWindowEnd);
    const noteKickRms = computeRms(receivedNotePcm!, kickWindowStart, kickWindowEnd);
    expect(beatKickRms).toBeGreaterThan(noteKickRms * 3);

    // Sample-exact match against direct downmixes of original mix vs isolated stem
    expect(receivedBeatPcm!.length).toBe(expectedOriginalMono.length);
    expect(receivedNotePcm!.length).toBe(expectedIsolatedMono.length);
    for (let i = 0; i < expectedOriginalMono.length; i += 193) {
      expect(receivedBeatPcm![i]).toBeCloseTo(expectedOriginalMono[i], 5);
      expect(receivedNotePcm![i]).toBeCloseTo(expectedIsolatedMono[i], 5);
    }

    // Isolated WAV output header & length match 1.0s stereo 16-bit PCM
    expect(output.isolatedStemWav.byteLength).toBe(44 + frames * 4);
    expect(output.result).toEqual(mockResult);
  });

  it('keeps chord-inference runtime errors graceful without masking TypeError/ReferenceError wiring bugs', async () => {
    const graceful = await runSafeChordDetection(async () => {
      throw new Error('ORT chord session execution error');
    });
    expect(graceful).toEqual([]);

    const ok = await runSafeChordDetection(async () => [
      { startSec: 0, endSec: 2, label: 'Em' },
    ]);
    expect(ok).toEqual([{ startSec: 0, endSec: 2, label: 'Em' }]);

    await expect(
      runSafeChordDetection(async () => {
        throw new TypeError('Cannot read properties of undefined (reading logits)');
      }),
    ).rejects.toThrow(TypeError);

    const refErr = vi.fn(async () => {
      throw new ReferenceError('missingHelper is not defined');
    });
    await expect(runSafeChordDetection(refErr)).rejects.toThrow(ReferenceError);
  });

  it('records exact fallback byte sizes for guitab_dsp and upgraded 6-stem checkpoints', () => {
    expect(FALLBACK_ASSET_SIZES_BYTES.guitab_dsp).toBe(73_699);
    expect(FALLBACK_ASSET_SIZES_BYTES.stem_bs_roformer_6s).toBe(352_778_874);
    expect(FALLBACK_ASSET_SIZES_BYTES.stem_htdemucs_6s).toBe(55_845_005);
    expect(FALLBACK_ASSET_SIZES_BYTES.stem_scnet_base).toBe(22_608_133);
  });

  it('extracts both guitar and bass mono buffers, WAVs, and per-stem A440 calibration in a single 6-stem pass', async () => {
    const sr = 44100;
    const frames = sr;
    const mixL = new Float32Array(frames);
    const mixR = new Float32Array(frames);
    const gtr = new Float32Array(frames);
    const bass = new Float32Array(frames);

    // Guitar at A3 (220 Hz) in tune; Bass at A1 (55 Hz) shifted -35 cents flat
    const bassRatio = Math.pow(2, -35 / 1200);
    for (let i = 0; i < frames; i += 1) {
      const t = i / sr;
      gtr[i] = 0.25 * Math.sin(2 * Math.PI * 220 * t);
      bass[i] =
        0.3 * Math.sin(2 * Math.PI * 55 * bassRatio * t) +
        0.15 * Math.sin(2 * Math.PI * 110 * bassRatio * t);
      mixL[i] = gtr[i] + bass[i];
      mixR[i] = mixL[i];
    }

    let seenGuitarMonoLen = 0;
    let seenBassMonoLen = 0;
    let seenBassCents = 0;

    const out = await runFullMixTwoStagePipeline({
      stereoInput: { left: mixL, right: mixR },
      stemModelId: 'stem_bs_roformer_6s',
      instrument: 'guitar-6',
      separateStem: async () => ({
        left: gtr,
        right: gtr,
        stems: {
          guitar: { left: gtr, right: gtr },
          bass: { left: bass, right: bass },
        },
        stemModelId: 'stem_bs_roformer_6s',
        backendUsed: 'webgpu',
      }),
      disposeStem: async () => undefined,
      finalizeStage2: async ({
        isolatedStemsMono22050,
        tuningOffsetCentsByStem,
        stemMeta,
      }) => {
        seenGuitarMonoLen = isolatedStemsMono22050?.guitar?.length ?? 0;
        seenBassMonoLen = isolatedStemsMono22050?.bass?.length ?? 0;
        seenBassCents = tuningOffsetCentsByStem?.bass ?? 0;
        expect(stemMeta.stemModelId).toBe('stem_bs_roformer_6s');
        return {
          engineId: 'stem_bs_roformer_6s+guitab_e25+beat_this_final0+chord_model',
          backendUsed: 'webgpu',
          durationSec: 1,
          notes: [],
          beats: { beatsSec: [], downbeatsSec: [], estimatedBpm: 120, confidence: 0.9 },
          elapsedMs: 10,
        };
      },
    });

    expect(seenGuitarMonoLen).toBe(22050);
    expect(seenBassMonoLen).toBe(22050);
    expect(seenBassCents).toBeLessThan(-25);
    expect(out.isolatedStemWavBuffers?.guitar?.byteLength).toBe(44 + frames * 4);
    expect(out.isolatedStemWavBuffers?.bass?.byteLength).toBe(44 + frames * 4);
  });
});
