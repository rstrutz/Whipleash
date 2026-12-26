import type { DraftTabBar, DraftTabDocument, DraftTabEvent } from './draftDocument';
import { supportsCapo, type TranscribeInstrument } from './tunings';

export interface EmitAsciiTabOptions {
  /** Number of bars per horizontal system line (default auto: 4 for 1/8, 2 for 1/16 or triplets). */
  barsPerLine?: number;
  /** Include the compact 1-line instrument/tuning/tempo header (default true). */
  includeHeader?: boolean;
}

interface RenderedBarColumns {
  rows: string[];
  /** Character offset inside `rows[s]` where each grid `step` begins. */
  stepOffsets: number[];
}

function renderBarColumns(bar: DraftTabBar, stringCount: number): RenderedBarColumns {
  const rowStrings = Array.from({ length: stringCount }, () => '-');
  const stepOffsets: number[] = [];

  const eventByStep = new Map<number, DraftTabEvent>();
  for (const ev of bar.events) {
    eventByStep.set(ev.step, ev);
  }

  for (let step = 0; step < bar.stepsPerBar; step += 1) {
    stepOffsets.push(rowStrings[0].length);
    const ev = eventByStep.get(step);
    if (!ev || ev.notes.length === 0) {
      for (let s = 0; s < stringCount; s += 1) {
        rowStrings[s] += '--';
      }
      continue;
    }

    // Build per-string token at this step (render fresh fret digits + bends/slides; tied continuations stay dashes)
    const tokens = new Array<string>(stringCount).fill('');
    let maxTokenLen = 1;
    for (const note of ev.notes) {
      const sIdx = note.string - 1;
      if (sIdx < 0 || sIdx >= stringCount) continue;
      if (note.tieFromPrev) continue;
      let tok = String(note.fret);
      if (note.articulation?.bendSemitones === 1 || note.articulation?.bendSemitones === 2) {
        const targetFret = note.fret + note.articulation.bendSemitones;
        tok = note.articulation.bendRelease
          ? `${note.fret}b${targetFret}r${note.fret}`
          : `${note.fret}b${targetFret}`;
      } else if (note.articulation?.slideOut === 'up') {
        tok = `${note.fret}/`;
      } else if (note.articulation?.slideOut === 'down') {
        tok = `${note.fret}\\`;
      }
      tokens[sIdx] = tok;
      if (tok.length > maxTokenLen) {
        maxTokenLen = tok.length;
      }
    }

    const colWidth = maxTokenLen + 1;
    for (let s = 0; s < stringCount; s += 1) {
      const tok = tokens[s];
      if (tok.length > 0) {
        rowStrings[s] += tok + '-'.repeat(colWidth - tok.length);
      } else {
        rowStrings[s] += '-'.repeat(colWidth);
      }
    }
  }

  return { rows: rowStrings, stepOffsets };
}

function buildAlignedChordLine(placements: ReadonlyArray<{ col: number; label: string }>): string {
  let line = '';
  for (const { col, label } of placements) {
    const startCol = Math.max(col, line.length > 0 ? line.length + 1 : 0);
    if (startCol > line.length) {
      line += ' '.repeat(startCol - line.length);
    }
    line += label;
  }
  return line;
}

/**
 * Deterministic plain-text ASCII Tab emitter for 6-String Guitar and 4-String Bass.
 * Produces cleanly aligned bars with right-padded tuning labels and optional chord symbol
 * headers above each system line ready for live Text preview and Whipleash `Tab` blocks.
 */
function getDrumHitSymbol(note: DraftTabEvent['notes'][number]): string {
  switch (note.drumPiece) {
    case 'cymbal':
    case 'crash':
      return 'X';
    case 'ride':
      return 'x';
    case 'hihat-closed':
      return 'x';
    case 'hihat-open':
      return 'o';
    case 'snare':
      return note.drumDynamics === 'ghost' ? 'g' : note.drumDynamics === 'accent' ? 'O' : 'o';
    case 'tom-high':
      return 'h';
    case 'tom-mid':
      return 'm';
    case 'tom-floor':
      return 'f';
    case 'tom':
    case 'kick':
      return 'o';
    default: {
      if (note.string === 1) return note.midiPitch === 51 || note.midiPitch === 53 ? 'x' : 'X';
      if (note.string === 2) return note.midiPitch === 46 ? 'o' : 'x';
      return 'o';
    }
  }
}

function renderDrumBarColumns(bar: DraftTabBar): RenderedBarColumns {
  const rowCount = 5; // CC | HH | SN | T1 | BD
  const rowStrings = Array.from({ length: rowCount }, () => '-');
  const stepOffsets: number[] = [];

  const eventByStep = new Map<number, DraftTabEvent>();
  for (const ev of bar.events) {
    eventByStep.set(ev.step, ev);
  }

  for (let step = 0; step < bar.stepsPerBar; step += 1) {
    stepOffsets.push(rowStrings[0].length);
    const ev = eventByStep.get(step);
    const tokens = new Array<string>(rowCount).fill('-');
    if (ev && ev.notes.length > 0) {
      for (const note of ev.notes) {
        const laneIdx = note.string - 1;
        if (laneIdx < 0 || laneIdx >= rowCount) continue;
        tokens[laneIdx] = getDrumHitSymbol(note);
      }
    }
    for (let r = 0; r < rowCount; r += 1) {
      rowStrings[r] += `${tokens[r]}-`;
    }
  }

  return { rows: rowStrings, stepOffsets };
}

function getAsciiInstrumentLabel(instrument: TranscribeInstrument): string {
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
    case 'guitar-6':
    default:
      return 'Guitar';
  }
}

export function emitAsciiTab(
  doc: DraftTabDocument,
  options: EmitAsciiTabOptions = {},
): string {
  if (doc.instrument === 'vocals' || doc.instrument === 'piano') {
    return '';
  }

  const includeHeader = options.includeHeader ?? true;
  const defaultBarsPerLine = doc.timingGrid === '1/8' ? 4 : 2;
  const barsPerLine = Math.max(1, Math.min(8, options.barsPerLine ?? defaultBarsPerLine));

  if (doc.instrument === 'drums') {
    const drumLabels = ['CC', 'HH', 'SN', 'T1', 'BD'] as const;
    const sections: string[] = [];

    if (includeHeader) {
      sections.push(['Drums', `${doc.bpm} BPM`, doc.meter].join(' | '));
    }

    if (doc.bars.length === 0) {
      sections.push(drumLabels.map((lbl) => `${lbl}|----------------|`).join('\n'));
      return sections.join('\n\n');
    }

    for (let startBar = 0; startBar < doc.bars.length; startBar += barsPerLine) {
      const slice = doc.bars.slice(startBar, startBar + barsPerLine);
      const systemRows = drumLabels.map((lbl) => `${lbl}|`);

      for (const bar of slice) {
        const { rows } = renderDrumBarColumns(bar);
        for (let r = 0; r < drumLabels.length; r += 1) {
          systemRows[r] += `${rows[r]}|`;
        }
      }

      sections.push(systemRows.join('\n'));
    }

    return sections.join('\n\n');
  }

  const showChords = doc.showChords !== false;

  const labelWidth = Math.max(...doc.asciiLabelsHighToLow.map((l) => l.length), 1);
  const paddedLabels = doc.asciiLabelsHighToLow.map((l) => l.padEnd(labelWidth, ' '));

  const sections: string[] = [];

  if (includeHeader) {
    const instLabel = getAsciiInstrumentLabel(doc.instrument);
    const parts = [
      instLabel,
      `${doc.tuningLabel} (${doc.shortTuningLowToHigh})`,
      ...(doc.capo > 0 && supportsCapo(doc.instrument) ? [`Capo ${doc.capo}`] : []),
      ...(doc.keySignature ? [`Key ${doc.keySignature}`] : []),
      `${doc.bpm} BPM`,
      doc.meter,
    ];
    sections.push(parts.join(' | '));
  }

  if (doc.bars.length === 0) {
    const emptyLines = paddedLabels.map((lbl) => `${lbl}|----------------|`);
    sections.push(emptyLines.join('\n'));
    return sections.join('\n\n');
  }

  for (let startBar = 0; startBar < doc.bars.length; startBar += barsPerLine) {
    const slice = doc.bars.slice(startBar, startBar + barsPerLine);
    const systemRows = paddedLabels.map((lbl) => `${lbl}|`);
    const chordPlacements: Array<{ col: number; label: string }> = [];

    for (const bar of slice) {
      const barStartCol = systemRows[0].length;
      const { rows, stepOffsets } = renderBarColumns(bar, doc.stringCount);

      if (showChords && bar.chords && bar.chords.length > 0) {
        for (const ch of bar.chords) {
          const safeStep = Math.max(0, Math.min(stepOffsets.length - 1, ch.step));
          const stepOffset = stepOffsets[safeStep] ?? 1;
          chordPlacements.push({ col: barStartCol + stepOffset, label: ch.label });
        }
      }

      for (let s = 0; s < doc.stringCount; s += 1) {
        systemRows[s] += `${rows[s]}|`;
      }
    }

    if (chordPlacements.length > 0) {
      sections.push([buildAlignedChordLine(chordPlacements), ...systemRows].join('\n'));
    } else {
      sections.push(systemRows.join('\n'));
    }
  }

  return sections.join('\n\n');
}
