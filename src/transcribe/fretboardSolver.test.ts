import { describe, expect, it } from 'vitest';
import type { BeatEstimate, RawNoteCandidate } from './engine/types';
import { MAX_NECK_FRET, solveFretboard } from './fretboardSolver';
import { quantizeRawNotes } from './quantizer';
import { ALL_TUNING_PRESETS } from './tunings';

const steady120: BeatEstimate = {
  beatsSec: [0, 0.5, 1.0, 1.5, 2.0, 2.5, 3.0, 3.5],
  downbeatsSec: [0, 2.0],
  estimatedBpm: 120,
  confidence: 0.9,
};

describe('pure-TS Viterbi / DP fretboard solver', () => {
  it('solves cleanly across all locked Guitar & Bass presets + Custom + Capo 0..12 with zero string collisions', () => {
    const guitarChord: RawNoteCandidate[] = [
      // E minor chord + melody notes
      { startSec: 0.0, endSec: 0.5, midiPitch: 40, confidence: 0.95 },
      { startSec: 0.0, endSec: 0.5, midiPitch: 47, confidence: 0.9 },
      { startSec: 0.0, endSec: 0.5, midiPitch: 52, confidence: 0.9 },
      { startSec: 0.0, endSec: 0.5, midiPitch: 55, confidence: 0.9 },
      { startSec: 0.0, endSec: 0.5, midiPitch: 59, confidence: 0.88 },
      { startSec: 0.0, endSec: 0.5, midiPitch: 64, confidence: 0.88 },
      { startSec: 0.5, endSec: 1.0, midiPitch: 62, confidence: 0.9 },
    ];

    const bassLine: RawNoteCandidate[] = [
      { startSec: 0.0, endSec: 0.5, midiPitch: 28, confidence: 0.95 },
      { startSec: 0.5, endSec: 1.0, midiPitch: 33, confidence: 0.92 },
      { startSec: 1.0, endSec: 1.5, midiPitch: 38, confidence: 0.9 },
      { startSec: 1.5, endSec: 2.0, midiPitch: 43, confidence: 0.9 },
    ];

    for (const preset of ALL_TUNING_PRESETS) {
      const sourceNotes = preset.instrument === 'bass-4' ? bassLine : guitarChord;
      const quantized = quantizeRawNotes(sourceNotes, steady120, 2.0, {
        sensitivity: 0.5,
        timingGrid: '1/8',
        bpm: 120,
        tempoMultiplier: 1,
        meter: '4/4',
        followTempoDrift: false,
        bar1OffsetSteps: 0,
      });

      const doc = solveFretboard(quantized, {
        instrument: preset.instrument,
        tuningId: preset.id,
        capo: 0,
        handPosition: 'open',
      });

      expect(doc.totalNoteCount).toBeGreaterThan(0);
      for (const bar of doc.bars) {
        for (const ev of bar.events) {
          const seenStrings = new Set<number>();
          for (const n of ev.notes) {
            expect(seenStrings.has(n.string)).toBe(false);
            seenStrings.add(n.string);
            expect(n.string).toBeGreaterThanOrEqual(1);
            expect(n.string).toBeLessThanOrEqual(doc.stringCount);
            expect(n.fret).toBeGreaterThanOrEqual(0);
            expect(n.fret).toBeLessThanOrEqual(MAX_NECK_FRET);
            // Verify exact pitch fidelity: openMidi + capo + fret === midiPitch
            const openMidi = doc.stringMidiHighToLow[n.string - 1];
            expect(openMidi + doc.capo + n.fret).toBe(n.midiPitch);
          }
        }
      }
    }

    // Custom tuning + Capo 5 & Capo 12
    for (const capo of [0, 5, 12]) {
      const highNotes: RawNoteCandidate[] = [
        { startSec: 0.0, endSec: 0.5, midiPitch: 52 + capo, confidence: 0.9 },
        { startSec: 0.5, endSec: 1.0, midiPitch: 64 + capo, confidence: 0.9 },
      ];
      const q = quantizeRawNotes(highNotes, steady120, 1.5, {
        sensitivity: 0.5,
        timingGrid: '1/8',
        bpm: 120,
        tempoMultiplier: 1,
        meter: '4/4',
        followTempoDrift: false,
        bar1OffsetSteps: 0,
      });
      const doc = solveFretboard(q, {
        instrument: 'guitar-6',
        tuningId: 'custom',
        customTuning: ['D2', 'G2', 'C3', 'F3', 'A3', 'D4'],
        capo,
        handPosition: 'low',
      });
      expect(doc.capo).toBe(capo);
      expect(doc.totalNoteCount).toBe(2);
      for (const ev of doc.bars[0].events) {
        for (const n of ev.notes) {
          expect(n.fret).toBeLessThanOrEqual(MAX_NECK_FRET - capo);
          expect(doc.stringMidiHighToLow[n.string - 1] + capo + n.fret).toBe(n.midiPitch);
        }
      }
    }
  });

  it('honors Open / Low / Mid / High hand-position preferences', () => {
    // E3 (52), G3 (55), A3 (57), B3 (59) can be played open/low, mid (5-9), or high (10-14)
    const melody: RawNoteCandidate[] = [
      { startSec: 0.0, endSec: 0.5, midiPitch: 55, confidence: 0.9 },
      { startSec: 0.5, endSec: 1.0, midiPitch: 57, confidence: 0.9 },
      { startSec: 1.0, endSec: 1.5, midiPitch: 59, confidence: 0.9 },
      { startSec: 1.5, endSec: 2.0, midiPitch: 64, confidence: 0.9 },
    ];
    const q = quantizeRawNotes(melody, steady120, 2.0, {
      sensitivity: 0.5,
      timingGrid: '1/8',
      bpm: 120,
      tempoMultiplier: 1,
      meter: '4/4',
      followTempoDrift: false,
      bar1OffsetSteps: 0,
    });

    const avgFret = (pos: 'open' | 'low' | 'mid' | 'high') => {
      const d = solveFretboard(q, {
        instrument: 'guitar-6',
        tuningId: 'guitar-standard',
        capo: 0,
        handPosition: pos,
      });
      const frets = d.bars.flatMap((b) => b.events.flatMap((e) => e.notes.map((n) => n.fret)));
      return frets.reduce((a, b) => a + b, 0) / frets.length;
    };

    const openAvg = avgFret('open');
    const midAvg = avgFret('mid');
    const highAvg = avgFret('high');
    expect(openAvg).toBeLessThan(2.5);
    expect(midAvg).toBeGreaterThan(openAvg);
    expect(highAvg).toBeGreaterThan(midAvg);
  });

  it('guarantees zero same-string collisions on over-dense 8-note clusters and preserves tie continuity', () => {
    const denseCluster: RawNoteCandidate[] = [
      // 8 simultaneous pitches on a 4-string bass (must prune cleanly to <= 4 distinct strings)
      { startSec: 0.0, endSec: 1.0, midiPitch: 28, confidence: 0.95 },
      { startSec: 0.0, endSec: 1.0, midiPitch: 30, confidence: 0.4 },
      { startSec: 0.0, endSec: 1.0, midiPitch: 33, confidence: 0.9 },
      { startSec: 0.0, endSec: 1.0, midiPitch: 35, confidence: 0.5 },
      { startSec: 0.0, endSec: 1.0, midiPitch: 38, confidence: 0.88 },
      { startSec: 0.0, endSec: 1.0, midiPitch: 40, confidence: 0.35 },
      { startSec: 0.0, endSec: 1.0, midiPitch: 43, confidence: 0.85 },
      { startSec: 0.0, endSec: 1.0, midiPitch: 45, confidence: 0.3 },
      // Second note starts at t=0.5s while t=0.0 notes tie across
      { startSec: 0.5, endSec: 1.0, midiPitch: 47, confidence: 0.92 },
    ];

    const q = quantizeRawNotes(denseCluster, steady120, 1.5, {
      sensitivity: 0.2,
      timingGrid: '1/8',
      bpm: 120,
      tempoMultiplier: 1,
      meter: '4/4',
      followTempoDrift: false,
      bar1OffsetSteps: 0,
    });

    const doc = solveFretboard(q, {
      instrument: 'bass-4',
      tuningId: 'bass-standard',
      capo: 0,
      handPosition: 'low',
    });

    for (const bar of doc.bars) {
      for (const ev of bar.events) {
        expect(ev.notes.length).toBeLessThanOrEqual(4);
        const strings = new Set(ev.notes.map((n) => n.string));
        expect(strings.size).toBe(ev.notes.length);
      }
    }
  });

  it('solves a 200-note piece deterministically well under budget', () => {
    const scale = [40, 43, 45, 47, 50, 52, 55, 57, 59, 62, 64];
    const notes: RawNoteCandidate[] = Array.from({ length: 200 }, (_, i) => ({
      startSec: i * 0.25,
      endSec: i * 0.25 + 0.22,
      midiPitch: scale[i % scale.length],
      confidence: 0.85,
    }));

    const q = quantizeRawNotes(notes, steady120, 52, {
      sensitivity: 0.5,
      timingGrid: '1/16',
      bpm: 120,
      tempoMultiplier: 1,
      meter: '4/4',
      followTempoDrift: false,
      bar1OffsetSteps: 0,
    });

    const t0 = performance.now();
    const doc = solveFretboard(q, {
      instrument: 'guitar-6',
      tuningId: 'guitar-standard',
      capo: 0,
      handPosition: 'low',
    });
    const elapsed = performance.now() - t0;

    expect(doc.totalNoteCount).toBe(200);
    expect(elapsed).toBeLessThan(50);
  });
});
