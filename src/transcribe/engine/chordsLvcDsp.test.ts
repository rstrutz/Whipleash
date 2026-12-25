import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  CHORDS_LVC_N_BINS,
  CHORDS_LVC_SAMPLE_RATE,
  CHORDS_LVC_WINDOW_FRAMES,
  computeChordsLvcCqt,
  decodeChordsLvcHeads,
  formatLvcChordLabel,
  planChordsLvcWindows,
  runChordsLvcWindowed,
  type ChordsLvcVocabConfig,
} from './chordsLvcDsp';
import {
  TRANSCRIBE_MODEL_MANIFEST_FILENAME,
  TRANSCRIBE_MODEL_MANIFEST_VERSION,
  computeBufferSha256Hex,
} from '../modelCache';

const CACHE_DIR = resolve(process.cwd(), '.cache/r2-models');
const LVC_ONNX_PATH = resolve(CACHE_DIR, 'chords_lvc.onnx');
const LVC_VOCAB_PATH = resolve(CACHE_DIR, 'chords_lvc.json');
const ORT_WASM_PATH = resolve(
  process.cwd(),
  'node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.wasm',
);
const HAS_LVC_ASSETS =
  existsSync(LVC_ONNX_PATH) && existsSync(LVC_VOCAB_PATH) && existsSync(ORT_WASM_PATH);

function synthesizeChordProgression22050(
  segments: ReadonlyArray<{ midis: readonly number[]; durationSec: number }>,
): Float32Array {
  const sr = CHORDS_LVC_SAMPLE_RATE;
  const totalSec = segments.reduce((acc, s) => acc + s.durationSec, 0);
  const pcm = new Float32Array(Math.round(totalSec * sr));

  let offset = 0;
  for (const seg of segments) {
    const len = Math.round(seg.durationSec * sr);
    for (let i = 0; i < len && offset + i < pcm.length; i += 1) {
      const t = i / sr;
      const env = Math.min(1, t / 0.015) * Math.exp(-t * 0.45);
      let sample = 0;
      for (const midi of seg.midis) {
        const f0 = 440 * Math.pow(2, (midi - 69) / 12);
        sample +=
          0.5 * Math.sin(2 * Math.PI * f0 * t) +
          0.25 * Math.sin(2 * Math.PI * 2 * f0 * t) +
          0.12 * Math.sin(2 * Math.PI * 3 * f0 * t);
      }
      pcm[offset + i] = (sample / Math.max(1, seg.midis.length)) * env * 0.8;
    }
    offset += len;
  }

  return pcm;
}

describe('chords_lvc label normalization & window planning', () => {
  it('normalizes major, minor, 7ths, sus2/sus4, dim/aug, and slash-bass inversions into canonical B/Bb notation', () => {
    expect(formatLvcChordLabel('N')).toBe('');
    expect(formatLvcChordLabel('X')).toBe('');
    expect(formatLvcChordLabel('C:maj')).toBe('C');
    expect(formatLvcChordLabel('A:min')).toBe('Am');
    expect(formatLvcChordLabel('G:7')).toBe('G7');
    expect(formatLvcChordLabel('F:maj7')).toBe('Fmaj7');
    expect(formatLvcChordLabel('D:min7')).toBe('Dm7');
    expect(formatLvcChordLabel('D:sus2')).toBe('Dsus2');
    expect(formatLvcChordLabel('A:sus4')).toBe('Asus4');
    expect(formatLvcChordLabel('B:dim')).toBe('Bdim');
    expect(formatLvcChordLabel('B:hdim7')).toBe('Bm7b5');
    expect(formatLvcChordLabel('C:aug')).toBe('Caug');
    expect(formatLvcChordLabel('Bb:maj')).toBe('Bb');
    expect(formatLvcChordLabel('A#:min')).toBe('Bbm');
    expect(formatLvcChordLabel('B:maj')).toBe('B');

    // Slash-bass inversions (degree -> absolute pitch class in canonical notation)
    expect(formatLvcChordLabel('C:maj/5')).toBe('C/G');
    expect(formatLvcChordLabel('D:maj/3')).toBe('D/F#');
    expect(formatLvcChordLabel('C:maj/b7')).toBe('C/Bb');
    expect(formatLvcChordLabel('G:maj/3')).toBe('G/B');
    expect(formatLvcChordLabel('A:min/b3')).toBe('Am/C');
  });

  it('plans single-window and overlapping 1000-frame windows with 128-frame context borders cleanly', () => {
    const shortPlan = planChordsLvcWindows(400);
    expect(shortPlan).toHaveLength(1);
    expect(shortPlan[0]).toMatchObject({
      startFrame: 0,
      windowFrames: 400,
      localKeepStart: 0,
      localKeepEnd: 400,
      globalKeepStart: 0,
    });

    const longPlan = planChordsLvcWindows(2200);
    expect(longPlan.length).toBeGreaterThanOrEqual(3);
    // Verify contiguous full coverage [0..2200)
    let cursor = 0;
    for (const p of longPlan) {
      expect(p.windowFrames).toBeLessThanOrEqual(CHORDS_LVC_WINDOW_FRAMES);
      expect(p.globalKeepStart).toBe(cursor);
      cursor += p.localKeepEnd - p.localKeepStart;
    }
    expect(cursor).toBe(2200);
  });

  it('uses manifest-v4.json (version 4) so live v2 manifest.json and v3 manifest-v3.json stay untouched', () => {
    expect(TRANSCRIBE_MODEL_MANIFEST_VERSION).toBe(4);
    expect(TRANSCRIBE_MODEL_MANIFEST_FILENAME).toBe('manifest-v4.json');
  });
});

describe.skipIf(!HAS_LVC_ASSETS)('real Node ONNX chords_lvc.onnx parity & vocabulary check', () => {
  it('validates all 301 chords_lvc.json labels and recognizes synthetic C -> G -> Am -> F progression with exact boundaries', async () => {
    const vocab = JSON.parse(readFileSync(LVC_VOCAB_PATH, 'utf8')) as ChordsLvcVocabConfig;
    expect(vocab.sample_rate).toBe(22050);
    expect(vocab.hop).toBe(512);
    expect(vocab.bins_per_octave).toBe(36);
    expect(vocab.slice_start).toBe(18);
    expect(vocab.slice_len).toBe(252);
    expect(vocab.chords.length).toBe(301);
    expect(vocab.heads.length).toBe(301);

    // Every non-N/X chord in the 301-chord vocabulary must normalize to a valid non-empty symbol
    for (const rawLabel of vocab.chords) {
      const formatted = formatLvcChordLabel(rawLabel);
      if (rawLabel === 'N' || rawLabel === 'X') {
        expect(formatted).toBe('');
      } else {
        expect(formatted).toBeTruthy();
        expect(formatted).not.toMatch(/:/);
      }
    }

    const modelBytes = readFileSync(LVC_ONNX_PATH);
    expect(modelBytes.byteLength).toBeGreaterThan(9_000_000);
    const sha256 = await computeBufferSha256Hex(modelBytes);
    expect(sha256).toMatch(/^[a-f0-9]{64}$/);

    // Synthesize 8-second C -> G -> Am -> F progression (2.0 s each)
    const pcm = synthesizeChordProgression22050([
      { midis: [48, 55, 60, 64, 67], durationSec: 2.0 }, // C major
      { midis: [43, 50, 55, 59, 62], durationSec: 2.0 }, // G major
      { midis: [45, 52, 57, 60, 64], durationSec: 2.0 }, // A minor
      { midis: [41, 48, 53, 57, 60], durationSec: 2.0 }, // F major
    ]);

    const cqt = computeChordsLvcCqt(pcm);
    expect(cqt.frames).toBeGreaterThan(300);

    const ort = await import('onnxruntime-web/wasm');
    ort.env.wasm.numThreads = 1;
    ort.env.wasm.wasmBinary = readFileSync(ORT_WASM_PATH).buffer;
    ort.env.logLevel = 'error';

    const session = await ort.InferenceSession.create(new Uint8Array(modelBytes), {
      executionProviders: ['wasm'],
    });
    try {
      const inputName = session.inputNames[0] ?? 'cqt';
      const probs = await runChordsLvcWindowed(cqt.data, cqt.frames, async (windowFlat, frames) => {
        const tensor = new ort.Tensor('float32', windowFlat, [1, frames, CHORDS_LVC_N_BINS]);
        const outputs = await session.run({ [inputName]: tensor });
        const outNames = session.outputNames;
        return {
          triad: (outputs.triad ?? outputs[outNames[0]]).data as Float32Array,
          bass: (outputs.bass ?? outputs[outNames[1]]).data as Float32Array,
          seventh: (outputs.seventh ?? outputs[outNames[2]]).data as Float32Array,
          ninth: (outputs.ninth ?? outputs[outNames[3]]).data as Float32Array,
          eleventh: (outputs.eleventh ?? outputs[outNames[4]]).data as Float32Array,
          thirteenth: (outputs.thirteenth ?? outputs[outNames[5]]).data as Float32Array,
        };
      });

      const spans = decodeChordsLvcHeads(probs, cqt.frames, vocab, { maxDurationSec: 8.0 });
      expect(spans.length).toBeGreaterThanOrEqual(4);
      const labels = spans.map((s) => s.label);
      expect(labels[0]).toMatch(/^C/);
      expect(labels[1]).toMatch(/^G/);
      expect(labels[2]).toMatch(/^Am/);
      expect(labels[3]).toMatch(/^F/);
      // Verify chord boundaries sit within +/- 0.15 s of the 2s, 4s, 6s changes
      expect(Math.abs(spans[1].startSec - 2.0)).toBeLessThan(0.15);
      expect(Math.abs(spans[2].startSec - 4.0)).toBeLessThan(0.15);
      expect(Math.abs(spans[3].startSec - 6.0)).toBeLessThan(0.15);
    } finally {
      await session.release();
    }
  }, 30000);
});
