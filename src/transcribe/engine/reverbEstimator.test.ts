import { describe, expect, it } from 'vitest';
import { estimateRoomReverb } from './reverbEstimator';

function makeSeededRng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(1664525, s) + 1013904223) >>> 0;
    return (s / 0xffffffff) * 2 - 1;
  };
}

/** Synthesize dry percussive hits (tight 22 ms transient bursts, zero room tail) every 0.75 s. */
function makeDryPercussiveSignal(sampleRate: number, durationSec: number): Float32Array {
  const n = Math.floor(sampleRate * durationSec);
  const out = new Float32Array(n);
  const rng = makeSeededRng(42);
  const spacing = Math.floor(sampleRate * 0.75);
  const burstLen = Math.floor(sampleRate * 0.028);
  for (let onset = Math.floor(sampleRate * 0.15); onset + burstLen < n; onset += spacing) {
    for (let i = 0; i < burstLen; i += 1) {
      const env = Math.exp(-i / (sampleRate * 0.006));
      const tone = Math.sin((2 * Math.PI * 1400 * i) / sampleRate);
      out[onset + i] += env * (0.6 * rng() + 0.4 * tone);
    }
  }
  return out;
}

/** Synthesize a realistic wet live-room recording (sharp direct transient + exponential diffuse tail, RT60 ~ 1.1 s). */
function makeWetRoomSignal(
  dry: Float32Array,
  sampleRate: number,
  rt60Sec = 1.1,
  tailPeak = 0.28,
): Float32Array {
  const out = new Float32Array(dry);
  const rng = makeSeededRng(1337);
  const tau = rt60Sec / Math.log(1000);
  const tailLen = Math.floor(sampleRate * 0.65);
  const preDelay = Math.floor(sampleRate * 0.025);
  const spacing = Math.floor(sampleRate * 0.75);

  for (let onset = Math.floor(sampleRate * 0.15); onset < out.length; onset += spacing) {
    const end = Math.min(out.length, onset + tailLen);
    for (let j = preDelay; onset + j < end; j += 1) {
      const t = (j - preDelay) / sampleRate;
      out[onset + j] += tailPeak * rng() * Math.exp(-t / tau);
    }
  }
  return out;
}

/** Synthesize a clean dry sustained piano/synth triad chord (smooth tonal sustain, no broadband room tail). */
function makeDrySustainedChord(sampleRate: number, durationSec: number): Float32Array {
  const n = Math.floor(sampleRate * durationSec);
  const out = new Float32Array(n);
  const freqs = [261.63, 329.63, 392.0, 523.25, 659.25];
  const chordSpacing = Math.floor(sampleRate * 1.5);
  for (let start = Math.floor(sampleRate * 0.1); start < n; start += chordSpacing) {
    const chordLen = Math.min(chordSpacing, n - start);
    for (let i = 0; i < chordLen; i += 1) {
      const t = i / sampleRate;
      const attack = Math.min(1, t / 0.012);
      const decay = Math.exp(-t / 1.1);
      let s = 0;
      for (let k = 0; k < freqs.length; k += 1) {
        s += Math.sin(2 * Math.PI * freqs[k] * t) / freqs.length;
      }
      out[start + i] += attack * decay * s * 0.85;
    }
  }
  return out;
}

describe('pure-TS room-reverb estimator (estimateRoomReverb)', () => {
  const SR = 44100;
  const MAX_ELAPSED_MS = process.env.CI ? 250 : 50;

  it('keeps dry percussive recordings off (isWet=false) within budget', () => {
    const dry = makeDryPercussiveSignal(SR, 6.0);
    // 1 unmeasured JIT warm-up call before measuring elapsedMs
    estimateRoomReverb(dry, SR);
    const result = estimateRoomReverb(dry, SR);
    expect(result.isWet).toBe(false);
    expect(result.transientCount).toBeGreaterThanOrEqual(3);
    expect(result.earlyToLateDb).toBeGreaterThan(18);
    expect(result.elapsedMs).toBeLessThan(MAX_ELAPSED_MS);
  });

  it('reliably triggers on wet room-reverberant recordings (isWet=true) within budget', () => {
    const dry = makeDryPercussiveSignal(SR, 6.0);
    const wet = makeWetRoomSignal(dry, SR, 1.1, 0.28);
    // 1 unmeasured JIT warm-up call before measuring elapsedMs
    estimateRoomReverb(wet, SR);
    const result = estimateRoomReverb(wet, SR);
    expect(result.isWet).toBe(true);
    expect(result.transientCount).toBeGreaterThanOrEqual(3);
    expect(result.earlyToLateDb).toBeLessThan(15);
    expect(result.tailFlatness).toBeGreaterThan(0.18);
    expect(result.elapsedMs).toBeLessThan(MAX_ELAPSED_MS);
  });

  it('does not false-trigger on clean dry sustained piano/synth chords', () => {
    const chord = makeDrySustainedChord(SR, 6.0);
    const result = estimateRoomReverb(chord, SR);
    expect(result.isWet).toBe(false);
  });

  it('handles silence and ultra-short clips safely without NaN', () => {
    const silent = new Float32Array(SR * 2);
    const silentRes = estimateRoomReverb(silent, SR);
    expect(silentRes.isWet).toBe(false);
    expect(Number.isFinite(silentRes.earlyToLateDb)).toBe(true);

    const shortClip = new Float32Array(1200);
    const shortRes = estimateRoomReverb(shortClip, SR);
    expect(shortRes.isWet).toBe(false);
  });
});
