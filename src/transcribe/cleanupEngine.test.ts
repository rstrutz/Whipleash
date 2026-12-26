import * as alphaTab from '@coderline/alphatab';
import { describe, expect, it } from 'vitest';
import {
  applyBarEditToSession,
  applyCommittedCleanupToDraft,
  applyPerBarGridToSession,
  buildCommittedCleanupState,
  canRedoCleanup,
  canUndoCleanup,
  createCleanupSession,
  deleteDrumHitInBar,
  deleteNoteInBar,
  deletePianoNoteInBar,
  extractBarNoteSpans,
  extractPianoBarSpans,
  getCurrentCleanupSnapshot,
  getDrumActionAvailability,
  getEditedBarIndices,
  getNoteActionAvailability,
  getPianoActionAvailability,
  getTuningContextFromDraft,
  getVocalActionAvailability,
  hasVisitEdits,
  moveDrumKitPieceInBar,
  moveNoteStringInBar,
  nudgeDrumHitInBar,
  nudgeNoteBeatInBar,
  nudgePianoBeatInBar,
  redoCleanupSession,
  resetBarInSession,
  shiftNotePitchInBar,
  shiftPianoPitchInBar,
  shiftVocalPitchInBar,
  stepNoteLengthInBar,
  stepPianoLengthInBar,
  sumEditCounts,
  switchPianoNoteHandInBar,
  undoCleanupSession,
} from './cleanupEngine';
import { DEFAULT_MUSICAL_SETTINGS, type DraftTabBar } from './draftDocument';
import { emitAlphaTex } from './emitAlphaTex';
import { emitAsciiTab } from './emitAsciiTab';
import type { RawTranscriptionResult } from './engine/types';
import {
  buildDraftExportBaseName,
  cleanSongTitleFromFileName,
  exportNotationToGp7Binary,
} from './exportDraft';
import { buildDraftTabFromRaw } from './pipeline';

function makeTwoBarRaw(): RawTranscriptionResult {
  return {
    engineId: 'test',
    backendUsed: 'wasm',
    durationSec: 4.0,
    elapsedMs: 12,
    beats: {
      beatsSec: [0, 0.5, 1.0, 1.5, 2.0, 2.5, 3.0, 3.5],
      downbeatsSec: [0, 2.0],
      estimatedBpm: 120,
      confidence: 0.92,
    },
    notes: [
      // Bar 1: A2 (45), E3 (52), A3 (57)
      { startSec: 0.0, endSec: 0.25, midiPitch: 45, confidence: 0.95 },
      { startSec: 0.5, endSec: 0.75, midiPitch: 52, confidence: 0.92 },
      { startSec: 1.0, endSec: 1.5, midiPitch: 57, confidence: 0.91 },
      // Bar 2: C3 (48), G3 (55)
      { startSec: 2.0, endSec: 2.5, midiPitch: 48, confidence: 0.94 },
      { startSec: 3.0, endSec: 3.5, midiPitch: 55, confidence: 0.93 },
    ],
  };
}

describe('cleanupEngine surgical operations', () => {
  it('supports Delete cleanly including multi-segment intra-bar tied notes', () => {
    const bar: DraftTabBar = {
      barIndex: 0,
      grid: '1/16',
      stepsPerBar: 16,
      events: [
        {
          id: 'b0-e0',
          step: 0,
          durationSteps: 2,
          notes: [{ id: 'n-bass', midiPitch: 45, string: 5, fret: 0, confidence: 0.9, tieToNext: true }],
        },
        {
          id: 'b0-e1',
          step: 2,
          durationSteps: 2,
          notes: [
            { id: 'n-bass-t', midiPitch: 45, string: 5, fret: 0, confidence: 0.9, tieFromPrev: true },
            { id: 'n-high', midiPitch: 55, string: 3, fret: 0, confidence: 0.9 },
          ],
        },
      ],
    };

    const spans = extractBarNoteSpans(bar);
    expect(spans).toHaveLength(2);
    expect(spans[0].id).toBe('n-bass');
    expect(spans[0].durationSteps).toBe(4);

    const afterDelete = deleteNoteInBar(bar, 'n-bass')!;
    const remaining = extractBarNoteSpans(afterDelete);
    expect(remaining).toHaveLength(1);
    expect(remaining[0].id).toBe('n-high');
    expect(remaining[0].startStep).toBe(2);
    // Zero orphaned tieFromPrev notes left behind
    for (const ev of afterDelete.events) {
      for (const n of ev.notes) {
        expect(n.tieFromPrev).toBeUndefined();
      }
    }
  });

  it('moves String ↑ / ↓ keeping exact MIDI pitch and enforces 0..24, capo, and collision bounds', () => {
    const tuningNoCapo = {
      stringCount: 6 as const,
      stringMidiHighToLow: [64, 59, 55, 50, 45, 40],
      capo: 0,
    };

    // Note on String 5 fret 5 (D3 = MIDI 50) -> String ↑ = String 4 fret 0; String ↓ = String 6 fret 10
    const bar: DraftTabBar = {
      barIndex: 0,
      grid: '1/16',
      stepsPerBar: 16,
      events: [
        {
          id: 'e0',
          step: 0,
          durationSteps: 4,
          notes: [{ id: 'n1', midiPitch: 50, string: 5, fret: 5, confidence: 0.9 }],
        },
      ],
    };

    const up = moveNoteStringInBar(bar, 'n1', 'up', tuningNoCapo)!;
    const upSpan = extractBarNoteSpans(up)[0];
    expect(upSpan.string).toBe(4);
    expect(upSpan.fret).toBe(0);
    expect(upSpan.midiPitch).toBe(50);

    const down = moveNoteStringInBar(bar, 'n1', 'down', tuningNoCapo)!;
    const downSpan = extractBarNoteSpans(down)[0];
    expect(downSpan.string).toBe(6);
    expect(downSpan.fret).toBe(10);
    expect(downSpan.midiPitch).toBe(50);

    // Moving further up from String 4 fret 0 (MIDI 50) to String 3 (open 55) is unplayable (< 0)
    const availAtOpenD = getNoteActionAvailability(up, 'n1', '4/4', tuningNoCapo);
    expect(availAtOpenD.canMoveStringUp).toBe(false);
    expect(availAtOpenD.canMoveStringDown).toBe(true);

    // Collision check: add a note on String 4 at step 2 overlapping [0, 4)
    const collidingBar: DraftTabBar = {
      barIndex: 0,
      grid: '1/16',
      stepsPerBar: 16,
      events: [
        {
          id: 'e0',
          step: 0,
          durationSteps: 2,
          notes: [{ id: 'n1', midiPitch: 50, string: 5, fret: 5, confidence: 0.9, tieToNext: true }],
        },
        {
          id: 'e1',
          step: 2,
          durationSteps: 2,
          notes: [
            { id: 'n1-t', midiPitch: 50, string: 5, fret: 5, confidence: 0.9, tieFromPrev: true },
            { id: 'n2', midiPitch: 52, string: 4, fret: 2, confidence: 0.9 },
          ],
        },
      ],
    };
    const availCollision = getNoteActionAvailability(collidingBar, 'n1', '4/4', tuningNoCapo);
    expect(availCollision.canMoveStringUp).toBe(false);

    // Capo bound check: Capo 5 -> max playable fret = 19.
    // MIDI 66 on String 4 (open 50 + capo 5 = 55 -> fret 11). Moving down to String 5 (open 45 + 5 = 50 -> fret 16 ok),
    // Moving down to String 6 (open 40 + 5 = 45 -> fret 21 > 19, forbidden)
    const tuningCapo5 = { ...tuningNoCapo, capo: 5 };
    const highCapoBar: DraftTabBar = {
      barIndex: 0,
      grid: '1/16',
      stepsPerBar: 16,
      events: [
        {
          id: 'e0',
          step: 0,
          durationSteps: 2,
          notes: [{ id: 'nh', midiPitch: 66, string: 5, fret: 16, confidence: 0.9 }],
        },
      ],
    };
    const capoAvail = getNoteActionAvailability(highCapoBar, 'nh', '4/4', tuningCapo5);
    expect(capoAvail.canMoveStringDown).toBe(false);
    expect(capoAvail.canMoveStringUp).toBe(true);
  });

  it('shifts Pitch ±1 / ±8va cleanly within playable bounds and disables out-of-range shifts', () => {
    const tuning = {
      stringCount: 6 as const,
      stringMidiHighToLow: [64, 59, 55, 50, 45, 40],
      capo: 0,
    };

    const bar: DraftTabBar = {
      barIndex: 0,
      grid: '1/16',
      stepsPerBar: 16,
      events: [
        {
          id: 'e0',
          step: 0,
          durationSteps: 2,
          notes: [{ id: 'n1', midiPitch: 45, string: 5, fret: 0, confidence: 0.9 }],
        },
      ],
    };

    // +1 semitone stays on String 5 fret 1
    const up1 = shiftNotePitchInBar(bar, 'n1', 1, tuning)!;
    expect(up1.nextMidiPitch).toBe(46);
    expect(extractBarNoteSpans(up1.bar)[0]).toMatchObject({ string: 5, fret: 1, midiPitch: 46 });

    // -1 semitone from open A2 (45) drops to String 6 fret 4 (Ab2 = 44)
    const down1 = shiftNotePitchInBar(bar, 'n1', -1, tuning)!;
    expect(down1.nextMidiPitch).toBe(44);
    expect(extractBarNoteSpans(down1.bar)[0]).toMatchObject({ string: 6, fret: 4, midiPitch: 44 });

    // +8va from A2 (45, fret 0) moves to comfortable low-fret position (String 3 fret 2, A3 = 57)
    const up8 = shiftNotePitchInBar(bar, 'n1', 12, tuning)!;
    expect(up8.nextMidiPitch).toBe(57);
    const up8Span = extractBarNoteSpans(up8.bar)[0];
    expect(up8Span.midiPitch).toBe(57);
    expect(up8Span.fret).toBeLessThanOrEqual(7);

    // -8va from A2 (45 -> MIDI 33, below E2 = 40) is unplayable -> disabled
    const avail = getNoteActionAvailability(bar, 'n1', '4/4', tuning);
    expect(avail.canPitchDownOctave).toBe(false);
    expect(shiftNotePitchInBar(bar, 'n1', -12, tuning)).toBeNull();
  });

  it('nudges Beat ‹ / › strictly clamped inside the bar with zero same-string collisions', () => {
    const bar: DraftTabBar = {
      barIndex: 0,
      grid: '1/16',
      stepsPerBar: 16,
      events: [
        {
          id: 'e0',
          step: 0,
          durationSteps: 2,
          notes: [{ id: 'first', midiPitch: 45, string: 5, fret: 0, confidence: 0.9 }],
        },
        {
          id: 'e1',
          step: 3,
          durationSteps: 2,
          notes: [{ id: 'second', midiPitch: 47, string: 5, fret: 2, confidence: 0.9 }],
        },
        {
          id: 'e2',
          step: 15,
          durationSteps: 1,
          notes: [{ id: 'last', midiPitch: 48, string: 5, fret: 3, confidence: 0.9 }],
        },
      ],
    };

    // Cannot nudge step 0 left or step 15 right
    expect(nudgeNoteBeatInBar(bar, 'first', -1)).toBeNull();
    expect(nudgeNoteBeatInBar(bar, 'last', 1)).toBeNull();

    // Nudge `first` right to step 1 -> ok, and right again to step 2 -> duration clamps to 1 before `second` at step 3
    const r1 = nudgeNoteBeatInBar(bar, 'first', 1)!;
    expect(extractBarNoteSpans(r1).find((s) => s.id === 'first')).toMatchObject({
      startStep: 1,
      durationSteps: 2,
    });
    const r2 = nudgeNoteBeatInBar(r1, 'first', 1)!;
    expect(extractBarNoteSpans(r2).find((s) => s.id === 'first')).toMatchObject({
      startStep: 2,
      durationSteps: 1,
    });
    // Nudging into step 3 collides with `second` -> blocked
    expect(nudgeNoteBeatInBar(r2, 'first', 1)).toBeNull();
  });

  it('steps Length − / + through the full musical duration ladder and clamps cleanly', () => {
    // Unobstructed note at step 0 in 4/4 1/16: 1 -> 2 -> 3 -> 4 -> 6 -> 8 -> 16
    let bar: DraftTabBar = {
      barIndex: 0,
      grid: '1/16',
      stepsPerBar: 16,
      events: [
        {
          id: 'e0',
          step: 0,
          durationSteps: 1,
          notes: [{ id: 'n1', midiPitch: 40, string: 6, fret: 0, confidence: 0.9 }],
        },
      ],
    };

    const stepsForward: number[] = [1];
    while (true) {
      const next = stepNoteLengthInBar(bar, 'n1', 'longer', '4/4');
      if (!next) break;
      bar = next;
      stepsForward.push(extractBarNoteSpans(bar)[0].durationSteps);
    }
    expect(stepsForward).toEqual([1, 2, 3, 4, 6, 8, 16]);

    // Step all the way back down
    const stepsBack: number[] = [];
    while (true) {
      const prev = stepNoteLengthInBar(bar, 'n1', 'shorter', '4/4');
      if (!prev) break;
      bar = prev;
      stepsBack.push(extractBarNoteSpans(bar)[0].durationSteps);
    }
    expect(stepsBack).toEqual([8, 6, 4, 3, 2, 1]);

    // Clamped to next note on the same string (at step 5 -> max duration = 5)
    let clampedBar: DraftTabBar = {
      barIndex: 0,
      grid: '1/16',
      stepsPerBar: 16,
      events: [
        {
          id: 'e0',
          step: 0,
          durationSteps: 2,
          notes: [{ id: 'n1', midiPitch: 40, string: 6, fret: 0, confidence: 0.9 }],
        },
        {
          id: 'e1',
          step: 5,
          durationSteps: 2,
          notes: [{ id: 'n2', midiPitch: 42, string: 6, fret: 2, confidence: 0.9 }],
        },
      ],
    };
    clampedBar = stepNoteLengthInBar(clampedBar, 'n1', 'longer', '4/4')!; // 3
    clampedBar = stepNoteLengthInBar(clampedBar, 'n1', 'longer', '4/4')!; // 4
    clampedBar = stepNoteLengthInBar(clampedBar, 'n1', 'longer', '4/4')!; // clamped to 5
    expect(extractBarNoteSpans(clampedBar).find((s) => s.id === 'n1')?.durationSteps).toBe(5);
    expect(stepNoteLengthInBar(clampedBar, 'n1', 'longer', '4/4')).toBeNull();
  });

  it('supports per-bar raw re-quantize isolating untouched bars, Reset bar, Undo/Redo, and valid GP7 export', async () => {
    const raw = makeTwoBarRaw();
    const settings = {
      ...DEFAULT_MUSICAL_SETTINGS,
      title: 'Cleanup Test Riff',
      bpm: 120,
      meter: '4/4' as const,
      timingGrid: '1/16' as const,
    };
    const baseline = buildDraftTabFromRaw(raw, settings);
    expect(baseline.draft.bars.length).toBe(2);

    let session = createCleanupSession(baseline.draft, null);
    expect(hasVisitEdits(session)).toBe(false);
    expect(canUndoCleanup(session)).toBe(false);

    // 1. Edit Bar 1 (pitch +1 on first note)
    const bar0 = getCurrentCleanupSnapshot(session).bars[0];
    const firstNote = extractBarNoteSpans(bar0)[0];
    const tuning = getTuningContextFromDraft(baseline.draft);
    const shifted = shiftNotePitchInBar(bar0, firstNote.id, 1, tuning)!;
    session = applyBarEditToSession(session, 0, shifted.bar, firstNote.id);

    expect(hasVisitEdits(session)).toBe(true);
    expect(canUndoCleanup(session)).toBe(true);
    expect(getEditedBarIndices(session).has(0)).toBe(true);
    expect(getEditedBarIndices(session).has(1)).toBe(false);
    expect(sumEditCounts(getCurrentCleanupSnapshot(session).barEditCounts)).toBe(1);

    const editedBar0Json = JSON.stringify(getCurrentCleanupSnapshot(session).bars[0]);

    // 2. Per-bar re-quantize Bar 2 to `triplets` -> MUST NOT touch Bar 1's manual edit
    session = applyPerBarGridToSession(session, raw, settings, 1, 'triplets');
    const afterGridSnap = getCurrentCleanupSnapshot(session);
    expect(afterGridSnap.bars[1].grid).toBe('triplets');
    expect(afterGridSnap.bars[1].stepsPerBar).toBe(12);
    expect(JSON.stringify(afterGridSnap.bars[0])).toBe(editedBar0Json);
    expect(afterGridSnap.perBarGridOverrides[1]).toBe('triplets');

    // 3. Undo & Redo
    session = undoCleanupSession(session);
    expect(getCurrentCleanupSnapshot(session).bars[1].grid).toBe('1/16');
    expect(canRedoCleanup(session)).toBe(true);

    session = redoCleanupSession(session);
    expect(getCurrentCleanupSnapshot(session).bars[1].grid).toBe('triplets');

    // 4. Reset Bar 1 only (Bar 2 stays triplets), then Undo restores Bar 1 edit
    session = resetBarInSession(session, 0);
    expect(getEditedBarIndices(session).has(0)).toBe(false);
    expect(getCurrentCleanupSnapshot(session).bars[1].grid).toBe('triplets');

    session = undoCleanupSession(session);
    expect(getEditedBarIndices(session).has(0)).toBe(true);

    // 5. Commit & verify alphaTex + ASCII + real Gp7Exporter binary round-trip
    const committed = buildCommittedCleanupState(session, 0)!;
    expect(committed.editCount).toBeGreaterThanOrEqual(2);
    const finalDraft = applyCommittedCleanupToDraft(baseline.draft, committed);
    const finalNotation = emitAlphaTex(finalDraft);
    const finalAscii = emitAsciiTab(finalDraft);

    expect(finalAscii).toContain('Guitar | Standard');
    const gp7 = await exportNotationToGp7Binary(finalNotation, alphaTab);
    expect(gp7.bytes.byteLength).toBeGreaterThan(500);
    expect(gp7.buffer.byteLength).toBe(gp7.bytes.byteLength);
    // GP7 (.gp) is a ZIP archive starting with 'PK' (0x50, 0x4B)
    expect(gp7.bytes[0]).toBe(0x50);
    expect(gp7.bytes[1]).toBe(0x4b);
  });

  it('sanitizes export filenames and default song titles cleanly', () => {
    expect(buildDraftExportBaseName('riff-demo.m4a')).toBe('riff-demo-draft');
    expect(buildDraftExportBaseName('band-mix.wav', { instrumentSuffix: 'guitar-7' })).toBe(
      'band-mix-guitar-7',
    );
    expect(buildDraftExportBaseName('band-mix.wav', { instrumentSuffix: 'bass-5' })).toBe(
      'band-mix-bass-5',
    );
    expect(buildDraftExportBaseName('band-mix.wav', { instrumentSuffix: 'ukulele' })).toBe(
      'band-mix-ukulele',
    );
    expect(buildDraftExportBaseName('My Solo Track!.WAV')).toBe('my-solo-track!-draft');
    expect(cleanSongTitleFromFileName('sample-guitar-riff.m4a')).toBe('Sample Guitar Riff');
    expect(cleanSongTitleFromFileName('Blues_Riff_in_E.mp3')).toBe('Blues Riff in E');
  });

  it('scales surgical Clean Up dynamically across 4-string Ukulele (max fret 18), 5-string Bass, and 7-string Guitar', () => {
    // 7-string Guitar (string 7 = B1 = 35): move E2 (40) from string 6 fret 0 -> string 7 fret 5
    const g7Ctx = getTuningContextFromDraft({
      instrument: 'guitar-7',
      stringCount: 7,
      stringMidiHighToLow: [64, 59, 55, 50, 45, 40, 35],
      capo: 0,
    });
    expect(g7Ctx.stringCount).toBe(7);
    const g7Bar: DraftTabBar = {
      barIndex: 0,
      grid: '1/16',
      stepsPerBar: 16,
      events: [
        {
          id: 'e0',
          step: 0,
          durationSteps: 4,
          notes: [{ id: 'g7-n1', midiPitch: 40, string: 6, fret: 0, confidence: 0.9 }],
        },
      ],
    };
    const g7Down = moveNoteStringInBar(g7Bar, 'g7-n1', 'down', g7Ctx)!;
    expect(extractBarNoteSpans(g7Down)[0]).toMatchObject({ string: 7, fret: 5, midiPitch: 40 });

    // 5-string Bass (string 5 = B0 = 23): move E1 (28) from string 4 fret 0 -> string 5 fret 5
    const b5Ctx = getTuningContextFromDraft({
      instrument: 'bass-5',
      stringCount: 5,
      stringMidiHighToLow: [43, 38, 33, 28, 23],
      capo: 0,
    });
    expect(b5Ctx.stringCount).toBe(5);
    const b5Bar: DraftTabBar = {
      barIndex: 0,
      grid: '1/16',
      stepsPerBar: 16,
      events: [
        {
          id: 'e0',
          step: 0,
          durationSteps: 4,
          notes: [{ id: 'b5-n1', midiPitch: 28, string: 4, fret: 0, confidence: 0.9 }],
        },
      ],
    };
    const b5Down = moveNoteStringInBar(b5Bar, 'b5-n1', 'down', b5Ctx)!;
    expect(extractBarNoteSpans(b5Down)[0]).toMatchObject({ string: 5, fret: 5, midiPitch: 28 });

    // Re-entrant High-G Ukulele (`[A4=69, E4=64, C4=60, G4=67]`, maxFret = 18):
    // G4 (67) on string 3 fret 7 moves down to string 4 fret 0 (open re-entrant G4!)
    const ukeCtx = getTuningContextFromDraft({
      instrument: 'ukulele',
      stringCount: 4,
      stringMidiHighToLow: [69, 64, 60, 67],
      capo: 0,
    });
    expect(ukeCtx.maxFret).toBe(18);
    const ukeBar: DraftTabBar = {
      barIndex: 0,
      grid: '1/16',
      stepsPerBar: 16,
      events: [
        {
          id: 'e0',
          step: 0,
          durationSteps: 4,
          notes: [{ id: 'u1', midiPitch: 67, string: 3, fret: 7, confidence: 0.9 }],
        },
      ],
    };
    const ukeDown = moveNoteStringInBar(ukeBar, 'u1', 'down', ukeCtx)!;
    expect(extractBarNoteSpans(ukeDown)[0]).toMatchObject({ string: 4, fret: 0, midiPitch: 67 });
    // Pitch shift up past fret 18 on top A4 string (MIDI 87 -> 88) must be blocked
    const ukeTopBar: DraftTabBar = {
      barIndex: 0,
      grid: '1/16',
      stepsPerBar: 16,
      events: [
        {
          id: 'e0',
          step: 0,
          durationSteps: 4,
          notes: [{ id: 'utop', midiPitch: 87, string: 1, fret: 18, confidence: 0.9 }],
        },
      ],
    };
    expect(getNoteActionAvailability(ukeTopBar, 'utop', '4/4', ukeCtx).canPitchUp1).toBe(false);
  });

  it('supports Drums 5-row kit moves (preserving closed x vs open o hi-hat), beat nudge, delete, and ASCII/alphaTex round-trip', () => {
    const drumRaw: RawTranscriptionResult = {
      engineId: 'adtof_drums+beat_this_final0',
      backendUsed: 'wasm',
      durationSec: 2.0,
      elapsedMs: 10,
      beats: {
        beatsSec: [0, 0.5, 1.0, 1.5],
        downbeatsSec: [0],
        estimatedBpm: 120,
        confidence: 0.92,
      },
      notes: [
        { startSec: 0.0, endSec: 0.1, midiPitch: 42, confidence: 0.95, drumPiece: 'hihat-closed' },
        { startSec: 0.0, endSec: 0.1, midiPitch: 36, confidence: 0.96, drumPiece: 'kick' },
        { startSec: 0.5, endSec: 0.6, midiPitch: 38, confidence: 0.93, drumPiece: 'snare' },
      ],
    };

    const built = buildDraftTabFromRaw(drumRaw, {
      ...DEFAULT_MUSICAL_SETTINGS,
      instrument: 'drums',
      bpm: 120,
      meter: '4/4',
    });

    const bar0 = built.draft.bars[0];
    const spans = extractBarNoteSpans(bar0);
    const hh = spans.find((s) => s.drumPiece === 'hihat-closed')!;
    expect(hh).toBeDefined();

    // Availability hides pitch & length strictly on Drums
    const avail = getDrumActionAvailability(bar0, hh.id);
    expect(avail.canDelete).toBe(true);
    expect(avail.canMoveStringUp).toBe(true);
    expect(avail.canMoveStringDown).toBe(true);
    expect(avail.canPitchUp1).toBe(false);
    expect(avail.canPitchDown1).toBe(false);
    expect(avail.canLengthLonger).toBe(false);
    expect(avail.canLengthShorter).toBe(false);

    // Move closed hi-hat UP -> flips cleanly to open hi-hat (`o`, MIDI 46) on Hi-Hat row
    const toOpenHat = moveDrumKitPieceInBar(bar0, hh.id, 'up', '4/4')!;
    expect(toOpenHat.nextPiece).toBe('hihat-open');
    const openHatSpan = extractBarNoteSpans(toOpenHat.bar).find((s) => s.id === hh.id)!;
    expect(openHatSpan.drumPiece).toBe('hihat-open');
    expect(openHatSpan.midiPitch).toBe(46);

    // Move open hi-hat UP again -> Ride (`x`, MIDI 51), then UP once more -> Crash (`X`, MIDI 49)
    const toRide = moveDrumKitPieceInBar(toOpenHat.bar, hh.id, 'up', '4/4')!;
    expect(toRide.nextPiece).toBe('ride');
    const toCrash = moveDrumKitPieceInBar(toRide.bar, hh.id, 'up', '4/4')!;
    expect(toCrash.nextPiece).toBe('crash');

    // Nudge snare 1 slot later & verify ASCII + alphaTex emission
    const snare = extractBarNoteSpans(toOpenHat.bar).find((s) => s.drumPiece === 'snare')!;
    const nudged = nudgeDrumHitInBar(toOpenHat.bar, snare.id, 1, '4/4')!;
    expect(extractBarNoteSpans(nudged).find((s) => s.id === snare.id)!.startStep).toBe(
      snare.startStep + 1,
    );

    const updatedDoc = { ...built.draft, bars: [nudged] };
    expect(emitAlphaTex(updatedDoc)).toContain('"Hi-Hat (Open)"');
    expect(emitAsciiTab(updatedDoc)).toContain('HH|-o-');

    // Delete snare cleanly
    const deleted = deleteDrumHitInBar(nudged, snare.id, '4/4')!;
    expect(extractBarNoteSpans(deleted).some((s) => s.id === snare.id)).toBe(false);
  });

  it('supports Vocals pitch (+/-1, +/-8va), beat nudge, length step, and delete cleanly', () => {
    const vocalRaw: RawTranscriptionResult = {
      engineId: 'game+beat_this_final0',
      backendUsed: 'wasm',
      durationSec: 2.0,
      elapsedMs: 10,
      beats: {
        beatsSec: [0, 0.5, 1.0, 1.5],
        downbeatsSec: [0],
        estimatedBpm: 120,
        confidence: 0.9,
      },
      notes: [
        { startSec: 0.0, endSec: 0.25, midiPitch: 64, confidence: 0.95 }, // E4
        { startSec: 1.0, endSec: 1.5, midiPitch: 67, confidence: 0.92 }, // G4
      ],
    };

    const built = buildDraftTabFromRaw(vocalRaw, {
      ...DEFAULT_MUSICAL_SETTINGS,
      instrument: 'vocals',
      bpm: 120,
      meter: '4/4',
    });

    const bar0 = built.draft.bars[0];
    const first = extractBarNoteSpans(bar0)[0];
    expect(first.midiPitch).toBe(64);

    const avail = getVocalActionAvailability(bar0, first.id, '4/4');
    expect(avail.canMoveStringUp).toBe(false);
    expect(avail.canPitchUp1).toBe(true);
    expect(avail.canPitchUpOctave).toBe(true);
    expect(avail.canNudgeRight).toBe(true);
    expect(avail.canLengthLonger).toBe(true);

    const shifted = shiftVocalPitchInBar(bar0, first.id, 12)!;
    expect(shifted.nextMidiPitch).toBe(76); // E5

    const nudged = nudgeNoteBeatInBar(shifted.bar, first.id, 1)!;
    expect(extractBarNoteSpans(nudged)[0].startStep).toBe(1);

    const longer = stepNoteLengthInBar(nudged, first.id, 'longer', '4/4')!;
    expect(extractBarNoteSpans(longer)[0].durationSteps).toBeGreaterThan(first.durationSteps);

    const afterDelete = deleteNoteInBar(longer, first.id)!;
    expect(extractBarNoteSpans(afterDelete)).toHaveLength(1);
  });

  it('supports Piano Switch hand (RH <-> LH), pitch/octave, beat, length, delete, and Grand Staff Gp7 round-trip', async () => {
    const pianoRaw: RawTranscriptionResult = {
      engineId: 'transkun+pm2s',
      backendUsed: 'wasm',
      durationSec: 2.0,
      elapsedMs: 15,
      beats: {
        beatsSec: [0, 0.5, 1.0, 1.5],
        downbeatsSec: [0],
        estimatedBpm: 120,
        confidence: 0.94,
      },
      notes: [
        { startSec: 0.0, endSec: 0.5, midiPitch: 60, confidence: 0.95, hand: 'right' }, // C4 RH
        { startSec: 0.0, endSec: 0.5, midiPitch: 64, confidence: 0.94, hand: 'right' }, // E4 RH
        { startSec: 0.0, endSec: 0.5, midiPitch: 48, confidence: 0.93, hand: 'left' }, // C3 LH
      ],
    };

    const built = buildDraftTabFromRaw(pianoRaw, {
      ...DEFAULT_MUSICAL_SETTINGS,
      instrument: 'piano',
      bpm: 120,
      meter: '4/4',
    });

    const rh0 = built.draft.bars[0];
    const lh0 = built.draft.bassStaffBars![0];
    const spans = extractPianoBarSpans(rh0, lh0);
    const c4 = spans.find((s) => s.midiPitch === 60)!;
    expect(c4.hand).toBe('rh');

    const avail = getPianoActionAvailability(rh0, lh0, c4.id, '4/4');
    expect(avail.canSwitchHand).toBe(true);
    expect(avail.canPitchUp1).toBe(true);
    expect(avail.canPitchDownOctave).toBe(true);
    expect(avail.canNudgeRight).toBe(true);

    // Switch C4 from RH -> LH
    const switched = switchPianoNoteHandInBar(rh0, lh0, c4.id)!;
    expect(switched.nextHand).toBe('lh');
    expect(extractPianoBarSpans(switched.rhBar, switched.lhBar).find((s) => s.id === c4.id)!.hand).toBe(
      'lh',
    );

    // Shift pitch +1 (C4 -> C#4 = 61), nudge beat right, shorten length
    const pitched = shiftPianoPitchInBar(switched.rhBar, switched.lhBar, c4.id, 1)!;
    expect(pitched.nextMidiPitch).toBe(61);
    const nudged = nudgePianoBeatInBar(pitched.rhBar, pitched.lhBar, c4.id, 1)!;
    const shorter = stepPianoLengthInBar(nudged.rhBar, nudged.lhBar, c4.id, 'shorter', '4/4')!;

    // Commit through CleanupSession -> applyCommittedCleanupToDraft -> valid Grand Staff alphaTex & .gp binary
    let session = createCleanupSession(built.draft, null);
    session = applyBarEditToSession(session, 0, shorter.rhBar, c4.id, shorter.lhBar);
    const committed = buildCommittedCleanupState(session, 0);
    expect(committed?.bassStaffBars).toBeDefined();

    const editedDraft = applyCommittedCleanupToDraft(built.draft, committed);
    expect(editedDraft.totalNoteCount).toBe(3);
    const tex = emitAlphaTex(editedDraft);
    expect(tex).toContain('\\clef G2');
    expect(tex).toContain('\\clef F4');
    const gp = await exportNotationToGp7Binary(tex, alphaTab);
    expect(gp.bytes.byteLength).toBeGreaterThan(200);

    // Delete C#4 from LH cleanly
    const deleted = deletePianoNoteInBar(shorter.rhBar, shorter.lhBar, c4.id)!;
    expect(extractPianoBarSpans(deleted.rhBar, deleted.lhBar)).toHaveLength(2);
  });
});
