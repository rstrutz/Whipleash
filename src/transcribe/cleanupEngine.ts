import {
  getStepsPerBar,
  type DraftTabBar,
  type DraftTabDocument,
  type DraftTabEvent,
  type DraftTabNote,
  type MeterId,
  type MusicalTranscribeSettings,
  type NoteArticulation,
} from './draftDocument';
import { MAX_NECK_FRET, solveFretboard } from './fretboardSolver';
import type { RawTranscriptionResult } from './engine/types';
import type { TimingGrid } from './prefs';
import { quantizeRawNotes } from './quantizer';
import { getMaxFretForInstrument } from './tunings';

export interface BarNoteSpan {
  id: string;
  midiPitch: number;
  /** 1-based string number (`1` = highest-pitched string, `N` = lowest-pitched string). */
  string: number;
  /** Playable fret number relative to capo (`0..(24 - capo)`). */
  fret: number;
  /** 0-based grid step onset inside the bar (`0 <= startStep < stepsPerBar`). */
  startStep: number;
  /** Duration in grid steps (`>= 1`, `startStep + durationSteps <= stepsPerBar`). */
  durationSteps: number;
  confidence: number;
  tieFromPrevBar?: boolean;
  tieToNextBar?: boolean;
  ringEndStep?: number;
  articulation?: NoteArticulation;
}

export interface DurationLadderStep {
  steps: number;
  label: string;
}

export interface NoteActionAvailability {
  canDelete: boolean;
  canMoveStringUp: boolean;
  canMoveStringDown: boolean;
  canPitchDown1: boolean;
  canPitchUp1: boolean;
  canPitchDownOctave: boolean;
  canPitchUpOctave: boolean;
  canNudgeLeft: boolean;
  canNudgeRight: boolean;
  canLengthShorter: boolean;
  canLengthLonger: boolean;
  currentDurationLabel: string;
}

export interface CleanupHistorySnapshot {
  bars: DraftTabBar[];
  barEditCounts: Record<number, number>;
  perBarGridOverrides: Record<number, TimingGrid>;
  selectedNoteId: string | null;
}

export interface CleanupSessionState {
  baselineBars: DraftTabBar[];
  history: CleanupHistorySnapshot[];
  historyIndex: number;
  openHistoryIndex: number;
}

export interface CommittedCleanupState {
  bars: DraftTabBar[];
  barEditCounts: Record<number, number>;
  perBarGridOverrides: Record<number, TimingGrid>;
  editCount: number;
  revision: number;
}

export function cloneDraftTabBar(bar: DraftTabBar): DraftTabBar {
  return {
    barIndex: bar.barIndex,
    grid: bar.grid,
    stepsPerBar: bar.stepsPerBar,
    events: bar.events.map((ev) => ({
      id: ev.id,
      step: ev.step,
      durationSteps: ev.durationSteps,
      notes: ev.notes.map((n) => ({
        ...n,
        ...(n.articulation ? { articulation: { ...n.articulation } } : {}),
      })),
    })),
    ...(bar.chords && bar.chords.length > 0 ? { chords: bar.chords.map((c) => ({ ...c })) } : {}),
  };
}

export function cloneDraftTabBars(bars: readonly DraftTabBar[]): DraftTabBar[] {
  return bars.map(cloneDraftTabBar);
}

/**
 * Exact discrete musical duration ladder mapped cleanly onto integer grid steps
 * for every `(meter, grid)` pair (`1/16`, `1/8`, `dotted 1/8`, `1/4`, `dotted 1/4`, `1/2`, `whole`).
 */
export function getDurationLadder(meter: MeterId, grid: TimingGrid): readonly DurationLadderStep[] {
  if (meter === '6/8') {
    if (grid === '1/8') {
      return [
        { steps: 1, label: '1/8' },
        { steps: 2, label: '1/4' },
        { steps: 3, label: '1/4.' },
        { steps: 4, label: '1/2' },
        { steps: 6, label: '1/2.' },
      ];
    }
    if (grid === '1/16') {
      return [
        { steps: 1, label: '1/16' },
        { steps: 2, label: '1/8' },
        { steps: 3, label: '1/8.' },
        { steps: 4, label: '1/4' },
        { steps: 6, label: '1/4.' },
        { steps: 8, label: '1/2' },
        { steps: 12, label: '1/2.' },
      ];
    }
    return [
      { steps: 1, label: '1/16t' },
      { steps: 2, label: '2/16t' },
      { steps: 3, label: '1/8' },
      { steps: 6, label: '1/4' },
      { steps: 9, label: '1/4.' },
      { steps: 12, label: '1/2' },
      { steps: 18, label: '1/2.' },
    ];
  }

  if (grid === '1/8') {
    const base: DurationLadderStep[] = [
      { steps: 1, label: '1/8' },
      { steps: 2, label: '1/4' },
      { steps: 3, label: '1/4.' },
      { steps: 4, label: '1/2' },
      { steps: 6, label: '1/2.' },
    ];
    if (meter === '4/4') {
      base.push({ steps: 8, label: 'Whole' });
    }
    return base;
  }

  if (grid === '1/16') {
    const base: DurationLadderStep[] = [
      { steps: 1, label: '1/16' },
      { steps: 2, label: '1/8' },
      { steps: 3, label: '1/8.' },
      { steps: 4, label: '1/4' },
      { steps: 6, label: '1/4.' },
      { steps: 8, label: '1/2' },
    ];
    if (meter === '4/4') {
      base.push({ steps: 16, label: 'Whole' });
    } else {
      base.push({ steps: 12, label: '1/2.' });
    }
    return base;
  }

  // 4/4 and 3/4 triplets (3 eighth-note triplets per quarter)
  const base: DurationLadderStep[] = [
    { steps: 1, label: '1/8t' },
    { steps: 2, label: '2/8t' },
    { steps: 3, label: '1/4' },
    { steps: 6, label: '1/2' },
    { steps: 9, label: '1/2.' },
  ];
  if (meter === '4/4') {
    base.push({ steps: 12, label: 'Whole' });
  }
  return base;
}

export function formatDurationLabel(
  durationSteps: number,
  meter: MeterId,
  grid: TimingGrid,
): string {
  const ladder = getDurationLadder(meter, grid);
  const exact = ladder.find((item) => item.steps === durationSteps);
  if (exact) return exact.label;
  return `${durationSteps} ${durationSteps === 1 ? 'step' : 'steps'}`;
}

/**
 * Extracts logical single-attack note spans from a bar's segmented `DraftTabEvent[]`,
 * merging intra-bar tied continuations into one editable span per musical note.
 */
export function extractBarNoteSpans(bar: DraftTabBar): BarNoteSpan[] {
  const sortedEvents = [...bar.events].sort((a, b) => a.step - b.step);
  const spans: BarNoteSpan[] = [];
  const activeTiesByString = new Map<number, BarNoteSpan>();

  for (const ev of sortedEvents) {
    const segStart = Math.max(0, Math.min(bar.stepsPerBar - 1, Math.trunc(ev.step)));
    const segDur = Math.max(1, Math.min(bar.stepsPerBar - segStart, Math.trunc(ev.durationSteps)));
    const segEnd = segStart + segDur;
    const nextActive = new Map<number, BarNoteSpan>();

    for (const note of ev.notes) {
      const prevOpen = note.tieFromPrev ? activeTiesByString.get(note.string) : undefined;
      if (
        prevOpen &&
        prevOpen.startStep + prevOpen.durationSteps === segStart &&
        prevOpen.midiPitch === note.midiPitch &&
        prevOpen.fret === note.fret
      ) {
        prevOpen.durationSteps = segEnd - prevOpen.startStep;
        if (note.tieToNext) {
          if (segEnd === bar.stepsPerBar) {
            prevOpen.tieToNextBar = true;
          } else {
            nextActive.set(note.string, prevOpen);
          }
        } else {
          delete prevOpen.tieToNextBar;
        }
        continue;
      }

      const span: BarNoteSpan = {
        id: note.id,
        midiPitch: note.midiPitch,
        string: note.string,
        fret: note.fret,
        startStep: segStart,
        durationSteps: segDur,
        confidence: note.confidence,
        ...(note.tieFromPrev && segStart === 0 ? { tieFromPrevBar: true } : {}),
        ...(note.tieToNext && segEnd === bar.stepsPerBar ? { tieToNextBar: true } : {}),
        ...(note.ringEndStep !== undefined ? { ringEndStep: note.ringEndStep } : {}),
        ...(note.articulation ? { articulation: { ...note.articulation } } : {}),
      };
      spans.push(span);
      if (note.tieToNext && segEnd < bar.stepsPerBar) {
        nextActive.set(note.string, span);
      }
    }

    activeTiesByString.clear();
    for (const [k, v] of nextActive.entries()) {
      activeTiesByString.set(k, v);
    }
  }

  spans.sort((a, b) => a.startStep - b.startStep || a.string - b.string || a.midiPitch - b.midiPitch);
  return spans;
}

/**
 * Re-serializes logical `BarNoteSpan[]` back into strictly sorted, non-overlapping
 * `DraftTabEvent[]` with exact intra-bar and barline ties ready for `emitAlphaTex` and `emitAsciiTab`.
 */
export function serializeBarNoteSpans(
  barIndex: number,
  grid: TimingGrid,
  stepsPerBar: number,
  spans: readonly BarNoteSpan[],
  chords?: DraftTabBar['chords'],
): DraftTabBar {
  const chordProp = chords && chords.length > 0 ? { chords: chords.map((c) => ({ ...c })) } : {};
  if (spans.length === 0) {
    return { barIndex, grid, stepsPerBar, events: [], ...chordProp };
  }

  const normalized = spans
    .filter((s) => s.startStep >= 0 && s.startStep < stepsPerBar && s.durationSteps >= 1)
    .map((s) => ({
      ...s,
      durationSteps: Math.min(s.durationSteps, stepsPerBar - s.startStep),
    }));

  if (normalized.length === 0) {
    return { barIndex, grid, stepsPerBar, events: [], ...chordProp };
  }

  const boundarySet = new Set<number>();
  for (const s of normalized) {
    boundarySet.add(s.startStep);
    boundarySet.add(s.startStep + s.durationSteps);
  }
  const boundaries = Array.from(boundarySet).sort((a, b) => a - b);

  const events: DraftTabEvent[] = [];
  for (let i = 0; i < boundaries.length - 1; i += 1) {
    const segStart = boundaries[i];
    const segEnd = boundaries[i + 1];
    if (segEnd <= segStart) continue;

    const segNotes: DraftTabNote[] = [];
    const seenStrings = new Set<number>();

    for (const s of normalized) {
      const spanEnd = s.startStep + s.durationSteps;
      if (s.startStep <= segStart && spanEnd >= segEnd) {
        if (seenStrings.has(s.string)) continue;
        seenStrings.add(s.string);

        const isContinuationInsideBar = s.startStep < segStart;
        const continuesInsideBar = spanEnd > segEnd;
        const tieFromPrev = isContinuationInsideBar || (segStart === 0 && Boolean(s.tieFromPrevBar));
        const tieToNext = continuesInsideBar || (segEnd === stepsPerBar && Boolean(s.tieToNextBar));

        segNotes.push({
          id: isContinuationInsideBar ? `${s.id}__t${segStart}` : s.id,
          midiPitch: s.midiPitch,
          string: s.string,
          fret: s.fret,
          confidence: s.confidence,
          ...(tieFromPrev ? { tieFromPrev: true } : {}),
          ...(tieToNext ? { tieToNext: true } : {}),
          ...(!isContinuationInsideBar && s.ringEndStep !== undefined
            ? { ringEndStep: s.ringEndStep }
            : {}),
          ...(!isContinuationInsideBar && s.articulation
            ? { articulation: { ...s.articulation } }
            : {}),
        });
      }
    }

    if (segNotes.length === 0) continue;
    segNotes.sort((a, b) => a.midiPitch - b.midiPitch || b.string - a.string);

    events.push({
      id: `b${barIndex}-e${events.length}`,
      step: segStart,
      durationSteps: segEnd - segStart,
      notes: segNotes,
    });
  }

  return {
    barIndex,
    grid,
    stepsPerBar,
    events,
    ...chordProp,
  };
}

/**
 * Ensures no orphaned `tieFromPrev` or `tieToNext` remains across bar boundaries
 * after deleting, moving, re-quantizing, or resetting an adjacent bar.
 */
export function reconcileCrossBarTies(bars: readonly DraftTabBar[]): DraftTabBar[] {
  const cloned = cloneDraftTabBars(bars);

  for (let i = 0; i < cloned.length; i += 1) {
    const bar = cloned[i];
    const prevBar = i > 0 ? cloned[i - 1] : null;
    const nextBar = i + 1 < cloned.length ? cloned[i + 1] : null;

    // 1. Validate step-0 `tieFromPrev` against previous bar's final event reaching bar end
    const firstEv = bar.events.find((e) => e.step === 0);
    if (firstEv) {
      const prevEndEv = prevBar?.events.find((e) => e.step + e.durationSteps === prevBar.stepsPerBar);
      for (const note of firstEv.notes) {
        if (!note.tieFromPrev) continue;
        const matchedPrev = prevEndEv?.notes.some(
          (pn) =>
            pn.tieToNext &&
            pn.string === note.string &&
            pn.fret === note.fret &&
            pn.midiPitch === note.midiPitch,
        );
        if (!matchedPrev) {
          delete note.tieFromPrev;
        }
      }
    }

    // 2. Validate bar-end `tieToNext` against next bar's step-0 event
    const lastEv = bar.events.find((e) => e.step + e.durationSteps === bar.stepsPerBar);
    if (lastEv) {
      const nextFirstEv = nextBar?.events.find((e) => e.step === 0);
      for (const note of lastEv.notes) {
        if (!note.tieToNext) continue;
        const matchedNext = nextFirstEv?.notes.some(
          (nn) =>
            nn.tieFromPrev &&
            nn.string === note.string &&
            nn.fret === note.fret &&
            nn.midiPitch === note.midiPitch,
        );
        if (!matchedNext) {
          delete note.tieToNext;
        }
      }
    }
  }

  return cloned;
}

function spansOverlap(aStart: number, aDur: number, bStart: number, bDur: number): boolean {
  const aEnd = aStart + aDur;
  const bEnd = bStart + bDur;
  return aStart < bEnd && bStart < aEnd;
}

function hasSameStringCollision(
  spans: readonly BarNoteSpan[],
  excludeId: string,
  targetString: number,
  startStep: number,
  durationSteps: number,
): boolean {
  for (const other of spans) {
    if (other.id === excludeId) continue;
    if (other.string !== targetString) continue;
    if (spansOverlap(startStep, durationSteps, other.startStep, other.durationSteps)) {
      return true;
    }
  }
  return false;
}

function getMaxAvailableDurationSteps(
  spans: readonly BarNoteSpan[],
  target: BarNoteSpan,
  stepsPerBar: number,
  startStepOverride?: number,
): number {
  const start = startStepOverride ?? target.startStep;
  let limit = stepsPerBar;
  for (const other of spans) {
    if (other.id === target.id) continue;
    if (other.string !== target.string) continue;
    if (other.startStep > start && other.startStep < limit) {
      limit = other.startStep;
    }
  }
  return Math.max(1, limit - start);
}

export interface CleanupTuningContext {
  stringCount: 0 | 4 | 5 | 6 | 7;
  stringMidiHighToLow: readonly number[];
  capo: number;
  /** Optional instrument-specific highest neck fret (defaults to `24`; `18` on Ukulele). */
  maxFret?: number;
}

export function getTuningContextFromDraft(
  doc: Pick<DraftTabDocument, 'stringCount' | 'stringMidiHighToLow' | 'capo'> &
    Partial<Pick<DraftTabDocument, 'instrument'>>,
): CleanupTuningContext {
  return {
    stringCount: doc.stringCount,
    stringMidiHighToLow: doc.stringMidiHighToLow,
    capo: doc.capo,
    maxFret: doc.instrument ? getMaxFretForInstrument(doc.instrument) : MAX_NECK_FRET,
  };
}

function resolveTargetStringMove(
  spans: readonly BarNoteSpan[],
  target: BarNoteSpan,
  direction: 'up' | 'down',
  tuning: CleanupTuningContext,
): { string: number; fret: number } | null {
  const nextString = direction === 'up' ? target.string - 1 : target.string + 1;
  if (nextString < 1 || nextString > tuning.stringCount) return null;

  const openPitch = tuning.stringMidiHighToLow[nextString - 1] + tuning.capo;
  const nextFret = target.midiPitch - openPitch;
  const maxFret = Math.max(0, (tuning.maxFret ?? MAX_NECK_FRET) - tuning.capo);
  if (nextFret < 0 || nextFret > maxFret) return null;

  if (
    hasSameStringCollision(spans, target.id, nextString, target.startStep, target.durationSteps)
  ) {
    return null;
  }

  return { string: nextString, fret: nextFret };
}

function resolveTargetPitchShift(
  spans: readonly BarNoteSpan[],
  target: BarNoteSpan,
  deltaSemitones: -1 | 1 | -12 | 12,
  tuning: CleanupTuningContext,
): { midiPitch: number; string: number; fret: number } | null {
  const nextMidi = target.midiPitch + deltaSemitones;
  const maxFret = Math.max(0, (tuning.maxFret ?? MAX_NECK_FRET) - tuning.capo);

  const isSemitone = Math.abs(deltaSemitones) === 1;

  // For +/-1 semitone, prefer staying on the exact same string whenever 0..(24 - capo) fits
  if (isSemitone) {
    const sameOpen = tuning.stringMidiHighToLow[target.string - 1] + tuning.capo;
    const sameFret = nextMidi - sameOpen;
    if (sameFret >= 0 && sameFret <= maxFret) {
      return { midiPitch: nextMidi, string: target.string, fret: sameFret };
    }
  }

  // Otherwise (octave shifts or semitone crossing fret 0 / 24), pick the closest comfortable hand region
  let best: { string: number; fret: number; cost: number } | null = null;
  for (let sIdx = 0; sIdx < tuning.stringCount; sIdx += 1) {
    const candidateString = sIdx + 1;
    const openPitch = tuning.stringMidiHighToLow[sIdx] + tuning.capo;
    const candidateFret = nextMidi - openPitch;
    if (candidateFret < 0 || candidateFret > maxFret) continue;

    if (
      candidateString !== target.string &&
      hasSameStringCollision(spans, target.id, candidateString, target.startStep, target.durationSteps)
    ) {
      continue;
    }

    const fretDist = Math.abs(candidateFret - target.fret);
    const stringDist = Math.abs(candidateString - target.string);
    const cost = isSemitone ? stringDist * 1.4 + fretDist * 0.5 : fretDist * 1.0 + stringDist * 0.35;

    if (!best || cost < best.cost) {
      best = { string: candidateString, fret: candidateFret, cost };
    }
  }

  if (!best) return null;
  return { midiPitch: nextMidi, string: best.string, fret: best.fret };
}

function resolveTargetBeatNudge(
  spans: readonly BarNoteSpan[],
  target: BarNoteSpan,
  deltaStep: -1 | 1,
  stepsPerBar: number,
): { startStep: number; durationSteps: number } | null {
  const nextStart = target.startStep + deltaStep;
  if (nextStart < 0 || nextStart >= stepsPerBar) return null;

  // Reject if another note on the same string already occupies `nextStart`
  for (const other of spans) {
    if (other.id === target.id) continue;
    if (other.string !== target.string) continue;
    const otherEnd = other.startStep + other.durationSteps;
    if (other.startStep <= nextStart && nextStart < otherEnd) {
      return null;
    }
  }

  const maxDur = getMaxAvailableDurationSteps(spans, target, stepsPerBar, nextStart);
  const nextDur = Math.max(1, Math.min(target.durationSteps, maxDur));

  // Verify no overlap with any note starting strictly after nextStart on the same string
  if (hasSameStringCollision(spans, target.id, target.string, nextStart, nextDur)) {
    return null;
  }

  return { startStep: nextStart, durationSteps: nextDur };
}

function resolveTargetLengthStep(
  spans: readonly BarNoteSpan[],
  target: BarNoteSpan,
  direction: 'shorter' | 'longer',
  meter: MeterId,
  grid: TimingGrid,
  stepsPerBar: number,
): number | null {
  const ladder = getDurationLadder(meter, grid).map((l) => l.steps);
  const maxAvailable = getMaxAvailableDurationSteps(spans, target, stepsPerBar);

  if (direction === 'shorter') {
    if (target.durationSteps <= 1) return null;
    let best = 1;
    for (const s of ladder) {
      if (s < target.durationSteps && s > best) {
        best = s;
      }
    }
    return best < target.durationSteps ? best : null;
  }

  // direction === 'longer'
  if (target.durationSteps >= maxAvailable) return null;
  for (const s of ladder) {
    if (s > target.durationSteps) {
      return Math.min(s, maxAvailable);
    }
  }
  return maxAvailable > target.durationSteps ? maxAvailable : null;
}

export function getNoteActionAvailability(
  bar: DraftTabBar | undefined,
  noteId: string | null,
  meter: MeterId,
  tuning: CleanupTuningContext,
): NoteActionAvailability {
  const disabled: NoteActionAvailability = {
    canDelete: false,
    canMoveStringUp: false,
    canMoveStringDown: false,
    canPitchDown1: false,
    canPitchUp1: false,
    canPitchDownOctave: false,
    canPitchUpOctave: false,
    canNudgeLeft: false,
    canNudgeRight: false,
    canLengthShorter: false,
    canLengthLonger: false,
    currentDurationLabel: '',
  };

  if (!bar || !noteId) return disabled;
  const spans = extractBarNoteSpans(bar);
  const target = spans.find((s) => s.id === noteId);
  if (!target) return disabled;

  return {
    canDelete: true,
    canMoveStringUp: resolveTargetStringMove(spans, target, 'up', tuning) !== null,
    canMoveStringDown: resolveTargetStringMove(spans, target, 'down', tuning) !== null,
    canPitchDown1: resolveTargetPitchShift(spans, target, -1, tuning) !== null,
    canPitchUp1: resolveTargetPitchShift(spans, target, 1, tuning) !== null,
    canPitchDownOctave: resolveTargetPitchShift(spans, target, -12, tuning) !== null,
    canPitchUpOctave: resolveTargetPitchShift(spans, target, 12, tuning) !== null,
    canNudgeLeft: resolveTargetBeatNudge(spans, target, -1, bar.stepsPerBar) !== null,
    canNudgeRight: resolveTargetBeatNudge(spans, target, 1, bar.stepsPerBar) !== null,
    canLengthShorter:
      resolveTargetLengthStep(spans, target, 'shorter', meter, bar.grid, bar.stepsPerBar) !== null,
    canLengthLonger:
      resolveTargetLengthStep(spans, target, 'longer', meter, bar.grid, bar.stepsPerBar) !== null,
    currentDurationLabel: formatDurationLabel(target.durationSteps, meter, bar.grid),
  };
}

// ---------------------------------------------------------------------------
// 4 Pure Surgical Bar Mutations
// ---------------------------------------------------------------------------

export function deleteNoteInBar(bar: DraftTabBar, noteId: string): DraftTabBar | null {
  const spans = extractBarNoteSpans(bar);
  const nextSpans = spans.filter((s) => s.id !== noteId);
  if (nextSpans.length === spans.length) return null;
  return serializeBarNoteSpans(bar.barIndex, bar.grid, bar.stepsPerBar, nextSpans, bar.chords);
}

export function moveNoteStringInBar(
  bar: DraftTabBar,
  noteId: string,
  direction: 'up' | 'down',
  tuning: CleanupTuningContext,
): DraftTabBar | null {
  const spans = extractBarNoteSpans(bar);
  const idx = spans.findIndex((s) => s.id === noteId);
  if (idx === -1) return null;

  const target = spans[idx];
  const resolved = resolveTargetStringMove(spans, target, direction, tuning);
  if (!resolved) return null;

  const nextSpans = spans.map((s, i) =>
    i === idx
      ? {
          ...s,
          string: resolved.string,
          fret: resolved.fret,
          tieFromPrevBar: undefined,
          tieToNextBar: undefined,
          articulation: s.articulation?.bendSemitones
            ? {
                bendSemitones: s.articulation.bendSemitones,
                ...(s.articulation.bendRelease ? { bendRelease: true } : {}),
              }
            : undefined,
        }
      : s,
  );
  return serializeBarNoteSpans(bar.barIndex, bar.grid, bar.stepsPerBar, nextSpans, bar.chords);
}

export function shiftNotePitchInBar(
  bar: DraftTabBar,
  noteId: string,
  deltaSemitones: -1 | 1 | -12 | 12,
  tuning: CleanupTuningContext,
): { bar: DraftTabBar; nextMidiPitch: number } | null {
  const spans = extractBarNoteSpans(bar);
  const idx = spans.findIndex((s) => s.id === noteId);
  if (idx === -1) return null;

  const target = spans[idx];
  const resolved = resolveTargetPitchShift(spans, target, deltaSemitones, tuning);
  if (!resolved) return null;

  const nextSpans = spans.map((s, i) =>
    i === idx
      ? {
          ...s,
          midiPitch: resolved.midiPitch,
          string: resolved.string,
          fret: resolved.fret,
          tieFromPrevBar: undefined,
          tieToNextBar: undefined,
          articulation: s.articulation?.bendSemitones
            ? {
                bendSemitones: s.articulation.bendSemitones,
                ...(s.articulation.bendRelease ? { bendRelease: true } : {}),
              }
            : undefined,
        }
      : s,
  );
  return {
    bar: serializeBarNoteSpans(bar.barIndex, bar.grid, bar.stepsPerBar, nextSpans, bar.chords),
    nextMidiPitch: resolved.midiPitch,
  };
}

export function nudgeNoteBeatInBar(
  bar: DraftTabBar,
  noteId: string,
  deltaStep: -1 | 1,
): DraftTabBar | null {
  const spans = extractBarNoteSpans(bar);
  const idx = spans.findIndex((s) => s.id === noteId);
  if (idx === -1) return null;

  const target = spans[idx];
  const resolved = resolveTargetBeatNudge(spans, target, deltaStep, bar.stepsPerBar);
  if (!resolved) return null;

  const nextSpans = spans.map((s, i) =>
    i === idx
      ? {
          ...s,
          startStep: resolved.startStep,
          durationSteps: resolved.durationSteps,
          ringEndStep: undefined,
          tieFromPrevBar: undefined,
          tieToNextBar: undefined,
        }
      : s,
  );
  return serializeBarNoteSpans(bar.barIndex, bar.grid, bar.stepsPerBar, nextSpans, bar.chords);
}

export function stepNoteLengthInBar(
  bar: DraftTabBar,
  noteId: string,
  direction: 'shorter' | 'longer',
  meter: MeterId,
): DraftTabBar | null {
  const spans = extractBarNoteSpans(bar);
  const idx = spans.findIndex((s) => s.id === noteId);
  if (idx === -1) return null;

  const target = spans[idx];
  const nextDur = resolveTargetLengthStep(
    spans,
    target,
    direction,
    meter,
    bar.grid,
    bar.stepsPerBar,
  );
  if (nextDur === null) return null;

  const nextSpans = spans.map((s, i) =>
    i === idx
      ? {
          ...s,
          durationSteps: nextDur,
          ringEndStep: undefined,
          tieToNextBar: s.startStep + nextDur === bar.stepsPerBar ? s.tieToNextBar : undefined,
        }
      : s,
  );
  return serializeBarNoteSpans(bar.barIndex, bar.grid, bar.stepsPerBar, nextSpans, bar.chords);
}

// ---------------------------------------------------------------------------
// Per-Bar Raw Re-Quantize & Session History (Undo / Redo / Reset Bar)
// ---------------------------------------------------------------------------

/**
 * Re-snaps STRICTLY `barIndex` directly from raw detected notes using `nextGrid`,
 * completely isolating all untouched bars (including any manual edits on other bars).
 */
export function reQuantizeSingleBarFromRaw(
  raw: RawTranscriptionResult,
  settings: MusicalTranscribeSettings,
  currentBars: readonly DraftTabBar[],
  perBarGridOverrides: Readonly<Record<number, TimingGrid>>,
  barIndex: number,
  nextGrid: TimingGrid,
): DraftTabBar[] {
  const mergedOverrides: Record<number, TimingGrid> = {
    ...perBarGridOverrides,
    [barIndex]: nextGrid,
  };

  const quantized = quantizeRawNotes(
    raw.notes,
    raw.beats,
    raw.durationSec,
    {
      ...settings,
      perBarGridOverrides: mergedOverrides,
    },
    raw.chords,
    {
      noteEngine: raw.noteEngine,
      instrument: settings.instrument,
    },
  );
  const solved = solveFretboard(quantized, settings);

  const nextStepsPerBar = getStepsPerBar(settings.meter, nextGrid);
  const rebuiltBar: DraftTabBar = solved.bars[barIndex]
    ? cloneDraftTabBar(solved.bars[barIndex])
    : {
        barIndex,
        grid: nextGrid,
        stepsPerBar: nextStepsPerBar,
        events: [],
      };

  const nextBars = cloneDraftTabBars(currentBars);
  if (barIndex >= 0 && barIndex < nextBars.length) {
    nextBars[barIndex] = rebuiltBar;
  }
  return reconcileCrossBarTies(nextBars);
}

export function countDocumentNotes(bars: readonly DraftTabBar[]): number {
  let count = 0;
  for (const bar of bars) {
    for (const ev of bar.events) {
      for (const note of ev.notes) {
        if (!note.tieFromPrev) {
          count += 1;
        }
      }
    }
  }
  return count;
}

export function areBarsEqual(a: DraftTabBar | undefined, b: DraftTabBar | undefined): boolean {
  if (!a || !b) return false;
  if (a.grid !== b.grid || a.stepsPerBar !== b.stepsPerBar) return false;
  if (a.events.length !== b.events.length) return false;
  for (let i = 0; i < a.events.length; i += 1) {
    const ea = a.events[i];
    const eb = b.events[i];
    if (ea.step !== eb.step || ea.durationSteps !== eb.durationSteps) return false;
    if (ea.notes.length !== eb.notes.length) return false;
    for (let j = 0; j < ea.notes.length; j += 1) {
      const na = ea.notes[j];
      const nb = eb.notes[j];
      if (
        na.midiPitch !== nb.midiPitch ||
        na.string !== nb.string ||
        na.fret !== nb.fret ||
        Boolean(na.tieFromPrev) !== Boolean(nb.tieFromPrev) ||
        Boolean(na.tieToNext) !== Boolean(nb.tieToNext)
      ) {
        return false;
      }
    }
  }
  return true;
}

export function sumEditCounts(barEditCounts: Readonly<Record<number, number>>): number {
  let total = 0;
  for (const val of Object.values(barEditCounts)) {
    if (Number.isFinite(val) && val > 0) {
      total += Math.trunc(val);
    }
  }
  return total;
}

export function createCleanupSession(
  baselineDraft: DraftTabDocument,
  committed: CommittedCleanupState | null,
): CleanupSessionState {
  const baselineBars = cloneDraftTabBars(baselineDraft.bars);
  const initialBars = committed ? cloneDraftTabBars(committed.bars) : cloneDraftTabBars(baselineBars);
  const initialEditCounts = committed ? { ...committed.barEditCounts } : {};
  const initialGridOverrides = committed ? { ...committed.perBarGridOverrides } : {};

  return {
    baselineBars,
    history: [
      {
        bars: initialBars,
        barEditCounts: initialEditCounts,
        perBarGridOverrides: initialGridOverrides,
        selectedNoteId: null,
      },
    ],
    historyIndex: 0,
    openHistoryIndex: 0,
  };
}

export function getCurrentCleanupSnapshot(session: CleanupSessionState): CleanupHistorySnapshot {
  return session.history[session.historyIndex];
}

export function hasVisitEdits(session: CleanupSessionState): boolean {
  return session.historyIndex !== session.openHistoryIndex;
}

export function canUndoCleanup(session: CleanupSessionState): boolean {
  return session.historyIndex > 0;
}

export function canRedoCleanup(session: CleanupSessionState): boolean {
  return session.historyIndex < session.history.length - 1;
}

export function pushCleanupSnapshot(
  session: CleanupSessionState,
  nextSnapshot: CleanupHistorySnapshot,
): CleanupSessionState {
  const truncated = session.history.slice(0, session.historyIndex + 1);
  return {
    ...session,
    history: [...truncated, nextSnapshot],
    historyIndex: truncated.length,
  };
}

export function undoCleanupSession(session: CleanupSessionState): CleanupSessionState {
  if (!canUndoCleanup(session)) return session;
  return {
    ...session,
    historyIndex: session.historyIndex - 1,
  };
}

export function redoCleanupSession(session: CleanupSessionState): CleanupSessionState {
  if (!canRedoCleanup(session)) return session;
  return {
    ...session,
    historyIndex: session.historyIndex + 1,
  };
}

export function applyBarEditToSession(
  session: CleanupSessionState,
  barIndex: number,
  nextBar: DraftTabBar,
  nextSelectedNoteId: string | null,
): CleanupSessionState {
  const cur = getCurrentCleanupSnapshot(session);
  const nextBars = cloneDraftTabBars(cur.bars);
  nextBars[barIndex] = nextBar;
  const reconciled = reconcileCrossBarTies(nextBars);

  const nextEditCounts = { ...cur.barEditCounts };
  nextEditCounts[barIndex] = (nextEditCounts[barIndex] ?? 0) + 1;

  return pushCleanupSnapshot(session, {
    bars: reconciled,
    barEditCounts: nextEditCounts,
    perBarGridOverrides: { ...cur.perBarGridOverrides },
    selectedNoteId: nextSelectedNoteId,
  });
}

export function applyPerBarGridToSession(
  session: CleanupSessionState,
  raw: RawTranscriptionResult,
  settings: MusicalTranscribeSettings,
  barIndex: number,
  nextGrid: TimingGrid,
): CleanupSessionState {
  const cur = getCurrentCleanupSnapshot(session);
  const nextBars = reQuantizeSingleBarFromRaw(
    raw,
    settings,
    cur.bars,
    cur.perBarGridOverrides,
    barIndex,
    nextGrid,
  );

  const nextGridOverrides = { ...cur.perBarGridOverrides };
  if (nextGrid === settings.timingGrid) {
    delete nextGridOverrides[barIndex];
  } else {
    nextGridOverrides[barIndex] = nextGrid;
  }

  const nextEditCounts = { ...cur.barEditCounts };
  if (areBarsEqual(nextBars[barIndex], session.baselineBars[barIndex])) {
    delete nextEditCounts[barIndex];
  } else {
    nextEditCounts[barIndex] = 1;
  }

  return pushCleanupSnapshot(session, {
    bars: nextBars,
    barEditCounts: nextEditCounts,
    perBarGridOverrides: nextGridOverrides,
    selectedNoteId: null,
  });
}

export function resetBarInSession(
  session: CleanupSessionState,
  barIndex: number,
): CleanupSessionState {
  const cur = getCurrentCleanupSnapshot(session);
  const baselineBar = session.baselineBars[barIndex];
  if (!baselineBar) return session;
  if (areBarsEqual(cur.bars[barIndex], baselineBar) && !(barIndex in cur.barEditCounts)) {
    return session;
  }

  const nextBars = cloneDraftTabBars(cur.bars);
  nextBars[barIndex] = cloneDraftTabBar(baselineBar);
  const reconciled = reconcileCrossBarTies(nextBars);

  const nextEditCounts = { ...cur.barEditCounts };
  delete nextEditCounts[barIndex];

  const nextGridOverrides = { ...cur.perBarGridOverrides };
  delete nextGridOverrides[barIndex];

  return pushCleanupSnapshot(session, {
    bars: reconciled,
    barEditCounts: nextEditCounts,
    perBarGridOverrides: nextGridOverrides,
    selectedNoteId: null,
  });
}

export function getEditedBarIndices(session: CleanupSessionState): Set<number> {
  const cur = getCurrentCleanupSnapshot(session);
  const edited = new Set<number>();
  for (let i = 0; i < cur.bars.length; i += 1) {
    if (!areBarsEqual(cur.bars[i], session.baselineBars[i])) {
      edited.add(i);
    }
  }
  return edited;
}

export function barHasManualNoteEdits(session: CleanupSessionState, barIndex: number): boolean {
  const cur = getCurrentCleanupSnapshot(session);
  const count = cur.barEditCounts[barIndex] ?? 0;
  if (count === 0) return false;
  // If the only edit was a grid change (count === 1 and bar matches pure re-quantized state?):
  // Conservative and safe: any bar with recorded edits (> 0) prompts before resetting edits.
  // Specifically check if the bar differs from baseline AND has edits recorded.
  return !areBarsEqual(cur.bars[barIndex], session.baselineBars[barIndex]);
}

export function buildCommittedCleanupState(
  session: CleanupSessionState,
  prevRevision: number,
): CommittedCleanupState | null {
  const cur = getCurrentCleanupSnapshot(session);
  const editCount = sumEditCounts(cur.barEditCounts);
  const anyDiff = cur.bars.some((b, i) => !areBarsEqual(b, session.baselineBars[i]));
  if (editCount === 0 && !anyDiff) {
    return null;
  }
  return {
    bars: cloneDraftTabBars(cur.bars),
    barEditCounts: { ...cur.barEditCounts },
    perBarGridOverrides: { ...cur.perBarGridOverrides },
    editCount: Math.max(editCount, anyDiff ? 1 : 0),
    revision: prevRevision + 1,
  };
}

export function applyCommittedCleanupToDraft(
  baselineDraft: DraftTabDocument,
  committed: CommittedCleanupState | null,
): DraftTabDocument {
  if (!committed) return baselineDraft;
  const bars = cloneDraftTabBars(committed.bars);
  return {
    ...baselineDraft,
    bars,
    totalNoteCount: countDocumentNotes(bars),
  };
}
