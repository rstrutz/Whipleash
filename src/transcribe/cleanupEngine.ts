import {
  getQuartersPerBar,
  getStepsPerBar,
  type DraftTabBar,
  type DraftTabDocument,
  type DraftTabEvent,
  type DraftTabNote,
  type MeterId,
  type MusicalTranscribeSettings,
  type NoteArticulation,
} from './draftDocument';
import { MAX_NECK_FRET } from './fretboardSolver';
import type { DrumDynamics, DrumPieceId, RawTranscriptionResult } from './engine/types';
import { buildDraftTabFromRaw } from './pipeline';
import type { TimingGrid } from './prefs';
import { getMaxFretForInstrument } from './tunings';

export type PianoHandId = 'rh' | 'lh';
export type CleanupKeyMode = 'string' | 'pitch';

export const VOCAL_CLEANUP_MIN_MIDI = 36; // C2
export const VOCAL_CLEANUP_MAX_MIDI = 96; // C7
export const PIANO_CLEANUP_MIN_MIDI = 21; // A0
export const PIANO_CLEANUP_MAX_MIDI = 108; // C8

export type DrumKitRowId = 'cymbals' | 'hihat' | 'toms' | 'snare' | 'kick';

export interface DrumKitRowSpec {
  id: DrumKitRowId;
  label: string;
  shortLabel: string;
  laneString: number;
}

export const DRUM_KIT_ROWS: readonly DrumKitRowSpec[] = [
  { id: 'cymbals', label: 'Cymbals', shortLabel: 'Cym', laneString: 1 },
  { id: 'hihat', label: 'Hi-Hat', shortLabel: 'HH', laneString: 2 },
  { id: 'toms', label: 'Toms', shortLabel: 'Tom', laneString: 4 },
  { id: 'snare', label: 'Snare', shortLabel: 'Snr', laneString: 3 },
  { id: 'kick', label: 'Kick', shortLabel: 'Kck', laneString: 5 },
] as const;

/**
 * Vertical top-to-bottom drum piece order for `Move kit piece ↑ / ↓`:
 * stepping through Cymbals cycles Crash/Ride, Hi-Hat flips Open/Closed, and Toms cycle High/Mid/Floor.
 */
export const DRUM_KIT_MOVE_ORDER: readonly DrumPieceId[] = [
  'crash',
  'ride',
  'hihat-open',
  'hihat-closed',
  'tom-high',
  'tom-mid',
  'tom-floor',
  'snare',
  'kick',
] as const;

export interface DrumPieceMeta {
  piece: DrumPieceId;
  rowId: DrumKitRowId;
  laneString: number;
  midiPitch: number;
  symbol: 'X' | 'x' | 'o' | 'h' | 'm' | 'f';
  label: string;
}

export const DRUM_PIECE_META: Readonly<Record<DrumPieceId, DrumPieceMeta>> = {
  cymbal: {
    piece: 'cymbal',
    rowId: 'cymbals',
    laneString: 1,
    midiPitch: 49,
    symbol: 'X',
    label: 'Crash',
  },
  crash: {
    piece: 'crash',
    rowId: 'cymbals',
    laneString: 1,
    midiPitch: 49,
    symbol: 'X',
    label: 'Crash',
  },
  ride: {
    piece: 'ride',
    rowId: 'cymbals',
    laneString: 1,
    midiPitch: 51,
    symbol: 'x',
    label: 'Ride',
  },
  'hihat-open': {
    piece: 'hihat-open',
    rowId: 'hihat',
    laneString: 2,
    midiPitch: 46,
    symbol: 'o',
    label: 'Hi-Hat (Open)',
  },
  'hihat-closed': {
    piece: 'hihat-closed',
    rowId: 'hihat',
    laneString: 2,
    midiPitch: 42,
    symbol: 'x',
    label: 'Hi-Hat (Closed)',
  },
  tom: {
    piece: 'tom',
    rowId: 'toms',
    laneString: 4,
    midiPitch: 48,
    symbol: 'o',
    label: 'High Tom',
  },
  'tom-high': {
    piece: 'tom-high',
    rowId: 'toms',
    laneString: 4,
    midiPitch: 48,
    symbol: 'h',
    label: 'High Tom',
  },
  'tom-mid': {
    piece: 'tom-mid',
    rowId: 'toms',
    laneString: 4,
    midiPitch: 47,
    symbol: 'm',
    label: 'Mid Tom',
  },
  'tom-floor': {
    piece: 'tom-floor',
    rowId: 'toms',
    laneString: 4,
    midiPitch: 41,
    symbol: 'f',
    label: 'Floor Tom',
  },
  snare: {
    piece: 'snare',
    rowId: 'snare',
    laneString: 3,
    midiPitch: 38,
    symbol: 'o',
    label: 'Snare',
  },
  kick: {
    piece: 'kick',
    rowId: 'kick',
    laneString: 5,
    midiPitch: 36,
    symbol: 'o',
    label: 'Kick',
  },
};

export function resolveDrumPieceForNote(
  note: Pick<DraftTabNote, 'midiPitch' | 'string' | 'drumPiece'>,
): DrumPieceId {
  if (note.drumPiece && note.drumPiece in DRUM_PIECE_META) {
    return note.drumPiece;
  }
  if (note.midiPitch === 35 || note.midiPitch === 36) return 'kick';
  if (note.midiPitch === 38 || note.midiPitch === 40) return 'snare';
  if (note.midiPitch === 46) return 'hihat-open';
  if (note.midiPitch === 42 || note.midiPitch === 44) return 'hihat-closed';
  if (note.midiPitch === 51 || note.midiPitch === 53) return 'ride';
  if (note.midiPitch === 49 || note.midiPitch === 55 || note.midiPitch === 57) {
    return 'crash';
  }
  if (note.midiPitch === 41 || note.midiPitch === 43) return 'tom-floor';
  if (note.midiPitch === 45 || note.midiPitch === 47) return 'tom-mid';
  if (note.string === 1) return 'crash';
  if (note.string === 2) return 'hihat-closed';
  if (note.string === 3) return 'snare';
  if (note.string === 5) return 'kick';
  return 'tom-high';
}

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
  drumPiece?: DrumPieceId;
  velocity?: number;
  drumDynamics?: DrumDynamics;
  hand?: PianoHandId;
}

export interface DurationLadderStep {
  steps: number;
  label: string;
}

export interface NoteActionAvailability {
  canDelete: boolean;
  canMoveStringUp: boolean;
  canMoveStringDown: boolean;
  canSwitchHand?: boolean;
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
  bassStaffBars?: DraftTabBar[];
  barEditCounts: Record<number, number>;
  perBarGridOverrides: Record<number, TimingGrid>;
  selectedNoteId: string | null;
}

export interface CleanupSessionState {
  baselineBars: DraftTabBar[];
  baselineBassStaffBars?: DraftTabBar[];
  history: CleanupHistorySnapshot[];
  historyIndex: number;
  openHistoryIndex: number;
}

export interface CommittedCleanupState {
  bars: DraftTabBar[];
  bassStaffBars?: DraftTabBar[];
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
    ...(typeof bar.tempoBpm === 'number' ? { tempoBpm: bar.tempoBpm } : {}),
  };
}

export function cloneDraftTabBars(bars: readonly DraftTabBar[]): DraftTabBar[] {
  return bars.map(cloneDraftTabBar);
}

/**
 * Exact discrete musical duration ladder mapped onto integer grid steps
 * for every `(meter, grid)` pair (`1/16`, `1/8`, `dotted 1/8`, `1/4`, `dotted 1/4`, `1/2`, `whole`).
 */
export function getDurationLadder(meter: MeterId, grid: TimingGrid): readonly DurationLadderStep[] {
  if (meter === '6/8' || meter === '7/8' || meter === '12/8') {
    const maxSteps = getStepsPerBar(meter, grid);
    const candidates: DurationLadderStep[] =
      grid === '1/8'
        ? [
            { steps: 1, label: '1/8' },
            { steps: 2, label: '1/4' },
            { steps: 3, label: '1/4.' },
            { steps: 4, label: '1/2' },
            { steps: 6, label: '1/2.' },
            { steps: 8, label: 'Whole' },
            { steps: 12, label: 'Whole.' },
          ]
        : grid === '1/16'
          ? [
              { steps: 1, label: '1/16' },
              { steps: 2, label: '1/8' },
              { steps: 3, label: '1/8.' },
              { steps: 4, label: '1/4' },
              { steps: 6, label: '1/4.' },
              { steps: 8, label: '1/2' },
              { steps: 12, label: '1/2.' },
              { steps: 16, label: 'Whole' },
              { steps: 24, label: 'Whole.' },
            ]
          : [
              { steps: 1, label: '1/16t' },
              { steps: 2, label: '2/16t' },
              { steps: 3, label: '1/8' },
              { steps: 6, label: '1/4' },
              { steps: 9, label: '1/4.' },
              { steps: 12, label: '1/2' },
              { steps: 18, label: '1/2.' },
              { steps: 24, label: 'Whole' },
              { steps: 36, label: 'Whole.' },
            ];
    return candidates.filter((c) => c.steps <= maxSteps);
  }

  if (grid === '1/8') {
    const base: DurationLadderStep[] = [
      { steps: 1, label: '1/8' },
      { steps: 2, label: '1/4' },
      { steps: 3, label: '1/4.' },
      { steps: 4, label: '1/2' },
      { steps: 6, label: '1/2.' },
    ];
    if (meter === '4/4' || meter === '5/4') {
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
    if (meter === '4/4' || meter === '5/4') {
      base.push({ steps: 16, label: 'Whole' });
    } else {
      base.push({ steps: 12, label: '1/2.' });
    }
    return base;
  }

  // 3/4, 4/4, and 5/4 triplets (3 eighth-note triplets per quarter)
  const base: DurationLadderStep[] = [
    { steps: 1, label: '1/8t' },
    { steps: 2, label: '2/8t' },
    { steps: 3, label: '1/4' },
    { steps: 6, label: '1/2' },
    { steps: 9, label: '1/2.' },
  ];
  if (meter === '4/4' || meter === '5/4') {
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
export function extractBarNoteSpans(
  bar: DraftTabBar,
  options?: { keyMode?: CleanupKeyMode; hand?: PianoHandId },
): BarNoteSpan[] {
  const keyMode: CleanupKeyMode = options?.keyMode ?? 'string';
  const hand = options?.hand;
  const sortedEvents = [...bar.events].sort((a, b) => a.step - b.step);
  const spans: BarNoteSpan[] = [];
  const activeTies = new Map<number, BarNoteSpan>();

  for (const ev of sortedEvents) {
    const segStart = Math.max(0, Math.min(bar.stepsPerBar - 1, Math.trunc(ev.step)));
    const segDur = Math.max(1, Math.min(bar.stepsPerBar - segStart, Math.trunc(ev.durationSteps)));
    const segEnd = segStart + segDur;
    const nextActive = new Map<number, BarNoteSpan>();

    for (const note of ev.notes) {
      const tieKey = keyMode === 'pitch' ? note.midiPitch : note.string;
      const prevOpen = note.tieFromPrev ? activeTies.get(tieKey) : undefined;
      if (
        prevOpen &&
        prevOpen.startStep + prevOpen.durationSteps === segStart &&
        prevOpen.midiPitch === note.midiPitch &&
        (keyMode === 'pitch' || prevOpen.fret === note.fret)
      ) {
        prevOpen.durationSteps = segEnd - prevOpen.startStep;
        if (note.tieToNext) {
          if (segEnd === bar.stepsPerBar) {
            prevOpen.tieToNextBar = true;
          } else {
            nextActive.set(tieKey, prevOpen);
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
        ...(note.drumPiece ? { drumPiece: note.drumPiece } : {}),
        ...(typeof note.velocity === 'number' ? { velocity: note.velocity } : {}),
        ...(note.drumDynamics ? { drumDynamics: note.drumDynamics } : {}),
        ...(hand ? { hand } : {}),
      };
      spans.push(span);
      if (note.tieToNext && segEnd < bar.stepsPerBar) {
        nextActive.set(tieKey, span);
      }
    }

    activeTies.clear();
    for (const [k, v] of nextActive.entries()) {
      activeTies.set(k, v);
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
  options?: { keyMode?: CleanupKeyMode },
): DraftTabBar {
  const keyMode: CleanupKeyMode = options?.keyMode ?? 'string';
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
    const seenKeys = new Set<number>();

    for (const s of normalized) {
      const spanEnd = s.startStep + s.durationSteps;
      if (s.startStep <= segStart && spanEnd >= segEnd) {
        const dedupeKey = keyMode === 'pitch' ? s.midiPitch : s.string;
        if (seenKeys.has(dedupeKey)) continue;
        seenKeys.add(dedupeKey);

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
          ...(s.drumPiece ? { drumPiece: s.drumPiece } : {}),
          ...(typeof s.velocity === 'number' ? { velocity: s.velocity } : {}),
          ...(s.drumDynamics ? { drumDynamics: s.drumDynamics } : {}),
        });
      }
    }

    if (segNotes.length === 0) continue;
    segNotes.sort((a, b) => a.midiPitch - b.midiPitch || b.string - a.string);
    if (keyMode === 'pitch') {
      for (let nIdx = 0; nIdx < segNotes.length; nIdx += 1) {
        segNotes[nIdx] = { ...segNotes[nIdx], string: nIdx + 1, fret: 0 };
      }
    }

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
export function reconcileCrossBarTies(
  bars: readonly DraftTabBar[],
  options?: { keyMode?: CleanupKeyMode },
): DraftTabBar[] {
  const keyMode: CleanupKeyMode = options?.keyMode ?? 'string';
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
            pn.midiPitch === note.midiPitch &&
            (keyMode === 'pitch' || (pn.string === note.string && pn.fret === note.fret)),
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
            nn.midiPitch === note.midiPitch &&
            (keyMode === 'pitch' || (nn.string === note.string && nn.fret === note.fret)),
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
// Drums, Vocals & Piano Cleanup Mutations
// ---------------------------------------------------------------------------

function serializeDrumBarSpans(
  bar: DraftTabBar,
  spans: readonly BarNoteSpan[],
  meter: MeterId,
): DraftTabBar {
  if (spans.length === 0) {
    return {
      barIndex: bar.barIndex,
      grid: bar.grid,
      stepsPerBar: bar.stepsPerBar,
      events: [],
    };
  }

  const byStep = new Map<number, BarNoteSpan[]>();
  for (const s of spans) {
    const step = Math.max(0, Math.min(bar.stepsPerBar - 1, Math.trunc(s.startStep)));
    const list = byStep.get(step) ?? [];
    list.push(s);
    byStep.set(step, list);
  }

  const orderedSteps = Array.from(byStep.keys()).sort((a, b) => a - b);
  const quartersPerBar = getQuartersPerBar(meter);
  const beatSteps = Math.max(1, Math.round(bar.stepsPerBar / quartersPerBar));
  const events: DraftTabEvent[] = [];

  for (let i = 0; i < orderedSteps.length; i += 1) {
    const step = orderedSteps[i];
    const nextStep = i + 1 < orderedSteps.length ? orderedSteps[i + 1] : bar.stepsPerBar;
    const nextBeatBoundary = Math.min(
      bar.stepsPerBar,
      (Math.floor(step / beatSteps) + 1) * beatSteps,
    );
    const endStep = Math.max(step + 1, Math.min(nextStep, nextBeatBoundary));

    const seenLanes = new Set<number>();
    const notes: DraftTabNote[] = [];
    for (const s of byStep.get(step)!) {
      const piece = resolveDrumPieceForNote(s);
      const meta = DRUM_PIECE_META[piece];
      if (seenLanes.has(meta.laneString)) continue;
      seenLanes.add(meta.laneString);
      notes.push({
        id: s.id,
        midiPitch: meta.midiPitch,
        string: meta.laneString,
        fret: 0,
        confidence: s.confidence,
        drumPiece: piece,
      });
    }
    if (notes.length === 0) continue;
    notes.sort((a, b) => a.string - b.string);
    events.push({
      id: `b${bar.barIndex}-e${events.length}`,
      step,
      durationSteps: Math.max(1, endStep - step),
      notes,
    });
  }

  return {
    barIndex: bar.barIndex,
    grid: bar.grid,
    stepsPerBar: bar.stepsPerBar,
    events,
    ...(typeof bar.tempoBpm === 'number' ? { tempoBpm: bar.tempoBpm } : {}),
  };
}

function resolveDrumKitMove(
  spans: readonly BarNoteSpan[],
  target: BarNoteSpan,
  direction: 'up' | 'down',
): DrumPieceMeta | null {
  const rawPiece = resolveDrumPieceForNote(target);
  const curPiece: DrumPieceId =
    rawPiece === 'cymbal' ? 'crash' : rawPiece === 'tom' ? 'tom-high' : rawPiece;
  const curIdx = DRUM_KIT_MOVE_ORDER.indexOf(curPiece);
  if (curIdx === -1) return null;
  const nextIdx = direction === 'up' ? curIdx - 1 : curIdx + 1;
  if (nextIdx < 0 || nextIdx >= DRUM_KIT_MOVE_ORDER.length) return null;

  const curMeta = DRUM_PIECE_META[curPiece];
  const nextMeta = DRUM_PIECE_META[DRUM_KIT_MOVE_ORDER[nextIdx]];

  // Toggling closed <-> open Hi-Hat stays on laneString 2 in place (never collides with self)
  if (nextMeta.laneString !== curMeta.laneString) {
    const collides = spans.some(
      (other) =>
        other.id !== target.id &&
        other.startStep === target.startStep &&
        DRUM_PIECE_META[resolveDrumPieceForNote(other)].laneString === nextMeta.laneString,
    );
    if (collides) return null;
  }

  return nextMeta;
}

function resolveDrumBeatNudge(
  spans: readonly BarNoteSpan[],
  target: BarNoteSpan,
  deltaStep: -1 | 1,
  stepsPerBar: number,
): number | null {
  const nextStart = target.startStep + deltaStep;
  if (nextStart < 0 || nextStart >= stepsPerBar) return null;
  const lane = DRUM_PIECE_META[resolveDrumPieceForNote(target)].laneString;
  const collides = spans.some(
    (other) =>
      other.id !== target.id &&
      other.startStep === nextStart &&
      DRUM_PIECE_META[resolveDrumPieceForNote(other)].laneString === lane,
  );
  return collides ? null : nextStart;
}

export function getDrumActionAvailability(
  bar: DraftTabBar | undefined,
  noteId: string | null,
): NoteActionAvailability {
  const disabled: NoteActionAvailability = {
    canDelete: false,
    canMoveStringUp: false,
    canMoveStringDown: false,
    canSwitchHand: false,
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
    ...disabled,
    canDelete: true,
    canMoveStringUp: resolveDrumKitMove(spans, target, 'up') !== null,
    canMoveStringDown: resolveDrumKitMove(spans, target, 'down') !== null,
    canNudgeLeft: resolveDrumBeatNudge(spans, target, -1, bar.stepsPerBar) !== null,
    canNudgeRight: resolveDrumBeatNudge(spans, target, 1, bar.stepsPerBar) !== null,
  };
}

export function deleteDrumHitInBar(
  bar: DraftTabBar,
  noteId: string,
  meter: MeterId,
): DraftTabBar | null {
  const spans = extractBarNoteSpans(bar);
  const nextSpans = spans.filter((s) => s.id !== noteId);
  if (nextSpans.length === spans.length) return null;
  return serializeDrumBarSpans(bar, nextSpans, meter);
}

export function moveDrumKitPieceInBar(
  bar: DraftTabBar,
  noteId: string,
  direction: 'up' | 'down',
  meter: MeterId,
): { bar: DraftTabBar; nextPiece: DrumPieceId } | null {
  const spans = extractBarNoteSpans(bar);
  const idx = spans.findIndex((s) => s.id === noteId);
  if (idx === -1) return null;
  const nextMeta = resolveDrumKitMove(spans, spans[idx], direction);
  if (!nextMeta) return null;

  const nextSpans = spans.map((s, i) =>
    i === idx
      ? {
          ...s,
          drumPiece: nextMeta.piece,
          midiPitch: nextMeta.midiPitch,
          string: nextMeta.laneString,
          fret: 0,
        }
      : s,
  );
  return {
    bar: serializeDrumBarSpans(bar, nextSpans, meter),
    nextPiece: nextMeta.piece,
  };
}

export function nudgeDrumHitInBar(
  bar: DraftTabBar,
  noteId: string,
  deltaStep: -1 | 1,
  meter: MeterId,
): DraftTabBar | null {
  const spans = extractBarNoteSpans(bar);
  const idx = spans.findIndex((s) => s.id === noteId);
  if (idx === -1) return null;
  const nextStart = resolveDrumBeatNudge(spans, spans[idx], deltaStep, bar.stepsPerBar);
  if (nextStart === null) return null;

  const nextSpans = spans.map((s, i) =>
    i === idx
      ? {
          ...s,
          startStep: nextStart,
          durationSteps: 1,
        }
      : s,
  );
  return serializeDrumBarSpans(bar, nextSpans, meter);
}

// --- Vocals (monophonic pitch/beat/length/delete) ---

export function getVocalActionAvailability(
  bar: DraftTabBar | undefined,
  noteId: string | null,
  meter: MeterId,
): NoteActionAvailability {
  const disabled: NoteActionAvailability = {
    canDelete: false,
    canMoveStringUp: false,
    canMoveStringDown: false,
    canSwitchHand: false,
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
    canMoveStringUp: false,
    canMoveStringDown: false,
    canSwitchHand: false,
    canPitchDown1: target.midiPitch - 1 >= VOCAL_CLEANUP_MIN_MIDI,
    canPitchUp1: target.midiPitch + 1 <= VOCAL_CLEANUP_MAX_MIDI,
    canPitchDownOctave: target.midiPitch - 12 >= VOCAL_CLEANUP_MIN_MIDI,
    canPitchUpOctave: target.midiPitch + 12 <= VOCAL_CLEANUP_MAX_MIDI,
    canNudgeLeft: resolveTargetBeatNudge(spans, target, -1, bar.stepsPerBar) !== null,
    canNudgeRight: resolveTargetBeatNudge(spans, target, 1, bar.stepsPerBar) !== null,
    canLengthShorter:
      resolveTargetLengthStep(spans, target, 'shorter', meter, bar.grid, bar.stepsPerBar) !== null,
    canLengthLonger:
      resolveTargetLengthStep(spans, target, 'longer', meter, bar.grid, bar.stepsPerBar) !== null,
    currentDurationLabel: formatDurationLabel(target.durationSteps, meter, bar.grid),
  };
}

export function shiftVocalPitchInBar(
  bar: DraftTabBar,
  noteId: string,
  deltaSemitones: -1 | 1 | -12 | 12,
): { bar: DraftTabBar; nextMidiPitch: number } | null {
  const spans = extractBarNoteSpans(bar);
  const idx = spans.findIndex((s) => s.id === noteId);
  if (idx === -1) return null;

  const nextMidi = spans[idx].midiPitch + deltaSemitones;
  if (nextMidi < VOCAL_CLEANUP_MIN_MIDI || nextMidi > VOCAL_CLEANUP_MAX_MIDI) {
    return null;
  }

  const nextSpans = spans.map((s, i) =>
    i === idx
      ? {
          ...s,
          midiPitch: nextMidi,
          string: 1,
          fret: 0,
          tieFromPrevBar: undefined,
          tieToNextBar: undefined,
        }
      : s,
  );
  return {
    bar: serializeBarNoteSpans(bar.barIndex, bar.grid, bar.stepsPerBar, nextSpans, bar.chords),
    nextMidiPitch: nextMidi,
  };
}

// --- Piano Grand Staff (RH / LH paired bars with pitch-keyed polyphony) ---

function hasSamePitchCollision(
  spans: readonly BarNoteSpan[],
  excludeId: string,
  targetPitch: number,
  startStep: number,
  durationSteps: number,
): boolean {
  for (const other of spans) {
    if (other.id === excludeId) continue;
    if (other.midiPitch !== targetPitch) continue;
    if (spansOverlap(startStep, durationSteps, other.startStep, other.durationSteps)) {
      return true;
    }
  }
  return false;
}

function getMaxPianoDurationSteps(
  spans: readonly BarNoteSpan[],
  target: BarNoteSpan,
  stepsPerBar: number,
  startStepOverride?: number,
): number {
  const start = startStepOverride ?? target.startStep;
  let limit = stepsPerBar;
  for (const other of spans) {
    if (other.id === target.id) continue;
    if (other.midiPitch !== target.midiPitch) continue;
    if (other.startStep > start && other.startStep < limit) {
      limit = other.startStep;
    }
  }
  return Math.max(1, limit - start);
}

function resolvePianoBeatNudge(
  handSpans: readonly BarNoteSpan[],
  target: BarNoteSpan,
  deltaStep: -1 | 1,
  stepsPerBar: number,
): { startStep: number; durationSteps: number } | null {
  const nextStart = target.startStep + deltaStep;
  if (nextStart < 0 || nextStart >= stepsPerBar) return null;

  for (const other of handSpans) {
    if (other.id === target.id) continue;
    if (other.midiPitch !== target.midiPitch) continue;
    const otherEnd = other.startStep + other.durationSteps;
    if (other.startStep <= nextStart && nextStart < otherEnd) {
      return null;
    }
  }

  const maxDur = getMaxPianoDurationSteps(handSpans, target, stepsPerBar, nextStart);
  const nextDur = Math.max(1, Math.min(target.durationSteps, maxDur));
  if (hasSamePitchCollision(handSpans, target.id, target.midiPitch, nextStart, nextDur)) {
    return null;
  }
  return { startStep: nextStart, durationSteps: nextDur };
}

function resolvePianoLengthStep(
  handSpans: readonly BarNoteSpan[],
  target: BarNoteSpan,
  direction: 'shorter' | 'longer',
  meter: MeterId,
  grid: TimingGrid,
  stepsPerBar: number,
): number | null {
  const ladder = getDurationLadder(meter, grid).map((l) => l.steps);
  const maxAvailable = getMaxPianoDurationSteps(handSpans, target, stepsPerBar);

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

  if (target.durationSteps >= maxAvailable) return null;
  for (const s of ladder) {
    if (s > target.durationSteps) {
      return Math.min(s, maxAvailable);
    }
  }
  return maxAvailable > target.durationSteps ? maxAvailable : null;
}

export function extractPianoBarSpans(
  rhBar: DraftTabBar | undefined,
  lhBar: DraftTabBar | undefined,
): BarNoteSpan[] {
  const rh = rhBar ? extractBarNoteSpans(rhBar, { keyMode: 'pitch', hand: 'rh' }) : [];
  const lh = lhBar ? extractBarNoteSpans(lhBar, { keyMode: 'pitch', hand: 'lh' }) : [];
  const combined = [...rh, ...lh];
  combined.sort(
    (a, b) =>
      a.startStep - b.startStep ||
      (a.hand === b.hand ? 0 : a.hand === 'rh' ? -1 : 1) ||
      b.midiPitch - a.midiPitch,
  );
  return combined;
}

function makeEmptyCompanionBar(refBar: DraftTabBar): DraftTabBar {
  return {
    barIndex: refBar.barIndex,
    grid: refBar.grid,
    stepsPerBar: refBar.stepsPerBar,
    events: [],
  };
}

export function getPianoActionAvailability(
  rhBar: DraftTabBar | undefined,
  lhBar: DraftTabBar | undefined,
  noteId: string | null,
  meter: MeterId,
): NoteActionAvailability {
  const disabled: NoteActionAvailability = {
    canDelete: false,
    canMoveStringUp: false,
    canMoveStringDown: false,
    canSwitchHand: false,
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
  if (!rhBar || !noteId) return disabled;
  const safeLh = lhBar ?? makeEmptyCompanionBar(rhBar);
  const rhSpans = extractBarNoteSpans(rhBar, { keyMode: 'pitch', hand: 'rh' });
  const lhSpans = extractBarNoteSpans(safeLh, { keyMode: 'pitch', hand: 'lh' });

  const inRh = rhSpans.find((s) => s.id === noteId);
  const target = inRh ?? lhSpans.find((s) => s.id === noteId);
  if (!target) return disabled;

  const ownSpans = inRh ? rhSpans : lhSpans;
  const otherSpans = inRh ? lhSpans : rhSpans;
  const canShiftTo = (delta: -1 | 1 | -12 | 12): boolean => {
    const nextMidi = target.midiPitch + delta;
    if (nextMidi < PIANO_CLEANUP_MIN_MIDI || nextMidi > PIANO_CLEANUP_MAX_MIDI) return false;
    return !hasSamePitchCollision(
      ownSpans,
      target.id,
      nextMidi,
      target.startStep,
      target.durationSteps,
    );
  };

  return {
    canDelete: true,
    canMoveStringUp: false,
    canMoveStringDown: false,
    canSwitchHand: !hasSamePitchCollision(
      otherSpans,
      target.id,
      target.midiPitch,
      target.startStep,
      target.durationSteps,
    ),
    canPitchDown1: canShiftTo(-1),
    canPitchUp1: canShiftTo(1),
    canPitchDownOctave: canShiftTo(-12),
    canPitchUpOctave: canShiftTo(12),
    canNudgeLeft: resolvePianoBeatNudge(ownSpans, target, -1, rhBar.stepsPerBar) !== null,
    canNudgeRight: resolvePianoBeatNudge(ownSpans, target, 1, rhBar.stepsPerBar) !== null,
    canLengthShorter:
      resolvePianoLengthStep(ownSpans, target, 'shorter', meter, rhBar.grid, rhBar.stepsPerBar) !==
      null,
    canLengthLonger:
      resolvePianoLengthStep(ownSpans, target, 'longer', meter, rhBar.grid, rhBar.stepsPerBar) !==
      null,
    currentDurationLabel: formatDurationLabel(target.durationSteps, meter, rhBar.grid),
  };
}

export function deletePianoNoteInBar(
  rhBar: DraftTabBar,
  lhBar: DraftTabBar | undefined,
  noteId: string,
): { rhBar: DraftTabBar; lhBar: DraftTabBar } | null {
  const safeLh = lhBar ?? makeEmptyCompanionBar(rhBar);
  const rhSpans = extractBarNoteSpans(rhBar, { keyMode: 'pitch', hand: 'rh' });
  const lhSpans = extractBarNoteSpans(safeLh, { keyMode: 'pitch', hand: 'lh' });

  const nextRh = rhSpans.filter((s) => s.id !== noteId);
  if (nextRh.length !== rhSpans.length) {
    return {
      rhBar: serializeBarNoteSpans(rhBar.barIndex, rhBar.grid, rhBar.stepsPerBar, nextRh, rhBar.chords, {
        keyMode: 'pitch',
      }),
      lhBar: cloneDraftTabBar(safeLh),
    };
  }

  const nextLh = lhSpans.filter((s) => s.id !== noteId);
  if (nextLh.length !== lhSpans.length) {
    return {
      rhBar: cloneDraftTabBar(rhBar),
      lhBar: serializeBarNoteSpans(
        safeLh.barIndex,
        safeLh.grid,
        safeLh.stepsPerBar,
        nextLh,
        undefined,
        { keyMode: 'pitch' },
      ),
    };
  }

  return null;
}

export function switchPianoNoteHandInBar(
  rhBar: DraftTabBar,
  lhBar: DraftTabBar | undefined,
  noteId: string,
): { rhBar: DraftTabBar; lhBar: DraftTabBar; nextHand: PianoHandId } | null {
  const safeLh = lhBar ?? makeEmptyCompanionBar(rhBar);
  const rhSpans = extractBarNoteSpans(rhBar, { keyMode: 'pitch', hand: 'rh' });
  const lhSpans = extractBarNoteSpans(safeLh, { keyMode: 'pitch', hand: 'lh' });

  const rhIdx = rhSpans.findIndex((s) => s.id === noteId);
  if (rhIdx !== -1) {
    const target = rhSpans[rhIdx];
    if (
      hasSamePitchCollision(lhSpans, target.id, target.midiPitch, target.startStep, target.durationSteps)
    ) {
      return null;
    }
    const moved: BarNoteSpan = {
      ...target,
      hand: 'lh',
      tieFromPrevBar: undefined,
      tieToNextBar: undefined,
    };
    const nextRh = rhSpans.filter((_, i) => i !== rhIdx);
    const nextLh = [...lhSpans, moved];
    return {
      rhBar: serializeBarNoteSpans(rhBar.barIndex, rhBar.grid, rhBar.stepsPerBar, nextRh, rhBar.chords, {
        keyMode: 'pitch',
      }),
      lhBar: serializeBarNoteSpans(safeLh.barIndex, safeLh.grid, safeLh.stepsPerBar, nextLh, undefined, {
        keyMode: 'pitch',
      }),
      nextHand: 'lh',
    };
  }

  const lhIdx = lhSpans.findIndex((s) => s.id === noteId);
  if (lhIdx !== -1) {
    const target = lhSpans[lhIdx];
    if (
      hasSamePitchCollision(rhSpans, target.id, target.midiPitch, target.startStep, target.durationSteps)
    ) {
      return null;
    }
    const moved: BarNoteSpan = {
      ...target,
      hand: 'rh',
      tieFromPrevBar: undefined,
      tieToNextBar: undefined,
    };
    const nextLh = lhSpans.filter((_, i) => i !== lhIdx);
    const nextRh = [...rhSpans, moved];
    return {
      rhBar: serializeBarNoteSpans(rhBar.barIndex, rhBar.grid, rhBar.stepsPerBar, nextRh, rhBar.chords, {
        keyMode: 'pitch',
      }),
      lhBar: serializeBarNoteSpans(safeLh.barIndex, safeLh.grid, safeLh.stepsPerBar, nextLh, undefined, {
        keyMode: 'pitch',
      }),
      nextHand: 'rh',
    };
  }

  return null;
}

export function shiftPianoPitchInBar(
  rhBar: DraftTabBar,
  lhBar: DraftTabBar | undefined,
  noteId: string,
  deltaSemitones: -1 | 1 | -12 | 12,
): { rhBar: DraftTabBar; lhBar: DraftTabBar; nextMidiPitch: number } | null {
  const safeLh = lhBar ?? makeEmptyCompanionBar(rhBar);
  const rhSpans = extractBarNoteSpans(rhBar, { keyMode: 'pitch', hand: 'rh' });
  const lhSpans = extractBarNoteSpans(safeLh, { keyMode: 'pitch', hand: 'lh' });

  const mutateList = (list: BarNoteSpan[]): { list: BarNoteSpan[]; nextMidiPitch: number } | null => {
    const idx = list.findIndex((s) => s.id === noteId);
    if (idx === -1) return null;
    const target = list[idx];
    const nextMidi = target.midiPitch + deltaSemitones;
    if (nextMidi < PIANO_CLEANUP_MIN_MIDI || nextMidi > PIANO_CLEANUP_MAX_MIDI) return null;
    if (hasSamePitchCollision(list, target.id, nextMidi, target.startStep, target.durationSteps)) {
      return null;
    }
    return {
      list: list.map((s, i) =>
        i === idx
          ? {
              ...s,
              midiPitch: nextMidi,
              tieFromPrevBar: undefined,
              tieToNextBar: undefined,
            }
          : s,
      ),
      nextMidiPitch: nextMidi,
    };
  };

  const rhRes = mutateList(rhSpans);
  if (rhRes) {
    return {
      rhBar: serializeBarNoteSpans(rhBar.barIndex, rhBar.grid, rhBar.stepsPerBar, rhRes.list, rhBar.chords, {
        keyMode: 'pitch',
      }),
      lhBar: cloneDraftTabBar(safeLh),
      nextMidiPitch: rhRes.nextMidiPitch,
    };
  }

  const lhRes = mutateList(lhSpans);
  if (lhRes) {
    return {
      rhBar: cloneDraftTabBar(rhBar),
      lhBar: serializeBarNoteSpans(
        safeLh.barIndex,
        safeLh.grid,
        safeLh.stepsPerBar,
        lhRes.list,
        undefined,
        { keyMode: 'pitch' },
      ),
      nextMidiPitch: lhRes.nextMidiPitch,
    };
  }

  return null;
}

export function nudgePianoBeatInBar(
  rhBar: DraftTabBar,
  lhBar: DraftTabBar | undefined,
  noteId: string,
  deltaStep: -1 | 1,
): { rhBar: DraftTabBar; lhBar: DraftTabBar } | null {
  const safeLh = lhBar ?? makeEmptyCompanionBar(rhBar);
  const rhSpans = extractBarNoteSpans(rhBar, { keyMode: 'pitch', hand: 'rh' });
  const lhSpans = extractBarNoteSpans(safeLh, { keyMode: 'pitch', hand: 'lh' });

  const mutateList = (list: BarNoteSpan[], stepsPerBar: number): BarNoteSpan[] | null => {
    const idx = list.findIndex((s) => s.id === noteId);
    if (idx === -1) return null;
    const resolved = resolvePianoBeatNudge(list, list[idx], deltaStep, stepsPerBar);
    if (!resolved) return null;
    return list.map((s, i) =>
      i === idx
        ? {
            ...s,
            startStep: resolved.startStep,
            durationSteps: resolved.durationSteps,
            tieFromPrevBar: undefined,
            tieToNextBar: undefined,
          }
        : s,
    );
  };

  const nextRh = mutateList(rhSpans, rhBar.stepsPerBar);
  if (nextRh) {
    return {
      rhBar: serializeBarNoteSpans(rhBar.barIndex, rhBar.grid, rhBar.stepsPerBar, nextRh, rhBar.chords, {
        keyMode: 'pitch',
      }),
      lhBar: cloneDraftTabBar(safeLh),
    };
  }

  const nextLh = mutateList(lhSpans, safeLh.stepsPerBar);
  if (nextLh) {
    return {
      rhBar: cloneDraftTabBar(rhBar),
      lhBar: serializeBarNoteSpans(safeLh.barIndex, safeLh.grid, safeLh.stepsPerBar, nextLh, undefined, {
        keyMode: 'pitch',
      }),
    };
  }

  return null;
}

export function stepPianoLengthInBar(
  rhBar: DraftTabBar,
  lhBar: DraftTabBar | undefined,
  noteId: string,
  direction: 'shorter' | 'longer',
  meter: MeterId,
): { rhBar: DraftTabBar; lhBar: DraftTabBar } | null {
  const safeLh = lhBar ?? makeEmptyCompanionBar(rhBar);
  const rhSpans = extractBarNoteSpans(rhBar, { keyMode: 'pitch', hand: 'rh' });
  const lhSpans = extractBarNoteSpans(safeLh, { keyMode: 'pitch', hand: 'lh' });

  const mutateList = (list: BarNoteSpan[], refBar: DraftTabBar): BarNoteSpan[] | null => {
    const idx = list.findIndex((s) => s.id === noteId);
    if (idx === -1) return null;
    const nextDur = resolvePianoLengthStep(
      list,
      list[idx],
      direction,
      meter,
      refBar.grid,
      refBar.stepsPerBar,
    );
    if (nextDur === null) return null;
    return list.map((s, i) =>
      i === idx
        ? {
            ...s,
            durationSteps: nextDur,
            tieToNextBar: s.startStep + nextDur === refBar.stepsPerBar ? s.tieToNextBar : undefined,
          }
        : s,
    );
  };

  const nextRh = mutateList(rhSpans, rhBar);
  if (nextRh) {
    return {
      rhBar: serializeBarNoteSpans(rhBar.barIndex, rhBar.grid, rhBar.stepsPerBar, nextRh, rhBar.chords, {
        keyMode: 'pitch',
      }),
      lhBar: cloneDraftTabBar(safeLh),
    };
  }

  const nextLh = mutateList(lhSpans, safeLh);
  if (nextLh) {
    return {
      rhBar: cloneDraftTabBar(rhBar),
      lhBar: serializeBarNoteSpans(safeLh.barIndex, safeLh.grid, safeLh.stepsPerBar, nextLh, undefined, {
        keyMode: 'pitch',
      }),
    };
  }

  return null;
}

// ---------------------------------------------------------------------------
// Per-Bar Raw Re-Quantize & Session History (Undo / Redo / Reset Bar)
// ---------------------------------------------------------------------------

/**
 * Re-snaps STRICTLY `barIndex` directly from raw detected notes using `nextGrid`,
 * completely isolating all untouched bars (including any manual edits on other bars).
 * Supports all 8 instruments (Fretted, Drums, Vocals, and Piano Grand Staff).
 */
export function reQuantizeSingleBarFromRaw(
  raw: RawTranscriptionResult,
  settings: MusicalTranscribeSettings,
  currentBars: readonly DraftTabBar[],
  perBarGridOverrides: Readonly<Record<number, TimingGrid>>,
  barIndex: number,
  nextGrid: TimingGrid,
  currentBassStaffBars?: readonly DraftTabBar[],
): DraftTabBar[] {
  const res = reQuantizeSingleBarPairFromRaw(
    raw,
    settings,
    currentBars,
    perBarGridOverrides,
    barIndex,
    nextGrid,
    currentBassStaffBars,
  );
  return res.bars;
}

export function reQuantizeSingleBarPairFromRaw(
  raw: RawTranscriptionResult,
  settings: MusicalTranscribeSettings,
  currentBars: readonly DraftTabBar[],
  perBarGridOverrides: Readonly<Record<number, TimingGrid>>,
  barIndex: number,
  nextGrid: TimingGrid,
  currentBassStaffBars?: readonly DraftTabBar[],
): { bars: DraftTabBar[]; bassStaffBars?: DraftTabBar[] } {
  const mergedOverrides: Record<number, TimingGrid> = {
    ...perBarGridOverrides,
    [barIndex]: nextGrid,
  };

  const rebuilt = buildDraftTabFromRaw(raw, {
    ...settings,
    perBarGridOverrides: mergedOverrides,
  }).draft;

  const keyMode: CleanupKeyMode = settings.instrument === 'piano' ? 'pitch' : 'string';
  const nextStepsPerBar = getStepsPerBar(settings.meter, nextGrid);
  const rebuiltBar: DraftTabBar = rebuilt.bars[barIndex]
    ? cloneDraftTabBar(rebuilt.bars[barIndex])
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

  let nextBassStaffBars: DraftTabBar[] | undefined;
  if (currentBassStaffBars) {
    nextBassStaffBars = cloneDraftTabBars(currentBassStaffBars);
    const rebuiltBassBar: DraftTabBar = rebuilt.bassStaffBars?.[barIndex]
      ? cloneDraftTabBar(rebuilt.bassStaffBars[barIndex])
      : {
          barIndex,
          grid: nextGrid,
          stepsPerBar: nextStepsPerBar,
          events: [],
        };
    if (barIndex >= 0 && barIndex < nextBassStaffBars.length) {
      nextBassStaffBars[barIndex] = rebuiltBassBar;
    }
    nextBassStaffBars = reconcileCrossBarTies(nextBassStaffBars, { keyMode });
  }

  return {
    bars: reconcileCrossBarTies(nextBars, { keyMode }),
    ...(nextBassStaffBars ? { bassStaffBars: nextBassStaffBars } : {}),
  };
}

export function countDocumentNotes(
  bars: readonly DraftTabBar[],
  bassStaffBars?: readonly DraftTabBar[],
): number {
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
  if (bassStaffBars) {
    for (const bar of bassStaffBars) {
      for (const ev of bar.events) {
        for (const note of ev.notes) {
          if (!note.tieFromPrev) {
            count += 1;
          }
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
        (na.drumPiece ?? '') !== (nb.drumPiece ?? '') ||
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
  const baselineBassStaffBars = baselineDraft.bassStaffBars
    ? cloneDraftTabBars(baselineDraft.bassStaffBars)
    : undefined;
  const initialBars = committed ? cloneDraftTabBars(committed.bars) : cloneDraftTabBars(baselineBars);
  const initialBassStaffBars = committed?.bassStaffBars
    ? cloneDraftTabBars(committed.bassStaffBars)
    : baselineBassStaffBars
      ? cloneDraftTabBars(baselineBassStaffBars)
      : undefined;
  const initialEditCounts = committed ? { ...committed.barEditCounts } : {};
  const initialGridOverrides = committed ? { ...committed.perBarGridOverrides } : {};

  return {
    baselineBars,
    ...(baselineBassStaffBars ? { baselineBassStaffBars } : {}),
    history: [
      {
        bars: initialBars,
        ...(initialBassStaffBars ? { bassStaffBars: initialBassStaffBars } : {}),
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
  nextBassStaffBar?: DraftTabBar,
): CleanupSessionState {
  const cur = getCurrentCleanupSnapshot(session);
  const keyMode: CleanupKeyMode = cur.bassStaffBars ? 'pitch' : 'string';
  const nextBars = cloneDraftTabBars(cur.bars);
  nextBars[barIndex] = nextBar;
  const reconciled = reconcileCrossBarTies(nextBars, { keyMode });

  let reconciledBass: DraftTabBar[] | undefined;
  if (cur.bassStaffBars) {
    const nextBass = cloneDraftTabBars(cur.bassStaffBars);
    if (nextBassStaffBar) {
      nextBass[barIndex] = nextBassStaffBar;
    }
    reconciledBass = reconcileCrossBarTies(nextBass, { keyMode: 'pitch' });
  }

  const nextEditCounts = { ...cur.barEditCounts };
  nextEditCounts[barIndex] = (nextEditCounts[barIndex] ?? 0) + 1;

  return pushCleanupSnapshot(session, {
    bars: reconciled,
    ...(reconciledBass ? { bassStaffBars: reconciledBass } : {}),
    barEditCounts: nextEditCounts,
    perBarGridOverrides: { ...cur.perBarGridOverrides },
    selectedNoteId: nextSelectedNoteId,
  });
}

function isBarAtBaseline(session: CleanupSessionState, snapshot: CleanupHistorySnapshot, barIndex: number): boolean {
  const mainEqual = areBarsEqual(snapshot.bars[barIndex], session.baselineBars[barIndex]);
  if (!mainEqual) return false;
  if (session.baselineBassStaffBars || snapshot.bassStaffBars) {
    return areBarsEqual(snapshot.bassStaffBars?.[barIndex], session.baselineBassStaffBars?.[barIndex]);
  }
  return true;
}

export function applyPerBarGridToSession(
  session: CleanupSessionState,
  raw: RawTranscriptionResult,
  settings: MusicalTranscribeSettings,
  barIndex: number,
  nextGrid: TimingGrid,
): CleanupSessionState {
  const cur = getCurrentCleanupSnapshot(session);
  const { bars: nextBars, bassStaffBars: nextBassStaffBars } = reQuantizeSingleBarPairFromRaw(
    raw,
    settings,
    cur.bars,
    cur.perBarGridOverrides,
    barIndex,
    nextGrid,
    cur.bassStaffBars,
  );

  const nextGridOverrides = { ...cur.perBarGridOverrides };
  if (nextGrid === settings.timingGrid) {
    delete nextGridOverrides[barIndex];
  } else {
    nextGridOverrides[barIndex] = nextGrid;
  }

  const nextEditCounts = { ...cur.barEditCounts };
  const probeSnap: CleanupHistorySnapshot = {
    bars: nextBars,
    ...(nextBassStaffBars ? { bassStaffBars: nextBassStaffBars } : {}),
    barEditCounts: nextEditCounts,
    perBarGridOverrides: nextGridOverrides,
    selectedNoteId: null,
  };
  if (isBarAtBaseline(session, probeSnap, barIndex)) {
    delete nextEditCounts[barIndex];
  } else {
    nextEditCounts[barIndex] = 1;
  }

  return pushCleanupSnapshot(session, {
    bars: nextBars,
    ...(nextBassStaffBars ? { bassStaffBars: nextBassStaffBars } : {}),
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
  if (isBarAtBaseline(session, cur, barIndex) && !(barIndex in cur.barEditCounts)) {
    return session;
  }

  const keyMode: CleanupKeyMode = cur.bassStaffBars ? 'pitch' : 'string';
  const nextBars = cloneDraftTabBars(cur.bars);
  nextBars[barIndex] = cloneDraftTabBar(baselineBar);
  const reconciled = reconcileCrossBarTies(nextBars, { keyMode });

  let reconciledBass: DraftTabBar[] | undefined;
  if (cur.bassStaffBars && session.baselineBassStaffBars?.[barIndex]) {
    const nextBass = cloneDraftTabBars(cur.bassStaffBars);
    nextBass[barIndex] = cloneDraftTabBar(session.baselineBassStaffBars[barIndex]);
    reconciledBass = reconcileCrossBarTies(nextBass, { keyMode: 'pitch' });
  }

  const nextEditCounts = { ...cur.barEditCounts };
  delete nextEditCounts[barIndex];

  const nextGridOverrides = { ...cur.perBarGridOverrides };
  delete nextGridOverrides[barIndex];

  return pushCleanupSnapshot(session, {
    bars: reconciled,
    ...(reconciledBass ? { bassStaffBars: reconciledBass } : {}),
    barEditCounts: nextEditCounts,
    perBarGridOverrides: nextGridOverrides,
    selectedNoteId: null,
  });
}

export function getEditedBarIndices(session: CleanupSessionState): Set<number> {
  const cur = getCurrentCleanupSnapshot(session);
  const edited = new Set<number>();
  for (let i = 0; i < cur.bars.length; i += 1) {
    if (!isBarAtBaseline(session, cur, i)) {
      edited.add(i);
    }
  }
  return edited;
}

export function barHasManualNoteEdits(session: CleanupSessionState, barIndex: number): boolean {
  const cur = getCurrentCleanupSnapshot(session);
  const count = cur.barEditCounts[barIndex] ?? 0;
  if (count === 0) return false;
  return !isBarAtBaseline(session, cur, barIndex);
}

export function buildCommittedCleanupState(
  session: CleanupSessionState,
  prevRevision: number,
): CommittedCleanupState | null {
  const cur = getCurrentCleanupSnapshot(session);
  const editCount = sumEditCounts(cur.barEditCounts);
  const anyDiff = cur.bars.some((_, i) => !isBarAtBaseline(session, cur, i));
  if (editCount === 0 && !anyDiff) {
    return null;
  }
  return {
    bars: cloneDraftTabBars(cur.bars),
    ...(cur.bassStaffBars ? { bassStaffBars: cloneDraftTabBars(cur.bassStaffBars) } : {}),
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
  const bassStaffBars = committed.bassStaffBars
    ? cloneDraftTabBars(committed.bassStaffBars)
    : baselineDraft.bassStaffBars
      ? cloneDraftTabBars(baselineDraft.bassStaffBars)
      : undefined;
  return {
    ...baselineDraft,
    bars,
    ...(bassStaffBars ? { bassStaffBars } : {}),
    totalNoteCount: countDocumentNotes(bars, bassStaffBars),
  };
}
