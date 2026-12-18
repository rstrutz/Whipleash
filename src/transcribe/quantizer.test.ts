import { describe, expect, it } from 'vitest';
import type { BeatEstimate, RawNoteCandidate } from './engine/types';
import { DEFAULT_FALLBACK_BPM, quantizeRawNotes } from './quantizer';

const steady120Beats: BeatEstimate = {
  beatsSec: [0, 0.5, 1.0, 1.5, 2.0, 2.5, 3.0, 3.5],
  downbeatsSec: [0, 2.0],
  estimatedBpm: 120,
  confidence: 0.92,
};

describe('pure-TS beat-warped rhythm quantizer', () => {
  it('quantizes 4/4, 3/4, and 6/8 across 1/8, 1/16, and triplets grids with exact step counts', () => {
    const notes: RawNoteCandidate[] = [
      { startSec: 0.01, endSec: 0.48, midiPitch: 40, confidence: 0.9 },
      { startSec: 0.51, endSec: 0.98, midiPitch: 45, confidence: 0.85 },
      { startSec: 1.0, endSec: 1.49, midiPitch: 50, confidence: 0.88 },
    ];

    const cases = [
      { meter: '4/4' as const, timingGrid: '1/8' as const, expectedSteps: 8 },
      { meter: '4/4' as const, timingGrid: '1/16' as const, expectedSteps: 16 },
      { meter: '4/4' as const, timingGrid: 'triplets' as const, expectedSteps: 12 },
      { meter: '3/4' as const, timingGrid: '1/8' as const, expectedSteps: 6 },
      { meter: '3/4' as const, timingGrid: '1/16' as const, expectedSteps: 12 },
      { meter: '3/4' as const, timingGrid: 'triplets' as const, expectedSteps: 9 },
      { meter: '6/8' as const, timingGrid: '1/8' as const, expectedSteps: 6 },
      { meter: '6/8' as const, timingGrid: '1/16' as const, expectedSteps: 12 },
      { meter: '6/8' as const, timingGrid: 'triplets' as const, expectedSteps: 18 },
    ];

    for (const c of cases) {
      const res = quantizeRawNotes(notes, steady120Beats, 4.0, {
        sensitivity: 0.5,
        timingGrid: c.timingGrid,
        bpm: 120,
        tempoMultiplier: 1,
        meter: c.meter,
        followTempoDrift: false,
        bar1OffsetSteps: 0,
      });

      expect(res.bars.length).toBeGreaterThanOrEqual(1);
      expect(res.bars[0].stepsPerBar).toBe(c.expectedSteps);
      expect(res.bars[0].slots[0].step).toBe(0);
    }
  });

  it('tracks accelerating tempo when followTempoDrift is true vs fixed grid when false', () => {
    // Tempo slows down sharply: beats at 0, 0.5, 1.1, 1.8, 2.6, 3.5
    const driftingBeats: BeatEstimate = {
      beatsSec: [0, 0.5, 1.1, 1.8, 2.6, 3.5],
      downbeatsSec: [0, 2.6],
      estimatedBpm: 95,
      confidence: 0.85,
    };

    // Note sits squarely on beat 4 (t = 1.8s -> quarter beat 3.0 -> step 6 in 1/8 4/4)
    const notes: RawNoteCandidate[] = [
      { startSec: 0.0, endSec: 0.45, midiPitch: 40, confidence: 0.9 },
      { startSec: 1.8, endSec: 2.4, midiPitch: 52, confidence: 0.9 },
    ];

    const warped = quantizeRawNotes(notes, driftingBeats, 3.5, {
      sensitivity: 0.5,
      timingGrid: '1/8',
      tempoMultiplier: 1,
      meter: '4/4',
      followTempoDrift: true,
      bar1OffsetSteps: 0,
    });

    expect(warped.usedTempoDrift).toBe(true);
    const secondSlot = warped.bars[0].slots.find((s) => s.notes[0].midiPitch === 52);
    expect(secondSlot?.step).toBe(6); // Exact beat 4 (step 6 of 8)
  });

  it('applies tempoMultiplier (0.5x and 2x), bar1OffsetSteps, and perBarGridOverrides', () => {
    const notes: RawNoteCandidate[] = [
      { startSec: 0.0, endSec: 0.5, midiPitch: 40, confidence: 0.9 },
      { startSec: 0.5, endSec: 1.0, midiPitch: 43, confidence: 0.9 },
      { startSec: 2.0, endSec: 2.5, midiPitch: 45, confidence: 0.9 },
    ];

    const halfTime = quantizeRawNotes(notes, steady120Beats, 4.0, {
      sensitivity: 0.5,
      timingGrid: '1/8',
      bpm: 120,
      tempoMultiplier: 0.5,
      meter: '4/4',
      followTempoDrift: false,
      bar1OffsetSteps: 0,
    });
    expect(halfTime.bpm).toBe(60);
    // At 60 BPM, 0.5s is 0.5 quarter = step 1 on 1/8 grid
    expect(halfTime.bars[0].slots[1].step).toBe(1);

    const doubleTime = quantizeRawNotes(notes, steady120Beats, 4.0, {
      sensitivity: 0.5,
      timingGrid: '1/8',
      bpm: 120,
      tempoMultiplier: 2,
      meter: '4/4',
      followTempoDrift: false,
      bar1OffsetSteps: 0,
    });
    expect(doubleTime.bpm).toBe(240);
    // At 240 BPM, 0.5s is 2 quarters = step 4 on 1/8 grid
    expect(doubleTime.bars[0].slots[1].step).toBe(4);

    const shiftedAndOverridden = quantizeRawNotes(notes, steady120Beats, 4.0, {
      sensitivity: 0.5,
      timingGrid: '1/8',
      bpm: 120,
      tempoMultiplier: 1,
      meter: '4/4',
      followTempoDrift: false,
      bar1OffsetSteps: 2,
      perBarGridOverrides: { 1: 'triplets' },
    });
    expect(shiftedAndOverridden.bars[0].slots[0].step).toBe(2);
    expect(shiftedAndOverridden.bars[1].grid).toBe('triplets');
    expect(shiftedAndOverridden.bars[1].stepsPerBar).toBe(12);
  });

  it('splits barline-crossing notes with tie flags and falls back to steady 120 BPM on low beat confidence', () => {
    const lowConfBeats: BeatEstimate = {
      beatsSec: [0.2, 1.3],
      downbeatsSec: [],
      estimatedBpm: null,
      confidence: 0.12,
    };

    // Note holds from t=1.5s to t=2.5s across barline at t=2.0s (at 120 BPM 4/4)
    const notes: RawNoteCandidate[] = [
      { startSec: 1.5, endSec: 2.5, midiPitch: 45, confidence: 0.8 },
      { startSec: 0.0, endSec: 0.5, midiPitch: 40, confidence: 0.3 }, // filtered at 0.5, kept at 0.25
    ];

    const strict = quantizeRawNotes(notes, lowConfBeats, 3.0, {
      sensitivity: 0.5,
      timingGrid: '1/8',
      tempoMultiplier: 1,
      meter: '4/4',
      followTempoDrift: true, // must be forced false due to low confidence
      bar1OffsetSteps: 0,
    });

    expect(strict.bpm).toBe(DEFAULT_FALLBACK_BPM);
    expect(strict.usedTempoDrift).toBe(false);
    expect(strict.bars).toHaveLength(2);
    expect(strict.bars[0].slots[0].notes[0].tieToNext).toBe(true);
    expect(strict.bars[1].slots[0].notes[0].tieFromPrev).toBe(true);

    // Lowering sensitivity admits the softer 0.3 confidence note without re-running inference
    const sensitive = quantizeRawNotes(notes, lowConfBeats, 3.0, {
      sensitivity: 0.25,
      timingGrid: '1/8',
      tempoMultiplier: 1,
      meter: '4/4',
      followTempoDrift: false,
      bar1OffsetSteps: 0,
    });
    expect(sensitive.bars[0].slots[0].notes[0].midiPitch).toBe(40);
  });
});
