import type { DrumPieceId } from './engine/types';
import {
  getMeterParts,
  type DraftTabBar,
  type DraftTabDocument,
  type DraftTabEvent,
  type DraftTabNote,
  type MeterId,
  type NoteArticulation,
} from './draftDocument';
import type { TimingGrid } from './prefs';
import {
  isBassInstrument,
  isGuitarInstrument,
  supportsCapo,
  type TranscribeInstrument,
} from './tunings';

interface RhythmUnit {
  steps: number;
  /** alphaTex duration denominator (`1`, `2`, `4`, `8`, `16`). */
  duration: 1 | 2 | 4 | 8 | 16;
  dotted?: boolean;
  tuplet?: 3;
}

function getRhythmPalette(meter: MeterId, grid: TimingGrid): {
  units: readonly RhythmUnit[];
  beatGroupSteps: number;
  customBoundaries?: readonly number[];
} {
  if (meter === '6/8' || meter === '12/8') {
    if (grid === '1/8') {
      return {
        beatGroupSteps: 3,
        units: [
          { steps: 6, duration: 2, dotted: true },
          { steps: 4, duration: 2 },
          { steps: 3, duration: 4, dotted: true },
          { steps: 2, duration: 4 },
          { steps: 1, duration: 8 },
        ],
      };
    }
    if (grid === '1/16') {
      return {
        beatGroupSteps: 6,
        units: [
          { steps: 12, duration: 2, dotted: true },
          { steps: 8, duration: 2 },
          { steps: 6, duration: 4, dotted: true },
          { steps: 4, duration: 4 },
          { steps: 3, duration: 8, dotted: true },
          { steps: 2, duration: 8 },
          { steps: 1, duration: 16 },
        ],
      };
    }
    // 6/8 & 12/8 triplets: 3 sixteenth-note triplets per eighth
    return {
      beatGroupSteps: 3,
      units: [
        { steps: 18, duration: 2, dotted: true },
        { steps: 9, duration: 4, dotted: true },
        { steps: 6, duration: 4 },
        { steps: 3, duration: 8 },
        { steps: 1, duration: 16, tuplet: 3 },
      ],
    };
  }

  if (meter === '7/8') {
    if (grid === '1/8') {
      return {
        beatGroupSteps: 2,
        customBoundaries: [0, 2, 4, 7],
        units: [
          { steps: 4, duration: 2 },
          { steps: 3, duration: 4, dotted: true },
          { steps: 2, duration: 4 },
          { steps: 1, duration: 8 },
        ],
      };
    }
    if (grid === '1/16') {
      return {
        beatGroupSteps: 4,
        customBoundaries: [0, 4, 8, 14],
        units: [
          { steps: 8, duration: 2 },
          { steps: 6, duration: 4, dotted: true },
          { steps: 4, duration: 4 },
          { steps: 3, duration: 8, dotted: true },
          { steps: 2, duration: 8 },
          { steps: 1, duration: 16 },
        ],
      };
    }
    return {
      beatGroupSteps: 3,
      customBoundaries: [0, 6, 12, 21],
      units: [
        { steps: 12, duration: 2 },
        { steps: 9, duration: 4, dotted: true },
        { steps: 6, duration: 4 },
        { steps: 3, duration: 8 },
        { steps: 1, duration: 16, tuplet: 3 },
      ],
    };
  }

  // 3/4, 4/4, and 5/4
  if (grid === '1/8') {
    return {
      beatGroupSteps: 2,
      units: [
        { steps: 8, duration: 1 },
        { steps: 6, duration: 2, dotted: true },
        { steps: 4, duration: 2 },
        { steps: 3, duration: 4, dotted: true },
        { steps: 2, duration: 4 },
        { steps: 1, duration: 8 },
      ],
    };
  }

  if (grid === '1/16') {
    return {
      beatGroupSteps: 4,
      units: [
        { steps: 16, duration: 1 },
        { steps: 12, duration: 2, dotted: true },
        { steps: 8, duration: 2 },
        { steps: 6, duration: 4, dotted: true },
        { steps: 4, duration: 4 },
        { steps: 3, duration: 8, dotted: true },
        { steps: 2, duration: 8 },
        { steps: 1, duration: 16 },
      ],
    };
  }

  // 3/4, 4/4, and 5/4 triplets: 3 eighth-note triplets per quarter beat
  return {
    beatGroupSteps: 3,
    units: [
      { steps: 12, duration: 1 },
      { steps: 9, duration: 2, dotted: true },
      { steps: 6, duration: 2 },
      { steps: 3, duration: 4 },
      { steps: 1, duration: 8, tuplet: 3 },
    ],
  };
}

/**
 * Decomposes a contiguous step span `[startStep, startStep + spanSteps)` into exact
 * standard musical rhythm units so every alphaTex measure sums to its exact time signature.
 */
function decomposeSpan(
  startStep: number,
  spanSteps: number,
  meter: MeterId,
  grid: TimingGrid,
): RhythmUnit[] {
  const { units, beatGroupSteps, customBoundaries } = getRhythmPalette(meter, grid);
  const out: RhythmUnit[] = [];
  let cursor = startStep;
  let remaining = spanSteps;

  while (remaining > 0) {
    let isOnBeat: boolean;
    let stepsToNextBeat: number;
    if (customBoundaries && customBoundaries.length >= 2) {
      isOnBeat = customBoundaries.includes(cursor);
      const nextBoundary = customBoundaries.find((b) => b > cursor);
      stepsToNextBeat =
        nextBoundary !== undefined ? Math.max(1, nextBoundary - cursor) : beatGroupSteps;
    } else {
      const posInBeat = cursor % beatGroupSteps;
      isOnBeat = posInBeat === 0;
      stepsToNextBeat = isOnBeat ? beatGroupSteps : beatGroupSteps - posInBeat;
    }

    let picked: RhythmUnit | null = null;
    for (const u of units) {
      if (u.steps > remaining) continue;
      // For triplet grids, non-tuplet units (>= beatGroupSteps) must start cleanly on beat boundary
      if (grid === 'triplets' && !u.tuplet && !isOnBeat) continue;
      // Avoid straddling a beat boundary with awkward off-beat large units unless on beat
      if (!isOnBeat && u.steps > stepsToNextBeat) continue;
      picked = u;
      break;
    }

    if (!picked) {
      picked = units[units.length - 1];
    }

    out.push(picked);
    cursor += picked.steps;
    remaining -= picked.steps;
  }

  return out;
}

function formatBeatProperties(unit: RhythmUnit, chordLabel?: string): string {
  const props: string[] = [];
  if (unit.dotted) props.push('d');
  if (unit.tuplet) props.push(`tu ${unit.tuplet}`);
  if (chordLabel) props.push(`ch "${escapeAlphaTexString(chordLabel)}"`);
  return props.length > 0 ? `{${props.join(' ')}}` : '';
}

function formatRestToken(unit: RhythmUnit, chordLabel?: string): string {
  return `r.${unit.duration}${formatBeatProperties(unit, chordLabel)}`;
}

function formatNoteArticulationSuffix(
  articulation: NoteArticulation | undefined,
  isTiedContinuation: boolean,
): string {
  if (isTiedContinuation || !articulation) return '';
  const parts: string[] = [];
  if (articulation.bendSemitones === 1 || articulation.bendSemitones === 2) {
    // alphaTex bend units are quarter-tones (2 = half-step, 4 = whole-step)
    const peak = articulation.bendSemitones * 2;
    parts.push(articulation.bendRelease ? `b (0 ${peak} 0)` : `b (0 ${peak})`);
  } else if (articulation.slideOut) {
    parts.push('sl');
  }
  return parts.length > 0 ? `{${parts.join(' ')}}` : '';
}

function formatNotesToken(
  notes: readonly DraftTabNote[],
  unit: RhythmUnit,
  forceAllTied: boolean,
  chordLabel?: string,
): string {
  const propSuffix = formatBeatProperties(unit, chordLabel);

  if (notes.length === 1) {
    const n = notes[0];
    const isTied = forceAllTied || Boolean(n.tieFromPrev);
    const head = isTied ? '-' : String(n.fret);
    const noteFx = formatNoteArticulationSuffix(n.articulation, isTied);
    return `${head}.${n.string}${noteFx}.${unit.duration}${propSuffix}`;
  }

  const inner = notes
    .map((n) => {
      const isTied = forceAllTied || Boolean(n.tieFromPrev);
      const head = isTied ? '-' : String(n.fret);
      const noteFx = formatNoteArticulationSuffix(n.articulation, isTied);
      return `${head}.${n.string}${noteFx}`;
    })
    .join(' ');

  return `(${inner}).${unit.duration}${propSuffix}`;
}

export const DEFAULT_ALPHATAB_MAX_TITLE_CHARS = 32;
export const MOBILE_ALPHATAB_MAX_TITLE_CHARS = 26;
export const DESKTOP_ALPHATAB_MAX_TITLE_CHARS = 42;

export interface EmitAlphaTexOptions {
  /** Max characters allowed in the emitted alphaTab `\title` header (default `32`). */
  maxTitleLength?: number;
}

/**
 * Clamps long clip filenames before emitting `\title "..."` into alphaTab so titles
 * never clip off the left/right edges of Desktop or Mobile notation canvases, while
 * keeping full source filenames intact for downloads and `Create new song` defaults.
 */
export function clampAlphaTabTitle(
  rawTitle: string,
  maxChars: number = DEFAULT_ALPHATAB_MAX_TITLE_CHARS,
): string {
  const clean = rawTitle.replace(/\r?\n/g, ' ').replace(/\s+/g, ' ').trim();
  if (!clean) return 'Transcribed Draft';
  if (!Number.isFinite(maxChars) || maxChars <= 0) return clean;
  const limit = Math.max(8, Math.trunc(maxChars));
  if (clean.length <= limit) return clean;

  const budget = Math.max(1, limit - 3);
  let slice = clean.slice(0, budget);

  // Prefer breaking cleanly on a space/separator inside the final 30% of the budget
  const minBreak = Math.floor(budget * 0.7);
  let lastSep = -1;
  for (let i = slice.length - 1; i >= minBreak; i -= 1) {
    const ch = slice[i];
    if (ch === ' ' || ch === '-' || ch === '_') {
      lastSep = i;
      break;
    }
  }
  if (lastSep >= minBreak) {
    slice = slice.slice(0, lastSep);
  }

  const trimmed = slice.replace(/[\s\-_]+$/g, '').trim() || clean.slice(0, budget).trim();
  return `${trimmed}...`;
}

function escapeAlphaTexString(raw: string): string {
  return raw.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\r?\n/g, ' ').trim();
}

const SHARP_PITCH_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'] as const;
const FLAT_PITCH_NAMES = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'] as const;

function midiToAlphaTexPitch(midiPitch: number, preferFlats: boolean): string {
  const rounded = Math.max(21, Math.min(108, Math.round(midiPitch)));
  const pc = ((rounded % 12) + 12) % 12;
  const oct = Math.floor(rounded / 12) - 1;
  const names = preferFlats ? FLAT_PITCH_NAMES : SHARP_PITCH_NAMES;
  return `${names[pc]}${oct}`;
}

function getDrumArticulationToken(note: DraftTabNote): string {
  const piece: DrumPieceId | undefined = note.drumPiece;
  switch (piece) {
    case 'kick':
      return '"Kick (Hit)"';
    case 'snare':
      return '"Snare (Hit)"';
    case 'hihat-open':
      return '"Hi-Hat (Open)"';
    case 'hihat-closed':
      return '"Hi-Hat (Closed)"';
    case 'ride':
      return '"Ride (Middle)"';
    case 'cymbal':
    case 'crash':
      return '"Crash High (Hit)"';
    case 'tom-floor':
      return '"Low Floor Tom (Hit)"';
    case 'tom-mid':
      return '"Mid Tom (Hit)"';
    case 'tom':
    case 'tom-high':
      return '"High Tom (Hit)"';
    default: {
      if (note.midiPitch === 35 || note.midiPitch === 36) return '"Kick (Hit)"';
      if (note.midiPitch === 38 || note.midiPitch === 40) return '"Snare (Hit)"';
      if (note.midiPitch === 46) return '"Hi-Hat (Open)"';
      if (note.midiPitch === 42 || note.midiPitch === 44) return '"Hi-Hat (Closed)"';
      if (note.midiPitch === 51 || note.midiPitch === 53) return '"Ride (Middle)"';
      if (note.midiPitch === 49 || note.midiPitch === 55 || note.midiPitch === 57) {
        return '"Crash High (Hit)"';
      }
      if (note.midiPitch === 41 || note.midiPitch === 43) return '"Low Floor Tom (Hit)"';
      if (note.midiPitch === 45 || note.midiPitch === 47) return '"Mid Tom (Hit)"';
      return '"High Tom (Hit)"';
    }
  }
}

function formatDrumSingleNoteToken(note: DraftTabNote): string {
  const base = getDrumArticulationToken(note);
  if (note.drumDynamics === 'ghost') return `${base}{g}`;
  if (note.drumDynamics === 'accent') return `${base}{ac}`;
  return base;
}

function formatVocalNotesToken(
  notes: readonly DraftTabNote[],
  unit: RhythmUnit,
  forceAllTied: boolean,
  preferFlats: boolean,
  chordLabel?: string,
): string {
  const propSuffix = formatBeatProperties(unit, chordLabel);
  const n = notes[0];
  const isTied = forceAllTied || Boolean(n.tieFromPrev);
  const pitch = midiToAlphaTexPitch(n.midiPitch, preferFlats);
  return isTied
    ? `${pitch}{t}.${unit.duration}${propSuffix}`
    : `${pitch}.${unit.duration}${propSuffix}`;
}

function formatPianoNotesToken(
  notes: readonly DraftTabNote[],
  unit: RhythmUnit,
  forceAllTied: boolean,
  preferFlats: boolean,
  chordLabel?: string,
): string {
  const propSuffix = formatBeatProperties(unit, chordLabel);
  if (notes.length === 1) {
    const n = notes[0];
    const isTied = forceAllTied || Boolean(n.tieFromPrev);
    const pitch = midiToAlphaTexPitch(n.midiPitch, preferFlats);
    return isTied
      ? `${pitch}{t}.${unit.duration}${propSuffix}`
      : `${pitch}.${unit.duration}${propSuffix}`;
  }
  const inner = notes
    .map((n) => {
      const isTied = forceAllTied || Boolean(n.tieFromPrev);
      const pitch = midiToAlphaTexPitch(n.midiPitch, preferFlats);
      return isTied ? `${pitch}{t}` : pitch;
    })
    .join(' ');
  return `(${inner}).${unit.duration}${propSuffix}`;
}

function formatDrumNotesToken(
  notes: readonly DraftTabNote[],
  unit: RhythmUnit,
): string {
  const propSuffix = formatBeatProperties(unit);
  if (notes.length === 1) {
    return `${formatDrumSingleNoteToken(notes[0])}.${unit.duration}${propSuffix}`;
  }
  const inner = notes.map((n) => formatDrumSingleNoteToken(n)).join(' ');
  return `(${inner}).${unit.duration}${propSuffix}`;
}

function emitBarBody(
  bar: DraftTabBar,
  meter: MeterId,
  showChords: boolean,
  notationKind: 'fretted' | 'piano' | 'vocals' | 'drums' = 'fretted',
  preferFlats = false,
): string {
  const tokens: string[] = [];
  let cursor = 0;

  // Pending chord marks ordered by step for this bar
  const pendingChords =
    notationKind !== 'drums' && showChords && bar.chords && bar.chords.length > 0
      ? [...bar.chords].sort((a, b) => a.step - b.step)
      : [];
  let chordIdx = 0;

  const consumeChordAt = (step: number): string | undefined => {
    let picked: string | undefined;
    while (chordIdx < pendingChords.length && pendingChords[chordIdx].step <= step) {
      picked = pendingChords[chordIdx].label;
      chordIdx += 1;
    }
    return picked;
  };

  const emitRestRange = (fromStep: number, toStep: number) => {
    let cur = fromStep;
    while (cur < toStep) {
      const chordHere = consumeChordAt(cur);
      const nextChordStep =
        chordIdx < pendingChords.length && pendingChords[chordIdx].step < toStep
          ? pendingChords[chordIdx].step
          : toStep;
      const segEnd = Math.max(cur + 1, nextChordStep);
      const restUnits = decomposeSpan(cur, segEnd - cur, meter, bar.grid);
      for (let i = 0; i < restUnits.length; i += 1) {
        tokens.push(formatRestToken(restUnits[i], i === 0 ? chordHere : undefined));
      }
      cur = segEnd;
    }
  };

  for (const ev of bar.events) {
    if (ev.step > cursor) {
      emitRestRange(cursor, ev.step);
      cursor = ev.step;
    }

    const dur = Math.min(ev.durationSteps, bar.stepsPerBar - cursor);
    if (dur <= 0 || ev.notes.length === 0) continue;

    const noteUnits = decomposeSpan(cursor, dur, meter, bar.grid);
    let unitStep = cursor;
    for (let i = 0; i < noteUnits.length; i += 1) {
      const chordHere = consumeChordAt(unitStep);
      if (notationKind === 'drums') {
        // Drum hits never tie across sub-units: emit hit on first unit and rests for any tail
        tokens.push(i === 0 ? formatDrumNotesToken(ev.notes, noteUnits[i]) : formatRestToken(noteUnits[i]));
      } else if (notationKind === 'piano') {
        tokens.push(formatPianoNotesToken(ev.notes, noteUnits[i], i > 0, preferFlats, chordHere));
      } else if (notationKind === 'vocals') {
        tokens.push(formatVocalNotesToken(ev.notes, noteUnits[i], i > 0, preferFlats, chordHere));
      } else {
        // First sub-unit respects note-level `tieFromPrev`; subsequent sub-units are tied continuations
        tokens.push(formatNotesToken(ev.notes, noteUnits[i], i > 0, chordHere));
      }
      unitStep += noteUnits[i].steps;
    }
    cursor += dur;
  }

  if (cursor < bar.stepsPerBar) {
    emitRestRange(cursor, bar.stepsPerBar);
  }

  return tokens.join(' ');
}

interface VoiceSpan {
  note: DraftTabNote;
  startStep: number;
  endStep: number;
  ringEndStep: number;
  tieFromPrevBar: boolean;
  tieToNextBar: boolean;
}

function extractLogicalVoiceSpans(bar: DraftTabBar): {
  spans: VoiceSpan[];
  hasIntraBarTies: boolean;
} {
  const sorted = [...bar.events].sort((a, b) => a.step - b.step);
  const spans: VoiceSpan[] = [];
  const activeByString = new Map<number, VoiceSpan>();
  let hasIntraBarTies = false;

  for (const ev of sorted) {
    const segStart = Math.max(0, Math.min(bar.stepsPerBar - 1, Math.trunc(ev.step)));
    const segDur = Math.max(1, Math.min(bar.stepsPerBar - segStart, Math.trunc(ev.durationSteps)));
    const segEnd = segStart + segDur;
    const nextActive = new Map<number, VoiceSpan>();

    for (const note of ev.notes) {
      const prev = note.tieFromPrev ? activeByString.get(note.string) : undefined;
      if (
        prev &&
        prev.endStep === segStart &&
        prev.note.midiPitch === note.midiPitch &&
        prev.note.fret === note.fret
      ) {
        hasIntraBarTies = true;
        prev.endStep = segEnd;
        prev.ringEndStep = Math.max(prev.ringEndStep, segEnd);
        if (note.tieToNext) {
          if (segEnd === bar.stepsPerBar) {
            prev.tieToNextBar = true;
          } else {
            nextActive.set(note.string, prev);
          }
        } else {
          prev.tieToNextBar = false;
        }
        continue;
      }

      const ringEnd = Math.min(
        bar.stepsPerBar,
        Math.max(segEnd, note.ringEndStep ?? segEnd),
      );
      const span: VoiceSpan = {
        note,
        startStep: segStart,
        endStep: segEnd,
        ringEndStep: ringEnd,
        tieFromPrevBar: Boolean(note.tieFromPrev && segStart === 0),
        tieToNextBar: Boolean(note.tieToNext && segEnd === bar.stepsPerBar),
      };
      spans.push(span);
      if (note.tieToNext && segEnd < bar.stepsPerBar) {
        hasIntraBarTies = true;
        nextActive.set(note.string, span);
      }
    }

    activeByString.clear();
    for (const [s, sp] of nextActive.entries()) {
      activeByString.set(s, sp);
    }
  }

  return { spans, hasIntraBarTies };
}

function serializeVoiceSpansToBar(
  bar: DraftTabBar,
  spans: readonly VoiceSpan[],
  preserveOverlaps: boolean,
  includeChords: boolean,
): DraftTabBar {
  const chordProp =
    includeChords && bar.chords && bar.chords.length > 0
      ? { chords: bar.chords.map((c) => ({ ...c })) }
      : {};
  if (spans.length === 0) {
    return {
      barIndex: bar.barIndex,
      grid: bar.grid,
      stepsPerBar: bar.stepsPerBar,
      events: [],
      ...chordProp,
    };
  }

  if (!preserveOverlaps) {
    // Group by onset step and trim cleanly at next onset in THIS voice (zero intra-voice tie spam)
    const byStep = new Map<number, VoiceSpan[]>();
    for (const sp of spans) {
      const list = byStep.get(sp.startStep) ?? [];
      list.push(sp);
      byStep.set(sp.startStep, list);
    }
    const orderedSteps = Array.from(byStep.keys()).sort((a, b) => a - b);
    const events: DraftTabEvent[] = [];

    for (let k = 0; k < orderedSteps.length; k += 1) {
      const step = orderedSteps[k];
      const nextStep = k + 1 < orderedSteps.length ? orderedSteps[k + 1] : bar.stepsPerBar;
      const capEnd = Math.min(nextStep, bar.stepsPerBar);
      if (capEnd <= step) continue;

      const group = byStep.get(step)!;
      let maxEnd = step + 1;
      for (const sp of group) {
        const clamped = Math.min(capEnd, Math.max(step + 1, sp.ringEndStep));
        if (clamped > maxEnd) maxEnd = clamped;
      }

      const seenStrings = new Set<number>();
      const notes: DraftTabNote[] = [];
      for (const sp of group) {
        if (seenStrings.has(sp.note.string)) continue;
        seenStrings.add(sp.note.string);
        notes.push({
          ...sp.note,
          tieFromPrev: sp.tieFromPrevBar && step === 0 ? true : undefined,
          tieToNext: sp.tieToNextBar && maxEnd === bar.stepsPerBar ? true : undefined,
        });
      }
      notes.sort((a, b) => a.midiPitch - b.midiPitch || b.string - a.string);

      events.push({
        id: `b${bar.barIndex}-v-e${events.length}`,
        step,
        durationSteps: Math.max(1, maxEnd - step),
        notes,
      });
    }

    return {
      barIndex: bar.barIndex,
      grid: bar.grid,
      stepsPerBar: bar.stepsPerBar,
      events,
      ...chordProp,
    };
  }

  // Overlap-preserving voice serialization (Let notes ring mode)
  const boundarySet = new Set<number>();
  for (const sp of spans) {
    boundarySet.add(sp.startStep);
    boundarySet.add(sp.endStep);
  }
  const boundaries = Array.from(boundarySet).sort((a, b) => a - b);
  const events: DraftTabEvent[] = [];

  for (let i = 0; i < boundaries.length - 1; i += 1) {
    const segStart = boundaries[i];
    const segEnd = boundaries[i + 1];
    if (segEnd <= segStart) continue;

    const seenStrings = new Set<number>();
    const segNotes: DraftTabNote[] = [];
    for (const sp of spans) {
      if (sp.startStep <= segStart && sp.endStep >= segEnd) {
        if (seenStrings.has(sp.note.string)) continue;
        seenStrings.add(sp.note.string);
        const isCont = sp.startStep < segStart;
        const contAfter = sp.endStep > segEnd;
        const tieFromPrev = isCont || (segStart === 0 && sp.tieFromPrevBar);
        const tieToNext = contAfter || (segEnd === bar.stepsPerBar && sp.tieToNextBar);
        segNotes.push({
          ...sp.note,
          id: isCont ? `${sp.note.id}__t${segStart}` : sp.note.id,
          ...(tieFromPrev ? { tieFromPrev: true } : { tieFromPrev: undefined }),
          ...(tieToNext ? { tieToNext: true } : { tieToNext: undefined }),
          ...(isCont ? { articulation: undefined } : {}),
        });
      }
    }

    if (segNotes.length === 0) continue;
    segNotes.sort((a, b) => a.midiPitch - b.midiPitch || b.string - a.string);
    events.push({
      id: `b${bar.barIndex}-v-e${events.length}`,
      step: segStart,
      durationSteps: segEnd - segStart,
      notes: segNotes,
    });
  }

  return {
    barIndex: bar.barIndex,
    grid: bar.grid,
    stepsPerBar: bar.stepsPerBar,
    events,
    ...chordProp,
  };
}

function isSimultaneousDistinctOverlap(a: VoiceSpan, b: VoiceSpan): boolean {
  const aEnd = Math.max(a.endStep, a.ringEndStep);
  const bEnd = Math.max(b.endStep, b.ringEndStep);
  const overlapStart = Math.max(a.startStep, b.startStep);
  const overlapEnd = Math.min(aEnd, bEnd);
  if (overlapEnd <= overlapStart) return false;
  return a.startStep !== b.startStep || aEnd !== bEnd;
}

function clearBarStartTieForStrings(
  bar: DraftTabBar,
  stringsToClear: ReadonlySet<number>,
): DraftTabBar {
  if (stringsToClear.size === 0 || bar.events.length === 0) return bar;
  let changed = false;
  const events = bar.events.map((ev) => {
    if (ev.step !== 0) return ev;
    let evChanged = false;
    const notes = ev.notes.map((n) => {
      if (n.tieFromPrev && stringsToClear.has(n.string)) {
        evChanged = true;
        return { ...n, tieFromPrev: undefined };
      }
      return n;
    });
    if (!evChanged) return ev;
    changed = true;
    return { ...ev, notes };
  });
  return changed ? { ...bar, events } : bar;
}

function clearBarEndTieForStrings(
  bar: DraftTabBar,
  stringsToClear: ReadonlySet<number>,
): DraftTabBar {
  if (stringsToClear.size === 0 || bar.events.length === 0) return bar;
  let changed = false;
  const events = bar.events.map((ev) => {
    if (ev.step + ev.durationSteps < bar.stepsPerBar) return ev;
    let evChanged = false;
    const notes = ev.notes.map((n) => {
      if (n.tieToNext && stringsToClear.has(n.string)) {
        evChanged = true;
        return { ...n, tieToNext: undefined };
      }
      return n;
    });
    if (!evChanged) return ev;
    changed = true;
    return { ...ev, notes };
  });
  return changed ? { ...bar, events } : bar;
}

/**
 * Emit-time 2-voice splitter for guitar:
 * Splits a bar into Voice 1 (upper/solo notes + chords) and Voice 2 (overlapping bass)
 * strictly when simultaneous distinct overlapping note durations actually exist in that bar.
 * Solo notes, non-overlapping beats, block chords, and tied-only slots with no simultaneous
 * upper-voice note remain in Voice 1; unsplit bars emit `null` (empty Voice 2 bar `|`)
 * so secondary-voice rests never collide with Voice 1 notes.
 */
function buildTwoVoiceGuitarBars(
  bars: readonly DraftTabBar[],
): { voice1Bars: DraftTabBar[]; voice2Bars: Array<DraftTabBar | null> } | null {
  const analyzed = bars.map((bar) => ({
    bar,
    ...extractLogicalVoiceSpans(bar),
  }));

  // Per-bar voice routing: only bass spans that overlap a treble span with distinct
  // onset/duration move to Voice 2. Everything else stays in Voice 1.
  const perBarPlan = analyzed.map(({ bar, spans, hasIntraBarTies }) => {
    const trebleSpans = spans.filter((sp) => sp.note.string <= 3);
    const bassSpans = spans.filter((sp) => sp.note.string >= 4);
    if (trebleSpans.length === 0 || bassSpans.length === 0) {
      return {
        bar,
        hasIntraBarTies,
        split: false,
        v1Spans: spans,
        v2Spans: [] as VoiceSpan[],
      };
    }

    const v2Spans = bassSpans.filter((b) =>
      trebleSpans.some((tr) => isSimultaneousDistinctOverlap(b, tr)),
    );
    if (v2Spans.length === 0) {
      return {
        bar,
        hasIntraBarTies,
        split: false,
        v1Spans: spans,
        v2Spans: [] as VoiceSpan[],
      };
    }

    const v2Set = new Set(v2Spans);
    const v1Spans = spans.filter((sp) => !v2Set.has(sp));
    return {
      bar,
      hasIntraBarTies,
      split: true,
      v1Spans,
      v2Spans,
    };
  });

  if (!perBarPlan.some((p) => p.split)) {
    return null;
  }

  // Prevent orphan cross-bar ties whenever a tied string transitions between Voice 1 and Voice 2
  const clearEndStrings = perBarPlan.map(() => new Set<number>());
  const clearStartStrings = perBarPlan.map(() => new Set<number>());

  for (let i = 0; i < perBarPlan.length - 1; i += 1) {
    const curr = perBarPlan[i];
    const next = perBarPlan[i + 1];

    const currEndVoiceByString = new Map<number, 1 | 2>();
    for (const sp of curr.v1Spans) {
      if (sp.tieToNextBar) currEndVoiceByString.set(sp.note.string, 1);
    }
    for (const sp of curr.v2Spans) {
      if (sp.tieToNextBar) currEndVoiceByString.set(sp.note.string, 2);
    }

    for (const sp of next.v1Spans) {
      if (!sp.tieFromPrevBar) continue;
      const prevVoice = currEndVoiceByString.get(sp.note.string);
      if (prevVoice === 2) {
        sp.tieFromPrevBar = false;
        clearStartStrings[i + 1].add(sp.note.string);
        for (const prevSp of curr.v2Spans) {
          if (prevSp.note.string === sp.note.string && prevSp.tieToNextBar) {
            prevSp.tieToNextBar = false;
          }
        }
        clearEndStrings[i].add(sp.note.string);
      }
    }

    for (const sp of next.v2Spans) {
      if (!sp.tieFromPrevBar) continue;
      const prevVoice = currEndVoiceByString.get(sp.note.string);
      if (prevVoice !== 2) {
        sp.tieFromPrevBar = false;
        clearStartStrings[i + 1].add(sp.note.string);
        if (prevVoice === 1) {
          for (const prevSp of curr.v1Spans) {
            if (prevSp.note.string === sp.note.string && prevSp.tieToNextBar) {
              prevSp.tieToNextBar = false;
            }
          }
          clearEndStrings[i].add(sp.note.string);
        }
      }
    }
  }

  const voice1Bars: DraftTabBar[] = [];
  const voice2Bars: Array<DraftTabBar | null> = [];

  for (let i = 0; i < perBarPlan.length; i += 1) {
    const plan = perBarPlan[i];
    if (!plan.split) {
      let cleanBar = clearBarStartTieForStrings(plan.bar, clearStartStrings[i]);
      cleanBar = clearBarEndTieForStrings(cleanBar, clearEndStrings[i]);
      voice1Bars.push(cleanBar);
      voice2Bars.push(null);
      continue;
    }

    voice1Bars.push(serializeVoiceSpansToBar(plan.bar, plan.v1Spans, plan.hasIntraBarTies, true));
    voice2Bars.push(serializeVoiceSpansToBar(plan.bar, plan.v2Spans, plan.hasIntraBarTies, false));
  }

  return { voice1Bars, voice2Bars };
}

/**
 * Deterministic `@coderline/alphatab@1.9.0`-valid alphaTex emitter.
 * Produces valid tuning, capo, tempo, time signature, measures, rests,
 * polyphonic chords, dotted values, tuplets, ties, bends/slides, and optional
 * emit-time 2-voice `\voice` fingerstyle separation ready for live alphaTab
 * engraving and `Gp7Exporter`.
 */
function getAlphaTexTrackLabel(instrument: TranscribeInstrument): string {
  switch (instrument) {
    case 'guitar-7':
      return 'Guitar (7)';
    case 'bass-4':
      return 'Bass';
    case 'bass-5':
      return 'Bass (5)';
    case 'ukulele':
      return 'Ukulele';
    case 'drums':
      return 'Drums';
    case 'vocals':
      return 'Vocals';
    case 'piano':
      return 'Piano';
    case 'guitar-6':
    default:
      return 'Guitar';
  }
}

function getAlphaTexGmInstrument(instrument: TranscribeInstrument): number {
  if (isBassInstrument(instrument)) return 33; // Electric Bass (finger)
  if (instrument === 'ukulele') return 24; // Acoustic Guitar (nylon)
  if (instrument === 'piano') return 0; // Acoustic Grand Piano
  if (instrument === 'vocals') return 52; // Choir Aahs
  return 25; // Acoustic Guitar (steel)
}

export function emitAlphaTex(
  doc: DraftTabDocument,
  options: EmitAlphaTexOptions = {},
): string {
  const clampedTitle = clampAlphaTabTitle(
    doc.title || 'Transcribed Draft',
    options.maxTitleLength ?? DEFAULT_ALPHATAB_MAX_TITLE_CHARS,
  );
  const safeTitle = escapeAlphaTexString(clampedTitle);
  const trackLabel = getAlphaTexTrackLabel(doc.instrument);
  const { numerator, denominator } = getMeterParts(doc.meter);
  const safeBpm = Math.max(30, Math.min(300, Math.round(doc.bpm)));

  const buildEmptyFullBarRest = () => {
    switch (doc.meter) {
      case '5/4':
        return 'r.1 r.4';
      case '7/8':
        return 'r.2 r.4{d}';
      case '12/8':
        return 'r.2{d} r.2{d}';
      case '6/8':
      case '3/4':
        return 'r.2{d}';
      case '4/4':
      default:
        return 'r.1';
    }
  };

  /**
   * Formats a bar-level dynamic tempo change using parenthesized `\\tempo (<bpm>) ` syntax
   * so alphaTab 1.9 never consumes a following quoted drum articulation string as a tempo label.
   */
  const formatBarTempoPrefix = (bar: DraftTabBar | undefined, barIdx: number): string => {
    if (barIdx === 0 || !bar || typeof bar.tempoBpm !== 'number' || !Number.isFinite(bar.tempoBpm)) {
      return '';
    }
    const clamped = Math.max(30, Math.min(300, Math.round(bar.tempoBpm)));
    return `\\tempo (${clamped}) `;
  };

  // Dedicated Piano Grand Staff emitter (2 staves: Treble G2 Right Hand + Bass F4 Left Hand,
  // `\instrument 0`, `\tuning none`, equal bar counts, verified lossless Gp7Exporter round-trip)
  if (doc.instrument === 'piano') {
    const ksToken = doc.keySignatureAlphaTex?.trim() || '';
    const rhFirstBarPrefix = ksToken
      ? `\\ts (${numerator} ${denominator}) \\ks ${ksToken} \\clef G2 `
      : `\\ts (${numerator} ${denominator}) \\clef G2 `;
    const lhFirstBarPrefix = ksToken
      ? `\\ts (${numerator} ${denominator}) \\ks ${ksToken} `
      : `\\ts (${numerator} ${denominator}) `;
    const emptyBarRest = buildEmptyFullBarRest();
    const rhBars = doc.bars;
    const lhBars = doc.bassStaffBars ?? [];
    const barCount = Math.max(rhBars.length, lhBars.length);
    const showChords = doc.showChords !== false;
    const preferFlats = Boolean(doc.preferFlats);

    const lines: string[] = [
      `\\title "${safeTitle}"`,
      `\\tempo ${safeBpm}`,
      `\\track "${trackLabel}"`,
      '\\staff {score}',
      `\\instrument ${getAlphaTexGmInstrument('piano')}`,
      '\\tuning none',
    ];

    if (barCount === 0) {
      lines.push(`${rhFirstBarPrefix}${emptyBarRest} |`);
      lines.push('\\staff {score}');
      lines.push('\\clef F4');
      lines.push(`${lhFirstBarPrefix}${emptyBarRest} |`);
      return lines.join('\n');
    }

    for (let i = 0; i < barCount; i += 1) {
      const bar = rhBars[i];
      const body = bar
        ? emitBarBody(bar, doc.meter, showChords, 'piano', preferFlats)
        : emptyBarRest;
      const prefix = i === 0 ? rhFirstBarPrefix : formatBarTempoPrefix(bar, i);
      lines.push(`${prefix}${body} |`);
    }

    lines.push('\\staff {score}');
    lines.push('\\clef F4');
    for (let i = 0; i < barCount; i += 1) {
      const bar = lhBars[i];
      const body = bar ? emitBarBody(bar, doc.meter, false, 'piano', preferFlats) : emptyBarRest;
      const prefix = i === 0 ? lhFirstBarPrefix : '';
      lines.push(`${prefix}${body} |`);
    }

    return lines.join('\n');
  }

  // Dedicated Drum Staff emitter (`\instrument percussion` + `\clef neutral`, verified lossless Gp7Exporter round-trip)
  if (doc.instrument === 'drums') {
    const firstBarPrefix = `\\ts (${numerator} ${denominator}) \\clef neutral `;
    const lines: string[] = [
      `\\title "${safeTitle}"`,
      `\\tempo ${safeBpm}`,
      `\\track "${trackLabel}"`,
      '\\staff {score}',
      '\\instrument percussion',
      '\\articulation defaults',
    ];
    if (doc.bars.length === 0) {
      lines.push(`${firstBarPrefix}${buildEmptyFullBarRest()} |`);
      return lines.join('\n');
    }
    for (let i = 0; i < doc.bars.length; i += 1) {
      const bar = doc.bars[i];
      const body = emitBarBody(bar, doc.meter, false, 'drums', false);
      const prefix = i === 0 ? firstBarPrefix : formatBarTempoPrefix(bar, i);
      lines.push(`${prefix}${body} |`);
    }
    return lines.join('\n');
  }

  // Dedicated Vocal Staff emitter (`Treble` / `Treble 8vb`, `\ks` key signature, chords)
  if (doc.instrument === 'vocals') {
    const ksToken = doc.keySignatureAlphaTex?.trim() || '';
    const clefTokens = doc.vocalClef === 'treble-8vb' ? '\\clef G2 \\ottava 8vb' : '\\clef G2';
    const firstBarPrefix = ksToken
      ? `\\ts (${numerator} ${denominator}) \\ks ${ksToken} ${clefTokens} `
      : `\\ts (${numerator} ${denominator}) ${clefTokens} `;
    const lines: string[] = [
      `\\title "${safeTitle}"`,
      `\\tempo ${safeBpm}`,
      `\\track "${trackLabel}"`,
      '\\staff {score}',
      `\\instrument ${getAlphaTexGmInstrument('vocals')}`,
      '\\tuning none',
    ];
    if (doc.bars.length === 0) {
      lines.push(`${firstBarPrefix}${buildEmptyFullBarRest()} |`);
      return lines.join('\n');
    }
    const showChords = doc.showChords !== false;
    const preferFlats = Boolean(doc.preferFlats);
    for (let i = 0; i < doc.bars.length; i += 1) {
      const bar = doc.bars[i];
      const body = emitBarBody(bar, doc.meter, showChords, 'vocals', preferFlats);
      const prefix = i === 0 ? firstBarPrefix : formatBarTempoPrefix(bar, i);
      lines.push(`${prefix}${body} |`);
    }
    return lines.join('\n');
  }

  const gmInstrument = getAlphaTexGmInstrument(doc.instrument);
  const ksToken = doc.keySignatureAlphaTex?.trim() || '';
  const firstBarPrefix = ksToken
    ? `\\ts (${numerator} ${denominator}) \\ks ${ksToken} `
    : `\\ts (${numerator} ${denominator}) `;

  const lines: string[] = [
    `\\title "${safeTitle}"`,
    `\\tempo ${safeBpm}`,
    `\\track "${trackLabel}"`,
    '\\staff {score tabs}',
    `\\instrument ${gmInstrument}`,
    `\\tuning (${doc.stringNotesHighToLow.join(' ')})`,
  ];

  if (doc.capo > 0 && supportsCapo(doc.instrument)) {
    lines.push(`\\capo ${doc.capo}`);
  }

  if (doc.bars.length === 0) {
    lines.push(`${firstBarPrefix}${buildEmptyFullBarRest()} |`);
    return lines.join('\n');
  }

  const showChords = doc.showChords !== false;
  const twoVoiceSplit =
    isGuitarInstrument(doc.instrument) && doc.twoVoiceGuitar !== false
      ? buildTwoVoiceGuitarBars(doc.bars)
      : null;

  if (twoVoiceSplit) {
    // Suppress colliding rest glyphs on TAB-only staves while keeping Standard-staff rests intact
    lines.push('\\staffDisplay tabs { restsVisibility false }');
    lines.push('\\voice');
    for (let i = 0; i < twoVoiceSplit.voice1Bars.length; i += 1) {
      const bar = twoVoiceSplit.voice1Bars[i];
      const body = emitBarBody(bar, doc.meter, showChords, 'fretted');
      const prefix = i === 0 ? firstBarPrefix : formatBarTempoPrefix(doc.bars[i], i);
      lines.push(`${prefix}${body} |`);
    }
    lines.push('\\voice');
    for (let i = 0; i < twoVoiceSplit.voice2Bars.length; i += 1) {
      const bar = twoVoiceSplit.voice2Bars[i];
      if (!bar) {
        lines.push('|');
      } else {
        const body = emitBarBody(bar, doc.meter, false, 'fretted');
        lines.push(`${body} |`);
      }
    }
    return lines.join('\n');
  }

  for (let i = 0; i < doc.bars.length; i += 1) {
    const bar = doc.bars[i];
    const body = emitBarBody(bar, doc.meter, showChords, 'fretted');
    const prefix = i === 0 ? firstBarPrefix : formatBarTempoPrefix(bar, i);
    lines.push(`${prefix}${body} |`);
  }

  return lines.join('\n');
}
