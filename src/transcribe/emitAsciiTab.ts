import type { DraftTabBar, DraftTabDocument, DraftTabEvent } from './draftDocument';

export interface EmitAsciiTabOptions {
  /** Number of bars per horizontal system line (default auto: 4 for 1/8, 2 for 1/16 or triplets). */
  barsPerLine?: number;
  /** Include the compact 1-line instrument/tuning/tempo header (default true). */
  includeHeader?: boolean;
}

function renderBarColumns(bar: DraftTabBar, stringCount: number): string[] {
  const rowStrings = Array.from({ length: stringCount }, () => '-');

  const eventByStep = new Map<number, DraftTabEvent>();
  for (const ev of bar.events) {
    eventByStep.set(ev.step, ev);
  }

  for (let step = 0; step < bar.stepsPerBar; step += 1) {
    const ev = eventByStep.get(step);
    if (!ev || ev.notes.length === 0) {
      for (let s = 0; s < stringCount; s += 1) {
        rowStrings[s] += '--';
      }
      continue;
    }

    // Build per-string token at this step (render fresh fret digits; tied continuations stay dashes)
    const tokens = new Array<string>(stringCount).fill('');
    let maxTokenLen = 1;
    for (const note of ev.notes) {
      const sIdx = note.string - 1;
      if (sIdx < 0 || sIdx >= stringCount) continue;
      if (note.tieFromPrev) continue;
      const tok = String(note.fret);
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

  return rowStrings;
}

/**
 * Deterministic plain-text ASCII Tab emitter for 6-String Guitar and 4-String Bass.
 * Produces cleanly aligned bars with right-padded tuning labels ready for live Text preview
 * and Whipleash `Tab` blocks.
 */
export function emitAsciiTab(
  doc: DraftTabDocument,
  options: EmitAsciiTabOptions = {},
): string {
  const includeHeader = options.includeHeader ?? true;
  const defaultBarsPerLine = doc.timingGrid === '1/8' ? 4 : 2;
  const barsPerLine = Math.max(1, Math.min(8, options.barsPerLine ?? defaultBarsPerLine));

  const labelWidth = Math.max(...doc.asciiLabelsHighToLow.map((l) => l.length), 1);
  const paddedLabels = doc.asciiLabelsHighToLow.map((l) => l.padEnd(labelWidth, ' '));

  const sections: string[] = [];

  if (includeHeader) {
    const instLabel = doc.instrument === 'bass-4' ? 'Bass' : 'Guitar';
    const parts = [
      instLabel,
      `${doc.tuningLabel} (${doc.shortTuningLowToHigh})`,
      ...(doc.capo > 0 && doc.instrument === 'guitar-6' ? [`Capo ${doc.capo}`] : []),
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

    for (const bar of slice) {
      const cols = renderBarColumns(bar, doc.stringCount);
      for (let s = 0; s < doc.stringCount; s += 1) {
        systemRows[s] += `${cols[s]}|`;
      }
    }

    sections.push(systemRows.join('\n'));
  }

  return sections.join('\n\n');
}
