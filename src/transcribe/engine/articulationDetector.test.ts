import { describe, expect, it } from 'vitest';
import { detectGuitarArticulations } from './articulationDetector';
import type { RawNoteCandidate } from './types';

const SR = 22050;

function synthGuitarContour(
  durationSec: number,
  midiAtTime: (t: number) => number,
  ampAtTime: (t: number) => number = () => 0.45,
): Float32Array {
  const len = Math.round(durationSec * SR);
  const out = new Float32Array(len);
  let phase = 0;
  for (let i = 0; i < len; i += 1) {
    const t = i / SR;
    const midi = midiAtTime(t);
    const hz = 440 * Math.pow(2, (midi - 69) / 12);
    phase += (2 * Math.PI * hz) / SR;
    const amp = ampAtTime(t);
    out[i] =
      amp *
      (0.65 * Math.sin(phase) + 0.25 * Math.sin(2 * phase) + 0.1 * Math.sin(3 * phase));
  }
  return out;
}

describe('pure-TS guitar pitch-contour articulation detector (bends & legato slides)', () => {
  it('detects unambiguous half-step bend, whole-step bend, and whole-step bend-and-release', () => {
    // 1. Half-step bend on D4 (62 -> 63) held cleanly
    const halfBendPcm = synthGuitarContour(0.5, (t) => {
      if (t < 0.1) return 62;
      if (t < 0.2) return 62 + ((t - 0.1) / 0.1) * 1.0;
      return 63;
    });
    const halfNotes: RawNoteCandidate[] = [
      { startSec: 0.0, endSec: 0.48, midiPitch: 62, confidence: 0.9 },
    ];
    const halfOut = detectGuitarArticulations(halfBendPcm, halfNotes, SR);
    expect(halfOut[0].articulation).toEqual({ bendSemitones: 1 });

    // 2. Whole-step bend on D4 (62 -> 64) held cleanly
    const wholeBendPcm = synthGuitarContour(0.5, (t) => {
      if (t < 0.1) return 62;
      if (t < 0.22) return 62 + ((t - 0.1) / 0.12) * 2.0;
      return 64;
    });
    const wholeOut = detectGuitarArticulations(wholeBendPcm, halfNotes, SR);
    expect(wholeOut[0].articulation).toEqual({ bendSemitones: 2 });

    // 3. Whole-step bend-and-release on D4 (62 -> 64 -> 62)
    const bendReleasePcm = synthGuitarContour(0.6, (t) => {
      if (t < 0.09) return 62;
      if (t < 0.18) return 62 + ((t - 0.09) / 0.09) * 2.0;
      if (t < 0.34) return 64;
      if (t < 0.44) return 64 - ((t - 0.34) / 0.1) * 2.0;
      return 62;
    });
    const brNotes: RawNoteCandidate[] = [
      { startSec: 0.0, endSec: 0.58, midiPitch: 62, confidence: 0.9 },
    ];
    const brOut = detectGuitarArticulations(bendReleasePcm, brNotes, SR);
    expect(brOut[0].articulation).toEqual({ bendSemitones: 2, bendRelease: true });
  });

  it('detects legato slides up and down across contiguous monotone pitch glides', () => {
    // Slide UP from C4 (60) at [0.0..0.30] into D4 (62) at [0.30..0.60]
    const slideUpPcm = synthGuitarContour(0.65, (t) => {
      if (t < 0.22) return 60;
      if (t < 0.34) return 60 + ((t - 0.22) / 0.12) * 2.0;
      return 62;
    });
    const slideUpNotes: RawNoteCandidate[] = [
      { startSec: 0.0, endSec: 0.3, midiPitch: 60, confidence: 0.9 },
      { startSec: 0.3, endSec: 0.6, midiPitch: 62, confidence: 0.9 },
    ];
    const upOut = detectGuitarArticulations(slideUpPcm, slideUpNotes, SR);
    expect(upOut[0].articulation?.slideOut).toBe('up');
    expect(upOut[1].articulation).toBeUndefined();

    // Slide DOWN from D4 (62) at [0.0..0.30] into C4 (60) at [0.30..0.60]
    const slideDownPcm = synthGuitarContour(0.65, (t) => {
      if (t < 0.22) return 62;
      if (t < 0.34) return 62 - ((t - 0.22) / 0.12) * 2.0;
      return 60;
    });
    const slideDownNotes: RawNoteCandidate[] = [
      { startSec: 0.0, endSec: 0.3, midiPitch: 62, confidence: 0.9 },
      { startSec: 0.3, endSec: 0.6, midiPitch: 60, confidence: 0.9 },
    ];
    const downOut = detectGuitarArticulations(slideDownPcm, slideDownNotes, SR);
    expect(downOut[0].articulation?.slideOut).toBe('down');
  });

  it('does NOT false-trigger on steady notes, 6 Hz vibrato, simultaneous chords, or noise', () => {
    // Steady note
    const steadyPcm = synthGuitarContour(0.5, () => 62);
    const singleNote: RawNoteCandidate[] = [
      { startSec: 0.0, endSec: 0.48, midiPitch: 62, confidence: 0.9 },
    ];
    expect(detectGuitarArticulations(steadyPcm, singleNote, SR)[0].articulation).toBeUndefined();

    // Expressive 6 Hz vibrato (+/- 0.35 semitones)
    const vibratoPcm = synthGuitarContour(0.6, (t) => 62 + 0.35 * Math.sin(2 * Math.PI * 6 * t));
    const vibNote: RawNoteCandidate[] = [
      { startSec: 0.0, endSec: 0.58, midiPitch: 62, confidence: 0.9 },
    ];
    expect(detectGuitarArticulations(vibratoPcm, vibNote, SR)[0].articulation).toBeUndefined();

    // Simultaneous 2-note chord (skipped by monophonic bend guard)
    const bendPcm = synthGuitarContour(0.5, (t) => (t < 0.1 ? 62 : 64));
    const chordNotes: RawNoteCandidate[] = [
      { startSec: 0.0, endSec: 0.48, midiPitch: 55, confidence: 0.9 },
      { startSec: 0.01, endSec: 0.48, midiPitch: 62, confidence: 0.9 },
    ];
    const chordOut = detectGuitarArticulations(bendPcm, chordNotes, SR);
    expect(chordOut[0].articulation).toBeUndefined();
    expect(chordOut[1].articulation).toBeUndefined();

    // Pure deterministic white noise
    const noise = new Float32Array(Math.round(0.5 * SR));
    let seed = 42;
    for (let i = 0; i < noise.length; i += 1) {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      noise[i] = ((seed / 0xffffffff) * 2 - 1) * 0.25;
    }
    expect(detectGuitarArticulations(noise, singleNote, SR)[0].articulation).toBeUndefined();
  });
});
