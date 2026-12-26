import { describe, expect, it } from 'vitest';
import { DEFAULT_MUSICAL_SETTINGS } from './draftDocument';
import type { BeatEstimate, RawNoteCandidate } from './engine/types';
import { buildDraftTabFromRaw } from './pipeline';
import {
  DEFAULT_FALLBACK_BPM,
  attachDynamicBarTempoMap,
  cleanRawNoteCandidates,
  filterMonophonicBassCandidates,
  inferDetectedMeter,
  quantizeRawNotes,
  resolveInitialDetectedBpm,
} from './quantizer';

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
      letNotesRing: true, // preserve barline ties when ring-out is enabled
      bar1OffsetSteps: 0,
    });

    expect(strict.bpm).toBe(DEFAULT_FALLBACK_BPM);
    expect(strict.usedTempoDrift).toBe(false);
    expect(strict.bars).toHaveLength(2);
    expect(strict.bars[0].slots[0].notes[0].tieToNext).toBe(true);
    expect(strict.bars[1].slots[0].notes[0].tieFromPrev).toBe(true);

    // Default Clean Legato (letNotesRing: false) truncates barline bleed cleanly with zero ties
    const cleanLegato = quantizeRawNotes(notes, lowConfBeats, 3.0, {
      sensitivity: 0.5,
      timingGrid: '1/8',
      tempoMultiplier: 1,
      meter: '4/4',
      followTempoDrift: false,
      letNotesRing: false,
      bar1OffsetSteps: 0,
    });
    expect(cleanLegato.bars).toHaveLength(1);
    expect(cleanLegato.bars[0].slots[0].notes[0].tieToNext).toBeUndefined();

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

  it('drastically reduces overlapping tie chains on a realistic classical acoustic arpeggio in Clean Legato vs Let notes ring', () => {
    // 2 bars of steady 8th-note Em -> Am acoustic fingerpicked arpeggios at 84 BPM
    // Every open string rings out for 1.6 seconds across subsequent arpeggio notes & barline!
    const bpm = 84;
    const eighthSec = 60 / bpm / 2; // ~0.3571s
    const arpeggioPitches = [
      // Bar 1 (Em): E2, B2, E3, G3, B3, E4, B3, G3
      40, 47, 52, 55, 59, 64, 59, 55,
      // Bar 2 (Am): A2, E3, A3, C4, E4, A4, E4, C4
      45, 52, 57, 60, 64, 69, 64, 60,
    ];
    const arpeggioNotes: RawNoteCandidate[] = arpeggioPitches.map((midiPitch, i) => ({
      startSec: i * eighthSec,
      endSec: i * eighthSec + 1.6, // realistic open-string acoustic ring-out
      midiPitch,
      confidence: 0.88,
    }));

    const beats84: BeatEstimate = {
      beatsSec: Array.from({ length: 8 }, (_, i) => i * (60 / bpm)),
      downbeatsSec: [0, 4 * (60 / bpm)],
      estimatedBpm: bpm,
      confidence: 0.85,
    };

    const raw = {
      engineId: 'test',
      backendUsed: 'wasm' as const,
      durationSec: 16 * eighthSec + 0.5,
      elapsedMs: 10,
      beats: beats84,
      notes: arpeggioNotes,
    };

    const countTies = (tex: string) => (tex.match(/(?:^|[\s(])-\.\d/g) ?? []).length;

    const cleanSingleVoiceOut = buildDraftTabFromRaw(raw, {
      ...DEFAULT_MUSICAL_SETTINGS,
      bpm,
      timingGrid: '1/16',
      meter: '4/4',
      letNotesRing: false,
      twoVoiceGuitar: false,
    });
    const cleanTwoVoiceOut = buildDraftTabFromRaw(raw, {
      ...DEFAULT_MUSICAL_SETTINGS,
      bpm,
      timingGrid: '1/16',
      meter: '4/4',
      letNotesRing: false,
      twoVoiceGuitar: true,
    });
    const ringOut = buildDraftTabFromRaw(raw, {
      ...DEFAULT_MUSICAL_SETTINGS,
      bpm,
      timingGrid: '1/16',
      meter: '4/4',
      letNotesRing: true,
      twoVoiceGuitar: false,
    });

    const cleanSingleTies = countTies(cleanSingleVoiceOut.scoreNotation);
    const cleanTwoVoiceTies = countTies(cleanTwoVoiceOut.scoreNotation);
    const ringTies = countTies(ringOut.scoreNotation);

    expect(ringTies).toBeGreaterThanOrEqual(20);
    expect(cleanSingleTies).toBe(0);
    expect(cleanTwoVoiceOut.scoreNotation).toContain('\\voice');
    expect(cleanTwoVoiceTies).toBeLessThanOrEqual(4);
    expect(cleanSingleVoiceOut.draft.bars).toHaveLength(2);
    expect(cleanSingleVoiceOut.draft.totalNoteCount).toBe(16);
    // Every arpeggio event in Bar 1 is a clean 1-note eighth note (durationSteps = 2 on 1/16 grid)
    expect(
      cleanSingleVoiceOut.draft.bars[0].events.every(
        (e) => e.notes.length === 1 && e.durationSteps === 2,
      ),
    ).toBe(true);
  });

  it('aligns <= 35 ms strummed chords into vertical chords without collapsing fast melodic runs', () => {
    // 6-string G major strum spanning 30 ms right across a 16th-note grid boundary at 120 BPM (0.0625s)
    const strummedChord: RawNoteCandidate[] = [
      { startSec: 0.048, endSec: 0.6, midiPitch: 43, confidence: 0.92 },
      { startSec: 0.054, endSec: 0.6, midiPitch: 47, confidence: 0.88 },
      { startSec: 0.06, endSec: 0.6, midiPitch: 50, confidence: 0.89 },
      { startSec: 0.066, endSec: 0.6, midiPitch: 55, confidence: 0.87 },
      { startSec: 0.072, endSec: 0.6, midiPitch: 59, confidence: 0.85 },
      { startSec: 0.078, endSec: 0.6, midiPitch: 67, confidence: 0.84 },
    ];

    const cleanedChord = cleanRawNoteCandidates(strummedChord);
    expect(cleanedChord).toHaveLength(6);
    const uniqueStarts = new Set(cleanedChord.map((n) => n.startSec));
    expect(uniqueStarts.size).toBe(1);

    const q = quantizeRawNotes(strummedChord, steady120Beats, 1.0, {
      sensitivity: 0.5,
      timingGrid: '1/16',
      bpm: 120,
      tempoMultiplier: 1,
      meter: '4/4',
      followTempoDrift: false,
      letNotesRing: false,
      bar1OffsetSteps: 0,
    });
    expect(q.bars[0].slots).toHaveLength(1);
    expect(q.bars[0].slots[0].notes).toHaveLength(6);

    // Fast single-note run spaced 75 ms apart (> 35 ms) stays distinct
    const fastRun: RawNoteCandidate[] = [
      { startSec: 0.0, endSec: 0.07, midiPitch: 52, confidence: 0.9 },
      { startSec: 0.075, endSec: 0.145, midiPitch: 54, confidence: 0.9 },
      { startSec: 0.15, endSec: 0.22, midiPitch: 55, confidence: 0.9 },
    ];
    const cleanedRun = cleanRawNoteCandidates(fastRun);
    expect(new Set(cleanedRun.map((n) => n.startSec)).size).toBe(3);
  });

  it('suppresses +12/+19 weaker harmonic ghosts, strips < 45 ms blips, and merges <= 60 ms same-pitch stutters', () => {
    const noisyInput: RawNoteCandidate[] = [
      // Strong fundamental E2 (40) with weak +12 octave ghost (52) and weak +19 ghost (59)
      { startSec: 0.0, endSec: 0.5, midiPitch: 40, confidence: 0.92 },
      { startSec: 0.01, endSec: 0.4, midiPitch: 52, confidence: 0.55 }, // < 0.92 * 0.82 -> suppressed
      { startSec: 0.015, endSec: 0.35, midiPitch: 59, confidence: 0.5 }, // < 0.92 * 0.82 -> suppressed

      // Genuine strong power chord / octave (A2=45 + A3=57 both strong -> preserved!)
      { startSec: 0.5, endSec: 1.0, midiPitch: 45, confidence: 0.9 },
      { startSec: 0.505, endSec: 1.0, midiPitch: 57, confidence: 0.84 }, // >= 0.9 * 0.82 -> kept

      // Sub-45 ms transient pick-click blip -> stripped
      { startSec: 1.0, endSec: 1.03, midiPitch: 66, confidence: 0.7 },

      // Rapid same-pitch re-trigger stutter within <= 60 ms -> merged into one note [1.2, 1.65]
      { startSec: 1.2, endSec: 1.23, midiPitch: 50, confidence: 0.65 },
      { startSec: 1.245, endSec: 1.65, midiPitch: 50, confidence: 0.88 },

      // Deliberate repeated-note 8th-note riff (IOI = 250 ms > 60 ms) -> preserved as 2 distinct notes
      { startSec: 2.0, endSec: 2.23, midiPitch: 40, confidence: 0.9 },
      { startSec: 2.25, endSec: 2.48, midiPitch: 40, confidence: 0.9 },
    ];

    const cleaned = cleanRawNoteCandidates(noisyInput);
    expect(cleaned.map((n) => n.midiPitch)).toEqual([40, 45, 57, 50, 40, 40]);

    const mergedD3 = cleaned.find((n) => n.midiPitch === 50)!;
    expect(mergedD3.startSec).toBeCloseTo(1.2, 3);
    expect(mergedD3.endSec).toBeCloseTo(1.65, 3);
    expect(mergedD3.confidence).toBeCloseTo(0.88, 3);
  });

  it('prefers natural 70-145 BPM octave over ambiguous 167 BPM double-time or 52 BPM half-time while honoring manual BPM', () => {
    const doubleTimeArpeggioBeats: BeatEstimate = {
      beatsSec: Array.from({ length: 16 }, (_, i) => Math.round(i * (60 / 167) * 1000) / 1000),
      downbeatsSec: [0, Math.round(8 * (60 / 167) * 1000) / 1000],
      estimatedBpm: 167,
      confidence: 0.74,
    };
    expect(resolveInitialDetectedBpm(doubleTimeArpeggioBeats)).toBe(84);

    const halfTimeBeats: BeatEstimate = {
      beatsSec: [0, 1.15, 2.3, 3.45],
      downbeatsSec: [0],
      estimatedBpm: 52,
      confidence: 0.62,
    };
    expect(resolveInitialDetectedBpm(halfTimeBeats)).toBe(104);

    // Explicit manual BPM override (e.g. user types 167 or taps x2) is always honored untouched
    const manualRes = quantizeRawNotes(
      [{ startSec: 0, endSec: 0.5, midiPitch: 40, confidence: 0.9 }],
      doubleTimeArpeggioBeats,
      2.0,
      {
        sensitivity: 0.5,
        timingGrid: '1/16',
        bpm: 167,
        tempoMultiplier: 1,
        meter: '4/4',
        followTempoDrift: false,
        bar1OffsetSteps: 0,
      },
    );
    expect(manualRes.bpm).toBe(167);
  });

  it('keeps 2-note 24 ms fingerpicked rolls separate while still aligning >= 3-note strums', () => {
    // Two fingerpicked notes 24 ms apart (> 16 ms dyad window, < 35 ms legacy strum window)
    const twoNoteRoll: RawNoteCandidate[] = [
      { startSec: 0.1, endSec: 0.6, midiPitch: 40, confidence: 0.9 },
      { startSec: 0.124, endSec: 0.6, midiPitch: 55, confidence: 0.88 },
    ];
    const cleanedRoll = cleanRawNoteCandidates(twoNoteRoll);
    expect(cleanedRoll).toHaveLength(2);
    expect(cleanedRoll[0].startSec).toBeCloseTo(0.1, 4);
    expect(cleanedRoll[1].startSec).toBeCloseTo(0.124, 4);

    // Tight 2-note pinch within 12 ms still aligns cleanly
    const tightPinch: RawNoteCandidate[] = [
      { startSec: 0.2, endSec: 0.7, midiPitch: 40, confidence: 0.9 },
      { startSec: 0.212, endSec: 0.7, midiPitch: 64, confidence: 0.88 },
    ];
    const cleanedPinch = cleanRawNoteCandidates(tightPinch);
    expect(new Set(cleanedPinch.map((n) => n.startSec)).size).toBe(1);
  });

  it('preserves 32 ms 1-frame Okarina bass notes and suppresses stray monophonic bass double-stops', () => {
    // 1-frame (32 ms) Okarina bass note survives on noteEngine: 'okarina' / instrument: 'bass-4'
    const shortBass: RawNoteCandidate[] = [
      { startSec: 0.0, endSec: 0.032, midiPitch: 33, confidence: 0.82 },
    ];
    const okarinaBass = quantizeRawNotes(
      shortBass,
      steady120Beats,
      1.0,
      {
        sensitivity: 0.5,
        timingGrid: '1/16',
        bpm: 120,
        tempoMultiplier: 1,
        meter: '4/4',
        followTempoDrift: false,
        bar1OffsetSteps: 0,
      },
      undefined,
      {
        noteEngine: 'okarina',
        instrument: 'bass-4',
      },
    );
    expect(okarinaBass.bars[0].slots).toHaveLength(1);
    expect(okarinaBass.bars[0].slots[0].notes[0].midiPitch).toBe(33);

    // Stray bleed double-stop on bass collapses to the strongest fundamental; genuine high-conf dyad survives
    const bassWithStrayDoubleStop: RawNoteCandidate[] = [
      // Slot 1: Strong E1 (28) + weaker bleed B1 (35) -> B1 suppressed
      { startSec: 0.0, endSec: 0.45, midiPitch: 28, confidence: 0.85 },
      { startSec: 0.008, endSec: 0.35, midiPitch: 35, confidence: 0.62 },
      // Slot 2: Genuine very high-confidence non-overtone bass dyad (A1=33 + C3=48) -> kept
      { startSec: 1.0, endSec: 1.45, midiPitch: 33, confidence: 0.94 },
      { startSec: 1.005, endSec: 1.45, midiPitch: 48, confidence: 0.91 },
    ];
    const filtered = filterMonophonicBassCandidates(bassWithStrayDoubleStop);
    expect(filtered.map((n) => n.midiPitch)).toEqual([28, 33, 48]);
  });

  it('maps pickup notes before beatsSec[0] cleanly in beat-warped mode without clumping to step 0', () => {
    // First downbeat starts at t = 1.0s (2-beat pickup from t = 0.0s..1.0s at 120 BPM)
    const pickupBeats: BeatEstimate = {
      beatsSec: [1.0, 1.5, 2.0, 2.5, 3.0, 3.5],
      downbeatsSec: [1.0, 3.0],
      estimatedBpm: 120,
      confidence: 0.9,
    };
    const pickupNotes: RawNoteCandidate[] = [
      { startSec: 0.0, endSec: 0.45, midiPitch: 40, confidence: 0.9 },
      { startSec: 0.5, endSec: 0.95, midiPitch: 43, confidence: 0.9 },
      { startSec: 1.0, endSec: 1.45, midiPitch: 45, confidence: 0.9 },
    ];
    const warped = quantizeRawNotes(pickupNotes, pickupBeats, 4.0, {
      sensitivity: 0.5,
      timingGrid: '1/8',
      tempoMultiplier: 1,
      meter: '4/4',
      followTempoDrift: true,
      bar1OffsetSteps: 0,
    });
    expect(warped.usedTempoDrift).toBe(true);
    const allSlots = warped.bars.flatMap((b) =>
      b.slots.map((s) => ({ bar: b.barIndex, step: s.step, pitch: s.notes[0].midiPitch })),
    );
    // All 3 notes must occupy distinct grid positions (zero clumping at bar 0 step 0)
    expect(allSlots).toHaveLength(3);
    expect(new Set(allSlots.map((s) => `${s.bar}:${s.step}`)).size).toBe(3);
  });

  it('infers 3/4, 4/4, and 6/8 meters cleanly from downbeat intervals and falls back to 4/4 on low confidence or ambiguous grouping', () => {
    // 3/4 waltz: 3 beats per downbeat across 3 bars
    const waltzBeats: BeatEstimate = {
      beatsSec: [0, 0.5, 1.0, 1.5, 2.0, 2.5, 3.0, 3.5, 4.0],
      downbeatsSec: [0, 1.5, 3.0, 4.5],
      estimatedBpm: 120,
      confidence: 0.9,
    };
    expect(inferDetectedMeter(waltzBeats)).toBe('3/4');

    // 4/4 standard: 4 beats per downbeat
    expect(inferDetectedMeter(steady120Beats)).toBe('4/4');

    // 6/8 compound: 6 eighth-note beats per downbeat at 180 BPM pulse (preserved by natural tempo prior!)
    const compound68Beats: BeatEstimate = {
      beatsSec: Array.from({ length: 18 }, (_, i) => i * (1 / 3)),
      downbeatsSec: [0, 2.0, 4.0, 6.0],
      estimatedBpm: 180,
      confidence: 0.9,
    };
    expect(inferDetectedMeter(compound68Beats)).toBe('6/8');
    expect(resolveInitialDetectedBpm(compound68Beats)).toBe(180);

    // Low beat confidence -> 4/4 fallback
    expect(inferDetectedMeter({ ...waltzBeats, confidence: 0.25 })).toBe('4/4');

    // Ambiguous alternating 3/4 and 4/4 intervals (< 60% consistency) -> 4/4 fallback
    const ambiguousBeats: BeatEstimate = {
      beatsSec: [0, 0.5, 1.0, 1.5, 2.0, 2.5, 3.0, 3.5, 4.0, 4.5, 5.0, 5.5, 6.0, 6.5],
      downbeatsSec: [0, 1.5, 3.5, 5.0, 7.0], // counts: [3, 4, 3, 4] -> 50% < 60%
      estimatedBpm: 120,
      confidence: 0.85,
    };
    expect(inferDetectedMeter(ambiguousBeats)).toBe('4/4');

    // 5-string Bass gets the same monophonic de-clumping as 4-string Bass
    const bass5Bleed: RawNoteCandidate[] = [
      { startSec: 0.0, endSec: 0.45, midiPitch: 23, confidence: 0.88 },
      { startSec: 0.01, endSec: 0.35, midiPitch: 30, confidence: 0.6 },
    ];
    expect(cleanRawNoteCandidates(bass5Bleed, { instrument: 'bass-5' }).map((n) => n.midiPitch)).toEqual([23]);
  });

  it('detects odd & compound meters (5/4, 7/8, 12/8) with strict confidence gating and zero false positives on 4/4', () => {
    // 5/4 Take Five style: 5 quarter beats per downbeat across 4 bars (100% consistent)
    const fiveFourBeats: BeatEstimate = {
      beatsSec: Array.from({ length: 21 }, (_, i) => i * 0.5),
      downbeatsSec: [0, 2.5, 5.0, 7.5, 10.0],
      estimatedBpm: 120,
      confidence: 0.9,
    };
    expect(inferDetectedMeter(fiveFourBeats)).toBe('5/4');

    // 7/8 asymmetric groove (2+2+3): 7 eighth pulses per downbeat across 4 bars at 210 eighth-BPM
    const step78 = 60 / 210;
    const sevenEightBeats: BeatEstimate = {
      beatsSec: Array.from({ length: 29 }, (_, i) => i * step78),
      downbeatsSec: [0, 7 * step78, 14 * step78, 21 * step78, 28 * step78],
      estimatedBpm: 210,
      confidence: 0.9,
    };
    expect(inferDetectedMeter(sevenEightBeats)).toBe('7/8');

    // 12/8 slow blues shuffle: 12 eighth pulses per downbeat across 3 bars at 180 eighth-BPM
    const step128 = 60 / 180;
    const twelveEightBeats: BeatEstimate = {
      beatsSec: Array.from({ length: 37 }, (_, i) => i * step128),
      downbeatsSec: [0, 12 * step128, 24 * step128, 36 * step128],
      estimatedBpm: 180,
      confidence: 0.9,
    };
    expect(inferDetectedMeter(twelveEightBeats)).toBe('12/8');

    // Straight 4/4 with a single 5-beat glitch bar MUST NOT false-trigger 5/4
    const fourFourWithGlitch: BeatEstimate = {
      beatsSec: Array.from({ length: 18 }, (_, i) => i * 0.5),
      downbeatsSec: [0, 2.0, 4.0, 6.5, 8.5], // [4, 4, 5, 4]
      estimatedBpm: 120,
      confidence: 0.9,
    };
    expect(inferDetectedMeter(fourFourWithGlitch)).toBe('4/4');
  });

  it('attaches smoothed bar-level dynamic tempo changes without jittering on small +/- 2 BPM drift', () => {
    // 4 bars at 120 BPM (0.5s/beat) followed by 4 bars at 144 BPM (0.4167s/beat)
    const beatsSec: number[] = [];
    let t = 0;
    for (let i = 0; i < 16; i += 1) {
      beatsSec.push(t);
      t += 0.5;
    }
    for (let i = 0; i < 17; i += 1) {
      beatsSec.push(t);
      t += 60 / 144;
    }
    const accelBeats: BeatEstimate = {
      beatsSec,
      downbeatsSec: [0, 2, 4, 6, 8, 8 + 4 * (60 / 144), 8 + 8 * (60 / 144), 8 + 12 * (60 / 144)],
      estimatedBpm: 120,
      confidence: 0.94,
    };
    const notes: RawNoteCandidate[] = Array.from({ length: 8 }, (_, bar) => ({
      startSec: beatsSec[bar * 4],
      endSec: beatsSec[bar * 4] + 0.3,
      midiPitch: 52,
      confidence: 0.92,
    }));

    const q = quantizeRawNotes(notes, accelBeats, t, {
      sensitivity: 0.5,
      timingGrid: '1/8',
      tempoMultiplier: 1,
      meter: '4/4',
      followTempoDrift: true,
      bar1OffsetSteps: 0,
    });
    const tempoUpdates = q.bars.filter((b) => b.tempoBpm !== undefined);
    expect(tempoUpdates.length).toBeGreaterThanOrEqual(1);
    expect(tempoUpdates.some((b) => (b.tempoBpm ?? 0) >= 138 && (b.tempoBpm ?? 0) <= 148)).toBe(true);

    // Slight +/- 2 BPM human timing jitter stays completely clean (0 mid-song tempo changes)
    const jitterBeatsSec: number[] = [0];
    const deltas = [0.5, 0.492, 0.508, 0.496, 0.505, 0.494, 0.506, 0.498, 0.5, 0.504, 0.495, 0.503, 0.499, 0.501, 0.497, 0.502];
    for (const d of deltas) jitterBeatsSec.push(jitterBeatsSec[jitterBeatsSec.length - 1] + d);
    const jitterBeats: BeatEstimate = {
      beatsSec: jitterBeatsSec,
      downbeatsSec: [0, jitterBeatsSec[4], jitterBeatsSec[8], jitterBeatsSec[12]],
      estimatedBpm: 120,
      confidence: 0.92,
    };
    const steadyNotes: RawNoteCandidate[] = [0, 4, 8, 12].map((idx) => ({
      startSec: jitterBeatsSec[idx],
      endSec: jitterBeatsSec[idx] + 0.3,
      midiPitch: 52,
      confidence: 0.92,
    }));
    const steadyQ = quantizeRawNotes(steadyNotes, jitterBeats, jitterBeatsSec[jitterBeatsSec.length - 1], {
      sensitivity: 0.5,
      timingGrid: '1/8',
      tempoMultiplier: 1,
      meter: '4/4',
      followTempoDrift: true,
      bar1OffsetSteps: 0,
    });
    expect(steadyQ.bars.filter((b) => b.tempoBpm !== undefined)).toHaveLength(0);
    // Also verify attachDynamicBarTempoMap is a clean exported no-op when followTempoDrift is false
    const copyBars = steadyQ.bars.map((b) => ({ ...b, tempoBpm: undefined }));
    attachDynamicBarTempoMap(copyBars, {
      usedTempoDrift: false,
      beats: accelBeats,
      baseBpm: 120,
      quartersPerBar: 4,
      quarterToTime: (qVal) => qVal * 0.5,
    });
    expect(copyBars.filter((b) => b.tempoBpm !== undefined)).toHaveLength(0);
  });
});
