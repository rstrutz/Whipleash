import {
  getMeterParts,
  type DraftTabBar,
  type DraftTabDocument,
  type DraftTabNote,
  type MeterId,
} from './draftDocument';
import type { TimingGrid } from './prefs';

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
} {
  if (meter === '6/8') {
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
    // 6/8 triplets: 18 sixteenth-note triplets per bar (3 per eighth)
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

  // 4/4 and 3/4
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

  // 4/4 or 3/4 triplets: 3 eighth-note triplets per quarter beat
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
  const { units, beatGroupSteps } = getRhythmPalette(meter, grid);
  const out: RhythmUnit[] = [];
  let cursor = startStep;
  let remaining = spanSteps;

  while (remaining > 0) {
    const posInBeat = cursor % beatGroupSteps;
    const isOnBeat = posInBeat === 0;
    const stepsToNextBeat = isOnBeat ? beatGroupSteps : beatGroupSteps - posInBeat;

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

function formatNotesToken(
  notes: readonly DraftTabNote[],
  unit: RhythmUnit,
  forceAllTied: boolean,
  chordLabel?: string,
): string {
  const propSuffix = formatBeatProperties(unit, chordLabel);

  if (notes.length === 1) {
    const n = notes[0];
    const head = forceAllTied || n.tieFromPrev ? '-' : String(n.fret);
    return `${head}.${n.string}.${unit.duration}${propSuffix}`;
  }

  const inner = notes
    .map((n) => {
      const head = forceAllTied || n.tieFromPrev ? '-' : String(n.fret);
      return `${head}.${n.string}`;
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

function emitBarBody(bar: DraftTabBar, meter: MeterId, showChords: boolean): string {
  const tokens: string[] = [];
  let cursor = 0;

  // Pending chord marks ordered by step for this bar
  const pendingChords =
    showChords && bar.chords && bar.chords.length > 0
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
      // First sub-unit respects note-level `tieFromPrev`; subsequent sub-units are tied continuations
      tokens.push(formatNotesToken(ev.notes, noteUnits[i], i > 0, chordHere));
      unitStep += noteUnits[i].steps;
    }
    cursor += dur;
  }

  if (cursor < bar.stepsPerBar) {
    emitRestRange(cursor, bar.stepsPerBar);
  }

  return tokens.join(' ');
}

/**
 * Deterministic `@coderline/alphatab@1.9.0`-valid alphaTex emitter.
 * Produces valid tuning, capo, tempo, time signature, measures, rests,
 * polyphonic chords, dotted values, tuplets, and ties ready for live alphaTab
 * engraving and `Gp7Exporter`.
 */
export function emitAlphaTex(
  doc: DraftTabDocument,
  options: EmitAlphaTexOptions = {},
): string {
  const clampedTitle = clampAlphaTabTitle(
    doc.title || 'Transcribed Draft',
    options.maxTitleLength ?? DEFAULT_ALPHATAB_MAX_TITLE_CHARS,
  );
  const safeTitle = escapeAlphaTexString(clampedTitle);
  const trackLabel = doc.instrument === 'bass-4' ? 'Bass' : 'Guitar';
  // General MIDI program: 25 = Acoustic Guitar (steel), 33 = Electric Bass (finger)
  const gmInstrument = doc.instrument === 'bass-4' ? 33 : 25;
  const { numerator, denominator } = getMeterParts(doc.meter);

  const lines: string[] = [
    `\\title "${safeTitle}"`,
    `\\tempo ${Math.max(30, Math.min(300, Math.round(doc.bpm)))}`,
    `\\track "${trackLabel}"`,
    '\\staff {score tabs}',
    `\\instrument ${gmInstrument}`,
    `\\tuning (${doc.stringNotesHighToLow.join(' ')})`,
  ];

  if (doc.capo > 0 && doc.instrument === 'guitar-6') {
    lines.push(`\\capo ${doc.capo}`);
  }

  if (doc.bars.length === 0) {
    const emptyRestUnits = decomposeSpan(0, 1, doc.meter, doc.timingGrid);
    const fullBarRest = decomposeSpan(
      0,
      doc.meter === '6/8' ? 6 : doc.meter === '3/4' ? 6 : 8,
      doc.meter,
      '1/8',
    )
      .map((u) => formatRestToken(u))
      .join(' ');
    lines.push(`\\ts (${numerator} ${denominator}) ${fullBarRest || formatRestToken(emptyRestUnits[0])} |`);
    return lines.join('\n');
  }

  const showChords = doc.showChords !== false;
  for (let i = 0; i < doc.bars.length; i += 1) {
    const bar = doc.bars[i];
    const body = emitBarBody(bar, doc.meter, showChords);
    const prefix = i === 0 ? `\\ts (${numerator} ${denominator}) ` : '';
    lines.push(`${prefix}${body} |`);
  }

  return lines.join('\n');
}
